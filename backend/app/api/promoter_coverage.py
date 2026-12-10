"""Аналитика: процент покрытия магазинов промоутерами.

Покрытие = active / (active + vacancy + vacation + sick_leave), где знаменатель —
магазины с назначенным слотом промоутера (unknown/closed НЕ учитываются).
«Покрыт» = только реально работающий промик (status='active'); отпуск/больничный
считаются в знаменателе, но НЕ покрытием.

Всё в скоупе пользователя (каналы×регионы×города). GET /api/promoter-coverage/page.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.core.weeks import current_week_key
from app.db.models import DimDate, DimShop, FactPromoter, User
from app.db.session import get_db

router = APIRouter(prefix="/api/promoter-coverage", tags=["promoter-coverage"])

STAFFED = ("active", "vacancy", "vacation", "sick_leave", "absent")  # знаменатель (слоты)
TREND_WEEKS = 12


def _week_label(wk: int) -> str:
    return f"{wk // 100}-W{wk % 100:02d}"


def _csv(raw: str | None) -> list[str]:
    return [s.strip() for s in raw.split(",") if s.strip()] if raw else []


def _parse_ints(raw: str | None) -> list[int]:
    out: list[int] = []
    for p in (raw or "").split(","):
        p = p.strip()
        if p.lstrip("-").isdigit():
            out.append(int(p))
    return out


class Bucket(BaseModel):
    key: str
    active: int
    slots: int
    pct: float | None


class TrendPoint(BaseModel):
    week_key: int
    label: str
    active: int
    slots: int
    pct: float | None


class UncoveredShop(BaseModel):
    shop_name: str
    channel: str
    region: str | None
    city: str | None
    status: str


class CoverageOut(BaseModel):
    week_keys: list[int]
    overall: Bucket
    by_channel: list[Bucket]
    by_region: list[Bucket]
    by_city: list[Bucket]
    trend: list[TrendPoint]
    uncovered: list[UncoveredShop]
    channels: list[str]
    regions: list[str]
    cities: list[str]
    years: list[int]
    months: list[dict]          # {value, label} из доступных недель
    shop_types: list[str]
    store_grades: list[str]
    available_weeks: list[dict]


_MONTH_NAMES = ["", "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
                "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"]


def _pct(active: int, slots: int) -> float | None:
    return round(active / slots * 100, 1) if slots else None


@router.get("/page", response_model=CoverageOut)
def coverage_page(
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    years: str | None = Query(None, description="CSV годов"),
    months: str | None = Query(None, description="CSV месяцев (1..12)"),
    weeks: str | None = Query(None, description="CSV week_key; пусто = период/последняя"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CoverageOut:
    scope_ch = [c.channel for c in user.channels]
    scope_rg = [r.region for r in user.regions]
    scope_city = [c.city for c in user.cities]

    sel_ch = [c for c in _csv(channels) if c in scope_ch] if scope_ch else _csv(channels)
    sel_rg = [r for r in _csv(regions) if r in scope_rg] if scope_rg else _csv(regions)
    sel_city = [c for c in _csv(cities) if c in scope_city] if scope_city else _csv(cities)
    sel_types = _csv(shop_types)
    sel_grades = _csv(store_grades)
    sel_years = _parse_ints(years)
    sel_months = _parse_ints(months)

    join = and_(DimShop.name == FactPromoter.shop_name,
                DimShop.channel == FactPromoter.channel)

    def base_where(exclude: set[str] = frozenset()):
        """Условия фильтра. Скоуп пользователя применяется ВСЕГДА; выбранные
        фильтры — исключаемы по имени размерности (для каскадных списков опций)."""
        w = []
        if scope_ch:
            w.append(FactPromoter.channel.in_(scope_ch))
        if scope_rg:
            w.append(DimShop.region.in_(scope_rg))
        if scope_city:
            w.append(DimShop.city.in_(scope_city))
        if "channel" not in exclude and sel_ch:
            w.append(FactPromoter.channel.in_(sel_ch))
        if "region" not in exclude and sel_rg:
            w.append(DimShop.region.in_(sel_rg))
        if "city" not in exclude and sel_city:
            w.append(DimShop.city.in_(sel_city))
        if "type" not in exclude and sel_types:
            w.append(DimShop.type.in_(sel_types))
        if "grade" not in exclude and sel_grades:
            w.append(DimShop.store_grade.in_(sel_grades))
        return w

    # доступные недели (в скоупе) + их год/месяц
    aw_rows = db.execute(
        select(DimDate.week_key, DimDate.year, DimDate.month_number)
        .join(FactPromoter, FactPromoter.week_key == DimDate.week_key)
        .join(DimShop, join)
        .where(
            FactPromoter.status.in_(STAFFED),
            # текущая неделя не показывается: её табель ещё заполняют
            FactPromoter.week_key < current_week_key(),
            *base_where(),
        )
        .distinct()
        .order_by(DimDate.week_key.desc())
    ).all()
    years_present = sorted({int(yr) for _, yr, _ in aw_rows if yr is not None}, reverse=True)
    months_present = sorted({int(mn) for _, _, mn in aw_rows if mn is not None}, reverse=True)
    months_out = [{"value": mn, "label": _MONTH_NAMES[mn]} for mn in months_present]

    # список недель для выпадашки — сужаем по выбранному году И месяцу
    yr_rows = [(int(w), int(yr) if yr else None, int(mn) if mn else None)
               for w, yr, mn in aw_rows]
    shown = [r for r in yr_rows
             if (not sel_years or r[1] in sel_years)
             and (not sel_months or r[2] in sel_months)]
    aw_keys = [w for w, _, _ in shown]
    available_weeks = [{"week_key": w, "label": _week_label(w)} for w, _, _ in shown]

    # выбор недель: явные weeks (в пределах периода) → они; иначе если выбран
    # год/месяц → все недели периода; иначе последняя неделя.
    sel_weeks = [w for w in _parse_ints(weeks) if w in aw_keys]
    if not sel_weeks:
        sel_weeks = aw_keys if (sel_years or sel_months) else ([aw_keys[0]] if aw_keys else [])

    active_expr = func.count().filter(FactPromoter.status == "active")
    slots_expr = func.count()

    def agg(group_col):
        if not sel_weeks:
            return []
        rows = db.execute(
            select(group_col, active_expr, slots_expr)
            .select_from(FactPromoter)
            .join(DimShop, join)
            .where(
                FactPromoter.week_key.in_(sel_weeks),
                FactPromoter.status.in_(STAFFED),
                *base_where(),
            )
            .group_by(group_col)
            .order_by(slots_expr.desc())
        ).all()
        return [Bucket(key=str(k), active=int(a), slots=int(s), pct=_pct(int(a), int(s)))
                for k, a, s in rows if k is not None]

    by_channel = agg(FactPromoter.channel)
    by_region = agg(DimShop.region)
    by_city = agg(DimShop.city)[:20]  # топ-20 городов по числу слотов
    tot_active = sum(b.active for b in by_channel)
    tot_slots = sum(b.slots for b in by_channel)
    overall = Bucket(key="all", active=tot_active, slots=tot_slots,
                     pct=_pct(tot_active, tot_slots))

    # тренд по последним неделям (те же фильтры, но по всем неделям)
    trend_rows = db.execute(
        select(FactPromoter.week_key, active_expr, slots_expr)
        .select_from(FactPromoter)
        .join(DimShop, join)
        .where(FactPromoter.status.in_(STAFFED), *base_where())
        .group_by(FactPromoter.week_key)
        .order_by(FactPromoter.week_key.desc())
        .limit(TREND_WEEKS)
    ).all()
    trend = [
        TrendPoint(week_key=int(wk), label=_week_label(int(wk)),
                   active=int(a), slots=int(s), pct=_pct(int(a), int(s)))
        for wk, a, s in reversed(trend_rows)
    ]

    # непокрытые магазины (в выбранных неделях): всё, что не active
    uncovered: list[UncoveredShop] = []
    if sel_weeks:
        rows = db.execute(
            select(FactPromoter.shop_name, FactPromoter.channel,
                   DimShop.region, DimShop.city, FactPromoter.status,
                   func.max(FactPromoter.week_key))
            .select_from(FactPromoter)
            .join(DimShop, join)
            .where(
                FactPromoter.week_key.in_(sel_weeks),
                FactPromoter.status.in_(("vacancy", "vacation", "sick_leave", "absent")),
                *base_where(),
            )
            .group_by(FactPromoter.shop_name, FactPromoter.channel,
                      DimShop.region, DimShop.city, FactPromoter.status)
            .order_by(FactPromoter.channel, DimShop.region)
            .limit(500)
        ).all()
        uncovered = [
            UncoveredShop(shop_name=sn, channel=ch, region=rg, city=ct, status=st)
            for sn, ch, rg, ct, st, _ in rows
        ]

    # каскадные списки опций (каждый исключает свою же размерность из фильтра)
    def opt_list(col, exclude: str):
        return [v for v in db.execute(
            select(col).select_from(FactPromoter).join(DimShop, join)
            .where(FactPromoter.status.in_(STAFFED), col.is_not(None),
                   *base_where({exclude}))
            .distinct().order_by(col)
        ).scalars() if v]

    ch_list = opt_list(FactPromoter.channel, "channel")
    rg_list = opt_list(DimShop.region, "region")
    city_list = opt_list(DimShop.city, "city")
    type_list = opt_list(DimShop.type, "type")
    grade_list = opt_list(DimShop.store_grade, "grade")

    return CoverageOut(
        week_keys=sel_weeks,
        overall=overall,
        by_channel=by_channel,
        by_region=by_region,
        by_city=by_city,
        trend=trend,
        uncovered=uncovered,
        channels=ch_list,
        regions=rg_list,
        cities=city_list,
        years=years_present,
        months=months_out,
        shop_types=type_list,
        store_grades=grade_list,
        available_weeks=available_weeks,
    )
