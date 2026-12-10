"""Выполнение KPI-таргетов «для себя»: промоутер — свой магазин, RM/BA — свой скоуп.

Цифры — тот же расчёт, что /app/kpi-achievement (kpi_achievement.compute_kpi):
веса по типу магазина, порог 70%, бандлы-подарки не в зачёт. Месяц — последний
с таргетами и загруженными продажами (как у страницы по умолчанию).
"""
from __future__ import annotations

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.kpi_achievement import (
    GROUP_LABELS, GROUP_W, SERIES_DEFS, STAFF_MIN_MONTH, KpiAchievementOut, Metric, Row, _kpi_pct, capped_pct, compute_kpi,
)
from app.auth.deps import get_current_user
from app.db.models import DimPromoter, DimShop, PromoterAssignment, PromoterShopTarget, ShopMonthTarget, User
from app.db.session import get_db

router = APIRouter(tags=["kpi-me"])
SERIES_DEFS_D = dict(SERIES_DEFS)


def _row(r: Row, defs: list[dict[str, Any]]) -> dict[str, Any]:
    return {"key": r.key, "channel": r.channel, "region": r.region, "city": r.city,
            "shops": r.shops, "kpi_pct": r.kpi_pct, "kpi_group": r.kpi_group,
            "metrics": {d["key"]: r.metrics[d["key"]].model_dump()
                        for d in defs if d["key"] in r.metrics}}


def _summary(k: KpiAchievementOut) -> dict[str, Any]:
    defs = [d.model_dump() for d in k.metric_defs]
    last_week = k.week_keys[-1] if k.week_keys else None
    return {
        "year_month": k.year_month, "month_label": k.month_label,
        "metric_defs": defs, "series_scheme": k.series_scheme,
        "sales_through": f"{last_week // 100}-W{last_week % 100:02d}" if last_week else None,
        "weeks_loaded": len(k.week_keys), "weeks_in_month": len(k.month_week_keys),
        "overall": _row(k.overall, defs),
        "by_city": [_row(r, defs) for r in k.by_city],
        "by_shop": [_row(r, defs) for r in k.by_shop],
    }


