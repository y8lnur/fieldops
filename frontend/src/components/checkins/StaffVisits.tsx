"use client";

import { useEffect, useState } from "react";
import { FileSpreadsheet, Loader2, X } from "lucide-react";
import { api, API_URL } from "@/lib/api";

type Cell = { date: string; visits: number; norm_day: boolean; first_in?: string | null; late?: boolean };
type Row = { user_id: number; name: string; position: string; regions: string[]; days: Cell[]; norm_days: number; norm_met: number; lates?: number };
type Out = { norm: number; shift_start?: string; late_after?: string; date_from: string; date_to: string; rows: Row[] };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const DOW = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

/** Выезды РМ/БА: разные магазины (без офисов) по дням и норма 5 в рабочий день
 *  (РМ — Пн–Пт, БА — Ср–Вс). */
export function StaffVisits({ onClose, isAdmin = false }: { onClose: () => void; isAdmin?: boolean }) {
  const today = new Date();
  const [from, setFrom] = useState(iso(new Date(today.getTime() - 6 * 864e5)));
  const [to, setTo] = useState(iso(today));
  const [d, setD] = useState<Out | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [xlsx, setXlsx] = useState(false);
  // Отчёт «Время РМ/БА/тренеров по отметкам» за выбранные даты (только админ)
  async function downloadReport() {
    setXlsx(true);
    try {
      const r = await fetch(`${API_URL}/api/admin/checkins/staff-time.xlsx?date_from=${from}&date_to=${to}&_=${Date.now()}`,
                            { credentials: "include", cache: "no-store" });
      if (!r.ok) {
        const j = await r.json().catch(() => null);
        throw new Error(j?.detail ?? `Ошибка выгрузки (${r.status})`);
      }
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `Время РМ БА тренеров по отметкам ${from} — ${to}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setXlsx(false);
    }
  }
  useEffect(() => {
    setD(null);
    api<Out>(`/api/admin/checkins/staff-visits?date_from=${from}&date_to=${to}`).then(setD).catch((e) => setErr(e.message));
  }, [from, to]);

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-5xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-4"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <div className="text-lg font-semibold text-[var(--text)]">Визиты РМ и БА</div>
            <div className="text-xs text-[var(--text-subtle)]">
              Разные магазины за день, офисы не считаются. Норма — {d?.norm ?? 5} в рабочий день: РМ — Пн–Пт, БА — Ср–Вс.
              Под числом — время первой отметки; смена с {d?.shift_start ?? "10:00"}, позже {d?.late_after ?? "10:10"} — опоздание (красным).
            </div>
          </div>
          <button onClick={onClose} className="p-1 text-[var(--text-muted)]" aria-label="Закрыть"><X size={18} /></button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
                 className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1" />
          <span className="text-[var(--text-subtle)]">—</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
                 className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1" />
          {isAdmin && (
            <button onClick={() => void downloadReport()} disabled={xlsx || !from || !to}
                    title="Сводка по сотрудникам, по дням и все отметки: время в магазинах, офисе, дороге, визиты, норма, опоздания"
                    className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50">
              {xlsx ? <Loader2 size={13} className="animate-spin" /> : <FileSpreadsheet size={13} />}
              Отчёт по времени (Excel)
            </button>
          )}
        </div>
        {err && <div className="text-sm text-red-400">{err}</div>}
        {!d && !err && <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>}
        {d && d.rows.length === 0 && <div className="text-sm text-[var(--text-subtle)]">Нет РМ/БА в вашей зоне</div>}
        {d && d.rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="text-sm border-collapse">
              <thead>
                <tr className="text-[11px] text-[var(--text-subtle)]">
                  <th className="text-left font-medium px-2 py-1 sticky left-0 bg-[var(--bg-elevated)]">Сотрудник</th>
                  {d.rows[0].days.map((c) => {
                    const dt = new Date(c.date + "T00:00:00");
                    return <th key={c.date} className="px-1 py-1 font-medium text-center">{DOW[dt.getDay()]}<br />{dt.getDate()}</th>;
                  })}
                  <th className="px-2 py-1 font-medium">Норма</th>
                  <th className="px-2 py-1 font-medium">Опоздания</th>
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.user_id} className="border-t border-[var(--border)]">
                    <td className="px-2 py-1.5 sticky left-0 bg-[var(--bg-elevated)] whitespace-nowrap">
                      <div className="text-[var(--text)]">{r.name}</div>
                      <div className="text-[11px] text-[var(--text-subtle)]">{r.position} · {r.regions.join(", ") || "все"}</div>
                    </td>
                    {r.days.map((c) => {
                      const future = c.date > iso(today);
                      const bad = c.norm_day && !future && c.visits < d.norm;
                      return (
                        <td key={c.date} className="px-1 py-1 text-center">
                          <span className={`inline-block min-w-[2rem] rounded-md px-1.5 py-1 tabular-nums text-xs ${
                            !c.norm_day ? "text-[var(--text-subtle)]"
                              : future ? "text-[var(--text-subtle)]"
                              : bad ? "bg-red-500/15 text-red-400 font-medium" : "bg-emerald-500/15 text-emerald-500 font-medium"}`}>
                            {c.norm_day || c.visits ? c.visits : "·"}
                          </span>
                          {c.first_in && (
                            <div className={`text-[10px] tabular-nums ${c.late ? "text-red-400 font-medium" : "text-[var(--text-subtle)]"}`}>
                              {c.first_in}
                            </div>
                          )}
                        </td>
                      );
                    })}
                    <td className="px-2 py-1 text-center whitespace-nowrap">
                      <span className={r.norm_met < r.norm_days ? "text-red-400" : "text-emerald-500"}>
                        {`${r.norm_met} из ${r.norm_days}`}
                      </span>
                    </td>
                    <td className="px-2 py-1 text-center">
                      <span className={r.lates ? "text-red-400" : "text-emerald-500"}>{r.lates ?? 0}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
