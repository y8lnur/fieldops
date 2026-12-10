"""Master-mappings (shop_map / device_map) через ту же загрузку, что и факты.

Файл кидают на /app/admin/etl-uploads рядом с CSV фактов. Он попадает в
etl_uploads с channel='MAP', разбирается и показывает предпросмотр — что
появится, что изменится, чего в файле больше нет. В mappings-каталог и в
dim_shops / dim_devices ничего не уходит, пока не нажали «Применить».

Нормализацию берём из scripts.seed_dims, чтобы предпросмотр показывал ровно
то, что потом сделает пересев, а не свою параллельную версию правил.
"""
from __future__ import annotations

import gzip
import io
import re
import shutil
import threading
import time
from contextlib import redirect_stdout
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path

import pandas as pd
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.models import EtlUpload

# Канал-заглушка: у справочников канала нет, но колонка в etl_uploads общая.
MAPPING_CHANNEL = "MAP"

# file_type → имя файла в каталоге mappings
MAPPING_FILES: dict[str, str] = {
    "shop_map": "shop_map.xlsx",
    "device_map": "device_map.xlsx",
}

# Какую таблицу пересевает каждый файл (для отчёта о применении)
MAPPING_TABLES: dict[str, str] = {
    "shop_map": "dim_shops",
    "device_map": "dim_devices",
}

# shop_map.xlsx, shop_map_2026-08.xlsx, device_map (1).xlsx — всё подходит
_MAPPING_RE = re.compile(r"^(shop_map|device_map)\b.*\.xlsx$", re.IGNORECASE)

# Сколько примеров класть в отчёт (иначе JSON распухает на тысячах строк)
SAMPLE_LIMIT = 20


def mappings_dir() -> Path:
    """Каталог mappings читаем на каждый вызов: в тестах и на боксе settings
    подменяются, а модуль импортируется один раз."""
    return Path(settings.mappings_dir)


def detect_mapping_from_filename(filename: str) -> str | None:
    """`shop_map.xlsx` → 'shop_map'. None если это не master-mapping."""
    m = _MAPPING_RE.match(filename.strip())
    return m.group(1).lower() if m else None


# ---------------------------------------------------------------------------
# Разбор файла в нормализованные строки (та же логика, что в seed_dims)
# ---------------------------------------------------------------------------


def _shop_rows(raw_bytes: bytes) -> tuple[list[dict], int]:
    """→ (строки под dim_shops, сколько строк файла отброшено)."""
    from scripts.seed_dims import (
        CANONICAL_CHANNELS,
        CHANNEL_MAP,
        REGION_MAP,
        _str,
        normalize_su_name,
    )

    df = pd.read_excel(BytesIO(raw_bytes))
    total = len(df)
    absent = [c for c in ("Название магазина", "Канал") if c not in df.columns]
    if absent:
        raise ValueError(
            "В файле нет обязательных колонок: "
            + ", ".join(absent)
            + ". Нашёл: "
            + ", ".join(str(c) for c in df.columns[:12])
        )

    df = df.rename(
        columns={
            "Название магазина": "name",
            "Канал": "channel_raw",
            "Регион": "region_raw",
            "Related": "city",
            "Type": "type_",
            "RM": "rm",
            "CM": "cm",
        }
    )
    for col in ("region_raw", "city", "type_", "rm", "cm"):
        if col not in df.columns:
            df[col] = None

    df["channel"] = df["channel_raw"].map(CHANNEL_MAP)
    df = df[df["channel"].isin(CANONICAL_CHANNELS)].copy()
    df["region"] = df["region_raw"].replace(REGION_MAP)
    df["name"] = df["name"].astype(str).str.strip()
    df = df[df["name"] != ""]
    df["name"] = df.apply(lambda r: normalize_su_name(r["channel"], r["name"]), axis=1)
    df = df.drop_duplicates(subset=["name", "channel"], keep="first")

    rows = [
        {
            "name": r["name"],
            "channel": r["channel"],
            "region": _str(r["region"]),
            "city": _str(r["city"]),
            "type": _str(r["type_"]),
        }
        for _, r in df.iterrows()
    ]
    return rows, total - len(rows)


def _device_rows(raw_bytes: bytes) -> tuple[list[dict], int, list[str]]:
    """→ (строки под dim_devices, сколько отброшено, предупреждения).

    Series/Price подмешиваются из device_series.xlsx, который лежит в
    каталоге mappings и отдельно не заливается."""
    from scripts.seed_dims import _str, normalize_device_name

    warns: list[str] = []
    dm = pd.read_excel(BytesIO(raw_bytes))
    total = len(dm)
    absent = [c for c in ("Model", "Color") if c not in dm.columns]
    if absent:
        raise ValueError(
            "В файле нет обязательных колонок: "
            + ", ".join(absent)
            + ". Нашёл: "
            + ", ".join(str(c) for c in dm.columns[:12])
        )

    ds_path = mappings_dir() / "device_series.xlsx"
    if ds_path.exists() and "Short" in dm.columns:
        ds = pd.read_excel(ds_path)
        ds = ds.dropna(subset=["SP"]).drop_duplicates(subset=["SP"], keep="first")
        merged = dm.merge(
            ds[["SP", "Price", "Series"]].rename(columns={"SP": "Short"}),
            on="Short",
            how="left",
            validate="many_to_one",
        )
    else:
        if not ds_path.exists():
            warns.append(
                "device_series.xlsx не найден в каталоге mappings — серия и "
                "прайс-бенд останутся пустыми."
            )
        else:
            warns.append(
                "В файле нет колонки Short — серию и прайс-бенд подтянуть "
                "неоткуда, останутся пустыми."
            )
        merged = dm.copy()
        merged["Price"] = None
        merged["Series"] = None

    merged["Model"] = merged["Model"].astype(str).str.strip().map(normalize_device_name)
    merged["Color"] = merged["Color"].fillna("-").astype(str).str.strip()
    merged = merged[merged["Model"] != ""]
    merged = merged.drop_duplicates(subset=["Model", "Color"], keep="first")

    rows = [
        {
            "model": r["Model"],
            "color": r["Color"],
            "short": _str(r.get("Short")),
            "product": _str(r.get("Product")),
            "series": _str(r.get("Series")),
            "price_band": _str(r.get("Price")),
        }
        for _, r in merged.iterrows()
    ]
    return rows, total - len(rows), warns


# ---------------------------------------------------------------------------
# Предпросмотр: чем файл отличается от того, что сейчас в БД
# ---------------------------------------------------------------------------


def _diff(
    file_rows: list[dict],
    db_rows: dict[tuple, dict],
    key_fields: tuple[str, ...],
    compare_fields: tuple[str, ...],
) -> dict:
    """Сравнивает строки файла с текущим состоянием справочника."""
    new: list[str] = []
    changed: list[str] = []
    seen: set[tuple] = set()

    for r in file_rows:
        key = tuple(r[k] for k in key_fields)
        seen.add(key)
        cur = db_rows.get(key)
        label = " · ".join(str(x) for x in key)
        if cur is None:
            new.append(label)
            continue
        diffs = [
            f + ": " + str(cur.get(f) or "—") + " → " + str(r.get(f) or "—")
            for f in compare_fields
            if (cur.get(f) or None) != (r.get(f) or None)
        ]
        if diffs:
            changed.append(label + " (" + "; ".join(diffs) + ")")

    gone = [" · ".join(str(x) for x in key) for key in db_rows if key not in seen]
    return {
        "new_count": len(new),
        "changed_count": len(changed),
        "gone_count": len(gone),
        "new_sample": sorted(new)[:SAMPLE_LIMIT],
        "changed_sample": sorted(changed)[:SAMPLE_LIMIT],
        "gone_sample": sorted(gone)[:SAMPLE_LIMIT],
    }


