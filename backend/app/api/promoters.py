"""Admin endpoints для управления промоутерами и их назначениями."""
from __future__ import annotations

import io
import secrets
import string
from datetime import date, datetime
from typing import Any, Literal

import pandas as pd
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import distinct, select
from sqlalchemy.orm import Session, joinedload

from app.core.config import settings
from app.auth.deps import require_admin
from app.auth.router import normalize_phone
from app.auth.security import hash_password
from app.db.models import DimPromoter, DimShop, PromoterAssignment, User
from app.services.shops import shop_label
from app.db.session import get_db

router = APIRouter(prefix="/api/admin/promoters", tags=["promoters"])


# ── Schemas ────────────────────────────────────────────────────────────


class AssignmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    shop_id: int | None
    shop_name: str | None
    raw_shop_label: str | None
    valid_from: date
    valid_to: date | None
    needs_manual_match: bool
    note: str | None


def check_birth_date(v: date | None) -> date | None:
    """ДР: возраст 14–75 лет — ловит опечатки в годе (2025, 1905)."""
    if v is None:
        return v
    today = date.today()
    age = today.year - v.year - ((today.month, today.day) < (v.month, v.day))
    if not 14 <= age <= 75:
        raise ValueError("проверьте дату рождения (возраст должен быть от 14 до 75 лет)")
    return v


class PromoterOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    lms_id: int
    full_name: str
    email: str | None
    phone: str | None
    channel: str
    promoter_type: str
    lms_region: str | None
    lms_city: str | None
    hired_at: date | None
    fired_at: date | None
    is_active: bool
    weekly_dayoff: int | None
    birth_date: date | None = None
    current_shop_id: int | None
    current_shop_name: str | None
    current_shop_city: str | None
    needs_manual_match: bool
    # Linked user account for platform login
    user_id: int | None = None
    has_account: bool = False
    account_login: str | None = None  # email или phone, что использовано
    # «Сверка состава»: подтверждён в текущей сверке (см. settings.roster_check_since)
    roster_confirmed: bool = False
    roster_confirmed_at: datetime | None = None
    avatar_url: str | None = None  # фото из аккаунта (users.avatar_file_id)


class PromoterUpdate(BaseModel):
    full_name: str | None = None
    email: str | None = None
    phone: str | None = None
    channel: str | None = Field(default=None, pattern="^(MM|SU|TD|EV|DNS)$")
    promoter_type: str | None = Field(default=None, pattern="^(SMKT|JMKT)$")
    is_active: bool | None = None
    fired_at: date | None = None
    weekly_dayoff: int | None = Field(default=None, ge=0, le=6)
    birth_date: date | None = None

    @field_validator("birth_date")
    @classmethod
    def _bd(cls, v: date | None) -> date | None:
        return check_birth_date(v)


class ReassignPayload(BaseModel):
    """Перевод в новый магазин или ручной матч."""
    shop_id: int
    valid_from: date | None = None  # по умолчанию — сегодня
    note: str | None = None


# ── Helpers ────────────────────────────────────────────────────────────


def _promoter_to_out(p: DimPromoter, db: Session) -> PromoterOut:
    current = (
        db.execute(
            select(PromoterAssignment)
            .where(PromoterAssignment.promoter_id == p.id,
                   PromoterAssignment.valid_to.is_(None))
            .order_by(PromoterAssignment.valid_from.desc())
        )
        .scalars()
        .first()
    )
    shop_name = None
    shop_city = None
    needs_manual = False
    if current:
        needs_manual = current.needs_manual_match
        if current.shop_id:
            shop = db.get(DimShop, current.shop_id)
            if shop:
                shop_name = shop_label(shop)
                shop_city = shop.city
        elif current.raw_shop_label:
            shop_name = current.raw_shop_label
    # Linked user account
    has_account = p.user_id is not None
    account_login = None
    avatar_url = None
    if has_account:
        u = db.get(User, p.user_id)
        if u:
            account_login = u.phone or u.email
            avatar_url = f"/api/lms/files/{u.avatar_file_id}" if u.avatar_file_id else None
        else:
            has_account = False  # FK SET NULL race
    return PromoterOut(
        roster_confirmed=bool(
            p.roster_confirmed_at
            and p.roster_confirmed_at.date().isoformat() >= settings.roster_check_since
        ),
        roster_confirmed_at=p.roster_confirmed_at,
        avatar_url=avatar_url,
        id=p.id,
        lms_id=p.lms_id,
        full_name=p.full_name,
        email=p.email,
        phone=p.phone,
        channel=p.channel,
        promoter_type=p.promoter_type,
        lms_region=p.lms_region,
        lms_city=p.lms_city,
        hired_at=p.hired_at,
        fired_at=p.fired_at,
        is_active=p.is_active,
        weekly_dayoff=p.weekly_dayoff,
        birth_date=p.birth_date,
        current_shop_id=current.shop_id if current else None,
        current_shop_name=shop_name,
        current_shop_city=shop_city,
        needs_manual_match=needs_manual,
        user_id=p.user_id,
        has_account=has_account,
        account_login=account_login,
    )


