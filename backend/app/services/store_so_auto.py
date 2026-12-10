"""Store SO для магазинов без продаж Nova — считаем сами вместо empties.xlsx.

Store SO магазина за неделю = продажи Nova / доля Nova (IHS). Если доля 0 —
посчитать нельзя, и раньше цифру каждую неделю вносили руками в empties.xlsx.
Правило из этого файла (проверено на W39–W46):

  цифра недели = последняя известная цифра магазина × коэффициент рынка за
  каждую следующую неделю,

  коэффициент недели = Σ Store SO недели / Σ Store SO прошлой недели по тем
  офлайн-магазинам (type=Retail) Мечты и Технодома, у которых он посчитан в обе недели.

Везде только смартфоны: доли IHS — доли в смартфонах (наушники в числителе
раздували цифру). База — последняя известная цифра магазина.

Какие магазины: розница (или точка, которой цифру уже вносили руками) с долей
Nova 0 за неделю и известной цифрой за последние 8 недель — онлайн, склады и
закрытые точки отпадают.
"""
from __future__ import annotations

from collections import defaultdict

from sqlalchemy import text
from sqlalchemy.orm import Session

HISTORY_WEEKS = 26
BASE_POINTS = 1      # база = последняя известная неделя (медиана 4 недель дала ошибку 16% против 6%)
K_CHANNELS = ("MM", "TD")  # коэффициент рынка — только офлайн-магазины Мечты и Технодома
BASE_MAX_AGE = 8     # последняя известная цифра не старше N недель — иначе точка не работает


TC_SALES = """
  SELECT f.shop_name, f.channel, f.week_key, sum(f.qty) q
  FROM fact_sales_out f LEFT JOIN dim_devices d ON d.model = f.device_name
  WHERE f.week_key BETWEEN :a AND :b
    AND (d.product = 'TC' OR (d.product IS NULL AND (f.device_name ILIKE :tc1 OR f.device_name ILIKE :tc2)))
  GROUP BY 1, 2, 3"""
TC_PARAMS = {"tc1": "Телефон сотовый%", "tc2": "Смартфон%"}
# Только смартфоны (как в /api/ihs): доля IHS — это доля в смартфонах; наушники и
# планшеты в числителе раздували Store SO (Аскарова W45: 5 шт вместо 2 → 227 вместо 91).


def _weeks_upto(db: Session, week_key: int) -> list[int]:
    rows = db.execute(
        text(
            "SELECT DISTINCT week_key FROM fact_ihs WHERE week_key <= :w "
            "ORDER BY week_key DESC LIMIT :n"
        ),
        {"w": week_key, "n": HISTORY_WEEKS + 1},
    ).scalars().all()
    return sorted(rows)


def latest_ihs_week(db: Session) -> int | None:
    return db.execute(text("SELECT max(week_key) FROM fact_ihs")).scalar()


