"""Мини-CRM: заявки с последовательным согласованием.

Первый тип — `hire_promoter` (приём промоутера): РМ заполняет карточку
кандидата (ФИО, магазин, график, выходной, оклад), отправляет на согласование,
заявка идёт по цепочке руководителей ОДИН ЗА ДРУГИМ. Кто-то отклонил — заявка
закрыта; вернул на доработку — ушла автору в черновик. Последний согласующий
сказал «да» → промоутер сразу заводится в реестре (dim_promoters +
promoter_assignments), как если бы его создали в /app/promoter-mgmt.

Цепочку согласующих настраивает админ на тип заявки (`crm_approver`). При
отправке заявки с неё снимается копия (`crm_request_step`), поэтому смена
цепочки не ломает уже запущенные заявки.

Новый тип заявки = pydantic-схема payload'а + запись в `KINDS` (+ при
необходимости `_apply_*` для действия после одобрения). Общий каркас
(маршрут, права, лента, письма) переиспользуется.
"""
from __future__ import annotations

import logging
import mimetypes
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import (
    APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query,
    UploadFile, status,
)
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, ValidationError, field_validator

from app.api.promoters import check_birth_date
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.api.promoter_mgmt import (
    MANUAL_LMS_BASE,
    PROMOTER_CHANNELS,
    _can_touch_promoter,
    _can_touch_shop,
    _shop_display_options,
    _scope,
)
from app.auth.deps import get_current_user
from app.core.config import settings
from app.core.storage import doc_storage
from app.db.models import (
    CrmApprover,
    CrmRequest,
    CrmRequestEvent,
    CrmRequestFile,
    CrmRequestStep,
    DimPromoter,
    DimShop,
    PromoterAssignment,
    TimesheetOverride,
    User,
)
from app.db.session import get_db
from app.services.mailer import Attachment, send_email

router = APIRouter(prefix="/api/crm", tags=["crm"])

log = logging.getLogger(__name__)


# ── Типы заявок ───────────────────────────────────────────────────────────


class HirePromoterPayload(BaseModel):
    """Карточка кандидата в промоутеры (тип заявки `hire_promoter`)."""

    full_name: str = Field(min_length=2, max_length=255)
    phone: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=255)
    iin: str | None = Field(default=None, max_length=12)
    # Обязательна для новых заявок: по ней — автопоздравление в ленте.
    birth_date: date
    channel: str = Field(pattern="^(MM|SU|TD|EV|DNS)$")
    promoter_type: str = Field(pattern="^(SMKT|JMKT)$")
    shop_id: int
    # Планируемая дата выхода — она же hired_at и начало назначения на магазин.
    start_date: date
    # 0=Пн … 6=Вс; None — выходной не зафиксирован.
    weekly_dayoff: int | None = Field(default=None, ge=0, le=6)
    work_schedule: str | None = Field(default=None, max_length=255)
    salary: float | None = Field(default=None, ge=0)
    comment: str | None = None

    @field_validator("birth_date")
    @classmethod
    def _bd(cls, v: date | None) -> date | None:
        return check_birth_date(v)


class LeavePayload(BaseModel):
    """Отсутствие промоутера: отпуск, БС или больничный (типы `LEAVE_KINDS`)."""

    promoter_id: int
    date_from: date
    # Пусто — открытый больничный: дату окончания промоутер укажет при закрытии.
    date_to: date | None = None
    # Кто подменяет на магазине — свободным текстом, реестр этого не хранит.
    replacement: str | None = Field(default=None, max_length=255)
    comment: str | None = None


class StaffLeavePayload(BaseModel):
    """Отсутствие сотрудника (БА подаёт сам на себя): отпуск, БС, больничный.
    Табеля у сотрудников нет — одобренная заявка просто остаётся в истории."""

    user_id: int
    date_from: date
    date_to: date | None = None  # пусто — открытый больничный
    replacement: str | None = Field(default=None, max_length=255)
    comment: str | None = None


class DayOffPayload(BaseModel):
    """Перенос выходного: off_date становится выходным; work_date (обычно прежний
    выходной этой недели) — рабочим. work_date можно не указывать (просто отгул)."""

    promoter_id: int
    off_date: date
    work_date: date | None = None
    comment: str | None = None


class DismissalPayload(BaseModel):
    """Увольнение промоутера (23.11.2026): подаёт сам промоутер (с заявлением) или
    РМ/админ. После согласования на следующий день после last_day промоутер
    увольняется автоматически (scripts/apply_dismissals.py, cron)."""

    promoter_id: int
    last_day: date
    reason: str = "own"  # ключ DISMISS_REASONS
    comment: str | None = None

    @field_validator("reason")
    @classmethod
    def _reason(cls, v: str) -> str:
        if v not in DISMISS_REASONS:
            raise ValueError("Выберите причину увольнения из списка")
        return v


class ScheduleChangePayload(BaseModel):
    """Другие часы смены на один день (постоянный график меняет РМ в карточке)."""

    promoter_id: int
    day: date
    start_time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end_time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    comment: str | None = None


KINDS: dict[str, dict[str, Any]] = {
    "hire_promoter": {
        "label": "Приём промоутера",
        "schema": HirePromoterPayload,
    },
    "vacation": {
        "label": "Отпуск",
        "schema": LeavePayload,
        "rm_first": True,
        # Статус, которым одобренная заявка закрашивает дни в табеле.
        "timesheet_status": "vacation",
    },
    "unpaid_leave": {
        "label": "Отпуск за свой счёт (БС)",
        "schema": LeavePayload,
        "rm_first": True,
        "timesheet_status": "unpaid_leave",
    },
    "sick_leave": {
        "label": "Больничный",
        "schema": LeavePayload,
        "timesheet_status": "sick",
        "rm_first": True,
        # 16.11.2026: больничный согласует и одобряет только РМ, админам не нужен.
        "rm_only": True,
    },
    # Графиковые заявки — подаёт сам промоутер (или РМ за него); первым согласует
    # РМ промоутера (rm_first: подставляется при отправке), дальше — цепочка типа.
    "day_off_change": {
        "label": "Перенос выходного",
        "schema": DayOffPayload,
        "rm_first": True,
    },
    "schedule_change": {
        "label": "Смена графика на день",
        "schema": ScheduleChangePayload,
        "rm_first": True,
    },
    # Увольнение: РМ промоутера → любой администратор (цепочка как у отпуска,
    # пока админ не задаст свою); после «да» — увольнение в последний день.
    "dismissal": {
        "label": "Увольнение",
        "schema": DismissalPayload,
        "rm_first": True,
        "chain_from": "vacation",
    },
    # Отсутствия сотрудников — подаёт сам БА (/app/my-requests). Первым согласует
    # РМ его региона, дальше цепочка типа; не задана — берётся цепочка такого же
    # типа промоутера (chain_from).
    "staff_vacation": {
        "label": "Отпуск сотрудника",
        "short": "Ежегодный отпуск",
        "schema": StaffLeavePayload,
        "rm_first": True,
        "staff": True,
        "chain_from": "vacation",
    },
    "staff_unpaid_leave": {
        "label": "БС сотрудника",
        "short": "Отпуск за свой счёт (БС)",
        "schema": StaffLeavePayload,
        "rm_first": True,
        "staff": True,
        "chain_from": "unpaid_leave",
    },
    "staff_sick_leave": {
        "label": "Больничный сотрудника",
        "short": "Больничный лист",
        "schema": StaffLeavePayload,
        "rm_first": True,
        "staff": True,
        "chain_from": "sick_leave",
        "rm_only": True,
    },
}

# Что промоутер может подать сам (/promoter/requests).
PROMOTER_KINDS = ("day_off_change", "schedule_change", "vacation", "unpaid_leave", "sick_leave", "dismissal")
SCHEDULE_KINDS = ("day_off_change", "schedule_change")
# Не больше 2 графиковых заявок (перенос выходного + смена графика вместе) на
# промоутера в месяц — месяц по дате, на которую заявка. Отклонённые, отозванные
# и неотправленные черновики не считаются (решение владельца 12.11.2026).
SCHEDULE_MONTH_LIMIT = 2


def _schedule_used(db: Session, promoter_id: int, exclude_id: int | None = None) -> dict[str, int]:
    """Сколько графиковых заявок (на согласовании + одобренных) по месяцам «ГГГГ-ММ»."""
    rows = db.execute(select(CrmRequest.id, CrmRequest.kind, CrmRequest.payload).where(
        CrmRequest.kind.in_(SCHEDULE_KINDS), CrmRequest.status.in_(("pending", "approved")),
        CrmRequest.payload["promoter_id"].as_integer() == promoter_id)).all()
    out: dict[str, int] = {}
    for rid, kind, pl in rows:
        if rid == exclude_id:
            continue
        d = (pl or {}).get("off_date" if kind == "day_off_change" else "day")
        if d:
            out[str(d)[:7]] = out.get(str(d)[:7], 0) + 1
    return out


def _schedule_month_check(db: Session, promoter_id: int, day: date, exclude_id: int | None) -> None:
    rows = db.execute(select(CrmRequest.id, CrmRequest.kind, CrmRequest.payload).where(
        CrmRequest.kind.in_(SCHEDULE_KINDS), CrmRequest.status.in_(("pending", "approved")),
        CrmRequest.payload["promoter_id"].as_integer() == promoter_id)).all()
    used = 0
    for rid, kind, pl in rows:
        if rid == exclude_id:
            continue
        d = (pl or {}).get("off_date" if kind == "day_off_change" else "day")
        if d and str(d)[:7] == day.isoformat()[:7]:
            used += 1
    if used >= SCHEDULE_MONTH_LIMIT:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            f"В {day:%m.%Y} уже {used} заявки на перенос выходного / смену графика — "
                            f"больше {SCHEDULE_MONTH_LIMIT} в месяц нельзя (отклонённые и отозванные не считаются)")
STAFF_KINDS = tuple(k for k, cfg in KINDS.items() if cfg.get("staff"))
# Кто подаёт заявки на себя в /app/my-requests.
STAFF_SELF_POSITIONS = ("BA",)

# Типы заявок об отсутствии — общая схема, общий разбор, разный статус табеля.
LEAVE_KINDS: dict[str, str] = {
    k: cfg["timesheet_status"] for k, cfg in KINDS.items() if "timesheet_status" in cfg
}

# Больше полугода одной заявкой — почти наверняка опечатка в годе.
MAX_LEAVE_DAYS = 183

# Документы заявки. Тип — для группировки в карточке, а не ограничение: любой
# файл можно положить как «Другое».
FILE_KINDS: dict[str, str] = {
    "statement": "Заявление",
    "id_card": "Удостоверение",
    "resume": "Резюме",
    "certificate": "Справка",
    "other": "Другое",
}

# 23.11.2026: к отпуску, БС и переносу выходного заявление обязательно (без него
# заявку не отправить); после финального «да» данные согласования и сами
# заявления уходят на crm_hr_emails. Больничный открывают датой начала, а
# закрывают датой окончания + справкой — тогда и письмо (без подтверждения РМ).
# Письмо в кадры после согласования — отпуск, БС, перенос выходного.
HR_KINDS = ("vacation", "unpaid_leave", "day_off_change", "staff_vacation", "staff_unpaid_leave", "dismissal")
# Без заявления не отправить — те же + смена графика на день (23.11.2026).
# Увольнение здесь же: промоутер без заявления не подаст; РМ/админ в разделе
# «Заявки» — может и без него (прогулы, не выходит на связь).
STATEMENT_KINDS = HR_KINDS + ("schedule_change",)
STATEMENT_OPTIONAL_IN_CRM = ("dismissal",)
# Причины увольнения (23.11.2026). Промоутер выбирает из первых (до «agreement»),
# РМ/админ — из всех; «other» — только с комментарием. Список дублируется во
# фронте: frontend/src/lib/dismissReasons.ts.
DISMISS_REASONS = {
    "own": "по собственному желанию",
    "other_job": "нашёл другую работу",
    "study": "учёба",
    "relocation": "переезд в другой город",
    "health": "по состоянию здоровья",
    "family": "семейные обстоятельства",
    "salary": "не устраивает зарплата / условия",
    "schedule": "не подходит график",
    "agreement": "по соглашению сторон",
    "probation": "не прошёл испытательный срок",
    "discipline": "нарушение дисциплины / прогулы",
    "no_contact": "не выходит на связь",
    "other": "другая причина",
}
SICK_KINDS = ("sick_leave", "staff_sick_leave")

