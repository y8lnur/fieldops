"use client";

/** Язык интерфейса промоутера (ru | kk). Хранится на устройстве (localStorage).
 *  Перевод — на лету: KkTranslator заменяет русские строки в DOM по словарю
 *  lib/kk.ts и следит за изменениями (MutationObserver). Оригинал храним, чтобы
 *  React дальше спокойно обновлял текст — мы переводим каждое новое значение. */

import { useEffect, useState } from "react";
import { kkTranslate } from "@/lib/kk";
import { enTranslate } from "@/lib/en";

/** en — только админам (переключатель ENG показывается лишь им). */
export type Lang = "ru" | "kk" | "en";
const KEY = "nova-lang";

export function getLang(): Lang {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === "kk" || v === "en" ? v : "ru";
  } catch {
    return "ru";
  }
}

// Словарь текущего языка (kk — казахский, en — английский).
let translate: (s: string) => string | null = kkTranslate;

export function setLang(l: Lang) {
  try {
    window.localStorage.setItem(KEY, l);
  } catch {
    /* приватный режим — язык не запомнится */
  }
  window.location.reload();
}

export function useLang(): Lang {
  const [l, setL] = useState<Lang>("ru");
  useEffect(() => setL(getLang()), []);
  return l;
}

const ATTRS = ["placeholder", "title", "aria-label"];

function translateNode(n: Node) {
  if (n.nodeType === Node.TEXT_NODE) {
    const p = n.parentElement;
    if (!p || p.closest("script,style,textarea,[data-no-translate]")) return;
    const v = n.nodeValue ?? "";
    const tr = translate(v);
    if (tr !== null && tr !== v.trim()) {
      const lead = v.match(/^\s*/)?.[0] ?? "";
      const trail = v.match(/\s*$/)?.[0] ?? "";
      n.nodeValue = lead + tr + trail;
    }
    return;
  }
  if (n.nodeType !== Node.ELEMENT_NODE) return;
  const el = n as Element;
  if (el.closest("[data-no-translate]")) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v) {
      const tr = translate(v);
      if (tr !== null && tr !== v) el.setAttribute(a, tr);
    }
  }
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let c: Node | null = w.nextNode();
  while (c) {
    if (c.nodeType === Node.TEXT_NODE) translateNode(c);
    else {
      const e = c as Element;
      for (const a of ATTRS) {
        const v = e.getAttribute(a);
        if (v) {
          const tr = translate(v);
          if (tr !== null && tr !== v) e.setAttribute(a, tr);
        }
      }
    }
    c = w.nextNode();
  }
}

/** Монтируется в layout промоутера и на странице входа. */
export function KkTranslator() {
  const lang = useLang();
  useEffect(() => {
    if (lang === "ru") return;
    translate = lang === "en" ? enTranslate : kkTranslate;
    document.documentElement.lang = lang;
    translateNode(document.body);
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "characterData") translateNode(m.target);
        else if (m.type === "attributes") translateNode(m.target);
        else m.addedNodes.forEach(translateNode);
      }
    });
    obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    return () => obs.disconnect();
  }, [lang]);
  return null;
}

/** Переключатель «Русский / Қазақша» (+ «English» — только админам: withEn). */
export function LangSwitch({ className = "", withEn = false }: { className?: string; withEn?: boolean }) {
  const lang = useLang();
  const langs: Lang[] = withEn ? ["ru", "kk", "en"] : ["ru", "kk"];
  const label: Record<Lang, string> = { ru: "Русский", kk: "Қазақша", en: "English" };
  return (
    <div className={`inline-flex rounded-lg bg-[var(--surface-2)] p-0.5 text-xs ${className}`} data-no-translate>
      {langs.map((l) => (
        <button key={l} type="button" onClick={() => lang !== l && setLang(l)}
                className={`rounded-md px-2.5 py-1 font-medium ${lang === l ? "bg-[var(--bg-elevated)] text-[var(--text)] shadow-sm" : "text-[var(--text-muted)]"}`}>
          {label[l]}
        </button>
      ))}
    </div>
  );
}
