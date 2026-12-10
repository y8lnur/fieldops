"""Endpoints для самого промоутера (role=promoter).

В отличие от /api/admin/promoters/* (где admin управляет реестром), здесь
запросы делает САМ промоутер про себя — получает свой scorecard.
"""
from __future__ import annotations

import re
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import and_, distinct, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.auth.deps import get_current_user
from app.db.models import (
    BonusDevicePrice,
    BonusGrid,
    BonusGridRate,
    BonusKpiTarget,
    DimDate,
    DimDevice,
    DimPromoter,
    DimShop,
    FactCheckin,
    FactIHS,
    FactJmktSale,
    FactPromoter,
    FactPromoterStatus,
    FactSalesOut,
    FactStock,
    FactStoreSoManual,
    PromoterAssignment,
    ShopMonthTarget,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/promoter", tags=["promoter-self"])

DEFAULT_PRODUCT = "TC"

# AIoT / PC&Tab по схеме входят в бонус (Targets & scheme: AIoT 1–3%, PC&Tab 3%),
# но точные ставки ещё не утверждены — пока показываем «скоро», сумму не считаем.
# Категории берём из dim_devices.product.
_AIOT_PRODUCTS = {"Headphones", "Watches", "Watch", "Band", "Speaker"}
_PCTAB_PRODUCTS = {"PC", "Pad"}

# Бонусная схема применяется только с этого месяца (включительно). Май и
# раньше — не показываем (период плана ≠ календарный месяц, см. bonus memory).
BONUS_START_MONTH = "2026-06"

# С этого месяца — новая формула KPI (4 компонента 40/20/20/20 с N400/Z9d,
# лист Scheme файла таргетов). Месяцы раньше считаются по старой (SO 40 + KM 60).
KPI_V2_START_MONTH = "2026-07"

# «130% максимальное перевыполнение» — выполнение каждого KPI-показателя
# обрезается до этого потолка перед усреднением (июльская схема).
KPI_MAX_ACH = 1.30

# С августа 2026 схема (лист `Scheme`, блок «Без перевыполнений»): потолок
# выполнения показателя — 100%, а KPI-коэффициент бинарный: <70% → 0, иначе 1.0
# (надбавок 1.1/1.2 больше нет). Июль и раньше считаются по-старому.
KPI_V3_START_MONTH = "2026-08"
KPI_V3_MAX_ACH = 1.00

# С октября 2026 — схема файла «Targets & achievements October final.xlsx»
# (лист Scheme). Условия прошлых месяцев к ней НЕ применяются:
#  • таргет магазина месячный (shop_month_target), показатели TTL TC / N600 series /
#    Z9 series / AiOT (у Mechta T вместо AiOT — TWS и PC/Pad), веса по типу магазина
#    (kpi_group: T / O5 / S7, см. kpi_achievement.GROUP_W);
#  • KPI считается как в файле (колонки «October %», сверено по 116 магазинам):
#    показатель с выполнением ниже 70% даёт 0, иначе вес × выполнение; веса не
#    перенормируются; таргет — на весь месяц. Надпись «Максимальное перевыполнение
#    130%» в листе Scheme в итоговом проценте файла не применяется — и у нас тоже;
#  • FIX + BAZA × KPI: KPI 0–69% → бонус 0, 70%+ → база целиком (коэф. 1.0);
#  • AIoT «кроме подарочных»: подарки (Product=Gift и модели-бандлы месяца по
#    промо-роадмапу) не входят ни в базу, ни в факт AiOT/TWS.
KPI_SERIES_MIN = 0.70


def _week_label(wk: int) -> str:
    y, w = wk // 100, wk % 100
    return f"{y}-W{w:02d}"


# ── Schemas ────────────────────────────────────────────────────────────


class ShopInfo(BaseModel):
    id: int | None
    name: str | None
    channel: str | None
    region: str | None
    city: str | None
    type: str | None
    store_grade: str | None


class PromoterInfo(BaseModel):
    id: int
    full_name: str
    channel: str
    promoter_type: str
    hired_at: date | None
    weekly_dayoff: int | None
    phone: str | None
    email: str | None


class WeekPoint(BaseModel):
    week_key: int
    label: str
    sales: int
    stock: int
    ihs_pct: float | None
    promoter_count: int | None
    status: str | None


class CurrentWeekKpi(BaseModel):
    week_key: int
    label: str
    sales: int
    sales_wow_pct: float | None
    stock: int
    ihs_pct: float | None
    ihs_wow_pp: float | None  # percentage points (не процент!)
    status: str | None


class MeResponse(BaseModel):
    promoter: PromoterInfo
    shop: ShopInfo
    has_assignment: bool
    needs_manual_match: bool
    raw_shop_label: str | None
    current: CurrentWeekKpi | None
    trend: list[WeekPoint]  # 4-6 weeks


# ── Endpoint ───────────────────────────────────────────────────────────


@router.get("/me", response_model=MeResponse)
def me(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MeResponse:
    """Scorecard для текущего юзера-промоутера. 401/403 если роль не promoter."""
    if user.role != "promoter":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Эта страница доступна только промоутерам",
        )

    promoter = db.execute(
        select(DimPromoter).where(DimPromoter.user_id == user.id)
    ).scalar_one_or_none()
    if promoter is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "Промоутер не найден (учётка не привязана к dim_promoters)",
        )

    pinfo = PromoterInfo(
        id=promoter.id,
        full_name=promoter.full_name,
        channel=promoter.channel,
        promoter_type=promoter.promoter_type,
        hired_at=promoter.hired_at,
        weekly_dayoff=promoter.weekly_dayoff,
        phone=promoter.phone,
        email=promoter.email,
    )

    # Current assignment
    current_a = db.execute(
        select(PromoterAssignment)
        .where(
            PromoterAssignment.promoter_id == promoter.id,
            PromoterAssignment.valid_to.is_(None),
        )
        .order_by(PromoterAssignment.valid_from.desc())
    ).scalars().first()

    if current_a is None or current_a.shop_id is None:
        # Нет назначения — возвращаем пустой scorecard
        return MeResponse(
            promoter=pinfo,
            shop=ShopInfo(
                id=None,
                name=current_a.raw_shop_label if current_a else None,
                channel=promoter.channel,
                region=None,
                city=None,
                type=None,
                store_grade=None,
            ),
            has_assignment=current_a is not None,
            needs_manual_match=bool(current_a and current_a.needs_manual_match),
            raw_shop_label=current_a.raw_shop_label if current_a else None,
            current=None,
            trend=[],
        )

    shop = db.get(DimShop, current_a.shop_id)
    if shop is None:
        raise HTTPException(500, "Магазин промоутера не найден в dim_shops")

    sinfo = ShopInfo(
        id=shop.id,
        name=shop.name,
        channel=shop.channel,
        region=shop.region,
        city=shop.city,
        type=shop.type,
        store_grade=shop.store_grade,
    )

    # Доступные недели — последние 6 из fact_sales_out для этого канала
    weeks = db.execute(
        select(distinct(DimDate.week_key))
        .where(DimDate.week_key.in_(select(FactSalesOut.week_key).distinct()))
        .order_by(DimDate.week_key.desc())
        .limit(6)
    ).scalars().all()
    weeks = sorted(weeks)  # asc

    if not weeks:
        return MeResponse(
            promoter=pinfo,
            shop=sinfo,
            has_assignment=True,
            needs_manual_match=False,
            raw_shop_label=None,
            current=None,
            trend=[],
        )

    # Nova TC sales — те же правила что и на /productivity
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
    sales_rows = db.execute(
        select(FactSalesOut.week_key, func.sum(FactSalesOut.qty))
        .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .where(
            FactSalesOut.shop_name == shop.name,
            FactSalesOut.channel == shop.channel,
            FactSalesOut.week_key.in_(weeks),
            tc_filter,
        )
        .group_by(FactSalesOut.week_key)
    ).all()
    sales_by_week = {int(r[0]): int(r[1] or 0) for r in sales_rows}

    stock_rows = db.execute(
        select(FactStock.week_key, func.sum(FactStock.qty))
        .where(
            FactStock.shop_name == shop.name,
            FactStock.channel == shop.channel,
            FactStock.week_key.in_(weeks),
        )
        .group_by(FactStock.week_key)
    ).all()
    stock_by_week = {int(r[0]): int(r[1] or 0) for r in stock_rows}

    ihs_rows = db.execute(
        select(FactIHS.week_key, FactIHS.share_pct)
        .where(
            FactIHS.shop_name == shop.name,
            FactIHS.channel == shop.channel,
            FactIHS.week_key.in_(weeks),
        )
    ).all()
    # share_pct хранится как доля 0..1 → в проценты для UI (как на IHS-странице).
    ihs_by_week = {
        int(r[0]): float(r[1]) * 100 if r[1] is not None else None
        for r in ihs_rows
    }

    prom_rows = db.execute(
        select(FactPromoter.week_key, FactPromoter.promoter_count, FactPromoter.status)
        .where(
            FactPromoter.shop_name == shop.name,
            FactPromoter.channel == shop.channel,
            FactPromoter.week_key.in_(weeks),
        )
    ).all()
    prom_by_week: dict[int, tuple[int | None, str | None]] = {
        int(r[0]): (int(r[1]) if r[1] is not None else None, r[2]) for r in prom_rows
    }

    trend: list[WeekPoint] = []
    for wk in weeks:
        pc, status_s = prom_by_week.get(wk, (None, None))
        trend.append(
            WeekPoint(
                week_key=wk,
                label=_week_label(wk),
                sales=sales_by_week.get(wk, 0),
                stock=stock_by_week.get(wk, 0),
                ihs_pct=ihs_by_week.get(wk),
                promoter_count=pc,
                status=status_s,
            )
        )

    # Current = последняя неделя; WoW = vs предпоследней
    last_wk = weeks[-1]
    prev_wk = weeks[-2] if len(weeks) >= 2 else None
    cur_sales = sales_by_week.get(last_wk, 0)
    prev_sales = sales_by_week.get(prev_wk, 0) if prev_wk else 0
    sales_wow_pct: float | None = None
    if prev_wk and prev_sales > 0:
        sales_wow_pct = round((cur_sales - prev_sales) / prev_sales * 100, 1)

    cur_ihs = ihs_by_week.get(last_wk)
    prev_ihs = ihs_by_week.get(prev_wk) if prev_wk else None
    ihs_wow_pp: float | None = None
    if cur_ihs is not None and prev_ihs is not None:
        ihs_wow_pp = round(cur_ihs - prev_ihs, 1)  # percentage points

    cur_pc, cur_status = prom_by_week.get(last_wk, (None, None))

    current = CurrentWeekKpi(
        week_key=last_wk,
        label=_week_label(last_wk),
        sales=cur_sales,
        sales_wow_pct=sales_wow_pct,
        stock=stock_by_week.get(last_wk, 0),
        ihs_pct=cur_ihs,
        ihs_wow_pp=ihs_wow_pp,
        status=cur_status,
    )

    return MeResponse(
        promoter=pinfo,
        shop=sinfo,
        has_assignment=True,
        needs_manual_match=False,
        raw_shop_label=None,
        current=current,
        trend=trend,
    )


