"use client";
import { PreliminaryNote } from "@/components/PreliminaryNote";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2, RefreshCw, Target } from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { MultiSelect } from "@/components/MultiSelect";
import { SortableTh } from "@/components/SortableTh";
import { useSort } from "@/lib/useSort";
import { downloadXlsx } from "@/lib/exportXlsx";

type Metric = { actual: number; target: number; pct: number | null };
type Row = {
  key: string;
  channel: string | null;
  region: string | null;
  city: string | null;
  grade: string | null;
  shops: number;
  ttl_tc: Metric;
  n600: Metric;
  n600lite: Metric;
  n400z9d: Metric;
  kpi_pct: number | null;
  metrics: Record<string, Metric>;
  kpi_group: string | null;
  stock?: Record<string, number>;
  rate?: Record<string, number>;
};
type MetricDef = { key: string; label: string; weight: string };
type TrendPoint = {
  week_key: number;
  label: string;
  ttl_tc: Metric;
  n600: Metric;
  n600lite: Metric;
  n400z9d: Metric;
  kpi_pct: number | null;
};
type PageOut = {
  year_month: string | null;
  available_months: string[];
  month_label: string | null;
  week_keys: number[];
  month_week_keys: number[];
  target_weeks: number[];
  target_basis: "month" | "loaded";
  // таргет задан на месяц целиком (с сентября 2026) — недель у него нет
  monthly_target: boolean;
  // схема с октября 2026: серии, веса по типу магазина
  series_scheme: boolean;
  metric_defs: MetricDef[];
  stock_week?: string | null;
  rate_weeks?: string[];
  available_weeks: { week_key: number; label: string }[];
  capped: boolean;
  overall: Row;
  by_channel: Row[];
  by_region: Row[];
  by_city: Row[];
  by_shop: Row[];
  trend: TrendPoint[];
  channels: string[];
  regions: string[];
  cities: string[];
  shop_types: string[];
  store_grades: string[];
  notes: string[];
};

const MONTHS_RU = ["", "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const monthLabel = (ym: string) => `${MONTHS_RU[Number(ym.slice(5, 7))]} ${ym.slice(0, 4)}`;

// Набор показателей и веса приходят с бэкенда (metric_defs): до сентября 2026 —
// TTL TC / N600 / N600 lite / N400/Z9d, с октября — серии и AiOT/TWS/PC-Pad.
const METRIC_COLORS = ["#0d7dff", "#22c55e", "#a855f7", "#f59e0b", "#14b8a6", "#ec4899"];
const GROUP_LABELS: Record<string, string> = {
  T: "Mechta T",
  O5: "Mechta O / Sulpak 5",
  S7: "Sulpak 7 / TD SMKT",
  J: "JMKT (штат)",
};
const ZERO: Metric = { actual: 0, target: 0, pct: null };

type TabKey = "region" | "city" | "shop" | "channel";
const TABS: { key: TabKey; label: string }[] = [
  { key: "region", label: "Регионы" },
  { key: "city", label: "Города" },
  { key: "shop", label: "Магазины" },
  { key: "channel", label: "Каналы" },
];

function pctClass(p: number | null | undefined): string {
  if (p == null) return "text-[var(--text-subtle)]";
  if (p >= 100) return "text-emerald-400";
  if (p >= 90) return "text-indigo-300";
  if (p >= 70) return "text-amber-400";
  return "text-rose-400";
}
function pctBar(p: number | null | undefined): string {
  if (p == null) return "bg-[var(--surface-3)]";
  if (p >= 100) return "bg-emerald-500";
  if (p >= 90) return "bg-indigo-500";
  if (p >= 70) return "bg-amber-500";
  return "bg-rose-500";
}
const fmt = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 0 });

/** Плоская строка для сортировки (useSort умеет только верхний уровень):
 *  проценты показателей лежат под их ключами из metric_defs. */
type FlatRow = {
  key: string;
  sub: string;
  shops: number;
  kpi_pct: number | null;
  raw: Row;
  [metric: string]: string | number | null | Row;
};
type SortKey = string;

// ── Сток и WOS ─────────────────────────────────────────────────────────
// WOS (weeks of supply) = сток ÷ средние продажи в неделю за последние 4 недели:
// на сколько недель хватит товара при текущем темпе.
const WOS_OVER = 8; // запас больше 8 недель продаж — товар залежался

