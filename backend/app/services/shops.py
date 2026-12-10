"""Отображение магазинов на экранах."""
from __future__ import annotations


def shop_label(shop) -> str:
    """Человекочитаемое имя: display_name (если задано) или name."""
    return (getattr(shop, "display_name", None) or shop.name or "").strip()
