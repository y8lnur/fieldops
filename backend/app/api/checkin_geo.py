"""Админ: координаты магазинов для геофенсинга чекинов.

Заполняем только магазины, где реально работают промоутеры (есть активное
назначение) или куда уже были чекины — таких ~80, а не все 1598. Адрес-подсказку
берём из чекинов (raw_shop_label). Точку ставит/правит админ на карте.
"""
from __future__ import annotations

import re
from collections import Counter

import requests
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, text
from sqlalchemy.orm import Session

from app.auth.deps import require_admin
from app.db.models import DimShop, FactCheckin, PromoterAssignment, User
from app.db.session import get_db

router = APIRouter(prefix="/api/admin/checkin-geo", tags=["checkin-geo"])


class ShopGeoOut(BaseModel):
    id: int
    name: str
    channel: str | None
    region: str | None
    city: str | None
    latitude: float | None
    longitude: float | None
    geofence_radius_m: int | None
    sample_address: str | None  # подсказка из чекинов для геокодинга
    assignment_count: int       # сколько промоутеров закреплено (активно)
    checkin_count: int          # сколько чекинов было в этот магазин


class ShopGeoUpdate(BaseModel):
    latitude: float | None = Field(None, ge=-90, le=90)
    longitude: float | None = Field(None, ge=-180, le=180)
    geofence_radius_m: int | None = Field(None, ge=20, le=5000)