type StockState = "none" | "short" | "over" | "idle" | "ok";

function stockState(m: Metric, stock: number | undefined, rate: number | undefined): StockState | null {
  if (stock === undefined) return null;
  const need = Math.max(m.target - m.actual, 0);
  if (need > 0 && stock <= 0) return "none";
  if (need > 0 && stock < need) return "short";
  if ((rate ?? 0) <= 0) return stock > 0 ? "idle" : "ok";
  if (stock / (rate as number) > WOS_OVER) return "over";
  return "ok";
}

const STOCK_TONE: Record<StockState, string> = {
  none: "text-rose-400",
  short: "text-amber-400",
  over: "text-sky-400",
  idle: "text-sky-400",
  ok: "text-[var(--text-subtle)]",
};

function wosText(stock: number, rate: number | undefined): string {
  if ((rate ?? 0) <= 0) return stock > 0 ? "нет продаж" : "—";
  const w = stock / (rate as number);
  return `${w >= 10 ? w.toFixed(0) : w.toFixed(1).replace(".", ",")} нед`;
}

/** Ячейка показателя: % с полоской (метка 70%), факт/таргет и, по желанию,
 *  строка «сток · WOS» с цветом по риску. */
function MetricCell({
  m, stock, rate, showStock, series, strong,
}: {
  m: Metric; stock?: number; rate?: number; showStock: boolean; series: boolean; strong?: boolean;
}) {
  const below = series && m.pct != null && m.target > 0 && m.pct < 70;
  const st = showStock ? stockState(m, stock, rate) : null;
  const need = Math.max(m.target - m.actual, 0);
  return (
    <div className="flex flex-col items-end gap-0.5 min-w-[84px]">
      <div className="flex items-baseline gap-1">
        <span
          className={`text-xs ${strong ? "font-semibold" : "font-medium"} ${pctClass(m.pct)}`}
          title={below ? "Ниже 70% — по схеме этот показатель даёт в KPI 0" : undefined}
        >
          {m.pct != null ? `${m.pct}%` : "—"}
        </span>
        {below && <span className="text-[9px] text-rose-400">→0</span>}
      </div>
      {m.target > 0 && (
        <div className="relative h-1 w-[72px] rounded-full bg-[var(--surface-3)] overflow-hidden">
          <div className={`h-full rounded-full ${pctBar(m.pct)}`} style={{ width: `${Math.min(m.pct ?? 0, 100)}%` }} />
          <div className="absolute top-0 bottom-0 w-px bg-[var(--text-subtle)]/60" style={{ left: "70%" }} />
        </div>
      )}
      <div className="text-[10px] text-[var(--text-subtle)] tabular-nums">
        {fmt(m.actual)}/{fmt(m.target)}
      </div>
      {st && stock !== undefined && (
        <div
          className={`text-[10px] tabular-nums ${STOCK_TONE[st]}`}
          title={
            `Сток ${fmt(stock)} шт · продажи ${rate != null ? rate.toFixed(1) : "0"} шт/нед` +
            (need > 0 ? ` · до плана осталось ${fmt(need)} шт` : " · план выполнен")
          }
        >
          {st === "none" ? "нет стока" : `сток ${fmt(stock)} · ${wosText(stock, rate)}`}
        </div>
      )}
    </div>
  );
}

