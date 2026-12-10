"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Filter,
  Loader2,
  PackageCheck,
  RotateCcw,
  Store,
  Target,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { MultiSelect } from "@/components/MultiSelect";
import { SortableTh } from "@/components/SortableTh";
import { BottomSheet } from "@/components/BottomSheet";
import { useSort } from "@/lib/useSort";
import { CHANNEL_COLORS } from "@/lib/channels";

type WeekOpt = { week_key: number; label: string };

type DeviceRow = {
  short: string;
  total_shops: number;
  covered: number;
  coverage_pct: number | null;
};
type ChannelRow = {
  channel: string;
  total_shops: number;
  covered_any: number;
  coverage_pct: number | null;
};
type RegionRow = {
  region: string;
  total_shops: number;
  covered_any: number;
  coverage_pct: number | null;
};
type ShopRow = {
  shop_name: string;
  channel: string;
  city: string | null;
  region: string | null;
  store_grade: string | null;
  per_device: Record<string, number>;
  total_qty: number;
  covered_devices: number;
  covered: boolean;
  promoter_count: number;
  has_promoter: boolean;
};

type CoverageData = {
  filters: {
    selected_channels: string[];
    selected_regions: string[];
    allowed_channels: string[];
    allowed_regions: string[];
    selected_devices: string[];
    threshold: number;
    has_promoter: boolean | null;
    week_key: number | null;
    week_label: string | null;
    available_weeks: WeekOpt[];
  };
  kpis: { total_shops: number; covered_any: number; coverage_pct: number | null };
  by_device: DeviceRow[];
  by_channel: ChannelRow[];
  by_region: RegionRow[];
  shops: ShopRow[];
};

type FiltersMeta = {
  channels: string[];
  regions: string[];
  cities: string[];
  shop_types: string[];
  store_grades: string[];
  devices: string[];
  weeks: WeekOpt[];
  default_devices: string[];
  default_threshold: number;
};

const fmt = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("ru-RU").format(n);

function pctColor(p: number | null): string {
  if (p == null) return "text-[var(--text-subtle)]";
  if (p >= 70) return "text-emerald-400";
  if (p >= 40) return "text-amber-400";
  return "text-rose-400";
}
function barColor(p: number | null): string {
  if (p == null) return "bg-[var(--surface-3)]";
  if (p >= 70) return "bg-emerald-500/70";
  if (p >= 40) return "bg-amber-500/70";
  return "bg-rose-500/70";
}

type FilterState = {
  selChannels: string[] | null;
  selRegions: string[] | null;
  selCities: string[];
  selTypes: string[];
  selGrades: string[];
  selDevices: string[];
  selWeek: number | null;
  threshold: number;
  hasPromoter: boolean | null;
};

function buildQuery(s: FilterState): string {
  const qs = new URLSearchParams();
  if (s.selChannels && s.selChannels.length) qs.set("channels", s.selChannels.join(","));
  if (s.selRegions && s.selRegions.length) qs.set("regions", s.selRegions.join(","));
  if (s.selCities.length) qs.set("cities", s.selCities.join(","));
  if (s.selTypes.length) qs.set("shop_types", s.selTypes.join(","));
  if (s.selGrades.length) qs.set("store_grades", s.selGrades.join(","));
  if (s.selDevices.length) qs.set("devices", s.selDevices.join(","));
  if (s.selWeek != null) qs.set("week", String(s.selWeek));
  qs.set("threshold", String(s.threshold));
  if (s.hasPromoter != null) qs.set("has_promoter", String(s.hasPromoter));
  return qs.toString();
}

function countActive(s: FilterState, allowed: { channels: string[]; regions: string[] }): number {
  let n = 0;
  if (s.selChannels !== null && s.selChannels.length !== allowed.channels.length) n++;
  if (s.selRegions !== null && s.selRegions.length !== allowed.regions.length) n++;
  if (s.selCities.length) n++;
  if (s.selTypes.length) n++;
  if (s.selGrades.length) n++;
  if (s.hasPromoter != null) n++;
  return n;
}

