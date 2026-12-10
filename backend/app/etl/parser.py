"""Парсинг и валидация загруженных CSV (sales-out / stock / IHS).

Используется UI-эндпоинтом /api/admin/etl/uploads и потенциально
seed_facts.py. Содержит константы каналов, garbage-фильтры и
функцию `parse_and_validate` которая возвращает structured отчёт.
"""
from __future__ import annotations

import io
import re
from typing import TypedDict

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import DimDevice, ShopAlias

# ---------------------------------------------------------------------------
# Константы (зеркалят scripts/seed_dims.py + seed_facts.py)
# ---------------------------------------------------------------------------

CANONICAL_CHANNELS: set[str] = {"MM", "TD", "SU", "EV", "BEE", "KC", "ALS"}

# Сырое имя канала в CSV → каноническое. Также используется для filename detection.
CHANNEL_MAP: dict[str, str] = {
    "MM": "MM",
    "TD": "TD",
    "SU": "SU",
    "EV": "EV",
    "EVR": "EV",
    "BEE": "BEE",
    "Beeline": "BEE",
    "KC": "KC",
    "ALS": "ALS",
    "Alser": "ALS",
    "AlS": "ALS",
}

FILE_TYPES = ("SO", "Stock", "IHS")

# Категорийные строки MM (rollup из иерархии Excel).
GARBAGE_DEVICE_PATTERNS: set[str] = {
    "_каталог номенклатуры",
    "nova",
    "ноутбуки",
    "смартфоны",
    "планшеты",
    "планшеты и электронные книги",
    "планшеты, ноутбуки, компьютеры",
    "телефоны и гаджеты",
    "аксессуары к мобильным телефонам",
    "гарнитуры",
    "беспроводные гарнитуры bluetooth",
    "беспроводные гарнитуры  bluetooth",
    "чехлы",
    "подарки",
    "техника для дома",
    "гаджеты",
    "prime",
    "телевизоры, аудио, видео",
    "портативные колонки",
    "аудио",
    "фитнес браслеты",
    "смарт часы",
    # Подитоги категорий в файлах Мечты, утекавшие в факты (16.11.2026: W46 +40 шт. к итогу 999).
    "смарт-часы",
    "аксессуары для планшетов",
    "стилусы",
    "x series",
    "n series",
    "lte",
    # Итоговые строки, если партнёр добавит их в таблицу (16.11.2026, на всякий случай).
    "итог",
    "итого",
    "всего",
    "total",
    "grand total",
}

# Имя файла: NovaSO_MM_2025.csv, NovaStock_BEE_2026.csv, NovaIHS_TD_2025.csv
FILENAME_RE = re.compile(
    r"^Nova(?P<type>SO|Stock|IHS)_(?P<ch>[A-Za-z]+)(?:[_-].*)?\.csv$",
    re.IGNORECASE,
)

# SU shop_name = 4-8-символьный префикс-код.
SU_CODE_RE = re.compile(r"^([A-Z0-9]{4,8})\b")

_SHT_SUFFIX_RE = re.compile(r",?\s*Шт\.?\s*$", flags=re.IGNORECASE)
_NUMERIC_NAME_RE = re.compile(r"^[\d.\s]+$")


def normalize_su_name(channel: str, name: str) -> str:
    if channel == "SU":
        m = SU_CODE_RE.match(str(name).strip())
        if m:
            return m.group(1)
    return name


def _normalize_device_name(name: str) -> str:
    if not name:
        return ""
    return _SHT_SUFFIX_RE.sub("", str(name).strip()).strip().lower().rstrip(",")


def strip_sht_suffix(name: str) -> str:
    """Убирает ', Шт'/' Шт.' хвост — для записи в БД (case preserved)."""
    if not name:
        return name
    return _SHT_SUFFIX_RE.sub("", str(name).strip()).strip()


def is_garbage_shop(name: str) -> bool:
    n = str(name).strip()
    if not n:
        return True
    if n.startswith("Unnamed:"):
        return True
    if n.lower() in {"grand total", "итого", "total"}:
        return True
    if len(n) <= 4 and _NUMERIC_NAME_RE.fullmatch(n):
        return True
    return False


# ---------------------------------------------------------------------------
# Filename detection
# ---------------------------------------------------------------------------


