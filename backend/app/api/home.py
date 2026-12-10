"""Сводка для главной страницы менеджера (/app).

GET /api/home/summary — живые цифры в скоупе пользователя (каналы×регионы×города;
пустой список у пользователя = без ограничения):
  - продажи текущей недели (последняя неделя с данными в скоупе) + WoW;
  - промоутеров на смене прямо сейчас (открытые живые чекины);
  - чекинов сегодня;
  - очередь модерации (флаги + не проверено) — рендерится только админу;
  - свежесть данных по каналам: последняя неделя продаж/стока vs ожидаемая
    (последняя завершённая ISO-неделя).
"""
from __future__ import annotations

from datetime import date, timedelta

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.db.models import DimShop, FactCheckin, FactSalesOut, FactStock, User
from app.db.session import get_db

router = APIRouter(prefix="/api/home", tags=["home"])


# Каналы без регулярных загрузок — в блоке свежести не показываем.
HIDDEN_FRESHNESS = {"ALS", "DNS", "KC"}


class ChannelFreshness(BaseModel):
    channel: str
    sales_week: int | None
    stock_week: int | None


class HomeSummary(BaseModel):
    week_key: int | None
    week_label: str | None
    sales: int
    sales_wow_pct: float | None
    on_shift_now: int
    checkins_today: int
    review_pending: int  # с флагами и не проверены (для админа)
    expected_week: int  # последняя завершённая ISO-неделя
    channels: list[ChannelFreshness]


def _week_label(wk: int) -> str:
    return f"{wk // 100}-W{wk % 100:02d}"


@router.get("/summary", response_model=HomeSummary)
def home_summary(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HomeSummary:
    channels = [c.channel for c in user.channels]
    regions = [r.region for r in user.regions]
    cities = [c.city for c in user.cities]

    # ── условия скоупа (пусто = без ограничения) ──
    def sales_conds():
        c = []
        if channels:
            c.append(FactSalesOut.channel.in_(channels))
        if regions:
            c.append(DimShop.region.in_(regions))
        if cities:
            c.append(DimShop.city.in_(cities))
        return c

    def shop_conds():
        c = []
        if channels:
            c.append(DimShop.channel.in_(channels))
        if regions:
            c.append(DimShop.region.in_(regions))
        if cities:
            c.append(DimShop.city.in_(cities))
        return c

    sales_join = and_(
        DimShop.name == FactSalesOut.shop_name,
        DimShop.channel == FactSalesOut.channel,
    )

    # ── продажи: последняя неделя с данными в скоупе + WoW ──
    week = db.execute(
        select(func.max(FactSalesOut.week_key))
        .join(DimShop, sales_join)
        .where(*sales_conds())
    ).scalar()

    sales = 0
    wow: float | None = None
    if week:
        def _sum(wk: int) -> float:
            return float(db.execute(
                select(func.coalesce(func.sum(FactSalesOut.qty), 0))
                .join(DimShop, sales_join)
                .where(FactSalesOut.week_key == wk, *sales_conds())
            ).scalar() or 0)

        sales = int(_sum(week))
        # предыдущая неделя (по ключу может быть год-переход — берём max < week)
        prev_week = db.execute(
            select(func.max(FactSalesOut.week_key))
            .join(DimShop, sales_join)
            .where(FactSalesOut.week_key < week, *sales_conds())
        ).scalar()
        if prev_week:
            prev = _sum(prev_week)
            if prev > 0:
                wow = round((sales - prev) / prev * 100, 1)

    # ── чекины (живые) в скоупе магазинов — только для checkin-admin ──
    from app.auth.deps import is_checkin_admin

    def checkin_q(*extra):
        stmt = (
            select(func.count(FactCheckin.id))
            .outerjoin(DimShop, DimShop.id == FactCheckin.shop_id)
            .where(*extra)
        )
        # тот же скоуп, что на /app/admin/checkins: админ — всё, у остальных офисы
        # от канала освобождены (иначе отметка сотрудника в офисе выпадала)
        if user.role != "admin":
            from app.api.checkin_admin import _scope_conds
            stmt = stmt.where(*_scope_conds(user))
        return int(db.execute(stmt).scalar() or 0)

    on_shift = today_cnt = pending = 0
    if is_checkin_admin(user):
        # как «Сейчас на смене» на /app/admin/checkins: только сегодняшние без чекаута
        # (забытые чекауты прошлых дней — не «на смене»), промоутеры + сотрудники
        on_shift = checkin_q(
            FactCheckin.checkout_at.is_(None), FactCheckin.checkin_date == date.today()
        )
        today_cnt = checkin_q(FactCheckin.checkin_date == date.today())
        pending = checkin_q(
            FactCheckin.review_status == "pending",
            or_(FactCheckin.fraud_flags.is_not(None), FactCheckin.fraud_score > 0),
            FactCheckin.source == "app",
        )

    # ── свежесть данных по каналам (только скоуп каналов; регион не важен) ──
    def _max_by_channel(model) -> dict[str, int]:
        stmt = select(model.channel, func.max(model.week_key)).group_by(model.channel)
        if channels:
            stmt = stmt.where(model.channel.in_(channels))
        return {c: w for c, w in db.execute(stmt).all()}

    sales_w = _max_by_channel(FactSalesOut)
    stock_w = _max_by_channel(FactStock)
    iso = (date.today() - timedelta(days=7)).isocalendar()
    expected = iso.year * 100 + iso.week
    freshness = [
        ChannelFreshness(channel=c, sales_week=sales_w.get(c), stock_week=stock_w.get(c))
        for c in sorted(set(sales_w) | set(stock_w) | set(channels))
        if c not in HIDDEN_FRESHNESS
    ]

    return HomeSummary(
        expected_week=expected,
        channels=freshness,
        week_key=week,
        week_label=_week_label(week) if week else None,
        sales=sales,
        sales_wow_pct=wow,
        on_shift_now=on_shift,
        checkins_today=today_cnt,
        review_pending=pending,
    )