def _shops_in_db(db: Session) -> dict[tuple, dict]:
    rows = (
        db.execute(text("SELECT name, channel, region, city, type FROM dim_shops"))
        .mappings()
        .all()
    )
    return {(r["name"], r["channel"]): dict(r) for r in rows}


def _devices_in_db(db: Session) -> dict[tuple, dict]:
    rows = (
        db.execute(
            text(
                "SELECT model, color, short, product, series, price_band "
                "FROM dim_devices"
            )
        )
        .mappings()
        .all()
    )
    return {(r["model"], r["color"]): dict(r) for r in rows}


# ---------------------------------------------------------------------------
# Дописывание строк в master-файлы (разметка новых девайсов из интерфейса)
# ---------------------------------------------------------------------------

_append_lock = threading.Lock()


def append_rows(filename: str, rows: list[dict], counter_col: bool = False) -> str | None:
    """Дописывает строки в конец xlsx из каталога mappings, сохраняя всё
    остальное в файле как было. Колонки ищем по заголовку первой строки.
    Старый файл кладём в _backups/. counter_col — заполнить безымянную первую
    колонку следующим номером (так устроен device_series.xlsx).
    → имя бэкапа (или None, если файла не было — тогда он не создаётся)."""
    import openpyxl

    target = mappings_dir() / filename
    if not rows:
        return None
    if not target.exists():
        raise FileNotFoundError(f"{filename} не найден в каталоге mappings")

    with _append_lock:
        backup_dir = target.parent / "_backups"
        backup_dir.mkdir(exist_ok=True)
        stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
        backup = backup_dir / (target.stem + "_" + stamp + target.suffix)
        shutil.copy2(target, backup)

        wb = openpyxl.load_workbook(target)
        ws = wb.worksheets[0]
        header = {
            str(c.value).strip(): c.column
            for c in ws[1]
            if c.value is not None and str(c.value).strip()
        }
        missing = {k for r in rows for k in r} - header.keys()
        if missing:
            raise ValueError(f"В {filename} нет колонок: {', '.join(sorted(missing))}")

        # Последняя строка с данными: у device_series в хвосте ~1.4k строк, где
        # заполнен только номер, ws.max_row на них не годится
        data_cols = {header[k] for r in rows for k in r}
        last = 1
        for row in ws.iter_rows(min_row=2):
            if any(c.value not in (None, "") for c in row if c.column in data_cols):
                last = row[0].row
        counter = None
        if counter_col:
            prev = ws.cell(row=last, column=1).value
            counter = int(prev) + 1 if isinstance(prev, (int, float)) else last

        for i, r in enumerate(rows, start=1):
            for key, val in r.items():
                ws.cell(row=last + i, column=header[key], value=val)
            if counter is not None:
                ws.cell(row=last + i, column=1, value=counter)
                counter += 1
        try:
            wb.save(target)
        except Exception:
            shutil.copy2(backup, target)
            raise
        return backup.name


