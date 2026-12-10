"""LMS — общие блоки, на которых стоят модули (курсы, лента, задания, награды,
подарки, документы): адресация, файлы, проверка форм, баллы.

Модули НЕ пишут свою логику «кто видит» / хранилище / начисления — только через
функции отсюда.
"""
from __future__ import annotations

import mimetypes
import secrets
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Iterable

from fastapi import HTTPException, UploadFile, status
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.models import (
    DimPromoter,
    DimShop,
    LmsAudience,
    LmsFile,
    LmsForm,
    LmsPointsTx,
    PromoterAssignment,
    User,
)

# ── Права ────────────────────────────────────────────────────────────────


def can_manage_content(user: User) -> bool:
    if user.role == "admin":
        return True
    return settings.lms_open_to_managers and user.role == "manager" and user.can_manage_content


def is_lms_staff(user: User) -> bool:
    """Видит раздел «Тренинги» (отчёты, проверка заданий своих промоутеров, баллы,
    документы): ведущие обучение + admin/manager кроме КАМ (RM, BA, тренеры)."""
    if can_manage_content(user):
        return True
    return user.role == "manager" and user.position != "KAM"


def require_lms_staff(user: User) -> User:
    if not is_lms_staff(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Раздел недоступен")
    return user


def sees_promoter(staff: User, mgr: "Viewer", v: "Viewer") -> bool:
    """Свой ли промоутер (v) для сотрудника: admin — все; остальные — по скоупу
    каналы × регионы × города (пустой признак = любой)."""
    if staff.role == "admin":
        return True
    return ((not mgr.channels or bool(v.channels & mgr.channels))
            and (not mgr.regions or bool(v.regions & mgr.regions))
            and (not mgr.cities or bool(v.cities & mgr.cities)))


def require_learner(user: User) -> User:
    """Промоутерская часть LMS — пока закрыта флагом lms_open_to_promoters."""
    if user.role == "promoter" and not settings.lms_open_to_promoters:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Раздел обучения пока недоступен")
    return user


def require_content_manager(user: User) -> User:
    if not can_manage_content(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет права вести контент обучения")
    return user


# ── Адресация ────────────────────────────────────────────────────────────

AUDIENCE_KINDS = ("all", "channel", "region", "city", "shop", "user")
_FILTER_KINDS = ("channel", "region", "city", "shop")


@dataclass
class Viewer:
    """Профиль зрителя для проверки адресации. Для промоутера — из текущего
    магазина (назначения), иначе из полей dim_promoter. Для менеджера — его скоуп
    (может быть несколько значений на каждый признак)."""
    user_id: int
    is_staff: bool  # admin/manager: видит всё (в пределах скоупа — на уровне модулей)
    channels: set[str] = field(default_factory=set)
    regions: set[str] = field(default_factory=set)
    cities: set[str] = field(default_factory=set)
    shops: set[str] = field(default_factory=set)
    promoter_id: int | None = None


def viewer_for(user: User, db: Session) -> Viewer:
    if user.role in ("admin", "manager"):
        return Viewer(
            user_id=user.id, is_staff=True,
            channels={c.channel for c in user.channels},
            regions={r.region for r in user.regions},
            cities={c.city for c in user.cities},
        )
    v = Viewer(user_id=user.id, is_staff=False)
    p = db.execute(select(DimPromoter).where(DimPromoter.user_id == user.id)).scalar_one_or_none()
    if not p:
        return v
    v.promoter_id = p.id
    shop = db.execute(
        select(DimShop)
        .join(PromoterAssignment, PromoterAssignment.shop_id == DimShop.id)
        .where(PromoterAssignment.promoter_id == p.id, PromoterAssignment.valid_to.is_(None))
        .order_by(PromoterAssignment.valid_from.desc())
        .limit(1)
    ).scalar_one_or_none()
    if shop:
        v.channels = {shop.channel}
        v.regions = {shop.region} if shop.region else set()
        v.cities = {shop.city} if shop.city else set()
        v.shops = {str(shop.id)}
    else:
        v.channels = {p.channel} if p.channel else set()
        v.regions = {p.lms_region} if p.lms_region else set()
        v.cities = {p.lms_city} if p.lms_city else set()
    return v


def _matches(rules: list[tuple[str, str]], v: Viewer) -> bool:
    if not rules:
        return False
    by_kind: dict[str, set[str]] = {}
    for kind, value in rules:
        by_kind.setdefault(kind, set()).add(value)
    if "user" in by_kind and str(v.user_id) in by_kind["user"]:
        return True
    if "all" in by_kind:
        return True
    filters = [k for k in _FILTER_KINDS if k in by_kind]
    if not filters:
        return False  # только user-правила, и этого юзера среди них нет
    have = {"channel": v.channels, "region": v.regions, "city": v.cities, "shop": v.shops}
    return all(by_kind[k] & have[k] for k in filters)


def visible_ids(db: Session, object_type: str, v: Viewer,
                candidate_ids: Iterable[int] | None = None) -> set[int]:
    """id объектов данного типа, видимых зрителю. Staff видит всё, у чего есть
    хоть какие-то правила (черновики без правил — тоже, их видно в админке)."""
    q = select(LmsAudience.object_id, LmsAudience.kind, LmsAudience.value).where(
        LmsAudience.object_type == object_type
    )
    if candidate_ids is not None:
        ids = list(candidate_ids)
        if not ids:
            return set()
        q = q.where(LmsAudience.object_id.in_(ids))
    rules: dict[int, list[tuple[str, str]]] = {}
    for oid, kind, value in db.execute(q):
        rules.setdefault(oid, []).append((kind, value))
    if v.is_staff:
        return set(rules)
    return {oid for oid, r in rules.items() if _matches(r, v)}


def is_visible(db: Session, object_type: str, object_id: int, v: Viewer) -> bool:
    return object_id in visible_ids(db, object_type, v, [object_id])


def get_audience(db: Session, object_type: str, object_id: int) -> list[dict[str, str]]:
    rows = db.execute(
        select(LmsAudience.kind, LmsAudience.value)
        .where(LmsAudience.object_type == object_type, LmsAudience.object_id == object_id)
        .order_by(LmsAudience.kind, LmsAudience.value)
    ).all()
    return [{"kind": k, "value": val} for k, val in rows]


def set_audience(db: Session, object_type: str, object_id: int,
                 rules: list[dict[str, str]]) -> None:
    """Полностью заменяет правила объекта. Пустой список = черновик (никому)."""
    clean: set[tuple[str, str]] = set()
    for r in rules:
        kind = (r.get("kind") or "").strip()
        value = "" if kind == "all" else str(r.get("value") or "").strip()
        if kind not in AUDIENCE_KINDS:
            raise HTTPException(422, f"Неизвестный тип адресации: {kind}")
        if kind != "all" and not value:
            raise HTTPException(422, f"Пустое значение для «{kind}»")
        clean.add((kind, value))
    db.execute(delete(LmsAudience).where(
        LmsAudience.object_type == object_type, LmsAudience.object_id == object_id))
    for kind, value in sorted(clean):
        db.add(LmsAudience(object_type=object_type, object_id=object_id, kind=kind, value=value))


def can_address_all(db: Session, user: User) -> bool:
    """«Все промоутеры» — admin или менеджер, чей скоуп покрывает всё: пустой
    скоуп либо перечислены все каналы и регионы магазинов с промоутерами
    (у тренера, ведущего обучение на всю страну, так и заведено)."""
    if user.role == "admin":
        return True
    if user.cities:
        return False
    ch = {c.channel for c in user.channels}
    rg = {r.region for r in user.regions}
    if not ch and not rg:
        return True
    from app.db.models import DimShop, PromoterAssignment

    rows = db.execute(
        select(DimShop.channel, DimShop.region)
        .join(PromoterAssignment, PromoterAssignment.shop_id == DimShop.id)
        .where(PromoterAssignment.valid_to.is_(None)).distinct()
    ).all()
    return (not ch or {r[0] for r in rows if r[0]} <= ch) and \
           (not rg or {r[1] for r in rows if r[1]} <= rg)


def audience_in_scope(db: Session, user: User, rules: list[dict[str, str]]) -> bool:
    """Менеджер может адресовать только внутрь своего скоупа: 'all' — см.
    can_address_all; channel/region/city — из своего списка."""
    if user.role == "admin":
        return True
    ch = {c.channel for c in user.channels}
    rg = {r.region for r in user.regions}
    ct = {c.city for c in user.cities}
    for r in rules:
        kind, value = r.get("kind"), str(r.get("value") or "")
        if kind == "all" and not can_address_all(db, user):
            return False
        if kind == "channel" and ch and value not in ch:
            return False
        if kind == "region" and rg and value not in rg:
            return False
        if kind == "city" and ct and value not in ct:
            return False
    return True


# ── Файлы ────────────────────────────────────────────────────────────────

_KIND_BY_MIME = (("video/", "video"), ("image/", "image"), ("application/pdf", "pdf"))
_DOC_EXT = {".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".csv"}
_ALLOWED_EXT = _DOC_EXT | {".pdf", ".jpg", ".jpeg", ".png", ".webp", ".gif",
                           ".mp4", ".webm", ".mov", ".m4v", ".mp3", ".m4a",
                           ".apk"}  # приложение «Витрина NOVA» (Материалы → APK)
_CHUNK = 1024 * 1024


def lms_base() -> Path:
    return Path(settings.lms_file_dir).resolve()


def file_path(key: str) -> Path:
    base = lms_base()
    path = (base / key).resolve()
    if base not in path.parents:
        raise HTTPException(400, "Некорректный ключ файла")
    return path


def file_kind(mime: str | None, ext: str) -> str:
    for prefix, kind in _KIND_BY_MIME:
        if mime and mime.startswith(prefix):
            return kind
    return "doc" if ext in _DOC_EXT else "other"


async def save_upload(db: Session, up: UploadFile, user: User) -> LmsFile:
    """Пишет файл потоково (видео бывают сотни МБ), создаёт lms_file."""
    name = Path(up.filename or "file").name
    ext = Path(name).suffix.lower()
    if ext not in _ALLOWED_EXT:
        raise HTTPException(415, f"Формат {ext or '?'} не поддерживается")
    mime = up.content_type or mimetypes.guess_type(name)[0] or "application/octet-stream"
    if ext == ".apk":  # браузеры шлют octet-stream — без верного типа Android не предложит установку
        mime = "application/vnd.android.package-archive"
    key = f"app/{date.today():%Y/%m}/{secrets.token_hex(8)}{ext}"
    path = file_path(key)
    path.parent.mkdir(parents=True, exist_ok=True)
    limit = settings.lms_max_upload_mb * 1024 * 1024
    size = 0
    try:
        with path.open("wb") as f:
            while chunk := await up.read(_CHUNK):
                size += len(chunk)
                if size > limit:
                    raise HTTPException(413, f"Файл больше {settings.lms_max_upload_mb} МБ")
                f.write(chunk)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    rec = LmsFile(storage_key=key, original_name=name[:255], mime=mime, size_bytes=size,
                  kind=file_kind(mime, ext), uploaded_by_user_id=user.id)
    db.add(rec)
    db.flush()
    return rec


def file_out(f: LmsFile) -> dict[str, Any]:
    return {"id": f.id, "name": f.original_name, "kind": f.kind, "mime": f.mime,
            "size": f.size_bytes, "url": f"/api/lms/files/{f.id}"}


# ── Формы: проверка ответов ──────────────────────────────────────────────


def grade(form: LmsForm, answers: dict[str, Any]) -> dict[str, Any]:
    """Проверяет ответы. Баллы — только у single/multi с заданным correct.
    Возвращает {score, max_score, passed, missing:[item_id], per_item:{id: bool}}.
    passed = None для форм без правильных ответов (задание/опрос)."""
    score = max_score = 0.0
    missing: list[int] = []
    per_item: dict[int, bool] = {}
    for it in form.items:
        if it.type == "info":
            continue
        val = answers.get(str(it.id))
        empty = val is None or val == "" or val == [] or val == {}
        if it.required and empty:
            missing.append(it.id)
        cfg = it.config or {}
        correct = cfg.get("correct")
        if it.type in ("single", "multi") and correct:
            pts = float(cfg.get("points") or 1)
            max_score += pts
            given = set(val if isinstance(val, list) else [val]) if not empty else set()
            ok = given == set(correct)
            per_item[it.id] = ok
            if ok:
                score += pts
    passed = None
    if max_score:
        need = float((form.settings or {}).get("pass_percent") or 80)
        passed = score * 100 / max_score >= need
    return {"score": score, "max_score": max_score, "passed": passed,
            "missing": missing, "per_item": per_item}


def form_public(form: LmsForm) -> dict[str, Any]:
    """Форма для прохождения — без правильных ответов."""
    items = []
    for it in form.items:
        cfg = dict(it.config or {})
        cfg.pop("correct", None)
        items.append({"id": it.id, "type": it.type, "label": it.label,
                      "required": it.required, "config": cfg})
    s = form.settings or {}
    return {"id": form.id, "kind": form.kind, "title": form.title,
            "description": form.description, "items": items,
            "settings": {k: s[k] for k in ("pass_percent", "max_attempts", "needs_geo", "time_limit_min")
                         if k in s}}


# ── Баллы ────────────────────────────────────────────────────────────────

POINT_REASONS = ("course", "test", "task", "checkin", "badge", "manual", "gift", "import", "quiz",
                 "penalty")


def award(db: Session, user_id: int, amount: int, reason: str, *,
          ref_type: str | None = None, ref_id: int | None = None,
          comment: str | None = None, idem_key: str | None = None,
          by_user_id: int | None = None) -> bool:
    """Начисляет (amount>0) или списывает (<0). С idem_key — не больше одного раза:
    вернёт False, если уже было."""
    if reason not in POINT_REASONS:
        raise ValueError(f"unknown reason {reason}")
    stmt = pg_insert(LmsPointsTx).values(
        user_id=user_id, amount=amount, reason=reason, ref_type=ref_type, ref_id=ref_id,
        comment=comment, idem_key=idem_key, created_by_user_id=by_user_id,
    )
    if idem_key:
        stmt = stmt.on_conflict_do_nothing(index_elements=["idem_key"])
    # rowcount через ORM-Session для insert = -1, поэтому RETURNING
    return db.execute(stmt.returning(LmsPointsTx.id)).first() is not None


def balance(db: Session, user_id: int) -> int:
    return int(db.execute(
        select(func.coalesce(func.sum(LmsPointsTx.amount), 0)).where(LmsPointsTx.user_id == user_id)
    ).scalar_one())


def spend(db: Session, user_id: int, amount: int, **kw: Any) -> None:
    """Списание с проверкой баланса под блокировкой строки пользователя
    (два заказа подарков одновременно не уведут в минус)."""
    db.execute(select(User.id).where(User.id == user_id).with_for_update())
    if balance(db, user_id) < amount:
        raise HTTPException(409, "Недостаточно баллов")
    award(db, user_id, -abs(amount), "gift", **kw)
