"""Timesheet API — derived табель из чекинов + manual overrides от RM.

Derived logic per (promoter, date):
  1. timesheet_overrides exists → его статус (приоритет)
  2. fact_checkins exists для этого дня → 'work' с duration_hours
  3. day_of_week == promoter.weekly_dayoff → 'dayoff'
  4. date < hired_at OR date > fired_at → 'not_employed'
  5. иначе → 'absent' (RM должен поставить статус)
"""
from __future__ import annotations

import calendar
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, require_admin
from app.db.models import (
    DimPromoter,
    FactCheckin,
    TimesheetOverride,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/timesheets", tags=["timesheets"])

VALID_STATUSES = {
    "work", "dayoff", "sick", "vacation",
    "unpaid_leave", "maternity", "fired",
}


class TimesheetCell(BaseModel):
    """Один день одного промоутера в derived табеле."""
    date: date
    # derived status: work/dayoff/sick/vacation/unpaid_leave/maternity/absent/not_employed/fired
    status: str
    hours: float | None = None
    is_override: bool = False
    note: str | None = None


class TimesheetRow(BaseModel):
    promoter_id: int
    full_name: str
    channel: str
    promoter_type: str
    city: str | None
    shop_name: str | None
    cells: list[TimesheetCell]
    days_worked: int = 0
    days_dayoff: int = 0
    days_sick: int = 0
    days_vacation: int = 0
    days_unpaid: int = 0
    days_maternity: int = 0
    days_absent: int = 0


class TimesheetResponse(BaseModel):
    year_month: str  # 'YYYY-MM'
    days: list[date]
    rows: list[TimesheetRow]


class CellUpdate(BaseModel):
    promoter_id: int
    date: date
    status: str = Field(pattern="^(work|dayoff|sick|vacation|unpaid_leave|maternity|fired)$")
    note: str | None = None


def _month_days(year_month: str) -> tuple[date, date, list[date]]:
    y, m = map(int, year_month.split("-"))
    last_day = calendar.monthrange(y, m)[1]
    d_from = date(y, m, 1)
    d_to = date(y, m, last_day)
    return d_from, d_to, [date(y, m, d) for d in range(1, last_day + 1)]


@router.get("/{year_month}", response_model=TimesheetResponse)
def get_timesheet(
    year_month: str,
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    channel: str | None = None,
    promoter_type: str | None = None,
) -> TimesheetResponse:
    try:
        d_from, d_to, days = _month_days(year_month)
    except (ValueError, IndexError):
        raise HTTPException(400, "Неверный формат year_month, ожидается 'YYYY-MM'")

    # Запрашиваем активных промоутеров (+ уволенных в этом месяце)
    pq = select(DimPromoter).where(
        # активный ИЛИ уволен после начала месяца
        (DimPromoter.is_active.is_(True))
        | (DimPromoter.fired_at >= d_from)
    )
    if channel:
        pq = pq.where(DimPromoter.channel == channel)
    if promoter_type:
        pq = pq.where(DimPromoter.promoter_type == promoter_type)
    pq = pq.order_by(DimPromoter.channel, DimPromoter.full_name)
    promoters = db.execute(pq).scalars().all()
    if not promoters:
        return TimesheetResponse(year_month=year_month, days=days, rows=[])

    pids = [p.id for p in promoters]

    # Чекины за месяц — агрегируем часы по (promoter, date)
    checkins_rows = db.execute(
        select(
            FactCheckin.promoter_id,
            FactCheckin.checkin_date,
            func.sum(FactCheckin.duration_hours).label("hours"),
        )
        .where(
            FactCheckin.promoter_id.in_(pids),
            FactCheckin.checkin_date >= d_from,
            FactCheckin.checkin_date <= d_to,
        )
        .group_by(FactCheckin.promoter_id, FactCheckin.checkin_date)
    ).all()
    checkin_map: dict[tuple[int, date], float] = {
        (r.promoter_id, r.checkin_date): float(r.hours or 0) for r in checkins_rows
    }

    # Overrides
    overrides_rows = db.execute(
        select(TimesheetOverride).where(
            TimesheetOverride.promoter_id.in_(pids),
            TimesheetOverride.date >= d_from,
            TimesheetOverride.date <= d_to,
        )
    ).scalars().all()
    override_map: dict[tuple[int, date], TimesheetOverride] = {
        (o.promoter_id, o.date): o for o in overrides_rows
    }

    # Текущие магазины (для отображения в строке)
    from app.db.models import DimShop, PromoterAssignment
    cur_assignments = db.execute(
        select(PromoterAssignment.promoter_id, DimShop.name, DimShop.city)
        .outerjoin(DimShop, DimShop.id == PromoterAssignment.shop_id)
        .where(
            PromoterAssignment.promoter_id.in_(pids),
            PromoterAssignment.valid_to.is_(None),
        )
    ).all()
    shop_by_promoter = {r[0]: (r[1], r[2]) for r in cur_assignments}

    rows: list[TimesheetRow] = []
    for p in promoters:
        shop_name, shop_city = shop_by_promoter.get(p.id, (None, None))
        cells: list[TimesheetCell] = []
        days_worked = 0
        days_dayoff = 0
        days_sick = 0
        days_vacation = 0
        days_unpaid = 0
        days_maternity = 0
        days_absent = 0
        for d in days:
            ov = override_map.get((p.id, d))
            ch = checkin_map.get((p.id, d))
            if ov:
                cell = TimesheetCell(
                    date=d, status=ov.status,
                    hours=ch, is_override=True, note=ov.note,
                )
            elif ch:
                cell = TimesheetCell(date=d, status="work", hours=ch)
            elif (p.hired_at and d < p.hired_at) or (p.fired_at and d > p.fired_at):
                cell = TimesheetCell(date=d, status="not_employed")
            elif p.weekly_dayoff is not None and d.weekday() == p.weekly_dayoff:
                cell = TimesheetCell(date=d, status="dayoff")
            else:
                cell = TimesheetCell(date=d, status="absent")
            cells.append(cell)
            # Counters
            s = cell.status
            if s == "work":
                days_worked += 1
            elif s == "dayoff":
                days_dayoff += 1
            elif s == "sick":
                days_sick += 1
            elif s == "vacation":
                days_vacation += 1
            elif s == "unpaid_leave":
                days_unpaid += 1
            elif s == "maternity":
                days_maternity += 1
            elif s == "absent":
                days_absent += 1

        rows.append(TimesheetRow(
            promoter_id=p.id,
            full_name=p.full_name,
            channel=p.channel,
            promoter_type=p.promoter_type,
            city=shop_city or p.lms_city,
            shop_name=shop_name,
            cells=cells,
            days_worked=days_worked,
            days_dayoff=days_dayoff,
            days_sick=days_sick,
            days_vacation=days_vacation,
            days_unpaid=days_unpaid,
            days_maternity=days_maternity,
            days_absent=days_absent,
        ))

    return TimesheetResponse(year_month=year_month, days=days, rows=rows)


@router.put("/cell")
def upsert_cell(
    payload: CellUpdate,
    user: User = Depends(require_admin),  # пока admin only; можно расширить на RM
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Поставить/обновить override-статус для одного дня одного промоутера."""
    p = db.get(DimPromoter, payload.promoter_id)
    if not p:
        raise HTTPException(404, "Промоутер не найден")
    existing = db.get(TimesheetOverride, (payload.promoter_id, payload.date))
    if existing:
        existing.status = payload.status
        existing.note = payload.note
        existing.created_by_user_id = user.id
    else:
        db.add(TimesheetOverride(
            promoter_id=payload.promoter_id,
            date=payload.date,
            status=payload.status,
            note=payload.note,
            created_by_user_id=user.id,
        ))
    db.commit()
    return {"status": "ok"}


@router.delete("/cell")
def delete_cell(
    promoter_id: int,
    cell_date: date,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Снять override (возврат к derived значению)."""
    existing = db.get(TimesheetOverride, (promoter_id, cell_date))
    if not existing:
        return {"status": "not_found"}
    db.delete(existing)
    db.commit()
    return {"status": "ok"}
