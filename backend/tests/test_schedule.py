"""Рабочий график: опоздание / ранний уход / нерабочий день (допуск 5 минут)."""
from datetime import datetime, time
from types import SimpleNamespace

import app.services.schedule as sch

PLAN = sch.DayPlan(off=False, start=time(11, 0), end=time(19, 0), days_off=[2], why="стандарт")
OFF = sch.DayPlan(off=True, start=time(11, 0), end=time(19, 0), days_off=[2], why="выходной")


def dt(h, m):
    return datetime(2026, 10, 22, h, m)


def test_late_with_tolerance():
    assert sch.checkin_flags(PLAN, dt(11, 5)) == []
    assert sch.checkin_flags(PLAN, dt(11, 6)) == ["late"]
    assert sch.checkin_flags(PLAN, dt(10, 30)) == []


def test_early_with_tolerance():
    assert sch.checkout_flags(PLAN, dt(11, 0), dt(18, 55)) == []
    assert sch.checkout_flags(PLAN, dt(11, 0), dt(18, 54)) == ["early"]
    assert sch.checkout_flags(PLAN, dt(11, 0), None) == []


def test_offday():
    assert sch.checkin_flags(OFF, dt(11, 0)) == ["offday"]
    assert sch.checkout_flags(OFF, dt(11, 0), dt(15, 0)) == []


def test_set_flags_keeps_other_flags_and_score():
    c = SimpleNamespace(fraud_flags="far,late", fraud_score=40)
    sch._set_flags(c, [])                      # заявка одобрена — опоздание снято
    assert c.fraud_flags == "far" and c.fraud_score == 30
    sch._set_flags(c, ["early"])
    assert c.fraud_flags == "far,early" and c.fraud_score == 40


def test_describe():
    assert sch.describe(time(10, 0), time(18, 0), [2, 6]) == "10:00–18:00, выходной: Ср, Вс"


def test_day_hours():
    row = SimpleNamespace(start_time=time(11, 0), end_time=time(19, 0), days_off=[2],
                          day_hours={"4": ["12:00", "20:00"], "5": ["10:00", "18:00"], "6": ["10:00", "18:00"]})
    assert sch._hours(row, 0) == (time(11, 0), time(19, 0))
    assert sch._hours(row, 5) == (time(10, 0), time(18, 0))
    assert sch.describe_row(row.start_time, row.end_time, row.days_off, row.day_hours) == (
        "Пн–Вт 11:00–19:00, Чт 11:00–19:00, Пт 12:00–20:00, Сб–Вс 10:00–18:00, выходной: Ср")
