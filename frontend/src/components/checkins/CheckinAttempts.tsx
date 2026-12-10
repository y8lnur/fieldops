"use client";

import { useEffect, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { api } from "@/lib/api";

/** Журнал попыток отметки (19.11.2026): каждое нажатие «Отметиться/Завершить»
 *  с телефона — успешное, сорвавшееся, отменённое или брошенное. Ответ на
 *  «не смог отметиться»: была ли попытка, на каком шаге сорвалась, была ли сеть. */

type Row = {
  id: number;
  started_at: string;
  name: string | null;
  who: string;
  shop: string | null;
  city: string | null;
  action: "checkin" | "checkout";
  result: "ok" | "fail" | "cancel" | "abandon";
  stage: string;
  error: string | null;
  duration_ms: number | null;
  net_online: boolean | null;
  net_type: string | null;
  net_kind: string | null;
  net_drops: number | null;
  retries: number | null;
  geo_ms: number | null;
  geo_accuracy: number | null;
  device: string | null;
};
type Out = { rows: Row[]; truncated: boolean };

const iso = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const hm = (s: string) => new Date(s).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dm = (s: string) => new Date(s).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
const sec = (ms: number | null) => (ms == null ? "—" : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} с`);

const RESULT: Record<Row["result"], { label: string; cls: string }> = {
  ok: { label: "отметился", cls: "bg-emerald-500/15 text-emerald-500" },
  fail: { label: "сорвалось", cls: "bg-rose-500/15 text-rose-500" },
  cancel: { label: "отменил", cls: "bg-amber-500/15 text-amber-500" },
  abandon: { label: "бросил", cls: "bg-slate-500/20 text-[var(--text-muted)]" },
};
const STAGE: Record<string, string> = {
  start: "нажал кнопку",
  challenge: "получение кода",
  camera: "камера",
  geo: "геолокация",
  upload: "отправка",
  done: "готово",
};
const WHO: Record<string, string> = { promoter: "промоутер", RM: "РМ", BA: "БА", TRAINER: "тренер", KAM: "KAM", staff: "сотрудник" };

export function CheckinAttempts({ onClose }: { onClose: () => void }) {
  const [from, setFrom] = useState(iso(new Date()));
  const [to, setTo] = useState(iso(new Date()));
  const [result, setResult] = useState("");
  const [q, setQ] = useState("");
  const [d, setD] = useState<Out | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setD(null);
      setErr(null);
      const p = new URLSearchParams({ date_from: from, date_to: to });
      if (result) p.set("result", result);
      if (q.trim()) p.set("q", q.trim());
      api<Out>(`/api/admin/checkin-attempts?${p}`).then(setD).catch((e) => setErr(e.message));
    }, 300);
    return () => clearTimeout(t);
  }, [from, to, result, q]);

  const rows = useMemo(() => d?.rows ?? [], [d]);
  const tot = useMemo(() => {
    const c = { all: rows.length, ok: 0, fail: 0, cancel: 0, abandon: 0 };
    rows.forEach((r) => { c[r.result] += 1; });
    return c;
  }, [rows]);
  // По людям: у кого больше всего несостоявшихся попыток
  const people = useMemo(() => {
    const m = new Map<string, { name: string; who: string; all: number; ok: number; bad: number; noNet: number }>();
    rows.forEach((r) => {
      const k = `${r.name}|${r.who}`;
      const v = m.get(k) ?? { name: r.name ?? "—", who: r.who, all: 0, ok: 0, bad: 0, noNet: 0 };
      v.all += 1;
      if (r.result === "ok") v.ok += 1;
      else v.bad += 1;
      if (r.result !== "ok" && (r.net_online === false || (r.net_drops ?? 0) > 0)) v.noNet += 1;
      m.set(k, v);
    });
    return [...m.values()].filter((v) => v.bad > 0).sort((a, b) => b.bad - a.bad).slice(0, 15);
  }, [rows]);

  const sameDay = from === to;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-5xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-4 sm:p-5 space-y-4"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-base font-semibold text-[var(--text)]">Попытки отметки</div>
            <div className="text-xs text-[var(--text-subtle)] mt-0.5 max-w-2xl">
              Каждое нажатие «Отметиться» / «Завершить» с телефона: прошла ли отметка, на каком шаге сорвалась,
              была ли сеть. Если человек говорит «не смог отметиться», а попытки нет — он не пытался.
              Журнал ведётся с 19.11.2026.
            </div>
          </div>
          <button onClick={onClose} className="p-1 text-[var(--text-subtle)] hover:text-[var(--text)]"><X size={18} /></button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }}
                 className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1.5 text-[var(--text)]" />
          <span className="text-[var(--text-subtle)]">—</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
                 className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1.5 text-[var(--text)]" />
          <select value={result} onChange={(e) => setResult(e.target.value)}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1.5 text-[var(--text)]">
            <option value="">Все попытки</option>
            <option value="bad">Неудачные</option>
            <option value="fail">Сорвалось</option>
            <option value="cancel">Отменил</option>
            <option value="abandon">Бросил</option>
            <option value="ok">Успешные</option>
          </select>
          <div className="relative flex-1 min-w-[12rem]">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="ФИО или магазин"
                   className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] pl-8 pr-2 py-1.5 text-[var(--text)]" />
          </div>
        </div>

        {err && <div className="text-sm text-rose-400">{err}</div>}
        {!d && !err && <div className="text-sm text-[var(--text-subtle)]">Загружаем…</div>}

        {d && (
          <>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--text-muted)]">
              <span>Попыток: <b className="text-[var(--text)]">{tot.all}</b></span>
              <span>отметились: <b className="text-emerald-500">{tot.ok}</b></span>
              <span>сорвалось: <b className="text-rose-500">{tot.fail}</b></span>
              <span>отменили: <b className="text-amber-500">{tot.cancel}</b></span>
              <span>бросили: <b className="text-[var(--text)]">{tot.abandon}</b></span>
              {d.truncated && <span className="text-amber-500">показаны последние {rows.length}</span>}
            </div>

            {people.length > 0 && !result && (
              <div>
                <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1.5">Больше всего неудачных</div>
                <div className="flex flex-wrap gap-1.5">
                  {people.map((p) => (
                    <button key={`${p.name}|${p.who}`} onClick={() => setQ(p.name)}
                            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-left hover:border-indigo-500/50">
                      <span className="text-[var(--text)]">{p.name}</span>{" "}
                      <span className="text-[var(--text-subtle)]">{WHO[p.who] ?? p.who}</span>{" "}
                      <span className="text-rose-500">{p.bad}</span>
                      <span className="text-[var(--text-subtle)]"> из {p.all}</span>
                      {p.noNet > 0 && <span className="text-[var(--text-subtle)]"> · без сети {p.noNet}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {rows.length === 0 ? (
              <div className="text-sm text-[var(--text-subtle)]">Попыток нет.</div>
            ) : (
              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                {rows.map((r) => {
                  const res = RESULT[r.result];
                  const net: string[] = [];
                  if (r.net_online === false) net.push("нет сети");
                  if (r.net_type) net.push(r.net_kind && r.net_kind !== "unknown" ? `${r.net_kind} ${r.net_type}` : r.net_type);
                  if (r.net_drops) net.push(`связь пропадала ×${r.net_drops}`);
                  if (r.retries) net.push(`ждали связь ×${r.retries}`);
                  return (
                    <div key={r.id} className="px-3 py-2.5 text-sm space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="tabular-nums text-[var(--text-muted)]">{sameDay ? "" : `${dm(r.started_at)} `}{hm(r.started_at)}</span>
                        <span className="font-medium text-[var(--text)]">{r.name ?? "—"}</span>
                        <span className="text-xs text-[var(--text-subtle)]">{WHO[r.who] ?? r.who}</span>
                        <span className="text-xs text-[var(--text-subtle)]">· {r.action === "checkin" ? "приход" : "уход"}</span>
                        <span className={`ml-auto rounded-md px-1.5 py-0.5 text-xs font-medium ${res.cls}`}>{res.label}</span>
                      </div>
                      <div className="text-xs text-[var(--text-muted)] flex flex-wrap gap-x-3 gap-y-0.5">
                        {r.shop && <span>{r.shop}{r.city ? ` · ${r.city}` : ""}</span>}
                        {r.result !== "ok" && <span>шаг: <b className="text-[var(--text)]">{STAGE[r.stage] ?? r.stage}</b></span>}
                        <span>длилось {sec(r.duration_ms)}</span>
                        {r.geo_ms != null && <span>место за {sec(r.geo_ms)}{r.geo_accuracy != null ? ` (±${r.geo_accuracy} м)` : ""}</span>}
                        {net.length > 0 && <span className={r.net_online === false || r.net_drops ? "text-amber-500" : ""}>{net.join(", ")}</span>}
                        {r.device && <span className="text-[var(--text-subtle)]">{r.device}</span>}
                      </div>
                      {r.error && <div className="text-xs text-rose-400/90">{r.error}</div>}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