# ── Bonus (SMKT, оценка с продаж) ────────────────────────────────────────
# Бонус = Σ_неделя Σ_девайс units[short,week] × price(канал,short,дата) × pct[short,grade].
# price — промо-цена из промоплана (bonus_device_price, с датами; канал → MM
# fallback; если цены нет — reference rate_kzt из сетки). pct — грейд-% из
# Bonus SMKT. Только SMKT. Грейд — dim_shops.store_grade (stores_classes).
# Без focus/productivity-множителей, без KPI, без фикс-оклада.


def _norm_short(s: object) -> str:
    """Ключ матчинга модель↔ставка: lower + без пробелов (как в импортёре)."""
    return re.sub(r"\s+", "", str(s)).lower()


class BonusLine(BaseModel):
    device_short: str
    category: str | None
    units: int
    rate_kzt: float  # эффективная ставка/шт (= price × pct, или reference)
    sum_kzt: float
    price: float | None  # промо-цена (если единая за месяц), иначе None
    source: str  # 'promo' | 'reference' | 'mixed'


class KpiComponent(BaseModel):
    actual: float
    target: float
    ach: float | None  # actual/target (None если target=0/нет)


class SeriesComponent(BaseModel):
    """Показатель KPI схемы с октября 2026 (набор зависит от типа магазина)."""
    key: str      # ttl_tc | n600s | z9s | aiot | tws | pcpad
    label: str
    weight: float
    actual: float
    target: float
    ach: float | None  # сырой факт/таргет (в KPI идёт с потолком 130%)


class KpiBreakdown(BaseModel):
    so: KpiComponent
    keymodel: KpiComponent  # N600 + N600 lite (combined) — компонент KPI (июнь)
    n600: KpiComponent
    n600lite: KpiComponent
    n400z9d: KpiComponent | None = None  # отдельный компонент с июля
    w_so: float  # вес SO/TTL TC в KPI (0.40, либо 0 если таргета нет)
    w_keymodel: float  # вес Key Model (0.60 июнь; 0 в июльской схеме)
    # Веса раздельных компонентов (июльская схема 40/20/20/20; 0 в июне):
    w_n600: float = 0.0
    w_n600lite: float = 0.0
    w_n400z9d: float = 0.0
    # Схема с октября 2026: показатели и веса магазина (иначе пусто)
    components: list[SeriesComponent] = []
    kpi_group: str | None = None   # T | O5 | S7
    kpi_group_label: str | None = None


class KpiWeek(BaseModel):
    """Выполнение и таргеты за одну неделю месяца (для понедельного разреза)."""
    week_key: int
    label: str
    so: KpiComponent
    n600: KpiComponent
    n600lite: KpiComponent
    n400z9d: KpiComponent | None = None  # отдельный компонент с июля
    overall_pct: float | None  # общий % выполнения за неделю (та же формула KPI)
    worked: bool  # работал ли промоутер на этой неделе (иначе база за неё = 0)


class WeekBase(BaseModel):
    """Понедельная база (доля промоутера, до KPI-коэффициента)."""
    week_key: int
    label: str
    base_kzt: float
    worked: bool


