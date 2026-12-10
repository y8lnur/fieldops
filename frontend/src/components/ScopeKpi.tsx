"use client";

/** Выполнение плана в скоупе RM/BA: общий %, по городам, отстающие магазины. */

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { KpiProgress, KpiRow, MetricDef, pctTone } from "@/components/KpiProgress";

type ScopeKpiT = {
  month_label: string | null; sales_through: string | null; weeks_loaded: number; weeks_in_month: number;
  series_scheme: boolean; metric_defs: MetricDef[];
  overall: KpiRow; by_city: KpiRow[]; by_shop: KpiRow[];
};

export function ScopeKpi({ fullReport }: { fullReport: boolean }) {
  const [d, setD] = useState<ScopeKpiT | null>(null);
  useEffect(() => {
    api<ScopeKpiT>("/api/kpi/my").then(setD).catch(() => setD(null));
  }, []);
  if (!d || !d.overall.shops) return null;
  const worst = [...d.by_shop].filter((r) => r.kpi_pct != null).sort((a, b) => (a.kpi_pct ?? 0) - (b.kpi_pct ?? 0)).slice(0, 5);
  return (
    <div className="grid lg:grid-cols-2 gap-3 min-w-0">
      <KpiProgress title={`План · ${d.overall.shops} маг.`} row={d.overall} defs={d.metric_defs} series={d.series_scheme}
                   monthLabel={d.month_label} salesThrough={d.sales_through}
                   weeksLoaded={d.weeks_loaded} weeksInMonth={d.weeks_in_month} />
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 min-w-0 overflow-hidden">
        {d.by_city.length > 1 && (
          <div>
            <div className="text-xs text-[var(--text-subtle)] mb-1.5">По городам</div>
            {d.by_city.map((c) => (
              <div key={c.key} className="flex items-center gap-2 py-1 text-sm border-b border-[var(--border)] last:border-0">
                <span className="flex-1 min-w-0 truncate text-[var(--text)]">{c.key}</span>
                <span className="text-xs text-[var(--text-subtle)]">{c.shops} маг.</span>
                <span className={`shrink-0 w-12 text-right font-semibold tabular-nums ${pctTone(c.kpi_pct, d.series_scheme)}`}>
                  {c.kpi_pct == null ? "—" : `${Math.round(c.kpi_pct)}%`}
                </span>
              </div>
            ))}
          </div>
        )}
        {worst.length > 0 && (
          <div>
            <div className="text-xs text-[var(--text-subtle)] mb-1.5">Отстают сильнее всего</div>
            {worst.map((s) => (
              <div key={s.key} className="flex items-center gap-2 py-1 text-sm border-b border-[var(--border)] last:border-0">
                <span className="flex-1 min-w-0 text-[var(--text)] truncate">{s.key}</span>
                <span className={`shrink-0 w-12 text-right font-semibold tabular-nums ${pctTone(s.kpi_pct, d.series_scheme)}`}>
                  {Math.round(s.kpi_pct ?? 0)}%
                </span>
              </div>
            ))}
          </div>
        )}
        {fullReport && (
          <Link href="/app/kpi-achievement" className="block text-sm text-indigo-400">Полный отчёт по магазинам →</Link>
        )}
      </div>
    </div>
  );
}
