"""Admin endpoints для дашборда активности пользователей.

GET  /api/admin/activity/summary?days=N&regions=...&... — KPI + чарты
GET  /api/admin/activity/recent?...   — последние записи с фильтрами
GET  /api/admin/activity/pages        — список страниц для селектора
GET  /api/admin/activity/insights     — кто не заходит, охват по ролям, разделы, действия

История не удаляется (решение владельца 28.10.2026): «Очистить» убрана.

Все фильтры (регионы/города/роли/пользователи/метод/статус/устройство/браузер/
страница/путь/период) собираются в ActivityFilters (Depends get_filters) и через
_apply_filters применяются ЕДИНООБРАЗНО ко всем агрегатам — и графикам, и таблицам.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import Date, and_, case, distinct, func, not_, or_, select, text
from sqlalchemy.orm import Session

from app.auth.deps import require_admin
from app.db.models import User, UserActivity, UserCity, UserRegion
from app.db.session import get_db

router = APIRouter(prefix="/api/admin/activity", tags=["admin-activity"])

# Казахстан круглогодично UTC+5 — фиксированный офсет для границ произвольного
# диапазона дат (само бакетирование по дням/часам делает Postgres через
# AT TIME ZONE 'Asia/Almaty').
ALMATY_OFFSET = timedelta(hours=5)


# ─── path → page mapping ────────────────────────────────────────────────
# Длинные префиксы сверху (длиннее = специфичнее). Первый match выигрывает.

PAGE_RULES: list[tuple[str, str, str]] = [
    # (prefix, page_key, page_label)
    ("/api/admin/etl", "etl", "ETL загрузки"),
    ("/api/admin/devices", "devices", "Устройства"),
    ("/api/admin/activity", "activity", "Активность"),
    ("/api/admin/shop-aliases", "shop-aliases", "Алиасы магазинов"),
    ("/api/admin/promoters", "promoters-admin", "Промоутеры (admin)"),
    ("/api/admin/bonus-grids", "bonus-grids-admin", "Сетка бонусов (admin)"),
    ("/api/admin/users", "users", "Пользователи"),
    ("/api/admin/access", "access-admin", "Доступы (admin)"),
    ("/api/admin/checkin-geo", "checkins-review", "Проверка отметок"),
    ("/api/admin/checkins", "checkins-review", "Проверка отметок"),
    ("/api/admin/promoter-bonuses", "promoter-bonuses", "Бонусы промоутеров"),
    ("/api/admin", "admin-other", "Админ (прочее)"),
    # ── Отметки и промоутер ──
    ("/api/promoter/checkin", "checkin", "Отметки (чекин/чекаут)"),
    ("/api/promoter-mgmt", "promoter-mgmt", "Управление промоутерами"),
    ("/api/promoter-coverage", "promoter-coverage", "Покрытие промоутерами"),
    ("/api/promoter", "promoter-home", "Промоутер: главная и бонус"),
    ("/api/kpi-achievement", "kpi-achievement", "Выполнение KPI"),
    ("/api/kpi", "kpi-my", "Мой KPI / таргеты"),
    ("/api/home", "home", "Главная (сводка)"),
    ("/api/crm", "crm", "Заявки"),
    ("/api/ba-report", "ba-report", "Отчёт BA"),
    # ── Академия ──
    ("/api/lms/admin", "lms-admin", "Академия: редактор"),
    ("/api/lms/courses", "lms-courses", "Курсы"),
    ("/api/lms/lessons", "lms-courses", "Курсы"),
    ("/api/lms/tasks", "lms-tasks", "Задания"),
    ("/api/lms/forms", "lms-tasks", "Задания"),
    ("/api/lms/docs", "lms-docs", "Документы / POSM / APK"),
    ("/api/lms/files", "lms-files", "Файлы (фото, документы, видео)"),
    ("/api/lms/feed", "lms-feed", "Лента"),
    ("/api/lms/banners", "lms-banners", "Баннеры"),
    ("/api/lms/gift", "lms-gifts", "Подарки"),
    ("/api/lms/me", "lms-points", "Баллы и рейтинг"),
    ("/api/lms/points", "lms-points", "Баллы и рейтинг"),
    ("/api/lms/leaderboard", "lms-points", "Баллы и рейтинг"),
    ("/api/lms/audience", "lms-audience", "Академия: адресация"),
    ("/api/lms/avatar", "avatar", "Аватар"),
    ("/api/lms", "lms-other", "Академия (прочее)"),
    # ── BI и остальное ──
    ("/api/coverage", "coverage", "Coverage"),
    ("/api/compare", "compare", "Сравнение смартфонов"),
    ("/api/export", "export", "Выгрузка в Excel"),
    ("/api/ir-outlets", "ir-outlets", "Независимая розница"),
    ("/api/ir", "ir", "Заявки IR"),
    ("/api/mechta", "mechta", "Мечта"),
    ("/api/partner", "partner", "Загрузка партнёров"),
    ("/api/v1/data", "data-api", "Data API"),
    ("/api/productivity", "productivity", "Продуктивность"),
    ("/api/regions", "regions", "Регионы"),
    ("/api/ihs-editor", "ihs-editor", "IHS-эдитор"),
    ("/api/ihs", "ihs", "IHS"),
    ("/api/prom-editor", "prom-editor", "Промоутер-эдитор"),
    ("/api/bonus-grids", "bonus-grids", "Сетка бонусов"),
    ("/api/timesheets", "timesheets", "Табели"),
    ("/auth", "auth", "Авторизация"),
    ("/health", "health", "Health"),
]

_OTHER = ("other", "Прочее")


def _page_from_path(path: str) -> tuple[str, str]:
    """Возвращает (page_key, page_label) для данного API-пути."""
    for prefix, key, label in PAGE_RULES:
        if path.startswith(prefix):
            return (key, label)
    return _OTHER


# ─── device / browser классификация из user_agent ───────────────────────
# ВАЖНО: метки должны совпадать с DEVICE_LABELS / BROWSER_LABELS на фронте —
# по ним же приходят значения фильтра. Порядок веток важен (специфичное сверху).

_ua = UserActivity.user_agent

DEVICE_EXPR = case(
    (_ua.is_(None), "Неизвестно"),
    (
        or_(
            _ua.ilike("%bot%"),
            _ua.ilike("%spider%"),
            _ua.ilike("%crawl%"),
            _ua.ilike("%curl%"),
            _ua.ilike("%python%"),
            _ua.ilike("%okhttp%"),
            _ua.ilike("%Go-http%"),
            _ua.ilike("%HeadlessChrome%"),
        ),
        "Бот/API",
    ),
    (or_(_ua.ilike("%iPad%"), _ua.ilike("%Tablet%")), "Планшет"),
    (or_(_ua.ilike("%Mobile%"), _ua.ilike("%Android%"), _ua.ilike("%iPhone%")), "Мобильный"),
    else_="Десктоп",
)

BROWSER_EXPR = case(
    (_ua.is_(None), "Неизвестно"),
    (or_(_ua.ilike("%Edg/%"), _ua.ilike("%Edge%"), _ua.ilike("%EdgA%")), "Edge"),
    (or_(_ua.ilike("%OPR/%"), _ua.ilike("%Opera%")), "Opera"),
    (_ua.ilike("%YaBrowser%"), "Yandex"),
    (_ua.ilike("%SamsungBrowser%"), "Samsung"),
    (_ua.ilike("%Firefox%"), "Firefox"),
    (or_(_ua.ilike("%CriOS%"), _ua.ilike("%Chrome%")), "Chrome"),
    (or_(_ua.ilike("%iPhone%"), _ua.ilike("%Safari%")), "Safari"),
    else_="Другое",
)


# ─── schemas ────────────────────────────────────────────────────────────


class TopPath(BaseModel):
    path: str
    count: int


class TopPage(BaseModel):
    page: str  # human-readable label
    page_key: str
    count: int


class TopUser(BaseModel):
    user_id: int | None
    email: str | None
    full_name: str | None
    role: str | None = None
    regions: list[str] = []
    cities: list[str] = []
    count: int


class DayBucket(BaseModel):
    date: str  # YYYY-MM-DD
    count: int
    users: int = 0  # уникальных активных юзеров в этот день (DAU)


class DeviceBucket(BaseModel):
    label: str
    count: int
    users: int


class SlowRow(BaseModel):
    path: str
    page: str
    avg_ms: int
    p95_ms: int
    count: int


class ErrorRow(BaseModel):
    path: str
    page: str
    status_code: int
    count: int


class HeatmapCell(BaseModel):
    dow: int  # 0=Mon..6=Sun
    hour: int  # 0-23
    count: int


class RegionBucket(BaseModel):
    region: str
    count: int
    users: int  # уникальных активных юзеров в этом регионе


class CityBucket(BaseModel):
    city: str
    count: int
    users: int


class SummaryOut(BaseModel):
    total_range: int
    users_range: int
    total_24h: int
    unique_users_24h: int
    errors_4xx: int
    errors_5xx: int
    avg_ms: int
    p95_ms: int
    range_start: str
    range_end: str
    top_paths: list[TopPath]
    top_pages: list[TopPage]
    top_users: list[TopUser]
    by_day: list[DayBucket]
    heatmap: list[HeatmapCell]
    by_region: list[RegionBucket]
    by_city: list[CityBucket]
    by_device: list[DeviceBucket]
    by_browser: list[DeviceBucket]
    slowest: list[SlowRow]
    top_errors: list[ErrorRow]
    all_regions: list[str]  # для UI MultiSelect
    all_cities: list[str]
    all_roles: list[str]


class RecentRow(BaseModel):
    id: int
    user_id: int | None
    email: str | None
    full_name: str | None
    method: str
    path: str
    page: str
    page_key: str
    status_code: int | None
    duration_ms: int | None
    ts: str
    ip: str | None


class RecentOut(BaseModel):
    rows: list[RecentRow]
    total: int


# ─── фильтры ─────────────────────────────────────────────────────────────


def _parse_csv(s: str | None) -> list[str]:
    """Распарсить CSV-параметр (regions=East,Center) в список без пустых."""
    if not s:
        return []
    return [p.strip() for p in s.split(",") if p.strip()]


def _parse_csv_ints(s: str | None) -> list[int]:
    out: list[int] = []
    for p in _parse_csv(s):
        try:
            out.append(int(p))
        except ValueError:
            pass
    return out


@dataclass
class ActivityFilters:
    since: datetime
    until: datetime
    day_since: datetime  # окно для графика «по дням» (шире пресета)
    day_until: datetime
    custom_range: bool
    user_ids: list[int] = field(default_factory=list)
    regions: list[str] = field(default_factory=list)
    cities: list[str] = field(default_factory=list)
    roles: list[str] = field(default_factory=list)
    methods: list[str] = field(default_factory=list)
    status: str = ""  # "" | errors | success | 2xx | 3xx | 4xx | 5xx
    devices: list[str] = field(default_factory=list)
    browsers: list[str] = field(default_factory=list)
    path_contains: str | None = None
    page: str | None = None


def get_filters(
    days: int = Query(7, ge=1, le=366),
    date_from: str | None = Query(None, description="YYYY-MM-DD (Almaty), с датой to переопределяет days"),
    date_to: str | None = Query(None, description="YYYY-MM-DD (Almaty)"),
    regions: str | None = Query(None, description="CSV регионов"),
    cities: str | None = Query(None, description="CSV городов"),
    roles: str | None = Query(None, description="CSV ролей"),
    user_ids: str | None = Query(None, description="CSV user_id"),
    methods: str | None = Query(None, description="CSV HTTP-методов"),
    status: str | None = Query(None, description="errors|success|2xx|3xx|4xx|5xx"),
    devices: str | None = Query(None, description="CSV типов устройств"),
    browsers: str | None = Query(None, description="CSV браузеров"),
    path_contains: str | None = Query(None),
    page: str | None = Query(None, description="page_key из mapping"),
) -> ActivityFilters:
    now = datetime.now(timezone.utc)
    since: datetime | None = None
    until: datetime | None = None
    custom = False
    if date_from and date_to:
        try:
            d0 = datetime.strptime(date_from, "%Y-%m-%d")
            d1 = datetime.strptime(date_to, "%Y-%m-%d") + timedelta(days=1)
            since = (d0 - ALMATY_OFFSET).replace(tzinfo=timezone.utc)
            until = (d1 - ALMATY_OFFSET).replace(tzinfo=timezone.utc)
            custom = True
        except ValueError:
            custom = False

    if not custom:
        since = now - timedelta(days=days)
        until = now
        day_since = now - timedelta(days=max(days, 30))
        day_until = now
    else:
        assert since is not None and until is not None
        day_since, day_until = since, until

    return ActivityFilters(
        since=since,  # type: ignore[arg-type]
        until=until,  # type: ignore[arg-type]
        day_since=day_since,
        day_until=day_until,
        custom_range=custom,
        user_ids=_parse_csv_ints(user_ids),
        regions=_parse_csv(regions),
        cities=_parse_csv(cities),
        roles=_parse_csv(roles),
        methods=[m.upper() for m in _parse_csv(methods)],
        status=(status or "").strip(),
        devices=_parse_csv(devices),
        browsers=_parse_csv(browsers),
        path_contains=path_contains,
        page=page,
    )


def _apply_page_filter(q, page: str):
    """page_key → prefix-условие (или отрицание всех правил для 'other')."""
    prefixes = [p for p, key, _label in PAGE_RULES if key == page]
    if prefixes:
        return q.where(or_(*[UserActivity.path.like(f"{p}%") for p in prefixes]))
    if page == "other":
        conds = [not_(UserActivity.path.like(f"{p}%")) for p, _k, _l in PAGE_RULES]
        return q.where(and_(*conds))
    return q


def _apply_filters(q, F: ActivityFilters, *, ts_lo: datetime | None, ts_hi: datetime | None):
    """Применяет ВСЕ фильтры + окно [ts_lo, ts_hi) к запросу над UserActivity."""
    if ts_lo is not None:
        q = q.where(UserActivity.ts >= ts_lo)
    if ts_hi is not None:
        q = q.where(UserActivity.ts < ts_hi)
    if F.user_ids:
        q = q.where(UserActivity.user_id.in_(F.user_ids))
    if F.regions:
        q = q.where(
            UserActivity.user_id.in_(
                select(UserRegion.user_id).where(UserRegion.region.in_(F.regions))
            )
        )
    if F.cities:
        q = q.where(
            UserActivity.user_id.in_(
                select(UserCity.user_id).where(UserCity.city.in_(F.cities))
            )
        )
    if F.roles:
        q = q.where(
            UserActivity.user_id.in_(select(User.id).where(User.role.in_(F.roles)))
        )
    if F.methods:
        q = q.where(UserActivity.method.in_(F.methods))
    if F.status == "errors":
        q = q.where(UserActivity.status_code >= 400)
    elif F.status == "success":
        q = q.where(UserActivity.status_code < 400)
    elif F.status in ("1xx", "2xx", "3xx", "4xx", "5xx"):
        lo = int(F.status[0]) * 100
        q = q.where(UserActivity.status_code >= lo, UserActivity.status_code < lo + 100)
    if F.devices:
        q = q.where(DEVICE_EXPR.in_(F.devices))
    if F.browsers:
        q = q.where(BROWSER_EXPR.in_(F.browsers))
    if F.path_contains:
        q = q.where(UserActivity.path.ilike(f"%{F.path_contains}%"))
    if F.page:
        q = _apply_page_filter(q, F.page)
    return q


def _apply_user_scope_to_users(q, F: ActivityFilters):
    """Скоуп по пользователям (user_ids/regions/cities/roles) для запроса над User."""
    if F.user_ids:
        q = q.where(User.id.in_(F.user_ids))
    if F.regions:
        q = q.where(
            User.id.in_(select(UserRegion.user_id).where(UserRegion.region.in_(F.regions)))
        )
    if F.cities:
        q = q.where(
            User.id.in_(select(UserCity.user_id).where(UserCity.city.in_(F.cities)))
        )
    if F.roles:
        q = q.where(User.role.in_(F.roles))
    return q


# ─── endpoints ──────────────────────────────────────────────────────────


@router.get("/summary", response_model=SummaryOut)
def summary(
    F: ActivityFilters = Depends(get_filters),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> SummaryOut:
    now = datetime.now(timezone.utc)
    last_24h = now - timedelta(hours=24)
    since, until = F.since, F.until

    # ── KPI ──────────────────────────────────────────────────────────────
    def count_events(ts_lo, ts_hi) -> int:
        q = _apply_filters(select(func.count(UserActivity.id)), F, ts_lo=ts_lo, ts_hi=ts_hi)
        return int(db.execute(q).scalar() or 0)

    def count_users(ts_lo, ts_hi) -> int:
        q = _apply_filters(
            select(func.count(distinct(UserActivity.user_id))).where(
                UserActivity.user_id.is_not(None)
            ),
            F,
            ts_lo=ts_lo,
            ts_hi=ts_hi,
        )
        return int(db.execute(q).scalar() or 0)

    total_range = count_events(since, until)
    users_range = count_users(since, until)
    total_24h = count_events(last_24h, now)
    unique_users_24h = count_users(last_24h, now)

    def err_count(lo: int, hi: int) -> int:
        q = _apply_filters(
            select(func.count(UserActivity.id)).where(
                UserActivity.status_code >= lo, UserActivity.status_code < hi
            ),
            F,
            ts_lo=since,
            ts_hi=until,
        )
        return int(db.execute(q).scalar() or 0)

    errors_4xx = err_count(400, 500)
    errors_5xx = err_count(500, 600)

    perf_q = _apply_filters(
        select(
            func.avg(UserActivity.duration_ms),
            func.percentile_cont(0.95).within_group(UserActivity.duration_ms),
        ).where(UserActivity.duration_ms.is_not(None)),
        F,
        ts_lo=since,
        ts_hi=until,
    )
    perf_row = db.execute(perf_q).one()
    avg_ms = int(perf_row[0] or 0)
    p95_ms = int(perf_row[1] or 0)

    # ── Top paths / pages ───────────────────────────────────────────────
    top_paths_q = _apply_filters(
        select(UserActivity.path, func.count(UserActivity.id).label("c"))
        .group_by(UserActivity.path)
        .order_by(func.count(UserActivity.id).desc())
        .limit(30),
        F,
        ts_lo=since,
        ts_hi=until,
    )
    top_paths = [TopPath(path=r[0], count=int(r[1])) for r in db.execute(top_paths_q).all()]

    all_paths_q = _apply_filters(
        select(UserActivity.path, func.count(UserActivity.id).label("c"))
        .group_by(UserActivity.path)
        .order_by(func.count(UserActivity.id).desc())
        .limit(500),
        F,
        ts_lo=since,
        ts_hi=until,
    )
    page_counts: dict[str, tuple[str, int]] = {}
    for path, c in db.execute(all_paths_q).all():
        key, label = _page_from_path(path)
        prev = page_counts.get(key)
        page_counts[key] = (label, (prev[1] if prev else 0) + int(c))
    top_pages = [
        TopPage(page=label, page_key=key, count=cnt)
        for key, (label, cnt) in sorted(page_counts.items(), key=lambda kv: -kv[1][1])
    ]

    # ── Top users: ВСЕ юзеры в скоупе (LEFT JOIN), счётчик по окну+фильтрам ─
    counts_sub = _apply_filters(
        select(UserActivity.user_id, func.count(UserActivity.id).label("c")).group_by(
            UserActivity.user_id
        ),
        F,
        ts_lo=since,
        ts_hi=until,
    ).subquery()

    users_q = _apply_user_scope_to_users(
        select(
            User.id,
            User.email,
            User.full_name,
            User.role,
            func.coalesce(counts_sub.c.c, 0).label("count"),
        )
        .outerjoin(counts_sub, counts_sub.c.user_id == User.id)
        .where(User.is_active.is_(True)),
        F,
    ).order_by(func.coalesce(counts_sub.c.c, 0).desc(), User.email)

    user_rows = db.execute(users_q).all()
    user_ids_present = [int(r[0]) for r in user_rows]

    regions_by_uid: dict[int, list[str]] = {uid: [] for uid in user_ids_present}
    cities_by_uid: dict[int, list[str]] = {uid: [] for uid in user_ids_present}
    if user_ids_present:
        for uid, reg in db.execute(
            select(UserRegion.user_id, UserRegion.region).where(
                UserRegion.user_id.in_(user_ids_present)
            )
        ).all():
            regions_by_uid.setdefault(int(uid), []).append(reg)
        for uid, city in db.execute(
            select(UserCity.user_id, UserCity.city).where(
                UserCity.user_id.in_(user_ids_present)
            )
        ).all():
            cities_by_uid.setdefault(int(uid), []).append(city)

    top_users = [
        TopUser(
            user_id=int(r[0]),
            email=r[1],
            full_name=r[2],
            role=r[3],
            regions=sorted(regions_by_uid.get(int(r[0]), [])),
            cities=sorted(cities_by_uid.get(int(r[0]), [])),
            count=int(r[4]),
        )
        for r in user_rows
    ]

    # ── By day (DAU) — окно day_since..day_until, бакет по Almaty ─────────
    local_ts = func.timezone("Asia/Almaty", UserActivity.ts)
    day_expr = func.date_trunc("day", local_ts).cast(Date)
    day_q = _apply_filters(
        select(
            day_expr.label("d"),
            func.count(UserActivity.id),
            func.count(distinct(UserActivity.user_id)),
        )
        .group_by(day_expr)
        .order_by(day_expr),
        F,
        ts_lo=F.day_since,
        ts_hi=F.day_until,
    )
    by_day = [
        DayBucket(date=str(r[0]), count=int(r[1]), users=int(r[2]))
        for r in db.execute(day_q).all()
    ]

    # ── Heatmap (dow × hour) ─────────────────────────────────────────────
    dow_expr = func.extract("isodow", local_ts)
    hour_expr = func.extract("hour", local_ts)
    hm_q = _apply_filters(
        select(dow_expr.label("dow"), hour_expr.label("h"), func.count(UserActivity.id))
        .group_by(dow_expr, hour_expr),
        F,
        ts_lo=since,
        ts_hi=until,
    )
    heatmap = [
        HeatmapCell(dow=int(r[0]) - 1, hour=int(r[1]), count=int(r[2]))
        for r in db.execute(hm_q).all()
    ]

    # ── By region / by city (событие атрибутируется всем регионам юзера) ──
    reg_label = func.coalesce(UserRegion.region, "(без региона)")
    reg_q = _apply_filters(
        select(
            reg_label.label("region"),
            func.count(UserActivity.id),
            func.count(distinct(UserActivity.user_id)),
        )
        .select_from(UserActivity)
        .outerjoin(UserRegion, UserRegion.user_id == UserActivity.user_id)
        .group_by(reg_label)
        .order_by(func.count(UserActivity.id).desc()),
        F,
        ts_lo=since,
        ts_hi=until,
    )
    by_region = [
        RegionBucket(region=str(r[0]), count=int(r[1]), users=int(r[2]))
        for r in db.execute(reg_q).all()
    ]

    city_label = func.coalesce(UserCity.city, "(без города)")
    city_q = _apply_filters(
        select(
            city_label.label("city"),
            func.count(UserActivity.id),
            func.count(distinct(UserActivity.user_id)),
        )
        .select_from(UserActivity)
        .outerjoin(UserCity, UserCity.user_id == UserActivity.user_id)
        .group_by(city_label)
        .order_by(func.count(UserActivity.id).desc())
        .limit(30),
        F,
        ts_lo=since,
        ts_hi=until,
    )
    by_city = [
        CityBucket(city=str(r[0]), count=int(r[1]), users=int(r[2]))
        for r in db.execute(city_q).all()
    ]

    # ── По устройствам / браузерам ──────────────────────────────────────
    def _breakdown(expr) -> list[DeviceBucket]:
        q = _apply_filters(
            select(
                expr.label("label"),
                func.count(UserActivity.id),
                func.count(distinct(UserActivity.user_id)),
            )
            .group_by(expr)
            .order_by(func.count(UserActivity.id).desc()),
            F,
            ts_lo=since,
            ts_hi=until,
        )
        return [
            DeviceBucket(label=str(r[0]), count=int(r[1]), users=int(r[2]))
            for r in db.execute(q).all()
        ]

    by_device = _breakdown(DEVICE_EXPR)
    by_browser = _breakdown(BROWSER_EXPR)

    # ── Самые медленные эндпоинты (avg / p95 мс), минимум 5 вызовов ──────
    slow_q = _apply_filters(
        select(
            UserActivity.path,
            func.count(UserActivity.id).label("c"),
            func.avg(UserActivity.duration_ms).label("avg_ms"),
            func.percentile_cont(0.95).within_group(UserActivity.duration_ms).label("p95"),
        )
        .where(UserActivity.duration_ms.is_not(None))
        .group_by(UserActivity.path)
        .having(func.count(UserActivity.id) >= 5)
        .order_by(func.avg(UserActivity.duration_ms).desc())
        .limit(20),
        F,
        ts_lo=since,
        ts_hi=until,
    )
    slowest: list[SlowRow] = []
    for path, c, avg_v, p95_v in db.execute(slow_q).all():
        _key, label = _page_from_path(path)
        slowest.append(
            SlowRow(
                path=path,
                page=label,
                avg_ms=int(avg_v or 0),
                p95_ms=int(p95_v or 0),
                count=int(c),
            )
        )

    # ── Топ ошибок (4xx/5xx) по путям ──────────────────────────────────
    err_q = _apply_filters(
        select(
            UserActivity.path,
            UserActivity.status_code,
            func.count(UserActivity.id).label("c"),
        )
        .where(UserActivity.status_code >= 400)
        .group_by(UserActivity.path, UserActivity.status_code)
        .order_by(func.count(UserActivity.id).desc())
        .limit(30),
        F,
        ts_lo=since,
        ts_hi=until,
    )
    top_errors: list[ErrorRow] = []
    for path, sc, c in db.execute(err_q).all():
        _key, label = _page_from_path(path)
        top_errors.append(
            ErrorRow(path=path, page=label, status_code=int(sc), count=int(c))
        )

    # ── Справочники для UI MultiSelect (глобальные, без фильтров) ────────
    all_regions = [
        r[0]
        for r in db.execute(
            select(distinct(UserRegion.region)).order_by(UserRegion.region)
        ).all()
    ]
    all_cities = [
        r[0]
        for r in db.execute(
            select(distinct(UserCity.city)).order_by(UserCity.city)
        ).all()
    ]
    all_roles = [
        r[0]
        for r in db.execute(
            select(distinct(User.role)).where(User.role.is_not(None)).order_by(User.role)
        ).all()
    ]

    return SummaryOut(
        total_range=total_range,
        users_range=users_range,
        total_24h=total_24h,
        unique_users_24h=unique_users_24h,
        errors_4xx=errors_4xx,
        errors_5xx=errors_5xx,
        avg_ms=avg_ms,
        p95_ms=p95_ms,
        range_start=since.isoformat(),
        range_end=until.isoformat(),
        top_paths=top_paths,
        top_pages=top_pages,
        top_users=top_users,
        by_day=by_day,
        heatmap=heatmap,
        by_region=by_region,
        by_city=by_city,
        by_device=by_device,
        by_browser=by_browser,
        slowest=slowest,
        top_errors=top_errors,
        all_regions=all_regions,
        all_cities=all_cities,
        all_roles=all_roles,
    )


@router.get("/recent", response_model=RecentOut)
def recent(
    limit: int = Query(300, ge=1, le=2000),
    F: ActivityFilters = Depends(get_filters),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> RecentOut:
    q = _apply_filters(
        select(
            UserActivity.id,
            UserActivity.user_id,
            User.email,
            User.full_name,
            UserActivity.method,
            UserActivity.path,
            UserActivity.status_code,
            UserActivity.duration_ms,
            UserActivity.ts,
            UserActivity.ip,
        ).outerjoin(User, User.id == UserActivity.user_id),
        F,
        ts_lo=F.since,
        ts_hi=F.until,
    )

    total = int(db.execute(select(func.count()).select_from(q.subquery())).scalar() or 0)

    q = q.order_by(UserActivity.ts.desc()).limit(limit)
    out_rows: list[RecentRow] = []
    for r in db.execute(q).all():
        page_key, page_label = _page_from_path(r[5])
        out_rows.append(
            RecentRow(
                id=int(r[0]),
                user_id=r[1],
                email=r[2],
                full_name=r[3],
                method=r[4],
                path=r[5],
                page=page_label,
                page_key=page_key,
                status_code=r[6],
                duration_ms=r[7],
                ts=r[8].isoformat(),
                ip=r[9],
            )
        )

    return RecentOut(rows=out_rows, total=total)


# ─── insights: кто не заходит, охват по ролям, разделы, действия ─────

# Раздел приложения по пути API (первый match).
SECTION_RULES: list[tuple[str, str]] = [
    ("/api/promoter/checkin", "Отметки"),
    ("/api/checkin", "Отметки"),
    ("/api/admin/checkins", "Отметки"),
    ("/api/lms", "Академия"),
    ("/api/promoter", "Кабинет промоутера"),
    ("/api/crm", "CRM"),
]
SECTION_EXPR = case(
    *[(UserActivity.path.like(f"{p}%"), lb) for p, lb in SECTION_RULES], else_="BI"
)
GROUP_ORDER = ["Промоутер", "RM", "BA", "TRAINER", "KAM", "Менеджер", "Админ"]
ACTION_KEYS = ("checkins", "lessons", "submissions", "gift_orders")
_AT = "(({col}) at time zone 'Asia/Almaty')::date"
# uid + день (Алматы) по каждому виду действия; ответы, перенесённые из EKVIO, не считаем
ACTION_SQL = {
    # checkin_at хранится без зоны (местное время) — берём checkin_date
    "checkins": "select coalesce(p.user_id, c.created_by_user_id), c.checkin_date"
                " from fact_checkins c left join dim_promoters p on p.id = c.promoter_id"
                " where c.source in ('app', 'staff')"
                " and c.checkin_date >= (cast(:lo as timestamptz) at time zone 'Asia/Almaty')::date"
                " and c.checkin_date < (cast(:hi as timestamptz) at time zone 'Asia/Almaty')::date + 1",
    "lessons": "select user_id, " + _AT.format(col="completed_at") +
               " from lms_lesson_progress where completed_at >= :lo and completed_at < :hi",
    "submissions": "select user_id, " + _AT.format(col="submitted_at") +
                   " from lms_submission where coalesce(source, '') <> 'ekvio'"
                   " and submitted_at >= :lo and submitted_at < :hi",
    "gift_orders": "select user_id, " + _AT.format(col="created_at") +
                   " from lms_gift_order where source = 'app' and created_at >= :lo and created_at < :hi",
}


def _group(role: str, position: str | None) -> str:
    if role == "promoter":
        return "Промоутер"
    if role == "admin":
        return "Админ"
    return position if position in ("RM", "BA", "TRAINER", "KAM") else "Менеджер"


class GroupCoverage(BaseModel):
    group: str
    total: int
    active: int
    pct: float


class GroupDay(BaseModel):
    day: str
    counts: dict[str, int]


class SectionRow(BaseModel):
    section: str
    users: int
    requests: int


class SectionDay(BaseModel):
    day: str
    users: dict[str, int]


class InactiveUser(BaseModel):
    user_id: int
    name: str | None
    group: str
    region: str | None
    city: str | None
    last_seen: str | None
    days_ago: int | None


class ActionDay(BaseModel):
    day: str
    checkins: int = 0
    lessons: int = 0
    submissions: int = 0
    gift_orders: int = 0


class ActionUser(ActionDay):
    user_id: int
    name: str | None
    group: str


class InsightsOut(BaseModel):
    history_since: str | None
    coverage: list[GroupCoverage]
    coverage_by_day: list[GroupDay]
    sections: list[SectionRow]
    sections_by_day: list[SectionDay]
    inactive: list[InactiveUser]
    actions_total: ActionDay
    actions_by_day: list[ActionDay]
    top_actors: list[ActionUser]


@router.get("/insights", response_model=InsightsOut)
def insights(
    F: ActivityFilters = Depends(get_filters),
    inactive_days: int = Query(3, ge=1, le=365),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> InsightsOut:
    """Сводка поверх лога запросов и таблиц действий. Фильтры регионов/городов/
    ролей/пользователей сужают и список людей, и их действия."""
    now = datetime.now(timezone.utc)
    day = func.date(func.timezone("Asia/Almaty", UserActivity.ts))

    uq = select(User.id, User.full_name, User.role, User.position).where(User.is_active)
    if F.user_ids:
        uq = uq.where(User.id.in_(F.user_ids))
    if F.roles:
        uq = uq.where(User.role.in_(F.roles))
    if F.regions:
        uq = uq.where(User.id.in_(select(UserRegion.user_id).where(UserRegion.region.in_(F.regions))))
    if F.cities:
        uq = uq.where(User.id.in_(select(UserCity.user_id).where(UserCity.city.in_(F.cities))))
    people = {r[0]: r for r in db.execute(uq).all()}
    ids = list(people)
    grp = {uid: _group(r[2], r[3]) for uid, r in people.items()}
    loc = {r[0]: (r[1], r[2]) for r in db.execute(
        text("select user_id, lms_region, lms_city from dim_promoters where user_id = any(:ids)"),
        {"ids": ids}).all()} if ids else {}
    hist = db.execute(select(func.min(UserActivity.ts))).scalar()

    # ── охват по ролям: кто заходил за период, и по дням ──
    act_rows = db.execute(
        select(UserActivity.user_id, day).where(
            UserActivity.ts >= F.since, UserActivity.ts < F.until,
            UserActivity.user_id.in_(ids)).distinct()
    ).all() if ids else []
    active_ids = {u for u, _d in act_rows}
    by_day: dict[str, dict[str, int]] = {}
    for u, d in act_rows:
        c = by_day.setdefault(d.isoformat(), {})
        c[grp[u]] = c.get(grp[u], 0) + 1
    coverage = []
    for g in GROUP_ORDER:
        total = sum(1 for u in ids if grp[u] == g)
        if total:
            a = sum(1 for u in active_ids if grp[u] == g)
            coverage.append(GroupCoverage(group=g, total=total, active=a, pct=round(a / total * 100, 1)))

    # ── разделы приложения ──
    sec_q = _apply_filters(
        select(SECTION_EXPR, func.count(distinct(UserActivity.user_id)), func.count())
        .where(UserActivity.user_id.is_not(None)), F, ts_lo=F.since, ts_hi=F.until,
    ).group_by(SECTION_EXPR)
    sections = sorted((SectionRow(section=s_, users=u, requests=n) for s_, u, n in db.execute(sec_q).all()),
                      key=lambda r: -r.users)
    sd_q = _apply_filters(
        select(day, SECTION_EXPR, func.count(distinct(UserActivity.user_id)))
        .where(UserActivity.user_id.is_not(None)), F, ts_lo=F.since, ts_hi=F.until,
    ).group_by(day, SECTION_EXPR)
    sdays: dict[str, dict[str, int]] = {}
    for d, s_, u in db.execute(sd_q).all():
        sdays.setdefault(d.isoformat(), {})[s_] = int(u)

    # ── кто не заходит N дней (по всей истории лога) ──
    last = dict(db.execute(
        select(UserActivity.user_id, func.max(UserActivity.ts))
        .where(UserActivity.user_id.in_(ids)).group_by(UserActivity.user_id)).all()) if ids else {}
    cutoff = now - timedelta(days=inactive_days)
    inactive = []
    for uid in ids:
        ls = last.get(uid)
        if ls is not None and ls >= cutoff:
            continue
        lr, lc = loc.get(uid, (None, None))
        inactive.append(InactiveUser(
            user_id=uid, name=people[uid][1], group=grp[uid], region=lr, city=lc,
            last_seen=ls.isoformat() if ls else None, days_ago=(now - ls).days if ls else None))
    inactive.sort(key=lambda x: (GROUP_ORDER.index(x.group),
                                 -(x.days_ago if x.days_ago is not None else 10 ** 6)))

    # ── действия ──
    per_day: dict[str, dict[str, int]] = {}
    per_user: dict[int, dict[str, int]] = {}
    idset = set(ids)
    for k, sql in ACTION_SQL.items():
        if not ids:
            break
        for uid, d in db.execute(text(sql), {"lo": F.since, "hi": F.until}).all():
            if uid not in idset or d is None:
                continue
            pd_ = per_day.setdefault(d.isoformat(), {})
            pd_[k] = pd_.get(k, 0) + 1
            pu = per_user.setdefault(uid, {})
            pu[k] = pu.get(k, 0) + 1
    actions_by_day = [ActionDay(day=d, **v) for d, v in sorted(per_day.items())]
    actions_total = ActionDay(day="total", **{k: sum(getattr(a, k) for a in actions_by_day) for k in ACTION_KEYS})
    top = sorted(per_user.items(), key=lambda kv: -sum(kv[1].values()))[:30]
    top_actors = [ActionUser(day="", user_id=u, name=people[u][1], group=grp[u], **v) for u, v in top]

    return InsightsOut(
        history_since=hist.isoformat() if hist else None,
        coverage=coverage,
        coverage_by_day=[GroupDay(day=d, counts=c) for d, c in sorted(by_day.items())],
        sections=sections,
        sections_by_day=[SectionDay(day=d, users=u) for d, u in sorted(sdays.items())],
        inactive=inactive,
        actions_total=actions_total,
        actions_by_day=actions_by_day,
        top_actors=top_actors,
    )


# ─── метаданные: список всех страниц для UI селектора ────────────────


class PageMeta(BaseModel):
    key: str
    label: str


@router.get("/pages", response_model=list[PageMeta])
def list_pages(
    _: User = Depends(require_admin),
) -> list[PageMeta]:
    """Возвращает список всех page_key + label из PAGE_RULES. Для UI селектора."""
    seen: set[str] = set()
    out: list[PageMeta] = []
    for _prefix, key, label in PAGE_RULES:
        if key in seen:
            continue
        seen.add(key)
        out.append(PageMeta(key=key, label=label))
    out.append(PageMeta(key=_OTHER[0], label=_OTHER[1]))
    return out
