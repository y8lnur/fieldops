"""Подсказки для неизвестных девайсов: Short / Product / Color по похожим
названиям, которые уже есть в dim_devices.

Партнёры пишут одну и ту же модель по-разному:
  «Телефон сотовый NOVA 600 (8/256GB) Midnight Black»  (MM)
  «Смартфон GSM NOVA 600 8/256Gb Бежевый»              (TD)
  «Nova 600 8/256GB Black»                             (EV)
Почти всегда новое название — это уже известная модель в новом написании.
Ищем ближайшие известные названия по общим словам (редкие слова весят больше
частых — «midnight» есть у сотни моделей, «z9c» у десятка) и берём их Short.

Уверенность «high» ставим только когда совпадает «паспорт» модели — номера
модели (600, z5e, watch2i…) и приставки (pro / lite / s…) — и объём памяти.
Иначе «600» легко уехал бы в «600 Pro», новая «Z5e s» — в старую «Z5b»,
а «Z8d 256» — в «Z8d 128». Такие строки уходят на ручной выбор.
"""
from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field

# Слова, которые ничего не говорят о модели
_STOP = {
    "смартфон", "телефон", "сотовый", "gsm", "nova", "5g", "4g", "lte", "nfc",
    "для", "телефона", "шт", "gb", "гб", "tb", "тб", "ct", "and", "с", "и",
    "мобильный", "смарт", "mpx", "mah", "wifi", "wi", "fi", "dos",
}
# Приставки, которые делают из модели другую модель
MODIFIERS = {"pro", "lite", "plus", "max", "ultra", "s", "se", "mini", "prime", "flip"}
# Объёмы памяти — не номер модели
_MEMORY = {"1", "2", "3", "4", "6", "8", "12", "16", "32", "64", "128", "256", "512", "1024"}
# Артикул вида 5504ADGF / 5301AUCR — у каждого цвета свой, модель не определяет
_ARTICLE_RE = re.compile(r"^\d{4}[a-z]{3,5}$")
_MIXED_RE = re.compile(r"^(?=.*[a-z])(?=.*\d)[a-z0-9]+$")
# Заводской код (wb11, me00, b19, lctws005) — буквы и минимум две цифры
_CODE_RE = re.compile(r"^[a-z]{1,5}\d{2,}[a-z]?\d*$")
# «Prime 7», «Watch 4», «PrimeBook X 16», «GS 3» — номер модели отдельным
# словом; склеиваем, иначе «7» неотличимо от объёма памяти
_JOIN_RE = re.compile(
    r"\b(prime|watch|band|pad|z|v|gs|earbuds)\s+(\d{1,2}[a-z]?)(?![0-9a-z/+])"
)

# Цвет из названия → канонический цвет справочника. Порядок важен: сначала
# составные («titanium silver» → Silver, а не Black от «titanium black»).
_COLOR_WORDS: list[tuple[str, str]] = [
    ("cyan lake", "Cyan Lake"),
    ("midnight black", "Black"), ("titanium black", "Black"),
    ("titanium silver", "Silver"), ("moonlight white", "White"),
    ("golden white", "White"), ("space gray", "Grey"), ("space grey", "Grey"),
    ("космический серый", "Grey"), ("light blue", "Blue"), ("ocean blue", "Blue"),
    ("ocean cyan", "Cyan"), ("starry purple", "Purple"), ("desert gold", "Gold"),
    ("rose gold", "Gold"), ("emerald green", "Green"), ("forest green", "Green"),
    ("sunrise orange", "Orange"),
    ("black", "Black"), ("черный", "Black"),
    ("white", "White"), ("белый", "White"), ("бежевый", "White"), ("beige", "White"),
    ("green", "Green"), ("зеленый", "Green"),
    ("blue", "Blue"), ("синий", "Blue"), ("голубой", "Blue"),
    ("silver", "Silver"), ("серебристый", "Silver"),
    ("grey", "Grey"), ("gray", "Grey"), ("серый", "Grey"),
    ("orange", "Orange"), ("оранжевый", "Orange"),
    ("cyan", "Cyan"), ("бирюзовый", "Cyan"),
    ("gold", "Gold"), ("золотой", "Gold"), ("золотистый", "Gold"),
    ("purple", "Purple"), ("фиолетовый", "Purple"), ("violet", "Violet"),
    ("brown", "Brown"), ("коричневый", "Brown"),
    ("pink", "Pink"), ("розовый", "Pink"), ("red", "Red"), ("красный", "Red"),
]
_COLOR_TOKENS = {w for phrase, _ in _COLOR_WORDS for w in phrase.split()}

# Порог похожести для «high» (подобран на боевом dim_devices, см. evaluate())
HIGH_SIM = 0.45
TOP_K = 5


