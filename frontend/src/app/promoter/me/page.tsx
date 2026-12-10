"use client";
import { PreliminaryNote } from "@/components/PreliminaryNote";

import { fmtKzt } from "@/lib/format";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Coins,
  Info,
  Loader2,
  MapPin,
  Minus,
  Package,
  Percent,
  Store,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, ApiError } from "@/lib/api";
import { KpiProgress, KpiRow, MetricDef } from "@/components/KpiProgress";
import { CHANNEL_COLORS } from "@/lib/channels";

type ShopInfo = {
  id: number | null;
  name: string | null;
  channel: string | null;
  region: string | null;
  city: string | null;
  type: string | null;
  store_grade: string | null;
};

type PromoterInfo = {
  id: number;
  full_name: string;
  channel: string;
  promoter_type: string;
  hired_at: string | null;
  weekly_dayoff: number | null;
  phone: string | null;
  email: string | null;
};

type WeekPoint = {
  week_key: number;
  label: string;
  sales: number;
  stock: number;
  ihs_pct: number | null;
  promoter_count: number | null;
  status: string | null;
};

type CurrentWeekKpi = {
  week_key: number;
  label: string;
  sales: number;
  sales_wow_pct: number | null;
  stock: number;
  ihs_pct: number | null;
  ihs_wow_pp: number | null;
  status: string | null;
};

type MeResponse = {
  promoter: PromoterInfo;
  shop: ShopInfo;
  has_assignment: boolean;
  needs_manual_match: boolean;
  raw_shop_label: string | null;
  current: CurrentWeekKpi | null;
  trend: WeekPoint[];
};

type BonusLine = {
  device_short: string;
  category: string | null;
  units: number;
  rate_kzt: number;
  sum_kzt: number;
  price: number | null;
  source: "promo" | "reference" | "mixed";
};

type KpiComponent = { actual: number; target: number; ach: number | null };
type KpiBreakdown = {
  so: KpiComponent;
  keymodel: KpiComponent;
  n600: KpiComponent;
  n600lite: KpiComponent;
  n400z9d: KpiComponent | null;
  w_so: number;
  w_keymodel: number;
  w_n600: number;
  w_n600lite: number;
  w_n400z9d: number;
  // Схема с октября 2026: показатели и веса зависят от типа магазина
  components?: SeriesComponent[];
  kpi_group_label?: string | null;
};
type SeriesComponent = {
  key: string;
  label: string;
  weight: number;
  actual: number;
  target: number;
  ach: number | null;
};
type KpiWeek = {
  week_key: number;
  label: string;
  so: KpiComponent;
  n600: KpiComponent;
  n600lite: KpiComponent;
  n400z9d: KpiComponent | null;
  overall_pct: number | null;
  worked: boolean;
};

type PendingCategory = {
  key: string;
  label: string;
  rate_hint: string;
  units: number;
};

type BonusResponse = {
  year_month: string | null;
  available_months: string[];
  promoter_type: string;
  status: "ok" | "not_smkt" | "no_assignment" | "no_grid" | "no_grade" | "no_sales";
  grade_used: string | null;
  shop_name: string | null;
  total_kzt: number;
  base_total_kzt: number;
  shop_base_kzt: number;
  promoter_share_count: number;
  kpi_pct: number | null;
  coefficient: number;
  kpi_available: boolean;
  kpi_breakdown: KpiBreakdown | null;
  kpi_weeks: KpiWeek[];
  unrated_units: number;
  pending_categories: PendingCategory[];
  notes: string[];
  lines: BonusLine[];
};

const STATUS_LABEL: Record<string, string> = {
  active: "Работает",
  vacancy: "Вакансия",
  sick_leave: "Больничный",
  vacation: "Отпуск",
  closed: "Закрыт",
  absent: "Не работал",
  unknown: "—",
};

const STATUS_STYLE: Record<string, string> = {
  active: "text-emerald-300 bg-emerald-500/15",
  vacancy: "text-rose-300 bg-rose-500/15",
  sick_leave: "text-amber-300 bg-amber-500/15",
  vacation: "text-sky-300 bg-sky-500/15",
  closed: "text-neutral-300 bg-neutral-500/15",
  unknown: "text-neutral-300 bg-neutral-500/15",
};

const fmt = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("ru-RU").format(n);
const fmt1 = (n: number | null | undefined) =>
  n == null ? "—" : n.toFixed(1);

