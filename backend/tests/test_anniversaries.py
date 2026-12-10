"""Годовщина работы: склонение лет, имя из ФИО, текст поста."""
from app.services import anniversaries as an


def test_years_ru():
    assert [an.years_ru(n) for n in (1, 2, 4, 5, 11, 12, 21, 22, 25)] == [
        "1 год", "2 года", "4 года", "5 лет", "11 лет", "12 лет", "21 год", "22 года", "25 лет"]


def test_first_name_both_orders():
    assert an.first_name("Беков Арман Ерланович") == "Арман"
    assert an.first_name("Олег Петров") == "Олег"
    assert an.first_name("Ерлан Жумабеков") == "Ерлан"
    assert an.first_name("Касымова Алия") == "Алия"
    assert an.first_name("Жүсіп Шахназар Нұралыұлы") == "Шахназар"


def test_text_all_variants():
    for v in range(len(an.VARIANTS)):
        t = an.anniversary_text("Азамат", 3, v)
        assert "Азамат" in t["ru"]["title"] + t["ru"]["body"] and "3 года" in t["ru"]["title"] + t["ru"]["body"]
        assert "3 жыл" in t["kk"]["title"] + t["kk"]["body"]
