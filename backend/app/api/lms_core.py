"""LMS — API общих блоков: файлы, адресация, формы, баллы.

Промоутер: GET /api/lms/files/{id}, GET /api/lms/me/points.
Контент-менеджер (admin или manager с can_manage_content): загрузка файлов,
правила адресации, конструктор форм, ручные начисления баллов.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Cookie, Depends, File, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.deps import COOKIE_NAME, get_current_user, require_admin, user_from_token
from app.db.models import DimPromoter, LmsCourse, LmsFile, LmsForm, LmsFormItem, LmsPointsTx, User
from app.db.session import SessionLocal, get_db
from app.services import lms_core as core

router = APIRouter(prefix="/api/lms", tags=["lms"])

AUDIENCE_OBJECTS = ("course", "post", "task", "document", "doc_folder", "gift", "form", "banner")
# shop — выбор магазина из скоупа заполняющего (только задания, см. lms_tasks)
ITEM_TYPES = ("single", "multi", "text", "link", "number", "photo", "table", "info", "shop")


def lms_staff(user: User = Depends(get_current_user)) -> User:
    return core.require_lms_staff(user)


def content_manager(user: User = Depends(get_current_user)) -> User:
    return core.require_content_manager(user)


# ── Файлы ────────────────────────────────────────────────────────────────


@router.post("/files")
async def upload_file(
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Загрузка — контент-менеджеры (материалы) и промоутеры (фото в ответах
    на задания). Ограничения по формату/размеру — в save_upload."""
    rec = await core.save_upload(db, file, user)
    db.commit()
    return core.file_out(rec)


@router.get("/files/{file_id}")
async def get_file(file_id: int, request: Request, download: bool = False,
                   access_token: str | None = Cookie(default=None, alias=COOKIE_NAME)) -> FileResponse:
    """Отдача с поддержкой Range (перемотка видео) — FileResponse Starlette 1.x.

    async + своя сессия на один заход в пул потоков — как checkin.get_photo
    (02.12.2026): лента/курс с сотней картинок иначе съедает пул соединений БД,
    потому что запрос ждёт поток, уже держа соединение из Depends(get_db)."""
    path, mime, fname, kind = await run_in_threadpool(_file_meta, file_id, access_token, request.url.path)
    # ?download=1 — кнопка «Скачать»: отдаём вложением, а не показом в браузере.
    inline = kind in ("video", "image", "pdf") and not download
    return FileResponse(
        path, media_type=mime,
        filename=fname,
        content_disposition_type="inline" if inline else "attachment",
        headers={"Cache-Control": "private, max-age=86400"},
    )


def _file_meta(file_id: int, access_token: str | None, url_path: str):
    with SessionLocal() as db:
        user_from_token(db, access_token, url_path)  # 401/403 как у get_current_user
        f = db.get(LmsFile, file_id)
        if not f:
            raise HTTPException(404, "Файл не найден")
        path = core.file_path(f.storage_key)
        if not path.exists():
            raise HTTPException(404, "Файл отсутствует в хранилище")
        return path, f.mime or "application/octet-stream", f.original_name or path.name, f.kind


# ── Адресация ────────────────────────────────────────────────────────────


class AudienceRule(BaseModel):
    kind: str
    value: str = ""


def _audience_editor(object_type: str, user: User) -> None:
    if core.can_manage_content(user):
        return
    if object_type == "doc_folder" and user.role == "manager" and (user.can_manage_docs or user.can_manage_posm):
        return
    raise HTTPException(403, "Нет права вести контент обучения")


@router.get("/audience/{object_type}/{object_id}")
def read_audience(object_type: str, object_id: int, user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)) -> list[dict[str, str]]:
    _check_object_type(object_type)
    _audience_editor(object_type, user)
    return core.get_audience(db, object_type, object_id)


