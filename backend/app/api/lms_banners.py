"""LMS — баннеры на главной (карусель над лентой, как «Доска почёта» в EKVIO).

Ведут контент-менеджеры; кому виден — lms_audience(object_type='banner').
Опубликованные и адресованные зрителю — в GET /api/lms/banners.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.lms_core import content_manager
from app.api.lms_courses import learner
from app.db.models import LmsBanner, User
from app.db.session import get_db
from app.services import lms_core as core

router = APIRouter(prefix="/api/lms", tags=["lms-banners"])


def _url(fid: int | None) -> str | None:
    return f"/api/lms/files/{fid}" if fid else None


def _out(b: LmsBanner) -> dict[str, Any]:
    kk = (b.i18n or {}).get("kk") or {}
    return {"id": b.id, "title": b.title, "heading": b.heading, "subheading": b.subheading,
            "image_file_id": b.image_file_id, "image_url": _url(b.image_file_id),
            "kk": {"heading": kk.get("heading"), "subheading": kk.get("subheading"),
                   "image_file_id": kk.get("image_file_id"), "image_url": _url(kk.get("image_file_id"))},
            "link": b.link, "position": b.position, "status": b.status}


def _localized(b: LmsBanner, lang: str | None) -> dict[str, Any]:
    """Для зрителя: на казахском — казахские картинка/тексты, где заданы; иначе русские."""
    o = _out(b)
    kk = o.pop("kk")
    if lang == "kk":
        if kk["image_url"]:
            o["image_url"] = kk["image_url"]
        o["heading"] = kk["heading"] or o["heading"]
        o["subheading"] = kk["subheading"] or o["subheading"]
    return o


@router.get("/banners")
def my_banners(lang: str | None = None, user: User = Depends(learner),
               db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(select(LmsBanner).where(LmsBanner.status == "published",
                                              LmsBanner.image_file_id.is_not(None))
                      .order_by(LmsBanner.position, LmsBanner.id.desc())).scalars().all()
    ids = core.visible_ids(db, "banner", core.viewer_for(user, db), [b.id for b in rows])
    return [_localized(b, lang) for b in rows if b.id in ids]


class BannerIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    heading: str | None = Field(None, max_length=255)
    subheading: str | None = Field(None, max_length=255)
    image_file_id: int | None = None
    link: str | None = None
    kk: dict[str, Any] | None = None  # {"heading", "subheading", "image_file_id"}
    position: int = 0
    status: str = Field("draft", pattern="^(draft|published|archived)$")


@router.get("/admin/banners")
def list_banners(_: User = Depends(content_manager), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(select(LmsBanner).order_by(LmsBanner.position, LmsBanner.id.desc())).scalars().all()
    return [{**_out(b), "audience": core.get_audience(db, "banner", b.id)} for b in rows]


@router.post("/admin/banners")
def create_banner(body: BannerIn, _: User = Depends(content_manager),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    b = LmsBanner(**body.model_dump(exclude={"kk"}))
    db.add(b)
    db.flush()
    core.set_audience(db, "banner", b.id, [{"kind": "all", "value": ""}])
    db.commit()
    return {**_out(b), "audience": core.get_audience(db, "banner", b.id)}


@router.put("/admin/banners/{banner_id}")
def update_banner(banner_id: int, body: BannerIn, _: User = Depends(content_manager),
                  db: Session = Depends(get_db)) -> dict[str, Any]:
    b = db.get(LmsBanner, banner_id)
    if not b:
        raise HTTPException(404, "Баннер не найден")
    for k, val in body.model_dump(exclude={"kk"}).items():
        setattr(b, k, val)
    kk = {k: (body.kk or {}).get(k) for k in ("heading", "subheading", "image_file_id")}
    kk = {k: v for k, v in kk.items() if v not in (None, "")}
    b.i18n = {"kk": kk} if kk else None
    db.commit()
    return _out(b)


@router.delete("/admin/banners/{banner_id}")
def delete_banner(banner_id: int, _: User = Depends(content_manager),
                  db: Session = Depends(get_db)) -> dict[str, bool]:
    b = db.get(LmsBanner, banner_id)
    if not b:
        raise HTTPException(404, "Баннер не найден")
    core.set_audience(db, "banner", b.id, [])
    db.delete(b)
    db.commit()
    return {"ok": True}