def validate_mapping(raw_bytes: bytes, kind: str, db: Session) -> dict:
    """Отчёт-предпросмотр для master-mapping. В БД и на диск ничего не пишет."""
    report: dict = {
        "ok": False,
        "error": None,
        "kind": kind,
        "rows_total": 0,
        "rows_kept": 0,
        "rows_garbage": 0,
        "rows_aliased": 0,
        "week_min": None,
        "week_max": None,
        "missing_devices_count": 0,
        "missing_shops_count": 0,
        "warnings": [],
    }
    try:
        if kind == "shop_map":
            rows, dropped = _shop_rows(raw_bytes)
            diff = _diff(
                rows,
                _shops_in_db(db),
                key_fields=("name", "channel"),
                compare_fields=("region", "city", "type"),
            )
        elif kind == "device_map":
            rows, dropped, warns = _device_rows(raw_bytes)
            report["warnings"].extend(warns)
            diff = _diff(
                rows,
                _devices_in_db(db),
                key_fields=("model", "color"),
                compare_fields=("short", "product", "series", "price_band"),
            )
        else:
            report["error"] = "Неизвестный тип mapping: " + str(kind)
            return report
    except Exception as e:  # noqa: BLE001
        report["error"] = str(e)
        return report

    report.update(
        rows_total=len(rows) + dropped,
        rows_kept=len(rows),
        rows_garbage=dropped,
        mapping=diff,
    )
    if not rows:
        report["error"] = "После нормализации не осталось ни одной строки"
        return report

    report["ok"] = True
    if diff["gone_count"]:
        report["warnings"].append(
            str(diff["gone_count"])
            + " записей есть в базе, но нет в файле — они останутся как есть "
            "(пересев обновляет и добавляет, но не удаляет)."
        )
    if kind == "shop_map":
        report["warnings"].append(
            "Применение перезаполнит shop_staff_history из колонок RM/CM: "
            "правки привязки сотрудников, сделанные в интерфейсе, откатятся."
        )
    return report


# ---------------------------------------------------------------------------
# Применение
# ---------------------------------------------------------------------------


def apply_mapping(db: Session, upload: EtlUpload, applied_by_user_id: int) -> dict:
    """Кладёт файл в каталог mappings (со снимком старого в _backups) и
    пересевает нужный справочник. Пересев идёт в транзакции caller-а: если она
    откатится, файл на диске мы вернём из бэкапа сами."""
    t_start = time.perf_counter()
    log_lines: list[str] = []

    def log(msg: str) -> None:
        log_lines.append(msg)

    kind = upload.file_type
    if kind not in MAPPING_FILES:
        raise ValueError("Неизвестный тип mapping: " + str(kind))

    log(
        "=== apply upload #"
        + str(upload.id)
        + ": mapping/"
        + kind
        + " "
        + upload.original_filename
        + " ==="
    )

    raw_bytes = gzip.decompress(upload.raw_csv_gz)
    target = mappings_dir() / MAPPING_FILES[kind]
    target.parent.mkdir(parents=True, exist_ok=True)

    backup_dir = target.parent / "_backups"
    backup_dir.mkdir(exist_ok=True)
    backup: Path | None = None
    if target.exists():
        stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
        backup = backup_dir / (target.stem + "_" + stamp + target.suffix)
        shutil.copy2(target, backup)
        log("старый " + target.name + " сохранён в _backups/" + backup.name)

    target.write_bytes(raw_bytes)
    log("записан " + str(target) + " (" + format(len(raw_bytes), ",") + " bytes)")

    # Пересев — тем же кодом, что и кнопка «Пересеять dims», чтобы файл и
    # справочник не разъезжались. stdout скрипта забираем в лог применения.
    from scripts.seed_dims import seed_dim_devices, seed_dim_shops

    seeder = seed_dim_shops if kind == "shop_map" else seed_dim_devices
    buf = io.StringIO()
    try:
        with redirect_stdout(buf):
            seeder(db)
    except Exception:
        # БД откатит caller; возвращаем на диск то, что там лежало
        if backup is not None:
            shutil.copy2(backup, target)
            log("ОШИБКА пересева — файл возвращён из _backups/" + backup.name)
        raise
    for line in buf.getvalue().splitlines():
        if line.strip():
            log(line.strip())

    upload.applied = True
    upload.applied_at = datetime.now(timezone.utc)
    upload.applied_by_user_id = applied_by_user_id

    total = time.perf_counter() - t_start
    log("=== DONE in " + format(total, ".1f") + "s ===")
    upload.apply_log = "\n".join(log_lines)

    return {
        "ok": True,
        "table": MAPPING_TABLES[kind],
        "deleted_rows": 0,
        "inserted_rows": int(upload.rows_kept or 0),
        "created_shops": 0,
        "elapsed_seconds": round(total, 2),
        "log": upload.apply_log,
    }
