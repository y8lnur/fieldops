"""Универсальная выгрузка таблиц в Excel.

POST /api/export/xlsx — фронт присылает заголовки + строки (значения уже
отфильтрованы на стороне страницы), получает готовый .xlsx. Числа остаются
числами (Excel сам форматирует по локали), пустые значения → пустые ячейки.
Используется кнопками «Excel» на Regions / IHS / Productivity и т.п.
"""
from __future__ import annotations

import re
from datetime import datetime
from io import BytesIO

from fastapi import APIRouter, Depends, Response
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from pydantic import BaseModel, Field

from app.auth.deps import get_current_user
from app.db.models import User

router = APIRouter(prefix="/api/export", tags=["export"])

_HEAD_FILL = PatternFill("solid", fgColor="1F4E78")
_HEAD_FONT = Font(color="FFFFFF", bold=True)
_INVALID_SHEET = re.compile(r"[\\/*?:\[\]]")

Cell = str | float | int | None


class XlsxPayload(BaseModel):
    filename: str = "export"
    sheet: str = "Data"
    headers: list[str]
    rows: list[list[Cell]] = Field(default_factory=list)


@router.post("/xlsx")
def export_xlsx(
    payload: XlsxPayload,
    _: User = Depends(get_current_user),
) -> Response:
    wb = Workbook()
    ws = wb.active
    ws.title = (_INVALID_SHEET.sub(" ", payload.sheet) or "Data")[:31]

    ws.append(payload.headers)
    for c in ws[1]:
        c.fill = _HEAD_FILL
        c.font = _HEAD_FONT
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.freeze_panes = "A2"

    for row in payload.rows:
        ws.append(row)

    # Автоширина по длине содержимого (с разумными границами).
    widths = [len(str(h)) for h in payload.headers]
    for row in payload.rows:
        for i, v in enumerate(row):
            if i < len(widths) and v is not None:
                widths[i] = max(widths[i], len(str(v)))
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = min(max(w + 2, 8), 48)

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    base = re.sub(r"[^A-Za-z0-9_-]+", "_", payload.filename).strip("_") or "export"
    fname = f"{base}_{datetime.now():%Y%m%d_%H%M}.xlsx"
    return Response(
        content=buf.getvalue(),
        media_type=(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ),
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )
