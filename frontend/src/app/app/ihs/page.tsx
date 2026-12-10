"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  Calendar,
  Filter,
  Loader2,
  Package,
  RotateCcw,
  Store,
  TrendingUp,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useTheme } from "@/lib/theme";
import { MultiSelect } from "@/components/MultiSelect";
import { SortableTh } from "@/components/SortableTh";
import { BottomSheet } from "@/components/BottomSheet";
import { DownloadButton } from "@/components/DownloadButton";
import { WeeklyPivot, type PivotRow } from "@/components/WeeklyPivot";
import { WeeklyComparisonCard } from "@/components/WeeklyComparisonCard";
import { CityMapSection, MapLegendBar } from "@/components/CityMapSection";
import type { MapPoint } from "@/components/CityMap";
import { useSort } from "@/lib/useSort";
import { downloadXlsx, type ExportColumn } from "@/lib/exportXlsx";
import { usePeriodWeeks } from "@/lib/usePeriodWeeks";
import { CHANNEL_COLORS } from "@/lib/channels";

type WeekOpt = { week_key: number; label: string };
type MonthOpt = { value: number; label: string };
type TrendPoint = {
  week_key: number;
  label: string;
  nova_so: number;
  store_so: number;
  ihs_pct: number | null;
};

type ShopRow = {
  shop_name: string;
  city: string | null;
  region: string | null;
  channel: string;
  nova_so: number;
  store_so: number;
  ihs_pct: number | null;
};
type CityRow = { city: string; nova_so: number; store_so: number; ihs_pct: number | null };
type RegionRow = { region: string; nova_so: number; store_so: number; ihs_pct: number | null };

type IhsPage = {
  filters: {
    selected_channels: string[];
    selected_regions: string[];
    ihs_channels: string[];
    allowed_channels: string[];
    allowed_regions: string[];
    effective_weeks: number[];
    effective_week_labels: string[];
    available_weeks: WeekOpt[];
    year: number | null;
    month: number | null;
  };
  kpis: {
    nova_so: number;
    store_so: number;
    ihs_pct: number | null;
    shops_count: number;
  };
  shops: ShopRow[];
  cities: CityRow[];
  regions: RegionRow[];
  by_week: {
    weeks: WeekOpt[];
    shops: PivotRow[];
    cities: PivotRow[];
    regions: PivotRow[];
    totals: (number | null)[];
    grand_total: number | null;
    trend: TrendPoint[];
  };
};

type FiltersMeta = {
  channels: string[];
  regions: string[];
  cities: string[];
  shops: string[];
  shop_types: string[];
  store_grades: string[];
  available_weeks: WeekOpt[];
  years: number[];
  months: MonthOpt[];
};

