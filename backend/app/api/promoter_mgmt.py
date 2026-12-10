"""Управление промоутерами для ситименеджеров / региональных (role=manager).

Право: role=admin ИЛИ (role=manager AND can_manage_promoters=TRUE).
Скоуп: пересечение user_channels × user_regions × user_cities — менеджер видит и
трогает только промоутеров/магазины своих каналов/регионов/городов (как prom-editor).

Операции: список, создание (+ сразу назначение на магазин), правка
(имя/телефон/почта/канал/тип), перевод в другой магазин. Учётки для входа
по-прежнему создаёт admin (в /api/admin/promoters) — здесь только реестр.
"""
from __future__ import annotations

import re
from datetime import date, timedelta

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import distinct, func, or_, select
from sqlalchemy.orm import Session

from app.api.admin import CANONICAL_CHANNELS, CANONICAL_REGIONS
from app.api.promoters import check_birth_date
from app.api.promoters import (
    Credentials,
    PromoterOut,
    ReassignPayload,
    _promoter_to_out,
    credentials_for,
    ensure_promoter_account,
)
from app.auth.deps import get_current_user
from app.db.models import DimPromoter, DimShop, PromoterAssignment, User
from app.db.session import get_db

router = APIRouter(prefix="/api/promoter-mgmt", tags=["promoter-mgmt"])

# Синтетический lms_id для созданных вручную промоутеров (нет в LMS). Высокий
# диапазон, чтобы не пересекаться с настоящими LMS-id при будущих импортах.
MANUAL_LMS_BASE = 900_000_000

# Каналы, где работают промоутеры (для валидации/опций).
PROMOTER_CHANNELS = ["MM", "SU", "TD", "EV", "DNS"]  # DNS — с 09.12.2026

# Чистка подписей магазинов в селекте (имена в БД не трогаем — выбор по id):
#  - SU (Сулпак): показываем только код (первый токен), а многословные копии
#    «<код> Arena_S …» убираем, если есть строка с чистым кодом (продажи лежат
#    под чистым кодом в 71/72 случаев).
#  - MM (Мечта): убираем копии-склады «… приёмка / витрина», если есть чистый
#    оригинал без этого суффикса.
_SU_CODE_RE = re.compile(r"^\s*([0-9A-Za-zА-Яа-я]+)")
_MM_COPY_RE = re.compile(r"\s*(приёмка|приемка|витрина)\s*$", re.IGNORECASE)


def _norm_ws(s: str | None) -> str:
    return re.sub(r"\s+", " ", (s or "").strip())


def _shop_display_options(shops: list) -> list[tuple]:
    """(shop, display_name) после чистки дублей SU/MM. Порядок сохраняется."""
    su_pure_codes: set[str] = set()
    mm_names: set[str] = set()
    for s in shops:
        n = _norm_ws(s.name)
        if s.channel == "SU":
            m = _SU_CODE_RE.match(n)
            if m and n.upper() == m.group(1).upper():
                su_pure_codes.add(m.group(1).upper())
        elif s.channel == "MM":
            mm_names.add(n)

    out: list[tuple] = []
    for s in shops:
        n = _norm_ws(s.name)
        if s.channel == "SU":
            m = _SU_CODE_RE.match(n)
            code = m.group(1) if m else n
            # Многословная копия при наличии чистого кода — убираем.
            if n.upper() != code.upper() and code.upper() in su_pure_codes:
                continue
            out.append((s, s.display_name or code))
        elif s.channel == "MM" and _MM_COPY_RE.search(n):
            clean = _norm_ws(_MM_COPY_RE.sub("", n))
            if clean and clean in mm_names:
                continue  # копия-склад при наличии чистого оригинала
            out.append((s, s.name))
        else:
            out.append((s, s.name))
    return out


# ── Право и скоуп ────────────────────────────────────────────────────────


def require_manage_promoters(user: User = Depends(get_current_user)) -> User:
    if user.role == "admin":
        return user
    if user.role == "manager" and user.can_manage_promoters:
        return user
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        "У вас нет права управлять промоутерами",
    )


