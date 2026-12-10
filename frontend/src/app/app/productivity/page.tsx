"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Calendar,
  Filter,
  Loader2,
  Minus,
  Package,
  RotateCcw,
  Store,
  TrendingUp,
  UserCheck,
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

type WowFields = {
  prev_sales: number | null;
  prev_productivity: number | null;
  wow_sales_pct: number | null;
  wow_productivity_pct: number | null;
};
type ShopRow = {
  shop_name: string;
  city: string | null;
  region: string | null;
  channel: string;
  sales: number;
  promoter_weeks: number;
  avg_promoters: number;
  active_weeks: number;
  productivity: number | null;
} & WowFields;
type CityRow = {
  city: string;
  sales: number;
  promoter_weeks: number;
  shops: number;
  productivity: number | null;
} & WowFields;
type RegionRow = {
  region: string;
  sales: number;
  promoter_weeks: number;
  shops: number;
  productivity: number | null;
} & WowFields;
type PromoterStatus = "vacancy" | "sick_leave" | "vacation" | "closed" | "absent" | "unknown";
type InactiveShopRow = {
  shop_name: string;
  city: string | null;
  region: string | null;
  channel: string;
  status: PromoterStatus;
  last_week: number;
  last_week_label: string | null;
  sales: number;
  weeks_inactive: number;
};

