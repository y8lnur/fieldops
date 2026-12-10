"""Еженедельный отчёт BA по магазинам БЕЗ промоутеров.

Электронная версия файла «Еженедельный отчет BA.xlsx»:
  1. Шапка — период (неделя), ФИО BA, город.
  2. «Общие результаты недели» — план/факт по визитам, SO, N600, N600 lite,
     N400/Z9d и средней доле Nova. Вводится руками; рядом фронт показывает
     подсказку из базы (`suggest`) — посчитанные продажи и IHS по магазинам
     без промоутера в городе BA за эту неделю.
  3. Маршрутный лист — строки Пн…Вс с магазином, целью, продажами, долей,
     контактным лицом и итогом встречи.
  4. Networking & Лояльность и список проблем магазинов (остатки / конкуренты).

Один отчёт на (user, week). Черновик правится сколько угодно, после
«Сдать» (submit) правки закрыты — снять статус может только admin.

Доступ: admin (все отчёты) ИЛИ manager с can_fill_ba_report (только свой).
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from io import BytesIO

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from pydantic import BaseModel, Field
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.auth.deps import get_current_user
from app.core.weeks import current_week_key
from app.db.models import (
    BaReportIssue,
    BaReportVisit,
    BaTarget,
    BaWeeklyReport,
    DimDate,
    DimDevice,
    DimShop,
    FactIHS,
    FactPromoter,
    FactSalesOut,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/ba-report", tags=["ba-report"])

# Окно редактирования: текущая неделя + 4 предыдущие (для не-админов).
EDIT_WINDOW_WEEKS = 5
DAY_NAMES = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]
# Сколько городов максимум складываем в план, пока город в отчёте не выбран.
MAX_PLAN_CITIES = 3
TC_PRODUCT = "TC"


# ──────────────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────────────


def _ensure_access(user: User) -> None:
    if user.role == "admin":
        return
    if user.role == "manager" and user.can_fill_ba_report:
        return
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        "У вас нет права заполнять еженедельный отчёт BA",
    )


def _weeks(db: Session) -> list[DimDate]:
    """Недели, которые уже начались (по убыванию)."""
    today = datetime.now(timezone.utc).date()
    return list(
        db.execute(
            select(DimDate)
            .where(DimDate.week_start <= today)
            .order_by(DimDate.week_start.desc())
        ).scalars()
    )


def _current_week_key(weeks: list[DimDate]) -> int | None:
    """Неделя, в которой мы сейчас (отчёт заполняют по ходу недели)."""
    if not weeks:
        return None
    today = datetime.now(timezone.utc).date()
    for w in weeks:
        if w.week_start <= today <= w.week_end:
            return w.week_key
    return weeks[0].week_key


def _week_or_404(db: Session, week_key: int) -> DimDate:
    w = db.get(DimDate, week_key)
    if not w:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Неделя {week_key} не найдена")
    return w


def _week_editable(db: Session, week_key: int, user: User) -> bool:
    """Админу открыты все недели, BA — только окно из EDIT_WINDOW_WEEKS."""
    weeks = _weeks(db)
    if user.role == "admin":
        return any(w.week_key == week_key for w in weeks)
    return week_key in {w.week_key for w in weeks[:EDIT_WINDOW_WEEKS]}


def _week_label(w: DimDate) -> str:
    return f"{w.year}-W{w.week_number:02d}"


def _split_cities(raw: str | None) -> list[str]:
    """Город(а) отчёта хранятся строкой через запятую: у части BA территория —
    несколько городов (Диляра: Экибастуз + Павлодар + Семей)."""
    return [c.strip() for c in (raw or "").split(",") if c.strip()]


def _default_city(user: User) -> str | None:
    """Города отчёта по умолчанию: явно заданный `users.ba_city`, иначе — города
    RLS-скоупа, если их немного. У тренера/РМ скоуп шире их BA-территории,
    поэтому ba_city важнее скоупа."""
    if user.ba_city:
        return user.ba_city
    cities = sorted(c.city for c in user.cities)
    if 1 <= len(cities) <= MAX_PLAN_CITIES:
        return ", ".join(cities)
    return None


def _plan_cities(user: User, city: str | None) -> list[str]:
    """Города, по которым складываем месячный план BA."""
    return (
        _split_cities(city)
        or _split_cities(user.ba_city)
        or [c.city for c in user.cities]
    )


def _scope_shops(db: Session, user: User, city: str | None) -> list[DimShop]:
    """Магазины в скоупе пользователя (+ фильтр по городам отчёта)."""
    q = select(DimShop).where(DimShop.type == "Retail")
    if user.role != "admin":
        ch = [c.channel for c in user.channels]
        rg = [r.region for r in user.regions]
        ct = [c.city for c in user.cities]
        if not ch or not rg:
            return []
        q = q.where(DimShop.channel.in_(ch), DimShop.region.in_(rg))
        if ct:
            q = q.where(DimShop.city.in_(ct))
    picked = _split_cities(city)
    if picked:
        q = q.where(DimShop.city.in_(picked))
    return list(db.execute(q.order_by(DimShop.city, DimShop.name)).scalars())


def _scope_cities(db: Session, user: User) -> list[str]:
    """Города, доступные пользователю (для выпадашки «Город» в шапке)."""
    q = select(DimShop.city).where(DimShop.city.is_not(None), DimShop.type == "Retail")
    if user.role != "admin":
        ch = [c.channel for c in user.channels]
        rg = [r.region for r in user.regions]
        ct = [c.city for c in user.cities]
        if not ch or not rg:
            return []
        q = q.where(DimShop.channel.in_(ch), DimShop.region.in_(rg))
        if ct:
            q = q.where(DimShop.city.in_(ct))
    return [c for c in db.execute(q.distinct().order_by(DimShop.city)).scalars() if c]


def _promoter_week(db: Session, week_key: int) -> int | None:
    """Неделя, по которой берём расстановку промоутеров.

    Отчёт заполняют по ходу текущей недели, а prom.xlsx за неё ещё не залит —
    поэтому откатываемся на последнюю неделю с данными (<= выбранной). Иначе
    «магазинов без промоутера» оказались бы вообще все.
    """
    return db.execute(
        select(func.max(FactPromoter.week_key)).where(
            FactPromoter.week_key <= week_key,
            # текущая неделя не в счёт: табель за неё заполнен частично
            FactPromoter.week_key < current_week_key(),
        )
    ).scalar()


def _shops_with_promoter(db: Session, week_key: int | None) -> set[tuple[str, str]]:
    if week_key is None:
        return set()
    rows = db.execute(
        select(FactPromoter.shop_name, FactPromoter.channel).where(
            FactPromoter.week_key == week_key,
            FactPromoter.promoter_count > 0,
        )
    ).all()
    return {(sn, ch) for sn, ch in rows}


def _suggest(
    db: Session,
    week_key: int,
    shops: list[DimShop],
    with_promoter: set[tuple[str, str]],
    promoter_week: int | None,
) -> "SuggestOut":
    """Факт из базы по магазинам БЕЗ промоутера: продажи по группам моделей
    (та же классификация, что в /api/kpi-achievement) и средняя доля Nova.

    Если продажи за неделю ещё не залиты — возвращаем None, а не нули: BA
    заполняет отчёт по ходу недели, данных партнёров за неё обычно ещё нет.
    """
    keys = {(s.name, s.channel) for s in shops} - with_promoter
    sales_loaded = db.execute(
        select(FactSalesOut.id).where(FactSalesOut.week_key == week_key).limit(1)
    ).first() is not None
    if not keys or not sales_loaded:
        return SuggestOut(
            shops_without_promoter=len(keys),
            shops_with_sales=0,
            sales_loaded=sales_loaded,
            promoter_week=promoter_week,
        )

    names = {n for n, _ in keys}
    channels = {c for _, c in keys}

    ns = func.lower(
        func.regexp_replace(func.coalesce(DimDevice.short, ""), r"\s+", "", "g")
    )
    qty = FactSalesOut.qty
    tc_filter = or_(
        DimDevice.product == TC_PRODUCT,
        and_(
            DimDevice.product.is_(None),
            or_(
                FactSalesOut.device_name.ilike("Телефон сотовый%"),
                FactSalesOut.device_name.ilike("Смартфон%"),
            ),
        ),
    )
    rows = db.execute(
        select(
            FactSalesOut.shop_name,
            FactSalesOut.channel,
            func.sum(case((tc_filter, qty), else_=0)),
            func.sum(case((and_(ns.like("n600%"), ns != "n600lite"), qty), else_=0)),
            func.sum(case((ns == "n600lite", qty), else_=0)),
            func.sum(case((and_(or_(ns.like("n400%"), ns.like("z9d%")),
                                ns != "n400lite"), qty), else_=0)),
        )
        .select_from(FactSalesOut)
        .outerjoin(DimDevice, DimDevice.model == FactSalesOut.device_name)
        .where(
            FactSalesOut.week_key == week_key,
            FactSalesOut.shop_name.in_(names),
            FactSalesOut.channel.in_(channels),
        )
        .group_by(FactSalesOut.shop_name, FactSalesOut.channel)
    ).all()

    so = n600 = n600lite = n400z9d = 0.0
    with_sales = 0
    for sn, ch, tc, h6, lt, h4 in rows:
        if (sn, ch) not in keys:
            continue
        with_sales += 1
        so += float(tc or 0)
        n600 += float(h6 or 0)
        n600lite += float(lt or 0)
        n400z9d += float(h4 or 0)

    ihs_rows = db.execute(
        select(FactIHS.shop_name, FactIHS.channel, FactIHS.share_pct).where(
            FactIHS.week_key == week_key,
            FactIHS.shop_name.in_(names),
            FactIHS.channel.in_(channels),
            FactIHS.share_pct.is_not(None),
        )
    ).all()
    shares = [float(sp) for sn, ch, sp in ihs_rows if (sn, ch) in keys]

    return SuggestOut(
        shops_without_promoter=len(keys),
        shops_with_sales=with_sales,
        sales_loaded=True,
        promoter_week=promoter_week,
        so=so,
        n600=n600,
        n600lite=n600lite,
        n400z9d=n400z9d,
        share=round(sum(shares) / len(shares), 5) if shares else None,
        share_shops=len(shares),
    )


def _plan(
    db: Session, owner: User, week: DimDate, city: str | None
) -> "PlanOut":
    """Недельный план BA = месячный `ba_target` ÷ число недель месяца.

    Города берём из отчёта (если указан) либо из скоупа BA — так у Диляры
    (Экибастуз + Павлодар + Семей) без выбранного города план складывается по
    всем трём. У пользователя без городов в скоупе (обычно admin) плана нет:
    суммировать по всей стране бессмысленно.
    """
    ym = f"{week.year:04d}-{week.month_number:02d}"
    n_weeks = db.execute(
        select(func.count(DimDate.week_key)).where(
            DimDate.year == week.year,
            DimDate.month_number == week.month_number,
        )
    ).scalar() or 1

    cities = _plan_cities(owner, city)
    if not cities:
        return PlanOut(year_month=ym, weeks_in_month=n_weeks, cities=[])

    rows = list(
        db.execute(
            select(BaTarget).where(
                BaTarget.year_month == ym, BaTarget.city.in_(cities)
            )
        ).scalars()
    )
    if not rows:
        return PlanOut(year_month=ym, weeks_in_month=n_weeks, cities=[])
    # Скоуп у некоторых учёток широкий (тренер видит все города). Складывать
    # таргеты по половине страны нельзя — просим выбрать город в шапке отчёта
    # (или проставить ba_city в админке).
    if not _split_cities(city) and not owner.ba_city and len(rows) > MAX_PLAN_CITIES:
        return PlanOut(
            year_month=ym, weeks_in_month=n_weeks, cities=[], needs_city=True
        )

    def total(attr: str) -> float:
        return sum(float(getattr(r, attr) or 0) for r in rows)

    month = {
        "so": total("so_target"),
        "n600": total("n600_target"),
        "n600lite": total("n600lite_target"),
        "n400z9d": total("n400z9d_target"),
    }
    return PlanOut(
        year_month=ym,
        weeks_in_month=n_weeks,
        cities=sorted(r.city for r in rows),
        month_so=month["so"],
        month_n600=month["n600"],
        month_n600lite=month["n600lite"],
        month_n400z9d=month["n400z9d"],
        so=round(month["so"] / n_weeks, 1),
        n600=round(month["n600"] / n_weeks, 1),
        n600lite=round(month["n600lite"] / n_weeks, 1),
        n400z9d=round(month["n400z9d"] / n_weeks, 1),
    )


def _f(v) -> float | None:
    return float(v) if v is not None else None


# ──────────────────────────────────────────────────────────────────────────
# Schemas
# ──────────────────────────────────────────────────────────────────────────


class WeekOut(BaseModel):
    week_key: int
    label: str
    week_start: str
    week_end: str


class ShopOut(BaseModel):
    id: int
    name: str
    channel: str
    city: str | None
    region: str | None
    has_promoter: bool


class SuggestOut(BaseModel):
    """Подсказка из базы: факт по магазинам без промоутера за неделю."""

    shops_without_promoter: int = 0
    shops_with_sales: int = 0
    # Залиты ли продажи за эту неделю (иначе цифры — не нули, а «нет данных»).
    sales_loaded: bool = False
    # Неделя, по которой взята расстановка промоутеров (может быть прошлой).
    promoter_week: int | None = None
    so: float | None = None
    n600: float | None = None
    n600lite: float | None = None
    n400z9d: float | None = None
    share: float | None = None  # средняя доля Nova (0..1)
    share_shops: int = 0  # по скольким магазинам есть IHS


class PlanOut(BaseModel):
    """Недельная доля месячного плана BA (ba_target) по городам отчёта."""

    year_month: str
    weeks_in_month: int
    cities: list[str] = Field(default_factory=list)  # пусто = плана нет
    # Таргеты есть, но городов в скоупе слишком много — нужен город в шапке.
    needs_city: bool = False
    so: float | None = None
    n600: float | None = None
    n600lite: float | None = None
    n400z9d: float | None = None
    month_so: float | None = None
    month_n600: float | None = None
    month_n600lite: float | None = None
    month_n400z9d: float | None = None


class VisitIn(BaseModel):
    day_idx: int = Field(ge=0, le=6)
    position: int = 0
    is_dayoff: bool = False
    shop_id: int | None = None
    shop_name: str | None = None
    purpose: str | None = None
    sales_week: float | None = None
    nova_share: float | None = Field(default=None, ge=0, le=1)
    contact_person: str | None = None
    outcome: str | None = None


class VisitOut(VisitIn):
    pass


class IssueIn(BaseModel):
    kind: str = Field(pattern="^(stock|competitor)$")
    position: int = 0
    shop_id: int | None = None
    shop_name: str | None = None
    text: str


class IssueOut(IssueIn):
    pass


class ReportIn(BaseModel):
    week_key: int
    user_id: int | None = None  # только admin может писать за другого
    ba_name: str | None = None
    city: str | None = None
    visits_plan: int | None = None
    visits_fact: int | None = None
    so_plan: float | None = None
    so_fact: float | None = None
    n600_plan: float | None = None
    n600_fact: float | None = None
    n600lite_plan: float | None = None
    n600lite_fact: float | None = None
    n400z9d_plan: float | None = None
    n400z9d_fact: float | None = None
    share_plan: float | None = Field(default=None, ge=0, le=1)
    share_fact: float | None = Field(default=None, ge=0, le=1)
    coffee_breaks: int | None = None
    trained_sellers: int | None = None
    top_seller: str | None = None
    visits: list[VisitIn] = Field(default_factory=list)
    issues: list[IssueIn] = Field(default_factory=list)


class ReportOut(BaseModel):
    exists: bool
    id: int | None
    week_key: int
    week_label: str
    week_start: str
    week_end: str
    user_id: int
    user_email: str | None
    ba_name: str | None
    city: str | None
    status: str
    submitted_at: str | None
    updated_at: str | None
    can_edit: bool
    visits_plan: int | None = None
    visits_fact: int | None = None
    so_plan: float | None = None
    so_fact: float | None = None
    n600_plan: float | None = None
    n600_fact: float | None = None
    n600lite_plan: float | None = None
    n600lite_fact: float | None = None
    n400z9d_plan: float | None = None
    n400z9d_fact: float | None = None
    share_plan: float | None = None
    share_fact: float | None = None
    coffee_breaks: int | None = None
    trained_sellers: int | None = None
    top_seller: str | None = None
    visits: list[VisitOut] = Field(default_factory=list)
    issues: list[IssueOut] = Field(default_factory=list)
    shops: list[ShopOut] = Field(default_factory=list)
    cities: list[str] = Field(default_factory=list)
    suggest: SuggestOut
    plan: PlanOut


class WeeksOut(BaseModel):
    weeks: list[WeekOut]
    default_week_key: int | None
    edit_window_weeks: int


class ListRow(BaseModel):
    user_id: int
    user_email: str | None
    ba_name: str | None
    city: str | None
    status: str
    submitted_at: str | None
    updated_at: str | None
    visits_count: int


class ListOut(BaseModel):
    week_key: int
    rows: list[ListRow]
    missing: list[ListRow]  # BA, которые за эту неделю ещё ничего не завели


# ──────────────────────────────────────────────────────────────────────────
# Загрузка / сборка
# ──────────────────────────────────────────────────────────────────────────


def _load_report(db: Session, user_id: int, week_key: int) -> BaWeeklyReport | None:
    return db.execute(
        select(BaWeeklyReport)
        .options(
            selectinload(BaWeeklyReport.visits),
            selectinload(BaWeeklyReport.issues),
        )
        .where(
            BaWeeklyReport.user_id == user_id,
            BaWeeklyReport.week_key == week_key,
        )
    ).scalar_one_or_none()


def _target_user(db: Session, actor: User, user_id: int | None) -> User:
    """Чей отчёт открываем/пишем. Чужой — только админу."""
    if user_id is None or user_id == actor.id:
        return actor
    if actor.role != "admin":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Чужие отчёты доступны только админу"
        )
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Пользователь не найден")
    return target


def _build_out(
    db: Session,
    actor: User,
    owner: User,
    week: DimDate,
    rep: BaWeeklyReport | None,
    city_override: str | None = None,
) -> ReportOut:
    # city_override — предпросмотр подсказки для другого города (ещё не сохранён).
    city = city_override or (rep.city if rep else None) or _default_city(owner)
    shops = _scope_shops(db, owner, city)
    prom_week = _promoter_week(db, week.week_key)
    with_promoter = _shops_with_promoter(db, prom_week)
    suggest = _suggest(db, week.week_key, shops, with_promoter, prom_week)

    plan = _plan(db, owner, week, city)
    can_edit = _week_editable(db, week.week_key, actor) and (
        actor.role == "admin" or not rep or rep.status == "draft"
    )

    # План по продажам не редактируется: пока таргет за месяц есть, значения
    # берутся из `ba_target`. У сохранённого отчёта показываем снимок (его же
    # пишет save_report), у нового — живой таргет.
    if rep is not None:
        so_plan, h6_plan = _f(rep.so_plan), _f(rep.n600_plan)
        lt_plan, h4_plan = _f(rep.n600lite_plan), _f(rep.n400z9d_plan)
    else:
        so_plan, h6_plan = plan.so, plan.n600
        lt_plan, h4_plan = plan.n600lite, plan.n400z9d

    visits = sorted(
        (
            VisitOut(
                day_idx=v.day_idx,
                position=v.position,
                is_dayoff=v.is_dayoff,
                shop_id=v.shop_id,
                shop_name=v.shop_name,
                purpose=v.purpose,
                sales_week=_f(v.sales_week),
                nova_share=_f(v.nova_share),
                contact_person=v.contact_person,
                outcome=v.outcome,
            )
            for v in (rep.visits if rep else [])
        ),
        key=lambda v: (v.day_idx, v.position),
    )
    issues = sorted(
        (
            IssueOut(
                kind=i.kind,
                position=i.position,
                shop_id=i.shop_id,
                shop_name=i.shop_name,
                text=i.text,
            )
            for i in (rep.issues if rep else [])
        ),
        key=lambda i: (i.kind, i.position),
    )

    return ReportOut(
        exists=rep is not None,
        id=rep.id if rep else None,
        week_key=week.week_key,
        week_label=_week_label(week),
        week_start=week.week_start.isoformat(),
        week_end=week.week_end.isoformat(),
        user_id=owner.id,
        user_email=owner.email,
        ba_name=(rep.ba_name if rep else None) or owner.full_name,
        city=city,
        status=rep.status if rep else "draft",
        submitted_at=rep.submitted_at.isoformat() if rep and rep.submitted_at else None,
        updated_at=rep.updated_at.isoformat() if rep and rep.updated_at else None,
        can_edit=can_edit,
        visits_plan=rep.visits_plan if rep else None,
        visits_fact=rep.visits_fact if rep else None,
        so_plan=so_plan,
        so_fact=_f(rep.so_fact) if rep else None,
        n600_plan=h6_plan,
        n600_fact=_f(rep.n600_fact) if rep else None,
        n600lite_plan=lt_plan,
        n600lite_fact=_f(rep.n600lite_fact) if rep else None,
        n400z9d_plan=h4_plan,
        n400z9d_fact=_f(rep.n400z9d_fact) if rep else None,
        share_plan=_f(rep.share_plan) if rep else None,
        share_fact=_f(rep.share_fact) if rep else None,
        coffee_breaks=rep.coffee_breaks if rep else None,
        trained_sellers=rep.trained_sellers if rep else None,
        top_seller=rep.top_seller if rep else None,
        visits=visits,
        issues=issues,
        shops=[
            ShopOut(
                id=s.id,
                name=s.name,
                channel=s.channel,
                city=s.city,
                region=s.region,
                has_promoter=(s.name, s.channel) in with_promoter,
            )
            for s in shops
        ],
        cities=_scope_cities(db, owner),
        suggest=suggest,
        plan=plan,
    )


# ──────────────────────────────────────────────────────────────────────────
# Endpoints
# ──────────────────────────────────────────────────────────────────────────


@router.get("/weeks", response_model=WeeksOut)
def weeks(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WeeksOut:
    _ensure_access(user)
    ws = _weeks(db)
    return WeeksOut(
        weeks=[
            WeekOut(
                week_key=w.week_key,
                label=_week_label(w),
                week_start=w.week_start.isoformat(),
                week_end=w.week_end.isoformat(),
            )
            for w in ws
        ],
        default_week_key=_current_week_key(ws),
        edit_window_weeks=EDIT_WINDOW_WEEKS,
    )


@router.get("/report", response_model=ReportOut)
def get_report(
    week: int = Query(..., description="week_key YYYYWW"),
    user_id: int | None = Query(None, description="чей отчёт (только для admin)"),
    city: str | None = Query(None, description="переопределить город для подсказки"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ReportOut:
    _ensure_access(user)
    owner = _target_user(db, user, user_id)
    wk = _week_or_404(db, week)
    rep = _load_report(db, owner.id, week)
    return _build_out(db, user, owner, wk, rep, city_override=city or None)


@router.put("/report", response_model=ReportOut)
def save_report(
    payload: ReportIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ReportOut:
    """Сохраняет отчёт целиком (шапка + маршрутный лист + проблемы)."""
    _ensure_access(user)
    owner = _target_user(db, user, payload.user_id)
    wk = _week_or_404(db, payload.week_key)

    if not _week_editable(db, payload.week_key, user):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Неделя {_week_label(wk)} вне окна редактирования "
            f"(доступны последние {EDIT_WINDOW_WEEKS} недель)",
        )

    rep = _load_report(db, owner.id, payload.week_key)
    if rep is None:
        rep = BaWeeklyReport(user_id=owner.id, week_key=payload.week_key)
        db.add(rep)
    elif rep.status == "submitted" and user.role != "admin":
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Отчёт уже сдан — правки закрыты. Попросите админа вернуть его в черновик.",
        )

    city_norm = ", ".join(_split_cities(payload.city)) or None
    if city_norm and len(city_norm) > 255:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Слишком много городов в шапке отчёта"
        )

    # План по продажам приходит из `ba_target`, а не из формы — поле на странице
    # read-only. Пишем снимок при каждом сохранении: черновик подхватывает
    # актуальный таргет, сданный отчёт замораживается. Если таргета за месяц нет
    # (`plan.cities` пуст) — падаем на ручной ввод, иначе план был бы недоступен.
    plan = _plan(db, owner, wk, city_norm)
    locked = bool(plan.cities)

    rep.ba_name = payload.ba_name or owner.full_name
    rep.city = city_norm
    rep.visits_plan = payload.visits_plan
    rep.visits_fact = payload.visits_fact
    rep.so_plan = plan.so if locked else payload.so_plan
    rep.so_fact = payload.so_fact
    rep.n600_plan = plan.n600 if locked else payload.n600_plan
    rep.n600_fact = payload.n600_fact
    rep.n600lite_plan = plan.n600lite if locked else payload.n600lite_plan
    rep.n600lite_fact = payload.n600lite_fact
    rep.n400z9d_plan = plan.n400z9d if locked else payload.n400z9d_plan
    rep.n400z9d_fact = payload.n400z9d_fact
    rep.share_plan = payload.share_plan
    rep.share_fact = payload.share_fact
    rep.coffee_breaks = payload.coffee_breaks
    rep.trained_sellers = payload.trained_sellers
    rep.top_seller = payload.top_seller
    rep.updated_at = datetime.now(timezone.utc)

    # Строки переписываем целиком — форма присылает полный документ.
    rep.visits.clear()
    rep.issues.clear()
    db.flush()
    for v in payload.visits:
        if not (
            v.is_dayoff
            or v.shop_id
            or (v.shop_name or "").strip()
            or (v.purpose or "").strip()
            or (v.outcome or "").strip()
            or (v.contact_person or "").strip()
            or v.sales_week is not None
            or v.nova_share is not None
        ):
            continue  # пустая строка — не храним
        rep.visits.append(
            BaReportVisit(
                day_idx=v.day_idx,
                position=v.position,
                is_dayoff=v.is_dayoff,
                shop_id=v.shop_id,
                shop_name=(v.shop_name or "").strip() or None,
                purpose=v.purpose,
                sales_week=v.sales_week,
                nova_share=v.nova_share,
                contact_person=v.contact_person,
                outcome=v.outcome,
            )
        )
    for i in payload.issues:
        if not i.text.strip():
            continue
        rep.issues.append(
            BaReportIssue(
                kind=i.kind,
                position=i.position,
                shop_id=i.shop_id,
                shop_name=(i.shop_name or "").strip() or None,
                text=i.text.strip(),
            )
        )

    db.commit()
    db.refresh(rep)
    return _build_out(db, user, owner, wk, rep)


class SubmitPayload(BaseModel):
    week_key: int
    user_id: int | None = None


@router.post("/submit", response_model=ReportOut)
def submit_report(
    payload: SubmitPayload,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ReportOut:
    _ensure_access(user)
    owner = _target_user(db, user, payload.user_id)
    wk = _week_or_404(db, payload.week_key)
    rep = _load_report(db, owner.id, payload.week_key)
    if rep is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "Сначала сохраните отчёт"
        )
    rep.status = "submitted"
    rep.submitted_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(rep)
    return _build_out(db, user, owner, wk, rep)


@router.post("/reopen", response_model=ReportOut)
def reopen_report(
    payload: SubmitPayload,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ReportOut:
    """Вернуть сданный отчёт в черновик. Только admin."""
    if user.role != "admin":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Вернуть отчёт в черновик может только админ"
        )
    owner = _target_user(db, user, payload.user_id)
    wk = _week_or_404(db, payload.week_key)
    rep = _load_report(db, owner.id, payload.week_key)
    if rep is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Отчёт не найден")
    rep.status = "draft"
    rep.submitted_at = None
    db.commit()
    db.refresh(rep)
    return _build_out(db, user, owner, wk, rep)


@router.get("/list", response_model=ListOut)
def list_reports(
    week: int = Query(..., description="week_key YYYYWW"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ListOut:
    """Кто из BA сдал отчёт за неделю. Только admin."""
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Только для админов")
    _week_or_404(db, week)

    rows = db.execute(
        select(BaWeeklyReport, User, func.count(BaReportVisit.id))
        .join(User, User.id == BaWeeklyReport.user_id)
        .outerjoin(
            BaReportVisit,
            and_(
                BaReportVisit.report_id == BaWeeklyReport.id,
                BaReportVisit.is_dayoff.is_(False),
            ),
        )
        .where(BaWeeklyReport.week_key == week)
        .group_by(BaWeeklyReport.id, User.id)
        .order_by(User.full_name)
    ).all()

    out_rows = [
        ListRow(
            user_id=u.id,
            user_email=u.email,
            ba_name=r.ba_name or u.full_name,
            city=r.city,
            status=r.status,
            submitted_at=r.submitted_at.isoformat() if r.submitted_at else None,
            updated_at=r.updated_at.isoformat() if r.updated_at else None,
            visits_count=int(cnt or 0),
        )
        for r, u, cnt in rows
    ]

    have = {r.user_id for r in out_rows}
    ba_users = db.execute(
        select(User).where(
            User.is_active.is_(True),
            User.can_fill_ba_report.is_(True),
            User.id.notin_(have or {-1}),
        ).order_by(User.full_name)
    ).scalars().all()
    missing = [
        ListRow(
            user_id=u.id,
            user_email=u.email,
            ba_name=u.full_name,
            city=_default_city(u),
            status="none",
            submitted_at=None,
            updated_at=None,
            visits_count=0,
        )
        for u in ba_users
    ]
    return ListOut(week_key=week, rows=out_rows, missing=missing)


# ──────────────────────────────────────────────────────────────────────────
# Выгрузка в Excel — в форме исходного шаблона
# ──────────────────────────────────────────────────────────────────────────

_HEAD_FILL = PatternFill("solid", fgColor="1F4E78")
_HEAD_FONT = Font(color="FFFFFF", bold=True)
_SECTION_FILL = PatternFill("solid", fgColor="DDEBF7")
_THIN = Side(style="thin", color="B7C3D0")
_BORDER = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)


def _fmt_period(w: DimDate) -> str:
    def d(x: date) -> str:
        return x.strftime("%d.%m.%y")

    return f"{d(w.week_start)} - {d(w.week_end)} (W{w.week_number:02d})"


def _export_owners(db: Session, actor: User, user_id: int | None, week: int) -> list[User]:
    """Чьи отчёты попадут в книгу.

    Явный user_id — только он (как раньше). Без него: админу — ВСЕ BA за
    неделю (кто сдал отчёт + кто имеет право, но не сдал: пустой лист сразу
    показывает, кого не хватает), остальным — только свой.
    """
    if user_id is not None:
        return [_target_user(db, actor, user_id)]
    if actor.role != "admin":
        return [actor]

    with_report = set(
        db.execute(
            select(BaWeeklyReport.user_id).where(BaWeeklyReport.week_key == week)
        ).scalars()
    )
    owners = db.execute(
        select(User)
        .where(
            User.is_active.is_(True),
            or_(User.can_fill_ba_report.is_(True), User.id.in_(with_report or {0})),
        )
        .order_by(User.full_name, User.email)
    ).scalars().all()
    return list(owners) or [actor]


def _sheet_title(name: str | None, used: set[str]) -> str:
    """Имя листа: ФИО BA, без запрещённых Excel символов, ≤31 знака, уникальное."""
    base = (name or "BA").strip() or "BA"
    for ch in "[]:*?/\\":
        base = base.replace(ch, " ")
    base = " ".join(base.split())[:31]
    title, n = base, 2
    while title.lower() in used:
        suffix = f" ({n})"
        title = base[: 31 - len(suffix)] + suffix
        n += 1
    used.add(title.lower())
    return title


def _write_report_sheet(ws, data: ReportOut, wk: DimDate, filled: bool) -> None:
    """Рисует лист отчёта одного BA — структурой исходного шаблона."""

    def label(row: int, col: int, text: str, bold: bool = False) -> None:
        c = ws.cell(row=row, column=col, value=text)
        c.font = Font(bold=bold)

    # Шапка
    label(1, 1, "Период:", True)
    ws.cell(row=1, column=2, value=_fmt_period(wk))
    label(2, 1, "ФИО BA:", True)
    ws.cell(row=2, column=2, value=data.ba_name)
    label(3, 1, "Город:", True)
    ws.cell(row=3, column=2, value=data.city)
    if not filled:
        c = ws.cell(row=4, column=1, value="ОТЧЁТ НЕ ЗАПОЛНЕН")
        c.font = Font(bold=True, color="B91C1C")

    # 1. Общие результаты недели
    ws.cell(row=6, column=2, value=1).font = Font(bold=True)
    c = ws.cell(
        row=6, column=3,
        value="Общие результаты недели (Магазины без промоутеров)",
    )
    c.font = Font(bold=True)
    c.fill = _SECTION_FILL
    for col, title in ((4, "План на неделю"), (5, "Факт за неделю"), (6, "% Выполнения")):
        h = ws.cell(row=7, column=col, value=title)
        h.font = _HEAD_FONT
        h.fill = _HEAD_FILL
        h.alignment = Alignment(horizontal="center", wrap_text=True)

    metrics = [
        ("Количество визитов в магазины", data.visits_plan, data.visits_fact, False),
        ("Общие продажи (Sell-Out, шт)", data.so_plan, data.so_fact, False),
        ("Продажи N600", data.n600_plan, data.n600_fact, False),
        ("Продажи N600 lite", data.n600lite_plan, data.n600lite_fact, False),
        ("Продажи N400/Z9d", data.n400z9d_plan, data.n400z9d_fact, False),
        (
            "Средняя доля Nova в магазинах без промоутеров",
            data.share_plan, data.share_fact, True,
        ),
    ]
    row = 8
    for name, plan, fact, is_pct in metrics:
        ws.cell(row=row, column=3, value=name)
        pc = ws.cell(row=row, column=4, value=plan)
        fc = ws.cell(row=row, column=5, value=fact)
        rc = ws.cell(row=row, column=6)
        if is_pct:
            pc.number_format = fc.number_format = "0.0%"
        if plan not in (None, 0) and fact is not None:
            rc.value = f"=E{row}/D{row}"
            rc.number_format = "0.0%"
        for col in range(3, 7):
            ws.cell(row=row, column=col).border = _BORDER
        row += 1

    # 2. Маршрутный лист
    row += 2
    ws.cell(row=row, column=2, value=2).font = Font(bold=True)
    c = ws.cell(
        row=row, column=3,
        value="Детализация по посещенным магазинам (Маршрутный лист)",
    )
    c.font = Font(bold=True)
    c.fill = _SECTION_FILL
    row += 2
    headers = [
        "Дата", "Магазин", "Цель визита", "Продажи за неделю", "Доля Nova %",
        "Контактное лицо (с кем пили кофе/общались)", "Итог встречи & Договоренности",
    ]
    for i, h in enumerate(headers):
        cell = ws.cell(row=row, column=4 + i, value=h)
        cell.font = _HEAD_FONT
        cell.fill = _HEAD_FILL
        cell.alignment = Alignment(horizontal="center", wrap_text=True)
    row += 1

    by_day: dict[int, list[VisitOut]] = {}
    for v in data.visits:
        by_day.setdefault(v.day_idx, []).append(v)
    for day in range(7):
        items = by_day.get(day) or [None]
        for v in items:
            ws.cell(row=row, column=4, value=DAY_NAMES[day])
            if v is None:
                ws.cell(row=row, column=5, value="")
            elif v.is_dayoff:
                ws.cell(row=row, column=5, value="Выходной")
            else:
                ws.cell(row=row, column=5, value=v.shop_name)
                ws.cell(row=row, column=6, value=v.purpose)
                ws.cell(row=row, column=7, value=v.sales_week)
                sc = ws.cell(row=row, column=8, value=v.nova_share)
                sc.number_format = "0.0%"
                ws.cell(row=row, column=9, value=v.contact_person)
                oc = ws.cell(row=row, column=10, value=v.outcome)
                oc.alignment = Alignment(wrap_text=True, vertical="top")
            for col in range(4, 11):
                ws.cell(row=row, column=col).border = _BORDER
            row += 1

    # 3. Networking & Лояльность
    row += 2
    ws.cell(row=row, column=2, value=3).font = Font(bold=True)
    c = ws.cell(row=row, column=3, value="Networking & Лояльность")
    c.font = Font(bold=True)
    c.fill = _SECTION_FILL
    row += 1
    ws.cell(row=row, column=2, value="I.")
    ws.cell(row=row, column=3, value="Количество проведенных кофе-брейков / питчей:")
    ws.cell(row=row, column=4, value=data.coffee_breaks)
    row += 1
    ws.cell(row=row, column=2, value="II.")
    ws.cell(row=row, column=3, value="Сколько продавцов партнеров прошел краткий инструктаж:")
    ws.cell(row=row, column=4, value=data.trained_sellers)
    row += 1
    ws.cell(row=row, column=2, value="III.")
    ws.cell(row=row, column=3, value="Главный лояльный продавец недели (Адвокат бренда):")
    ws.cell(row=row, column=4, value=data.top_seller)

    # 4. Проблемы магазинов
    row += 3
    ws.cell(row=row, column=2, value=4).font = Font(bold=True)
    c = ws.cell(row=row, column=3, value="Проблемы, боли конкретных магазинов")
    c.font = Font(bold=True)
    c.fill = _SECTION_FILL
    row += 1
    for numeral, kind, title in (("I.", "stock", "Остатки"),
                                 ("II.", "competitor", "Активация конкурентов")):
        items = [i for i in data.issues if i.kind == kind]
        ws.cell(row=row, column=2, value=numeral)
        ws.cell(row=row, column=3, value=title)
        if not items:
            ws.cell(row=row, column=4, value="—")
            row += 1
            continue
        for it in items:
            text = f"{it.shop_name}: {it.text}" if it.shop_name else it.text
            ws.cell(row=row, column=4, value=text)
            row += 1

    widths = {1: 12, 2: 5, 3: 44, 4: 34, 5: 26, 6: 20, 7: 16, 8: 12, 9: 26, 10: 60}
    for col, w in widths.items():
        ws.column_dimensions[get_column_letter(col)].width = w


@router.get("/export.xlsx")
def export_xlsx(
    week: int = Query(...),
    user_id: int | None = Query(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Отчёты BA за неделю в .xlsx — по листу на каждого BA.

    Админ без user_id выгружает всех разом (лист = ФИО BA), BA — только себя.
    """
    _ensure_access(user)
    wk = _week_or_404(db, week)
    owners = _export_owners(db, user, user_id, week)

    wb = Workbook()
    wb.remove(wb.active)
    used: set[str] = set()
    for owner in owners:
        rep = _load_report(db, owner.id, week)
        data = _build_out(db, user, owner, wk, rep)
        ws = wb.create_sheet(_sheet_title(data.ba_name or owner.full_name, used))
        _write_report_sheet(ws, data, wk, filled=rep is not None)

    buf = BytesIO()
    wb.save(buf)
    suffix = f"{owners[0].id}" if len(owners) == 1 else f"all_{len(owners)}"
    name = f"BA_report_{_week_label(wk)}_{suffix}.xlsx"
    return Response(
        content=buf.getvalue(),
        media_type=(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ),
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )
