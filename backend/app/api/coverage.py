"""Coverage page endpoint.

Покрытие магазинов товаром: магазин «покрыт» по модели, если её сток на
выбранной неделе > порога (по умолчанию >3 шт). Coverage % = покрытые /
знаменатель.

Знаменатель (Total Shops) = магазины канала, сдавшие ХОТЬ КАКОЙ-ТО сток на
выбранной неделе (активная розница), в рамках RLS-скоупа и фильтров. См.
решение в сессии: «магазины со стоком на неделе».

Грань: coverage считается отдельно по каждому short (N600 Pro/256/512/Lite)
и общий KPI «покрыт хотя бы одной из выбранных моделей».
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session
from sqlalchemy.sql import ColumnElement

from app.auth.deps import get_current_user
from app.db.models import DimDevice, DimShop, FactPromoter, FactStock, User
from app.db.session import get_db

router = APIRouter(prefix="/api/coverage", tags=["coverage"])

# Дефолтные модели задачи (short в dim_devices).
DEFAULT_DEVICE_SHORTS = ["N600 Pro", "N600 256", "N600 512", "N600 Lite"]
DEFAULT_THRESHOLD = 3


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _week_label(wk: int) -> str:
    y, w = wk // 100, wk % 100
    return f"{y}-W{w:02d}"


def _user_scope(user: User) -> tuple[list[str], list[str], list[str]]:
    return (
        [c.channel for c in user.channels],
        [r.region for r in user.regions],
        [c.city for c in user.cities],
    )


def _apply_user_city_scope(sel_cities: list[str], user_cities: list[str]) -> list[str]:
    if not user_cities:
        return sel_cities
    if not sel_cities:
        return list(user_cities)
    return [c for c in sel_cities if c in user_cities]


def _split_filter(raw: str | None, allowed: list[str]) -> list[str]:
    if raw is None:
        return allowed
    picked = [s.strip() for s in raw.split(",") if s.strip()]
    return [p for p in picked if p in allowed]


def _csv(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [s.strip() for s in raw.split(",") if s.strip()]


def _shops_list(raw: list[str] | None) -> list[str]:
    """shops — повторяющийся query-параметр (?shops=A&shops=B). НЕ режем по
    запятой: имена MM-магазинов содержат запятые."""
    if not raw:
        return []
    return [s.strip() for s in raw if s and s.strip()]


def _scope_conds(
    channels: list[str],
    regions: list[str],
    cities: list[str],
    shop_types: list[str],
    store_grades: list[str],
    shops: list[str],
) -> list[ColumnElement]:
    c: list[ColumnElement] = [
        FactStock.channel.in_(channels),
        DimShop.region.in_(regions),
    ]
    if cities:
        c.append(DimShop.city.in_(cities))
    if shop_types:
        c.append(DimShop.type.in_(shop_types))
    if store_grades:
        c.append(DimShop.store_grade.in_(store_grades))
    if shops:
        c.append(DimShop.name.in_(shops))
    return c


def _join_shop(q):
    return q.join(
        DimShop,
        and_(
            DimShop.name == FactStock.shop_name,
            DimShop.channel == FactStock.channel,
        ),
    )


# ---------------------------------------------------------------------------
# filters
# ---------------------------------------------------------------------------


@router.get("/filters")
def filters(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
) -> dict:
    allowed_ch, allowed_rg, user_cities = _user_scope(user)
    sel_channels = _split_filter(channels, allowed_ch)
    sel_regions = _split_filter(regions, allowed_rg)

    empty = {
        "channels": allowed_ch,
        "regions": allowed_rg,
        "cities": [],
        "shop_types": [],
        "store_grades": [],
        "devices": [],
        "weeks": [],
        "default_devices": DEFAULT_DEVICE_SHORTS,
        "default_threshold": DEFAULT_THRESHOLD,
    }
    if not sel_channels or not sel_regions:
        return empty

    scope = _scope_conds(sel_channels, sel_regions, user_cities, [], [], [])

    def distinct_shop(col):
        q = _join_shop(select(col).select_from(FactStock))
        for c in scope:
            q = q.where(c)
        q = q.where(col.is_not(None)).distinct().order_by(col)
        return [v for (v,) in db.execute(q).all()]

    cities = distinct_shop(DimShop.city)
    types = distinct_shop(DimShop.type)
    grades = distinct_shop(DimShop.store_grade)

    # Доступные модели (short) — то, что реально есть в стоке в скоупе.
    dev_q = _join_shop(
        select(DimDevice.short)
        .select_from(FactStock)
        .join(DimDevice, DimDevice.model == FactStock.device_name)
    )
    for c in scope:
        dev_q = dev_q.where(c)
    dev_q = dev_q.where(DimDevice.short.is_not(None)).distinct().order_by(DimDevice.short)
    devices = [v for (v,) in db.execute(dev_q).all()]

    weeks_q = (
        select(FactStock.week_key)
        .where(FactStock.channel.in_(sel_channels))
        .distinct()
        .order_by(FactStock.week_key.desc())
    )
    weeks = [
        {"week_key": int(w), "label": _week_label(int(w))}
        for (w,) in db.execute(weeks_q).all()
    ]

    return {
        "channels": allowed_ch,
        "regions": allowed_rg,
        "cities": cities,
        "shop_types": types,
        "store_grades": grades,
        "devices": devices,
        "weeks": weeks,
        "default_devices": [d for d in DEFAULT_DEVICE_SHORTS if d in devices] or DEFAULT_DEVICE_SHORTS,
        "default_threshold": DEFAULT_THRESHOLD,
    }


# ---------------------------------------------------------------------------
# data
# ---------------------------------------------------------------------------


def _empty_payload(week: int | None = None) -> dict:
    return {
        "filters": {
            "selected_channels": [],
            "selected_regions": [],
            "allowed_channels": [],
            "allowed_regions": [],
            "selected_devices": [],
            "threshold": DEFAULT_THRESHOLD,
            "week_key": week,
            "week_label": _week_label(week) if week else None,
            "available_weeks": [],
        },
        "kpis": {"total_shops": 0, "covered_any": 0, "coverage_pct": None},
        "by_device": [],
        "by_channel": [],
        "by_region": [],
        "shops": [],
    }


@router.get("/data")
def data(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    shops: list[str] | None = Query(None),
    devices: str | None = Query(None, description="CSV списка short моделей"),
    week: int | None = Query(None),
    threshold: int = Query(DEFAULT_THRESHOLD, ge=0),
    has_promoter: bool | None = Query(
        None, description="True=только с промоутером, False=без, None=все"
    ),
) -> dict:
    allowed_ch, allowed_rg, user_cities = _user_scope(user)
    if not allowed_ch or not allowed_rg:
        return _empty_payload()

    sel_cities = _apply_user_city_scope(_csv(cities), user_cities)
    if user_cities and not sel_cities:
        return _empty_payload()

    sel_channels = _split_filter(channels, allowed_ch)
    sel_regions = _split_filter(regions, allowed_rg)
    if not sel_channels or not sel_regions:
        return _empty_payload()

    sel_types = _csv(shop_types)
    sel_grades = _csv(store_grades)
    sel_shops = _shops_list(shops)

    # доступные недели в выбранных каналах
    available_weeks_list = db.execute(
        select(FactStock.week_key)
        .where(FactStock.channel.in_(sel_channels))
        .distinct()
        .order_by(FactStock.week_key.desc())
    ).scalars().all()
    available_weeks = [
        {"week_key": int(w), "label": _week_label(int(w))} for w in available_weeks_list
    ]
    if not available_weeks:
        return _empty_payload()

    available_set = {w["week_key"] for w in available_weeks}
    week_key = week if (week is not None and week in available_set) else available_weeks[0]["week_key"]

    # выбранные модели (short)
    sel_devices = _csv(devices)
    if not sel_devices:
        sel_devices = DEFAULT_DEVICE_SHORTS

    scope = _scope_conds(
        sel_channels, sel_regions, sel_cities, sel_types, sel_grades, sel_shops
    )

    # --- база: магазины со стоком на неделе (любой девайс) + их гео ---
    base_q = _join_shop(
        select(
            FactStock.shop_name,
            FactStock.channel,
            DimShop.city,
            DimShop.region,
            DimShop.store_grade,
        ).select_from(FactStock)
    ).where(FactStock.week_key == week_key, *scope).group_by(
        FactStock.shop_name,
        FactStock.channel,
        DimShop.city,
        DimShop.region,
        DimShop.store_grade,
    )
    base_rows = db.execute(base_q).all()

    # shops dict: key=(shop, channel)
    shops_map: dict[tuple[str, str], dict] = {}
    for shop_name, channel, city, region, grade in base_rows:
        shops_map[(shop_name, channel)] = {
            "shop_name": shop_name,
            "channel": channel,
            "city": city,
            "region": region,
            "store_grade": grade,
            "per_device": {},
            "total_qty": 0,
            "covered_devices": 0,
            "covered": False,
            "promoter_count": 0,
            "has_promoter": False,
        }

    # --- промоутер на неделе (источник fact_promoters; promoter_count>0 == активен) ---
    prom_rows = db.execute(
        select(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.promoter_count,
        ).where(
            FactPromoter.week_key == week_key,
            FactPromoter.channel.in_(sel_channels),
        )
    ).all()
    for shop_name, channel, pc in prom_rows:
        row = shops_map.get((shop_name, channel))
        if row is None:
            continue
        row["promoter_count"] = int(pc or 0)
        row["has_promoter"] = int(pc or 0) > 0

    # Фильтр «есть промоутер / нет» — режет базу (и знаменатель, и числитель).
    if has_promoter is not None:
        shops_map = {
            k: v for k, v in shops_map.items() if v["has_promoter"] == has_promoter
        }

    # --- сток выбранных моделей по (shop, short) ---
    h_q = (
        _join_shop(
            select(
                FactStock.shop_name,
                FactStock.channel,
                DimDevice.short,
                func.sum(FactStock.qty),
            )
            .select_from(FactStock)
            .join(DimDevice, DimDevice.model == FactStock.device_name)
        )
        .where(
            FactStock.week_key == week_key,
            DimDevice.short.in_(sel_devices),
            *scope,
        )
        .group_by(FactStock.shop_name, FactStock.channel, DimDevice.short)
    )
    for shop_name, channel, short, qty in db.execute(h_q).all():
        key = (shop_name, channel)
        row = shops_map.get(key)
        if row is None:
            # сток модели есть, но магазин не попал в базу — не должно случаться
            # (та же неделя/скоуп), но на всякий случай пропускаем.
            continue
        q = int(qty or 0)
        row["per_device"][short] = q
        row["total_qty"] += q

    threshold = int(threshold)

    # --- агрегации ---
    # per-device covered
    device_covered: dict[str, int] = {d: 0 for d in sel_devices}
    # per-channel / per-region total + covered_any
    ch_total: dict[str, int] = {}
    ch_covered: dict[str, int] = {}
    rg_total: dict[str, int] = {}
    rg_covered: dict[str, int] = {}

    covered_any_total = 0
    for row in shops_map.values():
        ch = row["channel"]
        rg = row["region"] or "—"
        ch_total[ch] = ch_total.get(ch, 0) + 1
        rg_total[rg] = rg_total.get(rg, 0) + 1

        covered_devices = 0
        for d in sel_devices:
            if row["per_device"].get(d, 0) > threshold:
                device_covered[d] += 1
                covered_devices += 1
        row["covered_devices"] = covered_devices
        if covered_devices > 0:
            row["covered"] = True
            covered_any_total += 1
            ch_covered[ch] = ch_covered.get(ch, 0) + 1
            rg_covered[rg] = rg_covered.get(rg, 0) + 1

    total_shops = len(shops_map)

    def pct(cov: int, tot: int) -> float | None:
        return round(100 * cov / tot, 1) if tot else None

    by_device = [
        {
            "short": d,
            "total_shops": total_shops,
            "covered": device_covered.get(d, 0),
            "coverage_pct": pct(device_covered.get(d, 0), total_shops),
        }
        for d in sel_devices
    ]

    by_channel = sorted(
        [
            {
                "channel": ch,
                "total_shops": tot,
                "covered_any": ch_covered.get(ch, 0),
                "coverage_pct": pct(ch_covered.get(ch, 0), tot),
            }
            for ch, tot in ch_total.items()
        ],
        key=lambda r: -(r["coverage_pct"] or 0),
    )

    by_region = sorted(
        [
            {
                "region": rg,
                "total_shops": tot,
                "covered_any": rg_covered.get(rg, 0),
                "coverage_pct": pct(rg_covered.get(rg, 0), tot),
            }
            for rg, tot in rg_total.items()
        ],
        key=lambda r: -(r["coverage_pct"] or 0),
    )

    shops_out = sorted(
        shops_map.values(),
        key=lambda r: (r["covered"], r["total_qty"]),
    )

    return {
        "filters": {
            "selected_channels": sel_channels,
            "selected_regions": sel_regions,
            "allowed_channels": allowed_ch,
            "allowed_regions": allowed_rg,
            "selected_devices": sel_devices,
            "threshold": threshold,
            "has_promoter": has_promoter,
            "week_key": week_key,
            "week_label": _week_label(week_key),
            "available_weeks": available_weeks,
        },
        "kpis": {
            "total_shops": total_shops,
            "covered_any": covered_any_total,
            "coverage_pct": pct(covered_any_total, total_shops),
        },
        "by_device": by_device,
        "by_channel": by_channel,
        "by_region": by_region,
        "shops": shops_out,
    }
