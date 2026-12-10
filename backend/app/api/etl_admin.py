"""Admin endpoints для загрузки CSV (sales-out / stock / IHS).

Поток:
  1. POST /uploads (multipart, files=[...]) — для каждого файла:
     - детект канала+типа по имени (RAW csv) или по содержимому (исходный
       недельный файл партнёра .xlsx/.xls — см. app/etl/partners.py; из него
       получается RAW за неделю, применение заменяет только эти недели)
     - валидация схемы (колонки, неделя, missing devices/shops)
     - сохранение raw bytes + gzip в etl_uploads (applied=False)
     - возврат preview-репорта
  2. POST /uploads/{id}/apply — применяет ETL (DELETE WHERE channel=X + COPY)
  3. GET  /uploads — история загрузок
  4. GET  /uploads/{id} — детали (preview, диагностика)
  5. GET  /uploads/{id}/download — re-download original
  6. DELETE /uploads/{id} — удалить запись (если не applied) или
                              softdelete с предупреждением
"""
from __future__ import annotations

import asyncio
import gzip
import threading
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.orm import Session, joinedload

from app.auth.deps import require_admin
from app.db.backup import snapshot_db
from app.db.models import EtlUpload, User
from app.db.session import SessionLocal, get_db
from app.etl.loader import apply_upload
from app.etl.mappings import (
    MAPPING_CHANNEL,
    detect_mapping_from_filename,
    validate_mapping,
)
from app.etl.parser import (
    CANONICAL_CHANNELS,
    FILE_TYPES,
    detect_from_filename,
    parse_and_validate,
)
from app.etl.partners import PartnerFileError, parse_partner_file

router = APIRouter(prefix="/api/admin/etl", tags=["admin-etl"])


# ---------------------------------------------------------------------------
# Pydantic schemas
# ---------------------------------------------------------------------------


class UploadResult(BaseModel):
    """Результат одного файла в batch-загрузке."""

    filename: str
    detected_channel: str | None
    detected_type: str | None
    upload_id: int | None
    ok: bool
    error: str | None = None
    rows_total: int = 0
    rows_kept: int = 0
    rows_garbage: int = 0
    rows_aliased: int = 0
    week_min: int | None = None
    week_max: int | None = None
    missing_devices_count: int = 0
    missing_shops_count: int = 0
    channel_mismatch: bool = False
    channel_distinct_values: list[str] = []
    warnings: list[str] = []
    size_bytes: int = 0
    compressed_size_bytes: int = 0
    # Только для master-mappings (channel='MAP'): что даст применение.
    mapping_new: int | None = None
    mapping_changed: int | None = None
    mapping_gone: int | None = None


class UploadListItem(BaseModel):
    id: int
    channel: str
    file_type: str
    original_filename: str
    raw_size_bytes: int
    compressed_size_bytes: int
    uploaded_at: datetime
    uploaded_by_email: str | None
    rows_total: int | None
    rows_kept: int | None
    week_min: int | None
    week_max: int | None
    missing_devices_count: int | None
    missing_shops_count: int | None
    applied: bool
    applied_at: datetime | None
    applied_by_email: str | None
    has_error: bool


class UploadDetail(UploadListItem):
    validation_json: dict | None
    apply_log: str | None
    notes: str | None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _map_stat(report: dict, key: str) -> int | None:
    """Число из блока diff-а master-mapping. None для обычных CSV фактов."""
    block = report.get("mapping")
    if not isinstance(block, dict):
        return None
    value = block.get(key)
    return int(value) if value is not None else None


def _to_list_item(u: EtlUpload) -> UploadListItem:
    has_error = bool(
        (u.validation_json or {}).get("error")
        if isinstance(u.validation_json, dict)
        else False
    )
    return UploadListItem(
        id=u.id,
        channel=u.channel,
        file_type=u.file_type,
        original_filename=u.original_filename,
        raw_size_bytes=u.raw_size_bytes,
        compressed_size_bytes=u.compressed_size_bytes,
        uploaded_at=u.uploaded_at,
        uploaded_by_email=u.uploaded_by.email if u.uploaded_by else None,
        rows_total=u.rows_total,
        rows_kept=u.rows_kept,
        week_min=u.week_min,
        week_max=u.week_max,
        missing_devices_count=u.missing_devices_count,
        missing_shops_count=u.missing_shops_count,
        applied=u.applied,
        applied_at=u.applied_at,
        applied_by_email=u.applied_by.email if u.applied_by else None,
        has_error=has_error,
    )


