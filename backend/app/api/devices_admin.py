"""Admin: новые/неизвестные девайсы + управление master-mappings (device_map / shop_map).

GET  /api/admin/devices/missing                — список device_name из fact_*,
                                                 которых нет в dim_devices
GET  /api/admin/devices/mappings               — meta master-xlsx-файлов (size/mtime)
GET  /api/admin/devices/mappings/{name}/download — скачать текущий xlsx
POST /api/admin/devices/mappings/{name}/upload — заменить xlsx (multipart)
GET  /api/admin/devices/suggestions            — неизвестные + подсказка Short/Product/Color
POST /api/admin/devices/map                    — принять разметку (dim_devices + device_map.xlsx)
POST /api/admin/devices/ignore                 — «не девайс»: скрыть из списка
GET  /api/admin/devices/ignored                — что скрыто
GET  /api/admin/devices/shop-suggestions       — новые магазины + подсказка (новый / тот же, что …)
POST /api/admin/devices/shops/accept           — принять (dim_shops + shop_map.xlsx) или объединить
POST /api/admin/devices/shops/unmerge/{id}     — отменить объединение
POST /api/admin/devices/shops/ignore           — «не магазин»: скрыть из списка
POST /api/admin/devices/reseed                 — запустить scripts.seed_dims (фон)
GET  /api/admin/devices/reseed-status          — статус последнего запуска
"""
from __future__ import annotations

import io
import shutil
import subprocess
import sys
import threading
from collections import Counter, defaultdict
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.auth.deps import require_admin
from app.core.config import settings
from app.db.backup import snapshot_db
from app.db.models import DimDevice, ShopMergeLog, User
from app.db.session import SessionLocal, get_db
from app.etl.device_suggest import DeviceMatcher
from app.etl.mappings import append_rows

router = APIRouter(prefix="/api/admin/devices", tags=["admin", "devices"])

BACKEND_ROOT = Path(__file__).resolve().parents[2]
MAPPINGS_DIR = Path(settings.mappings_dir)

# Какие master-файлы доступны для управления через UI
ALLOWED_MAPPINGS = {
    "device_map": "device_map.xlsx",
    "device_series": "device_series.xlsx",
    "shop_map": "shop_map.xlsx",
    "stores_classes": "stores_classes.xlsx",
    # empties.xlsx — ручной Store SO для магазинов без Nova-продаж (для IHS).
    # Без заголовка, колонки C-G: channel, shop_name, store_so, week, year.
    "empties": "empties.xlsx",
}


# Какой справочник пересевать после замены файла и какие таблицы он трогает
# (бэкап перед пересевом — только этих таблиц, а не всей базы).
RESEED_ON_UPLOAD = {
    "device_map": ("seed_dim_devices", ["dim_devices"]),
    "device_series": ("seed_dim_devices", ["dim_devices"]),
    "shop_map": ("seed_dim_shops", ["dim_shops", "shop_staff_history"]),
    "stores_classes": ("seed_dim_shops", ["dim_shops", "shop_staff_history"]),
}
DIM_TABLES = ["dim_dates", "dim_shops", "dim_devices", "shop_staff_history"]


def _reseed_one(name: str) -> str:
    """Пересев одного справочника в своей транзакции; вывод сидера — в ответ."""
    from scripts import seed_dims

    fn_name, tables = RESEED_ON_UPLOAD[name]
    snapshot_db("upload-" + name, tables=tables)
    buf = io.StringIO()
    with SessionLocal() as db, redirect_stdout(buf):
        getattr(seed_dims, fn_name)(db)
        db.commit()
    return "; ".join(x.strip() for x in buf.getvalue().splitlines() if x.strip())


# ─── schemas ────────────────────────────────────────────────────────────


class MissingDevice(BaseModel):
    device_name: str
    channels: list[str]
    total_qty: float
    rows: int
    first_week: int | None
    last_week: int | None


class MissingShop(BaseModel):
    shop_name: str
    channel: str
    total_qty: float
    rows: int
    first_week: int | None
    last_week: int | None


class MissingShopsOut(BaseModel):
    total: int  # сколько показано (после фильтра по активности)
    total_all: int  # всего магазинов не из shop_map (без фильтра)
    recent_weeks: int  # окно активности (0 = без фильтра)
    items: list[MissingShop]


class MissingDevicesOut(BaseModel):
    total: int
    items: list[MissingDevice]


class MappingMeta(BaseModel):
    name: str
    filename: str
    exists: bool
    size_bytes: int | None
    modified_at: str | None


class MappingsOut(BaseModel):
    mappings_dir: str
    items: list[MappingMeta]


class ReseedStatus(BaseModel):
    running: bool
    started_at: str | None
    finished_at: str | None
    error: str | None
    log_tail: str | None


# ─── reseed state ───────────────────────────────────────────────────────


_reseed_state: dict = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "error": None,
    "log_tail": None,
}
_reseed_lock = threading.Lock()

# Отдельный стейт для reseed fact_store_so_manual (empties.xlsx)
_store_so_state: dict = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "error": None,
    "log_tail": None,
}
_store_so_lock = threading.Lock()


def _run_subprocess_module(module: str, state: dict, lock: threading.Lock) -> None:
    """Запускает python -m <module> и пишет результат в state под lock."""
    try:
        result = subprocess.run(
            [sys.executable, "-m", module],
            cwd=str(BACKEND_ROOT),
            capture_output=True,
            text=True,
            timeout=600,
        )
        tail = (result.stdout + "\n" + result.stderr).strip().splitlines()
        log_tail = "\n".join(tail[-30:])
        with lock:
            state["log_tail"] = log_tail
            if result.returncode != 0:
                state["error"] = f"exit {result.returncode}"
    except Exception as exc:  # noqa: BLE001
        with lock:
            state["error"] = str(exc)
    finally:
        with lock:
            state["running"] = False
            state["finished_at"] = datetime.now(timezone.utc).isoformat()