class PendingCategory(BaseModel):
    """Категория, которая по схеме входит в бонус, но ставки ещё не заданы.
    Показываем диапазон и число штук, сумму НЕ считаем («скоро»)."""
    key: str           # 'aiot' | 'pctab'
    label: str
    rate_hint: str     # '1–3%' / '3%'
    units: int


class BonusResponse(BaseModel):
    year_month: str | None
    available_months: list[str]
    promoter_type: str
    # ok | not_smkt | no_assignment | no_grid | no_grade | no_sales
    status: str
    grade_used: str | None
    shop_name: str | None
    # total_kzt = база × KPI-коэффициент; base_total_kzt — база до коэффициента.
    # Если в магазине несколько промоутеров — база/итог = доля магазина ÷ N.
    total_kzt: float
    base_total_kzt: float
    shop_base_kzt: float        # полная база магазина (до деления на промиков)
    promoter_share_count: int   # на сколько промоутеров делится (N, ≥1)
    kpi_pct: float | None       # KPI-достижение в % (None если таргетов нет)
    coefficient: float          # применённый коэффициент (0 / 1.0 / 1.1 / 1.2)
    kpi_available: bool          # были ли таргеты за месяц
    # На сколько % урезан месячный таргет из-за непроработанных недель (по доле
    # этих недель в продажах рынка). None если урезания не было / нет KPI.
    target_reduction_pct: float | None
    kpi_breakdown: KpiBreakdown | None
    kpi_weeks: list[KpiWeek]     # понедельный разрез выполнения/таргетов
    week_base: list[WeekBase]    # понедельная база (доля промоутера, до coef)
    unrated_units: int  # проданные шт устройств без ставки (для прозрачности)
    # AIoT/PC&Tab — входят в схему, но ставки ещё не заданы (показываем «скоро»)
    pending_categories: list[PendingCategory]
    notes: list[str]  # пометки-контекст (2 промика / больничный / отметки)
    lines: list[BonusLine]


def _shop_context_notes(db, promoter, shop, weeks, ym, share_n=1):
    """Пометки с пояснением: несколько промиков, больничный/отпуск/вакансия,
    отработанные дни по чек-инам. Влияют на трактовку бонуса, поэтому показываем.

    share_n — на сколько промоутеров делится база (по реестру назначений)."""
    notes: list[str] = []
    fp = db.execute(
        select(FactPromoter.promoter_count, FactPromoter.status).where(
            FactPromoter.shop_name == shop.name,
            FactPromoter.channel == shop.channel,
            FactPromoter.week_key.in_(weeks),
        )
    ).all()
    max_pc = max((int(r[0]) for r in fp if r[0] is not None), default=0)
    statuses = {r[1] for r in fp if r[1]}
    if share_n >= 2:
        notes.append(
            f"В магазине {share_n} промоутера — база и итог поделены поровну "
            f"(÷{share_n}). KPI считается по продажам всего магазина."
        )
    elif max_pc >= 2:
        # Отчёты говорят о нескольких промиках, но в реестре закреплён один —
        # база не делится; это может быть незаведённое назначение.
        notes.append(
            f"По отчётам в магазине {max_pc} промоутера, но в реестре закреплён "
            f"один — база не делится. Проверьте назначения у RM."
        )
    if "sick_leave" in statuses:
        notes.append("В части периода отмечен больничный.")
    if "vacation" in statuses:
        notes.append("В части периода отмечен отпуск.")
    if "vacancy" in statuses:
        notes.append("Часть периода магазин был без промоутера (вакансия).")
    if "absent" in statuses:
        notes.append("В части периода промоутер не работал (меньше 4 дней с отметкой).")
    y, m = int(ym[:4]), int(ym[5:7])
    wd = db.execute(
        select(func.count(func.distinct(FactCheckin.checkin_date))).where(
            FactCheckin.promoter_id == promoter.id,
            func.extract("year", FactCheckin.checkin_date) == y,
            func.extract("month", FactCheckin.checkin_date) == m,
        )
    ).scalar() or 0
    if wd:
        notes.append(f"Отработано дней по отметкам (чек-ины): {int(wd)}.")
    return notes


def _market_share_by_week(db: Session, weeks: list[int]) -> dict[int, float]:
    """Доля каждой недели в продажах рынка (Store SO) Мечты (MM) + Технодома (TD).

    Store SO магазина = Nova SO / IHS-доля (как на странице IHS); где доли нет —
    ручной fallback из fact_store_so_manual. Возвращает {week_key: доля 0..1},
    нормированную по сумме переданных недель. Нужно, чтобы при пропуске недели
    урезать таргет не на ровную 1/N, а на реальную сезонную долю этой недели
    (напр. Kaspi Жума весит больше). {} если данных по рынку нет."""
    if not weeks:
        return {}
    chans = ["MM", "TD"]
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
    nova_map = {
        (s, c, int(w)): float(q or 0)
        for s, c, w, q in db.execute(
            select(
                FactSalesOut.shop_name, FactSalesOut.channel,
                FactSalesOut.week_key, func.sum(FactSalesOut.qty),
            )
            .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
            .where(
                FactSalesOut.channel.in_(chans),
                FactSalesOut.week_key.in_(weeks),
                tc_filter,
            )
            .group_by(FactSalesOut.shop_name, FactSalesOut.channel, FactSalesOut.week_key)
        ).all()
    }
    share_rows = db.execute(
        select(
            FactIHS.shop_name, FactIHS.channel, FactIHS.week_key, FactIHS.share_pct
        ).where(FactIHS.channel.in_(chans), FactIHS.week_key.in_(weeks))
    ).all()
    share_keys = {(s, c, int(w)) for s, c, w, _ in share_rows}

    by_week: dict[int, float] = {int(w): 0.0 for w in weeks}
    # 1) calculated: nova / IHS-доля
    for s, c, w, sp in share_rows:
        share = float(sp or 0)
        if share:
            by_week[int(w)] += nova_map.get((s, c, int(w)), 0.0) / share
    # 2) ручной fallback там, где IHS-доли нет
    for s, c, w, so in db.execute(
        select(
            FactStoreSoManual.shop_name, FactStoreSoManual.channel,
            FactStoreSoManual.week_key, FactStoreSoManual.store_so,
        ).where(FactStoreSoManual.channel.in_(chans), FactStoreSoManual.week_key.in_(weeks))
    ).all():
        if (s, c, int(w)) in share_keys:
            continue
        by_week[int(w)] += float(so or 0)

    total = sum(by_week.values())
    if total <= 0:
        return {}
    return {w: v / total for w, v in by_week.items()}


def _smkt_grid_months(db: Session) -> list[str]:
    """Месяцы с grade-aware SMKT-сеткой (есть ставки со store_grade), desc."""
    rows = db.execute(
        select(distinct(BonusGrid.year_month))
        .join(BonusGridRate, BonusGridRate.grid_id == BonusGrid.id)
        .where(
            BonusGridRate.store_grade.is_not(None),
            BonusGrid.year_month >= BONUS_START_MONTH,  # схема — только с июня
        )
        .order_by(BonusGrid.year_month.desc())
    ).scalars().all()
    return list(rows)