def detect_from_filename(filename: str) -> tuple[str, str] | None:
    """`NovaSO_MM_2025.csv` → ('MM', 'SO'). None если не парсится."""
    m = FILENAME_RE.match(filename.strip())
    if not m:
        return None
    raw_type = m.group("type")
    raw_ch = m.group("ch")
    # Нормализация типа в канонический регистр
    type_norm = {"so": "SO", "stock": "Stock", "ihs": "IHS"}.get(raw_type.lower())
    if not type_norm:
        return None
    # Канал: пробуем как есть, потом case-insensitive
    canon = CHANNEL_MAP.get(raw_ch)
    if canon is None:
        # case-insensitive lookup
        for k, v in CHANNEL_MAP.items():
            if k.lower() == raw_ch.lower():
                canon = v
                break
    if canon is None:
        return None
    return canon, type_norm


# ---------------------------------------------------------------------------
# DB helpers
# ---------------------------------------------------------------------------


def load_valid_devices(db: Session) -> set[str]:
    rows = db.execute(select(DimDevice.model)).scalars().all()
    return {strip_sht_suffix(r).lower() for r in rows if r}


def load_shop_aliases(db: Session) -> dict[tuple[str | None, str], str]:
    mapping: dict[tuple[str | None, str], str] = {}
    rows = db.execute(select(ShopAlias)).scalars().all()
    for r in rows:
        mapping[(r.channel, r.alias)] = r.canonical
    return mapping


# ---------------------------------------------------------------------------
# Validation report
# ---------------------------------------------------------------------------


class WeekStat(TypedDict):
    week_key: int
    rows: int


class MissingItem(TypedDict):
    name: str
    rows: int


class ValidationReport(TypedDict, total=False):
    ok: bool
    error: str | None
    file_type: str
    expected_channel: str
    rows_total: int
    rows_kept: int
    rows_garbage: int
    rows_aliased: int
    week_min: int | None
    week_max: int | None
    weeks: list[WeekStat]
    channel_distinct_values: list[str]
    channel_mismatch: bool
    missing_devices_count: int
    missing_devices_sample: list[MissingItem]
    missing_shops_count: int
    missing_shops_sample: list[MissingItem]
    warnings: list[str]


# ---------------------------------------------------------------------------
# Парсер и нормализатор
# ---------------------------------------------------------------------------


def _required_columns(file_type: str) -> list[str]:
    if file_type == "IHS":
        return ["Филиал", "Количество", "Year", "Week", "Channel"]
    # SO/Stock
    qty = "Количество" if file_type == "SO" else "Конечный остаток"
    return ["Название девайса", "Филиал", qty, "Year", "Week", "Channel"]


