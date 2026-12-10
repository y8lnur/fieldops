"use client";

import { fmtKzt, fmtMonth } from "@/lib/format";
import { useEffect, useState } from "react";
import { Calendar, Loader2, Target, TrendingUp } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";

type GridSummary = {
  id: number;
  year_month: string;
  notes: string | null;
  rates_count: number;
  focus_models_count: number;
  multipliers_count: number;
  created_at: string;
  updated_at: string;
};

type Rate = {
  device_short: string;
  store_grade: string | null;
  category: string | null;
  rate_kzt: number;
};

const GRADE_ORDER = ["S", "A", "B", "C", "D"];
type Multiplier = {
  type: "kpi" | "focus" | "productivity" | string;
  tier_from: number;
  tier_to: number | null;
  multiplier: number;
  label: string | null;
};

const MULT_LABEL: Record<string, string> = {
  kpi: "Множитель KPI (S/A — не выше ×1.0)",
  focus: "Focus (legacy)",
  productivity: "Productivity (legacy)",
};

type GridDetail = {
  id: number;
  year_month: string;
  notes: string | null;
  rates: Rate[];
  focus_models: string[];
  multipliers: Multiplier[];
  created_at: string;
  updated_at: string;
};

const fmtPct = (n: number | null) =>
  n == null ? "+" : `${(n * 100).toFixed(0)}%`;
const fmtMult = (n: number) => `×${n.toFixed(2)}`;


export default function BonusGridsPage() {
  const { user } = useAuth();
  const [grids, setGrids] = useState<GridSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<GridDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<GridSummary[]>("/api/bonus-grids")
      .then((rs) => {
        setGrids(rs);
        if (rs.length > 0) setSelected(rs[0].year_month);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!selected) return;
    setLoadingDetail(true);
    api<GridDetail>(`/api/bonus-grids/${selected}`)
      .then(setDetail)
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)))
      .finally(() => setLoadingDetail(false));
  }, [selected]);

  if (!user) return null;

  return (
    <div className="space-y-5">
      <header>
        <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Admin</div>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
          Bonus Grids
        </h1>
        <p className="text-sm text-[var(--text-subtle)] mt-1">
          Справочник ставок и множителей. Импортируется через
          <code className="text-[var(--text-muted)]"> scripts/import_bonus_grid.py</code>
        </p>
      </header>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--text-subtle)]">
          <Loader2 size={14} className="animate-spin" />
          Загрузка...
        </div>
      ) : grids.length === 0 ? (
        <div className="text-center py-12 text-sm text-[var(--text-subtle)]">
          Пока ни одной сетки. Запусти{" "}
          <code className="text-[var(--text-muted)]">
            python -m scripts.import_bonus_grid &lt;xlsx&gt; YYYY-MM
          </code>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[200px_1fr] gap-4">
          {/* Список месяцев */}
          <aside className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 space-y-1">
            {grids.map((g) => (
              <button
                key={g.id}
                onClick={() => setSelected(g.year_month)}
                className={`w-full text-left rounded-lg px-3 py-2 text-sm transition ${
                  selected === g.year_month
                    ? "bg-indigo-500/15 text-indigo-200 border border-indigo-500/40"
                    : "hover:bg-[var(--surface-2)] text-[var(--text-muted)]"
                }`}
              >
                <div className="font-medium flex items-center gap-1.5">
                  <Calendar size={12} />
                  {fmtMonth(g.year_month)}
                </div>
                <div className="text-[10px] text-[var(--text-subtle)] mt-0.5">
                  {g.rates_count} моделей · {g.focus_models_count} focus
                </div>
              </button>
            ))}
          </aside>

          {/* Детали */}
          <main className="space-y-4">
            {loadingDetail ? (
              <div className="flex items-center gap-2 py-12 justify-center text-sm text-[var(--text-subtle)]">
                <Loader2 size={14} className="animate-spin" />
                Загрузка...
              </div>
            ) : detail ? (
              <>
                <GridHeader detail={detail} />
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  <div className="lg:col-span-2">
                    <Card
                      title="Ставки по моделям × грейд"
                      subtitle={`${new Set(detail.rates.map((r) => r.device_short)).size} моделей`}
                    >
                      <RatesTable rates={detail.rates} focusSet={new Set(detail.focus_models)} />
                    </Card>
                  </div>
                  <div className="space-y-4">
                    <Card title="Фокусные модели" subtitle={`${detail.focus_models.length}`} icon={<Target size={14} className="text-indigo-400" />}>
                      <FocusList items={detail.focus_models} />
                    </Card>
                    <Card title="Множители" subtitle={`${detail.multipliers.length}`} icon={<TrendingUp size={14} className="text-emerald-400" />}>
                      <MultipliersList items={detail.multipliers} />
                    </Card>
                  </div>
                </div>
              </>
            ) : null}
          </main>
        </div>
      )}
    </div>
  );
}

