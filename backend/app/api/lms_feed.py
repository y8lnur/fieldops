"""LMS — лента новостей и объявлений.

Промоутер (/api/lms/feed...): посты по адресации, лайк, «прочитано», «ознакомлен»,
комментарии (свои можно удалить).
Контент-менеджер (/api/lms/admin/posts...): CRUD, закреп, отложенная публикация,
отчёт «кто прочитал / ознакомился».
Кому виден пост — lms_audience(object_type='post').
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.api.lms_core import content_manager
from app.api.lms_courses import _clean_i18n, _pick, _tr, learner
from app.db.models import DimPromoter, LmsFile, LmsPost, LmsPostComment, LmsPostState, User
from app.db.session import get_db
from app.services import lms_core as core

router = APIRouter(prefix="/api/lms", tags=["lms-feed"])


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _live(q):
    """Фильтр «пост виден в ленте сейчас»."""
    return q.where(LmsPost.status == "published",
                   or_(LmsPost.publish_at.is_(None), LmsPost.publish_at <= _now()))


def _files(db: Session, ids: list[int] | None) -> list[dict[str, Any]]:
    if not ids:
        return []
    by_id = {f.id: f for f in db.execute(select(LmsFile).where(LmsFile.id.in_(ids))).scalars()}
    return [core.file_out(by_id[i]) for i in ids if i in by_id]


def _visible_post_ids(db: Session, user: User) -> list[int]:
    from app.services.birthdays import ensure_birthday_posts
    ensure_birthday_posts(db)  # раз в день: поздравления с ДР
    from app.services.anniversaries import ensure_anniversary_posts
    ensure_anniversary_posts(db)  # и с годовщиной работы в NOVA
    v = core.viewer_for(user, db)
    ids = [i for (i,) in db.execute(_live(select(LmsPost.id)))]
    return list(core.visible_ids(db, "post", v, ids))


# ── Промоутер ────────────────────────────────────────────────────────────


@router.get("/feed")
def feed(user: User = Depends(learner), db: Session = Depends(get_db),
         limit: int = 20, offset: int = 0, lang: str | None = None) -> dict[str, Any]:
    ids = _visible_post_ids(db, user)
    if not ids:
        return {"items": [], "total": 0, "unread": 0}
    posts = db.execute(
        select(LmsPost).where(LmsPost.id.in_(ids))
        .order_by(LmsPost.pinned.desc(), func.coalesce(LmsPost.publish_at, LmsPost.created_at).desc())
        .offset(offset).limit(min(limit, 50))
    ).scalars().all()
    pids = [p.id for p in posts]
    states = {s.post_id: s for s in db.execute(select(LmsPostState).where(
        LmsPostState.user_id == user.id, LmsPostState.post_id.in_(ids))).scalars()}
    likes = dict(db.execute(
        select(LmsPostState.post_id, func.count()).where(
            LmsPostState.post_id.in_(pids or [0]), LmsPostState.liked.is_(True))
        .group_by(LmsPostState.post_id)).all())
    comments = _comment_counts(db, pids)
    items = []
    for p in posts:
        s = states.get(p.id)
        tr = _tr(p, lang)  # пустой перевод → русский текст
        items.append({
            "id": p.id, "title": _pick(tr, "title", p.title), "body": _pick(tr, "body", p.body),
            "pinned": p.pinned,
            "require_ack": p.require_ack, "published_at": p.publish_at or p.created_at,
            "files": _files(db, p.file_ids),
            "read": bool(s and s.read_at), "acked": bool(s and s.acked_at),
            "liked": bool(s and s.liked), "likes": likes.get(p.id, 0),
            "allow_comments": p.allow_comments, "comments": comments.get(p.id, 0),
        })
    unread = sum(1 for i in ids if not (states.get(i) and states[i].read_at))
    return {"items": items, "total": len(ids), "unread": unread}


@router.get("/me/badges")
def my_badges(user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, int]:
    """Счётчики для меню/нижней панели: непрочитанное в ленте, несданные задания,
    непройденные курсы — одним запросом."""
    from app.api.lms_courses import my_courses
    from app.api.lms_tasks import my_tasks
    fu = feed_unread(user=user, db=db)
    tasks = my_tasks(user=user, db=db)
    courses = my_courses(user=user, db=db)
    return {
        "feed": max(fu["unread"], fu["need_ack"]),
        # «нужно сдать» и «на доработке»; «сколько угодно раз» (фотоотчёты) — не долг
        "tasks": sum(1 for t in tasks if t["status"] in ("new", "rework") and t["recurrence"] != "always"),
        "courses": sum(1 for c in courses if c["status"] != "completed"),
    }


@router.get("/feed/unread")
def feed_unread(user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, int]:
    """Счётчик для меню: непрочитанные + не подтверждённые «ознакомлен»."""
    ids = _visible_post_ids(db, user)
    if not ids:
        return {"unread": 0, "need_ack": 0}
    states = {s.post_id: s for s in db.execute(select(LmsPostState).where(
        LmsPostState.user_id == user.id, LmsPostState.post_id.in_(ids))).scalars()}
    ack_ids = {i for (i,) in db.execute(select(LmsPost.id).where(
        LmsPost.id.in_(ids), LmsPost.require_ack.is_(True)))}
    return {
        "unread": sum(1 for i in ids if not (states.get(i) and states[i].read_at)),
        "need_ack": sum(1 for i in ack_ids if not (states.get(i) and states[i].acked_at)),
    }


def _state(db: Session, user: User, post_id: int) -> LmsPostState:
    if post_id not in _visible_post_ids(db, user):
        raise HTTPException(404, "Пост не найден")
    db.execute(pg_insert(LmsPostState).values(user_id=user.id, post_id=post_id)
               .on_conflict_do_nothing(constraint="uq_lms_post_state"))
    return db.execute(select(LmsPostState).where(
        LmsPostState.user_id == user.id, LmsPostState.post_id == post_id)).scalar_one()


class ReadIn(BaseModel):
    post_ids: list[int] = Field(max_length=100)


@router.post("/feed/read")
def mark_read(body: ReadIn, user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, int]:
    """Пачкой: фронт отмечает посты, которые показались на экране."""
    visible = set(_visible_post_ids(db, user))
    n = 0
    for pid in set(body.post_ids) & visible:
        db.execute(pg_insert(LmsPostState).values(user_id=user.id, post_id=pid, read_at=_now())
                   .on_conflict_do_update(constraint="uq_lms_post_state",
                                          set_={"read_at": func.coalesce(LmsPostState.read_at, _now())}))
        n += 1
    db.commit()
    return {"marked": n}


@router.post("/feed/{post_id}/like")
def toggle_like(post_id: int, user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, Any]:
    s = _state(db, user, post_id)
    s.liked = not s.liked
    db.commit()
    likes = db.execute(select(func.count()).select_from(LmsPostState).where(
        LmsPostState.post_id == post_id, LmsPostState.liked.is_(True))).scalar_one()
    return {"liked": s.liked, "likes": likes}


@router.post("/feed/{post_id}/ack")
def ack(post_id: int, user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, Any]:
    s = _state(db, user, post_id)
    now = _now()
    s.read_at = s.read_at or now
    s.acked_at = s.acked_at or now
    db.commit()
    return {"acked": True, "acked_at": s.acked_at}


# ── Комментарии ──────────────────────────────────────────────────────────

COMMENT_MAX = 1000


def _comment_counts(db: Session, post_ids: list[int]) -> dict[int, int]:
    if not post_ids:
        return {}
    return dict(db.execute(
        select(LmsPostComment.post_id, func.count()).where(
            LmsPostComment.post_id.in_(post_ids), LmsPostComment.deleted_at.is_(None))
        .group_by(LmsPostComment.post_id)).all())


def _comments_out(db: Session, post_id: int, me: User, with_deleted: bool = False) -> list[dict[str, Any]]:
    q = (select(LmsPostComment, User).join(User, User.id == LmsPostComment.user_id)
         .where(LmsPostComment.post_id == post_id).order_by(LmsPostComment.created_at))
    if not with_deleted:
        q = q.where(LmsPostComment.deleted_at.is_(None))
    return [{
        "id": c.id, "body": c.body, "created_at": c.created_at,
        "author": u.full_name or "—", "staff": u.role != "promoter", "mine": u.id == me.id,
        "avatar_url": f"/api/lms/files/{u.avatar_file_id}" if u.avatar_file_id else None,
        "deleted": c.deleted_at is not None,
    } for c, u in db.execute(q).all()]


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=COMMENT_MAX)


def _add_comment(db: Session, p: LmsPost, user: User, body: str) -> None:
    text_ = body.strip()
    if not text_:
        raise HTTPException(422, "Пустой комментарий")
    db.add(LmsPostComment(post_id=p.id, user_id=user.id, body=text_))


@router.get("/feed/{post_id}/comments")
def post_comments(post_id: int, user: User = Depends(learner),
                  db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    if post_id not in _visible_post_ids(db, user):
        raise HTTPException(404, "Пост не найден")
    return _comments_out(db, post_id, user)


@router.post("/feed/{post_id}/comments")
def add_comment(post_id: int, body: CommentIn, user: User = Depends(learner),
                db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    if post_id not in _visible_post_ids(db, user):
        raise HTTPException(404, "Пост не найден")
    p = db.get(LmsPost, post_id)
    if not p.allow_comments:
        raise HTTPException(409, "Комментарии к этому посту отключены")
    _add_comment(db, p, user, body.body)
    db.commit()
    return _comments_out(db, post_id, user)


@router.delete("/feed/comments/{comment_id}")
def delete_my_comment(comment_id: int, user: User = Depends(learner),
                      db: Session = Depends(get_db)) -> dict[str, bool]:
    c = db.get(LmsPostComment, comment_id)
    if not c or c.deleted_at or c.user_id != user.id:
        raise HTTPException(404, "Комментарий не найден")
    c.deleted_at, c.deleted_by_user_id = _now(), user.id
    db.commit()
    return {"ok": True}


# ── Контент-менеджер ─────────────────────────────────────────────────────


class PostIn(BaseModel):
    title: str | None = Field(None, max_length=255)
    body: str = ""
    file_ids: list[int] = []
    pinned: bool = False
    require_ack: bool = False
    status: str = Field("draft", pattern="^(draft|published|archived)$")
    publish_at: datetime | None = None
    i18n: dict[str, Any] | None = None
    allow_comments: bool = True


def _post_full(db: Session, p: LmsPost) -> dict[str, Any]:
    return {
        "id": p.id, "title": p.title, "body": p.body, "file_ids": p.file_ids or [],
        "files": _files(db, p.file_ids), "pinned": p.pinned, "require_ack": p.require_ack,
        "allow_comments": p.allow_comments, "status": p.status, "publish_at": p.publish_at, "created_at": p.created_at,
        "i18n": p.i18n or {},
        "audience": core.get_audience(db, "post", p.id),
    }


def _apply_post(p: LmsPost, body: PostIn) -> None:
    if body.status == "published" and not (body.body.strip() or body.file_ids):
        raise HTTPException(422, "Пустой пост нельзя опубликовать")
    for k in ("title", "body", "file_ids", "pinned", "require_ack", "allow_comments", "status", "publish_at"):
        setattr(p, k, getattr(body, k))
    p.i18n = _clean_i18n(body.i18n, ("title", "body"))


@router.get("/admin/posts")
def admin_posts(_: User = Depends(content_manager), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    posts = db.execute(select(LmsPost).order_by(LmsPost.created_at.desc()).limit(300)).scalars().all()
    stats = {pid: (r, a, l) for pid, r, a, l in db.execute(
        select(LmsPostState.post_id,
               func.count().filter(LmsPostState.read_at.isnot(None)),
               func.count().filter(LmsPostState.acked_at.isnot(None)),
               func.count().filter(LmsPostState.liked.is_(True)))
        .group_by(LmsPostState.post_id))}
    comments = _comment_counts(db, [p.id for p in posts])
    return [{
        "id": p.id, "title": p.title, "excerpt": (p.body or "")[:140], "status": p.status,
        "pinned": p.pinned, "require_ack": p.require_ack, "publish_at": p.publish_at,
        "created_at": p.created_at, "files": len(p.file_ids or []),
        "read": stats.get(p.id, (0, 0, 0))[0], "acked": stats.get(p.id, (0, 0, 0))[1],
        "likes": stats.get(p.id, (0, 0, 0))[2], "comments": comments.get(p.id, 0),
    } for p in posts]


@router.get("/admin/birthdays")
def admin_birthdays(days: int = 30, _: User = Depends(content_manager),
                    db: Session = Depends(get_db)) -> dict[str, Any]:
    """Ближайшие автопоздравления с ДР + сколько активных промоутеров без даты."""
    from app.services.birthdays import upcoming
    no_date = db.execute(select(func.count()).select_from(DimPromoter).where(
        DimPromoter.is_active.is_(True), DimPromoter.birth_date.is_(None))).scalar_one()
    return {"items": upcoming(db, min(max(days, 1), 366)), "no_date": no_date}


@router.get("/admin/anniversaries")
def admin_anniversaries(days: int = 30, _: User = Depends(content_manager),
                        db: Session = Depends(get_db)) -> dict[str, Any]:
    """Ближайшие годовщины работы + сколько активных промоутеров без даты приёма."""
    from app.services.anniversaries import upcoming
    no_date = db.execute(select(func.count()).select_from(DimPromoter).where(
        DimPromoter.is_active.is_(True), DimPromoter.hired_at.is_(None))).scalar_one()
    return {"items": upcoming(db, min(max(days, 1), 366)), "no_date": no_date}


@router.get("/admin/posts/{post_id}")
def admin_post(post_id: int, _: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, Any]:
    p = db.get(LmsPost, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    return _post_full(db, p)


@router.post("/admin/posts")
def create_post(body: PostIn, user: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, Any]:
    p = LmsPost(created_by_user_id=user.id)
    _apply_post(p, body)
    db.add(p)
    db.commit()
    db.refresh(p)
    return _post_full(db, p)


@router.put("/admin/posts/{post_id}")
def update_post(post_id: int, body: PostIn, _: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> dict[str, Any]:
    p = db.get(LmsPost, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    _apply_post(p, body)
    db.commit()
    db.refresh(p)
    return _post_full(db, p)


@router.get("/admin/posts/{post_id}/comments")
def admin_post_comments(post_id: int, user: User = Depends(content_manager),
                        db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    if not db.get(LmsPost, post_id):
        raise HTTPException(404, "Пост не найден")
    return _comments_out(db, post_id, user, with_deleted=True)


@router.post("/admin/posts/{post_id}/comments")
def admin_reply(post_id: int, body: CommentIn, user: User = Depends(content_manager),
                db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Ответ от имени сотрудника (в ленте помечается как NOVA)."""
    p = db.get(LmsPost, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    _add_comment(db, p, user, body.body)
    db.commit()
    return _comments_out(db, post_id, user, with_deleted=True)


@router.delete("/admin/comments/{comment_id}")
def admin_delete_comment(comment_id: int, user: User = Depends(content_manager),
                         db: Session = Depends(get_db)) -> dict[str, bool]:
    c = db.get(LmsPostComment, comment_id)
    if not c:
        raise HTTPException(404, "Комментарий не найден")
    if not c.deleted_at:
        c.deleted_at, c.deleted_by_user_id = _now(), user.id
        db.commit()
    return {"ok": True}


@router.get("/admin/posts/{post_id}/report")
def post_report(post_id: int, user: User = Depends(content_manager), db: Session = Depends(get_db)) -> dict[str, Any]:
    p = db.get(LmsPost, post_id)
    if not p:
        raise HTTPException(404, "Пост не найден")
    states = {s.user_id: s for s in db.execute(
        select(LmsPostState).where(LmsPostState.post_id == p.id)).scalars()}
    rows = []
    for pr, u in db.execute(select(DimPromoter, User).join(User, User.id == DimPromoter.user_id)
                            .where(DimPromoter.is_active.is_(True))).all():
        v = core.viewer_for(u, db)
        if not core.is_visible(db, "post", p.id, v):
            continue
        s = states.get(u.id)
        rows.append({
            "user_id": u.id, "name": pr.full_name, "channel": next(iter(v.channels), None),
            "region": next(iter(v.regions), None), "city": next(iter(v.cities), None),
            "read_at": s.read_at if s else None, "acked_at": s.acked_at if s else None,
            "liked": bool(s and s.liked),
        })
    rows.sort(key=lambda r: (r["read_at"] is not None, r["region"] or "", r["name"]))
    n = len(rows)
    read = sum(r["read_at"] is not None for r in rows)
    acked = sum(r["acked_at"] is not None for r in rows)
    return {"post": {"id": p.id, "title": p.title, "require_ack": p.require_ack},
            "summary": {"audience": n, "read": read, "acked": acked,
                        "read_percent": round(read * 100 / n) if n else 0,
                        "ack_percent": round(acked * 100 / n) if n else 0},
            "rows": rows}