# ---------------------------------------------------------------------------
# Helper: общий код для upload_files и uploads-from-disk
# ---------------------------------------------------------------------------


async def _ingest_raw_bytes(
    raw_bytes: bytes,
    filename: str,
    user_id: int,
    db: Session,
    t_read_sec: float = 0.0,
) -> list[UploadResult]:
    """Прогоняет уже считанные bytes через parse + gzip + INSERT в etl_uploads.
    Возвращает UploadResult на каждую запись (исходный файл партнёра даёт
    1–2: продажи и остатки). НЕ коммитит — это делает caller.

    Тяжёлая работа (parse_and_validate, gzip.compress) уходит в threadpool
    чтобы не блокировать event loop на минуты для 150MB файлов.

    Если raw_bytes начинаются с gzip-magic (0x1f 0x8b) — распаковываем
    прозрачно. Это позволяет фронту жать большие файлы перед отправкой,
    обходя 100MB-лимит Cloudflare Tunnel, не меняя API.
    """
    t_gunzip_sec = 0.0
    if len(raw_bytes) >= 2 and raw_bytes[0] == 0x1F and raw_bytes[1] == 0x8B:
        t = time.perf_counter()
        raw_bytes = await asyncio.to_thread(gzip.decompress, raw_bytes)
        t_gunzip_sec = time.perf_counter() - t

    size_bytes = len(raw_bytes)

    # Master-mappings (shop_map.xlsx / device_map.xlsx) — своя ветка: другой
    # разбор, другой предпросмотр, и применение пересевает справочник, а не
    # грузит факты. Канал у них общий-заглушка 'MAP'.
    mapping_kind = detect_mapping_from_filename(filename)

    if mapping_kind:
        channel, file_type = MAPPING_CHANNEL, mapping_kind
        t_parse = time.perf_counter()
        report = await asyncio.to_thread(validate_mapping, raw_bytes, mapping_kind, db)
        t_parse_sec = time.perf_counter() - t_parse
    else:
        detected = detect_from_filename(filename)
        if detected is None and filename.lower().endswith((".xlsx", ".xls")):
            return await _ingest_partner_file(
                raw_bytes, filename, user_id, db, t_read_sec, t_gunzip_sec)
        if detected is None:
            return [UploadResult(
                filename=filename,
                detected_channel=None,
                detected_type=None,
                upload_id=None,
                ok=False,
                error=(
                    f"Не могу определить канал и тип по имени файла. "
                    f"Ожидаю исходный Excel-файл партнёра, "
                    f"Nova{{SO|Stock|IHS}}_{{MM|TD|SU|EV|BEE|KC|AlS}}_*.csv "
                    f"или shop_map*.xlsx / device_map*.xlsx для справочников"
                ),
                size_bytes=size_bytes,
            )]

        channel, file_type = detected

        # Validate (threadpool — отпускает event loop)
        t_parse = time.perf_counter()
        report = await asyncio.to_thread(
            parse_and_validate, raw_bytes, channel, file_type, db
        )
        t_parse_sec = time.perf_counter() - t_parse

    return [await _store_upload(
        raw_bytes, filename, channel, file_type, report, user_id, db,
        {"read_sec": t_read_sec, "gunzip_sec": t_gunzip_sec, "parse_sec": t_parse_sec},
    )]


