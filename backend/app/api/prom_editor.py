"""Prom Editor: RM/CM заполняют статусы промоутеров за прошлую неделю.

Скоуп пользователя: пересечение user_channels × user_regions × user_cities.
Право: role=admin ИЛИ (role=manager AND can_edit_promoter_status=TRUE).

Окно редактирования: завершённые недели (week_end < today); текущая скрыта.
Источник недель: dim_dates. Будущие недели и старше 4-й — read-only/403.

Запись в fact_promoters — upsert по (shop_name, channel, week_key) с фиксацией
set_by_user_id / set_at. xlsx-импорт (set_by_user_id IS NULL) перетирается, но
обратное — нет (см. seed_facts.py).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel, Field
from sqlalchemy import and_, distinct, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.core.config import settings
from app.db.models import (
    DimDate,
    DimPromoter,
    CrmRequest,
    DimShop,
    FactCheckin,
    FactCompetitorPromoter,
    FactPromoter,
    FactPromoterStatus,
    PromoterAssignment,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/prom-editor", tags=["prom-editor"])

# Конкуренты для учёта их промоутеров в магазине. Фиксированный список.
COMPETITORS = ["SS", "Vivo", "Oppo", "Apple", "Huawei"]

# Mapping для замены имён магазинов при выгрузке.
# Формат: xlsx с колонками channel | dim_name | export_name.
# Если в маппинге есть строка — в выгрузке имя берётся из export_name.
# Иначе используется shop.name из dim_shops. БД не меняется.
SHOP_EXPORT_NAMES_PATH = Path(settings.shop_export_names_path)
_export_name_cache: dict[tuple[str, str], str] = {}
_export_name_mtime: float | None = None


def _load_export_name_map() -> dict[tuple[str, str], str]:
    """Возвращает {(channel, dim_name) -> export_name}. Кэшируется по mtime
    файла: если файл не менялся — переиспользуем; иначе перечитываем."""
    global _export_name_cache, _export_name_mtime
    try:
        mtime = SHOP_EXPORT_NAMES_PATH.stat().st_mtime
    except FileNotFoundError:
        _export_name_cache = {}
        _export_name_mtime = None
        return _export_name_cache
    if _export_name_mtime == mtime:
        return _export_name_cache
    try:
        wb = load_workbook(SHOP_EXPORT_NAMES_PATH, read_only=True, data_only=True)
        ws = wb.active
        rows = list(ws.iter_rows(values_only=True))
    except Exception:
        _export_name_cache = {}
        _export_name_mtime = mtime
        return _export_name_cache
    mapping: dict[tuple[str, str], str] = {}
    # Пропускаем заголовок, если первая строка — текст с "channel"
    start = 1 if rows and rows[0] and str(rows[0][0]).strip().lower() == "channel" else 0
    for r in rows[start:]:
        if not r or len(r) < 3:
            continue
        ch, dim_name, export_name = r[0], r[1], r[2]
        if not ch or not dim_name or not export_name:
            continue
        mapping[(str(ch).strip(), str(dim_name).strip())] = str(export_name).strip()
    _export_name_cache = mapping
    _export_name_mtime = mtime
    return mapping

EDIT_WINDOW_WEEKS = 4
# absent — «Не работал»: промоутер есть, но за неделю меньше AUTO_ACTIVE_DAYS дней
# с отметкой и нет заявки на больничный/отпуск (07.12.2026).
VALID_STATUSES = {"active", "vacancy", "sick_leave", "vacation", "closed", "unknown", "absent"}
# Каналы где работают промоутеры. Показываются всегда, даже если статусов по ним
# ещё не заполняли (иначе новый канал не появится на странице, пока кто-то не
# заполнит статус — а заполнить негде: замкнутый круг).
DEFAULT_PROMOTER_CHANNELS = ["MM", "TD", "SU", "EV", "DNS"]


# ──────────────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────────────


def _ensure_can_edit(user: User) -> None:
    if user.role == "admin":
        return
    if user.role == "manager" and user.can_edit_promoter_status:
        return
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        "У вас нет права заполнять статусы промоутеров",
    )


def _user_scope(user: User) -> tuple[list[str], list[str], list[str]]:
    return (
        [c.channel for c in user.channels],
        [r.region for r in user.regions],
        [c.city for c in user.cities],
    )


def _prom_channels(db: Session) -> list[str]:
    """Каналы для страницы статусов: где уже есть заполненные статусы ПЛЮС
    канонические промо-каналы. Объединение нужно новым каналам (напр. DNS):
    магазины заведены, а статусов ещё нет — без этого канал бы не показался."""
    found = db.execute(select(distinct(FactPromoter.channel))).scalars().all()
    return sorted(set(found) | set(DEFAULT_PROMOTER_CHANNELS))


def _editable_weeks(db: Session) -> list[DimDate]:
    """ВСЕ ЗАВЕРШЁННЫЕ недели (без ограничения по окну).
    Фронт фильтрует по году/месяцу.

    Текущая неделя намеренно не показывается и не редактируется: пока табель
    за неё заполнен частично, аналитика считала бы невнесённые магазины
    магазинами без промоутера.
    """
    today = datetime.now(timezone.utc).date()
    rows = db.execute(
        select(DimDate)
        .where(DimDate.week_end < today)
        .order_by(DimDate.week_start.desc())
    ).scalars().all()
    return list(rows)


def _default_week_key(weeks: list[DimDate]) -> int | None:
    """Последняя завершённая неделя (список уже без текущей)."""
    if not weeks:
        return None
    return weeks[0].week_key


def _week_label(wk: DimDate) -> str:
    return f"{wk.year}-W{wk.week_number:02d}"


def _shops_for_user(
    db: Session,
    user: User,
    channels: list[str],
) -> list[DimShop]:
    """Магазины, попадающие в скоуп пользователя.
    admin — всё (только по списку каналов с промоутерами).
    manager — пересечение user_channels × user_regions × user_cities.
    """
    sel_ch = channels
    q = select(DimShop).where(
        DimShop.channel.in_(sel_ch),
        DimShop.type == "Retail",
    )
    if user.role != "admin":
        user_ch, user_rg, user_city = _user_scope(user)
        if user_ch:
            q = q.where(DimShop.channel.in_(user_ch))
        else:
            # У manager-юзера нет channel-scope → пустой результат.
            return []
        if user_rg:
            q = q.where(DimShop.region.in_(user_rg))
        else:
            return []
        if user_city:
            q = q.where(DimShop.city.in_(user_city))
    q = q.order_by(DimShop.channel, DimShop.name)
    return list(db.execute(q).scalars().all())


def _closed_shop_keys(
    db: Session,
    channels: list[str],
    as_of_week: int,
) -> set[tuple[str, str]]:
    """(shop_name, channel) магазинов, чей АКТУАЛЬНЫЙ статус на неделю
    as_of_week = 'closed'. Берём последнюю запись fact_promoters с
    week_key <= as_of_week для каждой пары. Такие магазины скрываются со
    страницы заполнения (но данные/история в БД сохраняются)."""
    rows = db.execute(
        select(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.status,
        )
        .distinct(FactPromoter.shop_name, FactPromoter.channel)
        .where(
            FactPromoter.week_key <= as_of_week,
            FactPromoter.channel.in_(channels),
        )
        .order_by(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.week_key.desc(),
        )
    ).all()
    return {
        (r.shop_name, r.channel)
        for r in rows
        if (r.status or "") == "closed"
    }


def _user_can_touch_shop(user: User, shop: DimShop) -> bool:
    if user.role == "admin":
        return True
    user_ch, user_rg, user_city = _user_scope(user)
    if not user_ch or shop.channel not in user_ch:
        return False
    if not user_rg or (shop.region or "") not in user_rg:
        return False
    if user_city and (shop.city or "") not in user_city:
        return False
    return True


def _vacancy_streak(
    db: Session,
    shop_name: str,
    channel: str,
    until_week_key: int,
) -> int:
    """Считает последовательные предыдущие недели (включая until_week_key)
    где promoter_count=0 и status в {vacancy, sick_leave, vacation}.
    Идёт от until_week_key назад по dim_dates.week_start, останавливается на
    первой 'непустой' неделе."""
    # Берём последние ~12 недель назад от until для скорости.
    rows = db.execute(
        select(DimDate.week_key, FactPromoter.promoter_count, FactPromoter.status)
        .select_from(DimDate)
        .outerjoin(
            FactPromoter,
            and_(
                FactPromoter.week_key == DimDate.week_key,
                FactPromoter.shop_name == shop_name,
                FactPromoter.channel == channel,
            ),
        )
        .where(DimDate.week_key <= until_week_key)
        .order_by(DimDate.week_start.desc())
        .limit(12)
    ).all()
    streak = 0
    bad_statuses = {"vacancy", "sick_leave", "vacation"}
    for week_key, pc, st in rows:
        is_vacant = (pc or 0) == 0 and (st or "") in bad_statuses
        if is_vacant:
            streak += 1
        else:
            break
    return streak


# ──────────────────────────────────────────────────────────────────────────
# Schemas
# ──────────────────────────────────────────────────────────────────────────


class WeekOut(BaseModel):
    week_key: int
    label: str
    week_start: str
    week_end: str


class RecentWeeksOut(BaseModel):
    weeks: list[WeekOut]
    default_week_key: int | None


class PromoterStatusCell(BaseModel):
    """Статус конкретного промоутера магазина за неделю (per-promoter)."""
    promoter_id: int
    full_name: str
    status: str  # active/vacancy/sick_leave/vacation/closed/unknown (по умолч. unknown)
    comment: str | None = None
    set_by_email: str | None = None
    set_at: str | None = None
    # Поставлено автоматически из отметок/заявок — РМ перепроверяет.
    auto: bool = False


class ShopCellOut(BaseModel):
    shop_name: str
    channel: str
    region: str | None
    city: str | None
    type: str | None
    store_grade: str | None
    promoter_count: int
    status: str
    comment: str | None
    set_by_user_id: int | None
    set_by_email: str | None
    set_at: str | None
    is_imported: bool
    # Статус перенесён с прошлой недели автоматически (никто его не правил).
    carried: bool = False
    # Статус посчитан автоматически из отметок/заявок промоутеров магазина.
    auto: bool = False
    vacancy_streak_weeks: int
    # competitor → promoter_count (только те у кого count > 0)
    competitors: dict[str, int] = {}
    # Все цифры конкурентов перенесены автоматически (никто их не правил).
    competitors_carried: bool = False
    # Привязанные к магазину промоутеры с их недельным статусом (per-promoter)
    promoters: list[PromoterStatusCell] = []


class ShopsOut(BaseModel):
    week_key: int
    can_edit: bool
    shops: list[ShopCellOut]


class CellUpdateIn(BaseModel):
    shop_name: str = Field(min_length=1)
    channel: str = Field(min_length=1)
    week_key: int
    promoter_count: int = Field(ge=0, le=10)
    status: str
    comment: str | None = None


# ──────────────────────────────────────────────────────────────────────────
# Endpoints
# ──────────────────────────────────────────────────────────────────────────


def competitor_carry(
    missing: set[tuple[str, str]],
    prev_rows: list[tuple[str, str, int, str, int | None]],
) -> dict[tuple[str, str], list[tuple[str, int]]]:
    """Что перенести на новую неделю для магазинов без строк конкурентов.

    prev_rows — (shop, channel, week_key, competitor, count) прошлых недель.
    Берётся только САМАЯ свежая прошлая неделя магазина, включая явные нули:
    если там всё по 0 — переносить нечего (раньше 0 удалялся, и переносилась
    неделя ещё раньше — поставленный 0 «воскресал» единицей).
    """
    latest: dict[tuple[str, str], int] = {}
    for shop, ch, wk, _c, _n in prev_rows:
        key = (shop, ch)
        if key in missing and wk > latest.get(key, -1):
            latest[key] = wk
    carry: dict[tuple[str, str], list[tuple[str, int]]] = {}
    for shop, ch, wk, comp, n in prev_rows:
        key = (shop, ch)
        if latest.get(key) == wk and int(n or 0) > 0:
            carry.setdefault(key, []).append((comp, int(n)))
    return carry


# ── Автозаполнение из отметок и заявок (07.12.2026) ──────────────────────
# Промоутер с отметками в AUTO_ACTIVE_DAYS+ разных днях недели — «Активен».
# Меньше — смотрим его заявки (на согласовании или одобренные), пересекающие
# неделю: больничный → «Больничный», отпуск/БС → «Отпуск»; заявок нет —
# «Не работал». Статус магазина — из статусов его промоутеров. Ручную правку
# РМ (auto=False) не трогаем; авто-строки пересчитываются при каждом открытии
# недели, пока РМ их не поправил.
AUTO_ACTIVE_DAYS = 4
LEAVE_STATUS = {"sick_leave": "sick_leave", "vacation": "vacation", "unpaid_leave": "vacation"}
LEAVE_LABEL = {"sick_leave": "больничный", "vacation": "отпуск", "unpaid_leave": "БС"}


def decide_promoter_status(
    days: int, leaves: list[tuple[str, int, date, date | None]],
) -> tuple[str, str]:
    """(статус, комментарий) по числу дней с отметкой и заявкам недели.
    leaves — (kind, request_id, date_from, date_to|None) уже пересекающие неделю."""
    if days >= AUTO_ACTIVE_DAYS:
        return "active", f"авто: отметок {days} дн."
    if leaves:
        kind, rid, d1, d2 = sorted(leaves, key=lambda x: (x[0] != "sick_leave", x[2]))[0]
        per = f"{d1:%d.%m}–{d2:%d.%m}" if d2 else f"с {d1:%d.%m}"
        return LEAVE_STATUS[kind], f"авто: заявка №{rid} — {LEAVE_LABEL[kind]} {per}; отметок {days} дн."
    return "absent", f"авто: отметок {days} дн., заявок нет"


def shop_status_from(statuses: list[str]) -> tuple[str, int] | None:
    """Статус магазина и число работавших из статусов его промоутеров за неделю."""
    n = sum(1 for s in statuses if s == "active")
    if n:
        return "active", n
    for s in ("sick_leave", "vacation", "absent"):
        if s in statuses:
            return s, 0
    return None


def leave_overlaps(payload: dict, ws: date, we: date) -> tuple[date, date | None] | None:
    try:
        d1 = date.fromisoformat(str(payload["date_from"]))
    except (KeyError, ValueError):
        return None
    d2 = date.fromisoformat(str(payload["date_to"])) if payload.get("date_to") else None
    if d1 > we or (d2 is not None and d2 < ws):
        return None
    return d1, d2


def _auto_fill(db: Session, wk: DimDate, shops_list: list[DimShop],
               fact_by_key: dict[tuple[str, str], dict]) -> None:
    ws, we = wk.week_start, wk.week_end
    by_shop: dict[int, list[int]] = {}
    for shop_id, pid in db.execute(
        select(PromoterAssignment.shop_id, PromoterAssignment.promoter_id)
        .join(DimPromoter, DimPromoter.id == PromoterAssignment.promoter_id)
        .where(PromoterAssignment.shop_id.in_([s.id for s in shops_list]),
               PromoterAssignment.valid_to.is_(None), DimPromoter.is_active.is_(True))
    ).all():
        by_shop.setdefault(shop_id, []).append(pid)
    pids = [p for v in by_shop.values() for p in v]
    if not pids:
        return
    days = dict(db.execute(
        select(FactCheckin.promoter_id, func.count(distinct(FactCheckin.checkin_date)))
        .where(FactCheckin.promoter_id.in_(pids), FactCheckin.checkin_date >= ws,
               FactCheckin.checkin_date <= we, FactCheckin.review_status != "fraud")
        .group_by(FactCheckin.promoter_id)
    ).all())
    leaves: dict[int, list[tuple[str, int, date, date | None]]] = {}
    pid_set = set(pids)
    for rid, kind, pl in db.execute(
        select(CrmRequest.id, CrmRequest.kind, CrmRequest.payload).where(
            CrmRequest.kind.in_(tuple(LEAVE_STATUS)),
            CrmRequest.status.in_(("pending", "approved")))
    ).all():
        pid = (pl or {}).get("promoter_id")
        if pid is None or int(pid) not in pid_set:
            continue
        ov = leave_overlaps(pl, ws, we)
        if ov:
            leaves.setdefault(int(pid), []).append((kind, rid, ov[0], ov[1]))
    existing = {r.promoter_id: r for r in db.execute(
        select(FactPromoterStatus.promoter_id, FactPromoterStatus.status,
               FactPromoterStatus.comment, FactPromoterStatus.auto)
        .where(FactPromoterStatus.promoter_id.in_(pids), FactPromoterStatus.week_key == wk.week_key)
    ).all()}
    now = datetime.now(timezone.utc)
    final: dict[int, str] = {}
    changed = False
    for pid in pids:
        ex = existing.get(pid)
        if ex is not None and not ex.auto:
            final[pid] = ex.status
            continue
        st, note = decide_promoter_status(int(days.get(pid, 0)), leaves.get(pid, []))
        final[pid] = st
        if ex is not None and ex.status == st and ex.comment == note:
            continue
        stmt = pg_insert(FactPromoterStatus).values(
            promoter_id=pid, week_key=wk.week_key, status=st, comment=note,
            set_by_user_id=None, set_at=now, auto=True)
        db.execute(stmt.on_conflict_do_update(
            constraint="uq_fact_promoter_status_promoter_week",
            set_={"status": st, "comment": note, "set_by_user_id": None, "set_at": now, "auto": True},
            where=FactPromoterStatus.auto.is_(True)))
        changed = True
    for shop in shops_list:
        ps = by_shop.get(shop.id)
        if not ps:
            continue
        res = shop_status_from([final[p] for p in ps])
        if res is None:
            continue
        st, n = res
        key = (shop.name, shop.channel)
        f = fact_by_key.get(key)
        if f is not None and not (f.get("carried") or f.get("auto")):
            continue  # РМ поставил руками (или импорт) — не трогаем
        note = f"авто: работали {n} из {len(ps)}" if n else "авто: по статусам промоутеров"
        if f is not None and f.get("auto") and f["status"] == st and f["promoter_count"] == n:
            continue
        stmt = pg_insert(FactPromoter).values(
            week_key=wk.week_key, shop_name=shop.name, channel=shop.channel,
            promoter_count=n, status=st, comment=note, set_by_user_id=None,
            set_at=now, carried=False, auto=True)
        db.execute(stmt.on_conflict_do_update(
            constraint="uq_fact_promoters_shop_channel_week",
            set_={"promoter_count": n, "status": st, "comment": note, "set_by_user_id": None,
                  "set_at": now, "carried": False, "auto": True},
            where=(FactPromoter.carried.is_(True) | FactPromoter.auto.is_(True))))
        fact_by_key[key] = {"promoter_count": n, "status": st, "comment": note,
                            "set_by_user_id": None, "set_by_email": None,
                            "set_at": now.isoformat(), "carried": False, "auto": True}
        changed = True
    if changed:
        db.commit()


@router.get("/recent-weeks", response_model=RecentWeeksOut)
def recent_weeks(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RecentWeeksOut:
    _ensure_can_edit(user)
    weeks = _editable_weeks(db)
    return RecentWeeksOut(
        weeks=[
            WeekOut(
                week_key=w.week_key,
                label=_week_label(w),
                week_start=w.week_start.isoformat(),
                week_end=w.week_end.isoformat(),
            )
            for w in weeks
        ],
        default_week_key=_default_week_key(weeks),
    )


@router.get("/shops", response_model=ShopsOut)
def shops(
    week: int = Query(..., description="week_key (YYYYWW)"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ShopsOut:
    _ensure_can_edit(user)
    editable = _editable_weeks(db)
    editable_keys = {w.week_key for w in editable}
    if week not in editable_keys:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Неделя {week} вне окна редактирования (последние {EDIT_WINDOW_WEEKS} недель)",
        )

    channels = _prom_channels(db)
    shops_list = _shops_for_user(db, user, channels)
    # Скрываем магазины со статусом 'closed' (актуальным на эту неделю)
    closed_keys = _closed_shop_keys(db, channels, week)
    if closed_keys:
        shops_list = [s for s in shops_list if (s.name, s.channel) not in closed_keys]
    if not shops_list:
        return ShopsOut(week_key=week, can_edit=True, shops=[])

    # Текущие записи fact_promoters для выбранной недели
    keys = [(s.name, s.channel) for s in shops_list]
    fact_rows = db.execute(
        select(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.promoter_count,
            FactPromoter.status,
            FactPromoter.comment,
            FactPromoter.set_by_user_id,
            FactPromoter.set_at,
            FactPromoter.carried,
            FactPromoter.auto,
            User.email.label("set_by_email"),
        )
        .outerjoin(User, User.id == FactPromoter.set_by_user_id)
        .where(
            FactPromoter.week_key == week,
            FactPromoter.channel.in_(channels),
        )
    ).all()
    fact_by_key: dict[tuple[str, str], dict] = {
        (r.shop_name, r.channel): {
            "promoter_count": int(r.promoter_count or 0),
            "status": r.status or "unknown",
            "comment": r.comment,
            "set_by_user_id": r.set_by_user_id,
            "set_by_email": r.set_by_email,
            "set_at": r.set_at.isoformat() if r.set_at else None,
            "carried": bool(r.carried),
            "auto": bool(r.auto),
        }
        for r in fact_rows
    }
    # Статусы из отметок и заявок — до переноса с прошлой недели (тот — для
    # магазинов без промоутеров в реестре).
    wk_row = next(w for w in editable if w.week_key == week)
    _auto_fill(db, wk_row, shops_list, fact_by_key)

    # Конкуренты-промоутеры за эту неделю: (shop, channel) → {competitor: count}
    comp_rows = db.execute(
        select(
            FactCompetitorPromoter.shop_name,
            FactCompetitorPromoter.channel,
            FactCompetitorPromoter.competitor,
            FactCompetitorPromoter.promoter_count,
            FactCompetitorPromoter.carried,
        ).where(
            FactCompetitorPromoter.week_key == week,
            FactCompetitorPromoter.channel.in_(channels),
        )
    ).all()
    comp_by_key: dict[tuple[str, str], dict[str, int]] = {}
    # Магазины, где за неделю есть хоть одна строка (в т.ч. явный 0) — их не переносим,
    # иначе поставленный РМ-ом 0 «воскресал» из прошлых недель.
    comp_seen: set[tuple[str, str]] = set()
    # Магазины, где хоть одна строка конкурентов поставлена человеком.
    comp_manual: set[tuple[str, str]] = set()
    for r in comp_rows:
        comp_seen.add((r.shop_name, r.channel))
        if not r.carried:
            comp_manual.add((r.shop_name, r.channel))
        cnt = int(r.promoter_count or 0)
        if cnt <= 0:
            continue
        comp_by_key.setdefault((r.shop_name, r.channel), {})[r.competitor] = cnt

    # Для магазинов без записи за выбранную неделю — берём последнюю прошлую
    # запись и автоматически материализуем её как запись за эту неделю
    # (set_by = текущий пользователь). РМ-у не нужно ничего подтверждать;
    # если значение остаётся верным, оно просто переносится.
    missing_keys = [
        (s.name, s.channel)
        for s in shops_list
        if (s.name, s.channel) not in fact_by_key
    ]
    if missing_keys:
        latest_rows = db.execute(
            select(
                FactPromoter.shop_name,
                FactPromoter.channel,
                FactPromoter.promoter_count,
                FactPromoter.status,
                FactPromoter.comment,
            )
            .distinct(FactPromoter.shop_name, FactPromoter.channel)
            .where(
                FactPromoter.week_key < week,
                FactPromoter.channel.in_(channels),
            )
            .order_by(
                FactPromoter.shop_name,
                FactPromoter.channel,
                FactPromoter.week_key.desc(),
            )
        ).all()
        missing_set = set(missing_keys)
        now = datetime.now(timezone.utc)
        inserted_any = False
        for r in latest_rows:
            key = (r.shop_name, r.channel)
            if key not in missing_set:
                continue
            st_val = r.status or "unknown"
            pc_val = int(r.promoter_count or 0)
            # Нормализация: status=active → count>=1, иначе 0
            if st_val == "active" and pc_val <= 0:
                pc_val = 1
            elif st_val != "active":
                pc_val = 0
            stmt = pg_insert(FactPromoter).values(
                week_key=week,
                shop_name=r.shop_name,
                channel=r.channel,
                promoter_count=pc_val,
                status=st_val,
                comment=r.comment,
                set_by_user_id=user.id,
                set_at=now,
                carried=True,
            )
            stmt = stmt.on_conflict_do_nothing(
                constraint="uq_fact_promoters_shop_channel_week",
            )
            db.execute(stmt)
            inserted_any = True
            fact_by_key[key] = {
                "promoter_count": pc_val,
                "status": st_val,
                "comment": r.comment,
                "set_by_user_id": user.id,
                "set_by_email": user.email,
                "set_at": now.isoformat(),
                "carried": True,
            }
        if inserted_any:
            db.commit()

    # Аналогичный перенос для промоутеров конкурентов: для магазинов без
    # записей конкурентов на эту неделю берём строки из последней прошлой
    # недели где конкуренты были, и материализуем их на текущую неделю.
    comp_missing = {
        (s.name, s.channel)
        for s in shops_list
        if (s.name, s.channel) not in comp_seen
    }
    if comp_missing:
        prev_comp = db.execute(
            select(
                FactCompetitorPromoter.shop_name,
                FactCompetitorPromoter.channel,
                FactCompetitorPromoter.week_key,
                FactCompetitorPromoter.competitor,
                FactCompetitorPromoter.promoter_count,
            )
            .where(
                FactCompetitorPromoter.week_key < week,
                FactCompetitorPromoter.channel.in_(channels),
            )
            .order_by(
                FactCompetitorPromoter.shop_name,
                FactCompetitorPromoter.channel,
                FactCompetitorPromoter.week_key.desc(),
            )
        ).all()
        carry = competitor_carry(
            comp_missing,
            [(r.shop_name, r.channel, r.week_key, r.competitor, r.promoter_count) for r in prev_comp],
        )
        now_c = datetime.now(timezone.utc)
        inserted_comp = False
        for (shop_name, channel), comps in carry.items():
            for competitor, cnt in comps:
                if cnt <= 0:
                    continue
                stmt = pg_insert(FactCompetitorPromoter).values(
                    week_key=week,
                    shop_name=shop_name,
                    channel=channel,
                    competitor=competitor,
                    promoter_count=cnt,
                    set_by_user_id=user.id,
                    set_at=now_c,
                    carried=True,
                ).on_conflict_do_nothing(
                    constraint="uq_competitor_promoters_shop_channel_week_comp",
                )
                db.execute(stmt)
                inserted_comp = True
                comp_by_key.setdefault((shop_name, channel), {})[competitor] = cnt
        if inserted_comp:
            db.commit()

    # Per-promoter: привязанные к магазинам промоутеры + их недельный статус.
    shop_ids = [s.id for s in shops_list]
    promoters_by_shop: dict[int, list[PromoterStatusCell]] = {}
    if shop_ids:
        assign_rows = db.execute(
            select(
                PromoterAssignment.shop_id,
                DimPromoter.id,
                DimPromoter.full_name,
            )
            .join(DimPromoter, DimPromoter.id == PromoterAssignment.promoter_id)
            .where(
                PromoterAssignment.shop_id.in_(shop_ids),
                PromoterAssignment.valid_to.is_(None),
                DimPromoter.is_active.is_(True),
            )
            .order_by(DimPromoter.full_name)
        ).all()
        pids = [r[1] for r in assign_rows]
        pstatus_by_pid: dict[int, dict] = {}
        if pids:
            st_rows = db.execute(
                select(
                    FactPromoterStatus.promoter_id,
                    FactPromoterStatus.status,
                    FactPromoterStatus.comment,
                    FactPromoterStatus.set_at,
                    FactPromoterStatus.auto,
                    User.email.label("set_by_email"),
                )
                .outerjoin(User, User.id == FactPromoterStatus.set_by_user_id)
                .where(
                    FactPromoterStatus.promoter_id.in_(pids),
                    FactPromoterStatus.week_key == week,
                )
            ).all()
            pstatus_by_pid = {
                r.promoter_id: {
                    "status": r.status,
                    "comment": r.comment,
                    "set_at": r.set_at.isoformat() if r.set_at else None,
                    "set_by_email": r.set_by_email,
                    "auto": bool(r.auto),
                }
                for r in st_rows
            }
        for shop_id, pid, full_name in assign_rows:
            ps = pstatus_by_pid.get(pid)
            promoters_by_shop.setdefault(shop_id, []).append(
                PromoterStatusCell(
                    promoter_id=pid,
                    full_name=full_name,
                    status=ps["status"] if ps else "unknown",
                    comment=ps["comment"] if ps else None,
                    set_by_email=ps["set_by_email"] if ps else None,
                    set_at=ps["set_at"] if ps else None,
                    auto=bool(ps and ps["auto"]),
                )
            )

    out_rows: list[ShopCellOut] = []
    for shop in shops_list:
        f = fact_by_key.get((shop.name, shop.channel))
        if f is not None:
            pc = f["promoter_count"]
            st = f["status"]
            comment = f["comment"]
            set_by_user_id = f["set_by_user_id"]
            set_by_email = f["set_by_email"]
            set_at = f["set_at"]
        else:
            pc, st = 0, "unknown"
            comment = None
            set_by_user_id = None
            set_by_email = None
            set_at = None
        streak = _vacancy_streak(db, shop.name, shop.channel, week)
        out_rows.append(
            ShopCellOut(
                shop_name=shop.name,
                channel=shop.channel,
                region=shop.region,
                city=shop.city,
                type=shop.type,
                store_grade=shop.store_grade,
                promoter_count=pc,
                status=st,
                comment=comment,
                set_by_user_id=set_by_user_id,
                set_by_email=set_by_email,
                set_at=set_at,
                is_imported=set_by_user_id is None and f is not None and not f.get("auto"),
                carried=bool(f and f.get("carried")),
                auto=bool(f and f.get("auto")),
                vacancy_streak_weeks=streak,
                competitors=comp_by_key.get((shop.name, shop.channel), {}),
                competitors_carried=(
                    (shop.name, shop.channel) in comp_seen
                    and (shop.name, shop.channel) not in comp_manual
                ),
                promoters=promoters_by_shop.get(shop.id, []),
            )
        )
    return ShopsOut(week_key=week, can_edit=True, shops=out_rows)


class _DeprecatedConfirmInheritedIn(BaseModel):
    week_key: int


class _DeprecatedConfirmInheritedOut(BaseModel):
    confirmed: int
    skipped_no_history: int


# DEPRECATED: оставлен для обратной совместимости. Перенос значений теперь
# происходит автоматически в GET /shops при первом обращении к новой неделе.
@router.post("/confirm-inherited", response_model=_DeprecatedConfirmInheritedOut)
def confirm_inherited(
    payload: _DeprecatedConfirmInheritedIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> _DeprecatedConfirmInheritedOut:
    """Материализует перенесённые с прошлой недели значения как явные записи
    за выбранную неделю (с set_by_user_id = текущий пользователь).

    Магазины, у которых уже есть запись за эту неделю, не трогаются.
    Магазины без истории (нет ни одной прошлой записи) пропускаются.
    """
    _ensure_can_edit(user)
    editable = _editable_weeks(db)
    editable_keys = {w.week_key for w in editable}
    if payload.week_key not in editable_keys:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Неделя {payload.week_key} вне окна редактирования",
        )

    channels = _prom_channels(db)
    shops_list = _shops_for_user(db, user, channels)
    if not shops_list:
        return ConfirmInheritedOut(confirmed=0, skipped_no_history=0)

    # Магазины с уже существующей записью за выбранную неделю
    existing = set(
        db.execute(
            select(FactPromoter.shop_name, FactPromoter.channel).where(
                FactPromoter.week_key == payload.week_key,
                FactPromoter.channel.in_(channels),
            )
        ).all()
    )

    missing_keys = [
        (s.name, s.channel)
        for s in shops_list
        if (s.name, s.channel) not in existing
    ]
    if not missing_keys:
        return ConfirmInheritedOut(confirmed=0, skipped_no_history=0)

    latest_rows = db.execute(
        select(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.promoter_count,
            FactPromoter.status,
            FactPromoter.comment,
        )
        .distinct(FactPromoter.shop_name, FactPromoter.channel)
        .where(
            FactPromoter.week_key < payload.week_key,
            FactPromoter.channel.in_(channels),
        )
        .order_by(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.week_key.desc(),
        )
    ).all()
    latest_by_key: dict[tuple[str, str], dict] = {
        (r.shop_name, r.channel): {
            "promoter_count": int(r.promoter_count or 0),
            "status": r.status or "unknown",
            "comment": r.comment,
        }
        for r in latest_rows
    }

    now = datetime.now(timezone.utc)
    confirmed = 0
    skipped = 0
    for shop_name, channel in missing_keys:
        latest = latest_by_key.get((shop_name, channel))
        if latest is None:
            skipped += 1
            continue
        # Нормализация status/promoter_count: status=active → count>=1, иначе 0
        st = latest["status"]
        pc = latest["promoter_count"]
        if st == "active" and pc <= 0:
            pc = 1
        elif st != "active":
            pc = 0
        stmt = pg_insert(FactPromoter).values(
            week_key=payload.week_key,
            shop_name=shop_name,
            channel=channel,
            promoter_count=pc,
            status=st,
            comment=latest["comment"],
            set_by_user_id=user.id,
            set_at=now,
        )
        stmt = stmt.on_conflict_do_nothing(
            constraint="uq_fact_promoters_shop_channel_week",
        )
        db.execute(stmt)
        confirmed += 1
    db.commit()
    return _DeprecatedConfirmInheritedOut(confirmed=confirmed, skipped_no_history=skipped)


@router.put("/cell")
def update_cell(
    payload: CellUpdateIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    _ensure_can_edit(user)
    if payload.status not in VALID_STATUSES:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"unknown status: {payload.status}",
        )
    editable = _editable_weeks(db)
    editable_keys = {w.week_key for w in editable}
    if payload.week_key not in editable_keys:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Неделя {payload.week_key} вне окна редактирования",
        )

    # Магазин должен существовать и попадать в скоуп
    shop = db.execute(
        select(DimShop).where(
            DimShop.name == payload.shop_name,
            DimShop.channel == payload.channel,
        )
    ).scalar_one_or_none()
    if shop is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            f"Магазин {payload.shop_name} (канал {payload.channel}) не найден",
        )
    if not _user_can_touch_shop(user, shop):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Магазин вне вашего скоупа",
        )

    # Консистентность: status=active → promoter_count > 0, иначе → 0
    promoter_count = payload.promoter_count
    if payload.status == "active" and promoter_count == 0:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "При статусе 'active' количество промоутеров должно быть > 0",
        )
    if payload.status != "active":
        promoter_count = 0

    now = datetime.now(timezone.utc)
    stmt = pg_insert(FactPromoter).values(
        week_key=payload.week_key,
        shop_name=payload.shop_name,
        channel=payload.channel,
        promoter_count=promoter_count,
        status=payload.status,
        comment=payload.comment,
        set_by_user_id=user.id,
        set_at=now,
    )
    stmt = stmt.on_conflict_do_update(
        constraint="uq_fact_promoters_shop_channel_week",
        set_={
            "promoter_count": stmt.excluded.promoter_count,
            "status": stmt.excluded.status,
            "comment": stmt.excluded.comment,
            "set_by_user_id": stmt.excluded.set_by_user_id,
            "set_at": stmt.excluded.set_at,
            "carried": False,
            "auto": False,
        },
    )
    db.execute(stmt)
    db.commit()
    return {
        "status": "ok",
        "set_at": now.isoformat(),
        "set_by_email": user.email,
    }


# ── Per-promoter недельный статус ───────────────────────────────────────


class PromoterCellUpdateIn(BaseModel):
    promoter_id: int
    week_key: int
    status: str
    comment: str | None = None


@router.put("/promoter-cell")
def update_promoter_cell(
    payload: PromoterCellUpdateIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Статус конкретного промоутера за неделю (per-promoter). Скоуп — по его
    текущему магазину. Питает worked_week бонуса."""
    _ensure_can_edit(user)
    if payload.status not in VALID_STATUSES:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"unknown status: {payload.status}",
        )
    editable = _editable_weeks(db)
    if payload.week_key not in {w.week_key for w in editable}:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Неделя {payload.week_key} вне окна редактирования",
        )
    p = db.get(DimPromoter, payload.promoter_id)
    if p is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")

    # Скоуп: текущий магазин промоутера должен быть в зоне пользователя.
    cur = db.execute(
        select(PromoterAssignment).where(
            PromoterAssignment.promoter_id == p.id,
            PromoterAssignment.valid_to.is_(None),
        )
    ).scalars().first()
    if cur is None or cur.shop_id is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "У промоутера нет назначенного магазина",
        )
    shop = db.get(DimShop, cur.shop_id)
    if shop is None or not _user_can_touch_shop(user, shop):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")

    now = datetime.now(timezone.utc)
    stmt = pg_insert(FactPromoterStatus).values(
        promoter_id=payload.promoter_id,
        week_key=payload.week_key,
        status=payload.status,
        comment=payload.comment,
        set_by_user_id=user.id,
        set_at=now,
    )
    stmt = stmt.on_conflict_do_update(
        constraint="uq_fact_promoter_status_promoter_week",
        set_={
            "status": stmt.excluded.status,
            "comment": stmt.excluded.comment,
            "set_by_user_id": stmt.excluded.set_by_user_id,
            "set_at": stmt.excluded.set_at,
            "auto": False,
        },
    )
    db.execute(stmt)
    db.commit()
    return {"status": "ok", "set_at": now.isoformat(), "set_by_email": user.email}


