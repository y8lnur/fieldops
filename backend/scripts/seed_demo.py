"""Демо-данные FieldOps: вымышленные магазины, модели, продажи, промоутеры, отметки.

Все имена, магазины и цифры сгенерированы случайно (seed фиксирован —
данные одинаковые при каждом запуске). Запуск на ПУСТОЙ базе после миграций:

    cd backend
    alembic upgrade head
    python -m scripts.seed_demo

Входы (пароль у всех — demo1234):
    admin@example.com   — администратор (видит всё)
    rm@example.com      — региональный менеджер (South 1)
    ba@example.com      — бренд-амбассадор (South 1)
    promoter1@example.com … — промоутеры
"""
from __future__ import annotations

import random
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import func, select  # noqa: E402

from app.auth.security import hash_password  # noqa: E402
from app.db.models import (  # noqa: E402
    DimDate, DimDevice, DimPromoter, DimShop, FactCheckin, FactIHS, FactPromoter, FactSalesOut,
    FactStock, PromoterAssignment, User, UserChannel, UserRegion,
)
from app.db.session import SessionLocal  # noqa: E402

rnd = random.Random(42)
PASSWORD = "demo1234"
TODAY = date.today()
NOW = datetime.now()

CITIES = {  # регион → [(город, широта, долгота)]
    "South 1": [("Almaty", 43.238, 76.889)],
    "South 2": [("Shymkent", 42.341, 69.590), ("Taraz", 42.900, 71.378)],
    "North": [("Astana", 51.128, 71.430), ("Pavlodar", 52.287, 76.967)],
    "East/Center": [("Karaganda", 49.806, 73.085), ("Oskemen", 49.948, 82.628)],
    "West": [("Aktobe", 50.283, 57.167), ("Atyrau", 47.094, 51.924)],
}
CHANNELS = ["MM", "TD", "SU", "EV", "DNS"]
MALLS = ["Mega", "Dostyk Plaza", "Keruen", "Aport", "Sity Mall", "Asia Park", "Khan Shatyr", "Mart",
         "Centr", "Galereya", "Promenade", "Arena"]

DEVICES = [  # model, short, product, series, price_band, вес спроса
    ("NOVA N600 8/256 Black", "N600", "TC", "N600 series", "111-170K", 10),
    ("NOVA N600 Lite 8/256 Blue", "N600 lite", "TC", "N600 series", "85-111K", 9),
    ("NOVA N600s 12/512 Gold", "N600s", "TC", "N600 series", "170-360K", 4),
    ("NOVA N400 8/256 Silver", "N400", "TC", "N series", "111-170K", 6),
    ("NOVA Z9d 8/256 Black", "Z9d", "TC", "Z series", "85-111K", 12),
    ("NOVA Z9e Pro 12/256 Green", "Z9e Pro", "TC", "Z series", "111-170K", 7),
    ("NOVA Z8d 6/128 Blue", "Z8d", "TC", "Z series", "60-85K", 11),
    ("NOVA Z7d 4/128 Black", "Z7d", "TC", "Z series", "0-60K", 8),
    ("NOVA Prime 7 Pro 12/512 Black", "Prime 7 Pro", "TC", "Prime series", "360K+", 2),
    ("NOVA Pad 10 8/128 Gray", "Pad 10", "Pad", "Pad", "111-170K", 3),
    ("NOVA Watch 5 Black", "Watch 5", "Watch", "AiOT", "60-85K", 3),
    ("NOVA Earbuds X5 White", "Earbuds", "TWS", "AiOT", "0-60K", 4),
]
FIRST = ["Айгерим", "Дана", "Алия", "Мадина", "Камила", "Асель", "Ерлан", "Арман", "Тимур", "Данияр",
         "Жанна", "Сабина", "Нурлан", "Аружан", "Ильяс", "Самал", "Диас", "Томирис"]
LAST = ["Садыкова", "Ахметова", "Касымова", "Нурланова", "Беков", "Жумабеков", "Омаров", "Сейтказы",
        "Тулегенова", "Абенова", "Муканов", "Исаева", "Ким", "Петрова", "Смагулов", "Ержанова"]


def iso_weeks(n: int) -> list[tuple[int, date]]:
    """Последние n недель (пн) до текущей включительно → (week_key, monday)."""
    monday = TODAY - timedelta(days=TODAY.weekday())
    out = []
    for i in range(n - 1, -1, -1):
        m = monday - timedelta(weeks=i)
        y, w, _ = m.isocalendar()
        out.append((y * 100 + w, m))
    return out


