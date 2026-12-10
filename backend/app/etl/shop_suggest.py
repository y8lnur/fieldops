"""Подсказки для новых магазинов (есть в фактах, нет в shop_map.xlsx).

Новое название магазина — это обычно одно из двух:
  1) старый магазин под другим написанием: «Кызылорда, ул. Айтеке Би, зд. 4 NEW»,
     «Караганда, пр-т Бухар Жырау, строение 76/1» вместо «…, д. 76». Его надо
     объединить с существующим (alias + переименование строк фактов);
  2) действительно новая точка. Ей нужны регион, город (Related), тип
     (Retail / Online) и RM/CM — их подбираем по похожим магазинам:
     город — по словам названия («Алматы», «Шымкент», «ALMATY/…»), которые в
     справочнике почти всегда относятся к одному городу; у SU — по коду точки
     (22F04: «22» — розница, «33» — онлайн, третья буква — город); регион — по
     городу; тип — по словам «www», «ПВЗ», «Склад», «Озон»…; RM/CM — самые
     частые у магазинов того же канала в том же городе.
Плюс мусор из отчётов («Артикул», «(пусто)», «Номенклатура, …») — «не магазин».
"""
from __future__ import annotations

import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field

from rapidfuzz import fuzz, process

# Адресные слова пишут как угодно («д.», «стр.», «здание») — для сравнения выкидываем
_ADDR_STOP = {
    "ул", "улица", "д", "дом", "пр", "пр-т", "проспект", "мкр", "мкр-н", "микрорайон",
    "стр", "строение", "зд", "здание", "г", "город", "уг", "угол", "тц", "трц", "трк",
    "new", "нов", "обл", "р-н", "с", "село", "пос", "корп", "к",
}
_TOKEN_RE = re.compile(r"[0-9a-zа-яё]+(?:-[0-9a-zа-яё]+)?")
_WORD_RE = re.compile(r"[a-zа-яё]{4,}")
_SU_CODE_RE = re.compile(r"^(\d\d)([0-9A-Z])\d\d")

_ONLINE_RE = re.compile(
    r"www|интернет|internet|\bим\b|_им\b|пвз|пункт выдачи|склад|озон|ozon|яндекс|yandex|"
    r"wildberries|\bwb\b|marketplace|маркетплейс|kaspi|каспи|брак|б/у|распродаж|"
    r"уценка|опт|online|онлайн|доставк|логистик|тендер|при[её]мка|витрина|транзит|сервис|"
    r"экспресс|возврат|dark",
    re.I,
)
_OFFICE_RE = re.compile(r"\bауп\b|офис|office|бухгалтер", re.I)
_JUNK_RE = re.compile(
    r"^\s*(?:(?:\(пусто\)|пусто|артикул|не определено|итого?|общий итог|наименование|"
    r"филиал|магазин|beeline|0|-|nan|none)\s*$|номенклатура\b)",
    re.I,
)
# Подточки одного магазина у Мечты/Билайна — отдельные складские места, а не
# другое написание: «… Приемка», «… Витрина», «… Брак», «… (Экспресс)».
# Если такое слово есть только у одного из двух названий — это разные точки.
_SUBPOINT_RE = re.compile(
    r"при[её]мка|витрина|транзит|брак|склад|каспи|dark|сервис|распродаж|б/у|уценка|"
    r"возврат|экспресс|www|пвз|опт",
    re.I,
)
# Слова, которые в названиях есть, но о городе ничего не говорят
_WORD_STOP = {
    "arena", "arena_s", "gulser", "mechta", "опио", "склад", "основной", "распродажа",
    "магазин", "пункт", "выдачи", "заказов", "интернет", "online", "retail", "new",
    "superprice", "суперпрайс", "улица", "проспект", "микрорайон", "строение", "здание",
    "мега", "mega", "mall", "плаза", "plaza", "центр", "керуен", "keruen",
}


def _norm(s: str) -> str:
    s = s.lower().replace("ё", "е").replace("www.mechta.kz", " www ")
    toks = [t for t in _TOKEN_RE.findall(s) if t not in _ADDR_STOP]
    return " ".join(toks)


def _own_words(a: str, b: str) -> list[str]:
    """Слова (от 4 букв) из нормализованного a, которых нет в b даже похожими."""
    bw = [w for w in b.split() if not w.isdigit()]
    return [
        w for w in a.split()
        if len(w) >= 4 and not w.isdigit() and not any(fuzz.ratio(w, x) >= 85 for x in bw)
    ]


def _digits(s: str) -> frozenset[str]:
    return frozenset(re.findall(r"\d+", s))


@dataclass
class ShopSuggestion:
    action: str  # new | merge | ignore
    confidence: str  # high | medium | none
    reason: str
    target: str | None = None  # для merge — имя существующего магазина
    candidates: list[dict] = field(default_factory=list)  # [{name, score, city}]
    region: str | None = None
    city: str | None = None
    type: str | None = None
    rm: str | None = None
    cm: str | None = None


def _top(c: Counter) -> tuple[str | None, float, int]:
    if not c:
        return None, 0.0, 0
    v, n = c.most_common(1)[0]
    tot = sum(c.values())
    return v, n / tot, tot


