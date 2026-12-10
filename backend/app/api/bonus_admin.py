"""Admin: обзор бонусов всех промоутеров за месяц.

GET /api/admin/promoter-bonuses?year_month=YYYY-MM   — сводная таблица по всем
GET /api/admin/promoter-bonuses/{promoter_id}?...    — полный разбор одного

Расчёт переиспользует `compute_promoter_bonus` из promoter_self (та же логика,
что видит сам промоутер на /promoter/me), поэтому цифры всегда совпадают.
"""
from __future__ import annotations

from datetime import datetime
from io import BytesIO

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.promoter_self import (
    BonusResponse,
    _smkt_grid_months,
    compute_promoter_bonus,
)
from app.auth.deps import require_admin
from app.db.models import DimPromoter, DimShop, PromoterAssignment, User
from app.db.session import get_db

router = APIRouter(prefix="/api/admin/promoter-bonuses", tags=["admin-bonuses"])


class BonusRow(BaseModel):
    promoter_id: int
    full_name: str
    channel: str
    region: str | None
    city: str | None
    shop_name: str | None
    grade: str | None
    # ok | not_smkt | no_assignment | no_grid | no_grade | no_sales
    status: str
    base_total_kzt: float        # доля промоутера до KPI-коэффициента
    shop_base_kzt: float         # полная база магазина (до деления на N)
    share_count: int             # на сколько промиков делится база
    kpi_pct: float | None
    coefficient: float
    kpi_available: bool
    total_kzt: float             # итог = база × coef
    unrated_units: int
    pending_units: int           # шт AIoT/PC&Tab без утверждённой ставки
    notes: list[str]


class BonusTotals(BaseModel):
    promoters: int
    with_bonus: int              # статус ok и итог > 0
    base_sum_kzt: float
    total_sum_kzt: float


class BonusListOut(BaseModel):
    year_month: str | None
    available_months: list[str]
    rows: list[BonusRow]
    totals: BonusTotals