def _run_seed_dims() -> None:
    _run_subprocess_module("scripts.seed_dims", _reseed_state, _reseed_lock)


def _run_reseed_store_so() -> None:
    _run_subprocess_module(
        "scripts.reseed_store_so_manual", _store_so_state, _store_so_lock
    )


# ─── endpoints ──────────────────────────────────────────────────────────


@router.get("/missing", response_model=MissingDevicesOut)
def missing_devices(
    limit: int = 500,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> MissingDevicesOut:
    """Девайсы в fact_sales_out ∪ fact_stock, которых нет в dim_devices.

    Это новые модели от партнёров — нужно добавить в device_map.xlsx и пересеять.
    """
    sql = text(
        """
        WITH facts AS (
            SELECT device_name, channel, qty, week_key FROM fact_sales_out
            UNION ALL
            SELECT device_name, channel, qty, week_key FROM fact_stock
        ),
        unknown AS (
            SELECT f.device_name, f.channel, f.qty, f.week_key
            FROM facts f
            LEFT JOIN dim_devices d ON d.model = f.device_name
            WHERE d.id IS NULL
              AND f.device_name NOT IN (SELECT device_name FROM device_ignore)
        )
        SELECT
            device_name,
            ARRAY_AGG(DISTINCT channel ORDER BY channel) AS channels,
            COALESCE(SUM(qty), 0)::float AS total_qty,
            COUNT(*)::int AS rows_count,
            MIN(week_key) AS first_week,
            MAX(week_key) AS last_week
        FROM unknown
        GROUP BY device_name
        ORDER BY COUNT(*) DESC, device_name
        LIMIT :lim
        """
    )
    rows = db.execute(sql, {"lim": limit}).all()
    items = [
        MissingDevice(
            device_name=r[0],
            channels=list(r[1] or []),
            total_qty=float(r[2] or 0),
            rows=int(r[3] or 0),
            first_week=r[4],
            last_week=r[5],
        )
        for r in rows
    ]

    total = db.execute(
        text(
            """
            SELECT COUNT(DISTINCT f.device_name) FROM (
                SELECT device_name FROM fact_sales_out
                UNION
                SELECT device_name FROM fact_stock
            ) f
            LEFT JOIN dim_devices d ON d.model = f.device_name
            WHERE d.id IS NULL
              AND f.device_name NOT IN (SELECT device_name FROM device_ignore)
            """
        )
    ).scalar() or 0

    return MissingDevicesOut(total=int(total), items=items)


@router.get("/missing-shops", response_model=MissingShopsOut)
def missing_shops(
    limit: int = 2000,
    recent_weeks: int = 8,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> MissingShopsOut:
    """Магазины из фактов, которых нет в shop_map.xlsx.

    Такие точки seed_facts авто-создаёт в dim_shops с region='Unknown'
    (тот же маркер, что использует _auto_create_missing_shops). Нужно добавить
    их в shop_map.xlsx (или завести alias в shop_aliases для опечаток) и
    пересеять dims. Qty/rows — из fact_sales_out ∪ fact_stock.

    recent_weeks > 0 — показываем только магазины, у которых есть продажи/сток
    в одной из последних `recent_weeks` недель (отсекаем давно неактивные и
    точки вообще без sell-out/стока). recent_weeks <= 0 — показать все.
    """
    all_shops = recent_weeks <= 0
    sql = text(
        """
        SELECT
            s.name AS shop_name,
            s.channel,
            COALESCE(SUM(f.qty), 0)::float AS total_qty,
            COUNT(f.week_key)::int AS rows_count,
            MIN(f.week_key) AS first_week,
            MAX(f.week_key) AS last_week
        FROM dim_shops s
        LEFT JOIN (
            SELECT shop_name, channel, qty, week_key FROM fact_sales_out
            UNION ALL
            SELECT shop_name, channel, qty, week_key FROM fact_stock
        ) f ON f.shop_name = s.name AND f.channel = s.channel
        WHERE s.region = 'Unknown'
        GROUP BY s.name, s.channel
        HAVING :all_shops OR MAX(f.week_key) >= (
            SELECT MIN(week_key) FROM (
                SELECT DISTINCT week_key FROM (
                    SELECT week_key FROM fact_sales_out
                    UNION
                    SELECT week_key FROM fact_stock
                ) w
                ORDER BY week_key DESC
                LIMIT :recent_weeks
            ) r
        )
        ORDER BY MAX(f.week_key) DESC NULLS LAST, s.channel, s.name
        LIMIT :lim
        """
    )
    rows = db.execute(
        sql,
        {
            "lim": limit,
            "all_shops": all_shops,
            "recent_weeks": max(recent_weeks, 1),
        },
    ).all()
    items = [
        MissingShop(
            shop_name=r[0],
            channel=r[1],
            total_qty=float(r[2] or 0),
            rows=int(r[3] or 0),
            first_week=r[4],
            last_week=r[5],
        )
        for r in rows
    ]

    total_all = db.execute(
        text("SELECT COUNT(*) FROM dim_shops WHERE region = 'Unknown'")
    ).scalar() or 0

    return MissingShopsOut(
        total=len(items),
        total_all=int(total_all),
        recent_weeks=max(recent_weeks, 0),
        items=items,
    )


@router.get("/mappings", response_model=MappingsOut)
def list_mappings(_: User = Depends(require_admin)) -> MappingsOut:
    items: list[MappingMeta] = []
    for name, fname in ALLOWED_MAPPINGS.items():
        p = MAPPINGS_DIR / fname
        if p.exists():
            stat = p.stat()
            items.append(
                MappingMeta(
                    name=name,
                    filename=fname,
                    exists=True,
                    size_bytes=stat.st_size,
                    modified_at=datetime.fromtimestamp(
                        stat.st_mtime, tz=timezone.utc
                    ).isoformat(),
                )
            )
        else:
            items.append(
                MappingMeta(
                    name=name,
                    filename=fname,
                    exists=False,
                    size_bytes=None,
                    modified_at=None,
                )
            )
    return MappingsOut(mappings_dir=str(MAPPINGS_DIR), items=items)


@router.get("/mappings/{name}/download")
def download_mapping(
    name: str,
    _: User = Depends(require_admin),
):
    if name not in ALLOWED_MAPPINGS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Unknown mapping: {name}")
    p = MAPPINGS_DIR / ALLOWED_MAPPINGS[name]
    if not p.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Файл не найден")
    return FileResponse(
        path=str(p),
        filename=ALLOWED_MAPPINGS[name],
        media_type=(
            "application/vnd.openxmlformats-officedocument."
            "spreadsheetml.sheet"
        ),
    )


class UploadMappingOut(BaseModel):
    name: str
    filename: str
    saved_size_bytes: int
    backup_filename: str | None
    saved_at: str
    reseeded: bool = False  # справочник уже пересеян из нового файла
    reseed_log: str | None = None


@router.post("/mappings/{name}/upload", response_model=UploadMappingOut)
async def upload_mapping(
    name: str,
    file: UploadFile = File(...),
    _: User = Depends(require_admin),
) -> UploadMappingOut:
    if name not in ALLOWED_MAPPINGS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Unknown mapping: {name}")
    fname = ALLOWED_MAPPINGS[name]
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Ожидаю .xlsx файл"
        )

    target = MAPPINGS_DIR / fname
    MAPPINGS_DIR.mkdir(parents=True, exist_ok=True)

    # Бэкап старого файла рядом (так же в mappings/_backups/)
    backup_dir = MAPPINGS_DIR / "_backups"
    backup_dir.mkdir(exist_ok=True)
    backup_name: str | None = None
    if target.exists():
        stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
        backup_name = f"{target.stem}_{stamp}{target.suffix}"
        shutil.copy2(target, backup_dir / backup_name)

    # Запись нового
    content = await file.read()
    target.write_bytes(content)

    # Сразу пересеваем нужный справочник — отдельная кнопка «Пересеять dims» и
    # бэкап всей базы для этого не нужны. Ошибка → возвращаем старый файл.
    reseed_log: str | None = None
    if name in RESEED_ON_UPLOAD:
        try:
            reseed_log = await run_in_threadpool(_reseed_one, name)
        except Exception as exc:  # noqa: BLE001
            if backup_name:
                shutil.copy2(backup_dir / backup_name, target)
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Файл не применён (старый возвращён): {exc}",
            ) from exc
    return UploadMappingOut(
        name=name,
        filename=fname,
        saved_size_bytes=len(content),
        backup_filename=backup_name,
        saved_at=datetime.now(timezone.utc).isoformat(),
        reseeded=reseed_log is not None,
        reseed_log=reseed_log,
    )


