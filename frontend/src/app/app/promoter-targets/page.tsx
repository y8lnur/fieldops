"use client";

/** «Витринный» план для промоутеров: магазину ставится план выше настоящего —
 *  его видит ТОЛЬКО промоутер в «План магазина». Отчёты и бонус — по настоящему. */

import { useCallback, useEffect, useState } from "react";
import { Target } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

type ShopT = {
  shop_id: number; name: string; channel: string; region: string | null; city: string | null;
  kpi_group: string; keys: string[]; real: Record<string, number>;
  override: Record<string, number> | null; note: string | null;
};
type Data = { year_month: string; labels: Record<string, string>; shops: ShopT[] };

const input = "w-20 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1.5 text-sm text-right tabular-nums";

export default function PromoterTargetsPage() {
  const { user } = useAuth();
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [onlySet, setOnlySet] = useState(false);
  const load = useCallback(() => api<Data>("/api/kpi/promoter-targets").then(setD).catch((e) => setErr(e.message)), []);
  useEffect(() => { void load(); }, [load]);

  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!d) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  const list = d.shops.filter((s) => (!onlySet || s.override) &&
    (!q || `${s.name} ${s.city ?? ""}`.toLowerCase().includes(q.toLowerCase())));

  return (
    <div className="p-6 space-y-4 max-w-5xl">
      <div className="flex items-center gap-3">
        <Target className="text-indigo-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">Таргеты для промоутеров · {d.year_month}</h1>
      </div>
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-[var(--text-muted)]">
        План, который видит <b className="text-[var(--text)]">только промоутер</b> в «План магазина» — можно поставить выше
        настоящего, чтобы старались больше. Выполнение KPI, отчёты и бонус считаются по настоящему плану.
      </div>
      <div className="flex flex-wrap gap-3 items-center">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск: магазин, город"
               className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm w-64" />
        <label className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
          <input type="checkbox" checked={onlySet} onChange={(e) => setOnlySet(e.target.checked)} /> только с повышенным планом
        </label>
      </div>
      {user?.role === "admin" && <ShopTypes ym={d.year_month} onChanged={load} />}
      <div className="space-y-2">
        {list.map((s) => <ShopRow key={s.shop_id} s={s} ym={d.year_month} labels={d.labels} onSaved={load} />)}
        {list.length === 0 && <div className="py-10 text-center text-sm text-[var(--text-subtle)]">Магазинов нет</div>}
      </div>
    </div>
  );
}

