"""Перенос промоутеров конкурентов на новую неделю (prom_editor.competitor_carry).

Баг 30.11.2026: РМ ставил Apple/Huawei = 0, а через неделю там снова было 1 —
ноль удалялся, и переносилась более старая неделя с единицами.
"""
from app.api.prom_editor import competitor_carry

SHOP = ("22B02", "SU")


def test_zero_is_not_resurrected():
    prev = [
        (*SHOP, 202646, "Apple", 1), (*SHOP, 202646, "Huawei", 1),
        # неделя 47: РМ поставил нули — строки с 0 хранятся
        (*SHOP, 202647, "Apple", 0), (*SHOP, 202647, "Huawei", 0),
    ]
    assert competitor_carry({SHOP}, prev) == {}


def test_carries_latest_week_only():
    prev = [
        (*SHOP, 202646, "Apple", 2), (*SHOP, 202646, "Vivo", 1),
        (*SHOP, 202647, "Apple", 1), (*SHOP, 202647, "Huawei", 0),
    ]
    assert competitor_carry({SHOP}, prev) == {SHOP: [("Apple", 1)]}


def test_shop_with_rows_this_week_is_skipped():
    prev = [(*SHOP, 202647, "Apple", 1)]
    assert competitor_carry(set(), prev) == {}


def test_order_of_rows_does_not_matter():
    prev = [(*SHOP, 202647, "Oppo", 3), (*SHOP, 202640, "Apple", 1)]
    assert competitor_carry({SHOP}, list(reversed(prev))) == {SHOP: [("Oppo", 3)]}
