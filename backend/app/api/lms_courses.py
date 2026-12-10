"""LMS — курсы.

Промоутер (/api/lms/courses...): мои курсы → курс с уроками → урок → тест.
Контент-менеджер (/api/lms/admin/courses...): CRUD курса и уроков, отчёт.
Кому виден курс — lms_audience(object_type='course'), правится через
PUT /api/lms/audience/course/{id}.
"""
from __future__ import annotations

import copy
import random
from datetime import datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.lms_core import content_manager, lms_staff
from app.auth.deps import get_current_user
from app.db.models import (
    DimPromoter,
    LmsCourse,
    LmsCourseProgress,
    LmsFile,
    LmsForm,
    LmsLesson,
    LmsLessonProgress,
    LmsSubmission,
    User,
)
from app.db.session import get_db
from app.services import lms_core as core

router = APIRouter(prefix="/api/lms", tags=["lms-courses"])

def learner(user: User = Depends(get_current_user)) -> User:
    return core.require_learner(user)


LESSON_KINDS = ("video", "pdf", "text", "link", "test", "blocks")
# Блоки лонгрида. Файлы (image/video/pdf) — file_id из lms_file;
# cards — карусель {title,text,file_id}; quiz — вопрос-самопроверка без оценки
# (options, correct, explain); callout — плашка tip|warn|info.
BLOCK_TYPES = ("heading", "text", "image", "video", "pdf", "cards", "callout", "quiz", "link", "table")


TZ = ZoneInfo("Asia/Almaty")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _deadline(c: LmsCourse, user: User) -> datetime | None:
    """Срок курса для человека: новичку (добавлен с onboarding_since) — дата
    добавления + onboarding_days, до конца дня; остальным — общий deadline_at."""
    if c.onboarding_days and c.onboarding_since and user.created_at and user.created_at >= c.onboarding_since:
        day = user.created_at.astimezone(TZ).date() + timedelta(days=c.onboarding_days)
        return datetime.combine(day, time(23, 59), TZ)
    return c.deadline_at


def _file_url(file_id: int | None) -> str | None:
    return f"/api/lms/files/{file_id}" if file_id else None


LANGS = ("kk",)
STAFF_POSITIONS = ("RM", "BA", "TRAINER", "KAM")


def _for_me(c: LmsCourse, user: User) -> bool:
    """Назначен ли курс этому сотруднику (по должности). Промоутерам курс
    назначается отдельно — адресацией (lms_audience); одно другому не мешает."""
    pos = c.staff_positions or []
    return bool(pos) and (user.role == "admin" or (user.role == "manager" and user.position in pos))


def _tr(obj: LmsCourse | LmsLesson, lang: str | None) -> dict[str, Any]:
    """Перевод объекта на язык промоутера ({} = показываем русский)."""
    if lang not in LANGS:
        return {}
    return ((obj.i18n or {}).get(lang) or {})


def _pick(tr: dict[str, Any], key: str, default: Any) -> Any:
    """Поле перевода, если заполнено; иначе русское (пустой перевод не прячет урок)."""
    v = tr.get(key)
    return v if v not in (None, "", []) else default


# ── Промоутер ────────────────────────────────────────────────────────────


def _visible_course(db: Session, course_id: int, user: User) -> tuple[LmsCourse, core.Viewer]:
    c = db.get(LmsCourse, course_id)
    v = core.viewer_for(user, db)
    if not c:
        raise HTTPException(404, "Курс не найден")
    # Сотрудники открывают любой курс (свой — пройти, остальные — предпросмотр/отчёт);
    # промоутер — только опубликованный и адресованный ему.
    if not v.is_staff and (c.status != "published" or not core.is_visible(db, "course", c.id, v)):
        raise HTTPException(404, "Курс не найден")
    return c, v


def _lesson_states(db: Session, c: LmsCourse, user_id: int,
                   lang: str | None = None) -> list[dict[str, Any]]:
    done = {
        lid: st for lid, st in db.execute(
            select(LmsLessonProgress.lesson_id, LmsLessonProgress.status).where(
                LmsLessonProgress.user_id == user_id,
                LmsLessonProgress.lesson_id.in_([l.id for l in c.lessons] or [0]),
            )
        )
    }
    out, prev_done = [], True
    for l in c.lessons:
        st = done.get(l.id)
        out.append({
            "id": l.id, "title": _pick(_tr(l, lang), "title", l.title), "kind": l.kind,
            "status": "completed" if st == "completed" else ("started" if st else "new"),
            "locked": c.sequential and not prev_done,
        })
        prev_done = st == "completed"
    return out