@router.get("/shops", response_model=list[ShopGeoOut])
def list_shops(
    only_missing: bool = False,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[ShopGeoOut]:
    """Магазины с активным назначением ИЛИ с чекинами. only_missing=True —
    только без координат (для дозаполнения)."""
    # id магазинов с активным назначением
    assigned = select(PromoterAssignment.shop_id).where(
        PromoterAssignment.valid_to.is_(None),
        PromoterAssignment.shop_id.is_not(None),
    )
    # id магазинов с чекинами
    checked = select(FactCheckin.shop_id).where(FactCheckin.shop_id.is_not(None))
    shop_ids = {r for r in db.execute(assigned).scalars()} | {
        r for r in db.execute(checked).scalars()
    }
    if not shop_ids:
        return []

    # счётчики назначений и чекинов
    assign_cnt = dict(
        db.execute(
            select(PromoterAssignment.shop_id, func.count())
            .where(
                PromoterAssignment.valid_to.is_(None),
                PromoterAssignment.shop_id.in_(shop_ids),
            )
            .group_by(PromoterAssignment.shop_id)
        ).all()
    )
    checkin_cnt = dict(
        db.execute(
            select(FactCheckin.shop_id, func.count())
            .where(FactCheckin.shop_id.in_(shop_ids))
            .group_by(FactCheckin.shop_id)
        ).all()
    )
    # одна адрес-подсказка на магазин (самый частый raw_shop_label)
    addr_rows = db.execute(
        select(
            FactCheckin.shop_id,
            FactCheckin.raw_shop_label,
            func.count().label("n"),
        )
        .where(
            FactCheckin.shop_id.in_(shop_ids),
            FactCheckin.raw_shop_label.is_not(None),
        )
        .group_by(FactCheckin.shop_id, FactCheckin.raw_shop_label)
    ).all()
    addr_by_shop: dict[int, tuple[str, int]] = {}
    for sid, label, n in addr_rows:
        cur = addr_by_shop.get(sid)
        if cur is None or n > cur[1]:
            addr_by_shop[sid] = (label, n)

    shops = db.execute(
        select(DimShop).where(DimShop.id.in_(shop_ids)).order_by(
            DimShop.region, DimShop.city, DimShop.name
        )
    ).scalars().all()

    out: list[ShopGeoOut] = []
    for s in shops:
        if only_missing and s.latitude is not None and s.longitude is not None:
            continue
        out.append(ShopGeoOut(
            id=s.id, name=s.name, channel=s.channel, region=s.region, city=s.city,
            latitude=float(s.latitude) if s.latitude is not None else None,
            longitude=float(s.longitude) if s.longitude is not None else None,
            geofence_radius_m=s.geofence_radius_m,
            sample_address=addr_by_shop.get(s.id, (None,))[0],
            assignment_count=int(assign_cnt.get(s.id, 0)),
            checkin_count=int(checkin_cnt.get(s.id, 0)),
        ))
    return out


@router.put("/shops/{shop_id}", response_model=ShopGeoOut)
def update_shop(
    shop_id: int,
    body: ShopGeoUpdate,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ShopGeoOut:
    shop = db.get(DimShop, shop_id)
    if shop is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Магазин не найден")
    # lat/lon задаём парой (оба или ни одного)
    if (body.latitude is None) != (body.longitude is None):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "latitude и longitude задаются вместе"
        )
    if body.latitude is not None:
        shop.latitude = body.latitude
        shop.longitude = body.longitude
    if body.geofence_radius_m is not None:
        shop.geofence_radius_m = body.geofence_radius_m
    db.commit()
    db.refresh(shop)
    return ShopGeoOut(
        id=shop.id, name=shop.name, channel=shop.channel, region=shop.region,
        city=shop.city,
        latitude=float(shop.latitude) if shop.latitude is not None else None,
        longitude=float(shop.longitude) if shop.longitude is not None else None,
        geofence_radius_m=shop.geofence_radius_m,
        sample_address=None, assignment_count=0, checkin_count=0,
    )


# ───────────────────────── Справочник магазинов (админ) ─────────────────────────
# Страница /app/admin/shops: найти магазин, поставить точку, завести новый
# (например, открылся магазин, которого ещё нет в файлах партнёра).


class CatalogShopOut(BaseModel):
    id: int
    name: str
    display_name: str | None
    channel: str | None
    region: str | None
    city: str | None
    type: str | None
    latitude: float | None
    longitude: float | None
    geofence_radius_m: int | None
    promoters: int  # активных назначений
    checkin_visible: bool = False  # «Показывать в отметках» включено вручную
    hidden_reason: str | None = None  # почему точки нет в отметках сотрудников
    archived: bool = False  # удалён (есть история, поэтому строка осталась)


def _catalog_out(s: DimShop, promoters: int = 0) -> CatalogShopOut:
    from app.api.checkin import staff_hidden_reason

    return CatalogShopOut(
        id=s.id, name=s.name, display_name=s.display_name, channel=s.channel,
        region=s.region, city=s.city, type=s.type,
        latitude=float(s.latitude) if s.latitude is not None else None,
        longitude=float(s.longitude) if s.longitude is not None else None,
        geofence_radius_m=s.geofence_radius_m, promoters=promoters,
        checkin_visible=bool(s.checkin_visible), hidden_reason=staff_hidden_reason(s),
        archived=s.archived_at is not None,
    )


@router.get("/catalog", response_model=list[CatalogShopOut])
def catalog(
    q: str | None = None,
    channel: str | None = None,
    city: str | None = None,
    no_coords: bool = False,
    archived: bool = False,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[CatalogShopOut]:
    """Поиск по всем магазинам (каждое слово — в названии/городе/канале).
    Без фильтров — последние заведённые сверху. archived=True — только удалённые."""
    stmt = select(DimShop).where(
        DimShop.archived_at.is_not(None) if archived else DimShop.archived_at.is_(None))
    if channel:
        stmt = stmt.where(DimShop.channel == channel)
    if city:
        stmt = stmt.where(DimShop.city == city)
    if no_coords:
        stmt = stmt.where(DimShop.latitude.is_(None))
    for word in (q or "").split():
        like = f"%{word}%"
        stmt = stmt.where(or_(
            DimShop.name.ilike(like), DimShop.display_name.ilike(like),
            DimShop.city.ilike(like), DimShop.channel.ilike(like),
        ))
    order = DimShop.name if (q or channel or city) else DimShop.id.desc()
    rows = db.execute(stmt.order_by(order).limit(300)).scalars().all()
    ids = [s.id for s in rows]
    cnt = dict(db.execute(
        select(PromoterAssignment.shop_id, func.count())
        .where(PromoterAssignment.valid_to.is_(None), PromoterAssignment.shop_id.in_(ids))
        .group_by(PromoterAssignment.shop_id)
    ).all()) if ids else {}
    return [_catalog_out(s, int(cnt.get(s.id, 0))) for s in rows]


class CatalogOptionsOut(BaseModel):
    channels: list[str]
    regions: list[str]
    cities: list[str]
    types: list[str]
    city_region: dict[str, str]  # город → самый частый регион (автоподстановка)


@router.get("/catalog/options", response_model=CatalogOptionsOut)
def catalog_options(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CatalogOptionsOut:
    rows = db.execute(select(DimShop.channel, DimShop.region, DimShop.city, DimShop.type)).all()
    pairs: dict[str, Counter] = {}
    for _ch, rg, ct, _t in rows:
        if ct and rg:
            pairs.setdefault(ct, Counter())[rg] += 1
    return CatalogOptionsOut(
        channels=sorted({r[0] for r in rows if r[0]}),
        regions=sorted({r[1] for r in rows if r[1]}),
        cities=sorted({r[2] for r in rows if r[2]}),
        types=sorted({r[3] for r in rows if r[3]}),
        city_region={ct: c.most_common(1)[0][0] for ct, c in pairs.items()},
    )


class ParseLinkIn(BaseModel):
    text: str = Field(..., max_length=2000)


class ParseLinkOut(BaseModel):
    latitude: float
    longitude: float
    title: str | None = None       # «DNS»
    address: str | None = None     # «улица Макатаева, 117 лит А · БЦ LOTOS · 1 этаж»
    city_ru: str | None = None     # «Алматы»
    city: str | None = None        # наш город (Almaty), если узнали
    region: str | None = None
    suggested_name: str | None = None  # «Алматы БЦ LOTOS»


_COORD_RE = re.compile(r"(-?\d{1,2}\.\d{3,})\s*[,; ]\s*(-?\d{1,3}\.\d{3,})")
_POINT_RE = re.compile(r'"point":\{"lat":(-?[\d.]+),"lon":(-?[\d.]+)\}')


def _guess_city(db: Session, city_ru: str | None) -> tuple[str | None, str | None]:
    """Русское название города → наш city/region по уже заведённым магазинам
    (имена магазинов начинаются с города: «Алматы ТЦ …»)."""
    if not city_ru:
        return None, None
    rows = db.execute(
        select(DimShop.city, DimShop.region).where(
            DimShop.name.ilike(f"{city_ru}%"), DimShop.city.is_not(None)
        )
    ).all()
    if not rows:
        return None, None
    (city, region), _n = Counter(tuple(r) for r in rows).most_common(1)[0]
    return city, region


def _parse_2gis(url: str) -> dict:
    """Карточка организации 2ГИС: точка, название, адрес. Страница отдаёт
    данные JSON-ом внутри HTML — берём блок объекта по id из ссылки."""
    m = re.search(r"/(?:geo|firm)/(\d{10,})", url)
    if not m:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "В ссылке 2ГИС не нашёл id организации")
    oid = m.group(1)
    # Запасной путь: в полной ссылке из адресной строки есть центр карты
    # ?m=lon,lat/zoom — у открытой карточки это и есть точка организации.
    # С 12.2026 2ГИС отдаёт серверу проверку от ботов вместо карточки.
    # Точная точка объекта, если есть: …/firm/<id>/76.78%2C43.23 (после клика по
    # зданию/организации); иначе центр карты ?m= — он смещён под панель карточки.
    mm = (re.search(r"/(?:firm|geo)/\d{10,}/(-?\d+\.\d+)(?:%2C|,)(-?\d+\.\d+)", url)
          or re.search(r"[?&]m=(-?\d+\.\d+)(?:%2C|,)(-?\d+\.\d+)", url))
    exact = bool(mm and "/" + mm.group(1) in url and "m=" + mm.group(1) not in url)
    slug = re.search(r"2gis\.[a-z]+/([a-z_-]+)/", url)
    url_pt = {"latitude": float(mm.group(2)), "longitude": float(mm.group(1)), "from_url": "exact" if exact else "center",
              "city_slug": slug.group(1) if slug else None} if mm else None
    no_data = ("2ГИС не отдал карточку. Скопируйте ссылку из адресной строки целиком (с «?m=…») "
               "или вставьте координаты «43.235, 76.782»")
    try:
        html = requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=12).text
    except requests.RequestException:
        if url_pt:
            return url_pt
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, no_data)
    out: dict = {}
    i = html.find(f'"{oid}":{{"data":')
    chunk = html[i:i + 20000] if i >= 0 else ""
    if chunk:
        p = _POINT_RE.search(chunk)
        if p:
            out["latitude"], out["longitude"] = float(p.group(1)), float(p.group(2))
        a = re.search(r'"address_name":"([^"]*)"', chunk)
        b = re.search(r'"building_name":"([^"]*)"', chunk)
        c = re.search(r'"address_comment":"([^"]*)"', chunk)
        ct = re.search(r'"name":"([^"]*)","type":"city"', chunk)
        n = re.search(r'"name_ex":\{"primary":"([^"]*)"', chunk)
        out["address"] = " · ".join(x.group(1) for x in (a, b, c) if x) or None
        out["building"] = b.group(1) if b else None
        if a:
            st = re.match(r"(?:улица|проспект|микрорайон|бульвар|переулок)?\s*([^,]+)", a.group(1))
            out["street"] = st.group(1).strip() if st else None
        out["title"] = n.group(1) if n else None
        out["city_ru"] = ct.group(1) if ct else None
    if "latitude" not in out:
        p = _POINT_RE.search(html)  # запасной вариант — первая точка на странице
        if not p:
            if url_pt:
                return url_pt
            raise HTTPException(status.HTTP_400_BAD_REQUEST, no_data)
        out["latitude"], out["longitude"] = float(p.group(1)), float(p.group(2))
    t = re.search(r"<title>([^<,—]+)", html)
    if not out.get("title") and t:
        out["title"] = t.group(1).strip()
    return out


