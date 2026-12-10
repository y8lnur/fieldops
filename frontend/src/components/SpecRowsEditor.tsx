"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { api } from "@/lib/api";
import { Modal } from "@/components/Modal";
import { SPEC_HINTS } from "@/lib/specHints";
import type { SpecRow } from "@/components/SpecHint";

const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]";
const BETTER: { v: SpecRow["better"]; label: string }[] = [
  { v: "", label: "не сравнивать" }, { v: "more", label: "больше — лучше" }, { v: "less", label: "меньше — лучше" },
];
// у этих строк своя логика сравнения в «1 на 1» (PhoneDuel.judge)
const BUILT_IN = new Set(["memory", "rrp", "display", "back_camera", "front_camera", "nfc", "stereo", "fingerprint", "battery", "charger"]);

/** Характеристики сравнения: добавить, переименовать, пояснение рус/каз, порядок, скрыть. */
export function SpecRowsEditor({ rows, onClose, onSaved }: { rows: SpecRow[]; onClose: () => void; onSaved: () => void }) {
  const [list, setList] = useState<SpecRow[]>(rows);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Set<string>>(new Set());

  const patch = (key: string, p: Partial<SpecRow>) => {
    setList((l) => l.map((r) => (r.key === key ? { ...r, ...p } : r)));
    setDirty((d) => new Set(d).add(key));
  };
  function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    // порядок по десяткам — пересчитываем у всех, сохраняются изменённые
    const d = new Set(dirty);
    next.forEach((r, k) => { if (r.position !== (k + 1) * 10) { r.position = (k + 1) * 10; d.add(r.key); } });
    setList(next.map((r) => ({ ...r })));
    setDirty(d);
  }
  const body = (r: SpecRow) => ({
    label: r.label, label_kk: r.label_kk ?? null, hint: r.hint ?? null, hint_kk: r.hint_kk ?? null,
    better: r.better ?? "", position: r.position ?? null, active: r.active ?? true,
  });

  async function save() {
    if (list.some((r) => !r.label.trim())) { setErr("У строки нет названия"); return; }
    setBusy(true);
    setErr(null);
    try {
      for (const r of list.filter((x) => dirty.has(x.key))) {
        if (r.key.startsWith("new:")) await api("/api/compare/rows", { method: "POST", body: body(r) });
        else await api(`/api/compare/rows/${encodeURIComponent(r.key)}`, { method: "PUT", body: body(r) });
      }
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function add() {
    const key = `new:${Date.now()}`;
    const pos = ((list[list.length - 1]?.position ?? 0) + 10);
    setList((l) => [...l, { key, label: "", active: true, better: "", position: pos }]);
    setDirty((d) => new Set(d).add(key));
    setOpen(key);
  }

  return (
    <Modal onClose={onClose}>
      <div className="w-full max-w-2xl rounded-xl bg-[var(--surface)] border border-[var(--border)] p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-base font-semibold text-[var(--text)]">Характеристики</h2>
          <button onClick={onClose} className="p-1 text-[var(--text-subtle)] hover:text-[var(--text)]" aria-label="Закрыть"><X size={18} /></button>
        </div>
        <p className="text-xs text-[var(--text-muted)]">
          Строки сравнения по порядку. Скрытая строка не видна промоутерам.
          Нажмите на строку, чтобы изменить название, пояснение и как её сравнивать.
        </p>
        <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
          {list.map((r, i) => (
            <div key={r.key} className={r.active === false ? "opacity-60" : ""}>
              <div className="flex items-center gap-2 px-2 py-1.5">
                <div className="flex flex-col">
                  <button onClick={() => move(i, -1)} className="text-[var(--text-subtle)] hover:text-[var(--text)]" aria-label="Выше"><ArrowUp size={13} /></button>
                  <button onClick={() => move(i, 1)} className="text-[var(--text-subtle)] hover:text-[var(--text)]" aria-label="Ниже"><ArrowDown size={13} /></button>
                </div>
                <button onClick={() => setOpen(open === r.key ? null : r.key)} className="flex-1 text-left text-sm text-[var(--text)]">
                  {r.label || <span className="text-[var(--text-subtle)]">Новая строка</span>}
                  {r.active === false && <span className="ml-2 text-[11px] text-[var(--text-subtle)]">скрыта</span>}
                </button>
                <label className="flex items-center gap-1 text-xs text-[var(--text-muted)]">
                  <input type="checkbox" checked={r.active !== false} onChange={(e) => patch(r.key, { active: e.target.checked })} /> показывать
                </label>
              </div>
              {open === r.key && (
                <div className="px-3 pb-3 space-y-2">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="block text-xs text-[var(--text-subtle)]">Название
                      <input value={r.label} onChange={(e) => patch(r.key, { label: e.target.value })} className={input} />
                    </label>
                    <label className="block text-xs text-[var(--text-subtle)]">Название (қаз)
                      <input value={r.label_kk ?? ""} onChange={(e) => patch(r.key, { label_kk: e.target.value })} className={input} />
                    </label>
                  </div>
                  <label className="block text-xs text-[var(--text-subtle)]">Пояснение — что это и что сказать покупателю
                    <textarea rows={3} value={r.hint ?? ""} onChange={(e) => patch(r.key, { hint: e.target.value })}
                              placeholder={SPEC_HINTS[r.key]?.ru ?? ""} className={`${input} resize-y`} />
                  </label>
                  <label className="block text-xs text-[var(--text-subtle)]">Пояснение (қаз)
                    <textarea rows={2} value={r.hint_kk ?? ""} onChange={(e) => patch(r.key, { hint_kk: e.target.value })}
                              placeholder={SPEC_HINTS[r.key]?.kk ?? ""} className={`${input} resize-y`} />
                  </label>
                  {SPEC_HINTS[r.key] && !r.hint && (
                    <div className="text-[11px] text-[var(--text-subtle)]">Сейчас показывается стандартное пояснение (серым в поле). Впишите своё, чтобы заменить.</div>
                  )}
                    <label className="block text-xs text-[var(--text-subtle)]">Сравнение в «1 на 1»
                      {BUILT_IN.has(r.key) ? (
                        <div className="py-1.5 text-sm text-[var(--text-muted)]">автоматически (встроено)</div>
                      ) : (
                        <select value={r.better ?? ""} onChange={(e) => patch(r.key, { better: e.target.value as SpecRow["better"] })} className={input}>
                          {BETTER.map((b) => <option key={b.v} value={b.v}>{b.label}</option>)}
                        </select>
                      )}
                    </label>
                </div>
              )}
            </div>
          ))}
        </div>
        <button onClick={add} className="inline-flex items-center gap-1.5 text-sm text-indigo-400">
          <Plus size={15} /> Добавить характеристику
        </button>
        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-[var(--text-muted)]">Отмена</button>
          <button onClick={() => void save()} disabled={busy || dirty.size === 0}
                  className="rounded-lg bg-indigo-500 text-white px-4 py-1.5 text-sm disabled:opacity-50">
            Сохранить
          </button>
        </div>
      </div>
    </Modal>
  );
}
