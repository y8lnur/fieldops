"""PSI Page endpoint — повторяет regions.pbix первую страницу."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, distinct, false, func, or_, select, true, tuple_
from sqlalchemy.orm import Session
from sqlalchemy.sql import ColumnElement

from app.auth.deps import get_current_user
from app.db.models import (
    DimDate,
    DimDevice,
    DimShop,
    FactIHS,
    FactPromoter,
    FactSalesOut,
    FactStock,
    User,
)
from app.db.session import get_db

PROMOTER_OPTS = ("with", "without", "vacancy", "sick_leave", "vacation", "closed")
# CSV из опций (мультивыбор на странице)
PROMOTER_PATTERN = r"^(with|without|vacancy|sick_leave|vacation|closed)(,(with|without|vacancy|sick_leave|vacation|closed))*$"


router = APIRouter(prefix="/api/regions", tags=["regions"])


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
    """Парсинг shops из повторяющегося query-параметра (?shops=A&shops=B).

    НЕ режем по запятой — имена магазинов (особенно MM) содержат запятые.
    Бэк-совместимость: если кто-то прислал один элемент с запятыми, который
    точно НЕ настоящее имя магазина, всё равно не трогаем — лучше показать
    пусто, чем разрезать валидное имя.
    """
    if not raw:
        return []
    return [s.strip() for s in raw if s and s.strip()]


# ---------------------------------------------------------------------------
# Selection container
# ---------------------------------------------------------------------------


class Sel:
    """Активные значения фильтров. Пустой список = «без ограничения»."""

    def __init__(
        self,
        channels: list[str],
        regions: list[str],
        cities: list[str],
        shop_types: list[str],
        store_grades: list[str],
        devices: list[str],
        products: list[str],
        series: list[str],
        price_bands: list[str],
        shops: list[str],
        years: list[int] | None = None,
        months: list[int] | None = None,
        quarters: list[int] | None = None,
        promoter_filter: list[str] | None = None,
        promoter_shops: set[tuple[str, str]] | None = None,
        status_shops: dict[str, set[tuple[str, str]]] | None = None,
    ) -> None:
        self.channels = channels
        self.regions = regions
        self.cities = cities
        self.shop_types = shop_types
        self.store_grades = store_grades
        self.devices = devices
        self.products = products
        self.series = series
        self.price_bands = price_bands
        self.shops = shops
        self.years = years or []
        self.months = months or []
        self.quarters = quarters or []
        # Промоутер-фильтр: 'with'/'without'/<status>. promoter_shops — магазины
        # с активным промиком, status_shops — магазины с конкретным статусом
        # в выбранных неделях. Применяется в _conds_shop через tuple_ (shop,channel).
        self.promoter_filter = promoter_filter
        self.promoter_shops = promoter_shops
        self.status_shops = status_shops

    def device_filters_active(self) -> bool:
        return any(
            (self.devices, self.products, self.series, self.price_bands)
        )

    def date_filter_active(self) -> bool:
        return (
            bool(self.years)
            or bool(self.months)
            or bool(self.quarters)
        )

    def copy_without(self, *fields: str) -> "Sel":
        kw = self.__dict__.copy()
        for f in fields:
            if f in kw:
                kw[f] = [] if isinstance(kw[f], list) else None
        return Sel(**kw)


def _conds_shop(s: Sel, fact_table) -> list[ColumnElement]:
    c: list[ColumnElement] = [
        fact_table.channel.in_(s.channels),
        DimShop.region.in_(s.regions),
    ]
    if s.cities:
        c.append(DimShop.city.in_(s.cities))
    if s.shop_types:
        c.append(DimShop.type.in_(s.shop_types))
    if s.store_grades:
        c.append(DimShop.store_grade.in_(s.store_grades))
    if s.shops:
        c.append(DimShop.name.in_(s.shops))
    if s.promoter_filter:
        # мультивыбор: магазин подходит, если подходит под любую из опций
        keys = s.promoter_shops or set()
        pair = tuple_(fact_table.shop_name, fact_table.channel)
        alts: list[ColumnElement] = []
        for opt in s.promoter_filter:
            if opt == "with":
                alts.append(pair.in_(list(keys)) if keys else false())
            elif opt == "without":
                alts.append(pair.notin_(list(keys)) if keys else true())
            else:  # конкретный статус: в status_shops И НЕ активный промик
                eff = (s.status_shops or {}).get(opt, set()) - keys
                alts.append(pair.in_(list(eff)) if eff else false())
        c.append(or_(*alts))
    return c


def _conds_device(s: Sel) -> list[ColumnElement]:
    c: list[ColumnElement] = []
    if s.devices:
        c.append(DimDevice.short.in_(s.devices))
    if s.products:
        c.append(DimDevice.product.in_(s.products))
    if s.series:
        c.append(DimDevice.series.in_(s.series))
    if s.price_bands:
        c.append(DimDevice.price_band.in_(s.price_bands))
    return c


# Квартал → его месяцы (фильтр по кварталу на Regions/IHS/Productivity).
_QUARTER_MONTHS: dict[int, list[int]] = {
    1: [1, 2, 3], 2: [4, 5, 6], 3: [7, 8, 9], 4: [10, 11, 12],
}


def _quarter_months(quarters: list[int]) -> list[int]:
    """Объединение месяцев выбранных кварталов (мультивыбор)."""
    out: list[int] = []
    for q in quarters:
        out += _QUARTER_MONTHS.get(q, [])
    return out


def _parse_ints(raw: str | None) -> list[int]:
    if not raw:
        return []
    out: list[int] = []
    for p in str(raw).split(","):
        p = p.strip()
        if p.lstrip("-").isdigit():
            out.append(int(p))
    return out


def _parse_quarters(raw: str | None) -> list[int]:
    """CSV '2,3' → [2,3] (валидные 1..4)."""
    if not raw:
        return []
    out: list[int] = []
    for p in raw.split(","):
        p = p.strip()
        if p.isdigit() and 1 <= int(p) <= 4:
            out.append(int(p))
    return out


def _conds_date(s: Sel) -> list[ColumnElement]:
    c: list[ColumnElement] = []
    if s.years:
        c.append(DimDate.year.in_(s.years))
    if s.quarters:
        c.append(DimDate.month_number.in_(_quarter_months(s.quarters)))
    if s.months:
        c.append(DimDate.month_number.in_(s.months))
    return c


# ---------------------------------------------------------------------------
# Filters endpoint (with cascading via self-exclusion)
# ---------------------------------------------------------------------------


@router.get("/filters")
def filters(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    devices: str | None = Query(None),
    products: str | None = Query(None),
    series: str | None = Query(None),
    price_bands: str | None = Query(None),
    # shops — повторяющийся параметр (?shops=A&shops=B), НЕ csv: имена
    # магазинов содержат запятые (особенно MM), поэтому split по запятой
    # ломал бы фильтр.
    shops: list[str] | None = Query(None),
    years: str | None = Query(None, description="CSV годов"),
    months: str | None = Query(None, description="CSV месяцев"),
    quarters: str | None = Query(None, description="CSV кварталов, мультивыбор"),
) -> dict:
    allowed_ch, allowed_rg, user_cities = _user_scope(user)

    sel = Sel(
        channels=_split_filter(channels, allowed_ch),
        regions=_split_filter(regions, allowed_rg),
        cities=_apply_user_city_scope(_csv(cities), user_cities),
        shop_types=_csv(shop_types),
        store_grades=_csv(store_grades),
        devices=_csv(devices),
        products=_csv(products),
        series=_csv(series),
        price_bands=_csv(price_bands),
        shops=_shops_list(shops),
        years=_parse_ints(years),
        months=_parse_ints(months),
        quarters=_parse_quarters(quarters),
    )

    if not sel.channels or not sel.regions:
        return {
            "channels": allowed_ch,
            "regions": allowed_rg,
            "cities": [], "shop_types": [], "store_grades": [],
            "products": [], "series": [], "price_bands": [],
            "devices": [], "shops": [], "years": [],
            "months": _MONTHS,
        }

    def distinct_for(target_field: str, column, source: str = "shops"):
        """SELECT DISTINCT column FROM filtered facts where filter excludes target_field."""
        s2 = sel.copy_without(target_field)

        if source == "shops":
            q = (
                select(distinct(column))
                .select_from(FactSalesOut)
                .join(
                    DimShop,
                    and_(
                        DimShop.name == FactSalesOut.shop_name,
                        DimShop.channel == FactSalesOut.channel,
                    ),
                )
            )
            if s2.device_filters_active():
                q = q.join(DimDevice, DimDevice.model == FactSalesOut.device_name)
            for c in _conds_shop(s2, FactSalesOut) + _conds_device(s2):
                q = q.where(c)
            if s2.date_filter_active():
                q = q.join(DimDate, DimDate.week_key == FactSalesOut.week_key)
                for c in _conds_date(s2):
                    q = q.where(c)
        else:  # source == "devices"
            q = (
                select(distinct(column))
                .select_from(FactSalesOut)
                .join(DimDevice, DimDevice.model == FactSalesOut.device_name)
                .join(
                    DimShop,
                    and_(
                        DimShop.name == FactSalesOut.shop_name,
                        DimShop.channel == FactSalesOut.channel,
                    ),
                )
            )
            for c in _conds_shop(s2, FactSalesOut) + _conds_device(s2):
                q = q.where(c)
            if s2.date_filter_active():
                q = q.join(DimDate, DimDate.week_key == FactSalesOut.week_key)
                for c in _conds_date(s2):
                    q = q.where(c)
        q = q.where(column.is_not(None)).order_by(column)
        return db.execute(q).scalars().all()

    cities_list = distinct_for("cities", DimShop.city)
    types_list = distinct_for("shop_types", DimShop.type)
    grades_list = distinct_for("store_grades", DimShop.store_grade)
    shops_list = distinct_for("shops", DimShop.name)
    products_list = distinct_for("products", DimDevice.product, source="devices")
    series_list = distinct_for("series", DimDevice.series, source="devices")
    prices_list = distinct_for("price_bands", DimDevice.price_band, source="devices")

    # Devices: union of shorts present in sales OR in stock — иначе только что
    # завезённая модель (есть в стоке, продаж ещё нет) не попадёт в фильтр.
    def devices_from(fact_table) -> set[str]:
        s2 = sel.copy_without("devices")
        q = (
            select(distinct(DimDevice.short))
            .select_from(fact_table)
            .join(DimDevice, DimDevice.model == fact_table.device_name)
            .join(
                DimShop,
                and_(
                    DimShop.name == fact_table.shop_name,
                    DimShop.channel == fact_table.channel,
                ),
            )
        )
        for c in _conds_shop(s2, fact_table) + _conds_device(s2):
            q = q.where(c)
        if s2.date_filter_active():
            q = q.join(DimDate, DimDate.week_key == fact_table.week_key)
            for c in _conds_date(s2):
                q = q.where(c)
        q = q.where(DimDevice.short.is_not(None))
        return set(db.execute(q).scalars().all())

    devices_list = sorted(devices_from(FactSalesOut) | devices_from(FactStock))

    # Каналы и регионы — всегда полный user-scope (иначе нельзя их выбрать заново)
    # Аналогично years — независимо от фильтров.
    years_list = db.execute(
        select(distinct(DimDate.year))
        .where(DimDate.week_key.in_(select(FactSalesOut.week_key).distinct()))
        .order_by(DimDate.year.desc())
    ).scalars().all()

    return {
        "channels": allowed_ch,
        "regions": allowed_rg,
        "cities": list(cities_list),
        "shop_types": list(types_list),
        "store_grades": list(grades_list),
        "products": list(products_list),
        "series": list(series_list),
        "price_bands": list(prices_list),
        "devices": list(devices_list),
        "shops": list(shops_list),
        "years": list(years_list),
        "months": _MONTHS,
    }


_MONTHS = [
    {"value": 1, "label": "Январь"},
    {"value": 2, "label": "Февраль"},
    {"value": 3, "label": "Март"},
    {"value": 4, "label": "Апрель"},
    {"value": 5, "label": "Май"},
    {"value": 6, "label": "Июнь"},
    {"value": 7, "label": "Июль"},
    {"value": 8, "label": "Август"},
    {"value": 9, "label": "Сентябрь"},
    {"value": 10, "label": "Октябрь"},
    {"value": 11, "label": "Ноябрь"},
    {"value": 12, "label": "Декабрь"},
]


# ---------------------------------------------------------------------------
# PSI endpoint
# ---------------------------------------------------------------------------


@router.get("/psi")
def psi(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    devices: str | None = Query(None, description="comma list of Short codes"),
    products: str | None = Query(None),
    series: str | None = Query(None),
    price_bands: str | None = Query(None),
    # shops — повторяющийся параметр (?shops=A&shops=B), не csv (запятые в именах)
    shops: list[str] | None = Query(None),
    week: int | None = Query(None, description="deprecated: single week (legacy)"),
    weeks: str | None = Query(None, description="CSV списка week_key, multi-select"),
    years: str | None = Query(None, description="CSV годов"),
    months: str | None = Query(None, description="CSV месяцев"),
    quarters: str | None = Query(None, description="CSV кварталов, мультивыбор"),
    weeks_window: int = Query(17, ge=2, le=52),
    promoter_filter: str | None = Query(
        None,
        description="'with' = с промиком, 'without' = без, или статус: "
        "'vacancy' / 'sick_leave' / 'vacation' / 'closed'. None = все",
        pattern=PROMOTER_PATTERN,
    ),
) -> dict:
    allowed_ch, allowed_rg, user_cities = _user_scope(user)
    if not allowed_ch or not allowed_rg:
        return _empty_payload()

    sel_cities = _apply_user_city_scope(_csv(cities), user_cities)
    if user_cities and not sel_cities:
        return _empty_payload()

    sel = Sel(
        channels=_split_filter(channels, allowed_ch),
        regions=_split_filter(regions, allowed_rg),
        cities=sel_cities,
        shop_types=_csv(shop_types),
        store_grades=_csv(store_grades),
        devices=_csv(devices),
        products=_csv(products),
        series=_csv(series),
        price_bands=_csv(price_bands),
        shops=_shops_list(shops),
        years=_parse_ints(years),
        months=_parse_ints(months),
        quarters=_parse_quarters(quarters),
    )
    if not sel.channels or not sel.regions:
        return _empty_payload()

    weeks_q = (
        select(DimDate.week_key)
        .where(DimDate.week_key.in_(select(FactSalesOut.week_key).distinct()))
        .order_by(DimDate.week_key.desc())
    )
    if sel.years:
        weeks_q = weeks_q.where(DimDate.year.in_(sel.years))
    if sel.quarters:
        weeks_q = weeks_q.where(
            DimDate.month_number.in_(_quarter_months(sel.quarters))
        )
    if sel.months:
        weeks_q = weeks_q.where(DimDate.month_number.in_(sel.months))
    available_weeks_list = db.execute(weeks_q).scalars().all()
    available_weeks = [
        {"week_key": int(w), "label": _week_label(int(w))}
        for w in available_weeks_list
    ]
    if not available_weeks:
        return _empty_payload(
            filters_meta={
                "selected_channels": sel.channels,
                "selected_regions": sel.regions,
                "available_weeks": [],
            }
        )

    # Last week with full data: ≥3 channels reported
    default_week_q = (
        select(FactSalesOut.week_key)
        .group_by(FactSalesOut.week_key)
        .having(func.count(distinct(FactSalesOut.channel)) >= 3)
        .order_by(FactSalesOut.week_key.desc())
        .limit(1)
    )
    if sel.years:
        default_week_q = default_week_q.where(
            FactSalesOut.week_key.in_(
                select(DimDate.week_key).where(DimDate.year.in_(sel.years))
            )
        )
    if sel.quarters:
        default_week_q = default_week_q.where(
            FactSalesOut.week_key.in_(
                select(DimDate.week_key).where(
                    DimDate.month_number.in_(_quarter_months(sel.quarters))
                )
            )
        )
    if sel.months:
        default_week_q = default_week_q.where(
            FactSalesOut.week_key.in_(
                select(DimDate.week_key).where(DimDate.month_number.in_(sel.months))
            )
        )
    default_week = db.execute(default_week_q).scalar() or available_weeks[0]["week_key"]

    # Multi-week selection: weeks=CSV новый параметр, week= — legacy single.
    # Если ничего — fallback на default_week (предыдущая полная неделя).
    available_set = {w["week_key"] for w in available_weeks}
    selected_weeks: list[int] = []
    if weeks:
        for raw in weeks.split(","):
            raw = raw.strip()
            if not raw or not raw.lstrip("-").isdigit():
                continue
            wk = int(raw)
            if wk in available_set:
                selected_weeks.append(wk)
    if not selected_weeks and week is not None and week in available_set:
        selected_weeks = [week]
    if not selected_weeks:
        selected_weeks = [default_week]
    selected_weeks = sorted(set(selected_weeks))
    # last_week = максимум выбранных — нужен для трендового окна (right anchor)
    last_week = selected_weeks[-1]

    # prev_weeks: same-length период до min(selected_weeks) в ГЛОБАЛЬНОМ порядке
    # недель (без year/month фильтра, иначе на первой неделе месяца prev окажется
    # вне окна). Используется для WoW дельт.
    all_weeks_full = db.execute(
        select(DimDate.week_key)
        .where(DimDate.week_key.in_(select(FactSalesOut.week_key).distinct()))
        .order_by(DimDate.week_key.asc())
    ).scalars().all()
    week_to_prev: dict[int, int] = {}
    for w in selected_weeks:
        try:
            idx = all_weeks_full.index(w)
        except ValueError:
            continue
        if idx > 0:
            week_to_prev[w] = all_weeks_full[idx - 1]
    prev_weeks: list[int] = sorted(set(week_to_prev.values()))
    selected_set = set(selected_weeks)

    # Промоутер-фильтр: магазины с активным промиком (и со статусом) в выбранных
    # неделях. Применяется ко всем shop-запросам через _conds_shop.
    _apply_promoter_filter(db, sel, promoter_filter, selected_weeks)

    def base_select(fact_table, *cols):
        q = select(*cols).join(
            DimShop,
            and_(
                DimShop.name == fact_table.shop_name,
                DimShop.channel == fact_table.channel,
            ),
        )
        if sel.device_filters_active():
            q = q.join(DimDevice, DimDevice.model == fact_table.device_name)
        for c in _conds_shop(sel, fact_table):
            q = q.where(c)
        for c in _conds_device(sel):
            q = q.where(c)
        return q

    # Trend
    window_weeks_q = (
        select(DimDate.week_key)
        .where(DimDate.week_key <= last_week)
        .order_by(DimDate.week_key.desc())
        .limit(weeks_window)
    )
    window_weeks = sorted(db.execute(window_weeks_q).scalars().all())

    sales_by_week = dict(
        db.execute(
            base_select(
                FactSalesOut, FactSalesOut.week_key, func.sum(FactSalesOut.qty)
            )
            .where(FactSalesOut.week_key.in_(window_weeks))
            .group_by(FactSalesOut.week_key)
        ).all()
    )
    stock_by_week = dict(
        db.execute(
            base_select(FactStock, FactStock.week_key, func.sum(FactStock.qty))
            .where(FactStock.week_key.in_(window_weeks))
            .group_by(FactStock.week_key)
        ).all()
    )

    trend = [
        {
            "week_key": w,
            "week_label": _week_label(w),
            "sales": int(sales_by_week.get(w) or 0),
            "stock": int(stock_by_week.get(w) or 0),
        }
        for w in window_weeks
    ]

    # KPIs: суммируем по всем выбранным неделям (а не одну last_week)
    kpi_sales = sum(int(sales_by_week.get(w) or 0) for w in selected_weeks)
    # Для stock берём snapshot на ПОСЛЕДНЕЙ выбранной неделе — он накопительный,
    # а не аддитивный (магазин с одним и тем же 100 штук не превращается в 300
    # если три недели подряд). Это та же логика что и в trend.
    kpi_stock = int(stock_by_week.get(last_week) or 0)
    kpi_shops = db.execute(
        base_select(FactSalesOut, func.count(distinct(FactSalesOut.shop_name)))
        .where(FactSalesOut.week_key.in_(selected_weeks))
    ).scalar() or 0

    so_region = db.execute(
        base_select(
            FactSalesOut,
            DimShop.region,
            FactSalesOut.channel,
            func.sum(FactSalesOut.qty),
        )
        .where(FactSalesOut.week_key.in_(selected_weeks))
        .group_by(DimShop.region, FactSalesOut.channel)
    ).all()
    # Stock pivot — снимок на последней неделе (см. kpi_stock)
    stock_region = db.execute(
        base_select(
            FactStock,
            DimShop.region,
            FactStock.channel,
            func.sum(FactStock.qty),
        )
        .where(FactStock.week_key == last_week)
        .group_by(DimShop.region, FactStock.channel)
    ).all()

    def _pivot(rows):
        agg: dict[str, dict[str, int]] = {}
        for region, ch, qty in rows:
            if region is None:
                continue
            agg.setdefault(region, {})[ch] = int(qty or 0)
        return [
            {"region": r, "by_channel": v, "total": sum(v.values())}
            for r, v in sorted(agg.items(), key=lambda x: -sum(x[1].values()))
        ]

    by_region_sales = _pivot(so_region)
    by_region_stock = _pivot(stock_region)

    device_chart = _by_device(db, sel, selected_weeks, last_week)
    last_4_weeks = window_weeks[-4:] if len(window_weeks) >= 4 else window_weeks
    device_table = _device_table(db, sel, selected_weeks, last_week, last_4_weeks, prev_weeks)
    shops_table = _shops_table(db, sel, selected_weeks, last_week, last_4_weeks, prev_weeks)

    wos_acc = [r["wos_4"] for r in shops_table if r["wos_4"] is not None]
    kpi_wos = round(sum(wos_acc) / len(wos_acc), 2) if wos_acc else None

    return {
        "filters": {
            "selected_channels": sel.channels,
            "selected_regions": sel.regions,
            "allowed_channels": allowed_ch,
            "allowed_regions": allowed_rg,
            # Multi-week: новые поля
            "selected_weeks": selected_weeks,
            "selected_week_labels": [_week_label(w) for w in selected_weeks],
            "prev_week_labels": [_week_label(w) for w in prev_weeks],
            # Legacy: max(selected) — для обратной совместимости со старыми клиентами
            "week_key": last_week,
            "week_label": _week_label(last_week),
            "weeks_window": weeks_window,
            "available_weeks": available_weeks,
            "years": sel.years,
            "months": sel.months,
            "quarters": sel.quarters,
        },
        "kpis": {
            "sales": kpi_sales,
            "stock": kpi_stock,
            "shops_count": int(kpi_shops),
            "wos_4_avg": kpi_wos,
        },
        "trend": trend,
        "by_region_sales": by_region_sales,
        "by_region_stock": by_region_stock,
        "by_device": device_chart,
        "device_table": device_table,
        "shops": shops_table,
    }


def _promoter_shops(db, channels: list[str], weeks: list[int]) -> set[tuple[str, str]]:
    """(shop_name, channel) с активным промиком (promoter_count > 0) в этих неделях."""
    return {(r[0], r[1]) for r in db.execute(
        select(FactPromoter.shop_name, FactPromoter.channel)
        .where(
            FactPromoter.channel.in_(channels),
            FactPromoter.week_key.in_(weeks),
            FactPromoter.promoter_count > 0,
        )
        .distinct()
    ).all()}


def _apply_promoter_filter(db, sel: Sel, promoter_filter: str | None, weeks: list[int]) -> None:
    if not promoter_filter:
        return
    opts = [o for o in _csv(promoter_filter) if o in PROMOTER_OPTS]
    if not opts or set(opts) >= {"with", "without"}:
        return  # «с» + «без» = все магазины
    sel.promoter_filter = opts
    sel.promoter_shops = _promoter_shops(db, sel.channels, weeks)
    statuses = [o for o in opts if o not in ("with", "without")]
    sel.status_shops = {st: set() for st in statuses}
    if statuses:
        for shop, ch, st in db.execute(
            select(FactPromoter.shop_name, FactPromoter.channel, FactPromoter.status)
            .where(
                FactPromoter.channel.in_(sel.channels),
                FactPromoter.week_key.in_(weeks),
                FactPromoter.status.in_(statuses),
            )
            .distinct()
        ).all():
            sel.status_shops[st].add((shop, ch))


def _drill_ctx(
    user: User, db: Session, *, channels, regions, cities, shop_types, store_grades,
    devices, products, series, price_bands, shops, weeks, week, years, months, quarters,
):
    """Общая подготовка drill/экспорта: Sel + недели (selected/last/last_4/prev).
    None — в скоупе пусто."""
    allowed_ch, allowed_rg, user_cities = _user_scope(user)
    empty = None
    if not allowed_ch or not allowed_rg:
        return empty

    sel_cities = _apply_user_city_scope(_csv(cities), user_cities)
    if user_cities and not sel_cities:
        return empty

    sel = Sel(
        channels=_split_filter(channels, allowed_ch),
        regions=_split_filter(regions, allowed_rg),
        cities=sel_cities,
        shop_types=_csv(shop_types),
        store_grades=_csv(store_grades),
        devices=_csv(devices),
        products=_csv(products),
        series=_csv(series),
        price_bands=_csv(price_bands),
        shops=_shops_list(shops),
        years=_parse_ints(years),
        months=_parse_ints(months),
        quarters=_parse_quarters(quarters),
    )
    if not sel.channels or not sel.regions:
        return empty

    # selected_weeks: обычно фронт присылает те же, что показаны в таблице.
    selected_weeks = _parse_ints(weeks)
    if not selected_weeks and week is not None:
        selected_weeks = [week]
    if not selected_weeks:
        dw = db.execute(
            select(FactSalesOut.week_key)
            .group_by(FactSalesOut.week_key)
            .having(func.count(distinct(FactSalesOut.channel)) >= 3)
            .order_by(FactSalesOut.week_key.desc())
            .limit(1)
        ).scalar()
        if dw:
            selected_weeks = [int(dw)]
    if not selected_weeks:
        return empty
    selected_weeks = sorted(set(selected_weeks))
    last_week = selected_weeks[-1]

    # trailing 4 недели ≤ last_week (для avg/WoS) и prev-период (для WoW)
    last_4 = sorted(
        db.execute(
            select(DimDate.week_key)
            .where(
                DimDate.week_key.in_(select(FactSalesOut.week_key).distinct()),
                DimDate.week_key <= last_week,
            )
            .order_by(DimDate.week_key.desc())
            .limit(4)
        ).scalars().all()
    )
    all_weeks_full = db.execute(
        select(DimDate.week_key)
        .where(DimDate.week_key.in_(select(FactSalesOut.week_key).distinct()))
        .order_by(DimDate.week_key.asc())
    ).scalars().all()
    prev_set: set[int] = set()
    for w in selected_weeks:
        try:
            idx = all_weeks_full.index(w)
        except ValueError:
            continue
        if idx > 0:
            prev_set.add(all_weeks_full[idx - 1])
    prev_weeks = sorted(prev_set)

    return sel, selected_weeks, last_week, last_4, prev_weeks


@router.get("/shop-devices")
def shop_devices(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    shop_name: str = Query(..., description="имя магазина (drill-down)"),
    channel: str = Query(..., description="канал магазина"),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    devices: str | None = Query(None),
    products: str | None = Query(None),
    series: str | None = Query(None),
    price_bands: str | None = Query(None),
    shops: list[str] | None = Query(None),
    weeks: str | None = Query(None, description="CSV week_key (как на /psi)"),
    week: int | None = Query(None),
    years: str | None = Query(None),
    months: str | None = Query(None),
    quarters: str | None = Query(None),
) -> dict:
    """Продажи одного магазина в разрезе девайсов (drill-down по клику в All shops).

    Повторяет колонки Devices·table (sales/stock/WoW/WoS), но сужено до магазина.
    Уважает скоуп юзера (регион/канал/город) и текущие фильтры страницы.
    """
    empty = {"shop_name": shop_name, "channel": channel, "rows": [], "sales": 0, "stock": 0}
    if channel not in _user_scope(user)[0]:
        return empty
    ctx = _drill_ctx(
        user, db, channels=channels, regions=regions, cities=cities,
        shop_types=shop_types, store_grades=store_grades, devices=devices,
        products=products, series=series, price_bands=price_bands, shops=shops,
        weeks=weeks, week=week, years=years, months=months, quarters=quarters,
    )
    if ctx is None:
        return empty
    sel, selected_weeks, last_week, last_4, prev_weeks = ctx

    rows = _device_table(
        db,
        sel,
        selected_weeks,
        last_week,
        last_4,
        prev_weeks,
        shop_key=(shop_name, channel),
    )
    return {
        "shop_name": shop_name,
        "channel": channel,
        "rows": rows,
        "sales": sum(r["sales"] for r in rows),
        "stock": sum(r["stock"] for r in rows),
    }


def _shop_device_weekly(db, sel: Sel, selected_weeks: list[int]) -> list[dict]:
    """Строка = магазин × девайс × неделя (для выгрузки; период — колонками
    Year/Quarter/Month/Week). Sales — за неделю, Stock — снимок недели,
    AVG 4W — средние продажи за эту и 3 предыдущие недели, WOS_4 = Stock / AVG 4W."""
    all_weeks = list(db.execute(select(DimDate.week_key).order_by(DimDate.week_key)).scalars())
    pos = {w: i for i, w in enumerate(all_weeks)}
    window = {w: all_weeks[max(0, pos[w] - 3): pos[w] + 1] for w in selected_weeks if w in pos}
    need_weeks = sorted({x for ws in window.values() for x in ws})
    shop_cols = [DimShop.name, DimShop.channel, DimShop.city, DimShop.region, DimShop.type,
                 DimShop.store_grade]

    def q(T, weeks):
        return db.execute(
            select(*shop_cols, DimDevice.short, DimDevice.color, T.week_key, func.sum(T.qty))
            .select_from(T)
            .join(DimDevice, DimDevice.model == T.device_name)
            .join(DimShop, and_(DimShop.name == T.shop_name, DimShop.channel == T.channel))
            .where(T.week_key.in_(weeks), DimDevice.short.is_not(None),
                   *_conds_shop(sel, T), *_conds_device(sel))
            .group_by(*shop_cols, DimDevice.short, DimDevice.color, T.week_key)
        ).all()

    sales: dict[tuple, dict[int, int]] = {}
    for r in q(FactSalesOut, need_weeks):
        sales.setdefault((*r[:6], r[6], r[7] or "-"), {})[r[8]] = int(r[9] or 0)
    stock: dict[tuple, dict[int, int]] = {}
    for r in q(FactStock, selected_weeks):
        stock.setdefault((*r[:6], r[6], r[7] or "-"), {})[r[8]] = int(r[9] or 0)
    dates = {d.week_key: d for d in db.execute(
        select(DimDate).where(DimDate.week_key.in_(selected_weeks))).scalars()}

    rows = []
    for key in set(sales) | set(stock):
        sw, tw = sales.get(key, {}), stock.get(key, {})
        for w in selected_weeks:
            sv, st = sw.get(w, 0), tw.get(w, 0)
            if not sv and not st:
                continue
            win = [sw[x] for x in window.get(w, []) if x in sw]
            avg = sum(win) / len(win) if win else 0.0
            d = dates.get(w)
            rows.append({
                "shop_name": key[0], "channel": key[1], "city": key[2], "region": key[3],
                "shop_type": key[4], "store_grade": key[5], "short": key[6], "color": key[7],
                "year": d.year if d else w // 100,
                "quarter": f"Q{(d.month_number - 1) // 3 + 1}" if d else None,
                "month": d.month_number if d else None,
                "month_name": d.month if d else None,
                "week": f"{w // 100}-W{w % 100:02d}",
                "week_start": d.week_start.isoformat() if d else None,
                "sales": sv, "stock": st, "avg_sales_4w": round(avg, 2),
                "wos_4": round(st / avg, 2) if avg > 0 else None,
            })
    return rows


@router.get("/shop-device-export")
def shop_device_export(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    devices: str | None = Query(None),
    products: str | None = Query(None),
    series: str | None = Query(None),
    price_bands: str | None = Query(None),
    shops: list[str] | None = Query(None),
    weeks: str | None = Query(None),
    week: int | None = Query(None),
    years: str | None = Query(None),
    months: str | None = Query(None),
    quarters: str | None = Query(None),
    promoter_filter: str | None = Query(
        None, pattern=PROMOTER_PATTERN),
) -> dict:
    """Выгрузка «магазин × девайс» под текущие фильтры страницы (как на Мечте).
    Колонки Devices·table + все измерения фильтров: магазин/канал/город/регион/
    тип/грейд, продукт/серия/ценовой сегмент девайса и есть ли промоутер."""
    ctx = _drill_ctx(
        user, db, channels=channels, regions=regions, cities=cities,
        shop_types=shop_types, store_grades=store_grades, devices=devices,
        products=products, series=series, price_bands=price_bands, shops=shops,
        weeks=weeks, week=week, years=years, months=months, quarters=quarters,
    )
    if ctx is None:
        return {"rows": []}
    sel, selected_weeks, last_week, last_4, prev_weeks = ctx
    _apply_promoter_filter(db, sel, promoter_filter, selected_weeks)
    rows = _shop_device_weekly(db, sel, selected_weeks)
    with_prom = _promoter_shops(db, sel.channels, selected_weeks)
    # атрибуты девайса по (short, color): у моделей одного short они совпадают,
    # при расхождении берём самое частое
    dev: dict[tuple[str, str], tuple] = {}
    for short, color, product, series_, band, _n in db.execute(
        select(DimDevice.short, DimDevice.color, DimDevice.product, DimDevice.series,
               DimDevice.price_band, func.count())
        .where(DimDevice.short.is_not(None))
        .group_by(DimDevice.short, DimDevice.color, DimDevice.product, DimDevice.series,
                  DimDevice.price_band)
        .order_by(func.count().desc())
    ).all():
        dev.setdefault((short, color or "-"), (product, series_, band))
    for r in rows:
        r["product"], r["series"], r["price_band"] = dev.get((r["short"], r["color"]), (None, None, None))
        r["promoter"] = (r["shop_name"], r["channel"]) in with_prom
    return {"rows": rows}


def _by_device(db, sel: Sel, selected_weeks: list[int], last_week: int):
    """Sales — суммируем по всем выбранным неделям. Stock — снимок на последней."""
    base_join = (
        select()
        .select_from(FactSalesOut)
        .join(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .join(
            DimShop,
            and_(
                DimShop.name == FactSalesOut.shop_name,
                DimShop.channel == FactSalesOut.channel,
            ),
        )
    )
    sales_q = base_join.with_only_columns(
        DimDevice.short, func.sum(FactSalesOut.qty)
    ).where(
        FactSalesOut.week_key.in_(selected_weeks),
        DimDevice.short.is_not(None),
        *_conds_shop(sel, FactSalesOut),
        *_conds_device(sel),
    ).group_by(DimDevice.short)

    stock_q = (
        select(DimDevice.short, func.sum(FactStock.qty))
        .select_from(FactStock)
        .join(DimDevice, DimDevice.model == FactStock.device_name)
        .join(
            DimShop,
            and_(
                DimShop.name == FactStock.shop_name,
                DimShop.channel == FactStock.channel,
            ),
        )
        .where(
            FactStock.week_key == last_week,
            DimDevice.short.is_not(None),
            *_conds_shop(sel, FactStock),
            *_conds_device(sel),
        )
        .group_by(DimDevice.short)
    )

    sales_map = {s: int(q or 0) for s, q in db.execute(sales_q).all()}
    stock_map = {s: int(q or 0) for s, q in db.execute(stock_q).all()}
    all_shorts = set(sales_map) | set(stock_map)
    return sorted(
        [
            {"short": s, "sales": sales_map.get(s, 0), "stock": stock_map.get(s, 0)}
            for s in all_shorts
        ],
        key=lambda r: -r["stock"],
    )[:20]


def _device_table(
    db,
    sel: Sel,
    selected_weeks: list[int],
    last_week: int,
    last_4: list[int],
    prev_weeks: list[int],
    shop_key: tuple[str, str] | None = None,
    by_shop: bool = False,
):
    """Sales — SUM по selected_weeks. Stock — снимок на last_week. WoS — на базе
    avg(sales) за trailing 4w. WoW — sales(selected) vs sales(prev_weeks).

    shop_key=(shop_name, channel) — сузить до одного магазина (drill-down).
    by_shop=True — разрез «магазин × девайс» (для выгрузки)."""
    shop_cols = (
        [DimShop.name, DimShop.channel, DimShop.city, DimShop.region, DimShop.type,
         DimShop.store_grade] if by_shop else []
    )
    sc_sales = (
        [FactSalesOut.shop_name == shop_key[0], FactSalesOut.channel == shop_key[1]]
        if shop_key
        else []
    )
    sc_stock = (
        [FactStock.shop_name == shop_key[0], FactStock.channel == shop_key[1]]
        if shop_key
        else []
    )
    sales_q = (
        select(*shop_cols, DimDevice.short, DimDevice.color, func.sum(FactSalesOut.qty))
        .select_from(FactSalesOut)
        .join(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .join(
            DimShop,
            and_(
                DimShop.name == FactSalesOut.shop_name,
                DimShop.channel == FactSalesOut.channel,
            ),
        )
        .where(
            FactSalesOut.week_key.in_(selected_weeks),
            DimDevice.short.is_not(None),
            *sc_sales,
            *_conds_shop(sel, FactSalesOut),
            *_conds_device(sel),
        )
        .group_by(*shop_cols, DimDevice.short, DimDevice.color)
    )
    stock_q = (
        select(*shop_cols, DimDevice.short, DimDevice.color, func.sum(FactStock.qty))
        .select_from(FactStock)
        .join(DimDevice, DimDevice.model == FactStock.device_name)
        .join(
            DimShop,
            and_(
                DimShop.name == FactStock.shop_name,
                DimShop.channel == FactStock.channel,
            ),
        )
        .where(
            FactStock.week_key == last_week,
            DimDevice.short.is_not(None),
            *sc_stock,
            *_conds_shop(sel, FactStock),
            *_conds_device(sel),
        )
        .group_by(*shop_cols, DimDevice.short, DimDevice.color)
    )
    avg_q = (
        select(
            *shop_cols,
            DimDevice.short,
            DimDevice.color,
            (
                func.sum(FactSalesOut.qty)
                / func.greatest(func.count(distinct(FactSalesOut.week_key)), 1)
            ),
        )
        .select_from(FactSalesOut)
        .join(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .join(
            DimShop,
            and_(
                DimShop.name == FactSalesOut.shop_name,
                DimShop.channel == FactSalesOut.channel,
            ),
        )
        .where(
            FactSalesOut.week_key.in_(last_4),
            DimDevice.short.is_not(None),
            *sc_sales,
            *_conds_shop(sel, FactSalesOut),
            *_conds_device(sel),
        )
        .group_by(*shop_cols, DimDevice.short, DimDevice.color)
    )

    # ключ = (*магазин, short, color); без by_shop магазинной части нет
    def _key(r):
        return (*r[:-3], r[-3], r[-2] or "-")

    sales_map = {_key(r): int(r[-1] or 0) for r in db.execute(sales_q).all()}
    stock_map = {_key(r): int(r[-1] or 0) for r in db.execute(stock_q).all()}
    avg_map = {_key(r): float(r[-1] or 0) for r in db.execute(avg_q).all()}

    # Sales за prev_weeks (same-length period) для WoW дельты
    prev_sales_map: dict[tuple[str, str], int] = {}
    if prev_weeks:
        prev_q = (
            select(*shop_cols, DimDevice.short, DimDevice.color, func.sum(FactSalesOut.qty))
            .select_from(FactSalesOut)
            .join(DimDevice, DimDevice.model == FactSalesOut.device_name)
            .join(
                DimShop,
                and_(
                    DimShop.name == FactSalesOut.shop_name,
                    DimShop.channel == FactSalesOut.channel,
                ),
            )
            .where(
                FactSalesOut.week_key.in_(prev_weeks),
                DimDevice.short.is_not(None),
                *sc_sales,
                *_conds_shop(sel, FactSalesOut),
                *_conds_device(sel),
            )
            .group_by(*shop_cols, DimDevice.short, DimDevice.color)
        )
        prev_sales_map = {_key(r): int(r[-1] or 0) for r in db.execute(prev_q).all()}

    all_keys = set(sales_map) | set(stock_map) | set(avg_map) | set(prev_sales_map)
    rows = []
    for key in all_keys:
        short, color = key[-2], key[-1]
        sales = sales_map.get(key, 0)
        stock = stock_map.get(key, 0)
        avg = avg_map.get(key, 0.0)
        wos = (stock / avg) if avg > 0 else None
        sales_prev = prev_sales_map.get(key, 0)
        sales_wow = (sales - sales_prev) if prev_weeks else None
        rows.append(
            {
                **(
                    {"shop_name": key[0], "channel": key[1], "city": key[2], "region": key[3],
                     "shop_type": key[4], "store_grade": key[5]}
                    if by_shop
                    else {}
                ),
                "short": short,
                "color": color,
                "sales": sales,
                "sales_prev": sales_prev,
                "sales_wow": sales_wow,
                "stock": stock,
                "avg_sales_4w": round(avg, 2),
                "wos_4": round(wos, 2) if wos is not None else None,
            }
        )
    rows.sort(key=lambda r: -r["sales"])
    return rows


def _shops_table(
    db,
    sel: Sel,
    selected_weeks: list[int],
    last_week: int,
    last_4_weeks: list[int],
    prev_weeks: list[int],
):
    def maybe_device_join(q, fact):
        if sel.device_filters_active():
            q = q.join(DimDevice, DimDevice.model == fact.device_name)
            for c in _conds_device(sel):
                q = q.where(c)
        return q

    sales_q = (
        select(
            FactSalesOut.shop_name,
            FactSalesOut.channel,
            DimShop.city,
            DimShop.region,
            func.sum(FactSalesOut.qty),
        )
        .join(
            DimShop,
            and_(
                DimShop.name == FactSalesOut.shop_name,
                DimShop.channel == FactSalesOut.channel,
            ),
        )
        .where(
            FactSalesOut.week_key.in_(selected_weeks),
            *_conds_shop(sel, FactSalesOut),
        )
        .group_by(
            FactSalesOut.shop_name, FactSalesOut.channel, DimShop.city, DimShop.region
        )
    )
    sales_q = maybe_device_join(sales_q, FactSalesOut)

    stock_q = (
        select(
            FactStock.shop_name,
            FactStock.channel,
            DimShop.city,
            DimShop.region,
            func.sum(FactStock.qty),
        )
        .join(
            DimShop,
            and_(
                DimShop.name == FactStock.shop_name,
                DimShop.channel == FactStock.channel,
            ),
        )
        .where(FactStock.week_key == last_week, *_conds_shop(sel, FactStock))
        .group_by(FactStock.shop_name, FactStock.channel, DimShop.city, DimShop.region)
    )
    stock_q = maybe_device_join(stock_q, FactStock)

    avg_q = (
        select(
            FactSalesOut.shop_name,
            FactSalesOut.channel,
            (
                func.sum(FactSalesOut.qty)
                / func.greatest(func.count(distinct(FactSalesOut.week_key)), 1)
            ),
        )
        .join(
            DimShop,
            and_(
                DimShop.name == FactSalesOut.shop_name,
                DimShop.channel == FactSalesOut.channel,
            ),
        )
        .where(FactSalesOut.week_key.in_(last_4_weeks), *_conds_shop(sel, FactSalesOut))
        .group_by(FactSalesOut.shop_name, FactSalesOut.channel)
    )
    avg_q = maybe_device_join(avg_q, FactSalesOut)

    sales_rows = db.execute(sales_q).all()
    stock_rows = db.execute(stock_q).all()
    stock_map = {(r[0], r[1]): int(r[4] or 0) for r in stock_rows}
    stock_geo = {(r[0], r[1]): (r[2], r[3]) for r in stock_rows}
    avg_map = {(r[0], r[1]): float(r[2] or 0) for r in db.execute(avg_q).all()}

    # Sales за prev_weeks (same-length period) для WoW дельты
    prev_sales_map: dict[tuple[str, str], int] = {}
    if prev_weeks:
        prev_q = (
            select(
                FactSalesOut.shop_name,
                FactSalesOut.channel,
                func.sum(FactSalesOut.qty),
            )
            .join(
                DimShop,
                and_(
                    DimShop.name == FactSalesOut.shop_name,
                    DimShop.channel == FactSalesOut.channel,
                ),
            )
            .where(
                FactSalesOut.week_key.in_(prev_weeks),
                *_conds_shop(sel, FactSalesOut),
            )
            .group_by(FactSalesOut.shop_name, FactSalesOut.channel)
        )
        prev_q = maybe_device_join(prev_q, FactSalesOut)
        prev_sales_map = {
            (r[0], r[1]): int(r[2] or 0) for r in db.execute(prev_q).all()
        }

    sales_map: dict[tuple[str, str], tuple[str | None, str | None, int]] = {
        (r[0], r[1]): (r[2], r[3], int(r[4] or 0)) for r in sales_rows
    }
    all_keys = set(sales_map) | set(stock_map)

    out = []
    for shop, channel in all_keys:
        city_sales, region_sales, sales = sales_map.get(
            (shop, channel), (None, None, 0)
        )
        city_stock, region_stock = stock_geo.get((shop, channel), (None, None))
        city = city_sales if city_sales is not None else city_stock
        region = region_sales if region_sales is not None else region_stock
        stock = stock_map.get((shop, channel), 0)
        avg_so = avg_map.get((shop, channel), 0.0)
        wos = (stock / avg_so) if avg_so > 0 else None
        sales_prev = prev_sales_map.get((shop, channel), 0)
        sales_wow = (int(sales or 0) - sales_prev) if prev_weeks else None
        out.append(
            {
                "shop_name": shop,
                "city": city,
                "region": region,
                "channel": channel,
                "sales": int(sales or 0),
                "sales_prev": sales_prev,
                "sales_wow": sales_wow,
                "stock": stock,
                "avg_so_4w": round(avg_so, 2),
                "wos_4": round(wos, 2) if wos is not None else None,
            }
        )
    out.sort(key=lambda r: -r["sales"])
    return out


def _empty_payload(filters_meta: dict[str, Any] | None = None) -> dict:
    base = {
        "selected_channels": [],
        "selected_regions": [],
        "allowed_channels": [],
        "allowed_regions": [],
        "available_weeks": [],
    }
    if filters_meta:
        base.update(filters_meta)
    return {
        "filters": base,
        "kpis": {"sales": 0, "stock": 0, "shops_count": 0, "wos_4_avg": None},
        "trend": [],
        "by_region_sales": [],
        "by_region_stock": [],
        "by_device": [],
        "device_table": [],
        "shops": [],
    }
