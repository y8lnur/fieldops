"""Общая работа с ISO-неделями.

Текущая неделя намеренно исключается из аналитики по промоутерам: табель за неё
заполняют по ходу недели, и пока он неполный, магазины без строки выглядели бы
как «без промоутера». Поэтому все страницы смотрят на последнюю ЗАВЕРШЁННУЮ
неделю. Заполнение табеля тоже идёт только по завершённым неделям.
"""

from datetime import date, datetime
from zoneinfo import ZoneInfo

ALMATY = ZoneInfo("Asia/Almaty")


def current_week_key(today: date | None = None) -> int:
    """week_key текущей недели в формате YYYYWW (ISO), по времени Алматы."""
    d = today or datetime.now(ALMATY).date()
    iso = d.isocalendar()
    return iso[0] * 100 + iso[1]
