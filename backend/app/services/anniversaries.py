"""Поздравление с годовщиной работы в NOVA (yearly anniversary) в ленте.

Как и дни рождения (services/birthdays.py): пост создаётся «лениво» при первом
открытии ленты в этот день, без планировщика. Дата приёма — dim_promoters.hired_at
(промоутеры; новому ставится день добавления) и users.hired_at (РМ/БА/тренер).
Повтора нет: lms_post (source='anniv', ext_id='p<id>:<год>' | 'u<id>:<год>') уникален.
Первый год работы — не поздравляем (годовщина = от 1 года).
"""
from __future__ import annotations

import re
from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.db.models import DimPromoter, LmsPost, User
from app.services import lms_core as core
from app.services.birthdays import celebration_day

TZ = ZoneInfo("Asia/Almaty")
_done_for: date | None = None

_SURNAME = re.compile(r"(ов|ев|ёв|ин|ын|ова|ева|ина|ына|ий|ая|ко|ук|юк|ян|ли|бай|бек|уллы|улы|ұлы|кызы|қызы)$", re.I)


def first_name(full: str) -> str:
    """Имя из «Фамилия Имя [Отчество]» или «Имя Фамилия» (у сотрудников бывает так)."""
    parts = (full or "").split()
    if len(parts) < 2:
        return parts[0] if parts else ""
    if _SURNAME.search(parts[1]) and not _SURNAME.search(parts[0]):
        return parts[0]
    return parts[1]


def years_ru(n: int) -> str:
    if n % 10 == 1 and n % 100 != 11:
        return f"{n} год"
    if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        return f"{n} года"
    return f"{n} лет"


# (ru, kk): (заголовок, текст). {n} — имя, {y} — «2 года», {yk} — «2 жыл».
VARIANTS: list[dict[str, tuple[str, str]]] = [
    {"ru": ("🎉 {n}, {y} в NOVA!",
            "Сегодня ровно {y}, как {n} в команде NOVA! 💙\n\nСпасибо за работу, энергию и каждого довольного "
            "покупателя. Впереди — ещё больше рекордов! 🚀\n\nКоманда NOVA 💙"),
     "kk": ("🎉 {n}, NOVA-да {yk}!",
            "Бүгін {n} NOVA командасында тура {yk} болды! 💙\n\nЕңбегіңізге, қуатыңызға және әр риза сатып "
            "алушыға рақмет. Алда — одан да көп рекордтар! 🚀\n\nNOVA командасы 💙")},
    {"ru": ("🏆 {y} вместе: {n}",
            "{n}, сегодня твоя годовщина в NOVA — {y}! 🥳\n\nСпасибо, что ты с нами. Пусть каждый следующий "
            "год будет ещё успешнее 📈\n\nКоманда NOVA 💙"),
     "kk": ("🏆 {yk} бірге: {n}",
            "{n}, бүгін NOVA-дағы мерейтойыңыз — {yk}! 🥳\n\nБізбен бірге болғаныңызға рақмет. Әр келесі жыл "
            "бұрынғыдан да табысты болсын 📈\n\nNOVA командасы 💙")},
    {"ru": ("💙 С годовщиной, {n}!",
            "Уже {y} {n} в команде NOVA — и всё это время делает её сильнее 💪\n\nПоздравляем с "
            "годовщиной! Желаем роста, ярких побед и отличных продаж 🎯"),
     "kk": ("💙 Мерейтойыңызбен, {n}!",
            "{yk} бұрын {n} NOVA-ға келді — содан бері команданы күшейтіп келеді 💪\n\nМерейтойыңызбен "
            "құттықтаймыз! Өсу, жарқын жеңістер және тамаша сатылым тілейміз 🎯")},
    {"ru": ("✨ {n} — {y} с NOVA",
            "Сегодня у {n} годовщина работы в NOVA: {y}! 🎊\n\nСпасибо за опыт, которым ты делишься, и за "
            "вклад в общий результат. С праздником! 🙌"),
     "kk": ("✨ {n} — NOVA-мен {yk}",
            "Бүгін {n} NOVA-да жұмыс істегеніне {yk} толды! 🎊\n\nТәжірибеңіз бен ортақ нәтижеге қосқан "
            "үлесіңіз үшін рақмет. Мерекеңізбен! 🙌")},
    {"ru": ("🎂 {y} в команде: {n}",
            "{n}, сегодня ровно {y}, как ты в команде NOVA! 🎉\n\nТысячи консультаций, сотни "
            "довольных покупателей — и это только начало 😉\n\nПоздравляем от всей команды! 💙"),
     "kk": ("🎂 Командада {yk}: {n}",
            "{n}, NOVA-ға қосылғаныңызға бүгін {yk} толды! 🎉\n\nМыңдаған кеңес, жүздеген риза сатып алушы — "
            "және бұл тек бастамасы 😉\n\nБүкіл командамен құттықтаймыз! 💙")},
    {"ru": ("🚀 {n}, {y} побед с NOVA!",
            "Ровно {y} назад в команде NOVA стало на одного сильного игрока больше — это {n} 🙌\n\nЖелаем, чтобы следующий год принёс ещё больше "
            "продаж, бонусов и поводов для гордости 🏅\n\nС годовщиной! 💙"),
     "kk": ("🚀 {n}, NOVA-мен {yk} жеңіс!",
            "Тура {yk} бұрын NOVA командасына {n} қосылды 🙌\n\nКелесі жыл одан да көп сатылым, бонус және "
            "мақтанышқа себеп әкелсін 🏅\n\nМерейтойыңызбен! 💙")},
    {"ru": ("🌟 Годовщина в NOVA: {n}",
            "{n} с нами уже {y}! ✨\n\nСпасибо за надёжность, за улыбку покупателям и за то, что на тебя всегда "
            "можно положиться. Пусть впереди будет только рост! 📈"),
     "kk": ("🌟 NOVA-дағы мерейтой: {n}",
            "{n} бізбен бірге {yk}! ✨\n\nСенімділігіңізге, сатып алушыларға сыйлаған күлкіңізге және сізге "
            "әрқашан арқа сүйеуге болатыны үшін рақмет. Алда тек өсу болсын! 📈")},
    {"ru": ("🥳 {n} отмечает {y} в NOVA",
            "Сегодня маленький праздник: {n} работает в NOVA уже {y}! 🎈\n\nЖелаем лёгких смен, крутых "
            "моделей на витрине и выполненного плана каждый месяц 💪\n\nС годовщиной! 💙"),
     "kk": ("🥳 {n} NOVA-да {yk} атап өтуде",
            "Бүгін кішкентай мереке: {n} NOVA-да {yk} жұмыс істеп келеді! 🎈\n\nЖеңіл ауысымдар, витринада "
            "керемет модельдер және әр ай сайын орындалған жоспар тілейміз 💪\n\nМерейтойыңызбен! 💙")},
]


