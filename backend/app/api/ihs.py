"""IHS Page endpoint.

In-Hands Share: доля продаж Nova в общих продажах смартфонов магазина.
- fact_ihs хранит share_pct (приходит от поставщика + ручной IHS_other.xlsx для SU/EV)
- Nova SO для product=TC берём из fact_sales_out
- Store SO (общие продажи магазина) = Nova SO / IHS share
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, distinct, func, or_, select
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.db.models import (
    DimDate,
    DimDevice,
    DimShop,
    FactIHS,
    FactPromoter,
    FactSalesOut,
    FactStoreSoManual,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/ihs", tags=["ihs"])

DEFAULT_PRODUCT = "TC"  # IHS считается только по смартфонам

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
    """Если у юзера есть city-scope — пересекаем с UI-выбором.
    Пустой user_cities = нет ограничения."""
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
    out = []
    for s in raw.split(","):
        s = s.strip()
        if s.isdigit():
            out.append(int(s))
    return out


# ---------------------------------------------------------------------------
# Filters endpoint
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

    # Каналы с IHS (только MM, TD, SU, EV — где есть fact_ihs)
    channels_with_ihs = db.execute(
        select(distinct(FactIHS.channel))
    ).scalars().all()
    ihs_channels = [c for c in allowed_ch if c in channels_with_ihs]

    def base_join(q, exclude_field: str | None = None):
        q = q.select_from(FactIHS).join(
            DimShop,
            and_(
                DimShop.name == FactIHS.shop_name,
                DimShop.channel == FactIHS.channel,
            ),
        )
        q = q.where(FactIHS.channel.in_(sel_ch or ihs_channels))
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
            q = q.join(DimDate, DimDate.week_key == FactIHS.week_key)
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
        q = base_join(select(distinct(col)), exclude_field=exclude).where(col.is_not(None)).order_by(col)
        return db.execute(q).scalars().all()

    cities_list = distinct_options(DimShop.city, exclude="cities")
    shops_list = distinct_options(DimShop.name, exclude="shops")
    types_list = distinct_options(DimShop.type, exclude="shop_types")
    grades_list = distinct_options(DimShop.store_grade, exclude="store_grades")

    # Доступные недели (где есть IHS данные)
    weeks_q = (
        select(distinct(DimDate.week_key), DimDate.year, DimDate.week_number)
        .join(FactIHS, FactIHS.week_key == DimDate.week_key)
        .where(FactIHS.channel.in_(sel_ch or ihs_channels))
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
        .join(FactIHS, FactIHS.week_key == DimDate.week_key)
        .order_by(DimDate.year.desc())
    ).scalars().all()

    return {
        "channels": ihs_channels,  # только каналы с IHS данными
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
# IHS page endpoint
# ---------------------------------------------------------------------------


@router.get("/page")
def ihs_page(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shops: list[str] | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    weeks: str | None = Query(None, description="csv week_keys"),
    years: str | None = Query(None, description="CSV годов"),
    months: str | None = Query(None, description="CSV месяцев"),
    quarters: str | None = Query(None, description="CSV кварталов, мультивыбор"),
    promoter_filter: str | None = Query(
        None,
        description="'with' = с промиком, 'without' = без, или конкретный "
        "статус: 'vacancy' / 'sick_leave' / 'vacation' / 'closed'. None = все",
        pattern="^(with|without|vacancy|sick_leave|vacation|closed)$",
    ),
) -> dict:
    allowed_ch, allowed_rg, user_cities = _user_scope(user)
    if not allowed_ch or not allowed_rg:
        return _empty()

    # Только каналы с IHS данными
    ihs_channels_db = db.execute(select(distinct(FactIHS.channel))).scalars().all()
    ihs_channels = [c for c in allowed_ch if c in ihs_channels_db]
    sel_ch = _split_filter(channels, ihs_channels) if channels else ihs_channels
    sel_rg = _split_filter(regions, allowed_rg)
    if not sel_ch or not sel_rg:
        return _empty()

    sel_cities = _apply_user_city_scope(_csv(cities), user_cities)
    sel_shops = _shops_list(shops)
    sel_types = _csv(shop_types)
    sel_grades = _csv(store_grades)
    if user_cities and not sel_cities:
        # У юзера есть city-restriction, но после применения ничего не осталось
        return _empty()

    # Resolve effective weeks
    weeks_q = (
        select(distinct(DimDate.week_key))
        .join(FactIHS, FactIHS.week_key == DimDate.week_key)
        .where(FactIHS.channel.in_(sel_ch))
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
    if requested_weeks:
        effective_weeks = [w for w in requested_weeks if w in all_available_weeks]
    else:
        # Default: последняя неделя с данными в текущем месяце или просто последняя
        effective_weeks = [all_available_weeks[0]]
    if not effective_weeks:
        effective_weeks = [all_available_weeks[0]]
    # Сортируем по возрастанию: на чарте/pivot колонки идут слева направо
    # от ранней недели к поздней.
    effective_weeks = sorted(effective_weeks)

    # Магазины с промоутером и магазины с конкретным статусом (vacancy/sick_leave/...)
    promoter_shops: set[tuple[str, str]] = set()
    status_shops: set[tuple[str, str]] = set()
    if promoter_filter is not None:
        active_q = db.execute(
            select(FactPromoter.shop_name, FactPromoter.channel)
            .where(
                FactPromoter.channel.in_(sel_ch),
                FactPromoter.week_key.in_(effective_weeks),
                FactPromoter.promoter_count > 0,
            )
            .distinct()
        ).all()
        promoter_shops = {(r[0], r[1]) for r in active_q}
        # Магазины со статусом vacancy/sick_leave/vacation/closed в выбранных неделях
        if promoter_filter in {"vacancy", "sick_leave", "vacation", "closed"}:
            status_q = db.execute(
                select(FactPromoter.shop_name, FactPromoter.channel)
                .where(
                    FactPromoter.channel.in_(sel_ch),
                    FactPromoter.week_key.in_(effective_weeks),
                    FactPromoter.status == promoter_filter,
                )
                .distinct()
            ).all()
            status_shops = {(r[0], r[1]) for r in status_q}

    def _passes_promoter(shop_name: str, channel: str) -> bool:
        if promoter_filter is None:
            return True
        key = (shop_name, channel)
        if promoter_filter == "with":
            return key in promoter_shops
        if promoter_filter == "without":
            return key not in promoter_shops
        # конкретный статус: магазин должен быть в status_shops И не быть active
        # в выбранных неделях (иначе он "активный", а не на вакансии)
        return key in status_shops and key not in promoter_shops

    # Shop join + filter conditions
    shop_join = and_(
        DimShop.name == FactIHS.shop_name,
        DimShop.channel == FactIHS.channel,
    )
    shop_conds = [
        FactIHS.channel.in_(sel_ch),
        DimShop.region.in_(sel_rg),
        FactIHS.week_key.in_(effective_weeks),
    ]
    if sel_cities:
        shop_conds.append(DimShop.city.in_(sel_cities))
    if sel_shops:
        shop_conds.append(DimShop.name.in_(sel_shops))
    if sel_types:
        shop_conds.append(DimShop.type.in_(sel_types))
    if sel_grades:
        shop_conds.append(DimShop.store_grade.in_(sel_grades))

    # Nova TC sales — за выбранные недели.
    # TC = (Product='TC' в device_map) ИЛИ (device НЕ в device_map AND имя начинается
    # на 'Телефон сотовый' или 'Смартфон'). Иначе исключаем чехлы/наушники/PC.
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
        FactSalesOut.week_key.in_(effective_weeks),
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

    # Nova SO per (shop, channel, week_key) — LEFT JOIN devices чтобы пропустить
    # неизвестные модели с phone-prefix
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
        .group_by(FactSalesOut.shop_name, FactSalesOut.channel, FactSalesOut.week_key)
    ).all()
    nova_map: dict[tuple[str, str, int], float] = {
        (r.shop_name, r.channel, r.week_key): float(r.nova_qty or 0) for r in nova_rows
    }

    # IHS share per (shop, channel, week_key) + dim_shops context
    ihs_rows = db.execute(
        select(
            FactIHS.shop_name,
            FactIHS.channel,
            FactIHS.week_key,
            FactIHS.share_pct,
            DimShop.city,
            DimShop.region,
        )
        .join(DimShop, shop_join)
        .where(*shop_conds, FactIHS.share_pct.is_not(None), FactIHS.share_pct != 0)
    ).all()

    # Manual Store SO для (shop, channel, week) без Nova продаж — fallback
    manual_join_shop = and_(
        DimShop.name == FactStoreSoManual.shop_name,
        DimShop.channel == FactStoreSoManual.channel,
    )
    manual_conds = [
        FactStoreSoManual.channel.in_(sel_ch),
        DimShop.region.in_(sel_rg),
        FactStoreSoManual.week_key.in_(effective_weeks),
        FactStoreSoManual.store_so.is_not(None),
        FactStoreSoManual.store_so > 0,
    ]
    if sel_cities:
        manual_conds.append(DimShop.city.in_(sel_cities))
    if sel_shops:
        manual_conds.append(DimShop.name.in_(sel_shops))
    if sel_types:
        manual_conds.append(DimShop.type.in_(sel_types))
    if sel_grades:
        manual_conds.append(DimShop.store_grade.in_(sel_grades))
    manual_rows = db.execute(
        select(
            FactStoreSoManual.shop_name,
            FactStoreSoManual.channel,
            FactStoreSoManual.week_key,
            FactStoreSoManual.store_so,
            DimShop.city,
            DimShop.region,
        )
        .join(DimShop, manual_join_shop)
        .where(*manual_conds)
    ).all()
    manual_map: dict[tuple[str, str, int], float] = {
        (r.shop_name, r.channel, r.week_key): float(r.store_so or 0)
        for r in manual_rows
    }
    ihs_share_keys: set[tuple[str, str, int]] = {
        (r.shop_name, r.channel, r.week_key) for r in ihs_rows
    }

    # Aggregate per (shop, channel) across weeks
    per_shop: dict[tuple[str, str], dict] = {}
    # Per-week pivot accumulators
    shop_week: dict[tuple[str, str, int], dict] = {}
    city_week: dict[tuple[str, int], dict] = {}
    region_week: dict[tuple[str, int], dict] = {}
    week_total: dict[int, dict] = {}

    def _slot(shop_name: str, channel: str, city, region) -> dict:
        return per_shop.setdefault(
            (shop_name, channel),
            {
                "shop_name": shop_name,
                "channel": channel,
                "city": city,
                "region": region,
                "nova_so": 0.0,
                "store_so": 0.0,
            },
        )

    def _accum_pivot(
        shop_name: str,
        channel: str,
        city,
        region,
        week_key: int,
        nova: float,
        store: float,
    ) -> None:
        sw = shop_week.setdefault(
            (shop_name, channel, week_key), {"nova": 0.0, "store": 0.0}
        )
        sw["nova"] += nova
        sw["store"] += store
        cw = city_week.setdefault((city or "—", week_key), {"nova": 0.0, "store": 0.0})
        cw["nova"] += nova
        cw["store"] += store
        rw = region_week.setdefault((region or "—", week_key), {"nova": 0.0, "store": 0.0})
        rw["nova"] += nova
        rw["store"] += store
        wt = week_total.setdefault(week_key, {"nova": 0.0, "store": 0.0})
        wt["nova"] += nova
        wt["store"] += store

    # 1) Сначала calculated: IHS share → nova_qty / share
    for r in ihs_rows:
        if not _passes_promoter(r.shop_name, r.channel):
            continue
        slot = _slot(r.shop_name, r.channel, r.city, r.region)
        nova_qty = nova_map.get((r.shop_name, r.channel, r.week_key), 0.0)
        share = float(r.share_pct or 0)
        store_add = (nova_qty / share) if share != 0 else 0.0
        slot["nova_so"] += nova_qty
        slot["store_so"] += store_add
        _accum_pivot(
            r.shop_name, r.channel, r.city, r.region, r.week_key, nova_qty, store_add
        )

    # 2) Затем manual fallback: только для (shop, channel, week) где НЕТ IHS share
    for r in manual_rows:
        if not _passes_promoter(r.shop_name, r.channel):
            continue
        key3 = (r.shop_name, r.channel, r.week_key)
        if key3 in ihs_share_keys:
            continue  # calculated wins
        slot = _slot(r.shop_name, r.channel, r.city, r.region)
        h = nova_map.get(key3, 0.0)
        s = manual_map[key3]
        slot["nova_so"] += h
        slot["store_so"] += s
        _accum_pivot(r.shop_name, r.channel, r.city, r.region, r.week_key, h, s)

    shops_table = []
    for v in per_shop.values():
        nova = v["nova_so"]
        store = v["store_so"]
        # Возвраты/refunds могут дать nova<0 (и, соответственно, store<0).
        # IHS считается математически (nova/store), магазин остаётся в таблице.
        ihs = (nova / store) if store != 0 else None
        shops_table.append(
            {
                "shop_name": v["shop_name"],
                "city": v["city"],
                "region": v["region"],
                "channel": v["channel"],
                "nova_so": int(nova),
                "store_so": round(store, 1) if store else 0.0,
                "ihs_pct": round(ihs * 100, 2) if ihs is not None else None,
            }
        )
    shops_table.sort(key=lambda r: -(r["ihs_pct"] or -1))

    # City aggregate
    cities_agg: dict[str, dict] = {}
    for r in shops_table:
        c = r["city"] or "—"
        slot = cities_agg.setdefault(c, {"city": c, "nova_so": 0, "store_so": 0})
        slot["nova_so"] += r["nova_so"]
        slot["store_so"] += r["store_so"]
    cities_table = []
    for v in cities_agg.values():
        ihs = (v["nova_so"] / v["store_so"]) if v["store_so"] != 0 else None
        cities_table.append(
            {
                "city": v["city"],
                "nova_so": v["nova_so"],
                "store_so": round(v["store_so"], 1),
                "ihs_pct": round(ihs * 100, 2) if ihs is not None else None,
            }
        )
    cities_table.sort(key=lambda r: -(r["ihs_pct"] or -1))

    # Region aggregate
    regions_agg: dict[str, dict] = {}
    for r in shops_table:
        rg = r["region"] or "—"
        slot = regions_agg.setdefault(rg, {"region": rg, "nova_so": 0, "store_so": 0})
        slot["nova_so"] += r["nova_so"]
        slot["store_so"] += r["store_so"]
    regions_table = []
    for v in regions_agg.values():
        ihs = (v["nova_so"] / v["store_so"]) if v["store_so"] != 0 else None
        regions_table.append(
            {
                "region": v["region"],
                "nova_so": v["nova_so"],
                "store_so": round(v["store_so"], 1),
                "ihs_pct": round(ihs * 100, 2) if ihs is not None else None,
            }
        )
    regions_table.sort(key=lambda r: -(r["ihs_pct"] or -1))

    # KPIs (totals)
    total_nova = sum(r["nova_so"] for r in shops_table)
    total_store = sum(r["store_so"] for r in shops_table)
    total_ihs = (total_nova / total_store * 100) if total_store != 0 else None

    # ── Pivot: IHS% по неделям ────────────────────────────────────────────
    def _pct(nova: float, store: float) -> float | None:
        return round(nova / store * 100, 2) if store != 0 else None

    week_objs = [
        {"week_key": w, "label": str(w % 100)} for w in effective_weeks
    ]
    shops_pivot = [
        {
            "key": f"{row['shop_name']} · {row['channel']}",
            "values": [
                _pct(
                    shop_week.get((row["shop_name"], row["channel"], w), {}).get("nova", 0.0),
                    shop_week.get((row["shop_name"], row["channel"], w), {}).get("store", 0.0),
                )
                for w in effective_weeks
            ],
            "total": row["ihs_pct"],
        }
        for row in shops_table
    ]
    cities_pivot = [
        {
            "key": row["city"],
            "values": [
                _pct(
                    city_week.get((row["city"], w), {}).get("nova", 0.0),
                    city_week.get((row["city"], w), {}).get("store", 0.0),
                )
                for w in effective_weeks
            ],
            "total": row["ihs_pct"],
        }
        for row in cities_table
    ]
    regions_pivot = [
        {
            "key": row["region"],
            "values": [
                _pct(
                    region_week.get((row["region"], w), {}).get("nova", 0.0),
                    region_week.get((row["region"], w), {}).get("store", 0.0),
                )
                for w in effective_weeks
            ],
            "total": row["ihs_pct"],
        }
        for row in regions_table
    ]
    totals_by_week = [
        _pct(
            week_total.get(w, {}).get("nova", 0.0),
            week_total.get(w, {}).get("store", 0.0),
        )
        for w in effective_weeks
    ]
    # Полный недельный тренд для line chart (SO + CAPA + IHS%)
    weekly_trend = [
        {
            "week_key": w,
            "label": str(w % 100),
            "nova_so": int(week_total.get(w, {}).get("nova", 0.0)),
            "store_so": round(week_total.get(w, {}).get("store", 0.0), 1),
            "ihs_pct": _pct(
                week_total.get(w, {}).get("nova", 0.0),
                week_total.get(w, {}).get("store", 0.0),
            ),
        }
        for w in effective_weeks
    ]

    return {
        "filters": {
            "selected_channels": sel_ch,
            "selected_regions": sel_rg,
            "ihs_channels": ihs_channels,
            "allowed_channels": ihs_channels,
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
            "nova_so": total_nova,
            "store_so": round(total_store, 1),
            "ihs_pct": round(total_ihs, 2) if total_ihs is not None else None,
            "shops_count": len(shops_table),
        },
        "shops": shops_table,
        "cities": cities_table,
        "regions": regions_table,
        "by_week": {
            "weeks": week_objs,
            "shops": shops_pivot,
            "cities": cities_pivot,
            "regions": regions_pivot,
            "totals": totals_by_week,
            "grand_total": round(total_ihs, 2) if total_ihs is not None else None,
            "trend": weekly_trend,
        },
    }


def _empty() -> dict:
    return {
        "filters": {
            "selected_channels": [],
            "selected_regions": [],
            "ihs_channels": [],
            "allowed_channels": [],
            "allowed_regions": [],
            "effective_weeks": [],
            "effective_week_labels": [],
            "available_weeks": [],
        },
        "kpis": {"nova_so": 0, "store_so": 0, "ihs_pct": None, "shops_count": 0},
        "shops": [],
        "cities": [],
        "regions": [],
        "by_week": {
            "weeks": [],
            "shops": [],
            "cities": [],
            "regions": [],
            "totals": [],
            "grand_total": None,
            "trend": [],
        },
    }