@router.post("/reseed", response_model=ReseedStatus)
def reseed(_: User = Depends(require_admin)) -> ReseedStatus:
    """Запуск scripts.seed_dims в фоне. dim_devices / dim_shops / dim_dates
    апсёртятся из xlsx-файлов; fact_* не трогаются.

    Перед запуском снимаем pg_dump на всякий случай.
    """
    with _reseed_lock:
        if _reseed_state["running"]:
            return ReseedStatus(
                running=True,
                started_at=_reseed_state["started_at"],
                finished_at=_reseed_state["finished_at"],
                error=_reseed_state["error"],
                log_tail=_reseed_state["log_tail"],
            )
        _reseed_state["running"] = True
        _reseed_state["started_at"] = datetime.now(timezone.utc).isoformat()
        _reseed_state["finished_at"] = None
        _reseed_state["error"] = None
        _reseed_state["log_tail"] = None

    snapshot_db("reseed-dims", tables=DIM_TABLES)  # только справочники, не вся база
    threading.Thread(target=_run_seed_dims, daemon=True).start()
    return ReseedStatus(
        running=True,
        started_at=_reseed_state["started_at"],
        finished_at=None,
        error=None,
        log_tail=None,
    )


@router.get("/reseed-status", response_model=ReseedStatus)
def reseed_status(_: User = Depends(require_admin)) -> ReseedStatus:
    with _reseed_lock:
        return ReseedStatus(
            running=bool(_reseed_state["running"]),
            started_at=_reseed_state["started_at"],
            finished_at=_reseed_state["finished_at"],
            error=_reseed_state["error"],
            log_tail=_reseed_state["log_tail"],
        )


# ─── Store SO магазинов без продаж (вместо еженедельного empties.xlsx) ──


class StoreSoItem(BaseModel):
    channel: str
    shop_name: str
    store_so: float
    source: str = "auto"  # auto — как посчитала платформа; manual — поправили руками


class StoreSoApplyIn(BaseModel):
    week_key: int
    items: list[StoreSoItem]


