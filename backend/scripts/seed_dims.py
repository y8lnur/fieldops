"""
Seed dimension tables из каталога mappings (env MAPPINGS_DIR): на Windows —
./data/mappings, в контейнере — /data/mappings.

Идемпотентно: всё грузится UPSERT-ом по ключу. TRUNCATE тут нет — фактовые
таблицы висят на FK с CASCADE, и TRUNCATE снёс бы все факты.

Usage:
    cd backend
    .\\.venv\\Scripts\\python.exe -m scripts.seed_dims
"""
from __future__ import annotations

import re
import sys
from datetime import date
from pathlib import Path

import pandas as pd
from sqlalchemy import text

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# SU shop_name = 5-символьный код (например '22I08'). В shop_map встречаются
# полные имена ('22I08 Arena_S Уральск, ...') — берём только префикс-код.
SU_CODE_RE = re.compile(r"^([A-Z0-9]{4,8})\b")

# Хвостовой ", Шт" суффикс в device_map / фактах MM. Иногда есть, иногда нет —
# нормализуем (срезаем) везде чтобы JOIN device_map ↔ facts работал.
_SHT_SUFFIX_RE = re.compile(r",?\s*Шт\.?\s*$", flags=re.IGNORECASE)


def normalize_su_name(channel: str, name: str) -> str:
    """Для SU оставляем только префикс-код. Для других каналов — без изменений."""
    if channel == "SU":
        m = SU_CODE_RE.match(name.strip())
        if m:
            return m.group(1)
    return name


def normalize_device_name(name: str) -> str:
    """Срезает ', Шт' / ' Шт' / ', Шт.' хвост у имени девайса."""
    if not name:
        return name
    return _SHT_SUFFIX_RE.sub("", str(name).strip()).strip()

from app.core.config import settings  # noqa: E402
from app.db.models import DimDate, DimDevice, DimShop, ShopStaffHistory  # noqa: E402
from app.db.session import SessionLocal  # noqa: E402

# Каталог mappings берём из настроек (env MAPPINGS_DIR): на Windows это
# ./data/mappings, в контейнере — /data/mappings.
# Жёстко зашитый windows-путь ронял кнопку «Reseed» на проде.
MAPPINGS_DIR = Path(settings.mappings_dir)
HISTORY_START = date(2024, 12, 30)  # самая ранняя неделя в date.xlsx

# Канонические коды каналов
CANONICAL_CHANNELS = {"MM", "TD", "SU", "EV", "BEE", "KC", "ALS"}

# Маппер: исходник → каноник
CHANNEL_MAP = {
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
    # DNS, FM, Vokk, For a, for a — пропускаем
}

REGION_MAP = {
    "East/center": "East/Center",
}

# Значения в RM/CM, которые НЕ являются именами людей
NON_PERSON_VALUES = {"", "No", "Online", "no", "online", "nan", "None"}


def _str(val) -> str | None:
    if pd.isna(val):
        return None
    s = str(val).strip()
    return s or None


def seed_dim_dates(session) -> None:
    df = pd.read_excel(MAPPINGS_DIR / "date.xlsx")
    rows = [
        {
            "week_key": int(r["WeekKey"]),
            "year": int(r["Year"]),
            "week_number": int(r["Week Number"]),
            "month_number": int(r["Month Number"]),
            "month": str(r["Month"]).strip(),
            "week_start": pd.to_datetime(r["Week Start"], dayfirst=True).date(),
            "week_end": pd.to_datetime(r["Week End"], dayfirst=True).date(),
        }
        for _, r in df.iterrows()
    ]
    # UPSERT по week_key: новые недели добавляются, существующие обновляются.
    # БЕЗ TRUNCATE — фактовые таблицы имеют FK на dim_dates(week_key) с
    # CASCADE delete, и TRUNCATE снесёт ВСЕ факты. Никогда не TRUNCATE-им!
    from sqlalchemy.dialects.postgresql import insert as pg_insert
    stmt = pg_insert(DimDate).values(rows)
    update_cols = {
        c: stmt.excluded[c]
        for c in ("year", "week_number", "month_number", "month", "week_start", "week_end")
    }
    stmt = stmt.on_conflict_do_update(index_elements=["week_key"], set_=update_cols)
    session.execute(stmt)
    print(f"  dim_dates: upsert {len(rows)} rows")


