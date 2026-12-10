"""Импорт МЕСЯЧНЫХ KPI-таргетов магазина — лист `Targets`, блок «<Month> Targets».

С сентября 2026 помагазинный план дают только на месяц (N600 | Lite | N400/Z9d |
TC), недельных блоков в файле больше нет. Раскладку по неделям НЕ делаем —
выполнение считаем за месяц целиком (см. [ShopMonthTarget] и /app/kpi-achievement).
Недельные таргеты за июнь–август 2026 остаются в `bonus_kpi_target`
(scripts.import_kpi_targets).

Раскладка листа (сентябрь 2026):
  строка 2 — групповые подписи блоков ('August Targets', 'September Targets', …)
  строка 4 — шапка: A='Channel', E='2nd name', далее подписи колонок блока
  строки 5+ — магазины

С октября 2026 (`Targets & achievements October final.xlsx`) — новая схема:
  блок «October Targets»: N600 series | Z9 series | SMKT AiOT | TWS | PC/Pad |
  JMKT AiOT (₸, «только штат») | TC; в шапке появилась колонка `Status`
  (MM: T/O, SU: 5/7, TD: SMKT/JMKT, EVR: JMKT, склады: HUB). По Status
  определяется набор весов KPI (`kpi_group`, см. лист Scheme):
    T  — Mechta T:            TC 40 / N600s 20 / Z9s 20 / TWS 10 / PC-Pad 10
    O5 — Mechta O, Sulpak 5:  TC 50 / N600s 20 / Z9s 20 / AiOT 10
    S7 — Sulpak 7, TD SMKT:   TC 40 / N600s 20 / Z9s 20 / AiOT 20
    J  — JMKT (штат ТД/Evrika): TC 40 / N600s 20 / Z9s 20 / AiOT 20 — только видеть план
         и выполнение (с ноября 2026), бонус не считается;
    NULL — HUB (склады): таргеты храним, но в выполнении не считаем.

Store→dim_shops: SU → код (первые 5 символов 2nd name); MM/TD → полное имя,
через `shop_aliases` — как в scripts.import_kpi_targets.

С ноября 2026 (`Targets & achievements November.xlsx`) общего блока «November
Targets» нет — свой блок на каждый показатель, подпись в групповой строке (2),
под ней колонка месяца ('Nov') и недели W45–W48 (недели не берём):
  'N600+MP7' → n600s_target (N600 series + Prime 7/7 Pro, см. kpi_achievement.N600S_EXTRA)
  'Z9' → z9s_target;  'TC' → so_target
  'AiOT' → aiot_target (SMKT AiOT), следом без своей подписи: 'TWS+watch' → tws_target,
           'PC/Pad' → pcpad_target, 'JMKT AiOT' → jmkt_aiot_kzt
Механика и веса (Status → kpi_group) — те же, что с октября.

Идемпотентно: delete по (year_month) → insert.

Usage (cwd=backend):
  .\\.venv\\Scripts\\python.exe -m scripts.import_shop_month_targets "<xlsx>" <YYYY-MM> [sheet]
"""
from __future__ import annotations

import io
import re
import sys
import warnings
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

import openpyxl
from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.db.models import DimShop, ShopAlias, ShopMonthTarget  # noqa: E402
from app.db.session import SessionLocal  # noqa: E402

warnings.filterwarnings("ignore", category=UserWarning, module="openpyxl")

SHEET = "Targets"
CHANNELS = {"MM", "TD", "SU", "EV"}
CH_ALIAS = {"EVR": "EV", "EVRIKA": "EV", "МЕЧТА": "MM"}
CH_C = 0
MONTHS_EN = ["", "january", "february", "march", "april", "may", "june",
             "july", "august", "september", "october", "november", "december"]
