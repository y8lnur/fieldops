"""Apply: запись нормализованного DataFrame в БД (DELETE WHERE channel + COPY).

Всё внутри одной транзакции на файл — если COPY упадёт, DELETE откатится
и старые данные канала останутся на месте.
"""
from __future__ import annotations

import gzip
import time
from datetime import datetime, timezone
from io import StringIO
from pathlib import Path

import pandas as pd
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.models import DimShop, EtlUpload
from app.etl.mappings import MAPPING_CHANNEL, apply_mapping
from app.etl.parser import CANONICAL_CHANNELS, normalize_df

# Какая таблица за какой file_type
TABLE_BY_TYPE = {
    "SO": "fact_sales_out",
    "Stock": "fact_stock",
    "IHS": "fact_ihs",
}

# Какие колонки COPY для каждого типа
COLUMNS_BY_TYPE = {
    "SO": ["week_key", "device_name", "shop_name", "channel", "qty"],
    "Stock": ["week_key", "device_name", "shop_name", "channel", "qty"],
    # qty → share_pct при COPY (rename в коде)
    "IHS": ["week_key", "shop_name", "channel", "share_pct"],
}

UNKNOWN_REGION = "Unknown"

# Копии удалённых при apply строк: <backup_dir>/etl/*.csv.gz, живут 30 дней.
ROWS_BACKUP_SUBDIR = "etl"
ROWS_BACKUP_KEEP_DAYS = 30


def _backup_rows(
    db: Session, table: str, where_sql: str, tag: str
) -> tuple[Path | None, int, str | None]:
    """Сохраняет строки, которые apply сейчас удалит, в gz-CSV (с шапкой).

    Заменяет pg_dump всей базы перед каждым apply: тот на 2.5 ГБ не укладывался
    в свой таймаут (120 с), копия не получалась, а применение всё равно ждало
    эти 2 минуты. Вернуть данные: удалить строки той же выборки и
    COPY {table} FROM этот файл (FORMAT csv, HEADER) — все колонки, вместе с id.
    where_sql — уже готовое условие (значения проверены вызывающим кодом).
    Возвращает (файл, строк, ошибка). Ошибка копии не роняет apply — как и
    раньше со снимком."""
    path: Path | None = None
    # Точка сохранения: упавший COPY иначе «ломает» всю транзакцию apply
    savepoint = db.begin_nested()
    try:
        d = Path(settings.backup_dir) / ROWS_BACKUP_SUBDIR
        d.mkdir(parents=True, exist_ok=True)
        cutoff = datetime.now().timestamp() - ROWS_BACKUP_KEEP_DAYS * 86400
        for old in d.glob("*.csv.gz"):
            if old.stat().st_mtime < cutoff:
                old.unlink(missing_ok=True)
        path = d / f"{datetime.now():%Y-%m-%d_%H%M%S}_{tag}.csv.gz"
        cur = db.connection().connection.cursor()
        with gzip.open(path, "wb", compresslevel=1) as f, cur.copy(
            f"COPY (SELECT * FROM {table} WHERE {where_sql}) TO STDOUT WITH (FORMAT csv, HEADER)"
        ) as copy:
            for chunk in copy:
                f.write(chunk)
        savepoint.commit()
        return path, cur.rowcount, None
    except Exception as e:  # noqa: BLE001
        savepoint.rollback()
        if path is not None:
            path.unlink(missing_ok=True)
        return None, 0, str(e)


def _copy_df(
    db: Session,
    df: pd.DataFrame,
    table: str,
    columns: list[str],
    chunk: int = 200_000,
) -> None:
    """Bulk-COPY DataFrame в Postgres ЧЕРЕЗ СЕССИЮ — чтобы COPY был в той же
    транзакции что и DELETE и UPDATE upload.applied.

    NB: NaN в qty/share_pct рендерится pandas как пустая строка (na_rep="").
    В CSV-COPY дефолтный NULL = пустое незакавыченное поле — то что нам нужно.
    Поэтому НЕ нужно конвертировать qty в object dtype (это форсит
    Python-level iteration и сильно замедляет to_csv на 1M строк).
    """
    sa_conn = db.connection()
    raw_conn = sa_conn.connection  # psycopg3 connection через SQLAlchemy
    cur = raw_conn.cursor()
    sql = f"COPY {table} ({', '.join(columns)}) FROM STDIN WITH (FORMAT csv)"
    sub = df[columns]
    n = len(sub)
    with cur.copy(sql) as copy:
        for start in range(0, n, chunk):
            end = min(start + chunk, n)
            buf = StringIO()
            sub.iloc[start:end].to_csv(buf, header=False, index=False, na_rep="")
            copy.write(buf.getvalue())
            buf.close()
    # НЕ коммитим — это сделает caller через db.commit()


def _auto_create_missing_shops(
    db: Session, df: pd.DataFrame, channel: str
) -> int:
    """Находит (shop_name, channel) которых нет в dim_shops и создаёт с
    region=Unknown. Возвращает кол-во созданных."""
    if df.empty:
        return 0
    candidates = (
        df[["shop_name"]]
        .assign(shop_name=lambda x: x["shop_name"].astype(str).str.strip())
        .drop_duplicates()
    )
    existing = {
        r.name
        for r in db.execute(
            text("SELECT name FROM dim_shops WHERE channel = :ch"),
            {"ch": channel},
        ).all()
    }
    new_names = [
        n for n in candidates["shop_name"].tolist() if n and n not in existing
    ]
    if not new_names:
        return 0
    db.execute(
        text(
            """
            INSERT INTO dim_shops (name, channel, region)
            VALUES (:name, :ch, :rg)
            ON CONFLICT DO NOTHING
            """
        ),
        [{"name": n, "ch": channel, "rg": UNKNOWN_REGION} for n in new_names],
    )
    return len(new_names)


