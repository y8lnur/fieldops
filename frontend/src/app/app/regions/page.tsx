"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Area,
  AreaChart,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  Calendar,
  Check,
  ChevronDown,
  Filter,
  LayoutGrid,
  Loader2,
  Package,
  RotateCcw,
  Store,
  Table,
  TrendingUp,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { MultiSelect } from "@/components/MultiSelect";
import { SortableTh } from "@/components/SortableTh";
import { BottomSheet } from "@/components/BottomSheet";
import { DownloadButton } from "@/components/DownloadButton";
import { useSort } from "@/lib/useSort";
import { downloadXlsx, type ExportColumn } from "@/lib/exportXlsx";
import { usePeriodWeeks } from "@/lib/usePeriodWeeks";
import { CHANNEL_COLORS, channelColor } from "@/lib/channels";

type RegionBucket = { region: string; by_channel: Record<string, number>; total: number };
type TrendPoint = { week_key: number; week_label: string; sales: number; stock: number };
type DevicePoint = { short: string; sales: number; stock: number };
type DeviceRow = {
  short: string;
  color: string;
  sales: number;
  sales_prev: number;
  sales_wow: number | null;
  stock: number;
  avg_sales_4w: number;
  wos_4: number | null;
};
type ShopRow = {
  shop_name: string;
  city: string | null;
  region: string | null;
  channel: string;
  sales: number;
  sales_prev: number;
  sales_wow: number | null;
  stock: number;
  avg_so_4w: number;
  wos_4: number | null;
};
type WeekOpt = { week_key: number; label: string };
type MonthOpt = { value: number; label: string };

// Drill-down: продажи одного магазина по девайсам (клик в All shops).
type ShopDevicesOut = {
  shop_name: string;
  channel: string;
  rows: DeviceRow[];
  sales: number;
  stock: number;
};

type Psi = {
  filters: {
    selected_channels: string[];
    selected_regions: string[];
    allowed_channels: string[];
    allowed_regions: string[];
    selected_weeks: number[];
    selected_week_labels: string[];
    prev_week_labels: string[];
    week_key: number;
    week_label: string;
    weeks_window: number;
    available_weeks: WeekOpt[];
    year?: number | null;
    month?: number | null;
  };
  kpis: { sales: number; stock: number; shops_count: number; wos_4_avg: number | null };
  trend: TrendPoint[];
  by_region_sales: RegionBucket[];
  by_region_stock: RegionBucket[];
  by_device: DevicePoint[];
  device_table: DeviceRow[];
  shops: ShopRow[];
};

type FiltersMeta = {
  channels: string[];
  regions: string[];
  cities: string[];
  shop_types: string[];
  store_grades: string[];
  products: string[];
  series: string[];
  price_bands: string[];
  devices: string[];
  shops: string[];
  years: number[];
  months: MonthOpt[];
};

const SALES_COLOR = "#818cf8";
const STOCK_COLOR = "#fb7185";

// Кварталы (мультивыбор; взаимоисключаемы с выбором месяца).
const QUARTER_VALUES = ["1", "2", "3", "4"];
const QUARTER_LABELS: Record<string, string> = {
  "1": "Q1 · Янв–Мар",
  "2": "Q2 · Апр–Июн",
  "3": "Q3 · Июл–Сен",
  "4": "Q4 · Окт–Дек",
};

// CSV-колонки для выгрузки таблиц (данные уже отфильтрованы бэкендом).
const DEVICE_CSV: ExportColumn<DeviceRow>[] = [
  { header: "Device", value: (r) => r.short },
  { header: "Color", value: (r) => r.color },
  { header: "Sales", value: (r) => r.sales },
  { header: "Sales prev", value: (r) => r.sales_prev },
  { header: "Δ WoW", value: (r) => r.sales_wow },
  { header: "Stock", value: (r) => r.stock },
  { header: "AVG 4W", value: (r) => r.avg_sales_4w },
  { header: "WOS_4", value: (r) => r.wos_4 },
];
const SHOPS_CSV: ExportColumn<ShopRow>[] = [
  { header: "Store", value: (r) => r.shop_name },
  { header: "City", value: (r) => r.city },
  { header: "Region", value: (r) => r.region },
  { header: "Channel", value: (r) => r.channel },
  { header: "Sales", value: (r) => r.sales },
  { header: "Sales prev", value: (r) => r.sales_prev },
  { header: "Δ WoW", value: (r) => r.sales_wow },
  { header: "Stock", value: (r) => r.stock },
  { header: "WOS_4", value: (r) => r.wos_4 },
  { header: "AVG SO 4W", value: (r) => r.avg_so_4w },
];

// Выгрузка «магазин × девайс × неделя»: период колонками, чтобы в Excel
// собирать по неделе / месяцу / кварталу / году.
type ShopDeviceRow = {
  shop_name: string;
  channel: string;
  city: string | null;
  region: string | null;
  shop_type: string | null;
  store_grade: string | null;
  promoter: boolean;
  product: string | null;
  series: string | null;
  price_band: string | null;
  short: string;
  color: string;
  year: number;
  quarter: string | null;
  month: number | null;
  month_name: string | null;
  week: string;
  week_start: string | null;
  sales: number;
  stock: number;
  avg_sales_4w: number;
  wos_4: number | null;
};
const SHOP_DEVICE_CSV: ExportColumn<ShopDeviceRow>[] = [
  { header: "Year", value: (r) => r.year },
  { header: "Quarter", value: (r) => r.quarter },
  { header: "Month", value: (r) => r.month },
  { header: "Month name", value: (r) => r.month_name },
  { header: "Week", value: (r) => r.week },
  { header: "Week start", value: (r) => r.week_start },
  { header: "Store", value: (r) => r.shop_name },
  { header: "City", value: (r) => r.city },
  { header: "Region", value: (r) => r.region },
  { header: "Channel", value: (r) => r.channel },
  { header: "Shop type", value: (r) => r.shop_type },
  { header: "Store grade", value: (r) => r.store_grade },
  { header: "Promoter", value: (r) => (r.promoter ? "Yes" : "No") },
  { header: "Product", value: (r) => r.product },
  { header: "Series", value: (r) => r.series },
  { header: "Price band", value: (r) => r.price_band },
  { header: "Device", value: (r) => r.short },
  { header: "Color", value: (r) => r.color },
  { header: "Sales", value: (r) => r.sales },
  { header: "Stock", value: (r) => r.stock },
  { header: "AVG 4W", value: (r) => r.avg_sales_4w },
  { header: "WOS_4", value: (r) => r.wos_4 },
];

