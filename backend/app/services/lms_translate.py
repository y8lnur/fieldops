"""Машинный перевод уроков RU → KK (кнопка «Перевести на казахский» в редакторе).

Переводим только тексты: структура (id блоков/вариантов, файлы, правильные
ответы) копируется как есть — поэтому тест с переводом проверяется той же формой.
Движок: Claude, если в deploy/.env есть ANTHROPIC_API_KEY, иначе бесплатный
Google Переводчик (без ключа; переводит дословнее — тренер проверяет текст).
"""
from __future__ import annotations

import json
import os
from typing import Any

from fastapi import HTTPException

MODEL = "claude-opus-5-5"
TEXT_KEYS = {"title", "text", "caption", "question", "explain", "label", "body", "description",
             "cells"}  # cells — ячейки блока «Таблица»

SYSTEM = (
    "Ты переводишь учебные материалы для промоутеров магазинов электроники NOVA "
    "в Казахстане с русского на казахский язык. Пиши естественным современным "
    "казахским, как говорят продавцы-консультанты. Названия моделей, брендов, "
    "единицы измерения, цифры и технические термины (Bluetooth, AMOLED, мАч → mAh) "
    "оставляй как в оригинале. Сохраняй переносы строк и markdown. "
    "Верни ровно столько строк, сколько получил, в том же порядке."
)


def _collect(node: Any, out: list[str], key: str | None = None) -> None:
    if isinstance(node, dict):
        for k, v in node.items():
            _collect(v, out, k)
    elif isinstance(node, list):
        for v in node:
            _collect(v, out, key)
    elif isinstance(node, str) and key in TEXT_KEYS and node.strip():
        out.append(node)


def _replace(node: Any, it, key: str | None = None) -> Any:
    if isinstance(node, dict):
        return {k: _replace(v, it, k) for k, v in node.items()}
    if isinstance(node, list):
        return [_replace(v, it, key) for v in node]
    if isinstance(node, str) and key in TEXT_KEYS and node.strip():
        return next(it)
    return node


def translate_tree(data: Any) -> Any:
    """Копия data, где все текстовые поля (TEXT_KEYS) переведены на казахский.
    С ключом ANTHROPIC_API_KEY — Claude (лучше держит контекст и термины),
    без ключа — бесплатный Google Переводчик."""
    texts: list[str] = []
    _collect(data, texts)
    if not texts:
        return data
    out = _claude(texts) if os.environ.get("ANTHROPIC_API_KEY") else _google(texts)
    return _replace(data, iter(out))


# 25.11.2026: старый адрес (translate_a/single, client=gtx) отвечает 429 всем подряд,
# рабочий — clients5 (client=dict-chrome-ex): POST, несколько строк q за запрос.
GOOGLE_URL = "https://clients5.google.com/translate_a/t"
GOOGLE_URL_OLD = "https://translate.googleapis.com/translate_a/single"
_GOOGLE_MAX = 4000  # символов на запрос; длинный текст режем по абзацам
_UA = {"User-Agent": "Mozilla/5.0"}


# Названия, которые Google норовит перевести («FieldOps» → «NOVA командасы»):
# прячем в слово-заглушку, казахские окончания к нему (-ге, -де) сохраняются.
_KEEP = {"FieldOps": "ZQX1"}  # «NOVATEAMX» Google иногда коверкал, бессмысленное ZQX1 — нет


def _hide(t: str) -> str:
    for name, tok in _KEEP.items():
        t = t.replace(name, tok)
    return t


def _show(t: str) -> str:
    for name, tok in _KEEP.items():
        t = t.replace(tok, name)
    return t


def _clients5(s: "requests.Session", texts: list[str]) -> list[str] | None:
    try:
        r = s.post(GOOGLE_URL, params={"client": "dict-chrome-ex", "sl": "ru", "tl": "kk"},
                   data={"q": [_hide(t) for t in texts]}, headers=_UA, timeout=30)
        r.raise_for_status()
        out = r.json()
    except Exception:  # noqa: BLE001
        return None
    if isinstance(out, list) and len(out) == len(texts) and all(isinstance(x, str) for x in out):
        return [_show(x) for x in out]
    return None


