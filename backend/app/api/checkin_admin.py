"""Админ: просмотр чекинов промоутеров (список + фото + фрод-флаги).

Фото отдаёт существующий GET /api/promoter/checkin/photo/{id}/{which}
(админ видит любые). Здесь — список с фильтрами и сводкой.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select, text
from sqlalchemy.orm import Session, aliased

from app.core.config import settings
from app.auth.deps import require_admin, require_checkin_admin, require_checkin_reviewer
from app.db.models import DimPromoter, DimShop, FactCheckin, FactCheckinDeleted, User
from app.services.shops import shop_label
from app.db.session import get_db

router = APIRouter(prefix="/api/admin/checkins", tags=["checkin-admin"])

# archived — отметки из EKVIO, не проверенные там (архив 2026-11): вне очереди
REVIEW_STATUSES = {"pending", "fraud", "ok", "archived"}

# ── Автоприём чистых отметок (05.11.2026) ──
# Отметка без единой пометки (в радиусе, число в кадре, лицо совпало, фото не
# повторяется, по графику) через сутки после чекаута принимается сама —
# руками проверяют только помеченные. EKVIO-импорт (source='import') не трогаем.
AUTO_OK_NOTE = "Принято автоматически: без пометок"
AUTO_OK_AFTER = timedelta(days=1)
_auto_ok_last: datetime | None = None


def auto_accept_clean(db: Session, *, force: bool = False) -> int:
    """Ленивый запуск (без cron): из списка отметок, не чаще раза в 10 минут."""
    global _auto_ok_last
    now = datetime.now()
    if not force and _auto_ok_last and now - _auto_ok_last < timedelta(minutes=10):
        return 0
    _auto_ok_last = now
    n = db.execute(text("""
        update fact_checkins
           set review_status = 'ok', reviewed_at = :now, review_note = :note
         where review_status = 'pending'
           and source in ('app', 'staff')
           and coalesce(fraud_flags, '') = ''
           and coalesce(fraud_score, 0) = 0
           and checkout_at is not null
           and checkout_at < :edge
           and reviewed_by_user_id is null
           and review_note is null
    """), {"now": now, "note": AUTO_OK_NOTE, "edge": now - AUTO_OK_AFTER}).rowcount
    db.commit()
    return n or 0
OFFICE_TYPE = "Office"  # офисы — точки чекина сотрудников, без ритейл-канала


def checkin_regions(user: User) -> list[str]:
    """Регионы для отметок: users.checkin_regions (если задано) иначе скоуп."""
    if user.checkin_regions:
        return [r.strip() for r in user.checkin_regions.split(",") if r.strip()]
    return [r.region for r in user.regions]


def sees_staff_of(viewer: User) -> tuple[str, ...]:
    """Отметки каких должностей (сотрудников) видит viewer, кроме своих.
    RM (и менеджер без должности) — отметки BA; BA/TRAINER — ничьи.
    Исключения: CHECKIN_SEES_TRAINERS_USER_IDS / CHECKIN_SEES_RMS_USER_IDS в .env."""
    extra = ("TRAINER",) if viewer.id in settings.checkin_sees_trainers_ids else ()
    if viewer.id in settings.checkin_sees_rms_ids:
        extra += ("RM",)
    if viewer.position in (None, "RM"):
        return ("BA",) + extra
    return extra


def can_see_checkin(viewer: User, c: FactCheckin, db: Session) -> bool:
    """Видимость одной отметки (для фото/проверки), то же правило, что в списке."""
    if viewer.role == "admin" or c.created_by_user_id == viewer.id:
        return True
    shop = db.get(DimShop, c.shop_id) if c.shop_id else None
    if not _shop_in_scope(viewer, shop):
        return False
    if c.promoter_id is not None:
        return True
    author = db.get(User, c.created_by_user_id) if c.created_by_user_id else None
    return bool(author and author.position in sees_staff_of(viewer))


def _scope_conds(user: User) -> list:
    """Скоуп менеджера по магазину чекина (пусто = без ограничения).
    Для админа обычно пусто → без фильтра. Офисы (type='Office') от канала
    освобождены — видны по региону/городу (у каждого города свой офис)."""
    conds = []
    channels = [c.channel for c in user.channels]
    regions = checkin_regions(user)
    cities = [c.city for c in user.cities]
    if channels:
        conds.append(or_(DimShop.channel.in_(channels), DimShop.type == OFFICE_TYPE))
    if regions:
        conds.append(DimShop.region.in_(regions))
    if cities:
        conds.append(DimShop.city.in_(cities))
    return conds


def _shop_in_scope(user: User, shop: DimShop | None) -> bool:
    if user.role == "admin":
        return True
    channels = [c.channel for c in user.channels]
    regions = checkin_regions(user)
    cities = [c.city for c in user.cities]
    if not (channels or regions or cities):
        return True
    if shop is None:
        return False  # чекин без магазина скоупом менеджера не покрывается
    is_office = shop.type == OFFICE_TYPE
    if channels and not is_office and shop.channel not in channels:
        return False
    if regions and shop.region not in regions:
        return False
    if cities and shop.city not in cities:
        return False
    return True


class CheckinRow(BaseModel):
    id: int
    promoter_id: int | None  # NULL — выездной чекин сотрудника (source='staff')
    promoter_name: str | None
    channel: str | None
    shop_id: int | None
    shop_name: str | None
    region: str | None
    city: str | None
    checkin_at: datetime | None
    checkout_at: datetime | None
    duration_hours: float | None
    distance_m: float | None
    checkin_geo_age_s: int | None = None
    checkout_geo_age_s: int | None = None
    fraud_score: int
    fraud_flags: str | None
    source: str
    has_checkin_photo: bool
    has_checkout_photo: bool
    review_status: str
    review_note: str | None
    reviewed_at: datetime | None
    reviewed_by: str | None
    checkin_challenge_code: str | None
    checkin_challenge_ok: bool | None
    checkout_challenge_code: str | None
    checkout_challenge_ok: bool | None
    face_match_cos: float | None
    # Где была отметка (для ссылки на 2GIS) и есть ли у магазина координаты.
    checkin_lat: float | None = None
    checkin_lon: float | None = None
    checkout_lat: float | None = None
    checkout_lon: float | None = None
    shop_has_coords: bool = False
    # Кто отмечался: promoter | RM | BA | TRAINER | KAM | staff (сотрудник без должности).
    who: str = "promoter"


WHO_VALUES = {"promoter", "RM", "BA", "TRAINER", "KAM", "staff"}  # + "staff_all" — все сотрудники


class CheckinSummary(BaseModel):
    total: int
    flagged: int
    open_now: int
    promoters: int
    app_count: int
    import_count: int
    pending: int  # с флагами и ещё не проверены модератором
    open_promoters: int = 0  # на смене: промоутеры
    open_staff: int = 0  # на смене: сотрудники (RM/BA/тренеры)
    staff: int = 0  # сколько сотрудников отметились за период


class CheckinListOut(BaseModel):
    rows: list[CheckinRow]
    total: int
    summary: CheckinSummary
    channels: list[str]
    regions: list[str]
    cities: list[str] = []


@router.get("", response_model=CheckinListOut)
def list_checkins(
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
    channel: str | None = Query(None),
    region: str | None = Query(None),
    city: str | None = Query(None),
    flagged_only: bool = Query(False),
    review_status: str | None = Query(None, description="pending|fraud|ok"),
    q: str | None = Query(None, description="поиск по промоутеру/магазину"),
    who: str | None = Query(None, description="promoter|RM|BA|TRAINER|KAM|staff|staff_all"),
    open_only: bool = Query(False, description="только без чекаута (на смене)"),
    limit: int = Query(300, ge=1, le=20000),
    offset: int = Query(0, ge=0),
    user: User = Depends(require_checkin_admin),
    db: Session = Depends(get_db),
) -> CheckinListOut:
    auto_accept_clean(db)
    d_to = date_to or date.today()
    d_from = date_from or (d_to - timedelta(days=14))
    scope = _scope_conds(user)

    def base_where(stmt):
        stmt = stmt.where(
            FactCheckin.checkin_date >= d_from,
            FactCheckin.checkin_date <= d_to,
        )
        # Видимость (15 окт 2026): admin — всё; остальные — свои отметки всегда,
        # отметки промоутеров в скоупе, отметки сотрудников — по должности
        # (RM видит BA; BA и тренер — только промоутеров).
        if user.role != "admin":
            staff_pos = sees_staff_of(user)
            visible = [FactCheckin.promoter_id.is_not(None)]
            if staff_pos:
                visible.append(FactCheckin.created_by_user_id.in_(
                    select(User.id).where(User.position.in_(staff_pos))))
            stmt = stmt.where(or_(
                FactCheckin.created_by_user_id == user.id,
                and_(*scope, or_(*visible)),
            ))
        if channel:
            stmt = stmt.where(DimShop.channel == channel)
        if region:
            stmt = stmt.where(DimShop.region == region)
        if city:
            stmt = stmt.where(DimShop.city == city)
        if flagged_only:
            stmt = stmt.where(
                or_(FactCheckin.fraud_flags.is_not(None), FactCheckin.fraud_score > 0)
            )
        if review_status in REVIEW_STATUSES:
            stmt = stmt.where(FactCheckin.review_status == review_status)
        if open_only:
            stmt = stmt.where(FactCheckin.checkout_at.is_(None))
        if who == "promoter":
            stmt = stmt.where(FactCheckin.promoter_id.is_not(None))
        elif who == "staff_all":
            stmt = stmt.where(FactCheckin.promoter_id.is_(None))
        elif who in WHO_VALUES:
            pos = User.position.is_(None) if who == "staff" else User.position == who
            stmt = stmt.where(
                FactCheckin.promoter_id.is_(None),
                FactCheckin.created_by_user_id.in_(select(User.id).where(pos)),
            )
        if q:
            like = f"%{q}%"
            stmt = stmt.where(
                or_(
                    DimPromoter.full_name.ilike(like),
                    DimShop.name.ilike(like),
                    DimShop.display_name.ilike(like),
                    # выездные чекины сотрудников — поиск по имени RM/BA
                    FactCheckin.created_by_user_id.in_(
                        select(User.id).where(User.full_name.ilike(like))
                    ),
                )
            )
        return stmt

    reviewer = aliased(User)
    creator = aliased(User)
    rows_stmt = base_where(
        select(FactCheckin, DimPromoter, DimShop, reviewer.full_name, creator.full_name,
               creator.position)
        # outerjoin: staff-чекины (promoter_id NULL) тоже должны попадать в список
        .outerjoin(DimPromoter, DimPromoter.id == FactCheckin.promoter_id)
        .outerjoin(DimShop, DimShop.id == FactCheckin.shop_id)
        .outerjoin(reviewer, reviewer.id == FactCheckin.reviewed_by_user_id)
        .outerjoin(creator, creator.id == FactCheckin.created_by_user_id)
    ).order_by(FactCheckin.checkin_at.desc()).offset(offset).limit(limit)

    rows: list[CheckinRow] = []
    for c, p, s, reviewer_name, creator_name, creator_pos in db.execute(rows_stmt).all():
        rows.append(CheckinRow(
            id=c.id, promoter_id=c.promoter_id,
            promoter_name=p.full_name if p else creator_name,
            channel=s.channel if s else (p.channel if p else None),
            shop_id=c.shop_id, shop_name=shop_label(s) if s else c.raw_shop_label,
            region=s.region if s else None, city=s.city if s else None,
            checkin_at=c.checkin_at, checkout_at=c.checkout_at,
            duration_hours=float(c.duration_hours) if c.duration_hours is not None else None,
            distance_m=float(c.distance_m) if c.distance_m is not None else None,
            checkin_geo_age_s=c.checkin_geo_age_s, checkout_geo_age_s=c.checkout_geo_age_s,
            fraud_score=c.fraud_score, fraud_flags=c.fraud_flags,
            source=c.source,
            has_checkin_photo=bool(c.checkin_photo_path),
            has_checkout_photo=bool(c.checkout_photo_path),
            review_status=c.review_status, review_note=c.review_note,
            reviewed_at=c.reviewed_at, reviewed_by=reviewer_name,
            checkin_challenge_code=c.checkin_challenge_code,
            checkin_challenge_ok=c.checkin_challenge_ok,
            checkout_challenge_code=c.checkout_challenge_code,
            checkout_challenge_ok=c.checkout_challenge_ok,
            face_match_cos=float(c.face_match_cos) if c.face_match_cos is not None else None,
            checkin_lat=float(c.checkin_lat) if c.checkin_lat is not None else None,
            checkin_lon=float(c.checkin_lon) if c.checkin_lon is not None else None,
            checkout_lat=float(c.checkout_lat) if c.checkout_lat is not None else None,
            checkout_lon=float(c.checkout_lon) if c.checkout_lon is not None else None,
            shop_has_coords=bool(s is not None and s.latitude is not None),
            who="promoter" if c.promoter_id is not None else (creator_pos or "staff"),
        ))

    # ── summary по всему диапазону+фильтрам (без limit) ──
    def scalar(expr) -> int:
        stmt = base_where(
            select(expr)
            .select_from(FactCheckin)
            .outerjoin(DimPromoter, DimPromoter.id == FactCheckin.promoter_id)
            .outerjoin(DimShop, DimShop.id == FactCheckin.shop_id)
        )
        return int(db.execute(stmt).scalar() or 0)

    total = scalar(func.count(FactCheckin.id))
    flagged = int(db.execute(
        base_where(
            select(func.count(FactCheckin.id))
            .select_from(FactCheckin)
            .outerjoin(DimPromoter, DimPromoter.id == FactCheckin.promoter_id)
            .outerjoin(DimShop, DimShop.id == FactCheckin.shop_id)
        ).where(or_(FactCheckin.fraud_flags.is_not(None), FactCheckin.fraud_score > 0))
    ).scalar() or 0)
    open_now = int(db.execute(
        base_where(
            select(func.count(FactCheckin.id))
            .select_from(FactCheckin)
            .outerjoin(DimPromoter, DimPromoter.id == FactCheckin.promoter_id)
            .outerjoin(DimShop, DimShop.id == FactCheckin.shop_id)
        ).where(FactCheckin.checkout_at.is_(None))
    ).scalar() or 0)
    promoters = scalar(func.count(func.distinct(FactCheckin.promoter_id)))
    open_promoters = scalar(func.count(FactCheckin.id).filter(
        FactCheckin.checkout_at.is_(None), FactCheckin.promoter_id.is_not(None)))
    staff = scalar(func.count(func.distinct(FactCheckin.created_by_user_id)).filter(
        FactCheckin.promoter_id.is_(None)))
    open_staff = scalar(func.count(FactCheckin.id).filter(
        FactCheckin.checkout_at.is_(None), FactCheckin.promoter_id.is_(None)))
    app_count = int(db.execute(
        base_where(
            select(func.count(FactCheckin.id))
            .select_from(FactCheckin)
            .outerjoin(DimPromoter, DimPromoter.id == FactCheckin.promoter_id)
            .outerjoin(DimShop, DimShop.id == FactCheckin.shop_id)
        ).where(FactCheckin.source == "app")
    ).scalar() or 0)
    # «pending» = с флагами и ещё не разобраны модератором — главная очередь.
    pending = int(db.execute(
        base_where(
            select(func.count(FactCheckin.id))
            .select_from(FactCheckin)
            .outerjoin(DimPromoter, DimPromoter.id == FactCheckin.promoter_id)
            .outerjoin(DimShop, DimShop.id == FactCheckin.shop_id)
        ).where(
            FactCheckin.review_status == "pending",
            or_(FactCheckin.fraud_flags.is_not(None), FactCheckin.fraud_score > 0),
        )
    ).scalar() or 0)

    # списки для фильтров (каналы/регионы магазинов с чекинами в диапазоне)
    channels = [
        r for r in db.execute(
            select(func.distinct(DimShop.channel))
            .join(FactCheckin, FactCheckin.shop_id == DimShop.id)
            .where(
                FactCheckin.checkin_date >= d_from,
                FactCheckin.checkin_date <= d_to,
                DimShop.channel.is_not(None),
                *scope,
            )
            .order_by(DimShop.channel)
        ).scalars() if r
    ]
    # города — в выбранном регионе (если выбран), только где были отметки
    cities = [
        r for r in db.execute(
            select(func.distinct(DimShop.city))
            .join(FactCheckin, FactCheckin.shop_id == DimShop.id)
            .where(
                FactCheckin.checkin_date >= d_from,
                FactCheckin.checkin_date <= d_to,
                DimShop.city.is_not(None),
                *([DimShop.region == region] if region else []),
                *scope,
            )
            .order_by(DimShop.city)
        ).scalars() if r
    ]
    regions = [
        r for r in db.execute(
            select(func.distinct(DimShop.region))
            .join(FactCheckin, FactCheckin.shop_id == DimShop.id)
            .where(
                FactCheckin.checkin_date >= d_from,
                FactCheckin.checkin_date <= d_to,
                DimShop.region.is_not(None),
                *scope,
            )
            .order_by(DimShop.region)
        ).scalars() if r
    ]

    return CheckinListOut(
        rows=rows, total=total,
        summary=CheckinSummary(
            total=total, flagged=flagged, open_now=open_now,
            promoters=promoters, app_count=app_count,
            import_count=total - app_count, pending=pending,
            open_promoters=open_promoters, open_staff=open_staff, staff=staff,
        ),
        channels=channels, regions=regions, cities=cities,
    )


class ReviewIn(BaseModel):
    status: str  # 'pending' | 'fraud' | 'ok'
    note: str | None = None


@router.post("/{checkin_id}/review", response_model=CheckinRow)
def review_checkin(
    checkin_id: int,
    body: ReviewIn,
    admin: User = Depends(require_checkin_reviewer),
    db: Session = Depends(get_db),
) -> CheckinRow:
    """Модерация чекина: пометить «подтверждённый фрод» / «ок» / снять (pending).
    Менеджер (RM) — только по чекинам магазинов своего скоупа."""
    if body.status not in REVIEW_STATUSES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "status ∈ pending|fraud|ok")
    c = db.get(FactCheckin, checkin_id)
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Чекин не найден")
    if not can_see_checkin(admin, c, db) or (c.created_by_user_id == admin.id and c.promoter_id is None
                                             and admin.role != "admin"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет доступа к этой отметке")
    review_shop = db.get(DimShop, c.shop_id) if c.shop_id else None
    if not _shop_in_scope(admin, review_shop) and admin.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Чекин вне вашего скоупа")
    c.review_status = body.status
    c.review_note = (body.note or "").strip()[:1000] or None
    if body.status == "pending":
        c.reviewed_by_user_id = None
        c.reviewed_at = None
    else:
        c.reviewed_by_user_id = admin.id
        c.reviewed_at = datetime.now()
    db.commit()
    db.refresh(c)
    p = db.get(DimPromoter, c.promoter_id) if c.promoter_id else None
    s = db.get(DimShop, c.shop_id) if c.shop_id else None
    creator = db.get(User, c.created_by_user_id) if c.created_by_user_id else None
    reviewer_name = admin.full_name if c.reviewed_by_user_id else None
    return CheckinRow(
        id=c.id, promoter_id=c.promoter_id,
        promoter_name=p.full_name if p else (creator.full_name if creator else None),
        channel=s.channel if s else (p.channel if p else None),
        shop_id=c.shop_id, shop_name=shop_label(s) if s else c.raw_shop_label,
        region=s.region if s else None, city=s.city if s else None,
        checkin_at=c.checkin_at, checkout_at=c.checkout_at,
        duration_hours=float(c.duration_hours) if c.duration_hours is not None else None,
        distance_m=float(c.distance_m) if c.distance_m is not None else None,
        checkin_geo_age_s=c.checkin_geo_age_s, checkout_geo_age_s=c.checkout_geo_age_s,
        fraud_score=c.fraud_score, fraud_flags=c.fraud_flags, source=c.source,
        has_checkin_photo=bool(c.checkin_photo_path),
        has_checkout_photo=bool(c.checkout_photo_path),
        review_status=c.review_status, review_note=c.review_note,
        reviewed_at=c.reviewed_at, reviewed_by=reviewer_name,
        checkin_challenge_code=c.checkin_challenge_code,
        checkin_challenge_ok=c.checkin_challenge_ok,
        checkout_challenge_code=c.checkout_challenge_code,
        checkout_challenge_ok=c.checkout_challenge_ok,
        face_match_cos=float(c.face_match_cos) if c.face_match_cos is not None else None,
        checkin_lat=float(c.checkin_lat) if c.checkin_lat is not None else None,
        checkin_lon=float(c.checkin_lon) if c.checkin_lon is not None else None,
        checkout_lat=float(c.checkout_lat) if c.checkout_lat is not None else None,
        checkout_lon=float(c.checkout_lon) if c.checkout_lon is not None else None,
        shop_has_coords=bool(s is not None and s.latitude is not None),
    )


class FaceRefResetIn(BaseModel):
    promoter_id: int


@router.post("/face-ref/reset")
def reset_face_ref(
    body: FaceRefResetIn,
    reviewer: User = Depends(require_checkin_reviewer),
    db: Session = Depends(get_db),
) -> dict:
    """Сброс эталона лица промоутера (например, сменился человек или эталон
    получился плохим). Следующее живое селфи станет новым эталоном."""
    p = db.get(DimPromoter, body.promoter_id)
    if p is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    from app.api.promoter_mgmt import _can_touch_promoter
    if not _can_touch_promoter(reviewer, p, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Промоутер вне вашего скоупа")
    p.face_ref_embedding = None
    p.face_ref_at = None
    p.face_ref_checkin_id = None
    db.commit()
    return {"ok": True}


# ── Удаление отметок (только admin) ──────────────────────────────────────
# Удаление = перенос строки в архив fact_checkins_deleted (to_jsonb) и удаление
# из fact_checkins: табель/бонус/покрытие сразу её не видят. Восстановление
# возвращает строку с тем же id (jsonb_populate_record). Фото не трогаем.


class DeleteIn(BaseModel):
    reason: str


@router.post("/{checkin_id}/delete")
def delete_checkin(
    checkin_id: int,
    body: DeleteIn,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    reason = (body.reason or "").strip()
    if len(reason) < 3:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Укажите причину удаления")
    moved = db.execute(
        text(
            "INSERT INTO fact_checkins_deleted (checkin_id, data, reason, deleted_by_user_id) "
            "SELECT f.id, to_jsonb(f), :reason, :uid FROM fact_checkins f WHERE f.id = :id"
        ),
        {"id": checkin_id, "reason": reason[:1000], "uid": admin.id},
    ).rowcount
    if not moved:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Чекин не найден")
    db.execute(text("DELETE FROM fact_checkins WHERE id = :id"), {"id": checkin_id})
    db.commit()
    return {"ok": True, "checkin_id": checkin_id}


class DeletedRow(BaseModel):
    checkin_id: int
    promoter_name: str | None
    shop_name: str | None
    checkin_at: str | None
    checkout_at: str | None
    source: str | None
    fraud_flags: str | None
    reason: str | None
    deleted_by: str | None
    deleted_at: datetime


# Норма выездов: минимум 5 разных магазинов (не офисов) в рабочий день.
# РМ — Пн–Пт, БА — Ср–Вс (0=Пн … 6=Вс).
VISIT_NORM = 5
VISIT_DAYS = {"RM": {0, 1, 2, 3, 4}, "BA": {2, 3, 4, 5, 6}}
# Смена РМ/БА (27.11.2026): с 10:00; первая отметка дня (офис тоже) позже 10:10 — опоздание.
# Только в рабочие дни должности (VISIT_DAYS): в свой выходной вышел — не опоздание.
STAFF_SHIFT_START = time(10, 0)
STAFF_LATE_AFTER = time(10, 10)


def staff_is_late(position: str | None, first_in: datetime | None) -> bool:
    return bool(first_in and position in VISIT_DAYS and first_in.weekday() in VISIT_DAYS[position]
                and first_in.time() > STAFF_LATE_AFTER)
# Повторный визит в тот же магазин за день идёт в норму (решение владельца 12.11.2026),
# если после прошлого засчитанного визита туда прошло ≥ 2 ч и сам визит длился ≥ 20 мин.
# Первый визит в магазин засчитывается как раньше — без условий.
REPEAT_GAP = timedelta(hours=2)
REPEAT_MIN = timedelta(minutes=20)


def count_visits(rows) -> int:
    """rows — (shop_id, checkin_at, checkout_at) визитов одного человека за один день,
    офис уже исключён. Возвращает, сколько визитов идёт в норму."""
    last: dict[int, datetime] = {}  # магазин → конец последнего засчитанного визита
    n = 0
    for shop_id, cin, cout in sorted(rows, key=lambda r: r[1] or datetime.min):
        if shop_id not in last:
            n += 1
            last[shop_id] = cout or cin or datetime.min
            continue
        if cin is None or cout is None or cout - cin < REPEAT_MIN or cin - last[shop_id] < REPEAT_GAP:
            continue
        n += 1
        last[shop_id] = cout
    return n


@router.get("/staff-visits")
def staff_visits(
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
    user: User = Depends(require_checkin_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Сколько разных магазинов посетил каждый РМ/БА по дням и выполнена ли норма."""
    d_to = date_to or date.today()
    d_from = date_from or (d_to - timedelta(days=6))
    if (d_to - d_from).days > 62:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Не больше двух месяцев за раз")
    staff = db.execute(select(User).where(User.is_active.is_(True), User.role == "manager",
                                          User.position.in_(tuple(VISIT_DAYS)))).scalars().all()
    if user.role != "admin" and user.position is not None:
        my_regions = {r.region for r in user.regions}
        staff = [u for u in staff if u.id == user.id or (
            "BA" in sees_staff_of(user) and u.position == "BA"
            and (not my_regions or my_regions & {r.region for r in u.regions}))]
    ids = [u.id for u in staff]
    counts: dict[tuple[int, date], int] = {}
    first_in: dict[tuple[int, date], datetime] = {}  # первая отметка дня, офис тоже
    if ids:
        for uid, d, cin in db.execute(
            select(FactCheckin.created_by_user_id, FactCheckin.checkin_date, func.min(FactCheckin.checkin_at))
            .where(FactCheckin.source == "staff", FactCheckin.created_by_user_id.in_(ids),
                   FactCheckin.checkin_date >= d_from, FactCheckin.checkin_date <= d_to)
            .group_by(FactCheckin.created_by_user_id, FactCheckin.checkin_date)
        ).all():
            first_in[(uid, d)] = cin
        rows = db.execute(
            select(FactCheckin.created_by_user_id, FactCheckin.checkin_date,
                   FactCheckin.shop_id, FactCheckin.checkin_at, FactCheckin.checkout_at)
            .join(DimShop, DimShop.id == FactCheckin.shop_id)
            .where(FactCheckin.source == "staff", FactCheckin.created_by_user_id.in_(ids),
                   FactCheckin.checkin_date >= d_from, FactCheckin.checkin_date <= d_to,
                   DimShop.type.is_distinct_from(OFFICE_TYPE), DimShop.channel.is_distinct_from("OFFICE"))
        ).all()
        by_day: dict[tuple[int, date], list] = {}
        for uid, d, sid, cin, cout in rows:
            by_day.setdefault((uid, d), []).append((sid, cin, cout))
        counts = {k: count_visits(v) for k, v in by_day.items()}
    days = [d_from + timedelta(days=i) for i in range((d_to - d_from).days + 1)]
    out = []
    for u in sorted(staff, key=lambda x: (x.position, x.full_name or "")):
        cells, need, done, lates = [], 0, 0, 0
        for d in days:
            norm_day = d.weekday() in VISIT_DAYS[u.position]
            n = counts.get((u.id, d), 0)
            if norm_day and d <= date.today():
                need += 1
                done += n >= VISIT_NORM
            fi = first_in.get((u.id, d))
            late = staff_is_late(u.position, fi)
            lates += late
            cells.append({"date": d.isoformat(), "visits": n, "norm_day": norm_day,
                          "first_in": fi.strftime("%H:%M") if fi else None, "late": late})
        out.append({"user_id": u.id, "name": u.full_name, "position": u.position,
                    "regions": sorted(r.region for r in u.regions), "days": cells,
                    "norm_days": need, "norm_met": done, "lates": lates})
    return {"norm": VISIT_NORM, "shift_start": STAFF_SHIFT_START.strftime("%H:%M"),
            "late_after": STAFF_LATE_AFTER.strftime("%H:%M"), "date_from": d_from.isoformat(), "date_to": d_to.isoformat(), "rows": out}


