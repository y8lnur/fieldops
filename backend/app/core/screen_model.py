"""Инференс детектора пересъёмки экрана (ONNX, CPU).

Заменяет неработавшую FFT-муар эвристику. Модель обучается отдельно (см. ml/),
кладётся в backend/models/screen_recapture.onnx. Пока файла НЕТ — детектор
отключён (score_screen → None), и флаг 'screenphoto' просто не ставится.

Препроцессинг ДОЛЖЕН совпадать с ml/common.py: кропы 224×224 из нативного
разрешения (высокочастотный сигнал пересъёмки сохраняется), ImageNet-нормализация,
усреднение вероятности по 5 кропам (центр+углы).
"""
from __future__ import annotations

import io
import threading
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

from app.core.config import settings

_CROP = 224
_MIN_SIDE = 256
_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

_MODEL_PATH = Path(__file__).resolve().parents[2] / "models" / "screen_recapture.onnx"

_lock = threading.Lock()
_session = None  # ленивая загрузка onnxruntime.InferenceSession
_loaded = False  # пытались ли уже загрузить (чтобы не долбить при отсутствии файла)


def _get_session():
    global _session, _loaded
    if _loaded:
        return _session
    with _lock:
        if _loaded:
            return _session
        _loaded = True
        if not _MODEL_PATH.exists():
            return None
        try:
            import onnxruntime as ort
            _session = ort.InferenceSession(
                str(_MODEL_PATH), providers=["CPUExecutionProvider"]
            )
        except Exception:  # noqa: BLE001 — нет onnxruntime/битый файл → детектор молча выключен
            _session = None
        return _session


def _ensure_min_side(img: Image.Image) -> Image.Image:
    w, h = img.size
    s = min(w, h)
    if s >= _MIN_SIDE:
        return img
    scale = _MIN_SIDE / s
    return img.resize((round(w * scale), round(h * scale)), Image.BILINEAR)


def _five_crops(raw: bytes) -> np.ndarray | None:
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    except Exception:  # noqa: BLE001
        return None
    img = _ensure_min_side(img)
    w, h = img.size
    if w < _CROP or h < _CROP:
        return None
    boxes = [
        (0, 0), (w - _CROP, 0), (0, h - _CROP), (w - _CROP, h - _CROP),
        ((w - _CROP) // 2, (h - _CROP) // 2),
    ]
    batch = []
    for (x, y) in boxes:
        a = np.asarray(img.crop((x, y, x + _CROP, y + _CROP)), dtype=np.float32) / 255.0
        a = (a - _MEAN) / _STD
        batch.append(np.transpose(a, (2, 0, 1)))
    return np.stack(batch).astype(np.float32)


def score_screen(raw: bytes) -> float | None:
    """Вероятность, что фото — пересъёмка экрана [0..1], или None если модели нет
    (детектор выключен) / кадр нечитаем. Усреднение по 5 кропам."""
    sess = _get_session()
    if sess is None:
        return None
    batch = _five_crops(raw)
    if batch is None:
        return None
    try:
        logits = sess.run(["logits"], {"input": batch})[0]  # [5,2]
        ex = np.exp(logits - logits.max(axis=1, keepdims=True))
        probs = ex / ex.sum(axis=1, keepdims=True)
        return float(probs[:, 1].mean())
    except Exception:  # noqa: BLE001
        return None


def looks_like_screen(raw: bytes) -> bool:
    """True, если модель уверена, что это пересъёмка экрана (выше порога).
    Если модель не загружена — всегда False (флаг не ставим)."""
    p = score_screen(raw)
    return p is not None and p >= settings.screenphoto_model_threshold
