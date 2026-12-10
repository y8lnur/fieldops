"""Живые чекины промоутера через PWA (role=promoter).

Поток:
  GET  /api/promoter/checkin/context   — мой магазин, открытая сессия, сегодня
  POST /api/promoter/checkin           — старт сессии (фото + гео)  [multipart]
  POST /api/promoter/checkin/checkout  — закрыть сессию (фото + гео) [multipart]
  GET  /api/promoter/checkin/photo/{id}/{which} — отдать фото (owner/admin)

Пишем в ту же fact_checkins (source='app'), поэтому табель/coverage/бонус
подхватывают живые отметки автоматически. Геофенс мягкий: дистанция считается
и пишется в fraud_flags/score, но чекин не блокируется.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import math
import secrets
import threading
import time
from datetime import date, datetime, timedelta

from fastapi import (
    APIRouter, Cookie, Depends, File, Form, HTTPException, Request, UploadFile, status,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.auth.deps import COOKIE_NAME, get_current_user, user_from_token, is_checkin_admin as _is_checkin_admin
from app.core.config import settings
from app.core.face import SAME_PERSON_COSINE, cosine, face_embedding, frame_signature, has_face
from app.core.ocr import contains_code
from app.core.screen_model import looks_like_screen
from app.core.storage import InvalidImage, PhotoTooLarge, normalize_image, storage
from app.db.models import DimPromoter, DimShop, FactCheckin, PromoterAssignment, User
from app.services.shops import shop_label
from app.db.session import SessionLocal, get_db

class _RejectLogRoute(APIRoute):
    """Отказ в отметке (4xx на POST чекина/чекаута) пишем в checkin_rejects с текстом
    причины — чтобы на «я отмечался, а отметки нет» отвечать по журналу."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def logged(request: Request):
            try:
                return await handler(request)
            except HTTPException as e:
                path = request.url.path.rstrip("/")
                if request.method == "POST" and e.status_code < 500 and path in (
                        "/api/promoter/checkin", "/api/promoter/checkin/checkout"):
                    from starlette.concurrency import run_in_threadpool
                    await run_in_threadpool(_log_reject, request.cookies.get("access_token"),
                                            "checkout" if path.endswith("checkout") else "checkin",
                                            e.status_code, str(e.detail))
                raise

        return logged


def _log_reject(token: str | None, action: str, code: int, reason: str) -> None:
    from sqlalchemy import text as _t

    from app.auth.security import decode_token
    from app.db.session import SessionLocal
    try:
        payload = decode_token(token) if token else None
        uid = int(payload["sub"]) if payload and "sub" in payload else None
        with SessionLocal() as s:
            s.execute(_t("insert into checkin_rejects (user_id, action, status_code, reason) "
                         "values (:u, :a, :c, :r)"), {"u": uid, "a": action, "c": code, "r": reason[:500]})
            s.commit()
    except Exception:  # noqa: BLE001 — журнал не должен ломать ответ
        pass


router = APIRouter(prefix="/api/promoter/checkin", tags=["checkin"], route_class=_RejectLogRoute)


# ── helpers ──────────────────────────────────────────────────────────────


def _get_promoter(user: User, db: Session) -> DimPromoter:
    if user.role != "promoter":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Только для промоутеров")
    promoter = db.execute(
        select(DimPromoter).where(DimPromoter.user_id == user.id)
    ).scalar_one_or_none()
    if promoter is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "Учётка не привязана к промоутеру (dim_promoters)",
        )
    return promoter


def _current_shop(promoter: DimPromoter, db: Session) -> tuple[PromoterAssignment | None, DimShop | None]:
    a = db.execute(
        select(PromoterAssignment)
        .where(
            PromoterAssignment.promoter_id == promoter.id,
            PromoterAssignment.valid_to.is_(None),
        )
        .order_by(PromoterAssignment.valid_from.desc())
    ).scalars().first()
    shop = db.get(DimShop, a.shop_id) if a and a.shop_id else None
    return a, shop


def _flag_stale(db: Session, *conds) -> None:
    """Сессии прошлых дней без чекаута («забыл закрыть смену»): помечаем флагом
    nocheckout и больше не считаем открытыми — иначе человек навсегда упирается
    в «сначала завершите смену» и не может отметиться сегодня."""
    stale = db.execute(
        select(FactCheckin).where(
            *conds,
            FactCheckin.checkout_at.is_(None),
            FactCheckin.checkin_date < date.today(),
        )
    ).scalars().all()
    for c in stale:
        flags = c.fraud_flags.split(",") if c.fraud_flags else []
        if "nocheckout" not in flags:
            c.fraud_flags = ",".join([*flags, "nocheckout"])[:120]
            c.fraud_score = (c.fraud_score or 0) + 20
    if stale:
        db.commit()


