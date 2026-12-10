"""API для просмотра bonus grids (сетка бонусов на месяц)."""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import require_admin
from app.db.models import (
    BonusGrid,
    BonusGridFocusModel,
    BonusGridMultiplier,
    BonusGridRate,
    User,
)
from app.db.session import get_db

router = APIRouter(prefix="/api/bonus-grids", tags=["bonus-grids"])


class RateOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    device_short: str
    store_grade: str | None  # S/A/B/C/D (NULL = legacy-сетка без грейда)
    category: str | None
    rate_kzt: float


class MultiplierOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    type: str
    tier_from: float
    tier_to: float | None
    multiplier: float
    label: str | None


class GridSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    year_month: str
    notes: str | None
    rates_count: int
    focus_models_count: int
    multipliers_count: int
    created_at: datetime
    updated_at: datetime


class GridDetail(BaseModel):
    id: int
    year_month: str
    notes: str | None
    rates: list[RateOut]
    focus_models: list[str]
    multipliers: list[MultiplierOut]
    created_at: datetime
    updated_at: datetime


@router.get("", response_model=list[GridSummary])
def list_grids(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[GridSummary]:
    grids = db.execute(
        select(BonusGrid).order_by(BonusGrid.year_month.desc())
    ).scalars().all()
    out = []
    for g in grids:
        out.append(GridSummary(
            id=g.id,
            year_month=g.year_month,
            notes=g.notes,
            rates_count=len(g.rates),
            focus_models_count=len(g.focus_models),
            multipliers_count=len(g.multipliers),
            created_at=g.created_at,
            updated_at=g.updated_at,
        ))
    return out


@router.get("/{year_month}", response_model=GridDetail)
def get_grid(
    year_month: str,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> GridDetail:
    g = db.execute(
        select(BonusGrid).where(BonusGrid.year_month == year_month)
    ).scalar_one_or_none()
    if not g:
        raise HTTPException(404, f"Сетка за {year_month} не найдена")
    _grade_ord = {"S": 0, "A": 1, "B": 2, "C": 3, "D": 4}
    rates = sorted(
        [RateOut(
            device_short=r.device_short, store_grade=r.store_grade,
            category=r.category, rate_kzt=float(r.rate_kzt),
        ) for r in g.rates],
        key=lambda r: (r.device_short, _grade_ord.get(r.store_grade or "", 9)),
    )
    focus = sorted([fm.device_short for fm in g.focus_models])
    mults = sorted(
        [MultiplierOut(
            type=m.type,
            tier_from=float(m.tier_from),
            tier_to=float(m.tier_to) if m.tier_to is not None else None,
            multiplier=float(m.multiplier),
            label=m.label,
        ) for m in g.multipliers],
        key=lambda m: (m.type, m.tier_from),
    )
    return GridDetail(
        id=g.id,
        year_month=g.year_month,
        notes=g.notes,
        rates=rates,
        focus_models=focus,
        multipliers=mults,
        created_at=g.created_at,
        updated_at=g.updated_at,
    )