# Чем открывают сканы и резюме. Исполняемое и архивы намеренно не пускаем.
ALLOWED_FILE_EXT = {
    ".pdf", ".jpg", ".jpeg", ".png", ".webp", ".heic",
    ".doc", ".docx", ".odt", ".rtf", ".txt",
}


def _kind_or_404(kind: str) -> dict[str, Any]:
    if kind not in KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Неизвестный тип заявки: {kind}")
    return KINDS[kind]


# ── Права ─────────────────────────────────────────────────────────────────


def require_crm_user(user: User = Depends(get_current_user)) -> User:
    """Раздел заявок доступен админам и менеджерам (промоутерам — нет)."""
    if user.role not in ("admin", "manager"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Раздел заявок недоступен")
    # Менеджеры — только РМ (и менеджер без должности): согласуют заявки промоутеров.
    if user.role == "manager" and user.position not in (None, "RM"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Раздел заявок недоступен")
    return user


def _can_create(user: User, kind: str) -> bool:
    """Кто заводит заявку в разделе «Заявки». С 22.10.2026 — только админы:
    РМ/БА заявки не создают, РМ лишь согласует заявки своих промоутеров
    (промоутер подаёт сам в приложении — /api/crm/my/requests)."""
    if kind in SCHEDULE_KINDS or kind in STAFF_KINDS:
        return False
    if kind == "dismissal":
        return user.role == "admin" or (user.role == "manager" and user.position in (None, "RM"))
    return user.role == "admin"


def _touch_promoter(user: User, promoter: DimPromoter, db: Session) -> bool:
    """Промоутер подаёт заявку только на себя; менеджер — по своему скоупу."""
    if user.role == "promoter":
        return promoter.user_id == user.id
    return _can_touch_promoter(user, promoter, db)


def _inbox_cond(user: User):
    """Текущий шаг — мой; у админа ещё и шаги «любой администратор»."""
    cond = CrmRequestStep.approver_user_id == user.id
    if user.role == "admin":
        cond = or_(cond, CrmRequestStep.approver_name == "Любой администратор")
    return cond


def _is_approver_of(user: User, req: CrmRequest) -> bool:
    return any(s.approver_user_id == user.id for s in req.steps)


def _can_view(user: User, req: CrmRequest, db: Session) -> bool:
    """Видят: автор, любой согласующий этой заявки, админ и — пока заявка ещё
    не отправлена — люди из настроенной цепочки её типа (чтобы черновик не
    выпадал из поля зрения тех, кому его потом согласовывать)."""
    if user.role == "admin" or req.author_id == user.id:
        return True
    if _is_approver_of(user, req):
        return True
    if not req.steps:
        return db.execute(
            select(CrmApprover.id).where(
                CrmApprover.kind == req.kind, CrmApprover.user_id == user.id
            )
        ).first() is not None
    return False


def _my_turn(user: User, req: CrmRequest) -> bool:
    """Ждёт ли заявка решения именно этого человека."""
    if req.status != "pending" or req.current_position is None:
        return False
    step = _current_step(req)
    if step is not None and _is_any_admin_step(req, step) and user.role == "admin":
        return True
    return step is not None and step.approver_user_id == user.id


def _is_any_admin_step(req: CrmRequest, step: CrmRequestStep) -> bool:
    """Шаг «любой администратор» (заявки промоутера): решает любой админ."""
    return step.approver_name == "Любой администратор" and bool(KINDS.get(req.kind, {}).get("rm_first"))


def _current_step(req: CrmRequest) -> CrmRequestStep | None:
    if req.current_position is None:
        return None
    for s in req.steps:
        if s.position == req.current_position:
            return s
    return None


def _user_label(u: User | None) -> str:
    if u is None:
        return "—"
    return (u.full_name or u.email or u.phone or f"user #{u.id}").strip()


# ── Схемы ответов ─────────────────────────────────────────────────────────


class KindOut(BaseModel):
    key: str
    label: str
    can_create: bool
    approvers: list[str]  # имена по порядку — показываем маршрут в форме


class MetaOut(BaseModel):
    is_admin: bool
    kinds: list[KindOut]
    inbox_count: int  # сколько заявок ждёт решения этого пользователя
    channels: list[str]
    promoter_types: list[str]
    file_kinds: dict[str, str]  # тип документа → подпись
    max_file_mb: int


class ShopOption(BaseModel):
    id: int
    name: str
    channel: str
    region: str | None
    city: str | None


class PromoterOption(BaseModel):
    """Промоутер для селекта в заявке об отсутствии."""

    id: int
    full_name: str
    channel: str
    shop_name: str | None
    region: str | None
    city: str | None


class StepOut(BaseModel):
    position: int
    approver_user_id: int
    approver_name: str | None
    status: str  # pending | approved | rejected
    is_current: bool
    comment: str | None
    decided_at: datetime | None
    decided_by_name: str | None


class EventOut(BaseModel):
    id: int
    kind: str
    user_name: str | None
    text: str | None
    created_at: datetime


class FileOut(BaseModel):
    id: int
    kind: str
    kind_label: str
    original_name: str
    size_bytes: int
    uploaded_by_name: str | None
    uploaded_at: datetime
    can_delete: bool


class RequestRow(BaseModel):
    id: int
    kind: str
    kind_label: str
    status: str
    title: str
    author_id: int
    author_name: str
    channel: str | None
    region: str | None
    city: str | None
    shop_name: str | None
    waiting_for: str | None  # имя согласующего, чьего решения ждём
    my_turn: bool
    steps_done: int
    steps_total: int
    files_count: int
    created_at: datetime
    submitted_at: datetime | None
    decided_at: datetime | None
    # Суть одной строкой для списка: даты/период/часы (16.11.2026).
    brief: str | None = None
    # С какого момента заявка ждёт текущего согласующего — для «ждёт 2 дня».
    waiting_since: datetime | None = None


class RequestDetail(RequestRow):
    payload: dict
    summary: list[tuple[str, str]] = []
    steps: list[StepOut]
    events: list[EventOut]
    files: list[FileOut]
    result_promoter_id: int | None
    can_edit: bool
    can_submit: bool
    can_decide: bool
    can_cancel: bool
    can_upload: bool
    # Вернуть на доработку можно, только если автор сам правит заявку (админ).
    # Заявку промоутера/БА отклоняют с причиной — они подают новую.
    can_return: bool = False


class RequestCreate(BaseModel):
    kind: str
    payload: dict
    # true — сразу отправить на согласование, false — сохранить черновиком.
    submit: bool = False


class RequestUpdate(BaseModel):
    payload: dict


class DecisionPayload(BaseModel):
    # approve — согласовать, reject — отклонить, return — вернуть на доработку.
    decision: str = Field(pattern="^(approve|reject|return)$")
    comment: str | None = None


class CommentPayload(BaseModel):
    text: str = Field(min_length=1)


class ApproverOut(BaseModel):
    user_id: int
    name: str
    email: str | None
    role: str


class ApproversUpdate(BaseModel):
    kind: str
    user_ids: list[int]  # порядок = порядок согласования


# ── Сборка ответов ────────────────────────────────────────────────────────


def _shop_name(db: Session, shop_id: int | None) -> str | None:
    if not shop_id:
        return None
    shop = db.get(DimShop, shop_id)
    return shop.name if shop else None


def _brief(req: CrmRequest) -> str | None:
    """Суть заявки одной строкой — чтобы решать прямо из списка, не открывая карточку."""
    p = dict(req.payload or {})
    try:
        d = lambda k: date.fromisoformat(p[k]).strftime("%d.%m") if p.get(k) else None  # noqa: E731
        if req.kind == "day_off_change":
            return f"выходной {d('off_date')}" + (f", работает {d('work_date')}" if p.get("work_date") else "")
        if req.kind == "schedule_change":
            return f"{d('day')}, {p.get('start_time')}–{p.get('end_time')}"
        if req.kind == "dismissal":
            return f"последний день {d('last_day')}" + (" · уволен" if p.get("applied_at") else "")
        if p.get("date_from") and p.get("date_to"):
            n = (date.fromisoformat(p["date_to"]) - date.fromisoformat(p["date_from"])).days + 1
            return f"{d('date_from')}–{d('date_to')} ({n} дн.)" + (" · закрыт" if p.get("closed_at") else "")
        if p.get("date_from") and req.kind in SICK_KINDS:
            return f"с {d('date_from')} · открыт"
        if req.kind == "hire_promoter" and p.get("start_date"):
            return f"выход {d('start_date')}"
    except (ValueError, TypeError):
        return None
    return None


def _waiting_since(req: CrmRequest) -> datetime | None:
    if req.status != "pending" or req.current_position is None:
        return None
    prev = [s.decided_at for s in req.steps if s.position < req.current_position and s.decided_at]
    return max(prev) if prev else req.submitted_at


def _row(req: CrmRequest, user: User, db: Session) -> RequestRow:
    author = db.get(User, req.author_id)
    cur = _current_step(req)
    return RequestRow(
        id=req.id,
        kind=req.kind,
        kind_label=KINDS.get(req.kind, {}).get("label", req.kind),
        status=req.status,
        title=req.title,
        author_id=req.author_id,
        author_name=_user_label(author),
        channel=req.channel,
        region=req.region,
        city=req.city,
        shop_name=_shop_name(db, req.shop_id),
        waiting_for=cur.approver_name if cur else None,
        my_turn=_my_turn(user, req),
        steps_done=sum(1 for s in req.steps if s.status == "approved"),
        steps_total=len(req.steps),
        files_count=len(req.files),
        created_at=req.created_at,
        submitted_at=req.submitted_at,
        decided_at=req.decided_at,
        brief=_brief(req),
        waiting_since=_waiting_since(req),
    )


def _detail(req: CrmRequest, user: User, db: Session) -> RequestDetail:
    base = _row(req, user, db).model_dump()
    is_author = req.author_id == user.id
    is_admin = user.role == "admin"
    steps = [
        StepOut(
            position=s.position,
            approver_user_id=s.approver_user_id,
            approver_name=s.approver_name,
            status=s.status,
            is_current=(req.status == "pending" and s.position == req.current_position),
            comment=s.comment,
            decided_at=s.decided_at,
            decided_by_name=(
                _user_label(db.get(User, s.decided_by_id))
                if s.decided_by_id and s.decided_by_id != s.approver_user_id
                else None
            ),
        )
        for s in sorted(req.steps, key=lambda s: s.position)
    ]
    return RequestDetail(
        **base,
        payload=dict(req.payload or {}),
        summary=_summary(req, db),
        steps=steps,
        events=[
            EventOut(
                id=e.id, kind=e.kind, user_name=e.user_name, text=e.text,
                created_at=e.created_at,
            )
            for e in sorted(req.events, key=lambda e: e.id)
        ],
        files=[
            FileOut(
                id=f.id,
                kind=f.kind,
                kind_label=FILE_KINDS.get(f.kind, f.kind),
                original_name=f.original_name,
                size_bytes=f.size_bytes,
                uploaded_by_name=f.uploaded_by_name,
                uploaded_at=f.uploaded_at,
                can_delete=_can_upload(user, req) and (
                    is_admin or f.uploaded_by_id == user.id
                ),
            )
            for f in sorted(req.files, key=lambda f: f.id)
        ],
        result_promoter_id=req.result_promoter_id,
        can_edit=req.status == "draft" and (is_author or is_admin),
        can_submit=req.status == "draft" and (is_author or is_admin),
        can_decide=req.status == "pending" and (_my_turn(user, req) or is_admin),
        can_cancel=req.status in ("draft", "pending") and (is_author or is_admin),
        can_upload=_can_upload(user, req),
        can_return=_can_return(req, db),
    )


def _summary(req: CrmRequest, db: Session) -> list[tuple[str, str]]:
    """Человеческие строки заявки для карточки и писем (графиковые типы и отсутствия)."""
    p = dict(req.payload or {})
    out: list[tuple[str, str]] = []
    if p.get("promoter_id"):
        pr = db.get(DimPromoter, int(p["promoter_id"]))
        if pr:
            out.append(("Промоутер", pr.full_name))
            from app.services.schedule import week_text
            txt, why = week_text(db, pr, date.today())
            out.append(("Текущий график", f"{txt} ({why})"))
    dd = lambda k: date.fromisoformat(p[k]).strftime("%d.%m.%Y") if p.get(k) else "—"  # noqa: E731
    if req.kind == "day_off_change":
        out += [("Новый выходной", dd("off_date")), ("Работает вместо", dd("work_date") if p.get("work_date") else "—")]
    elif req.kind == "schedule_change":
        out += [("Дата", dd("day")), ("Часы в этот день", f"{p.get('start_time')}–{p.get('end_time')}")]
    elif req.kind == "dismissal":
        out += [("Последний рабочий день", dd("last_day")),
                ("Причина", DISMISS_REASONS.get(p.get("reason") or "own", "—"))]
        if p.get("applied_at"):
            out.append(("Уволен в системе", _fmt_dt(p["applied_at"])))
    elif req.kind in LEAVE_KINDS:
        out += [("Период", _period_text(p))]
    elif req.kind in STAFF_KINDS:
        staff = db.get(User, int(p["user_id"])) if p.get("user_id") else None
        if staff:
            out.append(("Сотрудник", _user_label(staff) + (f" ({staff.position})" if staff.position else "")))
            regs = sorted(r.region for r in staff.regions)
            if regs:
                out.append(("Регион", ", ".join(regs)))
        out += [("Вид", KINDS[req.kind]["short"]), ("Период", _period_text(p))]
        if p.get("replacement"):
            out.append(("Кто подменяет", str(p["replacement"])))
    if p.get("comment"):
        out.append(("Комментарий", str(p["comment"])))
    if p.get("closed_at"):
        out.append(("Больничный закрыт", f"{_fmt_dt(p['closed_at'])} · {p.get('closed_by') or ''}".strip(" ·")))
    return out


def _period_text(p: dict) -> str:
    """«01.11.2026 – 05.11.2026 (5 дн.)» или «с 01.11.2026 — открыт»."""
    if not p.get("date_from"):
        return "—"
    d_from = date.fromisoformat(p["date_from"])
    if not p.get("date_to"):
        return f"с {d_from:%d.%m.%Y} — открыт (дата окончания — при закрытии)"
    d_to = date.fromisoformat(p["date_to"])
    return f"{d_from:%d.%m.%Y} – {d_to:%d.%m.%Y} ({(d_to - d_from).days + 1} дн.)"


def _fmt_dt(v: datetime | str | None) -> str:
    """Дата-время по Алматы для карточки и писем."""
    if not v:
        return "—"
    from zoneinfo import ZoneInfo
    dt = datetime.fromisoformat(v) if isinstance(v, str) else v
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(ZoneInfo("Asia/Almaty")).strftime("%d.%m.%Y %H:%M")


def _can_return(req: CrmRequest, db: Session) -> bool:
    if req.kind in STAFF_KINDS or req.kind == "dismissal":
        return False
    author = db.get(User, req.author_id)
    return not (author and author.role == "promoter")


def _can_upload(user: User, req: CrmRequest) -> bool:
    """Пока заявка живая (черновик или на согласовании), документы может
    доложить любой её участник: автор — по своей инициативе, согласующий —
    когда сам просит справку. По закрытой заявке вложения не меняем."""
    if req.status not in ("draft", "pending"):
        return False
    return user.role == "admin" or req.author_id == user.id or _is_approver_of(user, req)


def _event(
    db: Session, req: CrmRequest, kind: str, user: User | None, text: str | None = None
) -> None:
    db.add(CrmRequestEvent(
        request_id=req.id,
        kind=kind,
        user_id=user.id if user else None,
        user_name=_user_label(user) if user else None,
        text=text,
    ))


# ── Письма ────────────────────────────────────────────────────────────────


def _request_url(req_id: int) -> str:
    return f"{settings.app_base_url.rstrip('/')}/app/crm/{req_id}"


def _mail_html(heading: str, req: CrmRequest, lines: list[str], cta: str, url: str | None = None) -> str:
    rows = "".join(
        f'<tr><td style="padding:4px 12px 4px 0;color:#6b7280;white-space:nowrap">{k}</td>'
        f'<td style="padding:4px 0;color:#111827">{v}</td></tr>'
        for k, v in _mail_fields(req)
    )
    body = "".join(f'<p style="margin:8px 0;color:#374151">{t}</p>' for t in lines)
    return f"""\
<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px">
  <h2 style="margin:0 0 12px;font-size:18px;color:#111827">{heading}</h2>
  {body}
  <table style="border-collapse:collapse;margin:12px 0">{rows}</table>
  <p style="margin:16px 0">
    <a href="{url or _request_url(req.id)}"
       style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;
              padding:10px 18px;border-radius:8px">{cta}</a>
  </p>
  <p style="margin:16px 0 0;color:#9ca3af;font-size:12px">
    FieldOps · заявка №{req.id}
  </p>
</div>"""


def _mail_fields(req: CrmRequest) -> list[tuple[str, str]]:
    p = dict(req.payload or {})
    out: list[tuple[str, str]] = [
        ("Тип", KINDS.get(req.kind, {}).get("label", req.kind)),
        ("Заявка", req.title),
    ]
    if req.kind == "hire_promoter":
        out += [
            ("Канал", str(req.channel or "—")),
            ("Город", str(req.city or "—")),
            ("Дата выхода", str(p.get("start_date") or "—")),
            ("Оклад", f"{p['salary']:,.0f} ₸".replace(",", " ") if p.get("salary") else "—"),
        ]
    if req.files:
        out.append((
            "Документы",
            ", ".join(f"{FILE_KINDS.get(f.kind, f.kind)} ({f.original_name})"
                      for f in req.files),
        ))
    return out


def _send_mail_safe(to: list[str], subject: str, html: str,
                    attachments: list[Attachment] | None = None) -> None:
    """Письмо не должно ронять запрос: SMTP может быть не настроен/недоступен."""
    to = [a for a in to if a]
    if not to:
        return
    try:
        send_email(to, subject, html, from_name="FieldOps", attachments=attachments)
    except Exception as e:  # noqa: BLE001
        log.warning("CRM: письмо не отправлено (%s): %r", ", ".join(to), e)


def _notify_current_approver(bg: BackgroundTasks, req: CrmRequest, db: Session) -> None:
    step = _current_step(req)
    if not step:
        return
    author = db.get(User, req.author_id)
    html = _mail_html(
        "Заявка ждёт вашего согласования",
        req,
        [
            f"<b>{_user_label(author)}</b> отправил(а) заявку «{req.title}».",
            f"Ваш шаг — {step.position + 1}-й из {len(req.steps)}.",
        ],
        "Открыть заявку",
    )
    to = [step.approver_email or ""]
    if _is_any_admin_step(req, step):
        to = [u.email for u in db.execute(select(User).where(
            User.role == "admin", User.is_active.is_(True), User.email.is_not(None))).scalars()]
        skip = {e.strip().lower() for e in settings.crm_mail_exclude.split(",") if e.strip()}
        to = [e for e in to if e.lower() not in skip]
    bg.add_task(
        _send_mail_safe,
        to,
        f"Заявка №{req.id} · {req.title} · нужно ваше согласование",
        html,
    )


def _notify_author(
    bg: BackgroundTasks, req: CrmRequest, db: Session, heading: str, lines: list[str]
) -> None:
    author = db.get(User, req.author_id)
    if not author or not author.email:
        return
    # БА в раздел «Заявки» не пускают — ему ссылка на свои заявки.
    url = f"{settings.app_base_url.rstrip('/')}/app/my-requests" if req.kind in STAFF_KINDS else None
    html = _mail_html(heading, req, lines, "Открыть заявку", url)
    bg.add_task(
        _send_mail_safe, [author.email], f"Заявка №{req.id} · {heading}", html
    )


# Вложения в письмо HR: Gmail режет письма больше 25 МБ — берём файлы, пока
# суммарно влезает, остальное — ссылкой на заявку.
HR_MAIL_MAX_BYTES = 18 * 1024 * 1024


def _esc(t: object) -> str:
    return str(t).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _notify_hr(bg: BackgroundTasks, req: CrmRequest, db: Session) -> None:
    """Итог по заявке для кадров (crm_hr_emails): кто, что, период, кто и когда
    согласовал, плюс сами заявления/справки вложениями. Отпуск / БС / перенос —
    после финального «да»; больничный — когда он одобрен РМ и закрыт справкой."""
    to = [e.strip() for e in settings.crm_hr_emails.split(",") if e.strip()]
    if not to:
        return
    p = dict(req.payload or {})
    # JMKT (штатные) кадры agency не ведут — им письма по таким промоутерам не нужны.
    if p.get("promoter_id"):
        pr0 = db.get(DimPromoter, int(p["promoter_id"]))
        if pr0 is not None and pr0.promoter_type == "JMKT":
            return
    author = db.get(User, req.author_id)
    label = KINDS.get(req.kind, {}).get("label", req.kind)
    sick = req.kind in SICK_KINDS
    rows: list[tuple[str, str]] = [("Тип", label)]
    who = None
    if p.get("promoter_id"):
        pr = db.get(DimPromoter, int(p["promoter_id"]))
        who = pr.full_name if pr else None
        if who:
            rows.append(("Промоутер", who))
        shop = _shop_name(db, req.shop_id)
        if shop:
            rows.append(("Магазин", shop))
        if req.city or req.region:
            rows.append(("Город / регион", " · ".join(x for x in (req.city, req.region) if x)))
    elif p.get("user_id"):
        st = db.get(User, int(p["user_id"]))
        if st:
            who = _user_label(st)
            rows.append(("Сотрудник", who + (f" ({st.position})" if st.position else "")))
            regs = sorted(r.region for r in st.regions)
            if regs:
                rows.append(("Регион", ", ".join(regs)))
    if req.kind == "day_off_change":
        dd = lambda k: date.fromisoformat(p[k]).strftime("%d.%m.%Y") if p.get(k) else "—"  # noqa: E731
        rows += [("Новый выходной", dd("off_date")), ("Работает вместо", dd("work_date"))]
    elif req.kind == "dismissal":
        rows += [("Последний рабочий день", date.fromisoformat(p["last_day"]).strftime("%d.%m.%Y")),
                 ("Причина", DISMISS_REASONS.get(p.get("reason") or "own", "—"))]
    elif p.get("date_from"):
        rows.append(("Период", _period_text(p)))
    if p.get("replacement"):
        rows.append(("Кто подменяет", str(p["replacement"])))
    if p.get("comment"):
        rows.append(("Комментарий", str(p["comment"])))
    rows.append(("Подал(а)", f"{_user_label(author)} · {_fmt_dt(req.submitted_at or req.created_at)}"))
    for st_ in sorted(req.steps, key=lambda x: x.position):
        verdict = {"approved": "согласовал(а)", "rejected": "отклонил(а)"}.get(st_.status, "ждёт решения")
        by = ""
        if st_.decided_by_id and st_.decided_by_id != st_.approver_user_id:
            by = f" (решение внёс {_user_label(db.get(User, st_.decided_by_id))})"
        when = _fmt_dt(st_.decided_at) if st_.decided_at else ""
        line = f"{st_.approver_name or '—'} — {verdict} {when}{by}".strip()
        if st_.comment:
            line += f" · «{st_.comment}»"
        rows.append((f"Согласование {st_.position + 1}", line))
    if sick and p.get("closed_at"):
        rows.append(("Больничный закрыт", f"{_fmt_dt(p['closed_at'])} · {p.get('closed_by') or '—'}"))

    atts: list[Attachment] = []
    skipped: list[str] = []
    total = 0
    for f in sorted(req.files, key=lambda x: x.id):
        name = f"{FILE_KINDS.get(f.kind, f.kind)} — {f.original_name}"
        try:
            data = doc_storage.full_path(f.storage_key).read_bytes()
        except Exception:  # noqa: BLE001
            skipped.append(name)
            continue
        if total + len(data) > HR_MAIL_MAX_BYTES:
            skipped.append(name)
            continue
        total += len(data)
        mt, _, sub = (f.content_type or "application/octet-stream").partition("/")
        atts.append(Attachment(f.original_name, data, mt or "application", sub or "octet-stream"))
    rows.append(("Документы", ", ".join(
        f"{FILE_KINDS.get(f.kind, f.kind)} ({f.original_name})" for f in req.files) or "—"))

    table = "".join(
        f'<tr><td style="padding:4px 12px 4px 0;color:#6b7280;white-space:nowrap;vertical-align:top">{_esc(k)}</td>'
        f'<td style="padding:4px 0;color:#111827">{_esc(v)}</td></tr>' for k, v in rows)
    heading = (f"Больничный закрыт: {who or req.title}" if sick
               else f"Согласовано: {label} — {who or req.title}")
    note = (f'<p style="margin:8px 0;color:#b45309">Не вложено (слишком большие или недоступны), '
            f'смотрите в заявке: {_esc(", ".join(skipped))}</p>' if skipped else "")
    html = f"""\
<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px">
  <h2 style="margin:0 0 12px;font-size:18px;color:#111827">{_esc(heading)}</h2>
  <table style="border-collapse:collapse;margin:12px 0">{table}</table>
  {note}
  <p style="margin:16px 0 0;color:#9ca3af;font-size:12px">FieldOps · заявка №{req.id} ·
    документы во вложении</p>
</div>"""
    bg.add_task(_send_mail_safe, to, f"Заявка №{req.id} · {heading}", html, atts)
    _event(db, req, "hr_notified", None, f"Письмо в кадры: {', '.join(to)}")
    db.commit()


# ── Мета и справочники ────────────────────────────────────────────────────


@router.get("/meta", response_model=MetaOut)
def meta(
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> MetaOut:
    kinds: list[KindOut] = []
    for key, cfg in KINDS.items():
        chain = db.execute(
            select(CrmApprover, User)
            .join(User, User.id == CrmApprover.user_id)
            .where(CrmApprover.kind == key)
            .order_by(CrmApprover.position)
        ).all()
        if not chain and cfg.get("chain_from") and not cfg.get("staff"):
            chain = db.execute(
                select(CrmApprover, User)
                .join(User, User.id == CrmApprover.user_id)
                .where(CrmApprover.kind == cfg["chain_from"])
                .order_by(CrmApprover.position)
            ).all()
            names = ["РМ промоутера"] + (["Любой администратор"] if any(u.role == "admin" for _, u in chain) else [])
        else:
            names = [_user_label(u) for _, u in chain]
        kinds.append(KindOut(
            key=key,
            label=cfg["label"],
            can_create=_can_create(user, key),
            approvers=names,
        ))
    inbox = db.execute(
        select(func.count(CrmRequest.id))
        .join(CrmRequestStep, CrmRequestStep.request_id == CrmRequest.id)
        .where(
            CrmRequest.status == "pending",
            CrmRequestStep.position == CrmRequest.current_position,
            _inbox_cond(user),
        )
    ).scalar() or 0
    return MetaOut(
        is_admin=user.role == "admin",
        kinds=kinds,
        inbox_count=int(inbox),
        channels=list(PROMOTER_CHANNELS),
        promoter_types=["SMKT", "JMKT"],
        file_kinds=dict(FILE_KINDS),
        max_file_mb=settings.crm_max_file_mb,
    )


@router.get("/shops", response_model=list[ShopOption])
def list_shops(
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
    channel: str | None = None,
    q: str | None = None,
) -> list[ShopOption]:
    """Магазины в скоупе автора заявки (те же правила, что в /app/promoter-mgmt)."""
    sel = select(DimShop).where(DimShop.type.is_distinct_from("Online"))
    if channel:
        sel = sel.where(DimShop.channel == channel)
    if q:
        sel = sel.where(DimShop.name.ilike(f"%{q}%"))
    if user.role != "admin":
        ch, rg, city = _scope(user)
        if not ch or not rg:
            return []
        sel = sel.where(DimShop.channel.in_(ch), DimShop.region.in_(rg))
        if city:
            sel = sel.where(DimShop.city.in_(city))
    sel = sel.order_by(DimShop.channel, DimShop.name).limit(1000)
    shops = list(db.execute(sel).scalars().all())
    return [
        ShopOption(id=s.id, name=display, channel=s.channel, region=s.region, city=s.city)
        for s, display in _shop_display_options(shops)
    ]


@router.get("/promoters", response_model=list[PromoterOption])
def list_promoters(
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
    q: str | None = None,
) -> list[PromoterOption]:
    """Действующие промоутеры в скоупе автора — для заявок об отсутствии.

    Отдельно от /api/promoter-mgmt/promoters: тот эндпоинт требует права вести
    реестр, а отпуск оформляет любой менеджер по своим людям.
    """
    sel = select(DimPromoter).where(DimPromoter.is_active.is_(True))
    if q:
        sel = sel.where(DimPromoter.full_name.ilike(f"%{q}%"))
    sel = sel.order_by(DimPromoter.full_name).limit(1000)
    out: list[PromoterOption] = []
    for p in db.execute(sel).scalars().all():
        if not _can_touch_promoter(user, p, db):
            continue
        shop = _promoter_shop(p, db)
        out.append(PromoterOption(
            id=p.id,
            full_name=p.full_name,
            channel=p.channel,
            shop_name=shop.name if shop else None,
            region=shop.region if shop else p.lms_region,
            city=shop.city if shop else p.lms_city,
        ))
    return out


# ── Цепочка согласования (настройка админом) ──────────────────────────────


@router.get("/approvers", response_model=list[ApproverOut])
def get_approvers(
    kind: str = Query(...),
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> list[ApproverOut]:
    _kind_or_404(kind)
    rows = db.execute(
        select(CrmApprover, User)
        .join(User, User.id == CrmApprover.user_id)
        .where(CrmApprover.kind == kind)
        .order_by(CrmApprover.position)
    ).all()
    return [
        ApproverOut(user_id=u.id, name=_user_label(u), email=u.email, role=u.role)
        for _, u in rows
    ]


@router.get("/approver-options", response_model=list[ApproverOut])
def approver_options(
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> list[ApproverOut]:
    """Кого можно поставить согласующим: активные админы и менеджеры."""
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Только админ настраивает маршрут")
    users = db.execute(
        select(User)
        .where(User.is_active.is_(True), User.role.in_(["admin", "manager"]))
        .order_by(User.full_name, User.email)
    ).scalars().all()
    return [
        ApproverOut(user_id=u.id, name=_user_label(u), email=u.email, role=u.role)
        for u in users
    ]


@router.put("/approvers", response_model=list[ApproverOut])
def set_approvers(
    payload: ApproversUpdate,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> list[ApproverOut]:
    """Заменяет цепочку согласования целиком. Уже запущенные заявки не трогает —
    у них своя копия шагов."""
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Только админ настраивает маршрут")
    _kind_or_404(payload.kind)
    seen: list[int] = []
    for uid in payload.user_ids:
        if uid in seen:
            continue
        u = db.get(User, uid)
        if not u or not u.is_active:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Пользователь #{uid} не найден или неактивен",
            )
        if not u.email:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"У «{_user_label(u)}» нет почты — уведомление о заявке не дойдёт",
            )
        seen.append(uid)
    db.execute(
        CrmApprover.__table__.delete().where(CrmApprover.kind == payload.kind)
    )
    for pos, uid in enumerate(seen):
        db.add(CrmApprover(kind=payload.kind, position=pos, user_id=uid))
    db.commit()
    return get_approvers(kind=payload.kind, user=user, db=db)


# ── Заявки ────────────────────────────────────────────────────────────────


@router.get("/requests", response_model=list[RequestRow])
def list_requests(
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
    box: str = Query("all", pattern="^(mine|inbox|all)$"),
    kind: str | None = None,
    status_filter: str | None = Query(None, alias="status"),
) -> list[RequestRow]:
    """box: mine — мои заявки; inbox — ждут моего решения; all — всё, что мне видно."""
    sel = select(CrmRequest).order_by(CrmRequest.id.desc())
    if kind:
        sel = sel.where(CrmRequest.kind == kind)
    if status_filter:
        sel = sel.where(CrmRequest.status == status_filter)

    if box == "mine":
        sel = sel.where(CrmRequest.author_id == user.id)
    elif box == "inbox":
        sel = (
            sel.join(CrmRequestStep, CrmRequestStep.request_id == CrmRequest.id)
            .where(
                CrmRequest.status == "pending",
                CrmRequestStep.position == CrmRequest.current_position,
                _inbox_cond(user),
            )
        )
    elif user.role != "admin":
        # Всё видимое: свои + те, где я в цепочке (в т.ч. будущие черновики моих типов).
        my_kinds = db.execute(
            select(CrmApprover.kind).where(CrmApprover.user_id == user.id)
        ).scalars().all()
        cond = [
            CrmRequest.author_id == user.id,
            CrmRequest.id.in_(
                select(CrmRequestStep.request_id).where(
                    CrmRequestStep.approver_user_id == user.id
                )
            ),
        ]
        if my_kinds:
            cond.append(
                (CrmRequest.status == "draft") & CrmRequest.kind.in_(list(my_kinds))
            )
        sel = sel.where(or_(*cond))

    requests = db.execute(sel.limit(500)).scalars().unique().all()
    return [_row(r, user, db) for r in requests]


@router.get("/requests/{request_id}", response_model=RequestDetail)
def get_request(
    request_id: int,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if not _can_view(user, req, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Заявка вам недоступна")
    return _detail(req, user, db)


# Человеческие имена полей заявки — для сообщений об ошибках ввода.
FIELD_LABELS: dict[str, str] = {
    "full_name": "ФИО",
    "phone": "Телефон",
    "email": "Email",
    "iin": "ИИН",
    "birth_date": "Дата рождения",
    "channel": "Канал",
    "promoter_type": "Тип",
    "shop_id": "Магазин",
    "start_date": "Дата выхода",
    "weekly_dayoff": "Выходной день",
    "work_schedule": "График работы",
    "salary": "Оклад",
    "comment": "Комментарий",
}


def _humanize_validation(e: ValidationError) -> str:
    """Ошибки pydantic → одна русская строка для тоста на фронте.

    payload заявки валидируется вручную (схема зависит от типа), поэтому
    ValidationError сюда прилетает как обычное исключение — без перевода это
    было бы 500 вместо внятного «Телефон: не длиннее 20 символов».
    """
    parts: list[str] = []
    for err in e.errors():
        loc = ".".join(str(x) for x in err["loc"]) or "поле"
        label = FIELD_LABELS.get(loc, loc)
        ctx = err.get("ctx") or {}
        t = err["type"]
        if t == "string_too_long":
            msg = f"не длиннее {ctx.get('max_length')} символов"
        elif t in ("string_too_short", "too_short"):
            msg = f"не короче {ctx.get('min_length', ctx.get('min_length', 2))} символов"
        elif t == "missing":
            msg = "заполните поле"
        elif t == "string_pattern_mismatch":
            msg = "недопустимое значение"
        elif t == "greater_than_equal":
            msg = f"не меньше {ctx.get('ge')}"
        elif t == "less_than_equal":
            msg = f"не больше {ctx.get('le')}"
        elif t.endswith("_parsing") or t.endswith("_type"):
            msg = "неверный формат"
        else:
            msg = err.get("msg", "неверное значение")
        parts.append(f"{label}: {msg}")
    return "; ".join(parts)


def _validate_payload(kind: str, raw: dict, user: User, db: Session,
                      exclude_id: int | None = None) -> tuple[
    BaseModel, DimShop | None, str
]:
    """Проверяет payload схемой типа + доступность магазина. Возвращает
    (валидная модель, магазин, заголовок заявки)."""
    cfg = _kind_or_404(kind)
    try:
        model = cfg["schema"].model_validate(raw)
    except ValidationError as e:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, _humanize_validation(e)
        ) from e
    if kind == "hire_promoter":
        shop = db.get(DimShop, model.shop_id)
        if not shop:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Магазин не найден")
        if shop.channel != model.channel:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Канал промоутера ({model.channel}) не совпадает с каналом "
                f"магазина ({shop.channel})",
            )
        if not _can_touch_shop(user, shop):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Магазин вне вашего скоупа")
        return model, shop, f"{model.full_name.strip()} → {shop.name}"
    if kind in LEAVE_KINDS:
        promoter = db.get(DimPromoter, model.promoter_id)
        if not promoter:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
        if not _touch_promoter(user, promoter, db):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа"
            )
        _check_leave_dates(kind, model.date_from, model.date_to)
        shop = _promoter_shop(promoter, db)
        return model, shop, f"{promoter.full_name} · {_leave_title(model.date_from, model.date_to)}"
    if kind in SCHEDULE_KINDS:
        promoter = db.get(DimPromoter, model.promoter_id)
        if not promoter:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
        if not _touch_promoter(user, promoter, db):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")
        today = date.today()
        if kind == "day_off_change":
            for d in (model.off_date, model.work_date):
                if d is not None and not (today - timedelta(days=31) <= d <= today + timedelta(days=120)):
                    raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                                        "Дата слишком далеко — проверьте (не раньше месяца назад и не позже 4 месяцев вперёд)")
            if model.work_date == model.off_date:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Выходной и рабочий день совпадают")
            title = f"{promoter.full_name} · выходной {model.off_date:%d.%m}"
            if model.work_date:
                title += f" вместо {model.work_date:%d.%m}"
        else:
            st, en = model.start_time, model.end_time
            if st >= en:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Конец смены раньше начала")
            if not (today - timedelta(days=31) <= model.day <= today + timedelta(days=120)):
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                                    "Дата слишком далеко — проверьте (не раньше месяца назад и не позже 4 месяцев вперёд)")
            title = f"{promoter.full_name} · {model.day:%d.%m}: {st}–{en}"
        _schedule_month_check(db, promoter.id,
                              model.off_date if kind == "day_off_change" else model.day, exclude_id)
        return model, _promoter_shop(promoter, db), title
    if kind == "dismissal":
        promoter = db.get(DimPromoter, model.promoter_id)
        if not promoter:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
        if not _touch_promoter(user, promoter, db):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")
        if not promoter.is_active:
            raise HTTPException(status.HTTP_409_CONFLICT, "Промоутер уже уволен")
        if model.reason == "other" and not (model.comment or "").strip():
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "«Другая причина» — опишите её в комментарии")
        today = date.today()
        if not (today - timedelta(days=14) <= model.last_day <= today + timedelta(days=60)):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                                "Последний день — не раньше 2 недель назад и не позже 2 месяцев вперёд")
        dup = db.execute(select(CrmRequest.id).where(
            CrmRequest.kind == "dismissal", CrmRequest.id != (exclude_id or 0),
            CrmRequest.status.in_(("draft", "pending", "approved")),
            CrmRequest.payload["promoter_id"].as_integer() == promoter.id,
        )).scalars().first()
        if dup:
            raise HTTPException(status.HTTP_409_CONFLICT, f"По этому промоутеру уже есть заявка на увольнение №{dup}")
        return model, _promoter_shop(promoter, db), f"{promoter.full_name} · последний день {model.last_day:%d.%m.%Y}"
    if kind in STAFF_KINDS:
        staff = db.get(User, model.user_id)
        if not staff:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Сотрудник не найден")
        if staff.id != user.id and user.role != "admin":
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Заявку подают только на себя")
        _check_leave_dates(kind, model.date_from, model.date_to)
        return model, None, f"{_user_label(staff)} · {_leave_title(model.date_from, model.date_to)}"
    raise HTTPException(status.HTTP_404_NOT_FOUND, f"Неизвестный тип заявки: {kind}")