@router.get("/store-so")
def store_so_suggest(
    week: int | None = None,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> dict:
    """Предложение Store SO на неделю: какие магазины без продаж и какая цифра."""
    from app.services import store_so_auto

    latest = store_so_auto.latest_ihs_week(db)
    wk = week or latest
    if wk is None:
        return {"week_key": None, "latest_week": None, "k": None, "rows": [], "ihs_loaded": False, "weeks": []}
    out = store_so_auto.suggest(db, wk)
    out["latest_week"] = latest
    out["weeks"] = db.execute(text(
        "SELECT DISTINCT week_key FROM fact_ihs ORDER BY week_key DESC LIMIT 12"
    )).scalars().all()
    return out


@router.post("/store-so")
def store_so_apply(
    body: StoreSoApplyIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_admin),
) -> dict:
    """Записать Store SO недели (заменяет все цифры этой недели)."""
    from app.services import store_so_auto

    for it in body.items:
        if it.source not in ("auto", "manual"):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "source: auto | manual")
        if not (0 <= it.store_so < 100_000):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Странная цифра: {it.store_so}")
    snapshot_db("store-so-week", tables=["fact_store_so_manual"])
    n = store_so_auto.apply(db, body.week_key, [i.model_dump() for i in body.items], user.id)
    db.commit()
    return {"week_key": body.week_key, "saved": n}


@router.post("/reseed-store-so", response_model=ReseedStatus)
def reseed_store_so(_: User = Depends(require_admin)) -> ReseedStatus:
    """Перечитать fact_store_so_manual из empties.xlsx (изолированно).

    Удаляются ТОЛЬКО строки из файла (source='file') — цифры, которые посчитала
    или поправила платформа, и продажи/стоки не трогаются. Снимаем pg_dump на всякий случай.
    """
    with _store_so_lock:
        if _store_so_state["running"]:
            return ReseedStatus(
                running=True,
                started_at=_store_so_state["started_at"],
                finished_at=_store_so_state["finished_at"],
                error=_store_so_state["error"],
                log_tail=_store_so_state["log_tail"],
            )
        _store_so_state["running"] = True
        _store_so_state["started_at"] = datetime.now(timezone.utc).isoformat()
        _store_so_state["finished_at"] = None
        _store_so_state["error"] = None
        _store_so_state["log_tail"] = None

    snapshot_db("reseed-store-so-manual")
    threading.Thread(target=_run_reseed_store_so, daemon=True).start()
    return ReseedStatus(
        running=True,
        started_at=_store_so_state["started_at"],
        finished_at=None,
        error=None,
        log_tail=None,
    )


@router.get("/reseed-store-so-status", response_model=ReseedStatus)
def reseed_store_so_status(_: User = Depends(require_admin)) -> ReseedStatus:
    with _store_so_lock:
        return ReseedStatus(
            running=bool(_store_so_state["running"]),
            started_at=_store_so_state["started_at"],
            finished_at=_store_so_state["finished_at"],
            error=_store_so_state["error"],
            log_tail=_store_so_state["log_tail"],
        )


# ─── разметка новых девайсов прямо со страницы ──────────────────────────
#
# Вместо «скачай device_map.xlsx → допиши руками → залей → пересей»:
# GET  /suggestions — неизвестные названия + подсказка Short/Product/Color
#                     по похожим названиям из dim_devices (app.etl.device_suggest)
# POST /map         — принять: строка сразу в dim_devices и в конец device_map.xlsx
# POST /ignore      — «не девайс» («Общий итог», «ПОДАРКИ ,») — скрыть из списка
# GET  /ignored     — что скрыто (чтобы можно было вернуть)


class SuggestionOut(BaseModel):
    short: str | None
    product: str | None
    color: str
    confidence: str  # high | medium | none
    reason: str
    group_key: str
    neighbors: list[dict]
    # Для нового Short, выведенного из соседнего по памяти, — его серия и прайс
    series: str | None = None
    price_band: str | None = None


class SuggestedDevice(MissingDevice):
    suggestion: SuggestionOut


class ShortOption(BaseModel):
    short: str
    product: str | None
    series: str | None
    price_band: str | None
    models: int


class SuggestOptions(BaseModel):
    shorts: list[ShortOption]
    products: list[str]
    colors: list[str]
    series: list[str]
    price_bands: list[str]


class SuggestionsOut(BaseModel):
    total: int
    ignored: int
    items: list[SuggestedDevice]
    options: SuggestOptions


def _known_devices(db: Session) -> list[dict]:
    return [
        dict(r)
        for r in db.execute(
            text("SELECT model, color, short, product, series, price_band FROM dim_devices")
        ).mappings()
    ]


def _short_options(known: list[dict]) -> list[ShortOption]:
    """Short из справочника с самым частым Product / Series / прайс-бендом.
    Регистр Short не различаем: «H200 Lite» и «H200 lite» — один пункт."""
    groups: dict[str, list[dict]] = defaultdict(list)
    for r in known:
        if r["short"] and r["short"].strip():
            groups[r["short"].strip().lower()].append(r)

    def top(rows: list[dict], key: str) -> str | None:
        c = Counter(r[key].strip() for r in rows if r[key] and r[key].strip())
        return c.most_common(1)[0][0] if c else None

    out = [
        ShortOption(
            short=top(rows, "short") or rows[0]["short"].strip(),
            product=top(rows, "product"),
            series=top(rows, "series"),
            price_band=top(rows, "price_band"),
            models=len(rows),
        )
        for rows in groups.values()
    ]
    return sorted(out, key=lambda o: o.short.lower())