@router.get("/api/promoter/me/kpi")
def my_shop_kpi(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    if user.role != "promoter":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Только для промоутеров")
    p = db.execute(select(DimPromoter).where(DimPromoter.user_id == user.id)).scalar_one_or_none()
    a = db.execute(select(PromoterAssignment).where(
        PromoterAssignment.promoter_id == p.id, PromoterAssignment.valid_to.is_(None))
        .order_by(PromoterAssignment.valid_from.desc())).scalars().first() if p else None
    if not a or not a.shop_id:
        return {"has_target": False, "reason": "У вас пока не назначен магазин"}
    out = _summary(compute_kpi(db, scope_ch=[], scope_rg=[], scope_city=[], scope_shop_ids=[a.shop_id]))
    shop = out["by_shop"][0] if out["by_shop"] else None
    if not shop:
        return {"has_target": False, "month_label": out["month_label"],
                "reason": "На этот месяц у вашего магазина нет таргета"}
    # «Витринный» план (только промоутеру): подменяем таргеты и пересчитываем %.
    ov = db.execute(select(PromoterShopTarget).where(
        PromoterShopTarget.year_month == out["year_month"],
        PromoterShopTarget.shop_id == a.shop_id)).scalar_one_or_none()
    if ov and out["series_scheme"]:
        mets: dict[str, Metric] = {}
        for k, m in shop["metrics"].items():
            t = float(ov.targets.get(k, m["target"]) or 0)
            mets[k] = Metric(actual=m["actual"], target=round(t, 1),
                             pct=capped_pct(m["actual"], t))
        shop["metrics"] = {k: v.model_dump() for k, v in mets.items()}
        w = GROUP_W.get(shop.get("kpi_group") or "", {})
        if w:
            shop["kpi_pct"] = _kpi_pct(mets, w, False, series=True)
    return {"has_target": True, **{k: out[k] for k in (
        "year_month", "month_label", "metric_defs", "series_scheme", "sales_through",
        "weeks_loaded", "weeks_in_month")}, "shop": shop}


def _scope(user: User) -> tuple[list[str], list[str], list[str]]:
    regions = ([r.strip() for r in user.checkin_regions.split(",") if r.strip()]
               if user.checkin_regions else [r.region for r in user.regions])
    return [c.channel for c in user.channels], regions, [c.city for c in user.cities]


@router.get("/api/kpi/my")
def my_scope_kpi(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    """RM/BA (и admin): выполнение по своим регионам/городам/магазинам."""
    if user.role != "admin" and not (user.role == "manager" and user.position in (None, "RM", "BA")):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет доступа")
    ch, rg, ct = _scope(user) if user.role != "admin" else ([], [], [])
    return _summary(compute_kpi(db, scope_ch=ch, scope_rg=rg, scope_city=ct))


# ── «Витринный» план для промоутеров (админ, RM, BA — магазины своего скоупа) ──

SERIES_COLS = {"ttl_tc": "so_target", "n600s": "n600s_target", "z9s": "z9s_target",
               "aiot": "aiot_target", "tws": "tws_target", "pcpad": "pcpad_target"}


def _editor(user: User) -> None:
    if user.role != "admin" and not (user.role == "manager" and user.position in (None, "RM", "BA")):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет доступа")


def _cur_month() -> str:
    m = datetime.now(ZoneInfo("Asia/Almaty")).strftime("%Y-%m")
    return max(m, STAFF_MIN_MONTH)


def _shops_q(user: User, ym: str):
    q = (select(ShopMonthTarget, DimShop)
         .join(DimShop, (DimShop.name == ShopMonthTarget.store_name) & (DimShop.channel == ShopMonthTarget.channel))
         .where(ShopMonthTarget.year_month == ym, ShopMonthTarget.kpi_group.is_not(None)))
    if user.role != "admin":
        ch, rg, ct = _scope(user)
        if ch:
            q = q.where(DimShop.channel.in_(ch))
        if rg:
            q = q.where(DimShop.region.in_(rg))
        if ct:
            q = q.where(DimShop.city.in_(ct))
    return q


@router.get("/api/kpi/promoter-targets")
def promoter_targets(year_month: str | None = None, user: User = Depends(get_current_user),
                     db: Session = Depends(get_db)) -> dict[str, Any]:
    _editor(user)
    ym = year_month or _cur_month()
    ov = {o.shop_id: o for o in db.execute(select(PromoterShopTarget).where(
        PromoterShopTarget.year_month == ym)).scalars()}
    shops = []
    for t, s in db.execute(_shops_q(user, ym).order_by(DimShop.region, DimShop.city, DimShop.name)).all():
        keys = list(GROUP_W.get(t.kpi_group, {}))
        o = ov.get(s.id)
        shops.append({"shop_id": s.id, "name": s.display_name or s.name, "channel": s.channel,
                      "region": s.region, "city": s.city, "kpi_group": t.kpi_group, "keys": keys,
                      "real": {k: float(getattr(t, SERIES_COLS[k]) or 0) for k in keys},
                      "override": o.targets if o else None, "note": o.note if o else None})
    return {"year_month": ym, "labels": dict(SERIES_DEFS), "shops": shops}


class PromoterTargetIn(BaseModel):
    year_month: str
    targets: dict[str, float] | None = None  # None — убрать «витринный» план
    note: str | None = None


@router.put("/api/kpi/promoter-targets/{shop_id}")
def set_promoter_target(shop_id: int, body: PromoterTargetIn, user: User = Depends(get_current_user),
                        db: Session = Depends(get_db)) -> dict[str, Any]:
    _editor(user)
    row = db.execute(_shops_q(user, body.year_month).where(DimShop.id == shop_id)).first()
    if not row:
        raise HTTPException(404, "Магазин не найден в вашем скоупе или без плана на этот месяц")
    t, _ = row
    o = db.execute(select(PromoterShopTarget).where(PromoterShopTarget.year_month == body.year_month,
                                                    PromoterShopTarget.shop_id == shop_id)).scalar_one_or_none()
    if body.targets is None:
        if o:
            db.delete(o)
        db.commit()
        return {"shop_id": shop_id, "override": None}
    keys = set(GROUP_W.get(t.kpi_group, {}))
    clean = {k: round(float(v), 1) for k, v in body.targets.items() if k in keys and v is not None and v >= 0}
    if not clean:
        raise HTTPException(422, "Укажите хотя бы один показатель")
    if o is None:
        o = PromoterShopTarget(year_month=body.year_month, shop_id=shop_id, targets=clean)
        db.add(o)
    o.targets, o.note, o.updated_by_user_id = clean, (body.note or "").strip() or None, user.id
    db.commit()
    return {"shop_id": shop_id, "override": clean}


# ── Тип магазина (набор весов KPI) вручную — только admin ──
# JMKT/HUB по файлу таргетов в выполнении не считаются; если в таком магазине
# работает промоутер, админ может поставить ему набор весов (обычно S7).


def _admin(user: User) -> None:
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Только для администратора")


@router.get("/api/kpi/shop-types")
def shop_types(year_month: str | None = None, user: User = Depends(get_current_user),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    """Магазины месяца без набора весов (JMKT/HUB) и с набором, поставленным вручную."""
    _admin(user)
    ym = year_month or _cur_month()
    promo = {sid: n for sid, n in db.execute(
        select(PromoterAssignment.shop_id, func.count()).where(PromoterAssignment.valid_to.is_(None))
        .group_by(PromoterAssignment.shop_id)).all()}
    rows = db.execute(
        select(ShopMonthTarget, DimShop)
        .join(DimShop, (DimShop.name == ShopMonthTarget.store_name) & (DimShop.channel == ShopMonthTarget.channel))
        .where(ShopMonthTarget.year_month == ym,
               or_(ShopMonthTarget.kpi_group.is_(None), ShopMonthTarget.kpi_group_manual))
    ).all()
    shops = [{"target_id": t.id, "shop_id": s.id, "name": s.display_name or s.name, "channel": s.channel,
              "region": s.region, "city": s.city, "status": t.status, "kpi_group": t.kpi_group,
              "manual": t.kpi_group_manual, "promoters": promo.get(s.id, 0),
              "allowed": [g for g, w in GROUP_W.items()
                          if all(getattr(t, SERIES_COLS[k]) for k in w)]}
             for t, s in rows]
    shops.sort(key=lambda x: (-x["promoters"], not x["manual"], x["region"] or "", x["city"] or "", x["name"]))
    return {"year_month": ym, "groups": GROUP_LABELS, "weights": GROUP_W, "shops": shops}


class ShopTypeIn(BaseModel):
    kpi_group: str | None  # None — вернуть как в файле


@router.put("/api/kpi/shop-types/{target_id}")
def set_shop_type(target_id: int, body: ShopTypeIn, user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    _admin(user)
    t = db.get(ShopMonthTarget, target_id)
    if t is None:
        raise HTTPException(404, "Строка таргета не найдена")
    if body.kpi_group is None:
        from scripts.import_shop_month_targets import kpi_group as file_group
        t.kpi_group, t.kpi_group_manual = file_group(t.channel, t.status), False
    else:
        w = GROUP_W.get(body.kpi_group)
        if w is None:
            raise HTTPException(422, "Неизвестный набор весов")
        missing = [SERIES_DEFS_D.get(k, k) for k in w if not getattr(t, SERIES_COLS[k])]
        if missing:
            raise HTTPException(422, "В таргетах магазина нет: " + ", ".join(missing))
        t.kpi_group, t.kpi_group_manual = body.kpi_group, True
    db.commit()
    return {"target_id": t.id, "kpi_group": t.kpi_group, "manual": t.kpi_group_manual}
