"""LMS — раздел «Документы» (замена «Информации» EKVIO).

Дерево папок lms_doc_folder → документы lms_document (описание, текст, файл,
обложка). Кому видно — lms_audience(object_type='doc_folder') у корневой
папки; вложенное наследует. Открытие документа пишется в lms_document_view.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.api.lms_courses import learner
from app.db.models import DimPromoter, LmsAudience, LmsDocFolder, LmsDocument, LmsDocumentView, LmsFile, User
from app.db.session import get_db
from app.services import lms_core as core

router = APIRouter(prefix="/api/lms", tags=["lms-docs"])


def _file_brief(db: Session, file_id: int | None) -> dict[str, Any] | None:
    f = db.get(LmsFile, file_id) if file_id else None
    return core.file_out(f) if f else None


SPACES = ("docs", "posm", "apk")  # apk — «APK (Демо-ролики)», отдельная страница


def _space(space: str) -> str:
    if space not in SPACES:
        raise HTTPException(404, "Раздел не найден")
    return space


def can_edit_space(user: User, space: str) -> bool:
    """Документы — ведущие обучение и «Ведёт документы»; POSM — ещё и «Ведёт POSM»."""
    if core.can_manage_content(user):
        return True
    if user.role != "manager":
        return False
    return (space == "posm" and bool(user.can_manage_posm)) or (space == "docs" and bool(user.can_manage_docs))


def space_editor(space: str = "docs", user: User = Depends(get_current_user)) -> User:
    if not can_edit_space(user, _space(space)):
        raise HTTPException(403, "Нет права редактировать этот раздел")
    return user


class _Tree:
    """Все папки раздела в памяти (их десятки): родители, корни, видимость корней."""

    def __init__(self, db: Session, user: User, include_archived: bool = False, space: str = "docs") -> None:
        q = select(LmsDocFolder).where(LmsDocFolder.space == space)
        if not include_archived:
            q = q.where(LmsDocFolder.status == "published")
        self.folders = {f.id: f for f in db.execute(q).scalars()}
        self.v = core.viewer_for(user, db)
        roots = [f.id for f in self.folders.values() if f.parent_id is None]
        self.visible_roots = set(roots) if self.v.is_staff else core.visible_ids(db, "doc_folder", self.v, roots)

    def root_of(self, fid: int) -> int | None:
        seen = set()
        while fid in self.folders and self.folders[fid].parent_id is not None and fid not in seen:
            seen.add(fid)
            fid = self.folders[fid].parent_id  # type: ignore[assignment]
        return fid if fid in self.folders else None

    def visible(self, fid: int) -> bool:
        r = self.root_of(fid)
        return r is not None and r in self.visible_roots

    def path(self, fid: int) -> list[dict[str, Any]]:
        out = []
        while fid in self.folders:
            f = self.folders[fid]
            out.append({"id": f.id, "title": f.title})
            if f.parent_id is None:
                break
            fid = f.parent_id
        return out[::-1]

    def children(self, fid: int | None) -> list[LmsDocFolder]:
        return sorted((f for f in self.folders.values() if f.parent_id == fid),
                      key=lambda f: (f.position, f.title))

    def descendants(self, fid: int) -> set[int]:
        out, stack = set(), [fid]
        while stack:
            x = stack.pop()
            out.add(x)
            stack += [f.id for f in self.folders.values() if f.parent_id == x]
        return out


def _doc_card(db: Session, d: LmsDocument, viewed: set[int]) -> dict[str, Any]:
    f = db.get(LmsFile, d.file_id) if d.file_id else None
    return {"id": d.id, "title": d.title, "description": d.description,
            "cover_url": f"/api/lms/files/{d.cover_file_id}" if d.cover_file_id else None,
            "file_kind": f.kind if f else None, "file_name": f.original_name if f else None,
            "viewed": d.id in viewed, "updated_at": d.updated_at}


# ── Промоутер (и сотрудники — смотрят всё) ───────────────────────────────


@router.get("/docs")
def browse(folder_id: int | None = None, q: str | None = None, space: str = "docs",
           user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, Any]:
    t = _Tree(db, user, space=_space(space))
    viewed = set(db.execute(select(LmsDocumentView.document_id)
                            .where(LmsDocumentView.user_id == user.id)).scalars())
    pub = LmsDocument.status == "published"
    if not t.v.is_staff:
        pub = pub & LmsDocument.staff_only.is_(False)
    if q and q.strip():
        like = f"%{q.strip()}%"
        docs = db.execute(select(LmsDocument).where(pub, LmsDocument.folder_id.in_(list(t.folders) or [0]), or_(
            LmsDocument.title.ilike(like), LmsDocument.description.ilike(like)))
            .order_by(LmsDocument.title).limit(100)).scalars().all()
        return {"path": [], "folders": [],
                "documents": [{**_doc_card(db, d, viewed), "folder": " / ".join(p["title"] for p in t.path(d.folder_id))}
                              for d in docs if t.visible(d.folder_id)]}
    if folder_id is not None and not t.visible(folder_id):
        raise HTTPException(404, "Папка не найдена")
    subs = [f for f in t.children(folder_id) if t.visible(f.id)]
    # Сколько документов внутри (с подпапками) — показываем на карточке папки.
    counts = dict(db.execute(select(LmsDocument.folder_id, func.count()).where(pub)
                             .group_by(LmsDocument.folder_id)).all())
    folders = []
    for f in subs:
        n = sum(counts.get(x, 0) for x in t.descendants(f.id))
        if n or t.v.is_staff:
            folders.append({"id": f.id, "title": f.title, "description": f.description, "documents": n})
    docs = [] if folder_id is None else db.execute(
        select(LmsDocument).where(pub, LmsDocument.folder_id == folder_id)
        .order_by(LmsDocument.position, LmsDocument.title)).scalars().all()
    cur = t.folders.get(folder_id) if folder_id else None
    return {"path": t.path(folder_id) if folder_id else [],
            "description": cur.description if cur else None,
            "folders": folders, "documents": [_doc_card(db, d, viewed) for d in docs]}


@router.get("/docs/{doc_id}")
def open_doc(doc_id: int, user: User = Depends(learner), db: Session = Depends(get_db)) -> dict[str, Any]:
    d = db.get(LmsDocument, doc_id)
    f = db.get(LmsDocFolder, d.folder_id) if d else None
    t = _Tree(db, user, space=f.space if f else "docs")
    if not d or (not t.v.is_staff and (d.status != "published" or d.staff_only)) or not t.visible(d.folder_id):
        raise HTTPException(404, "Документ не найден")
    now = datetime.now(timezone.utc)
    db.execute(pg_insert(LmsDocumentView).values(document_id=d.id, user_id=user.id)
               .on_conflict_do_update(constraint="uq_lms_document_view",
                                      set_={"last_viewed_at": now, "views": LmsDocumentView.views + 1}))
    db.commit()
    return {"id": d.id, "title": d.title, "description": d.description, "body": d.body,
            "file": _file_brief(db, d.file_id),
            "cover_url": f"/api/lms/files/{d.cover_file_id}" if d.cover_file_id else None,
            "path": t.path(d.folder_id), "updated_at": d.updated_at}


# ── Редакторы раздела (документы — ведущие обучение; POSM — + «Ведёт POSM») ──


def _need(user: User, space: str) -> None:
    if not can_edit_space(user, space):
        raise HTTPException(403, "Нет права редактировать этот раздел")


@router.get("/admin/docs")
def admin_tree(space: str = "docs", user: User = Depends(space_editor),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    t = _Tree(db, user, include_archived=True, space=space)
    views = dict(db.execute(select(LmsDocumentView.document_id, func.count())
                            .group_by(LmsDocumentView.document_id)).all())
    docs = db.execute(select(LmsDocument).where(LmsDocument.folder_id.in_(list(t.folders) or [0]))
                      .order_by(LmsDocument.position, LmsDocument.title)).scalars().all()
    return {
        "folders": [{"id": f.id, "parent_id": f.parent_id, "title": f.title, "description": f.description,
                     "position": f.position, "status": f.status, "source": f.source,
                     "audience": core.get_audience(db, "doc_folder", f.id) if f.parent_id is None else None}
                    for f in sorted(t.folders.values(), key=lambda f: (f.position, f.title))],
        "documents": [{"id": d.id, "folder_id": d.folder_id, "title": d.title, "description": d.description,
                       "body": d.body, "file": _file_brief(db, d.file_id), "cover_file_id": d.cover_file_id,
                       "position": d.position, "status": d.status, "source": d.source,
                       "staff_only": d.staff_only,
                       "views": views.get(d.id, 0)} for d in docs],
    }


class FolderIn(BaseModel):
    space: str = Field("docs", pattern="^(docs|posm|apk)$")
    parent_id: int | None = None
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    position: int = 0
    status: str = Field("published", pattern="^(published|archived)$")


@router.post("/admin/doc-folders")
def create_folder(body: FolderIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    _need(user, body.space)
    parent = db.get(LmsDocFolder, body.parent_id) if body.parent_id else None
    if body.parent_id and (not parent or parent.space != body.space):
        raise HTTPException(404, "Родительская папка не найдена")
    f = LmsDocFolder(**body.model_dump())
    db.add(f)
    db.flush()
    if f.parent_id is None:  # новая корневая — всем, поменять можно в «Кому»
        core.set_audience(db, "doc_folder", f.id, [{"kind": "all", "value": ""}])
    db.commit()
    return {"id": f.id}


@router.put("/admin/doc-folders/{folder_id}")
def update_folder(folder_id: int, body: FolderIn, user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    f = db.get(LmsDocFolder, folder_id)
    if not f:
        raise HTTPException(404, "Папка не найдена")
    _need(user, f.space)
    body.space = f.space  # раздел папки не меняется
    if body.parent_id == folder_id:
        raise HTTPException(422, "Папка не может лежать сама в себе")
    for k, v in body.model_dump().items():
        setattr(f, k, v)
    db.commit()
    return {"id": f.id}


@router.delete("/admin/doc-folders/{folder_id}")
def delete_folder(folder_id: int, user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    """Удаляет папку со всеми подпапками и документами (FK CASCADE), их
    отметки «кто открывал» и адресацию. Файлы в хранилище не трогаем."""
    f = db.get(LmsDocFolder, folder_id)
    if not f:
        raise HTTPException(404, "Папка не найдена")
    _need(user, f.space)
    ids = _Tree(db, user, include_archived=True, space=f.space).descendants(folder_id)
    n_docs = db.execute(select(func.count()).select_from(LmsDocument)
                        .where(LmsDocument.folder_id.in_(ids))).scalar_one()
    db.execute(delete(LmsAudience).where(LmsAudience.object_type == "doc_folder",
                                         LmsAudience.object_id.in_(ids)))
    db.delete(f)
    db.commit()
    return {"deleted_folders": len(ids), "deleted_documents": n_docs}


class DocIn(BaseModel):
    folder_id: int
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    body: str | None = None
    file_id: int | None = None
    cover_file_id: int | None = None
    position: int = 0
    status: str = Field("published", pattern="^(published|draft|archived)$")
    staff_only: bool = False


@router.post("/admin/docs")
def create_doc(body: DocIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    f = db.get(LmsDocFolder, body.folder_id)
    if not f:
        raise HTTPException(404, "Папка не найдена")
    _need(user, f.space)
    d = LmsDocument(**body.model_dump())
    db.add(d)
    db.commit()
    return {"id": d.id}


@router.put("/admin/docs/{doc_id}")
def update_doc(doc_id: int, body: DocIn, user: User = Depends(get_current_user),
               db: Session = Depends(get_db)) -> dict[str, Any]:
    d = db.get(LmsDocument, doc_id)
    if not d:
        raise HTTPException(404, "Документ не найден")
    src, dst = db.get(LmsDocFolder, d.folder_id), db.get(LmsDocFolder, body.folder_id)
    if not dst:
        raise HTTPException(404, "Папка не найдена")
    _need(user, src.space)
    _need(user, dst.space)
    for k, v in body.model_dump().items():
        setattr(d, k, v)
    db.commit()
    return {"id": d.id}


@router.get("/admin/docs/{doc_id}/views")
def doc_views(doc_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    d = db.get(LmsDocument, doc_id)
    _need(user, db.get(LmsDocFolder, d.folder_id).space if d else "docs")
    rows = db.execute(
        select(LmsDocumentView, User, DimPromoter)
        .join(User, User.id == LmsDocumentView.user_id)
        .outerjoin(DimPromoter, DimPromoter.user_id == User.id)
        .where(LmsDocumentView.document_id == doc_id)
        .order_by(LmsDocumentView.last_viewed_at.desc())).all()
    return [{"name": p.full_name if p else u.full_name, "role": u.role,
             "region": p.lms_region if p else None, "first": v.first_viewed_at,
             "last": v.last_viewed_at, "views": v.views} for v, u, p in rows]