# Подпись колонки внутри блока → поле модели
COL_LABELS = {
    "so_target": {"tc", "ttltc"},
    # схема до сентября 2026
    "n600_target": {"n600"},
    "n600lite_target": {"lite", "n600lite"},
    "n400z9d_target": {"n400/z9d", "n400z9d"},
    # схема с октября 2026
    "n600s_target": {"n600series"},
    "z9s_target": {"x9series"},
    "aiot_target": {"smktaiot", "smktaiot"},
    "tws_target": {"tws"},
    "pcpad_target": {"pc/pad", "pcpad"},
    "jmkt_aiot_kzt": {"jmktaiot"},
}
# Схема с ноября 2026: подпись блока показателя → поле; хвост блока AiOT
METRIC_BLOCKS = {
    "n600+mp7": "n600s_target", "n600series": "n600s_target",
    "z9": "z9s_target", "x9series": "z9s_target",
    "aiot": "aiot_target", "smktaiot": "aiot_target",
    "tc": "so_target", "ttltc": "so_target",
}
AIOT_TAIL = {"tws+watch": "tws_target", "tws": "tws_target",
             "pc/pad": "pcpad_target", "pcpad": "pcpad_target", "jmktaiot": "jmkt_aiot_kzt"}
# Колонки внутри блока, которые пропускаем (декабрь 2026: пустая «Аксессуары»)
BLOCK_SKIP = {"аксессуары"}
V1_FIELDS = ("n600_target", "n600lite_target", "n400z9d_target")
V2_FIELDS = ("n600s_target", "z9s_target")


def kpi_group(channel: str, status: str | None) -> str | None:
    """Набор весов KPI по каналу и Status из файла (лист Scheme, октябрь 2026)."""
    st = _norm(status)
    if channel == "MM":
        return {"t": "T", "o": "O5"}.get(st)
    if channel == "SU":
        return {"5": "O5", "7": "S7"}.get(st)
    if channel == "TD" and "smkt" in st:  # 'SMKT' и 'SMKT/JMKT'
        return "S7"
    if channel in ("TD", "EV") and st == "jmkt":  # штатные — с ноября 2026 видят свой план
        return "J"
    return None  # HUB (склады)


def _norm(v: object) -> str:
    return re.sub(r"\s+", "", str(v or "")).lower()


def _num(v: object) -> float | None:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(str(v).replace(" ", "").replace(",", ""))
    except (TypeError, ValueError):
        return None


def _block_col(rows: list[tuple], hdr_idx: int, ym: str) -> tuple[int, int]:
    """Колонка начала блока «<Month> Targets» и строка групповой шапки (0-based).

    Групповая подпись лежит НАД строкой-шапкой, но не обязательно вплотную
    (между ними бывает строка с итогами) — пробуем 1–3 строки вверх.
    """
    month = MONTHS_EN[int(ym[5:7])]
    wanted = {f"{month}targets", f"{month}target"}
    for back in (1, 2, 3):
        gi = hdr_idx - back
        if gi < 0:
            break
        for i, v in enumerate(rows[gi]):
            if _norm(v) in wanted:
                return i, gi
    raise SystemExit(
        f"не нашёл блок '{month.capitalize()} Targets' над шапкой "
        f"(строка {hdr_idx + 1}); проверь месяц и лист"
    )


def _metric_blocks(rows: list[tuple], hdr_idx: int, ym: str) -> dict[str, int] | None:
    """Схема с ноября 2026: блок на показатель, в шапке под подписью — 'Nov'.

    None — если в файле такой раскладки нет (тогда ищем блок «<Month> Targets»).
    """
    mon = MONTHS_EN[int(ym[5:7])][:3]  # 'nov'
    hdr = rows[hdr_idx]
    cols: dict[str, int] = {}
    for back in (1, 2, 3):
        gi = hdr_idx - back
        if gi < 0:
            break
        grp = rows[gi]
        for i, v in enumerate(grp):
            f = METRIC_BLOCKS.get(_norm(v))
            if not f or f in cols or i >= len(hdr) or _norm(hdr[i]) != mon:
                continue
            cols[f] = i
            if f == "aiot_target":  # TWS+watch, PC/Pad, JMKT AiOT — колонки того же блока
                c = i + 1
                while (c < len(hdr) and _norm(hdr[c]) in AIOT_TAIL
                       and (c >= len(grp) or grp[c] in (None, ""))):
                    cols.setdefault(AIOT_TAIL[_norm(hdr[c])], c)
                    c += 1
    return cols if {"so_target", *V2_FIELDS} <= cols.keys() else None