def _check_leave_dates(kind: str, d_from: date, d_to: date | None) -> None:
    if d_to is None:
        if kind not in SICK_KINDS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Укажите дату окончания")
        if d_from > date.today() + timedelta(days=7):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                                "Больничный открывают с даты, когда заболели, — проверьте дату")
        return
    if d_to < d_from:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Дата окончания раньше даты начала")
    days = (d_to - d_from).days + 1
    if days > MAX_LEAVE_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            f"{days} дней одной заявкой — проверьте даты (максимум {MAX_LEAVE_DAYS})")


def _leave_title(d_from: date, d_to: date | None) -> str:
    if d_to is None:
        return f"с {d_from:%d.%m.%Y} (открыт)"
    return f"{d_from:%d.%m}–{d_to:%d.%m.%Y} ({(d_to - d_from).days + 1} дн.)"


def _staff_rm(db: Session, staff: User) -> User | None:
    """РМ сотрудника: активный RM с наибольшим пересечением регионов (при равенстве —
    городов). Пересечения нет — None, заявка пойдёт сразу по цепочке типа."""
    regions = {r.region for r in staff.regions}
    cities = {c.city for c in staff.cities}
    best, best_key = None, (0, 0)
    for u in db.execute(select(User).where(User.is_active.is_(True), User.role == "manager",
                                           User.position == "RM", User.id != staff.id)
                        .order_by(User.id)).scalars():
        key = (len(regions & {r.region for r in u.regions}), len(cities & {c.city for c in u.cities}))
        if key[0] and key > best_key:
            best, best_key = u, key
    return best


