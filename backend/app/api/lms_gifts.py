"""LMS — подарки за баллы (замена «Магазина» EKVIO).

Каталог lms_gift ведут контент-менеджеры; кому виден подарок — lms_audience
(object_type='gift'). Промоутер заказывает → баллы списываются сразу, остаток
уменьшается. Заказ: new → approved → issued; rejected/cancelled — баллы и
остаток возвращаются (повторно не вернутся: idem_key по заказу).
Группа (lms_gift_group) — одна карточка с вариантами (форма: Поло → мужское/
женское × размер), общей картинкой и лимитом «N штук за M месяцев» на человека.
Бесплатные подарки (price=0) — без баллов. Заказы source='ekvio' — перенесённая
история: учитываются в лимите, баллы по ним не возвращаются.
Сотрудники (RM/BA/тренеры) видят заказы своих промоутеров и ведут статусы.
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.lms_core import content_manager, lms_staff
from app.api.lms_courses import learner
from app.db.models import DimPromoter, LmsGift, LmsGiftGroup, LmsGiftOrder, User
from app.db.session import get_db
from app.services import lms_core as core

router = APIRouter(prefix="/api/lms", tags=["lms-gifts"])

# archived — заказы из EKVIO, там не обработанные (архив 2026-11): из очереди убраны,
# баллы не возвращаются, в лимит «2 шт / 6 мес» засчитываются как раньше
ORDER_STATUSES = ("new", "approved", "issued", "rejected", "cancelled", "archived")
# куда можно перевести заказ из статуса
NEXT = {"new": {"approved", "rejected", "issued"}, "approved": {"issued", "rejected"}}
# заказы, которые «занимают» лимит группы
COUNTED = ("new", "approved", "issued", "archived")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _file(fid: int | None) -> str | None:
    return f"/api/lms/files/{fid}" if fid else None


def _img(g: LmsGift, grp: LmsGiftGroup | None = None) -> str | None:
    return _file(g.image_file_id or (grp.image_file_id if grp else None))


def _name(g: LmsGift, grp: LmsGiftGroup | None) -> str:
    return f"{grp.title} · {g.variant}" if grp and g.variant else g.title


def _groups(db: Session) -> dict[int, LmsGiftGroup]:
    return {x.id: x for x in db.execute(select(LmsGiftGroup)).scalars()}


def _gift_out(g: LmsGift) -> dict[str, Any]:
    return {"id": g.id, "title": g.title, "description": g.description, "image_url": _img(g),
            "image_file_id": g.image_file_id, "price": g.price, "stock": g.stock,
            "position": g.position, "status": g.status, "group_id": g.group_id, "variant": g.variant}


def _months_ago(d: datetime, months: int) -> datetime:
    y, m = divmod(d.month - 1 - months, 12)
    first = date(d.year + y, m + 1, 1)
    # тот же день месяца (или последний, если короче)
    import calendar
    day = min(d.day, calendar.monthrange(first.year, first.month)[1])
    return d.replace(year=first.year, month=first.month, day=day)


def _limit_state(db: Session, user_id: int, grp: LmsGiftGroup) -> dict[str, Any] | None:
    """Сколько штук группы уже занято за окно и когда освободится следующая."""
    if not grp.limit_qty or not grp.limit_months:
        return None
    since = _months_ago(_now(), grp.limit_months)
    rows = db.execute(
        select(LmsGiftOrder.created_at, LmsGiftOrder.qty)
        .join(LmsGift, LmsGift.id == LmsGiftOrder.gift_id)
        .where(LmsGift.group_id == grp.id, LmsGiftOrder.user_id == user_id,
               LmsGiftOrder.status.in_(COUNTED), LmsGiftOrder.created_at >= since)
        .order_by(LmsGiftOrder.created_at)
    ).all()
    used = sum(q for _, q in rows)
    next_at = None
    if used >= grp.limit_qty:
        need, acc = used - grp.limit_qty + 1, 0
        for at, q in rows:
            acc += q
            if acc >= need:
                next_at = _months_ago(at, -grp.limit_months)
                break
    return {"limit_qty": grp.limit_qty, "limit_months": grp.limit_months, "used": used,
            "left": max(0, grp.limit_qty - used), "next_at": next_at}


def _refund(db: Session, o: LmsGiftOrder, g: LmsGift) -> None:
    if o.source != "app":
        return  # перенесённая история: баллов не списывали, остаток не наш
    if o.price:
        core.award(db, o.user_id, o.price, "gift", ref_type="gift_order", ref_id=o.id,
                   comment=f"Возврат: {g.title}", idem_key=f"gift_refund:{o.id}")
    if g.stock is not None:
        g.stock += o.qty


# ── Промоутер ────────────────────────────────────────────────────────────


@router.get("/gifts")
def catalog(user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, Any]:
    v = core.viewer_for(user, db)
    gifts = db.execute(select(LmsGift).where(LmsGift.status == "published")
                       .order_by(LmsGift.position, LmsGift.price, LmsGift.id)).scalars().all()
    ids = core.visible_ids(db, "gift", v, [g.id for g in gifts])
    groups = _groups(db)
    singles, by_group = [], {}
    for g in gifts:
        if g.id not in ids:
            continue
        if g.group_id in groups:
            by_group.setdefault(g.group_id, []).append(g)
        else:
            singles.append(_gift_out(g))
    out_groups = []
    for gid, items in by_group.items():
        grp = groups[gid]
        out_groups.append({
            "id": grp.id, "title": grp.title, "description": grp.description,
            "image_url": _file(grp.image_file_id), "position": grp.position,
            "free": all(x.price == 0 for x in items), "limit": _limit_state(db, user.id, grp),
            "variants": [{"id": x.id, "variant": x.variant or x.title, "price": x.price, "stock": x.stock}
                         for x in items],
        })
    out_groups.sort(key=lambda x: (x["position"], x["title"]))
    orders = db.execute(select(LmsGiftOrder, LmsGift).join(LmsGift, LmsGift.id == LmsGiftOrder.gift_id)
                        .where(LmsGiftOrder.user_id == user.id)
                        .order_by(LmsGiftOrder.created_at.desc())).all()
    return {"balance": core.balance(db, user.id), "groups": out_groups, "gifts": singles,
            "orders": [{"id": o.id, "title": _name(g, groups.get(g.group_id)),
                        "image_url": _img(g, groups.get(g.group_id)), "price": o.price, "qty": o.qty,
                        "status": o.status, "comment": o.comment, "created_at": o.created_at,
                        "source": o.source}
                       for o, g in orders]}


@router.post("/gifts/{gift_id}/order")
def order_gift(gift_id: int, user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, Any]:
    g = db.execute(select(LmsGift).where(LmsGift.id == gift_id).with_for_update()).scalar_one_or_none()
    v = core.viewer_for(user, db)
    if not g or g.status != "published" or not core.is_visible(db, "gift", g.id, v):
        raise HTTPException(404, "Подарок не найден")
    if g.stock is not None and g.stock <= 0:
        raise HTTPException(409, "Этого размера сейчас нет" if g.group_id else "Подарки закончились")
    grp = db.get(LmsGiftGroup, g.group_id) if g.group_id else None
    if grp:
        # лимит считаем под блокировкой пользователя: два заказа разом не обойдут его
        db.execute(select(User.id).where(User.id == user.id).with_for_update())
        lim = _limit_state(db, user.id, grp)
        if lim and lim["left"] <= 0:
            when = f" Следующий — с {lim['next_at']:%d.%m.%Y}." if lim["next_at"] else ""
            raise HTTPException(409, f"Лимит: не больше {grp.limit_qty} шт. «{grp.title}» "
                                     f"за {grp.limit_months} мес.{when}")
    o = LmsGiftOrder(gift_id=g.id, user_id=user.id, price=g.price)
    db.add(o)
    db.flush()
    if g.price:
        core.spend(db, user.id, g.price, ref_type="gift_order", ref_id=o.id,
                   comment=_name(g, grp), idem_key=f"gift_order:{o.id}")
    if g.stock is not None:
        g.stock -= 1
    db.commit()
    return {"id": o.id, "balance": core.balance(db, user.id)}


@router.post("/gift-orders/{order_id}/cancel")
def cancel_order(order_id: int, user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, Any]:
    o = db.get(LmsGiftOrder, order_id)
    if not o or o.user_id != user.id:
        raise HTTPException(404, "Заказ не найден")
    if o.status != "new":
        raise HTTPException(409, "Заказ уже в работе — отменить может только тренер или RM")
    o.status, o.decided_at = "cancelled", _now()
    _refund(db, o, db.get(LmsGift, o.gift_id))
    db.commit()
    return {"status": o.status, "balance": core.balance(db, user.id)}


# ── Каталог (контент-менеджер) ───────────────────────────────────────────


class GiftIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    image_file_id: int | None = None
    price: int = Field(ge=0, le=1_000_000)  # 0 — бесплатно (форма)
    stock: int | None = Field(None, ge=0)
    position: int = 0
    status: str = Field("draft", pattern="^(draft|published|archived)$")
    group_id: int | None = None
    variant: str | None = Field(None, max_length=80)


class GroupIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    image_file_id: int | None = None
    limit_qty: int | None = Field(None, ge=1, le=100)
    limit_months: int | None = Field(None, ge=1, le=36)
    position: int = 0


def _group_out(grp: LmsGiftGroup) -> dict[str, Any]:
    return {"id": grp.id, "title": grp.title, "description": grp.description,
            "image_file_id": grp.image_file_id, "image_url": _file(grp.image_file_id),
            "limit_qty": grp.limit_qty, "limit_months": grp.limit_months, "position": grp.position}


@router.get("/admin/gifts")
def admin_gifts(_: User = Depends(lms_staff), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    gifts = db.execute(select(LmsGift).order_by(LmsGift.position, LmsGift.price, LmsGift.id)).scalars().all()
    return [{**_gift_out(g), "audience": core.get_audience(db, "gift", g.id)} for g in gifts]


@router.get("/admin/gift-groups")
def admin_groups(_: User = Depends(lms_staff), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    return [_group_out(x) for x in sorted(_groups(db).values(), key=lambda x: (x.position, x.title))]


@router.put("/admin/gift-groups/{group_id}")
def update_group(group_id: int, body: GroupIn, _: User = Depends(content_manager),
                 db: Session = Depends(get_db)) -> dict[str, Any]:
    grp = db.get(LmsGiftGroup, group_id)
    if not grp:
        raise HTTPException(404, "Группа не найдена")
    if (body.limit_qty is None) != (body.limit_months is None):
        raise HTTPException(422, "Лимит: укажите и количество, и срок (или очистите оба)")
    for k, val in body.model_dump().items():
        setattr(grp, k, val)
    db.commit()
    return _group_out(grp)


def _check_group(db: Session, body: GiftIn) -> None:
    if body.group_id is not None and not db.get(LmsGiftGroup, body.group_id):
        raise HTTPException(422, "Группа не найдена")


@router.post("/admin/gifts")
def create_gift(body: GiftIn, _: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, Any]:
    _check_group(db, body)
    g = LmsGift(**body.model_dump())
    db.add(g)
    db.flush()
    core.set_audience(db, "gift", g.id, [{"kind": "all", "value": ""}])
    db.commit()
    return _gift_out(g)


@router.put("/admin/gifts/{gift_id}")
def update_gift(gift_id: int, body: GiftIn, _: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    g = db.get(LmsGift, gift_id)
    if not g:
        raise HTTPException(404, "Подарок не найден")
    _check_group(db, body)
    for k, val in body.model_dump().items():
        setattr(g, k, val)
    db.commit()
    return _gift_out(g)


# ── Заказы (сотрудники — только своих промоутеров) ───────────────────────


@router.get("/admin/gift-orders")
def admin_orders(status: str | None = None, staff: User = Depends(lms_staff),
                 db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    q = (select(LmsGiftOrder, LmsGift, User, DimPromoter)
         .join(LmsGift, LmsGift.id == LmsGiftOrder.gift_id)
         .join(User, User.id == LmsGiftOrder.user_id)
         .outerjoin(DimPromoter, DimPromoter.user_id == User.id))
    if status in ORDER_STATUSES:
        q = q.where(LmsGiftOrder.status == status)
    mgr = core.viewer_for(staff, db)
    groups = _groups(db)
    from app.api.checkin import _current_shop  # магазин промоутера — как на чекине
    shops: dict[int, str | None] = {}
    # Свои RM/BA промоутера — по скоупу (как они видят своих промоутеров).
    # Сотрудник без региона/города в скоупе (вся страна) — не «свой», пропускаем.
    curators = []
    for su in db.execute(select(User).where(User.is_active.is_(True), User.role == "manager",
                                            User.position.in_(("RM", "BA")))).scalars():
        sv = core.viewer_for(su, db)
        if sv.regions or sv.cities:
            curators.append((su, sv))

    def _curator(v, pos: str) -> str | None:
        names = sorted(su.full_name or "" for su, sv in curators
                       if su.position == pos and core.sees_promoter(su, sv, v))
        return ", ".join(n for n in names if n) or None
    out = []
    for o, g, u, p in db.execute(q.order_by(LmsGiftOrder.created_at.desc()).limit(1000)).all():
        v = core.viewer_for(u, db)
        if not core.sees_promoter(staff, mgr, v):
            continue
        dec = db.get(User, o.decided_by_user_id) if o.decided_by_user_id else None
        if p is not None and p.id not in shops:
            sh = _current_shop(p, db)[1]
            shops[p.id] = (sh.display_name or sh.name) if sh else None
        out.append({"id": o.id, "gift": _name(g, groups.get(g.group_id)),
                    "image_url": _img(g, groups.get(g.group_id)), "price": o.price, "qty": o.qty,
                    "source": o.source,
                    "status": o.status, "comment": o.comment, "created_at": o.created_at,
                    "decided_at": o.decided_at, "decided_by": dec.full_name if dec else None,
                    "name": p.full_name if p else u.full_name, "phone": u.phone,
                    "channel": next(iter(v.channels), None), "region": next(iter(v.regions), None),
                    "city": next(iter(v.cities), None),
                    "shop": shops.get(p.id) if p is not None else None,
                    "ba": _curator(v, "BA") if p is not None else None,
                    "rm": _curator(v, "RM") if p is not None else None})
    return out


class OrderDecisionIn(BaseModel):
    status: str = Field(pattern="^(approved|issued|rejected)$")
    comment: str | None = None


@router.post("/admin/gift-orders/{order_id}")
def decide_order(order_id: int, body: OrderDecisionIn, staff: User = Depends(lms_staff),
                 db: Session = Depends(get_db)) -> dict[str, Any]:
    o = db.get(LmsGiftOrder, order_id)
    if not o:
        raise HTTPException(404, "Заказ не найден")
    author = db.get(User, o.user_id)
    if not author or not core.sees_promoter(staff, core.viewer_for(staff, db), core.viewer_for(author, db)):
        raise HTTPException(403, "Это не ваш промоутер")
    if body.status not in NEXT.get(o.status, set()):
        raise HTTPException(409, "Этот заказ уже закрыт")
    if body.status == "rejected" and not (body.comment or "").strip():
        raise HTTPException(422, "Напишите причину отказа — её увидит промоутер")
    o.status, o.decided_at, o.decided_by_user_id = body.status, _now(), staff.id
    if body.comment is not None:
        o.comment = body.comment.strip() or None
    if body.status == "rejected":
        _refund(db, o, db.get(LmsGift, o.gift_id))
    db.commit()
    return {"id": o.id, "status": o.status}
