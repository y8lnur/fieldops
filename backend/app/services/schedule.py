"""Рабочий график промоутера и флаги отклонения от него.

План на день (что ожидаем от промоутера), по убыванию приоритета:
  1. timesheet_overrides на эту дату — отпуск/БС/больничный/выходной → нерабочий;
     «work» → рабочий (перенесённый выходной). Их ставят заявки и РМ в табеле.
  2. promoter_schedule — последняя запись с valid_from ≤ дата (часы + выходные).
  3. Стандарт: 11:00–19:00, выходной — dim_promoters.weekly_dayoff, иначе среда.

Флаги на отметке: late (пришёл позже начала + допуск), early (ушёл раньше конца −
допуск), offday (отметка в нерабочий день). Заявка, одобренная задним числом,
пересчитывает флаги своих дней (recompute).
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import DimPromoter, FactCheckin, PromoterSchedule, TimesheetOverride

DEFAULT_START = time(11, 0)
DEFAULT_END = time(19, 0)
DEFAULT_DAY_OFF = 2  # среда (0=Пн … 6=Вс)
TOLERANCE = timedelta(minutes=5)
DOW = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]

# Статусы табеля: какие делают день нерабочим (work — наоборот, рабочим).
OFF_STATUSES = {"dayoff", "sick", "vacation", "unpaid_leave", "maternity", "fired"}
OFF_LABEL = {"dayoff": "выходной", "sick": "больничный", "vacation": "отпуск",
             "unpaid_leave": "БС", "maternity": "декрет", "fired": "уволен"}

# Отпуск/больничный/БС… — отметка в такой день помечается всегда, даже когда
# флаг «в выходной» выключен (SCHEDULE_OFFDAY_FLAG=false).
NOT_WORKING_LABELS = {v for k, v in OFF_LABEL.items() if k != "dayoff"}

SCHEDULE_FLAGS = ("late", "early", "offday")
FLAG_SCORE = 10


@dataclass
class DayPlan:
    off: bool
    start: time
    end: time
    days_off: list[int]
    why: str  # «стандарт», «график с 01.11», «отпуск (заявка)»…


def current_row(db: Session, promoter_id: int, d: date) -> PromoterSchedule | None:
    return db.execute(
        select(PromoterSchedule)
        .where(PromoterSchedule.promoter_id == promoter_id, PromoterSchedule.valid_from <= d)
        .order_by(PromoterSchedule.valid_from.desc()).limit(1)
    ).scalar_one_or_none()


def _hours(row: PromoterSchedule, weekday: int) -> tuple[time, time]:
    h = (row.day_hours or {}).get(str(weekday))
    if h:
        return time.fromisoformat(h[0]), time.fromisoformat(h[1])
    return row.start_time, row.end_time


def base_schedule(db: Session, promoter: DimPromoter, d: date) -> tuple[time, time, list[int], str]:
    """Часы смены именно в этот день недели + выходные дни недели + откуда взято."""
    row = current_row(db, promoter.id, d)
    if row:
        st, en = _hours(row, d.weekday())
        return st, en, sorted(row.days_off or []), f"график с {row.valid_from:%d.%m.%Y}"
    off = promoter.weekly_dayoff if promoter.weekly_dayoff is not None else DEFAULT_DAY_OFF
    return DEFAULT_START, DEFAULT_END, [off], "стандартный график"


def describe_row(start: time, end: time, days_off: list[int], day_hours: dict | None = None) -> str:
    """«Пн–Чт 11:00–19:00, Пт 12:00–20:00, Сб–Вс 10:00–18:00, выходной: Ср»."""
    if not day_hours:
        return describe(start, end, days_off)
    groups: list[tuple[str, list[int]]] = []
    for wd in range(7):
        if wd in days_off:
            continue
        h = day_hours.get(str(wd))
        txt = f"{h[0]}–{h[1]}" if h else f"{start:%H:%M}–{end:%H:%M}"
        if groups and groups[-1][0] == txt and groups[-1][1][-1] == wd - 1:
            groups[-1][1].append(wd)
        else:
            groups.append((txt, [wd]))
    parts = [(f"{DOW[g[0]]}–{DOW[g[-1]]}" if len(g) > 1 else DOW[g[0]]) + f" {txt}" for txt, g in groups]
    off = ", ".join(DOW[x] for x in sorted(days_off)) or "без выходных"
    return ", ".join(parts) + f", выходной: {off}"


def week_text(db: Session, promoter: DimPromoter, d: date) -> tuple[str, str]:
    """Текст графика недели и откуда он (для карточек и страницы промоутера)."""
    row = current_row(db, promoter.id, d)
    if row:
        return describe_row(row.start_time, row.end_time, row.days_off or [], row.day_hours), f"график с {row.valid_from:%d.%m.%Y}"
    st, en, off, why = base_schedule(db, promoter, d)
    return describe(st, en, off), why


def day_plan(db: Session, promoter: DimPromoter, d: date) -> DayPlan:
    start, end, days_off, why = base_schedule(db, promoter, d)
    ov = db.get(TimesheetOverride, (promoter.id, d))
    if ov is not None and ov.status in OFF_STATUSES:
        return DayPlan(True, start, end, days_off, OFF_LABEL.get(ov.status, ov.status))
    if ov is not None and ov.status == "work":
        if ov.start_time and ov.end_time:
            return DayPlan(False, ov.start_time, ov.end_time, days_off, "другие часы (заявка)")
        return DayPlan(False, start, end, days_off, "рабочий (перенос выходного)")
    return DayPlan(d.weekday() in days_off, start, end, days_off, why)


def checkin_flags(plan: DayPlan, checkin_at: datetime | None) -> list[str]:
    if plan.off:
        return ["offday"]
    if checkin_at and checkin_at > datetime.combine(checkin_at.date(), plan.start) + TOLERANCE:
        return ["late"]
    return []


def checkout_flags(plan: DayPlan, checkin_at: datetime | None, checkout_at: datetime | None) -> list[str]:
    if plan.off or not checkout_at or not checkin_at or checkout_at.date() != checkin_at.date():
        return []
    if checkout_at < datetime.combine(checkout_at.date(), plan.end) - TOLERANCE:
        return ["early"]
    return []


def _set_flags(c: FactCheckin, schedule_flags: list[str]) -> None:
    """Заменяет флаги графика на отметке, не трогая остальные (гео, лицо…)."""
    old = [f for f in (c.fraud_flags or "").split(",") if f]
    keep = [f for f in old if f not in SCHEDULE_FLAGS]
    removed = len(old) - len(keep)
    new = keep + schedule_flags
    c.fraud_flags = ",".join(new) or None
    c.fraud_score = max(0, (c.fraud_score or 0) - removed * FLAG_SCORE + len(schedule_flags) * FLAG_SCORE)


def _has_own_schedule(db: Session, promoter_id: int) -> bool:
    return db.execute(select(PromoterSchedule.id).where(PromoterSchedule.promoter_id == promoter_id).limit(1)).first() is not None


def apply_to_checkin(db: Session, c: FactCheckin) -> None:
    """Пересчитать флаги графика у одной отметки промоутера (на чекине и чекауте).
    Пока стандартный график не подтверждён (SCHEDULE_FLAGS_DEFAULT=false в .env),
    флаги ставим только тем, кому график заведён явно (promoter_schedule)."""
    if c.promoter_id is None or c.checkin_at is None:
        return
    p = db.get(DimPromoter, c.promoter_id)
    if p is None:
        return
    from app.core.config import settings
    if not settings.schedule_flags_default and not _has_own_schedule(db, p.id):
        _set_flags(c, [])
        return
    plan = day_plan(db, p, c.checkin_date)
    if plan.off and not settings.schedule_offday_flag and plan.why not in NOT_WORKING_LABELS:
        # активный период: выход на своём выходном — норма; часы проверяем как в рабочий
        plan.off = False
    _set_flags(c, checkin_flags(plan, c.checkin_at) + checkout_flags(plan, c.checkin_at, c.checkout_at))


def recompute(db: Session, promoter_id: int, d_from: date, d_to: date | None = None) -> int:
    """Пересчитать флаги графика у отметок промоутера за период (после одобрения
    заявки или правки графика). Возвращает число отметок."""
    q = select(FactCheckin).where(FactCheckin.promoter_id == promoter_id, FactCheckin.checkin_date >= d_from)
    if d_to is not None:
        q = q.where(FactCheckin.checkin_date <= d_to)
    rows = db.execute(q).scalars().all()
    for c in rows:
        apply_to_checkin(db, c)
    return len(rows)


def describe(start: time, end: time, days_off: list[int]) -> str:
    off = ", ".join(DOW[d] for d in sorted(days_off)) or "без выходных"
    return f"{start:%H:%M}–{end:%H:%M}, выходной: {off}"