def _promoter_rm(db: Session, promoter_id: int) -> User | None:
    """РМ промоутера: активный RM, чей скоуп (регион/город) накрывает магазин
    промоутера. Несколько подходящих — берём того, у кого скоуп уже (с городом)."""
    from app.services import lms_core as core

    promoter = db.get(DimPromoter, promoter_id)
    shop = _promoter_shop(promoter, db) if promoter else None
    if shop is None:
        return None
    v = core.Viewer(user_id=0, is_staff=False, channels={shop.channel} if shop.channel else set(),
                    regions={shop.region} if shop.region else set(), cities={shop.city} if shop.city else set())
    best = None
    for u in db.execute(select(User).where(User.is_active.is_(True), User.role == "manager",
                                           User.position == "RM").order_by(User.id)).scalars():
        mv = core.viewer_for(u, db)
        if not (mv.regions or mv.cities) or not core.sees_promoter(u, mv, v):
            continue
        if best is None or (mv.cities and not best[1].cities):
            best = (u, mv)
    return best[0] if best else None


def _route_preview(db: Session, kind: str, rm: User | None) -> list[str]:
    """Кто будет согласовывать заявку этого типа — те же правила, что в _start_route
    (только РМ для rm_only; РМ первым; админы цепочки — одним шагом)."""
    cfg = KINDS.get(kind, {})
    if cfg.get("rm_only") and rm is not None:
        return [_user_label(rm)]
    users: list[User] = []
    for key in (kind, cfg.get("chain_from")):
        if not key:
            continue
        users = list(db.execute(select(User).join(CrmApprover, CrmApprover.user_id == User.id)
                                .where(CrmApprover.kind == key, User.is_active.is_(True))
                                .order_by(CrmApprover.position)).scalars())
        if users:
            break
    out: list[str] = [_user_label(rm)] if rm is not None else []
    for u in users:
        if rm is not None and u.id == rm.id:
            continue
        name = "любой администратор" if u.role == "admin" and cfg.get("rm_first") else _user_label(u)
        if name not in out:
            out.append(name)
    return out


