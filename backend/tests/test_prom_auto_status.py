"""Автостатус «Заполнить статусы» из отметок и заявок (07.12.2026)."""
from datetime import date

from app.api.prom_editor import decide_promoter_status, leave_overlaps, shop_status_from

WS, WE = date(2026, 11, 30), date(2026, 12, 6)


def test_four_days_active_even_with_sick_leave():
    st, note = decide_promoter_status(4, [("sick_leave", 1, date(2026, 12, 5), None)])
    assert st == "active" and "4 дн." in note


def test_three_days_no_requests_absent():
    assert decide_promoter_status(3, [])[0] == "absent"
    assert decide_promoter_status(0, [])[0] == "absent"


def test_requests_map_to_status_sick_first():
    leaves = [("vacation", 7, date(2026, 12, 1), date(2026, 12, 10)),
              ("sick_leave", 9, date(2026, 12, 3), None)]
    st, note = decide_promoter_status(1, leaves)
    assert st == "sick_leave" and "№9" in note
    assert decide_promoter_status(0, [("unpaid_leave", 3, WS, WE)])[0] == "vacation"


def test_leave_overlap():
    assert leave_overlaps({"date_from": "2026-12-06"}, WS, WE) == (date(2026, 12, 6), None)
    assert leave_overlaps({"date_from": "2026-11-01", "date_to": "2026-11-29"}, WS, WE) is None
    assert leave_overlaps({"date_from": "2026-12-07"}, WS, WE) is None
    assert leave_overlaps({"date_from": "2026-11-20"}, WS, WE) == (date(2026, 11, 20), None)
    assert leave_overlaps({}, WS, WE) is None


def test_shop_status():
    assert shop_status_from(["active", "absent"]) == ("active", 1)
    assert shop_status_from(["absent", "sick_leave"]) == ("sick_leave", 0)
    assert shop_status_from(["vacation", "absent"]) == ("vacation", 0)
    assert shop_status_from(["absent"]) == ("absent", 0)
    assert shop_status_from(["unknown", "closed"]) is None