const fmt = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("ru-RU").format(n);
const fmt1 = (n: number | null | undefined) =>
  n == null
    ? "—"
    : new Intl.NumberFormat("ru-RU", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(n);
const fmtPct = (n: number | null | undefined) =>
  n == null ? "—" : `${n.toFixed(1)} %`;

/**
 * IHS gradient color (HSL hue: red→yellow→green).
 * 0% = red, 30% = yellow, 60%+ = green.
 */
function ihsColor(
  pct: number | null,
  theme: "dark" | "light" = "dark",
): { fg: string; bg: string } | null {
  if (pct == null) return null;
  const clamped = Math.max(0, Math.min(60, pct));
  const hue = (clamped / 60) * 120; // 0=red, 120=green
  if (theme === "light") {
    return {
      fg: `hsl(${hue.toFixed(0)} 75% 22%)`,
      bg: `hsl(${hue.toFixed(0)} 70% 85%)`,
    };
  }
  return {
    fg: `hsl(${hue.toFixed(0)} 75% 70%)`,
    bg: `hsl(${hue.toFixed(0)} 50% 30% / 0.35)`,
  };
}

function ihsMapColor(pct: number | null): string {
  if (pct == null) return "#52525b";
  const clamped = Math.max(0, Math.min(60, pct));
  const hue = (clamped / 60) * 120;
  return `hsl(${hue.toFixed(0)} 75% 55%)`;
}

type PromoterFilter =
  | "with"
  | "without"
  | "vacancy"
  | "sick_leave"
  | "vacation"
  | "closed"
  | null;

type FilterState = {
  selChannels: string[] | null;
  selRegions: string[] | null;
  selCities: string[];
  selShops: string[];
  selTypes: string[];
  selGrades: string[];
  selWeeks: number[];
  selYear: number[];
  selMonth: number[];
  selQuarter: number[];
  selPromoter: PromoterFilter;
};

// Кварталы (взаимоисключаемы с выбором месяца).
const QUARTER_VALUES = ["1", "2", "3", "4"];
const QUARTER_LABELS: Record<string, string> = {
  "1": "Q1 · Янв–Мар",
  "2": "Q2 · Апр–Июн",
  "3": "Q3 · Июл–Сен",
  "4": "Q4 · Окт–Дек",
};

// CSV-колонки выгрузки (данные уже отфильтрованы бэкендом).
const SHOPS_CSV: ExportColumn<ShopRow>[] = [
  { header: "Store", value: (r) => r.shop_name },
  { header: "City", value: (r) => r.city },
  { header: "Region", value: (r) => r.region },
  { header: "Channel", value: (r) => r.channel },
  { header: "Nova SO", value: (r) => r.nova_so },
  { header: "Store SO", value: (r) => r.store_so },
  { header: "IHS %", value: (r) => r.ihs_pct },
];
const CITY_CSV: ExportColumn<CityRow>[] = [
  { header: "City", value: (r) => r.city },
  { header: "Nova SO", value: (r) => r.nova_so },
  { header: "Store SO", value: (r) => r.store_so },
  { header: "IHS %", value: (r) => r.ihs_pct },
];
const REGION_CSV: ExportColumn<RegionRow>[] = [
  { header: "Region", value: (r) => r.region },
  { header: "Nova SO", value: (r) => r.nova_so },
  { header: "Store SO", value: (r) => r.store_so },
  { header: "IHS %", value: (r) => r.ihs_pct },
];

function buildQuery(s: FilterState): string {
  const qs = new URLSearchParams();
  if (s.selChannels && s.selChannels.length) qs.set("channels", s.selChannels.join(","));
  if (s.selRegions && s.selRegions.length) qs.set("regions", s.selRegions.join(","));
  if (s.selCities.length) qs.set("cities", s.selCities.join(","));
  // shops — повторяющийся параметр (имена магазинов содержат запятые)
  for (const sh of s.selShops) qs.append("shops", sh);
  if (s.selTypes.length) qs.set("shop_types", s.selTypes.join(","));
  if (s.selGrades.length) qs.set("store_grades", s.selGrades.join(","));
  if (s.selWeeks.length) qs.set("weeks", s.selWeeks.join(","));
  if (s.selYear.length) qs.set("years", s.selYear.join(","));
  if (s.selQuarter.length) qs.set("quarters", s.selQuarter.join(","));
  if (s.selMonth.length) qs.set("months", s.selMonth.join(","));
  if (s.selPromoter) qs.set("promoter_filter", s.selPromoter);
  return qs.toString();
}

export default function IhsPageRoute() {
  const { user } = useAuth();
  const { theme } = useTheme();
  const [meta, setMeta] = useState<FiltersMeta | null>(null);
  const [data, setData] = useState<IhsPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [selChannels, setSelChannels] = useState<string[] | null>(null);
  const [selRegions, setSelRegions] = useState<string[] | null>(null);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selShops, setSelShops] = useState<string[]>([]);
  const [selTypes, setSelTypes] = useState<string[]>(["Retail"]); // дефолт
  const [selGrades, setSelGrades] = useState<string[]>([]);
  const [selWeeks, setSelWeeks] = useState<number[]>([]);
  // Дефолтный год = текущий календарный (сейчас 2026). На следующий
  // январь сам переключится без правки кода.
  const [selYear, setSelYear] = useState<number[]>([new Date().getFullYear()]);
  const [selMonth, setSelMonth] = useState<number[]>([]);
  const [selQuarter, setSelQuarter] = useState<number[]>([]);
  const [selPromoter, setSelPromoter] = useState<PromoterFilter>(null);

  const state: FilterState = {
    selChannels, selRegions, selCities, selShops, selTypes, selGrades, selWeeks, selYear, selMonth, selQuarter, selPromoter,
  };

  // Выбор месяца/квартала → авто-простановка всех недель периода.
  const { handleMonthChange, handleQuarterChange, resetPeriodPending } =
    usePeriodWeeks({
      availableWeeks: meta?.available_weeks,
      setSelWeeks,
      setSelMonth,
      setSelQuarter,
    });

  const resetAll = useCallback(() => {
    setSelChannels(null);
    setSelRegions(null);
    setSelCities([]);
    setSelShops([]);
    setSelTypes(["Retail"]);
    setSelGrades([]);
    setSelWeeks([]);
    setSelYear([new Date().getFullYear()]);
    setSelMonth([]);
    setSelQuarter([]);
    setSelPromoter(null);
    resetPeriodPending();
  }, [resetPeriodPending]);

  useEffect(() => {
    let cancel = false;
    const q = buildQuery({ ...state, selWeeks: [] });
    api<FiltersMeta>(`/api/ihs/filters${q ? "?" + q : ""}`)
      .then((m) => !cancel && setMeta(m))
      .catch((e) => !cancel && setError(String(e)));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selShops, selTypes, selGrades, selYear, selMonth, selQuarter]);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    const q = buildQuery(state);
    api<IhsPage>(`/api/ihs/page${q ? "?" + q : ""}`)
      .then((d) => {
        if (cancel) return;
        setData(d);
        setError(null);
      })
      .catch((e) => !cancel && setError(String(e)))
      .finally(() => !cancel && setLoading(false));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selShops, selTypes, selGrades, selWeeks, selYear, selMonth, selQuarter, selPromoter]);

  if (!user) return null;

  const allowedChannels = data?.filters.ihs_channels ?? data?.filters.allowed_channels ?? [];
  const allowedRegions = data?.filters.allowed_regions ?? user.regions;
  const weeks = data?.filters.available_weeks ?? [];

  const activeCount =
    selCities.length + selShops.length + selGrades.length + selWeeks.length +
    // Type=Retail — дефолтное, не считаем как активный
    (selTypes.length > 0 && !(selTypes.length === 1 && selTypes[0] === "Retail") ? 1 : 0) +
    (!(selYear.length === 1 && selYear[0] === new Date().getFullYear()) && selYear.length ? 1 : 0) +
    (selMonth.length ? 1 : 0) +
    (selQuarter.length ? 1 : 0) +
    (selChannels !== null && selChannels.length > 0 && selChannels.length < allowedChannels.length ? 1 : 0) +
    (selRegions !== null && selRegions.length > 0 && selRegions.length < allowedRegions.length ? 1 : 0) +
    (selPromoter != null ? 1 : 0);

  const filtersContent = meta ? (
    <FiltersBlock
      meta={meta}
      allowedChannels={allowedChannels}
      allowedRegions={allowedRegions}
      state={state}
      setters={{
        setSelChannels, setSelRegions, setSelCities, setSelShops, setSelTypes, setSelGrades,
        setSelWeeks, setSelYear, setSelMonth: handleMonthChange, setSelQuarter: handleQuarterChange, setSelPromoter,
      }}
    />
  ) : null;

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Dashboard</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">In-house-share</h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Доля Nova в продажах смартфонов магазина · покрытие: MM, TD, SU, EV
          </p>
        </div>
        <div className="flex items-center gap-2">
          {loading && <Loader2 size={14} className="animate-spin text-[var(--text-subtle)]" />}
          {activeCount > 0 && (
            <button
              onClick={resetAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs lg:text-sm text-[var(--text-muted)] hover:border-rose-500/50 hover:text-rose-300 transition"
            >
              <RotateCcw size={13} />
              <span className="hidden sm:inline">Сбросить</span>
            </button>
          )}
          <button
            onClick={() => setFiltersOpen(true)}
            className="lg:hidden inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)]"
          >
            <Filter size={13} />
            Фильтры
            {activeCount > 0 && (
              <span className="ml-0.5 inline-flex items-center justify-center min-w-[18px] h-[18px] rounded-full bg-indigo-500 text-[10px] font-bold text-white px-1">
                {activeCount}
              </span>
            )}
          </button>
          {weeks.length > 0 && (
            <div className="text-xs text-[var(--text-subtle)] hidden sm:flex items-center gap-1">
              <Calendar size={13} />
              {data?.filters.effective_week_labels.join(", ") ?? ""}
            </div>
          )}
        </div>
      </header>

      <section className="hidden lg:block rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        {filtersContent}
      </section>

      <BottomSheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Фильтры">
        {filtersContent}
        <div className="sticky bottom-0 -mx-5 -mb-5 mt-4 px-5 py-3 bg-[#13161c] border-t border-[var(--border)] flex gap-2">
          {activeCount > 0 && (
            <button
              onClick={resetAll}
              className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2.5 text-sm text-[var(--text-muted)]"
            >
              Сбросить
            </button>
          )}
          <button
            onClick={() => setFiltersOpen(false)}
            className="flex-1 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white px-3 py-2.5 text-sm font-medium"
          >
            Применить
          </button>
        </div>
      </BottomSheet>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">{error}</div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 lg:gap-4">
            <KpiCard icon={TrendingUp} tone="indigo" title="NOVA SO qty" value={fmt(data.kpis.nova_so)} subtitle="смартфоны TC" />
            <KpiCard icon={Package} tone="rose" title="Store SO" value={fmt1(data.kpis.store_so)} subtitle="общий рынок" />
            <KpiCard icon={Activity} tone="amber" title="IHS · avg" value={fmtPct(data.kpis.ihs_pct)} subtitle="доля Nova" />
            <KpiCard icon={Store} tone="emerald" title="Shops" value={fmt(data.kpis.shops_count)} subtitle="с IHS данными" />
          </div>

          <CityMapSection
            title="Карта · IHS по городам"
            subtitle={`${data.cities.length} городов · цвет = доля Nova`}
            points={data.cities.map<MapPoint>((c) => ({
              city: c.city,
              value: c.ihs_pct,
              label: fmtPct(c.ihs_pct),
              weight: Math.abs(c.nova_so) || 0,
              details: [
                `Nova SO: ${fmt(c.nova_so)}`,
                `Store SO: ${fmt1(c.store_so)}`,
              ],
            }))}
            colorFor={ihsMapColor}
            metricName="IHS"
            legend={<MapLegendBar from="0 %" to="60 %" colorFn={ihsMapColor} maxValue={60} />}
          />

          {data.by_week.trend.length > 1 && (
            <Card
              title="Динамика по неделям"
              subtitle="Nova SO · CAPA (Store SO) · IHS %"
            >
              <IhsTrendChart data={data.by_week.trend} />
            </Card>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2">
              <Card
                title="Shops"
                subtitle={`${data.shops.length} магазинов`}
                action={
                  <DownloadButton
                    onClick={() => downloadXlsx("ihs_shops", "Shops", SHOPS_CSV, data.shops)}
                  />
                }
              >
                <ShopsTable rows={data.shops} />
              </Card>
            </div>
            <div className="space-y-4">
              <Card
                title="By city"
                subtitle={`${data.cities.length} городов`}
                action={
                  <DownloadButton
                    onClick={() => downloadXlsx("ihs_by_city", "By city", CITY_CSV, data.cities)}
                  />
                }
              >
                <CitiesTable rows={data.cities} />
              </Card>
              <Card
                title="By region"
                subtitle={`${data.regions.length} регионов`}
                action={
                  <DownloadButton
                    onClick={() => downloadXlsx("ihs_by_region", "By region", REGION_CSV, data.regions)}
                  />
                }
              >
                <RegionsTable rows={data.regions} />
              </Card>
            </div>
          </div>

          {/* Сравнение регионов/городов: график по неделям + общие показатели */}
          {data.by_week.weeks.length > 1 && (
            <WeeklyComparisonCard
              title="IHS % · сравнение регионов и городов"
              regionsRows={data.by_week.regions}
              citiesRows={data.by_week.cities}
              weeks={data.by_week.weeks}
              format={fmtPct}
              valueLabel="IHS %"
            />
          )}

          {/* Pivot: IHS% по неделям */}
          {data.by_week.weeks.length > 1 && (
            <div className="space-y-4">
              <WeeklyPivot
                title="IHS % · по неделям"
                subtitle={`по магазинам · ${data.by_week.shops.length}`}
                rowHeader="Shop · Ch"
                weeks={data.by_week.weeks}
                rows={data.by_week.shops}
                totals={data.by_week.totals}
                grandTotal={data.by_week.grand_total}
                format={fmtPct}
                badgeColor={(v) => ihsColor(v, theme)}
                maxHeight={560}
              />
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <WeeklyPivot
                  subtitle="по городам"
                  rowHeader="City"
                  weeks={data.by_week.weeks}
                  rows={data.by_week.cities}
                  totals={data.by_week.totals}
                  grandTotal={data.by_week.grand_total}
                  format={fmtPct}
                  badgeColor={(v) => ihsColor(v, theme)}
                  maxHeight={null}
                />
                <WeeklyPivot
                  subtitle="по регионам"
                  rowHeader="Регион"
                  weeks={data.by_week.weeks}
                  rows={data.by_week.regions}
                  totals={data.by_week.totals}
                  grandTotal={data.by_week.grand_total}
                  format={fmtPct}
                  badgeColor={(v) => ihsColor(v, theme)}
                  maxHeight={null}
                />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── filters block ────────────────────────────────────────────────────

type Setters = {
  setSelChannels: (v: string[] | null) => void;
  setSelRegions: (v: string[] | null) => void;
  setSelCities: (v: string[]) => void;
  setSelShops: (v: string[]) => void;
  setSelTypes: (v: string[]) => void;
  setSelGrades: (v: string[]) => void;
  setSelWeeks: (v: number[]) => void;
  setSelYear: (v: number[]) => void;
  setSelMonth: (v: number[]) => void;
  setSelQuarter: (v: number[]) => void;
  setSelPromoter: (v: PromoterFilter) => void;
};

function FiltersBlock({
  meta, allowedChannels, allowedRegions, state, setters,
}: {
  meta: FiltersMeta;
  allowedChannels: string[];
  allowedRegions: string[];
  state: FilterState;
  setters: Setters;
}) {
  const {
    selChannels, selRegions, selCities, selShops, selTypes, selGrades, selWeeks, selYear, selMonth, selQuarter, selPromoter,
  } = state;
  return (
    <div className="space-y-3">
      <FilterRow
        label="Channels"
        options={allowedChannels}
        selected={selChannels ?? []}
        onToggle={(v) => setters.setSelChannels(toggle(selChannels ?? [], v))}
        colorMap={CHANNEL_COLORS}
      />
      <div className="border-t border-[var(--border)]" />
      <FilterRow
        label="Regions"
        options={allowedRegions}
        selected={selRegions ?? []}
        onToggle={(v) => setters.setSelRegions(toggle(selRegions ?? [], v))}
      />
      <div className="border-t border-[var(--border)]" />
      <PromoterFilterRow
        value={selPromoter}
        onChange={setters.setSelPromoter}
      />
      <div className="border-t border-[var(--border)]" />
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-3">
        <MultiSelect label="City" options={meta.cities} selected={selCities} onChange={setters.setSelCities} />
        <MultiSelect label="Shop" options={meta.shops} selected={selShops} onChange={setters.setSelShops} />
        <MultiSelect label="Type" options={meta.shop_types} selected={selTypes} onChange={setters.setSelTypes} />
        <MultiSelect label="Store grade" options={meta.store_grades} selected={selGrades} onChange={setters.setSelGrades} />
        <WeeksMultiSelect
          label="Weeks"
          options={meta.available_weeks}
          selected={selWeeks}
          onChange={setters.setSelWeeks}
        />
        <MultiSelect
          label="Year"
          options={meta.years.map(String)}
          hideSearch
          placeholder="Все"
          selected={selYear.map(String)}
          onChange={(v) => setters.setSelYear(v.map(Number))}
        />
        <MultiSelect
          label="Quarter"
          options={QUARTER_VALUES}
          optionLabels={QUARTER_LABELS}
          hideSearch
          placeholder="Все"
          selected={selQuarter.map(String)}
          onChange={(v) => setters.setSelQuarter(v.map(Number))}
        />
        <MultiSelect
          label="Month"
          options={meta.months.map((m) => String(m.value))}
          optionLabels={Object.fromEntries(meta.months.map((m) => [String(m.value), m.label]))}
          hideSearch
          placeholder="Все"
          selected={selMonth.map(String)}
          onChange={(v) => setters.setSelMonth(v.map(Number))}
        />
      </div>
    </div>
  );
}

function WeeksMultiSelect({
  label, options, selected, onChange,
}: {
  label: string;
  options: WeekOpt[];
  selected: number[];
  onChange: (v: number[]) => void;
}) {
  const stringOptions = options.map((o) => o.label);
  const selectedLabels = options.filter((o) => selected.includes(o.week_key)).map((o) => o.label);
  return (
    <MultiSelect
      label={label}
      options={stringOptions}
      selected={selectedLabels}
      onChange={(labels) => {
        const keys = options.filter((o) => labels.includes(o.label)).map((o) => o.week_key);
        onChange(keys);
      }}
      placeholder="последняя"
    />
  );
}

// ─── primitives ────────────────────────────────────────────────────────

function toggle(arr: string[], v: string) {
  return arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
}

const TONE_BG: Record<string, string> = {
  indigo: "bg-indigo-500/10 text-indigo-400",
  rose: "bg-rose-500/10 text-rose-400",
  emerald: "bg-emerald-500/10 text-emerald-400",
  amber: "bg-amber-500/10 text-amber-400",
};

function KpiCard({
  icon: Icon, tone, title, value, subtitle,
}: {
  icon: typeof TrendingUp; tone: keyof typeof TONE_BG; title: string; value: string; subtitle?: string;
}) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-5">
      <div className="flex items-start justify-between">
        <div className="text-[10px] lg:text-xs uppercase tracking-wider text-[var(--text-subtle)]">{title}</div>
        <div className={`w-7 h-7 lg:w-8 lg:h-8 rounded-lg flex items-center justify-center ${TONE_BG[tone]}`}>
          <Icon size={14} className="lg:hidden" />
          <Icon size={16} className="hidden lg:inline" />
        </div>
      </div>
      <div className="mt-2 lg:mt-3 text-xl lg:text-3xl font-semibold tabular-nums tracking-tight text-[var(--text)]">{value}</div>
      {subtitle && <div className="text-[10px] lg:text-xs text-[var(--text-subtle)] mt-1">{subtitle}</div>}
    </div>
  );
}

function Card({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      <div className="flex items-center justify-between mb-3 lg:mb-4 gap-2">
        <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
        <div className="flex items-center gap-2">
          {subtitle && <div className="text-xs text-[var(--text-subtle)]">{subtitle}</div>}
          {action}
        </div>
      </div>
      {children}
    </section>
  );
}

function PromoterFilterRow({
  value,
  onChange,
}: {
  value: PromoterFilter;
  onChange: (v: PromoterFilter) => void;
}) {
  const options: { v: PromoterFilter; label: string }[] = [
    { v: null, label: "Все" },
    { v: "with", label: "С промиком" },
    { v: "without", label: "Без промика" },
    { v: "vacancy", label: "Вакансия" },
    { v: "sick_leave", label: "Больничный" },
    { v: "vacation", label: "Отпуск" },
    { v: "closed", label: "Закрыт" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-full sm:w-20 shrink-0">
        Promoter
      </span>
      {options.map((opt) => {
        const active = value === opt.v;
        return (
          <button
            key={String(opt.v)}
            onClick={() => onChange(opt.v)}
            className={`rounded-full px-2.5 py-1 text-xs font-medium border transition ${
              active
                ? "text-neutral-900 border-transparent bg-amber-300"
                : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:border-[#464c58] hover:text-[var(--text)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function FilterRow({
  label, options, selected, onToggle, colorMap,
}: {
  label: string; options: string[]; selected: string[];
  onToggle: (v: string) => void; colorMap?: Record<string, string>;
}) {
  const isImplicitAll = selected.length === 0;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-full sm:w-20 shrink-0">
        {label}
        {isImplicitAll && <span className="ml-1 text-[10px] normal-case opacity-60">(все)</span>}
      </span>
      {options.map((opt) => {
        const active = isImplicitAll || selected.includes(opt);
        const chipColor = colorMap?.[opt] ?? "#818cf8";
        return (
          <button
            key={opt}
            onClick={() => onToggle(opt)}
            className={`rounded-full px-2.5 py-1 text-xs font-medium border transition ${
              active
                ? colorMap
                  ? "text-neutral-900 border-transparent"
                  : "text-white border-transparent"
                : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:border-[#464c58] hover:text-[var(--text)]"
            }`}
            style={
              active
                ? {
                    backgroundColor: chipColor,
                    opacity: isImplicitAll ? 0.7 : 1,
                  }
                : undefined
            }
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}

function SingleSelect({
  label, options, value, onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">{label}</div>
      <select
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
      >
        <option value="">Все</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </div>
  );
}

function ChannelBadge({ channel }: { channel: string }) {
  return (
    <span
      className="inline-block rounded px-1.5 py-0.5 text-[11px] font-mono text-neutral-900"
      style={{ backgroundColor: CHANNEL_COLORS[channel] ?? "#9aa3ad" }}
    >
      {channel}
    </span>
  );
}

function IhsBadge({ pct }: { pct: number | null }) {
  const { theme } = useTheme();
  const c = ihsColor(pct, theme);
  if (!c || pct == null) return <span className="text-[var(--text-subtle)]">—</span>;
  return (
    <span
      className="inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums"
      style={{ color: c.fg, backgroundColor: c.bg }}
    >
      {pct.toFixed(1)} %
    </span>
  );
}

// ─── tables ───────────────────────────────────────────────────────────

function IhsTrendChart({ data }: { data: TrendPoint[] }) {
  const NOVA = "#6366f1";    // indigo
  const STORE = "#fb7185";    // rose
  const IHS = "#f59e0b";      // amber

  return (
    <ResponsiveContainer width="100%" height={300} minHeight={240}>
      <ComposedChart data={data} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="#252a32" strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fill: "#9ca3af", fontSize: 12 }}
          axisLine={{ stroke: "#363b46" }}
          tickLine={{ stroke: "#363b46" }}
        />
        <YAxis
          yAxisId="left"
          tick={{ fill: "#9ca3af", fontSize: 11 }}
          axisLine={{ stroke: "#363b46" }}
          tickLine={{ stroke: "#363b46" }}
          width={56}
        />
        <YAxis
          yAxisId="right"
          orientation="right"
          tick={{ fill: "#9ca3af", fontSize: 11 }}
          axisLine={{ stroke: "#363b46" }}
          tickLine={{ stroke: "#363b46" }}
          tickFormatter={(v) => `${v}%`}
          width={48}
        />
        <Tooltip
          contentStyle={{
            backgroundColor: "#1a1e25",
            border: "1px solid #363b46",
            borderRadius: 8,
            fontSize: 12,
          }}
          labelStyle={{ color: "#cbd5e1", fontWeight: 600 }}
          itemStyle={{ color: "#e5e7eb" }}
          formatter={(value: number, name: string) => {
            if (name === "IHS %") {
              return [value != null ? `${value.toFixed(1)} %` : "—", name];
            }
            return [new Intl.NumberFormat("ru-RU").format(value), name];
          }}
          labelFormatter={(label: string) => `Неделя ${label}`}
        />
        <Legend wrapperStyle={{ fontSize: 12, color: "#9ca3af", paddingTop: 6 }} />
        <Line
          yAxisId="left"
          type="monotone"
          dataKey="nova_so"
          name="Nova SO"
          stroke={NOVA}
          strokeWidth={2.5}
          dot={{ r: 3, fill: NOVA }}
          activeDot={{ r: 5 }}
          isAnimationActive={false}
        />
        <Line
          yAxisId="left"
          type="monotone"
          dataKey="store_so"
          name="CAPA"
          stroke={STORE}
          strokeWidth={2.5}
          dot={{ r: 3, fill: STORE }}
          activeDot={{ r: 5 }}
          isAnimationActive={false}
        />
        <Line
          yAxisId="right"
          type="monotone"
          dataKey="ihs_pct"
          name="IHS %"
          stroke={IHS}
          strokeWidth={2.5}
          strokeDasharray="4 3"
          dot={{ r: 3, fill: IHS }}
          activeDot={{ r: 5 }}
          isAnimationActive={false}
          connectNulls
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

function ShopsTable({ rows }: { rows: ShopRow[] }) {
  const { rows: sorted, sort } = useSort<ShopRow, keyof ShopRow & string>(rows, "ihs_pct", "desc");

  return (
    <>
      {/* Desktop */}
      <div className="hidden lg:block -mx-5 max-h-[720px] overflow-y-auto">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
            <tr>
              <SortableTh field="shop_name" sort={sort}>Shop</SortableTh>
              <SortableTh field="city" sort={sort}>City</SortableTh>
              <SortableTh field="channel" sort={sort}>Ch</SortableTh>
              <SortableTh field="nova_so" sort={sort} align="right">NOVA SO</SortableTh>
              <SortableTh field="ihs_pct" sort={sort} align="right">IHS</SortableTh>
              <SortableTh field="store_so" sort={sort} align="right">Store SO</SortableTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {sorted.map((r) => (
              <tr key={`${r.shop_name}|${r.channel}`} className="hover:bg-[var(--surface-2)]">
                <td className="px-5 py-2 max-w-[20rem] truncate font-medium text-[var(--text)]">{r.shop_name}</td>
                <td className="px-5 py-2 text-[var(--text-muted)]">{r.city ?? "—"}</td>
                <td className="px-5 py-2"><ChannelBadge channel={r.channel} /></td>
                <td className="px-5 py-2 text-right tabular-nums text-[var(--text)]">{fmt(r.nova_so)}</td>
                <td className="px-5 py-2 text-right"><IhsBadge pct={r.ihs_pct} /></td>
                <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt1(r.store_so)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <div className="lg:hidden space-y-2 max-h-[640px] overflow-y-auto -mx-1 px-1">
        <MobileSortBar sort={sort} options={[
          { value: "ihs_pct", label: "IHS" },
          { value: "nova_so", label: "Nova" },
          { value: "store_so", label: "Store" },
          { value: "shop_name", label: "Name" },
        ]} />
        {sorted.map((r) => (
          <div key={`${r.shop_name}|${r.channel}`} className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <div className="flex items-start justify-between gap-2 mb-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[var(--text)] truncate">{r.shop_name}</div>
                <div className="text-[11px] text-[var(--text-subtle)] truncate">
                  {[r.city, r.region].filter(Boolean).join(" · ") || "—"}
                </div>
              </div>
              <ChannelBadge channel={r.channel} />
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <KV label="NOVA SO" value={fmt(r.nova_so)} />
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">IHS</div>
                <div className="mt-0.5"><IhsBadge pct={r.ihs_pct} /></div>
              </div>
              <KV label="Store SO" value={fmt1(r.store_so)} />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function CitiesTable({ rows }: { rows: CityRow[] }) {
  const { rows: sorted, sort } = useSort<CityRow, keyof CityRow & string>(rows, "ihs_pct", "desc");
  return (
    <div className="-mx-5 max-h-[400px] overflow-y-auto">
      <table className="min-w-full text-sm">
        <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
          <tr>
            <SortableTh field="city" sort={sort}>City</SortableTh>
            <SortableTh field="ihs_pct" sort={sort} align="right">IHS</SortableTh>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {sorted.map((r) => (
            <tr key={r.city} className="hover:bg-[var(--surface-2)]">
              <td className="px-5 py-2 text-[var(--text)]">{r.city}</td>
              <td className="px-5 py-2 text-right"><IhsBadge pct={r.ihs_pct} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RegionsTable({ rows }: { rows: RegionRow[] }) {
  const { rows: sorted, sort } = useSort<RegionRow, keyof RegionRow & string>(rows, "ihs_pct", "desc");
  return (
    <div className="-mx-5">
      <table className="min-w-full text-sm">
        <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
          <tr>
            <SortableTh field="region" sort={sort}>Region</SortableTh>
            <SortableTh field="ihs_pct" sort={sort} align="right">IHS</SortableTh>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {sorted.map((r) => (
            <tr key={r.region} className="hover:bg-[var(--surface-2)]">
              <td className="px-5 py-2 text-[var(--text)]">{r.region}</td>
              <td className="px-5 py-2 text-right"><IhsBadge pct={r.ihs_pct} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MobileSortBar<K extends string>({
  sort, options,
}: {
  sort: { key: K | null; dir: "asc" | "desc"; toggle: (k: K) => void };
  options: { value: K; label: string }[];
}) {
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-2 -mx-1 px-1">
      <span className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] shrink-0 mr-1">Sort:</span>
      {options.map((o) => {
        const active = sort.key === o.value;
        return (
          <button
            key={o.value}
            onClick={() => sort.toggle(o.value)}
            className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
              active
                ? "border-indigo-500 bg-indigo-500/15 text-indigo-200"
                : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)]"
            }`}
          >
            {o.label}
            {active && (sort.dir === "asc" ? " ↑" : " ↓")}
          </button>
        );
      })}
    </div>
  );
}

function KV({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">{label}</div>
      <div className="text-sm font-semibold tabular-nums text-[var(--text)]">{value}</div>
    </div>
  );
}