# ── Закрытые магазины: список + ручной возврат ──────────────────────────


class ClosedShopOut(BaseModel):
    shop_name: str
    channel: str
    region: str | None
    city: str | None
    closed_week_key: int
    set_by_email: str | None
    set_at: str | None


class ClosedShopsOut(BaseModel):
    week_key: int
    shops: list[ClosedShopOut]


@router.get("/closed", response_model=ClosedShopsOut)
def closed_shops(
    week: int = Query(..., description="week_key (YYYYWW)"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ClosedShopsOut:
    """Магазины в скоупе пользователя, чей актуальный статус на неделю = 'closed'
    (скрыты со страницы заполнения). Для ручного возврата через /reopen."""
    _ensure_can_edit(user)
    channels = _prom_channels(db)
    scoped = {(s.name, s.channel): s for s in _shops_for_user(db, user, channels)}
    closed_keys = _closed_shop_keys(db, channels, week) & set(scoped.keys())
    if not closed_keys:
        return ClosedShopsOut(week_key=week, shops=[])

    # Деталь последней записи (она же 'closed') per shop: когда и кто закрыл.
    detail_rows = db.execute(
        select(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.week_key,
            FactPromoter.set_at,
            User.email.label("set_by_email"),
        )
        .distinct(FactPromoter.shop_name, FactPromoter.channel)
        .outerjoin(User, User.id == FactPromoter.set_by_user_id)
        .where(
            FactPromoter.week_key <= week,
            FactPromoter.channel.in_(channels),
        )
        .order_by(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.week_key.desc(),
        )
    ).all()
    detail = {
        (r.shop_name, r.channel): r
        for r in detail_rows
        if (r.shop_name, r.channel) in closed_keys
    }

    out: list[ClosedShopOut] = []
    for key in closed_keys:
        shop = scoped[key]
        d = detail.get(key)
        out.append(
            ClosedShopOut(
                shop_name=shop.name,
                channel=shop.channel,
                region=shop.region,
                city=shop.city,
                closed_week_key=int(d.week_key) if d else week,
                set_by_email=d.set_by_email if d else None,
                set_at=d.set_at.isoformat() if d and d.set_at else None,
            )
        )
    out.sort(key=lambda s: (s.channel, s.shop_name))
    return ClosedShopsOut(week_key=week, shops=out)


class ReopenIn(BaseModel):
    shop_name: str = Field(min_length=1)
    channel: str = Field(min_length=1)


@router.post("/reopen")
def reopen_shop(
    payload: ReopenIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Ручной возврат закрытого магазина: все записи fact_promoters со статусом
    'closed' → 'unknown' (count 0). Магазин снова появляется на странице."""
    _ensure_can_edit(user)
    shop = db.execute(
        select(DimShop).where(
            DimShop.name == payload.shop_name,
            DimShop.channel == payload.channel,
        )
    ).scalar_one_or_none()
    if shop is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            f"Магазин {payload.shop_name} (канал {payload.channel}) не найден",
        )
    if not _user_can_touch_shop(user, shop):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Магазин вне вашего скоупа")

    now = datetime.now(timezone.utc)
    n = db.execute(
        update(FactPromoter)
        .where(
            FactPromoter.shop_name == payload.shop_name,
            FactPromoter.channel == payload.channel,
            FactPromoter.status == "closed",
        )
        .values(
            status="unknown",
            promoter_count=0,
            set_by_user_id=user.id,
            set_at=now,
        )
    ).rowcount
    db.commit()
    return {"status": "ok", "reopened_weeks": n}


# ── Конкуренты-промоутеры ───────────────────────────────────────────────


@router.get("/competitors", response_model=list[str])
def competitors() -> list[str]:
    """Фиксированный список конкурентов для дропдауна."""
    return COMPETITORS


class CompetitorUpdateIn(BaseModel):
    shop_name: str = Field(min_length=1)
    channel: str = Field(min_length=1)
    week_key: int
    competitor: str
    promoter_count: int = Field(ge=0, le=20)


@router.put("/competitor")
def update_competitor(
    payload: CompetitorUpdateIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Upsert количества промоутеров конкурента в магазине за неделю.
    promoter_count=0 → запись удаляется."""
    _ensure_can_edit(user)
    if payload.competitor not in COMPETITORS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"unknown competitor: {payload.competitor}",
        )
    editable = _editable_weeks(db)
    editable_keys = {w.week_key for w in editable}
    if payload.week_key not in editable_keys:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Неделя {payload.week_key} вне окна редактирования",
        )

    shop = db.execute(
        select(DimShop).where(
            DimShop.name == payload.shop_name,
            DimShop.channel == payload.channel,
        )
    ).scalar_one_or_none()
    if shop is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            f"Магазин {payload.shop_name} (канал {payload.channel}) не найден",
        )
    if not _user_can_touch_shop(user, shop):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Магазин вне вашего скоупа")

    now = datetime.now(timezone.utc)
    # 0 храним явной строкой (не удаляем): иначе при следующем открытии
    # редактора перенос из прошлой недели возвращал старое значение.
    stmt = pg_insert(FactCompetitorPromoter).values(
        week_key=payload.week_key,
        shop_name=payload.shop_name,
        channel=payload.channel,
        competitor=payload.competitor,
        promoter_count=payload.promoter_count,
        set_by_user_id=user.id,
        set_at=now,
    )
    stmt = stmt.on_conflict_do_update(
        constraint="uq_competitor_promoters_shop_channel_week_comp",
        set_={
            "promoter_count": stmt.excluded.promoter_count,
            "set_by_user_id": stmt.excluded.set_by_user_id,
            "set_at": stmt.excluded.set_at,
            "carried": False,
        },
    )
    db.execute(stmt)
    db.commit()
    return {"status": "ok", "deleted": payload.promoter_count <= 0, "set_at": now.isoformat()}


