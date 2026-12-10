"""Витрина — заставка на демо-телефонах в магазинах.

Как устроено:
  * Ведущие контент (admin / can_manage_content) заводят карточки: ролик,
    картинка, цена или акция; кому показывать (сети / регионы / города / магазины /
    модели) и срок «с… по…».
  * Телефон на витрине (наше Android-приложение) один раз привязывается к магазину
    QR-кодом магазина (POST /device/register) и получает свой токен.
  * Дальше раз в несколько минут POST /device/sync: телефон сообщает заряд и что
    у него скачано, сервер отвечает списком карточек для этого магазина и модели.
    Файлы — GET /device/files/{id}, только те, что стоят в опубликованных карточках.
  * Покупатель может пользоваться телефоном: заставка включается после
    idle_seconds без касаний (это делает приложение).
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.api.lms_core import content_manager
from app.auth.deps import get_current_user
from app.core.config import settings
from app.db.models import (DimPromoter, DimShop, LmsFile, PhoneCompare, PromoterAssignment,
                           ShowcaseCard, ShowcaseDevice, ShowcaseShow, ShowcaseWall, User)
from app.db.session import get_db
from app.services import lms_core as core
from app.services import r2

router = APIRouter(prefix="/api/showcase", tags=["showcase"])

TZ = ZoneInfo("Asia/Almaty")
IDLE_SECONDS = 60      # без касаний столько секунд → включается заставка
POLL_SECONDS = 180     # как часто телефон спрашивает сервер
SOUND = False          # звук роликов на витрине (в магазине шумно; включить — здесь)
ONLINE_MINUTES = 15   # «на связи», если выходил на связь не позже стольких минут назад
KINDS = ("video", "image", "price", "promo")
TARGET_KEYS = ("channels", "regions", "cities", "shop_ids", "models")
QR_PREFIX = "NOVASC"
# Wi-Fi магазина: большие файлы (ролики) телефоны качают только в это окно (часы Алматы),
# каждый со своей задержкой — чтобы 12 телефонов магазина не тянули ролик одновременно днём.
BIG_FILE_MB = 3
DOWNLOAD_WINDOW = (22, 8)      # с 22:00 до 08:00
DOWNLOAD_SPREAD_MIN = 120      # разброс старта по телефонам внутри окна, минут
# Новая версия приложения: сначала ~10% телефонов, к ROLLOUT_HOURS — все.
ROLLOUT_FIRST_PCT = 10
ROLLOUT_FIRST_HOURS = 3
ROLLOUT_HOURS = 24


def _pilot_ids() -> set[int]:
    return {int(x) for x in settings.showcase_pilot_device_ids.replace(" ", "").split(",") if x.isdigit()}


def _bucket(device_id: int) -> int:
    """Стабильное число 0..99 для телефона — его очередь в раскатке."""
    return int(hashlib.sha1(f"sc-{device_id}".encode()).hexdigest()[:8], 16) % 100


def _download_settings(d: ShowcaseDevice) -> dict[str, Any]:
    # 08.12.2026 владелец: «пусть будут загружаться сразу» — ночное окно для больших файлов
    # выключено у всех телефонов (приложение при window=None качает сразу). Вернуть окно —
    # раскомментировать ветку ниже.
    return {"big_mb": BIG_FILE_MB, "window": None}
    # if d.id in _pilot_ids():
    #     return {"big_mb": BIG_FILE_MB, "window": None}  # тестовые — сразу
    # return {"big_mb": BIG_FILE_MB, "window": list(DOWNLOAD_WINDOW), "tz_offset_min": 300,
    #         "delay_min": _bucket(d.id) * DOWNLOAD_SPREAD_MIN // 100}


def _today() -> date:
    return datetime.now(TZ).date()


def _shop_name(s: DimShop | None) -> str | None:
    return (s.display_name or s.name) if s else None


# ── Код магазина (QR) ────────────────────────────────────────────────────


def shop_code(shop_id: int) -> str:
    """Постоянный код магазина для QR: HMAC от id. Подделать без секрета нельзя;
    сменить у всех — сменой SHOWCASE_SECRET (по умолчанию — jwt_secret)."""
    key = (settings.showcase_secret or settings.jwt_secret).encode()
    return hmac.new(key, f"showcase:{shop_id}".encode(), hashlib.sha256).hexdigest()[:16]


def qr_payload(shop_id: int) -> str:
    return f"{QR_PREFIX}:{shop_id}:{shop_code(shop_id)}"


# Короткий код для ввода руками (08.12.2026): «<id магазина>-<6 знаков>», например 214-K7QM2X.
# Знаки без похожих 0/O, 1/I/L; регистр, пробелы и дефис при вводе не важны. Подделать без секрета
# нельзя (31^6 ≈ 900 млн вариантов). Длинный QR (NOVASC:…) по-прежнему принимается.
SHORT_ABC = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"


def short_code(shop_id: int) -> str:
    n = int(shop_code(shop_id), 16)
    tail = ""
    for _ in range(6):
        n, r = divmod(n, len(SHORT_ABC))
        tail += SHORT_ABC[r]
    return f"{shop_id}-{tail}"


def _parse_code(text: str) -> int | None:
    """id магазина из QR или короткого кода; None — код не наш/неверный."""
    t = (text or "").strip()
    parts = t.split(":")
    if len(parts) == 3 and parts[0] == QR_PREFIX and parts[1].isdigit():
        sid = int(parts[1])
        return sid if hmac.compare_digest(parts[2], shop_code(sid)) else None
    m = re.fullmatch(r"(\d+)[-\s]*([A-Za-z0-9]{6})", re.sub(r"\s+", "", t))
    if m:
        sid = int(m.group(1))
        return sid if hmac.compare_digest(f"{sid}-{m.group(2).upper()}", short_code(sid)) else None
    return None


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# ── Отбор карточек для телефона ──────────────────────────────────────────


def _norm(s: str | None) -> str:
    return " ".join((s or "").lower().split())


def card_matches(c: ShowcaseCard, shop: DimShop | None, model: str | None, today: date) -> bool:
    if c.status != "published":
        return False
    if c.starts_on and today < c.starts_on:
        return False
    if c.ends_on and today > c.ends_on:
        return False
    if c.kind in ("video", "image") and not c.file_id:
        return False
    t = c.targets or {}
    checks = (
        ("channels", shop.channel if shop else None),
        ("regions", shop.region if shop else None),
        ("cities", shop.city if shop else None),
        ("shop_ids", str(shop.id) if shop else None),
    )
    for key, have in checks:
        want = [str(x) for x in (t.get(key) or [])]
        if want and have not in want:
            return False
    models = [_norm(m) for m in (t.get("models") or [])]
    if models and _norm(model) not in models:
        return False
    return True


def _file_info(db: Session, fid: int | None) -> dict[str, Any] | None:
    if not fid:
        return None
    f = db.get(LmsFile, fid)
    if not f:
        return None
    # есть копия в R2 — телефон качает оттуда (мимо нашего сервера), иначе — с сервера
    return {"id": f.id, "url": f.cdn_url or f"/api/showcase/device/files/{f.id}", "mime": f.mime,
            "size": f.size_bytes, "kind": f.kind}


def push_to_r2(db: Session, file_id: int | None) -> None:
    """Кладёт файл карточки в R2, если ещё не там. Сбой не мешает сохранению —
    телефоны тогда качают с сервера, повторим при следующем сохранении."""
    if not file_id or not r2.enabled():
        return
    f = db.get(LmsFile, file_id)
    if not f or f.cdn_url:
        return
    try:
        path = core.file_path(f.storage_key)
        if path.exists():
            f.cdn_url = r2.upload(path, f.id, f.mime)
            db.commit()
    except Exception:  # noqa: BLE001
        logging.getLogger(__name__).exception("R2 upload failed for lms_file %s", file_id)
        db.rollback()


def _file_live(db: Session, file_id: int) -> bool:
    """Файл нужен телефонам: есть опубликованная карточка с ним, у которой не вышел срок."""
    today = _today()
    if db.execute(select(ShowcaseWall.id).where(
            ShowcaseWall.file_id == file_id, ShowcaseWall.is_active.is_(True)).limit(1)).first():
        return True  # файл включённой «стены»
    return db.execute(select(ShowcaseCard.id).where(
        ShowcaseCard.file_id == file_id, ShowcaseCard.status == "published",
        or_(ShowcaseCard.ends_on.is_(None), ShowcaseCard.ends_on >= today)).limit(1)).first() is not None


def release_from_r2(db: Session, file_id: int | None) -> bool:
    """Убирает файл из R2, если он больше никому не нужен (архив, удаление, срок вышел).
    Вернут карточку — файл снова уйдёт в R2 при сохранении."""
    if not file_id or not r2.enabled():
        return False
    f = db.get(LmsFile, file_id)
    if not f or not f.cdn_url or _file_live(db, file_id):
        return False
    try:
        r2.delete(f.cdn_url)
        f.cdn_url = None
        db.commit()
        return True
    except Exception:  # noqa: BLE001
        logging.getLogger(__name__).exception("R2 delete failed for lms_file %s", file_id)
        db.rollback()
        return False


def _bg_colors(c: ShowcaseCard) -> list[str] | None:
    cols = (c.bg or {}).get("colors") or []
    return cols or None


def _media(c: ShowcaseCard) -> dict[str, Any] | None:
    """Как показывать ролик/картинку (с 0.5.2): {fit cover|contain|stretch, ax, ay 0..1 —
    какую часть кадра держать на экране, zoom %, bg — цвет полей}. Пусто — как раньше
    (ролик целиком с чёрными полями, картинка на весь экран с обрезкой)."""
    return (c.bg or {}).get("media") or None


def _repeat(c: ShowcaseCard) -> int:
    """Сколько раз подряд показать карточку за один круг заставки (с 0.5.3), по умолчанию 1."""
    return int((c.bg or {}).get("repeat") or 1)


def _style(c: ShowcaseCard) -> dict[str, Any] | None:
    """Оформление текста «Цены»/«Акции» (с 0.4.3): шрифт, размеры, цвета, выравнивание.
    Лежит в том же JSONB bg: {"colors": [...], "style": {...}} — без миграции."""
    return (c.bg or {}).get("style") or None


def card_for_device(db: Session, c: ShowcaseCard, shop: DimShop | None) -> dict[str, Any]:
    """Карточка, как её видит телефон: цена — с учётом сети магазина."""
    price, old = c.price, c.old_price
    by_ch = (c.channel_prices or {}).get(shop.channel) if shop else None
    if by_ch:
        price = by_ch.get("price") if by_ch.get("price") is not None else price
        old = by_ch.get("old_price") if by_ch.get("old_price") is not None else old
    kk = (c.i18n or {}).get("kk") or {}
    return {
        "id": c.id, "kind": c.kind, "heading": c.heading, "body": c.body,
        "price": price, "old_price": old, "price_note": c.price_note,
        "kk": {"heading": kk.get("heading"), "body": kk.get("body"), "price_note": kk.get("price_note")},
        "file": _file_info(db, c.file_id), "duration_s": c.duration_s,
        "bg": _bg_colors(c),  # с 0.3.1: цвета фона; картинка фоном — file у «Цены»/«Акции»
        "style": _style(c),   # с 0.4.3: шрифт/размеры/цвета/выравнивание; старые версии не смотрят
        "media": _media(c),   # с 0.5.2: как вписать ролик/картинку в экран
        "repeat": _repeat(c),  # с 0.5.3: сколько раз подряд за один круг
        "updated_at": c.updated_at.isoformat() if c.updated_at else None,
    }


def feed_for(db: Session, shop: DimShop | None, model: str | None) -> list[dict[str, Any]]:
    today = _today()
    rows = db.execute(select(ShowcaseCard).where(ShowcaseCard.status == "published")
                      .order_by(ShowcaseCard.position, ShowcaseCard.id)).scalars().all()
    return [card_for_device(db, c, shop) for c in rows if card_matches(c, shop, model, today)]


# ── Телефон ──────────────────────────────────────────────────────────────


def _device(db: Session, token: str | None) -> ShowcaseDevice:
    if not token:
        raise HTTPException(401, "Нет токена устройства")
    d = db.execute(select(ShowcaseDevice).where(ShowcaseDevice.token_hash == _hash(token))).scalar_one_or_none()
    if not d or not d.is_active:
        raise HTTPException(401, "Устройство не привязано или отключено")
    return d


def _ip(request: Request) -> str | None:
    return (request.headers.get("cf-connecting-ip") or
            (request.client.host if request.client else None))


def _guess_model(db: Session, android_model: str | None) -> str | None:
    """Модель по коду Android: если такой код уже привязывали и проставили модель —
    берём её (чаще всего), чтобы не выбирать на каждом из 12 телефонов."""
    if not android_model:
        return None
    row = db.execute(
        select(ShowcaseDevice.model, func.count()).where(
            ShowcaseDevice.android_model == android_model, ShowcaseDevice.model.is_not(None))
        .group_by(ShowcaseDevice.model).order_by(func.count().desc()).limit(1)
    ).first()
    return row[0] if row else None


# Заводской код (Build.MODEL, часть до «-») → торговое название. Только проверенные коды;
# остальные система запоминает сама: модель, выбранная на одном телефоне, переходит
# на все телефоны с тем же кодом (_guess_model). Дополнять по мере новых моделей.
MODEL_CODES = {
    "VKJ": "NOVA 600", "VKP": "NOVA 600 Pro", "LNA": "NOVA 600 Lite",
    "DNY": "NOVA 400", "DNP": "NOVA 400 Pro", "ABR": "NOVA 400 Lite",
    "MTN": "NOVA Z9d",
    "BKQ": "NOVA Prime 8 Pro",  # сверено на живом телефоне 11.11.2026
}


def _model_key(s: str | None) -> str:
    """«Nova Z9d (2)» / «NOVA Z9d» / «Z9d» → «z9d», «NOVA Prime8 Pro» → «prime8pro» — для сравнения."""
    s = re.sub(r"\(.*?\)", " ", _norm(s))
    s = re.sub(r"^nova\s*", "", s.strip())
    return "".join(s.split())  # без пробелов: «Prime8 Pro» (так пишет телефон) = «Prime 8 Pro»


def _known_models(db: Session) -> list[str]:
    names = [n for (n,) in db.execute(select(PhoneCompare.name).where(
        PhoneCompare.is_ours.is_(True), PhoneCompare.active.is_(True)))]
    names += [m for (m,) in db.execute(select(ShowcaseDevice.model).where(
        ShowcaseDevice.model.is_not(None)).distinct())]
    # модели, вписанные в карточки (Prime 8 Pro, Z9e Pro нет в «Сравнении смартфонов»)
    for (t,) in db.execute(select(ShowcaseCard.targets)):
        names += [m for m in (t or {}).get("models") or [] if m]
    return names


def _pick_known(db: Session, name: str | None) -> str | None:
    """Название, как оно уже записано на платформе (чтобы не плодить «NOVA 400» и «Nova 400»)."""
    k = _model_key(name)
    if not k:
        return None
    same = sorted({n for n in _known_models(db) if _model_key(n) == k}, key=lambda n: ("(" in n, len(n)))
    return same[0] if same else None


def detect_model(db: Session, android_model: str | None, device_name: str | None) -> str | None:
    """Модель без участия человека: 1) так уже проставляли телефону с этим кодом;
    2) таблица кодов; 3) имя из «Настроек → О телефоне», если это известная модель."""
    m = _guess_model(db, android_model)
    if m:
        return m
    code = (android_model or "").strip().upper().split("-")[0]
    if code in MODEL_CODES:
        return _pick_known(db, MODEL_CODES[code]) or MODEL_CODES[code]
    return _pick_known(db, device_name)


class RegisterIn(BaseModel):
    qr: str = Field(min_length=5, max_length=200)  # NOVASC:<shop_id>:<code>
    android_model: str | None = Field(None, max_length=100)
    manufacturer: str | None = Field(None, max_length=100)
    app_version: str | None = Field(None, max_length=30)
    model: str | None = Field(None, max_length=100)  # если выбрали на телефоне
    device_name: str | None = Field(None, max_length=100)  # имя из «О телефоне» (с 0.2.2)
    label: str | None = Field(None, max_length=100)
    # токен, который у телефона уже был: перепривязка (другой магазин / сброс QR)
    # обновляет ту же запись, а не плодит дубль в списке «Телефоны»
    old_token: str | None = Field(None, max_length=200)


@router.post("/device/register")
def register_device(body: RegisterIn, request: Request, db: Session = Depends(get_db)) -> dict[str, Any]:
    shop_id = _parse_code(body.qr)
    if shop_id is None:
        raise HTTPException(400, "Код не подходит — проверьте QR или код магазина (вида 214-K7QM2X)")
    shop = db.get(DimShop, shop_id)
    if not shop:
        raise HTTPException(404, "Магазин не найден")
    token = secrets.token_urlsafe(32)
    d = None
    if body.old_token:
        d = db.execute(select(ShowcaseDevice).where(
            ShowcaseDevice.token_hash == _hash(body.old_token))).scalar_one_or_none()
    if d is None:
        d = ShowcaseDevice(token_hash="")
        db.add(d)
    d.token_hash, d.shop_id, d.is_active = _hash(token), shop.id, True
    d.model = (body.model or "").strip() or d.model or detect_model(db, body.android_model, body.device_name)
    d.android_model, d.manufacturer = body.android_model, body.manufacturer
    d.app_version = body.app_version
    d.label = (body.label or "").strip() or d.label
    d.last_seen_at, d.last_ip = datetime.now(timezone.utc), _ip(request)
    db.commit()
    return {"device_id": d.id, "token": token, "shop": _shop_name(shop), "model": d.model}


class SyncIn(BaseModel):
    battery: int | None = Field(None, ge=0, le=100)
    charging: bool | None = None
    app_version: str | None = Field(None, max_length=30)
    current_card_id: int | None = None
    cached_file_ids: list[int] = []
    free_mb: int | None = None
    rev: str | None = None  # что у телефона уже есть: совпало — карточки не шлём
    crash: str | None = Field(None, max_length=6000)  # причина последнего падения приложения
    android_model: str | None = Field(None, max_length=100)  # с 0.2.2: модель до-определяется и у уже
    device_name: str | None = Field(None, max_length=100)    # привязанных телефонов
    # с 0.3.3: показы с прошлой синхронизации; batch — чтобы повтор после обрыва не удвоил счёт
    shows: list["ShowIn"] = Field(default_factory=list, max_length=2000)
    shows_batch: str | None = Field(None, max_length=64)


class ShowIn(BaseModel):
    day: date
    card_id: int
    n: int = Field(0, ge=0, le=100_000)
    s: int = Field(0, ge=0, le=86_400 * 2)


def _save_shows(db: Session, d: ShowcaseDevice, body: "SyncIn") -> None:
    if not body.shows or not body.shows_batch:
        return
    if (d.state or {}).get("shows_batch") == body.shows_batch:
        return  # эту пачку уже записали (ответ до телефона не дошёл, он прислал её снова)
    today = _today()
    known = set(db.execute(select(ShowcaseCard.id).where(
        ShowcaseCard.id.in_({x.card_id for x in body.shows}))).scalars())
    agg: dict[tuple[date, int], list[int]] = {}
    for x in body.shows:
        if x.card_id not in known or not (today - timedelta(days=30) <= x.day <= today + timedelta(days=1)):
            continue
        a = agg.setdefault((x.day, x.card_id), [0, 0])
        a[0] += x.n
        a[1] += x.s
    for (day, card_id), (n, s) in agg.items():
        stmt = pg_insert(ShowcaseShow).values(day=day, device_id=d.id, card_id=card_id, shows=n, seconds=s)
        db.execute(stmt.on_conflict_do_update(
            index_elements=["day", "device_id", "card_id"],
            set_={"shows": ShowcaseShow.shows + stmt.excluded.shows,
                  "seconds": ShowcaseShow.seconds + stmt.excluded.seconds}))


def _rev(payload: Any) -> str:
    return hashlib.sha1(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()[:16]


@router.post("/device/sync")
def device_sync(body: SyncIn, request: Request, x_device_token: str | None = Header(None),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    d = _device(db, x_device_token)
    d.last_seen_at = datetime.now(timezone.utc)
    d.last_ip = _ip(request)
    d.battery, d.charging = body.battery, body.charging
    if body.app_version:
        d.app_version = body.app_version
    d.state = {"current_card_id": body.current_card_id, "cached_file_ids": body.cached_file_ids[:200],
               "free_mb": body.free_mb,
               # последний сбой помним, пока не придёт новый (видно на вкладке «Телефоны»)
               "crash": body.crash or (d.state or {}).get("crash"),
               "shows_batch": (d.state or {}).get("shows_batch")}
    _save_shows(db, d, body)
    if body.shows_batch and body.shows:
        d.state["shows_batch"] = body.shows_batch
    if body.android_model:
        d.android_model = body.android_model
    if not d.model:
        d.model = detect_model(db, d.android_model, body.device_name)
    if body.device_name:
        d.state["device_name"] = body.device_name
    shop = db.get(DimShop, d.shop_id) if d.shop_id else None
    cards = feed_for(db, shop, d.model)
    wall = wall_card_for(db, d)
    if wall:
        cards = [wall]  # телефон в включённой «стене» показывает только её
    out = {"settings": {"idle_seconds": IDLE_SECONDS, "poll_seconds": POLL_SECONDS, "sound": SOUND,
                        "download": _download_settings(d)},
           "device": {"id": d.id, "shop": _shop_name(shop), "model": d.model, "label": d.label},
           "app": apk_for_device(db, d),
           "cards": cards}
    rev = _rev(out)
    db.commit()
    if body.rev == rev:
        return {"rev": rev, "unchanged": True}
    return {"rev": rev, **out}


@router.get("/device/files/{file_id}")
def device_file(file_id: int, x_device_token: str | None = Header(None),
                db: Session = Depends(get_db)) -> FileResponse:
    _device(db, x_device_token)
    used = db.execute(select(ShowcaseCard.id).where(
        ShowcaseCard.file_id == file_id, ShowcaseCard.status == "published").limit(1)).first() \
        or db.execute(select(ShowcaseWall.id).where(
            ShowcaseWall.file_id == file_id, ShowcaseWall.is_active.is_(True)).limit(1)).first()
    if not used:
        raise HTTPException(404, "Файл не используется на витрине")
    f = db.get(LmsFile, file_id)
    if not f:
        raise HTTPException(404, "Файл не найден")
    path = core.file_path(f.storage_key)
    if not path.exists():
        raise HTTPException(404, "Файл отсутствует в хранилище")
    mime = f.mime or "application/octet-stream"
    db.close()
    # Файл карточки не меняется (новый ролик = новый file_id) — кэш надолго.
    return FileResponse(path, media_type=mime, headers={"Cache-Control": "private, max-age=2592000"})


# ── «Стена»: несколько телефонов в ряд как один экран (с 0.5.0) ──────────

WALL_MIN_VERSION = 500  # 0.5.0 — старые версии «стену» не понимают и показывают обычную ленту
WALL_KINDS = ("video", "image", "move", "text", "numbers")  # move — картинка проезжает по ряду


def _ver_code(v: str | None) -> int:
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)", v or "")
    return int(m[1]) * 10000 + int(m[2]) * 100 + int(m[3]) if m else 0


def _wall_of(db: Session, device_id: int) -> ShowcaseWall | None:
    for w in db.execute(select(ShowcaseWall).where(ShowcaseWall.is_active.is_(True))
                        .order_by(ShowcaseWall.id)).scalars():
        if device_id in (w.device_ids or []):
            return w
    return None


def wall_card_for(db: Session, d: ShowcaseDevice) -> dict[str, Any] | None:
    """Карточка kind=wall для телефона из включённой «стены»: какой он по счёту,
    сколько их, зазор, что показывать. id=0 — показы не считаются."""
    if _ver_code(d.app_version) < WALL_MIN_VERSION:
        return None
    w = _wall_of(db, d.id)
    if not w:
        return None
    ids = list(w.device_ids or [])
    if w.kind in ("video", "image", "move") and not w.file_id:
        return None
    return {
        "id": 0, "kind": "wall", "heading": None, "body": None, "price": None, "old_price": None,
        "price_note": None, "kk": {}, "duration_s": 10, "bg": None, "style": None,
        "file": _file_info(db, w.file_id) if w.kind in ("video", "image", "move") else None,
        "wall": {"id": w.id, "n": len(ids), "index": ids.index(d.id), "gap_mm": w.gap_mm,
                 "kind": w.kind, "text": w.text, "style": w.style or {},
                 "updated_at": w.updated_at.isoformat() if w.updated_at else None},
    }


@router.get("/device/time")
def device_time() -> dict[str, int]:
    """Время сервера (мс) — телефоны «стены» сверяют по нему часы, чтобы кадры совпадали."""
    return {"t": int(datetime.now(timezone.utc).timestamp() * 1000)}


class WallIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    device_ids: list[int] = Field(default_factory=list, max_length=30)
    kind: str = Field("numbers", pattern="^(video|image|move|text|numbers)$")
    file_id: int | None = None
    text: str | None = Field(None, max_length=500)
    style: dict[str, Any] | None = None
    gap_mm: int = Field(8, ge=0, le=100)
    is_active: bool = False


def _clean_wall_style(st: dict[str, Any] | None) -> dict[str, Any] | None:
    st = st or {}
    out: dict[str, Any] = {}
    for k in ("color", "bg"):
        v = str(st.get(k) or "").strip().upper()
        if HEX.fullmatch(v):
            out[k] = v
    for k, lo, hi in (("size_pct", 10, 90), ("speed_mm_s", 5, 400)):
        try:
            if st.get(k) is not None:
                out[k] = max(lo, min(hi, int(st[k])))
        except (TypeError, ValueError):
            pass
    if st.get("dir") in ("ltr", "rtl"):
        out["dir"] = st["dir"]  # куда едет строка/картинка: ltr — слева направо, по умолчанию rtl
    if st.get("font") in ("sans", "condensed", "serif", "mono", "light", "black"):
        out["font"] = st["font"]
    return out or None


def _wall_out(db: Session, w: ShowcaseWall, devs: dict[int, ShowcaseDevice] | None = None) -> dict[str, Any]:
    f = db.get(LmsFile, w.file_id) if w.file_id else None
    devs = devs if devs is not None else {
        d.id: d for d in db.execute(select(ShowcaseDevice).where(
            ShowcaseDevice.id.in_(w.device_ids or [0]))).scalars()}
    now = datetime.now(timezone.utc)
    items = []
    for i in w.device_ids or []:
        d = devs.get(i)
        shop = db.get(DimShop, d.shop_id) if d and d.shop_id else None
        items.append({"id": i, "shop": _shop_name(shop), "model": d.model if d else None,
                      "label": d.label if d else None, "app_version": d.app_version if d else None,
                      "ok_version": bool(d) and _ver_code(d.app_version) >= WALL_MIN_VERSION,
                      "online": bool(d and d.last_seen_at and now - d.last_seen_at < timedelta(minutes=10)),
                      "is_active": bool(d and d.is_active)})
    return {"id": w.id, "title": w.title, "device_ids": w.device_ids or [], "devices": items,
            "kind": w.kind, "file_id": w.file_id, "file": core.file_out(f) if f else None,
            "text": w.text, "style": w.style or {}, "gap_mm": w.gap_mm, "is_active": w.is_active,
            "updated_at": w.updated_at}


def _apply_wall(db: Session, w: ShowcaseWall, body: WallIn) -> None:
    ids: list[int] = []
    for i in body.device_ids:
        if i not in ids:
            ids.append(i)
    if ids:
        found = set(db.execute(select(ShowcaseDevice.id).where(ShowcaseDevice.id.in_(ids))).scalars())
        if missing := [i for i in ids if i not in found]:
            raise HTTPException(404, f"Нет телефонов: {missing}")
    if body.is_active:
        if len(ids) < 2:
            raise HTTPException(422, "В «стене» нужно хотя бы 2 телефона")
        if body.kind in ("video", "image", "move") and not body.file_id:
            raise HTTPException(422, "Загрузите файл: без него «стена» не покажется")
        if body.kind == "text" and not (body.text or "").strip():
            raise HTTPException(422, "Введите текст бегущей строки")
        for o in db.execute(select(ShowcaseWall).where(ShowcaseWall.is_active.is_(True),
                                                        ShowcaseWall.id != (w.id or 0))).scalars():
            if both := set(ids) & set(o.device_ids or []):
                raise HTTPException(409, f"Телефоны {sorted(both)} уже в другой включённой «стене»: {o.title}")
    w.title = body.title.strip() or "Стена"
    w.device_ids = ids
    w.kind = body.kind
    w.file_id = body.file_id if body.kind in ("video", "image", "move") else None
    w.text = (body.text or "").strip() or None
    w.style = _clean_wall_style(body.style)
    w.gap_mm = body.gap_mm
    w.is_active = body.is_active


@router.get("/admin/walls")
def list_walls(_: User = Depends(content_manager), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    walls = db.execute(select(ShowcaseWall).order_by(ShowcaseWall.id.desc())).scalars().all()
    devs = {d.id: d for d in db.execute(select(ShowcaseDevice)).scalars()}
    return [_wall_out(db, w, devs) for w in walls]


@router.post("/admin/walls")
def create_wall(body: WallIn, _: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, Any]:
    w = ShowcaseWall(title=body.title)
    _apply_wall(db, w, body)
    db.add(w)
    db.commit()
    if w.is_active:
        push_to_r2(db, w.file_id)
    db.refresh(w)
    return _wall_out(db, w)


@router.put("/admin/walls/{wall_id}")
def update_wall(wall_id: int, body: WallIn, _: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    w = db.get(ShowcaseWall, wall_id)
    if not w:
        raise HTTPException(404, "«Стена» не найдена")
    old_file = w.file_id
    _apply_wall(db, w, body)
    db.commit()
    if w.is_active:
        push_to_r2(db, w.file_id)
    else:
        release_from_r2(db, w.file_id)
    if old_file and old_file != w.file_id:
        release_from_r2(db, old_file)
    db.refresh(w)
    return _wall_out(db, w)


@router.delete("/admin/walls/{wall_id}")
def delete_wall(wall_id: int, _: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, bool]:
    w = db.get(ShowcaseWall, wall_id)
    if not w:
        raise HTTPException(404, "«Стена» не найдена")
    fid = w.file_id
    db.delete(w)
    db.commit()
    release_from_r2(db, fid)
    return {"ok": True}


APK_PREFIX = "NovaShowcase-"


_NO_STORE = {"Cache-Control": "no-store"}
_APK_RE = re.compile(r"^NovaShowcase-(\d+)\.(\d+)\.(\d+)\.apk$")


def latest_apk(db: Session) -> LmsFile | None:
    return db.execute(select(LmsFile).where(LmsFile.original_name.like(f"{APK_PREFIX}%.apk"))
                      .order_by(LmsFile.id.desc()).limit(1)).scalar_one_or_none()


def apk_info(db: Session) -> dict[str, Any] | None:
    """Последняя версия приложения для автообновления. versionCode из имени файла:
    NovaShowcase-0.2.0.apk → 0*10000 + 2*100 + 0 = 200 (так же задан в build.gradle)."""
    f = latest_apk(db)
    m = _APK_RE.match(f.original_name or "") if f else None
    if not f or not m:
        return None
    a, b, c = (int(x) for x in m.groups())
    return {"version_name": f"{a}.{b}.{c}", "version_code": a * 10000 + b * 100 + c,
            "url": f"/api/showcase/download?f={f.id}", "size": f.size_bytes}


def _rollout_pct(uploaded_at: datetime | None) -> int:
    """Какой доле телефонов уже предлагаем новую версию: 10% первые 3 ч, потом
    равномерно до 100% к 24 ч. Плохая сборка → переименовать/удалить файл, пока не все."""
    if uploaded_at is None:
        return 100
    h = (datetime.now(timezone.utc) - uploaded_at).total_seconds() / 3600
    if h < ROLLOUT_FIRST_HOURS:
        return ROLLOUT_FIRST_PCT
    frac = min(1.0, (h - ROLLOUT_FIRST_HOURS) / (ROLLOUT_HOURS - ROLLOUT_FIRST_HOURS))
    return int(ROLLOUT_FIRST_PCT + (100 - ROLLOUT_FIRST_PCT) * frac)


def apk_for_device(db: Session, d: ShowcaseDevice) -> dict[str, Any] | None:
    """Версия для конкретного телефона с учётом поэтапной раскатки."""
    info = apk_info(db)
    if info is None or d.id in _pilot_ids():
        return info
    f = latest_apk(db)
    if _bucket(d.id) < _rollout_pct(f.created_at if f else None):
        return info
    return None  # очередь телефона ещё не подошла — остаётся на своей версии


@router.get("/download")
@router.get("/app.apk")  # старый адрес; Cloudflare кэширует *.apk сам — QR ведёт на /download
def app_apk(f: int | None = None, db: Session = Depends(get_db)) -> FileResponse:
    """Открытая ссылка на последнюю версию приложения (QR в «Материалы → APK»):
    демо-телефон не залогинен на платформе. Новая версия = загрузить файл
    NovaShowcase-<версия>.apk (POST /api/lms/files); отдаётся самый свежий.
    ?f=<id> — конкретная версия (автообновление качает ровно ту, что объявил sync).
    Секрета в APK нет — привязка к магазину всё равно только по QR магазина."""
    rec = db.get(LmsFile, f) if f else latest_apk(db)
    if rec is not None and not _APK_RE.match(rec.original_name or ""):
        rec = None  # по ?f= отдаём только файлы приложения, не любые материалы
    f = rec
    if not f:
        raise HTTPException(404, "Приложение ещё не загружено", headers=_NO_STORE)
    path = core.file_path(f.storage_key)
    if not path.exists():
        raise HTTPException(404, "Файл отсутствует в хранилище", headers=_NO_STORE)
    name = f.original_name
    db.close()
    return FileResponse(path, media_type="application/vnd.android.package-archive", filename=name,
                        headers={"Cache-Control": "no-cache"})


# ── Админка: карточки ────────────────────────────────────────────────────


HEX = re.compile(r"#[0-9A-F]{6}")


class TextStyle(BaseModel):
    """Оформление текста. Пусто/None — как раньше (белый, sans, слева, по центру по высоте)."""
    font: str | None = Field(None, pattern="^(sans|condensed|serif|mono|light|black)$")
    align: str | None = Field(None, pattern="^(left|center|right)$")
    valign: str | None = Field(None, pattern="^(top|center|bottom)$")
    heading_size: int | None = Field(None, ge=16, le=96)   # sp, по умолчанию 44
    body_size: int | None = Field(None, ge=12, le=48)      # 22
    price_size: int | None = Field(None, ge=24, le=120)    # 60
    color: str | None = None        # цвет текста, по умолчанию белый
    price_color: str | None = None  # цвет цены, по умолчанию как текст
    note_color: str | None = None   # цвет плашки (фон), по умолчанию полупрозрачный белый
    upper: bool | None = None       # заголовок ЗАГЛАВНЫМИ
    italic: bool | None = None      # заголовок курсивом
    shade: int | None = Field(None, ge=0, le=90)  # затемнение картинки фона, %

    @field_validator("color", "price_color", "note_color")
    @classmethod
    def _hex(cls, v: str | None) -> str | None:
        if not v:
            return None
        v = v.strip().upper()
        if not HEX.fullmatch(v):
            raise ValueError("Цвет — в виде #RRGGBB")
        return v

    def clean(self) -> dict[str, Any] | None:
        d = {k: v for k, v in self.model_dump().items() if v not in (None, False)}
        return d or None


class MediaStyle(BaseModel):
    fit: str | None = Field(None, pattern="^(cover|contain|stretch)$")
    ax: float | None = Field(None, ge=0, le=1)   # 0 — левый край, 0.5 — центр, 1 — правый
    ay: float | None = Field(None, ge=0, le=1)   # 0 — верх, 1 — низ
    zoom: int | None = Field(None, ge=100, le=300)  # %
    bg: str | None = None                          # цвет полей

    @field_validator("bg")
    @classmethod
    def _hex(cls, v: str | None) -> str | None:
        if not v:
            return None
        v = v.strip().upper()
        if not HEX.fullmatch(v):
            raise ValueError("Цвет — в виде #RRGGBB")
        return v

    def clean(self) -> dict[str, Any] | None:
        d = self.model_dump()
        if d["ax"] == 0.5:
            d["ax"] = None
        if d["ay"] == 0.5:
            d["ay"] = None
        if d["zoom"] == 100:
            d["zoom"] = None
        d = {k: v for k, v in d.items() if v is not None}
        return d or None


class CardIn(BaseModel):
    kind: str = Field("promo", pattern="^(video|image|price|promo)$")
    title: str = Field(min_length=1, max_length=255)
    heading: str | None = Field(None, max_length=255)
    body: str | None = None
    price: int | None = Field(None, ge=0)
    old_price: int | None = Field(None, ge=0)
    price_note: str | None = Field(None, max_length=255)
    channel_prices: dict[str, dict[str, int | None]] | None = None
    file_id: int | None = None
    duration_s: int = Field(10, ge=3, le=600)
    starts_on: date | None = None
    ends_on: date | None = None
    position: int = 0
    status: str = Field("draft", pattern="^(draft|published|archived)$")
    targets: dict[str, list[str]] = {}
    kk: dict[str, str | None] | None = None
    # цвета фона «Цены»/«Акции», 1–3 шт. «#RRGGBB»; пусто — фирменный градиент
    bg: list[str] | None = Field(None, max_length=3)
    style: TextStyle | None = None
    media: MediaStyle | None = None   # как показывать ролик/картинку (с 0.5.2)
    repeat: int = Field(1, ge=1, le=20)  # сколько раз подряд за один круг (с 0.5.3)

    @field_validator("bg")
    @classmethod
    def _hex(cls, v: list[str] | None) -> list[str] | None:
        if not v:
            return None
        out = []
        for x in v:
            x = (x or "").strip().upper()
            if not re.fullmatch(r"#[0-9A-F]{6}", x):
                raise ValueError("Цвет фона — в виде #RRGGBB")
            out.append(x)
        return out


def _clean_targets(t: dict[str, list[str]]) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for k in TARGET_KEYS:
        vals = sorted({str(v).strip() for v in (t.get(k) or []) if str(v).strip()})
        if vals:
            out[k] = vals
    return out


def _clean_channel_prices(cp: dict[str, dict[str, int | None]] | None) -> dict | None:
    out = {}
    for ch, v in (cp or {}).items():
        p, o = v.get("price"), v.get("old_price")
        if ch and (p is not None or o is not None):
            out[ch] = {"price": p, "old_price": o}
    return out or None


def _card_out(db: Session, c: ShowcaseCard) -> dict[str, Any]:
    kk = (c.i18n or {}).get("kk") or {}
    f = db.get(LmsFile, c.file_id) if c.file_id else None
    return {
        "id": c.id, "kind": c.kind, "title": c.title, "heading": c.heading, "body": c.body,
        "price": c.price, "old_price": c.old_price, "price_note": c.price_note,
        "channel_prices": c.channel_prices or {}, "file_id": c.file_id,
        "file": core.file_out(f) if f else None, "duration_s": c.duration_s,
        "starts_on": c.starts_on, "ends_on": c.ends_on, "position": c.position, "status": c.status,
        "targets": c.targets or {},
        "kk": {"heading": kk.get("heading"), "body": kk.get("body"), "price_note": kk.get("price_note")},
        "bg": _bg_colors(c) or [],
        "style": _style(c) or {},
        "media": _media(c) or {},
        "repeat": _repeat(c),
        "updated_at": c.updated_at,
    }


def _apply(c: ShowcaseCard, body: CardIn) -> None:
    if body.starts_on and body.ends_on and body.ends_on < body.starts_on:
        raise HTTPException(422, "Дата окончания раньше даты начала")
    if body.status == "published" and body.kind in ("video", "image") and not body.file_id:
        raise HTTPException(422, "Загрузите файл: без него карточка не покажется")
    for k in ("kind", "status", "price", "old_price", "file_id", "duration_s",
              "starts_on", "ends_on", "position"):
        setattr(c, k, getattr(body, k))
    for k in ("heading", "body", "price_note"):  # пустая строка → NULL
        setattr(c, k, (getattr(body, k) or "").strip() or None)
    c.title = body.title.strip() or "Карточка"
    c.channel_prices = _clean_channel_prices(body.channel_prices)
    c.targets = _clean_targets(body.targets)
    kk = {k: (v or "").strip() for k, v in (body.kk or {}).items() if k in ("heading", "body", "price_note")}
    kk = {k: v for k, v in kk.items() if v}
    c.i18n = {"kk": kk} if kk else None
    bg: dict[str, Any] = {}
    if body.kind in ("price", "promo"):
        if body.bg:
            bg["colors"] = body.bg
        st = body.style.clean() if body.style else None
        if st:
            bg["style"] = st
    else:
        md = body.media.clean() if body.media else None
        if md:
            bg["media"] = md
    if body.repeat > 1:
        bg["repeat"] = body.repeat
    c.bg = bg or None


PDF_MAX_PAGES = 20
PDF_WIDTH = 1080   # px по ширине — как экран телефона


@router.post("/admin/pdf")
async def upload_pdf(file: UploadFile = File(...), user: User = Depends(content_manager),
                     db: Session = Depends(get_db)) -> dict[str, Any]:
    """PDF → картинки (по одной на страницу, JPEG 1080 px). Телефону PDF не нужен:
    он показывает обычные картинки, обновлять приложение не надо."""
    import pymupdf as fitz

    data = await file.read()
    if len(data) > settings.lms_max_upload_mb * 1024 * 1024:
        raise HTTPException(413, f"Файл больше {settings.lms_max_upload_mb} МБ")
    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception:  # noqa: BLE001
        raise HTTPException(422, "Не получилось открыть PDF")
    if doc.needs_pass:
        raise HTTPException(422, "PDF защищён паролем")
    base = re.sub(r"\.pdf$", "", (file.filename or "pdf").rsplit("/", 1)[-1], flags=re.I)[:200]
    out = []
    for i, page in enumerate(doc):
        if i >= PDF_MAX_PAGES:
            break
        zoom = PDF_WIDTH / max(page.rect.width, 1)
        jpg = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False).tobytes("jpeg", jpg_quality=88)
        key = f"app/{date.today():%Y/%m}/{secrets.token_hex(8)}.jpg"
        path = core.file_path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(jpg)
        name = f"{base} — стр. {i + 1}.jpg" if doc.page_count > 1 else f"{base}.jpg"
        rec = LmsFile(storage_key=key, original_name=name[:255], mime="image/jpeg", size_bytes=len(jpg),
                      kind="image", uploaded_by_user_id=user.id)
        db.add(rec)
        db.flush()
        out.append(core.file_out(rec))
    pages = doc.page_count
    doc.close()
    if not out:
        raise HTTPException(422, "В PDF нет страниц")
    db.commit()
    return {"pages": pages, "files": out}


@router.get("/admin/cards")
def list_cards(_: User = Depends(content_manager), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(select(ShowcaseCard).order_by(ShowcaseCard.position, ShowcaseCard.id.desc())).scalars().all()
    since = _today() - timedelta(days=6)
    stats = {r.card_id: r for r in db.execute(
        select(ShowcaseShow.card_id, func.sum(ShowcaseShow.shows).label("shows"),
               func.sum(ShowcaseShow.seconds).label("seconds"),
               func.count(func.distinct(ShowcaseDevice.shop_id)).label("shops"))
        .join(ShowcaseDevice, ShowcaseDevice.id == ShowcaseShow.device_id)
        .where(ShowcaseShow.day >= since).group_by(ShowcaseShow.card_id)).all()}
    out = []
    for c in rows:
        o = _card_out(db, c)
        st = stats.get(c.id)
        o["stats_7d"] = {"shows": int(st.shows), "seconds": int(st.seconds), "shops": int(st.shops)} if st else None
        out.append(o)
    return out


@router.post("/admin/cards")
def create_card(body: CardIn, user: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    c = ShowcaseCard(created_by_user_id=user.id, title=body.title)
    _apply(c, body)
    db.add(c)
    db.commit()
    if c.status == "published":
        push_to_r2(db, c.file_id)
    return _card_out(db, c)


@router.put("/admin/cards/{card_id}")
def update_card(card_id: int, body: CardIn, _: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    c = db.get(ShowcaseCard, card_id)
    if not c:
        raise HTTPException(404, "Карточка не найдена")
    old_file = c.file_id
    _apply(c, body)
    db.commit()
    if c.status == "published":
        push_to_r2(db, c.file_id)
    else:
        release_from_r2(db, c.file_id)
    if old_file and old_file != c.file_id:
        release_from_r2(db, old_file)  # заменили файл — старый из R2 убираем
    db.refresh(c)
    return _card_out(db, c)


@router.delete("/admin/cards/{card_id}")
def delete_card(card_id: int, _: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, bool]:
    c = db.get(ShowcaseCard, card_id)
    if not c:
        raise HTTPException(404, "Карточка не найдена")
    fid = c.file_id
    db.delete(c)
    db.commit()
    release_from_r2(db, fid)
    return {"ok": True}


@router.get("/admin/options")
def options(_: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Из чего собирать «кому показывать»: сети/регионы/города магазинов, модели
    (наши из «Сравнения смартфонов» + уже проставленные на телефонах)."""
    rows = db.execute(select(DimShop.channel, DimShop.region, DimShop.city)
                      .where(DimShop.channel != "OFFICE").distinct()).all()
    models = {n for (n,) in db.execute(select(PhoneCompare.name).where(
        PhoneCompare.is_ours.is_(True), PhoneCompare.active.is_(True)))}
    models |= {m for (m,) in db.execute(select(ShowcaseDevice.model).where(
        ShowcaseDevice.model.is_not(None)).distinct())}
    return {
        "channels": sorted({r[0] for r in rows if r[0]}),
        "regions": sorted({r[1] for r in rows if r[1]}),
        "cities": sorted({r[2] for r in rows if r[2]}),
        "models": sorted(models, key=str.lower),
    }


