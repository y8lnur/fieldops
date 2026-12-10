"""Недельные мотивации промоутеров (первая — «Kaspi Жума», 05–08.11.2026).

Победители — по % выполнения недельного плана магазина по показателю (Z9 series
и т.п.), отдельно в каждой группе каждого пула (Мечта | Технодом + Evrika).
Промоутер видит ТОЛЬКО свой магазин: план, группу, призы группы и свой результат,
когда загружены продажи недели. Рейтинг целиком — только админу.
Загрузка: scripts/import_weekly_motivation.py.
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.api.kpi_achievement import n600s_extra
from app.auth.deps import get_current_user
from app.db.models import (
    DimDate, DimDevice, DimPromoter, DimShop, FactSalesOut, PromoContest, PromoContestTarget,
    PromoterAssignment, User,
)
from app.db.session import get_db

router = APIRouter(tags=["promo-contest"])

METRIC_LABELS = {"z9s": "Z9 series", "n600s": "N600 series", "ttl_tc": "TTL TC",
                 "combo_x9ep_aiot": "Z9e Pro + AIoT"}
# Ручные мотивации: цель — штуки чеков (комбо Z9e Pro + AIoT, W47), факт из продаж не
# считается — чеки фотографируют и проверяет РМ, места по очереди выполнения в чате.
MANUAL_METRICS = {"combo_x9ep_aiot"}
POOL_LABELS = {"MM": "Мечта", "TD": "Технодом и Evrika", "SU": "Sulpak"}
POOL_LABELS_KK = {"MM": "Мечта", "TD": "Технодом және Evrika", "SU": "Sulpak"}


def _today():
    return datetime.now(ZoneInfo("Asia/Almaty")).date()


def _grp_no(grp: str) -> str:
    m = re.search(r"\d+", grp or "")
    return m.group(0) if m else grp


def facts(db: Session, week_key: int, metric: str, shop_ids: list[int]) -> dict[int, float]:
    """Продажи показателя по магазинам за неделю (те же правила, что /app/kpi-achievement)."""
    if not shop_ids:
        return {}
    ns = func.lower(func.regexp_replace(func.coalesce(DimDevice.short, ""), r"\s+", "", "g"))
    is_tc = DimDevice.product == "TC"
    if metric == "z9s":
        cond = and_(is_tc, ns.like("z9%"), ns != "x9csmart")
    elif metric == "n600s":
        d = db.execute(select(DimDate.year, DimDate.month_number)
                       .where(DimDate.week_key == week_key).limit(1)).first()
        extra = sorted(n600s_extra(f"{d[0]:04d}-{d[1]:02d}" if d else None))
        cond = and_(is_tc, or_(ns.like("n600%"), ns.in_(extra)) if extra else ns.like("n600%"))
    else:
        cond = is_tc
    rows = db.execute(
        select(DimShop.id, func.sum(case((cond, FactSalesOut.qty), else_=0)))
        .select_from(FactSalesOut)
        .join(DimShop, and_(DimShop.name == FactSalesOut.shop_name,
                            DimShop.channel == FactSalesOut.channel))
        .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .where(FactSalesOut.week_key == week_key, DimShop.id.in_(shop_ids))
        .group_by(DimShop.id)
    ).all()
    return {sid: float(q or 0) for sid, q in rows}


def _sales_loaded(db: Session, week_key: int) -> bool:
    return (db.execute(select(func.max(FactSalesOut.week_key))).scalar() or 0) >= week_key


@router.get("/api/promoter/contests")
def my_contests(lang: str | None = None, user: User = Depends(get_current_user),
                db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Активные мотивации для магазина промоутера — только его план и его результат."""
    if user.role != "promoter":
        return []
    p = db.execute(select(DimPromoter).where(DimPromoter.user_id == user.id)).scalar_one_or_none()
    a = db.execute(select(PromoterAssignment).where(
        PromoterAssignment.promoter_id == p.id, PromoterAssignment.valid_to.is_(None))
        .order_by(PromoterAssignment.valid_from.desc())).scalars().first() if p else None
    if not a or not a.shop_id:
        return []
    today = _today()
    rows = db.execute(
        select(PromoContest, PromoContestTarget)
        .join(PromoContestTarget, PromoContestTarget.contest_id == PromoContest.id)
        .where(PromoContestTarget.shop_id == a.shop_id,
               PromoContest.starts_on <= today, PromoContest.show_until >= today)
        .order_by(PromoContest.starts_on.desc())
    ).all()
    kk = lang == "kk"
    out = []
    for c, t in rows:
        manual = c.metric in MANUAL_METRICS
        loaded = False if manual else _sales_loaded(db, c.week_key)
        fact = facts(db, c.week_key, c.metric, [a.shop_id]).get(a.shop_id, 0.0) if loaded else None
        tgt = float(t.target)
        out.append({
            "id": c.id,
            "manual": manual,
            "title": (c.title_kk if kk and c.title_kk else c.title),
            "starts_on": c.starts_on.isoformat(), "ends_on": c.ends_on.isoformat(),
            "running": today <= c.ends_on,
            "week_label": f"W{c.week_key % 100:02d}",
            "metric_label": METRIC_LABELS.get(c.metric, c.metric),
            "target": round(tgt, 1),
            # ручная механика: цель по чекам на группу (prizes._goals), target — личный таргет магазина
            "goal": ((c.prizes or {}).get("_goals") or {}).get(t.grp) if manual else None,
            "group": _grp_no(t.grp),
            "pool_label": (POOL_LABELS_KK if kk else POOL_LABELS).get(t.pool, t.pool),
            "prizes": (c.prizes.get(t.pool) or {}).get(t.grp) or [],
            "sales_loaded": loaded,
            "fact": fact,
            "pct": round(fact / tgt * 100, 1) if fact is not None and tgt > 0 else None,
        })
    return out


@router.get("/api/admin/contests")
def contests_admin(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Рейтинг по каждой мотивации: пул × группа, по % выполнения (только admin)."""
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Только для админа")
    out = []
    for c in db.execute(select(PromoContest).order_by(PromoContest.starts_on.desc())).scalars():
        tg = db.execute(
            select(PromoContestTarget, DimShop)
            .join(DimShop, DimShop.id == PromoContestTarget.shop_id)
            .where(PromoContestTarget.contest_id == c.id)
        ).all()
        loaded = False if c.metric in MANUAL_METRICS else _sales_loaded(db, c.week_key)
        f = facts(db, c.week_key, c.metric, [t.shop_id for t, _ in tg]) if loaded else {}
        groups: dict[str, list] = {}
        for t, s in tg:
            fact = f.get(t.shop_id, 0.0) if loaded else None
            tgt = float(t.target)
            groups.setdefault(f"{t.pool} · {t.grp}", []).append({
                "shop": s.name, "channel": s.channel, "city": s.city, "target": round(tgt, 2),
                "fact": fact, "pct": round(fact / tgt * 100, 1) if fact is not None and tgt else None})
        for k, v in groups.items():
            v.sort(key=lambda r: -(r["pct"] or -1))
            pool, grp = k.split(" · ", 1)
            prizes = (c.prizes.get(pool) or {}).get(grp) or []
            for i, r in enumerate(v):
                r["place"] = i + 1 if loaded else None
                r["prize"] = prizes[i] if loaded and i < len(prizes) else None
        out.append({"id": c.id, "title": c.title, "starts_on": c.starts_on.isoformat(),
                    "ends_on": c.ends_on.isoformat(), "week_key": c.week_key, "metric": c.metric,
                    "sales_loaded": loaded, "groups": groups})
    return out
