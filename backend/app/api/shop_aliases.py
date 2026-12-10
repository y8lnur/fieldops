"""CRUD для shop_aliases + pending review + триггер re-seed."""
from __future__ import annotations

import subprocess
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from rapidfuzz import fuzz, process
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.auth.deps import require_admin
from app.db.models import ShopAlias, User
from app.db.session import get_db

router = APIRouter(prefix="/api/admin/shop-aliases", tags=["admin", "shop-aliases"])

BACKEND_ROOT = Path(__file__).resolve().parents[2]
UNKNOWN_REGION = "Unknown"

# ---- schemas ----


class ShopAliasOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    channel: str | None
    alias: str
    canonical: str
    comment: str | None
    created_at: datetime


class ShopAliasCreate(BaseModel):
    channel: str | None = None
    alias: str = Field(min_length=1)
    canonical: str = Field(min_length=1)
    comment: str | None = None


class ShopAliasUpdate(BaseModel):
    channel: str | None = None
    alias: str | None = Field(default=None, min_length=1)
    canonical: str | None = Field(default=None, min_length=1)
    comment: str | None = None


class PendingItem(BaseModel):
    channel: str
    alias: str
    fact_qty: int  # total qty across all weeks
    suggestions: list[dict]  # [{name, score}]


# ---- re-seed state ----


_reseed_state: dict = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "result_tail": None,
    "error": None,
}
_reseed_lock = threading.Lock()


def _run_seed_subprocess() -> None:
    try:
        py = sys.executable
        result = subprocess.run(
            [py, "-m", "scripts.seed_facts"],
            cwd=str(BACKEND_ROOT),
            capture_output=True,
            text=True,
            timeout=600,
            encoding="utf-8",
            errors="replace",
        )
        _reseed_state["result_tail"] = (result.stdout or "")[-3000:]
        _reseed_state["error"] = (result.stderr or "")[-1000:] if result.returncode != 0 else None
    except Exception as e:
        _reseed_state["error"] = str(e)
    finally:
        _reseed_state["running"] = False
        _reseed_state["finished_at"] = datetime.now(timezone.utc).isoformat()


# ---- CRUD ----