def normalize_df(
    raw_bytes: bytes,
    expected_channel: str,
    file_type: str,
    db: Session,
    *,
    valid_shops: set[tuple[str, str]] | None = None,
) -> tuple["pd.DataFrame | None", ValidationReport]:
    """Главная функция нормализации. Возвращает (cleaned_df, report).
    Если cleaned_df=None — валидация провалена, см. report['error'].

    Используется и для preview (parse_and_validate), и для apply (loader.py).
    """
    report: ValidationReport = {
        "ok": False,
        "error": None,
        "file_type": file_type,
        "expected_channel": expected_channel,
        "rows_total": 0,
        "rows_kept": 0,
        "rows_garbage": 0,
        "rows_aliased": 0,
        "week_min": None,
        "week_max": None,
        "weeks": [],
        "channel_distinct_values": [],
        "channel_mismatch": False,
        "missing_devices_count": 0,
        "missing_devices_sample": [],
        "missing_shops_count": 0,
        "missing_shops_sample": [],
        "warnings": [],
    }

    if file_type not in FILE_TYPES:
        report["error"] = f"Неизвестный file_type: {file_type}"
        return None, report
    if expected_channel not in CANONICAL_CHANNELS:
        report["error"] = f"Неизвестный канал: {expected_channel}"
        return None, report

    # pyarrow engine ~3-5× быстрее на больших CSV; если pyarrow не доступен
    # либо файл с экзотикой (BOM/кавычки) — fallback на дефолтный движок.
    try:
        df = pd.read_csv(io.BytesIO(raw_bytes), engine="pyarrow")
    except Exception:  # noqa: BLE001
        try:
            df = pd.read_csv(io.BytesIO(raw_bytes), low_memory=False)
        except Exception as e:  # noqa: BLE001
            report["error"] = f"Не удалось прочитать CSV: {e}"
            return None, report

    report["rows_total"] = int(len(df))

    required = _required_columns(file_type)
    missing_cols = [c for c in required if c not in df.columns]
    if missing_cols:
        report["error"] = (
            f"В файле отсутствуют обязательные колонки: {', '.join(missing_cols)}"
        )
        return None, report

    # Канал
    df["Channel"] = df["Channel"].astype(str).str.strip()
    distinct_ch = sorted({c for c in df["Channel"].unique() if c and c != "nan"})
    report["channel_distinct_values"] = distinct_ch

    # Маппим в каноник; не каноничные строки выбрасываем (это часто DNS / FM / etc)
    df["channel"] = df["Channel"].map(CHANNEL_MAP)

    # Хотя бы 1 строка должна быть expected_channel
    if not (df["channel"] == expected_channel).any():
        report["channel_mismatch"] = True
        report["error"] = (
            f"В файле нет ни одной строки с каналом {expected_channel}. "
            f"Найдены каналы: {', '.join(distinct_ch) or '—'}"
        )
        return None, report

    # Фильтр на expected_channel (если файл вдруг содержит и другие — игнорим их)
    other_count = int((df["channel"].isin(CANONICAL_CHANNELS) & (df["channel"] != expected_channel)).sum())
    if other_count > 0:
        report["warnings"].append(
            f"В файле есть {other_count} строк других каналов — они проигнорированы"
        )
    df = df[df["channel"] == expected_channel].copy()

    # Применяем алиасы (shop_name) — векторизованный map вместо цикла по
    # алиасам с full-scan masking на каждой итерации.
    aliases = load_shop_aliases(db)
    aliases_applied = 0
    if aliases:
        alias_map: dict[str, str] = {}
        for (ch, alias), canonical in aliases.items():
            if ch is not None and ch != expected_channel:
                continue
            alias_map[alias] = canonical
        if alias_map:
            shop_stripped = df["Филиал"].astype(str).str.strip()
            mapped = shop_stripped.map(alias_map)
            aliases_applied = int(mapped.notna().sum())
            if aliases_applied:
                df["Филиал"] = mapped.fillna(shop_stripped)
            else:
                df["Филиал"] = shop_stripped
    report["rows_aliased"] = aliases_applied

    # Базовая чистка
    df["Филиал"] = df["Филиал"].astype(str).str.strip()
    must_have = ["Филиал", "Year", "Week"]
    if file_type != "IHS":
        must_have.append("Название девайса")
    df = df.dropna(subset=must_have)

    # garbage_shop — векторизованно (раньше .map(is_garbage_shop) делал
    # Python-вызов на каждую строку, 2-3M раз для 150MB).
    bad_shop = {"", "nan", "None", "Unnamed: 1"}
    pre_count = len(df)
    df = df[~df["Филиал"].isin(bad_shop)]
    shop_col = df["Филиал"].astype(str)
    shop_lower = shop_col.str.lower()
    shop_len = shop_col.str.len()
    shop_garbage_mask = (
        (shop_col == "")
        | shop_col.str.startswith("Unnamed:")
        | shop_lower.isin({"grand total", "итого", "total"})
        | ((shop_len <= 4) & shop_col.str.fullmatch(r"[\d.\s]+"))
    )
    shop_garbage_mask = shop_garbage_mask.fillna(False)
    garbage_shop_rows = int(shop_garbage_mask.sum())
    df = df[~shop_garbage_mask]

    # SU: код-префикс — векторизованно и только для канала SU
    # (раньше row-wise apply шёл всегда, даже для MM/TD/etc — пустая работа).
    if expected_channel == "SU":
        extracted = df["Филиал"].astype(str).str.extract(SU_CODE_RE, expand=False)
        df["Филиал"] = extracted.fillna(df["Филиал"])

    # garbage_device (только для SO/Stock) — векторизованно.
    # Раньше .map(_normalize_device_name) гонял Python-функцию по 2-3M строк.
    garbage_device_rows = 0
    if file_type != "IHS":
        df["Название девайса"] = df["Название девайса"].astype(str).str.strip()
        df = df[~df["Название девайса"].isin({"", "nan", "None"})]
        # Cрезаем ', Шт' хвост и нормализуем в lower одним проходом
        stripped = (
            df["Название девайса"]
            .str.replace(_SHT_SUFFIX_RE, "", regex=True)
            .str.strip()
        )
        normalized = stripped.str.lower().str.rstrip(",")
        is_garbage = normalized.isin(GARBAGE_DEVICE_PATTERNS)
        garbage_device_rows = int(is_garbage.sum())
        df = df[~is_garbage]
        # Записываем уже-нормализованную колонку (case preserved, без ', Шт')
        df["Название девайса"] = stripped[~is_garbage]

    report["rows_garbage"] = garbage_shop_rows + garbage_device_rows + (pre_count - len(df) - garbage_shop_rows - garbage_device_rows)
    report["rows_kept"] = int(len(df))

    if df.empty:
        report["error"] = "После очистки не осталось ни одной строки"
        return None, report

    # week_key
    try:
        df["week_key"] = df["Year"].astype(int) * 100 + df["Week"].astype(int)
    except (ValueError, TypeError) as e:
        report["error"] = f"Не удалось распарсить Year/Week как числа: {e}"
        return None, report

    wk_counts = (
        df.groupby("week_key", dropna=False)
        .size()
        .reset_index(name="rows")
        .sort_values("week_key")
    )
    report["week_min"] = int(wk_counts["week_key"].min())
    report["week_max"] = int(wk_counts["week_key"].max())
    report["weeks"] = [
        {"week_key": int(row["week_key"]), "rows": int(row["rows"])}
        for _, row in wk_counts.iterrows()
    ]

    # Missing devices (только для SO/Stock)
    if file_type != "IHS":
        valid_devices = load_valid_devices(db)
        dev_lower = df["Название девайса"].astype(str).str.lower()
        missing_mask = ~dev_lower.isin(valid_devices)
        missing_df = df[missing_mask]
        report["missing_devices_count"] = int(missing_mask.sum())
        if not missing_df.empty:
            sample = (
                missing_df.groupby("Название девайса")
                .size()
                .reset_index(name="rows")
                .sort_values("rows", ascending=False)
                .head(20)
            )
            report["missing_devices_sample"] = [
                {"name": str(row["Название девайса"]), "rows": int(row["rows"])}
                for _, row in sample.iterrows()
            ]

    # Missing shops
    if valid_shops is None:
        from app.db.models import DimShop
        rows = db.execute(
            select(DimShop.name, DimShop.channel).where(
                DimShop.region.isnot(None),
                DimShop.region != "Unknown",
            )
        ).all()
        valid_shops = {(r[0], r[1]) for r in rows}

    shop_keys = df["Филиал"].astype(str).str.strip()
    # Vector-friendly: построим set имён только для нужного канала и используем isin
    valid_names_for_ch = {n for (n, c) in valid_shops if c == expected_channel}
    missing_shop_mask = ~shop_keys.isin(valid_names_for_ch)
    missing_shop_df = df[missing_shop_mask]
    report["missing_shops_count"] = int(missing_shop_mask.sum())
    if not missing_shop_df.empty:
        sample = (
            missing_shop_df.groupby("Филиал")
            .size()
            .reset_index(name="rows")
            .sort_values("rows", ascending=False)
            .head(20)
        )
        report["missing_shops_sample"] = [
            {"name": str(row["Филиал"]), "rows": int(row["rows"])}
            for _, row in sample.iterrows()
        ]

    # Финализация df для COPY: переименовываем колонки в snake_case БД
    qty_col_src = (
        "Количество" if file_type in ("SO", "IHS") else "Конечный остаток"
    )
    rename = {"Филиал": "shop_name", qty_col_src: "qty"}
    if file_type != "IHS":
        rename["Название девайса"] = "device_name"
    df = df.rename(columns=rename)

    # Числа: qty/share_pct могут быть NaN — оставляем как есть (БД примет null).
    df["qty"] = pd.to_numeric(df["qty"], errors="coerce")

    # Дедуп: для IHS критично (на одну неделю/магазин — одно значение).
    if file_type == "IHS":
        df = df.drop_duplicates(
            subset=["shop_name", "channel", "week_key"], keep="last"
        )

    report["ok"] = True
    report["rows_kept"] = int(len(df))  # после дедупа может уменьшиться
    return df, report


def parse_and_validate(
    raw_bytes: bytes,
    expected_channel: str,
    file_type: str,
    db: Session,
    *,
    valid_shops: set[tuple[str, str]] | None = None,
) -> ValidationReport:
    """Тонкая обёртка: вернуть только отчёт (без df). Для preview."""
    _df, report = normalize_df(
        raw_bytes,
        expected_channel,
        file_type,
        db,
        valid_shops=valid_shops,
    )
    return report
