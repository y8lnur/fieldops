"""Выгрузка данных наружу: PSI (sell-out + сток) и IHS.

Машинный API для Power BI / Excel / скриптов — в отличие от страниц
(/api/regions/psi, /api/ihs), которые отдают уже посчитанный дашборд, здесь
идут ПЛОСКИЕ СТРОКИ фактов, склеенные со справочниками.

Аутентификация — любая из двух:
  * заголовок X-API-Key (ключи в .env: data_api_keys="label:key,label2:key2");
    ключ видит все каналы/регионы;
  * обычная кука сессии (тогда действует скоуп пользователя: каналы,
    регионы, города).

Формат: ?format=json (по умолчанию) или ?format=csv (UTF-8 с BOM — Excel
открывает без плясок с кодировкой).

    curl -H "X-API-Key: <ключ>" \
      "https://app.example.com/api/v1/data/psi?week_from=202501&format=csv" -o psi.csv
"""
from __future__ import annotations

import csv
import secrets
from io import StringIO
from typing import Any

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Query, Response, status
from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.auth.deps import COOKIE_NAME
from app.auth.security import decode_token
from app.core.config import settings
from app.db.models import (
    DimDate,
    DimDevice,
    DimShop,
    FactIHS,
    FactSalesOut,
    FactStock,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/v1/data", tags=["data-api"])

MAX_LIMIT = 200_000
DEFAULT_LIMIT = 50_000


# ---------------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------------


class Caller:
    """Кто дёргает API и какой у него скоуп (пустой список = без ограничений)."""

    def __init__(
        self,
        name: str,
        channels: list[str] | None = None,
        regions: list[str] | None = None,
        cities: list[str] | None = None,
    ) -> None:
        self.name = name
        self.channels = channels or []
        self.regions = regions or []
        self.cities = cities or []


def _resolve_api_key(provided: str) -> str | None:
    for key, label in settings.data_api_keys_map.items():
        if secrets.compare_digest(provided, key):
            return label
    return None


def get_caller(
    x_api_key: str | None = Header(default=None),
    access_token: str | None = Cookie(default=None, alias=COOKIE_NAME),
    db: Session = Depends(get_db),
) -> Caller:
    if x_api_key:
        label = _resolve_api_key(x_api_key)
        if not label:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Неверный API-ключ")
        return Caller(f"key:{label}")

    if access_token:
        payload = decode_token(access_token)
        if payload and "sub" in payload:
            user = db.get(User, int(payload["sub"]))
            if user and user.is_active:
                return Caller(
                    f"user:{user.email}",
                    [c.channel for c in user.channels],
                    [r.region for r in user.regions],
                    [c.city for c in user.cities],
                )

    raise HTTPException(
        status.HTTP_401_UNAUTHORIZED,
        "Нужен заголовок X-API-Key или вход в платформу",
    )


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _csv_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [s.strip() for s in raw.split(",") if s.strip()]


def _intersect(selected: list[str], allowed: list[str]) -> list[str] | None:
    """Пересечение выбора со скоупом. None = «результат заведомо пустой»."""
    if not allowed:
        return selected
    if not selected:
        return list(allowed)
    out = [s for s in selected if s in allowed]
    return out or None


def _num(v: Any) -> float | None:
    return None if v is None else float(v)


def _respond(
    rows: list[dict[str, Any]],
    columns: list[str],
    fmt: str,
    filename: str,
    meta: dict[str, Any],
) -> Any:
    if fmt == "csv":
        buf = StringIO()
        w = csv.DictWriter(buf, fieldnames=columns, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
        return Response(
            # BOM — иначе Excel на Windows читает кириллицу как кракозябры.
            content="﻿" + buf.getvalue(),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{filename}.csv"'},
        )
    return {"meta": meta, "columns": columns, "rows": rows}


def _device_dim():
    """Справочник девайсов, схлопнутый до модели.

    В dim_devices ключ (model, color) — джойн по одной модели размножил бы
    строки фактов (они приходят без цвета) и завысил суммы. Атрибуты
    short/product/series/price_band у цветов одной модели одинаковые.
    """
    return (
        select(
            DimDevice.model.label("model"),
            func.max(DimDevice.short).label("short"),
            func.max(DimDevice.product).label("product"),
            func.max(DimDevice.series).label("series"),
            func.max(DimDevice.price_band).label("price_band"),
        )
        .group_by(DimDevice.model)
        .subquery()
    )


def _paginate(stmt: Select, limit: int, offset: int) -> Select:
    return stmt.limit(limit).offset(offset)


# ---------------------------------------------------------------------------
# /weeks — какие недели вообще есть (чтобы качать инкрементально)
# ---------------------------------------------------------------------------


@router.get("/weeks")
def weeks(
    caller: Caller = Depends(get_caller),
    db: Session = Depends(get_db),
    fmt: str = Query("json", alias="format", pattern="^(json|csv)$"),
) -> Any:
    fact_weeks = (
        select(FactSalesOut.week_key)
        .union(select(FactStock.week_key), select(FactIHS.week_key))
        .subquery()
    )
    stmt = (
        select(
            DimDate.week_key,
            DimDate.year,
            DimDate.week_number,
            DimDate.month_number,
            DimDate.week_start,
            DimDate.week_end,
        )
        .where(DimDate.week_key.in_(select(fact_weeks.c.week_key)))
        .order_by(DimDate.week_key)
    )
    rows = [
        {
            "week_key": r.week_key,
            "year": r.year,
            "week_number": r.week_number,
            "month_number": r.month_number,
            "week_start": r.week_start.isoformat(),
            "week_end": r.week_end.isoformat(),
        }
        for r in db.execute(stmt)
    ]
    cols = ["week_key", "year", "week_number", "month_number", "week_start", "week_end"]
    return _respond(rows, cols, fmt, "weeks", {"caller": caller.name, "count": len(rows)})


# ---------------------------------------------------------------------------
# /psi — sell-out и сток по неделя × магазин × модель
# ---------------------------------------------------------------------------

PSI_COLUMNS = [
    "week_key", "week_start", "week_end", "year", "month_number",
    "channel", "region", "city", "shop", "shop_type", "store_grade",
    "device", "device_short", "product", "series", "price_band",
    "sell_out_qty", "stock_qty",
]


def _fact_agg(model, channels: list[str], shops: list[str], week_from, week_to):
    """Агрегат факта до (week, channel, shop, device) — в фактах бывают дубли."""
    stmt = select(
        model.week_key.label("week_key"),
        model.channel.label("channel"),
        model.shop_name.label("shop_name"),
        model.device_name.label("device_name"),
        func.sum(model.qty).label("qty"),
    ).group_by(model.week_key, model.channel, model.shop_name, model.device_name)
    if week_from is not None:
        stmt = stmt.where(model.week_key >= week_from)
    if week_to is not None:
        stmt = stmt.where(model.week_key <= week_to)
    if channels:
        stmt = stmt.where(model.channel.in_(channels))
    if shops:
        stmt = stmt.where(model.shop_name.in_(shops))
    return stmt.subquery()


@router.get("/psi")
def psi_rows(
    caller: Caller = Depends(get_caller),
    db: Session = Depends(get_db),
    week_from: int | None = Query(None, description="week_key YYYYWW, включительно"),
    week_to: int | None = Query(None, description="week_key YYYYWW, включительно"),
    channels: str | None = Query(None, description="CSV каналов, напр. MM,TD"),
    regions: str | None = Query(None, description="CSV регионов"),
    cities: str | None = Query(None, description="CSV городов"),
    shops: list[str] | None = Query(
        None, description="повторяющийся параметр (в именах магазинов есть запятые)"
    ),
    products: str | None = Query(None, description="CSV product, напр. TC"),
    fmt: str = Query("json", alias="format", pattern="^(json|csv)$"),
    limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
    offset: int = Query(0, ge=0),
) -> Any:
    sel_ch = _intersect(_csv_list(channels), caller.channels)
    sel_rg = _intersect(_csv_list(regions), caller.regions)
    sel_ct = _intersect(_csv_list(cities), caller.cities)
    meta: dict[str, Any] = {
        "caller": caller.name, "week_from": week_from, "week_to": week_to,
        "limit": limit, "offset": offset,
    }
    if sel_ch is None or sel_rg is None or sel_ct is None:
        return _respond([], PSI_COLUMNS, fmt, "psi", {**meta, "count": 0, "has_more": False})

    sel_shops = [s.strip() for s in (shops or []) if s.strip()]
    so = _fact_agg(FactSalesOut, sel_ch, sel_shops, week_from, week_to)
    st = _fact_agg(FactStock, sel_ch, sel_shops, week_from, week_to)

    # FULL OUTER JOIN: строка нужна и когда есть только продажи, и когда только сток.
    key_week = func.coalesce(so.c.week_key, st.c.week_key)
    key_ch = func.coalesce(so.c.channel, st.c.channel)
    key_shop = func.coalesce(so.c.shop_name, st.c.shop_name)
    key_dev = func.coalesce(so.c.device_name, st.c.device_name)
    dev = _device_dim()

    stmt = (
        select(
            key_week.label("week_key"),
            key_ch.label("channel"),
            key_shop.label("shop"),
            key_dev.label("device"),
            so.c.qty.label("sell_out_qty"),
            st.c.qty.label("stock_qty"),
            DimDate.week_start, DimDate.week_end, DimDate.year, DimDate.month_number,
            DimShop.region, DimShop.city, DimShop.type.label("shop_type"),
            DimShop.store_grade,
            dev.c.short, dev.c.product, dev.c.series, dev.c.price_band,
        )
        .select_from(so)
        .join(
            st,
            (so.c.week_key == st.c.week_key)
            & (so.c.channel == st.c.channel)
            & (so.c.shop_name == st.c.shop_name)
            & (so.c.device_name == st.c.device_name),
            full=True,
        )
        .join(DimDate, DimDate.week_key == key_week, isouter=True)
        .join(
            DimShop,
            (DimShop.name == key_shop) & (DimShop.channel == key_ch),
            isouter=True,
        )
        .join(dev, dev.c.model == key_dev, isouter=True)
        .order_by(key_week, key_ch, key_shop, key_dev)
    )
    if sel_rg:
        stmt = stmt.where(DimShop.region.in_(sel_rg))
    if sel_ct:
        stmt = stmt.where(DimShop.city.in_(sel_ct))
    sel_pr = _csv_list(products)
    if sel_pr:
        stmt = stmt.where(dev.c.product.in_(sel_pr))

    rows = [
        {
            "week_key": r.week_key,
            "week_start": r.week_start.isoformat() if r.week_start else None,
            "week_end": r.week_end.isoformat() if r.week_end else None,
            "year": r.year,
            "month_number": r.month_number,
            "channel": r.channel,
            "region": r.region,
            "city": r.city,
            "shop": r.shop,
            "shop_type": r.shop_type,
            "store_grade": r.store_grade,
            "device": r.device,
            "device_short": r.short,
            "product": r.product,
            "series": r.series,
            "price_band": r.price_band,
            "sell_out_qty": _num(r.sell_out_qty),
            "stock_qty": _num(r.stock_qty),
        }
        for r in db.execute(_paginate(stmt, limit, offset))
    ]
    meta["count"] = len(rows)
    meta["has_more"] = len(rows) == limit
    return _respond(rows, PSI_COLUMNS, fmt, "psi", meta)


# ---------------------------------------------------------------------------
# /ihs — доля Nova в продажах магазина
# ---------------------------------------------------------------------------

IHS_COLUMNS = [
    "week_key", "week_start", "week_end", "year", "month_number",
    "channel", "region", "city", "shop", "shop_type", "store_grade",
    "ihs_share_pct", "nova_so_qty", "store_so_qty", "source",
]

IHS_PRODUCT = "TC"  # IHS считается только по смартфонам


@router.get("/ihs")
def ihs_rows(
    caller: Caller = Depends(get_caller),
    db: Session = Depends(get_db),
    week_from: int | None = Query(None, description="week_key YYYYWW, включительно"),
    week_to: int | None = Query(None, description="week_key YYYYWW, включительно"),
    channels: str | None = Query(None),
    regions: str | None = Query(None),
    cities: str | None = Query(None),
    shops: list[str] | None = Query(None),
    fmt: str = Query("json", alias="format", pattern="^(json|csv)$"),
    limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
    offset: int = Query(0, ge=0),
) -> Any:
    sel_ch = _intersect(_csv_list(channels), caller.channels)
    sel_rg = _intersect(_csv_list(regions), caller.regions)
    sel_ct = _intersect(_csv_list(cities), caller.cities)
    meta: dict[str, Any] = {
        "caller": caller.name, "week_from": week_from, "week_to": week_to,
        "limit": limit, "offset": offset,
    }
    if sel_ch is None or sel_rg is None or sel_ct is None:
        return _respond([], IHS_COLUMNS, fmt, "ihs", {**meta, "count": 0, "has_more": False})

    sel_shops = [s.strip() for s in (shops or []) if s.strip()]

    # Nova sell-out по смартфонам — числитель для расчёта store SO.
    dev = _device_dim()
    so = (
        select(
            FactSalesOut.week_key.label("week_key"),
            FactSalesOut.channel.label("channel"),
            FactSalesOut.shop_name.label("shop_name"),
            func.sum(FactSalesOut.qty).label("qty"),
        )
        .join(dev, dev.c.model == FactSalesOut.device_name)
        .where(dev.c.product == IHS_PRODUCT)
        .group_by(FactSalesOut.week_key, FactSalesOut.channel, FactSalesOut.shop_name)
        .subquery()
    )

    stmt = (
        select(
            FactIHS.week_key, FactIHS.channel,
            FactIHS.shop_name.label("shop"),
            FactIHS.share_pct, FactIHS.set_by_user_id,
            so.c.qty.label("nova_so_qty"),
            DimDate.week_start, DimDate.week_end, DimDate.year, DimDate.month_number,
            DimShop.region, DimShop.city, DimShop.type.label("shop_type"),
            DimShop.store_grade,
        )
        .join(
            so,
            (so.c.week_key == FactIHS.week_key)
            & (so.c.channel == FactIHS.channel)
            & (so.c.shop_name == FactIHS.shop_name),
            isouter=True,
        )
        .join(DimDate, DimDate.week_key == FactIHS.week_key, isouter=True)
        .join(
            DimShop,
            (DimShop.name == FactIHS.shop_name) & (DimShop.channel == FactIHS.channel),
            isouter=True,
        )
        .order_by(FactIHS.week_key, FactIHS.channel, FactIHS.shop_name)
    )
    if week_from is not None:
        stmt = stmt.where(FactIHS.week_key >= week_from)
    if week_to is not None:
        stmt = stmt.where(FactIHS.week_key <= week_to)
    if sel_ch:
        stmt = stmt.where(FactIHS.channel.in_(sel_ch))
    if sel_shops:
        stmt = stmt.where(FactIHS.shop_name.in_(sel_shops))
    if sel_rg:
        stmt = stmt.where(DimShop.region.in_(sel_rg))
    if sel_ct:
        stmt = stmt.where(DimShop.city.in_(sel_ct))

    rows = []
    for r in db.execute(_paginate(stmt, limit, offset)):
        share = _num(r.share_pct)
        nova = _num(r.nova_so_qty)
        store = round(nova / share, 2) if (share and nova is not None) else None
        rows.append(
            {
                "week_key": r.week_key,
                "week_start": r.week_start.isoformat() if r.week_start else None,
                "week_end": r.week_end.isoformat() if r.week_end else None,
                "year": r.year,
                "month_number": r.month_number,
                "channel": r.channel,
                "region": r.region,
                "city": r.city,
                "shop": r.shop,
                "shop_type": r.shop_type,
                "store_grade": r.store_grade,
                "ihs_share_pct": share,
                "nova_so_qty": nova,
                "store_so_qty": store,
                "source": "manual" if r.set_by_user_id else "import",
            }
        )
    meta["count"] = len(rows)
    meta["has_more"] = len(rows) == limit
    return _respond(rows, IHS_COLUMNS, fmt, "ihs", meta)