def _promoter_shop(promoter: DimPromoter, db: Session) -> DimShop | None:
    """Магазин, на котором промоутер сейчас числится — нужен только для снимка
    скоупа заявки (канал/регион/город) и фильтров в ленте."""
    cur = db.execute(
        select(PromoterAssignment)
        .where(
            PromoterAssignment.promoter_id == promoter.id,
            PromoterAssignment.valid_to.is_(None),
        )
        .order_by(PromoterAssignment.valid_from.desc())
    ).scalars().first()
    return db.get(DimShop, cur.shop_id) if cur and cur.shop_id else None


def _fill_from_payload(
    req: CrmRequest, model: BaseModel, shop: DimShop | None, title: str
) -> None:
    req.payload = model.model_dump(mode="json")
    req.title = title[:255]
    if shop is not None:
        req.shop_id = shop.id
        req.channel = shop.channel
        req.region = shop.region
        req.city = shop.city


def _wipe_steps(req: CrmRequest, db: Session) -> None:
    """Стирает шаги заявки (возврат на доработку / пересборка маршрута).
    Удаляем запросом, а не через relationship: иначе новые шаги той же позиции
    вставились бы до удаления старых и уперлись в uq_crm_step_request_pos."""
    db.execute(delete(CrmRequestStep).where(CrmRequestStep.request_id == req.id))
    db.expire(req, ["steps"])


def _start_route(req: CrmRequest, user: User, db: Session) -> None:
    """Снимает копию цепочки согласующих и ставит заявку на первый шаг."""
    chain = db.execute(
        select(CrmApprover, User)
        .join(User, User.id == CrmApprover.user_id)
        .where(CrmApprover.kind == req.kind)
        .order_by(CrmApprover.position)
    ).all()
    if not chain and KINDS.get(req.kind, {}).get("chain_from"):
        chain = db.execute(
            select(CrmApprover, User)
            .join(User, User.id == CrmApprover.user_id)
            .where(CrmApprover.kind == KINDS[req.kind]["chain_from"])
            .order_by(CrmApprover.position)
        ).all()
    chain = [(a, u) for a, u in chain if u.is_active]
    users = [u for _, u in chain]
    rm_only = bool(KINDS.get(req.kind, {}).get("rm_only"))
    if req.kind in STAFF_KINDS and (req.payload or {}).get("user_id"):
        staff = db.get(User, int(req.payload["user_id"]))
        rm = _staff_rm(db, staff) if staff else None
        if rm is not None and rm_only:
            users = [rm]  # только РМ; не нашёлся — идёт по цепочке типа
        elif rm is not None and rm.id != req.author_id and all(u.id != rm.id for u in users):
            users.insert(0, rm)
    if KINDS.get(req.kind, {}).get("rm_first") and (req.payload or {}).get("promoter_id"):
        rm = _promoter_rm(db, int(req.payload["promoter_id"]))
        if rm is not None and rm_only:
            users = [rm]  # только РМ (и когда заявку завёл он сам — одобряет одним шагом)
        # РМ сам завёл заявку или уже стоит в цепочке — второй раз не ставим.
        elif rm is not None and rm.id != req.author_id and all(u.id != rm.id for u in users):
            users.insert(0, rm)
    chain = [(None, u) for u in users]
    if not chain:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Для этого типа заявки не настроена цепочка согласования — "
            "обратитесь к админу платформы",
        )
    _wipe_steps(req, db)
    if KINDS.get(req.kind, {}).get("rm_first"):
        # Заявки промоутера: все админы цепочки — один шаг «любой администратор»
        # (решает первый, кто откроет; письмо уходит всем админам).
        users = [u for _, u in chain]
        first_admin = next((i for i, u in enumerate(users) if u.role == "admin"), None)
        if first_admin is not None:
            users = [u for i, u in enumerate(users) if u.role != "admin" or i == first_admin]
        chain = [(None, u) for u in users]
    for pos, (_, u) in enumerate(chain):
        any_admin = bool(KINDS.get(req.kind, {}).get("rm_first")) and u.role == "admin"
        db.add(CrmRequestStep(
            request_id=req.id,
            position=pos,
            approver_user_id=u.id,
            approver_name="Любой администратор" if any_admin else _user_label(u),
            approver_email=u.email,
            status="pending",
        ))
    req.status = "pending"
    req.current_position = 0
    req.submitted_at = datetime.now(timezone.utc)
    req.decided_at = None
    db.flush()
    db.refresh(req)


@router.post("/requests", response_model=RequestDetail, status_code=status.HTTP_201_CREATED)
def create_request(
    payload: RequestCreate,
    bg: BackgroundTasks,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    _kind_or_404(payload.kind)
    if not _can_create(user, payload.kind):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "У вас нет права заводить заявки этого типа"
        )
    model, shop, title = _validate_payload(payload.kind, payload.payload, user, db)

    req = CrmRequest(kind=payload.kind, status="draft", author_id=user.id, title=title,
                     payload={})
    _fill_from_payload(req, model, shop, title)
    db.add(req)
    db.flush()
    _event(db, req, "created", user)
    if payload.submit and payload.kind in STATEMENT_KINDS and payload.kind not in STATEMENT_OPTIONAL_IN_CRM:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            "Сначала сохраните черновик и приложите заявление, потом отправляйте")
    if payload.submit:
        _start_route(req, user, db)
        _event(db, req, "submitted", user, "Отправлена на согласование")
    db.commit()
    db.refresh(req)
    if payload.submit:
        _notify_current_approver(bg, req, db)
    return _detail(req, user, db)