export default function CoveragePage() {
  const { user } = useAuth();
  const [meta, setMeta] = useState<FiltersMeta | null>(null);
  const [data, setData] = useState<CoverageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [selChannels, setSelChannels] = useState<string[] | null>(null);
  const [selRegions, setSelRegions] = useState<string[] | null>(null);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selTypes, setSelTypes] = useState<string[]>([]);
  const [selGrades, setSelGrades] = useState<string[]>([]);
  const [selDevices, setSelDevices] = useState<string[]>([]);
  const [selWeek, setSelWeek] = useState<number | null>(null);
  const [threshold, setThreshold] = useState<number>(3);
  const [hasPromoter, setHasPromoter] = useState<boolean | null>(null);

  // Один раз, как только пришла мета — выставляем дефолтные модели (N600 *).
  const devicesInit = useRef(false);
  useEffect(() => {
    if (meta && !devicesInit.current && meta.default_devices.length) {
      setSelDevices(meta.default_devices);
      devicesInit.current = true;
    }
  }, [meta]);

  const state: FilterState = {
    selChannels, selRegions, selCities, selTypes, selGrades,
    selDevices, selWeek, threshold, hasPromoter,
  };

  const resetAll = useCallback(() => {
    setSelChannels(null);
    setSelRegions(null);
    setSelCities([]);
    setSelTypes([]);
    setSelGrades([]);
    setSelDevices(meta?.default_devices ?? []);
    setSelWeek(null);
    setThreshold(meta?.default_threshold ?? 3);
    setHasPromoter(null);
  }, [meta]);

  // filters (channels/regions gate cascading subset)
  useEffect(() => {
    let cancel = false;
    const qs = new URLSearchParams();
    if (selChannels && selChannels.length) qs.set("channels", selChannels.join(","));
    if (selRegions && selRegions.length) qs.set("regions", selRegions.join(","));
    const q = qs.toString();
    api<FiltersMeta>(`/api/coverage/filters${q ? "?" + q : ""}`)
      .then((m) => !cancel && setMeta(m))
      .catch((e) => !cancel && setError(String(e)));
    return () => { cancel = true; };
  }, [selChannels, selRegions]);

  // data
  useEffect(() => {
    let cancel = false;
    setLoading(true);
    const q = buildQuery(state);
    api<CoverageData>(`/api/coverage/data${q ? "?" + q : ""}`)
      .then((d) => {
        if (cancel) return;
        setData(d);
        setError(null);
      })
      .catch((e) => !cancel && setError(String(e)))
      .finally(() => !cancel && setLoading(false));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selTypes, selGrades, selDevices, selWeek, threshold, hasPromoter]);

  if (!user) return null;

  const allowedChannels = data?.filters.allowed_channels ?? user.channels;
  const allowedRegions = data?.filters.allowed_regions ?? user.regions;
  const weeks = data?.filters.available_weeks ?? meta?.weeks ?? [];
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
        setSelChannels, setSelRegions, setSelCities, setSelTypes,
        setSelGrades, setSelDevices, setThreshold, setHasPromoter,
      }}
    />
  );

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Dashboard</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">Coverage</h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Доля магазинов, у которых сток модели &gt; {threshold} шт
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
            <WeekSelect
              weeks={weeks}
              value={selWeek}
              defaultKey={data?.filters.week_key ?? weeks[0].week_key}
              onChange={setSelWeek}
            />
          )}
        </div>
      </header>

      {/* Desktop inline filters */}
      <section className="hidden lg:block rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        {filtersContent}
      </section>

      {/* Mobile filters */}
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
            <KpiCard
              icon={Target}
              tone="indigo"
              title="Coverage"
              value={data.kpis.coverage_pct == null ? "—" : `${data.kpis.coverage_pct}%`}
              valueClass={pctColor(data.kpis.coverage_pct)}
              subtitle="покрыт ≥1 моделью"
            />
            <KpiCard icon={PackageCheck} tone="emerald" title="Covered" value={fmt(data.kpis.covered_any)} subtitle={`сток > ${data.filters.threshold} шт`} />
            <KpiCard icon={Store} tone="rose" title="Total shops" value={fmt(data.kpis.total_shops)} subtitle="со стоком на неделе" />
            <KpiCard
              icon={Filter}
              tone="amber"
              title="Модели"
              value={String(data.filters.selected_devices.length)}
              subtitle={data.filters.selected_devices.join(", ") || "—"}
            />
          </div>

          <Card title="Coverage по моделям" subtitle={`порог > ${data.filters.threshold} шт · ${data.filters.week_label ?? ""}`}>
            <DeviceTable rows={data.by_device} />
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card title="По каналам" subtitle="покрыт ≥1 моделью">
              <BreakdownBars
                rows={data.by_channel.map((r) => ({
                  label: r.channel,
                  total: r.total_shops,
                  covered: r.covered_any,
                  pct: r.coverage_pct,
                  color: CHANNEL_COLORS[r.channel],
                }))}
              />
            </Card>
            <Card title="По регионам" subtitle="покрыт ≥1 моделью">
              <BreakdownBars
                rows={data.by_region.map((r) => ({
                  label: r.region,
                  total: r.total_shops,
                  covered: r.covered_any,
                  pct: r.coverage_pct,
                }))}
              />
            </Card>
          </div>

          <Card title="Магазины" subtitle={`${data.shops.length} · не покрытые сверху`}>
            <ShopsTable rows={data.shops} devices={data.filters.selected_devices} threshold={data.filters.threshold} />
          </Card>
        </>
      )}
    </div>
  );
}