def _google_batch(s: "requests.Session", texts: list[str]) -> list[str]:
    """Пачка строк одним запросом (новый адрес). Google изредка отдаёт пустую строку
    (25.11: «Обучение N600» → «») — такие переспрашиваем по одной; не вышло — старый адрес."""
    out = _clients5(s, texts)
    if out is not None:
        for i, (src, tr) in enumerate(zip(texts, out)):
            for _ in range(2):
                if tr.strip() or not src.strip():
                    break
                tr = (_clients5(s, [src]) or [""])[0]
            out[i] = tr
        if all(tr.strip() or not src.strip() for src, tr in zip(texts, out)):
            return out
    res = []
    for t in texts:
        r = s.get(GOOGLE_URL_OLD, params={"client": "gtx", "sl": "ru", "tl": "kk", "dt": "t",
                                          "q": _hide(t)}, headers=_UA, timeout=20)
        r.raise_for_status()
        res.append(_show("".join(seg[0] for seg in r.json()[0] if seg and seg[0])))
    return res


def _google(texts: list[str]) -> list[str]:
    import requests

    # длинные тексты — на абзацы; помним, как собрать обратно
    parts: list[str] = []
    plan: list[list[int]] = []
    for t in texts:
        chunks = [t] if len(t) <= _GOOGLE_MAX else t.split("\n\n")
        idx = []
        for c in chunks:
            idx.append(len(parts))
            parts.append(c)
        plan.append(idx)
    done: list[str] = [""] * len(parts)
    try:
        with requests.Session() as s:
            batch: list[int] = []
            size = 0
            for i, c in enumerate(parts + [None]):  # None — сигнал «отправить остаток»
                if c is not None and not c.strip():
                    done[i] = c
                    continue
                if batch and (c is None or size + len(c) > _GOOGLE_MAX):
                    for j, tr in zip(batch, _google_batch(s, [parts[j] for j in batch])):
                        done[j] = tr
                    batch, size = [], 0
                if c is not None:
                    batch.append(i)
                    size += len(c)
    except (requests.RequestException, ValueError, IndexError, TypeError) as e:
        raise HTTPException(502, "Сервис перевода недоступен, попробуйте ещё раз") from e
    return ["\n\n".join(done[j] for j in idx) for idx in plan]


def _claude(texts: list[str]) -> list[str]:
    import anthropic

    client = anthropic.Anthropic()
    try:
        r = client.beta.messages.create(
            model=MODEL,
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={
                "effort": "low",
                "format": {
                    "type": "json_schema",
                    "schema": {
                        "type": "object",
                        "properties": {"t": {"type": "array", "items": {"type": "string"}}},
                        "required": ["t"],
                        "additionalProperties": False,
                    },
                },
            },
            system=SYSTEM,
            messages=[{"role": "user", "content": json.dumps({"t": texts}, ensure_ascii=False)}],
        )
    except anthropic.APIStatusError as e:
        raise HTTPException(502, f"Сервис перевода ответил ошибкой {e.status_code}") from e
    except anthropic.APIConnectionError as e:
        raise HTTPException(502, "Сервис перевода недоступен, попробуйте ещё раз") from e
    if r.stop_reason in ("refusal", "max_tokens"):
        raise HTTPException(502, "Перевод не получился — урок слишком большой или отклонён")
    raw = next((b.text for b in r.content if b.type == "text"), "")
    try:
        out = json.loads(raw)["t"]
    except (ValueError, KeyError, TypeError) as e:
        raise HTTPException(502, "Сервис перевода вернул неожиданный ответ") from e
    if len(out) != len(texts):
        raise HTTPException(502, "Перевод вернул не все строки, попробуйте ещё раз")
    return out