@router.get("/suggestions", response_model=SuggestionsOut)
def device_suggestions(
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> SuggestionsOut:
    missing = missing_devices(limit=2000, _=user, db=db)
    known = _known_devices(db)
    matcher = DeviceMatcher(known)
    shorts = {o.short.lower(): o for o in _short_options(known)}

    items = []
    for d in missing.items:
        s = matcher.suggest(d.device_name)
        base = shorts.get(s.base_short.lower()) if s.base_short else None
        items.append(
            SuggestedDevice(
                **d.model_dump(),
                suggestion=SuggestionOut(
                    short=s.short,
                    product=s.product,
                    color=s.color,
                    confidence=s.confidence,
                    reason=s.reason,
                    group_key=s.group_key,
                    neighbors=s.neighbors,
                    series=base.series if base else None,
                    price_band=base.price_band if base else None,
                ),
            )
        )

    def distinct(key: str) -> list[str]:
        return sorted({r[key].strip() for r in known if r[key] and r[key].strip()},
                      key=str.lower)

    ignored = db.execute(text("SELECT COUNT(*) FROM device_ignore")).scalar() or 0
    return SuggestionsOut(
        total=missing.total,
        ignored=int(ignored),
        items=items,
        options=SuggestOptions(
            shorts=_short_options(known),
            products=distinct("product"),
            colors=distinct("color"),
            series=distinct("series"),
            price_bands=distinct("price_band"),
        ),
    )


class MapItem(BaseModel):
    device_name: str
    short: str
    product: str
    color: str = "-"
    # Нужны только для нового Short — у известного берём из справочника
    series: str | None = None
    price_band: str | None = None


class MapIn(BaseModel):
    items: list[MapItem]


class MapOut(BaseModel):
    mapped: int
    new_shorts: list[str]
    device_map_backup: str | None
    device_series_backup: str | None


@router.post("/map", response_model=MapOut)
def map_devices(
    payload: MapIn,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> MapOut:
    """Принять разметку: dim_devices (UPSERT по model+color, как пересев) +
    дописать те же строки в device_map.xlsx, чтобы пересев их не потерял.
    Новый Short с серией/прайс-бендом дописывается и в device_series.xlsx."""
    # Та же нормализация «, Шт», что у пересева и ETL фактов
    from scripts.seed_dims import normalize_device_name

    if not payload.items:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Пустой список")

    shorts = {o.short.lower(): o for o in _short_options(_known_devices(db))}

    rows: list[dict] = []
    series_rows: list[dict] = []
    new_shorts: list[str] = []
    seen: set[tuple[str, str]] = set()
    for it in payload.items:
        model = normalize_device_name(it.device_name.strip())
        short = it.short.strip()
        product = it.product.strip()
        color = (it.color or "-").strip() or "-"
        if not model or not short or not product:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"Для «{it.device_name}» не заполнены Short или Product",
            )
        if (model, color) in seen:
            continue
        seen.add((model, color))

        known = shorts.get(short.lower())
        if known is not None:
            # Известный Short — его написание, серия и прайс-бенд из справочника
            short, series, price_band = known.short, known.series, known.price_band
        else:
            series = (it.series or "").strip() or None
            price_band = (it.price_band or "").strip() or None
            if short not in new_shorts:
                new_shorts.append(short)
                if series or price_band:
                    series_rows.append({"SP": short, "Price": price_band, "Series": series})
        rows.append(
            {
                "model": model,
                "color": color,
                "short": short,
                "product": product,
                "series": series,
                "price_band": price_band,
            }
        )

    stmt = pg_insert(DimDevice).values(rows)
    stmt = stmt.on_conflict_do_update(
        index_elements=["model", "color"],
        set_={c: stmt.excluded[c] for c in ("short", "product", "series", "price_band")},
    )
    db.execute(stmt)

    # Файлы пишем до коммита: упадёт запись — БД откатится вместе с ней;
    # упадёт коммит — возвращаем файлы из бэкапа.
    dm_backup = ds_backup = None
    try:
        dm_backup = append_rows(
            "device_map.xlsx",
            [
                {"Model": r["model"], "Color": r["color"], "Short": r["short"],
                 "Product": r["product"]}
                for r in rows
            ],
        )
        ds_backup = append_rows("device_series.xlsx", series_rows, counter_col=True)
        db.commit()
    except Exception as e:
        db.rollback()
        for fname, backup in (("device_map.xlsx", dm_backup), ("device_series.xlsx", ds_backup)):
            if backup:
                shutil.copy2(MAPPINGS_DIR / "_backups" / backup, MAPPINGS_DIR / fname)
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, f"Не удалось сохранить: {e}"
        ) from e

    return MapOut(
        mapped=len(rows),
        new_shorts=new_shorts,
        device_map_backup=dm_backup,
        device_series_backup=ds_backup,
    )


class IgnoreIn(BaseModel):
    names: list[str]
    ignore: bool = True  # False — вернуть в список