@router.get("/staff-time.xlsx")
def staff_time_xlsx(
    date_from: date = Query(...),
    date_to: date = Query(...),
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> Response:
    """Excel «Время РМ/БА/тренеров по отметкам»: сводка, по дням, все отметки, как считали."""
    from app.services.staff_time_report import MAX_DAYS, build_staff_time_xlsx
    if date_to < date_from:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Дата «по» раньше даты «с»")
    if (date_to - date_from).days >= MAX_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Не больше трёх месяцев за раз")
    data = build_staff_time_xlsx(db, date_from, date_to)
    fname = f"staff_time_{date_from:%Y%m%d}-{date_to:%Y%m%d}.xlsx"
    return Response(content=data,
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@router.get("/deleted", response_model=list[DeletedRow])
def list_deleted(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
    limit: int = Query(300, ge=1, le=5000),
) -> list[DeletedRow]:
    deleter = aliased(User)
    creator = aliased(User)
    rows = db.execute(
        select(FactCheckinDeleted, DimPromoter.full_name, DimShop.name, deleter.full_name, creator.full_name)
        .outerjoin(DimPromoter, DimPromoter.id == FactCheckinDeleted.data["promoter_id"].as_integer())
        .outerjoin(DimShop, DimShop.id == FactCheckinDeleted.data["shop_id"].as_integer())
        .outerjoin(deleter, deleter.id == FactCheckinDeleted.deleted_by_user_id)
        .outerjoin(creator, creator.id == FactCheckinDeleted.data["created_by_user_id"].as_integer())
        .order_by(FactCheckinDeleted.deleted_at.desc())
        .limit(limit)
    ).all()
    out = []
    for d, pname, sname, dname, cname in rows:
        j = d.data or {}
        out.append(DeletedRow(
            checkin_id=d.checkin_id, promoter_name=pname or cname,
            shop_name=sname or j.get("raw_shop_label"),
            checkin_at=j.get("checkin_at"), checkout_at=j.get("checkout_at"),
            source=j.get("source"), fraud_flags=j.get("fraud_flags"),
            reason=d.reason, deleted_by=dname, deleted_at=d.deleted_at,
        ))
    return out


@router.post("/deleted/{checkin_id}/restore")
def restore_checkin(
    checkin_id: int,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    exists = db.execute(text("SELECT 1 FROM fact_checkins_deleted WHERE checkin_id = :id"),
                        {"id": checkin_id}).first()
    if not exists:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "В архиве нет такого чекина")
    db.execute(
        text(
            "INSERT INTO fact_checkins SELECT (jsonb_populate_record(NULL::fact_checkins, d.data)).* "
            "FROM fact_checkins_deleted d WHERE d.checkin_id = :id"
        ),
        {"id": checkin_id},
    )
    db.execute(text("DELETE FROM fact_checkins_deleted WHERE checkin_id = :id"), {"id": checkin_id})
    db.commit()
    return {"ok": True, "checkin_id": checkin_id}



# ── Координаты магазина из отметки ───────────────────────────────────────


class ShopCoordsIn(BaseModel):
    which: str = "checkin"  # 'checkin' | 'checkout'
    overwrite: bool = False  # перезаписать уже заданные координаты (только admin)


@router.post("/{checkin_id}/shop-coords", response_model=CheckinRow)
def shop_coords_from_checkin(
    checkin_id: int,
    body: ShopCoordsIn,
    user: User = Depends(require_checkin_reviewer),
    db: Session = Depends(get_db),
) -> CheckinRow:
    """«Взять координаты магазина из этой отметки»: у магазина без координат
    (или admin с overwrite) ставим точку, где была сделана отметка. Флаг
    «нет координат» у этой отметки снимаем, дистанцию пересчитываем."""
    c = db.get(FactCheckin, checkin_id)
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Чекин не найден")
    if not can_see_checkin(user, c, db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Нет доступа к этой отметке")
    shop = db.get(DimShop, c.shop_id) if c.shop_id else None
    if shop is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "У отметки нет магазина")
    lat, lon = (c.checkout_lat, c.checkout_lon) if body.which == "checkout" else (c.checkin_lat, c.checkin_lon)
    if lat is None or lon is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "В отметке нет геопозиции")
    if shop.latitude is not None and not (body.overwrite and user.role == "admin"):
        raise HTTPException(status.HTTP_409_CONFLICT, "У магазина уже есть координаты")
    shop.latitude, shop.longitude = lat, lon
    # координаты магазина теперь = точка отметки → «нет координат»/«далеко» по ней сняты
    drop = {"shop_nogeo", "far" if body.which == "checkin" else "checkout_far"}
    flags = [f for f in (c.fraud_flags or "").split(",") if f and f not in drop]
    c.fraud_flags = ",".join(flags) or None
    c.distance_m = 0 if body.which == "checkin" else c.distance_m
    db.commit()
    rows = list_checkins(  # type: ignore[call-arg]
        date_from=c.checkin_date, date_to=c.checkin_date, channel=None, region=None, city=None,
        flagged_only=False, review_status=None, q=None, who=None, open_only=False,
        limit=20000, offset=0, user=user, db=db,
    ).rows
    row = next((r for r in rows if r.id == c.id), None)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Чекин не найден")
    return row