def variant_for(key: str, year: int) -> int:
    return (sum(map(ord, key)) * 7 + year) % len(VARIANTS)


def anniversary_text(name: str, years: int, variant: int = 0) -> dict[str, dict[str, str]]:
    v = VARIANTS[variant % len(VARIANTS)]
    f = {"n": name, "y": years_ru(years), "yk": f"{years} жыл"}
    return {lang: {"title": t.format(**f), "body": b.format(**f)} for lang, (t, b) in v.items()}


def people(db: Session) -> list[dict]:
    """Все, кого поздравляем: активные промоутеры и сотрудники с датой приёма."""
    out = []
    for p, u in db.execute(
        select(DimPromoter, User).outerjoin(User, User.id == DimPromoter.user_id)
        .where(DimPromoter.is_active.is_(True), DimPromoter.hired_at.is_not(None))
    ).all():
        out.append({"key": f"p{p.id}", "full_name": p.full_name, "hired_at": p.hired_at,
                    "avatar": u.avatar_file_id if u else None, "channel": p.channel, "city": p.lms_city,
                    "staff": False})
    for u in db.execute(select(User).where(User.is_active.is_(True), User.role != "promoter",
                                           User.hired_at.is_not(None))).scalars():
        out.append({"key": f"u{u.id}", "full_name": u.full_name or "", "hired_at": u.hired_at,
                    "avatar": u.avatar_file_id, "channel": u.position, "city": None, "staff": True})
    return out


def upcoming(db: Session, days: int = 30) -> list[dict]:
    """Годовщины в ближайшие days дней (включая сегодня) — для админки ленты."""
    today = datetime.now(TZ).date()
    out = []
    for x in people(db):
        d = celebration_day(x["hired_at"], today.year)
        if d < today:
            d = celebration_day(x["hired_at"], today.year + 1)
        years = d.year - x["hired_at"].year
        if years < 1 or (d - today).days >= days:
            continue
        posted = db.execute(select(LmsPost.id).where(
            LmsPost.source == "anniv", LmsPost.ext_id == f"{x['key']}:{d.year}")).scalar()
        fn = first_name(x["full_name"])
        out.append({
            "key": x["key"], "full_name": x["full_name"], "first_name": fn, "date": d,
            "in_days": (d - today).days, "years": years, "years_text": years_ru(years),
            "hired_at": x["hired_at"], "channel": x["channel"], "city": x["city"], "staff": x["staff"],
            "avatar_url": f"/api/lms/files/{x['avatar']}" if x["avatar"] else None,
            "post_id": posted, "text": anniversary_text(fn, years, variant_for(x["key"], d.year)),
        })
    out.sort(key=lambda r: (r["date"], r["full_name"]))
    return out


def ensure_anniversary_posts(db: Session) -> int:
    """Создаёт сегодняшние поздравления с годовщиной, которых ещё нет."""
    global _done_for
    today = datetime.now(TZ).date()
    if _done_for == today:
        return 0
    created = 0
    for x in people(db):
        years = today.year - x["hired_at"].year
        if years < 1 or celebration_day(x["hired_at"], today.year) != today:
            continue
        txt = anniversary_text(first_name(x["full_name"]), years, variant_for(x["key"], today.year))
        new_id = db.execute(pg_insert(LmsPost).values(
            title=txt["ru"]["title"], body=txt["ru"]["body"], i18n={"kk": txt["kk"]},
            file_ids=[x["avatar"]] if x["avatar"] else None, pinned=False, require_ack=False,
            allow_comments=True, status="published", source="anniv", ext_id=f"{x['key']}:{today.year}",
        ).on_conflict_do_nothing(constraint="uq_lms_post_ext").returning(LmsPost.id)).scalar()
        if new_id:
            core.set_audience(db, "post", new_id, [{"kind": "all", "value": ""}])
            created += 1
    db.commit()
    _done_for = today
    return created