@router.post("/catalog/parse-link", response_model=ParseLinkOut)
def parse_link(
    body: ParseLinkIn,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ParseLinkOut:
    """Ссылка 2ГИС / Google / Яндекс-карт или просто «43.26, 76.92» → точка
    (+ название/адрес/город для 2ГИС). Ничего не сохраняет."""
    text = body.text.strip()
    info: dict = {}
    if "2gis." in text:
        u = re.search(r"https?://\S+", text)
        info = _parse_2gis(u.group(0) if u else "https://" + text)
    else:
        if "yandex." in text:  # у Яндекса ll=lon,lat
            m = re.search(r"(?:ll|pt)=(-?[\d.]+)(?:%2C|,)(-?[\d.]+)", text)
            if m:
                info = {"latitude": float(m.group(2)), "longitude": float(m.group(1))}
        if not info:
            # Google: !3d<lat>!4d<lon> — точка метки, @lat,lon — только центр карты
            m = (re.search(r"!3d(-?[\d.]+)!4d(-?[\d.]+)", text) or re.search(r"@(-?[\d.]+),(-?[\d.]+)", text)
                 or _COORD_RE.search(text))
            if not m:
                raise HTTPException(status.HTTP_400_BAD_REQUEST,
                                    "Не понял ссылку. Вставьте ссылку 2ГИС или координаты «43.263, 76.927»")
            info = {"latitude": float(m.group(1)), "longitude": float(m.group(2))}
    lat, lon = info["latitude"], info["longitude"]
    if not (40 <= lat <= 56 and 46 <= lon <= 88):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Точка {lat}, {lon} не в Казахстане — проверьте ссылку")
    city, region = _guess_city(db, info.get("city_ru"))
    if not city and info.get("city_slug"):  # /almaty/ в ссылке 2ГИС → Almaty
        row = db.execute(select(DimShop.city, DimShop.region, func.count())
                         .where(func.lower(DimShop.city) == info["city_slug"].replace("_", " "))
                         .group_by(DimShop.city, DimShop.region).order_by(func.count().desc())).first()
        if row:
            city, region = row[0], row[1]
    if info.get("from_url") == "exact":
        info["address"] = "Точка организации из ссылки. Название и адрес 2ГИС не отдал — впишите вручную"
    elif info.get("from_url"):
        info["address"] = ("Это центр карты, а не сам магазин — может отличаться на 50–300 м. Точнее: в 2ГИС нажмите "
                           "на сам магазин на карте и скопируйте ссылку снова (в ней будут его координаты после номера)")
    suggested = None
    if info.get("city_ru"):
        tail = info.get("building") or (f"на {info['street']}" if info.get("street") else None)
        suggested = f"{info['city_ru']} {tail}" if tail else None
    return ParseLinkOut(
        latitude=lat, longitude=lon, title=info.get("title"), address=info.get("address"),
        city_ru=info.get("city_ru"), city=city, region=region, suggested_name=suggested,
    )


class ShopCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=200)
    display_name: str | None = Field(None, max_length=200)
    channel: str = Field(..., min_length=1, max_length=10)
    region: str | None = Field(None, max_length=50)
    city: str | None = Field(None, max_length=100)
    type: str | None = Field("Retail", max_length=50)
    latitude: float | None = Field(None, ge=-90, le=90)
    longitude: float | None = Field(None, ge=-180, le=180)
    geofence_radius_m: int | None = Field(None, ge=20, le=5000)


