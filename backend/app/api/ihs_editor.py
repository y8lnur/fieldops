"""IHS Editor: ручной ввод доли Nova (share_pct) на магазин × неделя.

Главный кейс: SU/EV — их партнёры IHS не выгружают, поэтому
fact_ihs для этих каналов наполняется ТОЛЬКО через UI.
Для MM/TD таблица позволяет переопределять импортированные значения
от партнёра — manual-правка переживает ETL apply (DELETE отсекается
условием set_by_user_id IS NULL).

Окно редактирования: последние 4 недели (week_start <= today),
по аналогии с prom-editor.

Permission: admin ИЛИ (manager AND can_edit_promoter_status=TRUE)
— переиспользуем существующий флаг (RM/CM, которые отвечают за
качество данных в магазинах своего региона).
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, distinct, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.db.models import DimDate, DimShop, FactIHS, FactPromoter, User
from app.db.session import get_db

router = APIRouter(prefix="/api/ihs-editor", tags=["ihs-editor"])

EDIT_WINDOW_WEEKS = 4
# Каналы куда вообще не приходит IHS из ETL → ручной ввод обязателен.
MANUAL_ONLY_CHANNELS = ["SU", "EV"]
# Все каналы которые могут иметь IHS (MM/TD — импорт + override; SU/EV — manual).
ALL_IHS_CHANNELS = ["MM", "TD", "SU", "EV"]


# ──────────────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────────────


def _ensure_can_edit(user: User) -> None:
    if user.role == "admin":
        return
    if user.role == "manager" and user.can_edit_ihs:
        return
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        "У вас нет права заполнять IHS вручную",
    )


def _user_scope(user: User) -> tuple[list[str], list[str], list[str]]:
    return (
        [c.channel for c in user.channels],
        [r.region for r in user.regions],
        [c.city for c in user.cities],
    )


def _editable_weeks(db: Session) -> list[DimDate]:
    """Все недели до сегодня (без ограничения по окну). Фронт фильтрует."""
    today = datetime.now(timezone.utc).date()
    rows = db.execute(
        select(DimDate)
        .where(DimDate.week_start <= today)
        .order_by(DimDate.week_start.desc())
    ).scalars().all()
    return list(rows)


def _default_week_key(weeks: list[DimDate]) -> int | None:
    if not weeks:
        return None
    if len(weeks) >= 2:
        return weeks[1].week_key  # прошлая
    return weeks[0].week_key


def _shops_for_user(
    db: Session,
    user: User,
    channels: list[str],
) -> list[DimShop]:
    q = select(DimShop).where(
        DimShop.channel.in_(channels),
        DimShop.type == "Retail",  # IHS актуален только для офлайн-точек
    )
    if user.role != "admin":
        user_ch, user_rg, user_city = _user_scope(user)
        if not user_ch:
            return []
        q = q.where(DimShop.channel.in_(user_ch))
        if not user_rg:
            return []
        q = q.where(DimShop.region.in_(user_rg))
        if user_city:
            q = q.where(DimShop.city.in_(user_city))
    q = q.order_by(DimShop.channel, DimShop.name)
    return list(db.execute(q).scalars().all())


def _is_week_editable(db: Session, week_key: int) -> bool:
    weeks = _editable_weeks(db)
    return any(w.week_key == week_key for w in weeks)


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


class IHSShopCell(BaseModel):
    shop_name: str
    channel: str
    region: str | None
    city: str | None
    share_pct: float | None
    comment: str | None
    set_by_user_id: int | None
    set_by_email: str | None
    set_at: str | None
    is_imported: bool  # row exists, set_by_user_id IS NULL
    is_manual: bool    # row exists, set_by_user_id IS NOT NULL
    has_promoter: bool  # в магазине есть промоутер за эту неделю (fact_promoters)


class ShopsOut(BaseModel):
    week_key: int
    can_edit: bool
    shops: list[IHSShopCell]


class CellPayload(BaseModel):
    shop_name: str = Field(min_length=1)
    channel: str
    week_key: int
    share_pct: float | None = Field(default=None, ge=0, le=1)
    comment: str | None = None


class CellDeletePayload(BaseModel):
    shop_name: str
    channel: str
    week_key: int


# ──────────────────────────────────────────────────────────────────────────
# Endpoints
# ──────────────────────────────────────────────────────────────────────────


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
                label=f"{w.year}-W{w.week_number:02d}",
                week_start=w.week_start.isoformat(),
                week_end=w.week_end.isoformat(),
            )
            for w in weeks
        ],
        default_week_key=_default_week_key(weeks),
    )


@router.get("/shops", response_model=ShopsOut)
def shops(
    week: int = Query(..., description="week_key YYYYWW"),
    channels: str | None = Query(
        None,
        description=f"CSV каналов (default: {','.join(MANUAL_ONLY_CHANNELS)})",
    ),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ShopsOut:
    _ensure_can_edit(user)

    can_edit = _is_week_editable(db, week)
    if not _editable_weeks(db) or week not in {w.week_key for w in _editable_weeks(db)}:
        # неделя вне окна (старше 4 / будущая) — read-only
        can_edit = False

    selected_channels = (
        [c.strip().upper() for c in channels.split(",") if c.strip()]
        if channels
        else list(MANUAL_ONLY_CHANNELS)
    )
    selected_channels = [c for c in selected_channels if c in ALL_IHS_CHANNELS]
    if not selected_channels:
        selected_channels = list(MANUAL_ONLY_CHANNELS)

    shops_list = _shops_for_user(db, user, selected_channels)

    # Загружаем существующие fact_ihs для этих shop+week
    shop_keys = {(s.name, s.channel) for s in shops_list}
    rows = db.execute(
        select(FactIHS, User).outerjoin(
            User, User.id == FactIHS.set_by_user_id
        ).where(
            FactIHS.week_key == week,
            FactIHS.channel.in_(selected_channels),
        )
    ).all()
    by_key: dict[tuple[str, str], tuple[FactIHS, User | None]] = {}
    for fi, u in rows:
        if (fi.shop_name, fi.channel) in shop_keys:
            by_key[(fi.shop_name, fi.channel)] = (fi, u)

    # Магазины с промоутером за эту неделю (promoter_count > 0).
    promoter_rows = db.execute(
        select(FactPromoter.shop_name, FactPromoter.channel).where(
            FactPromoter.week_key == week,
            FactPromoter.channel.in_(selected_channels),
            FactPromoter.promoter_count > 0,
        )
    ).all()
    with_promoter = {(sn, ch) for sn, ch in promoter_rows}

    cells: list[IHSShopCell] = []
    for shop in shops_list:
        key = (shop.name, shop.channel)
        fi, set_by = (None, None)
        if key in by_key:
            fi, set_by = by_key[key]
        cells.append(
            IHSShopCell(
                shop_name=shop.name,
                channel=shop.channel,
                region=shop.region,
                city=shop.city,
                share_pct=float(fi.share_pct) if fi and fi.share_pct is not None else None,
                comment=fi.comment if fi else None,
                set_by_user_id=fi.set_by_user_id if fi else None,
                set_by_email=set_by.email if set_by else None,
                set_at=fi.set_at.isoformat() if fi and fi.set_at else None,
                is_imported=bool(fi and fi.set_by_user_id is None),
                is_manual=bool(fi and fi.set_by_user_id is not None),
                has_promoter=key in with_promoter,
            )
        )

    return ShopsOut(week_key=week, can_edit=can_edit, shops=cells)


@router.put("/cell", response_model=IHSShopCell)
def upsert_cell(
    payload: CellPayload,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> IHSShopCell:
    _ensure_can_edit(user)

    if not _is_week_editable(db, payload.week_key):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Неделя {payload.week_key} вне окна редактирования",
        )
    if payload.channel not in ALL_IHS_CHANNELS:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Канал {payload.channel} не поддерживается для IHS",
        )

    # Проверка: магазин в скоупе пользователя
    shops_list = _shops_for_user(db, user, [payload.channel])
    shop = next((s for s in shops_list if s.name == payload.shop_name), None)
    if not shop:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            f"Магазин {payload.shop_name} ({payload.channel}) вне вашего скоупа",
        )

    now = datetime.now(timezone.utc)
    stmt = pg_insert(FactIHS).values(
        week_key=payload.week_key,
        shop_name=payload.shop_name,
        channel=payload.channel,
        share_pct=payload.share_pct,
        comment=payload.comment,
        set_by_user_id=user.id,
        set_at=now,
    )
    stmt = stmt.on_conflict_do_update(
        constraint="uq_fact_ihs_shop_channel_week",
        set_={
            "share_pct": stmt.excluded.share_pct,
            "comment": stmt.excluded.comment,
            "set_by_user_id": user.id,
            "set_at": now,
        },
    )
    db.execute(stmt)
    db.commit()

    has_promoter = db.execute(
        select(FactPromoter.id).where(
            FactPromoter.week_key == payload.week_key,
            FactPromoter.shop_name == payload.shop_name,
            FactPromoter.channel == payload.channel,
            FactPromoter.promoter_count > 0,
        )
    ).first() is not None

    return IHSShopCell(
        shop_name=payload.shop_name,
        channel=payload.channel,
        region=shop.region,
        city=shop.city,
        share_pct=payload.share_pct,
        comment=payload.comment,
        set_by_user_id=user.id,
        set_by_email=user.email,
        set_at=now.isoformat(),
        is_imported=False,
        is_manual=True,
        has_promoter=has_promoter,
    )


@router.delete("/cell", status_code=status.HTTP_204_NO_CONTENT)
def delete_cell(
    payload: CellDeletePayload,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    """Удаляет ручную правку (set_by_user_id NOT NULL). Если строки нет — 404.
    После удаления при следующем ETL apply impotired-значение будет
    восстановлено из CSV (для MM/TD). Для SU/EV ячейка станет пустой.
    """
    _ensure_can_edit(user)

    if not _is_week_editable(db, payload.week_key):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Неделя {payload.week_key} вне окна редактирования",
        )

    # Проверка скоупа
    shops_list = _shops_for_user(db, user, [payload.channel])
    if not any(s.name == payload.shop_name for s in shops_list):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Магазин вне вашего скоупа",
        )

    row = db.execute(
        select(FactIHS).where(
            FactIHS.week_key == payload.week_key,
            FactIHS.shop_name == payload.shop_name,
            FactIHS.channel == payload.channel,
            FactIHS.set_by_user_id.is_not(None),
        )
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ручная правка не найдена")
    db.delete(row)
    db.commit()