@router.get("/me/bonus", response_model=BonusResponse)
def me_bonus(
    year_month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BonusResponse:
    """Оценка бонуса промоутера за месяц (см. блок выше). 403 если не promoter."""
    if user.role != "promoter":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Эта страница доступна только промоутерам"
        )
    if not settings.promoter_bonus_visible:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Бонус промоутерам не показывается")
    promoter = db.execute(
        select(DimPromoter).where(DimPromoter.user_id == user.id)
    ).scalar_one_or_none()
    if promoter is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "Промоутер не найден (учётка не привязана к dim_promoters)",
        )

    months = _smkt_grid_months(db)
    ym = year_month or (months[0] if months else None)
    return compute_promoter_bonus(db, promoter, ym, months)


def _series_bonus(
    db: Session, resp, tgt: ShopMonthTarget, shop: DimShop, sales: list,
    weeks: list[int], absent_weeks: set[int], notes: list[str], *,
    grade, lines, base_total, shop_base, share_n, unrated, week_base, pending,
    bundle_gifts: frozenset[str],
) -> "BonusResponse":
    """KPI и коэффициент по схеме с октября 2026 (лист Scheme октябрьского файла).

    Таргет месячный; пока месяц не закрыт, он берётся пропорционально неделям с
    загруженными продажами (иначе в середине месяца у всех было бы < 70%). Факт —
    за отработанные недели, таргет дополнительно урезается на долю неработанных
    недель в продажах рынка (как и раньше). Каждый показатель режется по 130%,
    KPI = Σ вес × выполнение; KPI < 70% → коэффициент 0, иначе 1.0.
    """
    from app.api.kpi_achievement import (
        GROUP_LABELS,
        GROUP_W,
        SERIES_DEFS,
        SERIES_MIN_ACH,
        n600s_extra,
    )

    max_loaded = db.execute(select(func.max(FactSalesOut.week_key))).scalar() or 0
    loaded = [w for w in sorted(weeks) if w <= max_loaded]
    if not loaded:
        notes.append("Продажи за этот месяц ещё не загружены — KPI посчитать нельзя.")
        return resp(
            "ok" if lines else "no_sales", grade=grade, shop_name=shop.name,
            total=base_total, base_total=base_total, shop_base=shop_base,
            share_count=share_n, unrated=unrated, lines=lines,
            kpi_available=False, coefficient=1.0, week_base=week_base,
            pending=pending, notes=notes,
        )
    # Как в файле таргетов: факт магазина за все недели месяца с продажами против
    # ПОЛНОГО месячного таргета (выполнение плана на сегодня), без урезаний.
    worked = loaded
    month_frac = len(loaded) / len(weeks)
    t_scale = 1.0

    # Факт по показателям за отработанные недели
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
    tc_actual = float(db.execute(
        select(func.coalesce(func.sum(FactSalesOut.qty), 0))
        .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .where(
            FactSalesOut.shop_name == shop.name,
            FactSalesOut.channel == shop.channel,
            FactSalesOut.week_key.in_(worked or [-1]),
            tc_filter,
        )
    ).scalar() or 0)
    act = {"ttl_tc": tc_actual, "n600s": 0.0, "z9s": 0.0, "aiot": 0.0, "tws": 0.0, "pcpad": 0.0}
    ws = set(worked)
    n600_more = n600s_extra(tgt.year_month)  # Prime 7 / 7 Pro с ноября 2026
    for short, product, wk, qty in sales:
        if int(wk) not in ws:
            continue
        ns = _norm_short(short)
        u = float(qty or 0)
        if product == DEFAULT_PRODUCT and (ns.startswith("n600") or ns in n600_more):
            act["n600s"] += u
        elif product == DEFAULT_PRODUCT and ns.startswith("z9") and ns != "x9csmart":
            act["z9s"] += u
        # TWS = наушники (Product=Headphones; позиции с «(подарок)» лежат в Gift и не
        # считаются — решение 14.10.2026), кроме бандлов месяца; AiOT = TWS + часы
        # (Watch/Watches, с 27.10.2026) + PC/Pad; браслеты/колонки не входят.
        headphone = product == "Headphones"
        if headphone and ns not in bundle_gifts:
            act["tws"] += u
            act["aiot"] += u
        if product in ("Watch", "Watches") and ns not in bundle_gifts:
            act["aiot"] += u
        if product in _PCTAB_PRODUCTS:
            act["pcpad"] += u
            act["aiot"] += u

    full_tgt = {
        "ttl_tc": tgt.so_target, "n600s": tgt.n600s_target, "z9s": tgt.z9s_target,
        "aiot": tgt.aiot_target, "tws": tgt.tws_target, "pcpad": tgt.pcpad_target,
    }
    weights = GROUP_W[tgt.kpi_group]
    labels = dict(SERIES_DEFS)
    comps: list[SeriesComponent] = []
    num = 0.0
    for key, w in weights.items():
        t = float(full_tgt[key] or 0) * t_scale
        a = act[key]
        ach = (a / t) if t > 0 else None
        comps.append(SeriesComponent(
            key=key, label=labels[key], weight=w, actual=round(a, 1),
            target=round(t, 1), ach=round(ach, 4) if ach is not None else None,
        ))
        # Как в файле: показатель ниже 70% (или без таргета) даёт 0, веса не
        # перенормируются.
        if ach is not None and ach >= SERIES_MIN_ACH:
            num += w * ach
    wsum = sum(weights.values())
    kpi = num / wsum if wsum > 0 else None
    coef = 1.0 if kpi is None else (0.0 if kpi < KPI_SERIES_MIN else 1.0)

    if month_frac < 1.0:
        notes.append(
            f"Месяц не закрыт: продажи загружены за {len(loaded)} из {len(weeks)} недель, "
            f"а таргет — на весь месяц (как в файле таргетов), процент растёт к концу месяца."
        )
    target_reduction_pct = None
    notes.append(
        f"Схема октября 2026 ({GROUP_LABELS[tgt.kpi_group]}), как в файле таргетов: "
        "показатель с выполнением ниже 70% даёт в KPI 0; KPI ниже 70% — бонус 0, "
        "от 70% — база целиком."
    )

    def zero() -> KpiComponent:
        return KpiComponent(actual=0, target=0, ach=None)

    by_key = {c.key: c for c in comps}
    tc = by_key["ttl_tc"]
    breakdown = KpiBreakdown(
        so=KpiComponent(actual=tc.actual, target=tc.target, ach=tc.ach),
        keymodel=zero(), n600=zero(), n600lite=zero(), n400z9d=None,
        w_so=weights.get("ttl_tc", 0.0), w_keymodel=0.0,
        components=comps, kpi_group=tgt.kpi_group,
        kpi_group_label=GROUP_LABELS[tgt.kpi_group],
    )
    return resp(
        "ok" if lines else "no_sales",
        grade=grade, shop_name=shop.name,
        total=base_total * coef, base_total=base_total, shop_base=shop_base,
        share_count=share_n, unrated=unrated, lines=lines,
        kpi_pct=round(kpi * 100, 1) if kpi is not None else None,
        coefficient=coef, kpi_available=kpi is not None,
        target_reduction_pct=target_reduction_pct,
        kpi_breakdown=breakdown, kpi_weeks=[], week_base=week_base,
        pending=pending, notes=notes,
    )