type ProdPage = {
  filters: {
    selected_channels: string[];
    selected_regions: string[];
    prom_channels: string[];
    allowed_channels: string[];
    allowed_regions: string[];
    effective_weeks: number[];
    effective_week_labels: string[];
    available_weeks: WeekOpt[];
    year: number | null;
    month: number | null;
  };
  kpis: {
    sales: number;
    promoter_weeks: number;
    productivity: number | null;
    shops_count: number;
    prev_sales: number | null;
    prev_productivity: number | null;
    wow_sales_pct: number | null;
    wow_productivity_pct: number | null;
    prev_week_labels: string[];
  };
  shops: ShopRow[];
  inactive_shops: InactiveShopRow[];
  inactive_summary: Record<string, number>;
  cities: CityRow[];
  regions: RegionRow[];
  by_week: {
    weeks: WeekOpt[];
    shops: PivotRow[];
    cities: PivotRow[];
    regions: PivotRow[];
    totals: (number | null)[];
    grand_total: number | null;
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

/**
 * Productivity color (0..40+ phones/promoter/week):
 * <5 red, 10 amber, 20+ green.
 */
function prodColor(
  p: number | null,
  theme: "dark" | "light" = "dark",
): { fg: string; bg: string } | null {
  if (p == null) return null;
  const clamped = Math.max(0, Math.min(40, p));
  const hue = (clamped / 40) * 120;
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

function prodMapColor(p: number | null): string {
  if (p == null) return "#52525b";
  const clamped = Math.max(0, Math.min(40, p));
  const hue = (clamped / 40) * 120;
  return `hsl(${hue.toFixed(0)} 75% 55%)`;
}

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
  { header: "Sales", value: (r) => r.sales },
  { header: "Δ WoW %", value: (r) => r.wow_sales_pct },
  { header: "Promoter-weeks", value: (r) => r.promoter_weeks },
  { header: "Avg promoters", value: (r) => r.avg_promoters },
  { header: "Active weeks", value: (r) => r.active_weeks },
  { header: "Productivity", value: (r) => r.productivity },
];
const CITY_CSV: ExportColumn<CityRow>[] = [
  { header: "City", value: (r) => r.city },
  { header: "Sales", value: (r) => r.sales },
  { header: "Δ WoW %", value: (r) => r.wow_sales_pct },
  { header: "Promoter-weeks", value: (r) => r.promoter_weeks },
  { header: "Shops", value: (r) => r.shops },
  { header: "Productivity", value: (r) => r.productivity },
];
const REGION_CSV: ExportColumn<RegionRow>[] = [
  { header: "Region", value: (r) => r.region },
  { header: "Sales", value: (r) => r.sales },
  { header: "Δ WoW %", value: (r) => r.wow_sales_pct },
  { header: "Promoter-weeks", value: (r) => r.promoter_weeks },
  { header: "Shops", value: (r) => r.shops },
  { header: "Productivity", value: (r) => r.productivity },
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
  return qs.toString();
}

export default function ProductivityPageRoute() {
  const { user } = useAuth();
  const { theme } = useTheme();
  const [meta, setMeta] = useState<FiltersMeta | null>(null);
  const [data, setData] = useState<ProdPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [selChannels, setSelChannels] = useState<string[] | null>(null);
  const [selRegions, setSelRegions] = useState<string[] | null>(null);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selShops, setSelShops] = useState<string[]>([]);
  const [selTypes, setSelTypes] = useState<string[]>(["Retail"]);
  const [selGrades, setSelGrades] = useState<string[]>([]);
  const [selWeeks, setSelWeeks] = useState<number[]>([]);
  // Дефолтный год = текущий календарный (сейчас 2026). На следующий
  // январь сам переключится без правки кода.
  const [selYear, setSelYear] = useState<number[]>([new Date().getFullYear()]);
  const [selMonth, setSelMonth] = useState<number[]>([]);
  const [selQuarter, setSelQuarter] = useState<number[]>([]);

  const state: FilterState = {
    selChannels, selRegions, selCities, selShops, selTypes, selGrades, selWeeks, selYear, selMonth, selQuarter,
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
    resetPeriodPending();
  }, [resetPeriodPending]);

  useEffect(() => {
    let cancel = false;
    const q = buildQuery({ ...state, selWeeks: [] });
    api<FiltersMeta>(`/api/productivity/filters${q ? "?" + q : ""}`)
      .then((m) => !cancel && setMeta(m))
      .catch((e) => !cancel && setError(String(e)));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selShops, selTypes, selGrades, selYear, selMonth, selQuarter]);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    const q = buildQuery(state);
    api<ProdPage>(`/api/productivity/page${q ? "?" + q : ""}`)
      .then((d) => {
        if (cancel) return;
        setData(d);
        setError(null);
      })
      .catch((e) => !cancel && setError(String(e)))
      .finally(() => !cancel && setLoading(false));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selShops, selTypes, selGrades, selWeeks, selYear, selMonth, selQuarter]);

  if (!user) return null;

  const allowedChannels = data?.filters.prom_channels ?? data?.filters.allowed_channels ?? [];
  const allowedRegions = data?.filters.allowed_regions ?? user.regions;
  const weeks = data?.filters.available_weeks ?? [];

  const activeCount =
    selCities.length + selShops.length + selGrades.length + selWeeks.length +
    (selTypes.length > 0 && !(selTypes.length === 1 && selTypes[0] === "Retail") ? 1 : 0) +
    (!(selYear.length === 1 && selYear[0] === new Date().getFullYear()) && selYear.length ? 1 : 0) +
    (selMonth.length ? 1 : 0) +
    (selQuarter.length ? 1 : 0) +
    (selChannels !== null && selChannels.length > 0 && selChannels.length < allowedChannels.length ? 1 : 0) +
    (selRegions !== null && selRegions.length > 0 && selRegions.length < allowedRegions.length ? 1 : 0);

  const filtersContent = meta ? (
    <FiltersBlock
      meta={meta}
      allowedChannels={allowedChannels}
      allowedRegions={allowedRegions}
      state={state}
      setters={{
        setSelChannels, setSelRegions, setSelCities, setSelShops, setSelTypes, setSelGrades,
        setSelWeeks, setSelYear, setSelMonth: handleMonthChange, setSelQuarter: handleQuarterChange,
      }}
    />
  ) : null;

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Dashboard</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">
            Productivity · Nova TC / Promoter
          </h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Продажи Nova смартфонов на одного промоутера · покрытие: MM, TD, SU, EV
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
            <KpiCard
              icon={Package}
              tone="indigo"
              title="Nova TC sales"
              value={fmt1(data.kpis.sales)}
              subtitle={
                data.kpis.prev_week_labels.length > 0
                  ? `vs ${data.kpis.prev_week_labels.join(", ")}`
                  : "только активные недели"
              }
              wowPct={data.kpis.wow_sales_pct}
              wowTitle={
                data.kpis.prev_sales !== null
                  ? `Прошлая неделя: ${fmt1(data.kpis.prev_sales)}`
                  : undefined
              }
            />
            <KpiCard
              icon={UserCheck}
              tone="emerald"
              title="Promoter-weeks"
              value={fmt(data.kpis.promoter_weeks)}
              subtitle="∑ промоутеров × недель"
            />
            <KpiCard
              icon={TrendingUp}
              tone="amber"
              title="Productivity"
              value={fmt1(data.kpis.productivity)}
              subtitle={
                data.kpis.prev_week_labels.length > 0
                  ? `vs ${data.kpis.prev_week_labels.join(", ")}`
                  : "phones / promoter-week"
              }
              wowPct={data.kpis.wow_productivity_pct}
              wowTitle={
                data.kpis.prev_productivity !== null
                  ? `Прошлая неделя: ${fmt1(data.kpis.prev_productivity)}`
                  : undefined
              }
            />
            <KpiCard
              icon={Store}
              tone="rose"
              title="Shops"
              value={fmt(data.kpis.shops_count)}
              subtitle="с промоутерами"
            />
          </div>

          <CityMapSection
            title="Карта · Productivity по городам"
            subtitle={`${data.cities.length} городов · цвет = phones / promoter-week`}
            points={data.cities.map<MapPoint>((c) => ({
              city: c.city,
              value: c.productivity,
              label: `${fmt1(c.productivity)} шт.`,
              weight: c.sales || 0,
              details: [
                `Sales: ${fmt1(c.sales)}`,
                `Promoter-weeks: ${fmt(c.promoter_weeks)}`,
                `Shops: ${c.shops}`,
              ],
            }))}
            colorFor={prodMapColor}
            metricName="Productivity"
            legend={<MapLegendBar from="0" to="40+" colorFn={prodMapColor} maxValue={40} />}
          />

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2">
              <Card
                title="Shops"
                subtitle={`${data.shops.length} магазинов`}
                action={
                  <DownloadButton
                    onClick={() => downloadXlsx("productivity_shops", "Shops", SHOPS_CSV, data.shops)}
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
                    onClick={() => downloadXlsx("productivity_by_city", "By city", CITY_CSV, data.cities)}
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
                    onClick={() => downloadXlsx("productivity_by_region", "By region", REGION_CSV, data.regions)}
                  />
                }
              >
                <RegionsTable rows={data.regions} />
              </Card>
            </div>
          </div>

          {data.inactive_shops.length > 0 && (
            <Card
              title="Магазины без активного промоутера"
              subtitle={inactiveSubtitle(data.inactive_summary)}
            >
              <InactiveShopsTable rows={data.inactive_shops} />
            </Card>
          )}

          {/* Сравнение регионов/городов: график по неделям + общие показатели */}
          {data.by_week.weeks.length > 1 && (
            <WeeklyComparisonCard
              title="Productivity · сравнение регионов и городов"
              regionsRows={data.by_week.regions}
              citiesRows={data.by_week.cities}
              weeks={data.by_week.weeks}
              format={fmt1}
              valueLabel="Productivity"
            />
          )}

          {/* Pivot: Productivity по неделям */}
          {data.by_week.weeks.length > 1 && (
            <div className="space-y-4">
              <WeeklyPivot
                title="Productivity · по неделям"
                subtitle={`по магазинам · ${data.by_week.shops.length} · phones / promoter-week`}
                rowHeader="Shop · Ch"
                weeks={data.by_week.weeks}
                rows={data.by_week.shops}
                totals={data.by_week.totals}
                grandTotal={data.by_week.grand_total}
                format={fmt1}
                badgeColor={(v) => prodColor(v, theme)}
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
                  format={fmt1}
                  badgeColor={(v) => prodColor(v, theme)}
                  maxHeight={null}
                />
                <WeeklyPivot
                  subtitle="по регионам"
                  rowHeader="Регион"
                  weeks={data.by_week.weeks}
                  rows={data.by_week.regions}
                  totals={data.by_week.totals}
                  grandTotal={data.by_week.grand_total}
                  format={fmt1}
                  badgeColor={(v) => prodColor(v, theme)}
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
    selChannels, selRegions, selCities, selShops, selTypes, selGrades, selWeeks, selYear, selMonth, selQuarter,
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
  icon: Icon, tone, title, value, subtitle, wowPct, wowTitle,
}: {
  icon: typeof TrendingUp;
  tone: keyof typeof TONE_BG;
  title: string;
  value: string;
  subtitle?: string;
  wowPct?: number | null;
  wowTitle?: string;
}) {
  const showWow = wowPct !== null && wowPct !== undefined;
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-5">
      <div className="flex items-start justify-between">
        <div className="text-[10px] lg:text-xs uppercase tracking-wider text-[var(--text-subtle)]">{title}</div>
        <div className={`w-7 h-7 lg:w-8 lg:h-8 rounded-lg flex items-center justify-center ${TONE_BG[tone]}`}>
          <Icon size={14} className="lg:hidden" />
          <Icon size={16} className="hidden lg:inline" />
        </div>
      </div>
      <div className="mt-2 lg:mt-3 flex items-baseline gap-2 flex-wrap">
        <div className="text-xl lg:text-3xl font-semibold tabular-nums tracking-tight text-[var(--text)]">{value}</div>
        {showWow && <WowBadge pct={wowPct} compact={false} title={wowTitle} />}
      </div>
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

function FilterRow({
  label, options, selected, onToggle, colorMap,
}: {
  label: string; options: string[]; selected: string[];
  onToggle: (v: string) => void; colorMap?: Record<string, string>;
}) {
  // Пустой selected трактуем как «все включены» (так бэк и работает).
  // Визуально все чипы рисуем как активные но чуть приглушённо, чтобы было
  // понятно: фильтр не сужает, всё попадает.
  const isImplicitAll = selected.length === 0;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-full sm:w-20 shrink-0">
        {label}
        {isImplicitAll && <span className="ml-1 text-[10px] normal-case opacity-60">(все)</span>}
      </span>
      {options.map((opt) => {
        const active = isImplicitAll || selected.includes(opt);
        const chipColor = colorMap?.[opt] ?? "#818cf8"; // indigo для строк без colorMap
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

function ProdBadge({ value }: { value: number | null }) {
  const { theme } = useTheme();
  const c = prodColor(value, theme);
  if (!c || value == null) return <span className="text-[var(--text-subtle)]">—</span>;
  return (
    <span
      className="inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums"
      style={{ color: c.fg, backgroundColor: c.bg }}
    >
      {fmt1(value)}
    </span>
  );
}

/**
 * WoW% инлайн-бейдж: ↑+12.3% (зелёный) / ↓-8.5% (красный) / ·0% (серый).
 * Возвращает null если pct=null (нет данных за прошлую неделю).
 *
 * compact=true (по умолчанию) — для использования рядом со значением в ячейках таблицы.
 */
function WowBadge({
  pct,
  compact = true,
  title,
}: {
  pct: number | null;
  compact?: boolean;
  title?: string;
}) {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return null;
  const up = pct > 0;
  const down = pct < 0;
  const color = up
    ? "text-emerald-400"
    : down
      ? "text-rose-400"
      : "text-[var(--text-subtle)]";
  const Icon = up ? ArrowUpRight : down ? ArrowDownRight : Minus;
  const sign = up ? "+" : "";
  const text = `${sign}${pct.toFixed(1)}%`;
  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-0.5 text-[10px] tabular-nums ${color}`}
        title={title ?? `WoW: ${text}`}
      >
        <Icon size={10} />
        {text}
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs font-medium tabular-nums ${color}`}
      title={title ?? `WoW: ${text}`}
    >
      <Icon size={12} />
      {text}
    </span>
  );
}

// ─── tables ───────────────────────────────────────────────────────────

const STATUS_LABEL: Record<PromoterStatus, string> = {
  vacancy: "Вакансия",
  sick_leave: "Больничный",
  vacation: "Отпуск",
  closed: "Закрыт",
  absent: "Не работал",
  unknown: "—",
};

const STATUS_STYLE: Record<PromoterStatus, { bg: string; fg: string }> = {
  vacancy: { bg: "bg-rose-500/15", fg: "text-rose-300" },
  sick_leave: { bg: "bg-amber-500/15", fg: "text-amber-300" },
  vacation: { bg: "bg-sky-500/15", fg: "text-sky-300" },
  absent: { bg: "bg-orange-500/15", fg: "text-orange-300" },
  closed: { bg: "bg-neutral-500/15", fg: "text-[var(--text-muted)]" },
  unknown: { bg: "bg-neutral-700/30", fg: "text-[var(--text-subtle)]" },
};

function StatusBadge({ status }: { status: PromoterStatus }) {
  const s = STATUS_STYLE[status];
  return (
    <span
      className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ${s.bg} ${s.fg}`}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

function inactiveSubtitle(summary: Record<string, number>): string {
  const parts: string[] = [];
  if (summary.vacancy) parts.push(`Вакансия: ${summary.vacancy}`);
  if (summary.sick_leave) parts.push(`Больничный: ${summary.sick_leave}`);
  if (summary.vacation) parts.push(`Отпуск: ${summary.vacation}`);
  if (summary.closed) parts.push(`Закрыт: ${summary.closed}`);
  if (summary.absent) parts.push(`Не работал: ${summary.absent}`);
  return parts.join(" · ") || "—";
}

function InactiveShopsTable({ rows }: { rows: InactiveShopRow[] }) {
  const { rows: sorted, sort } = useSort<
    InactiveShopRow,
    keyof InactiveShopRow & string
  >(rows, "status", "asc");
  return (
    <>
      {/* Desktop */}
      <div className="hidden lg:block -mx-5 max-h-[480px] overflow-y-auto">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
            <tr>
              <SortableTh field="shop_name" sort={sort}>Shop</SortableTh>
              <SortableTh field="city" sort={sort}>City</SortableTh>
              <SortableTh field="channel" sort={sort}>Ch</SortableTh>
              <SortableTh field="status" sort={sort}>Статус</SortableTh>
              <SortableTh field="last_week_label" sort={sort}>Последняя нед.</SortableTh>
              <SortableTh field="sales" sort={sort} align="right">Sales</SortableTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {sorted.map((r) => (
              <tr key={`${r.shop_name}|${r.channel}`} className="hover:bg-[var(--surface-2)]">
                <td className="px-5 py-2 max-w-[20rem] truncate font-medium text-[var(--text)]">{r.shop_name}</td>
                <td className="px-5 py-2 text-[var(--text-muted)]">{r.city ?? "—"}</td>
                <td className="px-5 py-2"><ChannelBadge channel={r.channel} /></td>
                <td className="px-5 py-2"><StatusBadge status={r.status} /></td>
                <td className="px-5 py-2 text-[var(--text-muted)] text-[11px]">{r.last_week_label ?? "—"}</td>
                <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt1(r.sales)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile */}
      <div className="lg:hidden space-y-2 max-h-[560px] overflow-y-auto -mx-1 px-1">
        {sorted.map((r) => (
          <div key={`${r.shop_name}|${r.channel}`} className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <div className="flex items-start justify-between gap-2 mb-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[var(--text)] truncate">{r.shop_name}</div>
                <div className="text-[11px] text-[var(--text-subtle)] truncate">
                  {[r.city, r.region].filter(Boolean).join(" · ") || "—"}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <ChannelBadge channel={r.channel} />
                <StatusBadge status={r.status} />
              </div>
            </div>
            <div className="text-[11px] text-[var(--text-subtle)] flex items-center justify-between">
              <span>Sales: <span className="text-[var(--text-muted)]">{fmt1(r.sales)}</span></span>
              <span>{r.last_week_label ?? "—"}</span>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function ShopsTable({ rows }: { rows: ShopRow[] }) {
  const { rows: sorted, sort } = useSort<ShopRow, keyof ShopRow & string>(rows, "productivity", "desc");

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
              <SortableTh field="sales" sort={sort} align="right">Sales</SortableTh>
              <SortableTh field="promoter_weeks" sort={sort} align="right">P×W</SortableTh>
              <SortableTh field="productivity" sort={sort} align="right">Productivity</SortableTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {sorted.map((r) => (
              <tr key={`${r.shop_name}|${r.channel}`} className="hover:bg-[var(--surface-2)]">
                <td className="px-5 py-2 max-w-[20rem] truncate font-medium text-[var(--text)]">{r.shop_name}</td>
                <td className="px-5 py-2 text-[var(--text-muted)]">{r.city ?? "—"}</td>
                <td className="px-5 py-2"><ChannelBadge channel={r.channel} /></td>
                <td className="px-5 py-2 text-right tabular-nums text-[var(--text)] whitespace-nowrap">
                  {fmt1(r.sales)}
                  {r.wow_sales_pct !== null && (
                    <span className="ml-1.5">
                      <WowBadge
                        pct={r.wow_sales_pct}
                        title={`Прошлая неделя: ${r.prev_sales !== null ? fmt1(r.prev_sales) : "—"}`}
                      />
                    </span>
                  )}
                </td>
                <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt(r.promoter_weeks)}</td>
                <td className="px-5 py-2 text-right whitespace-nowrap">
                  <ProdBadge value={r.productivity} />
                  {r.wow_productivity_pct !== null && (
                    <span className="ml-1.5">
                      <WowBadge
                        pct={r.wow_productivity_pct}
                        title={`Прошлая неделя: ${r.prev_productivity !== null ? fmt1(r.prev_productivity) : "—"}`}
                      />
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <div className="lg:hidden space-y-2 max-h-[640px] overflow-y-auto -mx-1 px-1">
        <MobileSortBar sort={sort} options={[
          { value: "productivity", label: "Productivity" },
          { value: "sales", label: "Sales" },
          { value: "promoter_weeks", label: "P×W" },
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
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">Sales</div>
                <div className="mt-0.5 text-[var(--text)] font-medium tabular-nums flex items-center gap-1 flex-wrap">
                  <span>{fmt1(r.sales)}</span>
                  <WowBadge pct={r.wow_sales_pct} />
                </div>
              </div>
              <KV label="P×W" value={fmt(r.promoter_weeks)} />
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">Prod</div>
                <div className="mt-0.5 flex items-center gap-1 flex-wrap">
                  <ProdBadge value={r.productivity} />
                  <WowBadge pct={r.wow_productivity_pct} />
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function CitiesTable({ rows }: { rows: CityRow[] }) {
  const { rows: sorted, sort } = useSort<CityRow, keyof CityRow & string>(rows, "productivity", "desc");
  return (
    <div className="-mx-5 max-h-[400px] overflow-y-auto">
      <table className="min-w-full text-sm">
        <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
          <tr>
            <SortableTh field="city" sort={sort}>City</SortableTh>
            <SortableTh field="productivity" sort={sort} align="right">Productivity</SortableTh>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {sorted.map((r) => (
            <tr key={r.city} className="hover:bg-[var(--surface-2)]">
              <td className="px-5 py-2 text-[var(--text)]">{r.city}</td>
              <td className="px-5 py-2 text-right whitespace-nowrap">
                <ProdBadge value={r.productivity} />
                {r.wow_productivity_pct !== null && (
                  <span className="ml-1.5">
                    <WowBadge
                      pct={r.wow_productivity_pct}
                      title={`Прошлая неделя: ${r.prev_productivity !== null ? fmt1(r.prev_productivity) : "—"}`}
                    />
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RegionsTable({ rows }: { rows: RegionRow[] }) {
  const { rows: sorted, sort } = useSort<RegionRow, keyof RegionRow & string>(rows, "productivity", "desc");
  return (
    <div className="-mx-5">
      <table className="min-w-full text-sm">
        <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
          <tr>
            <SortableTh field="region" sort={sort}>Region</SortableTh>
            <SortableTh field="productivity" sort={sort} align="right">Productivity</SortableTh>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {sorted.map((r) => (
            <tr key={r.region} className="hover:bg-[var(--surface-2)]">
              <td className="px-5 py-2 text-[var(--text)]">{r.region}</td>
              <td className="px-5 py-2 text-right whitespace-nowrap">
                <ProdBadge value={r.productivity} />
                {r.wow_productivity_pct !== null && (
                  <span className="ml-1.5">
                    <WowBadge
                      pct={r.wow_productivity_pct}
                      title={`Прошлая неделя: ${r.prev_productivity !== null ? fmt1(r.prev_productivity) : "—"}`}
                    />
                  </span>
                )}
              </td>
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