@router.post("/ignore")
def ignore_devices(
    payload: IgnoreIn,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    names = sorted({n for n in payload.names if n})
    if not names:
        return {"changed": 0}
    if payload.ignore:
        res = db.execute(
            text(
                "INSERT INTO device_ignore (device_name, created_by) "
                "SELECT unnest(CAST(:names AS text[])), :uid ON CONFLICT DO NOTHING"
            ),
            {"names": names, "uid": user.id},
        )
    else:
        res = db.execute(
            text("DELETE FROM device_ignore WHERE device_name = ANY(:names)"),
            {"names": names},
        )
    db.commit()
    return {"changed": res.rowcount}


class IgnoredDevice(BaseModel):
    device_name: str
    created_at: datetime


@router.get("/ignored", response_model=list[IgnoredDevice])
def ignored_devices(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[IgnoredDevice]:
    rows = db.execute(
        text("SELECT device_name, created_at FROM device_ignore ORDER BY device_name")
    ).all()
    return [IgnoredDevice(device_name=r[0], created_at=r[1]) for r in rows]


# ─── разбор новых магазинов прямо со страницы ───────────────────────────
#
# Как с девайсами: вместо «скачай shop_map.xlsx → допиши → залей → пересей».
# GET  /shop-suggestions  — магазины region=Unknown + подсказка (app.etl.shop_suggest):
#                           «новый» (регион/город/тип/RM/CM) или «тот же, что …»
# POST /shops/accept      — новый: dim_shops + RM/CM + строка в shop_map.xlsx;
#                           тот же: alias + строки фактов переименовываются в
#                           правильное имя, лишняя строка dim_shops удаляется
#                           (всё пишется в shop_merge_log → можно отменить)
# POST /shops/unmerge/{id} — отменить объединение
# POST /shops/ignore      — «не магазин» («Артикул», «(пусто)») — скрыть
# GET  /shops/ignored, /shops/merges

# Таблицы фактов, где магазин записан именем (shop_name + channel)
FACT_SHOP_TABLES = (
    "fact_sales_out", "fact_stock", "fact_ihs", "fact_promoters",
    "fact_competitor_promoters", "fact_jmkt_sales", "fact_store_so_manual",
)
# Ключ строки внутри магазина: при объединении двух имён такие строки не должны
# совпасть (одна неделя IHS у обоих имён — значит, это не опечатка)
FACT_UNIQUE_KEYS = {
    "fact_ihs": ("week_key",),
    "fact_promoters": ("week_key",),
    "fact_competitor_promoters": ("week_key", "competitor"),
    "fact_jmkt_sales": ("week_key", "device_short"),
    "fact_store_so_manual": ("week_key",),
}

_KNOWN_SHOPS_SQL = text(
    """
    SELECT s.name, s.channel, s.region, s.city, s.type,
           rm.person AS rm, cm.person AS cm
    FROM dim_shops s
    LEFT JOIN LATERAL (SELECT person FROM shop_staff_history h
                       WHERE h.shop_id = s.id AND h.role = 'rm' AND h.valid_to IS NULL
                       ORDER BY h.id LIMIT 1) rm ON true
    LEFT JOIN LATERAL (SELECT person FROM shop_staff_history h
                       WHERE h.shop_id = s.id AND h.role = 'cm' AND h.valid_to IS NULL
                       ORDER BY h.id LIMIT 1) cm ON true
    WHERE s.region IS NOT NULL AND s.region <> 'Unknown'
    """
)


class ShopSuggestionOut(BaseModel):
    action: str  # new | merge | ignore
    confidence: str  # high | medium | none
    reason: str
    target: str | None
    candidates: list[dict]
    region: str | None
    city: str | None
    type: str | None
    rm: str | None
    cm: str | None


class SuggestedShop(MissingShop):
    suggestion: ShopSuggestionOut


class CityOption(BaseModel):
    city: str
    region: str | None
    shops: int


class ShopOptions(BaseModel):
    regions: list[str]
    cities: list[CityOption]
    types: list[str]
    rms: list[str]
    cms: list[str]


class ShopSuggestionsOut(BaseModel):
    total: int
    total_all: int
    recent_weeks: int
    ignored: int
    merges: int
    items: list[SuggestedShop]
    options: ShopOptions


def _shop_options(known: list[dict]) -> ShopOptions:
    from scripts.seed_dims import NON_PERSON_VALUES

    city_reg: dict[str, Counter] = defaultdict(Counter)
    for k in known:
        if k["city"]:
            city_reg[k["city"]][k["region"]] += 1
    people = lambda role: sorted(  # noqa: E731
        {k[role] for k in known if k[role] and k[role] not in NON_PERSON_VALUES}, key=str.lower
    )
    return ShopOptions(
        regions=sorted({k["region"] for k in known if k["region"]}),
        cities=sorted(
            (CityOption(city=c, region=cnt.most_common(1)[0][0], shops=sum(cnt.values()))
             for c, cnt in city_reg.items()),
            key=lambda o: o.city.lower(),
        ),
        types=["Retail", "Online", "Office"],
        rms=people("rm"),
        cms=people("cm"),
    )


@router.get("/shop-suggestions", response_model=ShopSuggestionsOut)
def shop_suggestions(
    recent_weeks: int = 8,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ShopSuggestionsOut:
    from app.etl.shop_suggest import ShopMatcher

    missing = missing_shops(limit=2000, recent_weeks=recent_weeks, _=user, db=db)
    ignored = {(r[0], r[1]) for r in db.execute(text("SELECT channel, name FROM shop_ignore"))}
    rows = [m for m in missing.items if (m.channel, m.shop_name) not in ignored]

    known = [dict(r) for r in db.execute(_KNOWN_SHOPS_SQL).mappings()]
    matcher = ShopMatcher(known)
    sugg = {(m.channel, m.shop_name): matcher.suggest(m.shop_name, m.channel) for m in rows}

    # «Тот же магазин» не может продавать в те же недели, что и он сам:
    # если у обоих имён есть продажи/сток в одной неделе — это скорее две точки
    pairs = [(ch, n, s.target) for (ch, n), s in sugg.items() if s.action == "merge" and s.target]
    if pairs:
        names = sorted({p[1] for p in pairs} | {p[2] for p in pairs})
        weeks: dict[tuple[str, str], set[int]] = defaultdict(set)
        for ch, nm, wk in db.execute(
            text(
                "SELECT channel, shop_name, week_key FROM fact_sales_out "
                "WHERE shop_name = ANY(:n) "
                "UNION SELECT channel, shop_name, week_key FROM fact_stock WHERE shop_name = ANY(:n)"
            ),
            {"n": names},
        ):
            weeks[(ch, nm)].add(wk)
        for ch, n, t in pairs:
            both = weeks[(ch, n)] & weeks[(ch, t)]
            if both:
                s = sugg[(ch, n)]
                s.confidence = "medium"
                s.reason += f"; но оба названия есть в {len(both)} одних и тех же неделях — проверьте"

    merges = db.execute(text("SELECT COUNT(*) FROM shop_merge_log")).scalar() or 0
    return ShopSuggestionsOut(
        total=len(rows),
        total_all=max(missing.total_all - len(ignored), 0),
        recent_weeks=missing.recent_weeks,
        ignored=len(ignored),
        merges=int(merges),
        items=[
            SuggestedShop(**m.model_dump(), suggestion=ShopSuggestionOut(
                **{k: getattr(sugg[(m.channel, m.shop_name)], k) for k in ShopSuggestionOut.model_fields}
            ))
            for m in rows
        ],
        options=_shop_options(known),
    )


class ShopAcceptItem(BaseModel):
    channel: str
    name: str
    action: str  # new | merge
    region: str | None = None
    city: str | None = None
    type: str | None = None
    rm: str | None = None
    cm: str | None = None
    target: str | None = None


class ShopAcceptIn(BaseModel):
    items: list[ShopAcceptItem]


class ShopAcceptOut(BaseModel):
    added: int
    merged: int
    moved_rows: int
    shop_map_backup: str | None


def _shop_fk_refs(db: Session) -> list[tuple[str, str, str | None]]:
    """(таблица, колонка FK на dim_shops.id, первичный ключ таблицы)."""
    return [
        (r[0], r[1], r[2])
        for r in db.execute(
            text(
                """
                SELECT c.conrelid::regclass::text, a.attname,
                       (SELECT pa.attname FROM pg_index i
                          JOIN pg_attribute pa ON pa.attrelid = i.indrelid AND pa.attnum = i.indkey[0]
                         WHERE i.indrelid = c.conrelid AND i.indisprimary AND i.indnatts = 1)
                FROM pg_constraint c
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                WHERE c.confrelid = 'dim_shops'::regclass AND c.contype = 'f'
                  AND c.conrelid::regclass::text <> 'shop_staff_history'
                """
            )
        )
    ]


def _merge_shop(db: Session, channel: str, alias: str, target: str, user_id: int) -> int:
    """alias → target в одной транзакции вызывающего. → сколько строк фактов перенесено."""
    from sqlalchemy.exc import IntegrityError

    src = db.execute(
        text("SELECT * FROM dim_shops WHERE channel = :c AND name = :n AND region = 'Unknown'"),
        {"c": channel, "n": alias},
    ).mappings().first()
    if src is None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"«{alias}» уже разобран — обновите список")
    dst = db.execute(
        text("SELECT id FROM dim_shops WHERE channel = :c AND name = :n AND region <> 'Unknown'"),
        {"c": channel, "n": target},
    ).first()
    if dst is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST,
                            f"«{target}» нет в справочнике канала {channel}")

    for t, keys in FACT_UNIQUE_KEYS.items():
        on = " AND ".join(f"a.{k} IS NOT DISTINCT FROM b.{k}" for k in keys)
        clash = db.execute(
            text(f"SELECT COUNT(*) FROM {t} a JOIN {t} b ON {on} "
                 f"WHERE a.channel = :c AND b.channel = :c AND a.shop_name = :a AND b.shop_name = :b"),
            {"c": channel, "a": alias, "b": target},
        ).scalar()
        if clash:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"«{alias}» и «{target}»: в {t} у обоих есть данные за одни и те же недели "
                f"({clash}) — похоже, это разные магазины. Заведите «{alias}» как новый.",
            )

    moved: dict[str, list] = {}
    total = 0
    for t in FACT_SHOP_TABLES:
        ids = db.execute(
            text(f"UPDATE {t} SET shop_name = :b WHERE channel = :c AND shop_name = :a RETURNING id"),
            {"c": channel, "a": alias, "b": target},
        ).scalars().all()
        if ids:
            moved[t] = list(ids)
            total += len(ids)
    for t, col, pk in _shop_fk_refs(db):
        sp = db.begin_nested()
        try:
            ret = f"RETURNING {pk}" if pk else ""
            res = db.execute(text(f"UPDATE {t} SET {col} = :new WHERE {col} = :old {ret}"),
                             {"new": dst[0], "old": src["id"]})
            ids = list(res.scalars().all()) if pk else []
            sp.commit()
        except IntegrityError as e:
            sp.rollback()
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"«{alias}» и «{target}» оба есть в {t} — объединить автоматически нельзя",
            ) from e
        if ids:
            moved[f"fk:{t}:{col}:{pk}"] = ids

    dim_row = {k: (float(v) if hasattr(v, "is_finite") else v) for k, v in src.items()}
    db.execute(text("DELETE FROM dim_shops WHERE id = :id"), {"id": src["id"]})
    db.execute(
        text(
            "INSERT INTO shop_aliases (channel, alias, canonical, comment) "
            "VALUES (:c, :a, :b, 'объединено на странице «Справочники»') "
            "ON CONFLICT (channel, alias) DO UPDATE SET canonical = EXCLUDED.canonical"
        ),
        {"c": channel, "a": alias, "b": target},
    )
    db.add(ShopMergeLog(channel=channel, alias=alias, canonical=target, moved=moved,
                        dim_row=dim_row, created_by=user_id))
    return total


