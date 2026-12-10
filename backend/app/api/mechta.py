"""Страница данных партнёра Мечта (сырые снимки из их API).

Отдельная витрина поверх mechta_snapshots — до интеграции в общие fact_*.
Показывает последний снимок: итоги, разрез по магазинам и по моделям.
Названия магазинов резолвятся по справочнику app/etl/mechta_pos_map.csv.
"""
from __future__ import annotations

import csv
from datetime import date
from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.weeks import current_week_key
from app.auth.deps import require_admin
from app.db.models import (
    DimDevice,
    DimShop,
    FactPromoter,
    MechtaDeviceLink,
    MechtaShopLink,
    MechtaSnapshot,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/mechta", tags=["mechta"])

POS_MAP_CSV = Path(__file__).resolve().parents[1] / "etl" / "mechta_pos_map.csv"
DC_MAP_CSV = Path(__file__).resolve().parents[1] / "etl" / "mechta_dc_map.csv"


@lru_cache(maxsize=1)
def _pos_map() -> dict[str, dict[str, str]]:
    """loccod -> {shop_name, city} из справочника Мечты (фолбэк на имена)."""
    out: dict[str, dict[str, str]] = {}
    if not POS_MAP_CSV.exists():
        return out
    with open(POS_MAP_CSV, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            code = (row.get("loccod") or "").strip()
            if code:
                out[code] = {
                    "shop_name": (row.get("shop_name") or "").strip(),
                    "city": (row.get("city") or "").strip(),
                }
    return out


@lru_cache(maxsize=1)
def _dc_map() -> dict[str, dict[str, str]]:
    """loccod -> {name, city} для складов (loctyp=DC). Склады делят коды с
    розничными точками, поэтому имена храним отдельно и резолвим по loctyp."""
    out: dict[str, dict[str, str]] = {}
    if not DC_MAP_CSV.exists():
        return out
    with open(DC_MAP_CSV, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            code = (row.get("loccod") or "").strip()
            if code:
                out[code] = {
                    "name": (row.get("name") or "").strip(),
                    "city": (row.get("city") or "").strip(),
                }
    return out


def _city_region(shops: dict[str, dict]) -> dict[str, str]:
    """city -> region по нашим ST-точкам (чтобы дать складам регион по городу)."""
    out: dict[str, str] = {}
    for s in shops.values():
        city = (s.get("city") or "").strip()
        if city and s.get("region") and city not in out:
            out[city] = s["region"]
    return out


# города складов заданы кириллицей, а dim_shops.city — латиницей; мост для региона
_DC_CITY_LAT = {
    "Караганда": "Karaganda", "Уральск": "Oral", "Павлодар": "Pavlodar",
    "Астана": "Astana", "Кокшетау": "Kokshetau", "Актау": "Aktau",
    "Атырау": "Atyrau", "Кызылорда": "Kyzylorda", "Костанай": "Kostanay",
    "Петропавловск": "Petropavl", "Шымкент": "Shymkent",
}


def _loc_info(loccod: str, loctyp: str, shops: dict[str, dict], dc: dict[str, dict],
              city_region: dict[str, str]) -> dict:
    """Инфо о точке с учётом типа. Для DC берём справочник складов (НЕ путать
    с одноимённым розничным кодом); для ST — наш dim_shops через shop_map."""
    if loctyp == "DC":
        m = dc.get(loccod)
        city = (m or {}).get("city", "")
        region = city_region.get(city) or city_region.get(_DC_CITY_LAT.get(city, ""))
        return {
            "shop_id": None,
            "shop_name": (m or {}).get("name") or f"Склад {loccod}",
            "city": city,
            "region": region,
            "type": "Склад",
            "store_grade": None,
            "match": None,
        }
    return shops.get(loccod, {})


def _strip_new(name: str | None) -> str:
    """Снимаем служебный суффикс « NEW» из имени магазина (только на выводе;
    dim_shops.name НЕ трогаем, чтобы не ломать сопоставление недельных файлов)."""
    s = (name or "").strip()
    while s.upper().endswith(" NEW"):
        s = s[:-4].strip()
    return s


def _resolve_shops(db: Session) -> dict[str, dict]:
    """loccod -> {shop_id, shop_name, city, region, match}.
    Приоритет — наш dim_shops (через mechta_shop_map); если точки нет
    (online/unmatched) — имя из справочника Мечты."""
    out: dict[str, dict] = {}
    rows = db.execute(
        select(
            MechtaShopLink.loccod, MechtaShopLink.shop_id, MechtaShopLink.match,
            MechtaShopLink.mechta_name,
            DimShop.name, DimShop.city, DimShop.region,
            DimShop.type, DimShop.store_grade,
        ).select_from(MechtaShopLink).join(
            DimShop, MechtaShopLink.shop_id == DimShop.id, isouter=True
        )
    ).all()
    pos = _pos_map()
    for r in rows:
        our = r.name is not None
        pos_city = pos.get(r.loccod, {}).get("city", "")
        out[r.loccod] = {
            "shop_id": r.shop_id,
            "shop_name": _strip_new(r.name if our else (r.mechta_name or pos.get(r.loccod, {}).get("shop_name", ""))),
            # у dim_shops город часто пуст — фолбэк на город из справочника Мечты
            "city": (r.city or pos_city) if our else pos_city,
            "region": r.region,
            "type": r.type,
            "store_grade": r.store_grade,
            "match": r.match,
        }
    return out


def _promoter_by_shop(db: Session) -> dict[int, dict]:
    """shop_id -> {status, has_promoter} по последней ЗАВЕРШЁННОЙ неделе
    fact_promoters (канал MM). Связь по имени → dim_shops.id.

    Текущую неделю не берём: её табель заполняют по ходу, и пока внесена
    только часть магазинов, остальные выглядели бы как «без промоутера».
    """
    last_wk = db.execute(
        select(func.max(FactPromoter.week_key)).where(
            FactPromoter.channel == "MM",
            FactPromoter.week_key < current_week_key(),
        )
    ).scalar()
    if last_wk is None:
        return {}
    rows = db.execute(
        select(DimShop.id, FactPromoter.status, FactPromoter.promoter_count)
        .select_from(FactPromoter)
        .join(DimShop, (DimShop.name == FactPromoter.shop_name) & (DimShop.channel == "MM"))
        .where(FactPromoter.channel == "MM", FactPromoter.week_key == last_wk)
    ).all()
    return {
        r[0]: {"status": r[1], "has_promoter": (r[2] or 0) > 0}
        for r in rows
    }


def _classify_product(name: str) -> str:
    """Категория продукта по названию Мечты (для не-TC позиций без привязки)."""
    n = (name or "").lower()
    if "наушник" in n or "earbuds" in n:
        return "Headphones"
    if "ноутбук" in n or "primebook" in n:
        return "PC"
    if "планшет" in n or "pad" in n:
        return "Pad"
    if "колонк" in n or "speaker" in n:
        return "Speaker"
    if "часы" in n or "watch" in n or "band" in n or "браслет" in n:
        return "Watches"
    if "чехол" in n or "держатель" in n or "case" in n:
        return "Accessories"
    if "подарок" in n or "gift" in n:
        return "Gift"
    return "Other"


def _resolve_devices(db: Session) -> dict[str, dict]:
    """sku -> {device_id, short, color, model, match}. Через mechta_device_map
    к нашему dim_devices; для accessory/unmatched — short/color пустые."""
    out: dict[str, dict] = {}
    rows = db.execute(
        select(
            MechtaDeviceLink.sku, MechtaDeviceLink.device_id, MechtaDeviceLink.match,
            MechtaDeviceLink.mechta_name,
            DimDevice.short, DimDevice.color, DimDevice.model,
            DimDevice.series, DimDevice.price_band, DimDevice.product,
        ).select_from(MechtaDeviceLink).join(
            DimDevice, MechtaDeviceLink.device_id == DimDevice.id, isouter=True
        )
    ).all()
    for r in rows:
        # продукт: у привязанных TC берём из dim_devices; у остальных
        # классифицируем по названию Мечты (Headphones/PC/Pad/Gift/...)
        product = r.product if r.device_id is not None else _classify_product(r.mechta_name)
        out[r.sku] = {
            "device_id": r.device_id,
            "short": r.short,
            "color": r.color,
            "model": r.model,
            "series": r.series,
            "price_band": r.price_band,
            "product": product,
            "match": r.match,
        }
    return out


@router.get("/overview")
def overview(
    loctyp: str = Query("ST", description="ST=магазины, DC=склады, ALL=все"),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    # последний снимок
    latest_ts = db.execute(
        select(func.max(MechtaSnapshot.source_timestamp))
    ).scalar()
    if latest_ts is None:
        return {"has_data": False}

    base = select(MechtaSnapshot).where(
        MechtaSnapshot.source_timestamp == latest_ts
    )
    if loctyp and loctyp != "ALL":
        base = base.where(MechtaSnapshot.loctyp == loctyp)
    rows = db.execute(base).scalars().all()

    meta_row = db.execute(
        select(
            MechtaSnapshot.period_from,
            MechtaSnapshot.period_to,
            MechtaSnapshot.fetched_at,
        ).where(MechtaSnapshot.source_timestamp == latest_ts).limit(1)
    ).first()

    # агрегации в питоне (объёмы небольшие — тысячи строк)
    shops = _resolve_shops(db)
    by_store: dict[str, dict] = {}
    by_model: dict[str, dict] = {}
    total_sales = total_stock = 0
    for r in rows:
        total_sales += r.sales_quantity or 0
        total_stock += r.quantity or 0

        sh = shops.get(r.loccod, {})
        s = by_store.setdefault(r.loccod, {
            "loccod": r.loccod,
            "shop_id": sh.get("shop_id"),
            "shop_name": sh.get("shop_name", ""),
            "city": sh.get("city", ""),
            "models": 0, "sales": 0, "stock": 0,
        })
        s["models"] += 1
        s["sales"] += r.sales_quantity or 0
        s["stock"] += r.quantity or 0

        m = by_model.setdefault(r.sku, {
            "sku": r.sku, "name": r.name or "",
            "stores": set(), "sales": 0, "stock": 0,
        })
        m["stores"].add(r.loccod)
        m["sales"] += r.sales_quantity or 0
        m["stock"] += r.quantity or 0

    store_list = sorted(by_store.values(), key=lambda x: x["sales"], reverse=True)
    model_list = [
        {"sku": m["sku"], "name": m["name"], "stores": len(m["stores"]),
         "sales": m["sales"], "stock": m["stock"]}
        for m in by_model.values()
    ]
    model_list.sort(key=lambda x: x["sales"], reverse=True)

    return {
        "has_data": True,
        "source_timestamp": latest_ts.isoformat(),
        "period_from": meta_row.period_from.isoformat() if meta_row else None,
        "period_to": meta_row.period_to.isoformat() if meta_row else None,
        "fetched_at": meta_row.fetched_at.isoformat() if meta_row else None,
        "loctyp": loctyp,
        "totals": {
            "stores": len(by_store),
            "models": len(by_model),
            "sales": total_sales,
            "stock": total_stock,
        },
        "by_store": store_list,
        "by_model": model_list,
    }


@router.get("/snapshots")
def snapshots(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Список доступных суточных снимков (для выбора дня на странице)."""
    rows = db.execute(
        select(
            MechtaSnapshot.source_timestamp,
            func.min(MechtaSnapshot.period_from),
            func.min(MechtaSnapshot.period_to),
            func.count().label("rows"),
        ).group_by(MechtaSnapshot.source_timestamp)
        .order_by(MechtaSnapshot.source_timestamp.desc())
    ).all()
    return {
        "snapshots": [
            {
                "ts": r[0].isoformat(),
                "day": r[0].date().isoformat(),
                "period_from": r[1].isoformat(),
                "period_to": r[2].isoformat(),
                "rows": r[3],
            }
            for r in rows
        ]
    }


@router.get("/trend")
def trend(
    loctyp: str = Query("ST", description="ST=магазины, DC=склады, ALL=все"),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Итоги продаж и остатка по каждому суточному снимку — для лайн-графика."""
    q = select(
        MechtaSnapshot.source_timestamp,
        func.min(MechtaSnapshot.period_to).label("period_to"),
        func.sum(MechtaSnapshot.sales_quantity).label("sales"),
        func.sum(MechtaSnapshot.quantity).label("stock"),
    )
    if loctyp and loctyp != "ALL":
        q = q.where(MechtaSnapshot.loctyp == loctyp)
    q = q.group_by(MechtaSnapshot.source_timestamp).order_by(MechtaSnapshot.source_timestamp)
    rows = db.execute(q).all()
    return {
        "trend": [
            {
                "day": r.source_timestamp.date().isoformat(),
                "period_to": r.period_to.isoformat(),
                "sales": int(r.sales or 0),
                "stock": int(r.stock or 0),
            }
            for r in rows
        ]
    }


@router.get("/all-rows")
def all_rows(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Строки ВСЕХ снимков (по дням) — единый источник данных страницы.

    Компактно: магазины и модели — справочниками один раз, строка — 5 чисел
    [день, магазин, модель, продажи, сток]. Раньше каждая строка несла все
    поля магазина и модели: 382 тыс. строк = 198 МБ JSON, страница открывалась
    очень долго. Клиент разворачивает обратно в те же объекты."""
    shops = _resolve_shops(db)
    devices = _resolve_devices(db)
    promoters = _promoter_by_shop(db)
    dc = _dc_map()
    city_region = _city_region(shops)

    q = db.execute(
        select(
            MechtaSnapshot.source_timestamp, MechtaSnapshot.loccod, MechtaSnapshot.loctyp,
            MechtaSnapshot.sku, MechtaSnapshot.name,
            MechtaSnapshot.quantity, MechtaSnapshot.sales_quantity,
        )
    ).all()
    days: dict[str, int] = {}
    locs: dict[tuple, int] = {}
    skus: dict[tuple, int] = {}
    loc_list: list[list] = []
    sku_list: list[list] = []
    flat: list[int] = []
    for r in q:
        d = r.source_timestamp.date().isoformat()
        di = days.setdefault(d, len(days))
        lk = (r.loccod, r.loctyp)
        li = locs.get(lk)
        if li is None:
            sh = _loc_info(r.loccod, r.loctyp, shops, dc, city_region)
            pr = promoters.get(sh.get("shop_id"), {})
            li = locs[lk] = len(loc_list)
            loc_list.append([r.loccod, r.loctyp, sh.get("shop_name", ""), sh.get("region"),
                             sh.get("city", ""), sh.get("type"), sh.get("store_grade"),
                             pr.get("has_promoter", False), pr.get("status")])
        sk = (r.sku, r.name or "")
        si = skus.get(sk)
        if si is None:
            dv = devices.get(r.sku, {})
            si = skus[sk] = len(sku_list)
            sku_list.append([r.sku, r.name or "", dv.get("short"), dv.get("color"), dv.get("series"),
                             dv.get("price_band"), dv.get("product")])
        flat.extend((di, li, si, r.sales_quantity or 0, r.quantity or 0))
    return {
        "format": 2,
        "days": list(days),
        "loc_cols": ["loccod", "loctyp", "shop_name", "region", "city", "shop_type",
                     "store_grade", "has_promoter", "promoter_status"],
        "locs": loc_list,
        "sku_cols": ["sku", "name", "device_short", "device_color", "series", "price_band", "product"],
        "skus": sku_list,
        "rows": flat,  # по 5 чисел на строку: день, магазин, модель, продажи, сток
    }


@router.get("/rows")
def rows(
    day: str | None = Query(None, description="День снимка YYYY-MM-DD; по умолчанию последний"),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Все строки выбранного (или последнего) снимка (store×model)."""
    if day:
        try:
            day_d = date.fromisoformat(day)
        except ValueError:
            day_d = None
        target_ts = db.execute(
            select(func.max(MechtaSnapshot.source_timestamp))
            .where(func.date(MechtaSnapshot.source_timestamp) == day_d)
        ).scalar() if day_d else None
    else:
        target_ts = db.execute(select(func.max(MechtaSnapshot.source_timestamp))).scalar()
    if target_ts is None:
        return {"has_data": False, "rows": []}

    q = db.execute(
        select(
            MechtaSnapshot.loccod, MechtaSnapshot.loctyp,
            MechtaSnapshot.sku, MechtaSnapshot.name,
            MechtaSnapshot.quantity, MechtaSnapshot.sales_quantity,
            MechtaSnapshot.period_from, MechtaSnapshot.period_to,
            MechtaSnapshot.fetched_at,
        ).where(MechtaSnapshot.source_timestamp == target_ts)
    ).all()
    latest_ts = target_ts

    shops = _resolve_shops(db)
    devices = _resolve_devices(db)
    promoters = _promoter_by_shop(db)
    dc = _dc_map()
    city_region = _city_region(shops)
    out_rows = []
    meta = None
    for r in q:
        if meta is None:
            meta = {
                "period_from": r.period_from.isoformat(),
                "period_to": r.period_to.isoformat(),
                "fetched_at": r.fetched_at.isoformat(),
            }
        sh = _loc_info(r.loccod, r.loctyp, shops, dc, city_region)
        dv = devices.get(r.sku, {})
        out_rows.append({
            "loccod": r.loccod,
            "shop_id": sh.get("shop_id"),
            "shop_name": sh.get("shop_name", ""),
            "city": sh.get("city", ""),
            "region": sh.get("region"),
            "shop_type": sh.get("type"),
            "store_grade": sh.get("store_grade"),
            "channel": "MM",  # вся Мечта — канал MM
            "has_promoter": (promoters.get(sh.get("shop_id"), {}).get("has_promoter", False)),
            "promoter_status": (promoters.get(sh.get("shop_id"), {}).get("status")),
            "loctyp": r.loctyp,
            "sku": r.sku,
            "name": r.name or "",
            # наш девайс через device_map (short/color/series/...); фолбэк — имя Мечты
            "device_id": dv.get("device_id"),
            "device_short": dv.get("short"),
            "device_color": dv.get("color"),
            "series": dv.get("series"),
            "price_band": dv.get("price_band"),
            "product": dv.get("product"),
            "device_match": dv.get("match"),
            "stock": r.quantity or 0,
            "sales": r.sales_quantity or 0,
        })

    return {
        "has_data": True,
        "source_timestamp": latest_ts.isoformat(),
        **(meta or {}),
        "rows": out_rows,
    }


@router.get("/store/{loccod}")
def store_detail(
    loccod: str,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Детализация по одному магазину (последний снимок): строки по моделям."""
    latest_ts = db.execute(select(func.max(MechtaSnapshot.source_timestamp))).scalar()
    if latest_ts is None:
        return {"has_data": False}
    rows = db.execute(
        select(MechtaSnapshot).where(
            MechtaSnapshot.source_timestamp == latest_ts,
            MechtaSnapshot.loccod == loccod,
        )
    ).scalars().all()
    items = [
        {"sku": r.sku, "name": r.name or "", "loctyp": r.loctyp,
         "stock": r.quantity or 0, "sales": r.sales_quantity or 0}
        for r in rows
    ]
    items.sort(key=lambda x: x["sales"], reverse=True)
    sh = _resolve_shops(db).get(loccod, {})
    return {
        "has_data": True,
        "loccod": loccod,
        "shop_id": sh.get("shop_id"),
        "shop_name": sh.get("shop_name", ""),
        "city": sh.get("city", ""),
        "region": sh.get("region"),
        "items": items,
    }
