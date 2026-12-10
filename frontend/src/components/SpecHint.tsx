"use client";

import { Info } from "lucide-react";
import { SPEC_HINTS } from "@/lib/specHints";

/** Строка (характеристика) сравнения — из phone_spec_row. hint пусто — встроенное
 *  пояснение из lib/specHints; better — для новых числовых строк в «1 на 1». */
export type SpecRow = {
  key: string; label: string; label_kk?: string | null; hint?: string | null; hint_kk?: string | null;
  better?: "more" | "less" | ""; position?: number; active?: boolean;
};

const hintOf = (k: string, hint?: string | null) => hint?.trim() || SPEC_HINTS[k]?.ru || null;

/** Название строки сравнения; есть пояснение — с ⓘ, нажатие открывает/закрывает его. */
export function HintLabel({ k, label, hint, open, onToggle }: {
  k: string; label: string; hint?: string | null; open: boolean; onToggle: () => void;
}) {
  if (!hintOf(k, hint)) return <>{label}</>;
  return (
    <button onClick={onToggle} className={`inline-flex items-start gap-1 text-left ${open ? "text-indigo-400" : ""}`}>
      <span>{label}</span>
      <Info size={12} className="shrink-0 mt-[2px] opacity-70" />
    </button>
  );
}

/** Текст пояснения (что это и что сказать покупателю). */
export function HintText({ k, hint }: { k: string; hint?: string | null }) {
  const h = hintOf(k, hint);
  if (!h) return null;
  return (
    <div className="rounded-lg bg-indigo-500/10 px-3 py-2 text-[12px] leading-snug text-[var(--text)] whitespace-pre-line">{h}</div>
  );
}