function WowDelta({
  pct,
  pp,
}: {
  pct?: number | null;
  pp?: number | null;
}) {
  const value = pct ?? pp;
  if (value === null || value === undefined) return null;
  const up = value > 0;
  const down = value < 0;
  const color = up
    ? "text-emerald-400"
    : down
      ? "text-rose-400"
      : "text-[var(--text-subtle)]";
  const Icon = up ? ArrowUpRight : down ? ArrowDownRight : Minus;
  const sign = up ? "+" : "";
  const suffix = pct !== undefined && pct !== null ? "%" : " п.п.";
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs ${color}`}>
      <Icon size={12} />
      {sign}
      {value.toFixed(1)}
      {suffix}
    </span>
  );
}

export default function PromoterMePage() {
  const [data, setData] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const r = await api<MeResponse>("/api/promoter/me");
        setData(r);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-[var(--text-subtle)]">
        <Loader2 size={16} className="animate-spin mr-2" />
        Загружаем данные…
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-700/40 bg-rose-950/20 p-5 text-rose-200 text-sm flex items-start gap-3">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-rose-400" />
        <div>{error}</div>
      </div>
    );
  }

  if (!data) return null;

  const { promoter, shop, current, trend, has_assignment, needs_manual_match } = data;

  return (
    <div className="space-y-4">
      <PreliminaryNote />
      {/* Профиль-строка */}
      <div className="flex items-center gap-2 flex-wrap text-xs text-[var(--text-muted)] px-1">
        <span className="font-medium text-[var(--text)]">{promoter.full_name}</span>
        <span
          className="rounded px-1.5 py-0.5 text-[11px] font-medium text-neutral-900"
          style={{ backgroundColor: CHANNEL_COLORS[promoter.channel] ?? "#9aa3ad" }}
        >
          {promoter.channel}
        </span>
        <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[11px]">
          {promoter.promoter_type}
        </span>
      </div>

      {/* План магазина на месяц и выполнение */}
      {has_assignment && <MyKpi />}

      {/* Shop card */}
      {has_assignment && shop.name && !needs_manual_match ? (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-indigo-500/15 text-indigo-400 flex items-center justify-center shrink-0">
              <Store size={18} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
                Ваш магазин
              </div>
              <div className="text-base font-semibold text-[var(--text)] truncate">
                {shop.name}
              </div>
              <div className="flex items-center gap-1 text-xs text-[var(--text-muted)] mt-0.5">
                <MapPin size={11} />
                {[shop.region, shop.city].filter(Boolean).join(" · ") || "—"}
              </div>
              {(shop.type || shop.store_grade) && (
                <div className="flex items-center gap-2 mt-1.5 text-[10px] text-[var(--text-subtle)]">
                  {shop.type && (
                    <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5">
                      {shop.type}
                    </span>
                  )}
                  {shop.store_grade && (
                    <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5">
                      Grade {shop.store_grade}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-4 flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div className="flex-1 text-sm text-amber-200">
            {needs_manual_match
              ? `Ваш магазин «${data.raw_shop_label ?? shop.name ?? "?"}» не сматчен с реестром — обратитесь к RM`
              : "У вас пока нет назначения на магазин"}
          </div>
        </section>
      )}

      {/* Бонус промоутерам скрыт (решение 14 окт 2026: у промоутера только отметки,
          обучение и продажи). BonusCard ниже оставлен для возможного возврата;
          бэкенд /api/promoter/me/bonus закрыт флагом promoter_bonus_visible. */}

      {/* Current week KPIs */}
      {current && (
        <>
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="text-sm font-semibold text-[var(--text)]">
                За {current.label}
              </div>
              {current.status && (
                <span
                  className={`inline-block rounded px-2 py-0.5 text-[11px] font-medium ${
                    STATUS_STYLE[current.status] ?? STATUS_STYLE.unknown
                  }`}
                >
                  {STATUS_LABEL[current.status] ?? current.status}
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-3">
              <KpiTile
                icon={Package}
                label="Nova TC sales"
                value={fmt(current.sales)}
                tone="indigo"
                wow={<WowDelta pct={current.sales_wow_pct} />}
              />
              <KpiTile
                icon={Store}
                label="Сток"
                value={fmt(current.stock)}
                tone="emerald"
              />
              <KpiTile
                icon={Percent}
                label="IHS"
                value={current.ihs_pct !== null ? `${fmt1(current.ihs_pct)}%` : "—"}
                tone="amber"
                wow={<WowDelta pp={current.ihs_wow_pp} />}
              />
            </div>
          </section>
        </>
      )}

      {/* Trend chart */}
      {trend.length > 0 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-sm font-semibold text-[var(--text)] mb-3">
            Динамика по неделям
          </div>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trend} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                <defs>
                  <linearGradient id="grad-sales" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#818cf8" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#818cf8" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#2a2f3a" strokeDasharray="3 3" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: "var(--text-subtle)" }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: "var(--text-subtle)" }}
                  tickLine={false}
                  axisLine={false}
                  width={36}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--surface-2)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="sales"
                  stroke="#818cf8"
                  strokeWidth={2}
                  fill="url(#grad-sales)"
                  name="Nova TC sales"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {/* Table */}
          <div className="mt-3 -mx-4 overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="text-left px-4 py-1.5 font-medium">Неделя</th>
                  <th className="text-right px-4 py-1.5 font-medium">Sales</th>
                  <th className="text-right px-4 py-1.5 font-medium">Stock</th>
                  <th className="text-right px-4 py-1.5 font-medium">IHS</th>
                  <th className="text-left px-4 py-1.5 font-medium">Статус</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]/40">
                {[...trend].reverse().map((w) => (
                  <tr key={w.week_key} className="hover:bg-[var(--surface-2)]">
                    <td className="px-4 py-1.5 text-[var(--text)] tabular-nums">
                      {w.label}
                    </td>
                    <td className="px-4 py-1.5 text-right text-[var(--text)] tabular-nums">
                      {fmt(w.sales)}
                    </td>
                    <td className="px-4 py-1.5 text-right text-[var(--text-muted)] tabular-nums">
                      {fmt(w.stock)}
                    </td>
                    <td className="px-4 py-1.5 text-right text-[var(--text-muted)] tabular-nums">
                      {w.ihs_pct !== null ? `${fmt1(w.ihs_pct)}%` : "—"}
                    </td>
                    <td className="px-4 py-1.5">
                      {w.status ? (
                        <span
                          className={`inline-block rounded px-1.5 py-0.5 text-[10px] ${
                            STATUS_STYLE[w.status] ?? STATUS_STYLE.unknown
                          }`}
                        >
                          {STATUS_LABEL[w.status] ?? w.status}
                        </span>
                      ) : (
                        <span className="text-[var(--text-subtle)]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {trend.length === 0 && has_assignment && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm text-[var(--text-subtle)] text-center">
          За последние недели данных по магазину ещё нет.
        </div>
      )}
    </div>
  );
}

// ─── components ────────────────────────────────────────────────────────

function KpiTile({
  icon: Icon,
  label,
  value,
  tone,
  wow,
}: {
  icon: typeof Package;
  label: string;
  value: string;
  tone: "indigo" | "emerald" | "amber";
  wow?: React.ReactNode;
}) {
  const toneBg: Record<string, string> = {
    indigo: "bg-indigo-500/10 text-indigo-400",
    emerald: "bg-emerald-500/10 text-emerald-400",
    amber: "bg-amber-500/10 text-amber-400",
  };
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <div className="text-[9px] uppercase tracking-wider text-[var(--text-subtle)] leading-tight">
          {label}
        </div>
        <div
          className={`w-6 h-6 rounded-md flex items-center justify-center ${toneBg[tone]}`}
        >
          <Icon size={11} />
        </div>
      </div>
      <div className="text-lg lg:text-2xl font-semibold tabular-nums tracking-tight text-[var(--text)]">
        {value}
      </div>
      {wow && <div className="mt-0.5">{wow}</div>}
    </div>
  );
}

// ─── Bonus card ──────────────────────────────────────────────────────────

const MONTHS_RU = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];

function fmtMonthLabel(ym: string | null): string {
  if (!ym) return "—";
  const [y, m] = ym.split("-").map(Number);
  return `${MONTHS_RU[m - 1] ?? m} ${y}`;
}


const BONUS_STUB: Record<string, string> = {
  not_smkt: "Бонусная схема пока доступна только для SMKT-промоутеров.",
  no_assignment: "Бонус появится после назначения на магазин.",
  no_grid: "Сетка бонусов за этот месяц ещё не загружена.",
  no_grade: "У вашего магазина не задан грейд — обратитесь к RM.",
  no_sales: "За выбранный месяц продаж пока нет.",
};

function BonusCard() {
  const [data, setData] = useState<BonusResponse | null>(null);
  const [month, setMonth] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const q = month ? `?year_month=${encodeURIComponent(month)}` : "";
    api<BonusResponse>(`/api/promoter/me/bonus${q}`)
      .then((r) => {
        if (!cancelled) setData(r);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof ApiError ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [month]);

  if (loading && !data) {
    return (
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex items-center gap-2 text-sm text-[var(--text-subtle)]">
          <Loader2 size={14} className="animate-spin" /> Загружаем бонус…
        </div>
      </section>
    );
  }
  if (error || !data) {
    return (
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--text-subtle)]">
        Бонус недоступен{error ? `: ${error}` : ""}.
      </section>
    );
  }

  const isOk = data.status === "ok";
  // Июльская схема KPI (4 компонента) — показываем колонку N400/Z9d.
  const kpiV2 = (data.kpi_breakdown?.w_n400z9d ?? 0) > 0;

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center">
            <Coins size={16} />
          </div>
          <div className="text-sm font-semibold text-[var(--text)]">Бонус (оценка)</div>
        </div>
        {data.available_months.length > 0 && (
          <select
            value={data.year_month ?? ""}
            onChange={(e) => setMonth(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-xs text-[var(--text)]"
          >
            {data.available_months.map((m) => (
              <option key={m} value={m}>
                {fmtMonthLabel(m)}
              </option>
            ))}
          </select>
        )}
      </div>

      {data.notes.length > 0 && (
        <div className="mb-3 rounded-lg border border-amber-700/30 bg-amber-950/15 p-3">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-amber-300/80 mb-1.5">
            <Info size={13} /> Пометки
          </div>
          <ul className="space-y-1 text-xs text-[var(--text-muted)]">
            {data.notes.map((n, i) => (
              <li key={i} className="flex gap-1.5">
                <span className="text-amber-400">•</span>
                <span>{n}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!isOk ? (
        <div className="flex items-start gap-2 text-sm text-[var(--text-subtle)] py-2">
          <Info size={15} className="mt-0.5 shrink-0" />
          <span>{BONUS_STUB[data.status] ?? "Бонус недоступен."}</span>
        </div>
      ) : (
        <>
          {/* База — главная цифра; коэффициент → итог */}
          <div className="rounded-lg bg-[var(--surface-2)] p-4">
            <div className="flex items-end justify-between gap-4 flex-wrap">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
                  {data.promoter_share_count > 1 ? "Ваша доля (база)" : "База"}
                </div>
                <div className="text-4xl font-semibold tabular-nums tracking-tight text-[var(--text)]">
                  {fmtKzt(data.base_total_kzt)}
                </div>
                <div className="text-[11px] text-[var(--text-subtle)] mt-1">
                  {data.promoter_share_count > 1
                    ? `база магазина ${fmtKzt(data.shop_base_kzt)} ÷ ${data.promoter_share_count} промоутера`
                    : "Σ продаж магазина × ставка"}
                </div>
              </div>
              {data.kpi_available ? (
                <div className="flex items-center gap-3">
                  <div className="text-center">
                    <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
                      Коэф.
                    </div>
                    <div
                      className={`text-2xl font-semibold tabular-nums ${
                        data.coefficient === 0
                          ? "text-rose-400"
                          : data.coefficient > 1
                            ? "text-emerald-400"
                            : "text-[var(--text)]"
                      }`}
                    >
                      ×{data.coefficient.toFixed(2)}
                    </div>
                  </div>
                  <div className="text-xl text-[var(--text-subtle)] pb-0.5">=</div>
                  <div className="text-right">
                    <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
                      Итог
                    </div>
                    <div className="text-3xl font-semibold tabular-nums tracking-tight text-amber-300">
                      ≈ {fmtKzt(data.total_kzt)}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-right">
                  <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
                    Итог
                  </div>
                  <div className="text-3xl font-semibold tabular-nums tracking-tight text-amber-300">
                    ≈ {fmtKzt(data.total_kzt)}
                  </div>
                  <div className="text-[11px] text-[var(--text-subtle)] mt-1">
                    коэффициент не применён
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 mt-3">
              {data.grade_used && (
                <span className="rounded-md bg-[var(--surface-3)] px-2.5 py-1 text-sm text-[var(--text-muted)]">
                  Грейд <b className="text-[var(--text)]">{data.grade_used}</b>
                </span>
              )}
              {data.kpi_available && data.kpi_pct != null && (
                <span className="rounded-md bg-indigo-500/15 text-indigo-300 px-2.5 py-1 text-sm font-bold tabular-nums">
                  KPI {data.kpi_pct.toFixed(0)}%
                </span>
              )}
            </div>
          </div>

          {data.kpi_available && data.kpi_pct != null && data.kpi_breakdown && (
            <KpiFormula kpiPct={data.kpi_pct} b={data.kpi_breakdown} />
          )}

          {data.kpi_available && data.kpi_weeks.length > 0 && (
            <div className="mt-3">
              <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1.5">
                Выполнение по неделям · факт / таргет
              </div>
              <div className="-mx-4 overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className="text-left px-4 py-1.5 font-medium">Неделя</th>
                      <th className="text-right px-4 py-1.5 font-medium">Продажи</th>
                      <th className="text-right px-4 py-1.5 font-medium">N600</th>
                      <th className="text-right px-4 py-1.5 font-medium">N600 lite</th>
                      {kpiV2 && (
                        <th className="text-right px-4 py-1.5 font-medium">N400/Z9d</th>
                      )}
                      <th className="text-right px-4 py-1.5 font-medium">Общий %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]/40">
                    {data.kpi_weeks.map((w) => (
                      <tr
                        key={w.week_key}
                        className={`hover:bg-[var(--surface-2)] ${
                          w.worked ? "" : "opacity-50"
                        }`}
                      >
                        <td className="px-4 py-1.5 text-[var(--text)] tabular-nums">
                          {w.label}
                          {!w.worked && (
                            <span className="ml-1.5 rounded bg-rose-500/15 text-rose-300 px-1 py-0.5 text-[9px] uppercase tracking-wider align-middle">
                              не работал
                            </span>
                          )}
                        </td>
                        <KpiWeekCell c={w.so} />
                        <KpiWeekCell c={w.n600} />
                        <KpiWeekCell c={w.n600lite} />
                        {kpiV2 && w.n400z9d && <KpiWeekCell c={w.n400z9d} />}
                        <td className="px-4 py-1.5 text-right tabular-nums font-medium whitespace-nowrap">
                          {w.worked ? (
                            <span className={achColor(w.overall_pct)}>
                              {w.overall_pct != null ? `${w.overall_pct.toFixed(0)}%` : "—"}
                            </span>
                          ) : (
                            <span className="text-[var(--text-subtle)]" title="Неделя без работы — в базу не вошла">
                              в базу 0
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {data.kpi_breakdown && (
                    <tfoot className="border-t-2 border-[var(--border-strong)]">
                      <tr>
                        <td className="px-4 py-1.5 text-[var(--text-subtle)] uppercase tracking-wider text-[10px] font-medium">
                          Итого
                        </td>
                        <KpiWeekCell c={data.kpi_breakdown.so} strong />
                        <KpiWeekCell c={data.kpi_breakdown.n600} strong />
                        <KpiWeekCell c={data.kpi_breakdown.n600lite} strong />
                        {kpiV2 && data.kpi_breakdown.n400z9d && (
                          <KpiWeekCell c={data.kpi_breakdown.n400z9d} strong />
                        )}
                        <td className="px-4 py-1.5 text-right tabular-nums font-semibold whitespace-nowrap">
                          <span className={achColor(data.kpi_pct)}>
                            {data.kpi_pct != null ? `${data.kpi_pct.toFixed(0)}%` : "—"}
                          </span>
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          )}
          {data.kpi_available && data.coefficient === 0 && (
            <div className="mt-2 text-[11px] text-rose-300">
              KPI ниже 70% → бонус обнулён (порог схемы).
            </div>
          )}
          {data.kpi_available &&
            ["S", "A"].includes(data.grade_used ?? "") && (
              <div className="mt-2 text-[11px] text-[var(--text-subtle)]">
                Грейд {data.grade_used}: множитель не выше ×1.0 (повышения нет;
                штраф за KPI &lt;70% действует).
              </div>
            )}
          {!data.kpi_available && (
            <div className="mt-2 text-[11px] text-[var(--text-subtle)]">
              KPI-таргеты за месяц не загружены — показана база без коэффициента.
            </div>
          )}

          {data.pending_categories.length > 0 && (
            <div className="mt-3 rounded-lg border border-sky-700/30 bg-sky-950/15 p-3">
              <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-sky-300/80 mb-1.5">
                <Info size={13} /> Скоро в бонусе
              </div>
              <ul className="space-y-1 text-xs">
                {data.pending_categories.map((c) => (
                  <li key={c.key} className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">{c.label}</span>
                    <span className="tabular-nums text-[var(--text-subtle)]">
                      {fmt(c.units)} шт · ставка {c.rate_hint} ·{" "}
                      <span className="text-sky-300">скоро</span>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="text-[10px] text-[var(--text-subtle)] mt-1.5">
                Эти категории входят в схему, но точные ставки ещё уточняются —
                суммы по ним появятся позже.
              </div>
            </div>
          )}

          <div className="mt-3 -mx-4 overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="text-left px-4 py-1.5 font-medium">Модель</th>
                  <th className="text-right px-4 py-1.5 font-medium">Шт</th>
                  <th className="text-right px-4 py-1.5 font-medium">Цена</th>
                  <th className="text-right px-4 py-1.5 font-medium">Ставка</th>
                  <th className="text-right px-4 py-1.5 font-medium">Сумма</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]/40">
                {data.lines.map((ln) => (
                  <tr key={ln.device_short} className="hover:bg-[var(--surface-2)]">
                    <td className="px-4 py-1.5 text-[var(--text)]">
                      {ln.device_short}
                      {ln.source !== "promo" && (
                        <span
                          className="ml-1 text-[var(--text-subtle)]"
                          title="Справочная ставка (цена не из промоплана)"
                        >
                          *
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-1.5 text-right tabular-nums">{ln.units}</td>
                    <td className="px-4 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
                      {ln.price != null ? fmtKzt(ln.price) : "—"}
                    </td>
                    <td className="px-4 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
                      {ln.rate_kzt > 0 ? fmtKzt(ln.rate_kzt) : "—"}
                    </td>
                    <td className="px-4 py-1.5 text-right tabular-nums font-medium text-[var(--text)]">
                      {fmtKzt(ln.sum_kzt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="mt-3 space-y-0.5 text-[11px] text-[var(--text-subtle)]">
            <li>
              • Ставка = промо-цена × грейд-%; итог = база × KPI-коэффициент
              (SO 40% + Key Model 60%; &lt;70% → 0). Оценка по продажам
              магазина, без оклада.
            </li>
            {data.promoter_share_count > 1 && (
              <li>
                • Таблица ниже — продажи всего магазина; ваша база = их сумма ÷{" "}
                {data.promoter_share_count} промоутера. KPI — общий по магазину.
              </li>
            )}
            {data.lines.some((l) => l.source !== "promo") && (
              <li>
                • <span className="text-[var(--text-muted)]">*</span> — справочная
                ставка (промо-цена за этот месяц не загружена).
              </li>
            )}
            {data.unrated_units > 0 && (
              <li>
                • {data.unrated_units} шт продано по моделям без ставки
                (Pro-версии / аксессуары) — не учтены.
              </li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}

function achColor(pct: number | null): string {
  return pct == null
    ? "text-[var(--text-subtle)]"
    : pct >= 100
      ? "text-emerald-400"
      : pct >= 70
        ? "text-[var(--text)]"
        : "text-rose-400";
}

// Объяснение, откуда взялся KPI%: KPI = вес·выполнение по каждому компоненту.
function KpiFormula({ kpiPct, b }: { kpiPct: number; b: KpiBreakdown }) {
  // Компоненты KPI зависят от месяца: до июля — SO + Key Model(N600+lite);
  // с июля — SO/TTL TC + N600 + N600 lite + N400/Z9d (у выпавших вес = 0).
  // С октября 2026 набор показателей приходит списком (components), а выполнение
  // каждого в KPI режется по 130% («максимальное перевыполнение»).
  const series = (b.components?.length ?? 0) > 0;
  const allTerms: { label: string; w: number; c: KpiComponent | null }[] = series
    ? b.components!.map((x) => ({
        label: x.label,
        w: x.weight,
        // как в файле таргетов: показатель ниже 70% даёт в KPI 0
        c: { actual: x.actual, target: x.target, ach: x.ach != null && x.ach >= 0.7 ? x.ach : x.ach != null ? 0 : null },
      }))
    : [
        { label: "Продажи (SO / TTL TC)", w: b.w_so, c: b.so },
        { label: "Key Model (N600 + lite)", w: b.w_keymodel, c: b.keymodel },
        { label: "N600", w: b.w_n600, c: b.n600 },
        { label: "N600 lite", w: b.w_n600lite, c: b.n600lite },
        { label: "N400/Z9d", w: b.w_n400z9d, c: b.n400z9d },
      ];
  const terms = allTerms.filter(
    (t): t is { label: string; w: number; c: KpiComponent } =>
      t.w > 0 && t.c != null,
  );
  const totalW = terms.reduce((s, t) => s + t.w, 0);

  return (
    <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/50 p-3">
      <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-2">
        Откуда KPI {kpiPct.toFixed(0)}%
        {b.kpi_group_label && <span className="ml-1 normal-case">· {b.kpi_group_label}</span>}
      </div>
      <div className="space-y-1.5">
        {terms.map((t) => {
          const wPct = totalW > 0 ? (t.w / totalW) * 100 : 0;
          const ach = t.c.ach != null ? t.c.ach * 100 : null;
          const contrib = ach != null ? (wPct / 100) * ach : null;
          return (
            <div
              key={t.label}
              className="flex items-center justify-between gap-2 text-xs flex-wrap"
            >
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--text-muted)]">{t.label}</span>
                <span className="rounded bg-[var(--surface-3)] px-1.5 py-0.5 text-[10px] text-[var(--text-subtle)]">
                  вес {wPct.toFixed(0)}%
                </span>
              </div>
              <div className="tabular-nums text-[var(--text-subtle)]">
                {fmt(t.c.actual)} / {fmt(t.c.target)}{" "}
                <span className={achColor(ach)}>
                  {ach != null ? `${ach.toFixed(0)}%` : "—"}
                </span>
                {" → "}
                <b className="text-[var(--text)]">
                  {contrib != null ? `${contrib.toFixed(0)}%` : "—"}
                </b>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 pt-2 border-t border-[var(--border)]/60 text-xs text-[var(--text-muted)] tabular-nums">
        {terms
          .map((t) => {
            const wPct = totalW > 0 ? (t.w / totalW) * 100 : 0;
            const ach = t.c.ach != null ? t.c.ach * 100 : 0;
            return `${wPct.toFixed(0)}%×${ach.toFixed(0)}%`;
          })
          .join(" + ")}{" "}
        = <b className="text-[var(--text)]">{kpiPct.toFixed(0)}%</b>
      </div>
      {series && (
        <div className="mt-1.5 text-[11px] text-[var(--text-subtle)]">
          Показатель с выполнением ниже 70% даёт в KPI 0. KPI ниже 70% — бонус 0, от 70% — база целиком.
        </div>
      )}
    </div>
  );
}

function KpiWeekCell({ c, strong }: { c: KpiComponent; strong?: boolean }) {
  const pct = c.ach != null ? c.ach * 100 : null;
  const color = achColor(pct);
  return (
    <td className="px-4 py-1.5 text-right tabular-nums whitespace-nowrap">
      <span className={strong ? "font-medium text-[var(--text)]" : "text-[var(--text)]"}>
        {fmt(c.actual)}
      </span>
      <span className="text-[var(--text-subtle)]"> / {fmt(c.target)}</span>
      <span className={`ml-1.5 ${color}`}>
        {pct != null ? `${pct.toFixed(0)}%` : "—"}
      </span>
    </td>
  );
}


type KpiMe = {
  has_target: boolean; reason?: string; month_label?: string | null; sales_through?: string | null;
  weeks_loaded?: number; weeks_in_month?: number; series_scheme?: boolean;
  metric_defs?: MetricDef[]; shop?: KpiRow;
};

/** Выполнение плана магазина (те же цифры, что в отчёте «Выполнение KPI»). */
function MyKpi() {
  const [d, setD] = useState<KpiMe | null>(null);
  useEffect(() => {
    api<KpiMe>("/api/promoter/me/kpi").then(setD).catch(() => setD(null));
  }, []);
  if (!d) return null;
  if (!d.has_target || !d.shop)
    return d.reason ? <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--text-subtle)]">{d.reason}</div> : null;
  return (
    <KpiProgress title="План магазина" row={d.shop} defs={d.metric_defs ?? []} series={!!d.series_scheme}
                 monthLabel={d.month_label ?? null} salesThrough={d.sales_through ?? null}
                 weeksLoaded={d.weeks_loaded ?? 0} weeksInMonth={d.weeks_in_month ?? 0} />
  );
}
