"""Разбор исходных недельных файлов партнёров (как они приходят в письме).

Раньше каждый файл прогонялся через ноутбук из `Channels/*.ipynb`, который
собирал RAW (NovaSO_MM_2025.csv и т.п.) за всю историю, и уже RAW грузился
сюда. Здесь та же логика, но для ОДНОГО недельного файла: на выходе — те же
RAW-таблицы (колонки «Название девайса», «Филиал», «Количество» /
«Конечный остаток», Year, Week, Channel), только за неделю(и) из файла.
Применение такого файла заменяет в фактах лишь эти недели канала.

Партнёр и вид файла определяются по содержимому (листы, шапка), а не по имени:
имена у партнёров плавают («Nova W43.xlsx» — и Мечта, и новый Билайн).
"""
from __future__ import annotations

import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime

import pandas as pd

# Что вернул разбор: RAW-таблицы по типам + откуда взяли неделю.
@dataclass
class PartnerParse:
    channel: str                       # MM | TD | SU | EV | BEE
    kind: str                          # человекочитаемо: «Мечта — продажи»
    frames: dict[str, pd.DataFrame]    # file_type (SO|Stock|IHS) → RAW
    warnings: list[str] = field(default_factory=list)
    week: int | None = None            # неделя/год из содержимого, если там есть
    year: int | None = None


class PartnerFileError(ValueError):
    pass


_WEEK_IN_NAME = re.compile(r"(?:^|[^A-Za-z])W\s*(\d{1,2})(?!\d)|(?<!\d)(\d{1,2})\s*W(?![A-Za-z])", re.I)
_PERIOD_RE = re.compile(r"(\d{2}\.\d{2}\.\d{4})\s*-\s*(\d{2}\.\d{2}\.\d{4})")
_SHOP_PREFIX = re.compile(r"^Магазин\s+")


def week_from_name(filename: str) -> int | None:
    m = _WEEK_IN_NAME.search(filename.rsplit(".", 1)[0])
    if not m:
        return None
    w = int(m.group(1) or m.group(2))
    return w if 1 <= w <= 53 else None


def guess_year(week: int, today: date | None = None) -> int:
    """Год для недели без даты в файле: неделя «из будущего» — прошлогодняя."""
    today = today or date.today()
    cur = today.isocalendar().week
    return today.year - 1 if week > cur + 1 else today.year


def _period(df: pd.DataFrame) -> tuple[date, date] | None:
    """«Период: 19.10.2026 - 25.10.2026» из шапки 1С-отчёта."""
    for v in df.head(12).values.ravel():
        m = _PERIOD_RE.search(str(v))
        if m:
            d1, d2 = (datetime.strptime(x, "%d.%m.%Y").date() for x in m.groups())
            return d1, d2
    return None


def _num(s: pd.Series) -> pd.Series:
    return pd.to_numeric(s, errors="coerce")


def _stamp(df: pd.DataFrame, year: int, week: int, channel: str) -> pd.DataFrame:
    df = df.copy()
    df["Year"] = int(year)
    df["Week"] = int(week)
    df["Channel"] = channel
    return df


def _find_col(columns, *keywords: str):
    for c in columns:
        low = str(c).lower()
        if all(k in low for k in keywords):
            return c
    return None


# ---------------------------------------------------------------------------
# Мечта (1С: TDSheet, шапка в две строки «Филиал / Количество»)
# ---------------------------------------------------------------------------

_MM_HEADERS = {
    "Номенклатура",
    "Номенклатура, НоменклатураБазоваяЕдиницаИзмерения",
    "Номенклатура, Базовая единица измерения",
}