@router.get("", response_model=list[ShopAliasOut])
def list_aliases(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[ShopAlias]:
    return (
        db.execute(select(ShopAlias).order_by(ShopAlias.channel, ShopAlias.alias))
        .scalars()
        .all()
    )


@router.post("", response_model=ShopAliasOut, status_code=status.HTTP_201_CREATED)
def create_alias(
    payload: ShopAliasCreate,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ShopAlias:
    existing = db.execute(
        select(ShopAlias).where(
            ShopAlias.channel.is_(None) if payload.channel is None else ShopAlias.channel == payload.channel,
            ShopAlias.alias == payload.alias.strip(),
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Алиас уже существует для этого канала",
        )

    obj = ShopAlias(
        channel=payload.channel,
        alias=payload.alias.strip(),
        canonical=payload.canonical.strip(),
        comment=(payload.comment or "").strip() or None,
    )
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj


@router.patch("/{alias_id}", response_model=ShopAliasOut)
def update_alias(
    alias_id: int,
    payload: ShopAliasUpdate,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ShopAlias:
    obj = db.get(ShopAlias, alias_id)
    if not obj:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Алиас не найден")
    if payload.channel is not None:
        obj.channel = payload.channel or None
    if payload.alias is not None:
        obj.alias = payload.alias.strip()
    if payload.canonical is not None:
        obj.canonical = payload.canonical.strip()
    if payload.comment is not None:
        obj.comment = payload.comment.strip() or None
    db.commit()
    db.refresh(obj)
    return obj


@router.delete("/{alias_id}")
def delete_alias(
    alias_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    obj = db.get(ShopAlias, alias_id)
    if not obj:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Алиас не найден")
    db.delete(obj)
    db.commit()
    return {"status": "ok"}


# ---- Pending review ----


@router.get("/pending")
def pending_review(
    threshold: float = Query(0, ge=0, le=100),
    limit: int = Query(500, ge=1, le=2000),
    search: str | None = Query(None, description="фильтр по подстроке в имени"),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Магазины из фактов, которых нет в shop_map (т.е. region=Unknown),
    с топ-3 fuzzy-кандидатами из канонических shop_map-магазинов.

    Сортировка: по суммарному qty за все недели (DESC), потом по имени.
    """
    canonical_rows = db.execute(
        text(
            "SELECT name, channel FROM dim_shops "
            "WHERE region IS NOT NULL AND region != :u"
        ),
        {"u": UNKNOWN_REGION},
    ).all()
    canonical_by_channel: dict[str, list[str]] = {}
    for name, ch in canonical_rows:
        canonical_by_channel.setdefault(ch, []).append(name)

    # Unknown магазины с суммой продаж за всё время + продажи за последнюю неделю
    rows = db.execute(
        text(
            """
            WITH last_w AS (SELECT MAX(week_key) AS wk FROM fact_sales_out),
            agg AS (
              SELECT shop_name, channel,
                     SUM(qty) AS qty_total,
                     SUM(qty) FILTER (WHERE week_key = (SELECT wk FROM last_w)) AS qty_last
              FROM fact_sales_out
              GROUP BY shop_name, channel
            )
            SELECT s.name, s.channel,
                   COALESCE(a.qty_total, 0) AS qty_total,
                   COALESCE(a.qty_last, 0) AS qty_last
            FROM dim_shops s
            LEFT JOIN agg a ON a.shop_name = s.name AND a.channel = s.channel
            WHERE s.region = :u
            ORDER BY qty_total DESC NULLS LAST, s.name
            """
        ),
        {"u": UNKNOWN_REGION},
    ).all()

    if search:
        s = search.lower()
        rows = [r for r in rows if s in r.name.lower()]

    items: list[PendingItem] = []
    for r in rows:
        candidates = canonical_by_channel.get(r.channel, [])
        if candidates:
            matches = process.extract(r.name, candidates, scorer=fuzz.token_sort_ratio, limit=3)
            suggestions = [{"name": m[0], "score": round(float(m[1]), 1)} for m in matches]
        else:
            suggestions = []
        if threshold > 0 and (not suggestions or suggestions[0]["score"] < threshold):
            continue
        items.append(
            PendingItem(
                channel=r.channel,
                alias=r.name,
                fact_qty=int(r.qty_total or 0),
                suggestions=suggestions,
            )
        )
        if len(items) >= limit:
            break

    return {
        "total_unmatched": len(rows),
        "shown": len(items),
        "items": [i.model_dump() for i in items],
    }


# ---- Re-seed trigger + status ----


@router.post("/reseed")
def trigger_reseed(_: User = Depends(require_admin)) -> dict:
    # Отключено: seed_facts делает TRUNCATE продаж/стоков и грузит их с локального
    # диска бокса, которого на VPS нет → 19.10.2026 обнулил fact_sales_out/fact_stock.
    # Алиасы применяются при загрузке файлов на /app/admin/etl-uploads.
    raise HTTPException(
        status.HTTP_410_GONE,
        "Ресид отключён: перезагрузите нужные файлы на странице «Загрузка данных»",
    )
    with _reseed_lock:
        if _reseed_state["running"]:
            raise HTTPException(status.HTTP_409_CONFLICT, "Re-seed уже запущен")
        _reseed_state["running"] = True
        _reseed_state["started_at"] = datetime.now(timezone.utc).isoformat()
        _reseed_state["finished_at"] = None
        _reseed_state["result_tail"] = None
        _reseed_state["error"] = None
        threading.Thread(target=_run_seed_subprocess, daemon=True).start()
    return {"status": "started", "started_at": _reseed_state["started_at"]}


@router.get("/reseed/status")
def reseed_status(_: User = Depends(require_admin)) -> dict:
    return dict(_reseed_state)
