import re

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import COOKIE_NAME, get_current_user
from app.auth.schemas import LoginRequest, UserOut
from app.auth.security import create_access_token, verify_password
from app.core.config import settings
from app.db.models import User
from app.db.session import get_db

router = APIRouter(prefix="/auth", tags=["auth"])


def normalize_phone(raw: str) -> str:
    """Оставляем только цифры. Удобно для поиска: и +7 777 123-45-67,
    и 87771234567, и 77771234567 матчатся к одному ключу.
    Для KZ-номеров: убираем ведущую 8 и заменяем на 7 (E.164-ish, без +).
    """
    digits = re.sub(r"\D", "", raw)
    if digits.startswith("8") and len(digits) == 11:
        digits = "7" + digits[1:]
    return digits


def _user_to_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        phone=user.phone,
        full_name=user.full_name,
        role=user.role,
        is_active=user.is_active,
        channels=[c.channel for c in user.channels],
        regions=[r.region for r in user.regions],
        cities=[c.city for c in user.cities],
        can_edit_promoter_status=user.can_edit_promoter_status,
        can_edit_ihs=user.can_edit_ihs,
        can_manage_promoters=user.can_manage_promoters,
        can_fill_ba_report=user.can_fill_ba_report,
        can_edit_ir_outlets=user.can_edit_ir_outlets,
        can_view_kpi_achievement=user.can_view_kpi_achievement,
        can_manage_content=user.can_manage_content,
        can_manage_posm=user.can_manage_posm,
        can_manage_docs=user.can_manage_docs,
        limited_access=user.limited_access,
        can_review_checkins=user.can_review_checkins,
        position=user.position,
        checkin_regions=user.checkin_regions,
        ba_city=user.ba_city,
        avatar_url=f"/api/lms/files/{user.avatar_file_id}" if user.avatar_file_id else None,
    )


@router.post("/login", response_model=UserOut)
def login(
    payload: LoginRequest, response: Response, db: Session = Depends(get_db)
) -> UserOut:
    # Поле "email" в схеме принимает либо email (содержит @), либо телефон.
    raw = payload.email.strip()
    if "@" in raw:
        user = db.execute(
            select(User).where(User.email == raw)
        ).scalar_one_or_none()
    else:
        phone_norm = normalize_phone(raw)
        if not phone_norm:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid credentials")
        user = db.execute(
            select(User).where(User.phone == phone_norm)
        ).scalar_one_or_none()

    if not user or not user.is_active or not verify_password(
        payload.password, user.password_hash
    ):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid credentials")

    token = create_access_token(user.id, user.role)
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=False,  # TODO: True at deploy (HTTPS via Cloudflare Tunnel)
        max_age=settings.jwt_expire_minutes * 60,
        path="/",
    )
    return _user_to_out(user)


@router.post("/logout")
def logout(response: Response) -> dict[str, str]:
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"status": "ok"}


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(get_current_user)) -> UserOut:
    return _user_to_out(user)