@router.get("", response_model=BonusListOut)
def list_promoter_bonuses(
    year_month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> BonusListOut:
    """Сводка бонусов всех активных SMKT-промоутеров за месяц `year_month`
    (по умолчанию — последний доступный месяц со сеткой)."""
    months = _smkt_grid_months(db)
    ym = year_month or (months[0] if months else None)

    promoters = (
        db.execute(
            select(DimPromoter)
            .where(
                DimPromoter.promoter_type == "SMKT",
                DimPromoter.is_active.is_(True),
            )
            .order_by(DimPromoter.full_name)
        )
        .scalars()
        .all()
    )

    rows: list[BonusRow] = []
    base_sum = 0.0
    total_sum = 0.0
    with_bonus = 0
    for p in promoters:
        b = compute_promoter_bonus(db, p, ym, months)
        pending_units = sum(pc.units for pc in b.pending_categories)
        rows.append(
            BonusRow(
                promoter_id=p.id,
                full_name=p.full_name,
                channel=p.channel,
                region=p.lms_region,
                city=p.lms_city,
                shop_name=b.shop_name,
                grade=b.grade_used,
                status=b.status,
                base_total_kzt=b.base_total_kzt,
                shop_base_kzt=b.shop_base_kzt,
                share_count=b.promoter_share_count,
                kpi_pct=b.kpi_pct,
                coefficient=b.coefficient,
                kpi_available=b.kpi_available,
                total_kzt=b.total_kzt,
                unrated_units=b.unrated_units,
                pending_units=pending_units,
                notes=b.notes,
            )
        )
        base_sum += b.base_total_kzt
        total_sum += b.total_kzt
        if b.status == "ok" and b.total_kzt > 0:
            with_bonus += 1

    # По умолчанию — наибольший итог сверху (фронт может пересортировать).
    rows.sort(key=lambda r: r.total_kzt, reverse=True)

    return BonusListOut(
        year_month=ym,
        available_months=months,
        rows=rows,
        totals=BonusTotals(
            promoters=len(rows),
            with_bonus=with_bonus,
            base_sum_kzt=round(base_sum, 2),
            total_sum_kzt=round(total_sum, 2),
        ),
    )


@router.get("/export")
def export_bonuses_xlsx(
    year_month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> Response:
    """Excel с полным расчётом бонусов всех активных SMKT-промоутеров за месяц.

    Объявлен ДО `/{promoter_id}`, иначе тот перехватит путь /export."""
    months = _smkt_grid_months(db)
    ym = year_month or (months[0] if months else None)
    promoters = db.execute(
        select(DimPromoter)
        .where(
            DimPromoter.promoter_type == "SMKT",
            DimPromoter.is_active.is_(True),
        )
        .order_by(DimPromoter.channel, DimPromoter.full_name)
    ).scalars().all()

    wb = build_bonus_workbook(db, ym, promoters)
    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)
    filename = f"bonus_{ym or 'current'}_{datetime.now():%Y%m%d_%H%M}.xlsx"
    return Response(
        content=buf.getvalue(),
        media_type=(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ),
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/{promoter_id}", response_model=BonusResponse)
def promoter_bonus_detail(
    promoter_id: int,
    year_month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> BonusResponse:
    """Полный разбор бонуса одного промоутера (те же поля, что на /promoter/me):
    база по моделям, KPI-разбивка, понедельный разрез, пометки."""
    promoter = db.get(DimPromoter, promoter_id)
    if promoter is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Промоутер не найден")
    months = _smkt_grid_months(db)
    ym = year_month or (months[0] if months else None)
    return compute_promoter_bonus(db, promoter, ym, months)


# ── Excel-выгрузка полного расчёта ───────────────────────────────────────────
# Тот же расчёт (compute_promoter_bonus), что видит промоутер и admin-таблица,
# но в виде книги с 3 листами: Сводка / Детализация по моделям / KPI по неделям.
# Используется и из эндпоинта (кнопка), и из CLI-скрипта export_bonus_xlsx.

_HEAD_FILL = PatternFill("solid", fgColor="1F4E78")
_HEAD_FONT = Font(color="FFFFFF", bold=True)
_MONEY = "#,##0 ₸"
_PCT = "0.0%"


def _style_header(ws) -> None:
    for c in ws[1]:
        c.fill = _HEAD_FILL
        c.font = _HEAD_FONT
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.freeze_panes = "A2"


def _autosize(ws, widths: list[int]) -> None:
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w


def build_bonus_workbook(
    db: Session, ym: str | None, promoters: list[DimPromoter]
) -> Workbook:
    """Книга с полным расчётом бонусов по списку промоутеров за месяц `ym`."""
    months = _smkt_grid_months(db)
    wb = Workbook()

    s = wb.active
    s.title = "Сводка"
    s.append([
        "Промоутер", "Канал", "Регион", "Город", "Магазин", "Грейд",
        "Промиков (÷)", "База магазина, ₸", "База промоутера, ₸",
        "KPI %", "Коэффициент", "ИТОГ бонус, ₸",
        "SO/TTL TC факт", "SO/TTL TC таргет", "SO/TTL TC %",
        "N600 факт", "N600 таргет", "N600 %",
        "N600 lite факт", "N600 lite таргет", "N600 lite %",
        "N400/Z9d факт", "N400/Z9d таргет", "N400/Z9d %",
        "Урезание таргета % (непрор. недели)",
        "AIoT шт (скоро)", "PC&Tab шт (скоро)", "Без ставки шт",
        "Статус", "Пометки",
    ])
    _style_header(s)

    d = wb.create_sheet("Детализация")
    d.append([
        "Промоутер", "Магазин", "Грейд", "Модель", "Категория",
        "Шт", "Промо-цена, ₸", "Ставка/шт, ₸ (цена×%)",
        "Сумма, ₸", "Источник",
    ])
    _style_header(d)

    k = wb.create_sheet("KPI по неделям")
    k.append([
        "Промоутер", "Магазин", "Неделя", "Работал",
        "SO/TTL TC факт", "SO/TTL TC таргет", "SO/TTL TC %",
        "N600 факт", "N600 таргет", "N600 lite факт", "N600 lite таргет",
        "N400/Z9d факт", "N400/Z9d таргет",
        "Общий % за неделю",
    ])
    _style_header(k)

    def _comp(c):  # (actual, target, ach) с защитой от None
        return (
            (c.actual, c.target, c.ach if c.ach is not None else None)
            if c is not None else (None, None, None)
        )

    for p in promoters:
        b = compute_promoter_bonus(db, p, ym, months)

        region = city = ""
        a = db.execute(
            select(PromoterAssignment).where(
                PromoterAssignment.promoter_id == p.id,
                PromoterAssignment.valid_to.is_(None),
            ).order_by(PromoterAssignment.valid_from.desc())
        ).scalars().first()
        if a and a.shop_id:
            sh = db.get(DimShop, a.shop_id)
            if sh:
                region, city = sh.region or "", sh.city or ""
        if not region:
            region, city = p.lms_region or "", p.lms_city or ""

        aiot = sum(pc.units for pc in b.pending_categories if pc.key == "aiot")
        pctab = sum(pc.units for pc in b.pending_categories if pc.key == "pctab")
        kb = b.kpi_breakdown
        so_a, so_t, so_p = _comp(kb.so if kb else None)
        h6_a, h6_t, h6_p = _comp(kb.n600 if kb else None)
        h6l_a, h6l_t, h6l_p = _comp(kb.n600lite if kb else None)
        hx_a, hx_t, hx_p = _comp(kb.n400z9d if kb else None)

        s.append([
            p.full_name, p.channel, region, city, b.shop_name or "",
            b.grade_used or "", b.promoter_share_count,
            b.shop_base_kzt, b.base_total_kzt,
            (b.kpi_pct / 100) if b.kpi_pct is not None else None,
            b.coefficient if b.kpi_available else None, b.total_kzt,
            so_a, so_t, so_p,
            h6_a, h6_t, h6_p,
            h6l_a, h6l_t, h6l_p,
            hx_a, hx_t, hx_p,
            (b.target_reduction_pct / 100) if b.target_reduction_pct else "",
            aiot or "", pctab or "", b.unrated_units or "",
            b.status, " • ".join(b.notes),
        ])

        for ln in b.lines:
            d.append([
                p.full_name, b.shop_name or "", b.grade_used or "",
                ln.device_short, ln.category or "", ln.units,
                ln.price, ln.rate_kzt, ln.sum_kzt, ln.source,
            ])

        for w in b.kpi_weeks:
            wx_a, wx_t, _ = _comp(w.n400z9d)
            k.append([
                p.full_name, b.shop_name or "", w.label,
                "да" if w.worked else "нет",
                w.so.actual, w.so.target,
                w.so.ach if w.so.ach is not None else None,
                w.n600.actual, w.n600.target,
                w.n600lite.actual, w.n600lite.target,
                wx_a, wx_t,
                (w.overall_pct / 100) if w.overall_pct is not None else None,
            ])

    # форматирование чисел/процентов
    for row in s.iter_rows(min_row=2):
        for cell in (row[7], row[8], row[11]):
            cell.number_format = _MONEY
        for cell in (row[9], row[14], row[17], row[20], row[23], row[24]):
            cell.number_format = _PCT
    _autosize(s, [26, 6, 14, 14, 30, 6, 9, 15, 15, 7, 10, 15,
                  11, 12, 9, 9, 10, 7, 11, 12, 9, 11, 12, 9, 16,
                  12, 13, 12, 13, 50])

    for row in d.iter_rows(min_row=2):
        for cell in (row[6], row[7], row[8]):
            cell.number_format = _MONEY
    _autosize(d, [26, 30, 6, 16, 14, 6, 14, 18, 16, 10])

    for row in k.iter_rows(min_row=2):
        row[6].number_format = _PCT
        row[13].number_format = _PCT
    _autosize(k, [26, 30, 11, 8, 11, 12, 7, 9, 11, 13, 14, 11, 12, 13])

    return wb