const fmt = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("ru-RU").format(n);
const fmt2 = (n: number | null | undefined) => (n == null ? "—" : n.toFixed(2));

type PromoterOpt = "with" | "without" | "vacancy" | "sick_leave" | "vacation" | "closed";
// Мультивыбор: [] = все магазины; несколько опций — магазин подходит под любую.
type PromoterFilter = PromoterOpt[];

type FilterState = {
  selChannels: string[] | null;
  selRegions: string[] | null;
  selCities: string[];
  selTypes: string[];
  selGrades: string[];
  selSeries: string[];
  selPrices: string[];
  selDevices: string[];
  selProducts: string[];
  selShops: string[];
  selYear: number[];
  selMonth: number[];
  selQuarter: number[];
  selWeeks: number[];
  selPromoter: PromoterFilter;
};

function buildQuery(s: FilterState): string {
  const qs = new URLSearchParams();
  if (s.selChannels && s.selChannels.length) qs.set("channels", s.selChannels.join(","));
  if (s.selRegions && s.selRegions.length) qs.set("regions", s.selRegions.join(","));
  if (s.selCities.length) qs.set("cities", s.selCities.join(","));
  if (s.selTypes.length) qs.set("shop_types", s.selTypes.join(","));
  if (s.selGrades.length) qs.set("store_grades", s.selGrades.join(","));
  if (s.selSeries.length) qs.set("series", s.selSeries.join(","));
  if (s.selPrices.length) qs.set("price_bands", s.selPrices.join(","));
  if (s.selDevices.length) qs.set("devices", s.selDevices.join(","));
  if (s.selProducts.length) qs.set("products", s.selProducts.join(","));
  // shops — повторяющийся параметр (?shops=A&shops=B), НЕ csv: имена
  // магазинов содержат запятые (MM), join по запятой ломал бы фильтр на бэке.
  for (const sh of s.selShops) qs.append("shops", sh);
  if (s.selYear.length) qs.set("years", s.selYear.join(","));
  if (s.selQuarter.length) qs.set("quarters", s.selQuarter.join(","));
  if (s.selMonth.length) qs.set("months", s.selMonth.join(","));
  if (s.selWeeks.length) qs.set("weeks", s.selWeeks.join(","));
  if (s.selPromoter.length) qs.set("promoter_filter", s.selPromoter.join(","));
  return qs.toString();
}

function countActive(s: FilterState, allowed: { channels: string[]; regions: string[] }): number {
  let n = 0;
  if (s.selChannels !== null && s.selChannels.length !== allowed.channels.length) n++;
  if (s.selRegions !== null && s.selRegions.length !== allowed.regions.length) n++;
  if (s.selCities.length) n++;
  if (s.selTypes.length) n++;
  if (s.selGrades.length) n++;
  if (s.selSeries.length) n++;
  if (s.selPrices.length) n++;
  if (s.selDevices.length) n++;
  if (s.selProducts.length) n++;
  if (s.selShops.length) n++;
  // Год по дефолту = текущий, поэтому за «активный фильтр» считаем
  // только если юзер выбрал НЕ текущий год.
  const curY = new Date().getFullYear();
  if (!(s.selYear.length === 1 && s.selYear[0] === curY) && s.selYear.length) n++;
  if (s.selMonth.length) n++;
  if (s.selQuarter.length) n++;
  if (s.selPromoter.length) n++;
  return n;
}

