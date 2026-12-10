"""Приём файлов от внешнего партнёра по API-ключу.

Партнёр (у которого нет своего API) шлёт еженедельный файл POST-запросом:

    curl -F "file=@weekly.xlsx" \
         -H "X-API-Key: <ключ>" \
         https://app.example.com/api/partner/upload

Файл сохраняется в inbox/ (та же папка, что и у почтового поллера).
Разбор в Postgres добавим отдельно, когда узнаем формат файла партнёра.
"""
from __future__ import annotations

import os
import re
import secrets
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, File, Header, HTTPException, UploadFile, status
from pydantic import BaseModel

from app.core.config import settings

router = APIRouter(prefix="/api/partner", tags=["partner"])

# Пути переопределяются env (в Docker: INBOX_DIR=/data/inbox — volume). Дефолт —
# как раньше: repo-root/inbox (parents[3] от app/api/partner_upload.py).
_ROOT = Path(__file__).resolve().parents[3]
INBOX_DIR = Path(os.environ.get("INBOX_DIR", str(_ROOT / "inbox")))
LOG_FILE = Path(os.environ.get("PARTNER_UPLOAD_LOG", str(_ROOT / "logs" / "partner_upload.log")))

ALLOWED_EXT = {".csv", ".xlsx", ".xls", ".txt", ".tsv", ".zip"}
MAX_BYTES = 200 * 1024 * 1024  # 200 MB


class UploadAck(BaseModel):
    ok: bool
    saved_as: str
    size_bytes: int
    received_at: str


def _log(msg: str) -> None:
    LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
    line = f"{datetime.now():%Y-%m-%d %H:%M:%S} | {msg}"
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def _safe_name(name: str) -> str:
    name = (name or "upload").replace("\r", "").replace("\n", "")
    name = re.sub(r'[<>:"/\\|?*]', "_", name).strip()
    return name or "upload"


def _resolve_partner(provided: str | None) -> str:
    """Сверяет ключ со всеми настроенными и возвращает slug партнёра.
    Сравнение constant-time по каждому ключу (защита от timing-атак)."""
    keys = settings.partner_keys_map
    if not keys:
        # ни одного ключа не настроено — не пускаем никого
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Приём не настроен")
    if provided:
        for key, slug in keys.items():
            if secrets.compare_digest(provided, key):
                return slug
    raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Неверный или отсутствующий API-ключ")


@router.post("/upload", response_model=UploadAck)
async def partner_upload(
    file: UploadFile = File(...),
    x_api_key: str | None = Header(default=None),
) -> UploadAck:
    partner = _resolve_partner(x_api_key)

    filename = _safe_name(file.filename or "upload")
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            f"Недопустимый тип файла '{ext}'. Разрешено: {', '.join(sorted(ALLOWED_EXT))}",
        )

    raw = await file.read()
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Пустой файл")
    if len(raw) > MAX_BYTES:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            f"Файл больше лимита ({MAX_BYTES // 1024 // 1024} МБ)",
        )

    INBOX_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    saved_as = f"{stamp}__{partner}__{filename}"
    out_path = INBOX_DIR / saved_as
    with open(out_path, "wb") as f:
        f.write(raw)

    _log(f"ПРИНЯТО от '{partner}': {saved_as} ({len(raw)} bytes)")
    return UploadAck(
        ok=True,
        saved_as=saved_as,
        size_bytes=len(raw),
        received_at=datetime.now().isoformat(timespec="seconds"),
    )