def _scope(user: User) -> tuple[list[str], list[str], list[str]]:
    return (
        [c.channel for c in user.channels],
        [r.region for r in user.regions],
        [c.city for c in user.cities],
    )


def _in_scope(
    user: User, channel: str | None, region: str | None, city: str | None
) -> bool:
    """Попадает ли (канал, регион, город) в скоуп менеджера. admin — всегда."""
    if user.role == "admin":
        return True
    ch, rg, cty = _scope(user)
    if not ch or (channel or "") not in ch:
        return False
    if not rg or (region or "") not in rg:
        return False
    if cty and (city or "") not in cty:
        return False
    return True


def _can_touch_shop(user: User, shop: DimShop) -> bool:
    return _in_scope(user, shop.channel, shop.region, shop.city)


def _can_touch_promoter(user: User, p: DimPromoter, db: Session) -> bool:
    """Менеджер видит/трогает промоутера только своего региона (как и магазины).
    Регион берётся от текущего назначенного магазина, а если магазина нет —
    от региона/города промоутера из LMS (dim_promoters.lms_region/lms_city)."""
    if user.role == "admin":
        return True
    cur = db.execute(
        select(PromoterAssignment)
        .where(
            PromoterAssignment.promoter_id == p.id,
            PromoterAssignment.valid_to.is_(None),
        )
        .order_by(PromoterAssignment.valid_from.desc())
    ).scalars().first()
    if cur and cur.shop_id:
        shop = db.get(DimShop, cur.shop_id)
        if shop:
            return _can_touch_shop(user, shop)
    # Нет магазина — скоупим по региону/городу промоутера из LMS.
    return _in_scope(user, p.channel, p.lms_region, p.lms_city)


# ── Schemas ────────────────────────────────────────────────────────────


class ScopeOut(BaseModel):
    is_admin: bool
    channels: list[str]
    regions: list[str]
    cities: list[str]  # пусто = все города в регионах
    promoter_types: list[str]


class ShopOption(BaseModel):
    id: int
    name: str
    channel: str
    region: str | None
    city: str | None


class PromoterCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=255)
    channel: str = Field(pattern="^(MM|SU|TD|EV|DNS)$")
    promoter_type: str = Field(pattern="^(SMKT|JMKT)$")
    shop_id: int
    # Телефон обязателен: это логин промоутера в приложении.
    phone: str = Field(min_length=10, max_length=20)
    email: str | None = Field(default=None, max_length=255)
    weekly_dayoff: int | None = Field(default=None, ge=0, le=6)
    # Обязательна: по ней приходит автопоздравление в ленте.
    birth_date: date
    # Дата приёма — от неё годовщина в ленте; не указали — сегодня (день добавления).
    hired_at: date | None = None
    note: str | None = None

    @field_validator("birth_date")
    @classmethod
    def _bd(cls, v: date | None) -> date | None:
        return check_birth_date(v)

    @field_validator("hired_at")
    @classmethod
    def _hd(cls, v: date | None) -> date | None:
        return check_hired_at(v)


def check_hired_at(v: date | None) -> date | None:
    if v and not date(2015, 1, 1) <= v <= date.today() + timedelta(days=60):
        raise ValueError("Дата приёма вне допустимого диапазона")
    return v


class PromoterCreatedOut(PromoterOut):
    credentials: Credentials | None = None


class PromoterMgmtUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=255)
    phone: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=255)
    channel: str | None = Field(default=None, pattern="^(MM|SU|TD|EV|DNS)$")
    promoter_type: str | None = Field(default=None, pattern="^(SMKT|JMKT)$")
    weekly_dayoff: int | None = Field(default=None, ge=0, le=6)
    birth_date: date | None = None
    hired_at: date | None = None

    @field_validator("birth_date")
    @classmethod
    def _bd(cls, v: date | None) -> date | None:
        return check_birth_date(v)

    @field_validator("hired_at")
    @classmethod
    def _hd(cls, v: date | None) -> date | None:
        return check_hired_at(v)


