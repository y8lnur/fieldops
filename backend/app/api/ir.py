"""Мини-платформа для independent retail партнёров (ir.example.com).

Пока это один публичный эндпоинт — приём заявки с лендинга, — плюс админская
часть для разбора заявок. Форма открыта миру, поэтому:
  * лимит по IP (простая защита от флуда, без внешних зависимостей);
  * honeypot-поле `website` — боты его заполняют, люди не видят;
  * все поля режем по длине, чтобы никто не залил в БД мегабайт текста.

Раздел будет расширяться (каталог, статусы заказов) — префикс /api/ir занят
под это заранее.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.deps import require_admin
from app.db.models import IrLead, User
from app.db.session import get_db

router = APIRouter(prefix="/api/ir", tags=["ir"])

CONSENT_VERSION = "v1"
# Не больше 5 заявок с одного IP в час: живому партнёру хватит, боту — нет.
RATE_LIMIT_PER_HOUR = 5

LeadStatus = Literal["new", "in_progress", "done", "rejected"]

# Допустимые значения списочных полей анкеты. Всё, чего нет в наборе, режем —
# форма публичная, в JSONB не должно попадать что попало. Значения дублируются
# на фронте (frontend/src/app/ir/page.tsx) — меняем в двух местах.
ALLOWED = {
    "formats": {"offline", "online", "marketplace"},
    # Ценовые сегменты — шаг 50 000 ₸ (см. SEGMENTS на фронте).
    "segments": {
        "lt50", "50_100", "100_150", "150_200",
        "200_250", "250_300", "300_350", "350_400", "gt400",
    },
    "categories": {
        "smartphones", "tablets", "laptops", "wearables",
        "audio", "tv_home", "accessories",
    },
    "contact_channels": {"whatsapp", "telegram", "call", "email"},
}
MAX_LIST_ITEMS = 12


class LeadIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=255)
    company: str = Field(min_length=2, max_length=255)
    kind: str | None = Field(default=None, max_length=32)
    contact: str = Field(min_length=3, max_length=255)
    cities: str | None = Field(default=None, max_length=255)
    volume: str | None = Field(default=None, max_length=32)
    comment: str | None = Field(default=None, max_length=4000)

    # Профиль партнёра — целиком необязательный.
    legal_form: str | None = Field(default=None, max_length=32)
    company_id_no: str | None = Field(default=None, max_length=32)
    points_count: int | None = Field(default=None, ge=0, le=100000)
    formats: list[str] = Field(default_factory=list)
    segments: list[str] = Field(default_factory=list)
    categories: list[str] = Field(default_factory=list)
    contact_channels: list[str] = Field(default_factory=list)
    brands: str | None = Field(default=None, max_length=500)
    supply: str | None = Field(default=None, max_length=32)
    turnover: str | None = Field(default=None, max_length=32)
    margin: str | None = Field(default=None, max_length=32)
    links: str | None = Field(default=None, max_length=500)
    contact_time: str | None = Field(default=None, max_length=100)

    # Чекбокс согласия убран с формы 7 сентября 2026 по просьбе заказчика.
    # Поле оставлено опциональным: если фронт когда-нибудь снова начнёт его
    # присылать, фиксация согласия заработает без правок бэкенда.
    consent: bool = False
    source: str | None = Field(default=None, max_length=255)
    # Honeypot: скрытое поле формы, у человека всегда пустое.
    website: str | None = Field(default=None, max_length=255)

    @field_validator(
        "full_name", "company", "contact", "cities", "comment", "kind", "volume",
        "legal_form", "company_id_no", "brands", "supply", "turnover", "margin", "links",
        "contact_time",
    )
    @classmethod
    def _strip(cls, v: str | None) -> str | None:
        return v.strip() if isinstance(v, str) else v

    @field_validator("formats", "segments", "categories", "contact_channels")
    @classmethod
    def _known_values(cls, v: list[str], info) -> list[str]:
        allowed = ALLOWED[info.field_name]
        return [x for x in dict.fromkeys(v) if x in allowed][:MAX_LIST_ITEMS]


class LeadAck(BaseModel):
    ok: bool
    id: int


class LeadOut(BaseModel):
    id: int
    full_name: str
    company: str
    kind: str | None
    contact: str
    cities: str | None
    volume: str | None
    comment: str | None
    legal_form: str | None
    company_id_no: str | None
    points_count: int | None
    formats: list[str] | None
    segments: list[str] | None
    categories: list[str] | None
    contact_channels: list[str] | None
    brands: str | None
    supply: str | None
    turnover: str | None
    margin: str | None
    links: str | None
    contact_time: str | None
    status: str
    manager_note: str | None
    source: str | None
    ip: str | None
    created_at: datetime


class LeadPatch(BaseModel):
    status: LeadStatus | None = None
    manager_note: str | None = Field(default=None, max_length=4000)


def _client_ip(request: Request) -> str | None:
    """Реальный IP клиента. Запросы приходят через Cloudflare Tunnel, поэтому
    сначала смотрим CF-Connecting-IP, потом X-Forwarded-For (первый в цепочке)."""
    cf = request.headers.get("cf-connecting-ip")
    if cf:
        return cf[:64]
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()[:64]
    return request.client.host[:64] if request.client else None


@router.post("/leads", response_model=LeadAck, status_code=status.HTTP_201_CREATED)
def create_lead(
    payload: LeadIn,
    request: Request,
    db: Session = Depends(get_db),
) -> LeadAck:
    ip = _client_ip(request)

    if payload.website:
        # Бот. Отвечаем как будто всё хорошо — пусть не подбирает обход.
        return LeadAck(ok=True, id=0)

    if ip:
        since = datetime.now(timezone.utc) - timedelta(hours=1)
        recent = db.scalar(
            select(func.count(IrLead.id)).where(
                IrLead.ip == ip, IrLead.created_at >= since
            )
        )
        if (recent or 0) >= RATE_LIMIT_PER_HOUR:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "Слишком много заявок с этого адреса. Попробуйте позже.",
            )

    lead = IrLead(
        full_name=payload.full_name,
        company=payload.company,
        kind=payload.kind or None,
        contact=payload.contact,
        cities=payload.cities or None,
        volume=payload.volume or None,
        comment=payload.comment or None,
        legal_form=payload.legal_form or None,
        company_id_no=payload.company_id_no or None,
        points_count=payload.points_count,
        formats=payload.formats or None,
        segments=payload.segments or None,
        categories=payload.categories or None,
        contact_channels=payload.contact_channels or None,
        brands=payload.brands or None,
        supply=payload.supply or None,
        turnover=payload.turnover or None,
        margin=payload.margin or None,
        links=payload.links or None,
        contact_time=payload.contact_time or None,
        # Пусто, пока форма не показывает текст согласия — чтобы по базе было
        # видно, какие заявки пришли без него.
        consent_at=datetime.now(timezone.utc) if payload.consent else None,
        consent_version=CONSENT_VERSION if payload.consent else None,
        source=payload.source or None,
        ip=ip,
        user_agent=(request.headers.get("user-agent") or "")[:1000] or None,
    )
    db.add(lead)
    db.commit()
    db.refresh(lead)
    return LeadAck(ok=True, id=lead.id)


@router.get("/leads", response_model=list[LeadOut])
def list_leads(
    lead_status: LeadStatus | None = None,
    limit: int = 500,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[IrLead]:
    stmt = select(IrLead).order_by(IrLead.created_at.desc()).limit(min(limit, 2000))
    if lead_status:
        stmt = stmt.where(IrLead.status == lead_status)
    return list(db.scalars(stmt))


@router.patch("/leads/{lead_id}", response_model=LeadOut)
def update_lead(
    lead_id: int,
    payload: LeadPatch,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> IrLead:
    lead = db.get(IrLead, lead_id)
    if not lead:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if payload.status is not None:
        lead.status = payload.status
    if payload.manager_note is not None:
        lead.manager_note = payload.manager_note.strip() or None
    lead.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(lead)
    return lead
