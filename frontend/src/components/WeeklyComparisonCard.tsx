"use client";

/**
 * Сравнение по неделям + общие показатели для регионов/городов на одном экране.
 *
 * Слева — multi-line график (неделя по X, линия = регион/город).
 * Справа — горизонтальный bar общих показателей (total за период).
 * Тоггл переключает Регионы ↔ Города. Города ограничиваются топ-N (иначе каша).
 *
 * Источник данных — by_week.{regions,cities} (PivotRow[]) с productivity / ihs.
 */
import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { PivotRow } from "./WeeklyPivot";

type WeekOpt = { week_key: number; label: string };

// Палитра для линий/баров — достаточно различимая для ~10 серий.
const PALETTE = [
  "#818cf8", "#34d399", "#fbbf24", "#fb7185", "#60a5fa",
  "#a78bfa", "#f472b6", "#4ade80", "#facc15", "#22d3ee",
  "#f87171", "#c084fc",
];

type Props = {
  title?: string;
  regionsRows: PivotRow[];
  citiesRows: PivotRow[];
  weeks: WeekOpt[];
  /** Форматтер значения (тултип, ось) */
  format: (v: number | null) => string;
  /** Подпись метрики (для тултипа), напр. "Productivity" / "IHS %" */
  valueLabel: string;
  /** Сколько максимум серий показать (топ по total). По умолчанию 8. */
  maxSeries?: number;
};

export function WeeklyComparisonCard({
  title = "Сравнение по неделям",
  regionsRows,
  citiesRows,
  weeks,
  format,
  valueLabel,
  maxSeries = 8,
}: Props) {
  const [tab, setTab] = useState<"regions" | "cities">("regions");
  const rows = tab === "regions" ? regionsRows : citiesRows;

  // Топ-N серий по total (по убыванию). Остальные не рисуем чтобы не было каши.
  const top = useMemo(() => {
    return [...rows]
      .filter((r) => r.total != null)
      .sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
      .slice(0, maxSeries);
  }, [rows, maxSeries]);

  const colorByKey = useMemo(() => {
    const m = new Map<string, string>();
    top.forEach((r, i) => m.set(r.key, PALETTE[i % PALETTE.length]));
    return m;
  }, [top]);

  // Данные для line chart: [{ week: label, [key]: value, ... }]
  const lineData = useMemo(() => {
    return weeks.map((w, i) => {
      const obj: Record<string, number | string | null> = { week: w.label };
      for (const r of top) obj[r.key] = r.values[i];
      return obj;
    });
  }, [weeks, top]);

  // Данные для bar chart: [{ key, total }] — отсортировано (top уже сортирован)
  const barData = useMemo(
    () => top.map((r) => ({ key: r.key, total: r.total ?? 0 })),
    [top],
  );

  const hidden = Math.max(0, rows.filter((r) => r.total != null).length - top.length);

  if (weeks.length === 0 || rows.length === 0) {
    return null;
  }

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      <div className="flex items-baseline justify-between mb-3 lg:mb-4 gap-2 flex-wrap">
        <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
        <div className="flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-0.5">
          <TabBtn active={tab === "regions"} onClick={() => setTab("regions")}>
            Регионы
          </TabBtn>
          <TabBtn active={tab === "cities"} onClick={() => setTab("cities")}>
            Города
          </TabBtn>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Weekly multi-line */}
        <div>
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
            По неделям
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={lineData} margin={{ top: 6, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="week"
                  tick={{ fontSize: 10, fill: "var(--text-subtle)" }}
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                />
                <YAxis
                  tick={{ fontSize: 10, fill: "var(--text-subtle)" }}
                  tickLine={false}
                  axisLine={false}
                  width={42}
                  tickFormatter={(v) => format(v as number)}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--surface-2)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                  formatter={(v: number | string, name: string) => [
                    format(typeof v === "number" ? v : null),
                    name,
                  ]}
                />
                {top.map((r) => (
                  <Line
                    key={r.key}
                    type="monotone"
                    dataKey={r.key}
                    stroke={colorByKey.get(r.key)}
                    strokeWidth={2}
                    dot={false}
                    connectNulls
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Overall bars */}
        <div>
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
            Всего за период · {valueLabel}
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={barData}
                layout="vertical"
                margin={{ top: 6, right: 12, left: 4, bottom: 0 }}
              >
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" horizontal={false} />
                <XAxis
                  type="number"
                  tick={{ fontSize: 10, fill: "var(--text-subtle)" }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => format(v as number)}
                />
                <YAxis
                  type="category"
                  dataKey="key"
                  tick={{ fontSize: 10, fill: "var(--text-muted)" }}
                  tickLine={false}
                  axisLine={false}
                  width={tab === "cities" ? 96 : 80}
                />
                <Tooltip
                  cursor={{ fill: "var(--surface-2)" }}
                  contentStyle={{
                    backgroundColor: "var(--surface-2)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                  formatter={(v: number) => [format(v), valueLabel]}
                />
                <Bar dataKey="total" radius={[0, 4, 4, 0]}>
                  {barData.map((d) => (
                    <Cell key={d.key} fill={colorByKey.get(d.key) ?? "#818cf8"} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Legend (общий для двух графиков — цвета совпадают) */}
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
        {top.map((r) => (
          <div key={r.key} className="flex items-center gap-1.5 text-[11px]">
            <span
              className="w-2.5 h-2.5 rounded-sm shrink-0"
              style={{ backgroundColor: colorByKey.get(r.key) }}
            />
            <span className="text-[var(--text-muted)]">{r.key}</span>
            <span className="text-[var(--text-subtle)] tabular-nums">
              {format(r.total)}
            </span>
          </div>
        ))}
        {hidden > 0 && (
          <span className="text-[11px] text-[var(--text-subtle)]">
            +{hidden} ещё (топ-{maxSeries} показано)
          </span>
        )}
      </div>
    </section>
  );
}

function TabBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
        active
          ? "bg-indigo-500 text-white"
          : "text-[var(--text-muted)] hover:text-[var(--text)]"
      }`}
    >
      {children}
    </button>
  );
}
