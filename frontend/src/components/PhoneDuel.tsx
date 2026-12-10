"use client";

import { useMemo, useState } from "react";
import { Check, Search, X } from "lucide-react";
import { HintLabel, HintText, type SpecRow } from "@/components/SpecHint";

type Row = SpecRow;
export type DuelPhone = {
  id: number; segment: string; name: string; is_ours: boolean; active: boolean; featured?: boolean;
  specs: Record<string, string>; prices: Record<string, string>;
};
type Side = "a" | "b" | "eq" | null;

const PICK_KEY = "nova-duel-v2"; // v2 — с 29.10 по умолчанию модель featured (Z9e Pro)

// ── Разбор характеристик из текста таблицы ──────────────────────────────
// «10 000» → «10000»: склеиваем разряды, чтобы числа читались целиком
const glue = (s: string) => s.replace(/(\d)[  ](?=\d{3}\b)/g, "$1");
const nums = (s: string) => (glue(s).match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
const max = (a: number[]) => (a.length ? Math.max(...a) : null);

type Metric = (v: string) => number | null;
const battery: Metric = (v) => { const n = nums(v)[0]; return n && n >= 1000 ? n : null; };
const watts: Metric = (v) => { const n = nums(v)[0]; return n && n <= 300 ? n : null; };
const camera: Metric = (v) => max(nums(v).filter((n) => n <= 300));
const yes: Metric = (v) => (/^(yes|да|есть)/i.test(v.trim()) ? 1 : /^(no|нет)/i.test(v.trim()) ? 0 : null);
const launch: Metric = (v) => {
  const m = v.match(/(\d{4})\.\s*(\d{1,2})/);
  // «2025.1» — неясно: январь или октябрь (таблица съела ноль) — не сравниваем
  if (!m || m[2] === "1") return null;
  return Number(m[1]) * 12 + Number(m[2]);
};
const memory = (v: string) => {
  const vs = [...v.matchAll(/(\d+)\s*\+\s*(\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  return vs.length ? { ram: Math.max(...vs.map((x) => x[0])), rom: Math.max(...vs.map((x) => x[1])) } : null;
};
const price: Metric = (v) => {
  const p = nums(v).filter((n) => n >= 10000);
  return p.length ? Math.min(...p) : null;
};
const display = (v: string) => {
  const hz = max([...v.matchAll(/(\d+)\s*(?:Hz|Гц)(?!\s*PWM)/gi)].map((m) => Number(m[1])).filter((n) => n <= 240));
  const nits = max([...glue(v).matchAll(/(\d+)\s*(?:nits|нит)/gi)].map((m) => Number(m[1])));
  const panel = /oled/i.test(v) ? 2 : /lcd|ips|tft|pls|жк/i.test(v) ? 1 : null;
  return { hz, nits, panel };
};

const cmp = (a: number | null, b: number | null, lowerBetter = false): Side => {
  if (a === null || b === null) return null;
  if (a === b) return "eq";
  return (a > b) !== lowerBetter ? "a" : "b";
};
const fmt = (n: number) => n.toLocaleString("ru-RU");

/** Сравнение одной строки: кто лучше и короткое пояснение в цифрах. */
function judge(row: Row, a: string, b: string): { side: Side; note?: string } {
  const key = row.key;
  const by = (m: Metric, unit: string, lowerBetter = false) => {
    const x = m(a), y = m(b);
    const side = cmp(x, y, lowerBetter);
    return { side, note: side && side !== "eq" ? `${fmt(x!)} vs ${fmt(y!)} ${unit}`.trim() : undefined };
  };
  switch (key) {
    case "battery": return by(battery, "мА·ч");
    case "charger": return by(watts, "Вт");
    case "back_camera": return by(camera, "МП");
    case "front_camera": return by(camera, "МП");
    case "rrp": return by(price, "₸", true);
    case "nfc": case "stereo": case "fingerprint": return { side: cmp(yes(a), yes(b)) };
    case "launch": return { side: cmp(launch(a), launch(b)) };
    case "memory": {
      const x = memory(a), y = memory(b);
      if (!x || !y) return { side: null };
      const side = cmp(x.ram, y.ram) === "eq" ? cmp(x.rom, y.rom) : cmp(x.ram, y.ram);
      return { side, note: side && side !== "eq" ? `${x.ram}+${x.rom} vs ${y.ram}+${y.rom} ГБ` : undefined };
    }
    case "display": {
      const x = display(a), y = display(b);
      // по очереди: тип матрицы (OLED лучше LCD), частота, яркость
      const steps: [Side, string][] = [
        [cmp(x.panel, y.panel), "OLED vs LCD"],
        [cmp(x.hz, y.hz), `${x.hz} vs ${y.hz} Гц`],
        [cmp(x.nits, y.nits), `до ${fmt(x.nits ?? 0)} vs ${fmt(y.nits ?? 0)} нит`],
      ];
      const hit = steps.find(([s]) => s === "a" || s === "b");
      if (hit) return { side: hit[0], note: hit[0] === "b" && hit[1] === "OLED vs LCD" ? "LCD vs OLED" : hit[1] };
      return { side: steps.every(([s]) => s === "eq") ? "eq" : null };
    }
    // свои строки из редактора: «больше/меньше — лучше» по наибольшему числу в ячейке;
    // процессор, корпус и пр. без этой настройки — по тексту не сравниваем
    default: return row.better ? by((v) => max(nums(v)), "", row.better === "less") : { side: null };
  }
}

// ── Поиск модели ────────────────────────────────────────────────────────
const norm = (s: string) => s.toLowerCase().replace(/nova|samsung|galaxy|xiaomi|5g|4g|\s+/g, "");

function ModelSearch({ phones, value, onPick, placeholder, prefer }: {
  phones: DuelPhone[]; value: DuelPhone | null; onPick: (p: DuelPhone | null) => void;
  placeholder: string; prefer?: (p: DuelPhone) => boolean;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const hits = useMemo(() => {
    const n = norm(q);
    const list = phones.filter((p) => !n || norm(p.name).includes(n) || p.name.toLowerCase().includes(q.toLowerCase().trim()));
    return list.sort((x, y) => Number(prefer?.(y) ?? 0) - Number(prefer?.(x) ?? 0)).slice(0, 8);
  }, [phones, q, prefer]);

  if (value) {
    return (
      <div className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${value.is_ours ? "border-indigo-400/60 bg-indigo-500/10" : "border-[var(--border)] bg-[var(--surface-2)]"}`}>
        <span className={`flex-1 min-w-0 truncate text-sm font-semibold ${value.is_ours ? "text-indigo-400" : "text-[var(--text)]"}`}>{value.name}</span>
        <button onClick={() => { onPick(null); setQ(""); setOpen(true); }} className="p-0.5 text-[var(--text-subtle)]" aria-label="Сменить">
          <X size={16} />
        </button>
      </div>
    );
  }
  return (
    <div className="relative">
      <div className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3">
        <Search size={15} className="text-[var(--text-subtle)]" />
        <input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
               onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder={placeholder}
               className="flex-1 min-w-0 bg-transparent py-2 text-sm text-[var(--text)] outline-none" />
      </div>
      {open && hits.length > 0 && (
        <div className="absolute z-20 mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg overflow-hidden">
          {hits.map((p) => (
            <button key={p.id} onMouseDown={(e) => e.preventDefault()} onClick={() => { onPick(p); setOpen(false); }}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--surface-2)] flex items-center gap-2">
              <span className={`flex-1 ${p.is_ours ? "text-indigo-400 font-medium" : "text-[var(--text)]"}`}>{p.name}</span>
              <span className="text-[11px] text-[var(--text-subtle)]">{p.segment}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * «1 на 1»: промоутер выбирает нашу модель и ту, что смотрит покупатель, —
 * по каждой строке видно, у кого лучше (батарея, зарядка, камеры, экран,
 * память, цена, дата выхода, NFC). Процессор и корпус — только рядом, без оценки.
 */
export function PhoneDuel({ phones, rows }: { phones: DuelPhone[]; rows: Row[] }) {
  // одна модель может стоять в нескольких листах — берём самую заполненную
  const uniq = useMemo(() => {
    const m = new Map<string, DuelPhone>();
    for (const p of phones) {
      const k = p.name.toLowerCase();
      const cur = m.get(k);
      if (!cur || Object.keys(p.specs).length > Object.keys(cur.specs).length) m.set(k, p);
    }
    return [...m.values()];
  }, [phones]);
  const [ids, setIds] = useState<[number | null, number | null]>(() => {
    try {
      const s = localStorage.getItem(PICK_KEY);
      if (s) return JSON.parse(s);
    } catch { /* нет хранилища */ }
    // по умолчанию: модель featured (Z9e Pro) против первого конкурента из её сегмента
    const f = uniq.find((p) => p.featured);
    const rival = f && phones.find((p) => p.segment === f.segment && !p.is_ours);
    return [f?.id ?? null, rival ? (uniq.find((u) => u.name === rival.name) ?? rival).id : null];
  });
  const [hint, setHint] = useState<string | null>(null); // открытое пояснение строки
  const a = uniq.find((p) => p.id === ids[0]) ?? null;
  const b = uniq.find((p) => p.id === ids[1]) ?? null;
  function set(i: 0 | 1, p: DuelPhone | null) {
    const next: [number | null, number | null] = i === 0 ? [p?.id ?? null, ids[1]] : [ids[0], p?.id ?? null];
    setIds(next);
    try { localStorage.setItem(PICK_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }
  // конкуренты из того же сегмента (листа), что и наша модель
  const rivals = useMemo(
    () => (a ? phones.filter((p) => p.segment === a.segment && !p.is_ours && p.name !== a.name).slice(0, 8) : []),
    [a, phones],
  );

  const lines = useMemo(() => {
    if (!a || !b) return [];
    return rows
      .filter((r) => a.specs[r.key] || b.specs[r.key])
      .map((r) => ({ ...r, va: a.specs[r.key] ?? "", vb: b.specs[r.key] ?? "",
                     ...(a.specs[r.key] && b.specs[r.key] ? judge(r, a.specs[r.key], b.specs[r.key]) : { side: null as Side }) }));
  }, [a, b, rows]);
  const wins = lines.filter((l) => l.side === "a");
  const losses = lines.filter((l) => l.side === "b");
  const week = useMemo(() => {
    const ws = [...new Set([...Object.keys(a?.prices ?? {}), ...Object.keys(b?.prices ?? {})])];
    return ws.sort((x, y) => Number(y.slice(1)) - Number(x.slice(1)))[0];
  }, [a, b]);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <div className="space-y-1">
          <div className="text-[11px] text-[var(--text-subtle)]">Наша модель</div>
          <ModelSearch phones={uniq} value={a} onPick={(p) => set(0, p)} placeholder="напр. Z9d" prefer={(p) => p.is_ours} />
        </div>
        <div className="space-y-1">
          <div className="text-[11px] text-[var(--text-subtle)]">Смотрит покупатель</div>
          <ModelSearch phones={uniq} value={b} onPick={(p) => set(1, p)} placeholder="напр. A57"
                       prefer={(p) => !!a && p.segment === a.segment && !p.is_ours} />
        </div>
      </div>
      {a && !b && rivals.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          <span className="text-xs text-[var(--text-subtle)] self-center">Конкуренты:</span>
          {rivals.map((p) => (
            <button key={p.id} onClick={() => set(1, uniq.find((u) => u.name === p.name) ?? p)}
                    className="rounded-full border border-[var(--border)] px-2.5 py-0.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]">
              {p.name}
            </button>
          ))}
        </div>
      )}

      {a && b && (
        <>
          {/* Итог — что говорить покупателю */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2 text-sm">
            {wins.length > 0 && (
              <div>
                <span className="font-semibold text-emerald-500">{a.name} лучше: </span>
                <span className="text-[var(--text)]">{wins.map((l) => l.label.replace(", ₸", "") + (l.note ? ` (${l.note})` : "")).join(", ")}</span>
              </div>
            )}
            {losses.length > 0 && (
              <div>
                <span className="font-semibold text-rose-500">{b.name} лучше: </span>
                <span className="text-[var(--text)]">{losses.map((l) => l.label.replace(", ₸", "") + (l.note ? ` (${l.note})` : "")).join(", ")}</span>
              </div>
            )}
            {wins.length === 0 && losses.length === 0 && (
              <div className="text-[var(--text-muted)]">По цифрам не сравнить — посмотрите строки ниже</div>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] border-b border-[var(--border)] text-xs font-semibold">
              <div className="px-3 py-2 bg-indigo-500/10 text-indigo-400">{a.name}</div>
              <div className="px-3 py-2 text-[var(--text)]">{b.name}</div>
            </div>
            {lines.map((l) => (
              <div key={l.key} className="border-b border-[var(--border)] last:border-b-0">
                <div className="px-3 pt-1.5 text-[11px] text-[var(--text-subtle)]">
                  <HintLabel k={l.key} label={l.label} hint={l.hint} open={hint === l.key} onToggle={() => setHint(hint === l.key ? null : l.key)} />
                </div>
                {hint === l.key && <div className="px-3 pt-1"><HintText k={l.key} hint={l.hint} /></div>}
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] text-[13px]">
                  {([["a", l.va], ["b", l.vb]] as const).map(([s, v]) => {
                    const good = l.side === s, bad = l.side !== null && l.side !== "eq" && l.side !== s;
                    return (
                      <div key={s} className={`px-3 pb-1.5 pt-0.5 whitespace-pre-line break-words flex gap-1 min-w-0 ${good ? "text-emerald-500 font-medium" : bad ? "text-[var(--text-muted)]" : "text-[var(--text)]"}`}>
                        {good && <Check size={14} className="shrink-0 mt-0.5" />}
                        <span>{v || "—"}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {week && (
              <div>
                <div className="px-3 pt-1.5 text-[11px] text-[var(--text-subtle)]">
                  <HintLabel k="prices" label={`Цены ${week}`} open={hint === "prices"} onToggle={() => setHint(hint === "prices" ? null : "prices")} />
                </div>
                {hint === "prices" && <div className="px-3 pt-1"><HintText k="prices" /></div>}
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] text-[12px]">
                  {[a, b].map((p) => (
                    <div key={p.id} className="px-3 pb-2 pt-0.5 whitespace-pre-line text-[var(--text)]">
                      {p.prices[week]?.replace(/ \/ /g, "\n") || "—"}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <p className="text-[11px] text-[var(--text-subtle)]">
            ✓ — лучше по цифрам. Процессор, корпус и другие строки без галочки сравните сами.
          </p>
        </>
      )}
    </div>
  );
}
