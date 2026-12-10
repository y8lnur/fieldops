"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  ChevronDown,
  Filter,
  Package,
  Loader2,
  RotateCcw,
  Search,
  Store,
  TrendingUp,
  X,
  type LucideIcon,
} from "lucide-react";
import { api } from "@/lib/api";
import { MultiSelect } from "@/components/MultiSelect";
import { SortableTh } from "@/components/SortableTh";
import { DownloadButton } from "@/components/DownloadButton";
import { useSort } from "@/lib/useSort";
import { downloadXlsx } from "@/lib/exportXlsx";

type Snapshot = { ts: string; day: string; period_from: string; period_to: string; rows: number };
// Строка одного дня из /all-rows: измерения для фильтров + факты.
// Единая витрина страницы строится из этих строк по выбранным дням.
type AllRow = {
  day: string;
  loctyp: string;
  loccod: string;
  shop_name: string;
  channel: string | null;
  has_promoter: boolean;
  promoter_status: string | null;
  shop_type: string | null;
  store_grade: string | null;
  region: string | null;
  city: string;
  sku: string;
  name: string;
  device_short: string | null;
  device_color: string | null;
  series: string | null;
  price_band: string | null;
  product: string | null;
  sales: number;
  stock: number;
};
// /all-rows отдаёт компактно: магазины и модели справочниками, строка — 5 чисел
// [день, магазин, модель, продажи, сток] (раньше 198 МБ JSON, страница висла).
type AllRowsCompact = {
  days: string[];
  locs: [string, string, string, string | null, string, string | null, string | null, boolean, string | null][];
  skus: [string, string, string | null, string | null, string | null, string | null, string | null][];
  rows: number[];
};
function expandAllRows(d: AllRowsCompact): AllRow[] {
  const locs = d.locs.map(([loccod, loctyp, shop_name, region, city, shop_type, store_grade, has_promoter, promoter_status]) =>
    ({ loccod, loctyp, shop_name, region, city, shop_type, store_grade, has_promoter, promoter_status, channel: "MM" }));
  const skus = d.skus.map(([sku, name, device_short, device_color, series, price_band, product]) =>
    ({ sku, name, device_short, device_color, series, price_band, product }));
  const out: AllRow[] = new Array(d.rows.length / 5);
  for (let i = 0, j = 0; i < d.rows.length; i += 5, j++) {
    out[j] = { day: d.days[d.rows[i]], ...locs[d.rows[i + 1]], ...skus[d.rows[i + 2]], sales: d.rows[i + 3], stock: d.rows[i + 4] };
  }
  return out;
}

// Тип, по которому идёт фильтрация (matches / uniqEx работают над AllRow).
type FilterRow = AllRow;

type StoreAgg = { loccod: string; shop_name: string; city: string; region: string; models: number; sales: number; perDay: number; stock: number; dos: number | null };
type DeviceAgg = { device: string; color: string; sales: number; perDay: number; stock: number; dos: number | null };
type DrillItem = { device: string; color: string; sales: number; perDay: number; stock: number; dos: number | null };

const fmt = (n: number) => n.toLocaleString("ru-RU");
const fmt2 = (n: number | null) => (n == null ? "—" : n.toLocaleString("ru-RU", { maximumFractionDigits: 1 }));
// Дни запаса = остаток ÷ средние продажи в день за окно.
// Для одного дня это остаток ÷ продажи (как раньше), для нескольких —
// корректный «на сколько дней хватит при текущем темпе».
const dosCalc = (stock: number, sales: number, days: number): number | null =>
  sales > 0 ? stock / (sales / Math.max(days, 1)) : null;
// эвристическая подсветка запаса (в днях): мало — риск out-of-stock (красный),
// много — затоварка (амбер), иначе нейтрально.
const dosTone = (dos: number | null): string => {
  if (dos == null) return "text-[var(--text-subtle)]";
  if (dos < 7) return "text-rose-400";
  if (dos > 45) return "text-amber-400";
  return "text-[var(--text-muted)]";
};

const LOCTYPS = [
  { key: "ST", label: "Магазины" },
  { key: "DC", label: "Склады" },
  { key: "ALL", label: "Все" },
];
const TONE: Record<string, string> = {
  indigo: "bg-indigo-500/15 text-indigo-300",
  rose: "bg-rose-500/15 text-rose-300",
  emerald: "bg-emerald-500/15 text-emerald-300",
  amber: "bg-amber-500/15 text-amber-300",
};
const REGION_COLORS = ["#6366f1", "#10b981", "#f59e0b", "#ef4444", "#06b6d4", "#a855f7", "#94a3b8"];
const SALES_COLOR = "#6366f1";
const STOCK_COLOR = "#f59e0b";

// Точка тренда: дни в окне анализа — залитые и крупнее, остальные — контурные.
function renderTrendDot(color: string, daySet: Set<string>) {
  return (props: { cx?: number; cy?: number; payload?: { day: string } }) => {
    const { cx, cy, payload } = props;
    if (cx == null || cy == null || !payload) return <g key={Math.random()} />;
    const on = daySet.has(payload.day);
    return (
      <circle
        key={`${color}-${payload.day}`}
        cx={cx}
        cy={cy}
        r={on ? 5 : 3}
        fill={on ? color : "var(--surface)"}
        stroke={color}
        strokeWidth={on ? 0 : 1.5}
      />
    );
  };
}

// ISO-номер недели
function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil((((t.getTime() - yStart.getTime()) / 86400000) + 1) / 7);
}
// Ключи периода из даты YYYY-MM-DD
function timeKeys(day: string) {
  const d = new Date(day + "T00:00:00Z");
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const q = Math.floor((m - 1) / 3) + 1;
  const w = isoWeek(d);
  return {
    year: String(y),
    quarter: `${y}-Q${q}`,
    month: `${y}-${String(m).padStart(2, "0")}`,
    week: `${y}-W${String(w).padStart(2, "0")}`,
  };
}
const STATUS_LABELS: Record<string, string> = {
  active: "Активен",
  unknown: "Неизвестно",
  vacancy: "Вакансия",
  vacation: "Отпуск",
  sick_leave: "Больничный",
};

