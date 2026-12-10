"""Журнал попыток отметки (19.11.2026).

POST /api/promoter/checkin/attempts — телефон присылает пачку попыток (успешных,
сорвавшихся, брошенных); повтор той же попытки (client_id) игнорируется — очередь
на телефоне отправляет, пока не получит ответ.
GET  /api/admin/checkin-attempts — журнал для страницы «Проверка отметок»: та же
видимость, что у отметок (свои, промоутеры скоупа, сотрудники по должности).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.api.checkin import _current_shop
from app.api.checkin_admin import _scope_conds, sees_staff_of
from app.auth.deps import get_current_user, require_checkin_admin
from app.db.models import CheckinAttempt, DimPromoter, DimShop, FactCheckin, User
from app.db.session import get_db
from app.services.shops import shop_label

router = APIRouter(tags=["checkin-attempts"])

ACTIONS = {"checkin", "checkout"}
RESULTS = {"ok", "fail", "cancel", "abandon"}
STAGES = {"start", "challenge", "camera", "geo", "upload", "done"}


def _cut(v: str | None, n: int) -> str | None:
    return v[:n] if v else None


class AttemptIn(BaseModel):
    client_id: str = Field(min_length=8, max_length=40)
    action: str
    result: str
    stage: str
    error: str | None = None
    started_at_ms: int
    duration_ms: int | None = None
    shop_id: int | None = None
    net_online: bool | None = None
    net_type: str | None = None
    net_kind: str | None = None
    net_drops: int | None = None
    retries: int | None = None
    geo_ms: int | None = None
    geo_accuracy: float | None = None
    device: str | None = None
    ua: str | None = None


class AttemptsIn(BaseModel):
    items: list[AttemptIn] = Field(max_length=50)


@router.post("/api/promoter/checkin/attempts")
def post_attempts(
    body: AttemptsIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    promoter = db.execute(select(DimPromoter).where(DimPromoter.user_id == user.id)).scalar_one_or_none()
    promoter_shop = None
    if promoter is not None:
        _, sh = _current_shop(promoter, db)
        promoter_shop = sh.id if sh else None
    now = datetime.now(timezone.utc)
    rows = []
    for it in body.items:
        if it.action not in ACTIONS or it.result not in RESULTS or it.stage not in STAGES:
            continue
        started = datetime.fromtimestamp(it.started_at_ms / 1000, tz=timezone.utc)
        if abs((now - started).total_seconds()) > 7 * 86400:  # сбитые часы телефона
            started = now
        shop_id = it.shop_id if promoter is None else promoter_shop
        if shop_id is None and promoter is None:
            # уход сотрудника: магазин — его последний выезд
            shop_id = db.execute(
                select(FactCheckin.shop_id).where(FactCheckin.created_by_user_id == user.id,
                                                  FactCheckin.promoter_id.is_(None))
                .order_by(FactCheckin.checkin_at.desc().nulls_last()).limit(1)
            ).scalar()
        if shop_id is not None and db.get(DimShop, shop_id) is None:
            shop_id = None
        clamp = lambda v: None if v is None else max(0, min(int(v), 2_000_000_000))  # noqa: E731
        rows.append({
            "client_id": it.client_id, "user_id": user.id,
            "promoter_id": promoter.id if promoter else None, "shop_id": shop_id,
            "action": it.action, "result": it.result, "stage": it.stage,
            "error": _cut(it.error, 500), "started_at": started,
            "duration_ms": clamp(it.duration_ms), "net_online": it.net_online,
            "net_type": _cut(it.net_type, 12), "net_kind": _cut(it.net_kind, 12),
            "net_drops": clamp(it.net_drops), "retries": clamp(it.retries),
            "geo_ms": clamp(it.geo_ms), "geo_accuracy": clamp(it.geo_accuracy),
            "device": _cut(it.device, 120), "ua": _cut(it.ua, 400),
        })
    if rows:
        db.execute(insert(CheckinAttempt).values(rows).on_conflict_do_nothing(index_elements=["client_id"]))
        db.commit()
    return {"saved": len(rows)}


class AttemptRow(BaseModel):
    id: int
    started_at: datetime
    name: str | None
    who: str  # promoter | RM | BA | TRAINER | KAM | staff
    shop: str | None
    city: str | None
    action: str
    result: str
    stage: str
    error: str | None
    duration_ms: int | None
    net_online: bool | None
    net_type: str | None
    net_kind: str | None
    net_drops: int | None
    retries: int | None
    geo_ms: int | None
    geo_accuracy: int | None
    device: str | None


class AttemptsOut(BaseModel):
    rows: list[AttemptRow]
    truncated: bool


@router.get("/api/admin/checkin-attempts", response_model=AttemptsOut)
def list_attempts(
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
    result: str | None = Query(None, description="ok|fail|cancel|abandon|bad (= всё, кроме ok)"),
    q: str | None = Query(None),
    limit: int = Query(2000, ge=1, le=10000),
    user: User = Depends(require_checkin_admin),
    db: Session = Depends(get_db),
) -> AttemptsOut:
    d_to = date_to or date.today()
    d_from = date_from or d_to
    if (d_to - d_from).days > 62:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Не больше двух месяцев за раз")
    local_day = func.date(func.timezone("Asia/Almaty", CheckinAttempt.started_at))
    stmt = (
        select(CheckinAttempt, DimPromoter.full_name, User.full_name, User.position, DimShop)
        .outerjoin(DimPromoter, DimPromoter.id == CheckinAttempt.promoter_id)
        .outerjoin(User, User.id == CheckinAttempt.user_id)
        .outerjoin(DimShop, DimShop.id == CheckinAttempt.shop_id)
        .where(local_day >= d_from, local_day <= d_to)
    )
    if user.role != "admin":
        staff_pos = sees_staff_of(user)
        visible = [CheckinAttempt.promoter_id.is_not(None)]
        if staff_pos:
            visible.append(User.position.in_(staff_pos))
        stmt = stmt.where(or_(CheckinAttempt.user_id == user.id, and_(*_scope_conds(user), or_(*visible))))
    if result == "bad":
        stmt = stmt.where(CheckinAttempt.result != "ok")
    elif result in RESULTS:
        stmt = stmt.where(CheckinAttempt.result == result)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(DimPromoter.full_name.ilike(like), User.full_name.ilike(like),
                              DimShop.name.ilike(like), DimShop.display_name.ilike(like)))
    res = db.execute(stmt.order_by(CheckinAttempt.started_at.desc()).limit(limit + 1)).all()
    out = []
    for a, pname, uname, pos, shop in res[:limit]:
        out.append(AttemptRow(
            id=a.id, started_at=a.started_at,
            name=pname or uname, who="promoter" if a.promoter_id else (pos or "staff"),
            shop=shop_label(shop) if shop else None, city=shop.city if shop else None,
            action=a.action, result=a.result, stage=a.stage, error=a.error,
            duration_ms=a.duration_ms, net_online=a.net_online, net_type=a.net_type,
            net_kind=a.net_kind, net_drops=a.net_drops, retries=a.retries,
            geo_ms=a.geo_ms, geo_accuracy=a.geo_accuracy, device=a.device,
        ))
    return AttemptsOut(rows=out, truncated=len(res) > limit)