def _clean(v: str | None) -> str | None:
    v = (v or "").strip()
    return v or None


@router.post("/catalog", response_model=CatalogShopOut, status_code=status.HTTP_201_CREATED)
def create_shop(
    body: ShopCreate,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CatalogShopOut:
    if (body.latitude is None) != (body.longitude is None):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Широта и долгота задаются вместе")
    name, channel = " ".join(body.name.split()), body.channel.strip().upper()
    dup = db.execute(select(DimShop).where(
        func.lower(DimShop.name) == name.lower(), DimShop.channel == channel)).scalars().first()
    if dup:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Магазин «{dup.name}» ({channel}) уже есть — id {dup.id}")
    s = DimShop(
        name=name, display_name=_clean(body.display_name), channel=channel,
        region=_clean(body.region), city=_clean(body.city), type=_clean(body.type),
        latitude=body.latitude, longitude=body.longitude,
        geofence_radius_m=body.geofence_radius_m,
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    return _catalog_out(s)


class ShopEdit(BaseModel):
    """Правка карточки. name не меняем — по нему сопоставляются продажи из файлов
    партнёров; для экранов есть display_name."""
    display_name: str | None = Field(None, max_length=200)
    region: str | None = Field(None, max_length=50)
    city: str | None = Field(None, max_length=100)
    type: str | None = Field(None, max_length=50)
    latitude: float | None = Field(None, ge=-90, le=90)
    longitude: float | None = Field(None, ge=-180, le=180)
    geofence_radius_m: int | None = Field(None, ge=20, le=5000)
    clear_coords: bool = False
    checkin_visible: bool | None = None  # «Показывать в отметках»


@router.patch("/catalog/{shop_id}", response_model=CatalogShopOut)
def edit_shop(
    shop_id: int,
    body: ShopEdit,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CatalogShopOut:
    s = db.get(DimShop, shop_id)
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Магазин не найден")
    if (body.latitude is None) != (body.longitude is None):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Широта и долгота задаются вместе")
    sent = body.model_fields_set
    for f in ("display_name", "region", "city", "type"):
        if f in sent:
            setattr(s, f, _clean(getattr(body, f)))
    if body.clear_coords:
        s.latitude = s.longitude = None
    elif body.latitude is not None:
        s.latitude, s.longitude = body.latitude, body.longitude
    if "geofence_radius_m" in sent:
        s.geofence_radius_m = body.geofence_radius_m
    if body.checkin_visible is not None:
        s.checkin_visible = body.checkin_visible
    db.commit()
    db.refresh(s)
    n = db.execute(select(func.count()).select_from(PromoterAssignment).where(
        PromoterAssignment.shop_id == s.id, PromoterAssignment.valid_to.is_(None))).scalar() or 0
    return _catalog_out(s, int(n))


# ───────────────────────── Удаление магазина ─────────────────────────
# Магазин без истории стираем совсем (завели по ошибке, дубль). Если по нему есть
# продажи / сток / отметки / статусы и т.п. — строку оставляем (иначе история
# потеряет магазин), но ставим archived_at: его нет в отметках, в назначении
# промоутеров и в списке «Магазины»; вернуть можно кнопкой «Вернуть».

# Факты, которые ссылаются на магазин по имени+каналу, а не по id
_NAME_KEYED = {
    "fact_sales_out": "продажи", "fact_stock": "сток",
    "fact_ihs": "IHS", "fact_promoters": "статусы промоутеров",
}
_FK_LABELS = {
    "fact_checkins": "отметки", "promoter_assignments": "назначения промоутеров",
    "shop_staff_history": "история РМ/промоутеров", "checkin_attempt": "попытки отметки",
}


def _shop_refs(db: Session, s: DimShop) -> dict[str, int]:
    """{что: сколько строк} — всё, что держит магазин в базе."""
    out: dict[str, int] = {}
    fks = db.execute(text("""
        select cl.relname, a.attname
        from pg_constraint c
        join pg_class cl on cl.oid = c.conrelid
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.contype = 'f' and c.confrelid = 'dim_shops'::regclass
          and array_length(c.conkey, 1) = 1""")).all()
    for table, col in fks:
        n = db.execute(text(f'select count(*) from "{table}" where "{col}" = :id'),
                       {"id": s.id}).scalar() or 0
        if n:
            label = _FK_LABELS.get(table, table)
            out[label] = out.get(label, 0) + int(n)
    for table, label in _NAME_KEYED.items():
        n = db.execute(text(f'select count(*) from "{table}" where shop_name = :n and channel = :c'),
                       {"n": s.name, "c": s.channel}).scalar() or 0
        if n:
            out[label] = int(n)
    return out


class ShopDeleteOut(BaseModel):
    result: str                 # deleted — стёрт совсем | archived — убран, история осталась
    refs: dict[str, int] = {}   # что осталось в истории


@router.delete("/catalog/{shop_id}", response_model=ShopDeleteOut)
def delete_shop(
    shop_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ShopDeleteOut:
    s = db.get(DimShop, shop_id)
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Магазин не найден")
    active = db.execute(select(func.count()).select_from(PromoterAssignment).where(
        PromoterAssignment.shop_id == s.id, PromoterAssignment.valid_to.is_(None))).scalar() or 0
    if active:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"На магазине закреплено промоутеров: {active}. "
                            "Сначала переведите их на «Промоутеры» — потом удаляйте.")
    refs = _shop_refs(db, s)
    if not refs:
        db.delete(s)
        db.commit()
        return ShopDeleteOut(result="deleted")
    s.archived_at = func.now()
    db.commit()
    return ShopDeleteOut(result="archived", refs=refs)


@router.post("/catalog/{shop_id}/restore", response_model=CatalogShopOut)
def restore_shop(
    shop_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CatalogShopOut:
    s = db.get(DimShop, shop_id)
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Магазин не найден")
    s.archived_at = None
    db.commit()
    db.refresh(s)
    return _catalog_out(s)