function ShopRow({ s, ym, labels, onSaved }: { s: ShopT; ym: string; labels: Record<string, string>; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Record<string, string>>(() =>
    Object.fromEntries(s.keys.map((k) => [k, String(s.override?.[k] ?? Math.round(s.real[k]))])));
  const [note, setNote] = useState(s.note ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(clear = false) {
    setBusy(true); setErr(null);
    try {
      await api(`/api/kpi/promoter-targets/${s.shop_id}`, { method: "PUT", body: {
        year_month: ym, note,
        targets: clear ? null : Object.fromEntries(s.keys.map((k) => [k, Number(v[k]) || 0])),
      } });
      setOpen(false);
      onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className={`rounded-xl border bg-[var(--surface)] p-3 ${s.override ? "border-amber-500/40" : "border-[var(--border)]"}`}>
      <button onClick={() => setOpen((o) => !o)} className="w-full flex flex-wrap items-center gap-x-4 gap-y-1 text-left">
        <span className="text-sm font-medium text-[var(--text)] min-w-[220px] flex-1">{s.name}</span>
        <span className="text-xs text-[var(--text-subtle)]">{[s.channel, s.city].filter(Boolean).join(" · ")}</span>
        {s.override ? (
          <span className="text-xs rounded-full bg-amber-500/15 text-amber-500 px-2 py-0.5">повышенный план</span>
        ) : (
          <span className="text-xs text-[var(--text-subtle)]">как настоящий</span>
        )}
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2">
            {s.keys.map((k) => (
              <div key={k} className="flex items-center gap-3 text-sm">
                <span className="w-32 text-[var(--text)]">{labels[k] ?? k}</span>
                <span className="w-28 text-xs text-[var(--text-subtle)] tabular-nums">настоящий: {Math.round(s.real[k] * 10) / 10}</span>
                <input type="number" min={0} className={input} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
                <span className="text-xs text-[var(--text-subtle)]">для промоутера</span>
              </div>
            ))}
          </div>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Комментарий (для себя, промоутер не видит)"
                 className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm" />
          {err && <div className="text-sm text-red-400">{err}</div>}
          <div className="flex gap-2">
            <button disabled={busy} onClick={() => void save()} className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">
              {busy ? "Сохраняем…" : "Сохранить"}
            </button>
            {s.override && (
              <button disabled={busy} onClick={() => void save(true)} className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)]">
                Вернуть настоящий план
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Тип магазина (набор весов KPI) вручную — только admin ───

type TypeRow = {
  target_id: number; shop_id: number; name: string; channel: string; region: string | null; city: string | null;
  status: string | null; kpi_group: string | null; manual: boolean; promoters: number; allowed: string[];
};
type TypeData = { year_month: string; groups: Record<string, string>; weights: Record<string, Record<string, number>>; shops: TypeRow[] };

function ShopTypes({ ym, onChanged }: { ym: string; onChanged: () => void }) {
  const [d, setD] = useState<TypeData | null>(null);
  const [all, setAll] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<TypeData>(`/api/kpi/shop-types?year_month=${ym}`).then(setD).catch((e) => setErr(e.message)), [ym]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return err ? <div className="text-sm text-red-400">{err}</div> : null;
  const rows = d.shops.filter((s) => all || s.promoters > 0 || s.manual);
  const wl = (g: string) => Object.entries(d.weights[g] ?? {}).map(([k, w]) => `${k} ${Math.round(w * 100)}%`).join(" · ");

  async function setType(s: TypeRow, g: string) {
    setErr(null);
    try {
      await api(`/api/kpi/shop-types/${s.target_id}`, { method: "PUT", body: { kpi_group: g || null } });
      await load();
      onChanged();
    } catch (e) { setErr((e as Error).message); }
  }

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <div className="text-sm font-medium text-[var(--text)] flex-1">Тип магазина для KPI · только админ</div>
        <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> показать все без типа ({d.shops.length})
        </label>
      </div>
      <div className="text-xs text-[var(--text-subtle)]">
        JMKT/HUB по файлу в выполнении не считаются — промоутер не видит план. Поставьте набор весов, и магазин
        посчитается как SMKT. Ручной выбор сохраняется при повторной загрузке файла таргетов этого месяца.
      </div>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {rows.map((s) => (
        <div key={s.target_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--border)] pt-2 text-sm">
          <span className="min-w-[200px] flex-1 text-[var(--text)]">{s.name}</span>
          <span className="text-xs text-[var(--text-subtle)]">{[s.channel, s.city, s.status].filter(Boolean).join(" · ")}</span>
          <span className={`text-xs ${s.promoters ? "text-amber-500" : "text-[var(--text-subtle)]"}`}>
            {s.promoters ? `промоутеров: ${s.promoters}` : "без промоутера"}
          </span>
          <select value={s.kpi_group ?? ""} onChange={(e) => void setType(s, e.target.value)}
                  title={s.kpi_group ? wl(s.kpi_group) : undefined}
                  className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1 text-sm">
            <option value="">{s.manual ? "как в файле" : "не считается"}</option>
            {Object.entries(d.groups).map(([g, lb]) => (
              <option key={g} value={g} disabled={!s.allowed.includes(g)}>{g} · {lb}</option>
            ))}
          </select>
          {s.manual && <span className="text-xs rounded-full bg-indigo-500/15 text-indigo-400 px-2 py-0.5">вручную</span>}
        </div>
      ))}
      {rows.length === 0 && <div className="text-xs text-[var(--text-subtle)]">Магазинов с промоутером без типа нет</div>}
    </div>
  );
}
