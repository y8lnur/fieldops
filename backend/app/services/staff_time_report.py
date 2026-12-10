"""Отчёт «Время РМ/БА/тренеров по отметкам» (Excel) — кнопка у админа в
«Проверка отметок» → «Визиты РМ/БА». Тот же расчёт, что в ручных отчётах
15.10–12.11.2026: магазин / офис / дорога (промежутки ≤ 2 ч) / перерывы (> 2 ч),
визиты в норму, приход/уход, опоздания (формат как в «Время и опоздания РМ БА 16.11-26.11»).
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime as DT, timedelta
from io import BytesIO

from openpyxl import Workbook
from openpyxl.formatting.rule import ColorScaleRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import DimShop, FactCheckin, User

POS = {"RM": "РМ", "BA": "БА", "TRAINER": "Тренер", "KAM": "KAM"}
# Рабочие дни по норме визитов: РМ/тренер/KAM — Пн–Пт, БА — Ср–Вс
WD = {"RM": {0, 1, 2, 3, 4}, "BA": {2, 3, 4, 5, 6}, "TRAINER": {0, 1, 2, 3, 4}, "KAM": {0, 1, 2, 3, 4}}
DOW = "Пн Вт Ср Чт Пт Сб Вс".split()
ROAD_MAX_H = 2.0
MAX_DAYS = 93


def _hm(v: float) -> str:
    return f"{int(v // 60):02d}:{int(v % 60):02d}" if v else ""


def _avg(xs: list[float]) -> float:
    return sum(xs) / len(xs) if xs else 0


def build_staff_time_xlsx(db: Session, d0: date, d1: date) -> bytes:
    # импорт здесь — checkin_admin импортирует этот модуль
    from app.api.checkin_admin import (OFFICE_TYPE, STAFF_LATE_AFTER, STAFF_SHIFT_START, VISIT_NORM,
                                       count_visits)

    rows = db.execute(
        select(User.full_name, User.position, FactCheckin.checkin_date, FactCheckin.checkin_at,
               FactCheckin.checkout_at, FactCheckin.shop_id, FactCheckin.raw_shop_label, DimShop.name,
               DimShop.type, DimShop.channel, DimShop.region, DimShop.city, FactCheckin.fraud_flags)
        .join(User, User.id == FactCheckin.created_by_user_id)
        .outerjoin(DimShop, DimShop.id == FactCheckin.shop_id)
        .where(FactCheckin.source == "staff", FactCheckin.checkin_date >= d0,
               FactCheckin.checkin_date <= d1, User.position.in_(tuple(POS)))
    ).all()
    # уволенные остаются (иначе прошлые периоды теряют людей); без должности
    # (напр. ставшие админами) — не входят
    recs = [dict(n=n or "—", pos=pos, d=d, cin=cin, cout=cout, sid=sid, pt=sname or lab,
                 office=(typ == OFFICE_TYPE or ch == "OFFICE"), ch=ch, rg=rg, city=city, fl=fl)
            for n, pos, d, cin, cout, sid, lab, sname, typ, ch, rg, city, fl in rows]

    today = date.today()
    early_min = 18 * 60 + 50  # смена РМ/БА до 19:00, допуск 10 мин
    by = defaultdict(list)
    for r in recs:
        by[(r["n"], r["pos"], r["d"])].append(r)
    days, summ = [], {}
    for (n, pos, d), rs in sorted(by.items()):
        rs.sort(key=lambda r: r["cin"] or DT.min)
        closed = [r for r in rs if r["cin"] and r["cout"]]
        shop = sum((r["cout"] - r["cin"]).total_seconds() for r in closed if not r["office"]) / 3600
        off = sum((r["cout"] - r["cin"]).total_seconds() for r in closed if r["office"]) / 3600
        road = 0.0  # промежутки > 2 ч — перерыв, в часы не идут
        for a, b in zip(closed, closed[1:]):
            g = (b["cin"] - a["cout"]).total_seconds() / 3600
            if 0 < g <= ROAD_MAX_H:
                road += g
        shops = [r for r in rs if not r["office"]]
        vis = count_visits([(r["sid"], r["cin"], r["cout"]) for r in shops])
        first = min((r["cin"] for r in rs if r["cin"]), default=None)
        lastout = max((r["cout"] for r in rs if r["cout"]), default=None)
        work = d.weekday() in WD[pos]
        fm = first.hour * 60 + first.minute if first else None
        lm = lastout.hour * 60 + lastout.minute if lastout else None
        # опоздание — в рабочий день первая отметка позже 10:10 (как на платформе, с секундами);
        # минуты — от 10:00
        late = (round((first - DT.combine(d, STAFF_SHIFT_START)).total_seconds() / 60)
                if work and first and first.time() > STAFF_LATE_AFTER else None)
        early = bool(work and lm is not None and lm < early_min)
        days.append([n, POS[pos], d, DOW[d.weekday()], "да" if work else "нет",
                     first.strftime("%H:%M") if first else "", late,
                     lastout.strftime("%H:%M") if lastout else "",
                     round(shop, 1), round(off, 1), round(road, 1), vis,
                     ("да" if vis >= VISIT_NORM else "нет") if work else ""])
        s = summ.setdefault((n, pos), dict(days=0, shop=0, off=0, road=0, starts=[], lates=[], early=0,
                                           normok=0, wdays=set()))
        s["days"] += 1
        s["shop"] += shop
        s["off"] += off
        s["road"] += road
        s["early"] += early
        if late is not None:
            s["lates"].append(late)
        if work:
            s["wdays"].add(d)
            s["normok"] += vis >= VISIT_NORM
            if fm is not None:
                s["starts"].append(fm)

    last_day = min(d1, today)
    summary = []
    for (n, pos), s in summ.items():
        wd = sum(1 for i in range((last_day - d0).days + 1) if (d0 + timedelta(i)).weekday() in WD[pos])
        dd = s["days"] or 1
        summary.append([
            n, POS[pos], len(s["lates"]), _hm(_avg(s["starts"])) or "—", s["early"],
            round(s["shop"] / dd, 1), round(s["off"] / dd, 1), round(s["road"] / dd, 1),
            max(wd - len(s["wdays"]), 0), f"{s['normok']} из {wd}"])
    order = {v: i for i, v in enumerate(POS.values())}
    summary.sort(key=lambda r: (order[r[1]], r[0]))

    wb = Workbook()
    ws = wb.active
    ws.title = "Сводка"
    # сводка — 10 столбцов; минуты опозданий — на листе «По дням»
    ws.append(["Сотрудник", "Должность", "Опозданий", "Приход в среднем", "Ушёл раньше 18:50",
               "В магазинах, ч/день", "В офисе, ч/день", "В дороге, ч/день", "Дней без отметок", f"Норма {VISIT_NORM} визитов"])
    for r in summary:
        ws.append(r)

    ws3 = wb.create_sheet("По дням")
    ws3.append(["Сотрудник", "Должность", "Дата", "День", "Рабочий день", "Первая отметка", "Опоздание, мин",
                "Последний выход", "Магазин, ч", "Офис, ч", "Дорога, ч", "Визитов в норму", f"Норма {VISIT_NORM}"])
    for r in days:
        ws3.append(r)
    for c in ws3["C"][1:]:
        c.number_format = "DD.MM.YYYY"

    ws4 = wb.create_sheet("Отметки")
    ws4.append(["Сотрудник", "Дата", "Вход", "Выход", "Минут", "Точка", "Город", "Флаги"])
    for r in sorted(recs, key=lambda r: (r["n"], r["cin"] or DT.min)):
        ws4.append([r["n"], r["d"],
                    r["cin"].strftime("%H:%M") if r["cin"] else "", r["cout"].strftime("%H:%M") if r["cout"] else "",
                    round((r["cout"] - r["cin"]).total_seconds() / 60) if r["cin"] and r["cout"] else None,
                    ("Офис: " if r["office"] else "") + (r["pt"] or ""), r["city"], r["fl"]])
    for c in ws4["B"][1:]:
        c.number_format = "DD.MM.YYYY"

    ws5 = wb.create_sheet("Как считали")
    for t in [
        f"Период: {d0:%d.%m.%Y} — {d1:%d.%m.%Y}." + (" Сегодняшний день ещё не закончен." if d0 <= today <= d1 else ""),
        "Источник: выездные отметки РМ / БА / тренеров на платформе (вход + выход с фото и геолокацией).",
        "Рабочие дни: РМ и тренер Пн–Пт, БА Ср–Вс. Опоздания, «ушёл раньше», норму и дни без отметок "
        "считаем только в рабочие дни.",
        "Опоздание: первая отметка дня (магазин или офис) позже 10:10 при начале смены 10:00. Минуты опоздания — от 10:00. "
        "Тренеру график не ставили — у него для сравнения.",
        "В отчёте все РМ / БА / тренеры, кто отмечался в периоде, включая уволенных. "
        "Сотрудники без должности (например, ставшие админами) не входят.",
        "Ушёл раньше: дней, когда последний выход раньше 18:50 (смена до 19:00, допуск 10 мин). Дней без отметок — рабочие дни, когда отметок не было совсем. "
        "Норма 5 визитов — сколько рабочих дней из всех её выполнил.",
        f"Визиты в норму — разные магазины + повторный визит в тот же магазин, если прошло ≥2 ч и визит ≥20 мин; "
        f"офисы не считаются. Норма — {VISIT_NORM}.",
        "Магазин / офис, ч/день — время от входа до выхода; дорога — промежутки между точками до 2 ч "
        "(длиннее — перерыв). На день с отметками.",
    ]:
        ws5.append([t])

    for w in wb.worksheets:
        for c in w[1]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="1F4E78")
            c.alignment = Alignment(wrap_text=True, vertical="top")
        if w.title != "Как считали":
            w.freeze_panes = "C2"
        for i in range(1, w.max_column + 1):
            w.column_dimensions[get_column_letter(i)].width = (
                110 if w.title == "Как считали" else 24 if i == 1 else 34 if w[1][i - 1].value == "Точка" else 12)

    red, yel, grn = "F8696B", "FFEB84", "63BE7B"
    good = ColorScaleRule(start_type="min", start_color=red, mid_type="percentile", mid_value=50, mid_color=yel,
                          end_type="max", end_color=grn)
    bad = ColorScaleRule(start_type="min", start_color=grn, mid_type="percentile", mid_value=50, mid_color=yel,
                         end_type="max", end_color=red)
    neu = ColorScaleRule(start_type="min", start_color="FFFFFF", end_type="max", end_color="5B9BD5")

    def paint(w, good_cols, bad_cols, neu_cols=()):
        hdr = [c.value for c in w[1]]
        if w.max_row < 2:
            return
        for name in [*good_cols, *bad_cols, *neu_cols]:
            if name in hdr:
                col = get_column_letter(hdr.index(name) + 1)
                rule = good if name in good_cols else bad if name in bad_cols else neu
                w.conditional_formatting.add(f"{col}2:{col}{w.max_row}", rule)

    paint(wb["Сводка"], ["В магазинах, ч/день"],
          ["Опозданий", "Ушёл раньше 18:50", "В офисе, ч/день", "В дороге, ч/день", "Дней без отметок"])
    paint(wb["По дням"], ["Магазин, ч", "Визитов в норму"], ["Опоздание, мин", "Офис, ч", "Дорога, ч"])

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
