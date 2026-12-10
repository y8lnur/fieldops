"""Сверка лица на чекине: один/несколько эталонов, auto-enroll, время съёмки."""
import json
from datetime import datetime, timedelta

import pytest

import app.api.checkin as ck


@pytest.fixture
def face(monkeypatch):
    """Подменяем детектор: лицо есть, эмбеддинг задаёт тест."""
    state = {"emb": [1.0, 0.0], "has": True}
    monkeypatch.setattr(ck, "has_face", lambda raw: state["has"])
    monkeypatch.setattr(ck, "face_embedding", lambda raw: state["emb"])
    return state


def test_no_ref_enrolls(face):
    hf, cos, new_ref = ck._face_check(None, b"x")
    assert hf is True and cos is None and new_ref == [1.0, 0.0]


def test_single_ref(face):
    _, cos, new_ref = ck._face_check(json.dumps([1.0, 0.0]), b"x")
    assert cos == 1.0 and new_ref is None


def test_multi_ref_takes_best(face):
    face["emb"] = [0.0, 1.0]
    refs = [[1.0, 0.0], [0.0, 1.0]]  # вертикальное и горизонтальное селфи
    _, cos, _ = ck._face_check(json.dumps(refs), b"x")
    assert cos == 1.0


def test_wrong_face_below_threshold(face):
    face["emb"] = [-1.0, 0.0]
    _, cos, _ = ck._face_check(json.dumps([[1.0, 0.0], [0.9, 0.1]]), b"x")
    assert cos < ck.SAME_PERSON_COSINE


def test_broken_ref_reenrolls(face):
    _, cos, new_ref = ck._face_check("{битый", b"x")
    assert cos is None and new_ref == [1.0, 0.0]


def test_no_face_skips_match(face):
    face["has"] = False
    assert ck._face_check(json.dumps([1.0, 0.0]), b"x") == (False, None, None)


def _ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


def test_capture_time_window():
    now = datetime.now()
    ok = now - timedelta(minutes=5)
    assert abs((ck._capture_time(_ms(ok)) - ok).total_seconds()) < 1
    # задним числом / из будущего / без времени — серверное now
    for bad in (now - timedelta(hours=2), now + timedelta(hours=1)):
        assert abs((ck._capture_time(_ms(bad)) - now).total_seconds()) < 5
    assert abs((ck._capture_time(None) - now).total_seconds()) < 5


def test_capture_time_not_before_checkin():
    now = datetime.now()
    ts = now - timedelta(minutes=5)
    got = ck._capture_time(_ms(ts), lower=now - timedelta(minutes=1))
    assert got > ts + timedelta(minutes=3)


def test_reject_is_logged(monkeypatch):
    """Отказ в отметке пишется в журнал с текстом причины."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.auth.deps import get_current_user

    seen = []
    monkeypatch.setattr(ck, "_log_reject", lambda tok, action, code, reason: seen.append((action, code, reason)))
    app = FastAPI()
    app.include_router(ck.router)
    app.dependency_overrides[get_current_user] = lambda: (_ for _ in ()).throw(
        ck.HTTPException(400, "Лицо должно быть в кадре"))
    r = TestClient(app).post("/api/promoter/checkin", data={"lat": 1, "lon": 1},
                             files={"photo": ("a.jpg", b"x", "image/jpeg")})
    assert r.status_code == 400
    assert seen == [("checkin", 400, "Лицо должно быть в кадре")]