def apply_upload(db: Session, upload: EtlUpload, applied_by_user_id: int) -> dict:
    """Применяет один EtlUpload к БД. Возвращает summary dict.

    Шаги:
      1. Gunzip raw_csv_gz → bytes
      2. normalize_df(...) → cleaned DataFrame
      3. Auto-create missing shops в dim_shops с region=Unknown
      4. DELETE FROM fact_X WHERE channel=Y
         (для IHS: WHERE channel=Y AND set_by_user_id IS NULL;
          для исходного файла партнёра — только недели из файла)
      5. COPY новых данных
      6. Помечаем upload.applied=True

    Всё внутри одной транзакции. Если что-то падает → ROLLBACK,
    старые данные канала остаются на месте.
    """
    # Master-mappings (shop_map / device_map) — не факты: у них своя запись
    # файла в каталог mappings и пересев справочника.
    if upload.channel == MAPPING_CHANNEL:
        return apply_mapping(db, upload, applied_by_user_id)

    t_start = time.perf_counter()
    log_lines: list[str] = []

    def log(msg: str) -> None:
        log_lines.append(msg)

    log(f"=== apply upload #{upload.id}: {upload.channel}/{upload.file_type} "
        f"{upload.original_filename} ===")

    # 1. Gunzip
    raw_bytes = gzip.decompress(upload.raw_csv_gz)
    log(f"gunzip: {upload.compressed_size_bytes:,} -> {len(raw_bytes):,} bytes")

    # 2. Normalize
    t = time.perf_counter()
    df, report = normalize_df(
        raw_bytes=raw_bytes,
        expected_channel=upload.channel,
        file_type=upload.file_type,
        db=db,
    )
    if df is None or not report.get("ok"):
        err = report.get("error") or "Не удалось нормализовать"
        log(f"FAIL normalize: {err}")
        raise ValueError(err)
    log(
        f"normalize: rows_total={report['rows_total']:,}, "
        f"rows_kept={report['rows_kept']:,}, "
        f"rows_garbage={report['rows_garbage']:,}, "
        f"rows_aliased={report['rows_aliased']:,}  "
        f"({time.perf_counter() - t:.1f}s)"
    )

    # 3. Auto-create missing shops
    created_shops = _auto_create_missing_shops(db, df, upload.channel)
    if created_shops:
        log(f"dim_shops: создано {created_shops} новых магазинов (region=Unknown)")

    # 4. DELETE WHERE channel=X — вся история канала (RAW csv) или только
    #    недели из файла (исходный недельный файл партнёра).
    #    Условие собирается строкой: канал — из закрытого списка, недели — int;
    #    та же строка нужна для COPY-копии, где параметры не передать.
    table = TABLE_BY_TYPE[upload.file_type]
    if upload.channel not in CANONICAL_CHANNELS:
        raise ValueError(f"Неизвестный канал: {upload.channel}")
    where = f"channel = '{upload.channel}'"
    if (upload.validation_json or {}).get("replace") == "weeks":
        weeks = sorted(int(w) for w in df["week_key"].unique())
        where += f" AND week_key IN ({', '.join(map(str, weeks))})"
    if upload.file_type == "IHS":
        where += " AND set_by_user_id IS NULL"

    # 3b. Копия строк, которые сейчас удалим (вместо pg_dump всей базы)
    t = time.perf_counter()
    bpath, bcount, berr = _backup_rows(db, table, where, f"upload{upload.id}_{table}")
    log(f"backup: {bcount:,} rows -> {bpath.name if bpath else f'НЕ СОХРАНЕНО: {berr}'} "
        f"({time.perf_counter() - t:.1f}s)")

    t = time.perf_counter()
    result = db.execute(text(f"DELETE FROM {table} WHERE {where}"))
    deleted = result.rowcount
    log(f"DELETE FROM {table} WHERE {where}: {deleted:,} rows ({time.perf_counter() - t:.1f}s)")

    # 5. COPY
    # Готовим df под колонки таблицы IN-PLACE (без df.copy() на 1M+ строк).
    # NaN-обработка теперь в _copy_df через na_rep="" — НЕ конвертируем в object.
    if upload.file_type == "IHS":
        df.rename(columns={"qty": "share_pct"}, inplace=True)
    df["channel"] = upload.channel  # уже там, но на всякий

    columns = COLUMNS_BY_TYPE[upload.file_type]

    # Flush ORM-операций (создание dim_shops) перед COPY, иначе FK нарушится
    db.flush()

    t = time.perf_counter()
    _copy_df(db, df, table, columns)
    log(f"COPY {len(df):,} rows into {table}  ({time.perf_counter() - t:.1f}s)")

    # 6. Mark applied
    upload.applied = True
    upload.applied_at = datetime.now(timezone.utc)
    upload.applied_by_user_id = applied_by_user_id
    upload.apply_log = "\n".join(log_lines)

    total = time.perf_counter() - t_start
    log(f"=== DONE in {total:.1f}s ===")
    upload.apply_log = "\n".join(log_lines)

    return {
        "ok": True,
        "table": table,
        "deleted_rows": deleted,
        "inserted_rows": len(df),
        "created_shops": created_shops,
        "elapsed_seconds": round(total, 2),
        "log": upload.apply_log,
    }