function KpiCard({ icon: Icon, tone, title, value, subtitle }: { icon: LucideIcon; tone: keyof typeof TONE; title: string; value: string; subtitle?: string }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-5">
      <div className="flex items-start justify-between">
        <div className="text-[10px] lg:text-xs uppercase tracking-wider text-[var(--text-subtle)]">{title}</div>
        <div className={`w-7 h-7 lg:w-8 lg:h-8 rounded-lg flex items-center justify-center ${TONE[tone]}`}>
          <Icon size={15} />
        </div>
      </div>
      <div className="mt-2 lg:mt-3 text-xl lg:text-3xl font-semibold tabular-nums tracking-tight text-[var(--text)]">{value}</div>
      {subtitle && <div className="text-[10px] lg:text-xs text-[var(--text-subtle)] mt-1">{subtitle}</div>}
    </div>
  );
}

function Card({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[var(--border)]">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text)]">{title}</h3>
          {subtitle && <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">{subtitle}</div>}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

export default function MechtaPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [snaps, setSnaps] = useState<Snapshot[]>([]);
  // Выбранные дни. Пусто = «все доступные дни» (после загрузки инициализируем
  // последним днём, чтобы по умолчанию не суммировать всю историю).
  const [selDays, setSelDays] = useState<string[]>([]);
  const [allDaysRows, setAllDaysRows] = useState<AllRow[]>([]);
  const [selYears, setSelYears] = useState<string[]>([]);
  const [selQuarters, setSelQuarters] = useState<string[]>([]);
  const [selMonths, setSelMonths] = useState<string[]>([]);
  const [selWeeks, setSelWeeks] = useState<string[]>([]);

  const [loctyp, setLoctyp] = useState("ST");
  const [selRegions, setSelRegions] = useState<string[]>([]);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selModels, setSelModels] = useState<string[]>([]);
  const [selShops, setSelShops] = useState<string[]>([]);
  const [selTypes, setSelTypes] = useState<string[]>([]);
  const [selGrades, setSelGrades] = useState<string[]>([]);
  const [selDevices, setSelDevices] = useState<string[]>([]);
  const [selSeries, setSelSeries] = useState<string[]>([]);
  const [selPrices, setSelPrices] = useState<string[]>([]);
  const [selChannels, setSelChannels] = useState<string[]>([]);
  const [selProducts, setSelProducts] = useState<string[]>([]);
  const [selPromoter, setSelPromoter] = useState<string[]>([]);
  const [selStatuses, setSelStatuses] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [deviceSearch, setDeviceSearch] = useState("");
  const [shopSearch, setShopSearch] = useState("");
  const [drillShop, setDrillShop] = useState<string | null>(null);

  // список доступных дней (снимков)
  useEffect(() => {
    let cancel = false;
    api<{ snapshots: Snapshot[] }>("/api/mechta/snapshots")
      .then((d) => {
        if (cancel) return;
        setSnaps(d.snapshots);
        // по умолчанию — последний доступный день
        setSelDays((cur) => (cur.length ? cur : d.snapshots[0] ? [d.snapshots[0].day] : []));
      })
      .catch(() => {});
    return () => { cancel = true; };
  }, []);

  // строки всех дней — единый источник данных страницы (фильтр по дням + measures)
  useEffect(() => {
    let cancel = false;
    setLoading(true);
    api<AllRowsCompact>("/api/mechta/all-rows")
      .then((d) => !cancel && (setAllDaysRows(expandAllRows(d)), setError(null)))
      .catch((e) => !cancel && setError(String(e)))
      .finally(() => !cancel && setLoading(false));
    return () => { cancel = true; };
  }, []);

  // Фильтр по периоду (год/квартал/месяц/неделя) — сужает дни и тренд
  const timeMatch = useCallback((day: string): boolean => {
    const tk = timeKeys(day);
    if (selYears.length && !selYears.includes(tk.year)) return false;
    if (selQuarters.length && !selQuarters.includes(tk.quarter)) return false;
    if (selMonths.length && !selMonths.includes(tk.month)) return false;
    if (selWeeks.length && !selWeeks.includes(tk.week)) return false;
    return true;
  }, [selYears, selQuarters, selMonths, selWeeks]);

  const timeOpts = useMemo(() => {
    const y = new Set<string>(), q = new Set<string>(), m = new Set<string>(), w = new Set<string>();
    for (const s of snaps) {
      const tk = timeKeys(s.day);
      y.add(tk.year); q.add(tk.quarter); m.add(tk.month); w.add(tk.week);
    }
    return {
      years: [...y].sort(), quarters: [...q].sort(), months: [...m].sort(), weeks: [...w].sort(),
    };
  }, [snaps]);

  const filteredSnaps = useMemo(() => snaps.filter((s) => timeMatch(s.day)), [snaps, timeMatch]);
  const dayOpts = useMemo(() => filteredSnaps.map((s) => s.day), [filteredSnaps]);
  const dayLabels = useMemo(() => {
    const wd = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
    return Object.fromEntries(
      filteredSnaps.map((s) => {
        const d = new Date(s.day + "T00:00:00Z");
        return [s.day, `${s.day} · ${wd[d.getUTCDay()]}`];
      }),
    );
  }, [filteredSnaps]);

  // если выбранные дни выпали из фильтра периода — оставляем только валидные
  useEffect(() => {
    if (!snaps.length) return;
    const valid = new Set(filteredSnaps.map((s) => s.day));
    setSelDays((cur) => {
      const kept = cur.filter((d) => valid.has(d));
      if (kept.length === cur.length) return cur;
      return kept.length ? kept : filteredSnaps[0] ? [filteredSnaps[0].day] : [];
    });
  }, [filteredSnaps, snaps]);

  // Пусто = все доступные дни. Множество дней окна анализа.
  const effectiveDays = useMemo(
    () => (selDays.length ? selDays : dayOpts),
    [selDays, dayOpts],
  );
  const daySet = useMemo(() => new Set(effectiveDays), [effectiveDays]);
  const nDays = effectiveDays.length || 1;

  // Пресеты: последние N дней (по свежести) / весь период.
  const setLastNDays = useCallback((n: number | "all") => {
    if (n === "all") { setSelDays([]); return; }
    setSelDays(dayOpts.slice(0, n)); // dayOpts уже по убыванию свежести
  }, [dayOpts]);
  const toggleDay = useCallback((day: string) => {
    setSelDays((cur) => {
      const base = cur.length ? cur : dayOpts;
      return base.includes(day) ? base.filter((d) => d !== day) : [...base, day];
    });
  }, [dayOpts]);

  // Строки окна: агрегируем по (магазин × sku) за выбранные дни.
  // Продажи — сумма за окно (поток); остаток — из самого свежего дня в окне,
  // где позиция встречалась (уровень, суммировать нельзя).
  const allRows = useMemo(() => {
    if (!daySet.size) return [] as AllRow[];
    const byKey = new Map<string, AllRow & { _last: string }>();
    for (const r of allDaysRows) {
      if (!daySet.has(r.day)) continue;
      const key = `${r.loccod} ${r.sku}`;
      let g = byKey.get(key);
      if (!g) { g = { ...r, sales: 0, stock: 0, _last: "" }; byKey.set(key, g); }
      g.sales += r.sales;
      if (r.day >= g._last) { g.stock = r.stock; g._last = r.day; }
    }
    return [...byKey.values()];
  }, [allDaysRows, daySet]);

  const hasData = allDaysRows.length > 0;
  // Мета окна: диапазон дат + свежесть данных
  const windowMeta = useMemo(() => {
    const inWin = snaps.filter((s) => daySet.has(s.day));
    if (!inWin.length) return null;
    const froms = inWin.map((s) => s.period_from).sort();
    const tos = inWin.map((s) => s.period_to).sort();
    const ts = inWin.map((s) => s.ts).sort();
    return { from: froms[0], to: tos[tos.length - 1], fetched: ts[ts.length - 1] };
  }, [snaps, daySet]);

  // Единый предикат фильтрации. exclude — имя фильтра, который НЕ применяем
  // (нужно для каскада: опции фильтра считаются без учёта его самого, чтобы
  // все фильтры сужали опции друг друга).
  const matches = useCallback((r: FilterRow, exclude: string | null): boolean => {
    if (exclude !== "loctyp" && loctyp !== "ALL" && r.loctyp !== loctyp) return false;
    if (exclude !== "region" && selRegions.length && !(r.region && selRegions.includes(r.region))) return false;
    if (exclude !== "city" && selCities.length && !selCities.includes(r.city)) return false;
    if (exclude !== "shop" && selShops.length && !selShops.includes(r.loccod)) return false;
    if (exclude !== "type" && selTypes.length && !(r.shop_type && selTypes.includes(r.shop_type))) return false;
    if (exclude !== "grade" && selGrades.length && !(r.store_grade && selGrades.includes(r.store_grade))) return false;
    if (exclude !== "channel" && selChannels.length && !(r.channel && selChannels.includes(r.channel))) return false;
    if (exclude !== "promoter" && selPromoter.length === 1 && r.has_promoter !== (selPromoter[0] === "С промиком")) return false;
    if (exclude !== "status" && selStatuses.length && !(r.promoter_status && selStatuses.includes(r.promoter_status))) return false;
    if (exclude !== "device" && selDevices.length && !(r.device_short && selDevices.includes(r.device_short))) return false;
    if (exclude !== "product" && selProducts.length && !(r.product && selProducts.includes(r.product))) return false;
    if (exclude !== "series" && selSeries.length && !(r.series && selSeries.includes(r.series))) return false;
    if (exclude !== "price" && selPrices.length && !(r.price_band && selPrices.includes(r.price_band))) return false;
    if (exclude !== "model" && selModels.length && !selModels.includes(r.name)) return false;
    return true;
  }, [loctyp, selRegions, selCities, selShops, selTypes, selGrades, selChannels, selPromoter, selStatuses, selDevices, selProducts, selSeries, selPrices, selModels]);

  const uniqEx = useCallback((exclude: string, key: keyof AllRow) =>
    [...new Set(allRows.filter((r) => matches(r, exclude)).map((r) => r[key]).filter(Boolean) as string[])].sort(),
    [allRows, matches]);

  const regionOpts = useMemo(() => uniqEx("region", "region"), [uniqEx]);
  const cityOpts = useMemo(() => uniqEx("city", "city"), [uniqEx]);
  const typeOpts = useMemo(() => uniqEx("type", "shop_type"), [uniqEx]);
  const gradeOpts = useMemo(() => uniqEx("grade", "store_grade"), [uniqEx]);
  const channelOpts = useMemo(() => uniqEx("channel", "channel"), [uniqEx]);
  const statusOpts = useMemo(() => uniqEx("status", "promoter_status"), [uniqEx]);
  const deviceOpts = useMemo(() => uniqEx("device", "device_short"), [uniqEx]);
  const productOpts = useMemo(() => uniqEx("product", "product"), [uniqEx]);
  const seriesOpts = useMemo(() => uniqEx("series", "series"), [uniqEx]);
  const priceOpts = useMemo(() => uniqEx("price", "price_band"), [uniqEx]);
  const modelOpts = useMemo(() => uniqEx("model", "name"), [uniqEx]);
  const { shopOpts, shopLabels } = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of allRows) {
      if (!matches(r, "shop")) continue;
      if (!map.has(r.loccod)) {
        const label = r.shop_name ? `${r.shop_name}${r.city ? ` · ${r.city}` : ""}` : `${r.loccod} (нет в справочнике)`;
        map.set(r.loccod, label);
      }
    }
    const opts = [...map.keys()].sort((a, b) => (map.get(a) ?? "").localeCompare(map.get(b) ?? "", "ru"));
    return { shopOpts: opts, shopLabels: Object.fromEntries(map) };
  }, [allRows, matches]);

  const rows = useMemo(() => allRows.filter((r) => matches(r, null)), [allRows, matches]);

  // Тренд по дням: те же фильтры (matches) + период (timeMatch), агрегация по дню
  const filteredTrend = useMemo(() => {
    const byDay = new Map<string, { day: string; sales: number; stock: number }>();
    for (const r of allDaysRows) {
      if (!timeMatch(r.day) || !matches(r, null)) continue;
      const g = byDay.get(r.day) ?? { day: r.day, sales: 0, stock: 0 };
      g.sales += r.sales; g.stock += r.stock;
      byDay.set(r.day, g);
    }
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  }, [allDaysRows, matches, timeMatch]);

  const { totals, byStore, byDevice, byRegion } = useMemo(() => {
    const st = new Map<string, StoreAgg>();
    const dv = new Map<string, DeviceAgg>();
    const rg = new Map<string, { region: string; sales: number; stock: number }>();
    let sales = 0, stock = 0;
    for (const r of rows) {
      sales += r.sales; stock += r.stock;
      const s = st.get(r.loccod) ?? { loccod: r.loccod, shop_name: r.shop_name, city: r.city, region: r.region ?? "—", models: 0, sales: 0, perDay: 0, stock: 0, dos: null };
      s.models += 1; s.sales += r.sales; s.stock += r.stock;
      st.set(r.loccod, s);
      // девайс через device_map: short+color; для accessory/unmatched — имя Мечты
      const device = r.device_short ?? r.name;
      const color = r.device_color ?? "—";
      const dk = `${device}|${color}`;
      const d = dv.get(dk) ?? { device, color, sales: 0, perDay: 0, stock: 0, dos: null };
      d.sales += r.sales; d.stock += r.stock;
      dv.set(dk, d);
      const rk = r.region ?? "—";
      const g = rg.get(rk) ?? { region: rk, sales: 0, stock: 0 };
      g.sales += r.sales; g.stock += r.stock;
      rg.set(rk, g);
    }
    const byStore = [...st.values()].map((s) => ({ ...s, perDay: s.sales / nDays, dos: dosCalc(s.stock, s.sales, nDays) }));
    const byDevice = [...dv.values()].map((d) => ({ ...d, perDay: d.sales / nDays, dos: dosCalc(d.stock, d.sales, nDays) }));
    const byRegion = [...rg.values()].sort((a, b) => b.sales - a.sales);
    return {
      totals: { stores: st.size, models: dv.size, sales, stock, perDay: sales / nDays, dos: dosCalc(stock, sales, nDays) },
      byStore, byDevice, byRegion,
    };
  }, [rows, nDays]);

  const storeSort = useSort<StoreAgg, keyof StoreAgg & string>(byStore, "sales");
  const deviceSort = useSort<DeviceAgg, keyof DeviceAgg & string>(byDevice, "sales");

  const topStores = useMemo(
    () => [...byStore].sort((a, b) => b.sales - a.sales).slice(0, 12).map((s) => ({ name: s.shop_name || s.loccod, sales: s.sales })),
    [byStore],
  );
  const regionShare = useMemo(() => {
    const tot = byRegion.reduce((s, r) => s + r.sales, 0) || 1;
    return byRegion.map((r, i) => ({ ...r, pct: (r.sales / tot) * 100, color: REGION_COLORS[i % REGION_COLORS.length] }));
  }, [byRegion]);

  // Чипы активных фильтров
  const chips = useMemo(() => {
    const out: { label: string; onRemove: () => void }[] = [];
    const add = (vals: string[], set: (v: string[]) => void, prefix: string, lbl?: Record<string, string>) =>
      vals.forEach((v) => out.push({ label: `${prefix}: ${lbl?.[v] ?? v}`, onRemove: () => set(vals.filter((x) => x !== v)) }));
    if (loctyp !== "ST") out.push({ label: `Точки: ${LOCTYPS.find((l) => l.key === loctyp)?.label ?? loctyp}`, onRemove: () => setLoctyp("ST") });
    add(selYears, setSelYears, "Год");
    add(selQuarters, setSelQuarters, "Квартал");
    add(selMonths, setSelMonths, "Месяц");
    add(selWeeks, setSelWeeks, "Неделя");
    add(selChannels, setSelChannels, "Канал");
    add(selRegions, setSelRegions, "Регион");
    add(selCities, setSelCities, "Город");
    add(selShops, setSelShops, "Магазин", shopLabels);
    add(selGrades, setSelGrades, "Грейд");
    add(selTypes, setSelTypes, "Тип");
    add(selPromoter, setSelPromoter, "Промоутер");
    add(selStatuses, setSelStatuses, "Статус", STATUS_LABELS);
    add(selDevices, setSelDevices, "Девайс");
    add(selProducts, setSelProducts, "Продукт");
    add(selSeries, setSelSeries, "Серия");
    add(selPrices, setSelPrices, "Сегмент");
    add(selModels, setSelModels, "Модель");
    return out;
  }, [loctyp, selYears, selQuarters, selMonths, selWeeks, selChannels, selRegions, selCities, selShops, shopLabels, selGrades, selTypes, selPromoter, selStatuses, selDevices, selProducts, selSeries, selPrices, selModels]);

  // Поиск по таблицам
  const deviceRows = useMemo(() => {
    const q = deviceSearch.trim().toLowerCase();
    return q ? deviceSort.rows.filter((r) => `${r.device} ${r.color}`.toLowerCase().includes(q)) : deviceSort.rows;
  }, [deviceSort.rows, deviceSearch]);
  const shopRows = useMemo(() => {
    const q = shopSearch.trim().toLowerCase();
    return q ? storeSort.rows.filter((r) => `${r.shop_name} ${r.city} ${r.region}`.toLowerCase().includes(q)) : storeSort.rows;
  }, [storeSort.rows, shopSearch]);
  // Выгрузка «магазин × девайс»: rows — это уже одна строка на пару
  // магазин+SKU за выбранное окно, с теми же фильтрами, что и на экране.
  const shopDeviceRows = useMemo(
    () => [...rows].sort((a, b) =>
      (a.shop_name || a.loccod).localeCompare(b.shop_name || b.loccod, "ru") || b.sales - a.sales),
    [rows],
  );

  const deviceTotals = useMemo(() => deviceRows.reduce((a, r) => ({ sales: a.sales + r.sales, stock: a.stock + r.stock }), { sales: 0, stock: 0 }), [deviceRows]);
  const shopTotals = useMemo(() => shopRows.reduce((a, r) => ({ sales: a.sales + r.sales, stock: a.stock + r.stock }), { sales: 0, stock: 0 }), [shopRows]);

  // Drill-down по магазину (модели этой точки) — с учётом активных фильтров
  const drill = useMemo(() => {
    if (!drillShop) return null;
    const rs = rows.filter((r) => r.loccod === drillShop);
    if (!rs.length) return null;
    const items = rs.map((r) => ({
      device: r.device_short ?? r.name,
      color: r.device_color ?? "—",
      sales: r.sales,
      perDay: r.sales / nDays,
      stock: r.stock,
      dos: dosCalc(r.stock, r.sales, nDays),
    })).sort((a, b) => b.sales - a.sales);
    return {
      loccod: drillShop,
      shop_name: rs[0].shop_name || drillShop,
      city: rs[0].city,
      region: rs[0].region,
      items,
      sales: items.reduce((s, x) => s + x.sales, 0),
      stock: items.reduce((s, x) => s + x.stock, 0),
    };
  }, [drillShop, rows, nDays]);
  const drillSort = useSort<DrillItem, keyof DrillItem & string>(drill?.items ?? [], "sales");

  const activeFilters = selYears.length + selQuarters.length + selMonths.length + selWeeks.length + selRegions.length + selCities.length + selModels.length + selShops.length + selTypes.length + selGrades.length + selDevices.length + selSeries.length + selPrices.length + selChannels.length + selProducts.length + selPromoter.length + selStatuses.length + (loctyp !== "ST" ? 1 : 0);
  const resetAll = () => { setLoctyp("ST"); setSelYears([]); setSelQuarters([]); setSelMonths([]); setSelWeeks([]); setSelRegions([]); setSelCities([]); setSelModels([]); setSelShops([]); setSelTypes([]); setSelGrades([]); setSelDevices([]); setSelSeries([]); setSelPrices([]); setSelChannels([]); setSelProducts([]); setSelPromoter([]); setSelStatuses([]); };

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Партнёр</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">Мечта · Sell-out & Stock</h1>
          {hasData && windowMeta && (
            <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
              {windowMeta.from === windowMeta.to
                ? `За ${windowMeta.from}`
                : `За ${windowMeta.from} — ${windowMeta.to}`}
              {" · "}{nDays}&nbsp;{nDays === 1 ? "день" : nDays < 5 ? "дня" : "дней"}
              {windowMeta.fetched && ` · обновлено ${new Date(windowMeta.fetched).toLocaleString("ru-RU")}`}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {loading && <Loader2 size={14} className="animate-spin text-[var(--text-subtle)]" />}
          {activeFilters > 0 && (
            <button onClick={resetAll} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs lg:text-sm text-[var(--text-muted)] hover:border-rose-500/50 hover:text-rose-300 transition">
              <RotateCcw size={13} /> Сбросить
            </button>
          )}
        </div>
      </header>

      {/* Панель управления фильтрами: тумблер + чипы */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setFiltersOpen((o) => !o)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
        >
          <Filter size={14} /> Фильтры
          {activeFilters > 0 && (
            <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] rounded-full bg-indigo-500 text-[10px] font-bold text-white px-1">{activeFilters}</span>
          )}
          <ChevronDown size={14} className={`transition ${filtersOpen ? "rotate-180" : ""}`} />
        </button>
        {chips.map((c, i) => (
          <button
            key={i}
            onClick={c.onRemove}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--surface-2)] pl-2.5 pr-1.5 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text)] hover:border-rose-500/40"
          >
            <span className="max-w-[220px] truncate">{c.label}</span>
            <X size={12} />
          </button>
        ))}
      </div>

      {/* Filters — три группы: время / магазины / девайсы (подпись над группой) */}
      {filtersOpen && (
      <div className="space-y-3">
        {/* Время */}
        <div>
          <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1.5">Время</div>
          <div className="flex flex-wrap items-end gap-2">
            {dayOpts.length > 0 && (
              <MultiSelect
                label="Дни"
                options={dayOpts}
                selected={selDays}
                onChange={setSelDays}
                optionLabels={dayLabels}
                placeholder="Все дни"
                className="min-w-[150px]"
                dropdownClassName="w-[240px]"
              />
            )}
            {dayOpts.length > 1 && (
              <div className="flex gap-1 self-end">
                {([["1д", 1], ["3д", 3], ["7д", 7]] as const)
                  .filter(([, n]) => n <= dayOpts.length)
                  .map(([lbl, n]) => {
                    const active = selDays.length === n && selDays.every((d) => dayOpts.slice(0, n).includes(d));
                    return (
                      <button
                        key={lbl}
                        onClick={() => setLastNDays(n)}
                        className={`rounded-lg px-2.5 py-1.5 text-xs border ${active ? "bg-indigo-500 text-white border-indigo-500" : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"}`}
                      >
                        {lbl}
                      </button>
                    );
                  })}
                <button
                  onClick={() => setLastNDays("all")}
                  className={`rounded-lg px-2.5 py-1.5 text-xs border ${selDays.length === 0 ? "bg-indigo-500 text-white border-indigo-500" : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"}`}
                >
                  Все
                </button>
              </div>
            )}
            <MultiSelect label="Год" options={timeOpts.years} selected={selYears} onChange={setSelYears} className="min-w-[100px]" hideSearch />
            <MultiSelect label="Квартал" options={timeOpts.quarters} selected={selQuarters} onChange={setSelQuarters} className="min-w-[120px]" hideSearch />
            <MultiSelect label="Месяц" options={timeOpts.months} selected={selMonths} onChange={setSelMonths} className="min-w-[130px]" />
            <MultiSelect label="Неделя" options={timeOpts.weeks} selected={selWeeks} onChange={setSelWeeks} className="min-w-[130px]" />
          </div>
        </div>

        {/* Магазины */}
        <div>
          <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1.5">Магазины</div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex gap-1 self-end">
              {LOCTYPS.map((l) => (
                <button key={l.key} onClick={() => setLoctyp(l.key)} className={`rounded-lg px-3 py-1.5 text-sm border ${loctyp === l.key ? "bg-indigo-500 text-white border-indigo-500" : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"}`}>
                  {l.label}
                </button>
              ))}
            </div>
            <MultiSelect label="Канал" options={channelOpts} selected={selChannels} onChange={setSelChannels} className="min-w-[110px]" />
            <MultiSelect label="Регион" options={regionOpts} selected={selRegions} onChange={setSelRegions} className="min-w-[150px]" />
            <MultiSelect label="Город" options={cityOpts} selected={selCities} onChange={setSelCities} className="min-w-[160px]" />
            <MultiSelect label="Магазин" options={shopOpts} selected={selShops} onChange={setSelShops} optionLabels={shopLabels} className="min-w-[230px]" dropdownClassName="w-[560px] max-w-[85vw]" />
            <MultiSelect label="Грейд" options={gradeOpts} selected={selGrades} onChange={setSelGrades} className="min-w-[110px]" />
            <MultiSelect label="Тип точки" options={typeOpts} selected={selTypes} onChange={setSelTypes} className="min-w-[120px]" />
            <MultiSelect label="Промоутер" options={["С промиком", "Без промика"]} selected={selPromoter} onChange={setSelPromoter} className="min-w-[140px]" hideSearch />
            <MultiSelect label="Статус" options={statusOpts} selected={selStatuses} onChange={setSelStatuses} optionLabels={STATUS_LABELS} className="min-w-[140px]" hideSearch />
          </div>
        </div>

        {/* Девайсы */}
        <div>
          <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1.5">Девайсы</div>
          <div className="flex flex-wrap items-end gap-2">
            <MultiSelect label="Девайс" options={deviceOpts} selected={selDevices} onChange={setSelDevices} className="min-w-[170px]" />
            <MultiSelect label="Продукт" options={productOpts} selected={selProducts} onChange={setSelProducts} className="min-w-[130px]" />
            <MultiSelect label="Серия" options={seriesOpts} selected={selSeries} onChange={setSelSeries} className="min-w-[140px]" />
            <MultiSelect label="Сегмент" options={priceOpts} selected={selPrices} onChange={setSelPrices} className="min-w-[140px]" />
            <MultiSelect label="Модель (Мечта)" options={modelOpts} selected={selModels} onChange={setSelModels} className="min-w-[240px]" dropdownClassName="w-[520px] max-w-[85vw]" />
          </div>
        </div>
      </div>
      )}

      {error && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">{error}</div>}
      {loading && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-10 flex flex-col items-center gap-3 text-center">
          <Loader2 size={36} className="animate-spin text-sky-400" />
          <div className="text-base font-semibold text-[var(--text)]">Загружаем данные Мечты…</div>
          <div className="text-sm text-[var(--text-subtle)]">
            Все дни{snaps.length ? ` (${snaps.length})` : ""} по всем магазинам и моделям — обычно 5–10 секунд
          </div>
          <div className="mt-1 h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-[var(--surface-2)]">
            <div className="h-full w-1/3 rounded-full bg-sky-500 animate-pulse" />
          </div>
        </div>
      )}
      {!loading && !hasData && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-8 text-center text-sm text-[var(--text-subtle)]">
          Данных пока нет — воркер ещё не забрал первый снимок.
        </div>
      )}

      {hasData && (
        <>
          {/* KPI */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 lg:gap-4">
            <KpiCard icon={TrendingUp} tone="indigo" title="Продажи" value={fmt(totals.sales)} subtitle={nDays > 1 ? `${nDays} дн · Ø ${fmt2(totals.perDay)}/день` : "за день"} />
            <KpiCard icon={Package} tone="rose" title="Остаток" value={fmt(totals.stock)} subtitle="на последний день окна" />
            <KpiCard icon={Store} tone="emerald" title="Активных точек" value={fmt(totals.stores)} />
            <KpiCard icon={Activity} tone="amber" title="Дни запаса" value={fmt2(totals.dos)} subtitle="остаток ÷ продажи в день" />
          </div>

          {/* Trend: продажи и остаток по дням */}
          <Card title="Продажи и остаток по дням" subtitle="клик по точке — добавить/убрать день из окна">
            <div className="p-4 h-[300px]">
              {filteredTrend.length === 0 ? (
                <div className="h-full flex items-center justify-center text-sm text-[var(--text-subtle)]">Нет данных за выбранный период</div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={filteredTrend}
                    margin={{ left: 4, right: 8, top: 8 }}
                    onClick={(e) => { const d = e?.activeLabel; if (typeof d === "string") toggleDay(d); }}
                    style={{ cursor: "pointer" }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                    <XAxis dataKey="day" tick={{ fontSize: 11, fill: "var(--text-subtle)" }} />
                    <YAxis yAxisId="l" tick={{ fontSize: 11, fill: "var(--text-subtle)" }} width={44} tickFormatter={(v: number) => fmt(v)} />
                    <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 11, fill: "var(--text-subtle)" }} width={52} tickFormatter={(v: number) => fmt(v)} />
                    <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }} formatter={(v: number, n) => [fmt(v), n === "sales" ? "Продажи" : "Остаток"]} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 12, paddingTop: 6 }} formatter={(n) => (n === "sales" ? "Продажи" : "Остаток")} />
                    <Line yAxisId="l" type="monotone" dataKey="sales" stroke={SALES_COLOR} strokeWidth={2} dot={renderTrendDot(SALES_COLOR, daySet)} activeDot={{ r: 6 }} />
                    <Line yAxisId="r" type="monotone" dataKey="stock" stroke={STOCK_COLOR} strokeWidth={2} dot={renderTrendDot(STOCK_COLOR, daySet)} activeDot={{ r: 6 }} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </Card>

          {/* Region charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card title="Продажи по регионам">
              <div className="p-4 h-[300px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={byRegion} margin={{ left: 4, right: 12 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                    <XAxis dataKey="region" tick={{ fontSize: 11, fill: "var(--text-subtle)" }} />
                    <YAxis tick={{ fontSize: 11, fill: "var(--text-subtle)" }} width={40} />
                    <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }} formatter={(v: number) => [fmt(v), "Продажи"]} />
                    <Bar dataKey="sales" radius={[4, 4, 0, 0]}>
                      {byRegion.map((_, i) => <Cell key={i} fill={REGION_COLORS[i % REGION_COLORS.length]} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card title="Структура продаж" subtitle="доли по регионам, %">
              <div className="p-4 h-[300px] flex items-center gap-4">
                <ResponsiveContainer width="55%" height="100%">
                  <PieChart>
                    <Pie data={regionShare} dataKey="sales" nameKey="region" innerRadius="55%" outerRadius="85%" paddingAngle={2}>
                      {regionShare.map((s, i) => <Cell key={i} fill={s.color} />)}
                    </Pie>
                    <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }} formatter={(v: number) => fmt(v)} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="flex-1 space-y-1.5">
                  {regionShare.map((s) => (
                    <div key={s.region} className="flex items-center gap-2 text-sm">
                      <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: s.color }} />
                      <span className="text-[var(--text-muted)] flex-1 truncate">{s.region}</span>
                      <span className="tabular-nums text-[var(--text-subtle)]">{s.pct.toFixed(0)}%</span>
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          </div>

          {/* Top stores */}
          <Card title="Топ-12 магазинов по продажам">
            <div className="p-4 h-[320px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topStores} layout="vertical" margin={{ left: 8, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: "var(--text-subtle)" }} />
                  <YAxis type="category" dataKey="name" width={180} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }} formatter={(v: number) => [fmt(v), "Продажи"]} />
                  <Bar dataKey="sales" radius={[0, 4, 4, 0]} fill="#6366f1" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>

          {/* Devices · table (через device_map) */}
          <Card
            title="Devices · table"
            subtitle={`${byDevice.length} (Short, Color)`}
            action={<div className="flex items-center gap-2">
              <div className="relative">
                <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
                <input value={deviceSearch} onChange={(e) => setDeviceSearch(e.target.value)} placeholder="Поиск девайса…" className="w-40 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] pl-7 pr-2 py-1 text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] focus:border-indigo-500 focus:outline-none" />
              </div>
              <DownloadButton onClick={() => downloadXlsx("mechta_devices", "Devices", [
                { header: "Device", value: (r: DeviceAgg) => r.device },
                { header: "Color", value: (r: DeviceAgg) => r.color },
                { header: "Sales", value: (r: DeviceAgg) => r.sales },
                { header: "Avg/day", value: (r: DeviceAgg) => Number(r.perDay.toFixed(1)) },
                { header: "Stock", value: (r: DeviceAgg) => r.stock },
                { header: "DaysOfStock", value: (r: DeviceAgg) => r.dos },
              ], deviceRows)} />
            </div>}
          >
            <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                  <tr>
                    <SortableTh field="device" sort={deviceSort.sort}>Device</SortableTh>
                    <SortableTh field="color" sort={deviceSort.sort}>Color</SortableTh>
                    <SortableTh field="sales" sort={deviceSort.sort} align="right">Sales</SortableTh>
                    <SortableTh field="perDay" sort={deviceSort.sort} align="right">Ø/день</SortableTh>
                    <SortableTh field="stock" sort={deviceSort.sort} align="right">Stock</SortableTh>
                    <SortableTh field="dos" sort={deviceSort.sort} align="right">Дни запаса</SortableTh>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {deviceRows.map((r) => (
                    <tr key={`${r.device}|${r.color}`} className="hover:bg-[var(--surface-2)]">
                      <td className="px-5 py-2 font-medium text-[var(--text)]">{r.device}</td>
                      <td className="px-5 py-2 text-[var(--text-muted)]">{r.color}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-[var(--text)]">{fmt(r.sales)}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-[var(--text-subtle)]">{fmt2(r.perDay)}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt(r.stock)}</td>
                      <td className={`px-5 py-2 text-right tabular-nums ${dosTone(r.dos)}`}>{fmt2(r.dos)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="sticky bottom-0 bg-[var(--surface-2)] border-t border-[var(--border-strong)]">
                  <tr className="text-[var(--text)] font-semibold">
                    <td className="px-5 py-2" colSpan={2}>Итого · {deviceRows.length}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{fmt(deviceTotals.sales)}</td>
                    <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt2(deviceTotals.sales / nDays)}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{fmt(deviceTotals.stock)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </Card>

          {/* All shops (через shop_map) */}
          <Card
            title="All shops"
            subtitle={`${byStore.length} rows`}
            action={<div className="flex items-center gap-2">
              <div className="relative">
                <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
                <input value={shopSearch} onChange={(e) => setShopSearch(e.target.value)} placeholder="Поиск магазина…" className="w-40 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] pl-7 pr-2 py-1 text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] focus:border-indigo-500 focus:outline-none" />
              </div>
              <DownloadButton
                label="Магазин × девайс"
                title={`Выгрузить детализацию: строка = магазин × девайс (${shopDeviceRows.length} строк)`}
                onClick={() => downloadXlsx("mechta_shop_device", "Shop x Device", [
                  { header: "Store", value: (r: AllRow) => r.shop_name || r.loccod },
                  { header: "LOCCOD", value: (r: AllRow) => r.loccod },
                  { header: "City", value: (r: AllRow) => r.city },
                  { header: "Region", value: (r: AllRow) => r.region ?? "—" },
                  { header: "Ch", value: () => "MM" },
                  { header: "Device", value: (r: AllRow) => r.device_short ?? r.name },
                  { header: "Color", value: (r: AllRow) => r.device_color ?? "—" },
                  { header: "Model (Mechta)", value: (r: AllRow) => r.name },
                  { header: "SKU", value: (r: AllRow) => r.sku },
                  { header: "Sales", value: (r: AllRow) => r.sales },
                  { header: "Avg/day", value: (r: AllRow) => Number((r.sales / nDays).toFixed(1)) },
                  { header: "Stock", value: (r: AllRow) => r.stock },
                  { header: "DaysOfStock", value: (r: AllRow) => dosCalc(r.stock, r.sales, nDays) },
                ], shopDeviceRows)}
              />
              <DownloadButton onClick={() => downloadXlsx("mechta_shops", "All shops", [
                { header: "Store", value: (r: StoreAgg) => r.shop_name },
                { header: "City", value: (r: StoreAgg) => r.city },
                { header: "Region", value: (r: StoreAgg) => r.region },
                { header: "Ch", value: () => "MM" },
                { header: "Sales", value: (r: StoreAgg) => r.sales },
                { header: "Avg/day", value: (r: StoreAgg) => Number(r.perDay.toFixed(1)) },
                { header: "Stock", value: (r: StoreAgg) => r.stock },
                { header: "DaysOfStock", value: (r: StoreAgg) => r.dos },
              ], shopRows)} />
            </div>}
          >
            <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                  <tr>
                    <SortableTh field="shop_name" sort={storeSort.sort}>Store</SortableTh>
                    <SortableTh field="city" sort={storeSort.sort}>City</SortableTh>
                    <SortableTh field="region" sort={storeSort.sort}>Region</SortableTh>
                    <th className="px-5 py-3 text-left font-medium">Ch</th>
                    <SortableTh field="sales" sort={storeSort.sort} align="right">Sales</SortableTh>
                    <SortableTh field="perDay" sort={storeSort.sort} align="right">Ø/день</SortableTh>
                    <SortableTh field="stock" sort={storeSort.sort} align="right">Stock</SortableTh>
                    <SortableTh field="dos" sort={storeSort.sort} align="right">Дни запаса</SortableTh>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {shopRows.map((r) => (
                    <tr key={r.loccod} onClick={() => setDrillShop(r.loccod)} className="hover:bg-[var(--surface-2)] cursor-pointer">
                      <td className="px-5 py-2 font-medium text-[var(--text)]">{r.shop_name || <span className="text-[var(--text-subtle)]">{r.loccod} — нет в справочнике</span>}</td>
                      <td className="px-5 py-2 text-[var(--text-muted)]">{r.city}</td>
                      <td className="px-5 py-2 text-[var(--text-muted)]">{r.region}</td>
                      <td className="px-5 py-2 text-[var(--text-subtle)]">MM</td>
                      <td className="px-5 py-2 text-right tabular-nums font-semibold text-[var(--text)]">{fmt(r.sales)}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-[var(--text-subtle)]">{fmt2(r.perDay)}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt(r.stock)}</td>
                      <td className={`px-5 py-2 text-right tabular-nums ${dosTone(r.dos)}`}>{fmt2(r.dos)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="sticky bottom-0 bg-[var(--surface-2)] border-t border-[var(--border-strong)]">
                  <tr className="text-[var(--text)] font-semibold">
                    <td className="px-5 py-2" colSpan={4}>Итого · {shopRows.length}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{fmt(shopTotals.sales)}</td>
                    <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt2(shopTotals.sales / nDays)}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{fmt(shopTotals.stock)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </Card>

          <p className="text-xs text-[var(--text-subtle)]">
            Данные посуточные. Продажи в окне суммируются, остаток берётся из самого свежего выбранного дня; «Дни запаса» = остаток ÷ средние продажи в день.
          </p>
        </>
      )}

      {/* Drill-down по магазину */}
      {drill && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 overflow-y-auto" onClick={() => setDrillShop(null)}>
          <div className="mt-16 w-full max-w-2xl rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[var(--border)]">
              <div>
                <h3 className="text-base font-semibold text-[var(--text)]">{drill.shop_name}</h3>
                <p className="text-xs text-[var(--text-subtle)] mt-0.5">
                  {[drill.city, drill.region].filter(Boolean).join(" · ")} · код {drill.loccod}
                  {" · "}продажи {fmt(drill.sales)} · остаток {fmt(drill.stock)}
                </p>
              </div>
              <button onClick={() => setDrillShop(null)} className="p-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-2)]"><X size={18} /></button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto">
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                  <tr>
                    <SortableTh field="device" sort={drillSort.sort}>Девайс</SortableTh>
                    <SortableTh field="color" sort={drillSort.sort}>Color</SortableTh>
                    <SortableTh field="sales" sort={drillSort.sort} align="right">Sales</SortableTh>
                    <SortableTh field="perDay" sort={drillSort.sort} align="right">Ø/день</SortableTh>
                    <SortableTh field="stock" sort={drillSort.sort} align="right">Stock</SortableTh>
                    <SortableTh field="dos" sort={drillSort.sort} align="right">Дни запаса</SortableTh>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {drillSort.rows.map((it, i) => (
                    <tr key={i} className="hover:bg-[var(--surface-2)]">
                      <td className="px-5 py-2 text-[var(--text)]">{it.device}</td>
                      <td className="px-5 py-2 text-[var(--text-muted)]">{it.color}</td>
                      <td className="px-5 py-2 text-right tabular-nums font-semibold text-[var(--text)]">{fmt(it.sales)}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-[var(--text-subtle)]">{fmt2(it.perDay)}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">{fmt(it.stock)}</td>
                      <td className={`px-5 py-2 text-right tabular-nums ${dosTone(it.dos)}`}>{fmt2(it.dos)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
