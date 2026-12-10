"""Детекция и сверка лица в кадре чекина (YuNet + SFace, opencv, CPU).

1) has_face — есть ли лицо на селфи (YuNet, face_detection_yunet.onnx ~230КБ).
2) face_embedding / cosine — «тот ли человек»: SFace даёт 128-мерный вектор лица
   (face_recognition_sface.onnx ~37МБ), сравнение по косинусу с эталоном
   промоутера (эталон = первое живое селфи, auto-enroll в checkin.py).
   Рекомендованный opencv порог: cosine >= 0.363 → тот же человек.

Если моделей/opencv нет — функции возвращают None (проверки пропускаются,
чекин не блокируется).
"""
from __future__ import annotations

import io
import threading
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

_MODELS = Path(__file__).resolve().parents[2] / "models"
_MODEL = _MODELS / "face_detection_yunet.onnx"
_SFACE = _MODELS / "face_recognition_sface.onnx"
_SCORE = 0.6           # порог уверенности детектора
_INPUT = 320           # рабочая сторона для has_face (скорость)
_REC_INPUT = 640       # рабочая сторона для распознавания (качество кропа лица)
SAME_PERSON_COSINE = 0.363  # порог SFace (рекомендация opencv)

_lock = threading.Lock()
_det = None
_loaded = False
_rec = None
_rec_loaded = False


def _get_detector():
    global _det, _loaded
    if _loaded:
        return _det
    with _lock:
        if _loaded:
            return _det
        _loaded = True
        if not _MODEL.exists():
            return None
        try:
            import cv2
            _det = cv2.FaceDetectorYN_create(str(_MODEL), "", (_INPUT, _INPUT), _SCORE)
        except Exception:  # noqa: BLE001
            _det = None
        return _det


# Требования «полного лица» (все — по отношению к кадру):
# 23.10.2026 смягчено (было 0.75 / 2% / 6%): «лицо не целиком» — 27 из 44 отказов,
# почти все честные (переснимали и проходили). Сверка с эталоном и число — без изменений.
_FULL_SCORE = 0.65      # уверенность детектора (обрезанные/закрытые лица дают ниже)
_EDGE_MARGIN = 0.005    # рамка лица не вплотную к краю кадра (иначе лицо срезано)
# Минимальный размер лица. По реальным отметкам: обычные селфи 31–51% кадра, но
# бывает честные 7% (лицо + второй телефон в кадре → лицо мельче). 6% — только
# отсев «лица-точки», на котором SFace-эмбеддинг уже ненадёжен.
_MIN_FACE_FRAC = 0.04


def _is_full_face(face: np.ndarray, fw: int, fh: int) -> bool:
    """Лицо целиком в кадре: score, рамка с отступом от краёв, все 5 ключевых
    точек (глаза, нос, углы рта) внутри кадра, размер не меньше минимума.
    face = [x, y, w, h, lm1x, lm1y, ... lm5x, lm5y, score] (YuNet)."""
    x, y, w, h = (float(face[i]) for i in range(4))
    score = float(face[-1])
    if score < _FULL_SCORE:
        return False
    if w < _MIN_FACE_FRAC * fw or h < _MIN_FACE_FRAC * fh:
        return False
    mx, my = _EDGE_MARGIN * fw, _EDGE_MARGIN * fh
    if x < mx or y < my or x + w > fw - mx or y + h > fh - my:
        return False  # рамка упирается в край → лицо обрезано
    for i in range(4, 14, 2):  # 5 ключевых точек
        lx, ly = float(face[i]), float(face[i + 1])
        if not (0 <= lx <= fw and 0 <= ly <= fh):
            return False
    return True


def has_face(raw: bytes) -> bool | None:
    """True — в кадре есть ПОЛНОЕ лицо (целиком, не у края, достаточно крупное);
    False — лица нет или оно обрезано/мелкое; None — детектор недоступен."""
    det = _get_detector()
    if det is None:
        return None
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    except Exception:  # noqa: BLE001
        return None
    # ужимаем длинную сторону до _INPUT (детектору хватает, быстрее)
    w, h = img.size
    scale = _INPUT / max(w, h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    img = img.resize((nw, nh), Image.BILINEAR)
    bgr = np.asarray(img)[:, :, ::-1].copy()  # RGB→BGR для opencv
    try:
        det.setInputSize((nw, nh))
        _, faces = det.detect(bgr)
    except Exception:  # noqa: BLE001
        return None
    if faces is None or len(faces) == 0:
        return False
    return any(_is_full_face(f, nw, nh) for f in faces)


# ── распознавание (SFace) ─────────────────────────────────────────────────


def _get_recognizer():
    global _rec, _rec_loaded
    if _rec_loaded:
        return _rec
    with _lock:
        if _rec_loaded:
            return _rec
        _rec_loaded = True
        if not _SFACE.exists():
            return None
        try:
            import cv2
            _rec = cv2.FaceRecognizerSF_create(str(_SFACE), "")
        except Exception:  # noqa: BLE001
            _rec = None
        return _rec


def face_embedding(raw: bytes) -> list[float] | None:
    """128-мерный вектор самого крупного лица в кадре (SFace), или None
    (нет лица / модели недоступны / кадр битый)."""
    det, rec = _get_detector(), _get_recognizer()
    if det is None or rec is None:
        return None
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    except Exception:  # noqa: BLE001
        return None
    w, h = img.size
    scale = _REC_INPUT / max(w, h)
    if scale < 1:
        img = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.BILINEAR)
    bgr = np.asarray(img)[:, :, ::-1].copy()
    try:
        det.setInputSize((bgr.shape[1], bgr.shape[0]))
        _, faces = det.detect(bgr)
        if faces is None or len(faces) == 0:
            return None
        # самое крупное лицо (w*h из бокса [x,y,w,h,...])
        face = max(faces, key=lambda f: float(f[2]) * float(f[3]))
        aligned = _get_recognizer().alignCrop(bgr, face)
        feat = _get_recognizer().feature(aligned)
        return [float(x) for x in np.asarray(feat).ravel()]
    except Exception:  # noqa: BLE001
        return None


def frame_signature(raw: bytes) -> np.ndarray | None:
    """Грубый «отпечаток» всего кадра (фон + поза): ч/б 24×32, центрированный и
    нормированный — скалярное произведение двух отпечатков = сходство кадров."""
    try:
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("L")
    except Exception:  # noqa: BLE001
        return None
    if im.size[0] > im.size[1]:
        im = im.rotate(90, expand=True)
    v = np.asarray(im.resize((24, 32), Image.BILINEAR), dtype=np.float32).ravel()
    v -= v.mean()
    n = float(np.linalg.norm(v))
    return v / n if n > 0 else None


def cosine(a: list[float], b: list[float]) -> float:
    va, vb = np.asarray(a, dtype=np.float32), np.asarray(b, dtype=np.float32)
    denom = float(np.linalg.norm(va) * np.linalg.norm(vb))
    return float(np.dot(va, vb) / denom) if denom > 0 else 0.0