@router.post("/shops/accept", response_model=ShopAcceptOut)
def accept_shops(
    payload: ShopAcceptIn,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ShopAcceptOut:
    from scripts.seed_dims import HISTORY_START, NON_PERSON_VALUES

    if not payload.items:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Пустой список")
    news = [i for i in payload.items if i.action == "new"]
    merges = [i for i in payload.items if i.action == "merge"]
    for i in news:
        if not (i.region and i.city and i.type):
            raise HTTPException(status.HTTP_400_BAD_REQUEST,
                                f"Для «{i.name}» не заполнены регион, город или тип")
    for i in merges:
        if not i.target:
            raise HTTPException(status.HTTP_400_BAD_REQUEST,
                                f"Для «{i.name}» не выбран магазин, с которым объединить")
    if merges:
        snapshot_db("shop-merge", tables=["dim_shops", "shop_aliases", "shop_staff_history"])

    shop_map_rows: list[dict] = []
    for i in news:
        sid = db.execute(
            text("UPDATE dim_shops SET region = :r, city = :ci, type = :t "
                 "WHERE channel = :c AND name = :n AND region = 'Unknown' RETURNING id"),
            {"r": i.region.strip(), "ci": i.city.strip(), "t": i.type.strip(),
             "c": i.channel, "n": i.name},
        ).scalar()
        if sid is None:
            raise HTTPException(status.HTTP_409_CONFLICT, f"«{i.name}» уже разобран — обновите список")
        rm, cm = (i.rm or "").strip() or None, (i.cm or "").strip() or None
        for role, person in (("rm", rm), ("cm", cm)):
            if person and person not in NON_PERSON_VALUES:
                db.execute(
                    text("INSERT INTO shop_staff_history (shop_id, role, person, valid_from) "
                         "VALUES (:s, :r, :p, :f)"),
                    {"s": sid, "r": role, "p": person, "f": HISTORY_START},
                )
        shop_map_rows.append({
            "Название магазина": i.name, "Канал": i.channel, "Регион": i.region.strip(),
            "Related": i.city.strip(), "Type": i.type.strip(), "RM": rm, "CM": cm,
        })

    moved = sum(_merge_shop(db, i.channel, i.name, i.target, user.id) for i in merges)

    backup = None
    try:
        backup = append_rows("shop_map.xlsx", shop_map_rows)
        db.commit()
    except Exception as e:
        db.rollback()
        if backup:
            shutil.copy2(MAPPINGS_DIR / "_backups" / backup, MAPPINGS_DIR / "shop_map.xlsx")
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"Не удалось сохранить: {e}") from e
    return ShopAcceptOut(added=len(news), merged=len(merges), moved_rows=moved,
                         shop_map_backup=backup)