// ─── filters block ───────────────────────────────────────────────────────

type Setters = {
  setSelChannels: (v: string[] | null) => void;
  setSelRegions: (v: string[] | null) => void;
  setSelCities: (v: string[]) => void;
  setSelTypes: (v: string[]) => void;
  setSelGrades: (v: string[]) => void;
  setSelDevices: (v: string[]) => void;
  setThreshold: (v: number) => void;
  setHasPromoter: (v: boolean | null) => void;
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
  const { selChannels, selRegions, selCities, selTypes, selGrades, selDevices, threshold, hasPromoter } = state;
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
      {meta && (
        <>
          <div className="border-t border-[var(--border)]" />
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
            <MultiSelect label="Модели" options={meta.devices} selected={selDevices} onChange={setters.setSelDevices} />
            <MultiSelect label="City" options={meta.cities} selected={selCities} onChange={setters.setSelCities} />
            <MultiSelect label="Type" options={meta.shop_types} selected={selTypes} onChange={setters.setSelTypes} />
            <MultiSelect label="Store grade" options={meta.store_grades} selected={selGrades} onChange={setters.setSelGrades} />
            <PromoterSelect value={hasPromoter} onChange={setters.setHasPromoter} />
            <ThresholdInput value={threshold} onChange={setters.setThreshold} />
          </div>
        </>
      )}
    </div>
  );
}

function PromoterSelect({
  value, onChange,
}: {
  value: boolean | null; onChange: (v: boolean | null) => void;
}) {
  const str = value == null ? "" : value ? "yes" : "no";
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
        Промоутер
      </div>
      <select
        value={str}
        onChange={(e) => {
          const v = e.target.value;
          onChange(v === "" ? null : v === "yes");
        }}
        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)] focus:border-indigo-500 focus:outline-none"
      >
        <option value="">Все</option>
        <option value="yes">Есть</option>
        <option value="no">Нет</option>
      </select>
    </div>
  );
}

function ThresholdInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
        Порог (сток &gt;)
      </div>
      <input
        type="number"
        min={0}
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          onChange(Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);
        }}
        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)] focus:border-indigo-500 focus:outline-none tabular-nums"
      />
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
  icon: Icon, tone, title, value, subtitle, valueClass,
}: {
  icon: typeof Target; tone: keyof typeof TONE_BG; title: string; value: string; subtitle?: string; valueClass?: string;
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
      <div className={`mt-2 lg:mt-3 text-xl lg:text-3xl font-semibold tabular-nums tracking-tight ${valueClass ?? "text-[var(--text)]"}`}>{value}</div>
      {subtitle && <div className="text-[10px] lg:text-xs text-[var(--text-subtle)] mt-1 truncate">{subtitle}</div>}
    </div>
  );
}

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      <div className="flex items-baseline justify-between mb-3 lg:mb-4 gap-3">
        <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
        {subtitle && <div className="text-xs text-[var(--text-subtle)] truncate">{subtitle}</div>}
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

// ─── breakdown bars ──────────────────────────────────────────────────────

function BreakdownBars({
  rows,
}: {
  rows: { label: string; total: number; covered: number; pct: number | null; color?: string }[];
}) {
  if (rows.length === 0) {
    return <div className="text-sm text-[var(--text-subtle)] py-6 text-center">Нет данных</div>;
  }
  return (
    <div className="space-y-2.5">
      {rows.map((r) => (
        <div key={r.label} className="text-xs">
          <div className="flex items-baseline justify-between gap-2 mb-1">
            <span className="font-medium text-[var(--text)] truncate">{r.label}</span>
            <span className="tabular-nums shrink-0">
              <span className="text-[var(--text-subtle)] mr-1.5">
                {fmt(r.covered)}/{fmt(r.total)}
              </span>
              <span className={`font-bold ${pctColor(r.pct)}`}>
                {r.pct == null ? "—" : `${r.pct}%`}
              </span>
            </span>
          </div>
          <div className="h-1.5 bg-[var(--surface-2)] rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${r.color ? "" : barColor(r.pct)}`}
              style={{ width: `${r.pct ?? 0}%`, backgroundColor: r.color }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── device table ──────────────────────────────────────────────────────

function DeviceTable({ rows }: { rows: DeviceRow[] }) {
  const { rows: sorted, sort } = useSort<DeviceRow, keyof DeviceRow & string>(rows, "coverage_pct", "desc");
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
          <tr>
            <SortableTh field="short" sort={sort}>Модель</SortableTh>
            <SortableTh field="total_shops" sort={sort} align="right">Total Shops</SortableTh>
            <SortableTh field="covered" sort={sort} align="right">Covered</SortableTh>
            <SortableTh field="coverage_pct" sort={sort} align="right">Coverage</SortableTh>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {sorted.map((r) => (
            <tr key={r.short} className="hover:bg-[var(--surface-2)]">
              <td className="px-5 py-2.5 font-medium text-[var(--text)]">{r.short}</td>
              <td className="px-5 py-2.5 text-right tabular-nums text-[var(--text-muted)]">{fmt(r.total_shops)}</td>
              <td className="px-5 py-2.5 text-right tabular-nums text-[var(--text)]">{fmt(r.covered)}</td>
              <td className={`px-5 py-2.5 text-right tabular-nums font-semibold ${pctColor(r.coverage_pct)}`}>
                {r.coverage_pct == null ? "—" : `${r.coverage_pct}%`}
              </td>
            </tr>
          ))}
          {sorted.length === 0 && (
            <tr><td colSpan={4} className="px-5 py-6 text-center text-[var(--text-subtle)]">Нет моделей</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ─── shops table ──────────────────────────────────────────────────────

function ShopsTable({
  rows, devices, threshold,
}: {
  rows: ShopRow[]; devices: string[]; threshold: number;
}) {
  const [onlyUncovered, setOnlyUncovered] = useState(false);
  const filtered = useMemo(
    () => (onlyUncovered ? rows.filter((r) => !r.covered) : rows),
    [rows, onlyUncovered],
  );
  const { rows: sorted, sort } = useSort<ShopRow, keyof ShopRow & string>(filtered, "total_qty", "asc");

  return (
    <>
      <div className="flex items-center gap-2 mb-3">
        <button
          onClick={() => setOnlyUncovered((v) => !v)}
          className={`rounded-full px-2.5 py-1 text-xs font-medium border transition ${
            onlyUncovered
              ? "border-rose-500 bg-rose-500/15 text-rose-200"
              : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:border-[#464c58]"
          }`}
        >
          Только не покрытые
        </button>
      </div>

      <div className="-mx-5 max-h-[640px] overflow-auto">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
            <tr>
              <SortableTh field="shop_name" sort={sort}>Store</SortableTh>
              <SortableTh field="channel" sort={sort}>Ch</SortableTh>
              <SortableTh field="city" sort={sort}>City</SortableTh>
              <SortableTh field="store_grade" sort={sort}>Grade</SortableTh>
              <SortableTh field="promoter_count" sort={sort} align="right">Промо</SortableTh>
              {devices.map((d) => (
                <th key={d} className="px-3 py-2 text-right font-medium normal-case tracking-normal text-[var(--text-subtle)] whitespace-nowrap">{d}</th>
              ))}
              <SortableTh field="total_qty" sort={sort} align="right">Σ</SortableTh>
              <SortableTh field="covered" sort={sort} align="right">Статус</SortableTh>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {sorted.map((r) => (
              <tr key={`${r.shop_name}|${r.channel}`} className="hover:bg-[var(--surface-2)]">
                <td className="px-5 py-2 max-w-[22rem] truncate font-medium text-[var(--text)]">{r.shop_name}</td>
                <td className="px-3 py-2"><ChannelBadge channel={r.channel} /></td>
                <td className="px-3 py-2 text-[var(--text-muted)]">{r.city ?? "—"}</td>
                <td className="px-3 py-2 text-[var(--text-muted)]">{r.store_grade ?? "—"}</td>
                <td className="px-3 py-2 text-right">
                  {r.has_promoter ? (
                    <span className="inline-flex items-center gap-1 text-emerald-300 tabular-nums">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      {r.promoter_count}
                    </span>
                  ) : (
                    <span className="text-[var(--text-subtle)]">—</span>
                  )}
                </td>
                {devices.map((d) => {
                  const q = r.per_device[d] ?? 0;
                  const ok = q > threshold;
                  return (
                    <td key={d} className={`px-3 py-2 text-right tabular-nums ${ok ? "text-emerald-400 font-semibold" : q > 0 ? "text-[var(--text-muted)]" : "text-[var(--text-subtle)]"}`}>
                      {q}
                    </td>
                  );
                })}
                <td className="px-3 py-2 text-right tabular-nums text-[var(--text)]">{r.total_qty}</td>
                <td className="px-3 py-2 text-right">
                  {r.covered ? (
                    <span className="inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold bg-emerald-500/15 text-emerald-300">Covered</span>
                  ) : (
                    <span className="inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold bg-rose-500/15 text-rose-300">—</span>
                  )}
                </td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr><td colSpan={7 + devices.length} className="px-5 py-6 text-center text-[var(--text-subtle)]">Нет магазинов</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ─── week select ──────────────────────────────────────────────────────

function WeekSelect({
  weeks, value, defaultKey, onChange,
}: {
  weeks: WeekOpt[]; value: number | null; defaultKey: number; onChange: (v: number | null) => void;
}) {
  return (
    <select
      value={value ?? defaultKey}
      onChange={(e) => onChange(Number(e.target.value))}
      className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs lg:text-sm text-[var(--text)] focus:border-indigo-500 focus:outline-none tabular-nums"
    >
      {weeks.map((w) => (
        <option key={w.week_key} value={w.week_key}>{w.label}</option>
      ))}
    </select>
  );
}