@router.patch("/requests/{request_id}", response_model=RequestDetail)
def update_request(
    request_id: int,
    payload: RequestUpdate,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if req.status != "draft":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Править можно только черновик — отзовите заявку или дождитесь возврата",
        )
    if req.author_id != user.id and user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Это не ваша заявка")
    model, shop, title = _validate_payload(req.kind, payload.payload, user, db, exclude_id=req.id)
    _fill_from_payload(req, model, shop, title)
    _event(db, req, "updated", user)
    db.commit()
    db.refresh(req)
    return _detail(req, user, db)


@router.post("/requests/{request_id}/submit", response_model=RequestDetail)
def submit_request(
    request_id: int,
    bg: BackgroundTasks,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if req.author_id != user.id and user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Это не ваша заявка")
    if req.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "Заявка уже отправлена")
    # Перепроверяем карточку: магазин мог исчезнуть, пока заявка лежала черновиком.
    model, shop, title = _validate_payload(req.kind, dict(req.payload or {}), user, db, exclude_id=req.id)
    if (req.kind in STATEMENT_KINDS and req.kind not in STATEMENT_OPTIONAL_IN_CRM
            and not any(f.kind == "statement" for f in req.files)):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            "Приложите заявление (тип документа «Заявление») — без него заявку не отправить")
    _fill_from_payload(req, model, shop, title)
    _start_route(req, user, db)
    _event(db, req, "submitted", user, "Отправлена на согласование")
    db.commit()
    db.refresh(req)
    _notify_current_approver(bg, req, db)
    return _detail(req, user, db)


def _apply_hire_promoter(req: CrmRequest, actor: User, db: Session) -> DimPromoter:
    """Финальное одобрение заявки на найм — заводим промоутера в реестре.

    Повторяет создание из /api/promoter-mgmt/promoters: синтетический lms_id из
    ручного диапазона + сразу назначение на магазин. Оклад/график остаются в
    карточке заявки — в dim_promoters под них полей нет.
    """
    p = dict(req.payload or {})
    shop = db.get(DimShop, req.shop_id) if req.shop_id else None
    if not shop:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Магазин из заявки больше не существует — верните заявку автору",
        )
    max_manual = db.execute(
        select(func.max(DimPromoter.lms_id)).where(DimPromoter.lms_id >= MANUAL_LMS_BASE)
    ).scalar()
    start = date.fromisoformat(p["start_date"]) if p.get("start_date") else date.today()

    promoter = DimPromoter(
        lms_id=(max_manual or MANUAL_LMS_BASE) + 1,
        full_name=str(p.get("full_name", "")).strip(),
        email=(p.get("email") or None),
        phone=(p.get("phone") or None),
        channel=str(p.get("channel")),
        promoter_type=str(p.get("promoter_type")),
        lms_region=shop.region,
        lms_city=shop.city,
        hired_at=start,
        is_active=True,
        weekly_dayoff=p.get("weekly_dayoff"),
        birth_date=date.fromisoformat(p["birth_date"]) if p.get("birth_date") else None,
    )
    db.add(promoter)
    db.flush()
    db.add(PromoterAssignment(
        promoter_id=promoter.id,
        shop_id=shop.id,
        valid_from=start,
        valid_to=None,
        needs_manual_match=False,
        note=f"Заявка №{req.id}, согласовал {_user_label(actor)} "
             f"({date.today().isoformat()})",
    ))
    # Вход создаём сразу; пароль никто не видит — RM выдаёт его кнопкой
    # «Доступ для входа» в /app/promoter-mgmt. Нет телефона / занят — не блокируем найм.
    if promoter.phone:
        from app.api.promoters import ensure_promoter_account
        try:
            with db.begin_nested():
                ensure_promoter_account(promoter, db)
        except HTTPException:
            pass
    return promoter


def _apply_leave(req: CrmRequest, actor: User, db: Session) -> tuple[int, int]:
    """Финальное одобрение отпуска / БС / больничного — закрашиваем табель.

    Ставим override на каждый день периода: ровно то, что РМ делал руками в
    /app/timesheets. Возвращаем (сколько дней проставлено, сколько чужих
    статусов перезаписали) — второе уходит в ленту заявки, чтобы перезапись не
    прошла молча.
    """
    p = dict(req.payload or {})
    ts_status = LEAVE_KINDS[req.kind]
    promoter_id = int(p["promoter_id"])
    if not db.get(DimPromoter, promoter_id):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Промоутер из заявки больше не числится в реестре — "
            "верните заявку автору",
        )
    d_from, d_to = _leave_range(p)
    note = f"Заявка №{req.id} ({KINDS[req.kind]['label']}), согласовал {_user_label(actor)}"
    if p.get("date_to"):
        # закрытый период: дни после даты окончания, которые эта же заявка
        # проставила, пока больничный был открыт, — снимаем
        for o in db.execute(select(TimesheetOverride).where(
            TimesheetOverride.promoter_id == promoter_id, TimesheetOverride.date > d_to,
            TimesheetOverride.status == ts_status,
            TimesheetOverride.note.like(f"Заявка №{req.id} (%"),
        )).scalars():
            db.delete(o)

    filled = 0
    overwritten = 0
    day = d_from
    while day <= d_to:
        existing = db.get(TimesheetOverride, (promoter_id, day))
        if existing:
            if existing.status != ts_status:
                overwritten += 1
            existing.status = ts_status
            existing.note = note
            existing.created_by_user_id = actor.id
        else:
            db.add(TimesheetOverride(
                promoter_id=promoter_id,
                date=day,
                status=ts_status,
                note=note,
                created_by_user_id=actor.id,
            ))
        filled += 1
        day += timedelta(days=1)
    return filled, overwritten


def _leave_range(p: dict) -> tuple[date, date]:
    """Период отсутствия; у открытого больничного — по сегодня (минимум 1 день)."""
    d_from = date.fromisoformat(p["date_from"])
    if p.get("date_to"):
        return d_from, date.fromisoformat(p["date_to"])
    return d_from, max(d_from, date.today())


def apply_dismissal(req: CrmRequest, db: Session) -> str:
    """Увольнение по одобренной заявке: как «Заблокировать» в карточке промоутера
    (is_active=False, fired_at=последний день, назначение на магазин закрыто,
    вход отключён). Повторно не срабатывает (payload.applied_at)."""
    p = dict(req.payload or {})
    if p.get("applied_at"):
        return "Уже уволен"
    promoter = db.get(DimPromoter, int(p["promoter_id"]))
    last_day = date.fromisoformat(p["last_day"])
    if promoter is None:
        note = "Промоутер не найден в реестре — увольнять некого"
    else:
        promoter.is_active = False
        promoter.fired_at = last_day
        for a in db.execute(select(PromoterAssignment).where(
                PromoterAssignment.promoter_id == promoter.id, PromoterAssignment.valid_to.is_(None))).scalars():
            a.valid_to = last_day
        if promoter.user_id:
            u = db.get(User, promoter.user_id)
            if u:
                u.is_active = False
        note = f"{promoter.full_name} уволен: последний день {last_day:%d.%m.%Y}, вход отключён, магазин освобождён"
    p["applied_at"] = datetime.now(timezone.utc).isoformat()
    req.payload = p
    return note


def _apply_schedule(req: CrmRequest, actor: User, db: Session) -> str:
    """Одобренная графиковая заявка: перенос выходного → табель (dayoff / work),
    смена графика → promoter_schedule с даты. Флаги отметок этих дней пересчитываются."""
    from datetime import time as _t

    from app.services.schedule import recompute

    p = dict(req.payload or {})
    pid = int(p["promoter_id"])
    note = f"Заявка №{req.id} ({KINDS[req.kind]['label']}), согласовал {_user_label(actor)}"
    if req.kind == "day_off_change":
        days = [(date.fromisoformat(p["off_date"]), "dayoff")]
        if p.get("work_date"):
            days.append((date.fromisoformat(p["work_date"]), "work"))
        for d, st in days:
            ov = db.get(TimesheetOverride, (pid, d))
            if ov:
                ov.status, ov.note, ov.created_by_user_id = st, note, actor.id
            else:
                db.add(TimesheetOverride(promoter_id=pid, date=d, status=st, note=note, created_by_user_id=actor.id))
            db.flush()
            recompute(db, pid, d, d)
        return "График изменён: " + ", ".join(
            f"{d:%d.%m} — {'выходной' if st == 'dayoff' else 'рабочий день'}" for d, st in days)
    d = date.fromisoformat(p["day"])
    st, en = _t.fromisoformat(p["start_time"]), _t.fromisoformat(p["end_time"])
    ov = db.get(TimesheetOverride, (pid, d))
    if ov is None:
        ov = TimesheetOverride(promoter_id=pid, date=d, status="work")
        db.add(ov)
    ov.status, ov.start_time, ov.end_time = "work", st, en
    ov.note, ov.created_by_user_id = note, actor.id
    db.flush()
    recompute(db, pid, d, d)
    return f"{d:%d.%m.%Y}: смена {st:%H:%M}–{en:%H:%M}"


@router.post("/requests/{request_id}/decide", response_model=RequestDetail)
def decide_request(
    request_id: int,
    payload: DecisionPayload,
    bg: BackgroundTasks,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    """Решение текущего согласующего: согласовать / отклонить / вернуть автору.

    Согласование последнего шага доводит заявку до конца — для найма это значит,
    что промоутер тут же появляется в реестре (в одной транзакции с решением).
    """
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if req.status != "pending":
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Заявка не находится на согласовании"
        )
    step = _current_step(req)
    if not step:
        raise HTTPException(status.HTTP_409_CONFLICT, "У заявки нет текущего шага")
    is_admin = user.role == "admin"
    if step.approver_user_id != user.id and not is_admin:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Сейчас очередь другого согласующего"
        )
    if is_admin and _is_any_admin_step(req, step) and payload.decision != "return":
        step.approver_user_id = user.id
        step.approver_name = _user_label(user)
        step.approver_email = user.email
    on_behalf = step.approver_user_id != user.id
    suffix = f" (за {step.approver_name})" if on_behalf else ""

    if payload.decision == "return" and not _can_return(req, db):
        raise HTTPException(status.HTTP_409_CONFLICT,
                            "Эту заявку автор сам не правит — отклоните с комментарием, он подаст новую")
    if payload.decision == "return":
        # Возврат на доработку: заявка снова черновик, решения по шагам стираются —
        # после правки маршрут проходится заново с первого шага.
        _wipe_steps(req, db)
        req.status = "draft"
        req.current_position = None
        req.submitted_at = None
        _event(db, req, "returned", user,
               (payload.comment or "Возвращена на доработку") + suffix)
        db.commit()
        db.refresh(req)
        _notify_author(
            bg, req, db, "Заявка возвращена на доработку",
            [f"<b>{_user_label(user)}</b> вернул(а) заявку: "
             f"{payload.comment or 'без комментария'}."],
        )
        return _detail(req, user, db)

    step.comment = payload.comment
    step.decided_by_id = user.id
    step.decided_at = datetime.now(timezone.utc)

    if payload.decision == "reject":
        step.status = "rejected"
        req.status = "rejected"
        req.current_position = None
        req.decided_at = datetime.now(timezone.utc)
        _event(db, req, "rejected", user,
               (payload.comment or "Отклонена") + suffix)
        db.commit()
        db.refresh(req)
        _notify_author(
            bg, req, db, "Заявка отклонена",
            [f"<b>{_user_label(user)}</b> отклонил(а) заявку: "
             f"{payload.comment or 'без комментария'}."],
        )
        return _detail(req, user, db)

    # approve
    step.status = "approved"
    _event(db, req, "approved", user, (payload.comment or "Согласовано") + suffix)
    last_position = max(s.position for s in req.steps)
    if step.position < last_position:
        req.current_position = step.position + 1
        db.commit()
        db.refresh(req)
        _notify_current_approver(bg, req, db)
        return _detail(req, user, db)

    # Последний шаг — заявка одобрена целиком.
    req.status = "approved"
    req.current_position = None
    req.decided_at = datetime.now(timezone.utc)
    promoter_name = None
    leave_note: str | None = None
    if req.kind in LEAVE_KINDS:
        filled, overwritten = _apply_leave(req, user, db)
        leave_note = f"В табеле проставлено дней: {filled}"
        if overwritten:
            leave_note += f" (перезаписано ранее стоявших статусов: {overwritten})"
        _event(db, req, "timesheet_filled", None, leave_note)
        from app.services.schedule import recompute
        pl = dict(req.payload or {})
        r_from, r_to = _leave_range(pl)
        recompute(db, int(pl["promoter_id"]), r_from, r_to)
    if req.kind in SCHEDULE_KINDS:
        leave_note = _apply_schedule(req, user, db)
        _event(db, req, "timesheet_filled", None, leave_note)
    if req.kind == "dismissal":
        pl = dict(req.payload or {})
        if date.fromisoformat(pl["last_day"]) < date.today():
            leave_note = apply_dismissal(req, db)
        else:
            leave_note = (f"Промоутер будет уволен автоматически на следующий день после "
                          f"{date.fromisoformat(pl['last_day']):%d.%m.%Y}")
        _event(db, req, "dismissal", None, leave_note)
    if req.kind == "hire_promoter":
        promoter = _apply_hire_promoter(req, user, db)
        req.result_promoter_id = promoter.id
        promoter_name = promoter.full_name
        _event(db, req, "promoter_created", None,
               f"Промоутер «{promoter.full_name}» добавлен в реестр "
               f"(lms_id {promoter.lms_id})")
    db.commit()
    db.refresh(req)
    lines = [f"Заявку согласовали все ({len(req.steps)} из {len(req.steps)})."]
    if promoter_name:
        lines.append(f"Промоутер <b>{promoter_name}</b> добавлен в реестр платформы.")
    if leave_note:
        lines.append(leave_note + ".")
    _notify_author(bg, req, db, "Заявка согласована", lines)
    pl = dict(req.payload or {})
    if req.kind in HR_KINDS or (req.kind in SICK_KINDS and pl.get("closed_at")):
        _notify_hr(bg, req, db)
    return _detail(req, user, db)


