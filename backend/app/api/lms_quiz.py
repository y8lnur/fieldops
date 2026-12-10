"""LMS — «Викторина дня»: несколько вопросов на день, одна попытка, таймер.

Вопрос открывается кнопкой (POST /open — с этой секунды идёт таймер, повторно не
сбрасывается), ответ — POST /answer. Верный ответ и пояснение уходят клиенту только
после ответа или когда время вышло. Баллы — core.award(reason="quiz"), один раз
на вопрос (idem_key). Вопросы ведут контент-менеджеры на /app/quiz.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.api.lms_core import content_manager, lms_staff
from app.api.lms_courses import learner
from app.db.models import LmsPointsTx, LmsQuizAnswer, LmsQuizQuestion, User
from app.db.session import get_db
from app.services import lms_core as core

router = APIRouter(prefix="/api/lms", tags=["lms-quiz"])

TZ = ZoneInfo("Asia/Almaty")
SECONDS = 30   # на ответ (показывается промоутеру)
GRACE = 5      # запас на сеть: ответ, пришедший до SECONDS+GRACE, засчитывается


def _today() -> date:
    return datetime.now(TZ).date()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _texts(q: LmsQuizQuestion, lang: str | None) -> tuple[str, list[str], str | None]:
    """Вопрос/варианты/пояснение на языке зрителя; пустой перевод — русский."""
    kk = ((q.i18n or {}).get("kk") or {}) if lang == "kk" else {}
    opts = list(q.options)
    for i, t in enumerate(kk.get("options") or []):
        if i < len(opts) and t:
            opts[i] = t
    return kk.get("question") or q.question, opts, kk.get("explanation") or q.explanation


def _state(q: LmsQuizQuestion, a: LmsQuizAnswer | None, lang: str | None) -> dict[str, Any]:
    o: dict[str, Any] = {"id": q.id, "position": q.position, "points": q.points, "state": "new"}
    if a is None:
        return o
    question, options, explanation = _texts(q, lang)
    left = SECONDS - (_now() - a.opened_at).total_seconds()
    if a.answered_at is None and left > -GRACE:
        o.update(state="open", question=question, options=options, seconds_left=max(0, int(left)))
        return o
    o.update(state="done", question=question, options=options, explanation=explanation,
             choice=a.choice, correct=q.correct, is_correct=bool(a.is_correct),
             timeout=a.choice is None, earned=q.points if a.is_correct else 0)
    return o


def _question(db: Session, qid: int) -> LmsQuizQuestion:
    q = db.get(LmsQuizQuestion, qid)
    if not q or q.day != _today():
        raise HTTPException(404, "Вопрос недоступен")
    return q


def _answer(db: Session, qid: int, uid: int) -> LmsQuizAnswer | None:
    return db.execute(select(LmsQuizAnswer).where(
        LmsQuizAnswer.question_id == qid, LmsQuizAnswer.user_id == uid)).scalar_one_or_none()


@router.get("/quiz/today")
def quiz_today(lang: str | None = None, user: User = Depends(learner),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    day = _today()
    qs = db.execute(select(LmsQuizQuestion).where(LmsQuizQuestion.day == day)
                    .order_by(LmsQuizQuestion.position, LmsQuizQuestion.id)).scalars().all()
    ans = {a.question_id: a for a in db.execute(select(LmsQuizAnswer).where(
        LmsQuizAnswer.user_id == user.id, LmsQuizAnswer.question_id.in_([q.id for q in qs] or [0]))).scalars()}
    items = [_state(q, ans.get(q.id), lang) for q in qs]
    # Итоги месяца: сколько вопросов открыл / верно / баллов
    month0 = datetime.now(TZ).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    m_total, m_ok = db.execute(
        select(func.count(), func.count().filter(LmsQuizAnswer.is_correct.is_(True)))
        .join(LmsQuizQuestion, LmsQuizQuestion.id == LmsQuizAnswer.question_id)
        .where(LmsQuizAnswer.user_id == user.id, LmsQuizQuestion.day >= month0.date())).one()
    m_points = db.execute(select(func.coalesce(func.sum(LmsPointsTx.amount), 0)).where(
        LmsPointsTx.user_id == user.id, LmsPointsTx.reason == "quiz",
        LmsPointsTx.created_at >= month0)).scalar_one()
    return {"day": day.isoformat(), "seconds": SECONDS, "questions": items,
            "max_points": sum(q.points for q in qs),
            "earned_today": sum(i.get("earned", 0) for i in items),
            "month": {"answered": int(m_total), "correct": int(m_ok), "points": int(m_points)}}


@router.post("/quiz/{qid}/open")
def quiz_open(qid: int, lang: str | None = None, user: User = Depends(learner),
              db: Session = Depends(get_db)) -> dict[str, Any]:
    q = _question(db, qid)
    db.execute(pg_insert(LmsQuizAnswer).values(question_id=q.id, user_id=user.id)
               .on_conflict_do_nothing(constraint="uq_lms_quiz_answer"))
    db.commit()
    return _state(q, _answer(db, q.id, user.id), lang)


class AnswerIn(BaseModel):
    choice: int = Field(ge=0, le=9)


@router.post("/quiz/{qid}/answer")
def quiz_answer(qid: int, body: AnswerIn, lang: str | None = None, user: User = Depends(learner),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    q = _question(db, qid)
    a = db.execute(select(LmsQuizAnswer).where(
        LmsQuizAnswer.question_id == q.id, LmsQuizAnswer.user_id == user.id)
        .with_for_update()).scalar_one_or_none()
    if a is None:
        raise HTTPException(409, "Сначала откройте вопрос")
    if a.answered_at is None:
        a.answered_at = _now()
        if (a.answered_at - a.opened_at).total_seconds() <= SECONDS + GRACE and body.choice < len(q.options):
            a.choice = body.choice
            a.is_correct = body.choice == q.correct
        else:
            a.is_correct = False  # время вышло
        if a.is_correct:
            core.award(db, user.id, q.points, "quiz", ref_type="quiz", ref_id=q.id,
                       comment=q.day.strftime("%d.%m"), idem_key=f"quiz:{q.id}:user:{user.id}")
        db.commit()
    return _state(q, a, lang)


# ── Ведение вопросов ─────────────────────────────────────────────────────


class QuizIn(BaseModel):
    day: date
    position: int = Field(0, ge=0, le=99)
    question: str = Field(min_length=3)
    options: list[str] = Field(min_length=2, max_length=6)
    correct: int = Field(ge=0)
    explanation: str | None = None
    points: int = Field(1, ge=0, le=100)  # с 12.11.2026 — 1 балл за верный ответ (было 5)
    kk: dict[str, Any] | None = None  # {"question", "options": [...], "explanation"}

    @model_validator(mode="after")
    def _check(self) -> "QuizIn":
        self.options = [o.strip() for o in self.options]
        if any(not o for o in self.options):
            raise ValueError("Пустой вариант ответа")
        if self.correct >= len(self.options):
            raise ValueError("Не отмечен верный вариант")
        return self


def _admin_out(q: LmsQuizQuestion, st: tuple[int, int, int] | None) -> dict[str, Any]:
    opened, answered, ok = st or (0, 0, 0)
    return {"id": q.id, "day": q.day.isoformat(), "position": q.position, "question": q.question,
            "options": q.options, "correct": q.correct, "explanation": q.explanation, "points": q.points,
            "kk": (q.i18n or {}).get("kk") or {},
            "stats": {"opened": opened, "answered": answered, "correct": ok}}


def _apply(q: LmsQuizQuestion, body: QuizIn) -> None:
    q.day, q.position, q.question = body.day, body.position, body.question.strip()
    q.options, q.correct, q.points = body.options, body.correct, body.points
    q.explanation = (body.explanation or "").strip() or None
    kk = {k: v for k, v in (body.kk or {}).items() if v}
    q.i18n = {"kk": kk} if kk else None


@router.get("/admin/quiz")
def admin_quiz(start: date | None = None, end: date | None = None, _: User = Depends(content_manager),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    start = start or _today() - timedelta(days=7)
    end = end or _today() + timedelta(days=60)
    qs = db.execute(select(LmsQuizQuestion).where(LmsQuizQuestion.day.between(start, end))
                    .order_by(LmsQuizQuestion.day, LmsQuizQuestion.position, LmsQuizQuestion.id)).scalars().all()
    stats = {qid: (o, a, c) for qid, o, a, c in db.execute(
        select(LmsQuizAnswer.question_id, func.count(),
               func.count(LmsQuizAnswer.answered_at),
               func.count().filter(LmsQuizAnswer.is_correct.is_(True)))
        .where(LmsQuizAnswer.question_id.in_([q.id for q in qs] or [0]))
        .group_by(LmsQuizAnswer.question_id))}
    return {"today": _today().isoformat(), "seconds": SECONDS,
            "questions": [_admin_out(q, stats.get(q.id)) for q in qs]}


@router.post("/admin/quiz")
def create_quiz(body: QuizIn, user: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    q = LmsQuizQuestion(created_by_user_id=user.id)
    _apply(q, body)
    db.add(q)
    db.commit()
    return _admin_out(q, None)


@router.put("/admin/quiz/{qid}")
def update_quiz(qid: int, body: QuizIn, _: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    q = db.get(LmsQuizQuestion, qid)
    if not q:
        raise HTTPException(404, "Вопрос не найден")
    _apply(q, body)
    db.commit()
    return _admin_out(q, None)


@router.delete("/admin/quiz/{qid}")
def delete_quiz(qid: int, _: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, bool]:
    """Удаляет вопрос и ответы на него; уже начисленные баллы остаются."""
    q = db.get(LmsQuizQuestion, qid)
    if not q:
        raise HTTPException(404, "Вопрос не найден")
    db.delete(q)
    db.commit()
    return {"ok": True}


class QuizTranslateIn(BaseModel):
    question: str
    options: list[str]
    explanation: str | None = None


@router.post("/admin/quiz/translate")
def translate_quiz(body: QuizTranslateIn, _: User = Depends(content_manager)) -> dict[str, Any]:
    """Черновик казахской версии вопроса (машинный перевод) — ничего не сохраняет."""
    from app.services.lms_translate import translate_tree

    out = translate_tree({"question": body.question,
                          "items": [{"text": o} for o in body.options],
                          "explain": body.explanation or ""})
    return {"question": out["question"], "options": [i["text"] for i in out["items"]],
            "explanation": out.get("explain") or None}


# ── Отчёт по викторине (admin, ведущие обучение, тренеры) ──────────────────

def quiz_reporter(user: User = Depends(lms_staff)) -> User:
    """Отчёт видят admin, ведущие обучение и тренеры (TRAINER). Не-админ — только
    промоутеров своего скоупа (core.sees_promoter)."""
    if core.can_manage_content(user) or (user.role == "manager" and user.position == "TRAINER"):
        return user
    raise HTTPException(403, "Отчёт по викторине — для тренеров и ведущих обучение")


@router.get("/quiz/report")
def quiz_report(start: date | None = None, end: date | None = None,
                user: User = Depends(quiz_reporter), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Участие и результаты за период: сводка, по дням, по вопросам, по регионам и
    по каждому промоутеру (включая тех, кто не играл). Только промоутеры."""
    from app.db.models import DimPromoter

    today = _today()
    end = min(end or today, today)  # будущие вопросы в отчёт не берём
    start = start or end.replace(day=1)
    qs = db.execute(select(LmsQuizQuestion).where(LmsQuizQuestion.day.between(start, end))
                    .order_by(LmsQuizQuestion.day, LmsQuizQuestion.position, LmsQuizQuestion.id)).scalars().all()
    qmap = {q.id: q for q in qs}
    days = sorted({q.day for q in qs})

    # промоутеры в скоупе
    mgr = core.viewer_for(user, db)
    proms: dict[int, dict[str, Any]] = {}
    for p, u in db.execute(select(DimPromoter, User).join(User, User.id == DimPromoter.user_id)
                           .where(DimPromoter.is_active.is_(True), User.is_active.is_(True),
                                  User.role == "promoter")).all():
        v = core.viewer_for(u, db)
        if not core.sees_promoter(user, mgr, v):
            continue
        proms[u.id] = {"user_id": u.id, "name": p.full_name,
                       "channel": next(iter(v.channels), None), "region": next(iter(v.regions), None),
                       "city": next(iter(v.cities), None),
                       "days": set(), "answered": 0, "correct": 0, "timeouts": 0, "points": 0, "last": None}

    answers = db.execute(select(LmsQuizAnswer).where(
        LmsQuizAnswer.question_id.in_(list(qmap) or [0]),
        LmsQuizAnswer.user_id.in_(list(proms) or [0]))).scalars().all()

    per_q: dict[int, dict[str, Any]] = {
        q.id: {"opened": 0, "answered": 0, "correct": 0, "timeouts": 0, "choices": [0] * len(q.options or [])}
        for q in qs}
    per_day: dict[date, dict[str, Any]] = {d: {"users": set(), "answered": 0, "correct": 0} for d in days}
    for a in answers:
        q = qmap[a.question_id]
        pq, pd, pr = per_q[q.id], per_day[q.day], proms[a.user_id]
        pq["opened"] += 1
        pd["users"].add(a.user_id)
        pr["days"].add(q.day)
        pr["last"] = max(pr["last"] or q.day, q.day)
        # ответ = выбран вариант в пределах списка; иначе (или не ответил) — время вышло
        valid = a.answered_at is not None and a.choice is not None and 0 <= a.choice < len(pq["choices"])
        if valid:
            pq["answered"] += 1
            pq["choices"][a.choice] += 1
        else:
            pq["timeouts"] += 1
            pr["timeouts"] += 1
        pr["answered"] += 1
        pd["answered"] += 1
        if a.is_correct:
            pq["correct"] += 1
            pd["correct"] += 1
            pr["correct"] += 1
            pr["points"] += q.points

    n_q, n_days, n_p = len(qs), len(days), len(proms)
    played = [r for r in proms.values() if r["days"]]
    total_ans = sum(r["answered"] for r in proms.values())
    total_ok = sum(r["correct"] for r in proms.values())
    pct = lambda a, b: round(a * 100 / b) if b else None  # noqa: E731

    by_region: dict[str, dict[str, Any]] = {}
    for r in proms.values():
        g = by_region.setdefault(r["region"] or "—", {"region": r["region"] or "—", "promoters": 0,
                                                      "played": 0, "answered": 0, "correct": 0, "player_days": 0})
        g["promoters"] += 1
        g["played"] += bool(r["days"])
        g["answered"] += r["answered"]
        g["correct"] += r["correct"]
        g["player_days"] += len(r["days"])

    return {
        "start": start.isoformat(), "end": end.isoformat(), "seconds": SECONDS,
        "summary": {
            "days": n_days, "questions": n_q, "promoters": n_p, "played": len(played),
            "played_pct": pct(len(played), n_p),
            # средняя явка: сколько промоутеров в день из всех
            "avg_daily": round(sum(len(d["users"]) for d in per_day.values()) / n_days, 1) if n_days else 0,
            "avg_daily_pct": pct(sum(len(d["users"]) for d in per_day.values()), n_days * n_p),
            "answered": total_ans, "correct": total_ok, "correct_pct": pct(total_ok, total_ans),
            "points": sum(r["points"] for r in proms.values()),
            "max_points": sum(q.points for q in qs),
        },
        "by_day": [{"day": d.isoformat(), "questions": sum(1 for q in qs if q.day == d),
                    "players": len(v["users"]), "players_pct": pct(len(v["users"]), n_p),
                    "answered": v["answered"], "correct_pct": pct(v["correct"], v["answered"])}
                   for d, v in per_day.items()],
        "by_question": [{"id": q.id, "day": q.day.isoformat(), "position": q.position,
                         "question": q.question, "options": q.options, "correct": q.correct,
                         **per_q[q.id], "correct_pct": pct(per_q[q.id]["correct"], per_q[q.id]["opened"])}
                        for q in qs],
        "by_region": sorted(
            [{**g, "played_pct": pct(g["played"], g["promoters"]),
              "avg_days": round(g["player_days"] / g["promoters"], 1) if g["promoters"] else 0,
              "correct_pct": pct(g["correct"], g["answered"])} for g in by_region.values()],
            key=lambda g: -(g["played_pct"] or 0)),
        "promoters": sorted(
            [{**{k: v for k, v in r.items() if k != "days"}, "days_played": len(r["days"]),
              "last": r["last"].isoformat() if r["last"] else None,
              "correct_pct": pct(r["correct"], r["answered"])} for r in proms.values()],
            key=lambda r: (-r["points"], -r["days_played"], r["name"])),
    }