class SetActivePayload(BaseModel):
    is_active: bool


# ── Endpoints ──────────────────────────────────────────────────────────


@router.get("/scope", response_model=ScopeOut)
def my_scope(
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> ScopeOut:
    """Каналы/регионы/города пользователя — для фильтров и формы создания."""
    if user.role == "admin":
        cities = db.execute(
            select(distinct(DimShop.city))
            .where(DimShop.city.is_not(None))
            .order_by(DimShop.city)
        ).scalars().all()
        return ScopeOut(
            is_admin=True,
            channels=[c for c in CANONICAL_CHANNELS if c in PROMOTER_CHANNELS],
            regions=list(CANONICAL_REGIONS),
            cities=list(cities),
            promoter_types=["SMKT", "JMKT"],
        )
    ch, rg, city = _scope(user)
    return ScopeOut(
        is_admin=False,
        channels=[c for c in ch if c in PROMOTER_CHANNELS] or ch,
        regions=rg,
        cities=city,
        promoter_types=["SMKT", "JMKT"],
    )


@router.get("/promoters", response_model=list[PromoterOut])
def list_promoters(
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
    include_inactive: bool = False,
    q: str | None = None,
) -> list[PromoterOut]:
    """Промоутеры в скоупе менеджера (admin — все)."""
    sel = select(DimPromoter).order_by(DimPromoter.full_name)
    if not include_inactive:
        sel = sel.where(DimPromoter.is_active.is_(True))
    if q:
        sel = sel.where(DimPromoter.full_name.ilike(f"%{q}%"))
    promoters = db.execute(sel).scalars().all()
    out: list[PromoterOut] = []
    for p in promoters:
        if not _can_touch_promoter(user, p, db):
            continue
        out.append(_promoter_to_out(p, db))
    return out


@router.get("/shops", response_model=list[ShopOption])
def list_shops(
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
    channel: str | None = None,
    q: str | None = None,
) -> list[ShopOption]:
    """Магазины в скоупе менеджера для селекта назначения."""
    # Онлайн-магазины (type='Online') нельзя назначать промоутеру — исключаем.
    sel = select(DimShop).where(DimShop.type.is_distinct_from("Online"), DimShop.archived_at.is_(None))
    if channel:
        sel = sel.where(DimShop.channel == channel)
    if q:
        sel = sel.where(or_(DimShop.name.ilike(f"%{q}%"), DimShop.display_name.ilike(f"%{q}%")))
    if user.role != "admin":
        ch, rg, city = _scope(user)
        if not ch or not rg:
            return []
        sel = sel.where(DimShop.channel.in_(ch), DimShop.region.in_(rg))
        if city:
            sel = sel.where(DimShop.city.in_(city))
    sel = sel.order_by(DimShop.channel, DimShop.name).limit(1000)
    shops = list(db.execute(sel).scalars().all())
    return [
        ShopOption(
            id=s.id, name=display, channel=s.channel, region=s.region, city=s.city
        )
        for s, display in _shop_display_options(shops)
    ]


@router.post("/promoters", response_model=PromoterCreatedOut, status_code=status.HTTP_201_CREATED)
def create_promoter(
    payload: PromoterCreate,
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> PromoterCreatedOut:
    """Создаёт промоутера, назначает на магазин (в пределах скоупа) и сразу
    создаёт вход (логин = телефон). Пароль возвращается ОДИН раз в credentials."""
    shop = db.get(DimShop, payload.shop_id)
    if not shop:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Магазин не найден")
    if shop.channel != payload.channel:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"Канал промоутера ({payload.channel}) не совпадает с каналом "
            f"магазина ({shop.channel})",
        )
    if not _can_touch_shop(user, shop):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Магазин вне вашего скоупа")

    # Синтетический lms_id из ручного диапазона.
    max_manual = db.execute(
        select(func.max(DimPromoter.lms_id)).where(
            DimPromoter.lms_id >= MANUAL_LMS_BASE
        )
    ).scalar()
    new_lms = (max_manual or MANUAL_LMS_BASE) + 1

    phone = payload.phone.strip() if payload.phone else None
    email = payload.email.strip() if payload.email else None

    p = DimPromoter(
        lms_id=new_lms,
        full_name=payload.full_name.strip(),
        email=email,
        phone=phone,
        channel=payload.channel,
        promoter_type=payload.promoter_type,
        lms_region=shop.region,
        lms_city=shop.city,
        hired_at=payload.hired_at or date.today(),
        is_active=True,
        weekly_dayoff=payload.weekly_dayoff,
        birth_date=payload.birth_date,
    )
    db.add(p)
    db.flush()  # получить id

    db.add(PromoterAssignment(
        promoter_id=p.id,
        shop_id=shop.id,
        valid_from=date.today(),
        valid_to=None,
        needs_manual_match=False,
        note=payload.note or f"Создан менеджером {user.email or user.id}",
    ))
    # Вход создаём в той же транзакции: телефон занят → откат всего создания.
    acc, pw = ensure_promoter_account(p, db)
    db.commit()
    db.refresh(p)
    return PromoterCreatedOut(**_promoter_to_out(p, db).model_dump(),
                              credentials=credentials_for(p, acc, pw))


def _promoter_account(promoter_id: int, user: User, db: Session) -> User:
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    if not _can_touch_promoter(user, p, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")
    acc = db.get(User, p.user_id) if p.user_id else None
    if not acc:
        raise HTTPException(status.HTTP_409_CONFLICT, "У промоутера нет входа — сначала «Доступ для входа»")
    return acc


@router.post("/promoters/{promoter_id}/avatar")
async def promoter_avatar(
    promoter_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Фото промоутера (то же, что он ставит себе сам в меню)."""
    from app.services import lms_core as lms
    acc = _promoter_account(promoter_id, user, db)
    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(415, "Нужна картинка (JPG, PNG, WEBP)")
    f = await lms.save_upload(db, file, user)
    acc.avatar_file_id = f.id
    db.commit()
    return {"avatar_url": f"/api/lms/files/{f.id}"}


@router.delete("/promoters/{promoter_id}/avatar")
def promoter_avatar_delete(
    promoter_id: int,
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> dict[str, bool]:
    acc = _promoter_account(promoter_id, user, db)
    acc.avatar_file_id = None
    db.commit()
    return {"ok": True}


@router.post("/promoters/{promoter_id}/access", response_model=Credentials)
def promoter_access(
    promoter_id: int,
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> Credentials:
    """«Доступ для входа»: создаёт вход, если его нет, или выдаёт новый пароль.
    Старый пароль перестаёт работать. Пароль показывается один раз."""
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    if not _can_touch_promoter(user, p, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")
    if not p.is_active:
        raise HTTPException(status.HTTP_409_CONFLICT, "Промоутер заблокирован — сначала разблокируйте")
    acc, pw = ensure_promoter_account(p, db)
    db.commit()
    return credentials_for(p, acc, pw)


@router.patch("/promoters/{promoter_id}", response_model=PromoterOut)
def update_promoter(
    promoter_id: int,
    payload: PromoterMgmtUpdate,
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> PromoterOut:
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    if not _can_touch_promoter(user, p, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")

    data = payload.model_dump(exclude_unset=True)
    # Смена канала — новый канал тоже должен быть в скоупе менеджера.
    if "channel" in data and data["channel"] and user.role != "admin":
        ch, _, _ = _scope(user)
        if data["channel"] not in ch:
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                f"Канал {data['channel']} вне вашего скоупа",
            )
    for k, v in data.items():
        if k in ("phone", "email", "full_name") and isinstance(v, str):
            v = v.strip() or None
        setattr(p, k, v)
    # Телефон в карточке = логин: синхронизируем вход.
    if "phone" in data and p.user_id and p.phone:
        from app.auth.router import normalize_phone
        acc = db.get(User, p.user_id)
        new_phone = normalize_phone(p.phone) or None
        if acc and new_phone and acc.phone != new_phone:
            clash = db.execute(select(User.id).where(User.phone == new_phone, User.id != acc.id)).first()
            if clash:
                raise HTTPException(status.HTTP_409_CONFLICT, f"Телефон {new_phone} уже занят другим входом")
            acc.phone = new_phone
    if "full_name" in data and p.user_id:
        acc = db.get(User, p.user_id)
        if acc:
            acc.full_name = p.full_name
    db.commit()
    db.refresh(p)
    return _promoter_to_out(p, db)


@router.post("/promoters/{promoter_id}/reassign", response_model=PromoterOut)
def reassign_promoter(
    promoter_id: int,
    payload: ReassignPayload,
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> PromoterOut:
    """Перевод в другой магазин: закрываем текущее назначение, открываем новое.
    И текущий магазин, и целевой должны быть в скоупе менеджера."""
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    if not _can_touch_promoter(user, p, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")
    shop = db.get(DimShop, payload.shop_id)
    if not shop:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Магазин не найден")
    if not _can_touch_shop(user, shop):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Магазин вне вашего скоупа")

    from_date = payload.valid_from or date.today()
    current = db.execute(
        select(PromoterAssignment).where(
            PromoterAssignment.promoter_id == promoter_id,
            PromoterAssignment.valid_to.is_(None),
        )
    ).scalars().first()
    if current:
        if current.shop_id == shop.id and not current.needs_manual_match:
            return _promoter_to_out(p, db)
        # Ручной резолв незаматченного — обновляем ту же запись.
        if current.needs_manual_match and current.shop_id is None:
            current.shop_id = shop.id
            current.needs_manual_match = False
            if payload.note:
                current.note = payload.note
            db.commit()
            return _promoter_to_out(p, db)
        current.valid_to = from_date - timedelta(days=1)

    db.add(PromoterAssignment(
        promoter_id=promoter_id,
        shop_id=shop.id,
        valid_from=from_date,
        valid_to=None,
        needs_manual_match=False,
        note=payload.note,
    ))
    db.commit()
    db.refresh(p)
    return _promoter_to_out(p, db)


@router.post("/promoters/{promoter_id}/set-active", response_model=PromoterOut)
def set_active(
    promoter_id: int,
    payload: SetActivePayload,
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> PromoterOut:
    """Блокировка / разблокировка промоутера (обратимо).

    Блок: is_active=False, fired_at=сегодня, закрываем активное назначение и
    отключаем логин-аккаунт (чтобы не мог войти). Разблок — обратно (аккаунт
    реактивируется, назначение НЕ переоткрывается — назначьте магазин заново)."""
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    if not _can_touch_promoter(user, p, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")

    p.is_active = payload.is_active
    if not payload.is_active:
        p.fired_at = date.today()
        cur = db.execute(
            select(PromoterAssignment).where(
                PromoterAssignment.promoter_id == promoter_id,
                PromoterAssignment.valid_to.is_(None),
            )
        ).scalars().first()
        if cur:
            cur.valid_to = date.today()
    else:
        p.fired_at = None
    if p.user_id:
        u = db.get(User, p.user_id)
        if u:
            u.is_active = payload.is_active
    db.commit()
    db.refresh(p)
    return _promoter_to_out(p, db)


@router.delete("/promoters/{promoter_id}")
def delete_promoter(
    promoter_id: int,
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> dict:
    """Жёсткое удаление промоутера — ТОЛЬКО admin (с 14 окт 2026). Назначения и
    timesheet-оверрайды удаляются каскадом, а отметки сначала переносятся в архив
    fact_checkins_deleted (их можно вернуть). Логин-аккаунт деактивируется.
    Для обычного увольнения — /set-active."""
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Удалять промоутеров может только админ — используйте блокировку")
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    from sqlalchemy import text as _text
    db.execute(_text(
        "INSERT INTO fact_checkins_deleted (checkin_id, data, reason, deleted_by_user_id) "
        "SELECT f.id, to_jsonb(f), :reason, :uid FROM fact_checkins f WHERE f.promoter_id = :pid "
        "ON CONFLICT (checkin_id) DO NOTHING"),
        {"pid": p.id, "uid": user.id, "reason": f"Удалён промоутер {p.full_name} (#{p.id})"})
    if p.user_id:
        u = db.get(User, p.user_id)
        if u:
            u.is_active = False
    db.delete(p)  # CASCADE: promoter_assignments, fact_checkins, timesheet_overrides
    db.commit()
    return {"status": "ok"}



# ── «Сверка состава» ─────────────────────────────────────────────────────


@router.post("/promoters/{promoter_id}/confirm", response_model=PromoterOut)
def confirm_promoter(
    promoter_id: int,
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> PromoterOut:
    """Менеджер подтверждает: промоутер работает, магазин и данные верны."""
    from datetime import datetime, timezone
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    if not _can_touch_promoter(user, p, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")
    if not p.is_active:
        raise HTTPException(status.HTTP_409_CONFLICT, "Заблокированного промоутера подтвердить нельзя")
    p.roster_confirmed_at = datetime.now(timezone.utc)
    p.roster_confirmed_by_user_id = user.id
    db.commit()
    db.refresh(p)
    return _promoter_to_out(p, db)


class RosterRow(BaseModel):
    region: str | None
    city: str | None
    active: int
    confirmed: int
    no_shop: int
    no_account: int
    blocked_since: int  # заблокированы с начала сверки
    added_since: int    # созданы с начала сверки


class RosterProgressOut(BaseModel):
    since: str
    rows: list[RosterRow]


@router.get("/roster-progress", response_model=RosterProgressOut)
def roster_progress(
    user: User = Depends(require_manage_promoters),
    db: Session = Depends(get_db),
) -> RosterProgressOut:
    """Прогресс сверки по регионам и городам (в пределах скоупа)."""
    from app.core.config import settings
    since = settings.roster_check_since
    rows: dict[tuple, dict] = {}
    for p in db.execute(select(DimPromoter)).scalars():
        if not _can_touch_promoter(user, p, db):
            continue
        out = _promoter_to_out(p, db)
        shop = None
        if out.current_shop_id:
            shop = db.get(DimShop, out.current_shop_id)
        key = (shop.region if shop else p.lms_region, shop.city if shop else p.lms_city)
        r = rows.setdefault(key, dict(active=0, confirmed=0, no_shop=0, no_account=0,
                                      blocked_since=0, added_since=0))
        if p.is_active:
            r["active"] += 1
            r["confirmed"] += out.roster_confirmed
            r["no_shop"] += out.current_shop_id is None
            r["no_account"] += not out.has_account
            if p.hired_at and p.hired_at.isoformat() >= since:
                r["added_since"] += 1
        elif p.fired_at and p.fired_at.isoformat() >= since:
            r["blocked_since"] += 1
    return RosterProgressOut(since=since, rows=[
        RosterRow(region=k[0], city=k[1], **v)
        for k, v in sorted(rows.items(), key=lambda kv: (kv[0][0] or "", kv[0][1] or ""))
        if v["active"] or v["blocked_since"]
    ])


# ── Рабочий график (нестандартные графики заводит РМ/админ вручную) ──────


class ScheduleIn(BaseModel):
    valid_from: date
    start_time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end_time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    days_off: list[int] = Field(default_factory=list)
    # Часы по дням недели {0: ["11:00","19:00"], …} — если в разные дни по-разному
    day_hours: dict[int, list[str]] | None = None
    note: str | None = None


def _touchable(promoter_id: int, user: User, db: Session) -> DimPromoter:
    p = db.get(DimPromoter, promoter_id)
    if p is None:
        raise HTTPException(404, "Промоутер не найден")
    if not _can_touch_promoter(user, p, db):
        raise HTTPException(403, "Промоутер вне вашего скоупа")
    return p


@router.get("/promoters/{promoter_id}/schedule")
def get_schedule(promoter_id: int, user: User = Depends(require_manage_promoters),
                 db: Session = Depends(get_db)) -> dict:
    from app.db.models import PromoterSchedule
    from app.services.schedule import DEFAULT_DAY_OFF, current_row, describe_row, week_text

    p = _touchable(promoter_id, user, db)
    txt, why = week_text(db, p, date.today())
    cur = current_row(db, p.id, date.today())
    rows = db.execute(select(PromoterSchedule).where(PromoterSchedule.promoter_id == p.id)
                      .order_by(PromoterSchedule.valid_from.desc())).scalars().all()
    # Текущая неделя для редактора: часы по каждому дню (выходной — null)
    week = []
    for wd in range(7):
        if cur is None:
            off_days = [p.weekly_dayoff if p.weekly_dayoff is not None else DEFAULT_DAY_OFF]
            week.append(None if wd in off_days else ["11:00", "19:00"])
        elif wd in (cur.days_off or []):
            week.append(None)
        else:
            h = (cur.day_hours or {}).get(str(wd)) or [f"{cur.start_time:%H:%M}", f"{cur.end_time:%H:%M}"]
            week.append(h)
    return {"current": {"text": txt, "why": why}, "week": week,
            "history": [{"id": r.id, "valid_from": r.valid_from.isoformat(),
                         "text": describe_row(r.start_time, r.end_time, r.days_off or [], r.day_hours),
                         "note": r.note, "by_request": r.request_id} for r in rows]}


@router.put("/promoters/{promoter_id}/schedule")
def set_schedule(promoter_id: int, body: ScheduleIn, user: User = Depends(require_manage_promoters),
                 db: Session = Depends(get_db)) -> dict:
    """Нестандартный график с даты (без заявки — правка РМ/админа). Флаги отметок
    с этой даты пересчитываются."""
    from datetime import time as _t

    from app.db.models import PromoterSchedule
    from app.services.schedule import recompute

    p = _touchable(promoter_id, user, db)
    st, en = _t.fromisoformat(body.start_time), _t.fromisoformat(body.end_time)
    off = sorted(set(body.days_off))
    if st >= en:
        raise HTTPException(422, "Конец смены раньше начала")
    if any(d < 0 or d > 6 for d in off) or len(off) > 3:
        raise HTTPException(422, "Выходные: от 0 до 3 дней недели")
    dh: dict[str, list[str]] = {}
    for wd, h in (body.day_hours or {}).items():
        if wd in off or not h:
            continue
        a, b = _t.fromisoformat(h[0]), _t.fromisoformat(h[1])
        if a >= b:
            raise HTTPException(422, f"{['Пн','Вт','Ср','Чт','Пт','Сб','Вс'][wd]}: конец смены раньше начала")
        if (a, b) != (st, en):
            dh[str(wd)] = [f"{a:%H:%M}", f"{b:%H:%M}"]
    row = db.execute(select(PromoterSchedule).where(
        PromoterSchedule.promoter_id == p.id, PromoterSchedule.valid_from == body.valid_from)).scalar_one_or_none()
    if row is None:
        row = PromoterSchedule(promoter_id=p.id, valid_from=body.valid_from, start_time=st, end_time=en, days_off=off)
        db.add(row)
    row.start_time, row.end_time, row.days_off, row.day_hours = st, en, off, dh or None
    row.note, row.created_by_user_id = body.note or f"Вручную: {user.full_name}", user.id
    db.flush()
    n = recompute(db, p.id, body.valid_from)
    db.commit()
    return {"ok": True, "rechecked": n}


@router.delete("/promoters/{promoter_id}/schedule/{schedule_id}")
def delete_schedule(promoter_id: int, schedule_id: int, user: User = Depends(require_manage_promoters),
                    db: Session = Depends(get_db)) -> dict:
    from app.db.models import PromoterSchedule
    from app.services.schedule import recompute

    p = _touchable(promoter_id, user, db)
    row = db.get(PromoterSchedule, schedule_id)
    if row is None or row.promoter_id != p.id:
        raise HTTPException(404, "Запись графика не найдена")
    vf = row.valid_from
    db.delete(row)
    db.flush()
    recompute(db, p.id, vf)
    db.commit()
    return {"ok": True}