def compute_promoter_bonus(
    db: Session,
    promoter: DimPromoter,
    ym: str | None,
    months: list[str],
) -> BonusResponse:
    """Чистая калькуляция бонуса промоутера за месяц `ym`.

    Используется и в /me/bonus (сам промоутер про себя), и в админском обзоре
    бонусов всех промоутеров (`/api/admin/promoter-bonuses`). `months` —
    список доступных месяцев (для поля available_months в ответе)."""

    def resp(
        status_: str, *, grade: str | None = None, shop_name: str | None = None,
        total: float = 0.0, unrated: int = 0, lines: list[BonusLine] | None = None,
        base_total: float | None = None, shop_base: float | None = None,
        share_count: int = 1, kpi_pct: float | None = None,
        coefficient: float = 1.0, kpi_available: bool = False,
        target_reduction_pct: float | None = None,
        kpi_breakdown: KpiBreakdown | None = None,
        kpi_weeks: list[KpiWeek] | None = None,
        week_base: list[WeekBase] | None = None,
        pending: list[PendingCategory] | None = None,
        notes: list[str] | None = None,
    ) -> BonusResponse:
        return BonusResponse(
            year_month=ym,
            available_months=months,
            promoter_type=promoter.promoter_type,
            status=status_,
            grade_used=grade,
            shop_name=shop_name,
            total_kzt=round(total, 2),
            base_total_kzt=round(base_total if base_total is not None else total, 2),
            shop_base_kzt=round(
                shop_base if shop_base is not None
                else (base_total if base_total is not None else total),
                2,
            ),
            promoter_share_count=max(int(share_count), 1),
            kpi_pct=kpi_pct,
            coefficient=coefficient,
            kpi_available=kpi_available,
            target_reduction_pct=target_reduction_pct,
            kpi_breakdown=kpi_breakdown,
            kpi_weeks=kpi_weeks or [],
            week_base=week_base or [],
            unrated_units=unrated,
            pending_categories=pending or [],
            notes=notes or [],
            lines=lines or [],
        )

    if promoter.promoter_type != "SMKT":
        return resp("not_smkt")
    if ym is None or ym < BONUS_START_MONTH:
        # До июня схема не применяется (май и раньше не трогаем).
        return resp("no_grid")

    # Текущее назначение → магазин
    a = db.execute(
        select(PromoterAssignment)
        .where(
            PromoterAssignment.promoter_id == promoter.id,
            PromoterAssignment.valid_to.is_(None),
        )
        .order_by(PromoterAssignment.valid_from.desc())
    ).scalars().first()
    if a is None or a.shop_id is None:
        return resp("no_assignment")
    shop = db.get(DimShop, a.shop_id)
    if shop is None:
        return resp("no_assignment")

    grid = db.execute(
        select(BonusGrid).where(BonusGrid.year_month == ym)
    ).scalar_one_or_none()
    if grid is None:
        return resp("no_grid", shop_name=shop.name)
    if not shop.store_grade:
        return resp("no_grade", shop_name=shop.name)
    grade = shop.store_grade

    # pct-карта грейда: norm(short) -> (canonical, category, pct|None, rate_kzt_ref)
    rate_rows = db.execute(
        select(
            BonusGridRate.device_short,
            BonusGridRate.category,
            BonusGridRate.rate_kzt,
            BonusGridRate.pct,
        ).where(
            BonusGridRate.grid_id == grid.id,
            BonusGridRate.store_grade == grade,
        )
    ).all()
    pct_map = {
        _norm_short(r[0]): (
            r[0], r[1],
            float(r[3]) if r[3] is not None else None,
            float(r[2]),
        )
        for r in rate_rows
    }
    if not pct_map:
        # сетка есть, но для этого грейда ставок нет
        return resp("no_grid", grade=grade, shop_name=shop.name)

    y, m = int(ym[:4]), int(ym[5:7])
    week_rows = db.execute(
        select(DimDate.week_key, DimDate.week_start).where(
            DimDate.year == y, DimDate.month_number == m
        )
    ).all()
    if not week_rows:
        return resp("no_sales", grade=grade, shop_name=shop.name)
    week_start = {int(wk): ws for wk, ws in week_rows}
    weeks = list(week_start)

    # «Работал ли промоутер на неделе». Приоритет: per-promoter статус
    # (fact_promoter_status, который РМ ставит в prom-editor по конкретному
    # промоутеру) → иначе статус магазина (fact_promoters). Правило: не
    # работал, если статус ∈ {vacancy, sick_leave, vacation, closed}; active /
    # не заполнено → работал. За неработанную неделю продажи в базу НЕ идут.
    _ABSENT_STATUSES = {"vacancy", "sick_leave", "vacation", "closed", "absent"}
    pp_status = {
        int(wk): (st or "")
        for wk, st in db.execute(
            select(FactPromoterStatus.week_key, FactPromoterStatus.status).where(
                FactPromoterStatus.promoter_id == promoter.id,
                FactPromoterStatus.week_key.in_(weeks),
            )
        ).all()
    }
    shop_status = {
        int(wk): (st or "")
        for wk, st in db.execute(
            select(FactPromoter.week_key, FactPromoter.status).where(
                FactPromoter.shop_name == shop.name,
                FactPromoter.channel == shop.channel,
                FactPromoter.week_key.in_(weeks),
            )
        ).all()
    }
    absent_weeks = {
        w for w in weeks
        if pp_status.get(w, shop_status.get(w, "")) in _ABSENT_STATUSES
    }

    # Промо-цены: канал промоутера + MM (fallback). norm(short)->[(vf,vt,price)]
    price_channels = ["MM"] if shop.channel == "MM" else [shop.channel, "MM"]
    price_rows = db.execute(
        select(
            BonusDevicePrice.channel,
            BonusDevicePrice.device_short,
            BonusDevicePrice.valid_from,
            BonusDevicePrice.valid_to,
            BonusDevicePrice.promo_price,
        ).where(BonusDevicePrice.channel.in_(price_channels))
    ).all()
    prices: dict[str, dict[str, list]] = {}
    for ch, dshort, vf, vt, pp in price_rows:
        prices.setdefault(ch, {}).setdefault(_norm_short(dshort), []).append(
            (vf, vt, float(pp))
        )

    def _price_for(ns: str, d) -> float | None:
        if d is None:
            return None
        for ch in price_channels:
            for vf, vt, pp in prices.get(ch, {}).get(ns, []):
                if vf <= d <= vt:
                    return pp
        return None

    # Продажи по (short, week) — нужны недели, чтобы взять цену периода
    sales = db.execute(
        select(
            DimDevice.short, DimDevice.product, FactSalesOut.week_key,
            func.sum(FactSalesOut.qty),
        )
        .join(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .where(
            FactSalesOut.shop_name == shop.name,
            FactSalesOut.channel == shop.channel,
            FactSalesOut.week_key.in_(weeks),
            DimDevice.short.is_not(None),
        )
        .group_by(DimDevice.short, DimDevice.product, FactSalesOut.week_key)
    ).all()

    # Продажи JMKT-промоутера для вычитания (магазины где есть и SMKT, и JMKT —
    # сейчас только Алматы Мега). Ручной ввод в fact_jmkt_sales по (short, week).
    jmkt_offsets = {
        (_norm_short(sh), int(wk)): int(u or 0)
        for sh, wk, u in db.execute(
            select(
                FactJmktSale.device_short, FactJmktSale.week_key, FactJmktSale.units
            ).where(
                FactJmktSale.shop_name == shop.name,
                FactJmktSale.channel == shop.channel,
                FactJmktSale.week_key.in_(weeks),
            )
        ).all()
    }
    jmkt_removed = 0

    # Агрегируем по short; цену берём по неделе (price × pct), иначе reference.
    # AIoT/PC&Tab по схеме входят в бонус (AIoT 1–3%, PC&Tab 3%), но точные
    # ставки ещё не заданы — пока не считаем сумму, только считаем штуки и
    # показываем «скоро». Остальные без ставки (Pro/аксессуары) — unrated.
    # Схема с октября 2026: месячный таргет магазина с типом (kpi_group).
    series_tgt = db.execute(
        select(ShopMonthTarget).where(
            ShopMonthTarget.year_month == ym,
            ShopMonthTarget.channel == shop.channel,
            ShopMonthTarget.store_name == shop.name,
            ShopMonthTarget.kpi_group.is_not(None),
            # JMKT (штат) — только для просмотра плана/выполнения, бонус по нему не считаем
            ShopMonthTarget.kpi_group != "J",
        )
    ).scalar_one_or_none()
    if series_tgt is not None:
        from app.api.kpi_achievement import BUNDLE_GIFT_SHORTS
        bundle_gifts = BUNDLE_GIFT_SHORTS.get(ym, frozenset())
    else:
        bundle_gifts = frozenset()
    gift_units = 0

    agg: dict[str, dict] = {}
    week_base_sh: dict[int, float] = {}  # база магазина по неделям (до ÷N)
    unrated = 0
    aiot_units = 0
    pctab_units = 0
    for short, product, wk, qty in sales:
        if int(wk) in absent_weeks:
            continue  # неработанная неделя — продажи в базу не идут
        units = int(round(float(qty or 0)))
        if units <= 0:
            continue
        ns = _norm_short(short)
        # Схема с октября: подарки (Gift и модели-бандлы месяца) — не продажа.
        if series_tgt is not None and (
            product == "Gift" or (ns in bundle_gifts and product in _AIOT_PRODUCTS)
        ):
            gift_units += units
            continue
        # Вычитаем продажи JMKT (если заданы для этого short/недели).
        off = jmkt_offsets.get((ns, int(wk)), 0)
        if off:
            take = min(off, units)
            units -= take
            jmkt_removed += take
            jmkt_offsets[(ns, int(wk))] = off - take
            if units <= 0:
                continue
        ent = pct_map.get(ns)
        if ent is None:
            if product in _AIOT_PRODUCTS:
                # Clips и X7lite — подарочные, в AIoT-бонус НЕ входят (см. схему
                # «Кроме Clips & X7lite подарочные»). Обычные Z7/Z7 Play/Z7e — входят.
                if "clip" in ns or "x7lite" in ns:
                    continue
                aiot_units += units
            elif product in _PCTAB_PRODUCTS:
                pctab_units += units
            else:
                unrated += units
            continue
        canon, cat, pct, ref_rate = ent
        price = _price_for(ns, week_start.get(int(wk))) if pct is not None else None
        if price is not None:
            per_unit = price * pct
            used_promo = True
        else:
            per_unit = ref_rate  # fallback: reference rate из сетки
            used_promo = False
        a = agg.setdefault(ns, {
            "short": canon, "cat": cat, "units": 0, "sum": 0.0,
            "promo": False, "ref": False, "prices": set(),
        })
        a["units"] += units
        a["sum"] += units * per_unit
        week_base_sh[int(wk)] = week_base_sh.get(int(wk), 0.0) + units * per_unit
        if used_promo:
            a["promo"] = True
            a["prices"].add(round(price, 2))
        else:
            a["ref"] = True

    lines: list[BonusLine] = []
    total = 0.0
    for a in agg.values():
        total += a["sum"]
        src = (
            "promo" if a["promo"] and not a["ref"]
            else "reference" if a["ref"] and not a["promo"]
            else "mixed"
        )
        price_disp = next(iter(a["prices"])) if len(a["prices"]) == 1 else None
        eff_rate = a["sum"] / a["units"] if a["units"] else 0.0
        lines.append(BonusLine(
            device_short=a["short"], category=a["cat"], units=a["units"],
            rate_kzt=round(eff_rate, 2), sum_kzt=round(a["sum"], 2),
            price=price_disp, source=src,
        ))

    lines.sort(key=lambda ln: -ln.sum_kzt)

    # AIoT/PC&Tab — по схеме в бонусе, но ставки ещё не заданы → «скоро».
    pending: list[PendingCategory] = []
    if aiot_units > 0:
        pending.append(PendingCategory(
            key="aiot", label="Наушники / IoT (AIoT)",
            rate_hint="1–3%", units=aiot_units,
        ))
    if pctab_units > 0:
        pending.append(PendingCategory(
            key="pctab", label="Ноутбуки / планшеты (PC & Tab)",
            rate_hint="3%", units=pctab_units,
        ))

    # Несколько SMKT-промиков в одном магазине → база/итог делятся поровну.
    # N = число SMKT-промоутеров с активным назначением (JMKT НЕ считаем — они
    # бонус не получают, а их продажи уже вычтены выше через fact_jmkt_sales).
    share_n = max(
        int(
            db.execute(
                select(func.count(func.distinct(PromoterAssignment.promoter_id)))
                .join(DimPromoter, DimPromoter.id == PromoterAssignment.promoter_id)
                .where(
                    PromoterAssignment.shop_id == shop.id,
                    PromoterAssignment.valid_to.is_(None),
                    DimPromoter.promoter_type == "SMKT",
                )
            ).scalar()
            or 1
        ),
        1,
    )
    shop_base = total            # база магазина за вычетом JMKT (Σ по таблице)
    base_total = shop_base / share_n   # доля одного SMKT-промоутера
    notes = _shop_context_notes(db, promoter, shop, weeks, ym, share_n)
    if jmkt_removed > 0:
        notes.append(
            f"Из продаж магазина вычтены продажи JMKT-промоутера: {jmkt_removed} шт "
            f"— бонус считается с остатка."
        )
    if absent_weeks:
        wlabels = ", ".join(_week_label(w) for w in sorted(absent_weeks))
        notes.append(
            f"Недели без работы по табелю (отпуск/больничный/вакансия): {wlabels} "
            f"— продажи этих недель в базу не вошли."
        )

    # Понедельная база (доля промоутера = база магазина ÷N). Показываем все
    # недели, где у магазина были продажи (за неработанную неделю база = 0).
    week_base = [
        WeekBase(
            week_key=w,
            label=_week_label(w),
            base_kzt=round(week_base_sh.get(w, 0.0) / share_n, 2),
            worked=w not in absent_weeks,
        )
        for w in sorted({int(wk) for _, _, wk, _ in sales})
    ]

    if series_tgt is not None:
        if gift_units:
            notes.append(
                f"Подарочные позиции (выданы к телефонам) не входят в бонус: {gift_units} шт."
            )
        return _series_bonus(
            db, resp, series_tgt, shop, sales, weeks, absent_weeks, notes,
            grade=grade, lines=lines, base_total=base_total, shop_base=shop_base,
            share_n=share_n, unrated=unrated, week_base=week_base, pending=pending,
            bundle_gifts=bundle_gifts,
        )

    # ── KPI-коэффициент: бонус_финал = база × coef ────────────────────────
    # KPI% = 0.40·SO_ach + 0.60·KeyModel_ach (AIoT исключён). Таргеты —
    # bonus_kpi_target за недели месяца. coef: <70%→0, 70-100%→1.0,
    # 100-129%→1.1, 130%+→1.2. Грейды S/A — множитель не выше 1.0, но штраф
    # <70%→0 остаётся. Нет таргетов → coef=1.0 (показываем базу).
    tgt_rows = db.execute(
        select(
            BonusKpiTarget.week_key,
            BonusKpiTarget.so_target,
            BonusKpiTarget.keymodel_target,
            BonusKpiTarget.n600_target,
            BonusKpiTarget.n600lite_target,
            BonusKpiTarget.n400z9d_target,
        ).where(
            BonusKpiTarget.channel == shop.channel,
            BonusKpiTarget.store_name == shop.name,
            BonusKpiTarget.week_key.in_(weeks),
        )
    ).all()
    # Только недели с загруженными продажами (не будущие/непролитые). Иначе
    # mid-month: факт за часть периода против таргета за весь → заниженный KPI.
    max_loaded = db.execute(select(func.max(FactSalesOut.week_key))).scalar() or 0
    tgt_rows = [r for r in tgt_rows if int(r[0]) <= max_loaded]
    so_target = sum(float(r[1]) for r in tgt_rows if r[1] is not None)
    km_target = sum(float(r[2]) for r in tgt_rows if r[2] is not None)
    n600_target = sum(float(r[3]) for r in tgt_rows if r[3] is not None)
    n600lite_target = sum(float(r[4]) for r in tgt_rows if r[4] is not None)
    n400z9d_target = sum(float(r[5]) for r in tgt_rows if r[5] is not None)
    target_weeks = [int(r[0]) for r in tgt_rows]

    if not target_weeks or (so_target <= 0 and km_target <= 0):
        return resp(
            "ok" if lines else "no_sales",
            grade=grade, shop_name=shop.name,
            total=base_total, base_total=base_total, shop_base=shop_base,
            share_count=share_n, unrated=unrated, lines=lines,
            kpi_available=False, coefficient=1.0, week_base=week_base,
            pending=pending, notes=notes,
        )

    # Nova TC (смартфоны) по неделям — факт для SO-достижения.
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
    nova_by_week = {
        int(w): float(q or 0)
        for w, q in db.execute(
            select(FactSalesOut.week_key, func.sum(FactSalesOut.qty))
            .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
            .where(
                FactSalesOut.shop_name == shop.name,
                FactSalesOut.channel == shop.channel,
                FactSalesOut.week_key.in_(target_weeks),
                tc_filter,
            )
            .group_by(FactSalesOut.week_key)
        ).all()
    }
    # KeyModel факт по неделям (для таблицы): N600 (256/512/Pro), N600 lite и —
    # с июля — N400/Z9d (N400 256/512/Pro + Z9d 8/12; N400 Lite НЕ входит).
    tw = set(target_weeks)
    n600_by_week: dict[int, int] = {}
    n600lite_by_week: dict[int, int] = {}
    n400z9d_by_week: dict[int, int] = {}
    for short, _product, wk, qty in sales:
        if int(wk) not in tw:
            continue
        ns = _norm_short(short)
        u = int(round(float(qty or 0)))
        if ns == "n600lite":
            n600lite_by_week[int(wk)] = n600lite_by_week.get(int(wk), 0) + u
        elif ns.startswith("n600"):
            n600_by_week[int(wk)] = n600_by_week.get(int(wk), 0) + u
        elif ns == "n400lite":
            pass  # N400 Lite в KPI N400/Z9d не входит (только 400 256/512/Pro, z9d 8/12)
        elif ns.startswith("n400") or ns.startswith("z9d"):
            n400z9d_by_week[int(wk)] = n400z9d_by_week.get(int(wk), 0) + u

    # «Неработанные» недели: факт за них в KPI не идёт (как и в базе), а таргет
    # урезаем не на ровную 1/N, а на ДОЛЮ этих недель в продажах рынка
    # (Мечта+Технодом, Store SO). Иначе при пропуске «жирной» недели (Kaspi Жума)
    # на остальные недели лёг бы завышенный таргет.
    worked_weeks_t = [w for w in target_weeks if w not in absent_weeks]
    mshare = _market_share_by_week(db, target_weeks)
    if absent_weeks & set(target_weeks):
        if mshare:
            denom = sum(mshare.get(w, 0.0) for w in target_weeks)
            keep_frac = (
                sum(mshare.get(w, 0.0) for w in worked_weeks_t) / denom
                if denom > 0 else 0.0
            )
        else:  # нет данных по рынку — fallback на долю по числу недель
            keep_frac = len(worked_weeks_t) / len(target_weeks) if target_weeks else 1.0
    else:
        keep_frac = 1.0
    so_target *= keep_frac
    km_target *= keep_frac
    n600_target *= keep_frac
    n600lite_target *= keep_frac
    n400z9d_target *= keep_frac

    # SO факт = Σ проданных Nova-смартфонов (TC) за ОТРАБОТАННЫЕ target-недели.
    so_actual = sum(nova_by_week.get(w, 0.0) for w in worked_weeks_t)
    n600_actual = sum(n600_by_week.get(w, 0) for w in worked_weeks_t)
    n600lite_actual = sum(n600lite_by_week.get(w, 0) for w in worked_weeks_t)
    n400z9d_actual = sum(n400z9d_by_week.get(w, 0) for w in worked_weeks_t)
    km_actual = n600_actual + n600lite_actual  # combined (июньская схема)

    # Насколько урезан месячный таргет из-за непроработанных недель (для вывода).
    target_reduction_pct: float | None = None
    if absent_weeks & set(target_weeks) and keep_frac < 1.0:
        target_reduction_pct = round((1.0 - keep_frac) * 100, 1)
        notes.append(
            f"Таргет уменьшен на долю непроработанных недель в продажах рынка "
            f"(Мечта+Технодом): зачтено {round(keep_frac * 100)}% месячного таргета "
            f"(минус {target_reduction_pct:g}%)."
        )

    def _ach_raw(a: float, t: float) -> float | None:
        return (a / t) if t and t > 0 else None

    so_ach = _ach_raw(so_actual, so_target)
    km_ach = _ach_raw(km_actual, km_target)
    n600_ach = _ach_raw(n600_actual, n600_target)
    n600lite_ach = _ach_raw(n600lite_actual, n600lite_target)
    n400z9d_ach = _ach_raw(n400z9d_actual, n400z9d_target)

    # Схема KPI зависит от месяца. С июля 2026 (KPI_V2): четыре компонента с
    # весами TTL TC 40% + N600 20% + N600 lite 20% + N400/Z9d 20% (лист Scheme).
    # До июля — старая: SO 40% + KeyModel(N600+lite) 60%. Компонент без таргета
    # выпадает (вес 0). w_km/w_so и w_h* нужны фронту для показа разбивки.
    kpi_v2 = ym >= KPI_V2_START_MONTH
    kpi_v3 = ym >= KPI_V3_START_MONTH
    # Потолок выполнения показателя: 130% в июльской схеме, 100% с августа.
    max_ach = KPI_V3_MAX_ACH if kpi_v3 else KPI_MAX_ACH

    def _cap(a: float | None) -> float:
        if a is None:
            return 0.0
        return min(a, max_ach) if kpi_v2 else a

    if kpi_v2:
        w_so = 0.40 if so_ach is not None else 0.0
        w_n600 = 0.20 if n600_ach is not None else 0.0
        w_n600lite = 0.20 if n600lite_ach is not None else 0.0
        w_n400z9d = 0.20 if n400z9d_ach is not None else 0.0
        w_km = 0.0
        wsum = w_so + w_n600 + w_n600lite + w_n400z9d
        kpi = (
            (w_so * _cap(so_ach) + w_n600 * _cap(n600_ach)
             + w_n600lite * _cap(n600lite_ach) + w_n400z9d * _cap(n400z9d_ach)) / wsum
            if wsum > 0 else None
        )
    else:
        w_so = 0.40 if so_ach is not None else 0.0
        w_km = 0.60 if km_ach is not None else 0.0
        w_n600 = w_n600lite = w_n400z9d = 0.0
        kpi = (
            (w_so * (so_ach or 0) + w_km * (km_ach or 0)) / (w_so + w_km)
            if (w_so + w_km) > 0 else None
        )

    if kpi is None:
        coef = 1.0
    elif kpi < 0.70:
        coef = 0.0
    elif kpi_v3:
        coef = 1.0  # с августа перевыполнение не доплачивается
    elif kpi < 1.00:
        coef = 1.0
    elif kpi < 1.30:
        coef = 1.1
    else:
        coef = 1.2
    # Грейды S/A: множитель не выше 1.0 (повышения нет). Штраф <70%→0 остаётся.
    if (grade or "").upper() in ("S", "A"):
        coef = min(coef, 1.0)
    if kpi_v2 and any(
        (a or 0) > max_ach
        for a in (so_ach, n600_ach, n600lite_ach, n400z9d_ach)
    ):
        notes.append(
            f"Выполнение отдельных показателей ограничено {max_ach * 100:.0f}% "
            "при расчёте KPI (максимальное перевыполнение по схеме)."
        )
    if kpi_v3:
        notes.append(
            "Схема августа: надбавок за перевыполнение нет — коэффициент "
            "0 (KPI < 70%) или 1.0."
        )

    def _ach(actual: float, target: float) -> float | None:
        return round(actual / target, 4) if target and target > 0 else None

    # Понедельный разрез: факт vs таргет по каждой неделе месяца.
    tgt_by_week = {int(r[0]): r for r in tgt_rows}
    kpi_weeks: list[KpiWeek] = []
    for w in sorted(target_weeks):
        r = tgt_by_week[w]
        so_t = float(r[1]) if r[1] is not None else 0.0
        h6_t = float(r[3]) if r[3] is not None else 0.0
        h6l_t = float(r[4]) if r[4] is not None else 0.0
        hx_t = float(r[5]) if r[5] is not None else 0.0
        so_a = nova_by_week.get(w, 0.0)
        h6_a = n600_by_week.get(w, 0)
        h6l_a = n600lite_by_week.get(w, 0)
        hx_a = n400z9d_by_week.get(w, 0)
        # Общий % за неделю — та же формула, что и месячный KPI (помесячно).
        so_ach_w = _ach(so_a, so_t)
        if kpi_v2:
            h6_ach_w = _ach(h6_a, h6_t)
            h6l_ach_w = _ach(h6l_a, h6l_t)
            hx_ach_w = _ach(hx_a, hx_t)
            parts = [
                (0.40, so_ach_w), (0.20, h6_ach_w),
                (0.20, h6l_ach_w), (0.20, hx_ach_w),
            ]
        else:
            km_t_w = float(r[2]) if r[2] is not None else 0.0
            km_ach_w = _ach(h6_a + h6l_a, km_t_w)
            parts = [(0.40, so_ach_w), (0.60, km_ach_w)]
        wsum_w = sum(wt for wt, ac in parts if ac is not None)
        _capw = (lambda a: min(a, max_ach)) if kpi_v2 else (lambda a: a)
        overall_w = (
            round(sum(wt * _capw(ac) for wt, ac in parts if ac is not None)
                  / wsum_w * 100, 1)
            if wsum_w > 0 else None
        )
        kpi_weeks.append(KpiWeek(
            week_key=w,
            label=_week_label(w),
            so=KpiComponent(actual=round(so_a, 1), target=round(so_t, 1), ach=_ach(so_a, so_t)),
            n600=KpiComponent(actual=float(h6_a), target=round(h6_t, 1), ach=_ach(h6_a, h6_t)),
            n600lite=KpiComponent(actual=float(h6l_a), target=round(h6l_t, 1), ach=_ach(h6l_a, h6l_t)),
            n400z9d=KpiComponent(actual=float(hx_a), target=round(hx_t, 1), ach=_ach(hx_a, hx_t)),
            overall_pct=overall_w,
            worked=w not in absent_weeks,
        ))

    breakdown = KpiBreakdown(
        so=KpiComponent(
            actual=round(so_actual, 1), target=round(so_target, 1),
            ach=round(so_ach, 4) if so_ach is not None else None,
        ),
        keymodel=KpiComponent(
            actual=float(km_actual), target=round(km_target, 1),
            ach=round(km_ach, 4) if km_ach is not None else None,
        ),
        w_so=w_so,
        w_keymodel=w_km,
        n600=KpiComponent(
            actual=float(n600_actual), target=round(n600_target, 1),
            ach=_ach(n600_actual, n600_target),
        ),
        n600lite=KpiComponent(
            actual=float(n600lite_actual), target=round(n600lite_target, 1),
            ach=_ach(n600lite_actual, n600lite_target),
        ),
        n400z9d=KpiComponent(
            actual=float(n400z9d_actual), target=round(n400z9d_target, 1),
            ach=_ach(n400z9d_actual, n400z9d_target),
        ),
        w_n600=w_n600,
        w_n600lite=w_n600lite,
        w_n400z9d=w_n400z9d,
    )
    return resp(
        "ok" if lines else "no_sales",
        grade=grade, shop_name=shop.name,
        total=base_total * coef, base_total=base_total, shop_base=shop_base,
        share_count=share_n, unrated=unrated, lines=lines,
        kpi_pct=round(kpi * 100, 1) if kpi is not None else None,
        coefficient=coef, kpi_available=True,
        target_reduction_pct=target_reduction_pct,
        kpi_breakdown=breakdown,
        kpi_weeks=kpi_weeks, week_base=week_base, pending=pending, notes=notes,
    )
