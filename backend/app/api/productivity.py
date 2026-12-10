"""Productivity Page endpoint.

Productivity = SUM(Nova TC sales) / SUM(promoter-weeks),
учитываются ТОЛЬКО недели где promoter_count > 0 («активные» недели).

- Числитель: fact_sales_out (product='TC') в активных неделях
- Знаменатель: SUM(promoter_count) в активных неделях = «promoter-weeks»
- Метрика читается как «phones per promoter-week».
- Магазины без промоутера во все выбранные недели не показываются.
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, distinct, func, or_, select
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.db.models import (
    DimDate,
    DimDevice,
    DimShop,
    FactPromoter,
    FactSalesOut,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/productivity", tags=["productivity"])

DEFAULT_PRODUCT = "TC"

# Квартал → его месяцы (фильтр по кварталу).
_QUARTER_MONTHS: dict[int, list[int]] = {
    1: [1, 2, 3], 2: [4, 5, 6], 3: [7, 8, 9], 4: [10, 11, 12],
}

def _quarter_months(quarters: list[int]) -> list[int]:
    out: list[int] = []
    for q in quarters:
        out += _QUARTER_MONTHS.get(q, [])
    return out


def _parse_ints(raw):
    if not raw:
        return []
    out = []
    for p in str(raw).split(","):
        p = p.strip()
        if p.lstrip("-").isdigit():
            out.append(int(p))
    return out


def _parse_quarters(raw):
    if not raw:
        return []
    out = []
    for p in str(raw).split(","):
        p = p.strip()
        if p.isdigit() and 1 <= int(p) <= 4:
            out.append(int(p))
    return out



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
    """shops из повторяющегося query-параметра. Не режем по запятой —
    имена магазинов (MM) содержат запятые."""
    if not raw:
        return []
    return [s.strip() for s in raw if s and s.strip()]


def _csv_int(raw: str | None) -> list[int]:
    if not raw:
        return []
    return [int(s.strip()) for s in raw.split(",") if s.strip().isdigit()]


# ---------------------------------------------------------------------------
# Filters
# ---------------------------------------------------------------------------


@router.get("/filters")
def filters(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shops: list[str] | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    years: str | None = Query(None, description="CSV годов"),
    months: str | None = Query(None, description="CSV месяцев"),
    quarters: str | None = Query(None, description="CSV кварталов, мультивыбор"),
) -> dict:
    allowed_ch, allowed_rg, user_cities = _user_scope(user)
    sel_ch = _split_filter(channels, allowed_ch)
    sel_rg = _split_filter(regions, allowed_rg)
    sel_cities = _apply_user_city_scope(_csv(cities), user_cities)
    sel_shops = _shops_list(shops)
    sel_types = _csv(shop_types)
    sel_grades = _csv(store_grades)

    # Каналы где есть промоутеры (обычно MM/TD/EV/SU)
    channels_with_prom = db.execute(
        select(distinct(FactPromoter.channel))
    ).scalars().all()
    prom_channels = [c for c in allowed_ch if c in channels_with_prom]

    def base_join(q, exclude_field: str | None = None):
        q = q.select_from(FactPromoter).join(
            DimShop,
            and_(
                DimShop.name == FactPromoter.shop_name,
                DimShop.channel == FactPromoter.channel,
            ),
        )
        q = q.where(FactPromoter.channel.in_(sel_ch or prom_channels))
        q = q.where(DimShop.region.in_(sel_rg))
        if exclude_field != "cities" and sel_cities:
            q = q.where(DimShop.city.in_(sel_cities))
        if exclude_field != "shops" and sel_shops:
            q = q.where(DimShop.name.in_(sel_shops))
        if exclude_field != "shop_types" and sel_types:
            q = q.where(DimShop.type.in_(sel_types))
        if exclude_field != "store_grades" and sel_grades:
            q = q.where(DimShop.store_grade.in_(sel_grades))
        if _parse_ints(years) or _parse_ints(months) or _parse_quarters(quarters):
            q = q.join(DimDate, DimDate.week_key == FactPromoter.week_key)
            if _parse_ints(years):
                q = q.where(DimDate.year.in_(_parse_ints(years)))
            if _parse_quarters(quarters):
                q = q.where(
                    DimDate.month_number.in_(_quarter_months(_parse_quarters(quarters)))
                )
            if _parse_ints(months):
                q = q.where(DimDate.month_number.in_(_parse_ints(months)))
        return q

    def distinct_options(col, exclude: str | None = None):
        q = base_join(select(distinct(col)), exclude_field=exclude).where(
            col.is_not(None)
        ).order_by(col)
        return db.execute(q).scalars().all()

    cities_list = distinct_options(DimShop.city, exclude="cities")
    shops_list = distinct_options(DimShop.name, exclude="shops")
    types_list = distinct_options(DimShop.type, exclude="shop_types")
    grades_list = distinct_options(DimShop.store_grade, exclude="store_grades")

    weeks_q = (
        select(distinct(DimDate.week_key), DimDate.year, DimDate.week_number)
        .join(FactPromoter, FactPromoter.week_key == DimDate.week_key)
        .where(FactPromoter.channel.in_(sel_ch or prom_channels))
        .order_by(DimDate.week_key.desc())
    )
    if _parse_ints(years):
        weeks_q = weeks_q.where(DimDate.year.in_(_parse_ints(years)))
    if _parse_quarters(quarters):
        weeks_q = weeks_q.where(
            DimDate.month_number.in_(_quarter_months(_parse_quarters(quarters)))
        )
    if _parse_ints(months):
        weeks_q = weeks_q.where(DimDate.month_number.in_(_parse_ints(months)))
    weeks_list = [
        {"week_key": int(wk), "label": _week_label(int(wk))}
        for wk, _, _ in db.execute(weeks_q).all()
    ]

    years_list = db.execute(
        select(distinct(DimDate.year))
        .join(FactPromoter, FactPromoter.week_key == DimDate.week_key)
        .order_by(DimDate.year.desc())
    ).scalars().all()

    return {
        "channels": prom_channels,
        "regions": allowed_rg,
        "cities": list(cities_list),
        "shops": list(shops_list),
        "shop_types": list(types_list),
        "store_grades": list(grades_list),
        "available_weeks": weeks_list,
        "years": list(years_list),
        "months": [
            {"value": 1, "label": "Январь"}, {"value": 2, "label": "Февраль"},
            {"value": 3, "label": "Март"}, {"value": 4, "label": "Апрель"},
            {"value": 5, "label": "Май"}, {"value": 6, "label": "Июнь"},
            {"value": 7, "label": "Июль"}, {"value": 8, "label": "Август"},
            {"value": 9, "label": "Сентябрь"}, {"value": 10, "label": "Октябрь"},
            {"value": 11, "label": "Ноябрь"}, {"value": 12, "label": "Декабрь"},
        ],
    }


# ---------------------------------------------------------------------------
# Page
# ---------------------------------------------------------------------------


@router.get("/page")
def productivity_page(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shops: list[str] | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    weeks: str | None = Query(None),
    years: str | None = Query(None, description="CSV годов"),
    months: str | None = Query(None, description="CSV месяцев"),
    quarters: str | None = Query(None, description="CSV кварталов, мультивыбор"),
) -> dict:
    allowed_ch, allowed_rg, user_cities = _user_scope(user)
    if not allowed_ch or not allowed_rg:
        return _empty()

    prom_channels_db = db.execute(select(distinct(FactPromoter.channel))).scalars().all()
    prom_channels = [c for c in allowed_ch if c in prom_channels_db]
    sel_ch = _split_filter(channels, prom_channels) if channels else prom_channels
    sel_rg = _split_filter(regions, allowed_rg)
    if not sel_ch or not sel_rg:
        return _empty()

    sel_cities = _apply_user_city_scope(_csv(cities), user_cities)
    if user_cities and not sel_cities:
        return _empty()
    sel_shops = _shops_list(shops)
    sel_types = _csv(shop_types)
    sel_grades = _csv(store_grades)

    # Effective weeks
    weeks_q = (
        select(distinct(DimDate.week_key))
        .join(FactPromoter, FactPromoter.week_key == DimDate.week_key)
        .where(FactPromoter.channel.in_(sel_ch))
        .order_by(DimDate.week_key.desc())
    )
    if _parse_ints(years):
        weeks_q = weeks_q.where(DimDate.year.in_(_parse_ints(years)))
    if _parse_quarters(quarters):
        weeks_q = weeks_q.where(
            DimDate.month_number.in_(_quarter_months(_parse_quarters(quarters)))
        )
    if _parse_ints(months):
        weeks_q = weeks_q.where(DimDate.month_number.in_(_parse_ints(months)))
    all_available_weeks = db.execute(weeks_q).scalars().all()
    if not all_available_weeks:
        return _empty()

    requested_weeks = _csv_int(weeks)

    def _default_week() -> int:
        """Предыдущая календарная неделя от текущей (today.iso_week - 1).
        Если её нет в available — fallback на самую свежую."""
        iso_year, iso_week, _ = date.today().isocalendar()
        current_wk = iso_year * 100 + iso_week
        prev_candidates = [w for w in all_available_weeks if w < current_wk]
        return prev_candidates[0] if prev_candidates else all_available_weeks[0]

    if requested_weeks:
        effective_weeks = [w for w in requested_weeks if w in all_available_weeks]
    else:
        effective_weeks = [_default_week()]
    if not effective_weeks:
        effective_weeks = [_default_week()]
    effective_weeks = sorted(effective_weeks)

    # ── WoW: вычисляем prev_weeks — для каждой effective_week берём
    # её непосредственного предшественника в ГЛОБАЛЬНОМ порядке (без
    # фильтра по year/month, иначе на первой неделе месяца prev окажется
    # вне окна). Если нет предшественника (самая старая неделя) — пропускаем.
    all_weeks_full = db.execute(
        select(distinct(DimDate.week_key))
        .join(FactPromoter, FactPromoter.week_key == DimDate.week_key)
        .where(FactPromoter.channel.in_(sel_ch))
        .order_by(DimDate.week_key.asc())
    ).scalars().all()
    week_to_prev: dict[int, int] = {}
    for w in effective_weeks:
        try:
            idx = all_weeks_full.index(w)
        except ValueError:
            continue
        if idx > 0:
            week_to_prev[w] = all_weeks_full[idx - 1]
    prev_weeks = sorted(set(week_to_prev.values()))
    effective_set = set(effective_weeks)
    prev_set = set(prev_weeks)
    combined_weeks = sorted(effective_set | prev_set)

    # Shop join + filters
    shop_join = and_(
        DimShop.name == FactPromoter.shop_name,
        DimShop.channel == FactPromoter.channel,
    )
    shop_conds = [
        FactPromoter.channel.in_(sel_ch),
        DimShop.region.in_(sel_rg),
        # combined_weeks = effective + prev (для WoW). Разделяем в цикле ниже.
        FactPromoter.week_key.in_(combined_weeks),
    ]
    if sel_cities:
        shop_conds.append(DimShop.city.in_(sel_cities))
    if sel_shops:
        shop_conds.append(DimShop.name.in_(sel_shops))
    if sel_types:
        shop_conds.append(DimShop.type.in_(sel_types))
    if sel_grades:
        shop_conds.append(DimShop.store_grade.in_(sel_grades))

    # Nova TC sales
    so_join_shop = and_(
        DimShop.name == FactSalesOut.shop_name,
        DimShop.channel == FactSalesOut.channel,
    )
    tc_filter = or_(
        DimDevice.product == DEFAULT_PRODUCT,
        and_(
            DimDevice.product.is_(None),
            or_(
                FactSalesOut.device_name.ilike("Телефон сотовый%"),
                FactSalesOut.device_name.ilike("Смартфон%"),
            ),
        ),
    )
    so_conds = [
        FactSalesOut.channel.in_(sel_ch),
        DimShop.region.in_(sel_rg),
        FactSalesOut.week_key.in_(combined_weeks),
        tc_filter,
    ]
    if sel_cities:
        so_conds.append(DimShop.city.in_(sel_cities))
    if sel_shops:
        so_conds.append(DimShop.name.in_(sel_shops))
    if sel_types:
        so_conds.append(DimShop.type.in_(sel_types))
    if sel_grades:
        so_conds.append(DimShop.store_grade.in_(sel_grades))

    # Nova TC sales per (shop, channel, week) — храним по неделям
    # чтобы фильтровать по «активным» (promoter > 0)
    nova_rows = db.execute(
        select(
            FactSalesOut.shop_name,
            FactSalesOut.channel,
            FactSalesOut.week_key,
            func.sum(FactSalesOut.qty).label("nova_qty"),
        )
        .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .join(DimShop, so_join_shop)
        .where(*so_conds)
        .group_by(
            FactSalesOut.shop_name, FactSalesOut.channel, FactSalesOut.week_key
        )
    ).all()
    nova_map: dict[tuple[str, str, int], float] = {
        (r.shop_name, r.channel, r.week_key): float(r.nova_qty or 0)
        for r in nova_rows
    }

    # Promoters per (shop, channel, week) + shop context
    prom_rows = db.execute(
        select(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.week_key,
            FactPromoter.promoter_count,
            FactPromoter.status,
            DimShop.city,
            DimShop.region,
        )
        .join(DimShop, shop_join)
        .where(*shop_conds)
    ).all()

    # Aggregate per (shop, channel) — учитываем ТОЛЬКО недели где promoter > 0
    per_shop: dict[tuple[str, str], dict] = {}
    # Per-week pivot accumulators (sales, promoter_weeks)
    shop_week: dict[tuple[str, str, int], dict] = {}
    city_week: dict[tuple[str, int], dict] = {}
    region_week: dict[tuple[str, int], dict] = {}
    week_total: dict[int, dict] = {}

    # WoW: те же агрегаты но для prev_weeks (только totals, без weekly pivot)
    prev_per_shop: dict[tuple[str, str], dict] = {}
    prev_city_agg: dict[str, dict] = {}
    prev_region_agg: dict[str, dict] = {}
    prev_total = {"sales": 0.0, "pw": 0}

    # Собираем «inactive» магазины — те у кого во всех выбранных неделях promoter=0.
    # Для каждого (shop, channel) трекаем: последний week_key и его статус.
    inactive_track: dict[tuple[str, str], dict] = {}

    for r in prom_rows:
        pc = int(r.promoter_count or 0)
        wk = r.week_key
        is_prev = wk in prev_set
        is_cur = wk in effective_set

        if pc <= 0:
            # inactive_track считаем только для current weeks
            if not is_cur:
                continue
            key = (r.shop_name, r.channel)
            slot = inactive_track.setdefault(
                key,
                {
                    "shop_name": r.shop_name,
                    "channel": r.channel,
                    "city": r.city,
                    "region": r.region,
                    "last_week": -1,
                    "status": "unknown",
                    "sales": 0.0,
                    "weeks_seen": 0,
                },
            )
            slot["weeks_seen"] += 1
            slot["sales"] += nova_map.get(
                (r.shop_name, r.channel, wk), 0.0
            )
            if wk > slot["last_week"]:
                slot["last_week"] = wk
                slot["status"] = r.status or "unknown"
            continue  # неделя без промоутера — в основной расчёт не идёт

        sales_w = nova_map.get((r.shop_name, r.channel, wk), 0.0)

        if is_prev:
            # Аккумулируем prev period — для WoW%
            key = (r.shop_name, r.channel)
            pp = prev_per_shop.setdefault(
                key, {"sales": 0.0, "promoter_weeks": 0}
            )
            pp["sales"] += sales_w
            pp["promoter_weeks"] += pc
            cc = prev_city_agg.setdefault(
                r.city or "—", {"sales": 0.0, "promoter_weeks": 0}
            )
            cc["sales"] += sales_w
            cc["promoter_weeks"] += pc
            rr = prev_region_agg.setdefault(
                r.region or "—", {"sales": 0.0, "promoter_weeks": 0}
            )
            rr["sales"] += sales_w
            rr["promoter_weeks"] += pc
            prev_total["sales"] += sales_w
            prev_total["pw"] += pc

        if not is_cur:
            continue  # дальше — только current weeks

        key = (r.shop_name, r.channel)
        slot = per_shop.setdefault(
            key,
            {
                "shop_name": r.shop_name,
                "channel": r.channel,
                "city": r.city,
                "region": r.region,
                "sales": 0.0,
                "promoter_weeks": 0,
                "active_weeks": 0,
            },
        )
        slot["sales"] += sales_w
        slot["promoter_weeks"] += pc
        slot["active_weeks"] += 1

        # Pivot accumulators
        sw = shop_week.setdefault(
            (r.shop_name, r.channel, wk), {"sales": 0.0, "pw": 0}
        )
        sw["sales"] += sales_w
        sw["pw"] += pc
        cw = city_week.setdefault((r.city or "—", wk), {"sales": 0.0, "pw": 0})
        cw["sales"] += sales_w
        cw["pw"] += pc
        rw = region_week.setdefault((r.region or "—", wk), {"sales": 0.0, "pw": 0})
        rw["sales"] += sales_w
        rw["pw"] += pc
        wt = week_total.setdefault(wk, {"sales": 0.0, "pw": 0})
        wt["sales"] += sales_w
        wt["pw"] += pc

    # Если магазин был активен хотя бы в одной неделе — убираем из inactive
    active_keys = {(v["shop_name"], v["channel"]) for v in per_shop.values()}
    inactive_shops = [
        {
            "shop_name": v["shop_name"],
            "city": v["city"],
            "region": v["region"],
            "channel": v["channel"],
            "status": v["status"],
            "last_week": v["last_week"],
            "last_week_label": _week_label(v["last_week"]) if v["last_week"] > 0 else None,
            "sales": round(v["sales"], 1),
            "weeks_inactive": v["weeks_seen"],
        }
        for key, v in inactive_track.items()
        if key not in active_keys
    ]
    # Сортируем по статусу (vacancy → sick_leave → vacation → closed → unknown),
    # внутри статуса — по продажам убывание (магазины которые продают без промика
    # видны первыми — это упущенная выгода)
    _status_order = {
        "vacancy": 0,
        "sick_leave": 1,
        "vacation": 2,
        "closed": 3,
        "absent": 4,
        "unknown": 5,
    }
    inactive_shops.sort(
        key=lambda r: (_status_order.get(r["status"], 9), -r["sales"])
    )

    # ── WoW helpers ────────────────────────────────────────────────
    def _wow_pct(cur: float | None, prev: float | None) -> float | None:
        """Returns percent change cur vs prev. None when prev отсутствует
        или = 0 (нельзя делить). Если prev>0 и cur=0 → -100.0."""
        if prev is None or prev <= 0:
            return None
        if cur is None:
            cur = 0.0
        return round((cur - prev) / prev * 100, 1)

    has_prev = bool(prev_weeks)

    # Build shop rows
    shops_table = []
    for v in per_shop.values():
        pw = v["promoter_weeks"]
        if pw <= 0:
            continue
        productivity = v["sales"] / pw
        avg_prom = pw / v["active_weeks"]
        key = (v["shop_name"], v["channel"])
        prev = prev_per_shop.get(key)
        prev_sales = prev["sales"] if prev else None
        prev_prod = (
            (prev["sales"] / prev["promoter_weeks"])
            if prev and prev["promoter_weeks"] > 0
            else None
        )
        shops_table.append(
            {
                "shop_name": v["shop_name"],
                "city": v["city"],
                "region": v["region"],
                "channel": v["channel"],
                "sales": round(v["sales"], 1),
                "promoter_weeks": pw,
                "avg_promoters": round(avg_prom, 2),
                "active_weeks": v["active_weeks"],
                "productivity": round(productivity, 1),
                "prev_sales": round(prev_sales, 1) if prev_sales is not None else None,
                "prev_productivity": (
                    round(prev_prod, 1) if prev_prod is not None else None
                ),
                "wow_sales_pct": _wow_pct(v["sales"], prev_sales) if has_prev else None,
                "wow_productivity_pct": (
                    _wow_pct(productivity, prev_prod) if has_prev else None
                ),
            }
        )
    shops_table.sort(key=lambda r: -(r["productivity"] or -1))

    # City aggregate — суммируем sales и promoter_weeks
    cities_agg: dict[str, dict] = {}
    for r in shops_table:
        c = r["city"] or "—"
        slot = cities_agg.setdefault(
            c, {"city": c, "sales": 0.0, "promoter_weeks": 0, "shops": 0}
        )
        slot["sales"] += r["sales"]
        slot["promoter_weeks"] += r["promoter_weeks"]
        slot["shops"] += 1
    cities_table = []
    for v in cities_agg.values():
        pw = v["promoter_weeks"]
        prod = (v["sales"] / pw) if pw > 0 else None
        prev = prev_city_agg.get(v["city"])
        prev_sales = prev["sales"] if prev else None
        prev_prod = (
            (prev["sales"] / prev["promoter_weeks"])
            if prev and prev["promoter_weeks"] > 0
            else None
        )
        cities_table.append(
            {
                "city": v["city"],
                "sales": round(v["sales"], 1),
                "promoter_weeks": pw,
                "shops": v["shops"],
                "productivity": round(prod, 1) if prod is not None else None,
                "prev_sales": round(prev_sales, 1) if prev_sales is not None else None,
                "prev_productivity": (
                    round(prev_prod, 1) if prev_prod is not None else None
                ),
                "wow_sales_pct": _wow_pct(v["sales"], prev_sales) if has_prev else None,
                "wow_productivity_pct": (
                    _wow_pct(prod, prev_prod) if has_prev else None
                ),
            }
        )
    cities_table.sort(key=lambda r: -(r["productivity"] or -1))

    # Region aggregate
    regions_agg: dict[str, dict] = {}
    for r in shops_table:
        rg = r["region"] or "—"
        slot = regions_agg.setdefault(
            rg, {"region": rg, "sales": 0.0, "promoter_weeks": 0, "shops": 0}
        )
        slot["sales"] += r["sales"]
        slot["promoter_weeks"] += r["promoter_weeks"]
        slot["shops"] += 1
    regions_table = []
    for v in regions_agg.values():
        pw = v["promoter_weeks"]
        prod = (v["sales"] / pw) if pw > 0 else None
        prev = prev_region_agg.get(v["region"])
        prev_sales = prev["sales"] if prev else None
        prev_prod = (
            (prev["sales"] / prev["promoter_weeks"])
            if prev and prev["promoter_weeks"] > 0
            else None
        )
        regions_table.append(
            {
                "region": v["region"],
                "sales": round(v["sales"], 1),
                "promoter_weeks": pw,
                "shops": v["shops"],
                "productivity": round(prod, 1) if prod is not None else None,
                "prev_sales": round(prev_sales, 1) if prev_sales is not None else None,
                "prev_productivity": (
                    round(prev_prod, 1) if prev_prod is not None else None
                ),
                "wow_sales_pct": _wow_pct(v["sales"], prev_sales) if has_prev else None,
                "wow_productivity_pct": (
                    _wow_pct(prod, prev_prod) if has_prev else None
                ),
            }
        )
    regions_table.sort(key=lambda r: -(r["productivity"] or -1))

    # KPIs (totals)
    total_sales = sum(r["sales"] for r in shops_table)
    total_pw = sum(r["promoter_weeks"] for r in shops_table)
    total_prod = (total_sales / total_pw) if total_pw > 0 else None

    # KPIs WoW: prev grand total
    prev_grand_sales = prev_total["sales"]
    prev_grand_pw = prev_total["pw"]
    prev_grand_prod = (
        (prev_grand_sales / prev_grand_pw) if prev_grand_pw > 0 else None
    )
    kpi_wow_sales_pct = (
        _wow_pct(total_sales, prev_grand_sales) if has_prev else None
    )
    kpi_wow_prod_pct = (
        _wow_pct(total_prod, prev_grand_prod) if has_prev else None
    )

    # ── Pivot: productivity по неделям ──────────────────────────────────
    def _prod(sales: float, pw: int) -> float | None:
        return round(sales / pw, 1) if pw > 0 else None

    week_objs = [{"week_key": w, "label": str(w % 100)} for w in effective_weeks]
    shops_pivot = [
        {
            "key": f"{row['shop_name']} · {row['channel']}",
            "values": [
                _prod(
                    shop_week.get((row["shop_name"], row["channel"], w), {}).get("sales", 0.0),
                    shop_week.get((row["shop_name"], row["channel"], w), {}).get("pw", 0),
                )
                for w in effective_weeks
            ],
            "total": row["productivity"],
        }
        for row in shops_table
    ]
    cities_pivot = [
        {
            "key": row["city"],
            "values": [
                _prod(
                    city_week.get((row["city"], w), {}).get("sales", 0.0),
                    city_week.get((row["city"], w), {}).get("pw", 0),
                )
                for w in effective_weeks
            ],
            "total": row["productivity"],
        }
        for row in cities_table
    ]
    regions_pivot = [
        {
            "key": row["region"],
            "values": [
                _prod(
                    region_week.get((row["region"], w), {}).get("sales", 0.0),
                    region_week.get((row["region"], w), {}).get("pw", 0),
                )
                for w in effective_weeks
            ],
            "total": row["productivity"],
        }
        for row in regions_table
    ]
    totals_by_week = [
        _prod(
            week_total.get(w, {}).get("sales", 0.0),
            week_total.get(w, {}).get("pw", 0),
        )
        for w in effective_weeks
    ]

    return {
        "filters": {
            "selected_channels": sel_ch,
            "selected_regions": sel_rg,
            "prom_channels": prom_channels,
            "allowed_channels": prom_channels,
            "allowed_regions": allowed_rg,
            "effective_weeks": effective_weeks,
            "effective_week_labels": [_week_label(w) for w in effective_weeks],
            "available_weeks": [
                {"week_key": int(w), "label": _week_label(int(w))}
                for w in all_available_weeks
            ],
            "years": _parse_ints(years),
            "months": _parse_ints(months),
            "quarters": _parse_quarters(quarters),
        },
        "kpis": {
            "sales": round(total_sales, 1),
            "promoter_weeks": total_pw,
            "productivity": round(total_prod, 1) if total_prod is not None else None,
            "shops_count": len(shops_table),
            "prev_sales": (
                round(prev_grand_sales, 1) if has_prev else None
            ),
            "prev_productivity": (
                round(prev_grand_prod, 1)
                if has_prev and prev_grand_prod is not None
                else None
            ),
            "wow_sales_pct": kpi_wow_sales_pct,
            "wow_productivity_pct": kpi_wow_prod_pct,
            "prev_week_labels": (
                [_week_label(w) for w in prev_weeks] if has_prev else []
            ),
        },
        "shops": shops_table,
        "inactive_shops": inactive_shops,
        "inactive_summary": {
            s: sum(1 for r in inactive_shops if r["status"] == s)
            for s in ["vacancy", "sick_leave", "vacation", "closed", "absent", "unknown"]
        },
        "cities": cities_table,
        "regions": regions_table,
        "by_week": {
            "weeks": week_objs,
            "shops": shops_pivot,
            "cities": cities_pivot,
            "regions": regions_pivot,
            "totals": totals_by_week,
            "grand_total": round(total_prod, 1) if total_prod is not None else None,
        },
    }


def _empty() -> dict:
    return {
        "filters": {
            "selected_channels": [],
            "selected_regions": [],
            "prom_channels": [],
            "allowed_channels": [],
            "allowed_regions": [],
            "effective_weeks": [],
            "effective_week_labels": [],
            "available_weeks": [],
        },
        "kpis": {"sales": 0, "promoter_weeks": 0, "productivity": None, "shops_count": 0},
        "shops": [],
        "inactive_shops": [],
        "inactive_summary": {
            "vacancy": 0, "sick_leave": 0, "vacation": 0, "closed": 0, "absent": 0, "unknown": 0
        },
        "cities": [],
        "regions": [],
        "by_week": {
            "weeks": [],
            "shops": [],
            "cities": [],
            "regions": [],
            "totals": [],
            "grand_total": None,
        },
    }
