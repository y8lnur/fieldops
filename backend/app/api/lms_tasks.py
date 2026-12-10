"""LMS — задания по запросу (замена «Заданий» EKVIO).

Задание = lms_form(kind='task'); его настройки — в form.settings:
  status        draft | published | archived
  recurrence    once (сдать один раз) | weekly (каждую неделю заново, неделя пн–вс)
                weekly: ответ помнит свою неделю (lms_submission.period_start). Несданную
                (или на доработке) прошлую неделю можно сдать позже: в понедельник до
                GRACE_HOUR ответ сам идёт за прошлую неделю, дальше промоутер выбирает
                «за прошлую / за эту». Глубже прошлой недели — нельзя.
  deadline_at   ISO-дата/время или null
  needs_review  true → ответ «На проверке» у проверяющего; false → принят сразу
  points        баллы за принятый ответ (lms_points_tx, idem по ответу)
  category, submitted_text, success_text, needs_geo
Ответ = lms_submission(context_type='task', context_id=form.id).
Статусы ответа: submitted (на проверке) | rework (требует доработки) |
rejected (отклонено) | approved (принято). На доработке промоутер правит
тот же ответ (attempt_no растёт). Кому видно — lms_audience(object_type='task').

recurrence=always — сдавать сколько угодно раз (фотоотчёт по каждому визиту).
staff_positions (напр. ["RM","BA"]) — задание назначено сотрудникам этих
должностей; промоутерам — отдельно, адресацией. Одно другому не мешает.
Поле type='shop' — выбор магазина: варианты строятся на лету из магазинов
скоупа того, кто заполняет (канал × регион × город; config.channels сужает).
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from app.api.lms_core import FormItemIn, _apply_items, content_manager, lms_staff
from app.api.lms_courses import learner
from app.db.models import DimPromoter, DimShop, LmsForm, LmsSubmission, User
from app.services.shops import shop_label
from app.db.session import get_db
from app.services import lms_core as core

router = APIRouter(prefix="/api/lms", tags=["lms-tasks"])

TZ = ZoneInfo("Asia/Almaty")
# archived — ответы, перенесённые из EKVIO и там не проверенные (архив 2026-11): не в очереди, баллов нет
SUB_STATUSES = ("submitted", "rework", "rejected", "approved", "archived")
TASK_ITEM_TYPES = ("text", "link", "number", "photo", "single", "multi", "info", "shop")
STAFF_POSITIONS = ("RM", "BA", "TRAINER", "KAM")
URL_RE = re.compile(r"^https?://\S+\.\S+", re.I)
DEFAULTS: dict[str, Any] = {
    "status": "draft", "recurrence": "once", "deadline_at": None, "needs_review": True,
    "points": 0, "category": None, "needs_geo": False, "staff_positions": None,
    # 13.11.2026: не показывать плашку «Новое задание» на главной промоутера (в «Заданиях» остаётся).
    "hide_home": False,
    "submitted_text": "Результаты будут доступны после проверки",
    "success_text": "Мы всё получили",
    # Казахская версия (05.11.2026): {"title", "description", "items": {"<item_id>":
    # {"label", "options": {"<opt_id>": текст}}}} — по id поля и варианта, поэтому
    # переживает правку задания в редакторе. Отдаётся при ?lang=kk.
    "kk": None,
}


def _kk(f: LmsForm, lang: str | None) -> dict[str, Any] | None:
    return (_settings(f).get("kk") or None) if lang == "kk" else None


def _localize(form: dict[str, Any], f: LmsForm, lang: str | None) -> dict[str, Any]:
    """Подменяет заголовок, описание, подписи полей и варианты на казахские (если есть)."""
    kk = _kk(f, lang)
    if not kk:
        return form
    form["title"] = kk.get("title") or form["title"]
    form["description"] = kk.get("description") or form["description"]
    for it in form["items"]:
        ik = (kk.get("items") or {}).get(str(it["id"])) or {}
        it["label"] = ik.get("label") or it["label"]
        opts = (it.get("config") or {}).get("options")
        if opts and ik.get("options"):
            it["config"]["options"] = [{**o, "text": ik["options"].get(str(o.get("id"))) or o.get("text")}
                                       for o in opts]
    return form


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _settings(f: LmsForm) -> dict[str, Any]:
    return {**DEFAULTS, **(f.settings or {})}


# Ответы в админке/отчётах: сданные на платформе + перенесённые из EKVIO (scripts.import_ekvio).
# До 06.11.2026 EKVIO-ответы (44 762) на страницах заданий не показывались вовсе.
ADMIN_CONTEXTS = ("task", "ekvio_task")


GRACE_HOUR = 12  # в понедельник до 12:00 (Алматы) несданная прошлая неделя сдаётся без вопроса


def _week_of(ts: datetime) -> date:
    """Понедельник недели (по Алматы), в которую попадает момент ts."""
    local = ts.astimezone(TZ)
    return (local - timedelta(days=local.weekday())).date()


def _week_utc(wk: date) -> datetime:
    return datetime(wk.year, wk.month, wk.day, tzinfo=TZ).astimezone(timezone.utc)


def week_label(wk: date | None) -> str | None:
    if wk is None:
        return None
    end = wk + timedelta(days=6)
    return f"{wk:%d.%m}–{end:%d.%m}"


def _sub_week(s: LmsSubmission) -> date | None:
    """Неделя ответа: записанная при сдаче, у старых ответов — по дате начала/сдачи."""
    if s.period_start:
        return s.period_start
    ts = s.started_at or s.submitted_at
    return _week_of(ts) if ts else None


def _sub_for_week(db: Session, f: LmsForm, user_id: int, wk: date) -> LmsSubmission | None:
    """Ответ пользователя за неделю wk (последний). Старые ответы без period_start —
    по started_at внутри недели."""
    a, b = _week_utc(wk), _week_utc(wk + timedelta(days=7))
    q = select(LmsSubmission).where(
        LmsSubmission.form_id == f.id, LmsSubmission.user_id == user_id,
        LmsSubmission.context_type == "task",
        (LmsSubmission.period_start == wk)
        | (LmsSubmission.period_start.is_(None) & (LmsSubmission.started_at >= a) & (LmsSubmission.started_at < b)),
    )
    return db.execute(q.order_by(LmsSubmission.started_at.desc())).scalars().first()


def _current(db: Session, f: LmsForm, user_id: int) -> LmsSubmission | None:
    """Ответ пользователя за текущий период (последний): weekly — за эту неделю."""
    if _settings(f)["recurrence"] == "weekly":
        return _sub_for_week(db, f, user_id, _week_of(_now()))
    q = select(LmsSubmission).where(
        LmsSubmission.form_id == f.id, LmsSubmission.user_id == user_id,
        LmsSubmission.context_type == "task",
    )
    return db.execute(q.order_by(LmsSubmission.started_at.desc())).scalars().first()


def _weekly_state(db: Session, f: LmsForm, user_id: int) -> dict[str, Any]:
    """Еженедельное задание: какие недели сейчас можно сдать.
    weeks — открытые недели (сначала прошлая), auto — прошлая идёт без выбора
    (понедельник до GRACE_HOUR), show — ответ, который показываем по умолчанию."""
    now = _now()
    cur = _week_of(now)
    prev = cur - timedelta(days=7)
    cur_s = _sub_for_week(db, f, user_id, cur)
    prev_s = None
    prev_open = False
    created = f.created_at
    if created is None or created < _week_utc(cur):  # задание было уже на прошлой неделе
        prev_s = _sub_for_week(db, f, user_id, prev)
        prev_open = _can_submit(prev_s)
    cur_open = _can_submit(cur_s)
    local = now.astimezone(TZ)
    auto = prev_open and local.weekday() == 0 and local.hour < GRACE_HOUR
    weeks = []
    if prev_open:
        weeks.append({"key": prev.isoformat(), "label": week_label(prev), "current": False,
                      "submission": _sub_out(prev_s)})
    if cur_open and not auto:
        weeks.append({"key": cur.isoformat(), "label": week_label(cur), "current": True,
                      "submission": _sub_out(cur_s)})
    # по умолчанию: открытая неделя, если она одна; иначе — эта неделя
    show = prev_s if (auto or (prev_open and not cur_open)) else cur_s
    return {"weeks": weeks, "auto": prev.isoformat() if auto else None, "show": show,
            "prev_open": prev_open, "cur": cur, "prev": prev,
            "cur_s": cur_s, "prev_s": prev_s}


def _sub_out(s: LmsSubmission | None) -> dict[str, Any] | None:
    if not s:
        return None
    return {"id": s.id, "status": s.status, "answers": s.answers or {}, "attempt": s.attempt_no,
            "submitted_at": s.submitted_at, "reviewed_at": s.reviewed_at, "review_note": s.review_note}


def _can_submit(s: LmsSubmission | None, f: LmsForm | None = None) -> bool:
    if f is not None and _settings(f)["recurrence"] == "always":
        return True  # каждый отчёт — новый ответ
    return s is None or s.status == "rework"


def _staff_only(f: LmsForm) -> list[str] | None:
    return _settings(f)["staff_positions"] or None


def _for_me(f: LmsForm, user: User) -> bool:
    """Назначено ли задание этому сотруднику (по должности)."""
    pos = _staff_only(f) or []
    return bool(pos) and (user.role == "admin" or (user.role == "manager" and user.position in pos))


# Сеть в подписи магазина — чтобы искать по «Эврика», «Мечта» и т.п.
CHAIN = {"MM": "Мечта", "TD": "Технодом", "SU": "Sulpak", "EV": "Evrika (Эврика)", "KC": "Kaspi",
         "BEE": "Beeline", "ALS": "Alser", "DNS": "DNS", "T2": "Tele2"}


def _shop_options(db: Session, user: User, cfg: dict[str, Any]) -> list[dict[str, Any]]:
    """Магазины, из которых выбирает заполняющий: его скоуп (admin — все)."""
    q = select(DimShop).where(DimShop.type.is_distinct_from("Online"))
    if cfg.get("channels"):
        q = q.where(DimShop.channel.in_(cfg["channels"]))
    v = core.viewer_for(user, db)
    if user.role != "admin":
        if v.shops:  # промоутер — свой магазин
            q = q.where(DimShop.id.in_([int(x) for x in v.shops]))
        else:
            if v.channels:
                q = q.where(DimShop.channel.in_(v.channels))
            if v.regions:
                q = q.where(DimShop.region.in_(v.regions))
            if v.cities:
                q = q.where(DimShop.city.in_(v.cities))
    shops = db.execute(q.order_by(DimShop.city, DimShop.name)).scalars().all()
    return [{"id": sh.id, "text": f"{sh.city or '—'} · {CHAIN.get(sh.channel or '', sh.channel or '')} · {shop_label(sh)}"}
            for sh in shops]


def _form_for(db: Session, f: LmsForm, user: User) -> dict[str, Any]:
    """form_public + варианты для полей «Магазин» под этого пользователя."""
    out = core.form_public(f)
    for it in out["items"]:
        if it["type"] == "shop":
            it["config"] = {**(it["config"] or {}), "options": _shop_options(db, user, it["config"] or {})}
    return out


# ── Промоутер ────────────────────────────────────────────────────────────


def _visible_task(db: Session, task_id: int, user: User) -> LmsForm:
    f = db.get(LmsForm, task_id)
    v = core.viewer_for(user, db)
    if not f or f.kind != "task":
        raise HTTPException(404, "Задание не найдено")
    if v.is_staff:
        # сотрудник сдаёт только назначенное его должности (админ — любое)
        if not _for_me(f, user) and user.role != "admin":
            raise HTTPException(404, "Задание не найдено")
        return f
    if not v.is_staff and (_settings(f)["status"] != "published" or not core.is_visible(db, "task", f.id, v)):
        raise HTTPException(404, "Задание не найдено")
    return f


@router.get("/tasks")
def my_tasks(lang: str | None = None, user: User = Depends(learner),
             db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    v = core.viewer_for(user, db)
    forms = [f for f in db.execute(select(LmsForm).where(LmsForm.kind == "task")).scalars()
             if _settings(f)["status"] == "published"]
    # Промоутер — задания по адресации; сотрудник — только задания для его должности.
    if v.is_staff:
        ids = {f.id for f in forms if _for_me(f, user)}
    else:
        ids = core.visible_ids(db, "task", v, [f.id for f in forms])
    rows = []
    for f in forms:
        if f.id not in ids:
            continue
        st = _settings(f)
        ws = _weekly_state(db, f, user.id) if st["recurrence"] == "weekly" else None
        s = ws["show"] if ws else _current(db, f, user.id)
        status = s.status if s else "new"
        if st["recurrence"] == "always" and status != "rework":
            status = "new"
        if ws and ws["weeks"] and status not in ("new", "rework"):
            status = "new"  # эта неделя сдана, но прошлая ещё открыта
        kk = _kk(f, lang) or {}
        rows.append({"id": f.id, "title": kk.get("title") or f.title,
                     "description": kk.get("description") or f.description,
                     "category": st["category"], "recurrence": st["recurrence"],
                     "deadline_at": st["deadline_at"], "points": st["points"],
                     "hide_home": bool(st["hide_home"]),
                     "status": status, "can_submit": bool(ws["weeks"]) if ws else _can_submit(s, f),
                     "prev_open": bool(ws and ws["prev_open"]),
                     "my_count": _count_mine(db, f, user.id) if st["recurrence"] == "always" else None})
    # Сначала то, что нужно сделать: новые и на доработке.
    order = {"rework": 0, "new": 1, "submitted": 2, "rejected": 3, "approved": 4, "archived": 5}
    rows.sort(key=lambda r: (order.get(r["status"], 9), r["deadline_at"] or "9999"))
    return rows


@router.get("/tasks/{task_id}")
def task_detail(task_id: int, lang: str | None = None, user: User = Depends(learner),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    f = _visible_task(db, task_id, user)
    st = _settings(f)
    ws = _weekly_state(db, f, user.id) if st["recurrence"] == "weekly" else None
    s = ws["show"] if ws else _current(db, f, user.id)
    if st["recurrence"] == "always" and s and s.status != "rework":
        s = None  # каждый раз — чистая форма
    form = _localize(_form_for(db, f, user), f, lang)
    if core.viewer_for(user, db).is_staff:
        _attach_done(db, f, form)
    return {**form, "recurrence": st["recurrence"], "deadline_at": st["deadline_at"],
            "points": st["points"], "needs_geo": st["needs_geo"],
            "submitted_text": st["submitted_text"], "success_text": st["success_text"],
            "submission": _sub_out(s), "can_submit": bool(ws["weeks"]) if ws else _can_submit(s, f),
            "weeks": ws["weeks"] if ws else None, "week_auto": ws["auto"] if ws else None,
            "my_count": _count_mine(db, f, user.id) if st["recurrence"] == "always" else None}


def _attach_done(db: Session, f: LmsForm, form: dict[str, Any]) -> None:
    """Сотрудникам: по каждому полю «Магазин» — где задание уже сдано (кем угодно):
    сколько раз, когда последний раз, кто. Только магазины из вариантов этого поля
    (скоуп заполняющего); отклонённые сдачи не считаются."""
    subs = db.execute(
        select(LmsSubmission.answers, LmsSubmission.submitted_at, User.full_name, DimPromoter.full_name)
        .join(User, User.id == LmsSubmission.user_id)
        .outerjoin(DimPromoter, DimPromoter.user_id == User.id)
        .where(LmsSubmission.form_id == f.id, LmsSubmission.context_type.in_(ADMIN_CONTEXTS),
               LmsSubmission.submitted_at.is_not(None), LmsSubmission.status != "rejected")
    ).all()
    for it in form["items"]:
        if it["type"] != "shop":
            continue
        names = {o["id"]: o["text"] for o in it["config"].get("options", [])}
        agg: dict[int, dict[str, Any]] = {}
        for ans, at, uname, pname in subs:
            raw = (ans or {}).get(str(it["id"]))
            if not str(raw or "").isdigit() or int(raw) not in names:
                continue
            a = agg.setdefault(int(raw), {"id": int(raw), "text": names[int(raw)], "n": 0, "last": None, "who": []})
            a["n"] += 1
            if a["last"] is None or at > a["last"]:
                a["last"] = at
            who = pname or uname
            if who and who not in a["who"]:
                a["who"].append(who)
        it["config"]["done"] = [{**a, "last": a["last"].isoformat()} for a in
                                sorted(agg.values(), key=lambda x: x["last"], reverse=True)]


def _count_mine(db: Session, f: LmsForm, user_id: int) -> int:
    return db.execute(select(func.count()).select_from(LmsSubmission).where(
        LmsSubmission.form_id == f.id, LmsSubmission.user_id == user_id,
        LmsSubmission.context_type == "task", LmsSubmission.submitted_at.is_not(None))).scalar_one()


class TaskAnswerIn(BaseModel):
    answers: dict[str, Any]
    lat: float | None = None
    lon: float | None = None
    week: str | None = None  # weekly: понедельник недели, за которую ответ (ISO-дата)


def _validate(f: LmsForm, answers: dict[str, Any], allowed_shops: dict[int, set[int]] | None = None) -> dict[str, Any]:
    missing: list[int] = []
    clean: dict[str, Any] = {}
    for it in f.items:
        if it.type == "info":
            continue
        val = answers.get(str(it.id))
        if isinstance(val, str):
            val = val.strip()
        empty = val is None or val == "" or val == []
        if empty:
            if it.required:
                missing.append(it.id)
            continue
        if it.type == "link" and not URL_RE.match(str(val)):
            raise HTTPException(422, {"message": f"«{it.label}»: нужна ссылка, начинается с https://",
                                      "missing": [it.id]})
        if it.type == "photo" and not (isinstance(val, list) and all(isinstance(x, int) for x in val)):
            raise HTTPException(422, f"«{it.label}»: загрузите фото")
        if it.type == "shop":
            try:
                val = int(val)
            except (TypeError, ValueError):
                raise HTTPException(422, f"«{it.label}»: выберите магазин из списка")
            if allowed_shops is not None and val not in allowed_shops.get(it.id, set()):
                raise HTTPException(422, f"«{it.label}»: этот магазин не в вашем регионе")
        clean[str(it.id)] = val
    if missing:
        raise HTTPException(422, {"message": "Заполните все обязательные поля", "missing": missing})
    return clean


@router.post("/tasks/{task_id}/submit")
def submit_task(task_id: int, body: TaskAnswerIn, user: User = Depends(learner),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    f = _visible_task(db, task_id, user)
    st = _settings(f)
    if st["deadline_at"] and datetime.fromisoformat(st["deadline_at"]) < _now():
        raise HTTPException(409, "Срок сдачи задания прошёл")
    wk: date | None = None
    if st["recurrence"] == "weekly":
        ws = _weekly_state(db, f, user.id)
        open_keys = [w["key"] for w in ws["weeks"]]
        if not open_keys:
            raise HTTPException(409, "Ответ за эту неделю уже отправлен")
        if body.week:
            if body.week not in open_keys:
                raise HTTPException(409, "За эту неделю ответ уже отправлен")
            key = body.week
        elif ws["auto"] or len(open_keys) == 1:
            key = open_keys[0]
        else:
            raise HTTPException(422, "Выберите, за какую неделю отчёт")
        wk = date.fromisoformat(key)
        s = ws["prev_s"] if wk == ws["prev"] else ws["cur_s"]
    else:
        s = _current(db, f, user.id)
    if st["recurrence"] == "always" and s and s.status != "rework":
        s = None  # новый отчёт — новый ответ
    if not _can_submit(s, f):
        raise HTTPException(409, "Ответ уже отправлен" if st["recurrence"] == "once"
                            else "Ответ за эту неделю уже отправлен")
    allowed = {it.id: {o["id"] for o in _shop_options(db, user, it.config or {})}
               for it in f.items if it.type == "shop"}
    answers = _validate(f, body.answers, allowed)
    if s is None:
        s = LmsSubmission(form_id=f.id, user_id=user.id, context_type="task", context_id=f.id,
                          attempt_no=1, started_at=_now(), period_start=wk)
        db.add(s)
    else:
        s.attempt_no += 1
    s.answers, s.submitted_at, s.lat, s.lon = answers, _now(), body.lat, body.lon
    s.review_note = None
    if st["needs_review"]:
        s.status = "submitted"
    else:
        db.flush()  # нужен s.id: idem_key баллов = task_sub:<id>; без flush был task_sub:None
        #             и баллы за задание без проверки получал только первый сдавший
        _approve(db, f, s, None)
    db.commit()
    return {"status": s.status,
            "message": st["submitted_text"] if s.status == "submitted" else st["success_text"]}


def _approve(db: Session, f: LmsForm, s: LmsSubmission, by: User | None) -> None:
    s.status, s.reviewed_at = "approved", _now()
    s.reviewed_by_user_id = by.id if by else None
    pts = int(_settings(f)["points"] or 0)
    if pts:
        core.award(db, s.user_id, pts, "task", ref_type="task", ref_id=f.id,
                   idem_key=f"task_sub:{s.id}", by_user_id=by.id if by else None)


# ── Контент-менеджер / сотрудники ────────────────────────────────────────


def _sees_author(staff: User, mgr: core.Viewer, author: User, av: core.Viewer) -> bool:
    """Чей ответ видит сотрудник (как в отметках): admin — все; сам — свои;
    промоутеры скоупа — все, кроме KAM; RM ещё и BA своего скоупа."""
    if staff.role == "admin" or author.id == staff.id:
        return True
    if staff.position == "KAM":
        return False
    if author.role == "promoter":
        return core.sees_promoter(staff, mgr, av)
    return (staff.position == "RM" and author.role == "manager" and author.position == "BA"
            and core.sees_promoter(staff, mgr, av))


def _my_users(db: Session, staff: User) -> set[int] | None:
    """user_id подопечных сотрудника (промоутеры, у RM — и BA); None = всех (admin)."""
    if staff.role == "admin":
        return None
    mgr = core.viewer_for(staff, db)
    out = set()
    ids = [uid for (uid,) in db.execute(select(DimPromoter.user_id).where(DimPromoter.user_id.is_not(None)))]
    if staff.position == "RM":
        ids += [uid for (uid,) in db.execute(select(User.id).where(User.role == "manager", User.position == "BA"))]
    for uid in ids:
        u = db.get(User, uid)
        if u and u.id != staff.id and _sees_author(staff, mgr, u, core.viewer_for(u, db)):
            out.add(uid)
    return out


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    settings: dict[str, Any] = {}
    items: list[FormItemIn] = []


def _task_full(db: Session, f: LmsForm) -> dict[str, Any]:
    return {"id": f.id, "title": f.title, "description": f.description, "settings": _settings(f),
            "items": [{"id": i.id, "type": i.type, "label": i.label, "required": i.required,
                       "config": i.config or {}} for i in f.items],
            "audience": core.get_audience(db, "task", f.id), "updated_at": f.updated_at}


def _apply_task(f: LmsForm, body: TaskIn) -> None:
    for it in body.items:
        if it.type not in TASK_ITEM_TYPES:
            raise HTTPException(422, f"Тип поля {it.type} в задании не поддерживается")
    st = {**DEFAULTS, **{k: v for k, v in body.settings.items() if k in DEFAULTS}}
    if st["status"] not in ("draft", "published", "archived"):
        raise HTTPException(422, "Неизвестный статус")
    if st["recurrence"] not in ("once", "weekly", "always"):
        raise HTTPException(422, "Неизвестная периодичность")
    pos = [x for x in (st["staff_positions"] or []) if x in STAFF_POSITIONS]
    st["staff_positions"] = pos or None
    if st["status"] == "published" and not body.items:
        raise HTTPException(422, "Добавьте хотя бы одно поле")
    f.title, f.description, f.settings = body.title, body.description, st
    _apply_items(f, body.items)


@router.get("/admin/tasks")
def admin_tasks(staff: User = Depends(lms_staff), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    forms = db.execute(select(LmsForm).where(LmsForm.kind == "task")
                       .order_by(LmsForm.updated_at.desc())).scalars().all()
    counts: dict[int, dict[str, int]] = {}
    mine = _my_users(db, staff)
    for fid, status, uid, ctx in db.execute(
            select(LmsSubmission.form_id, LmsSubmission.status, LmsSubmission.user_id,
                   LmsSubmission.context_type)
            .where(LmsSubmission.context_type.in_(ADMIN_CONTEXTS))):
        if mine is None or uid in mine or uid == staff.id:
            c = counts.setdefault(fid, {})
            # свои ответы считаем во «всего», но не в «на проверке» — их проверяет руководитель;
            # непроверенные в EKVIO — тоже не в «на проверке» (старая очередь, см. «Архив EKVIO»)
            key = ("own_submitted" if uid == staff.id and status == "submitted" and mine is not None
                   else "ekvio_submitted" if ctx == "ekvio_task" and status == "submitted" else status)
            c[key] = c.get(key, 0) + 1
    out = []
    for f in forms:
        st, c = _settings(f), counts.get(f.id, {})
        out.append({"id": f.id, "title": f.title, "status": st["status"], "category": st["category"],
                    "recurrence": st["recurrence"], "deadline_at": st["deadline_at"], "points": st["points"],
                    "pending": c.get("submitted", 0), "total": sum(c.values()),
                    "approved": c.get("approved", 0), "source": f.source, "updated_at": f.updated_at})
    return out


@router.get("/admin/tasks/{task_id}")
def admin_task(task_id: int, _: User = Depends(lms_staff), db: Session = Depends(get_db)) -> dict[str, Any]:
    f = db.get(LmsForm, task_id)
    if not f or f.kind != "task":
        raise HTTPException(404, "Задание не найдено")
    return _task_full(db, f)


@router.post("/admin/tasks")
def create_task(body: TaskIn, user: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    f = LmsForm(kind="task", title=body.title, created_by_user_id=user.id)
    db.add(f)
    _apply_task(f, body)
    db.commit()
    db.refresh(f)
    return _task_full(db, f)


@router.put("/admin/tasks/{task_id}")
def update_task(task_id: int, body: TaskIn, _: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    f = db.get(LmsForm, task_id)
    if not f or f.kind != "task":
        raise HTTPException(404, "Задание не найдено")
    _apply_task(f, body)
    db.commit()
    db.refresh(f)
    return _task_full(db, f)


@router.get("/admin/tasks/{task_id}/submissions")
def task_submissions(task_id: int, status: str | None = None, date_from: str | None = None,
                     date_to: str | None = None, staff: User = Depends(lms_staff),
                     db: Session = Depends(get_db)) -> dict[str, Any]:
    f = db.get(LmsForm, task_id)
    if not f or f.kind != "task":
        raise HTTPException(404, "Задание не найдено")
    rv = aliased(User)
    reviewer = select(rv.full_name).where(rv.id == LmsSubmission.reviewed_by_user_id).scalar_subquery()
    q = (select(LmsSubmission, User, DimPromoter, reviewer)
         .join(User, User.id == LmsSubmission.user_id)
         .outerjoin(DimPromoter, DimPromoter.user_id == User.id)
         .where(LmsSubmission.form_id == f.id, LmsSubmission.context_type.in_(ADMIN_CONTEXTS)))
    if status in SUB_STATUSES:
        q = q.where(LmsSubmission.status == status)
    if date_from:
        q = q.where(LmsSubmission.submitted_at >= datetime.fromisoformat(date_from).replace(tzinfo=TZ))
    if date_to:
        q = q.where(LmsSubmission.submitted_at < datetime.fromisoformat(date_to).replace(tzinfo=TZ) + timedelta(days=1))
    rows = []
    mgr = core.viewer_for(staff, db)
    for s, u, p, rev in db.execute(q.order_by(LmsSubmission.submitted_at.desc())).all():
        v = core.viewer_for(u, db)
        if not _sees_author(staff, mgr, u, v):
            continue
        rows.append({**_sub_out(s), "user_id": u.id, "is_me": u.id == staff.id,
                     "week": week_label(_sub_week(s)),
                     "position": u.position if u.role != "promoter" else None,
                     "name": (p.full_name if p else u.full_name),
                     "login": u.phone or u.email, "channel": next(iter(v.channels), None),
                     "region": next(iter(v.regions), None), "city": next(iter(v.cities), None),
                     "reviewed_by": rev, "lat": float(s.lat) if s.lat is not None else None,
                     "lon": float(s.lon) if s.lon is not None else None})
    shop_ids = {int(r["answers"][str(i.id)]) for r in rows for i in f.items
                if i.type == "shop" and str(r["answers"].get(str(i.id), "")).isdigit()}
    shops = {sh.id: shop_label(sh) for sh in db.execute(
        select(DimShop).where(DimShop.id.in_(shop_ids or [0]))).scalars()}
    # Все магазины поля «Магазин» в скоупе проверяющего — для вида «По магазинам» (кто ещё не сдал).
    options = {str(i.id): _shop_options(db, staff, i.config or {}) for i in f.items if i.type == "shop"}
    # options — текст вариантов (в ответах хранится id варианта, а не текст)
    return {"items": [{"id": i.id, "type": i.type, "label": i.label,
                       "options": {str(o.get("id")): o.get("text") or ""
                                   for o in (i.config or {}).get("options") or [] if isinstance(o, dict)}}
                      for i in f.items if i.type != "info"],
            "rows": rows, "shops": {str(k): v for k, v in shops.items()}, "shop_options": options,
            "recurrence": _settings(f)["recurrence"]}


class ReviewIn(BaseModel):
    status: str = Field(pattern="^(approved|rework|rejected|submitted)$")
    note: str | None = None


@router.post("/admin/task-submissions/{sub_id}/review")
def review_submission(sub_id: int, body: ReviewIn, user: User = Depends(lms_staff),
                      db: Session = Depends(get_db)) -> dict[str, Any]:
    s = db.get(LmsSubmission, sub_id)
    if not s or s.context_type != "task":
        raise HTTPException(404, "Ответ не найден")
    author = db.get(User, s.user_id)
    if not author or not _sees_author(user, core.viewer_for(user, db), author, core.viewer_for(author, db)):
        raise HTTPException(403, "Это не ваш промоутер")
    if author.id == user.id and user.role != "admin":
        raise HTTPException(403, "Свой ответ проверяет руководитель")
    if body.status in ("rework", "rejected") and not (body.note or "").strip():
        raise HTTPException(422, "Напишите комментарий: что исправить или почему отклонено")
    f = db.get(LmsForm, s.form_id)
    if body.status == "approved":
        _approve(db, f, s, user)
    else:
        s.status, s.reviewed_at, s.reviewed_by_user_id = body.status, _now(), user.id
    s.review_note = (body.note or "").strip() or None
    db.commit()
    return _sub_out(s)
