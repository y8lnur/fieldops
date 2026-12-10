from fastapi import Cookie, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.auth.security import decode_token
from app.core.config import settings
from app.db.models import User
from app.db.session import get_db

COOKIE_NAME = "access_token"

# «Ограниченный доступ» (users.limited_access): сервер пускает только сюда —
# проверка отметок и документы; права внутри разделов проверяют сами эндпоинты.
LIMITED_ALLOW = (
    "/auth/",
    "/api/admin/checkins", "/api/admin/checkin-geo", "/api/promoter/checkin/photo/",
    "/api/lms/docs", "/api/lms/admin/docs", "/api/lms/admin/doc-folders",
    "/api/lms/audience/doc_folder/", "/api/lms/audience-options",
    "/api/lms/files", "/api/lms/avatar", "/api/export/xlsx",
)


def get_current_user(
    request: Request,
    access_token: str | None = Cookie(default=None, alias=COOKIE_NAME),
    db: Session = Depends(get_db),
) -> User:
    return user_from_token(db, access_token, request.url.path)


def user_from_token(db: Session, access_token: str | None, path: str) -> User:
    """То же, что get_current_user, но без Depends — для эндпоинтов, которые сами
    открывают и закрывают сессию (см. checkin.get_photo)."""
    if not access_token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    payload = decode_token(access_token)
    if not payload or "sub" not in payload:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")
    user = db.get(User, int(payload["sub"]))
    if not user or not user.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "User inactive or not found")
    if user.limited_access and user.role != "admin" and not path.startswith(LIMITED_ALLOW):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Раздел закрыт для вашей учётной записи")
    return user


def require_admin(user: User = Depends(get_current_user)) -> User:
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin role required")
    return user


POSITIONS = ("RM", "BA", "TRAINER", "KAM")


def is_checkin_admin(user: User) -> bool:
    """Управленческая часть чекинов («Чекины», «Мой чекин»): admin и manager,
    кроме КАМ (у них отметок нет). Что именно видно — checkin_admin.visibility."""
    if user.role == "admin":
        return True
    return user.role == "manager" and user.position != "KAM"


def require_checkin_admin(user: User = Depends(get_current_user)) -> User:
    if not is_checkin_admin(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Раздел чекинов недоступен")
    return user


def can_review_checkins(user: User) -> bool:
    """Модерация отметок («Фрод / Ок», сброс эталона лица): admin всегда,
    manager — с правом can_review_checkins (в пределах скоупа)."""
    return user.role == "admin" or (
        user.role == "manager" and user.can_review_checkins and user.position != "KAM"
    )


def require_checkin_reviewer(user: User = Depends(get_current_user)) -> User:
    if not can_review_checkins(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет права проверять чекины")
    return user
