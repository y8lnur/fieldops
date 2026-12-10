"""Admin endpoints — управление пользователями. Все требуют role=admin."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import distinct, select
from sqlalchemy.orm import Session

from app.auth.deps import require_admin
from app.auth.router import _user_to_out
from app.auth.schemas import PasswordReset, UserCreate, UserOut, UserUpdate
from app.auth.security import hash_password
from app.db.models import DimShop, User, UserChannel, UserCity, UserRegion
from app.db.session import get_db

router = APIRouter(prefix="/api/admin", tags=["admin"])

# Канонические опции, как в seed_dims
CANONICAL_CHANNELS = ["MM", "TD", "SU", "EV", "BEE", "KC", "ALS", "DNS", "T2"]
CANONICAL_REGIONS = [
    "South 1",
    "South 2",
    "North",
    "East/Center",
    "West",
    "KGZ",
    "RU",
    "Unknown",  # авто-созданные магазины, region ещё не известен из shop_map.xlsx
]


@router.get("/metadata")
def metadata(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    cities = db.execute(
        select(distinct(DimShop.city))
        .where(DimShop.city.is_not(None))
        .order_by(DimShop.city)
    ).scalars().all()
    return {
        "channels": CANONICAL_CHANNELS,
        "regions": CANONICAL_REGIONS,
        "cities": list(cities),
    }


@router.get("/users", response_model=list[UserOut])
def list_users(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[UserOut]:
    users = db.execute(select(User).order_by(User.id)).scalars().all()
    return [_user_to_out(u) for u in users]


@router.post("/users", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def create_user(
    payload: UserCreate,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> UserOut:
    if payload.role == "promoter":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Промоутеров заводят через «Промоутеры» — вход создаётся вместе с карточкой",
        )
    _validate_scope(payload.channels, payload.regions, payload.cities, db)
    existing = db.execute(select(User).where(User.email == payload.email)).scalar_one_or_none()
    if existing:
        raise HTTPException(status.HTTP_409_CONFLICT, "Email уже существует")

    user = User(
        email=payload.email.strip(),
        password_hash=hash_password(payload.password),
        full_name=payload.full_name,
        role=payload.role,
        is_active=True,
        can_edit_promoter_status=payload.can_edit_promoter_status,
        can_edit_ihs=payload.can_edit_ihs,
        can_manage_promoters=payload.can_manage_promoters,
        can_fill_ba_report=payload.can_fill_ba_report,
        can_edit_ir_outlets=payload.can_edit_ir_outlets,
        can_view_kpi_achievement=payload.can_view_kpi_achievement,
        can_manage_content=payload.can_manage_content,
        can_manage_posm=payload.can_manage_posm,
        can_manage_docs=payload.can_manage_docs,
        limited_access=payload.limited_access,
        can_review_checkins=payload.can_review_checkins,
        position=payload.position,
        checkin_regions=(payload.checkin_regions or "").strip() or None,
        ba_city=payload.ba_city,
    )
    db.add(user)
    db.flush()
    for ch in payload.channels:
        db.add(UserChannel(user_id=user.id, channel=ch))
    for r in payload.regions:
        db.add(UserRegion(user_id=user.id, region=r))
    for city in payload.cities:
        db.add(UserCity(user_id=user.id, city=city))
    db.commit()
    db.refresh(user)
    return _user_to_out(user)


@router.patch("/users/{user_id}", response_model=UserOut)
def update_user(
    user_id: int,
    payload: UserUpdate,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> UserOut:
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Пользователь не найден")

    if payload.full_name is not None:
        user.full_name = payload.full_name
    if payload.role is not None and payload.role != user.role and "promoter" in (payload.role, user.role):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Роль «промоутер» нельзя выдать или снять здесь — она связана с карточкой промоутера",
        )
    if payload.role is not None:
        if user.id == admin.id and payload.role != "admin":
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Нельзя забрать у себя роль admin",
            )
        user.role = payload.role
    if payload.can_edit_promoter_status is not None:
        user.can_edit_promoter_status = payload.can_edit_promoter_status
    if payload.can_edit_ihs is not None:
        user.can_edit_ihs = payload.can_edit_ihs
    if payload.can_manage_promoters is not None:
        user.can_manage_promoters = payload.can_manage_promoters
    if payload.can_fill_ba_report is not None:
        user.can_fill_ba_report = payload.can_fill_ba_report
    if payload.can_edit_ir_outlets is not None:
        user.can_edit_ir_outlets = payload.can_edit_ir_outlets
    if payload.can_view_kpi_achievement is not None:
        user.can_view_kpi_achievement = payload.can_view_kpi_achievement
    if payload.can_manage_content is not None:
        user.can_manage_content = payload.can_manage_content
    if payload.can_manage_posm is not None:
        user.can_manage_posm = payload.can_manage_posm
    if payload.can_manage_docs is not None:
        user.can_manage_docs = payload.can_manage_docs
    if payload.limited_access is not None:
        user.limited_access = payload.limited_access
    if payload.can_review_checkins is not None:
        user.can_review_checkins = payload.can_review_checkins
    if payload.position is not None:
        user.position = None if payload.position == "NONE" else payload.position
    if payload.checkin_regions is not None:
        user.checkin_regions = payload.checkin_regions.strip() or None
    if payload.ba_city is not None:
        user.ba_city = payload.ba_city.strip() or None
    if payload.is_active is not None:
        if user.id == admin.id and not payload.is_active:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Нельзя деактивировать самого себя",
            )
        user.is_active = payload.is_active
    if (
        payload.channels is not None
        or payload.regions is not None
        or payload.cities is not None
    ):
        _validate_scope(
            payload.channels or [],
            payload.regions or [],
            payload.cities or [],
            db,
        )
    if payload.channels is not None:
        db.execute(
            UserChannel.__table__.delete().where(UserChannel.user_id == user.id)
        )
        for ch in payload.channels:
            db.add(UserChannel(user_id=user.id, channel=ch))
    if payload.regions is not None:
        db.execute(
            UserRegion.__table__.delete().where(UserRegion.user_id == user.id)
        )
        for r in payload.regions:
            db.add(UserRegion(user_id=user.id, region=r))
    if payload.cities is not None:
        db.execute(
            UserCity.__table__.delete().where(UserCity.user_id == user.id)
        )
        for city in payload.cities:
            db.add(UserCity(user_id=user.id, city=city))

    db.commit()
    db.refresh(user)
    return _user_to_out(user)


@router.post("/users/{user_id}/password")
def reset_password(
    user_id: int,
    payload: PasswordReset,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Пользователь не найден")
    user.password_hash = hash_password(payload.password)
    db.commit()
    return {"status": "ok"}


@router.delete("/users/{user_id}")
def deactivate_user(
    user_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Пользователь не найден")
    if user.id == admin.id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Нельзя удалить самого себя",
        )
    user.is_active = False
    db.commit()
    return {"status": "ok"}


def _validate_scope(
    channels: list[str],
    regions: list[str],
    cities: list[str],
    db: Session,
) -> None:
    bad_ch = [c for c in channels if c not in CANONICAL_CHANNELS]
    bad_r = [r for r in regions if r not in CANONICAL_REGIONS]
    bad_city: list[str] = []
    if cities:
        valid_cities = set(
            db.execute(
                select(distinct(DimShop.city)).where(DimShop.city.is_not(None))
            ).scalars().all()
        )
        bad_city = [c for c in cities if c not in valid_cities]
    if bad_ch or bad_r or bad_city:
        details = []
        if bad_ch:
            details.append(f"unknown channels: {bad_ch}")
        if bad_r:
            details.append(f"unknown regions: {bad_r}")
        if bad_city:
            details.append(f"unknown cities: {bad_city}")
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "; ".join(details))