class ShopMergeOut(BaseModel):
    id: int
    channel: str
    alias: str
    canonical: str
    rows: int
    created_at: datetime


@router.get("/shops/merges", response_model=list[ShopMergeOut])
def shop_merges(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[ShopMergeOut]:
    out = []
    for m in db.query(ShopMergeLog).order_by(ShopMergeLog.id.desc()).limit(200):
        rows = sum(len(v) for k, v in (m.moved or {}).items() if not k.startswith("fk:"))
        out.append(ShopMergeOut(id=m.id, channel=m.channel, alias=m.alias, canonical=m.canonical,
                                rows=rows, created_at=m.created_at))
    return out


@router.post("/shops/unmerge/{log_id}")
def unmerge_shop(
    log_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Вернуть всё как было до объединения: строку dim_shops, имена в фактах, alias."""
    m = db.get(ShopMergeLog, log_id)
    if m is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Объединение не найдено")
    snapshot_db("shop-unmerge", tables=["dim_shops", "shop_aliases"])
    row = dict(m.dim_row or {})
    if not row:
        raise HTTPException(status.HTTP_409_CONFLICT, "Нет данных для отката")
    exists = db.execute(text("SELECT 1 FROM dim_shops WHERE channel = :c AND name = :n"),
                        {"c": m.channel, "n": m.alias}).first()
    if exists:
        raise HTTPException(status.HTTP_409_CONFLICT, f"«{m.alias}» уже снова есть в справочнике")
    cols = [c for c in row if c != "id"]
    taken = db.execute(text("SELECT 1 FROM dim_shops WHERE id = :id"), {"id": row.get("id")}).first()
    if not taken and row.get("id") is not None:
        cols = ["id", *cols]
    new_id = db.execute(
        text(f"INSERT INTO dim_shops ({', '.join(cols)}) VALUES ({', '.join(':' + c for c in cols)}) "
             "RETURNING id"),
        {c: row[c] for c in cols},
    ).scalar()
    restored = 0
    for key, ids in (m.moved or {}).items():
        if key.startswith("fk:"):
            _, t, col, pk = key.split(":", 3)
            db.execute(text(f"UPDATE {t} SET {col} = :id WHERE {pk} = ANY(:ids)"),
                       {"id": new_id, "ids": ids})
        else:
            restored += db.execute(
                text(f"UPDATE {key} SET shop_name = :a WHERE id = ANY(:ids) "
                     "AND channel = :c AND shop_name = :b"),
                {"a": m.alias, "b": m.canonical, "c": m.channel, "ids": ids},
            ).rowcount
    db.execute(text("DELETE FROM shop_aliases WHERE channel = :c AND alias = :a AND canonical = :b"),
               {"c": m.channel, "a": m.alias, "b": m.canonical})
    db.delete(m)
    db.commit()
    return {"restored_rows": restored}


class ShopRef(BaseModel):
    channel: str
    name: str


class ShopIgnoreIn(BaseModel):
    items: list[ShopRef]
    ignore: bool = True


@router.post("/shops/ignore")
def ignore_shops(
    payload: ShopIgnoreIn,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    changed = 0
    for it in payload.items:
        if payload.ignore:
            changed += db.execute(
                text("INSERT INTO shop_ignore (channel, name, created_by) VALUES (:c, :n, :u) "
                     "ON CONFLICT DO NOTHING"),
                {"c": it.channel, "n": it.name, "u": user.id},
            ).rowcount
        else:
            changed += db.execute(
                text("DELETE FROM shop_ignore WHERE channel = :c AND name = :n"),
                {"c": it.channel, "n": it.name},
            ).rowcount
    db.commit()
    return {"changed": changed}


class IgnoredShop(BaseModel):
    channel: str
    name: str
    created_at: datetime


@router.get("/shops/ignored", response_model=list[IgnoredShop])
def ignored_shops(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[IgnoredShop]:
    rows = db.execute(
        text("SELECT channel, name, created_at FROM shop_ignore ORDER BY channel, name")
    ).all()
    return [IgnoredShop(channel=r[0], name=r[1], created_at=r[2]) for r in rows]
