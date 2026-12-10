"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, Calculator } from "lucide-react";
import { api, ApiError } from "@/lib/api";

/** Store SO магазинов без продаж Nova — вместо еженедельной замены empties.xlsx.
 *  Платформа сама находит магазины с долей 0 и считает цифру (база магазина ×
 *  коэффициент рынка недели); админ правит, если нужно, и жмёт «Применить». */
type Row = {
  channel: string;
  shop_name: string;
  city: string | null;
  base_week: number;
  base_so: number;
  suggested: number;
  current: number | null;
  current_source: string | null;
};
type Out = {
  week_key: number | null;
  latest_week: number | null;
  k: number | null;
  rows: Row[];
  ihs_loaded: boolean;
  weeks: number[];
};

const wl = (wk: number) => `W${String(wk % 100).padStart(2, "0")} ${Math.floor(wk / 100)}`;
const n1 = (v: number) => v.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
const key = (r: Row) => `${r.channel}|${r.shop_name}`;
const SRC: Record<string, string> = { file: "из файла", auto: "посчитано", manual: "поправлено" };

export default function StoreSoPanel() {
  const [week, setWeek] = useState<number | null>(null);
  const [data, setData] = useState<Out | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Неделя уже применена — таблицу сворачиваем, раскрыть можно кнопкой
  const [open, setOpen] = useState(false);

  const load = useCallback(async (wk: number | null) => {
    setLoading(true);
    setErr(null);
    try {
      const d = await api<Out>(`/api/admin/devices/store-so${wk ? `?week=${wk}` : ""}`);
      setData(d);
      setWeek(d.week_key);
      // Уже сохранённые цифры недели показываем как есть — правка видна сразу
      const e: Record<string, string> = {};
      for (const r of d.rows) if (r.current != null && Math.abs(r.current - r.suggested) > 0.05) e[key(r)] = String(r.current);
      setEdits(e);
      setOff({});
      setOpen(false);
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : String(x));
    } finally {
      setLoading(false);
    }
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- первичная загрузка
  useEffect(() => { void load(null); }, [load]);

  const value = (r: Row) => {
    const e = edits[key(r)];
    const v = e === undefined ? r.suggested : Number(e.replace(",", "."));
    return Number.isFinite(v) ? v : NaN;
  };
  const rows = data?.rows ?? [];
  const chosen = rows.filter((r) => !off[key(r)]);
  const bad = chosen.some((r) => !(value(r) > 0));
  const saved = rows.filter((r) => r.current != null).length;
  const collapsed = saved > 0 && !open;

  const apply = async () => {
    if (!data?.week_key) return;
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const items = chosen.map((r) => ({
        channel: r.channel,
        shop_name: r.shop_name,
        store_so: value(r),
        source: Math.abs(value(r) - r.suggested) > 0.05 ? "manual" : "auto",
      }));
      const out = await api<{ saved: number }>("/api/admin/devices/store-so", {
        method: "POST",
        body: JSON.stringify({ week_key: data.week_key, items }),
      });
      setMsg(`Сохранено: ${out.saved} магазинов за ${wl(data.week_key)}. IHS и продуктивность уже считают с ними.`);
      await load(data.week_key);
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : String(x));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5 space-y-3">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Calculator size={16} className="text-indigo-400" />
            <div className="text-sm font-semibold text-[var(--text)]">Магазины без продаж Nova (Store SO)</div>
          </div>
          <div className="text-xs text-[var(--text-subtle)] mt-0.5 max-w-3xl">
            Вместо еженедельного empties.xlsx. Если за неделю доля Nova = 0, продажи магазина посчитать нельзя —
            платформа берёт его прошлые цифры и умножает на изменение рынка за неделю. Проверьте, при
            необходимости поправьте цифру и нажмите «Применить».
          </div>
        </div>
        <select
          value={week ?? ""}
          onChange={(e) => void load(Number(e.target.value))}
          className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text)]"
        >
          {(data?.weeks ?? []).map((w) => (
            <option key={w} value={w}>{wl(w)}{w === data?.latest_week ? " · последняя" : ""}</option>
          ))}
        </select>
      </div>

      {err && <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-2.5">{err}</div>}
      {msg && <div className="text-sm text-emerald-300 bg-emerald-950/30 border border-emerald-900/50 rounded-lg p-2.5">{msg}</div>}

      {loading ? (
        <div className="text-xs text-[var(--text-subtle)] flex items-center gap-2"><Loader2 size={13} className="animate-spin" /> Считаем…</div>
      ) : !data?.ihs_loaded ? (
        <div className="text-xs text-[var(--text-subtle)]">За эту неделю ещё нет данных IHS — сначала загрузите файлы партнёров.</div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
            <span>Изменение рынка за {data.week_key ? wl(data.week_key) : ""}: <b className="text-[var(--text)]">×{data.k}</b></span>
            <span>Магазинов: <b className="text-[var(--text)]">{rows.length}</b></span>
            <span className={saved ? "text-emerald-400" : "text-amber-400"}>
              {saved ? `✓ Применено: ${saved} из ${rows.length}` : "За эту неделю ещё не применено"}
            </span>
            {saved > 0 && (
              <button
                onClick={() => setOpen(!open)}
                className="text-indigo-400 hover:text-indigo-300 underline-offset-2 hover:underline"
              >
                {open ? "Свернуть" : "Показать / изменить"}
              </button>
            )}
          </div>

          {collapsed ? null : rows.length === 0 ? (
            <div className="text-xs text-[var(--text-subtle)]">На этой неделе таких магазинов нет.</div>
          ) : (
            <div className="overflow-x-auto -mx-1">
              <table className="w-full text-xs">
                <thead className="text-[var(--text-subtle)] text-left">
                  <tr>
                    <th className="px-1 py-1.5 w-6"></th>
                    <th className="px-1 py-1.5">Сеть</th>
                    <th className="px-1 py-1.5">Магазин</th>
                    <th className="px-1 py-1.5 text-right" title="Последняя известная цифра магазина">Было</th>
                    <th className="px-1 py-1.5 text-right">Расчёт</th>
                    <th className="px-1 py-1.5 text-right">Цифра недели</th>
                    <th className="px-1 py-1.5">Сейчас в базе</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const k = key(r);
                    const v = value(r);
                    return (
                      <tr key={k} className={`border-t border-[var(--border)] ${off[k] ? "opacity-40" : ""}`}>
                        <td className="px-1 py-1">
                          <input type="checkbox" checked={!off[k]} onChange={(e) => setOff({ ...off, [k]: !e.target.checked })} />
                        </td>
                        <td className="px-1 py-1 text-[var(--text-muted)]">{r.channel}</td>
                        <td className="px-1 py-1 text-[var(--text)] max-w-[22rem] truncate" title={r.shop_name}>{r.shop_name}</td>
                        <td className="px-1 py-1 text-right tabular-nums text-[var(--text-muted)]">
                          {n1(r.base_so)} <span className="text-[var(--text-subtle)]">{wl(r.base_week).slice(0, 3)}</span>
                        </td>
                        <td className="px-1 py-1 text-right tabular-nums text-[var(--text-muted)]">{n1(r.suggested)}</td>
                        <td className="px-1 py-1 text-right">
                          <input
                            value={edits[k] ?? String(r.suggested)}
                            onChange={(e) => setEdits({ ...edits, [k]: e.target.value })}
                            inputMode="decimal"
                            className={`w-20 rounded border bg-[var(--surface-2)] px-1.5 py-0.5 text-right tabular-nums text-[var(--text)] ${
                              !(v > 0) && !off[k] ? "border-rose-500" : edits[k] !== undefined ? "border-amber-500/60" : "border-[var(--border-strong)]"
                            }`}
                          />
                        </td>
                        <td className="px-1 py-1 text-[var(--text-subtle)] whitespace-nowrap">
                          {r.current != null ? `${n1(r.current)} · ${SRC[r.current_source ?? ""] ?? r.current_source}` : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {!collapsed && <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={() => void apply()}
              disabled={saving || bad || !data.week_key}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-3 py-1.5 disabled:opacity-50"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
              Применить за {data.week_key ? wl(data.week_key) : ""} ({chosen.length})
            </button>
            <span className="text-[11px] text-[var(--text-subtle)]">
              Заменяет все цифры этой недели, перед записью снимается копия таблицы. Снятая галочка — магазин не вносить.
            </span>
          </div>}
        </>
      )}
    </section>
  );
}
