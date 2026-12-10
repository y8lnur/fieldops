"""Автопоздравление с днём рождения в ленте.

Пост создаётся «лениво» — при первом открытии ленты кем угодно в этот день
(без отдельного планировщика). Повторно не создаётся: lms_post (source='bday',
ext_id='<promoter_id>:<год>') уникален. Родившимся 29 февраля в невисокосный год
поздравление приходит 28-го. Аватар промоутера (users.avatar_file_id) — фото поста.
"""
from __future__ import annotations

import calendar
from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import extract, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.db.models import DimPromoter, LmsPost, User
from app.services import lms_core as core

TZ = ZoneInfo("Asia/Almaty")
_done_for: date | None = None  # в этом процессе уже проверяли сегодня


def first_name(full: str) -> str:
    # full_name — «Фамилия Имя [Отчество]»
    parts = full.split()
    return parts[1] if len(parts) > 1 else (parts[0] if parts else "")


# Варианты поздравления (ru, kk): (заголовок, текст). {n} — имя.
# Вариант выбирается детерминированно по промоутеру и году (см. variant_for),
# поэтому предпросмотр в админке = то, что выйдет.
VARIANTS: list[dict[str, tuple[str, str]]] = [
    {"ru": ("🎉 С днём рождения, {n}!",
            "Сегодня свой день рождения празднует {n}! 🎂\n\nВся команда NOVA поздравляет и желает здоровья, "
            "отличного настроения и рекордных продаж! 💙\n\nКоманда NOVA 💙"),
     "kk": ("🎉 Туған күніңізбен, {n}!",
            "Бүгін әріптесіміз {n} дүниеге келген күн! 🎂\n\nNOVA командасы құттықтап, денсаулық, көтеріңкі көңіл-күй "
            "және рекордтық сатылым тілейді! 💙\n\nNOVA командасы 💙")},
    {"ru": ("🎂 {n}, с днём рождения!",
            "{n}, поздравляем! 🥳\n\nПусть этот год будет таким же ярким, как экран нового NOVA, "
            "а покупатели уходят довольными и с покупкой 😉\n\nКоманда NOVA 💙"),
     "kk": ("🎂 {n}, туған күніңізбен!",
            "{n}, құттықтаймыз! 🥳\n\nБұл жыл жаңа NOVA экраны сияқты жарқын болсын, "
            "ал сатып алушылар риза болып, сатып алып кетсін 😉\n\nNOVA командасы 💙")},
    {"ru": ("🥳 Сегодня празднует {n}!",
            "{n} сегодня празднует день рождения! 🎈\n\nЖелаем лёгких смен, щедрых бонусов и чтобы план "
            "выполнялся сам собой 📈\n\nС днём рождения! 🎂"),
     "kk": ("🥳 {n}, мерейлі күніңізбен!",
            "Бүгін әріптесіміз {n} дүниеге келген күн! 🎈\n\nЖеңіл ауысымдар, мол бонустар және жоспар өзінен-өзі "
            "орындалсын 📈\n\nТуған күніңізбен! 🎂")},
    {"ru": ("💙 {n}, с праздником!",
            "{n}, команда NOVA поздравляет тебя с днём рождения! 🎉\n\nСпасибо, что ты с нами. "
            "Здоровья, радости и побольше поводов улыбаться — и на работе, и дома ✨"),
     "kk": ("💙 {n}, мерекеңізбен!",
            "{n}, NOVA командасы сізді туған күніңізбен құттықтайды! 🎉\n\nБізбен бірге болғаныңыз үшін рақмет. "
            "Денсаулық, қуаныш және жұмыста да, үйде де күлуге көп себеп болсын ✨")},
    {"ru": ("🎁 {n} празднует день рождения!",
            "{n}, с днём рождения! 🎂\n\nПусть каждая смена приносит удовольствие, каждая продажа — "
            "гордость, а этот год — исполнение желаний 🌟\n\nПоздравляем всей командой! 🙌"),
     "kk": ("🎁 {n}, туған күніңіз құтты болсын!",
            "{n}, туған күніңізбен! 🎂\n\nӘр ауысым қуаныш, әр сатылым мақтаныш әкелсін, "
            "ал бұл жыл тілектеріңіз орындалатын жыл болсын 🌟\n\nБүкіл командамен құттықтаймыз! 🙌")},
    {"ru": ("🎈 {n}, поздравляем!",
            "Сегодня особенный день — свой день рождения празднует {n}! 🥳\n\nЖелаем энергии как у батареи на 100%, "
            "крепкого здоровья и только добрых покупателей 🔋💙\n\nС праздником! 🎉"),
     "kk": ("🎈 {n}, құттықтаймыз!",
            "Бүгін ерекше күн — {n}, туған күніңіз құтты болсын! 🥳\n\n100%-ке толған батарея сияқты қуат, мықты "
            "денсаулық және тек жақсы сатып алушылар тілейміз 🔋💙\n\nМерекеңізбен! 🎉")},
    {"ru": ("✨ С днём рождения, {n}!",
            "{n}, пусть всё задуманное сбывается, а рядом будут только хорошие люди 🤗\n\n"
            "Ты — важная часть команды NOVA. С праздником! 🎂"),
     "kk": ("✨ Туған күніңізбен, {n}!",
            "{n}, ойлағаныңыздың бәрі орындалсын, қасыңызда тек жақсы адамдар болсын 🤗\n\n"
            "Сіз NOVA командасының маңызды бөлігісіз. Мерекеңізбен! 🎂")},
    {"ru": ("🏆 {n}, сегодня твой день!",
            "Сегодня день рождения празднует {n}! 🎉\n\nЖелаем рекордов в продажах, ярких впечатлений вне "
            "работы и отличного настроения каждый день 😊\n\nС праздником от всей команды NOVA! 💙"),
     "kk": ("🏆 {n}, бүгін сіздің күніңіз!",
            "Бүгін әріптесіміз {n} дүниеге келген күн! 🎉\n\nСатылымда рекордтар, жұмыстан тыс жарқын әсерлер және "
            "күн сайын тамаша көңіл-күй тілейміз 😊\n\nБүкіл NOVA командасынан мерекеңізбен! 💙")},
]


