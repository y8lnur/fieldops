"""Лимит формы (2 шт / 6 мес): окно, остаток, дата освобождения."""
from datetime import datetime
from types import SimpleNamespace

import app.api.lms_gifts as g

NOW = datetime(2026, 10, 21, 12, 0)


class FakeDB:
    def __init__(self, rows):
        self.rows = rows

    def execute(self, _q):
        return SimpleNamespace(all=lambda: self.rows)


def grp(qty=2, months=6):
    return SimpleNamespace(id=1, limit_qty=qty, limit_months=months)


def test_months_ago():
    assert g._months_ago(datetime(2026, 10, 21), 6) == datetime(2026, 4, 21)
    assert g._months_ago(datetime(2026, 1, 15), 2) == datetime(2025, 11, 15)
    assert g._months_ago(datetime(2026, 8, 31), 6) == datetime(2026, 2, 28)  # короче месяц
    assert g._months_ago(datetime(2026, 5, 1), -6) == datetime(2026, 11, 1)  # вперёд


def test_no_limit():
    assert g._limit_state(FakeDB([]), 1, grp(qty=None)) is None


def test_left(monkeypatch):
    monkeypatch.setattr(g, "_now", lambda: NOW)
    st = g._limit_state(FakeDB([(datetime(2026, 9, 1), 1)]), 1, grp())
    assert st["used"] == 1 and st["left"] == 1 and st["next_at"] is None


def test_full_next_slot(monkeypatch):
    monkeypatch.setattr(g, "_now", lambda: NOW)
    rows = [(datetime(2026, 6, 10), 1), (datetime(2026, 9, 1), 1)]
    st = g._limit_state(FakeDB(rows), 1, grp())
    assert st["left"] == 0
    assert st["next_at"] == datetime(2026, 12, 10)  # первый заказ выйдет из окна


def test_qty_two_in_one_order(monkeypatch):
    monkeypatch.setattr(g, "_now", lambda: NOW)
    st = g._limit_state(FakeDB([(datetime(2026, 8, 5), 2)]), 1, grp())
    assert st["left"] == 0 and st["next_at"] == datetime(2027, 2, 5)