def _mm_wide(raw: pd.DataFrame, measure: str, total_row: bool = False) -> pd.DataFrame:
    """Широкую 1С-таблицу (товары × филиалы) → длинную: девайс, филиал, значение.
    total_row — взять только последнюю строку (итог), как ноутбук MM_IHS."""
    pos = None
    for i in range(min(40, len(raw))):
        for j, cell in enumerate(raw.iloc[i]):
            if str(cell).strip() in _MM_HEADERS:
                pos = (i, j)
                break
        if pos:
            break
    if not pos:
        raise PartnerFileError("Мечта: не нашёл строку с «Номенклатура»")
    hr, hc = pos
    raw = raw.iloc[:, hc:]
    h1 = raw.iloc[hr].ffill()
    h2 = raw.iloc[hr + 1]
    cols = []
    for a, b in zip(h1, h2):
        a = str(a).strip() if pd.notna(a) else ""
        b = str(b).strip() if pd.notna(b) else ""
        cols.append("Номенклатура" if a in _MM_HEADERS else f"{a} | {b}")
    df = raw.iloc[hr + 2:].copy()
    df.columns = cols
    name = df["Номенклатура"].astype(str).str.strip()
    suffix = f" | {measure}"
    value_cols = [c for c in df.columns if c.endswith(suffix) and c != suffix
                  and c[: -len(suffix)] != "Итог"]
    if total_row:
        df = df[~name.str.endswith(",")].iloc[[-1]]
    else:
        # Итог файла — для сверки: строка «Итог», нет её — строка бренда «NOVA».
        ref = df[name.eq("Итог")]
        if ref.empty:
            ref = df[name.str.lower().eq("nova")]
        # Товары Мечты всегда с «NOVA» в названии; строки без него — подитоги
        # категорий («Смарт-часы», «X series», «Стилусы», …). 16.11.2026: такие
        # подитоги утекали в факты (W46 1039 вместо 999 по файлу).
        low = name.str.lower()
        # 07.12.2026 (W49): появилась группа «КОМПЛЕКТ NOVA» над бандлом «Z9e Pro + наушники» —
        # с «nova» в названии, но это подитог. У товара всегда больше одного слова кроме «NOVA».
        words = low.str.replace("nova", " ", regex=False).str.split().str.len()
        leaf = (low.str.contains("nova", regex=False) & (words >= 2)
                & ~name.str.endswith(","))
        df = df[leaf]
        if not ref.empty and value_cols:
            got = float(_num(df[value_cols].stack()).fillna(0).sum())
            want = float(_num(ref[value_cols].iloc[[0]].stack()).fillna(0).sum())
            if abs(got - want) > 0.5:
                raise PartnerFileError(
                    f"Мечта: сумма по товарам ({got:.0f}) не сходится с итогом файла ({want:.0f}) — "
                    "похоже, поменялась структура отчёта. Загрузка остановлена, данные не тронуты.")
    long = df[["Номенклатура", *value_cols]].melt(
        id_vars="Номенклатура", var_name="Филиал", value_name="v")
    long["Филиал"] = long["Филиал"].str[: -len(suffix)]
    return long.rename(columns={"Номенклатура": "Название девайса"})


def _mm(xls: pd.ExcelFile, filename: str) -> PartnerParse:
    raw = pd.read_excel(xls, sheet_name="TDSheet", header=None)
    per = _period(raw)
    is_stock = (raw.head(15).astype(str) == "Конечный остаток").any().any()
    is_tc = bool(re.search(r"\bTC\b", filename, re.I))
    week, year = (per[0].isocalendar().week, per[0].isocalendar().year) if per else (None, None)
    if is_stock:
        long = _mm_wide(raw, "Конечный остаток").rename(columns={"v": "Конечный остаток"})
        return PartnerParse("MM", "Мечта — остатки", {"Stock": long}, week=week, year=year)
    if is_tc:
        # IHS: доля Nova по филиалам = итоговая (последняя) строка отчёта
        ihs = _mm_wide(raw, "Количество", total_row=True).drop(columns=["Название девайса"])
        ihs = ihs.rename(columns={"v": "Количество"})
        ihs["Количество"] = _num(ihs["Количество"]).fillna(0)
        return PartnerParse("MM", "Мечта — IHS (TC)", {"IHS": ihs}, week=week, year=year)
    long = _mm_wide(raw, "Количество")
    long = long.rename(columns={"v": "Количество"})
    long["Количество"] = _num(long["Количество"]).fillna(0)
    return PartnerParse("MM", "Мечта — продажи", {"SO": long}, week=week, year=year)


# ---------------------------------------------------------------------------
# Технодом
# ---------------------------------------------------------------------------

