"""Cloudflare R2 — раздача файлов витрины (ролики/картинки) мимо нашего сервера.

Телефоны качают с https://media.example.com/<key> (публичный домен бакета), а не
с VPS: скачивания в R2 бесплатные, канал сервера не забивается. Ключ доступа —
только к бакету fieldops-showcase и только с IP VPS (deploy/.env: R2_*).
Не настроено (нет ключей, локальная разработка) — всё работает как раньше, с сервера.
"""
from __future__ import annotations

import logging
import os
import secrets
from functools import lru_cache
from pathlib import Path

log = logging.getLogger(__name__)


def enabled() -> bool:
    return all(os.environ.get(k) for k in ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY",
                                           "R2_ENDPOINT", "R2_BUCKET", "R2_PUBLIC_BASE"))


@lru_cache(maxsize=1)
def _client():
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=os.environ["R2_ENDPOINT"],
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        region_name="auto",
        # R2 не любит лишние контрольные суммы новых boto3 — считаем только когда обязательно
        config=Config(request_checksum_calculation="when_required",
                      response_checksum_validation="when_required",
                      retries={"max_attempts": 3}),
    )


def upload(path: Path, file_id: int, mime: str | None) -> str:
    """Кладёт файл в R2, возвращает публичный адрес. Имя со случайной частью:
    адрес не угадать перебором номеров, а новый файл = новый адрес (кэш не мешает)."""
    key = f"sc/{file_id}-{secrets.token_hex(6)}{path.suffix.lower()}"
    _client().upload_file(
        str(path), os.environ["R2_BUCKET"], key,
        ExtraArgs={"ContentType": mime or "application/octet-stream",
                   # файл по адресу не меняется никогда — пусть кэшируется надолго
                   "CacheControl": "public, max-age=31536000, immutable"},
    )
    return f"{os.environ['R2_PUBLIC_BASE'].rstrip('/')}/{key}"


def delete(url: str) -> bool:
    """Удаляет файл из R2 по его публичному адресу (только наш бакет и папку sc/)."""
    base = os.environ["R2_PUBLIC_BASE"].rstrip("/") + "/"
    if not url.startswith(base):
        return False
    key = url[len(base):]
    if not key.startswith("sc/"):
        return False
    _client().delete_object(Bucket=os.environ["R2_BUCKET"], Key=key)
    return True