@router.post("/requests/{request_id}/cancel", response_model=RequestDetail)
def cancel_request(
    request_id: int,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if req.author_id != user.id and user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Это не ваша заявка")
    if req.status not in ("draft", "pending"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Заявка уже закрыта")
    req.status = "cancelled"
    req.current_position = None
    req.decided_at = datetime.now(timezone.utc)
    _event(db, req, "cancelled", user)
    db.commit()
    db.refresh(req)
    return _detail(req, user, db)


@router.post("/requests/{request_id}/comment", response_model=RequestDetail)
def add_comment(
    request_id: int,
    payload: CommentPayload,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if not _can_view(user, req, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Заявка вам недоступна")
    _event(db, req, "comment", user, payload.text.strip())
    db.commit()
    db.refresh(req)
    return _detail(req, user, db)


# ── Документы заявки ──────────────────────────────────────────────────────


@router.post(
    "/requests/{request_id}/files",
    response_model=RequestDetail,
    status_code=status.HTTP_201_CREATED,
)
def upload_file(
    request_id: int,
    file: UploadFile = File(...),
    kind: str = Form("other"),
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    """Прикладывает документ к заявке (удостоверение / резюме / справка)."""
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if not _can_view(user, req, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Заявка вам недоступна")
    if not _can_upload(user, req):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "К закрытой заявке документы не прикладываются",
        )
    _store_file(req, file, kind, user, db)
    return _detail(req, user, db)


def _store_file(req: CrmRequest, file: UploadFile, kind: str, user: User, db: Session) -> None:
    """Проверяет и сохраняет документ заявки (общая часть для раздела «Заявки»,
    промоутера и БА)."""
    raw_name, ext, data = _read_upload(file, kind)
    _save_file(req, raw_name, ext, data, kind, user, db, content_type=file.content_type)
    db.commit()
    db.refresh(req)


def _read_upload(file: UploadFile, kind: str) -> tuple[str, str, bytes]:
    """Проверка документа: тип, расширение, размер. Возвращает (имя, расширение, байты)."""
    if kind not in FILE_KINDS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"Тип документа должен быть одним из: {', '.join(FILE_KINDS)}",
        )

    # Имя из браузера может прийти с путём — берём только последний сегмент.
    raw_name = (file.filename or "file").replace("\\", "/").split("/")[-1].strip()
    ext = Path(raw_name).suffix.lower()
    if ext not in ALLOWED_FILE_EXT:
        # Снимок с камеры телефона иногда приходит без расширения в имени
        # («image», «1700000000») — берём его из типа файла.
        by_mime = {"image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png", "image/webp": ".webp",
                   "image/heic": ".heic", "image/heif": ".heic", "application/pdf": ".pdf"}
        guess = by_mime.get((file.content_type or "").lower().split(";")[0].strip())
        if guess:
            ext = guess
            raw_name = (raw_name or "photo") + guess
    if ext not in ALLOWED_FILE_EXT:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"Такой тип файла не принимаем ({ext or 'без расширения'}). "
            f"Можно: {', '.join(sorted(ALLOWED_FILE_EXT))}",
        )
    data = file.file.read()
    limit = settings.crm_max_file_mb * 1024 * 1024
    if len(data) > limit:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            f"Файл больше {settings.crm_max_file_mb} МБ",
        )
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Файл пустой")
    return raw_name, ext, data


def _save_file(req: CrmRequest, raw_name: str, ext: str, data: bytes, kind: str,
               user: User, db: Session, content_type: str | None = None) -> None:
    key = doc_storage.save(data, request_id=req.id, kind=kind, ext=ext)
    db.add(CrmRequestFile(
        request_id=req.id,
        kind=kind,
        original_name=raw_name[:255],
        storage_key=key,
        content_type=content_type or _guess_mime(ext),
        size_bytes=len(data),
        uploaded_by_id=user.id,
        uploaded_by_name=_user_label(user),
    ))
    _event(db, req, "file_added", user, f"{FILE_KINDS[kind]}: {raw_name}")


def _guess_mime(ext: str) -> str:
    import mimetypes
    return mimetypes.types_map.get(ext.lower(), "application/octet-stream")


@router.get("/requests/{request_id}/files/{file_id}")
def download_file(
    request_id: int,
    file_id: int,
    download: bool = False,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> FileResponse:
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if not _can_view(user, req, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Заявка вам недоступна")
    f = db.get(CrmRequestFile, file_id)
    if not f or f.request_id != req.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Файл не найден")
    try:
        path = doc_storage.full_path(f.storage_key)
    except ValueError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Файл не найден") from None
    if not path.is_file():
        raise HTTPException(
            status.HTTP_410_GONE, "Файл пропал из хранилища — загрузите заново"
        )
    # PDF/фото/видео/текст — открываем прямо в браузере (inline), остальное
    # (Word, Excel) браузер не покажет — скачиваем. ?download=1 — скачать всегда.
    ctype = f.content_type or ""
    if not ctype or ctype == "application/octet-stream":
        ctype = mimetypes.guess_type(f.original_name or "")[0] or "application/octet-stream"
    viewable = ctype == "application/pdf" or ctype.split("/")[0] in ("image", "video", "audio", "text")
    return FileResponse(
        path,
        filename=f.original_name,
        media_type=ctype,
        content_disposition_type="inline" if viewable and not download else "attachment",
    )


@router.delete("/requests/{request_id}/files/{file_id}", response_model=RequestDetail)
def delete_file(
    request_id: int,
    file_id: int,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> RequestDetail:
    """Убирает документ. Свои файлы — тот, кто загрузил; любые — админ."""
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    f = db.get(CrmRequestFile, file_id)
    if not f or f.request_id != req.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Файл не найден")
    if not _can_upload(user, req):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "По закрытой заявке документы не меняем"
        )
    if user.role != "admin" and f.uploaded_by_id != user.id:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Удалить может только тот, кто загрузил"
        )
    key, name = f.storage_key, f.original_name
    db.delete(f)
    _event(db, req, "file_removed", user, name)
    db.commit()
    doc_storage.delete(key)
    db.refresh(req)
    return _detail(req, user, db)


@router.delete("/requests/{request_id}")
def delete_request(
    request_id: int,
    user: User = Depends(require_crm_user),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Удаление черновика. Отправленные заявки не удаляются — их отзывают
    (`/cancel`), чтобы в истории осталась причина."""
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if req.author_id != user.id and user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Это не ваша заявка")
    if req.status != "draft":
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Удалить можно только черновик"
        )
    keys = [f.storage_key for f in req.files]
    db.delete(req)  # CASCADE снимет шаги, ленту и записи о файлах
    db.commit()
    for key in keys:  # сами файлы с диска — уже после успешного коммита
        doc_storage.delete(key)
    return {"status": "ok"}


# ── Промоутер: свой график и свои заявки (/promoter/requests) ─────────────


class MyRequestIn(BaseModel):
    kind: str
    payload: dict


def _me_promoter(user: User, db: Session) -> DimPromoter:
    if user.role != "promoter":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Только для промоутеров")
    p = db.execute(select(DimPromoter).where(DimPromoter.user_id == user.id)).scalar_one_or_none()
    if p is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Карточка промоутера не найдена")
    return p


@router.get("/my")
def my_requests(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Свой график (сейчас и ближайшие изменения), кто согласует, свои заявки."""
    from app.services.schedule import DOW, OFF_LABEL, base_schedule, day_plan, week_text

    p = _me_promoter(user, db)
    today = date.today()
    st, en, off, why = base_schedule(db, p, today)
    week = []
    for i in range(14):
        d = today + timedelta(days=i)
        plan = day_plan(db, p, d)
        week.append({"date": d.isoformat(), "dow": DOW[d.weekday()], "off": plan.off,
                     "hours": None if plan.off else f"{plan.start:%H:%M}–{plan.end:%H:%M}", "why": plan.why})
    rm = _promoter_rm(db, p.id)
    by_kind = {k: _route_preview(db, k, rm) for k in PROMOTER_KINDS}
    reqs = db.execute(select(CrmRequest).where(CrmRequest.author_id == user.id, CrmRequest.kind.in_(PROMOTER_KINDS))
                      .order_by(CrmRequest.id.desc()).limit(50)).scalars().all()
    return {
        "schedule": {"text": week_text(db, p, today)[0], "why": why, "start": f"{st:%H:%M}", "end": f"{en:%H:%M}",
                     "days_off": off},
        "days": week,
        "approvers": by_kind["day_off_change"],
        "approvers_by_kind": by_kind,
        "kinds": [{"key": k, "label": KINDS[k]["label"]} for k in PROMOTER_KINDS],
        # Лимит графиковых заявок: сколько уже занято по месяцам (ключ «ГГГГ-ММ»).
        "schedule_limit": SCHEDULE_MONTH_LIMIT,
        "schedule_used": _schedule_used(db, p.id),
        "requests": [_detail(r, user, db).model_dump(mode="json") for r in reqs],
        "off_labels": OFF_LABEL,
    }


@router.post("/my/requests", status_code=status.HTTP_201_CREATED)
def my_create(body: MyRequestIn, bg: BackgroundTasks, user: User = Depends(get_current_user),
              db: Session = Depends(get_db)) -> dict[str, Any]:
    p = _me_promoter(user, db)
    if body.kind not in PROMOTER_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Неизвестный тип заявки")
    if body.kind in STATEMENT_KINDS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            "Обновите страницу: к этой заявке теперь нужно приложить заявление")
    model, shop, title = _validate_payload(body.kind, {**body.payload, "promoter_id": p.id}, user, db)
    req = CrmRequest(kind=body.kind, status="draft", author_id=user.id, title=title, payload={})
    _fill_from_payload(req, model, shop, title)
    db.add(req)
    db.flush()
    _event(db, req, "created", user)
    _start_route(req, user, db)
    _event(db, req, "submitted", user, "Отправлена на согласование")
    db.commit()
    db.refresh(req)
    _notify_current_approver(bg, req, db)
    return _detail(req, user, db).model_dump(mode="json")


@router.post("/my/requests/{request_id}/cancel")
def my_cancel(request_id: int, user: User = Depends(get_current_user),
              db: Session = Depends(get_db)) -> dict[str, Any]:
    _me_promoter(user, db)
    req = db.get(CrmRequest, request_id)
    if not req or req.author_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if req.status not in ("draft", "pending"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Заявка уже закрыта")
    req.status = "cancelled"
    req.current_position = None
    req.decided_at = datetime.now(timezone.utc)
    _event(db, req, "cancelled", user)
    db.commit()
    db.refresh(req)
    return _detail(req, user, db).model_dump(mode="json")


def _own_open_request(request_id: int, user: User, db: Session, kinds: tuple[str, ...]) -> CrmRequest:
    req = db.get(CrmRequest, request_id)
    if not req or req.author_id != user.id or req.kind not in kinds:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if req.status not in ("draft", "pending"):
        raise HTTPException(status.HTTP_409_CONFLICT, "К закрытой заявке документы не прикладываются")
    return req


@router.post("/my/requests/{request_id}/files", status_code=status.HTTP_201_CREATED)
def my_upload(request_id: int, file: UploadFile = File(...), kind: str = Form("certificate"),
              user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Промоутер прикладывает фото справки / заявления к своей заявке (16.11.2026)."""
    _me_promoter(user, db)
    req = _own_open_request(request_id, user, db, PROMOTER_KINDS)
    _store_file(req, file, kind, user, db)
    return _detail(req, user, db).model_dump(mode="json")


@router.get("/my/updates")
def my_updates(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Решения по своим заявкам за 7 дней — плашка на главной промоутера
    (письма промоутерам не доходят: у многих почта-заглушка)."""
    if user.role != "promoter":
        return []
    since = datetime.now(timezone.utc) - timedelta(days=7)
    rows = db.execute(select(CrmRequest).where(
        CrmRequest.author_id == user.id, CrmRequest.kind.in_(PROMOTER_KINDS),
        CrmRequest.status.in_(("approved", "rejected", "draft")),
        CrmRequest.decided_at.is_not(None), CrmRequest.decided_at >= since,
    ).order_by(CrmRequest.decided_at.desc()).limit(5)).scalars().all()
    out = []
    for r in rows:
        note = next((s.comment for s in sorted(r.steps, key=lambda s: -s.position) if s.comment), None)
        out.append({"id": r.id, "kind_label": KINDS[r.kind]["label"], "status": r.status, "brief": _brief(r),
                    "comment": note, "decided_at": r.decided_at.isoformat()})
    return out


# ── Сотрудник (БА): свои отпуска / БС / больничные (/app/my-requests) ─────


def _me_staff(user: User) -> User:
    if user.role != "manager" or user.position not in STAFF_SELF_POSITIONS:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Раздел доступен БА")
    return user


@router.get("/staff/my")
def staff_my(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Свои заявки и кто их согласует (РМ региона → цепочка типа)."""
    _me_staff(user)
    rm = _staff_rm(db, user)
    by_kind = {k: _route_preview(db, k, rm) for k in STAFF_KINDS}
    reqs = db.execute(select(CrmRequest).where(CrmRequest.author_id == user.id, CrmRequest.kind.in_(STAFF_KINDS))
                      .order_by(CrmRequest.id.desc()).limit(50)).scalars().all()
    return {
        "approvers": by_kind["staff_vacation"],
        "approvers_by_kind": by_kind,
        "kinds": [{"key": k, "label": KINDS[k]["short"]} for k in STAFF_KINDS],
        "requests": [_detail(r, user, db).model_dump(mode="json") for r in reqs],
    }


@router.post("/staff/my/requests", status_code=status.HTTP_201_CREATED)
def staff_my_create(body: MyRequestIn, bg: BackgroundTasks, user: User = Depends(get_current_user),
                    db: Session = Depends(get_db)) -> dict[str, Any]:
    _me_staff(user)
    if body.kind not in STAFF_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Неизвестный тип заявки")
    if body.kind in STATEMENT_KINDS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            "Обновите страницу: к этой заявке теперь нужно приложить заявление")
    model, _, title = _validate_payload(body.kind, {**body.payload, "user_id": user.id}, user, db)
    req = CrmRequest(kind=body.kind, status="draft", author_id=user.id, title=title, payload={})
    _fill_from_payload(req, model, None, title)
    regs = sorted(r.region for r in user.regions)
    req.region = regs[0] if len(regs) == 1 else None
    db.add(req)
    db.flush()
    _event(db, req, "created", user)
    _start_route(req, user, db)
    _event(db, req, "submitted", user, "Отправлена на согласование")
    db.commit()
    db.refresh(req)
    _notify_current_approver(bg, req, db)
    return _detail(req, user, db).model_dump(mode="json")


@router.post("/staff/my/requests/{request_id}/files", status_code=status.HTTP_201_CREATED)
def staff_my_upload(request_id: int, file: UploadFile = File(...), kind: str = Form("certificate"),
                    user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    _me_staff(user)
    req = _own_open_request(request_id, user, db, STAFF_KINDS)
    _store_file(req, file, kind, user, db)
    return _detail(req, user, db).model_dump(mode="json")


@router.post("/staff/my/requests/{request_id}/cancel")
def staff_my_cancel(request_id: int, user: User = Depends(get_current_user),
                    db: Session = Depends(get_db)) -> dict[str, Any]:
    _me_staff(user)
    req = db.get(CrmRequest, request_id)
    if not req or req.author_id != user.id or req.kind not in STAFF_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if req.status not in ("draft", "pending"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Заявка уже закрыта")
    req.status = "cancelled"
    req.current_position = None
    req.decided_at = datetime.now(timezone.utc)
    _event(db, req, "cancelled", user)
    db.commit()
    db.refresh(req)
    return _detail(req, user, db).model_dump(mode="json")


# ── Подача с документами и закрытие больничного (23.11.2026) ──────────────


def _read_files(files: list[UploadFile] | None, kind: str) -> list[tuple[str, str, bytes, str | None]]:
    out = []
    for f in files or []:
        if not f or not (f.filename or "").strip():
            continue
        name, ext, data = _read_upload(f, kind)
        out.append((name, ext, data, f.content_type))
    return out


def _parse_payload(raw: str) -> dict:
    import json
    try:
        v = json.loads(raw or "{}")
    except ValueError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Некорректные данные заявки") from e
    if not isinstance(v, dict):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Некорректные данные заявки")
    return v


def _create_with_files(kind: str, payload: dict, files: list[UploadFile] | None, user: User,
                       db: Session, bg: BackgroundTasks, *, shop_ok: bool, region: str | None = None
                       ) -> CrmRequest:
    """Заявка + документы + отправка на согласование одной транзакцией: без
    заявления (где оно обязательно) заявка не создаётся вовсе."""
    file_kind = "statement" if kind in STATEMENT_KINDS else "certificate"
    docs = _read_files(files, file_kind)
    if kind in STATEMENT_KINDS and not docs:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            "Приложите фото или файл заявления — без него заявку не отправить")
    model, shop, title = _validate_payload(kind, payload, user, db)
    req = CrmRequest(kind=kind, status="draft", author_id=user.id, title=title, payload={})
    _fill_from_payload(req, model, shop if shop_ok else None, title)
    if region is not None:
        req.region = region
    db.add(req)
    db.flush()
    _event(db, req, "created", user)
    for name, ext, data, ct in docs:
        _save_file(req, name, ext, data, file_kind, user, db, content_type=ct)
    _start_route(req, user, db)
    _event(db, req, "submitted", user, "Отправлена на согласование")
    db.commit()
    db.refresh(req)
    _notify_current_approver(bg, req, db)
    return req


@router.post("/my/requests/form", status_code=status.HTTP_201_CREATED)
def my_create_form(
    bg: BackgroundTasks,
    kind: str = Form(...),
    payload: str = Form("{}"),
    files: list[UploadFile] | None = File(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Промоутер подаёт заявку сразу с документами (заявление / справка)."""
    p = _me_promoter(user, db)
    if kind not in PROMOTER_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Неизвестный тип заявки")
    req = _create_with_files(kind, {**_parse_payload(payload), "promoter_id": p.id}, files, user, db, bg,
                             shop_ok=True)
    return _detail(req, user, db).model_dump(mode="json")


@router.post("/staff/my/requests/form", status_code=status.HTTP_201_CREATED)
def staff_my_create_form(
    bg: BackgroundTasks,
    kind: str = Form(...),
    payload: str = Form("{}"),
    files: list[UploadFile] | None = File(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """БА подаёт заявку на себя сразу с документами."""
    _me_staff(user)
    if kind not in STAFF_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Неизвестный тип заявки")
    regs = sorted(r.region for r in user.regions)
    req = _create_with_files(kind, {**_parse_payload(payload), "user_id": user.id}, files, user, db, bg,
                             shop_ok=False, region=regs[0] if len(regs) == 1 else None)
    return _detail(req, user, db).model_dump(mode="json")


def _close_sick(req: CrmRequest, date_to: date, files: list[UploadFile] | None, user: User,
                db: Session, bg: BackgroundTasks) -> None:
    """Закрытие больничного: дата окончания + справка. Подтверждение не нужно:
    если РМ уже одобрил открытие — табель дописывается и письмо уходит сразу;
    если ещё нет — уйдёт, когда РМ одобрит."""
    if req.kind not in SICK_KINDS:
        raise HTTPException(status.HTTP_409_CONFLICT, "Закрыть можно только больничный")
    if req.status not in ("pending", "approved"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Заявка отклонена или отозвана — её не закрыть")
    p = dict(req.payload or {})
    if p.get("closed_at"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Больничный уже закрыт")
    d_from = date.fromisoformat(p["date_from"])
    if date_to < d_from:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Дата окончания раньше начала больничного")
    if date_to > date.today() + timedelta(days=31):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Дата окончания слишком далеко — проверьте")
    if (date_to - d_from).days + 1 > MAX_LEAVE_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Слишком длинный период — проверьте даты")
    docs = _read_files(files, "certificate")
    if not docs:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY,
                            "Приложите фото больничного листа или справки — без неё не закрыть")
    for name, ext, data, ct in docs:
        _save_file(req, name, ext, data, "certificate", user, db, content_type=ct)
    p.update(date_to=date_to.isoformat(), closed_at=datetime.now(timezone.utc).isoformat(),
             closed_by=_user_label(user))
    req.payload = p
    who = req.title.split(" · ")[0]
    req.title = f"{who} · {_leave_title(d_from, date_to)}"
    _event(db, req, "closed", user, f"Больничный закрыт: {_period_text(p)}")
    if req.status == "approved" and req.kind in LEAVE_KINDS:
        filled, overwritten = _apply_leave(req, user, db)
        note = f"В табеле больничный: {filled} дн." + (f" (перезаписано статусов: {overwritten})" if overwritten else "")
        _event(db, req, "timesheet_filled", None, note)
        from app.services.schedule import recompute
        recompute(db, int(p["promoter_id"]), d_from, max(date_to, date.today()))
    db.commit()
    db.refresh(req)
    if req.status == "approved":
        _notify_hr(bg, req, db)


@router.post("/my/requests/{request_id}/close")
def my_close(request_id: int, bg: BackgroundTasks, date_to: date = Form(...),
             files: list[UploadFile] | None = File(None),
             user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    _me_promoter(user, db)
    req = db.get(CrmRequest, request_id)
    if not req or req.author_id != user.id or req.kind not in PROMOTER_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    _close_sick(req, date_to, files, user, db, bg)
    return _detail(req, user, db).model_dump(mode="json")


@router.post("/staff/my/requests/{request_id}/close")
def staff_my_close(request_id: int, bg: BackgroundTasks, date_to: date = Form(...),
                   files: list[UploadFile] | None = File(None),
                   user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    _me_staff(user)
    req = db.get(CrmRequest, request_id)
    if not req or req.author_id != user.id or req.kind not in STAFF_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    _close_sick(req, date_to, files, user, db, bg)
    return _detail(req, user, db).model_dump(mode="json")


@router.post("/requests/{request_id}/close", response_model=RequestDetail)
def crm_close(request_id: int, bg: BackgroundTasks, date_to: date = Form(...),
              files: list[UploadFile] | None = File(None),
              user: User = Depends(require_crm_user), db: Session = Depends(get_db)) -> RequestDetail:
    """Закрыть больничный за промоутера/БА (админ или согласующий заявки)."""
    req = db.get(CrmRequest, request_id)
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Заявка не найдена")
    if not (user.role == "admin" or req.author_id == user.id or _is_approver_of(user, req)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Заявка вам недоступна")
    _close_sick(req, date_to, files, user, db, bg)
    return _detail(req, user, db)
