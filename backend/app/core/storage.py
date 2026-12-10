"""Хранилище фото чекинов.

Интерфейс намеренно минимальный (`save` / `full_path`), чтобы позже подменить
локальный диск на Cloudflare R2 без изменения вызывающего кода (роутер чекинов
работает только с «ключом» — относительным путём вида '2026/06/29/12_checkin_ab.jpg').

Сейчас: LocalDiskStorage пишет под settings.checkin_photo_dir.
Потом (после переезда): R2Storage с тем же интерфейсом, ключ остаётся тот же.
"""
from __future__ import annotations

import io
import secrets
from datetime import date
from pathlib import Path

from PIL import Image, ImageOps

from app.core.config import settings

# Максимальная сторона сохраняемого фото (px) и качество JPEG. Ужимаем, чтобы
# не копить гигабайты и одновременно срезать EXIF (гео берём отдельно из API).
_MAX_SIDE = 1600
_JPEG_QUALITY = 80


class PhotoTooLarge(Exception):
    pass


class InvalidImage(Exception):
    pass


def normalize_image(raw: bytes) -> bytes:
    """Проверяет, что это картинка, поворачивает по EXIF, ужимает и
    перекодирует в JPEG (без метаданных). Бросает InvalidImage если не картинка."""
    max_bytes = settings.checkin_max_photo_mb * 1024 * 1024
    if len(raw) > max_bytes:
        raise PhotoTooLarge(f"Фото больше {settings.checkin_max_photo_mb} МБ")
    try:
        img = Image.open(io.BytesIO(raw))
        img = ImageOps.exif_transpose(img)  # учесть ориентацию телефона
        img = img.convert("RGB")
    except Exception as exc:  # noqa: BLE001
        raise InvalidImage("Файл не является корректным изображением") from exc
    img.thumbnail((_MAX_SIDE, _MAX_SIDE))
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=_JPEG_QUALITY, optimize=True)
    return out.getvalue()


class LocalDiskStorage:
    """Фото на локальном диске. Ключ = относительный путь от base."""

    def __init__(self, base: str | Path) -> None:
        self.base = Path(base).resolve()

    def save(self, data: bytes, *, promoter_id: int, kind: str) -> str:
        """Сохраняет JPEG, возвращает ключ '<YYYY>/<MM>/<DD>/<pid>_<kind>_<rnd>.jpg'.
        kind ∈ {'checkin','checkout'}."""
        today = date.today()
        token = secrets.token_hex(6)
        key = f"{today:%Y/%m/%d}/{promoter_id}_{kind}_{token}.jpg"
        path = self._resolve(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return key

    def full_path(self, key: str) -> Path:
        """Абсолютный путь для отдачи файла. Защита от path traversal."""
        path = self._resolve(key)
        if self.base != path and self.base not in path.parents:
            raise ValueError("Invalid storage key")
        return path

    def _resolve(self, key: str) -> Path:
        return (self.base / key).resolve()


class LocalDocStorage:
    """Документы заявок мини-CRM (удостоверение, резюме, справки).

    В отличие от фото чекинов файл кладётся как есть: это может быть PDF или
    скан, пережимать/перекодировать нечего. Ключ = относительный путь
    '<YYYY>/<MM>/<request_id>_<kind>_<rnd><ext>'. Интерфейс тот же (`save` /
    `full_path`), чтобы позже так же переехать на R2.
    """

    def __init__(self, base: str | Path) -> None:
        self.base = Path(base).resolve()

    def save(self, data: bytes, *, request_id: int, kind: str, ext: str) -> str:
        today = date.today()
        token = secrets.token_hex(6)
        safe_ext = ext if ext.startswith(".") else f".{ext}"
        key = f"{today:%Y/%m}/{request_id}_{kind}_{token}{safe_ext}"
        path = self._resolve(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return key

    def full_path(self, key: str) -> Path:
        path = self._resolve(key)
        if self.base != path and self.base not in path.parents:
            raise ValueError("Invalid storage key")
        return path

    def delete(self, key: str) -> None:
        """Удаляет файл; отсутствующий — не ошибка (запись в БД уже удалена)."""
        try:
            self.full_path(key).unlink(missing_ok=True)
        except ValueError:
            pass

    def _resolve(self, key: str) -> Path:
        return (self.base / key).resolve()


# Текущая реализация. Позже: storage = R2Storage(...) — интерфейс тот же.
storage = LocalDiskStorage(settings.checkin_photo_dir)
doc_storage = LocalDocStorage(settings.crm_file_dir)
