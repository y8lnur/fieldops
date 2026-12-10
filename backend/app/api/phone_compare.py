"""Шпаргалка промоутера: наши смартфоны vs конкуренты — характеристики и цены.

Смотрят все вошедшие (промоутеры — /promoter/compare, сотрудники — /app/compare).
Модели разбиты на сегменты (N Pro, N, Z9, …, PAD), сравнение — внутри сегмента.
Строки (характеристики) — phone_spec_row: подпись, пояснение, порядок, скрыть.
Правят admin и ведущие обучение (can_manage_content): модели, строки, цены по неделям.
Первичные данные один раз взяты из Google-таблицы владельца; характеристики дальше
ведутся только здесь. Цены недели (с 03.11.2026) присылает понедельничный сбор цен
ритейла (E:/parser/конкуренты/push_compare_prices.py) в POST /api/compare/prices
по ключу с меткой «prices» (data_api_keys).
"""
from __future__ import annotations

import re
import secrets
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.api.lms_core import content_manager
from app.auth.deps import get_current_user
from app.db.models import PhoneCompare, PhoneSpecRow, User
from app.core.config import settings
from app.db.session import get_db

router = APIRouter(prefix="/api/compare", tags=["phone-compare"])

WEEK_RE = re.compile(r"^W(\d{1,2})$")


def _week_n(w: str) -> int:
    m = WEEK_RE.match(w)
    return int(m.group(1)) if m else 0


def _out(p: PhoneCompare) -> dict[str, Any]:
    return {"id": p.id, "segment": p.segment, "name": p.name, "is_ours": p.is_ours, "position": p.position,
            "active": p.active, "featured": p.featured, "specs": p.specs or {}, "prices": p.prices or {},
            "updated_at": p.updated_at.isoformat() if p.updated_at else None}


@router.get("")
def compare(all: bool = False, user: User = Depends(get_current_user),
            db: Session = Depends(get_db)) -> dict[str, Any]:
    q = select(PhoneCompare).order_by(PhoneCompare.seg_pos, PhoneCompare.segment, PhoneCompare.is_ours.desc(),
                                      PhoneCompare.position, PhoneCompare.name)
    if not (all and _can_edit(user)):
        q = q.where(PhoneCompare.active)
    phones = db.execute(q).scalars().all()
    rows = db.execute(select(PhoneSpecRow).order_by(PhoneSpecRow.position, PhoneSpecRow.label)).scalars().all()
    weeks = sorted({w for p in phones for w in (p.prices or {})}, key=_week_n)
    segments = list(dict.fromkeys(p.segment for p in phones))
    editor = all and _can_edit(user)
    return {"rows": [_row_out(r) for r in rows if r.active or editor],
            "segments": segments, "weeks": weeks, "phones": [_out(p) for p in phones],
            "can_edit": _can_edit(user)}


def _row_out(r: PhoneSpecRow) -> dict[str, Any]:
    return {"key": r.key, "label": r.label, "label_kk": r.label_kk, "hint": r.hint, "hint_kk": r.hint_kk,
            "better": r.better, "position": r.position, "active": r.active}


def _can_edit(user: User) -> bool:
    try:
        content_manager(user)
        return True
    except HTTPException:
        return False


class PhoneIn(BaseModel):
    segment: str = Field(min_length=1, max_length=50)
    name: str = Field(min_length=1, max_length=100)
    is_ours: bool = False
    position: int = 0
    active: bool = True
    featured: bool = False
    specs: dict[str, str] = {}
    prices: dict[str, str] = {}


def _clean(d: dict[str, str], weeks: bool = False) -> dict[str, str]:
    out = {}
    for k, v in d.items():
        k, v = k.strip(), (v or "").strip()
        if weeks:
            k = k.upper()
            if not WEEK_RE.match(k):
                raise HTTPException(400, f"Неделя «{k}» — пишите как W44")
        if k and v:
            out[k] = v
    return out


def _apply(db: Session, p: PhoneCompare, body: PhoneIn, user: User) -> None:
    seg = body.segment.strip()
    if seg != p.segment:  # сегмент сменили: порядок как у этого листа, новый — в конец
        p.seg_pos = db.execute(select(PhoneCompare.seg_pos).where(PhoneCompare.segment == seg)).scalar() \
            or (db.execute(select(func.max(PhoneCompare.seg_pos))).scalar() or 0) + 1
    p.segment = seg
    p.name = body.name.strip()
    p.is_ours, p.position, p.active = body.is_ours, body.position, body.active
    if body.featured and not p.featured:  # модель по умолчанию — одна
        db.execute(update(PhoneCompare).where(PhoneCompare.featured).values(featured=False))
    p.featured = body.featured
    p.specs = _clean(body.specs)
    p.prices = _clean(body.prices, weeks=True)
    p.updated_by_user_id = user.id


def _name_free(db: Session, body: PhoneIn, pid: int | None = None) -> None:
    other = db.execute(select(PhoneCompare.id).where(PhoneCompare.segment == body.segment.strip(),
                                                     PhoneCompare.name.ilike(body.name.strip()))).scalar()
    if other and other != pid:
        raise HTTPException(400, f"Модель «{body.name.strip()}» уже есть в {body.segment.strip()}")


