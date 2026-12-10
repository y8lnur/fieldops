"""Доступы «от права к людям»: для каждого права — список пользователей,
которым оно выдано; можно добавить/убрать людей пачкой.

Хранится всё в тех же флагах users.can_* (карточка пользователя в
/app/admin/users продолжает работать) — это второй вид на те же данные.
Админам права не нужны (им всё открыто), поэтому выдаются только менеджерам.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import require_admin
from app.db.models import User
from app.db.session import get_db

router = APIRouter(prefix="/api/admin/access", tags=["admin-access"])

# key → (колонка users, название, что открывает). Порядок = порядок на странице.
PERMISSIONS: dict[str, tuple[str, str, str]] = {
    "review_checkins": ("can_review_checkins", "Проверка чекинов",
                        "Ставить «Фрод / Ок» на отметках промоутеров и сбрасывать эталон лица — в своём скоупе."),
    "manage_promoters": ("can_manage_promoters", "Управление промоутерами",
                         "/app/promoter-mgmt — создать, перевести в другой магазин, сменить канал."),
    "edit_promoter_status": ("can_edit_promoter_status", "Статусы промоутеров",
                             "/app/prom-editor — заполнять недельные статусы."),
    "edit_ihs": ("can_edit_ihs", "IHS вручную", "/app/ihs-editor — ручной ввод IHS."),
    "fill_ba_report": ("can_fill_ba_report", "Отчёт BA", "/app/ba-report — недельный отчёт BA."),
    "edit_ir_outlets": ("can_edit_ir_outlets", "Независимая розница",
                        "/app/ir-outlets — универс точек, визиты и чек-листы."),
    "view_kpi_achievement": ("can_view_kpi_achievement", "Выполнение KPI",
                             "/app/kpi-achievement — выполнение KPI, сток и WOS по магазинам."),
    "manage_content": ("can_manage_content", "Обучение и лента",
                       "Курсы, тесты, посты ленты. Пока раздел открыт только админам (lms_open_to_managers)."),
}


def _user_out(u: User) -> dict[str, Any]:
    return {"id": u.id, "name": u.full_name, "email": u.email, "phone": u.phone,
            "role": u.role, "regions": sorted(r.region for r in u.regions)}


@router.get("")
def list_access(_: User = Depends(require_admin), db: Session = Depends(get_db)) -> dict[str, Any]:
    managers = db.execute(
        select(User).where(User.role == "manager", User.is_active.is_(True)).order_by(User.full_name)
    ).scalars().all()
    perms = []
    for key, (col, label, desc) in PERMISSIONS.items():
        perms.append({"key": key, "label": label, "description": desc,
                      "user_ids": [u.id for u in managers if getattr(u, col)]})
    return {"permissions": perms, "users": [_user_out(u) for u in managers]}


class AccessIn(BaseModel):
    user_ids: list[int]


@router.put("/{key}")
def set_access(key: str, body: AccessIn, _: User = Depends(require_admin),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    """Полностью задаёт список менеджеров с правом: из списка — включить,
    остальным активным менеджерам — выключить."""
    if key not in PERMISSIONS:
        raise HTTPException(404, "Неизвестное право")
    col = PERMISSIONS[key][0]
    want = set(body.user_ids)
    managers = db.execute(
        select(User).where(User.role == "manager", User.is_active.is_(True))
    ).scalars().all()
    unknown = want - {u.id for u in managers}
    if unknown:
        raise HTTPException(422, f"Не активные менеджеры: {sorted(unknown)}")
    for u in managers:
        setattr(u, col, u.id in want)
    db.commit()
    return {"key": key, "user_ids": sorted(want)}