def suggest(db: Session, week_key: int) -> dict:
    weeks = _weeks_upto(db, week_key)
    if not weeks or weeks[-1] != week_key:
        return {"week_key": week_key, "k": None, "rows": [], "ihs_loaded": False}
    w0 = weeks[0]

    # Посчитанный Store SO: продажи Nova / доля (доля — доля 0..1)
    computed: dict[tuple[str, str], dict[int, float]] = defaultdict(dict)
    for ch, shop, wk, so in db.execute(
        text(
            """
            WITH h AS (""" + TC_SALES + """)
            SELECT h.channel, h.shop_name, h.week_key, h.q / i.share_pct
            FROM h JOIN fact_ihs i USING (shop_name, channel, week_key)
            WHERE i.share_pct > 0 AND h.q > 0
            """
        ),
        {"a": w0, "b": week_key, **TC_PARAMS},
    ):
        computed[(ch, shop)][wk] = float(so)

    manual: dict[tuple[str, str], dict[int, float]] = defaultdict(dict)
    current: dict[tuple[str, str], tuple[float, str]] = {}
    for ch, shop, wk, so, src in db.execute(
        text(
            "SELECT channel, shop_name, week_key, store_so, source FROM fact_store_so_manual "
            "WHERE week_key BETWEEN :a AND :b AND store_so > 0"
        ),
        {"a": w0, "b": week_key},
    ):
        if wk == week_key:
            current[(ch, shop)] = (float(so), src)
        else:
            manual[(ch, shop)][wk] = float(so)

    # Коэффициент рынка по неделям — только смартфоны (доли IHS — только смартфоны)
    # и только офлайн-магазины (type=Retail) Мечты и Технодома
    offline = {
        (ch, name) for ch, name in db.execute(
            text("SELECT channel, name FROM dim_shops WHERE type = 'Retail' AND channel = ANY(:chs)"),
            {"chs": list(K_CHANNELS)},
        )
    }
    k: dict[int, float] = {}
    for prev, cur in zip(weeks[:-1], weeks[1:]):
        a = b = 0.0
        for key, per in computed.items():
            if key in offline and prev in per and cur in per:
                a += per[prev]
                b += per[cur]
        k[cur] = (b / a) if a > 0 else 1.0

    # Кандидаты: доля 0 или продаж нет
    cands = db.execute(
        text(
            """
            WITH h AS (""" + TC_SALES + """)
            SELECT i.channel, i.shop_name, d.city, d.type,
                   EXISTS (SELECT 1 FROM fact_store_so_manual m
                           WHERE m.shop_name = i.shop_name AND m.channel = i.channel
                             AND m.week_key < :w) AS had_manual
            FROM fact_ihs i
            LEFT JOIN h USING (shop_name, channel)
            LEFT JOIN dim_shops d ON d.name = i.shop_name AND d.channel = i.channel
            WHERE i.week_key = :w
              AND (coalesce(i.share_pct, 0) = 0 OR coalesce(h.q, 0) <= 0)
            """
        ),
        {"w": week_key, "a": week_key, "b": week_key, **TC_PARAMS},
    ).all()

    pos = {wk: i for i, wk in enumerate(weeks)}

    def scaled(v: float, from_wk: int) -> float:
        for wk in weeks[pos[from_wk] + 1:]:
            v *= k.get(wk, 1.0)
        return v

    rows = []
    for ch, shop, city, typ, had_manual in cands:
        if typ != "Retail" and not had_manual:
            continue
        if shop.startswith(("ПВЗ", "Склад", "Оптовые")):
            continue
        key = (ch, shop)
        known = {**manual.get(key, {}), **computed.get(key, {})}  # посчитанное важнее
        known.pop(week_key, None)
        if not known:
            continue
        base_wk = max(known)
        if pos[week_key] - pos[base_wk] > BASE_MAX_AGE:
            continue
        pts = sorted((scaled(known[wk], wk) for wk in sorted(known)[-BASE_POINTS:]))
        n = len(pts)
        value = pts[n // 2] if n % 2 else (pts[n // 2 - 1] + pts[n // 2]) / 2
        cur = current.get(key)
        rows.append({
            "channel": ch,
            "shop_name": shop,
            "city": city,
            "base_week": base_wk,
            "base_so": round(known[base_wk], 2),
            "suggested": round(value, 2),
            "current": round(cur[0], 2) if cur else None,
            "current_source": cur[1] if cur else None,
        })
    rows.sort(key=lambda r: (r["channel"], r["shop_name"]))
    return {
        "week_key": week_key,
        "k": round(k.get(week_key, 1.0), 4),
        "rows": rows,
        "ihs_loaded": True,
    }


def apply(db: Session, week_key: int, items: list[dict], user_id: int | None) -> int:
    """Заменяет все ручные Store SO недели на переданные (одна транзакция)."""
    db.execute(text("DELETE FROM fact_store_so_manual WHERE week_key = :w"), {"w": week_key})
    n = 0
    for it in items:
        so = float(it["store_so"])
        if so <= 0:
            continue
        db.execute(
            text(
                "INSERT INTO fact_store_so_manual (week_key, shop_name, channel, store_so, source, set_by_user_id) "
                "VALUES (:w, :s, :c, :v, :src, :u)"
            ),
            {"w": week_key, "s": it["shop_name"], "c": it["channel"], "v": round(so, 2),
             "src": it.get("source") or "auto", "u": user_id},
        )
        n += 1
    return n