@router.post("/phones")
def create_phone(body: PhoneIn, user: User = Depends(content_manager),
                 db: Session = Depends(get_db)) -> dict[str, Any]:
    _name_free(db, body)
    p = PhoneCompare()
    _apply(db, p, body, user)
    db.add(p)
    db.commit()
    return _out(p)


@router.put("/phones/{phone_id}")
def update_phone(phone_id: int, body: PhoneIn, user: User = Depends(content_manager),
                 db: Session = Depends(get_db)) -> dict[str, Any]:
    p = db.get(PhoneCompare, phone_id)
    if not p:
        raise HTTPException(404, "Модель не найдена")
    _name_free(db, body, p.id)
    _apply(db, p, body, user)
    db.commit()
    return _out(p)


@router.delete("/phones/{phone_id}")
def delete_phone(phone_id: int, _: User = Depends(content_manager),
                 db: Session = Depends(get_db)) -> dict[str, bool]:
    p = db.get(PhoneCompare, phone_id)
    if not p:
        raise HTTPException(404, "Модель не найдена")
    db.delete(p)
    db.commit()
    return {"ok": True}


# ── Строки (характеристики) ──────────────────────────────────────────────


class RowIn(BaseModel):
    label: str = Field(min_length=1, max_length=100)
    label_kk: str | None = Field(None, max_length=100)
    hint: str | None = None
    hint_kk: str | None = None
    better: str = Field("", pattern="^(more|less|)$")
    position: int | None = None
    active: bool = True


def _row_apply(r: PhoneSpecRow, body: RowIn) -> None:
    strip = lambda v: (v or "").strip() or None
    r.label = body.label.strip()
    r.label_kk, r.hint, r.hint_kk = strip(body.label_kk), strip(body.hint), strip(body.hint_kk)
    r.better, r.active = body.better, body.active
    if body.position is not None:
        r.position = body.position


def _new_row_key(db: Session, label: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")[:40] or "row"
    key, n = base, 2
    while db.get(PhoneSpecRow, key):
        key, n = f"{base}_{n}", n + 1
    return key


def _next_pos(db: Session) -> int:
    return (db.execute(select(func.max(PhoneSpecRow.position))).scalar() or 0) + 10


@router.post("/rows")
def create_row(body: RowIn, _: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, Any]:
    if db.execute(select(PhoneSpecRow).where(func.lower(PhoneSpecRow.label) == body.label.strip().lower())).first():
        raise HTTPException(400, f"Строка «{body.label.strip()}» уже есть")
    # ключ — латиницей из подписи; кириллица → row, row_2…
    r = PhoneSpecRow(key=_new_row_key(db, body.label),
                     position=_next_pos(db))
    _row_apply(r, body)
    db.add(r)
    db.commit()
    return _row_out(r)


@router.put("/rows/{key}")
def update_row(key: str, body: RowIn, _: User = Depends(content_manager),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    r = db.get(PhoneSpecRow, key)
    if not r:
        raise HTTPException(404, "Строка не найдена")
    _row_apply(r, body)
    db.commit()
    return _row_out(r)


class PriceCell(BaseModel):
    segment: str
    name: str
    value: str


class PricesIn(BaseModel):
    week: str
    prices: list[PriceCell]


@router.post("/prices")
def push_prices(body: PricesIn, x_api_key: str | None = Header(default=None),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    """Цены недели от сбора цен ритейла: модель ищем по сегменту + названию (без
    регистра), ячейку недели перезаписываем. Чего нет на платформе — в ответе unmatched."""
    label = next((lb for k, lb in settings.data_api_keys_map.items()
                  if x_api_key and secrets.compare_digest(x_api_key, k)), None)
    if label != "prices":
        raise HTTPException(401, "Неверный API-ключ")
    week = body.week.strip().upper()
    if not WEEK_RE.match(week):
        raise HTTPException(400, f"Неделя «{week}» — пишите как W44")
    all_phones = db.execute(select(PhoneCompare)).scalars().all()
    phones = {(p.segment.lower(), p.name.strip().lower()): p for p in all_phones}
    # Модель перенесли в другой сегмент на платформе, а в таблице она на старом листе —
    # ищем по одному названию, если оно на платформе одно.
    by_name: dict[str, list[PhoneCompare]] = {}
    for p in all_phones:
        by_name.setdefault(p.name.strip().lower(), []).append(p)
    updated, same, unmatched = [], 0, []
    for c in body.prices:
        p = phones.get((c.segment.strip().lower(), c.name.strip().lower()))
        if p is None and len(by_name.get(c.name.strip().lower(), [])) == 1:
            p = by_name[c.name.strip().lower()][0]
        v = c.value.strip()
        if not p:
            unmatched.append(f"{c.segment} / {c.name}")
            continue
        if not v:
            continue
        if (p.prices or {}).get(week) == v:
            same += 1
            continue
        p.prices = {**(p.prices or {}), week: v}
        updated.append(f"{p.segment} / {p.name}")
    db.commit()
    return {"week": week, "updated": len(updated), "unchanged": same, "unmatched": unmatched}