# ── Endpoints ──────────────────────────────────────────────────────────


@router.get("", response_model=list[PromoterOut])
def list_promoters(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
    channel: str | None = None,
    promoter_type: str | None = None,
    only_unmatched: bool = False,
    include_inactive: bool = False,
) -> list[PromoterOut]:
    q = select(DimPromoter).order_by(DimPromoter.full_name)
    if channel:
        q = q.where(DimPromoter.channel == channel)
    if promoter_type:
        q = q.where(DimPromoter.promoter_type == promoter_type)
    if not include_inactive:
        q = q.where(DimPromoter.is_active.is_(True))
    promoters = db.execute(q).scalars().all()
    rows = [_promoter_to_out(p, db) for p in promoters]
    if only_unmatched:
        rows = [r for r in rows if r.needs_manual_match]
    return rows


@router.get("/{promoter_id}", response_model=PromoterOut)
def get_promoter(
    promoter_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> PromoterOut:
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(404, "Промоутер не найден")
    return _promoter_to_out(p, db)


@router.get("/{promoter_id}/assignments", response_model=list[AssignmentOut])
def list_assignments(
    promoter_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[AssignmentOut]:
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(404, "Промоутер не найден")
    rows = db.execute(
        select(PromoterAssignment)
        .where(PromoterAssignment.promoter_id == promoter_id)
        .order_by(PromoterAssignment.valid_from.desc())
    ).scalars().all()
    out = []
    for a in rows:
        shop_name = None
        if a.shop_id:
            shop = db.get(DimShop, a.shop_id)
            shop_name = shop_label(shop) if shop else None
        out.append(AssignmentOut(
            id=a.id,
            shop_id=a.shop_id,
            shop_name=shop_name,
            raw_shop_label=a.raw_shop_label,
            valid_from=a.valid_from,
            valid_to=a.valid_to,
            needs_manual_match=a.needs_manual_match,
            note=a.note,
        ))
    return out


@router.patch("/{promoter_id}", response_model=PromoterOut)
def update_promoter(
    promoter_id: int,
    payload: PromoterUpdate,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> PromoterOut:
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(404, "Промоутер не найден")
    for k, v in payload.model_dump(exclude_unset=True).items():
        setattr(p, k, v)
    db.commit()
    return _promoter_to_out(p, db)


@router.post("/{promoter_id}/reassign", response_model=PromoterOut)
def reassign_promoter(
    promoter_id: int,
    payload: ReassignPayload,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> PromoterOut:
    """Перевод в другой магазин: закрываем текущее назначение, открываем новое.
    Также используется для ручного резолва needs_manual_match."""
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(404, "Промоутер не найден")
    shop = db.get(DimShop, payload.shop_id)
    if not shop:
        raise HTTPException(404, "Магазин не найден")
    from_date = payload.valid_from or date.today()

    # Закрываем текущее активное (если есть)
    current = db.execute(
        select(PromoterAssignment).where(
            PromoterAssignment.promoter_id == promoter_id,
            PromoterAssignment.valid_to.is_(None),
        )
    ).scalars().first()
    if current:
        if current.shop_id == shop.id and not current.needs_manual_match:
            # Уже в этом магазине, нечего делать
            return _promoter_to_out(p, db)
        # Если это ручной резолв (needs_manual_match) — обновляем ту же запись
        if current.needs_manual_match and current.shop_id is None:
            current.shop_id = shop.id
            current.needs_manual_match = False
            if payload.note:
                current.note = payload.note
            db.commit()
            return _promoter_to_out(p, db)
        # Иначе — закрываем + открываем
        from datetime import timedelta
        current.valid_to = from_date - timedelta(days=1)

    new_assignment = PromoterAssignment(
        promoter_id=promoter_id,
        shop_id=shop.id,
        valid_from=from_date,
        valid_to=None,
        needs_manual_match=False,
        note=payload.note,
    )
    db.add(new_assignment)
    db.commit()
    return _promoter_to_out(p, db)


@router.post("/{promoter_id}/fire", response_model=PromoterOut)
def fire_promoter(
    promoter_id: int,
    fire_date: date | None = None,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> PromoterOut:
    """Увольнение: is_active=False, fired_at=сегодня, закрываем активное назначение."""
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(404, "Промоутер не найден")
    p.is_active = False
    p.fired_at = fire_date or date.today()

    current = db.execute(
        select(PromoterAssignment).where(
            PromoterAssignment.promoter_id == promoter_id,
            PromoterAssignment.valid_to.is_(None),
        )
    ).scalars().first()
    if current:
        current.valid_to = p.fired_at
    # Уволенный не должен входить в приложение (раньше вход оставался открытым).
    if p.user_id:
        u = db.get(User, p.user_id)
        if u:
            u.is_active = False
    db.commit()
    return _promoter_to_out(p, db)


# ── User account для промоутера (login в платформу) ─────────────────────


class Credentials(BaseModel):
    """Доступ для входа — пароль показывается ОДИН раз тому, кто его выдал."""
    login: str
    password: str
    message: str  # готовый текст для промоутера (WhatsApp/Telegram)


def credentials_for(p: DimPromoter, user: User, password: str) -> Credentials:
    login = user.phone or user.email or ""
    url = settings.app_base_url.rstrip("/")
    msg = (
        f"Здравствуйте, {p.full_name}!\n"
        f"Ваш доступ в приложение NOVA (отметки и обучение):\n"
        f"{url}/login\n"
        f"Логин: {login}\n"
        f"Пароль: {password}\n"
        f"После входа добавьте приложение на главный экран телефона."
    )
    return Credentials(login=login, password=password, message=msg)


def ensure_promoter_account(p: DimPromoter, db: Session) -> tuple[User, str]:
    """Создаёт вход промоутеру (или выдаёт новый пароль, если вход уже есть) и
    включает его. Возвращает (user, plain_password). НЕ коммитит."""
    user, pw = _create_promoter_user(p, db)
    user.is_active = p.is_active
    return user, pw


def _gen_password(length: int = 10) -> str:
    """Генерирует читаемый пароль (буквы+цифры, без визуально похожих 0/O/I/1/l)."""
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"
    return "".join(secrets.choice(alphabet) for _ in range(length))


class CreateUserResult(BaseModel):
    promoter_id: int
    user_id: int
    login: str  # email или phone — что использовано
    password: str  # plaintext — показывается админу ОДИН раз
    full_name: str
    created: bool  # True если новая учётка, False если уже была


class BulkCreateResult(BaseModel):
    created: list[CreateUserResult]
    skipped: list[dict]  # {promoter_id, reason}


def _create_promoter_user(p: DimPromoter, db: Session) -> tuple[User, str]:
    """Создаёт user (role=promoter) для промоутера. Возвращает (user, plain_password).
    Линкует dim_promoters.user_id. НЕ коммитит — caller сам.
    Бросает HTTPException если не получается.
    """
    if p.user_id is not None:
        # Уже есть учётка — это reset-password ситуация
        u = db.get(User, p.user_id)
        if u:
            new_pw = _gen_password()
            u.password_hash = hash_password(new_pw)
            return u, new_pw
        # FK SET NULL race — обнуляем и идём по обычному пути
        p.user_id = None

    # Нормализуем phone (если есть)
    phone_norm: str | None = None
    if p.phone:
        phone_norm = normalize_phone(p.phone)
        if not phone_norm:
            phone_norm = None

    if not phone_norm and not p.email:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"У промоутера #{p.id} ({p.full_name}) нет ни phone, ни email — "
            "учётку создать нельзя",
        )

    # Проверка дубликата по phone/email в users
    if phone_norm:
        clash = db.execute(
            select(User.id, User.email, User.phone).where(User.phone == phone_norm)
        ).first()
        if clash:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Phone {phone_norm} уже занят учёткой user_id={clash[0]} "
                f"({clash[1] or clash[2]})",
            )
    if p.email:
        clash = db.execute(
            select(User.id, User.email).where(User.email == p.email)
        ).first()
        if clash:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Email {p.email} уже занят учёткой user_id={clash[0]}",
            )

    plain_pw = _gen_password()
    new_user = User(
        email=p.email,
        phone=phone_norm,
        password_hash=hash_password(plain_pw),
        full_name=p.full_name,
        role="promoter",
        is_active=True,
    )
    db.add(new_user)
    db.flush()  # получить id
    p.user_id = new_user.id
    return new_user, plain_pw


@router.post("/{promoter_id}/create-user", response_model=CreateUserResult)
def create_user_for_promoter(
    promoter_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CreateUserResult:
    """Создаёт учётку (role=promoter) для промоутера. Логин = phone (если есть) или email.
    Пароль генерируется и возвращается ОДИН РАЗ — потом только reset.
    Если у промоутера уже была учётка — обновляется только пароль (то же что reset)."""
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(404, "Промоутер не найден")
    already_had = p.user_id is not None
    user, plain_pw = _create_promoter_user(p, db)
    db.commit()
    return CreateUserResult(
        promoter_id=p.id,
        user_id=user.id,
        login=user.phone or user.email or "",
        password=plain_pw,
        full_name=user.full_name or p.full_name,
        created=not already_had,
    )


@router.post("/{promoter_id}/reset-password", response_model=CreateUserResult)
def reset_promoter_password(
    promoter_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CreateUserResult:
    """Сброс пароля учётки промоутера. Возвращает новый пароль (один раз)."""
    p = db.get(DimPromoter, promoter_id)
    if not p:
        raise HTTPException(404, "Промоутер не найден")
    if p.user_id is None:
        raise HTTPException(400, "У промоутера нет учётки — используйте create-user")
    user = db.get(User, p.user_id)
    if not user:
        raise HTTPException(500, "User слинкован но не найден — обратитесь к админу")
    new_pw = _gen_password()
    user.password_hash = hash_password(new_pw)
    db.commit()
    return CreateUserResult(
        promoter_id=p.id,
        user_id=user.id,
        login=user.phone or user.email or "",
        password=new_pw,
        full_name=user.full_name or p.full_name,
        created=False,
    )


@router.post("/_/bulk-create-users", response_model=BulkCreateResult)
def bulk_create_users(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
    only_active: bool = True,
) -> BulkCreateResult:
    """Массовое создание учёток для всех промоутеров без учётки.
    Возвращает список созданных (с паролями — ОДИН РАЗ) + skipped."""
    q = select(DimPromoter).where(DimPromoter.user_id.is_(None))
    if only_active:
        q = q.where(DimPromoter.is_active.is_(True))
    promoters = db.execute(q).scalars().all()

    created: list[CreateUserResult] = []
    skipped: list[dict] = []

    for p in promoters:
        try:
            user, plain_pw = _create_promoter_user(p, db)
            created.append(
                CreateUserResult(
                    promoter_id=p.id,
                    user_id=user.id,
                    login=user.phone or user.email or "",
                    password=plain_pw,
                    full_name=user.full_name or p.full_name,
                    created=True,
                )
            )
        except HTTPException as e:
            skipped.append({"promoter_id": p.id, "full_name": p.full_name, "reason": e.detail})
            continue

    db.commit()
    return BulkCreateResult(created=created, skipped=skipped)


# ── Импорт назначений (promoter → shop) ────────────────────────────────


class ImportRow(BaseModel):
    """Одна успешно созданная привязка."""
    promoter_id: int
    promoter_name: str
    shop_id: int
    shop_name: str
    channel: str


class ImportUnmatched(BaseModel):
    """Одна строка которую не удалось привязать."""
    row_index: int  # 1-based, как в Excel
    lms_id: int | None = None
    promoter_name: str | None = None
    shop_label: str | None = None
    channel: str | None = None
    reason: str


class ImportAssignmentsResult(BaseModel):
    rows_total: int
    created: list[ImportRow]
    skipped_existing: int  # уже было назначение на тот же магазин
    moved: int  # переведён в новый магазин (старое закрыто, новое создано)
    unmatched: list[ImportUnmatched]


# Кандидаты на колонки в Excel. Проверяем case-insensitive.
_LMS_COLS = ["lms_id", "id", "lms id", "промоутер id", "lms_код", "промоутер_id"]
_NAME_COLS = ["full_name", "name", "фио", "промоутер", "сотрудник", "имя"]
_SHOP_COLS = ["shop_name", "shop", "магазин", "филиал", "точка", "торговая точка"]
_CHANNEL_COLS = ["channel", "канал"]


def _find_col(df: pd.DataFrame, candidates: list[str]) -> str | None:
    """Найти первую колонку из candidates (case-insensitive по lowercase)."""
    lower_to_orig = {c.lower().strip(): c for c in df.columns}
    for cand in candidates:
        if cand.lower() in lower_to_orig:
            return lower_to_orig[cand.lower()]
    return None


@router.post("/_/import-assignments", response_model=ImportAssignmentsResult)
async def import_assignments(
    file: UploadFile = File(...),
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ImportAssignmentsResult:
    """Импорт привязок «промоутер → магазин» из Excel/CSV.

    Ожидаемые колонки (любые из синонимов; case-insensitive):
      - LMS ID: lms_id / id / промоутер_id  — primary матч
      - ФИО:    full_name / фио / промоутер — fallback матч если нет lms_id
      - Магазин: shop_name / магазин / филиал
      - Канал:  channel / канал (опционально, для уточнения)

    Логика:
      1. Промоутер найден → создаём PromoterAssignment(promoter_id, shop_id,
         valid_from=today, valid_to=null).
      2. Если уже есть активное назначение на ТОТ ЖЕ магазин — пропуск.
      3. Если есть активное на ДРУГОЙ магазин — закрываем старое (valid_to=today-1),
         открываем новое.
      4. Магазин ищется по name (+ channel промоутера если есть). Если по имени
         несколько — берём с подходящим каналом.
    """
    raw = await file.read()
    fname = (file.filename or "").lower()

    # Парсим в DataFrame
    try:
        if fname.endswith(".csv"):
            df = pd.read_csv(io.BytesIO(raw))
        else:
            df = pd.read_excel(io.BytesIO(raw))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Не удалось прочитать файл: {e}",
        )

    if df.empty:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Файл пустой")

    lms_col = _find_col(df, _LMS_COLS)
    name_col = _find_col(df, _NAME_COLS)
    shop_col = _find_col(df, _SHOP_COLS)
    ch_col = _find_col(df, _CHANNEL_COLS)

    if not shop_col:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Не найдена колонка с магазином. Ожидаю одну из: {_SHOP_COLS}. "
            f"Доступные колонки: {list(df.columns)}",
        )
    if not lms_col and not name_col:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Не найдена колонка с промоутером (lms_id или ФИО). "
            f"Ожидаю одну из: {_LMS_COLS + _NAME_COLS}",
        )

    # Загружаем dim_promoters в память для быстрого матча
    all_promoters = db.execute(select(DimPromoter)).scalars().all()
    by_lms_id: dict[int, DimPromoter] = {p.lms_id: p for p in all_promoters}
    by_name_lower: dict[str, list[DimPromoter]] = {}
    for p in all_promoters:
        by_name_lower.setdefault(p.full_name.strip().lower(), []).append(p)

    # Магазины — индексируем по (name_lower, channel)
    all_shops = db.execute(select(DimShop)).scalars().all()
    shops_by_name_lower: dict[str, list[DimShop]] = {}
    for s in all_shops:
        shops_by_name_lower.setdefault(s.name.strip().lower(), []).append(s)

    today = date.today()

    created: list[ImportRow] = []
    unmatched: list[ImportUnmatched] = []
    skipped_existing = 0
    moved = 0

    for idx, row in df.iterrows():
        row_no = int(idx) + 2  # 1-based + 1 за header

        lms_id_raw = row.get(lms_col) if lms_col else None
        name_raw = row.get(name_col) if name_col else None
        shop_raw = row.get(shop_col) if shop_col else None
        ch_raw = row.get(ch_col) if ch_col else None

        shop_label = str(shop_raw).strip() if pd.notna(shop_raw) else None
        ch_hint = str(ch_raw).strip() if pd.notna(ch_raw) else None
        full_name_str = str(name_raw).strip() if pd.notna(name_raw) else None

        # ── Матчим промоутера
        promoter: DimPromoter | None = None
        try:
            if pd.notna(lms_id_raw):
                lms_int = int(float(lms_id_raw))  # 12345 или 12345.0 из xlsx
                promoter = by_lms_id.get(lms_int)
        except (ValueError, TypeError):
            pass
        if promoter is None and full_name_str:
            candidates = by_name_lower.get(full_name_str.lower(), [])
            if len(candidates) == 1:
                promoter = candidates[0]
            elif len(candidates) > 1 and ch_hint:
                # уточняем по каналу
                in_ch = [c for c in candidates if c.channel == ch_hint]
                if len(in_ch) == 1:
                    promoter = in_ch[0]

        if promoter is None:
            unmatched.append(
                ImportUnmatched(
                    row_index=row_no,
                    lms_id=int(float(lms_id_raw)) if pd.notna(lms_id_raw) else None,
                    promoter_name=full_name_str,
                    shop_label=shop_label,
                    channel=ch_hint,
                    reason="Промоутер не найден в dim_promoters",
                )
            )
            continue

        if not shop_label:
            unmatched.append(
                ImportUnmatched(
                    row_index=row_no,
                    lms_id=promoter.lms_id,
                    promoter_name=promoter.full_name,
                    shop_label=None,
                    channel=ch_hint or promoter.channel,
                    reason="Пустое название магазина",
                )
            )
            continue

        # ── Матчим магазин: ищем по имени, фильтруем каналом промоутера
        shop_candidates = shops_by_name_lower.get(shop_label.lower(), [])
        target_channel = ch_hint or promoter.channel
        in_ch = [s for s in shop_candidates if s.channel == target_channel]
        if len(in_ch) == 1:
            shop = in_ch[0]
        elif len(in_ch) > 1:
            unmatched.append(
                ImportUnmatched(
                    row_index=row_no,
                    lms_id=promoter.lms_id,
                    promoter_name=promoter.full_name,
                    shop_label=shop_label,
                    channel=target_channel,
                    reason=f"Несколько магазинов с именем «{shop_label}» в канале {target_channel}",
                )
            )
            continue
        else:
            unmatched.append(
                ImportUnmatched(
                    row_index=row_no,
                    lms_id=promoter.lms_id,
                    promoter_name=promoter.full_name,
                    shop_label=shop_label,
                    channel=target_channel,
                    reason=(
                        f"Магазин не найден в dim_shops "
                        f"(name=«{shop_label}», channel={target_channel})"
                    ),
                )
            )
            continue

        # ── Создаём / обновляем назначение
        existing = db.execute(
            select(PromoterAssignment).where(
                PromoterAssignment.promoter_id == promoter.id,
                PromoterAssignment.valid_to.is_(None),
            )
        ).scalars().first()

        if existing:
            if existing.shop_id == shop.id:
                # Уже привязан к этому же магазину
                skipped_existing += 1
                continue
            # Перевод — закрываем старое, открываем новое
            from datetime import timedelta
            existing.valid_to = today - timedelta(days=1)
            db.flush()
            moved += 1

        new_a = PromoterAssignment(
            promoter_id=promoter.id,
            shop_id=shop.id,
            valid_from=today,
            valid_to=None,
            needs_manual_match=False,
            note=f"Импорт из {file.filename}",
        )
        db.add(new_a)

        created.append(
            ImportRow(
                promoter_id=promoter.id,
                promoter_name=promoter.full_name,
                shop_id=shop.id,
                shop_name=shop.name,
                channel=shop.channel,
            )
        )

    db.commit()

    return ImportAssignmentsResult(
        rows_total=len(df),
        created=created,
        skipped_existing=skipped_existing,
        moved=moved,
        unmatched=unmatched,
    )


@router.get("/_/shop-options")
def shop_options(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
    channel: str | None = None,
    city: str | None = None,
    q: str | None = None,
) -> list[dict]:
    """Список магазинов для селекта при reassign. Можно фильтровать по каналу/городу/поиску."""
    sel = select(DimShop.id, DimShop.name, DimShop.channel, DimShop.city)
    if channel:
        sel = sel.where(DimShop.channel == channel)
    if city:
        sel = sel.where(DimShop.city == city)
    if q:
        sel = sel.where(DimShop.name.ilike(f"%{q}%"))
    sel = sel.order_by(DimShop.name).limit(500)
    return [
        {"id": r[0], "name": r[1], "channel": r[2], "city": r[3]}
        for r in db.execute(sel).all()
    ]