@router.get("/export")
def export_xlsx(
    weeks: str | None = Query(
        None,
        description="csv week_keys; пусто = все 4 недели текущего окна",
    ),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    _ensure_can_edit(user)
    editable = _editable_weeks(db)
    editable_keys = {w.week_key for w in editable}
    if weeks:
        requested = [int(s) for s in weeks.split(",") if s.strip().isdigit()]
        sel_weeks = [w for w in editable if w.week_key in set(requested) & editable_keys]
    else:
        sel_weeks = editable
    if not sel_weeks:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Нет валидных недель")

    channels = _prom_channels(db)
    shops_list = _shops_for_user(db, user, channels)
    if not shops_list:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет магазинов в вашем скоупе")

    # Новый формат — одна неделя, одна строка на магазин. Берём ПЕРВУЮ из
    # запрошенных недель (фронт шлёт одну выбранную).
    target_week = sorted(w.week_key for w in sel_weeks)[0]
    target_meta = next(w for w in sel_weeks if w.week_key == target_week)

    # Скрываем магазины со статусом 'closed' (как и на странице заполнения)
    closed_keys = _closed_shop_keys(db, channels, target_week)
    if closed_keys:
        shops_list = [s for s in shops_list if (s.name, s.channel) not in closed_keys]

    shop_keys = {(s.name, s.channel) for s in shops_list}

    fact_rows = db.execute(
        select(
            FactPromoter.shop_name,
            FactPromoter.channel,
            FactPromoter.promoter_count,
            FactPromoter.status,
            FactPromoter.comment,
        ).where(
            FactPromoter.week_key == target_week,
            FactPromoter.channel.in_(channels),
        )
    ).all()
    fact_idx: dict[tuple[str, str], dict] = {
        (r.shop_name, r.channel): {
            "promoter_count": int(r.promoter_count or 0),
            "status": r.status or "unknown",
            "comment": r.comment,
        }
        for r in fact_rows
        if (r.shop_name, r.channel) in shop_keys
    }

    # Конкуренты-промоутеры за неделю: (shop, channel) → {competitor: count}
    comp_rows = db.execute(
        select(
            FactCompetitorPromoter.shop_name,
            FactCompetitorPromoter.channel,
            FactCompetitorPromoter.competitor,
            FactCompetitorPromoter.promoter_count,
        ).where(
            FactCompetitorPromoter.week_key == target_week,
            FactCompetitorPromoter.channel.in_(channels),
        )
    ).all()
    comp_idx: dict[tuple[str, str], dict[str, int]] = {}
    for r in comp_rows:
        cnt = int(r.promoter_count or 0)
        if cnt <= 0 or (r.shop_name, r.channel) not in shop_keys:
            continue
        comp_idx.setdefault((r.shop_name, r.channel), {})[r.competitor] = cnt

    # Подписи статусов — как в UI (prom-editor STATUS_OPTIONS)
    status_label = {
        "active": "Активен",
        "vacancy": "Вакансия",
        "sick_leave": "Больничный",
        "vacation": "Отпуск",
        "closed": "Закрыт",
        "absent": "Не работал",
        "unknown": "",
    }

    wb = Workbook()
    ws = wb.active
    ws.title = "Promoters"
    # Колонки конкурентов — по одной на бренд (SS / Vivo / Oppo / Apple / Huawei)
    headers = (
        ["Канал", "Shop", "Prom_HN", "Promoter status", "GSM Comments"]
        + list(COMPETITORS)
    )
    ws.append(headers)
    header_font = Font(bold=True, color="FFFFFF")
    header_fill = PatternFill("solid", fgColor="20242C")
    for col in range(1, len(headers) + 1):
        c = ws.cell(row=1, column=col)
        c.font = header_font
        c.fill = header_fill
        c.alignment = Alignment(horizontal="left", vertical="center")

    # Сортировка: фиксированный порядок каналов (EV → MM → TD → SU),
    # внутри канала — по алфавиту имени магазина (как в эталонном файле РМ).
    # Сортируем по EXPORT-имени, не по dim_name, иначе SU поедет «22B02, 22B05…»
    # отсортированный по коду, а не по человекочитаемому названию.
    channel_export_order = {"EV": 0, "MM": 1, "TD": 2, "SU": 3}
    export_name_map = _load_export_name_map()

    def _export_name(s) -> str:
        return export_name_map.get((s.channel, s.name), s.name or "")

    def _export_sort_key(s):
        return (
            channel_export_order.get(s.channel, 99),
            _export_name(s).strip().lower(),
        )

    for shop in sorted(shops_list, key=_export_sort_key):
        f = fact_idx.get((shop.name, shop.channel))
        if f is None:
            pc, st, comment = 0, "unknown", None
        else:
            pc = f["promoter_count"]
            st = f["status"]
            comment = f["comment"]
        # Prom_HN — только число (headcount). При 0 / нет промоутера — пусто.
        prom_hn: int | str = pc if pc and pc > 0 else ""
        comps = comp_idx.get((shop.name, shop.channel), {})
        comp_cells = [comps.get(c, "") or "" for c in COMPETITORS]
        ws.append([
            shop.channel,
            _export_name(shop),
            prom_hn,
            status_label.get(st, st or ""),
            comment or "",
            *comp_cells,
        ])

    widths = [10, 48, 10, 18, 36] + [8] * len(COMPETITORS)
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = w
    ws.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    filename = f"promoters_{target_week}.xlsx"
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