async def _ingest_partner_file(
    content: bytes,
    filename: str,
    user_id: int,
    db: Session,
    t_read_sec: float,
    t_gunzip_sec: float,
) -> list[UploadResult]:
    """Исходный файл партнёра → RAW за неделю → обычная валидация и запись.
    Такая запись помечена replace='weeks': применение удаляет из фактов только
    недели из файла, а не всю историю канала."""
    t_parse = time.perf_counter()
    try:
        parsed = await asyncio.to_thread(parse_partner_file, content, filename)
    except PartnerFileError as e:
        return [UploadResult(
            filename=filename, detected_channel=None, detected_type=None,
            upload_id=None, ok=False, error=str(e), size_bytes=len(content),
        )]
    t_parse_sec = time.perf_counter() - t_parse

    results: list[UploadResult] = []
    for file_type, df in parsed.frames.items():
        t = time.perf_counter()
        csv_bytes = df.to_csv(index=False).encode("utf-8")
        report = await asyncio.to_thread(
            parse_and_validate, csv_bytes, parsed.channel, file_type, db
        )
        report = dict(report)
        report["replace"] = "weeks"
        report["source"] = {"filename": filename, "kind": parsed.kind}
        weeks = sorted({int(w["week_key"]) for w in report.get("weeks") or []})
        if weeks:
            shown = ", ".join(f"W{w % 100}" for w in weeks[-3:])
            more = f" и ещё {len(weeks) - 3}" if len(weeks) > 3 else ""
            report["warnings"] = [
                f"{parsed.kind}: заменит в фактах только {shown}{more} {weeks[-1] // 100} года, "
                f"остальная история канала останется",
                *parsed.warnings,
                *(report.get("warnings") or []),
            ]
        results.append(await _store_upload(
            csv_bytes, filename, parsed.channel, file_type, report, user_id, db,
            {"read_sec": t_read_sec, "gunzip_sec": t_gunzip_sec,
             "parse_sec": t_parse_sec + time.perf_counter() - t},
        ))
    return results