export default function RegionsPage() {
  const { user } = useAuth();
  const [meta, setMeta] = useState<FiltersMeta | null>(null);
  const [data, setData] = useState<Psi | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [selChannels, setSelChannels] = useState<string[] | null>(null);
  const [selRegions, setSelRegions] = useState<string[] | null>(null);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selTypes, setSelTypes] = useState<string[]>([]);
  const [selGrades, setSelGrades] = useState<string[]>([]);
  const [selSeries, setSelSeries] = useState<string[]>([]);
  const [selPrices, setSelPrices] = useState<string[]>([]);
  const [selDevices, setSelDevices] = useState<string[]>([]);
  const [selProducts, setSelProducts] = useState<string[]>([]);
  const [selShops, setSelShops] = useState<string[]>([]);
  // Дефолтный год = текущий календарный (сейчас 2026). На следующий
  // январь сам переключится без правки кода.
  const [selYear, setSelYear] = useState<number[]>([new Date().getFullYear()]);
  const [selMonth, setSelMonth] = useState<number[]>([]);
  const [selQuarter, setSelQuarter] = useState<number[]>([]);
  const [selWeeks, setSelWeeks] = useState<number[]>([]);
  const [selPromoter, setSelPromoter] = useState<PromoterFilter>([]);

  // Drill-down по магазину (клик в таблице All shops → его продажи по девайсам)
  const [drillShop, setDrillShop] = useState<ShopRow | null>(null);
  const [drillData, setDrillData] = useState<ShopDevicesOut | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState<string | null>(null);
  const [shopDevBusy, setShopDevBusy] = useState(false);
  const drillSort = useSort<DeviceRow, keyof DeviceRow & string>(
    drillData?.rows ?? [],
    "sales",
    "desc",
  );

  const state: FilterState = {
    selChannels, selRegions, selCities, selTypes, selGrades,
    selSeries, selPrices, selDevices, selProducts, selShops,
    selYear, selMonth, selQuarter, selWeeks, selPromoter,
  };

  // Выбор месяца/квартала → авто-простановка всех недель периода.
  const { handleMonthChange, handleQuarterChange, resetPeriodPending } =
    usePeriodWeeks({
      availableWeeks: data?.filters.available_weeks,
      setSelWeeks,
      setSelMonth,
      setSelQuarter,
    });

  const resetAll = useCallback(() => {
    setSelChannels(null);
    setSelRegions(null);
    setSelCities([]);
    setSelTypes([]);
    setSelGrades([]);
    setSelSeries([]);
    setSelPrices([]);
    setSelDevices([]);
    setSelProducts([]);
    setSelShops([]);
    setSelYear([new Date().getFullYear()]);
    setSelMonth([]);
    setSelQuarter([]);
    setSelWeeks([]);
    setSelPromoter([]);
    resetPeriodPending();
  }, [resetPeriodPending]);

  useEffect(() => {
    let cancel = false;
    const q = buildQuery({ ...state, selWeeks: [] });
    api<FiltersMeta>(`/api/regions/filters${q ? "?" + q : ""}`)
      .then((m) => !cancel && setMeta(m))
      .catch((e) => !cancel && setError(String(e)));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selTypes, selGrades, selSeries, selPrices, selDevices, selProducts, selShops, selYear, selMonth, selQuarter]);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    const q = buildQuery(state);
    api<Psi>(`/api/regions/psi${q ? "?" + q : ""}`)
      .then((d) => {
        if (cancel) return;
        setData(d);
        // empty selection = "все" (бэк трактует отсутствие фильтра как «все»)
        setError(null);
      })
      .catch((e) => !cancel && setError(String(e)))
      .finally(() => !cancel && setLoading(false));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selTypes, selGrades, selSeries, selPrices, selDevices, selProducts, selShops, selYear, selMonth, selQuarter, selWeeks, selPromoter]);

  // Drill-down: тянем продажи выбранного магазина по девайсам. Фильтры и недели
  // берём те же, что показаны на странице (совпадает с таблицей All shops).
  useEffect(() => {
    if (!drillShop) {
      setDrillData(null);
      setDrillError(null);
      return;
    }
    let cancel = false;
    setDrillLoading(true);
    setDrillData(null);
    setDrillError(null);
    const q = new URLSearchParams(buildQuery(state));
    const wk = data?.filters.selected_weeks ?? [];
    if (wk.length) q.set("weeks", wk.join(","));
    q.set("shop_name", drillShop.shop_name);
    q.set("channel", drillShop.channel);
    api<ShopDevicesOut>(`/api/regions/shop-devices?${q.toString()}`)
      .then((d) => !cancel && setDrillData(d))
      .catch((e) => !cancel && setDrillError(String(e)))
      .finally(() => !cancel && setDrillLoading(false));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drillShop]);

  if (!user) return null;

  const allowedChannels = data?.filters.allowed_channels ?? user.channels;
  const allowedRegions = data?.filters.allowed_regions ?? user.regions;
  const weeks = data?.filters.available_weeks ?? [];
  const activeCount = countActive(state, {
    channels: allowedChannels,
    regions: allowedRegions,
  });

  const filtersContent = (
    <FiltersBlock
      meta={meta}
      allowedChannels={allowedChannels}
      allowedRegions={allowedRegions}
      state={state}
      setters={{
        setSelChannels, setSelRegions, setSelCities, setSelTypes, setSelGrades,
        setSelSeries, setSelPrices, setSelDevices, setSelProducts, setSelShops,
        setSelYear, setSelMonth: handleMonthChange, setSelQuarter: handleQuarterChange, setSelPromoter,
      }}
    />
  );

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Dashboard</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">PSI · Regions</h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Sales-in, Stock, WOS по магазинам, регионам и устройствам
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
          {/* Mobile: Filters button */}
          <button
            onClick={() => setFiltersOpen(true)}
            className="lg:hidden inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:border-[#464c58]"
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
            <div className="flex items-center gap-1.5">
              <Calendar size={13} className="text-[var(--text-subtle)] shrink-0" />
              <WeekMultiPicker
                weeks={weeks}
                selectedKeys={selWeeks}
                defaultKey={data?.filters.week_key ?? weeks[0].week_key}
                onChange={setSelWeeks}
              />
            </div>
          )}
        </div>
      </header>

      {/* Desktop: inline filters */}
      <section className="hidden lg:block rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        {filtersContent}
      </section>

      {/* Mobile: filters in bottom sheet */}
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
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 lg:gap-4">
            <KpiCard icon={TrendingUp} tone="indigo" title="Sales · week" value={fmt(data.kpis.sales)} />
            <KpiCard icon={Package} tone="rose" title="Stock · week" value={fmt(data.kpis.stock)} />
            <KpiCard icon={Store} tone="emerald" title="Active shops" value={fmt(data.kpis.shops_count)} />
            <KpiCard icon={Activity} tone="amber" title="WOS_4 · avg" value={fmt2(data.kpis.wos_4_avg)} subtitle="weeks of supply" />
          </div>

          <Card title="Sales and Stock" subtitle={`window: ${data.trend.length} weeks`}>
            <TrendChart data={data.trend} />
          </Card>

          <Card title="Лучшие и худшие · WoW" subtitle="Δ к предыдущей неделе">
            <WowTopBottom rows={data.shops} />
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <RegionStackedBar title="SO by region" data={data.by_region_sales} channels={selChannels ?? allowedChannels} />
            <RegionStackedBar title="Stock by region" data={data.by_region_stock} channels={selChannels ?? allowedChannels} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <BreakdownCard title="SO · структура" data={data.by_region_sales} />
            <BreakdownCard title="Stock · структура" data={data.by_region_stock} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card
              title="Devices · table"
              subtitle={`${data.device_table.length} (Short, Color)`}
              action={
                <DownloadButton
                  onClick={() =>
                    downloadXlsx("regions_devices", "Devices", DEVICE_CSV, data.device_table)
                  }
                />
              }
            >
              <DeviceTable rows={data.device_table} />
            </Card>
            <Card title="Devices · chart" subtitle="top 20 by stock">
              <DeviceChart data={data.by_device} />
            </Card>
          </div>

          <Card
            title="All shops"
            subtitle={`${data.shops.length} rows · клик по магазину → продажи`}
            action={
              <div className="flex items-center gap-2">
                <DownloadButton
                  label={shopDevBusy ? "Готовлю…" : "Магазин × девайс"}
                  title="Выгрузить детализацию: строка = магазин × девайс × неделя (текущие фильтры; год/квартал/месяц/неделя колонками)"
                  onClick={() => {
                    if (shopDevBusy) return;
                    const q = new URLSearchParams(buildQuery(state));
                    const wk = data.filters.selected_weeks ?? [];
                    if (wk.length) q.set("weeks", wk.join(","));
                    setShopDevBusy(true);
                    api<{ rows: ShopDeviceRow[] }>(`/api/regions/shop-device-export?${q.toString()}`)
                      .then((d) =>
                        downloadXlsx("regions_shop_device", "Shop x Device", SHOP_DEVICE_CSV,
                          [...d.rows].sort((a, b) => a.week.localeCompare(b.week) || a.shop_name.localeCompare(b.shop_name, "ru") || b.sales - a.sales)),
                      )
                      .catch((e) => setError(String(e)))
                      .finally(() => setShopDevBusy(false));
                  }}
                />
                <DownloadButton
                  onClick={() => downloadXlsx("regions_shops", "All shops", SHOPS_CSV, data.shops)}
                />
              </div>
            }
          >
            <ShopsTable rows={data.shops} onSelect={setDrillShop} />
          </Card>
        </>
      )}

      {/* Drill-down по магазину: продажи в разрезе девайсов */}
      {drillShop && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 overflow-y-auto"
          onClick={() => setDrillShop(null)}
        >
          <div
            className="mt-16 w-full max-w-3xl rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[var(--border)]">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold text-[var(--text)] truncate">
                    {drillShop.shop_name}
                  </h3>
                  <ChannelBadge channel={drillShop.channel} />
                </div>
                <p className="text-xs text-[var(--text-subtle)] mt-0.5">
                  {[drillShop.city, drillShop.region].filter(Boolean).join(" · ") || "—"}
                  {drillData &&
                    ` · продажи ${fmt(drillData.sales)} · остаток ${fmt(drillData.stock)}`}
                </p>
              </div>
              <button
                onClick={() => setDrillShop(null)}
                className="shrink-0 p-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
              >
                <X size={18} />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto">
              {drillLoading ? (
                <div className="py-12 flex items-center justify-center text-sm text-[var(--text-subtle)]">
                  <Loader2 size={16} className="animate-spin mr-2" /> Загрузка…
                </div>
              ) : drillError ? (
                <div className="px-5 py-8 text-center text-sm text-rose-300">{drillError}</div>
              ) : !drillData || drillData.rows.length === 0 ? (
                <div className="px-5 py-10 text-center text-sm text-[var(--text-subtle)]">
                  Продаж по девайсам нет за выбранный период.
                </div>
              ) : (
                <table className="min-w-full text-sm">
                  <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                    <tr>
                      <SortableTh field="short" sort={drillSort.sort}>Device</SortableTh>
                      <SortableTh field="color" sort={drillSort.sort}>Color</SortableTh>
                      <SortableTh field="sales" sort={drillSort.sort} align="right">Sales</SortableTh>
                      <SortableTh field="sales_wow" sort={drillSort.sort} align="right">Δ WoW</SortableTh>
                      <SortableTh field="stock" sort={drillSort.sort} align="right">Stock</SortableTh>
                      <SortableTh field="wos_4" sort={drillSort.sort} align="right">WOS_4</SortableTh>
                      <SortableTh field="avg_sales_4w" sort={drillSort.sort} align="right">AVG 4W</SortableTh>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {drillSort.rows.map((r) => (
                      <tr key={`${r.short}|${r.color}`} className="hover:bg-[var(--surface-2)]">
                        <td className="px-5 py-2 font-medium text-[var(--text)]">{r.short}</td>
                        <td className="px-5 py-2 text-[var(--text-muted)]">{r.color}</td>
                        <td className="px-5 py-2 text-right tabular-nums text-[var(--text)]">{fmt(r.sales)}</td>
                        <td className="px-5 py-2 text-right tabular-nums"><WowCell value={r.sales_wow} /></td>
                        <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt(r.stock)}</td>
                        <td className="px-5 py-2 text-right tabular-nums"><WosCell value={r.wos_4} /></td>
                        <td className="px-5 py-2 text-right tabular-nums text-[var(--text-subtle)]">{fmt2(r.avg_sales_4w)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Filters block (shared by desktop inline + mobile sheet) ────────────

type Setters = {
  setSelChannels: (v: string[] | null) => void;
  setSelRegions: (v: string[] | null) => void;
  setSelCities: (v: string[]) => void;
  setSelTypes: (v: string[]) => void;
  setSelGrades: (v: string[]) => void;
  setSelSeries: (v: string[]) => void;
  setSelPrices: (v: string[]) => void;
  setSelDevices: (v: string[]) => void;
  setSelProducts: (v: string[]) => void;
  setSelShops: (v: string[]) => void;
  setSelYear: (v: number[]) => void;
  setSelMonth: (v: number[]) => void;
  setSelQuarter: (v: number[]) => void;
  setSelPromoter: (v: PromoterFilter) => void;
};

function FiltersBlock({
  meta, allowedChannels, allowedRegions, state, setters,
}: {
  meta: FiltersMeta | null;
  allowedChannels: string[];
  allowedRegions: string[];
  state: FilterState;
  setters: Setters;
}) {
  const {
    selChannels, selRegions, selCities, selTypes, selGrades,
    selSeries, selPrices, selDevices, selProducts, selShops,
    selYear, selMonth, selQuarter, selPromoter,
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
      <PromoterFilterRow value={selPromoter} onChange={setters.setSelPromoter} />
      {meta && (
        <>
          <div className="border-t border-[var(--border)]" />
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-3">
            <MultiSelect label="City" options={meta.cities} selected={selCities} onChange={setters.setSelCities} />
            <MultiSelect label="Shop" options={meta.shops} selected={selShops} onChange={setters.setSelShops} />
            <MultiSelect label="Series" options={meta.series} selected={selSeries} onChange={setters.setSelSeries} />
            <MultiSelect label="Price" options={meta.price_bands} selected={selPrices} onChange={setters.setSelPrices} />
            <MultiSelect label="Device" options={meta.devices} selected={selDevices} onChange={setters.setSelDevices} />
            <MultiSelect label="Product" options={meta.products} selected={selProducts} onChange={setters.setSelProducts} />
            <MultiSelect label="Type" options={meta.shop_types} selected={selTypes} onChange={setters.setSelTypes} />
            <MultiSelect label="Store grade" options={meta.store_grades} selected={selGrades} onChange={setters.setSelGrades} />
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
        </>
      )}
    </div>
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

function FilterRow({
  label, options, selected, onToggle, colorMap,
}: {
  label: string; options: string[]; selected: string[];
  onToggle: (v: string) => void; colorMap?: Record<string, string>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-full sm:w-20 shrink-0">{label}</span>
      {options.map((opt) => {
        const active = selected.includes(opt);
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
            style={active ? { backgroundColor: chipColor } : undefined}
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}

function PromoterFilterRow({
  value, onChange,
}: {
  value: PromoterFilter;
  onChange: (v: PromoterFilter) => void;
}) {
  const options: { v: PromoterOpt; label: string }[] = [
    { v: "with", label: "С промиком" },
    { v: "without", label: "Без промика" },
    { v: "vacancy", label: "Вакансия" },
    { v: "sick_leave", label: "Больничный" },
    { v: "vacation", label: "Отпуск" },
    { v: "closed", label: "Закрыт" },
  ];
  const chip = (active: boolean) =>
    `rounded-full px-2.5 py-1 text-xs font-medium border transition ${
      active
        ? "text-neutral-900 border-transparent bg-amber-300"
        : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:border-[#464c58] hover:text-[var(--text)]"
    }`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-full sm:w-20 shrink-0">
        Promoter
      </span>
      <button onClick={() => onChange([])} className={chip(value.length === 0)}>Все</button>
      {options.map((opt) => {
        const active = value.includes(opt.v);
        return (
          <button
            key={opt.v}
            onClick={() => onChange(active ? value.filter((x) => x !== opt.v) : [...value, opt.v])}
            className={chip(active)}
          >
            {opt.label}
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

function WosCell({ value }: { value: number | null }) {
  if (value == null) return <span className="text-[var(--text-subtle)]">—</span>;
  const color =
    value < 2 ? "text-rose-400" : value < 4 ? "text-amber-400" : value < 12 ? "text-emerald-400" : "text-[var(--text-muted)]";
  return <span className={color}>{value.toFixed(2)}</span>;
}

function WowTopBottom({ rows }: { rows: ShopRow[] }) {
  const { top, bottom } = useMemo(() => {
    const valid = rows.filter((r) => r.sales_wow != null && r.sales_wow !== 0);
    const sortedDesc = [...valid].sort((a, b) => (b.sales_wow ?? 0) - (a.sales_wow ?? 0));
    return {
      top: sortedDesc.filter((r) => (r.sales_wow ?? 0) > 0).slice(0, 3),
      bottom: sortedDesc
        .filter((r) => (r.sales_wow ?? 0) < 0)
        .slice(-3)
        .reverse(),
    };
  }, [rows]);

  const maxAbs = useMemo(() => {
    const allValues = [...top, ...bottom].map((r) => Math.abs(r.sales_wow ?? 0));
    return Math.max(1, ...allValues);
  }, [top, bottom]);

  if (top.length === 0 && bottom.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-8 text-center">
        Нет данных за предыдущую неделю для сравнения
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <WowGroup
        label="↑ TOP 3 — рост"
        color="emerald"
        rows={top}
        maxAbs={maxAbs}
        empty="Нет растущих магазинов"
      />
      <WowGroup
        label="↓ TOP 3 — падение"
        color="rose"
        rows={bottom}
        maxAbs={maxAbs}
        empty="Нет падающих магазинов"
      />
    </div>
  );
}

function WowGroup({
  label,
  color,
  rows,
  maxAbs,
  empty,
}: {
  label: string;
  color: "emerald" | "rose";
  rows: ShopRow[];
  maxAbs: number;
  empty: string;
}) {
  const colorCls = color === "emerald" ? "bg-emerald-500/70" : "bg-rose-500/70";
  const textCls = color === "emerald" ? "text-emerald-300" : "text-rose-300";
  return (
    <div>
      <div className={`text-[10px] uppercase tracking-wider mb-2 font-semibold ${textCls}`}>
        {label}
      </div>
      {rows.length === 0 ? (
        <div className="text-xs text-[var(--text-subtle)] italic">{empty}</div>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => {
            const wow = r.sales_wow ?? 0;
            const width = Math.min(100, (Math.abs(wow) / maxAbs) * 100);
            return (
              <div key={`${r.shop_name}|${r.channel}`} className="text-xs">
                <div className="flex items-baseline justify-between gap-2 mb-1">
                  <div className="min-w-0 flex items-center gap-1.5 flex-1">
                    <ChannelBadge channel={r.channel} />
                    <span className="font-medium text-[var(--text)] truncate">
                      {r.shop_name}
                    </span>
                    {r.city && (
                      <span className="text-[var(--text-subtle)] text-[10px] shrink-0">
                        · {r.city}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] tabular-nums shrink-0">
                    <span className="text-[var(--text-subtle)] mr-1.5">
                      {r.sales_prev} → {r.sales}
                    </span>
                    <span className={`font-bold ${textCls}`}>
                      {wow > 0 ? "+" : ""}
                      {wow}
                    </span>
                  </div>
                </div>
                <div className="h-1.5 bg-[var(--surface-2)] rounded-full overflow-hidden">
                  <div
                    className={`h-full ${colorCls} rounded-full transition-all`}
                    style={{ width: `${width}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function WowCell({ value }: { value: number | null }) {
  if (value == null) return <span className="text-[var(--text-subtle)]">—</span>;
  if (value === 0) return <span className="text-[var(--text-subtle)] tabular-nums">0</span>;
  const positive = value > 0;
  const color = positive ? "text-emerald-400" : "text-rose-400";
  const sign = positive ? "+" : "";
  return (
    <span className={`tabular-nums ${color}`}>
      {sign}
      {fmt(value)}
    </span>
  );
}

// ─── charts ────────────────────────────────────────────────────────────

function TrendChart({ data }: { data: TrendPoint[] }) {
  return (
    <ResponsiveContainer width="100%" height={260} minHeight={220}>
      <AreaChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="gSales" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={SALES_COLOR} stopOpacity={0.4} />
            <stop offset="100%" stopColor={SALES_COLOR} stopOpacity={0} />
          </linearGradient>
          <linearGradient id="gStock" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={STOCK_COLOR} stopOpacity={0.35} />
            <stop offset="100%" stopColor={STOCK_COLOR} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="week_label" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} interval="preserveStartEnd" />
        <YAxis yAxisId="left" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} tickFormatter={(v: number) => fmt(v)} width={40} />
        <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} tickFormatter={(v: number) => fmt(v)} width={48} />
        <Tooltip formatter={(v: number) => fmt(v)} />
        <Legend iconType="circle" wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
        <Area yAxisId="left" type="monotone" dataKey="sales" name="NOVA SO qty" stroke={SALES_COLOR} fill="url(#gSales)" strokeWidth={2} />
        <Area yAxisId="right" type="monotone" dataKey="stock" name="CurrentStock" stroke={STOCK_COLOR} fill="url(#gStock)" strokeWidth={2} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

function RegionStackedBar({
  title, data, channels,
}: {
  title: string; data: RegionBucket[]; channels: string[];
}) {
  const rows = useMemo(() => data.map((d) => ({ region: d.region, total: d.total, ...d.by_channel })), [data]);
  const presentChannels = useMemo(() => {
    const set = new Set<string>();
    data.forEach((d) => Object.keys(d.by_channel).forEach((c) => set.add(c)));
    return channels.filter((c) => set.has(c));
  }, [data, channels]);

  // Выгрузка в данных: строка = регион, колонки = каналы + итого (как на графике)
  const exportXlsx = () => {
    const cols: ExportColumn<RegionBucket>[] = [
      { header: "Регион", value: (d) => d.region },
      ...presentChannels.map((ch) => ({ header: ch, value: (d: RegionBucket) => d.by_channel[ch] ?? 0 })),
      { header: "Итого", value: (d) => d.total },
    ];
    const name = title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    void downloadXlsx(`regions_${name}`, title.slice(0, 31), cols, data);
  };

  return (
    <Card title={title} action={data.length ? <DownloadButton onClick={exportXlsx} /> : undefined}>
      <ResponsiveContainer width="100%" height={Math.max(200, data.length * 34 + 60)}>
        <BarChart layout="vertical" data={rows} margin={{ top: 5, right: 20, left: 4, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" horizontal={false} />
          <XAxis type="number" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} tickFormatter={(v: number) => fmt(v)} />
          <YAxis dataKey="region" type="category" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={80} />
          <Tooltip formatter={(v: number) => fmt(v)} />
          <Legend iconType="circle" wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
          {presentChannels.map((ch) => (
            <Bar key={ch} dataKey={ch} stackId="x" fill={CHANNEL_COLORS[ch] ?? "#9aa3ad"} isAnimationActive={false} radius={[0, 2, 2, 0]} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </Card>
  );
}

// Палитра для регионов (у каналов свои канонические цвета в CHANNEL_COLORS).
const REGION_PALETTE = [
  "#818cf8", "#fb7185", "#34d399", "#fbbf24", "#22d3ee",
  "#f472b6", "#a78bfa", "#4ade80", "#fca5a5", "#60a5fa",
  "#c084fc", "#2dd4bf", "#fb923c", "#e879f9", "#a3e635",
];

type Slice = { name: string; value: number; color: string };

/** Слайсы по каналам: суммируем by_channel по всем регионам. */
function channelSlices(data: RegionBucket[]): Slice[] {
  const acc: Record<string, number> = {};
  data.forEach((d) =>
    Object.entries(d.by_channel).forEach(([c, v]) => {
      acc[c] = (acc[c] ?? 0) + v;
    }),
  );
  return Object.entries(acc).map(([name, value]) => ({
    name,
    value,
    color: channelColor(name),
  }));
}

/** Слайсы по регионам: total каждого региона, цвет по индексу. */
function regionSlices(data: RegionBucket[]): Slice[] {
  return data.map((d, i) => ({
    name: d.region,
    value: d.total,
    color: REGION_PALETTE[i % REGION_PALETTE.length],
  }));
}

/** Донат + легенда со значениями долей в %. */
function DonutBreakdown({ title, slices }: { title: string; slices: Slice[] }) {
  const sorted = useMemo(
    () => slices.filter((s) => s.value > 0).sort((a, b) => b.value - a.value),
    [slices],
  );
  const total = useMemo(() => sorted.reduce((s, x) => s + x.value, 0), [sorted]);

  if (total === 0) {
    return (
      <div className="flex-1 min-w-0">
        <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2 text-center">
          {title}
        </div>
        <div className="text-xs text-[var(--text-subtle)] py-10 text-center">Нет данных</div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0">
      <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2 text-center">
        {title}
      </div>
      <ResponsiveContainer width="100%" height={170}>
        <PieChart>
          <Pie
            data={sorted}
            dataKey="value"
            nameKey="name"
            innerRadius={42}
            outerRadius={68}
            paddingAngle={1}
            stroke="none"
            isAnimationActive={false}
          >
            {sorted.map((s) => (
              <Cell key={s.name} fill={s.color} />
            ))}
          </Pie>
          <Tooltip
            formatter={(v: number) => `${fmt(v)} · ${((v / total) * 100).toFixed(1)}%`}
          />
        </PieChart>
      </ResponsiveContainer>
      <div className="mt-2 space-y-1">
        {sorted.map((s) => (
          <div key={s.name} className="flex items-center gap-1.5 text-[11px]">
            <span
              className="w-2.5 h-2.5 rounded-sm shrink-0"
              style={{ backgroundColor: s.color }}
            />
            <span className="text-[var(--text-muted)] truncate flex-1">{s.name}</span>
            <span className="tabular-nums text-[var(--text)] font-medium">
              {((s.value / total) * 100).toFixed(1)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Карточка с двумя донатами: доли по каналам и по регионам. */
function BreakdownCard({ title, data }: { title: string; data: RegionBucket[] }) {
  const ch = useMemo(() => channelSlices(data), [data]);
  const reg = useMemo(() => regionSlices(data), [data]);
  return (
    <Card title={title} subtitle="доли, %">
      <div className="flex flex-col sm:flex-row gap-4">
        <DonutBreakdown title="По каналам" slices={ch} />
        <DonutBreakdown title="По регионам" slices={reg} />
      </div>
    </Card>
  );
}

function DeviceChart({ data }: { data: DevicePoint[] }) {
  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 60 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="short" tick={{ fontSize: 9 }} tickLine={false} axisLine={false} angle={-40} textAnchor="end" interval={0} />
        <YAxis yAxisId="left" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} tickFormatter={(v: number) => fmt(v)} width={40} />
        <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} tickFormatter={(v: number) => fmt(v)} width={48} />
        <Tooltip formatter={(v: number) => fmt(v)} />
        <Legend iconType="circle" wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
        <Bar yAxisId="right" dataKey="stock" name="CurrentStock" fill={STOCK_COLOR} fillOpacity={0.85} isAnimationActive={false} radius={[3, 3, 0, 0]} />
        <Bar yAxisId="left" dataKey="sales" name="NOVA SO qty" fill={SALES_COLOR} isAnimationActive={false} radius={[3, 3, 0, 0]} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

// ─── tables (desktop) + cards (mobile) ──────────────────────────────────

function DeviceTable({ rows }: { rows: DeviceRow[] }) {
  const { rows: sorted, sort } = useSort<DeviceRow, keyof DeviceRow & string>(rows, "sales", "desc");
  const totals = useMemo(() => {
    let sales = 0, stock = 0, avg = 0, wosSum = 0, wosN = 0, wow = 0, wowHas = false;
    rows.forEach((r) => {
      sales += r.sales; stock += r.stock; avg += r.avg_sales_4w;
      if (r.wos_4 != null) { wosSum += r.wos_4; wosN++; }
      if (r.sales_wow != null) { wow += r.sales_wow; wowHas = true; }
    });
    return { sales, stock, avg, wos: wosN ? wosSum / wosN : null, wow: wowHas ? wow : null };
  }, [rows]);

  // На мобилке можно переключаться между карточками (дефолт) и таблицей.
  const [mobileView, setMobileView] = useState<"cards" | "table">("cards");

  const tableEl = (
    <table className="min-w-full text-sm">
      <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
        <tr>
          <SortableTh field="short" sort={sort}>Device</SortableTh>
          <SortableTh field="color" sort={sort}>Color</SortableTh>
          <SortableTh field="sales" sort={sort} align="right">Sales</SortableTh>
          <SortableTh field="sales_wow" sort={sort} align="right">Δ WoW</SortableTh>
          <SortableTh field="stock" sort={sort} align="right">Stock</SortableTh>
          <SortableTh field="avg_sales_4w" sort={sort} align="right">AVG 4W</SortableTh>
          <SortableTh field="wos_4" sort={sort} align="right">WOS_4</SortableTh>
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--border)]">
        {sorted.map((r) => (
          <tr key={`${r.short}|${r.color}`} className="hover:bg-[var(--surface-2)]">
            <td className="px-5 py-2 font-medium text-[var(--text)]">{r.short}</td>
            <td className="px-5 py-2 text-[var(--text-muted)]">{r.color}</td>
            <td className="px-5 py-2 text-right tabular-nums text-[var(--text)]">{fmt(r.sales)}</td>
            <td className="px-5 py-2 text-right tabular-nums"><WowCell value={r.sales_wow} /></td>
            <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt(r.stock)}</td>
            <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt2(r.avg_sales_4w)}</td>
            <td className="px-5 py-2 text-right tabular-nums"><WosCell value={r.wos_4} /></td>
          </tr>
        ))}
      </tbody>
      <tfoot className="sticky bottom-0 bg-[var(--surface-2)] border-t border-[var(--border)]">
        <tr className="font-semibold">
          <td className="px-5 py-2.5 text-[var(--text-muted)]" colSpan={2}>Всего</td>
          <td className="px-5 py-2.5 text-right tabular-nums text-[var(--text)]">{fmt(totals.sales)}</td>
          <td className="px-5 py-2.5 text-right tabular-nums"><WowCell value={totals.wow} /></td>
          <td className="px-5 py-2.5 text-right tabular-nums text-[var(--text)]">{fmt(totals.stock)}</td>
          <td className="px-5 py-2.5 text-right tabular-nums text-[var(--text-muted)]">{fmt2(totals.avg)}</td>
          <td className="px-5 py-2.5 text-right tabular-nums"><WosCell value={totals.wos} /></td>
        </tr>
      </tfoot>
    </table>
  );

  return (
    <>
      {/* Desktop: всегда таблица */}
      <div className="hidden lg:block -mx-5 max-h-[480px] overflow-y-auto">
        {tableEl}
      </div>

      {/* Mobile: переключатель «Карточки / Таблица» */}
      <div className="lg:hidden">
        <MobileViewToggle value={mobileView} onChange={setMobileView} />
        {mobileView === "table" ? (
          <div className="-mx-4 max-h-[640px] overflow-auto">{tableEl}</div>
        ) : (
          <div className="space-y-2 max-h-[640px] overflow-y-auto -mx-1 px-1">
            <MobileSortBar sort={sort} options={[
              { value: "sales", label: "Sales" },
              { value: "stock", label: "Stock" },
              { value: "wos_4", label: "WOS_4" },
              { value: "short", label: "Device" },
            ]} />
            {sorted.map((r) => (
              <div key={`${r.short}|${r.color}`} className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="text-sm font-semibold text-[var(--text)]">{r.short}</div>
                    <div className="text-[11px] text-[var(--text-subtle)]">{r.color}</div>
                  </div>
                  <div className="text-sm tabular-nums">
                    <span className="text-[var(--text-subtle)] text-[10px] uppercase tracking-wider mr-1">WOS</span>
                    <WosCell value={r.wos_4} />
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-2 text-xs">
                  <KV label="Sales" value={fmt(r.sales)} />
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">Δ WoW</div>
                    <div className="text-sm font-semibold tabular-nums mt-0.5">
                      <WowCell value={r.sales_wow} />
                    </div>
                  </div>
                  <KV label="Stock" value={fmt(r.stock)} />
                  <KV label="AVG 4W" value={fmt2(r.avg_sales_4w)} />
                </div>
              </div>
            ))}
            <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 sticky bottom-0">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">Всего</div>
              <div className="grid grid-cols-4 gap-2 text-xs">
                <KV label="Sales" value={fmt(totals.sales)} />
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">Δ WoW</div>
                  <div className="text-sm font-semibold tabular-nums mt-0.5">
                    <WowCell value={totals.wow} />
                  </div>
                </div>
                <KV label="Stock" value={fmt(totals.stock)} />
                <KV label="WOS avg" value={totals.wos != null ? totals.wos.toFixed(2) : "—"} />
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function ShopsTable({ rows, onSelect }: { rows: ShopRow[]; onSelect?: (r: ShopRow) => void }) {
  const { rows: sorted, sort } = useSort<ShopRow, keyof ShopRow & string>(rows, "sales", "desc");
  return (
    <>
      {/* Desktop: table */}
      <div className="hidden lg:block -mx-5 max-h-[640px] overflow-y-auto">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
            <tr>
              <SortableTh field="shop_name" sort={sort}>Store</SortableTh>
              <SortableTh field="city" sort={sort}>City</SortableTh>
              <SortableTh field="region" sort={sort}>Region</SortableTh>
              <SortableTh field="channel" sort={sort}>Ch</SortableTh>
              <SortableTh field="sales" sort={sort} align="right">Sales</SortableTh>
              <SortableTh field="sales_wow" sort={sort} align="right">Δ WoW</SortableTh>
              <SortableTh field="stock" sort={sort} align="right">Stock</SortableTh>
              <SortableTh field="wos_4" sort={sort} align="right">WOS_4</SortableTh>
              <SortableTh field="avg_so_4w" sort={sort} align="right">AVG SO</SortableTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {sorted.map((r) => (
              <tr
                key={`${r.shop_name}|${r.channel}`}
                onClick={() => onSelect?.(r)}
                className={`hover:bg-[var(--surface-2)] ${onSelect ? "cursor-pointer" : ""}`}
              >
                <td className="px-5 py-2 max-w-[24rem] truncate font-medium text-[var(--text)]">{r.shop_name}</td>
                <td className="px-5 py-2 text-[var(--text-muted)]">{r.city ?? "—"}</td>
                <td className="px-5 py-2 text-[var(--text-muted)]">{r.region ?? "—"}</td>
                <td className="px-5 py-2"><ChannelBadge channel={r.channel} /></td>
                <td className="px-5 py-2 text-right tabular-nums text-[var(--text)]">{fmt(r.sales)}</td>
                <td className="px-5 py-2 text-right tabular-nums"><WowCell value={r.sales_wow} /></td>
                <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt(r.stock)}</td>
                <td className="px-5 py-2 text-right tabular-nums"><WosCell value={r.wos_4} /></td>
                <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt2(r.avg_so_4w)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile: cards */}
      <div className="lg:hidden space-y-2 max-h-[720px] overflow-y-auto -mx-1 px-1">
        <MobileSortBar sort={sort} options={[
          { value: "sales", label: "Sales" },
          { value: "stock", label: "Stock" },
          { value: "wos_4", label: "WOS" },
          { value: "shop_name", label: "Name" },
        ]} />
        {sorted.map((r) => (
          <div
            key={`${r.shop_name}|${r.channel}`}
            onClick={() => onSelect?.(r)}
            className={`rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3 ${onSelect ? "cursor-pointer active:bg-[var(--surface)]" : ""}`}
          >
            <div className="flex items-start justify-between gap-2 mb-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[var(--text)] truncate">{r.shop_name}</div>
                <div className="text-[11px] text-[var(--text-subtle)] truncate">
                  {[r.city, r.region].filter(Boolean).join(" · ") || "—"}
                </div>
              </div>
              <ChannelBadge channel={r.channel} />
            </div>
            <div className="grid grid-cols-4 gap-2 text-xs">
              <KV label="Sales" value={fmt(r.sales)} />
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">Δ WoW</div>
                <div className="text-sm font-semibold tabular-nums mt-0.5">
                  <WowCell value={r.sales_wow} />
                </div>
              </div>
              <KV label="Stock" value={fmt(r.stock)} />
              <KV label="WOS_4" value={r.wos_4 != null ? r.wos_4.toFixed(2) : "—"} accent={r.wos_4} />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function MobileViewToggle({
  value, onChange,
}: {
  value: "cards" | "table";
  onChange: (v: "cards" | "table") => void;
}) {
  const opts: { v: "cards" | "table"; label: string; icon: typeof Table }[] = [
    { v: "cards", label: "Карточки", icon: LayoutGrid },
    { v: "table", label: "Таблица", icon: Table },
  ];
  return (
    <div className="inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-0.5 mb-2">
      {opts.map((o) => {
        const active = value === o.v;
        const Icon = o.icon;
        return (
          <button
            key={o.v}
            onClick={() => onChange(o.v)}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
              active
                ? "bg-indigo-500 text-white"
                : "text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            <Icon size={13} />
            {o.label}
          </button>
        );
      })}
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

function KV({ label, value, accent }: { label: string; value: string; accent?: number | null }) {
  const color =
    accent == null
      ? "text-[var(--text)]"
      : accent < 2
        ? "text-rose-400"
        : accent < 4
          ? "text-amber-400"
          : accent < 12
            ? "text-emerald-400"
            : "text-[var(--text-muted)]";
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">{label}</div>
      <div className={`text-sm font-semibold tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

/**
 * Multi-week picker под существующий стиль PSI хедера. Триггер выглядит как
 * предыдущий single &lt;select&gt; (минималистичный, на фоне surface-2), но кликом
 * открывает мульти-чекбокс попап со списком всех доступных недель.
 *
 * Если ничего не выбрано — показывает defaultKey label + «(prev)» как намёк,
 * чтобы юзер понял что бэк сам подобрал неделю.
 */
function WeekMultiPicker({
  weeks,
  selectedKeys,
  defaultKey,
  onChange,
}: {
  weeks: WeekOpt[];
  selectedKeys: number[];
  defaultKey: number;
  onChange: (keys: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const labelByKey = useMemo(() => {
    const m = new Map<number, string>();
    for (const w of weeks) m.set(w.week_key, w.label);
    return m;
  }, [weeks]);

  const summary =
    selectedKeys.length === 0
      ? `${labelByKey.get(defaultKey) ?? ""} · авто`
      : selectedKeys.length === 1
        ? labelByKey.get(selectedKeys[0]) ?? "—"
        : `${selectedKeys.length} нед.`;

  const toggle = (k: number) => {
    onChange(
      selectedKeys.includes(k)
        ? selectedKeys.filter((x) => x !== k)
        : [...selectedKeys, k],
    );
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 rounded-lg border bg-[var(--surface-2)] px-2.5 lg:px-3 py-1.5 text-xs lg:text-sm transition ${
          open
            ? "border-indigo-500 text-[var(--text)]"
            : "border-[var(--border-strong)] text-[var(--text)] hover:border-[#464c58]"
        }`}
      >
        <span className="truncate max-w-[160px]">{summary}</span>
        <ChevronDown
          size={12}
          className={`shrink-0 text-[var(--text-subtle)] transition ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="absolute right-0 z-30 mt-1 w-56 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl shadow-black/60 overflow-hidden">
          <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)] text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
            <span>Недели</span>
            {selectedKeys.length > 0 && (
              <button
                onClick={() => onChange([])}
                className="text-[10px] normal-case text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                сброс (авто)
              </button>
            )}
          </div>
          <div className="max-h-72 overflow-y-auto py-1">
            {weeks.map((w) => {
              const active = selectedKeys.includes(w.week_key);
              const isDefault =
                selectedKeys.length === 0 && w.week_key === defaultKey;
              return (
                <button
                  key={w.week_key}
                  onClick={() => toggle(w.week_key)}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-xs lg:text-sm transition ${
                    active
                      ? "bg-indigo-500/15 text-indigo-200"
                      : "text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
                  }`}
                >
                  <span
                    className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                      active
                        ? "border-indigo-500 bg-indigo-500"
                        : "border-[var(--border-strong)]"
                    }`}
                  >
                    {active && <Check size={9} className="text-white" />}
                  </span>
                  <span className="tabular-nums">{w.label}</span>
                  {isDefault && (
                    <span className="ml-auto text-[9px] text-[var(--text-subtle)] uppercase tracking-wider">
                      auto
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
