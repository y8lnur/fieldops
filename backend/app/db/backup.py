"""Snapshot БД через pg_dump перед опасными операциями (apply ETL, dedupe).

Не критично если упадёт — apply должен пройти даже если бэкап не сделался,
ошибка пишется в лог. Daily-задача всё равно снимает ежедневный бэкап в 03:00
(Windows-планировщик на боксе, cron на VPS), так что страховка двойная.

Кроссплатформенно: каталог берётся из settings.backup_dir, параметры БД — из
settings.database_url (не дублируем креды в коде), pg_dump ищется по
settings.pg_dump_path → PATH → стандартная установка Windows.
"""
from __future__ import annotations

import gzip
import logging
import os
import shutil
import subprocess
from datetime import datetime
from pathlib import Path

from app.core.config import settings

logger = logging.getLogger(__name__)

# Куда Postgres ставится на Windows-боксе — последний фолбэк, если pg_dump не
# задан явно и его нет в PATH (в контейнере он всегда в PATH).
_WINDOWS_PG_DUMP = r"C:\Program Files\PostgreSQL\16\bin\pg_dump.exe"


def find_pg_dump() -> str | None:
    """Путь к pg_dump: явная настройка → PATH → стандартный путь Windows."""
    if settings.pg_dump_path and Path(settings.pg_dump_path).exists():
        return settings.pg_dump_path
    found = shutil.which("pg_dump")
    if found:
        return found
    return _WINDOWS_PG_DUMP if Path(_WINDOWS_PG_DUMP).exists() else None


def snapshot_db(reason: str, tables: list[str] | None = None) -> Path | None:
    """Снимает pg_dump в <backup_dir>/fieldops_pre-{reason}_<ts>.sql.gz.

    tables — снять только эти таблицы (секунды вместо ~2 мин на всю базу 1.3 ГБ);
    так делаем перед пересевом справочников, которые трогают только dim_*.

    Возвращает путь к gz-файлу или None если что-то пошло не так.
    Не бросает исключения — caller продолжает работу даже если бэкап не вышел.
    """
    sql_path: Path | None = None
    try:
        backup_dir = Path(settings.backup_dir)
        backup_dir.mkdir(parents=True, exist_ok=True)
        pg_dump = find_pg_dump()
        if not pg_dump:
            logger.warning(
                "pg_dump не найден (settings.pg_dump_path / PATH) — снапшот пропущен"
            )
            return None

        conn = settings.pg_conn
        stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
        safe_reason = "".join(c if c.isalnum() or c in "-_" else "_" for c in reason)[:40]
        part = "_tables" if tables else ""
        sql_path = backup_dir / f"fieldops_pre-{safe_reason}{part}_{stamp}.sql"
        gz_path = sql_path.with_suffix(".sql.gz")

        # Копируем текущее окружение и добавляем PGPASSWORD — иначе на Windows
        # subprocess теряет PATH и системные dns-настройки, pg_dump не может
        # резолвить localhost.
        env = os.environ.copy()
        if conn["password"]:
            env["PGPASSWORD"] = conn["password"]
        result = subprocess.run(
            [
                pg_dump,
                "-U", conn["user"],
                "-h", conn["host"],
                "-p", conn["port"],
                "-d", conn["dbname"],
                "-Fp",
                "-f", str(sql_path),
                *[a for t in (tables or []) for a in ("-t", t)],
            ],
            env=env,
            capture_output=True,
            text=True,
            timeout=60 if tables else 300,  # вся база снимается ~1.5–2 мин
        )
        if result.returncode != 0:
            logger.warning(
                "pg_dump failed (rc=%s): %s",
                result.returncode,
                result.stderr.strip()[:500],
            )
            sql_path.unlink(missing_ok=True)
            return None

        # Gzip
        with open(sql_path, "rb") as src, gzip.open(gz_path, "wb", compresslevel=6) as dst:
            shutil.copyfileobj(src, dst)
        sql_path.unlink(missing_ok=True)

        size_mb = gz_path.stat().st_size / (1024 * 1024)
        logger.info("snapshot created: %s (%.1f MB)", gz_path.name, size_mb)
        return gz_path
    except Exception as exc:  # noqa: BLE001
        # Таймаут pg_dump оставлял недописанный .sql на гигабайты
        if sql_path is not None:
            sql_path.unlink(missing_ok=True)
        logger.warning("snapshot_db('%s') failed: %s", reason, exc)
        return None