export default function KpiAchievementPage() {
  const { user } = useAuth();
  // Доступ: admin или выданный в админке флаг can_view_kpi_achievement
  // (данные бэкенд режет скоупом пользователя).
  // + RM/BA (с 16 окт 2026) — данные режет скоуп на бэкенде.
  const isAdmin = user?.role === "admin" || !!user?.can_view_kpi_achievement ||
    (user?.role === "manager" && (!user.position || user.position === "RM" || user.position === "BA"));
  const [data, setData] = useState<PageOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [ym, setYm] = useState<string>("");
  const [selWeeks, setSelWeeks] = useState<number[]>([]);
  const [selChannels, setSelChannels] = useState<string[]>([]);
  const [selRegions, setSelRegions] = useState<string[]>([]);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selTypes, setSelTypes] = useState<string[]>([]);
  const [selGrades, setSelGrades] = useState<string[]>([]);
  // «month» — факт с начала месяца против ПОЛНОГО месячного таргета (выполнение
  // плана месяца); «loaded» — только недели, за которые залиты продажи.
  const [basis, setBasis] = useState<"month" | "loaded">("month");
  const [tab, setTab] = useState<TabKey>("region");
  const [showStock, setShowStock] = useState(true);
  // фильтр строк по риску стока: все / нет стока / не хватит до плана / залежался
  const [risk, setRisk] = useState<"all" | "none" | "short" | "over">("all");

  const load = useCallback(async () => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (ym) qs.set("year_month", ym);
      if (selWeeks.length) qs.set("weeks", selWeeks.join(","));
      if (selChannels.length) qs.set("channels", selChannels.join(","));
      if (selRegions.length) qs.set("regions", selRegions.join(","));
      if (selCities.length) qs.set("cities", selCities.join(","));
      if (selTypes.length) qs.set("shop_types", selTypes.join(","));
      if (selGrades.length) qs.set("store_grades", selGrades.join(","));
      qs.set("target_basis", basis);
      const r = await api<PageOut>(`/api/kpi-achievement/page?${qs.toString()}`);
      setData(r);
      if (!ym && r.year_month) setYm(r.year_month);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, ym, selWeeks, selChannels, selRegions, selCities, selTypes, selGrades, basis]);

  useEffect(() => {
    void load();
  }, [load]);

  const defs = useMemo(
    () => (data?.metric_defs ?? []).map((d, i) => ({ ...d, color: METRIC_COLORS[i % METRIC_COLORS.length] })),
    [data],
  );
  const met = (r: Row, k: string): Metric => r.metrics?.[k] ?? ZERO;

  const rows: Row[] = useMemo(() => {
    if (!data) return [];
    if (tab === "region") return data.by_region;
    if (tab === "city") return data.by_city;
    if (tab === "channel") return data.by_channel;
    return data.by_shop;
  }, [data, tab]);

  const flat: FlatRow[] = useMemo(
    () =>
      rows.map((r) => {
        const fr: FlatRow = {
          key: r.key,
          sub:
            tab === "shop"
              ? [
                  r.channel,
                  r.city,
                  r.grade ? `грейд ${r.grade}` : null,
                  r.kpi_group ? GROUP_LABELS[r.kpi_group] ?? r.kpi_group : null,
                ].filter(Boolean).join(" · ")
              : tab === "city"
                ? r.region ?? ""
                : "",
          shops: r.shops,
          kpi_pct: r.kpi_pct,
          raw: r,
        };
        for (const d of defs) fr[d.key] = r.metrics?.[d.key]?.pct ?? null;
        return fr;
      }),
    [rows, tab, defs],
  );
  const series = data?.series_scheme ?? false;
  // по строке: какие риски стока в ней есть (по всем показателям)
  const rowRisks = (r: Row): Set<StockState> => {
    const out = new Set<StockState>();
    for (const d of defs) {
      const st = stockState(met(r, d.key), r.stock?.[d.key], r.rate?.[d.key]);
      if (st) out.add(st === "idle" ? "over" : st);
    }
    return out;
  };
  const visible = useMemo(
    () => (risk === "all" ? flat : flat.filter((f) => rowRisks(f.raw).has(risk))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flat, risk, defs],
  );
  const { rows: sorted, sort } = useSort<FlatRow, SortKey>(visible, "kpi_pct", "desc");

  // Сводка по магазинам (не зависит от вкладки): сколько дотягивает до 70% и
  // сколько ячеек с риском по стоку.
  const summary = useMemo(() => {
    const shops = data?.by_shop ?? [];
    let pass = 0, none = 0, short = 0, over = 0;
    for (const r of shops) {
      if ((r.kpi_pct ?? 0) >= 70) pass += 1;
      for (const d of defs) {
        const st = stockState(met(r, d.key), r.stock?.[d.key], r.rate?.[d.key]);
        if (st === "none") none += 1;
        else if (st === "short") short += 1;
        else if (st === "over" || st === "idle") over += 1;
      }
    }
    return { total: shops.length, pass, none, short, over };
  }, [data, defs]);

  const trendData = useMemo(
    () =>
      (data?.trend ?? []).map((t) => ({
        label: t.label.replace(/^\d{4}-/, ""),
        kpi: t.kpi_pct,
        ttl_tc: t.ttl_tc.pct,
        n600: t.n600.pct,
        n600lite: t.n600lite.pct,
        n400z9d: t.n400z9d.pct,
      })),
    [data],
  );

  const exportXlsx = () => {
    if (!data) return;
    const tabLabel = TABS.find((t) => t.key === tab)?.label ?? "";
    void downloadXlsx<FlatRow>(
      `kpi_vypolnenie_${tab}_${data.year_month ?? ""}`,
      tabLabel,
      [
        { header: tab === "shop" ? "Магазин" : tabLabel, value: (r) => r.key },
        ...(tab === "shop"
          ? [
              { header: "Канал", value: (r: FlatRow) => r.raw.channel },
              { header: "Регион", value: (r: FlatRow) => r.raw.region },
              { header: "Город", value: (r: FlatRow) => r.raw.city },
              { header: "Грейд", value: (r: FlatRow) => r.raw.grade },
            ]
          : [{ header: "Магазинов", value: (r: FlatRow) => r.shops }]),
        ...(tab === "shop" && data.series_scheme
          ? [{
              header: "Тип магазина",
              value: (r: FlatRow) => (r.raw.kpi_group ? GROUP_LABELS[r.raw.kpi_group] ?? r.raw.kpi_group : null),
            }]
          : []),
        ...defs.flatMap((d) => [
          { header: `${d.label} факт`, value: (r: FlatRow) => met(r.raw, d.key).actual },
          { header: `${d.label} таргет`, value: (r: FlatRow) => met(r.raw, d.key).target },
          { header: `${d.label} %`, value: (r: FlatRow) => met(r.raw, d.key).pct },
          { header: `${d.label} сток`, value: (r: FlatRow) => r.raw.stock?.[d.key] ?? null },
          {
            header: `${d.label} WOS, нед`,
            value: (r: FlatRow) => {
              const st = r.raw.stock?.[d.key];
              const rt = r.raw.rate?.[d.key] ?? 0;
              return st != null && rt > 0 ? Math.round((st / rt) * 10) / 10 : null;
            },
          },
        ]),
        { header: "KPI %", value: (r) => r.kpi_pct },
      ],
      sorted,
    );
  };

  const monthly = data?.monthly_target ?? false;

  const periodNote = data
    ? monthly
      ? `${data.month_label ?? ""} · таргет на месяц, продажи за ${data.week_keys.length} нед.`
      : data.target_basis === "month"
      ? `${data.month_label ?? ""} · план за ${data.month_week_keys.length} нед., продажи за ${data.week_keys.length}`
      : `${data.month_label ?? ""} · ${data.week_keys.length} нед. с продажами`
    : "";

  // Раздел скрыт от всех, кроме админов (эндпоинт тоже под require_admin).
  if (!user) return null;
  if (!isAdmin) {
    return (
      <div className="rounded-xl border border-amber-500/40 bg-amber-500/15 p-6 text-[var(--text)]">
        <div className="flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div>
            <div className="font-medium">Доступ запрещён</div>
            <div className="text-sm mt-1 text-[var(--text-muted)]">
              Доступ к странице выдаёт администратор (раздел «Пользователи»).
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Аналитика</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">
            Выполнение KPI
          </h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Факт против таргета по показателям схемы — по регионам, городам и магазинам.
            Набор и веса зависят от месяца: до сентября TTL TC / N600 / N600 lite / N400/Z9d,
            с октября — TTL TC / N600 series / Z9 series / AiOT (у Mechta T — TWS и PC/Pad). Без бонусов.
          </p>
          <div className="mt-2 max-w-xl"><PreliminaryNote /></div>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
        >
          {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          Обновить
        </button>
      </header>

      {error && (
        <div className="text-sm text-rose-400 bg-rose-500/15 border border-rose-500/40 rounded-lg p-3">{error}</div>
      )}

      {/* Фильтры */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-4">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          <label className="block">
            <span className="block text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">Месяц</span>
            <select
              value={ym}
              onChange={(e) => {
                setYm(e.target.value);
                setSelWeeks([]);
              }}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-sm text-[var(--text)]"
            >
              {(data?.available_months ?? []).map((m) => (
                <option key={m} value={m}>{monthLabel(m)}</option>
              ))}
            </select>
          </label>
          {!monthly && (
          <MultiSelect
            label="Неделя"
            options={(data?.available_weeks ?? []).map((w) => String(w.week_key))}
            optionLabels={Object.fromEntries((data?.available_weeks ?? []).map((w) => [String(w.week_key), w.label]))}
            placeholder="весь месяц"
            selected={selWeeks.map(String)}
            onChange={(v) => setSelWeeks(v.map(Number))}
          />
          )}
          <MultiSelect label="Канал" options={data?.channels ?? []} selected={selChannels} onChange={setSelChannels} />
          <MultiSelect label="Регион" options={data?.regions ?? []} selected={selRegions} onChange={setSelRegions} />
          <MultiSelect label="Город" options={data?.cities ?? []} selected={selCities} onChange={setSelCities} />
          <MultiSelect label="Тип магазина" options={data?.shop_types ?? []} selected={selTypes} onChange={setSelTypes} />
          <MultiSelect label="Грейд" options={data?.store_grades ?? []} selected={selGrades} onChange={setSelGrades} hideSearch />
          {!monthly && (
          <div className="col-span-2">
            <span className="block text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
              Таргет считать за
            </span>
            <div className="inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-0.5">
              {([
                { k: "month", label: "весь месяц" },
                { k: "loaded", label: "недели с продажами" },
              ] as const).map((o) => (
                <button
                  key={o.k}
                  onClick={() => setBasis(o.k)}
                  disabled={selWeeks.length > 0}
                  className={`rounded-md px-2.5 py-1 text-xs transition disabled:opacity-40 ${
                    basis === o.k
                      ? "bg-indigo-500/20 text-indigo-300"
                      : "text-[var(--text-subtle)] hover:text-[var(--text)]"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          )}
        </div>
        {(data?.notes ?? []).length > 0 && (
          // Пояснения: нейтральный текст (читается в обеих темах) + жёлтый маркер.
          <ul className="mt-3 space-y-1.5">
            {(data?.notes ?? []).map((n, i) => (
              <li
                key={i}
                className="flex gap-2 rounded-md border-l-2 border-amber-500 bg-[var(--surface-2)] px-2.5 py-1.5 text-xs leading-relaxed text-[var(--text-muted)]"
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-400" />
                <span>{n}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Итог по выборке */}
      {data && (
        <div className={`grid grid-cols-2 gap-3 ${defs.length > 4 ? "md:grid-cols-4 xl:grid-cols-7" : "lg:grid-cols-5"}`}>
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col justify-center col-span-2 lg:col-span-1">
            <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] flex items-center gap-1.5">
              <Target size={13} /> {data.target_basis === "month" ? "Выполнение плана месяца" : "Общий KPI"}
            </div>
            <div className={`mt-1 text-4xl font-semibold tabular-nums tracking-tight ${pctClass(data.overall.kpi_pct)}`}>
              {data.overall.kpi_pct != null ? `${data.overall.kpi_pct}%` : "—"}
            </div>
            <div className="text-xs text-[var(--text-subtle)] mt-1">
              {data.overall.shops} магазинов · {periodNote}
            </div>
          </section>
          {defs.map((m) => {
            const mt = met(data.overall, m.key);
            return (
              <section key={m.key} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--text)]">{m.label}</span>
                  <span className="text-[10px] text-[var(--text-subtle)] text-right">вес {m.weight}</span>
                </div>
                <div className={`mt-1 text-2xl font-semibold tabular-nums ${pctClass(mt.pct)}`}>
                  {mt.pct != null ? `${mt.pct}%` : "—"}
                </div>
                <div className="text-[11px] text-[var(--text-subtle)] tabular-nums">
                  {fmt(mt.actual)} / {fmt(mt.target)} шт
                </div>
                <div className="mt-2 h-1.5 rounded-full bg-[var(--surface-3)] overflow-hidden">
                  <div className={`h-full rounded-full ${pctBar(mt.pct)}`} style={{ width: `${Math.min(mt.pct ?? 0, 130) / 1.3}%` }} />
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Динамика по неделям */}
      {data && trendData.length > 0 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-sm font-semibold text-[var(--text)] mb-2">
            Выполнение по неделям
            <span className="ml-2 text-[11px] font-normal text-[var(--text-subtle)]">
              каждая неделя против своего недельного таргета
            </span>
          </div>
          <div className="h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trendData} margin={{ top: 5, right: 8, bottom: 0, left: -20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "var(--text-subtle)" }} />
                <YAxis tick={{ fontSize: 10, fill: "var(--text-subtle)" }} unit="%" />
                <ReferenceLine y={100} stroke="var(--text-subtle)" strokeDasharray="4 4" />
                <Tooltip
                  contentStyle={{ background: "var(--surface)", border: "1px solid var(--border-strong)", borderRadius: 8, fontSize: 12 }}
                  formatter={(v, n) => [`${v ?? "—"}%`, String(n)]}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="kpi" name="KPI" stroke="#e11d48" strokeWidth={2.5} dot={{ r: 2 }} />
                {defs.map((m) => (
                  <Line
                    key={m.key}
                    type="monotone"
                    dataKey={m.key}
                    name={m.label}
                    stroke={m.color}
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    dot={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {/* Разрезы */}
      {data && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div className="flex items-center justify-between gap-2 p-3 lg:px-5 border-b border-[var(--border)]">
            <div className="flex gap-1">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`rounded-lg px-3 py-1.5 text-xs transition ${
                    tab === t.key
                      ? "bg-indigo-500/15 text-indigo-300"
                      : "text-[var(--text-subtle)] hover:text-[var(--text)]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3">
              {data.stock_week && (
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] cursor-pointer select-none">
                  <input type="checkbox" checked={showStock} onChange={(e) => setShowStock(e.target.checked)} />
                  Сток и WOS
                </label>
              )}
              <button onClick={exportXlsx} className="text-xs text-[var(--text-muted)] hover:text-[var(--text)] underline">
                Excel
              </button>
            </div>
          </div>

          {/* Сводка: кто дотягивает до 70% и где риски по стоку (клик — фильтр) */}
          <div className="px-3 lg:px-5 py-2.5 border-b border-[var(--border)] flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-md bg-[var(--surface-2)] px-2 py-1 text-[var(--text-muted)]">
              KPI ≥ 70%:{" "}
              <b className={summary.pass > 0 ? "text-emerald-400" : "text-rose-400"}>{summary.pass}</b>
              {" "}из {summary.total} магазинов
            </span>
            {data.stock_week && showStock && (
              <>
                {([
                  { k: "all", label: "все строки", n: null, tone: "text-[var(--text-muted)]" },
                  { k: "none", label: "нет стока", n: summary.none, tone: "text-rose-400" },
                  { k: "short", label: "не хватит до плана", n: summary.short, tone: "text-amber-400" },
                  { k: "over", label: "залежался", n: summary.over, tone: "text-sky-400" },
                ] as const).map((c) => (
                  <button
                    key={c.k}
                    onClick={() => setRisk(c.k)}
                    className={`rounded-md border px-2 py-1 transition ${
                      risk === c.k
                        ? "border-indigo-500/60 bg-indigo-500/10"
                        : "border-[var(--border)] hover:border-[var(--border-strong)]"
                    }`}
                    title={c.k === "all" ? "Показать все строки" : "Показать только строки с этим риском"}
                  >
                    <span className={c.tone}>{c.n != null ? `● ${c.label}: ${c.n}` : c.label}</span>
                  </button>
                ))}
              </>
            )}
          </div>
          {data.stock_week && showStock && (
            <div className="px-3 lg:px-5 py-1.5 border-b border-[var(--border)] text-[11px] text-[var(--text-subtle)]">
              В ячейке: % выполнения (черта на полоске — порог 70%{series ? ", ниже него показатель даёт в KPI 0 — «→0»" : ""}) ·
              факт/таргет · сток на конец {data.stock_week.replace(/^\d{4}-/, "")} и WOS — на сколько недель хватит
              стока при средних продажах за {(data.rate_weeks ?? []).map((w) => w.replace(/^\d{4}-/, "")).join(", ")}.
              {" "}<span className="text-rose-400">нет стока</span> — продавать нечего, ·{" "}
              <span className="text-amber-400">жёлтый</span> — стока меньше, чем осталось продать до плана, ·{" "}
              <span className="text-sky-400">синий</span> — запас больше {WOS_OVER} недель или продаж нет.
            </div>
          )}
          <div className="overflow-auto max-h-[640px]">
            <table className="min-w-full text-sm">
              <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
                <tr>
                  <SortableTh field="key" sort={sort} className="!py-2 sticky left-0 z-20 bg-[var(--surface-2)]">
                    {tab === "shop" ? "Магазин" : TABS.find((t) => t.key === tab)?.label}
                  </SortableTh>
                  {tab !== "shop" && (
                    <SortableTh field="shops" sort={sort} align="right" className="!py-2 !px-3">Маг.</SortableTh>
                  )}
                  {defs.map((m) => (
                    <SortableTh key={m.key} field={m.key} sort={sort} align="right" className="!py-2 !px-3">
                      {m.label}
                    </SortableTh>
                  ))}
                  <SortableTh field="kpi_pct" sort={sort} align="right" className="!py-2 !px-5">KPI</SortableTh>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]/40">
                {sorted.map((r) => (
                  <tr key={`${r.raw.channel ?? ""}|${r.key}`} className="group hover:bg-[var(--surface-2)]">
                    <td className="px-5 py-2 sticky left-0 z-[1] bg-[var(--surface)] group-hover:bg-[var(--surface-2)]">
                      <div className="text-xs text-[var(--text)] max-w-[280px] truncate" title={r.key}>{r.key}</div>
                      {r.sub && <div className="text-[10px] text-[var(--text-subtle)] truncate">{r.sub}</div>}
                    </td>
                    {tab !== "shop" && (
                      <td className="px-3 py-1.5 text-right text-xs tabular-nums text-[var(--text-muted)]">{r.shops}</td>
                    )}
                    {defs.map((m) => {
                      const mt = met(r.raw, m.key);
                      return (
                        <td key={m.key} className="px-3 py-2 text-right tabular-nums align-top">
                          <MetricCell
                            m={mt} stock={r.raw.stock?.[m.key]} rate={r.raw.rate?.[m.key]}
                            showStock={showStock} series={series}
                          />
                        </td>
                      );
                    })}
                    <td className="px-5 py-2 text-right tabular-nums align-top">
                      <div className={`text-sm font-semibold ${pctClass(r.kpi_pct)}`}>
                        {r.kpi_pct != null ? `${r.kpi_pct}%` : "—"}
                      </div>
                      {series && r.kpi_pct != null && (
                        <div className={`text-[10px] ${r.kpi_pct >= 70 ? "text-emerald-400" : "text-rose-400"}`}>
                          {r.kpi_pct >= 70 ? "бонус есть" : "бонус 0"}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {sorted.length === 0 && (
                  <tr>
                    <td colSpan={defs.length + 3} className="py-8 text-center text-sm text-[var(--text-subtle)]">
                      {risk === "all" ? "Нет данных" : "Строк с таким риском нет"}
                    </td>
                  </tr>
                )}
              </tbody>
              {data.overall.shops > 0 && (
                <tfoot className="sticky bottom-0 bg-[var(--surface-2)]">
                  <tr>
                    <td className="px-5 py-2 text-xs font-semibold text-[var(--text)] sticky left-0 bg-[var(--surface-2)]">Итого</td>
                    {tab !== "shop" && (
                      <td className="px-3 py-2 text-right text-xs tabular-nums text-[var(--text-muted)]">{data.overall.shops}</td>
                    )}
                    {defs.map((m) => {
                      const mt = met(data.overall, m.key);
                      return (
                        <td key={m.key} className="px-3 py-2 text-right tabular-nums align-top">
                          <MetricCell
                            m={mt} stock={data.overall.stock?.[m.key]} rate={data.overall.rate?.[m.key]}
                            showStock={showStock} series={series} strong
                          />
                        </td>
                      );
                    })}
                    <td className={`px-5 py-2 text-right text-sm font-semibold tabular-nums ${pctClass(data.overall.kpi_pct)}`}>
                      {data.overall.kpi_pct != null ? `${data.overall.kpi_pct}%` : "—"}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </section>
      )}

      <p className="text-[11px] text-[var(--text-subtle)]">
        Проценты по региону/городу/каналу — это Σфакт ÷ Σтаргет (взвешенно по объёму),
        а не среднее из процентов магазинов. Факт всегда берётся за недели с залитыми
        продажами;{" "}
        {monthly
          ? "таргет задан сразу на месяц (без разбивки по неделям), поэтому пока месяц не закрыт, это выполнение месячного плана нарастающим итогом"
          : data?.target_basis === "month"
          ? "таргет — за весь месяц, поэтому пока месяц не закрыт, это выполнение месячного плана нарастающим итогом"
          : "таргет — только за те же недели, поэтому процент сопоставим внутри периода"}
        . В отличие от бонуса, здесь не урезаются таргеты за непроработанные недели и не
        вычитается JMKT{data?.capped ? "; выполнение каждого показателя ограничено 130%" : ""}.
      </p>
    </div>
  );
}