class ShopMatcher:
    """known — магазины из справочника: name, channel, region, city, type, rm, cm."""

    def __init__(self, known: list[dict]):
        self.known = known
        self.by_channel: dict[str, list[dict]] = defaultdict(list)
        for k in known:
            self.by_channel[k["channel"]].append(k)
        self._norm_by_channel = {
            ch: [_norm(k["name"]) for k in rows] for ch, rows in self.by_channel.items()
        }

        self.word_city: dict[str, Counter] = defaultdict(Counter)
        self.city_region: dict[str, Counter] = defaultdict(Counter)
        self.su_city: dict[str, Counter] = defaultdict(Counter)
        self.su_type: dict[str, Counter] = defaultdict(Counter)
        self.staff: dict[tuple, dict[str, Counter]] = defaultdict(
            lambda: {"rm": Counter(), "cm": Counter()}
        )
        for k in known:
            city = k["city"]
            if city:
                if k["region"]:
                    self.city_region[city][k["region"]] += 1
                self.word_city[city.lower()][city] += 3  # английское имя города
                for w in set(_WORD_RE.findall(k["name"].lower().replace("ё", "е"))):
                    if w not in _WORD_STOP:
                        self.word_city[w][city] += 1
            m = _SU_CODE_RE.match(k["name"]) if k["channel"] == "SU" else None
            if m:
                if city:
                    self.su_city[m.group(2)][city] += 1
                if k["type"]:
                    self.su_type[m.group(1)][k["type"]] += 1
            for role in ("rm", "cm"):
                if k.get(role):
                    self.staff[(k["channel"], city, k["type"])][role][k[role]] += 1
                    self.staff[(None, city, k["type"])][role][k[role]] += 1

    # ── город / тип / люди ──────────────────────────────────────────────

    def _city(self, name: str, channel: str) -> tuple[str | None, str, bool]:
        """→ (город, почему, уверенно)."""
        m = _SU_CODE_RE.match(name) if channel == "SU" else None
        if m:
            city, share, tot = _top(self.su_city.get(m.group(2), Counter()))
            if city and share >= 0.6:
                return city, f"код SU «{m.group(2)}» — {city}", share >= 0.8 and tot >= 3
        for w in _WORD_RE.findall(name.lower().replace("ё", "е")):
            if w in _WORD_STOP:
                continue
            city, share, tot = _top(self.word_city.get(w, Counter()))
            if city and tot >= 2 and (share >= 0.75 or (share >= 0.6 and tot >= 5)):
                return city, f"«{w}» — {city}", share >= 0.9 and tot >= 3
        return None, "город не узнан", False

    def _type(self, name: str, channel: str) -> tuple[str, str]:
        m = _SU_CODE_RE.match(name) if channel == "SU" else None
        if m:
            t, share, _ = _top(self.su_type.get(m.group(1), Counter()))
            if t and share >= 0.7:
                return t, f"код SU «{m.group(1)}…» — {t}"
        if _OFFICE_RE.search(name):
            return "Office", "офис"
        hit = _ONLINE_RE.search(name)
        if hit:
            return "Online", f"«{hit.group(0)}» — онлайн/склад"
        return "Retail", "розница"

    def _people(self, channel: str, city: str | None, type_: str) -> tuple[str | None, str | None]:
        if type_ != "Retail":
            return "Online", "Online"
        for key in ((channel, city, type_), (None, city, type_)):
            st = self.staff.get(key)
            if st and (st["rm"] or st["cm"]):
                return _top(st["rm"])[0], _top(st["cm"])[0]
        return None, None

    # ── главное ─────────────────────────────────────────────────────────

    def suggest(self, name: str, channel: str) -> ShopSuggestion:
        city, city_why, city_sure = self._city(name, channel)
        type_, type_why = self._type(name, channel)
        rm, cm = self._people(channel, city, type_)
        region = _top(self.city_region.get(city, Counter()))[0] if city else None

        # похожие существующие магазины того же канала
        cands: list[dict] = []
        pool = self._norm_by_channel.get(channel, [])
        if pool:
            q = _norm(name)
            dq = _digits(q)
            sub = {x.lower().replace("ё", "е") for x in _SUBPOINT_RE.findall(name)}
            for _, score, idx in process.extract(q, pool, scorer=fuzz.token_sort_ratio, limit=8):
                k = self.by_channel[channel][idx]
                ksub = {x.lower().replace("ё", "е") for x in _SUBPOINT_RE.findall(k["name"])}
                # другой номер дома/точки, другая подточка («Приемка», «Брак»)
                # или другой город — почти наверняка другой магазин
                if (_digits(pool[idx]) != dq or sub != ksub
                        or (city and k["city"] and k["city"] != city)):
                    score = min(score, 70.0)
                # у каждого есть своё слово, которого нет у другого («Амман» и
                # «Сыганак») — разные улицы, а не опечатка
                elif _own_words(q, pool[idx]) and _own_words(pool[idx], q):
                    score = min(score, 75.0)
                cands.append({"name": k["name"], "score": round(float(score), 1), "city": k["city"]})
            cands.sort(key=lambda c: -c["score"])
            cands = cands[:3]

        base = dict(candidates=cands, region=region, city=city, type=type_, rm=rm, cm=cm)
        best = cands[0] if cands else None

        if _JUNK_RE.match(name) and (best is None or best["score"] < 90):
            return ShopSuggestion(action="ignore", confidence="high",
                                  reason="похоже на служебную строку отчёта, а не магазин", **base)
        if best and best["score"] >= 78:
            return ShopSuggestion(
                action="merge",
                confidence="high" if best["score"] >= 90 else "medium",
                reason=f"похоже на «{best['name']}» ({best['score']:.0f}%)",
                target=best["name"],
                **base,
            )
        if city:
            sure = city_sure and region is not None
            return ShopSuggestion(action="new", confidence="high" if sure else "medium",
                                  reason=f"новый: {city_why}; {type_why}", **base)
        return ShopSuggestion(action="new", confidence="none",
                              reason=f"новый: {city_why}; {type_why}", **base)
