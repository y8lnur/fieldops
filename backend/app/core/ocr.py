"""OCR для проверки числа-челленджа в кадре чекина (liveness / anti-replay).

Промоутеру перед отметкой выдаётся случайное число; он показывает его в кадре
(на втором телефоне). Здесь проверяем, что именно это число распознано на фото.

Движок — RapidOCR (модели PaddleOCR на onnxruntime, CPU, без torch). Ленивая
загрузка. Если движок недоступен — contains_code вернёт None (проверку пропускаем,
не блокируем). Печатные цифры на экране распознаются надёжно (в отличие от детекции
пересъёмки — там был domain gap).
"""
from __future__ import annotations

import io
import re
import threading

import numpy as np
from PIL import Image, ImageOps

_lock = threading.Lock()
_engine = None
_loaded = False
_MAX_SIDE = 1600  # ужимаем перед OCR для скорости


def _get_engine():
    global _engine, _loaded
    if _loaded:
        return _engine
    with _lock:
        if _loaded:
            return _engine
        _loaded = True
        try:
            from rapidocr_onnxruntime import RapidOCR
            _engine = RapidOCR()
        except Exception:  # noqa: BLE001
            _engine = None
        return _engine


def read_numbers(raw: bytes) -> list[str]:
    """Все распознанные цифровые последовательности в кадре (как есть)."""
    eng = _get_engine()
    if eng is None:
        return []
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    except Exception:  # noqa: BLE001
        return []
    img.thumbnail((_MAX_SIDE, _MAX_SIDE))
    try:
        result, _ = eng(np.asarray(img))
    except Exception:  # noqa: BLE001
        return []
    if not result:
        return []
    nums: list[str] = []
    for item in result:
        text = item[1] if len(item) > 1 else ""
        nums += re.findall(r"\d+", str(text))
    return nums


def contains_code(raw: bytes, code: str) -> bool | None:
    """True/False — найдено ли загаданное число в кадре; None — OCR недоступна.
    Матч по вхождению (устойчивее к слипанию с соседними символами)."""
    if _get_engine() is None:
        return None
    code = str(code).strip()
    found = read_numbers(raw)
    joined = " ".join(found)
    return any(code == n for n in found) or (code in joined.replace(" ", ""))