def _norm(s: str) -> str:
    s = str(s).lower().replace("ё", "е")
    s = re.sub(r",?\s*шт\.?\s*$", "", s)
    # TD: «4/64/6.9/13» = ОЗУ/ПЗУ/диагональ/камера — хвост отрезаем, иначе
    # «13» (Мп) выглядит как номер модели
    s = re.sub(r"\b(\d+/\d+)/\d+(?:\.\d+)?/\d+\b", r"\1", s)
    # «8/256gb», «12gb», «1tb» → голые числа
    s = re.sub(r"(\d)\s*(gb|гб)\b", r"\1", s)
    s = re.sub(r"(\d)\s*(tb|тб)\b", lambda m: str(int(m.group(1)) * 1024), s)
    return _JOIN_RE.sub(r"\1\2", s)


def tokens(name: str) -> set[str]:
    """Слова названия без мусора. Дробные числа (6.61 — диагональ) отбрасываем."""
    out = set()
    for t in re.split(r"[^0-9a-zа-я.]+", _norm(name)):
        t = t.strip(".")
        if t and t not in _STOP and "." not in t:
            out.add(t)
    return out


def _model_numbers(toks: set[str]) -> frozenset[str]:
    """Номера модели: z9c, watch2i, me00, 600 — без памяти и артикулов."""
    out = set()
    for t in toks:
        if _ARTICLE_RE.match(t):
            continue
        if _MIXED_RE.match(t):
            out.add(t)
        elif t.isdigit() and t not in _MEMORY and 2 <= len(t) <= 4 and int(t) >= 10:
            out.add(t)
    return frozenset(out)


def passport(toks: set[str]) -> tuple[frozenset[str], frozenset[str]]:
    return _model_numbers(toks), frozenset(toks & MODIFIERS)


def same_model(a: tuple, b: tuple) -> bool:
    """Одна ли модель. Приставки — строго одинаковые (600 ≠ 600 Pro). Номера
    тоже, кроме заводских кодов вроде WB11 / ME00 / B19: их пишут не все
    партнёры, поэтому «Watch 2i (LWS-WB11)» и «Choice Watch 2i» — одна модель.
    А вот «z5» лишним кодом не считается: Z5 Lite ≠ Headphones Lite ME00."""
    (na, ma), (nb, mb) = a, b
    if ma != mb or not (na or nb):
        return False
    return all(_CODE_RE.match(t) for t in na ^ nb)


def memory_of(toks: set[str]) -> tuple[str | None, frozenset[str]]:
    """Память из названия: (ПЗУ, набор ОЗУ). «8/256» → ('256', {'8'})."""
    nums = [int(t) for t in toks if t.isdigit() and t in _MEMORY]
    rom = [n for n in nums if n >= 32]
    ram = frozenset(str(n) for n in nums if n < 32)
    return (str(max(rom)) if rom else None), ram


def _mem_ok(a: tuple, b: tuple) -> bool:
    """Совместима ли память: ПЗУ и ОЗУ сравниваем, только если указаны у обоих."""
    if a[0] and b[0] and a[0] != b[0]:
        return False
    if a[1] and b[1] and a[1] != b[1]:
        return False
    return True


def _swap_memory(short: str, old: tuple, new: tuple) -> str | None:
    """«Z8d 128» для 256 ГБ → «Z8d 256». None, если память в Short не зашита."""
    pairs = [(old[0], new[0])]
    if len(old[1]) == 1 and len(new[1]) == 1:
        pairs.append((next(iter(old[1])), next(iter(new[1]))))
    parts = short.split()
    for o, n in pairs:
        if not o or not n or o == n:
            continue
        for i, p in enumerate(parts):
            if o in p.split("/"):
                parts[i] = "/".join(n if x == o else x for x in p.split("/"))
                return " ".join(parts)
    return None


def color_of(name: str) -> str | None:
    s = _norm(name)
    for phrase, canon in _COLOR_WORDS:
        if re.search(r"(?<![a-zа-я])" + re.escape(phrase) + r"(?![a-zа-я])", s):
            return canon
    return None


@dataclass
class Known:
    model: str
    short: str
    product: str | None
    toks: set[str] = field(default_factory=set)
    pas: tuple = (frozenset(), frozenset())
    mem: tuple = (None, frozenset())


@dataclass
class Suggestion:
    device_name: str
    short: str | None
    product: str | None
    color: str
    confidence: str  # high | medium | none
    reason: str
    group_key: str  # одинаковый паспорт → одна модель, можно проставить разом
    neighbors: list[dict]
    # Short-образец при подстановке памяти (Z8d 128 → Z8d 256): серию и
    # прайс-бенд нового Short разумно взять у него
    base_short: str | None = None