async def _store_upload(
    raw_bytes: bytes,
    filename: str,
    channel: str,
    file_type: str,
    report: dict,
    user_id: int,
    db: Session,
    timing: dict,
) -> UploadResult:
    """gzip + INSERT в etl_uploads + ответ для предпросмотра."""
    size_bytes = len(raw_bytes)

    # Gzip level=1 (быстрый). Размер +15% против level=6, но bytea
    # в Postgres TOAST'ится автоматически — пофиг на размер.
    t_gz = time.perf_counter()
    compressed = await asyncio.to_thread(gzip.compress, raw_bytes, 1)
    t_gz_sec = time.perf_counter() - t_gz

    report = dict(report)
    report["_timing"] = {
        **{k: round(v, 2) for k, v in timing.items()},
        "gzip_sec": round(t_gz_sec, 2),
        "size_mb": round(size_bytes / 1024 / 1024, 1),
    }

    upload_row = EtlUpload(
        channel=channel,
        file_type=file_type,
        original_filename=filename,
        raw_csv_gz=compressed,
        raw_size_bytes=size_bytes,
        compressed_size_bytes=len(compressed),
        uploaded_by_user_id=user_id,
        rows_total=report.get("rows_total"),
        rows_kept=report.get("rows_kept"),
        rows_garbage=report.get("rows_garbage"),
        rows_aliased=report.get("rows_aliased"),
        week_min=report.get("week_min"),
        week_max=report.get("week_max"),
        missing_devices_count=report.get("missing_devices_count"),
        missing_shops_count=report.get("missing_shops_count"),
        validation_json=dict(report),
        applied=False,
    )
    db.add(upload_row)
    db.flush()  # получить id

    return UploadResult(
        filename=filename,
        detected_channel=channel,
        detected_type=file_type,
        upload_id=upload_row.id,
        ok=bool(report.get("ok")),
        error=report.get("error"),
        rows_total=int(report.get("rows_total") or 0),
        rows_kept=int(report.get("rows_kept") or 0),
        rows_garbage=int(report.get("rows_garbage") or 0),
        rows_aliased=int(report.get("rows_aliased") or 0),
        week_min=report.get("week_min"),
        week_max=report.get("week_max"),
        missing_devices_count=int(report.get("missing_devices_count") or 0),
        missing_shops_count=int(report.get("missing_shops_count") or 0),
        channel_mismatch=bool(report.get("channel_mismatch")),
        channel_distinct_values=list(report.get("channel_distinct_values") or []),
        warnings=list(report.get("warnings") or []),
        size_bytes=size_bytes,
        compressed_size_bytes=len(compressed),
        mapping_new=_map_stat(report, "new_count"),
        mapping_changed=_map_stat(report, "changed_count"),
        mapping_gone=_map_stat(report, "gone_count"),
    )


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@router.post("/uploads", response_model=list[UploadResult])
async def upload_files(
    files: list[UploadFile] = File(...),
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[UploadResult]:
    """Batch-upload через HTTP multipart.

    Фронт сам жмёт большие файлы в gzip перед отправкой (CompressionStream),
    backend прозрачно распаковывает по magic bytes. Это позволяет проталкивать
    150MB CSV (≈15MB gz) через Cloudflare Tunnel с его 100MB-лимитом.
    """
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Не передано ни одного файла")

    results: list[UploadResult] = []
    for upload in files:
        filename = upload.filename or "<unnamed>"
        t_read = time.perf_counter()
        raw_bytes = await upload.read()
        t_read_sec = time.perf_counter() - t_read
        results.extend(await _ingest_raw_bytes(raw_bytes, filename, user.id, db, t_read_sec))

    db.commit()
    return results


@router.get("/uploads", response_model=list[UploadListItem])
def list_uploads(
    channel: str | None = None,
    file_type: str | None = None,
    limit: int = 100,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[UploadListItem]:
    q = (
        select(EtlUpload)
        .options(
            joinedload(EtlUpload.uploaded_by),
            joinedload(EtlUpload.applied_by),
        )
        .order_by(desc(EtlUpload.uploaded_at))
        .limit(min(max(1, limit), 500))
    )
    if channel:
        q = q.where(EtlUpload.channel == channel)
    if file_type:
        q = q.where(EtlUpload.file_type == file_type)
    rows = db.execute(q).scalars().all()
    return [_to_list_item(r) for r in rows]


@router.get("/uploads/{upload_id}", response_model=UploadDetail)
def get_upload(
    upload_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> UploadDetail:
    u = db.execute(
        select(EtlUpload)
        .options(
            joinedload(EtlUpload.uploaded_by),
            joinedload(EtlUpload.applied_by),
        )
        .where(EtlUpload.id == upload_id)
    ).scalar_one_or_none()
    if not u:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Upload не найден")
    base = _to_list_item(u)
    return UploadDetail(
        **base.model_dump(),
        validation_json=u.validation_json,
        apply_log=u.apply_log,
        notes=u.notes,
    )


@router.get("/uploads/{upload_id}/download")
def download_upload(
    upload_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    u = db.execute(
        select(EtlUpload).where(EtlUpload.id == upload_id)
    ).scalar_one_or_none()
    if not u:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Upload не найден")

    decompressed = gzip.decompress(u.raw_csv_gz)

    def iter_bytes():
        yield decompressed

    # Справочники — xlsx, факты — csv: с text/csv браузер сохранял бы книгу
    # Excel как текст. Из исходного файла партнёра хранится уже RAW csv.
    from_partner = (u.validation_json or {}).get("replace") == "weeks"
    is_xlsx = u.original_filename.lower().endswith(".xlsx") and not from_partner
    name = (f"Nova{u.file_type}_{u.channel}_{u.week_min}-{u.week_max}.csv"
            if from_partner else u.original_filename)
    return StreamingResponse(
        iter_bytes(),
        media_type=(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            if is_xlsx
            else "text/csv"
        ),
        headers={
            # filename* — имена партнёров по-русски, а заголовок только latin-1
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
            "Content-Length": str(len(decompressed)),
        },
    )


class ApplyResult(BaseModel):
    upload_id: int
    ok: bool
    table: str | None = None
    deleted_rows: int = 0
    inserted_rows: int = 0
    created_shops: int = 0
    elapsed_seconds: float = 0
    error: str | None = None
    log: str | None = None


# ── Фоновое применение ────────────────────────────────────────────────────
# Применение идёт в фоне, а не внутри HTTP-запроса: снимок pg_dump занимает
# ~70 с на текущей базе, плюс сам COPY — суммарно легко за 100 с, а Cloudflare
# рвёт соединение на сотой секунде (524). Работа при этом доходила до конца, и
# админ видел ошибку там, где всё применилось — с риском нажать «применить»
# второй раз. Теперь запрос только ставит задачу, страница опрашивает статус.

_apply_state: dict = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "total": 0,
    "done": 0,
    "current": None,      # id файла, который применяется сейчас
    "queue": [],          # id, ожидающие своей очереди
    "results": [],        # list[ApplyResult] в виде dict
    "error": None,        # фатальная ошибка самой задачи (не отдельного файла)
}
_apply_lock = threading.Lock()


def _apply_worker(user_id: int, snapshot_reason: str) -> None:
    """Применяет файлы из очереди. Каждый файл — своя транзакция: ошибка одного
    не катит остальные. Факты перед удалением сохраняют копию удаляемых строк
    (loader._backup_rows) — pg_dump всей базы больше не снимается: на 2.5 ГБ он
    не укладывался в таймаут и только добавлял 2 минуты к каждому применению.
    pg_dump остался для справочников (shop_map чистит shop_staff_history).
    Очередь можно пополнять на ходу: пока воркер жив, добавленные файлы
    подхватываются им же — админу не нужно ждать конца одной загрузки,
    чтобы поставить следующую (типичный случай: продажи + стоки подряд)."""
    db = SessionLocal()
    try:
        while True:
            with _apply_lock:
                if not _apply_state["queue"]:
                    # Выход и снятие флага — под одним локом с проверкой:
                    # иначе запрос между ними решил бы, что воркер ещё жив,
                    # и его файл остался бы в очереди навсегда.
                    _apply_state["running"] = False
                    _apply_state["current"] = None
                    _apply_state["finished_at"] = datetime.now(timezone.utc).isoformat()
                    break
                uid = _apply_state["queue"].pop(0)
                _apply_state["current"] = uid
            u = db.execute(
                select(EtlUpload).where(EtlUpload.id == uid)
            ).scalar_one_or_none()
            if u is None:
                res = {"upload_id": uid, "ok": False, "error": "Upload не найден"}
            else:
                if u.channel == MAPPING_CHANNEL:
                    snapshot_db(f"{snapshot_reason}-map-{uid}")
                try:
                    r = apply_upload(db, u, applied_by_user_id=user_id)
                    db.commit()
                    res = {
                        "upload_id": uid, "ok": True, "table": r["table"],
                        "deleted_rows": r["deleted_rows"],
                        "inserted_rows": r["inserted_rows"],
                        "created_shops": r["created_shops"],
                        "elapsed_seconds": r["elapsed_seconds"],
                        "log": r["log"],
                    }
                except Exception as e:  # noqa: BLE001
                    db.rollback()
                    res = {"upload_id": uid, "ok": False, "error": str(e)}
            with _apply_lock:
                _apply_state["results"].append(res)
                _apply_state["done"] += 1
    except Exception as e:  # noqa: BLE001
        with _apply_lock:
            _apply_state["error"] = str(e)
            _apply_state["running"] = False
            _apply_state["current"] = None
            _apply_state["queue"] = []
            _apply_state["finished_at"] = datetime.now(timezone.utc).isoformat()
    finally:
        db.close()


def _start_apply(upload_ids: list[int], user_id: int, reason: str) -> bool:
    """Ставит файлы в очередь применения. Возвращает True, если попали в уже
    идущую пачку (тогда своего pg_dump не будет — снимок уже снят), False —
    если запущена новая."""
    with _apply_lock:
        if _apply_state["running"]:
            _apply_state["queue"].extend(upload_ids)
            _apply_state["total"] += len(upload_ids)
            return True
        _apply_state.update(
            running=True,
            started_at=datetime.now(timezone.utc).isoformat(),
            finished_at=None,
            total=len(upload_ids),
            done=0,
            current=None,
            queue=list(upload_ids),
            results=[],
            error=None,
        )
    threading.Thread(
        target=_apply_worker, args=(user_id, reason), daemon=True
    ).start()
    return False


# Пакетное «применить все» берёт только свежие загрузки. Среди неприменённых
# годами лежат старые файлы (их когда-то загрузили и осознанно не применили);
# apply делает DELETE WHERE channel=X + COPY, поэтому такой файл откатил бы
# канал на данные прошлого года. Старое применяется только поимённо.
APPLY_ALL_MAX_AGE_DAYS = 14


class ApplyStarted(BaseModel):
    started: bool
    upload_ids: list[int]
    # True — файл добавлен к уже идущему применению (не отказ, просто очередь)
    queued: bool = False
    # Неприменённые, но слишком старые для пакетного запуска — их пропустили.
    skipped_stale: list[int] = []


class ApplyStatus(BaseModel):
    running: bool
    started_at: str | None = None
    finished_at: str | None = None
    total: int = 0
    done: int = 0
    current: int | None = None
    queued: int = 0
    results: list[ApplyResult] = []
    error: str | None = None


@router.get("/apply-status", response_model=ApplyStatus)
def apply_status(_: User = Depends(require_admin)) -> ApplyStatus:
    """Состояние фонового применения — страница опрашивает раз в пару секунд.

    Путь намеренно вне /uploads/: там уже есть GET /uploads/{upload_id}, и он
    перехватывал бы /uploads/apply-status (422 вместо статуса).
    """
    with _apply_lock:
        st = {**_apply_state, "queued": len(_apply_state["queue"])}
        st.pop("queue", None)
        return ApplyStatus(**{**st,
                              "results": [ApplyResult(**r) for r in st["results"]]})


@router.post("/uploads/{upload_id}/apply", response_model=ApplyStarted)
def apply_upload_endpoint(
    upload_id: int,
    force: bool = False,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ApplyStarted:
    """Ставит файл в очередь применения (DELETE WHERE channel=X + COPY).
    Проверки — синхронно, сама работа — в фоне (см. /uploads/apply-status).
    Если уже applied=True — требует ?force=true.
    """
    u = db.execute(
        select(EtlUpload).where(EtlUpload.id == upload_id)
    ).scalar_one_or_none()
    if not u:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Upload не найден")

    if u.applied and not force:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Upload #{u.id} уже применён ({u.applied_at}). "
            "Используйте force=true для повторного применения.",
        )

    # Если валидация изначально провалена — не пытаемся применять
    v = u.validation_json or {}
    if not v.get("ok"):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Этот upload не прошёл валидацию: {v.get('error') or 'unknown'}",
        )

    queued = _start_apply([u.id], user.id, f"apply-{u.channel}-{u.file_type}-{u.id}")
    return ApplyStarted(started=True, upload_ids=[u.id], queued=queued)


class ApplyPendingIn(BaseModel):
    """Тело запроса пачки. Объект, а не голый список: фронт шлёт `{}`, а с
    `list[int] | None` FastAPI ждал массив и отвечал 422."""

    upload_ids: list[int] | None = None


@router.post("/uploads/apply-pending", response_model=ApplyStarted)
def apply_all_pending(
    payload: ApplyPendingIn | None = None,
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ApplyStarted:
    """Ставит в очередь все неприменённые uploads (или указанные ID).
    Один pg_dump-снимок на всю пачку, дальше каждый файл — своя транзакция.
    Файлы, не прошедшие валидацию, отсеиваются сразу.
    """
    q = (
        select(EtlUpload)
        .where(EtlUpload.applied.is_(False))
        .order_by(EtlUpload.uploaded_at)
    )
    ids_filter = payload.upload_ids if payload else None
    if ids_filter:
        q = q.where(EtlUpload.id.in_(ids_filter))
    pending = [
        u for u in db.execute(q).scalars().all()
        if (u.validation_json or {}).get("ok")
    ]

    # Явно перечисленные id применяем как есть; без списка — только свежие.
    skipped: list[int] = []
    if not ids_filter:
        cutoff = datetime.now(timezone.utc) - timedelta(days=APPLY_ALL_MAX_AGE_DAYS)
        fresh: list[EtlUpload] = []
        for u in pending:
            uploaded = u.uploaded_at
            if uploaded is not None and uploaded.tzinfo is None:
                uploaded = uploaded.replace(tzinfo=timezone.utc)
            if uploaded is not None and uploaded >= cutoff:
                fresh.append(u)
            else:
                skipped.append(u.id)
        pending = fresh

    if not pending:
        return ApplyStarted(started=False, upload_ids=[], skipped_stale=skipped)

    ids = [u.id for u in pending]
    queued = _start_apply(ids, user.id, f"apply-batch-{len(ids)}files")
    return ApplyStarted(started=True, upload_ids=ids, skipped_stale=skipped, queued=queued)


@router.delete("/uploads/{upload_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_upload(
    upload_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> None:
    u = db.execute(
        select(EtlUpload).where(EtlUpload.id == upload_id)
    ).scalar_one_or_none()
    if not u:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Upload не найден")
    if u.applied:
        # Не блокируем удаление, но фиксируем в логе
        # (после удаления записи апплай-факт в БД уже остался — стирать его нельзя)
        pass
    db.delete(u)
    db.commit()


# ---------------------------------------------------------------------------
# Metadata: возможные каналы / file types — для UI селектов
# ---------------------------------------------------------------------------


@router.get("/metadata")
def metadata(_: User = Depends(require_admin)) -> dict:
    return {
        "channels": sorted(CANONICAL_CHANNELS),
        "file_types": list(FILE_TYPES),
    }