@router.get("/courses")
def my_courses(lang: str | None = None, user: User = Depends(learner),
               db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    v = core.viewer_for(user, db)
    pub = db.execute(select(LmsCourse).where(LmsCourse.status == "published")).scalars().all()
    # Промоутер — курсы по адресации; сотрудник — курсы, назначенные его должности.
    if v.is_staff:
        ids = {c.id for c in pub if _for_me(c, user)}
    else:
        ids = core.visible_ids(db, "course", v, [c.id for c in pub])
    prog = {
        p.course_id: p for p in db.execute(
            select(LmsCourseProgress).where(LmsCourseProgress.user_id == user.id)
        ).scalars()
    }
    counts = dict(db.execute(
        select(LmsLesson.course_id, func.count()).group_by(LmsLesson.course_id)
    ).all())
    rows = []
    for c in pub:
        if c.id not in ids:
            continue
        p = prog.get(c.id)
        tr = _tr(c, lang)
        rows.append({
            "id": c.id, "title": _pick(tr, "title", c.title),
            "description": _pick(tr, "description", c.description),
            "category": c.category, "cover_url": _file_url(c.cover_file_id),
            "required": c.required, "deadline_at": _deadline(c, user), "points": c.points,
            "lessons": counts.get(c.id, 0),
            "status": p.status if p else "new", "progress": p.progress if p else 0,
        })
    # Сначала незавершённые обязательные с ближайшим дедлайном, завершённые — в конце.
    rows.sort(key=lambda r: (r["status"] == "completed", not r["required"],
                             r["deadline_at"] or datetime.max.replace(tzinfo=timezone.utc)))
    return rows


@router.get("/courses/{course_id}")
def course_detail(course_id: int, lang: str | None = None, user: User = Depends(learner),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    c, _ = _visible_course(db, course_id, user)
    tr = _tr(c, lang)
    p = db.execute(select(LmsCourseProgress).where(
        LmsCourseProgress.user_id == user.id, LmsCourseProgress.course_id == c.id)).scalar_one_or_none()
    return {
        "id": c.id, "title": _pick(tr, "title", c.title),
        "description": _pick(tr, "description", c.description),
        "cover_url": _file_url(c.cover_file_id), "required": c.required,
        "deadline_at": _deadline(c, user), "points": c.points, "sequential": c.sequential,
        "status": p.status if p else "new", "progress": p.progress if p else 0,
        "lessons": _lesson_states(db, c, user.id, lang),
    }


def _open_lesson(db: Session, lesson_id: int, user: User) -> tuple[LmsLesson, LmsCourse]:
    l = db.get(LmsLesson, lesson_id)
    if not l:
        raise HTTPException(404, "Урок не найден")
    c, v = _visible_course(db, l.course_id, user)
    if not v.is_staff:
        st = next(s for s in _lesson_states(db, c, user.id) if s["id"] == l.id)
        if st["locked"]:
            raise HTTPException(409, "Сначала пройдите предыдущие уроки")
    return l, c


def _attempts(db: Session, form_id: int, user_id: int, lesson_id: int) -> list[LmsSubmission]:
    return db.execute(select(LmsSubmission).where(
        LmsSubmission.form_id == form_id, LmsSubmission.user_id == user_id,
        LmsSubmission.context_type == "lesson", LmsSubmission.context_id == lesson_id,
    ).order_by(LmsSubmission.attempt_no)).scalars().all()


def _max_attempts(form: LmsForm, lp: LmsLessonProgress | None) -> int:
    """Попыток на тест: из настроек + выданные человеку дополнительно (0 = без ограничения)."""
    base = int((form.settings or {}).get("max_attempts") or 0)
    return base + int(((lp.quiz_state if lp else None) or {}).get("extra_attempts") or 0) if base else 0


def _watermark(db: Session, user: User) -> str:
    """Водяной знак на уроке/тесте: кто открыл (скрин сразу видно, чей)."""
    name = user.full_name
    if not name:
        name = db.execute(select(DimPromoter.full_name).where(
            DimPromoter.user_id == user.id)).scalar() or (user.email or "")
    tail = f" · …{user.phone[-4:]}" if user.phone else ""
    return f"{name}{tail} · {_now().astimezone(TZ):%d.%m %H:%M}"


def _shuffle_items(form: dict[str, Any], user_id: int, lesson_id: int) -> None:
    """Порядок вопросов — свой у каждого (одинаковый между попытками). Блоки-пояснения
    (info) остаются на месте; варианты ответов не трогаем («все перечисленные»)."""
    items = form["items"]
    if any(it["type"] == "info" for it in items) or len(items) < 2:
        return
    random.Random(f"{user_id}:{lesson_id}").shuffle(items)


@router.get("/lessons/{lesson_id}")
def lesson_detail(lesson_id: int, preview: bool = False, lang: str | None = None,
                  user: User = Depends(learner),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    l, c = _open_lesson(db, lesson_id, user)
    # Отметка «начат» (для отчёта «кто открыл, но не прошёл»). Предпросмотр
    # сотрудником («посмотреть как промоутер») прогресс не пишет.
    if not (preview and user.role != "promoter") and not db.execute(select(LmsLessonProgress.id).where(
            LmsLessonProgress.user_id == user.id, LmsLessonProgress.lesson_id == l.id)).first():
        db.add(LmsLessonProgress(user_id=user.id, lesson_id=l.id))
        _touch_course(db, c, user.id)
        db.commit()
    tr = _tr(l, lang)
    fid = _pick(tr, "file_id", l.file_id)
    f = db.get(LmsFile, fid) if fid else None
    out: dict[str, Any] = {
        "id": l.id, "course_id": c.id, "course_title": _pick(_tr(c, lang), "title", c.title),
        "title": _pick(tr, "title", l.title),
        "kind": l.kind, "body": _pick(tr, "body", l.body), "url": _pick(tr, "url", l.url),
        "file": core.file_out(f) if f else None,
        "blocks": _public_blocks(db, c, l, _pick(tr, "blocks", l.blocks), user.id, preview)
        if l.kind == "blocks" else None,
        "next_lesson_id": _next_lesson_id(c, l),
        "watermark": _watermark(db, user),
    }
    if l.kind == "test" and l.form_id:
        form = db.get(LmsForm, l.form_id)
        att = _attempts(db, form.id, user.id, l.id)
        lp = _lesson_progress(db, l, user.id)
        max_att = _max_attempts(form, lp)
        out["form"] = _form_tr(core.form_public(form), tr.get("items") or {})
        _shuffle_items(out["form"], user.id, l.id)
        out["attempts"] = [{"no": a.attempt_no, "score": a.score, "max_score": a.max_score,
                            "passed": a.passed, "at": a.submitted_at} for a in att]
        out["attempts_left"] = None if not max_att else max(0, max_att - len(att))
        out["test_started_at"] = ((lp.quiz_state or {}).get("test_start") if lp else None)
    return out


def _form_tr(form: dict[str, Any], items_tr: dict[str, Any]) -> dict[str, Any]:
    """Подставляет переведённые вопросы/варианты; id и проверка — те же."""
    if not items_tr:
        return form
    form = copy.deepcopy(form)  # options — те же объекты, что в ORM-конфиге формы
    for it in form["items"]:
        t = items_tr.get(str(it["id"])) or {}
        if t.get("label"):
            it["label"] = t["label"]
        opts = t.get("options") or {}
        for o in (it["config"] or {}).get("options") or []:
            if opts.get(str(o.get("id"))):
                o["text"] = opts[str(o["id"])]
    return form


def _next_lesson_id(c: LmsCourse, l: LmsLesson) -> int | None:
    ids = [x.id for x in c.lessons]
    i = ids.index(l.id)
    return ids[i + 1] if i + 1 < len(ids) else None


def _touch_course(db: Session, c: LmsCourse, user_id: int) -> LmsCourseProgress:
    p = db.execute(select(LmsCourseProgress).where(
        LmsCourseProgress.user_id == user_id, LmsCourseProgress.course_id == c.id)).scalar_one_or_none()
    if not p:
        p = LmsCourseProgress(user_id=user_id, course_id=c.id)
        db.add(p)
        db.flush()
    return p


def _quiz_blocks(l: LmsLesson) -> dict[str, dict[str, Any]]:
    return {str(b["id"]): b for b in (l.blocks or []) if b.get("type") == "quiz" and b.get("correct")}


def _lesson_progress(db: Session, l: LmsLesson, user_id: int) -> LmsLessonProgress | None:
    return db.execute(select(LmsLessonProgress).where(
        LmsLessonProgress.user_id == user_id, LmsLessonProgress.lesson_id == l.id)).scalar_one_or_none()


def _quiz_out(st: dict[str, Any] | None, b: dict[str, Any], max_tries: int) -> dict[str, Any]:
    """Состояние вопроса для ученика; правильный ответ — только когда вопрос закрыт."""
    st = st or {}
    if max_tries:  # выданные дополнительно попытки (кнопка «Дать попытку» в отчёте)
        max_tries += int(st.get("extra") or 0)
    tries, right = int(st.get("tries") or 0), bool(st.get("right"))
    done = right or (max_tries > 0 and tries >= max_tries)
    out = {"tries": tries, "right": right, "done": done,
           "attempts_left": None if not max_tries else max(0, max_tries - tries)}
    if done:
        out["correct"] = b.get("correct") or []
    return out


def _public_blocks(db: Session, c: LmsCourse, l: LmsLesson, blocks: list[dict[str, Any]] | None,
                   user_id: int, preview: bool) -> list[dict[str, Any]]:
    """Блоки без правильных ответов (их проверяет сервер) + состояние вопросов ученика."""
    orig = _quiz_blocks(l)
    lp = None if preview else _lesson_progress(db, l, user_id)
    state = (lp.quiz_state if lp else None) or {}
    out = []
    for b in blocks or []:
        if b.get("type") == "quiz":
            b = {k: v for k, v in b.items() if k not in ("correct", "explain")}
            ob = orig.get(str(b.get("id")))
            if ob:
                q = _quiz_out(state.get(str(b["id"])), ob, c.quiz_attempts)
                if lp and lp.status == "completed" and not q["done"]:  # пройден до проверки на сервере
                    q.update(done=True, correct=ob.get("correct") or [], right=True)
                if q["done"]:
                    q["explain"] = next((x.get("explain") for x in blocks if x.get("id") == b["id"]), None)
                b["state"] = q
        out.append(b)
    return out


def _grade_quizzes(l: LmsLesson, lp: LmsLessonProgress) -> tuple[int, int] | None:
    """Вопросы-самопроверки урока: (верных, всего); None — вопросов нет. Без ответа — неверно."""
    quiz = _quiz_blocks(l)
    if not quiz:
        return None
    state = lp.quiz_state or {}
    return sum(bool((state.get(k) or {}).get("right")) for k in quiz), len(quiz)


def _course_points(db: Session, c: LmsCourse, user_id: int) -> int:
    """Баллы курса пропорционально верным ответам на вопросы во всех уроках."""
    right, total = db.execute(select(
        func.coalesce(func.sum(LmsLessonProgress.quiz_right), 0),
        func.coalesce(func.sum(LmsLessonProgress.quiz_total), 0)).where(
        LmsLessonProgress.user_id == user_id,
        LmsLessonProgress.lesson_id.in_([x.id for x in c.lessons]))).one()
    return c.points if not total else round(c.points * right / total)


def _complete_lesson(db: Session, c: LmsCourse, l: LmsLesson, user_id: int) -> dict[str, Any]:
    lp = _lesson_progress(db, l, user_id)
    if not lp:
        lp = LmsLessonProgress(user_id=user_id, lesson_id=l.id)
        db.add(lp)
    quiz = None
    if lp.status != "completed":
        lp.status, lp.completed_at = "completed", _now()
        quiz = _grade_quizzes(l, lp)
        if quiz:
            lp.quiz_right, lp.quiz_total = quiz
    db.flush()
    p = _touch_course(db, c, user_id)
    total = len(c.lessons) or 1
    done = db.execute(select(func.count()).select_from(LmsLessonProgress).where(
        LmsLessonProgress.user_id == user_id, LmsLessonProgress.status == "completed",
        LmsLessonProgress.lesson_id.in_([x.id for x in c.lessons]))).scalar_one()
    p.progress = min(100, round(done * 100 / total))
    course_done = done >= len(c.lessons)
    awarded, pts = False, 0
    if course_done and p.status != "completed":
        p.status, p.completed_at = "completed", _now()
        pts = _course_points(db, c, user_id) if c.points else 0
        if pts and (c.late_penalty or c.fail_penalty):
            u = db.get(User, user_id)
            dl = _deadline(c, u) if u else None
            if dl and _now() > dl:
                pts = 0  # прошёл после срока — по правилам курса баллов нет
        if pts:
            awarded = core.award(db, user_id, pts, "course", ref_type="course", ref_id=c.id,
                                 idem_key=f"course:{c.id}:user:{user_id}")
    return {"course_completed": course_done, "progress": p.progress,
            "points_awarded": pts if awarded else 0, "points_max": c.points,
            "quiz": {"right": quiz[0], "total": quiz[1]} if quiz else None,
            "next_lesson_id": _next_lesson_id(c, l)}


class QuizAnswerIn(BaseModel):
    answer: list[str]


@router.post("/lessons/{lesson_id}/quiz/{block_id}")
def answer_quiz(lesson_id: int, block_id: str, body: QuizAnswerIn, preview: bool = False, lang: str | None = None,
                user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Ответ на вопрос в уроке. Попыток — c.quiz_attempts; предпросмотр сотрудника не пишется."""
    l, c = _open_lesson(db, lesson_id, user)
    b = _quiz_blocks(l).get(block_id)
    if not b:
        raise HTTPException(404, "Вопрос не найден")
    right = set(body.answer) == set(b["correct"])
    tb = next((x for x in _pick(_tr(l, lang), "blocks", l.blocks) or [] if str(x.get("id")) == block_id), b)
    if preview and user.role != "promoter":
        return {"tries": 1, "right": right, "done": True, "attempts_left": None,
                "correct": b["correct"], "explain": tb.get("explain")}
    lp = _lesson_progress(db, l, user.id)
    if not lp:
        lp = LmsLessonProgress(user_id=user.id, lesson_id=l.id)
        db.add(lp)
    if lp.status == "completed":
        raise HTTPException(409, "Урок уже пройден")
    state = dict(lp.quiz_state or {})
    if _quiz_out(state.get(block_id), b, c.quiz_attempts)["done"]:
        raise HTTPException(409, "Попытки на этот вопрос закончились")
    st = state.get(block_id) or {}
    state[block_id] = {**st, "tries": int(st.get("tries") or 0) + 1, "right": right}
    lp.quiz_state = state
    out = _quiz_out(state[block_id], b, c.quiz_attempts)
    if out["done"]:
        out["explain"] = tb.get("explain")
    db.commit()
    return out


@router.post("/lessons/{lesson_id}/complete")
def complete_lesson(lesson_id: int, user: User = Depends(learner),
                    db: Session = Depends(get_db)) -> dict[str, Any]:
    l, c = _open_lesson(db, lesson_id, user)
    if l.kind == "test":
        raise HTTPException(409, "Тест засчитывается только после сдачи")
    res = _complete_lesson(db, c, l, user.id)
    db.commit()
    return res


class AnswersIn(BaseModel):
    answers: dict[str, Any]
    timeout: bool = False  # время вышло — телефон отправил что успел


TIME_GRACE_S = 60  # запас на сеть/медленный телефон


def _time_limit(form: LmsForm) -> int:
    return int((form.settings or {}).get("time_limit_min") or 0)


@router.post("/lessons/{lesson_id}/start")
def start_test(lesson_id: int, user: User = Depends(learner),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    """Тест с таймером: «Начать» — с этой минуты идёт время попытки. Повторное
    нажатие (перезагрузил страницу) время не сбрасывает."""
    l, c = _open_lesson(db, lesson_id, user)
    if l.kind != "test" or not l.form_id:
        raise HTTPException(409, "Это не тест")
    lp = _lesson_progress(db, l, user.id)
    if not lp:
        lp = LmsLessonProgress(user_id=user.id, lesson_id=l.id)
        db.add(lp)
    st = dict(lp.quiz_state or {})
    if not st.get("test_start"):
        st["test_start"] = _now().isoformat()
        lp.quiz_state = st
    db.commit()
    return {"test_started_at": st["test_start"], "time_limit_min": _time_limit(db.get(LmsForm, l.form_id))}


@router.post("/lessons/{lesson_id}/submit")
def submit_test(lesson_id: int, body: AnswersIn, user: User = Depends(learner),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    l, c = _open_lesson(db, lesson_id, user)
    if l.kind != "test" or not l.form_id:
        raise HTTPException(409, "Это не тест")
    form = db.get(LmsForm, l.form_id)
    att = _attempts(db, form.id, user.id, l.id)
    if any(a.passed for a in att):
        raise HTTPException(409, "Тест уже сдан")
    lp = _lesson_progress(db, l, user.id)
    max_att = _max_attempts(form, lp)
    if max_att and len(att) >= max_att:
        raise HTTPException(409, "Попытки закончились — обратитесь к тренеру")
    g = core.grade(form, body.answers)
    limit = _time_limit(form)
    late = False
    if limit:
        start = (lp.quiz_state or {}).get("test_start") if lp else None
        if not lp or not start:
            raise HTTPException(409, "Сначала нажмите «Начать тест»")
        late = (_now() - datetime.fromisoformat(start)).total_seconds() > limit * 60 + TIME_GRACE_S
        if late:  # отправил сильно после конца времени — попытка не засчитана
            g.update(score=0, passed=False)
        st = dict(lp.quiz_state or {})
        st.pop("test_start", None)
        lp.quiz_state = st
    if g["missing"] and not (limit and (body.timeout or late)):
        raise HTTPException(422, {"message": "Ответьте на все обязательные вопросы",
                                  "missing": g["missing"]})
    db.add(LmsSubmission(
        form_id=form.id, user_id=user.id, attempt_no=len(att) + 1,
        context_type="lesson", context_id=l.id, answers=body.answers,
        score=g["score"], max_score=g["max_score"], passed=g["passed"],
        status="approved", submitted_at=_now(),
    ))
    out: dict[str, Any] = {"score": g["score"], "max_score": g["max_score"], "passed": g["passed"],
                           "late": late,
                           "attempts_left": None if not max_att else max_att - len(att) - 1}
    if (form.settings or {}).get("show_correct"):
        out["per_item"] = g["per_item"]
    if g["passed"] is not False:  # тест без правильных ответов = анкета, засчитываем
        out.update(_complete_lesson(db, c, l, user.id))
        p = _touch_course(db, c, user.id)
        p.score = g["score"]
    elif c.fail_penalty and max_att and len(att) + 1 >= max_att:
        if core.award(db, user.id, -c.fail_penalty, "penalty", ref_type="course", ref_id=c.id,
                      comment=f"Тест не сдан: {c.title}", idem_key=penalty_key(c.id, user.id)):
            out["penalty"] = c.fail_penalty
    db.commit()
    return out


# ── Контент-менеджер ─────────────────────────────────────────────────────


class LessonIn(BaseModel):
    id: int | None = None
    title: str = Field(min_length=1, max_length=255)
    kind: str
    body: str | None = None
    file_id: int | None = None
    url: str | None = None
    form_id: int | None = None
    blocks: list[dict[str, Any]] | None = None
    i18n: dict[str, Any] | None = None


def _check_blocks(title: str, blocks: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    if not blocks:
        raise HTTPException(422, f"Урок «{title}»: добавьте хотя бы один блок")
    for b in blocks:
        t = b.get("type")
        if t not in BLOCK_TYPES:
            raise HTTPException(422, f"Урок «{title}»: неизвестный блок {t}")
        if t in ("image", "video", "pdf") and not b.get("file_id"):
            raise HTTPException(422, f"Урок «{title}»: в блоке «{t}» не загружен файл")
        if t == "quiz" and not b.get("correct"):
            raise HTTPException(422, f"Урок «{title}»: в вопросе отметьте правильный ответ")
        if t == "table" and not any(str(c).strip() for r in b.get("rows") or [] for c in r.get("cells") or []):
            raise HTTPException(422, f"Урок «{title}»: таблица пустая")
    return blocks


class CourseIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    category: str | None = None
    cover_file_id: int | None = None
    status: str = Field("draft", pattern="^(draft|published|archived)$")
    required: bool = False
    sequential: bool = True
    quiz_attempts: int = Field(1, ge=0, le=10)
    deadline_at: datetime | None = None
    onboarding_days: int | None = Field(None, ge=1, le=365)
    onboarding_since: datetime | None = None
    points: int = Field(0, ge=0, le=100000)
    late_penalty: int = Field(0, ge=0, le=100000)
    fail_penalty: int = Field(0, ge=0, le=100000)
    i18n: dict[str, Any] | None = None
    staff_positions: list[str] | None = None
    lessons: list[LessonIn] = []


_LESSON_TR_KEYS = ("title", "body", "url", "file_id", "blocks", "items")


def _clean_i18n(raw: dict[str, Any] | None, keys: tuple[str, ...]) -> dict[str, Any] | None:
    """Оставляем только известные языки/поля и непустые значения."""
    out: dict[str, Any] = {}
    for lang in LANGS:
        tr = {k: v for k, v in ((raw or {}).get(lang) or {}).items()
              if k in keys and v not in (None, "", [], {})}
        if tr:
            out[lang] = tr
    return out or None


def _course_full(db: Session, c: LmsCourse) -> dict[str, Any]:
    return {
        "id": c.id, "title": c.title, "description": c.description, "category": c.category,
        "cover_file_id": c.cover_file_id, "cover_url": _file_url(c.cover_file_id),
        "status": c.status, "required": c.required, "sequential": c.sequential, "quiz_attempts": c.quiz_attempts,
        "deadline_at": c.deadline_at, "points": c.points, "source": c.source,
        "late_penalty": c.late_penalty, "fail_penalty": c.fail_penalty,
        "onboarding_days": c.onboarding_days, "onboarding_since": c.onboarding_since,
        "i18n": c.i18n or {},
        "staff_positions": c.staff_positions,
        "audience": core.get_audience(db, "course", c.id),
        "lessons": [{"id": l.id, "title": l.title, "kind": l.kind, "body": l.body,
                     "file_id": l.file_id, "url": l.url, "form_id": l.form_id, "blocks": l.blocks,
                     "file": core.file_out(db.get(LmsFile, l.file_id)) if l.file_id else None,
                     "i18n": _lesson_i18n_out(db, l)}
                    for l in c.lessons],
        "updated_at": c.updated_at,
    }


def _lesson_i18n_out(db: Session, l: LmsLesson) -> dict[str, Any]:
    out = {}
    for lang, tr in (l.i18n or {}).items():
        tr = dict(tr)
        if tr.get("file_id"):
            f = db.get(LmsFile, tr["file_id"])
            tr["file"] = core.file_out(f) if f else None
        out[lang] = tr
    return out


def _apply_course(db: Session, c: LmsCourse, body: CourseIn) -> None:
    for k in ("title", "description", "category", "cover_file_id", "status", "required",
              "sequential", "quiz_attempts", "deadline_at", "points", "late_penalty", "fail_penalty"):
        setattr(c, k, getattr(body, k))
    # Срок для новичков: без даты «с какого добавления» — считаем с момента включения.
    c.onboarding_days = body.onboarding_days
    c.onboarding_since = (body.onboarding_since or c.onboarding_since or _now()) if body.onboarding_days else None
    c.i18n = _clean_i18n(body.i18n, ("title", "description"))
    c.staff_positions = [x for x in (body.staff_positions or []) if x in STAFF_POSITIONS] or None
    old = {l.id: l for l in c.lessons}
    new: list[LmsLesson] = []
    for pos, li in enumerate(body.lessons):
        if li.kind not in LESSON_KINDS:
            raise HTTPException(422, f"Неизвестный тип урока: {li.kind}")
        if li.kind in ("video", "pdf") and not li.file_id:
            raise HTTPException(422, f"Урок «{li.title}»: загрузите файл")
        if li.kind == "link" and not li.url:
            raise HTTPException(422, f"Урок «{li.title}»: укажите ссылку")
        if li.kind == "test":
            f = db.get(LmsForm, li.form_id) if li.form_id else None
            if not f or f.kind != "test":
                raise HTTPException(422, f"Урок «{li.title}»: выберите тест")
        row = old.get(li.id) if li.id else None
        if row is None:
            row = LmsLesson()
        row.position, row.title, row.kind = pos, li.title, li.kind
        row.body, row.file_id, row.url, row.form_id = li.body, li.file_id, li.url, li.form_id
        row.blocks = _check_blocks(li.title, li.blocks) if li.kind == "blocks" else None
        row.i18n = _clean_i18n(li.i18n, _LESSON_TR_KEYS)
        for lang, tr in (row.i18n or {}).items():
            if li.kind != "blocks":
                tr.pop("blocks", None)
            elif tr.get("blocks"):
                _check_blocks(f"{li.title} ({lang.upper()})", tr["blocks"])
        new.append(row)
    if body.status == "published" and not new:
        raise HTTPException(422, "Нельзя опубликовать курс без уроков")
    c.lessons = new


@router.get("/admin/courses")
def admin_courses(_: User = Depends(lms_staff), db: Session = Depends(get_db),
                  status: str | None = None) -> list[dict[str, Any]]:
    q = select(LmsCourse).order_by(LmsCourse.updated_at.desc())
    if status:
        q = q.where(LmsCourse.status == status)
    courses = db.execute(q).scalars().all()
    stats = {
        cid: (started, done) for cid, started, done in db.execute(
            select(LmsCourseProgress.course_id, func.count(),
                   func.count().filter(LmsCourseProgress.status == "completed"))
            .group_by(LmsCourseProgress.course_id)
        )
    }
    counts = dict(db.execute(select(LmsLesson.course_id, func.count()).group_by(LmsLesson.course_id)).all())
    return [{
        "id": c.id, "title": c.title, "category": c.category, "status": c.status,
        "required": c.required, "deadline_at": c.deadline_at, "points": c.points,
        "source": c.source, "lessons": counts.get(c.id, 0), "staff_positions": c.staff_positions,
        "onboarding_days": c.onboarding_days,
        "started": stats.get(c.id, (0, 0))[0], "completed": stats.get(c.id, (0, 0))[1],
        "updated_at": c.updated_at,
    } for c in courses]


@router.get("/admin/courses/{course_id}")
def admin_course(course_id: int, _: User = Depends(lms_staff),
                 db: Session = Depends(get_db)) -> dict[str, Any]:
    c = db.get(LmsCourse, course_id)
    if not c:
        raise HTTPException(404, "Курс не найден")
    return _course_full(db, c)


@router.post("/admin/courses")
def create_course(body: CourseIn, user: User = Depends(content_manager),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    c = LmsCourse(created_by_user_id=user.id)
    db.add(c)
    _apply_course(db, c, body)
    db.commit()
    db.refresh(c)
    return _course_full(db, c)


@router.put("/admin/courses/{course_id}")
def update_course(course_id: int, body: CourseIn, _: User = Depends(content_manager),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    c = db.get(LmsCourse, course_id)
    if not c:
        raise HTTPException(404, "Курс не найден")
    _apply_course(db, c, body)
    db.commit()
    db.refresh(c)
    return _course_full(db, c)


class TranslateIn(BaseModel):
    course: dict[str, Any] | None = None   # {title, description}
    lesson: LessonIn | None = None
    post: dict[str, Any] | None = None     # {title, body} — пост ленты
    # задание: {title, description, items: [{id, label, options: [{id, text}]}]}
    task: dict[str, Any] | None = None


@router.post("/admin/translate")
def translate(body: TranslateIn, _: User = Depends(content_manager),
              db: Session = Depends(get_db)) -> dict[str, Any]:
    """Черновик казахской версии курса/урока/поста: машинный перевод русских текстов.
    Ничего не сохраняет — тренер проверяет и жмёт «Сохранить»."""
    from app.services.lms_translate import translate_tree

    data: dict[str, Any] = {}
    if body.course:
        data["course"] = {k: body.course.get(k) for k in ("title", "description")}
    if body.post:
        data["post"] = {k: body.post.get(k) for k in ("title", "body")}
    if body.lesson:
        li = body.lesson
        les: dict[str, Any] = {"title": li.title, "body": li.body}
        if li.kind == "blocks":
            les["blocks"] = li.blocks or []
        if li.kind == "test" and li.form_id:
            form = db.get(LmsForm, li.form_id)
            les["items"] = {
                str(it.id): {"label": it.label, "options": [
                    {"id": o.get("id"), "text": o.get("text")}
                    for o in (it.config or {}).get("options") or []]}
                for it in (form.items if form else [])
            }
        data["lesson"] = les
    if body.task:
        tk = body.task
        data["task"] = {"title": tk.get("title"), "description": tk.get("description"),
                        "items": {str(i.get("id")): {"label": i.get("label") or "", "options": [
                            {"id": o.get("id"), "text": o.get("text")} for o in i.get("options") or []]}
                                  for i in tk.get("items") or [] if i.get("id")}}
    out = translate_tree(data)
    if out.get("task"):  # варианты: список → {option_id: text}, как в settings.kk задания
        out["task"]["items"] = {iid: {"label": v["label"],
                                      "options": {o["id"]: o["text"] for o in v["options"] if o.get("id")}}
                                for iid, v in (out["task"].get("items") or {}).items()}
    les = out.get("lesson")
    if les and "items" in les:  # варианты: список → {option_id: text}
        les["items"] = {iid: {"label": v["label"],
                              "options": {o["id"]: o["text"] for o in v["options"] if o.get("id")}}
                        for iid, v in les["items"].items()}
    return out


def penalty_key(course_id: int, user_id: int) -> str:
    """Один штраф по курсу на человека — за просрочку или за несданный тест."""
    return f"penalty:course:{course_id}:user:{user_id}"


def course_people(db: Session, c: LmsCourse, extra_ids: set[int] = frozenset()):
    """(карточка, пользователь, viewer, назначен ли): активные промоутеры с аккаунтом
    (назначен — по адресации курса) + сотрудники должностей курса (+ extra_ids)."""
    proms = [(p, u, False) for p, u in db.execute(
        select(DimPromoter, User).join(User, User.id == DimPromoter.user_id)
        .where(DimPromoter.is_active.is_(True))).all()]
    staff = {u.id: u for u in db.execute(select(User).where(
        User.is_active.is_(True), User.role == "manager",
        User.position.in_(c.staff_positions or ["-"]))).scalars()}
    for uid in extra_ids:
        if uid not in staff and (u := db.get(User, uid)) and u.role != "promoter":
            staff[uid] = u
    proms += [(u, u, True) for u in staff.values()]
    for p, u, is_staff_row in proms:
        v = core.viewer_for(u, db)
        assigned = (u.position in (c.staff_positions or [])) if is_staff_row \
            else core.is_visible(db, "course", c.id, v)
        yield p, u, v, assigned


@router.get("/admin/courses/{course_id}/report")
def course_report(course_id: int, user: User = Depends(lms_staff),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    """Кому назначен курс и кто как прошёл. Список = активные промоутеры с
    аккаунтом, попадающие под адресацию курса (+ все, у кого есть прогресс)."""
    c = db.get(LmsCourse, course_id)
    if not c:
        raise HTTPException(404, "Курс не найден")
    prog = {p.user_id: p for p in db.execute(
        select(LmsCourseProgress).where(LmsCourseProgress.course_id == c.id)).scalars()}
    mgr = core.viewer_for(user, db)
    rows = []
    for p, u, v, assigned in course_people(db, c, set(prog)):
        if not assigned and u.id not in prog:
            continue
        # Сотрудник видит только своих (скоуп пуст = всё).
        if not core.sees_promoter(user, mgr, v):
            continue
        cp = prog.get(u.id)
        dl = _deadline(c, u)
        rows.append({
            "user_id": u.id, "name": p.full_name, "channel": next(iter(v.channels), None),
            "region": next(iter(v.regions), None), "city": next(iter(v.cities), None),
            "assigned": assigned, "status": cp.status if cp else "new",
            "progress": cp.progress if cp else 0, "score": cp.score if cp else None,
            "completed_at": cp.completed_at if cp else None,
            "deadline_at": dl, "newcomer": dl is not None and dl != c.deadline_at,
            "overdue": bool(dl and (not cp or cp.status != "completed") and dl < _now()),
        })
    out_of = _out_of_tries(db, c, [r["user_id"] for r in rows])
    for r in rows:
        r["out_of_tries"] = out_of.get(r["user_id"], 0)
    rows.sort(key=lambda r: (r["status"] == "completed", r["region"] or "", r["name"]))
    total = len(rows)
    done = sum(r["status"] == "completed" for r in rows)
    return {"course": {"id": c.id, "title": c.title, "deadline_at": c.deadline_at},
            "summary": {"assigned": total, "completed": done,
                        "in_progress": sum(r["status"] == "in_progress" for r in rows),
                        "not_started": sum(r["status"] == "new" for r in rows),
                        "overdue": sum(r["overdue"] for r in rows),
                        "percent": round(done * 100 / total) if total else 0},
            "rows": rows}


def _retry_plan(db: Session, c: LmsCourse, user_id: int):
    """Где у человека кончились попытки: (урок, прогресс, что выдать).
    Тест — не сдан и попыток не осталось; урок с вопросами — не пройден и есть
    вопрос без верного ответа, на который попытки кончились."""
    lps = {lp.lesson_id: lp for lp in db.execute(select(LmsLessonProgress).where(
        LmsLessonProgress.user_id == user_id,
        LmsLessonProgress.lesson_id.in_([l.id for l in c.lessons] or [0]))).scalars()}
    for l in c.lessons:
        lp = lps.get(l.id)
        if l.kind == "test" and l.form_id:
            form = db.get(LmsForm, l.form_id)
            att = _attempts(db, form.id, user_id, l.id) if form else []
            mx = _max_attempts(form, lp) if form else 0
            if att and mx and not any(a.passed for a in att) and len(att) >= mx:
                yield l, lp, ("test", len(att) - mx + 1)
        elif lp and lp.status != "completed" and c.quiz_attempts:
            state = lp.quiz_state or {}
            stuck = [k for k, b in _quiz_blocks(l).items()
                     if _quiz_out(state.get(k), b, c.quiz_attempts)["done"] and not (state.get(k) or {}).get("right")]
            if stuck:
                yield l, lp, ("quiz", stuck)


def _out_of_tries(db: Session, c: LmsCourse, user_ids: list[int]) -> dict[int, int]:
    """Сколько уроков курса у человека закрыто кончившимися попытками."""
    lesson_ids = [l.id for l in c.lessons]
    has_test = any(l.kind == "test" and l.form_id for l in c.lessons)
    has_quiz = bool(c.quiz_attempts) and any(_quiz_blocks(l) for l in c.lessons)
    if not (has_test or has_quiz) or not user_ids:
        return {}
    tried = {uid for (uid,) in db.execute(select(LmsSubmission.user_id).where(
        LmsSubmission.context_type == "lesson", LmsSubmission.context_id.in_(lesson_ids)).distinct())}
    if has_quiz:
        tried |= {uid for (uid,) in db.execute(select(LmsLessonProgress.user_id).where(
            LmsLessonProgress.lesson_id.in_(lesson_ids), LmsLessonProgress.quiz_state.isnot(None)).distinct())}
    out = {}
    for uid in set(user_ids) & tried:
        n = sum(1 for _ in _retry_plan(db, c, uid))
        if n:
            out[uid] = n
    return out


class RetryIn(BaseModel):
    user_id: int


@router.post("/admin/courses/{course_id}/retry")
def give_retry(course_id: int, body: RetryIn, user: User = Depends(lms_staff),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    """«Дать попытку»: +1 попытка на несданный тест (и на вопросы уроков, где попытки
    кончились). Сданное и баллы не трогаем; штраф за несдачу, если уже снят, остаётся.
    РМ/БА — только своим промоутерам."""
    c = db.get(LmsCourse, course_id)
    target = db.get(User, body.user_id)
    if not c or not target:
        raise HTTPException(404, "Не найдено")
    if not core.sees_promoter(user, core.viewer_for(user, db), core.viewer_for(target, db)):
        raise HTTPException(403, "Это не ваш промоутер")
    given = []
    for l, lp, (kind, what) in list(_retry_plan(db, c, target.id)):
        if not lp:
            lp = LmsLessonProgress(user_id=target.id, lesson_id=l.id)
            db.add(lp)
        st = dict(lp.quiz_state or {})
        if kind == "test":
            st["extra_attempts"] = int(st.get("extra_attempts") or 0) + what
            st.pop("test_start", None)  # таймер — заново, с «Начать тест»
        else:
            for k in what:
                q = dict(st.get(k) or {})
                q["extra"] = int(q.get("extra") or 0) + 1
                st[k] = q
        st["retry_log"] = [*(st.get("retry_log") or []), {"by": user.id, "at": _now().isoformat(), "kind": kind}]
        lp.quiz_state = st
        given.append(l.title)
    if not given:
        raise HTTPException(409, "Попытки ещё есть или курс уже сдан")
    db.commit()
    return {"lessons": given}
