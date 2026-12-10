"""Аналитика: выполнение KPI-таргетов (без бонусов).

Показывает процент выполнения по тем же четырём показателям, что и KPI
промоутерского бонуса (лист `Scheme`), но БЕЗ денег и БЕЗ бонусных поправок:
  • TTL TC     — все Nova-смартфоны (вес 0.40);
  • N600       — N600 / N600 Pro / 256 / 512 (0.20);
  • N600 lite  — (0.20);
  • N400/Z9d   — N400 256/512/Pro + Z9d 8/12 (0.20); N400 Lite сюда НЕ входит.

Отличия от бонусного расчёта (`promoter_self.compute_promoter_bonus`) — сознательные,
это отчёт по магазинам, а не выплата:
  • НЕ учитываются «непроработанные недели» (таргет не урезается, продажи не
    обнуляются) — здесь важен факт магазина, а не занятость промоутера;
  • НЕ вычитается JMKT и база/деление на нескольких промоутеров не применяется;
  • выполнение любого показателя не бывает выше 130% (`MAX_ACH`, как в бонусе с
    июля 2026) — потолок всегда, во всех строках и в KPI%; факт и таргет как есть.

Отдельно: в строках МАГАЗИНОВ выполнение показателя режется по 100% (`SHOP_MAX`) —
перевыполнение конкретного магазина не засчитывается. Агрегаты (канал/город/регион/
итого) остаются Σфакт / Σтаргет без потолка.

Агрегаты по региону/городу/каналу считаются как Σфакт / Σтаргет (взвешенно по
объёму), а не как среднее из процентов магазинов.

GET /api/kpi-achievement/page — admin или пользователь с флагом
can_view_kpi_achievement (выдаётся в админке пользователей); данные режутся
скоупом пользователя (каналы×регионы×города).
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import Integer, String, and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.api.promoter_self import BONUS_START_MONTH
from fastapi import HTTPException, status

from app.auth.deps import get_current_user
from app.db.models import (
    BonusKpiTarget,
    DimDate,
    DimDevice,
    DimShop,
    FactSalesOut,
    FactStock,
    ShopMonthTarget,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/kpi-achievement", tags=["kpi-achievement"])

TC_PRODUCT = "TC"
# Веса компонентов KPI (лист Scheme, схема с июля 2026).
W_TTL_TC, W_N600, W_N600LITE, W_N400Z9D = 0.40, 0.20, 0.20, 0.20
MAX_ACH = 1.30  # «130% максимальное перевыполнение» — потолок любого показателя, всегда
SHOP_MAX = 100.0  # по магазину выполнение одного показателя не бывает больше 100%

# Показатели схемы до сентября 2026 включительно (один набор весов на всех).
LEGACY_DEFS = [("ttl_tc", "TTL TC"), ("n600", "N600"),
               ("n600lite", "N600 lite"), ("n400z9d", "N400/Z9d")]
LEGACY_W = {"ttl_tc": W_TTL_TC, "n600": W_N600,
            "n600lite": W_N600LITE, "n400z9d": W_N400Z9D}
# Схема с октября 2026 (лист Scheme): серии + AiOT/TWS/PC-Pad, веса зависят от
# типа магазина (shop_month_target.kpi_group). JMKT/HUB в выполнении не считаются.
SERIES_DEFS = [("ttl_tc", "TTL TC"), ("n600s", "N600 series"), ("z9s", "Z9 series"),
               ("aiot", "AiOT"), ("tws", "TWS"), ("pcpad", "PC/Pad")]
GROUP_W: dict[str, dict[str, float]] = {
    # Mechta T: AiOT разбит на TWS и PC/Pad
    "T": {"ttl_tc": 0.4, "n600s": 0.2, "z9s": 0.2, "tws": 0.1, "pcpad": 0.1},
    # Mechta O, Sulpak 5
    "O5": {"ttl_tc": 0.5, "n600s": 0.2, "z9s": 0.2, "aiot": 0.1},
    # Sulpak 7, TD SMKT
    "S7": {"ttl_tc": 0.4, "n600s": 0.2, "z9s": 0.2, "aiot": 0.2},
    # JMKT (штатные ТД/Evrika) — с ноября 2026 видят свой план и выполнение; веса как
    # в файле таргетов (HH = TC 0.4 + N600 0.2 + Z9 0.2 + AiOT 0.2). Бонус им не считается.
    "J": {"ttl_tc": 0.4, "n600s": 0.2, "z9s": 0.2, "aiot": 0.2},
}
GROUP_LABELS = {"T": "Mechta T", "O5": "Mechta O / Sulpak 5", "S7": "Sulpak 7 / TD SMKT",
                "J": "JMKT (штат)"}
# AIoT-категории dim_devices.product (подарочные/чехлы/аксессуары не считаются)
AIOT_PRODUCTS = ("Headphones", "Watch", "Watches", "Band", "Speaker", "PC", "Pad")
# Схема с октября 2026 — как считает файл «Targets & achievements October final»
# (сверено по 116 магазинам): AiOT = наушники + часы (Product Watch/Watches, с 27.10.2026)
# + PC/Pad (браслеты/колонки НЕ входят), TWS = наушники + часы (TWS — показатель только у Mechta T,
# решение владельца 04.11.2026); модели-бандлы месяца по роадмапу не считаются.
# Отличие от файла (решение владельца 14.10.2026): позиции Мечты с «(подарок)» в
# названии (Product=Gift) в TWS/AiOT НЕ считаются — файл их считает.
SERIES_PCPAD_PRODUCTS = ("PC", "Pad")
SERIES_WATCH_PRODUCTS = ("Watch", "Watches")  # в AiOT (решение владельца 27.10.2026)
# Порог показателя: выполнение ниже 70% даёт в KPI 0 (колонки «October %» файла).
SERIES_MIN_ACH = 0.70
# Модели, которые в этом месяце выдаются подарком к телефонам (promo roadmap,
# лист «SP Promo Timeline»). Пометку «(подарок)» ставит только Мечта, остальные
# сети продают их как обычный товар — поэтому в AiOT/TWS эти модели не считаются
# во ВСЕХ сетях (решение владельца 13.10.2026; честные продажи этих моделей тоже
# выпадают — осознанная цена). Ключ — dim_devices.short в нижнем регистре без пробелов.
# Обновлять каждый месяц по свежему роадмапу.
# Доп. модели в N600 series с месяца (ключ — первый месяц правила). Ноябрь 2026:
# «N600+MP7» — в выполнение 600 серии входят Prime 7 и Prime 7 Pro (их подчищают).
# Short нормализован: lower, без пробелов. Октябрь и раньше не пересчитываются.
N600S_EXTRA: dict[str, frozenset[str]] = {
    "2026-11": frozenset({"prime7", "prime7pro"}),
}


def n600s_extra(ym: str | None) -> frozenset[str]:
    """Модели (short без пробелов), которые в месяце ym тоже считаются N600 series."""
    for start in sorted(N600S_EXTRA, reverse=True):
        if ym and ym >= start:
            return N600S_EXTRA[start]
    return frozenset()


BUNDLE_GIFT_SHORTS: dict[str, frozenset[str]] = {
    # N600 Pro → Headphones; N400 Pro → Clip; Z9d/N400 → Watch 2i; N600 Lite/Z8d → Z8;
    # Z7d → Z7 Play
    "2026-08": frozenset({"headphones", "novachoiceclip", "watch2i", "twsx8", "twsx7play"}),
    # N600/N600 Pro → Headphones (1–6) и Clip 2 Pro (7–30); Z9d → Watch 2i; Z8d → Z8
    "2026-09": frozenset({"headphones", "clips2pro", "watch2i", "twsx8"}),
    # N600/N600 Pro → Headphones; Z9e Pro → Headphones Lite (с 9 октября)
    "2026-10": frozenset({"headphones", "headphoneslite"}),
    # Promo Plan all_Nov: Z9e Pro → Headphones Lite (Мечта, Evrika; 01–08.11, дальше без
    # бандла) — как в октябре, исключаем на весь месяц. Колонки ТД/Sulpak в файле — старые
    # июль/август, в ноябрь не берём. N600 в ноябре — только скидка, Headphones считаются.
    "2026-11": frozenset({"headphoneslite"}),
    # Promo Plan all_Dec (одни цены во всех сетях): N600 256/512 → Headphones Lite,
    # Z9e Pro → TWS Z8; N400 → Selfie Light (не AiOT, в dim_devices нет)
    "2026-12": frozenset({"headphoneslite", "twsx8"}),
}

# С какого месяца выполнение видят RM/BA/промоутеры (до — старая схема, только админам).
STAFF_MIN_MONTH = "2026-10"

_MONTH_NAMES = ["", "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
                "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"]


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


class Metric(BaseModel):
    actual: float
    target: float
    pct: float | None  # факт/таргет ×100 (None если таргета нет)


class Row(BaseModel):
    key: str
    channel: str | None = None
    region: str | None = None
    city: str | None = None
    grade: str | None = None
    shops: int
    ttl_tc: Metric
    n600: Metric
    n600lite: Metric
    n400z9d: Metric
    kpi_pct: float | None  # взвешенный % (0.4/0.2/0.2/0.2, нормировка на веса)
    # все показатели строки по ключам metric_defs (для схемы с октября — серии)
    metrics: dict[str, Metric] = {}
    kpi_group: str | None = None  # для строки магазина в схеме с октября
    # Сток (остаток, шт) по тем же категориям, что и показатели, на конец
    # последней загруженной недели периода (stock_week). Σ по магазинам строки.
    stock: dict[str, float] = {}
    # Средние продажи в неделю (шт) за последние до 4 загруженных недель по
    # сток-неделю включительно — знаменатель WOS (сток ÷ продажи/нед).
    rate: dict[str, float] = {}


class TrendPoint(BaseModel):
    week_key: int
    label: str
    ttl_tc: Metric
    n600: Metric
    n600lite: Metric
    n400z9d: Metric
    kpi_pct: float | None


class MetricDef(BaseModel):
    key: str
    label: str
    weight: str  # подпись веса: '40%' или '40–50%' (если зависит от типа магазина)


class KpiAchievementOut(BaseModel):
    year_month: str | None
    available_months: list[str]
    month_label: str | None
    week_keys: list[int]              # недели с продажами, вошедшие в факт
    month_week_keys: list[int]        # все недели месяца с таргетами
    target_weeks: list[int]           # недели, за которые взят таргет
    target_basis: str                 # month | loaded
    # true — таргет задан на месяц целиком (shop_month_target, с сентября 2026):
    # выбор недель и недельный тренд недоступны, сравнивать можно только за месяц
    monthly_target: bool = False
    # true — схема с октября 2026: серии, веса по типу магазина, JMKT не считаем
    series_scheme: bool = False
    metric_defs: list[MetricDef] = []
    stock_week: str | None = None  # неделя, на конец которой показан сток
    rate_weeks: list[str] = []     # недели, по которым посчитан темп продаж для WOS
    available_weeks: list[dict]       # {week_key,label} — недели с таргетами и продажами
    capped: bool                      # применено ли ограничение 130%
    overall: Row
    by_channel: list[Row]
    by_region: list[Row]
    by_city: list[Row]
    by_shop: list[Row]
    trend: list[TrendPoint]
    channels: list[str]
    regions: list[str]
    cities: list[str]
    shop_types: list[str]
    store_grades: list[str]
    notes: list[str]


def capped_pct(actual: float, target: float) -> float | None:
    """Выполнение в %, не выше 130 (MAX_ACH)."""
    if target <= 0:
        return None
    return round(min(actual / target, MAX_ACH) * 100, 1)


def _metric(actual: float, target: float) -> Metric:
    return Metric(
        actual=round(actual, 1),
        target=round(target, 1),
        pct=capped_pct(actual, target),
    )


def _kpi_pct(m: dict[str, Metric], weights: dict[str, float],
             capped: bool, series: bool = False) -> float | None:
    """Взвешенный KPI% из компонентов. Компонент без таргета выпадает (вес 0),
    оставшиеся веса нормируются на свою сумму — как в бонусном расчёте.

    `series` (схема с октября 2026, как в файле таргетов): показатель с
    выполнением ниже 70% даёт 0, веса НЕ перенормируются (показатель без таргета
    тоже даёт 0), KPI = Σ вес × выполнение."""
    if series:
        total = sum(w for w in weights.values() if w > 0)
        if total <= 0:
            return None
        num = 0.0
        for k, w in weights.items():
            met = m.get(k)
            if w <= 0 or met is None or met.pct is None:
                continue
            ach = met.pct / 100
            if capped:
                ach = min(ach, MAX_ACH)
            if ach >= SERIES_MIN_ACH:
                num += w * ach
        return round(num / total * 100, 1)
    num = wsum = 0.0
    for k, w in weights.items():
        met = m.get(k)
        if w <= 0 or met is None or met.target <= 0 or met.pct is None:
            continue
        ach = met.pct / 100
        if capped:
            ach = min(ach, MAX_ACH)
        num += w * ach
        wsum += w
    return round(num / wsum * 100, 1) if wsum > 0 else None


def _row_weights(items: list[dict]) -> dict[str, float]:
    """Веса KPI для строки. В старой схеме у всех одинаковые; в схеме с октября
    они зависят от типа магазина — для агрегата берём средние веса магазинов,
    взвешенные их таргетом TTL TC (крупный магазин влияет сильнее)."""
    ws = [(i.get("w") or LEGACY_W, i["ttl_tc_t"]) for i in items]
    total = sum(t for _, t in ws)
    out: dict[str, float] = {}
    for w, t in ws:
        share = t / total if total > 0 else 1 / len(ws)
        for k, v in w.items():
            out[k] = out.get(k, 0.0) + v * share
    return out


_ZERO = Metric(actual=0, target=0, pct=None)


def _agg_row(key: str, items: list[dict], capped: bool, keys: list[str],
             clip_shop: bool = False, **extra) -> Row:
    """Сворачивает список пошаговых записей (по магазину/неделе) в строку отчёта.

    `clip_shop` — строка одного магазина: выполнение показателя выше 100% не
    показываем (перевыполнение по магазину не засчитывается), факт и таргет
    остаются как есть. На агрегаты (канал/город/регион) это не распространяется —
    там по-прежнему Σфакт / Σтаргет.
    """
    m = {
        k: _metric(sum(i.get(f"{k}_a", 0.0) for i in items),
                   sum(i.get(f"{k}_t", 0.0) for i in items))
        for k in keys
    }
    series = any(k in m for k in ("n600s", "z9s"))
    if clip_shop and not series:  # в схеме с октября файл показывает сырой %
        m = {
            k: (met if met.pct is None or met.pct <= SHOP_MAX
                else met.model_copy(update={"pct": SHOP_MAX}))
            for k, met in m.items()
        }
    stock: dict[str, float] = {}
    rate: dict[str, float] = {}
    seen: set[tuple[str, str]] = set()
    for i in items:  # сток — снимок магазина, по неделям не суммируем
        sk = (i["channel"], i["shop"])
        if sk in seen:
            continue
        seen.add(sk)
        for k, v in (i.get("s") or {}).items():
            stock[k] = stock.get(k, 0.0) + v
        for k, v in (i.get("r") or {}).items():
            rate[k] = rate.get(k, 0.0) + v
    return Row(
        key=key,
        stock={k: round(v, 1) for k, v in stock.items() if k in keys},
        rate={k: round(v, 2) for k, v in rate.items() if k in keys},
        shops=len({(i["channel"], i["shop"]) for i in items}),
        ttl_tc=m.get("ttl_tc", _ZERO), n600=m.get("n600", _ZERO),
        n600lite=m.get("n600lite", _ZERO), n400z9d=m.get("n400z9d", _ZERO),
        kpi_pct=_kpi_pct(m, _row_weights(items), capped, series=series),
        metrics=m,
        **extra,
    )


def _metric_defs(series: bool) -> list[MetricDef]:
    if not series:
        return [MetricDef(key=k, label=lb, weight=f"{LEGACY_W[k] * 100:g}%")
                for k, lb in LEGACY_DEFS]
    out = []
    for k, lb in SERIES_DEFS:
        ws = sorted({w[k] for w in GROUP_W.values() if k in w})
        rng = f"{ws[0] * 100:g}%" if len(ws) == 1 else f"{ws[0] * 100:g}–{ws[-1] * 100:g}%"
        who = [GROUP_LABELS[g] for g, w in GROUP_W.items() if k in w]
        if len(who) < len(GROUP_W):
            rng += " · " + ", ".join(who)
        out.append(MetricDef(key=k, label=lb, weight=rng))
    return out


@router.get("/page", response_model=KpiAchievementOut)
def kpi_achievement_page(
    year_month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
    weeks: str | None = Query(None, description="CSV week_key; пусто = все недели месяца"),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shop_types: str | None = Query(None),
    store_grades: str | None = Query(None),
    cap: bool = Query(False, description="ограничивать выполнение показателя 130%"),
    target_basis: str = Query(
        "month",
        pattern="^(month|loaded)$",
        description="база таргета: month — весь месяц (выполнение месячного плана), "
                    "loaded — только недели с загруженными продажами",
    ),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> KpiAchievementOut:
    # RM/BA видят выполнение своего скоупа всегда (с 16 окт 2026), остальные — по флагу.
    staff_ok = user.role == "manager" and user.position in (None, "RM", "BA")
    if user.role != "admin" and not user.can_view_kpi_achievement and not staff_ok:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет доступа к выполнению KPI")
    return compute_kpi(
        # Не-админам — только с октября 2026 (новая схема); старые месяцы скрыты.
        db, min_month=None if user.role == "admin" else STAFF_MIN_MONTH,
        scope_ch=[c.channel for c in user.channels],
        scope_rg=[r.region for r in user.regions], scope_city=[c.city for c in user.cities],
        year_month=year_month, weeks=weeks, channels=channels, regions=regions, cities=cities,
        shop_types=shop_types, store_grades=store_grades, cap=cap, target_basis=target_basis,
    )


def compute_kpi(
    db: Session, *, scope_ch: list[str], scope_rg: list[str], scope_city: list[str],
    scope_shop_ids: list[int] | None = None, year_month: str | None = None,
    weeks: str | None = None, channels: str | None = None, regions: str | None = None,
    cities: str | None = None, shop_types: str | None = None, store_grades: str | None = None,
    cap: bool = False, target_basis: str = "month", min_month: str | None = STAFF_MIN_MONTH,
) -> KpiAchievementOut:
    """Расчёт выполнения KPI в заданном скоупе. scope_shop_ids — только эти магазины
    (страница промоутера: его магазин). Используется и /page, и сводками на главных."""

    sel_ch = [c for c in _csv(channels) if c in scope_ch] if scope_ch else _csv(channels)
    sel_rg = [r for r in _csv(regions) if r in scope_rg] if scope_rg else _csv(regions)
    sel_city = [c for c in _csv(cities) if c in scope_city] if scope_city else _csv(cities)
    sel_types = _csv(shop_types)
    sel_grades = _csv(store_grades)

    notes: list[str] = []

    # ── месяцы с таргетами ────────────────────────────────────────────────
    m_rows = db.execute(
        select(DimDate.year, DimDate.month_number)
        .join(BonusKpiTarget, BonusKpiTarget.week_key == DimDate.week_key)
        .distinct()
    ).all()
    # До июня 2026 схема не применялась; в W22 остались легаси-таргеты первого
    # импорта — месяцы раньше BONUS_START_MONTH не показываем (как в бонусе).
    weekly_months = {
        m for y, mn in m_rows
        if (m := f"{int(y):04d}-{int(mn):02d}") >= BONUS_START_MONTH
    }
    # С сентября 2026 помагазинный план дают только на месяц — он лежит
    # в shop_month_target и на недели не раскладывается.
    monthly_months = {
        m for m in db.execute(
            select(ShopMonthTarget.year_month).distinct()
        ).scalars()
        if m >= BONUS_START_MONTH
    }
    months = sorted((m for m in weekly_months | monthly_months if not min_month or m >= min_month), reverse=True)
    max_loaded = db.execute(select(func.max(FactSalesOut.week_key))).scalar() or 0

    def _month_weeks(ym: str) -> list[int]:
        """Недели месяца. Для месяцев с недельным планом — только те, за которые
        он загружен; для месяцев с месячным планом — все недели месяца
        (таргет на них не разложен, но факт берём по неделям)."""
        y, mn = int(ym[:4]), int(ym[5:7])
        q = select(DimDate.week_key).where(
            DimDate.year == y, DimDate.month_number == mn
        )
        if ym not in monthly_months:
            q = q.join(BonusKpiTarget, BonusKpiTarget.week_key == DimDate.week_key)
        return [
            int(w) for w in db.execute(q.distinct().order_by(DimDate.week_key)).scalars()
        ]

    ym = year_month if year_month in months else None
    if ym is None:
        # По умолчанию — последний месяц, где есть таргеты и залитые продажи; месяц
        # с месячным планом показываем и без продаж, как только кончилась его первая
        # неделя (05.11.2026: «со след недели все должны видеть таргеты за ноябрь»).
        today = datetime.now(ZoneInfo("Asia/Almaty")).date()

        def _started(m: str) -> bool:
            if m not in monthly_months:
                return False
            first_end = db.execute(select(func.min(DimDate.week_end)).where(
                DimDate.year == int(m[:4]), DimDate.month_number == int(m[5:7]))).scalar()
            return first_end is not None and today > first_end

        ym = next(
            (m for m in months
             if any(w <= max_loaded for w in _month_weeks(m)) or _started(m)),
            months[0] if months else None,
        )

    empty = Row(
        key="all", shops=0,
        ttl_tc=_metric(0, 0), n600=_metric(0, 0),
        n600lite=_metric(0, 0), n400z9d=_metric(0, 0), kpi_pct=None,
    )
    if ym is None:
        return KpiAchievementOut(
            year_month=None, available_months=[], month_label=None,
            week_keys=[], month_week_keys=[], target_weeks=[],
            target_basis=target_basis, available_weeks=[], capped=cap,
            overall=empty, by_channel=[], by_region=[], by_city=[], by_shop=[],
            trend=[], channels=[], regions=[], cities=[], shop_types=[],
            store_grades=[], notes=["Нет загруженных KPI-таргетов"],
        )

    monthly = ym in monthly_months
    month_weeks = _month_weeks(ym)
    loaded_weeks = [w for w in month_weeks if w <= max_loaded]
    # При месячном таргете выбор недель бессмыслен (плана на неделю нет) — игнорируем.
    picked_weeks = [] if monthly else [w for w in _parse_ints(weeks) if w in loaded_weeks]
    # Недели, с которых берём ФАКТ (только с загруженными продажами).
    sel_weeks = picked_weeks or loaded_weeks
    # Недели, за которые берём ТАРГЕТ. По умолчанию — весь месяц: показываем
    # выполнение месячного плана нарастающим итогом, а не «за прошедшую неделю».
    # Если недели выбраны руками — считаем строго по ним (иначе фильтр бессмыслен).
    by_month = monthly or (target_basis == "month" and not picked_weeks)
    tgt_weeks = month_weeks if by_month else sel_weeks

    if monthly:
        notes.append(
            "Таргет за этот месяц задан на месяц целиком (без разбивки по неделям): "
            "выбор недели и недельный тренд недоступны, факт берётся за все недели "
            "месяца с загруженными продажами."
        )

    if not loaded_weeks:
        have = "есть месячный таргет" if monthly else f"есть таргеты ({len(month_weeks)} нед.)"
        notes.append(
            f"За {ym} {have}, но продажи ещё не загружены "
            f"(последняя залитая неделя — {_week_label(max_loaded)})."
        )
    elif len(loaded_weeks) < len(month_weeks):
        miss = ", ".join(_week_label(w) for w in month_weeks if w > max_loaded)
        if by_month:
            notes.append(
                f"Месяц не закрыт: продажи есть за {len(loaded_weeks)} из "
                f"{len(month_weeks)} недель (нет {miss}), а таргет — за ВЕСЬ месяц — "
                f"это выполнение месячного плана на сегодня, а не итог месяца."
            )
        else:
            notes.append(
                f"Таргет взят только за недели с продажами ({len(sel_weeks)} из "
                f"{len(month_weeks)}); недели без продаж ({miss}) не учтены."
            )

    notes.append(
        "В таблице магазинов выполнение показателя выше 100% не показывается: "
        "перевыполнение по магазину не засчитывается. Итоги по каналам, городам "
        "и регионам считаются как Σфакт / Σтаргет и потолком не режутся."
    )

    # ── фильтры по магазинам (скоуп всегда) ───────────────────────────────
    def shop_where(exclude: set[str] = frozenset()):
        w = []
        if scope_shop_ids is not None:
            w.append(DimShop.id.in_(scope_shop_ids or [-1]))
        if scope_ch:
            w.append(DimShop.channel.in_(scope_ch))
        if scope_rg:
            w.append(DimShop.region.in_(scope_rg))
        if scope_city:
            w.append(DimShop.city.in_(scope_city))
        if "channel" not in exclude and sel_ch:
            w.append(DimShop.channel.in_(sel_ch))
        if "region" not in exclude and sel_rg:
            w.append(DimShop.region.in_(sel_rg))
        if "city" not in exclude and sel_city:
            w.append(DimShop.city.in_(sel_city))
        if "type" not in exclude and sel_types:
            w.append(DimShop.type.in_(sel_types))
        if "grade" not in exclude and sel_grades:
            w.append(DimShop.store_grade.in_(sel_grades))
        return w

    # Таргет-таблица месяца: недельная (до августа 2026) или месячная (с сентября).
    Tgt = ShopMonthTarget if monthly else BonusKpiTarget
    shop_join = and_(DimShop.name == Tgt.store_name,
                     DimShop.channel == Tgt.channel)
    tgt_scope = (
        [Tgt.year_month == ym] if monthly
        else [Tgt.week_key.in_(tgt_weeks or [-1])]
    )
    # Схема с октября 2026: в месячном плане заполнен kpi_group (тип магазина).
    # Магазины без группы (JMKT, склады) в выполнении не участвуют.
    series = monthly and db.execute(
        select(func.count()).select_from(ShopMonthTarget)
        .where(ShopMonthTarget.year_month == ym, ShopMonthTarget.kpi_group.is_not(None))
    ).scalar_one() > 0
    if series:
        tgt_scope.append(ShopMonthTarget.kpi_group.is_not(None))
        notes.append(
            "Схема с октября 2026: показатели TTL TC, N600 series (N600 256/512/Pro + "
            "Lite), Z9 series (вся серия Z9, кроме Z9c Smart), AiOT, а для Mechta T — "
            "TWS и PC/Pad вместо AiOT. Веса зависят от типа магазина: Mechta T "
            "40/20/20/10/10, Mechta O и Sulpak 5 — 50/20/20/10, Sulpak 7 и TD SMKT — "
            "40/20/20/20, JMKT (штат) — 40/20/20/20. Склады не считаются."
        )
        gifts = BUNDLE_GIFT_SHORTS.get(ym)
        notes.append(
            "TWS — наушники, AiOT — наушники + часы + PC/Pad (браслеты не входят). "
            "Не считаются позиции с пометкой «подарок» и модели, которые в этом месяце "
            "идут бандлом к телефонам по промо-роадмапу (во всех сетях)"
            + (f": {', '.join(sorted(gifts))}." if gifts else ".")
            + " Показатель с выполнением ниже 70% даёт в KPI 0."
        )
    keys = [k for k, _ in (SERIES_DEFS if series else LEGACY_DEFS)]

    # ── таргеты по (магазин, неделя) ──────────────────────────────────────
    # При месячном плане недели у таргета нет: week = 0, одна запись на магазин.
    tgt_week_col = func.cast(0, Integer) if monthly else Tgt.week_key

    def tsum(col):
        return func.sum(func.coalesce(col, 0))

    if series:
        tgt_cols = {
            "ttl_tc": tsum(Tgt.so_target), "n600s": tsum(Tgt.n600s_target),
            "z9s": tsum(Tgt.z9s_target), "aiot": tsum(Tgt.aiot_target),
            "tws": tsum(Tgt.tws_target), "pcpad": tsum(Tgt.pcpad_target),
        }
        grp_col = Tgt.kpi_group
    else:
        tgt_cols = {
            "ttl_tc": tsum(Tgt.so_target), "n600": tsum(Tgt.n600_target),
            "n600lite": tsum(Tgt.n600lite_target), "n400z9d": tsum(Tgt.n400z9d_target),
        }
        grp_col = func.cast(None, String)
    tgt_rows = db.execute(
        select(
            Tgt.channel, Tgt.store_name, tgt_week_col,
            DimShop.region, DimShop.city, DimShop.store_grade, grp_col,
            *tgt_cols.values(),
        )
        .join(DimShop, shop_join)
        .where(*tgt_scope, *shop_where())
        .group_by(
            Tgt.channel, Tgt.store_name, tgt_week_col,
            DimShop.region, DimShop.city, DimShop.store_grade, grp_col,
        )
    ).all()

    # ── факт продаж по (магазин, неделя) ──────────────────────────────────
    ns = func.lower(func.regexp_replace(func.coalesce(DimDevice.short, ""), r"\s+", "", "g"))
    is_tc = DimDevice.product == TC_PRODUCT
    # Подарок = модель, которая в этом месяце идёт бандлом к телефону по роадмапу.
    bundle = sorted(BUNDLE_GIFT_SHORTS.get(ym, frozenset()))
    not_bundle = ~ns.in_(bundle) if bundle else (ns == ns)

    def build_cols(T) -> dict:
        """Σ штук по категориям показателей; T — FactSalesOut (факт) или
        FactStock (сток) — правила категорий одни и те же."""
        qty = T.qty
        # Наушники для TWS/AiOT: только Product=Headphones и без пометки
        # «(подарок)» в названии (решение владельца 14.10.2026 — позиции Мечты
        # с «(подарок)» в AiOT не считаем, даже если файл таргетов их считает).
        headphone = and_(
            DimDevice.product == "Headphones",
            ~T.device_name.ilike("%подар%"),
        )

        watch = and_(
            DimDevice.product.in_(SERIES_WATCH_PRODUCTS),
            ~T.device_name.ilike("%подар%"),
        )

        def qsum(cond):
            return func.sum(case((cond, qty), else_=0))

        tc_filter = or_(
            DimDevice.product == TC_PRODUCT,
            and_(
                DimDevice.product.is_(None),
                or_(T.device_name.ilike("Телефон сотовый%"),
                    T.device_name.ilike("Смартфон%")),
            ),
        )
        cols = {"ttl_tc": qsum(tc_filter)}
        if series:
            extra = sorted(n600s_extra(ym))
            n600s_cond = or_(ns.like("n600%"), ns.in_(extra)) if extra else ns.like("n600%")
            cols.update({
                # N600 series = N600 256/512/Pro + N600 Lite (+ Prime 7/7 Pro с ноября 2026)
                "n600s": qsum(and_(is_tc, n600s_cond)),
                # Z9 series = вся серия Z9, кроме Z9c Smart
                "z9s": qsum(and_(is_tc, ns.like("z9%"), ns != "x9csmart")),
                # TWS = наушники + часы (Mechta T, решение 04.11.2026), кроме
                # моделей-бандлов месяца и «(подарок)»; AiOT = TWS + PC/Pad.
                "aiot": qsum(or_(and_(or_(headphone, watch), not_bundle),
                                 DimDevice.product.in_(SERIES_PCPAD_PRODUCTS))),
                "tws": qsum(and_(or_(headphone, watch), not_bundle)),
                "pcpad": qsum(DimDevice.product.in_(SERIES_PCPAD_PRODUCTS)),
            })
        else:
            cols.update({
                "n600": qsum(and_(ns.like("n600%"), ns != "n600lite")),
                "n600lite": qsum(ns == "n600lite"),
                "n400z9d": qsum(and_(or_(ns.like("n400%"), ns.like("z9d%")),
                                     ns != "n400lite")),
            })
        return cols

    fact_cols = build_cols(FactSalesOut)
    fact_join = and_(DimShop.name == FactSalesOut.shop_name,
                     DimShop.channel == FactSalesOut.channel)
    fact_rows = db.execute(
        select(
            FactSalesOut.channel, FactSalesOut.shop_name, FactSalesOut.week_key,
            *fact_cols.values(),
        )
        .select_from(FactSalesOut)
        .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .join(DimShop, fact_join)
        .where(FactSalesOut.week_key.in_(sel_weeks or [-1]), *shop_where())
        .group_by(FactSalesOut.channel, FactSalesOut.shop_name, FactSalesOut.week_key)
    ).all()
    actual: dict[tuple[str, str, int], dict[str, float]] = {}
    for ch, sn, wk, *vals in fact_rows:
        # При месячном таргете факт сворачиваем на один ключ магазина (week 0).
        acc = actual.setdefault((ch, sn, 0 if monthly else int(wk)), {})
        for k, v in zip(fact_cols, vals):
            acc[k] = acc.get(k, 0.0) + float(v or 0)

    # ── сток: снимок на конец последней загруженной недели периода ─────────
    stock_wk = db.execute(
        select(func.max(FactStock.week_key)).where(FactStock.week_key.in_(sel_weeks or [-1]))
    ).scalar()
    stock_map: dict[tuple[str, str], dict[str, float]] = {}
    if stock_wk:
        stock_cols = build_cols(FactStock)
        for ch, sn, *vals in db.execute(
            select(FactStock.channel, FactStock.shop_name, *stock_cols.values())
            .select_from(FactStock)
            .outerjoin(DimDevice, DimDevice.model == FactStock.device_name)
            .join(DimShop, and_(DimShop.name == FactStock.shop_name,
                                DimShop.channel == FactStock.channel))
            .where(FactStock.week_key == stock_wk, *shop_where())
            .group_by(FactStock.channel, FactStock.shop_name)
        ).all():
            stock_map[(ch, sn)] = {k: max(float(v or 0), 0.0) for k, v in zip(stock_cols, vals)}

    # ── темп продаж для WOS: последние до 4 недель с продажами по сток-неделю ──
    rate_wks: list[int] = []
    rate_map: dict[tuple[str, str], dict[str, float]] = {}
    if stock_wk:
        rate_wks = sorted(int(w) for w in db.execute(
            select(FactSalesOut.week_key).where(FactSalesOut.week_key <= stock_wk)
            .distinct().order_by(FactSalesOut.week_key.desc()).limit(4)
        ).scalars())
        rate_cols = build_cols(FactSalesOut)
        for ch, sn, *vals in db.execute(
            select(FactSalesOut.channel, FactSalesOut.shop_name, *rate_cols.values())
            .select_from(FactSalesOut)
            .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
            .join(DimShop, fact_join)
            .where(FactSalesOut.week_key.in_(rate_wks or [-1]), *shop_where())
            .group_by(FactSalesOut.channel, FactSalesOut.shop_name)
        ).all():
            rate_map[(ch, sn)] = {
                k: max(float(v or 0), 0.0) / len(rate_wks) for k, v in zip(rate_cols, vals)
            }

    # Записи «магазин × неделя»: таргет — из таблицы таргетов, факт — из продаж.
    items: list[dict] = []
    for ch, sn, wk, rg, ct, gr, kg, *tvals in tgt_rows:
        a = actual.get((ch, sn, int(wk)), {})
        it = {
            "channel": ch, "shop": sn, "week": int(wk),
            "region": rg, "city": ct, "grade": gr, "kpi_group": kg,
            "w": GROUP_W.get(kg) if series else LEGACY_W,
        }
        shop_stock = stock_map.get((ch, sn), {})
        for k, t in zip(tgt_cols, tvals):
            # В схеме с октября показатель, которого нет в наборе магазина (AiOT у
            # Mechta T, TWS и PC/Pad у остальных), не учитываем ни в таргете, ни в
            # факте — иначе в итогах факт без таргета раздувал бы процент.
            off = series and k not in it["w"]
            it[f"{k}_t"] = 0.0 if off else float(t or 0)
            it[f"{k}_a"] = 0.0 if off else a.get(k, 0.0)
        # сток — только по показателям из набора магазина (как таргет/факт)
        it["s"] = {
            k: shop_stock.get(k, 0.0) for k in tgt_cols
            if not (series and k not in it["w"])
        }
        shop_rate = rate_map.get((ch, sn), {})
        it["r"] = {k: shop_rate.get(k, 0.0) for k in it["s"]}
        items.append(it)

    def group(field: str, label_none: str = "—") -> dict[str, list[dict]]:
        out: dict[str, list[dict]] = {}
        for it in items:
            out.setdefault(str(it[field] or label_none), []).append(it)
        return out

    overall = _agg_row("Итого", items, cap, keys) if items else empty
    by_channel = [
        _agg_row(k, v, cap, keys, channel=k) for k, v in sorted(group("channel").items())
    ]
    by_region = [
        _agg_row(k, v, cap, keys, region=k) for k, v in sorted(group("region").items())
    ]
    by_city = [
        _agg_row(k, v, cap, keys, city=k,
                 region=next((i["region"] for i in v if i["region"]), None))
        for k, v in sorted(group("city").items())
    ]

    by_shop: list[Row] = []
    shop_groups: dict[tuple[str, str], list[dict]] = {}
    for it in items:
        shop_groups.setdefault((it["channel"], it["shop"]), []).append(it)
    for (ch, sn), v in shop_groups.items():
        by_shop.append(_agg_row(
            sn, v, cap, keys, clip_shop=True, channel=ch,
            region=v[0]["region"], city=v[0]["city"], grade=v[0]["grade"],
            kpi_group=v[0]["kpi_group"],
        ))
    by_shop.sort(key=lambda r: (r.kpi_pct is None, r.kpi_pct or 0))

    # Тренд — только по неделям с загруженными продажами (иначе «будущие» недели
    # месяца дали бы нули при базе таргета «весь месяц»). Здесь всегда неделя
    # против её собственного таргета.
    loaded_set = set(sel_weeks)
    trend: list[TrendPoint] = []
    for wk in sorted({i["week"] for i in items} & loaded_set):
        v = [i for i in items if i["week"] == wk]
        r = _agg_row(_week_label(wk), v, cap, keys)
        trend.append(TrendPoint(
            week_key=wk, label=_week_label(wk),
            ttl_tc=r.ttl_tc, n600=r.n600, n600lite=r.n600lite,
            n400z9d=r.n400z9d, kpi_pct=r.kpi_pct,
        ))

    # каскадные списки фильтров (по магазинам, у которых есть таргеты за месяц)
    def opt_list(col, exclude: str) -> list[str]:
        return [v for v in db.execute(
            select(col)
            .select_from(Tgt)
            .join(DimShop, shop_join)
            .where(
                *(tgt_scope if monthly
                  else [Tgt.week_key.in_(month_weeks or [-1])]),
                col.is_not(None),
                *shop_where({exclude}),
            )
            .distinct().order_by(col)
        ).scalars() if v]

    return KpiAchievementOut(
        year_month=ym,
        available_months=months,
        month_label=f"{_MONTH_NAMES[int(ym[5:7])]} {ym[:4]}",
        week_keys=sel_weeks,
        month_week_keys=month_weeks,
        target_weeks=tgt_weeks,
        target_basis="month" if by_month else "loaded",
        monthly_target=monthly,
        stock_week=_week_label(stock_wk) if stock_wk else None,
        rate_weeks=[_week_label(w) for w in rate_wks],
        series_scheme=series,
        metric_defs=_metric_defs(series),
        available_weeks=(
            [] if monthly
            else [{"week_key": w, "label": _week_label(w)} for w in loaded_weeks]
        ),
        capped=True,
        overall=overall,
        by_channel=by_channel,
        by_region=by_region,
        by_city=by_city,
        by_shop=by_shop,
        trend=trend,
        channels=opt_list(DimShop.channel, "channel"),
        regions=opt_list(DimShop.region, "region"),
        cities=opt_list(DimShop.city, "city"),
        shop_types=opt_list(DimShop.type, "type"),
        store_grades=opt_list(DimShop.store_grade, "grade"),
        notes=notes,
    )