def parse(path: Path, ym: str, sheet: str) -> list[dict]:
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    if sheet not in wb.sheetnames:
        raise SystemExit(f"sheet {sheet!r} not found; have: {wb.sheetnames}")
    # лист бывает «растянут» до 1 048 576 строк — читаем до длинного хвоста пустых
    rows: list[tuple] = []
    empty_run = 0
    for r in wb[sheet].iter_rows(values_only=True):
        rows.append(tuple(r))
        empty_run = 0 if any(v not in (None, "") for v in r) else empty_run + 1
        if empty_run > 200:
            break

    hdr_idx = next(
        (i for i, r in enumerate(rows)
         if len(r) > CH_C and isinstance(r[CH_C], str) and r[CH_C].strip() == "Channel"),
        None,
    )
    if hdr_idx is None:
        raise SystemExit("header row (col A == 'Channel') not found")

    hdr = rows[hdr_idx]
    blocks = _metric_blocks(rows, hdr_idx, ym)
    cols: dict[str, int] = blocks or {}
    c0 = gi = -1 if blocks else 0
    if not blocks:
        c0, gi = _block_col(rows, hdr_idx, ym)
    # колонки блока — подряд от c0, пока подпись узнаётся
    c = c0
    group_row = rows[gi] if gi >= 0 else ()
    while not blocks and c < len(hdr):
        # начался следующий блок ('October Fact' и т.п.) — дальше не наш
        if c > c0 and c < len(group_row) and group_row[c] not in (None, ""):
            break
        n = _norm(hdr[c])
        field = next((f for f, labels in COL_LABELS.items() if n in labels), None)
        # декабрь 2026: внутри «December targets» подписи показателей как в ноябре
        # ('N600+MP7', 'Z9', 'AiOT', 'TWS+Watch', 'PC/PAD', 'TC'), между ними недели W49…W53
        field = field or METRIC_BLOCKS.get(n) or AIOT_TAIL.get(n)
        if field is None:
            if re.fullmatch(r"w\d{1,2}", n) or n in BLOCK_SKIP:
                c += 1
                continue
            break
        cols.setdefault(field, c)
        c += 1
    v2 = all(f in cols for f in V2_FIELDS)
    need = ("so_target", *(V2_FIELDS if v2 else V1_FIELDS))
    missing = [f for f in need if f not in cols]
    if missing:
        raise SystemExit(
            f"в блоке (колонка {c0 + 1}) нет колонок: {', '.join(missing)}; "
            f"подписи={[_norm(v) for v in hdr[c0:c0 + 8]]}"
        )
    print(f"  схема: {'с ноября 2026 (блок на показатель)' if blocks else 'с октября 2026 (серии)' if v2 else 'до сентября 2026'}")
    store_c = next((i for i, v in enumerate(hdr) if _norm(v) == "2ndname"), 4)
    status_c = next((i for i, v in enumerate(hdr) if _norm(v) == "status"), None)
    print(f"  блок: групповая шапка строка {gi + 1 if gi >= 0 else '—'}, колонка {c0 + 1 if c0 >= 0 else '—'}; "
          f"шапка строка {hdr_idx + 1}; колонки {[(f, x + 1) for f, x in cols.items()]}; "
          f"магазин — колонка {store_c + 1}")

    out: list[dict] = []
    for r in rows[hdr_idx + 1:]:
        ch = r[CH_C] if len(r) > CH_C else None
        if not isinstance(ch, str):
            continue
        ch = CH_ALIAS.get(ch.strip().upper(), ch.strip())
        if ch not in CHANNELS:
            continue
        name = r[store_c] if len(r) > store_c else None
        if name is None or str(name).strip() == "":
            continue
        name = str(name).strip()
        vals = {f: (_num(r[x]) if len(r) > x else None) for f, x in cols.items()}
        if all(v is None for v in vals.values()):
            continue
        status = None
        if status_c is not None and len(r) > status_c and r[status_c] not in (None, ""):
            st = r[status_c]
            status = str(int(st)) if isinstance(st, float) and st.is_integer() else str(st).strip()
        out.append({
            "channel": ch,
            "store": name[:5].strip() if ch == "SU" else name,
            "status": status,
            "kpi_group": kpi_group(ch, status) if v2 else None,
            **{f: (round(v, 2) if v is not None else None) for f, v in vals.items()},
        })
    return out