_CHANNEL_WORDS = {
    "мечта": "MM", "mechta": "MM", "технодом": "TD", "technodom": "TD", "сулпак": "SU",
    "sulpak": "SU", "эврика": "EV", "evrika": "EV", "каспи": "KC", "kaspi": "KC",
    "билайн": "BEE", "beeline": "BEE", "алсер": "ALS", "alser": "ALS",
}
# города в dim_shops.city — латиницей
_CITY_WORDS = {
    "алматы": "Almaty", "астана": "Astana", "шымкент": "Shymkent", "караганда": "Karaganda",
    "актобе": "Aktobe", "атырау": "Atyrau", "актау": "Aktau", "павлодар": "Pavlodar",
    "костанай": "Kostanay", "уральск": "Oral", "орал": "Oral", "тараз": "Taraz",
    "семей": "Semey", "кызылорда": "Kyzylorda", "петропавловск": "Petropavl",
    "усть-каменогорск": "Oskemen", "оскемен": "Oskemen", "туркестан": "Turkistan",
    "талдыкорган": "Taldykorgan", "экибастуз": "Ekibastuz", "кокшетау": "Kokshetau",
}


@router.get("/admin/shops")
def search_shops(q: str = "", ids: str = "", _: User = Depends(content_manager),
                 db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Поиск магазина по названию/городу (до 30), либо по списку id (ids=1,2,3)."""
    stmt = select(DimShop).where(DimShop.channel != "OFFICE")
    if ids:
        id_list = [int(x) for x in ids.split(",") if x.strip().isdigit()][:200]
        stmt = stmt.where(DimShop.id.in_(id_list or [0]))
    else:
        for word in q.split()[:5]:
            ch = _CHANNEL_WORDS.get(word.lower().strip(",."))
            if ch:  # «мечта», «sulpak»… → код сети
                stmt = stmt.where(DimShop.channel == ch)
                continue
            like = f"%{_CITY_WORDS.get(word.lower(), word)}%"
            stmt = stmt.where(or_(DimShop.name.ilike(like), DimShop.display_name.ilike(like),
                                  DimShop.city.ilike(like), DimShop.channel.ilike(like)))
        stmt = stmt.order_by(DimShop.channel, DimShop.city, DimShop.name).limit(30)
    return [{"id": s.id, "name": _shop_name(s), "channel": s.channel, "region": s.region, "city": s.city}
            for s in db.execute(stmt).scalars()]


@router.get("/admin/preview")
def preview(shop_id: int, model: str | None = None, _: User = Depends(content_manager),
            db: Session = Depends(get_db)) -> dict[str, Any]:
    """Что сегодня покажет телефон модели `model` в магазине `shop_id`."""
    shop = db.get(DimShop, shop_id)
    if not shop:
        raise HTTPException(404, "Магазин не найден")
    return {"shop": _shop_name(shop), "channel": shop.channel, "cards": feed_for(db, shop, model)}


# ── Админка: QR и телефоны ───────────────────────────────────────────────


@router.get("/admin/shops/{shop_id}/qr.svg")
def shop_qr(shop_id: int, _: User = Depends(content_manager), db: Session = Depends(get_db)) -> Response:
    if not db.get(DimShop, shop_id):
        raise HTTPException(404, "Магазин не найден")
    return _qr_svg(shop_id)


@router.get("/admin/shops/{shop_id}/code")
def shop_code_text(shop_id: int, _: User = Depends(content_manager),
                   db: Session = Depends(get_db)) -> dict[str, str]:
    """Текст QR — для ввода вручную, если камера телефона не читает код."""
    if not db.get(DimShop, shop_id):
        raise HTTPException(404, "Магазин не найден")
    return {"code": short_code(shop_id)}


# ── Промоутер: QR своего магазина (привязывает демо-телефоны сам) ────────


def _my_shops(db: Session, user: User) -> list[DimShop]:
    """Текущие магазины промоутера (назначения без valid_to)."""
    p = db.execute(select(DimPromoter).where(DimPromoter.user_id == user.id)).scalar_one_or_none()
    if not p:
        return []
    return list(db.execute(
        select(DimShop).join(PromoterAssignment, PromoterAssignment.shop_id == DimShop.id)
        .where(PromoterAssignment.promoter_id == p.id, PromoterAssignment.valid_to.is_(None))
        .order_by(PromoterAssignment.valid_from.desc())
    ).scalars().unique())


@router.get("/my-shops")
def my_shops(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Магазины промоутера с кодом для привязки витринных телефонов.
    Сколько телефонов уже привязано — чтобы промоутер видел, что всё прошло."""
    shops = _my_shops(db, user)
    counts = dict(db.execute(
        select(ShowcaseDevice.shop_id, func.count()).where(
            ShowcaseDevice.shop_id.in_([s.id for s in shops] or [0]), ShowcaseDevice.is_active.is_(True))
        .group_by(ShowcaseDevice.shop_id)).all())
    return [{"id": s.id, "name": _shop_name(s), "channel": s.channel, "city": s.city,
             "code": short_code(s.id), "devices": counts.get(s.id, 0)} for s in shops]


@router.get("/my-shops/{shop_id}/qr.svg")
def my_shop_qr(shop_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> Response:
    if shop_id not in {s.id for s in _my_shops(db, user)}:
        raise HTTPException(404, "Это не ваш магазин")
    return _qr_svg(shop_id)


def _qr_svg(shop_id: int) -> Response:
    import io

    import segno

    buf = io.BytesIO()  # svg() с xmlns — иначе <img> не покажет (svg_inline его не ставит)
    segno.make(qr_payload(shop_id), error="m").save(buf, kind="svg", scale=8, border=2, xmldecl=False)
    return Response(buf.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "private, max-age=3600"})


def _device_out(d: ShowcaseDevice, shop: DimShop | None, now: datetime) -> dict[str, Any]:
    online = bool(d.last_seen_at and now - d.last_seen_at <= timedelta(minutes=ONLINE_MINUTES))
    return {
        "id": d.id, "shop_id": d.shop_id, "shop": _shop_name(shop),
        "channel": shop.channel if shop else None, "region": shop.region if shop else None,
        "city": shop.city if shop else None, "model": d.model, "android_model": d.android_model,
        "manufacturer": d.manufacturer, "app_version": d.app_version, "label": d.label,
        "is_active": d.is_active, "registered_at": d.registered_at, "last_seen_at": d.last_seen_at,
        "online": online, "battery": d.battery, "charging": d.charging,
        "current_card_id": (d.state or {}).get("current_card_id"),
        "crash": (d.state or {}).get("crash"),
        "device_name": (d.state or {}).get("device_name"),
    }


@router.get("/admin/devices")
def list_devices(_: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    today = _today()
    rows = db.execute(select(ShowcaseDevice, DimShop).outerjoin(DimShop, DimShop.id == ShowcaseDevice.shop_id)
                      .order_by(DimShop.channel, DimShop.city, DimShop.name, ShowcaseDevice.id)).all()
    # Здоровье: карточки читаем один раз, а не на каждый телефон
    cards = db.execute(select(ShowcaseCard).where(ShowcaseCard.status == "published")).scalars().all()
    apk = apk_info(db)
    latest = apk["version_name"] if apk else None
    shows_today = dict(db.execute(select(ShowcaseShow.device_id, func.sum(ShowcaseShow.shows))
                                  .where(ShowcaseShow.day == today).group_by(ShowcaseShow.device_id)).all())
    devices = []
    for d, s in rows:
        out = _device_out(d, s, now)
        need = {c.file_id for c in cards if c.file_id and card_matches(c, s, d.model, today)}
        have = set((d.state or {}).get("cached_file_ids") or [])
        out["files_missing"] = len(need - have)
        out["shows_today"] = int(shows_today.get(d.id) or 0)
        out["issues"] = _issues(out, now, latest)
        devices.append(out)
    active = [d for d in devices if d["is_active"]]
    count = lambda key: sum(1 for d in active if key in d["issues"])  # noqa: E731
    return {
        "devices": devices,
        "summary": {
            "total": len(active), "online": sum(d["online"] for d in active),
            "shops": len({d["shop_id"] for d in active if d["shop_id"]}),
            "no_model": sum(1 for d in active if not d["model"]),
            "ok": sum(1 for d in active if not d["issues"]),
            "offline_1h": count("offline_1h"), "offline_24h": count("offline_24h"),
            "old_version": count("old_version"), "low_battery": count("low_battery"),
            "files_missing": count("files_missing"), "crash": count("crash"),
            "no_shows": count("no_shows"),
        },
        "latest_version": latest,
        "online_minutes": ONLINE_MINUTES,
    }


def _issues(d: dict[str, Any], now: datetime, latest: str | None) -> list[str]:
    """Что не так с телефоном (коды для фильтров на вкладке «Телефоны»)."""
    out = []
    seen = d["last_seen_at"]
    gone = (now - seen) if seen else None
    if gone is None or gone > timedelta(hours=24):
        out.append("offline_24h")
    elif gone > timedelta(hours=1):
        out.append("offline_1h")
    if latest and d["app_version"] and d["app_version"] != latest:
        out.append("old_version")
    if d["battery"] is not None and d["battery"] < 20 and not d["charging"]:
        out.append("low_battery")
    if d["files_missing"]:
        out.append("files_missing")
    if d["crash"]:
        out.append("crash")
    # на связи, приложение умеет считать (0.3.3+), а показов сегодня нет — заставка не включается
    ver = tuple(int(x) for x in re.findall(r"\d+", d["app_version"] or "")[:3])
    if d["online"] and ver >= (0, 3, 3) and not d["shows_today"] and datetime.now(TZ).hour >= 12:
        out.append("no_shows")
    return out


class DeviceIn(BaseModel):
    model: str | None = Field(None, max_length=100)
    label: str | None = Field(None, max_length=100)
    is_active: bool = True
    shop_id: int | None = None


@router.put("/admin/devices/{device_id}")
def update_device(device_id: int, body: DeviceIn, _: User = Depends(content_manager),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    d = db.get(ShowcaseDevice, device_id)
    if not d:
        raise HTTPException(404, "Телефон не найден")
    if body.shop_id is not None and body.shop_id != d.shop_id:
        if not db.get(DimShop, body.shop_id):
            raise HTTPException(404, "Магазин не найден")
        d.shop_id = body.shop_id
    d.model = (body.model or "").strip() or None
    d.label = (body.label or "").strip() or None
    d.is_active = body.is_active
    db.commit()
    shop = db.get(DimShop, d.shop_id) if d.shop_id else None
    return _device_out(d, shop, datetime.now(timezone.utc))