def _td_stockq(xls: pd.ExcelFile) -> PartnerParse:
    """StockQ: и продажи, и остатки — из одного листа (как в TD_Sales/TD_Stock)."""
    df = pd.read_excel(xls, sheet_name="Tabelle1", skiprows=1)
    dev = _find_col(df.columns, "товар") or _find_col(df.columns, "модель")
    shop = _find_col(df.columns, "магазин") or _find_col(df.columns, "филиал")
    so = _find_col(df.columns, "кол-во") or _find_col(df.columns, "количество")
    st = _find_col(df.columns, "остаток, шт")
    wk = _find_col(df.columns, "неделя")
    if not all([dev, shop, so, st]):
        raise PartnerFileError(f"Технодом StockQ: не нашёл колонки, есть: {list(df.columns)}")
    df = df.dropna(subset=[dev])
    shops = df[shop].astype(str).str.replace(_SHOP_PREFIX, "", regex=True)
    sales = pd.DataFrame({"Название девайса": df[dev], "Филиал": shops, "Количество": df[so]})
    stock = pd.DataFrame({"Название девайса": df[dev], "Филиал": shops, "Конечный остаток": df[st]})
    week = None
    if wk:
        w = _num(df[wk]).dropna()
        if not w.empty:
            week = int(w.mode().iloc[0])
    return PartnerParse("TD", "Технодом — продажи и остатки (StockQ)",
                        {"SO": sales, "Stock": stock}, week=week)


def _td_ihs(xls: pd.ExcelFile) -> PartnerParse:
    """Доля продаж: Магазин × колонки «43-2026» — все недели года сразу."""
    df = pd.read_excel(xls, sheet_name=0, skiprows=1)
    df = df.loc[:, [c for c in df.columns if not str(c).startswith("Unnamed")]]
    long = df.melt(id_vars=["Магазин"], var_name="wy", value_name="Количество")
    wy = long["wy"].astype(str).str.extract(r"^(\d{1,2})-(\d{4})$|^(\d{4})/(\d{1,2})$")
    long["Week"] = _num(wy[0].fillna(wy[3]))
    long["Year"] = _num(wy[1].fillna(wy[2]))
    long = long.dropna(subset=["Week", "Year"])
    out = pd.DataFrame({
        "Филиал": long["Магазин"].astype(str).str.replace(_SHOP_PREFIX, "", regex=True),
        "Количество": _num(long["Количество"]).fillna(0),
        "Year": long["Year"].astype(int),
        "Week": long["Week"].astype(int),
        "Channel": "TD",
    })
    return PartnerParse("TD", "Технодом — IHS (доля продаж, все недели года)", {"IHS": out})


# ---------------------------------------------------------------------------
# Сулпак
# ---------------------------------------------------------------------------

def _su(xls: pd.ExcelFile) -> PartnerParse:
    title = str(pd.read_excel(xls, sheet_name=0, header=None, nrows=1).iat[0, 0])
    m = re.search(r"(\d{1,2})\s*Недел", title)
    df = pd.read_excel(xls, sheet_name=0, skiprows=1)
    name = _find_col(df.columns, "наименование товара")
    branch = _find_col(df.columns, "подразделение") or _find_col(df.columns, "филиал")
    so = _find_col(df.columns, "кол-во факт")
    st = _find_col(df.columns, "остаток")
    if not all([name, branch, so, st]):
        raise PartnerFileError(f"Сулпак: не нашёл колонки, есть: {list(df.columns)}")
    # «Подразделение» — объединённые ячейки: в ноутбуке их протягивали вниз
    df[branch] = df[branch].ffill()
    df = df[df[name].notna()]
    # «22091 Алматы, …» → «22091» (код филиала)
    shops = df[branch].astype(str).str.extract(r"^(22\w+)", expand=False).fillna(df[branch].astype(str))
    sales = pd.DataFrame({"Название девайса": df[name], "Филиал": shops, "Количество": df[so]})
    stock = pd.DataFrame({"Название девайса": df[name], "Филиал": shops, "Конечный остаток": df[st]})
    return PartnerParse("SU", "Сулпак — продажи и остатки", {"SO": sales, "Stock": stock},
                        week=int(m.group(1)) if m else None)


# ---------------------------------------------------------------------------
# Evrika (EV), .xls
# ---------------------------------------------------------------------------