def variant_for(promoter_id: int, year: int) -> int:
    # разные люди в один день — обычно разные тексты; у человека текст меняется год от года
    return (promoter_id * 7 + year) % len(VARIANTS)


def birthday_text(name: str, variant: int = 0) -> dict[str, dict[str, str]]:
    v = VARIANTS[variant % len(VARIANTS)]
    return {lang: {"title": t.format(n=name), "body": b.format(n=name)} for lang, (t, b) in v.items()}


def celebration_day(bd: date, year: int) -> date:
    """День поздравления в данном году (29.02 → 28.02 в невисокосный)."""
    if bd.month == 2 and bd.day == 29 and not calendar.isleap(year):
        return date(year, 2, 28)
    return bd.replace(year=year)


def upcoming(db: Session, days: int = 30) -> list[dict]:
    """Кого поздравим в ближайшие days дней (включая сегодня) — для админки ленты."""
    today = datetime.now(TZ).date()
    out = []
    for p, u in db.execute(
        select(DimPromoter, User).outerjoin(User, User.id == DimPromoter.user_id)
        .where(DimPromoter.is_active.is_(True), DimPromoter.birth_date.is_not(None))
    ).all():
        d = celebration_day(p.birth_date, today.year)
        if d < today:
            d = celebration_day(p.birth_date, today.year + 1)
        if (d - today).days >= days:
            continue
        posted = db.execute(select(LmsPost.id).where(
            LmsPost.source == "bday", LmsPost.ext_id == f"{p.id}:{d.year}")).scalar()
        out.append({
            "promoter_id": p.id, "full_name": p.full_name, "first_name": first_name(p.full_name),
            "date": d, "in_days": (d - today).days, "age": d.year - p.birth_date.year,
            "channel": p.channel, "city": p.lms_city,
            "avatar_url": f"/api/lms/files/{u.avatar_file_id}" if u and u.avatar_file_id else None,
            "post_id": posted, "text": birthday_text(first_name(p.full_name), variant_for(p.id, d.year)),
        })
    out.sort(key=lambda x: (x["date"], x["full_name"]))
    return out


def ensure_birthday_posts(db: Session) -> int:
    """Создаёт сегодняшние поздравления, которых ещё нет. Возвращает число новых."""
    global _done_for
    today = datetime.now(TZ).date()
    if _done_for == today:
        return 0
    days = [today.day]
    # 29 февраля в невисокосный год празднуем 28-го
    if today.month == 2 and today.day == 28 and not calendar.isleap(today.year):
        days.append(29)
    rows = db.execute(
        select(DimPromoter, User).outerjoin(User, User.id == DimPromoter.user_id)
        .where(DimPromoter.is_active.is_(True), DimPromoter.birth_date.is_not(None),
               extract("month", DimPromoter.birth_date) == today.month,
               or_(*[extract("day", DimPromoter.birth_date) == d for d in days]))
    ).all()
    created = 0
    for p, u in rows:
        txt = birthday_text(first_name(p.full_name), variant_for(p.id, today.year))
        avatar = u.avatar_file_id if u else None
        new_id = db.execute(pg_insert(LmsPost).values(
            title=txt["ru"]["title"], body=txt["ru"]["body"], i18n={"kk": txt["kk"]},
            file_ids=[avatar] if avatar else None, pinned=False, require_ack=False,
            allow_comments=True, status="published",
            source="bday", ext_id=f"{p.id}:{today.year}",
        ).on_conflict_do_nothing(constraint="uq_lms_post_ext").returning(LmsPost.id)).scalar()
        if new_id:
            core.set_audience(db, "post", new_id, [{"kind": "all", "value": ""}])
            created += 1
    db.commit()
    _done_for = today
    return created