def _open_session(promoter_id: int, db: Session) -> FactCheckin | None:
    _flag_stale(db, FactCheckin.promoter_id == promoter_id)
    return db.execute(
        select(FactCheckin)
        .where(
            FactCheckin.promoter_id == promoter_id,
            FactCheckin.checkout_at.is_(None),
            FactCheckin.checkin_date >= date.today(),
        )
        .order_by(FactCheckin.checkin_at.desc())
    ).scalars().first()


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Расстояние между точками в метрах."""
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _save_photo(raw: bytes, *, promoter_id: int, kind: str) -> str:
    try:
        norm = normalize_image(raw)
    except PhotoTooLarge as exc:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, str(exc))
    except InvalidImage as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    key = storage.save(norm, promoter_id=promoter_id, kind=kind)
    try:  # превью сразу: иначе «Проверка отметок» делает его на лету пачками
        _thumb(storage.full_path(key))
    except Exception:  # noqa: BLE001
        pass
    return key


def _is_offhours(dt: datetime | None) -> bool:
    """Отметка вне рабочего окна (по локальному часу). Окно в конфиге."""
    if dt is None:
        return False
    return not (settings.checkin_work_hour_start <= dt.hour < settings.checkin_work_hour_end)


# Число живёт 5 минут (правило 14 окт 2026: на фото и отправку — 5 мин) + 60 с
# запаса на геолокацию и загрузку фото по медленной сети.
CHALLENGE_TTL_SEC = 300 + 60


def _make_challenge(promoter_id: int) -> tuple[str, str, int]:
    """Случайное 4-значное число + stateless-токен (HMAC), без хранения в БД.
    Возвращает (code, token, expires_ts)."""
    code = f"{secrets.randbelow(9000) + 1000}"
    exp = int(time.time()) + CHALLENGE_TTL_SEC
    payload = f"{code}:{promoter_id}:{exp}"
    sig = hmac.new(settings.jwt_secret.encode(), payload.encode(), hashlib.sha256).hexdigest()
    token = base64.urlsafe_b64encode(payload.encode()).decode() + "." + sig
    return code, token, exp


def _verify_challenge(token: str | None, promoter_id: int) -> str | None:
    """Проверяет токен (подпись, срок, тот же промоутер) → возвращает загаданное
    число или None (нет/просрочен/подделан)."""
    if not token or "." not in token:
        return None
    try:
        b64, sig = token.rsplit(".", 1)
        payload = base64.urlsafe_b64decode(b64.encode()).decode()
        code, pid, exp = payload.split(":")
    except Exception:  # noqa: BLE001
        return None
    good = hmac.new(settings.jwt_secret.encode(), payload.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(good, sig):
        return None
    if int(pid) != promoter_id or int(exp) < int(time.time()):
        return None
    return code


# Флаг «долго снимал»: от показа числа до отправки прошло больше 2 минут. Честно —
# камера, кадр, геолокация, загрузка: обычно до минуты; вписать число в заранее
# сделанное фото и переснять его — дольше. Мягкий флаг, отметку не блокирует.
SLOW_CODE_SEC = 120
# Место старше минуты — телефон не поймал свежую позицию (в помещении) и отдал
# запомненную, возможно с дороги: флаг geo_old, проверяющий не считает «далеко» обманом.
GEO_OLD_SEC = 60


def _challenge_age(token: str | None) -> int | None:
    """Секунд с выдачи числа (по сроку в подписанном токене) до этого запроса."""
    try:
        payload = base64.urlsafe_b64decode(token.rsplit(".", 1)[0].encode()).decode()
        return int(time.time()) - (int(payload.split(":")[2]) - CHALLENGE_TTL_SEC)
    except Exception:  # noqa: BLE001
        return None


# Флаг «то же фото»: кадр почти копия прошлой отметки (заготовка, пересъёмка).
# Замер 28.10.2026 по 911 отметкам за 3 недели: у честных селфи одного человека
# в разные дни максимум — лицо 0.974, кадр 0.966 (снимаются на одном месте),
# поэтому флаг только когда ОБА выше: ловим почти точные копии, не похожие кадры.
SAME_PHOTO_FACE = 0.985
SAME_PHOTO_FRAME = 0.975
SAME_PHOTO_LOOKBACK = 10  # сколько прошлых фото промоутера сравнивать


def _same_photo(db: Session, promoter_id: int, raw: bytes, exclude_id: int | None = None) -> int | None:
    """id прошлой отметки, фото которой почти копия этого кадра, или None."""
    import numpy as np

    emb, sig = face_embedding(raw), frame_signature(raw)
    if emb is None or sig is None:
        return None
    prev = db.execute(
        select(FactCheckin.id, FactCheckin.checkin_photo_path, FactCheckin.checkout_photo_path)
        .where(FactCheckin.promoter_id == promoter_id, FactCheckin.checkin_date >= date.today() - timedelta(days=14),
               *([FactCheckin.id != exclude_id] if exclude_id else []))
        .order_by(FactCheckin.checkin_at.desc()).limit(SAME_PHOTO_LOOKBACK // 2)
    ).all()
    for cid, *keys in prev:
        for key in keys:
            if not key:
                continue
            try:
                old = storage.full_path(key).read_bytes()
            except Exception:  # noqa: BLE001
                continue
            s2 = frame_signature(old)
            if s2 is None or float(np.dot(sig, s2)) < SAME_PHOTO_FRAME:
                continue
            e2 = face_embedding(old)
            if e2 is not None and cosine(emb, e2) >= SAME_PHOTO_FACE:
                return cid
    return None


def _face_check(
    ref_json: str | None, raw: bytes
) -> tuple[bool | None, float | None, list[float] | None]:
    """Сверка лица с эталоном (ref_json — face_ref_embedding промоутера или None).

    Возвращает (has_face, match_cos, new_ref):
      has_face  — есть ли ПОЛНОЕ лицо в кадре (None = детектор недоступен);
      match_cos — косинус с эталоном (None = эталона нет / лицо не извлеклось);
      new_ref   — эмбеддинг-кандидат в эталон (эталона нет/битый); для staff-
                  чекинов игнорируется вызывающим кодом (эталоны только у промо).
    """
    import json

    hf = has_face(raw)
    if hf is not True:
        return hf, None, None
    emb = face_embedding(raw)
    if emb is None:
        return hf, None, None
    if not ref_json:
        return hf, None, emb  # эталона нет → этот кадр может стать эталоном
    try:
        ref = json.loads(ref_json)
        # Эталонов может быть несколько (список векторов: напр. вертикальное и
        # горизонтальное селфи) — засчитываем лучшее совпадение.
        refs = ref if ref and isinstance(ref[0], list) else [ref]
        return hf, round(max(cosine(r, emb) for r in refs), 3), None
    except Exception:  # noqa: BLE001
        return hf, None, emb  # битый эталон → перезаписать


def _check_challenge(
    token: str | None, promoter_id: int, raw: bytes
) -> tuple[str | None, bool | None]:
    """Проверка числа-челленджа. Возвращает (code, ok):
    code=None — токен отсутствует/просрочен/подделан;
    ok=True/False — число найдено/не найдено в кадре; ok=None — OCR недоступна."""
    code = _verify_challenge(token, promoter_id)
    if code is None:
        return None, None
    return code, contains_code(raw, code)


def _capture_time(ms: int | None, lower: datetime | None = None) -> datetime:
    """Время отметки. Клиент шлёт время съёмки (epoch ms) — используем его только
    в узком окне ±15 минут от серверного now (защита от отметок задним числом;
    офлайн-очереди больше нет — отправка идёт сразу за съёмкой).
    `lower` — нижняя граница (для чекаута: не раньше чекина)."""
    now = datetime.now()
    if not ms:
        return now
    try:
        ts = datetime.fromtimestamp(ms / 1000.0)
    except (ValueError, OverflowError, OSError):
        return now
    if ts > now + timedelta(minutes=10):      # из будущего — не верим
        return now
    if ts < now - timedelta(minutes=15):      # задним числом — не верим
        return now
    if lower is not None and ts < lower:
        return now
    return ts


def _looks_static_gps(
    db: Session, promoter_id: int, lat: float, lon: float, accuracy: float | None
) -> bool:
    """Эвристика подмены GPS:
    - accuracy ровно 0 — реальный GPS-фикс так не отдаёт (признак fake-GPS/десктопа);
    - координаты байт-в-байт совпали с прошлым чекином промоутера — живой GPS всегда
      немного «дрожит», точный повтор до 6 знаков почти невозможен без подмены/кэша.
    """
    if accuracy is not None and accuracy == 0:
        return True
    prev = db.execute(
        select(FactCheckin.checkin_lat, FactCheckin.checkin_lon)
        .where(
            FactCheckin.promoter_id == promoter_id,
            FactCheckin.checkin_lat.is_not(None),
            FactCheckin.checkin_lon.is_not(None),
        )
        .order_by(FactCheckin.checkin_at.desc())
        .limit(1)
    ).first()
    if prev is not None:
        if round(lat, 6) == float(prev[0]) and round(lon, 6) == float(prev[1]):
            return True
    return False


# ── schemas ──────────────────────────────────────────────────────────────


class ShopCtx(BaseModel):
    id: int
    name: str
    channel: str | None
    region: str | None
    city: str | None
    has_coords: bool


class SessionOut(BaseModel):
    id: int
    checkin_at: datetime | None
    checkout_at: datetime | None
    duration_hours: float | None
    distance_m: float | None
    fraud_flags: str | None
    has_checkin_photo: bool
    has_checkout_photo: bool


class ContextOut(BaseModel):
    promoter_id: int
    full_name: str
    shop: ShopCtx | None
    has_assignment: bool
    open_session: SessionOut | None
    today: list[SessionOut]
    photo_required: bool
    geofence_radius_m: int


def _session_out(c: FactCheckin) -> SessionOut:
    return SessionOut(
        id=c.id,
        checkin_at=c.checkin_at,
        checkout_at=c.checkout_at,
        duration_hours=float(c.duration_hours) if c.duration_hours is not None else None,
        distance_m=float(c.distance_m) if c.distance_m is not None else None,
        fraud_flags=c.fraud_flags,
        has_checkin_photo=bool(c.checkin_photo_path),
        has_checkout_photo=bool(c.checkout_photo_path),
    )


# ── endpoints ────────────────────────────────────────────────────────────


@router.get("/context", response_model=ContextOut)
def context(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ContextOut:
    promoter = _get_promoter(user, db)
    a, shop = _current_shop(promoter, db)
    open_s = _open_session(promoter.id, db)
    today_rows = db.execute(
        select(FactCheckin)
        .where(
            FactCheckin.promoter_id == promoter.id,
            FactCheckin.checkin_date == date.today(),
        )
        .order_by(FactCheckin.checkin_at.desc())
    ).scalars().all()

    shop_ctx = None
    if shop is not None:
        shop_ctx = ShopCtx(
            id=shop.id, name=shop_label(shop), channel=shop.channel,
            region=shop.region, city=shop.city,
            has_coords=shop.latitude is not None and shop.longitude is not None,
        )
    radius = (shop.geofence_radius_m if shop and shop.geofence_radius_m
              else settings.geofence_default_radius_m)
    return ContextOut(
        promoter_id=promoter.id,
        full_name=promoter.full_name,
        shop=shop_ctx,
        has_assignment=a is not None and a.shop_id is not None,
        open_session=_session_out(open_s) if open_s else None,
        today=[_session_out(c) for c in today_rows],
        photo_required=True,
        geofence_radius_m=radius,
    )


class ChallengeOut(BaseModel):
    code: str
    token: str
    expires_at: int  # unix ts
    required: bool = True  # False — промоутеру число показывать не нужно (исключение)
    rear_camera: bool = False  # True — открывать заднюю камеру (не работает фронтальная)


@router.get("/challenge", response_model=ChallengeOut)
def get_challenge(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> ChallengeOut:
    """Случайное число для liveness-проверки: показывается в кадре (на втором
    телефоне). Токен возвращается на сабмите — проверяем подпись+срок и наличие
    числа в кадре (OCR). Ключ токена — user.id (работает и для промоутеров, и
    для выездных чекинов сотрудников)."""
    code, token, exp = _make_challenge(user.id)
    p = db.execute(select(DimPromoter).where(DimPromoter.user_id == user.id)).scalar_one_or_none()
    return ChallengeOut(code=code, token=token, expires_at=exp, required=not (p and p.no_challenge),
                        rear_camera=bool(p and p.rear_camera))


# ── выездные чекины сотрудников (manager/admin) ──────────────────────────


def _require_staff(user: User) -> None:
    # Выездной чекин сотрудника — любой admin/manager (магазин — в своём скоупе).
    if not _is_checkin_admin(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Раздел чекинов недоступен")


def _open_staff_session(user_id: int, db: Session) -> FactCheckin | None:
    _flag_stale(db, FactCheckin.created_by_user_id == user_id, FactCheckin.promoter_id.is_(None))
    return db.execute(
        select(FactCheckin)
        .where(
            FactCheckin.created_by_user_id == user_id,
            FactCheckin.promoter_id.is_(None),
            FactCheckin.checkout_at.is_(None),
            FactCheckin.checkin_date >= date.today(),
        )
        .order_by(FactCheckin.checkin_at.desc())
    ).scalars().first()


class StaffShopOut(BaseModel):
    id: int
    name: str
    channel: str | None
    city: str | None
    has_coords: bool
    is_office: bool
    distance_m: float | None = None


# Каналы, которые не отмечают выездным чекином: BEE(Beeline)/ALS(Alser)/KC(Kcell).
STAFF_EXCLUDED_CHANNELS = ("BEE", "ALS", "KC")
# Не физические магазины: интернет-магазины, маркетплейсы, склады, доставка.
# Помимо type='Online' ловим по названию — у части таких точек type пустой/Retail.
NON_STORE_NAME_RE = (
    r"(www|интернет|internet|online|онлайн|marketplace|маркетплейс|top-sale|"
    r"склад|dark store|доставк|каспи экспресс|приемка|транзит|автотранспорт|пункт выдачи|пвз)"
)


def _staff_shops_base(user: User):
    """Магазины, где сотрудник может отметиться: скоуп + без исключённых каналов
    и онлайн/складов. Общая база для списка и для фильтров."""
    from app.api.checkin_admin import _scope_conds
    return select(DimShop).where(
        *_scope_conds(user),
        DimShop.archived_at.is_(None),  # удалён на странице «Магазины»
        or_(
            # админ включил «Показывать в отметках» — фильтры ниже не применяются
            DimShop.checkin_visible.is_(True),
            and_(
                or_(DimShop.channel.is_(None), DimShop.channel.notin_(STAFF_EXCLUDED_CHANNELS)),
                DimShop.type.is_distinct_from("Online"),
                ~DimShop.name.op("~*")(NON_STORE_NAME_RE),
                # Копии «… Витрина», дубли «… NEW», служебные «Артикул» / «… АУП».
                ~DimShop.name.op("~*")(STAFF_COPY_NAME_RE),
                # Sulpak: только розничные магазины РК — коды «22…» (57/58/33KG/РФ — не наши точки).
                or_(DimShop.channel.is_distinct_from("SU"), DimShop.name.op("~")(r"^\s*22")),
            ),
        ),
    )


STAFF_COPY_NAME_RE = r"(витрина|\mnew\M|^\s*артикул\s*$|\mауп\M)"


def staff_hidden_reason(s: DimShop) -> str | None:
    """Почему точки нет в поиске отметок сотрудников (для страницы «Магазины»).
    Повторяет фильтры _staff_shops_base, кроме скоупа. None — видна."""
    import re

    if s.archived_at is not None:
        return "магазин удалён"
    if s.checkin_visible:
        return None
    if s.channel in STAFF_EXCLUDED_CHANNELS:
        return f"канал {s.channel} в отметки не входит"
    if s.type == "Online":
        return "тип «Online»"
    if re.search(NON_STORE_NAME_RE, s.name or "", re.I):
        return "в названии онлайн / ПВЗ / склад"
    py_copy = STAFF_COPY_NAME_RE.replace(r"\m", r"\b").replace(r"\M", r"\b")
    if re.search(py_copy, s.name or "", re.I):
        return "в названии «Витрина» / NEW / АУП"
    if s.channel == "SU" and not re.match(r"^\s*22", s.name or ""):
        return "Sulpak не из розницы РК (код не 22…)"
    return None


class StaffShopFiltersOut(BaseModel):
    channels: list[str]
    cities: list[str]


@router.get("/shops/filters", response_model=StaffShopFiltersOut)
def staff_shop_filters(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StaffShopFiltersOut:
    """Варианты для фильтров «канал» и «город» — только из доступных сотруднику магазинов."""
    _require_staff(user)
    sub = _staff_shops_base(user).subquery()
    rows = db.execute(select(sub.c.channel, sub.c.city).distinct()).all()
    return StaffShopFiltersOut(
        channels=sorted({ch for ch, _ in rows if ch}),
        cities=sorted({ct for _, ct in rows if ct}),
    )


@router.get("/shops", response_model=list[StaffShopOut])
def staff_shops(
    q: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    channel: str | None = None,
    city: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[StaffShopOut]:
    """Поиск точки чекина для сотрудника (магазины + офисы в скоупе).

    Поиск по словам: каждое слово должно встретиться в названии, городе или
    канале (порядок неважен: «форум алматы» = «Алматы Форум»). Если переданы
    lat/lon — сначала ближайшие магазины с координатами, потом остальные."""
    _require_staff(user)
    from app.api.checkin_admin import OFFICE_TYPE
    stmt = _staff_shops_base(user)
    if channel:
        stmt = stmt.where(DimShop.channel == channel)
    if city:
        stmt = stmt.where(DimShop.city == city)
    for word in (q or "").split():
        like = f"%{word}%"
        stmt = stmt.where(or_(
            DimShop.name.ilike(like), DimShop.display_name.ilike(like),
            DimShop.city.ilike(like), DimShop.channel.ilike(like),
        ))
    rows = db.execute(stmt.order_by(DimShop.type.is_not_distinct_from(OFFICE_TYPE).desc(), DimShop.name)).scalars().all()

    def dist(s: DimShop) -> float | None:
        if lat is None or lon is None or s.latitude is None or s.longitude is None:
            return None
        return round(_haversine_m(lat, lon, float(s.latitude), float(s.longitude)), 0)

    items = [(s, dist(s)) for s in rows]
    if lat is not None and lon is not None:
        # офисы и ближайшие сверху; без координат — в конце по имени
        items.sort(key=lambda x: (x[0].type != OFFICE_TYPE, x[1] is None, x[1] or 0, x[0].name))
    return [
        StaffShopOut(
            id=s.id, name=shop_label(s),
            channel=None if s.type == OFFICE_TYPE else s.channel,
            city=s.city,
            has_coords=s.latitude is not None and s.longitude is not None,
            is_office=s.type == OFFICE_TYPE,
            distance_m=d,
        )
        for s, d in items[:100]
    ]


class StaffContextOut(BaseModel):
    open_session: SessionOut | None
    open_shop_name: str | None
    today: list[SessionOut]
    today_shops: list[str | None]
    # Норма выездов (РМ/БА): разные магазины сегодня без офисов; norm=None — нормы нет
    visits_today: int = 0
    visits_norm: int | None = None
    norm_day: bool = False


@router.get("/staff-context", response_model=StaffContextOut)
def staff_context(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StaffContextOut:
    """Состояние выездных чекинов сотрудника: открытая сессия + сегодняшние."""
    _require_staff(user)
    open_s = _open_staff_session(user.id, db)
    today_rows = db.execute(
        select(FactCheckin)
        .where(
            FactCheckin.created_by_user_id == user.id,
            FactCheckin.promoter_id.is_(None),
            FactCheckin.checkin_date == date.today(),
        )
        .order_by(FactCheckin.checkin_at.desc())
    ).scalars().all()
    from app.api.checkin_admin import OFFICE_TYPE, VISIT_DAYS, VISIT_NORM, count_visits
    shop_ids = {c.shop_id for c in today_rows if c.shop_id}
    visits = 0
    if shop_ids:
        real = set(db.execute(select(DimShop.id).where(
            DimShop.id.in_(shop_ids), DimShop.type.is_distinct_from(OFFICE_TYPE),
            DimShop.channel.is_distinct_from("OFFICE"))).scalars())
        visits = count_visits([(c.shop_id, c.checkin_at, c.checkout_at)
                               for c in today_rows if c.shop_id in real])
    has_norm = user.position in VISIT_DAYS
    return StaffContextOut(
        open_session=_session_out(open_s) if open_s else None,
        open_shop_name=open_s.raw_shop_label if open_s else None,
        today=[_session_out(c) for c in today_rows],
        today_shops=[c.raw_shop_label for c in today_rows],
        visits_today=visits,
        visits_norm=VISIT_NORM if has_norm else None,
        norm_day=has_norm and date.today().weekday() in VISIT_DAYS[user.position],
    )


@router.post("", response_model=SessionOut, status_code=status.HTTP_201_CREATED)
def check_in(
    request: Request,
    lat: float = Form(...),
    lon: float = Form(...),
    accuracy: float | None = Form(None),
    geo_age_s: int | None = Form(None),  # возраст места в секундах (см. GEO_OLD_SEC)
    captured_at_ms: int | None = Form(None),
    challenge_token: str | None = Form(None),
    shop_id: int | None = Form(None),  # только для staff-чекинов (выбор магазина)
    photo: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SessionOut:
    # Два режима: промоутер (магазин фиксирован назначением — выбора НЕТ,
    # антифрод) и сотрудник admin/manager (выбирает магазин в своём скоупе).
    is_staff = _is_checkin_admin(user)
    promoter: DimPromoter | None = None
    if is_staff:
        if not shop_id:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Выберите магазин")
        shop = db.get(DimShop, shop_id)
        if shop is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Магазин не найден")
        from app.api.checkin_admin import _shop_in_scope
        if not _shop_in_scope(user, shop):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Магазин вне вашего скоупа")
        if _open_staff_session(user.id, db) is not None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Уже есть открытый визит — сначала завершите его (чекаут)",
            )
    else:
        promoter = _get_promoter(user, db)
        a, shop = _current_shop(promoter, db)
        if shop is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "У вас нет назначения на магазин — обратитесь к RM",
            )
        if _open_session(promoter.id, db) is not None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Уже есть открытая сессия — сначала завершите её (чекаут)",
            )

    raw = photo.file.read()
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Фото обязательно")

    # Геофенс (мягкий): считаем дистанцию, выставляем флаги, но не блокируем.
    flags: list[str] = []
    score = 0
    distance_m: float | None = None
    radius = shop.geofence_radius_m or settings.geofence_default_radius_m
    if shop.latitude is not None and shop.longitude is not None:
        distance_m = round(
            _haversine_m(lat, lon, float(shop.latitude), float(shop.longitude)), 1
        )
        if distance_m > radius:
            flags.append("far")
            score += 50
    else:
        flags.append("shop_nogeo")  # у магазина нет координат — проверить нельзя
    if accuracy is not None and accuracy > settings.geofence_lowacc_threshold_m:
        flags.append("lowacc")
        score += 10
    if geo_age_s is not None and geo_age_s > GEO_OLD_SEC:
        flags.append("geo_old")  # место не свежее — «далеко» может быть ложным
    # Повтор координат до цифры у самого магазина — норма для iPhone/Wi-Fi-позиционирования
    # в ТЦ (координата роутера), поэтому рядом с магазином ловим только точность 0.
    near_shop = distance_m is not None and distance_m <= radius
    if promoter is not None and (
        (accuracy is not None and accuracy == 0) if near_shop
        else _looks_static_gps(db, promoter.id, lat, lon, accuracy)
    ):
        flags.append("staticgps")
        score += 30
    if looks_like_screen(raw):  # похоже на пересъёмку экрана (муар)
        flags.append("screenphoto")
        score += 30
    # Лицо: наличие — БЛОКИРУЮЩАЯ проверка (фото без лица не принимаем);
    # сверка с эталоном — мягкий флаг (эталоны только у промоутеров).
    # Если детектор недоступен (hf is None) — пропускаем, не блокируем.
    hf, face_cos, new_ref = _face_check(
        promoter.face_ref_embedding if promoter else None, raw
    )
    if hf is False:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Лицо должно быть в кадре целиком и крупно — переснимите"
            + ("" if is_staff else " (лицо + число)"),
        )
    if face_cos is not None and face_cos < SAME_PERSON_COSINE:
        flags.append("wrongface")  # лицо есть, но не совпадает с эталоном
        score += 40

    # Число-челлендж — только для промоутеров (антифрод посещаемости). Для
    # выездных чекинов сотрудников (staff) число не требуется.
    ch_code: str | None = None
    ch_ok: bool | None = None
    if not is_staff and not promoter.no_challenge:
        ch_code, ch_ok = _check_challenge(challenge_token, user.id, raw)
        if ch_code is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Код отметки не получен или устарел — обновите страницу и попробуйте снова",
            )
        if ch_ok is False:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"Число {ch_code} не видно на фото — покажите его в кадре и переснимите",
            )
        age = _challenge_age(challenge_token)
        if age is not None and age > SLOW_CODE_SEC:
            flags.append("slowcode")
            score += 20
    if promoter is not None and _same_photo(db, promoter.id, raw):
        flags.append("samephoto")
        score += 50

    key = _save_photo(raw, promoter_id=promoter.id if promoter else user.id, kind="checkin")
    now = _capture_time(captured_at_ms)
    if _is_offhours(now):
        flags.append("offhours")
        score += 15
    c = FactCheckin(
        promoter_id=promoter.id if promoter else None,
        shop_id=shop.id,
        raw_shop_label=shop_label(shop),
        checkin_date=now.date(),
        checkin_at=now,
        source="staff" if is_staff else "app",
        checkin_lat=lat,
        checkin_lon=lon,
        checkin_accuracy_m=accuracy,
        checkin_geo_age_s=geo_age_s,
        distance_m=distance_m,
        checkin_photo_path=key,
        checkin_challenge_code=ch_code,
        checkin_challenge_ok=ch_ok,
        face_match_cos=face_cos,
        fraud_score=score,
        fraud_flags=",".join(dict.fromkeys(f for f in flags if f))[:120] or None,
        created_by_user_id=user.id,
        device_info=(request.headers.get("user-agent") or "")[:255] or None,
    )
    if promoter is not None:  # отклонение от рабочего графика: опоздание / нерабочий день
        from app.services.schedule import apply_to_checkin
        apply_to_checkin(db, c)
    elif user.position:  # РМ/БА: смена с 10:00, первая отметка дня позже 10:10 — опоздание
        from app.api.checkin_admin import staff_is_late
        first_today = db.execute(
            select(FactCheckin.id).where(FactCheckin.source == "staff",
                                         FactCheckin.created_by_user_id == user.id,
                                         FactCheckin.checkin_date == c.checkin_date).limit(1)
        ).first() is None
        if first_today and staff_is_late(user.position, now):
            c.fraud_flags = ",".join(filter(None, [c.fraud_flags, "late"]))[:120]
            c.fraud_score += 10
    db.add(c)
    db.commit()
    db.refresh(c)
    # Auto-enroll эталона лица (первое живое селфи с лицом; только промоутеры).
    if new_ref is not None and promoter is not None:
        import json
        promoter.face_ref_embedding = json.dumps(new_ref)
        promoter.face_ref_at = now
        promoter.face_ref_checkin_id = c.id
        db.commit()
    return _session_out(c)


@router.post("/checkout", response_model=SessionOut)
def check_out(
    lat: float = Form(...),
    lon: float = Form(...),
    accuracy: float | None = Form(None),
    geo_age_s: int | None = Form(None),  # возраст места в секундах (см. GEO_OLD_SEC)
    captured_at_ms: int | None = Form(None),
    challenge_token: str | None = Form(None),
    photo: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SessionOut:
    is_staff = _is_checkin_admin(user)
    promoter: DimPromoter | None = None
    if is_staff:
        c = _open_staff_session(user.id, db)
    else:
        promoter = _get_promoter(user, db)
        c = _open_session(promoter.id, db)
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Нет открытой сессии")

    raw = photo.file.read()
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Фото обязательно")

    now = _capture_time(captured_at_ms, lower=c.checkin_at)

    flags = c.fraud_flags.split(",") if c.fraud_flags else []
    score = c.fraud_score or 0
    duration = None
    if c.checkin_at is not None:
        duration = round((now - c.checkin_at).total_seconds() / 3600.0, 3)
        if duration < 0 or duration > 11:
            flags.append("longdur")
            score += 20
        # «Короткая смена» — только для промоутеров: визит RM/BA короче смены по сути.
        elif not is_staff and duration < settings.checkin_short_shift_hours:
            flags.append("shortdur")
            score += 15
    if looks_like_screen(raw):  # пересъёмка экрана на чекауте
        flags.append("screenphoto")
        score += 30
    # Лицо на чекауте: без лица не принимаем (как на чекине); сверка — мягкий флаг.
    hf_out, face_cos_out, _ = _face_check(
        promoter.face_ref_embedding if promoter else None, raw
    )
    if hf_out is False:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Лицо должно быть в кадре целиком и крупно — переснимите"
            + ("" if is_staff else " (лицо + число)"),
        )
    if face_cos_out is not None and face_cos_out < SAME_PERSON_COSINE:
        flags.append("wrongface")
        score += 40
    if _is_offhours(now):
        flags.append("offhours")
        score += 15

    # Число-челлендж на чекауте — только промоутерам (staff без числа).
    if not is_staff and not promoter.no_challenge:
        ch_code, ch_ok = _check_challenge(challenge_token, user.id, raw)
        if ch_code is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Код отметки не получен или устарел — обновите страницу и попробуйте снова",
            )
        if ch_ok is False:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"Число {ch_code} не видно на фото — покажите его в кадре и переснимите",
            )
        c.checkout_challenge_code = ch_code
        c.checkout_challenge_ok = ch_ok
        age = _challenge_age(challenge_token)
        if age is not None and age > SLOW_CODE_SEC:
            flags.append("slowcode_out")
            score += 20
    if promoter is not None and _same_photo(db, promoter.id, raw, exclude_id=c.id):
        flags.append("samephoto_out")
        score += 50
    if geo_age_s is not None and geo_age_s > GEO_OLD_SEC:
        flags.append("geo_old_out")

    # Фото сохраняем только ПОСЛЕ блокирующих проверок (иначе файлы-сироты).
    key = _save_photo(raw, promoter_id=promoter.id if promoter else user.id, kind="checkout")

    # Дистанция на чекауте: отметился в магазине, а закрыл смену вдали → флаг.
    shop = db.get(DimShop, c.shop_id) if c.shop_id else None
    checkout_distance_m: float | None = None
    if shop is not None and shop.latitude is not None and shop.longitude is not None:
        checkout_distance_m = round(
            _haversine_m(lat, lon, float(shop.latitude), float(shop.longitude)), 1
        )
        radius = shop.geofence_radius_m or settings.geofence_default_radius_m
        if checkout_distance_m > radius:
            flags.append("checkout_far")
            score += 30

    c.checkout_at = now
    c.checkout_lat = lat
    c.checkout_lon = lon
    c.checkout_accuracy_m = accuracy
    c.checkout_geo_age_s = geo_age_s
    c.checkout_distance_m = checkout_distance_m
    c.checkout_photo_path = key
    c.duration_hours = duration
    c.fraud_score = score
    c.fraud_flags = ",".join(dict.fromkeys(f for f in flags if f))[:120] or None
    if c.promoter_id is not None:  # ранний уход по графику
        from app.services.schedule import apply_to_checkin
        apply_to_checkin(db, c)
    db.commit()
    db.refresh(c)
    return _session_out(c)


@router.get("/photo/{checkin_id}/{which}")
async def get_photo(
    checkin_id: int,
    which: str,
    request: Request,
    thumb: bool = False,
    access_token: str | None = Cookie(default=None, alias=COOKIE_NAME),
) -> FileResponse:
    """Отдать фото отметки.

    async + своя сессия на один заход в пул потоков (02.12.2026): страница
    «Проверка отметок» разом просит сотни миниатюр. С Depends(get_db) каждый
    запрос брал соединение в get_current_user и потом стоял в очереди за потоком
    уже С соединением — пул (30) кончался, и на ~3 минуты вставал весь сайт.
    Теперь соединение берётся и отдаётся внутри одного вызова _photo_path."""
    if which not in ("checkin", "checkout"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "which ∈ checkin|checkout")
    path = await run_in_threadpool(_photo_path, checkin_id, which, access_token, request.url.path)
    if thumb:
        path = await run_in_threadpool(_thumb, path)
    # Фото отметки не меняется — браузер держит его у себя (страница отметок
    # за несколько дней иначе каждый раз тянет сотни фото заново).
    return FileResponse(path, media_type="image/jpeg",
                        headers={"Cache-Control": "private, max-age=2592000, immutable"})


def _photo_path(checkin_id: int, which: str, access_token: str | None, url_path: str):
    with SessionLocal() as db:
        user = user_from_token(db, access_token, url_path)
        return _photo_path_db(db, user, checkin_id, which)


def _photo_path_db(db: Session, user: User, checkin_id: int, which: str):
    c = db.get(FactCheckin, checkin_id)
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Чекин не найден")

    # Доступ: автор записи — свои; admin — любые; manager — чекины магазинов
    # своего скоупа; промоутер — только свои.
    if c.created_by_user_id == user.id or user.role == "admin":
        pass
    elif _is_checkin_admin(user):
        from app.api.checkin_admin import can_see_checkin
        if not can_see_checkin(user, c, db):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет доступа к этой отметке")
    elif user.role == "promoter":
        promoter = _get_promoter(user, db)
        if c.promoter_id != promoter.id:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Чужой чекин")
    else:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет доступа")

    key = c.checkin_photo_path if which == "checkin" else c.checkout_photo_path
    if not key:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Фото нет")
    try:
        path = storage.full_path(key)
    except ValueError:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Некорректный ключ фото")
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Файл фото не найден")
    return path


THUMB_SIDE = 160  # превью в таблице отметок 36px — с запасом на retina и ховер
# Не больше 2 превью одновременно: сотня сразу (PIL, 4 ядра) душила весь backend.
_THUMB_SEM = threading.BoundedSemaphore(2)


def _thumb(path):
    """Маленькое превью рядом с фото (<имя>.thumb.jpg, ~8 КБ вместо ~160 КБ),
    создаётся при сохранении фото (или при первом запросе). Не вышло — оригинал."""
    t = path.with_name(path.stem + ".thumb.jpg")
    if t.is_file():
        return t
    with _THUMB_SEM:
        if t.is_file():
            return t
        return _make_thumb(path, t)


def _make_thumb(path, t):
    from PIL import Image, ImageOps

    try:
        im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
        im.thumbnail((THUMB_SIDE, THUMB_SIDE))
        tmp = t.with_suffix(".tmp")
        im.save(tmp, "JPEG", quality=75)
        tmp.replace(t)
        return t
    except Exception:  # noqa: BLE001
        return path