def _ev(xls: pd.ExcelFile) -> PartnerParse:
    df = pd.read_excel(xls, sheet_name="TDSheet", dtype=str)
    model = _find_col(df.columns, "модель")
    store = _find_col(df.columns, "магазин")
    sales = _find_col(df.columns, "продаж")
    stock = _find_col(df.columns, "остатки")
    wk = _find_col(df.columns, "недел")
    if not all([model, store, sales, stock, wk]):
        raise PartnerFileError(f"Evrika: не нашёл колонки, есть: {list(df.columns)}")
    weeks = _num(df[wk].astype(str).str.extract(r"(\d+)", expand=False))
    weeks = weeks.where(weeks != 53, 1)  # как в ноутбуке: 53-я неделя → 1-я
    so = pd.DataFrame({"Название девайса": df[model], "Филиал": df[store],
                       "Количество": _num(df[sales]).fillna(0), "Week": weeks})
    st = pd.DataFrame({"Название девайса": df[model], "Филиал": df[store],
                       "Конечный остаток": _num(df[stock]).fillna(0), "Week": weeks})
    return PartnerParse("EV", "Evrika — продажи и остатки", {"SO": so, "Stock": st})


# ---------------------------------------------------------------------------
# Билайн — три формата
# ---------------------------------------------------------------------------

_BEE_META = {"Артикул", "Номенклатура", "Ед. изм.", "Ед.изм.", "Итог",
             "Количество", "Общий итог", "nan", ""}


def _bee_old(xls: pd.ExcelFile, sales_sheet: str, stock_sheet: str | None) -> PartnerParse:
    """Сводные «Продажи» и «Остатки DD.MM» (до W40)."""
    df = pd.read_excel(xls, sheet_name=sales_sheet)
    df = df.rename(columns={df.columns[0]: "Название девайса"})
    df = df.drop(columns=["Общий итог"], errors="ignore")[:-2]  # «Общий итог» + «Доля продаж»
    frames = {"SO": df.melt(id_vars="Название девайса", var_name="Филиал", value_name="Количество")}
    if stock_sheet:
        raw = pd.read_excel(xls, sheet_name=stock_sheet, header=None)
        hr = next((i for i in range(min(15, len(raw)))
                   if {"Артикул", "Номенклатура"} <= {str(x).strip() for x in raw.iloc[i]}), None)
        if hr is not None:
            header = [str(x).strip() for x in raw.iloc[hr]]
            dcol = header.index("Номенклатура")
            branches = {j: lab for j, lab in enumerate(header)
                        if j != dcol and lab not in _BEE_META and not lab.startswith("Итог")
                        and not lab.replace(".", "").replace(" ", "").isdigit()}
            recs = []
            for i in range(hr + 1, len(raw)):
                dev = str(raw.iat[i, dcol]).strip()
                if dev in _BEE_META or not dev:
                    continue
                for j, br in branches.items():
                    recs.append({"Название девайса": dev, "Филиал": br,
                                 "Конечный остаток": pd.to_numeric(raw.iat[i, j], errors="coerce")})
            frames["Stock"] = pd.DataFrame(recs)
        else:
            st = pd.read_excel(xls, sheet_name=stock_sheet, skiprows=5)
            st = st.rename(columns={st.columns[0]: "Название девайса"})
            st = st.drop(columns=["Общий итог"], errors="ignore")[:-1]
            frames["Stock"] = st.melt(id_vars="Название девайса", var_name="Филиал",
                                      value_name="Конечный остаток")
    return PartnerParse("BEE", "Билайн — продажи и остатки (сводный)", frames)


def _bee_tables(xls: pd.ExcelFile) -> PartnerParse:
    """Листы SO / Stock построчно (формат «Nova Rep NNW»)."""
    so_sheet = next((s for s in xls.sheet_names if s.upper() in ("SO", "SALES")), xls.sheet_names[0])
    df = pd.read_excel(xls, sheet_name=so_sheet)
    dev = _find_col(df.columns, "наименование", "товар") or _find_col(df.columns, "наименование", "продукт")
    br = _find_col(df.columns, "наименование", "склад") or _find_col(df.columns, "опио")
    qty = _find_col(df.columns, "кол") or _find_col(df.columns, "sum of")
    if not all([dev, br, qty]):
        raise PartnerFileError(f"Билайн SO: не нашёл колонки, есть: {list(df.columns)}")
    so = df.groupby([dev, br], dropna=False)[qty].sum().reset_index()
    so.columns = ["Название девайса", "Филиал", "Количество"]
    frames = {"SO": so}
    st_sheet = next((s for s in xls.sheet_names if s.upper() == "STOCK"), None)
    if st_sheet:
        df = pd.read_excel(xls, sheet_name=st_sheet)
        br = _find_col(df.columns, "склад", "наименование") or _find_col(df.columns, "склад")
        dev = _find_col(df.columns, "номенклатура", "наименование") or _find_col(df.columns, "наименование")
        qty = next((c for c in df.columns if str(c).lower() == "количество"), None)
        if all([dev, br, qty]):
            df[qty] = _num(df[qty]).fillna(1)
            st = df.groupby([dev, br], dropna=False)[qty].sum().reset_index()
            st.columns = ["Название девайса", "Филиал", "Конечный остаток"]
            frames["Stock"] = st
    return PartnerParse("BEE", "Билайн — продажи и остатки (таблицы)", frames)


