"use client";

/** Выполнение KPI-таргетов: общий % и полоски по показателям.
 *  Данные — /api/promoter/me/kpi (магазин) или /api/kpi/my (скоуп RM/BA). */

import { Target } from "lucide-react";

export type Metric = { actual: number; target: number; pct: number | null };
export type MetricDef = { key: string; label: string; weight: string };
export type KpiRow = {
  key: string; city?: string | null; shops?: number; kpi_pct: number | null;
  kpi_group?: string | null; metrics: Record<string, Metric>;
};

/** Таргеты из файла плана есть только у магазинов внештатных промоутеров. */
export const KPI_SCOPE_NOTE = "План и выполнение — только по магазинам внештатных промоутеров.";

export function pctTone(p: number | null | undefined, series: boolean) {
  if (p == null) return "text-[var(--text-subtle)]";
  if (p >= 100) return "text-emerald-500";
  if (p >= (series ? 70 : 80)) return "text-amber-500";
  return "text-red-400";
}
function barTone(p: number | null, series: boolean) {
  if (p == null) return "bg-[var(--surface-3)]";
  if (p >= 100) return "bg-emerald-500";
  if (p >= (series ? 70 : 80)) return "bg-amber-500";
  return "bg-red-400";
}
const r0 = (v: number) => Math.round(v).toLocaleString("ru-RU");

export function KpiProgress({
  title, row, defs, series, monthLabel, salesThrough, weeksLoaded, weeksInMonth,
}: {
  title: string; row: KpiRow; defs: MetricDef[]; series: boolean; monthLabel: string | null;
  salesThrough: string | null; weeksLoaded: number; weeksInMonth: number;
}) {
  const shown = defs.filter((d) => row.metrics[d.key] && row.metrics[d.key].target > 0);
  // Месяц не закрыт (прогноз убран по просьбе владельца 12.11.2026).
  const open = weeksLoaded > 0 && weeksLoaded < weeksInMonth;
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 min-w-0 overflow-hidden">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-xs text-[var(--text-subtle)] flex items-center gap-1"><Target size={13} className="shrink-0" /> <span className="truncate">{title}</span></div>
          <div className="text-[11px] text-[var(--text-subtle)] mt-0.5 leading-snug">
            {monthLabel}
            {salesThrough && <><br />продажи по {salesThrough} ({weeksLoaded} из {weeksInMonth} нед.)</>}
          </div>
        </div>
        <div className={`shrink-0 text-2xl font-bold tabular-nums ${pctTone(row.kpi_pct, series)}`}>
          {row.kpi_pct == null ? "—" : `${Math.round(row.kpi_pct)}%`}
        </div>
      </div>
      <div className="space-y-3">
        {shown.map((d) => {
          const m = row.metrics[d.key];
          return (
            <div key={d.key} className="min-w-0">
              <div className="flex items-baseline gap-2">
                <span className="flex-1 min-w-0 truncate text-sm text-[var(--text)]">{d.label}</span>
                <span className={`shrink-0 text-sm font-semibold tabular-nums ${pctTone(m.pct, series)}`}>
                  {m.pct == null ? "—" : `${Math.round(m.pct)}%`}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--surface-3)] overflow-hidden mt-1">
                <div className={`h-full ${barTone(m.pct, series)}`} style={{ width: `${Math.min(100, m.pct ?? 0)}%` }} />
              </div>
              <div className="flex gap-2 mt-0.5 text-[11px] text-[var(--text-subtle)] tabular-nums">
                <span className="flex-1">{r0(m.actual)} из {r0(m.target)}</span>
              </div>
            </div>
          );
        })}
        {shown.length === 0 && <div className="text-sm text-[var(--text-subtle)]">Таргетов на этот месяц нет</div>}
      </div>
      <div className="text-[11px] text-[var(--text-subtle)] leading-snug space-y-1">
        <div>{KPI_SCOPE_NOTE}</div>
        {series && shown.length > 0 && (
          <div>
            Показатель ниже 70% в общий KPI не засчитывается
            {open ? " — поэтому в середине месяца KPI часто 0%." : "."}
          </div>
        )}
      </div>
    </div>
  );
}