class DeviceMatcher:
    def __init__(self, known_rows: list[dict]):
        self.known: list[Known] = []
        for r in known_rows:
            short = r.get("short")
            if not isinstance(short, str) or not short.strip():
                continue
            tk = tokens(r["model"])
            self.known.append(
                Known(
                    model=r["model"],
                    short=short.strip(),
                    product=r.get("product") if isinstance(r.get("product"), str) else None,
                    toks=tk,
                    pas=passport(tk),
                    mem=memory_of(tk),
                )
            )
        df: Counter[str] = Counter()
        for k in self.known:
            df.update(k.toks)
        n = max(len(self.known), 1)
        self.idf = {t: math.log((n + 1) / (c + 1)) + 1 for t, c in df.items()}
        self._default_idf = math.log(n + 1) + 1
        # Обратный индекс: слово → строки, чтобы не сравнивать со всеми 1.7k
        self.by_token: dict[str, list[int]] = defaultdict(list)
        for i, k in enumerate(self.known):
            for t in k.toks:
                self.by_token[t].append(i)

    def _w(self, t: str) -> float:
        w = self.idf.get(t, self._default_idf)
        return w * 0.3 if t in _COLOR_TOKENS else w

    def _sim(self, a: set[str], b: set[str]) -> float:
        inter = sum(self._w(t) for t in a & b)
        union = sum(self._w(t) for t in a | b)
        return inter / union if union else 0.0

    def suggest(self, name: str, exclude_model: str | None = None) -> Suggestion:
        tk = tokens(name)
        pas = passport(tk)
        mem = memory_of(tk)
        color = color_of(name) or "-"
        group_key = " ".join(sorted(pas[0] | pas[1])) or name

        scored = []
        for i in {i for t in tk for i in self.by_token.get(t, [])}:
            k = self.known[i]
            if exclude_model is not None and k.model == exclude_model:
                continue
            scored.append((self._sim(tk, k.toks), k))
        scored.sort(key=lambda x: -x[0])
        neighbors = [
            {"model": k.model, "short": k.short, "product": k.product, "sim": round(s, 2)}
            for s, k in scored[:3]
        ]

        if not scored or scored[0][0] < 0.15:
            return Suggestion(name, None, None, color, "none",
                              "нет похожих названий", group_key, neighbors)

        same = [(s, k) for s, k in scored[:40] if same_model(pas, k.pas)]
        if not same:
            # Паспорт не совпал ни с кем — вероятно, новая модель. Product
            # угадываем по соседям (наушники останутся наушниками), Short не даём.
            product = Counter(k.product for _, k in scored[:TOP_K]).most_common(1)[0][0]
            return Suggestion(name, None, product, color, "none",
                              "новая модель — такой ещё нет в справочнике",
                              group_key, neighbors)

        # Ноутбуки отличаются конфигурацией (артикул 5301AHHM vs AHHP),
        # которую по словам не поймать — только ручная проверка
        laptop = same[0][1].product == "PC"
        # Short часто зашивает память (Z7c 128 / Z7c 256)
        same_mem = [(s, k) for s, k in same if _mem_ok(mem, k.mem)]
        if not same_mem:
            k0 = same[0][1]
            swapped = _swap_memory(k0.short, k0.mem, mem)
            if swapped:
                return Suggestion(name, swapped, k0.product, color, "medium",
                                  f"новый объём памяти у {k0.short} — проверьте Short",
                                  group_key, neighbors, base_short=k0.short)
            same_mem = same  # память в Short не зашита — подходит любой

        votes: Counter[str] = Counter()
        spelling: dict[str, Counter] = defaultdict(Counter)
        for s, k in same_mem[:TOP_K]:
            # «H200 Lite» и «H200 lite» — один Short в разном регистре
            votes[k.short.lower()] += s
            spelling[k.short.lower()][k.short] += 1
        key, w = votes.most_common(1)[0]
        short = spelling[key].most_common(1)[0][0]
        share = w / sum(votes.values())
        product = Counter(
            k.product for _, k in same_mem if k.short.lower() == key
        ).most_common(1)[0][0]

        if same_mem[0][0] >= HIGH_SIM and share >= 0.6 and not laptop:
            return Suggestion(name, short, product, color, "high",
                              "та же модель уже есть в справочнике", group_key, neighbors)
        reason = (
            "ноутбук — сверьте конфигурацию" if laptop
            else "у этой модели в справочнике разные Short" if share < 0.6
            else "модель найдена, но написание сильно отличается"
        )
        return Suggestion(name, short, product, color, "medium", reason,
                          group_key, neighbors)


def evaluate(known_rows: list[dict], hidden_models: int = 150) -> dict:
    """Проверка на самом справочнике.
    1) Прячем строку и угадываем её Short (регистр не важен).
    2) «Новая модель»: прячем Short целиком — «high» почти не должно быть."""
    m = DeviceMatcher(known_rows)
    res: Counter[str] = Counter()
    for k in m.known:
        s = m.suggest(k.model, exclude_model=k.model)
        res[s.confidence] += 1
        res[s.confidence + "_ok"] += (s.short or "").lower() == k.short.lower()

    by_short: dict[str, list[dict]] = defaultdict(list)
    for r in known_rows:
        if isinstance(r.get("short"), str):
            by_short[r["short"].lower()].append(r)
    for short in sorted(by_short)[:hidden_models]:
        sub = DeviceMatcher([r for r in known_rows
                             if not isinstance(r.get("short"), str)
                             or r["short"].lower() != short])
        for r in by_short[short][:2]:
            res["hidden_total"] += 1
            res["hidden_high"] += sub.suggest(r["model"]).confidence == "high"
    return dict(res)
