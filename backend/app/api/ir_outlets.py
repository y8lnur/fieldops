"""Independent retail: универс точек и чек-листы визитов (/app/ir-outlets).

Универс собирается внешним пайплайном (2GIS + OSM) и заливается скриптом
scripts/import_ir_outlets.py. Здесь — чтение универса с фильтрами, правка
статуса точки и заполнение чек-листа после выхода.

Раздел закрытый: admin ИЛИ can_edit_ir_outlets=TRUE. Публичной части нет —
в отличие от /api/ir, где форма заявки открыта миру.

Чек-лист держим здесь (CHECKLIST), ответы — в JSONB visit.answers. Список
вопросов меняется от волны к волне, поэтому версия чек-листа пишется в
answers["_version"]: старые визиты остаются читаемыми после правок.
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import Numeric, cast, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.auth.deps import get_current_user
from app.db.models import IrOutlet, IrOutletVisit, User
from app.db.session import get_db

router = APIRouter(prefix="/api/ir-outlets", tags=["ir-outlets"])

CHECKLIST_VERSION = "2026-09-v1"

# Короткая форма визита. Полный чек-лист (72 вопроса) остаётся в Google Forms
# для полевых волн; здесь — то, что реально сводится в отчёт.
# type: single | multi | number | text | bool
CHECKLIST: list[dict] = [
    {"section": "NOVA на точке", "items": [
        {"code": "nova_present", "q": "NOVA представлен?", "type": "single", "required": True,
         "options": [["yes", "Да, есть в наличии"], ["order_only", "Только под заказ"],
                     ["was_before", "Нет, но был раньше"], ["never", "Нет и не было"]]},
        {"code": "nova_models_count", "q": "Сколько моделей NOVA на витрине", "type": "number"},
        {"code": "nova_models", "q": "Какие модели NOVA есть", "type": "text"},
        {"code": "nova_demo", "q": "Живой демо-образец NOVA", "type": "single",
         "options": [["works", "Есть, работает"], ["dead", "Есть, выключен/разряжен"],
                     ["none", "Нет"]]},
    ]},
    {"section": "Цены", "items": [
        {"code": "price_n600pro", "q": "NOVA 600 Pro — цена, ₸", "type": "number"},
        {"code": "price_n600", "q": "NOVA 600 — цена, ₸", "type": "number"},
        {"code": "price_n600lite", "q": "NOVA 600 Lite — цена, ₸", "type": "number"},
        {"code": "price_n400", "q": "NOVA 400 — цена, ₸", "type": "number"},
        {"code": "price_samsung", "q": "Samsung — модель и цена", "type": "text"},
        {"code": "price_xiaomi", "q": "Xiaomi — модель и цена", "type": "text"},
        {"code": "price_tecno", "q": "Tecno / Infinix — модель и цена", "type": "text"},
        {"code": "price_vivo_oppo", "q": "Vivo / Oppo — модель и цена", "type": "text"},
    ]},
    {"section": "Выкладка", "items": [
        {"code": "pos", "q": "POS-материалы NOVA", "type": "multi",
         "options": [["vobler", "Воблеры"], ["price_holder", "Ценникодержатели"],
                     ["poster", "Постер/плакат"], ["demo_stand", "Демо-стенд"],
                     ["branded", "Брендированная витрина"], ["none", "Ничего нет"]]},
        {"code": "shelf_level", "q": "Уровень полки NOVA", "type": "single",
         "options": [["eye", "На уровне глаз"], ["above", "Выше уровня глаз"],
                     ["below", "Ниже уровня глаз"], ["glass", "В витрине под стеклом"],
                     ["hidden", "Не выставлен"]]},
        {"code": "shelf_share", "q": "Доля полки NOVA, %", "type": "number"},
        {"code": "best_place_brand", "q": "У какого бренда лучшее место", "type": "single",
         "options": [["NOVA", "NOVA"], ["Samsung", "Samsung"], ["Xiaomi", "Xiaomi"],
                     ["Tecno", "Tecno"], ["Infinix", "Infinix"], ["Vivo", "Vivo"],
                     ["Oppo", "Oppo"], ["Apple", "Apple"], ["other", "Другой"]]},
    ]},
    {"section": "Продавец", "items": [
        {"code": "first_recommend_brand", "q": "Запрос «телефон до 150 000 ₸» — какой бренд предложил первым",
         "type": "single", "required": True,
         "options": [["NOVA", "NOVA"], ["Samsung", "Samsung"], ["Xiaomi", "Xiaomi"],
                     ["Tecno", "Tecno"], ["Infinix", "Infinix"], ["Vivo", "Vivo"],
                     ["Oppo", "Oppo"], ["Apple", "Apple"], ["other", "Другой"]]},
        {"code": "first_recommend_model", "q": "Какую модель предложил и почему", "type": "text"},
        {"code": "nova_reaction", "q": "Реакция на вопрос про NOVA", "type": "single",
         "required": True,
         "options": [["positive", "Хвалит, готов продать"], ["neutral", "Нейтрально"],
                     ["negative", "Отговаривает"], ["unknown", "Не знает бренд"],
                     ["service", "Жалуется на сервис/гарантию"]]},
        {"code": "nova_quote", "q": "Что сказал про NOVA (дословно)", "type": "text"},
        {"code": "trained", "q": "Проходил тренинг по NOVA?", "type": "single",
         "options": [["yes", "Да"], ["no", "Нет"], ["unknown", "Не знает"]]},
    ]},
    {"section": "Источник товара", "items": [
        {"code": "supply_source", "q": "Откуда товар", "type": "single", "required": True,
         "options": [["official", "Официальный дистрибьютор"], ["market_grey", "Оптовый рынок (серый)"],
                     ["parallel", "Параллельный импорт"], ["refused", "Не говорит"],
                     ["unknown", "Не знает"]]},
        {"code": "supplier_name", "q": "Название поставщика, если назвали", "type": "text"},
        {"code": "warranty", "q": "Гарантия на NOVA", "type": "single",
         "options": [["kz_official", "Официальная KZ"], ["shop", "Гарантия магазина"],
                     ["none", "Нет"], ["unknown", "Не знает"]]},
        {"code": "grey_signs", "q": "Признаки серого товара", "type": "multi",
         "options": [["no_box", "Нет коробки / не запечатан"], ["no_kz_lang", "Нет казахского/русского"],
                     ["low_price", "Цена сильно ниже RRP"], ["no_receipt", "Нет чека"],
                     ["no_warranty_doc", "Нет гарантийного талона"], ["none", "Не обнаружено"]]},
    ]},
    {"section": "Итог", "items": [
        {"code": "potential", "q": "Потенциал точки", "type": "single", "required": True,
         "options": [["high", "Высокий — брать в работу"], ["medium", "Средний"],
                     ["low", "Низкий"], ["not_our_format", "Не наш формат"]]},
        {"code": "needs", "q": "Что нужно для старта/роста", "type": "multi",
         "options": [["pos", "POS-материалы"], ["demo", "Демо-образец"], ["training", "Тренинг"],
                     ["price", "Пересмотр цены"], ["assortment", "Расширение ассортимента"],
                     ["contract", "Прямой контракт"], ["nothing", "Ничего"]]},
        {"code": "contact", "q": "Контакт (имя, должность, телефон)", "type": "text"},
    ]},
]

# Блок контрольной закупки — отдельно, открывается кнопкой только там, где нужно.
PURCHASE_CHECKLIST: list[dict] = [
    {"section": "Контрольная закупка", "items": [
        {"code": "purchase_model", "q": "Купленная модель", "type": "text", "required": True},
        {"code": "purchase_price", "q": "Уплаченная цена, ₸", "type": "number", "required": True},
        {"code": "purchase_rrp", "q": "RRP по прайсу NOVA, ₸", "type": "number"},
        {"code": "purchase_imei", "q": "IMEI с коробки", "type": "text"},
        {"code": "imei_device", "q": "IMEI из телефона (*#06#)", "type": "text"},
        {"code": "imei_match", "q": "IMEI на коробке и в телефоне совпадают?", "type": "bool"},
        {"code": "receipt", "q": "Выдан ли чек", "type": "single", "required": True,
         "options": [["fiscal", "Фискальный"], ["handwritten", "Товарный/от руки"],
                     ["none", "Не выдан"]]},
        {"code": "warranty_doc", "q": "Гарантия по документам", "type": "single",
         "options": [["kz_official", "Официальная KZ"], ["shop", "Магазина"], ["none", "Нет"]]},
        {"code": "box_kit", "q": "Комплектация", "type": "multi",
         "options": [["charger", "Зарядное"], ["cable", "Кабель"], ["headphones", "Наушники"],
                     ["case", "Чехол"], ["sim_pin", "Скрепка"], ["docs", "Документы"]]},
        {"code": "sealed", "q": "Коробка запечатана заводской плёнкой?", "type": "bool"},
        {"code": "firmware_region", "q": "Регион прошивки", "type": "text"},
        {"code": "purchase_switch", "q": "Пытался ли переключить на другой бренд", "type": "single",
         "required": True,
         "options": [["no_switch", "Нет, продал NOVA"], ["soft_switch", "Мягко предлагал другое"],
                     ["hard_switch", "Активно отговаривал"], ["refused_nova", "Отказался продавать NOVA"]]},
        {"code": "switch_target", "q": "На какой бренд/модель переключал", "type": "text"},
        {"code": "switch_quote", "q": "Дословная фраза продавца", "type": "text"},
    ]},
]

STATUSES = {"new", "visited", "in_progress", "partner", "rejected"}


def _ensure_access(user: User) -> None:
    if user.role == "admin":
        return
    if not user.can_edit_ir_outlets:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Раздел независимой розницы недоступен"
        )


def require_ir_access(user: User = Depends(get_current_user)) -> User:
    _ensure_access(user)
    return user


# ──────────────────────────────────────────────────────────────────────────
# Схемы
# ──────────────────────────────────────────────────────────────────────────


class OutletOut(BaseModel):
    id: int
    outlet_code: str
    name: str | None
    name_sub: str | None
    address: str | None
    city: str
    district: str | None
    latitude: float | None
    longitude: float | None
    format: str | None
    sources: str | None
    phone: str | None
    has_nova_2gis: bool
    brands_2gis: str | None
    on_kaspi: bool
    # kaspi_offline — продавец на Kaspi И живой магазин с адресом. on_kaspi без
    # него ничего не значит: половина продавцов в выгрузке — онлайн и иногородние.
    kaspi_offline: bool = False
    has_nova_kaspi: bool = False
    kaspi_seller: str | None = None
    kaspi_conf: str | None = None
    kaspi_offers: int | None = None
    nova_offers: int | None = None
    # Карточка 2GIS: собирается из gis_id. По координатам открывается место,
    # а не конкретный магазин, поэтому ссылка именно на фирму.
    gis_url: str | None = None
    website: str | None = None
    instagram: str | None = None
    whatsapp: str | None = None
    rating: float | None = None
    reviews_count: int | None = None
    branch_count: int | None = None
    biz_type: str | None = None
    schedule_text: str | None = None
    is_24x7: bool = False
    # Отзывы 2GIS: rv_last показывает, что точка ещё живая — карточка остаётся
    # и после закрытия магазина.
    rv_last: date | None = None
    rv_days_since: int | None = None
    rv_90d: int | None = None
    rv_alive: bool = False
    rv_complaints: dict[str, int] | None = None
    rv_complaints_total: int | None = None
    rv_brands: dict[str, int] | None = None
    rv_nova_quotes: str | None = None
    photos_total: int | None = None
    priority: float | None
    cluster_id: int | None
    in_pilot: bool
    route_id: str | None
    route_order: int | None
    status: str
    manager_note: str | None
    visits_count: int = 0
    last_visit_at: datetime | None = None


class OutletPatch(BaseModel):
    status: Literal["new", "visited", "in_progress", "partner", "rejected"] | None = None
    manager_note: str | None = Field(default=None, max_length=4000)
    phone: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, max_length=255)
    address: str | None = Field(default=None, max_length=1000)


class VisitIn(BaseModel):
    visited_at: datetime | None = None
    answers: dict = Field(default_factory=dict)
    comment: str | None = Field(default=None, max_length=4000)
    photos: list[str] | None = None
    gps_lat: float | None = None
    gps_lon: float | None = None
    purchase_done: bool = False


class VisitOut(BaseModel):
    id: int
    outlet_id: int
    outlet_code: str | None = None
    outlet_name: str | None = None
    user_id: int
    user_name: str | None = None
    visited_at: datetime
    nova_present: str | None
    nova_models_count: int | None
    first_recommend_brand: str | None
    supply_source: str | None
    potential: str | None
    purchase_done: bool
    purchase_model: str | None
    purchase_price: float | None
    purchase_rrp: float | None
    purchase_switch: str | None
    answers: dict | None
    comment: str | None
    created_at: datetime


# ──────────────────────────────────────────────────────────────────────────
# Эндпоинты
# ──────────────────────────────────────────────────────────────────────────


@router.get("/checklist")
def get_checklist(user: User = Depends(require_ir_access)) -> dict:
    """Схема формы визита — фронт рисует поля по ней, а не хардкодит."""
    return {
        "version": CHECKLIST_VERSION,
        "sections": CHECKLIST,
        "purchase_sections": PURCHASE_CHECKLIST,
    }


@router.get("/filters")
def get_filters(
    db: Session = Depends(get_db), user: User = Depends(require_ir_access)
) -> dict:
    """Значения для выпадашек — берём из того, что реально есть в таблице."""
    districts = db.scalars(
        select(IrOutlet.district).where(IrOutlet.district.isnot(None)).distinct()
    ).all()
    formats = db.scalars(
        select(IrOutlet.format).where(IrOutlet.format.isnot(None)).distinct()
    ).all()
    routes = db.scalars(
        select(IrOutlet.route_id).where(IrOutlet.route_id.isnot(None)).distinct()
    ).all()
    cities = db.scalars(select(IrOutlet.city).distinct()).all()
    return {
        "districts": sorted(d for d in districts if d),
        "formats": sorted(f for f in formats if f),
        "routes": sorted(r for r in routes if r),
        "cities": sorted(c for c in cities if c),
        "statuses": sorted(STATUSES),
    }


# ──────────────────────────────────────────────────────────────────────────
# Аналитика волны
# ──────────────────────────────────────────────────────────────────────────

# Ответы, которых нет в колонках, лежат в answers. Тянем их точечно, а не
# целиком: в JSONB висят ещё и тексты с фото, гонять их в сводку незачем.
def _answer_counts(db: Session, key: str) -> dict[str, int]:
    col = IrOutletVisit.answers[key].astext
    rows = db.execute(
        select(col, func.count()).where(col.isnot(None)).group_by(col)
    ).all()
    return {k: n for k, n in rows if k}


def _col_counts(db: Session, col) -> dict[str, int]:
    rows = db.execute(
        select(col, func.count()).where(col.isnot(None)).group_by(col)
    ).all()
    return {k: n for k, n in rows if k}


@router.get("/analytics")
def get_analytics(
    db: Session = Depends(get_db), user: User = Depends(require_ir_access)
) -> dict:
    """Короткая сводка по волне: покрытие и то, что нашли на точках.

    Считаем на каждый запрос, без кеша: визитов сотни, а не миллионы, и свежесть
    здесь важнее — менеджер обновляет страницу сразу после выезда.

    Доли считаем от числа визитов, где на вопрос вообще ответили, а не от всех:
    иначе незаполненный необязательный вопрос молча занижает метрику.
    """
    outlets_total = db.scalar(select(func.count(IrOutlet.id))) or 0
    pilot = db.scalar(select(func.count(IrOutlet.id)).where(IrOutlet.in_pilot)) or 0
    visits = db.scalar(select(func.count(IrOutletVisit.id))) or 0
    visited = db.scalar(
        select(func.count(func.distinct(IrOutletVisit.outlet_id)))) or 0
    pilot_visited = db.scalar(
        select(func.count(func.distinct(IrOutletVisit.outlet_id)))
        .select_from(IrOutletVisit)
        .join(IrOutlet, IrOutlet.id == IrOutletVisit.outlet_id)
        .where(IrOutlet.in_pilot)
    ) or 0

    nova_present = _col_counts(db, IrOutletVisit.nova_present)
    recommend = _col_counts(db, IrOutletVisit.first_recommend_brand)
    supply = _col_counts(db, IrOutletVisit.supply_source)
    potential = _col_counts(db, IrOutletVisit.potential)
    reaction = _answer_counts(db, "nova_reaction")
    shelf_level = _answer_counts(db, "shelf_level")
    trained = _answer_counts(db, "trained")
    warranty = _answer_counts(db, "warranty")
    best_place = _answer_counts(db, "best_place_brand")

    shelf_share = db.scalar(
        select(func.avg(cast(IrOutletVisit.answers["shelf_share"].astext, Numeric)))
    )
    models_on_shelf = db.scalar(select(func.avg(IrOutletVisit.nova_models_count)))

    # Контрольные закупки: главное — переключал ли продавец с NOVA и насколько
    # цена в зале ушла от RRP.
    purchases = db.scalar(
        select(func.count(IrOutletVisit.id)).where(IrOutletVisit.purchase_done)) or 0
    switch = _col_counts(db, IrOutletVisit.purchase_switch)
    price_gap = db.scalar(
        select(func.avg(IrOutletVisit.purchase_price - IrOutletVisit.purchase_rrp))
        .where(IrOutletVisit.purchase_rrp.isnot(None),
               IrOutletVisit.purchase_price.isnot(None))
    )

    by_day = db.execute(
        select(func.date(IrOutletVisit.visited_at).label("d"), func.count())
        .group_by("d").order_by("d")
    ).all()
    by_user = db.execute(
        select(User.full_name, User.email, func.count(IrOutletVisit.id))
        .join(User, User.id == IrOutletVisit.user_id)
        .group_by(User.full_name, User.email)
        .order_by(func.count(IrOutletVisit.id).desc())
    ).all()
    by_district = db.execute(
        select(IrOutlet.district,
               func.count(func.distinct(IrOutlet.id)),
               func.count(func.distinct(IrOutletVisit.outlet_id)))
        .select_from(IrOutlet)
        .outerjoin(IrOutletVisit, IrOutletVisit.outlet_id == IrOutlet.id)
        .where(IrOutlet.in_pilot)
        .group_by(IrOutlet.district)
        .order_by(func.count(func.distinct(IrOutlet.id)).desc())
    ).all()

    return {
        "coverage": {
            "outlets_total": outlets_total,
            "pilot": pilot,
            "pilot_visited": pilot_visited,
            "visited": visited,
            "visits": visits,
        },
        "nova_present": nova_present,
        "recommend": recommend,
        "reaction": reaction,
        "supply": supply,
        "potential": potential,
        "shelf_level": shelf_level,
        "trained": trained,
        "warranty": warranty,
        "best_place": best_place,
        "shelf_share_avg": float(shelf_share) if shelf_share is not None else None,
        "models_avg": float(models_on_shelf) if models_on_shelf is not None else None,
        "purchases": purchases,
        "purchase_switch": switch,
        "purchase_price_gap": float(price_gap) if price_gap is not None else None,
        "by_day": [{"date": str(d), "visits": n} for d, n in by_day],
        "by_user": [{"name": name or email, "visits": n} for name, email, n in by_user],
        "by_district": [
            {"district": d or "—", "outlets": total, "visited": seen}
            for d, total, seen in by_district
        ],
    }


@router.get("/stats")
def get_stats(
    db: Session = Depends(get_db), user: User = Depends(require_ir_access)
) -> dict:
    """Сводка для шапки раздела."""
    total = db.scalar(select(func.count(IrOutlet.id))) or 0
    pilot = db.scalar(select(func.count(IrOutlet.id)).where(IrOutlet.in_pilot)) or 0
    nova = db.scalar(select(func.count(IrOutlet.id)).where(IrOutlet.has_nova_2gis)) or 0
    kaspi_offline = db.scalar(
        select(func.count(IrOutlet.id)).where(IrOutlet.kaspi_offline)) or 0
    visits = db.scalar(select(func.count(IrOutletVisit.id))) or 0
    visited = db.scalar(
        select(func.count(func.distinct(IrOutletVisit.outlet_id)))
    ) or 0
    by_format = db.execute(
        select(IrOutlet.format, func.count(IrOutlet.id)).group_by(IrOutlet.format)
    ).all()
    by_status = db.execute(
        select(IrOutlet.status, func.count(IrOutlet.id)).group_by(IrOutlet.status)
    ).all()
    return {
        "total": total, "pilot": pilot, "has_nova_2gis": nova,
        "kaspi_offline": kaspi_offline,
        "visits": visits, "outlets_visited": visited,
        "by_format": {k or "—": v for k, v in by_format},
        "by_status": {k: v for k, v in by_status},
    }


@router.get("/outlets", response_model=list[OutletOut])
def list_outlets(
    db: Session = Depends(get_db),
    user: User = Depends(require_ir_access),
    q: str | None = Query(default=None, description="поиск по названию и адресу"),
    city: str | None = None,
    district: str | None = None,
    fmt: str | None = Query(default=None, alias="format"),
    route_id: str | None = None,
    status_: str | None = Query(default=None, alias="status"),
    in_pilot: bool | None = None,
    has_nova: bool | None = None,
    visited: bool | None = Query(default=None, description="были ли визиты"),
    retail_only: bool | None = Query(
        default=None, description="исключить чистые интернет-магазины"),
    alive: bool | None = Query(
        default=None, description="есть отзыв в 2GIS за последний год"),
    has_complaints: bool | None = Query(
        default=None, description="в отзывах есть жалобы (гарантия, подделки, обман)"),
    kaspi_offline: bool | None = Query(
        default=None, description="есть на Kaspi и это живой магазин с адресом"),
    has_nova_kaspi: bool | None = Query(
        default=None, description="у продавца на Kaspi есть офферы NOVA"),
    limit: int = Query(default=200, le=2000),
    offset: int = 0,
) -> list[OutletOut]:
    visit_cnt = (
        select(
            IrOutletVisit.outlet_id.label("oid"),
            func.count(IrOutletVisit.id).label("cnt"),
            func.max(IrOutletVisit.visited_at).label("last_at"),
        )
        .group_by(IrOutletVisit.outlet_id)
        .subquery()
    )
    stmt = (
        select(IrOutlet, visit_cnt.c.cnt, visit_cnt.c.last_at)
        .outerjoin(visit_cnt, visit_cnt.c.oid == IrOutlet.id)
    )
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(or_(IrOutlet.name.ilike(like), IrOutlet.address.ilike(like)))
    if city:
        stmt = stmt.where(IrOutlet.city == city)
    if district:
        stmt = stmt.where(IrOutlet.district == district)
    if fmt:
        stmt = stmt.where(IrOutlet.format == fmt)
    if route_id:
        stmt = stmt.where(IrOutlet.route_id == route_id)
    if status_:
        stmt = stmt.where(IrOutlet.status == status_)
    if in_pilot is not None:
        stmt = stmt.where(IrOutlet.in_pilot.is_(in_pilot))
    if has_nova is not None:
        stmt = stmt.where(IrOutlet.has_nova_2gis.is_(has_nova))
    if retail_only:
        # 'Интернет-магазин' без 'Розница' — забирать нечего, ехать некуда
        stmt = stmt.where(
            or_(IrOutlet.biz_type.is_(None), IrOutlet.biz_type.ilike("%Розница%"))
        )
    if alive is not None:
        stmt = stmt.where(IrOutlet.rv_alive.is_(alive))
    if kaspi_offline is not None:
        stmt = stmt.where(IrOutlet.kaspi_offline.is_(kaspi_offline))
    if has_nova_kaspi is not None:
        stmt = stmt.where(IrOutlet.has_nova_kaspi.is_(has_nova_kaspi))
    if has_complaints is True:
        stmt = stmt.where(IrOutlet.rv_complaints_total > 0)
    elif has_complaints is False:
        stmt = stmt.where(or_(IrOutlet.rv_complaints_total.is_(None),
                              IrOutlet.rv_complaints_total == 0))
    if visited is True:
        stmt = stmt.where(visit_cnt.c.cnt.isnot(None))
    elif visited is False:
        stmt = stmt.where(visit_cnt.c.cnt.is_(None))

    stmt = stmt.order_by(
        IrOutlet.in_pilot.desc(),
        IrOutlet.route_id.nulls_last(),
        IrOutlet.route_order.nulls_last(),
        IrOutlet.priority.desc().nulls_last(),
    ).limit(limit).offset(offset)

    out: list[OutletOut] = []
    for row, cnt, last_at in db.execute(stmt).all():
        out.append(OutletOut(
            id=row.id, outlet_code=row.outlet_code, name=row.name, name_sub=row.name_sub,
            address=row.address, city=row.city, district=row.district,
            latitude=float(row.latitude) if row.latitude is not None else None,
            longitude=float(row.longitude) if row.longitude is not None else None,
            format=row.format, sources=row.sources, phone=row.phone,
            has_nova_2gis=row.has_nova_2gis, brands_2gis=row.brands_2gis,
            on_kaspi=row.on_kaspi, kaspi_offline=row.kaspi_offline,
            has_nova_kaspi=row.has_nova_kaspi, kaspi_seller=row.kaspi_seller,
            kaspi_conf=row.kaspi_conf, kaspi_offers=row.kaspi_offers,
            nova_offers=row.nova_offers,
            gis_url=row.gis_url(),
            website=row.website, instagram=row.instagram, whatsapp=row.whatsapp,
            rating=float(row.rating) if row.rating is not None else None,
            reviews_count=row.reviews_count, branch_count=row.branch_count,
            biz_type=row.biz_type, schedule_text=row.schedule_text, is_24x7=row.is_24x7,
            rv_last=row.rv_last, rv_days_since=row.rv_days_since, rv_90d=row.rv_90d,
            rv_alive=row.rv_alive, rv_complaints=row.rv_complaints,
            rv_complaints_total=row.rv_complaints_total, rv_brands=row.rv_brands,
            rv_nova_quotes=row.rv_nova_quotes, photos_total=row.photos_total,
            priority=float(row.priority) if row.priority is not None else None,
            cluster_id=row.cluster_id, in_pilot=row.in_pilot,
            route_id=row.route_id, route_order=row.route_order,
            status=row.status, manager_note=row.manager_note,
            visits_count=int(cnt or 0), last_visit_at=last_at,
        ))
    return out


@router.patch("/outlets/{outlet_id}")
def patch_outlet(
    outlet_id: int,
    body: OutletPatch,
    db: Session = Depends(get_db),
    user: User = Depends(require_ir_access),
) -> dict:
    outlet = db.get(IrOutlet, outlet_id)
    if not outlet:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Точка не найдена")
    data = body.model_dump(exclude_unset=True)
    for field, value in data.items():
        setattr(outlet, field, value)
    outlet.updated_at = datetime.now(timezone.utc)
    db.commit()
    return {"ok": True, "id": outlet.id}


@router.get("/outlets/{outlet_id}/visits", response_model=list[VisitOut])
def list_visits(
    outlet_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_ir_access),
) -> list[VisitOut]:
    rows = db.execute(
        select(IrOutletVisit, User.full_name, IrOutlet.outlet_code, IrOutlet.name)
        .join(User, User.id == IrOutletVisit.user_id)
        .join(IrOutlet, IrOutlet.id == IrOutletVisit.outlet_id)
        .where(IrOutletVisit.outlet_id == outlet_id)
        .order_by(IrOutletVisit.visited_at.desc())
    ).all()
    return [_visit_out(v, uname, code, oname) for v, uname, code, oname in rows]


@router.get("/visits", response_model=list[VisitOut])
def list_all_visits(
    db: Session = Depends(get_db),
    user: User = Depends(require_ir_access),
    limit: int = Query(default=200, le=2000),
    offset: int = 0,
) -> list[VisitOut]:
    """Лента визитов — для сводки по волне."""
    rows = db.execute(
        select(IrOutletVisit, User.full_name, IrOutlet.outlet_code, IrOutlet.name)
        .join(User, User.id == IrOutletVisit.user_id)
        .join(IrOutlet, IrOutlet.id == IrOutletVisit.outlet_id)
        .order_by(IrOutletVisit.visited_at.desc())
        .limit(limit).offset(offset)
    ).all()
    return [_visit_out(v, uname, code, oname) for v, uname, code, oname in rows]


@router.post("/outlets/{outlet_id}/visits", response_model=VisitOut,
             status_code=status.HTTP_201_CREATED)
def create_visit(
    outlet_id: int,
    body: VisitIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_ir_access),
) -> VisitOut:
    outlet = db.get(IrOutlet, outlet_id)
    if not outlet:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Точка не найдена")

    answers = dict(body.answers or {})
    _validate_required(answers, body.purchase_done)
    answers["_version"] = CHECKLIST_VERSION

    visit = IrOutletVisit(
        outlet_id=outlet_id,
        user_id=user.id,
        visited_at=body.visited_at or datetime.now(timezone.utc),
        nova_present=_str(answers.get("nova_present")),
        nova_models_count=_int(answers.get("nova_models_count")),
        first_recommend_brand=_str(answers.get("first_recommend_brand")),
        supply_source=_str(answers.get("supply_source")),
        potential=_str(answers.get("potential")),
        purchase_done=body.purchase_done,
        purchase_model=_str(answers.get("purchase_model"), 255),
        purchase_price=_num(answers.get("purchase_price")),
        purchase_rrp=_num(answers.get("purchase_rrp")),
        purchase_imei=_str(answers.get("purchase_imei"), 64),
        purchase_switch=_str(answers.get("purchase_switch")),
        answers=answers,
        photos=body.photos,
        comment=body.comment,
        gps_lat=body.gps_lat,
        gps_lon=body.gps_lon,
    )
    if body.gps_lat is not None and outlet.latitude is not None:
        visit.distance_m = _distance_m(
            float(body.gps_lat), float(body.gps_lon or 0),
            float(outlet.latitude), float(outlet.longitude or 0),
        )
    db.add(visit)
    # Первый визит переводит точку из «new» в «visited» — руками статус не трогаем.
    if outlet.status == "new":
        outlet.status = "visited"
        outlet.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(visit)
    return _visit_out(visit, user.full_name, outlet.outlet_code, outlet.name)


@router.delete("/visits/{visit_id}")
def delete_visit(
    visit_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_ir_access),
) -> dict:
    visit = db.get(IrOutletVisit, visit_id)
    if not visit:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Визит не найден")
    # Свой визит может удалить автор, чужой — только admin.
    if visit.user_id != user.id and user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Можно удалять только свои визиты")
    db.delete(visit)
    db.commit()
    return {"ok": True}


# ──────────────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────────────


def _visit_out(v: IrOutletVisit, user_name, code, oname) -> VisitOut:
    return VisitOut(
        id=v.id, outlet_id=v.outlet_id, outlet_code=code, outlet_name=oname,
        user_id=v.user_id, user_name=user_name, visited_at=v.visited_at,
        nova_present=v.nova_present, nova_models_count=v.nova_models_count,
        first_recommend_brand=v.first_recommend_brand, supply_source=v.supply_source,
        potential=v.potential, purchase_done=v.purchase_done,
        purchase_model=v.purchase_model,
        purchase_price=float(v.purchase_price) if v.purchase_price is not None else None,
        purchase_rrp=float(v.purchase_rrp) if v.purchase_rrp is not None else None,
        purchase_switch=v.purchase_switch, answers=v.answers, comment=v.comment,
        created_at=v.created_at,
    )


def _validate_required(answers: dict, purchase_done: bool) -> None:
    missing = []
    sections = CHECKLIST + (PURCHASE_CHECKLIST if purchase_done else [])
    for sec in sections:
        for item in sec["items"]:
            if not item.get("required"):
                continue
            val = answers.get(item["code"])
            if val in (None, "", [], {}):
                missing.append(item["q"])
    if missing:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Не заполнены обязательные поля: " + "; ".join(missing),
        )


def _str(v, maxlen: int = 32) -> str | None:
    if v is None or v == "":
        return None
    return str(v)[:maxlen]


def _int(v) -> int | None:
    try:
        return int(v) if v not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _num(v) -> float | None:
    try:
        return float(v) if v not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> int:
    import math

    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return int(2 * r * math.asin(math.sqrt(a)))