def _bee_transactions(df: pd.DataFrame) -> PartnerParse:
    """Список продаж построчно (Дата | Номенклатура | Склад | …) — с W41.
    Остатков в таком файле нет. Строка = одна проданная штука."""
    df = df[df["Номенклатура"].notna() & df["Склад"].notna()]
    so = df.groupby(["Номенклатура", "Склад"]).size().reset_index(name="Количество")
    so.columns = ["Название девайса", "Филиал", "Количество"]
    return PartnerParse("BEE", "Билайн — список продаж (остатков в файле нет)", {"SO": so},
                        ["В файле только продажи, остатки Билайна за эту неделю не обновятся"])


# ---------------------------------------------------------------------------
# Определение партнёра и сборка
# ---------------------------------------------------------------------------

def _detect_and_parse(xls: pd.ExcelFile, filename: str) -> PartnerParse:
    sheets = xls.sheet_names
    if "Tabelle1" in sheets:
        return _td_stockq(xls)
    if any("доля" in s.lower() for s in sheets):
        return _td_ihs(xls)
    if "TDSheet" in sheets:
        head = pd.read_excel(xls, sheet_name="TDSheet", header=None, nrows=3).astype(str)
        if (head == "Модель").any().any() and (head == "Остатки").any().any():
            return _ev(xls)
        return _mm(xls, filename)
    sales = next((s for s in sheets if re.search(r"\bПродажи\b", s)), None)
    if sales:
        return _bee_old(xls, sales, next((s for s in sheets if re.search(r"\bОстатки\b", s)), None))
    if any(s.upper() in ("SO", "SALES") for s in sheets):
        return _bee_tables(xls)
    first = pd.read_excel(xls, sheet_name=0, header=None, nrows=3)
    if "Еженедельный отчёт" in str(first.iat[0, 0]) and "NOVA" in str(first.iat[0, 0]).upper():
        return _su(xls)
    df = pd.read_excel(xls, sheet_name=0)
    if {"Дата", "Номенклатура", "Склад"} <= set(map(str, df.columns)):
        return _bee_transactions(df)
    raise PartnerFileError("Не узнал формат файла ни одного партнёра")


def parse_partner_file(content: bytes, filename: str, today: date | None = None) -> PartnerParse:
    """Главная функция: исходный файл партнёра → RAW-таблицы с Year/Week."""
    try:
        xls = pd.ExcelFile(io.BytesIO(content))
    except Exception as e:  # noqa: BLE001
        raise PartnerFileError(f"Не открывается как Excel: {e}") from e
    res = _detect_and_parse(xls, filename)
    raw_channel = res.channel  # в RAW ноутбуки писали «Beeline», парсер понимает и «BEE»

    # Неделя: из имени файла (её ставите вы и она надёжнее), иначе из содержимого.
    c_week, c_year = res.week, res.year
    n_week = week_from_name(filename)
    if n_week and c_week and n_week != c_week:
        res.warnings.append(f"В имени файла W{n_week}, а внутри файла неделя {c_week} — взял W{n_week} из имени")
    week = n_week or c_week

    out: dict[str, pd.DataFrame] = {}
    for ft, df in res.frames.items():
        if "Week" in df.columns and "Year" in df.columns:      # TD IHS — недели внутри
            out[ft] = df
            continue
        if "Week" in df.columns:                               # EV — неделя в строках
            df = df.dropna(subset=["Week"]).copy()
            df["Week"] = df["Week"].astype(int)
            df["Year"] = df["Week"].map(lambda w: guess_year(int(w), today))
            df["Channel"] = raw_channel
            out[ft] = df
            continue
        if not week:
            raise PartnerFileError("Не понял, за какую неделю файл: добавьте в имя номер недели, например «_W43»")
        year = c_year if (c_year and c_week == week) else guess_year(week, today)
        out[ft] = _stamp(df, year, week, raw_channel)
    res.frames = out
    res.week = week
    return res