def upsert(rows: list[dict], ym: str, source: str) -> None:
    with SessionLocal() as s:
        shops = {(n, c) for n, c in s.execute(
            select(DimShop.name, DimShop.channel)).all()}
        aliases = {
            (a, c): canon
            for a, c, canon in s.execute(
                select(ShopAlias.alias, ShopAlias.channel, ShopAlias.canonical)
            ).all()
        }

        def resolve(name: str, ch: str) -> str:
            # Связь из справочника важнее точного имени: Мечта переименовала
            # «д. 76» в «строение 76/1», а в dim_shops уже лежала пустая запись с
            # новым именем — таргет уходил туда, и у магазина было 0% (10.11.2026).
            canon = aliases.get((name, ch)) or aliases.get((name, None))
            if canon and (canon, ch) in shops:
                return canon
            return name

        matched: dict[tuple[str, str], dict] = {}
        unmatched: set[tuple[str, str]] = set()
        for r in rows:
            canon = resolve(r["store"], r["channel"])
            if (canon, r["channel"]) not in shops:
                unmatched.add((r["channel"], r["store"]))
                continue
            if canon != r["store"]:
                print(f"  alias: [{r['channel']}] {r['store']!r} → {canon!r}")
            key = (r["channel"], canon)
            if key in matched:  # дубль строки магазина в файле — суммируем
                print(f"  дубль строки: [{key[0]}] {key[1]} — суммирую")
                for f in COL_LABELS:
                    a, b = matched[key].get(f), r.get(f)
                    matched[key][f] = (
                        None if a is None and b is None else (a or 0) + (b or 0)
                    )
            else:
                matched[key] = {
                    "status": r["status"], "kpi_group": r["kpi_group"],
                    **{f: r.get(f) for f in COL_LABELS},
                }

        # Тип магазина, поставленный вручную на /app/promoter-targets, файл не затирает.
        manual = {(ch, n): g for ch, n, g in s.execute(
            select(ShopMonthTarget.channel, ShopMonthTarget.store_name, ShopMonthTarget.kpi_group)
            .where(ShopMonthTarget.year_month == ym, ShopMonthTarget.kpi_group_manual)).all()}
        for key, g in manual.items():
            if key in matched and matched[key]["kpi_group"] != g:
                print(f"  тип вручную: [{key[0]}] {key[1]} — {g} (в файле {matched[key]['kpi_group']})")
            if key in matched:
                matched[key].update(kpi_group=g, kpi_group_manual=True)
        s.execute(
            ShopMonthTarget.__table__.delete().where(ShopMonthTarget.year_month == ym)
        )
        for (ch, store), vals in matched.items():
            s.add(ShopMonthTarget(
                year_month=ym, channel=ch, store_name=store, source=source, **vals
            ))
        s.commit()

        def total(f: str) -> float:
            return sum(v.get(f) or 0 for v in matched.values())

        print(f"  загружено магазинов: {len(matched)}")
        loaded = [f for f in COL_LABELS if any(v.get(f) is not None for v in matched.values())]
        print("  итого " + "  ".join(f"{f}={total(f):g}" for f in loaded))
        groups: dict[str | None, int] = {}
        for v in matched.values():
            groups[v["kpi_group"]] = groups.get(v["kpi_group"], 0) + 1
        if any(g is not None for g in groups):
            print("  группы весов: " + ", ".join(
                f"{g or 'вне KPI (JMKT/HUB)'}={n}" for g, n in sorted(groups.items(), key=str)))
        if unmatched:
            print(f"  UNMATCHED (нет в dim_shops): {len(unmatched)}")
            for c, n in sorted(unmatched)[:40]:
                print(f"     - [{c}] {n}")


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print('Usage: python -m scripts.import_shop_month_targets <xlsx> <YYYY-MM> [sheet]')
        return 1
    path, ym = Path(argv[1]), argv[2]
    sheet = argv[3] if len(argv) >= 4 else SHEET
    if not re.fullmatch(r"\d{4}-\d{2}", ym):
        print(f"  bad month: {ym!r} (нужен YYYY-MM)")
        return 1
    if not path.exists():
        print(f"  file not found: {path}")
        return 1
    print("=== import_shop_month_targets ===")
    print(f"  xlsx: {path}\n  month: {ym}  sheet: {sheet}")
    rows = parse(path, ym, sheet)
    if not rows:
        print("  ERROR: no rows parsed")
        return 1
    upsert(rows, ym, source=path.name)
    print("done.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