def main() -> None:
    db = SessionLocal()
    if db.scalar(select(func.count()).select_from(User)):
        sys.exit("В базе уже есть пользователи — демо-данные грузятся только в пустую базу.")

    # ── недели ──────────────────────────────────────────────────────────────
    weeks = iso_weeks(26)
    for wk, m in weeks:
        thu = m + timedelta(days=3)
        db.add(DimDate(week_key=wk, year=thu.year, week_number=wk % 100, month_number=thu.month,
                       month=thu.strftime("%B"), week_start=m, week_end=m + timedelta(days=6)))

    # ── модели ──────────────────────────────────────────────────────────────
    for model, short, product, series, band, _ in DEVICES:
        db.add(DimDevice(model=model, color=model.split()[-1], short=short, product=product,
                         series=series, price_band=band))

    # ── магазины ────────────────────────────────────────────────────────────
    shops = []
    for region, cities in CITIES.items():
        for city, lat, lon in cities:
            for ch in CHANNELS:
                for _ in range(rnd.choice([1, 1, 2])):
                    mall = rnd.choice(MALLS)
                    name = f"{city} {mall} {ch}"
                    if any(s.name == name for s in shops):
                        continue
                    s = DimShop(name=name, display_name=f"{city}, ТРЦ «{mall}»", channel=ch, region=region,
                                city=city, type="Retail", store_grade=rnd.choice("AABBCCD"),
                                latitude=round(lat + rnd.uniform(-0.04, 0.04), 6),
                                longitude=round(lon + rnd.uniform(-0.05, 0.05), 6),
                                geofence_radius_m=250, checkin_visible=True)
                    db.add(s)
                    shops.append(s)
    db.add(DimShop(name="Офис Алматы", display_name="Офис Алматы", channel="OFFICE", region="South 1",
                   city="Almaty", type="Office", latitude=43.24, longitude=76.92, geofence_radius_m=200,
                   checkin_visible=True))
    db.flush()

    # ── продажи, сток, доля рынка, промоутеры по неделям ────────────────────
    shop_power = {s.name: rnd.uniform(0.4, 1.8) * {"A": 1.6, "B": 1.2, "C": 0.9, "D": 0.6}[s.store_grade]
                  for s in shops}
    has_prom = {s.name: rnd.random() < 0.6 for s in shops}
    for i, (wk, _) in enumerate(weeks):
        season = 1 + 0.25 * (i / len(weeks)) + (0.3 if i >= len(weeks) - 3 else 0)  # рост к декабрю
        for s in shops:
            pw = shop_power[s.name] * season * (1.35 if has_prom[s.name] else 1.0)
            for model, *_, demand in DEVICES:
                qty = max(0, round(rnd.gauss(demand * pw * 0.35, demand * 0.25)))
                if qty:
                    db.add(FactSalesOut(week_key=wk, device_name=model, shop_name=s.name, channel=s.channel, qty=qty))
                db.add(FactStock(week_key=wk, device_name=model, shop_name=s.name, channel=s.channel,
                                 qty=max(0, round(rnd.gauss(demand * 0.9, 3)))))
            db.add(FactIHS(week_key=wk, shop_name=s.name, channel=s.channel,
                           share_pct=round(min(0.45, max(0.03, rnd.gauss(0.14 * pw, 0.04))), 5)))
            if s.channel in ("MM", "TD", "SU", "EV", "DNS"):
                st = "active" if has_prom[s.name] else ("vacancy" if rnd.random() < 0.3 else "unknown")
                db.add(FactPromoter(week_key=wk, shop_name=s.name, channel=s.channel,
                                    promoter_count=1 if st == "active" else 0, status=st))
    db.flush()

    # ── пользователи ────────────────────────────────────────────────────────
    pw_hash = hash_password(PASSWORD)

    def user(email, name, role, position=None, regions=(), channels=(), **flags):
        u = User(email=email, full_name=name, role=role, position=position, password_hash=pw_hash,
                 is_active=True, hired_at=TODAY - timedelta(days=rnd.randint(60, 900)), **flags)
        db.add(u)
        db.flush()
        for r in regions:
            db.add(UserRegion(user_id=u.id, region=r))
        for c in channels:
            db.add(UserChannel(user_id=u.id, channel=c))
        return u

    from scripts.create_admin import ALL_REGIONS
    from scripts.seed_dims import CANONICAL_CHANNELS
    # админ видит всё — но скоуп в коде всё равно явный (как у create_admin)
    user("admin@example.com", "Демо Администратор", "admin", regions=ALL_REGIONS,
         channels=sorted(set(CANONICAL_CHANNELS) | set(CHANNELS) | {"OFFICE"}))
    rm = user("rm@example.com", "Ерлан Жумабеков", "manager", "RM", ["South 1"], CHANNELS,
              can_review_checkins=True, can_manage_promoters=True, can_view_kpi_achievement=True)
    ba = user("ba@example.com", "Айгерим Садыкова", "manager", "BA", ["South 1"], CHANNELS,
              can_fill_ba_report=True)

    # ── промоутеры и отметки ────────────────────────────────────────────────
    prom_shops = [s for s in shops if has_prom[s.name]]
    n = 0
    for s in prom_shops:
        n += 1
        name = f"{rnd.choice(FIRST)} {rnd.choice(LAST)}"
        u = user(f"promoter{n}@example.com", name, "promoter", regions=[s.region], channels=[s.channel])
        p = DimPromoter(lms_id=100000 + n, full_name=name, email=u.email, channel=s.channel,
                        promoter_type=rnd.choice(["SMKT", "SMKT", "JMKT"]), lms_region=s.region,
                        lms_city=s.city, hired_at=u.hired_at, is_active=True, weekly_dayoff=rnd.randint(0, 6),
                        user_id=u.id, birth_date=date(rnd.randint(1995, 2004), rnd.randint(1, 12), rnd.randint(1, 28)))
        db.add(p)
        db.flush()
        db.add(PromoterAssignment(promoter_id=p.id, shop_id=s.id, valid_from=u.hired_at))
        for d in range(21, -1, -1):
            day = TODAY - timedelta(days=d)
            if day.weekday() == p.weekly_dayoff or rnd.random() < 0.08:
                continue
            cin = datetime.combine(day, datetime.min.time()) + timedelta(hours=10, minutes=rnd.randint(-25, 40))
            cout = cin + timedelta(hours=rnd.uniform(7.5, 9.5))
            if cin > NOW:
                continue
            if cout > NOW:  # сегодня ещё на смене
                cout = None
            late = cin.hour * 60 + cin.minute > 11 * 60
            db.add(FactCheckin(promoter_id=p.id, shop_id=s.id, checkin_date=day, checkin_at=cin, checkout_at=cout,
                               duration_hours=round((cout - cin).total_seconds() / 3600, 3) if cout else None, source="app",
                               checkin_lat=float(s.latitude) + rnd.uniform(-5e-4, 5e-4),
                               checkin_lon=float(s.longitude) + rnd.uniform(-5e-4, 5e-4),
                               checkin_accuracy_m=rnd.uniform(8, 40), distance_m=rnd.uniform(5, 120),
                               fraud_score=10 if late else 0, fraud_flags="late" if late else None,
                               review_status="ok", created_by_user_id=u.id))

    # выездные отметки РМ и BA по магазинам своего региона
    region_shops = [s for s in shops if s.region == "South 1"]
    for staff in (rm, ba):
        for d in range(14, -1, -1):
            day = TODAY - timedelta(days=d)
            if day.weekday() >= 5:
                continue
            t = datetime.combine(day, datetime.min.time()) + timedelta(hours=9, minutes=rnd.randint(40, 75))
            for s in rnd.sample(region_shops, min(len(region_shops), rnd.randint(3, 6))):
                out = t + timedelta(minutes=rnd.randint(25, 80))
                if t > NOW:
                    break
                if out > NOW:
                    out = None
                db.add(FactCheckin(shop_id=s.id, checkin_date=day, checkin_at=t, checkout_at=out,
                                   duration_hours=round((out - t).total_seconds() / 3600, 3) if out else None,
                                   source="staff",
                                   checkin_lat=float(s.latitude), checkin_lon=float(s.longitude),
                                   checkin_accuracy_m=15, distance_m=rnd.uniform(5, 60), review_status="ok",
                                   created_by_user_id=staff.id))
                if out is None:
                    break
                t = out + timedelta(minutes=rnd.randint(15, 50))

    db.commit()
    print(f"Готово: {len(shops)} магазинов, {len(DEVICES)} моделей, {len(weeks)} недель, {n} промоутеров.")
    print(f"Вход: admin@example.com / {PASSWORD}")


if __name__ == "__main__":
    main()