def seed_dim_shops(session) -> None:
    df = pd.read_excel(MAPPINGS_DIR / "shop_map.xlsx")
    df = df.rename(
        columns={
            "Название магазина": "name",
            "Канал": "channel_raw",
            "Регион": "region_raw",
            "Related": "city",
            "Type": "type_",
            "RM": "rm",
            "CM": "cm",
        }
    )
    # Нормализация канала + фильтр не-канонических
    df["channel"] = df["channel_raw"].map(CHANNEL_MAP)
    df = df[df["channel"].isin(CANONICAL_CHANNELS)].copy()
    # Нормализация региона
    df["region"] = df["region_raw"].replace(REGION_MAP)
    # Очистка name
    df["name"] = df["name"].astype(str).str.strip()
    df = df[df["name"] != ""]
    # Нормализация SU → только префикс-код
    df["name"] = df.apply(lambda r: normalize_su_name(r["channel"], r["name"]), axis=1)
    # Дедуп
    before = len(df)
    df = df.drop_duplicates(subset=["name", "channel"], keep="first")
    print(f"  shop_map dedup: {before} -> {len(df)}")

    # Подмешиваем store_grade из stores_classes.xlsx
    grade_lookup: dict[tuple[str, str], str] = {}
    sc_path = MAPPINGS_DIR / "stores_classes.xlsx"
    if sc_path.exists():
        sc = pd.read_excel(sc_path)
        sc = sc.rename(columns={"KA": "channel", "Store Name": "name", "Unnamed: 7": "grade"})
        sc["channel"] = sc["channel"].map(CHANNEL_MAP)
        sc["name"] = sc["name"].astype(str).str.strip()
        sc = sc[sc["channel"].isin(CANONICAL_CHANNELS) & sc["name"].ne("")]
        sc = sc.dropna(subset=["grade"])
        sc["grade"] = sc["grade"].astype(str).str.strip()
        sc = sc[sc["grade"] != "False"]  # 'False' встречается как мусор
        sc = sc.drop_duplicates(subset=["name", "channel"], keep="first")
        for _, r in sc.iterrows():
            grade_lookup[(r["name"], r["channel"])] = r["grade"]
        print(f"  stores_classes: {len(sc)} grade entries loaded")

    # Insert shops
    shop_rows = [
        {
            "name": r["name"],
            "channel": r["channel"],
            "region": _str(r["region"]),
            "city": _str(r["city"]),
            "type": _str(r["type_"]),
            "store_grade": grade_lookup.get((r["name"], r["channel"])),
        }
        for _, r in df.iterrows()
    ]
    # UPSERT по (name, channel) вместо TRUNCATE CASCADE.
    # shop_staff_history имеет FK на dim_shops.id с CASCADE — её ОТДЕЛЬНО
    # очищаем (она НЕ имеет внешних зависимостей).
    session.execute(text("TRUNCATE shop_staff_history"))
    from sqlalchemy.dialects.postgresql import insert as pg_insert
    stmt = pg_insert(DimShop).values(shop_rows)
    update_cols = {
        c: stmt.excluded[c]
        for c in ("region", "city", "type", "store_grade")
    }
    stmt = stmt.on_conflict_do_update(
        index_elements=["name", "channel"],
        set_=update_cols,
    )
    session.execute(stmt)
    session.flush()
    print(f"  dim_shops: upsert {len(shop_rows)} rows")

    # Лукап shop_id по (name, channel)
    rows = session.execute(text("SELECT id, name, channel FROM dim_shops")).all()
    shop_lookup = {(r.name, r.channel): r.id for r in rows}

    # Staff history (только RM и CM, только реальные имена)
    staff_rows = []
    for _, r in df.iterrows():
        shop_id = shop_lookup.get((r["name"], r["channel"]))
        if not shop_id:
            continue
        for role_col, role in (("rm", "rm"), ("cm", "cm")):
            person = _str(r[role_col])
            if person and person not in NON_PERSON_VALUES:
                staff_rows.append(
                    {
                        "shop_id": shop_id,
                        "role": role,
                        "person": person,
                        "valid_from": HISTORY_START,
                        "valid_to": None,
                    }
                )
    session.bulk_insert_mappings(ShopStaffHistory, staff_rows)
    print(f"  shop_staff_history: {len(staff_rows)} rows")


def seed_dim_devices(session) -> None:
    dm = pd.read_excel(MAPPINGS_DIR / "device_map.xlsx")
    ds = pd.read_excel(MAPPINGS_DIR / "device_series.xlsx")
    # device_series имеет ~1395 пустых строк-хвостов из Excel — отбрасываем
    ds = ds.dropna(subset=["SP"]).drop_duplicates(subset=["SP"], keep="first")
    # Join device_map.Short → device_series.SP (many-to-one)
    merged = dm.merge(
        ds[["SP", "Price", "Series"]].rename(columns={"SP": "Short"}),
        on="Short",
        how="left",
        validate="many_to_one",
    )
    merged["Model"] = merged["Model"].astype(str).str.strip().map(normalize_device_name)
    merged["Color"] = merged["Color"].fillna("-").astype(str).str.strip()
    merged = merged[merged["Model"] != ""]
    before = len(merged)
    merged = merged.drop_duplicates(subset=["Model", "Color"], keep="first")
    print(f"  device_map dedup (after Шт-suffix strip): {before} -> {len(merged)}")

    rows = [
        {
            "model": r["Model"],
            "color": r["Color"],
            "short": _str(r.get("Short")),
            "product": _str(r.get("Product")),
            "series": _str(r.get("Series")),
            "price_band": _str(r.get("Price")),
        }
        for _, r in merged.iterrows()
    ]
    # UPSERT по (model, color). dim_devices не имеет входящих FK,
    # но всё равно используем UPSERT для консистентности.
    from sqlalchemy.dialects.postgresql import insert as pg_insert
    stmt = pg_insert(DimDevice).values(rows)
    update_cols = {
        c: stmt.excluded[c]
        for c in ("short", "product", "series", "price_band")
    }
    stmt = stmt.on_conflict_do_update(
        index_elements=["model", "color"],
        set_=update_cols,
    )
    session.execute(stmt)
    print(f"  dim_devices: upsert {len(rows)} rows")


def main() -> None:
    print("=== seed_dims ===")
    with SessionLocal() as session:
        seed_dim_dates(session)
        seed_dim_shops(session)
        seed_dim_devices(session)
        session.commit()
    print("done.")


if __name__ == "__main__":
    main()
