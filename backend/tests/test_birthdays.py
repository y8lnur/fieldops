"""Автопоздравления и проверка даты рождения."""
from datetime import date

import pytest

from app.api.promoters import check_birth_date
from app.services import birthdays as b


def test_feb29_in_non_leap():
    assert b.celebration_day(date(2004, 2, 29), 2027) == date(2027, 2, 28)
    assert b.celebration_day(date(2004, 2, 29), 2028) == date(2028, 2, 29)
    assert b.celebration_day(date(2000, 5, 3), 2026) == date(2026, 5, 3)


def test_variants_differ():
    assert len(b.VARIANTS) >= 8
    assert b.variant_for(10, 2026) != b.variant_for(10, 2027)  # меняется год от года
    assert len({b.variant_for(pid, 2026) for pid in range(20)}) > 1


@pytest.mark.parametrize("v", range(8))
def test_text_ru_kk_with_name(v):
    t = b.birthday_text("Айгерим", v)
    for lang in ("ru", "kk"):
        assert "Айгерим" in t[lang]["title"] + t[lang]["body"]
        assert "{" not in t[lang]["title"] + t[lang]["body"]


def test_birth_date_age():
    today = date.today()
    assert check_birth_date(None) is None
    assert check_birth_date(date(today.year - 25, 1, 1))
    for bad in (date(today.year - 1, 1, 1), date(1905, 1, 1)):
        with pytest.raises(ValueError):
            check_birth_date(bad)