function GridHeader({ detail }: { detail: GridDetail }) {
  const totalRate = detail.rates.reduce((s, r) => s + r.rate_kzt, 0);
  const avgRate = detail.rates.length > 0 ? totalRate / detail.rates.length : 0;
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-[var(--text)]">
            Сетка · {fmtMonth(detail.year_month)}
          </h2>
          {detail.notes && (
            <div className="text-sm text-[var(--text-subtle)] mt-1">{detail.notes}</div>
          )}
        </div>
        <div className="text-xs text-[var(--text-subtle)] space-y-0.5">
          <div>Обновлено: {new Date(detail.updated_at).toLocaleString("ru-RU")}</div>
          <div>Средняя ставка: <span className="text-[var(--text-muted)]">{fmtKzt(avgRate)}</span></div>
        </div>
      </div>
    </div>
  );
}

function Card({
  title, subtitle, icon, children,
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-baseline justify-between mb-3">
        <div className="flex items-center gap-2">
          {icon}
          <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
        </div>
        {subtitle && <div className="text-xs text-[var(--text-subtle)]">{subtitle}</div>}
      </div>
      {children}
    </section>
  );
}

function RatesTable({ rates, focusSet }: { rates: Rate[]; focusSet: Set<string> }) {
  // Пивот: модель → { категория, ставка по грейду }
  const byDevice = new Map<
    string,
    { category: string | null; byGrade: Map<string, number> }
  >();
  let hasNull = false;
  for (const r of rates) {
    let d = byDevice.get(r.device_short);
    if (!d) {
      d = { category: r.category, byGrade: new Map() };
      byDevice.set(r.device_short, d);
    }
    if (r.store_grade == null) hasNull = true;
    d.byGrade.set(r.store_grade ?? "—", r.rate_kzt);
  }
  const devices = [...byDevice.keys()];
  const cols = [
    ...GRADE_ORDER.filter((g) =>
      devices.some((dev) => byDevice.get(dev)!.byGrade.has(g)),
    ),
    ...(hasNull ? ["—"] : []),
  ];

  const cell = (rate: number | undefined) =>
    rate === undefined ? (
      <span className="text-[var(--text-subtle)]">·</span>
    ) : rate === 0 ? (
      <span className="text-[var(--text-subtle)]">0</span>
    ) : (
      fmtKzt(rate)
    );

  return (
    <div className="-mx-4 max-h-[640px] overflow-auto">
      <table className="min-w-full text-sm">
        <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
          <tr>
            <th className="text-left px-4 py-2 font-medium">Модель</th>
            <th className="text-left px-3 py-2 font-medium">Категория</th>
            {cols.map((g) => (
              <th key={g} className="text-right px-3 py-2 font-medium">
                {g === "—" ? "Все" : g}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {devices.map((dev) => {
            const d = byDevice.get(dev)!;
            return (
              <tr key={dev} className="hover:bg-[var(--surface-2)]">
                <td className="px-4 py-1.5 whitespace-nowrap">
                  <span className="font-medium text-[var(--text)]">{dev}</span>
                  {focusSet.has(dev) && (
                    <span className="ml-2 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                      <Target size={9} />
                      focus
                    </span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-[var(--text-subtle)] text-xs">
                  {d.category ?? "—"}
                </td>
                {cols.map((g) => (
                  <td
                    key={g}
                    className="px-3 py-1.5 text-right tabular-nums text-[var(--text)]"
                  >
                    {cell(d.byGrade.get(g))}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FocusList({ items }: { items: string[] }) {
  if (items.length === 0) {
    return <div className="text-xs text-[var(--text-subtle)]">Не задано</div>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((m) => (
        <span
          key={m}
          className="rounded px-2 py-1 text-xs bg-indigo-500/15 text-indigo-200 border border-indigo-500/30"
        >
          {m}
        </span>
      ))}
    </div>
  );
}

function MultipliersList({ items }: { items: Multiplier[] }) {
  const types = ["kpi", "focus", "productivity"].filter((t) =>
    items.some((m) => m.type === t),
  );
  if (types.length === 0) {
    return <div className="text-xs text-[var(--text-subtle)]">Не задано</div>;
  }
  return (
    <div className="space-y-3 text-xs">
      {types.map((t) => (
        <div key={t}>
          <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1.5">
            {MULT_LABEL[t] ?? t}
          </div>
          <div className="space-y-1">
            {items
              .filter((m) => m.type === t)
              .map((m, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between gap-2 rounded px-2 py-1 bg-[var(--surface-2)]"
                >
                  <span className="text-[var(--text-muted)]">
                    {m.label ?? `${fmtPct(m.tier_from)} – ${fmtPct(m.tier_to)}`}
                  </span>
                  <span
                    className={`font-semibold tabular-nums ${
                      m.multiplier > 1
                        ? "text-emerald-400"
                        : m.multiplier < 1
                          ? "text-rose-400"
                          : "text-[var(--text-muted)]"
                    }`}
                  >
                    {fmtMult(m.multiplier)}
                  </span>
                </div>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}