@router.put("/audience/{object_type}/{object_id}")
def write_audience(object_type: str, object_id: int, rules: list[AudienceRule],
                   user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> list[dict[str, str]]:
    _check_object_type(object_type)
    _audience_editor(object_type, user)
    data = [r.model_dump() for r in rules]
    if not core.audience_in_scope(db, user, data):
        raise HTTPException(403, "Адресация выходит за ваш скоуп каналов/регионов/городов")
    core.set_audience(db, object_type, object_id, data)
    db.commit()
    return core.get_audience(db, object_type, object_id)


@router.post("/avatar")
async def upload_avatar(file: UploadFile = File(...), user: User = Depends(get_current_user),
                        db: Session = Depends(get_db)) -> dict[str, str]:
    """Своё фото профиля (любой пользователь). Только картинка, до 10 МБ."""
    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(415, "Нужна картинка (JPG, PNG, WEBP)")
    f = await core.save_upload(db, file, user)
    if f.size_bytes > 10 * 1024 * 1024:
        raise HTTPException(413, "Фото больше 10 МБ")
    user.avatar_file_id = f.id
    db.commit()
    return {"avatar_url": f"/api/lms/files/{f.id}"}


@router.delete("/avatar")
def delete_avatar(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, bool]:
    user.avatar_file_id = None
    db.commit()
    return {"ok": True}


@router.post("/admin/users/{user_id}/avatar")
async def admin_upload_avatar(user_id: int, file: UploadFile = File(...), admin: User = Depends(require_admin),
                              db: Session = Depends(get_db)) -> dict[str, str]:
    """Админ ставит фото любому пользователю (страница «Пользователи»)."""
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(404, "Пользователь не найден")
    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(415, "Нужна картинка (JPG, PNG, WEBP)")
    f = await core.save_upload(db, file, admin)
    target.avatar_file_id = f.id
    db.commit()
    return {"avatar_url": f"/api/lms/files/{f.id}"}


@router.delete("/admin/users/{user_id}/avatar")
def admin_delete_avatar(user_id: int, _: User = Depends(require_admin),
                        db: Session = Depends(get_db)) -> dict[str, bool]:
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(404, "Пользователь не найден")
    target.avatar_file_id = None
    db.commit()
    return {"ok": True}


@router.get("/audience-options")
def audience_options(user: User = Depends(get_current_user),
                     db: Session = Depends(get_db)) -> dict[str, Any]:
    _audience_editor("doc_folder", user)
    """Из чего собирать адресацию: каналы/регионы/города магазинов с промоутерами
    и сами промоутеры с аккаунтом — в пределах скоупа менеджера."""
    from app.db.models import DimPromoter, DimShop, PromoterAssignment

    rows = db.execute(
        select(DimShop.channel, DimShop.region, DimShop.city)
        .join(PromoterAssignment, PromoterAssignment.shop_id == DimShop.id)
        .where(PromoterAssignment.valid_to.is_(None)).distinct()
    ).all()
    mgr = core.viewer_for(user, db)
    admin = user.role == "admin"

    def ok(ch: str | None, rg: str | None, ct: str | None) -> bool:
        return admin or (
            (not mgr.channels or ch in mgr.channels)
            and (not mgr.regions or rg in mgr.regions)
            and (not mgr.cities or ct in mgr.cities)
        )

    rows = [r for r in rows if ok(*r)]
    proms = []
    for p, u in db.execute(
        select(DimPromoter, User).join(User, User.id == DimPromoter.user_id)
        .where(DimPromoter.is_active.is_(True)).order_by(DimPromoter.full_name)
    ).all():
        if admin or not mgr.channels or p.channel in mgr.channels:
            proms.append({"user_id": u.id, "name": p.full_name, "channel": p.channel,
                          "region": p.lms_region})
    return {
        "can_all": core.can_address_all(db, user),
        "channels": sorted({r[0] for r in rows if r[0]}),
        "regions": sorted({r[1] for r in rows if r[1]}),
        "cities": sorted({r[2] for r in rows if r[2]}),
        "promoters": proms,
    }


def _check_object_type(t: str) -> None:
    if t not in AUDIENCE_OBJECTS:
        raise HTTPException(404, "Неизвестный тип объекта")


# ── Формы (конструктор) ──────────────────────────────────────────────────


class FormItemIn(BaseModel):
    id: int | None = None
    type: str
    label: str
    required: bool = True
    config: dict[str, Any] | None = None


class FormIn(BaseModel):
    kind: str = Field(pattern="^(test|task|poll)$")
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    settings: dict[str, Any] | None = None
    items: list[FormItemIn] = []


def _form_full(form: LmsForm) -> dict[str, Any]:
    return {
        "id": form.id, "kind": form.kind, "title": form.title,
        "description": form.description, "settings": form.settings or {},
        "items": [{"id": i.id, "type": i.type, "label": i.label, "required": i.required,
                   "config": i.config or {}} for i in form.items],
        "source": form.source, "updated_at": form.updated_at,
    }


def _apply_items(form: LmsForm, items: list[FormItemIn]) -> None:
    """Заменяет список вопросов, сохраняя id существующих (ответы ссылаются
    на item_id — переписывать их нельзя)."""
    old = {i.id: i for i in form.items}
    new: list[LmsFormItem] = []
    for pos, it in enumerate(items):
        if it.type not in ITEM_TYPES:
            raise HTTPException(422, f"Неизвестный тип вопроса: {it.type}")
        cfg = it.config or {}
        if it.type == "shop":
            cfg = {k: v for k, v in cfg.items() if k == "channels"}  # варианты — на лету по скоупу
        if it.type in ("single", "multi"):
            opts = cfg.get("options") or []
            if len(opts) < 2:
                raise HTTPException(422, f"«{it.label[:40]}»: нужно минимум 2 варианта")
            ids = {o.get("id") for o in opts}
            if any(c not in ids for c in cfg.get("correct") or []):
                raise HTTPException(422, f"«{it.label[:40]}»: правильный ответ не из вариантов")
        row = old.get(it.id) if it.id else None
        if row is None:
            row = LmsFormItem()
        row.position, row.type, row.label = pos, it.type, it.label
        row.required, row.config = it.required, cfg
        new.append(row)
    form.items = new


@router.get("/forms/{form_id}")
def read_form(form_id: int, _: User = Depends(content_manager),
              db: Session = Depends(get_db)) -> dict[str, Any]:
    form = db.get(LmsForm, form_id)
    if not form:
        raise HTTPException(404, "Форма не найдена")
    return _form_full(form)


@router.post("/forms")
def create_form(body: FormIn, user: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    form = LmsForm(kind=body.kind, title=body.title, description=body.description,
                   settings=body.settings, created_by_user_id=user.id)
    db.add(form)
    _apply_items(form, body.items)
    db.commit()
    db.refresh(form)
    return _form_full(form)


@router.put("/forms/{form_id}")
def update_form(form_id: int, body: FormIn, _: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    form = db.get(LmsForm, form_id)
    if not form:
        raise HTTPException(404, "Форма не найдена")
    form.kind, form.title = body.kind, body.title
    form.description, form.settings = body.description, body.settings
    _apply_items(form, body.items)
    db.commit()
    db.refresh(form)
    return _form_full(form)


# ── Баллы ────────────────────────────────────────────────────────────────


REASON_LABEL = {"course": "Курс пройден", "test": "Тест", "task": "Задание принято",
                "checkin": "Отметки", "badge": "Награда", "manual": "Начислил тренер",
                "gift": "Подарок", "import": "Перенос из EKVIO",
                "quiz": "Викторина дня", "penalty": "Штраф: курс/тест не пройден в срок"}


def _promoter_totals(db: Session, since: datetime | None = None) -> dict[int, int]:
    """user_id → сумма начислений (только плюсы: подарки не роняют в рейтинге)
    у активных промоутеров со входом."""
    q = (select(LmsPointsTx.user_id, func.sum(LmsPointsTx.amount))
         .join(DimPromoter, DimPromoter.user_id == LmsPointsTx.user_id)
         # возвраты за отменённые подарки (reason='gift', +) — не заработок
         .where(DimPromoter.is_active.is_(True), LmsPointsTx.amount > 0, LmsPointsTx.reason != "gift"))
    if since is not None:
        q = q.where(LmsPointsTx.created_at >= since)
    return {u: int(t) for u, t in db.execute(q.group_by(LmsPointsTx.user_id))}


def _promoter_regions(db: Session) -> dict[int, str | None]:
    """user_id активного промоутера → регион (по текущему магазину, как в адресации)."""
    out: dict[int, str | None] = {}
    for p in db.execute(select(DimPromoter).where(
            DimPromoter.is_active.is_(True), DimPromoter.user_id.is_not(None))).scalars():
        u = db.get(User, p.user_id)
        out[p.user_id] = next(iter(core.viewer_for(u, db).regions), None) if u else p.lms_region
    return out


def _month_start() -> datetime:
    now = datetime.now(ZoneInfo("Asia/Almaty"))
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def _place(totals: dict[int, int], user_id: int, pool: set[int]) -> dict[str, int] | None:
    """Место среди pool по сумме (равные суммы — одно место). Без баллов — None."""
    mine = totals.get(user_id, 0)
    if mine <= 0:
        return None
    return {"place": 1 + sum(1 for u in pool if totals.get(u, 0) > mine), "of": len(pool)}


@router.get("/leaderboard")
def leaderboard(period: str = "month", region: bool = False,
                user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Рейтинг промоутеров по заработанным баллам: за месяц или за всё время,
    по всей стране или по своему региону (у сотрудника — регионы его скоупа)."""
    regions = _promoter_regions(db)
    v = core.viewer_for(user, db)
    my_regions = set(v.regions)
    pool = {u for u, r in regions.items() if r and r in my_regions} if region else set(regions)
    totals = _promoter_totals(db, _month_start() if period == "month" else None)
    users = {u.id: u for u in db.execute(select(User).where(User.id.in_(pool or [0]))).scalars()}
    rows = sorted(((u, totals.get(u, 0)) for u in pool if totals.get(u, 0) > 0), key=lambda x: -x[1])
    out, place, prev = [], 0, None
    for i, (uid, pts) in enumerate(rows):
        if pts != prev:
            place, prev = i + 1, pts
        u = users.get(uid)
        out.append({"place": place, "user_id": uid, "name": u.full_name if u else None,
                    "avatar_url": f"/api/lms/files/{u.avatar_file_id}" if u and u.avatar_file_id else None,
                    "region": regions.get(uid), "points": pts, "me": uid == user.id})
    return {"period": "month" if period == "month" else "total",
            "region": ", ".join(sorted(my_regions)) if region else None,
            "of": len(pool), "rows": out[:100],
            "me": next((r for r in out if r["me"]), None),
            "is_participant": user.id in pool}


@router.get("/me/points")
def my_points(user: User = Depends(get_current_user), db: Session = Depends(get_db),
              limit: int = 50) -> dict[str, Any]:
    rows = db.execute(
        select(LmsPointsTx).where(LmsPointsTx.user_id == user.id)
        .order_by(LmsPointsTx.created_at.desc()).limit(min(limit, 200))
    ).scalars().all()
    # Названия того, за что начислено (курс / задание).
    course_ids = {r.ref_id for r in rows if r.ref_type == "course" and r.ref_id}
    form_ids = {r.ref_id for r in rows if r.ref_type == "task" and r.ref_id}
    titles = {("course", i): t for i, t in db.execute(
        select(LmsCourse.id, LmsCourse.title).where(LmsCourse.id.in_(course_ids or [0])))}
    titles.update({("task", i): t for i, t in db.execute(
        select(LmsForm.id, LmsForm.title).where(LmsForm.id.in_(form_ids or [0])))})
    # Рейтинг: среди всех активных промоутеров и внутри своего региона.
    regions = _promoter_regions(db)
    pool = set(regions)
    v = core.viewer_for(user, db)
    region_pool = {u for u, r in regions.items() if r and r in v.regions}
    month = _promoter_totals(db, _month_start())
    total = _promoter_totals(db)
    is_staff = user.id not in pool
    if is_staff:
        # Сотрудник: рейтинг — только среди промоутеров, ему считаем свой заработок отдельно.
        def earned(since: datetime | None = None) -> int:
            q = select(func.coalesce(func.sum(LmsPointsTx.amount), 0)).where(
                LmsPointsTx.user_id == user.id, LmsPointsTx.amount > 0, LmsPointsTx.reason != "gift")
            if since is not None:
                q = q.where(LmsPointsTx.created_at >= since)
            return int(db.execute(q).scalar_one())
        total, month = {user.id: earned()}, {user.id: earned(_month_start())}
    return {
        "is_staff": is_staff,
        "balance": core.balance(db, user.id),
        "earned_total": total.get(user.id, 0),
        "earned_month": month.get(user.id, 0),
        "rank_total": _place(total, user.id, pool) if user.id in pool else None,
        "rank_month": _place(month, user.id, pool) if user.id in pool else None,
        "rank_month_region": _place(month, user.id, region_pool) if user.id in region_pool else None,
        "region": next(iter(v.regions), None),
        "history": [{"id": r.id, "amount": r.amount, "reason": r.reason,
                     "label": REASON_LABEL.get(r.reason, r.reason),
                     "title": titles.get((r.ref_type, r.ref_id)) if r.ref_type else None,
                     "comment": r.comment, "at": r.created_at} for r in rows],
    }


@router.get("/admin/points")
def points_board(staff: User = Depends(lms_staff), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Рейтинг активных промоутеров: баланс, всего заработано, за месяц."""
    bal = {u: int(t) for u, t in db.execute(
        select(LmsPointsTx.user_id, func.sum(LmsPointsTx.amount)).group_by(LmsPointsTx.user_id))}
    total, month = _promoter_totals(db), _promoter_totals(db, _month_start())
    out = []
    mgr = core.viewer_for(staff, db)
    for p in db.execute(select(DimPromoter).where(
            DimPromoter.is_active.is_(True), DimPromoter.user_id.is_not(None))).scalars():
        u = db.get(User, p.user_id)
        v = core.viewer_for(u, db) if u else None
        if v is None or not core.sees_promoter(staff, mgr, v):
            continue
        out.append({"user_id": p.user_id, "name": p.full_name, "channel": p.channel,
                    "region": next(iter(v.regions), None) if v else p.lms_region,
                    "city": next(iter(v.cities), None) if v else p.lms_city,
                    "balance": bal.get(p.user_id, 0), "earned_total": total.get(p.user_id, 0),
                    "earned_month": month.get(p.user_id, 0)})
    out.sort(key=lambda r: (-r["earned_month"], -r["earned_total"], r["name"]))
    return out


@router.get("/admin/points/{user_id}")
def points_history(user_id: int, staff: User = Depends(lms_staff),
                   db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    u = db.get(User, user_id)
    if not u or not core.sees_promoter(staff, core.viewer_for(staff, db), core.viewer_for(u, db)):
        raise HTTPException(404, "Промоутер не найден")
    rows = db.execute(select(LmsPointsTx).where(LmsPointsTx.user_id == user_id)
                      .order_by(LmsPointsTx.created_at.desc()).limit(200)).scalars().all()
    return [{"amount": r.amount, "label": REASON_LABEL.get(r.reason, r.reason),
             "comment": r.comment, "at": r.created_at} for r in rows]


class ManualPointsIn(BaseModel):
    user_id: int
    amount: int = Field(ne=0, ge=-100000, le=100000)
    comment: str = Field(min_length=1, max_length=500)


@router.post("/points/manual")
def manual_points(body: ManualPointsIn, user: User = Depends(content_manager),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    target = db.get(User, body.user_id)
    if not target:
        raise HTTPException(404, "Пользователь не найден")
    core.award(db, target.id, body.amount, "manual", comment=body.comment,
               by_user_id=user.id)
    db.commit()
    return {"user_id": target.id, "balance": core.balance(db, target.id),
            "at": datetime.now().isoformat()}
