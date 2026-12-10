"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  Calendar,
  Filter,
  Loader2,
  Map as MapIcon,
  RotateCcw,
  TrendingUp,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { MultiSelect } from "@/components/MultiSelect";
import { BottomSheet } from "@/components/BottomSheet";
import { usePeriodWeeks } from "@/lib/usePeriodWeeks";
import { CHANNEL_COLORS } from "@/lib/channels";
import type { MapPoint } from "@/components/CityMap";

// Leaflet требует window — dynamic import без SSR
const CityMap = dynamic(
  () => import("@/components/CityMap").then((m) => m.CityMap),
  { ssr: false, loading: () => <MapPlaceholder /> },
);

type WeekOpt = { week_key: number; label: string };
type MonthOpt = { value: number; label: string };

type IhsCityRow = {
  city: string;
  nova_so: number;
  store_so: number;
  ihs_pct: number | null;
};
type ProdCityRow = {
  city: string;
  sales: number;
  promoter_weeks: number;
  shops: number;
  productivity: number | null;
};

type IhsPage = {
  filters: {
    selected_channels: string[];
    selected_regions: string[];
    ihs_channels?: string[];
    allowed_channels: string[];
    allowed_regions: string[];
    available_weeks: WeekOpt[];
    effective_week_labels?: string[];
  };
  cities: IhsCityRow[];
};

type ProdPage = {
  filters: {
    selected_channels: string[];
    selected_regions: string[];
    prom_channels?: string[];
    allowed_channels: string[];
    allowed_regions: string[];
    available_weeks: WeekOpt[];
    effective_week_labels?: string[];
  };
  cities: ProdCityRow[];
};

type FiltersMeta = {
  channels: string[];
  regions: string[];
  cities: string[];
  shops: string[];
  shop_types: string[];
  available_weeks: WeekOpt[];
  years: number[];
  months: MonthOpt[];
};

// ─── formatting / colors ────────────────────────────────────────────────

const fmtPct = (n: number | null | undefined) =>
  n == null ? "—" : `${n.toFixed(1)} %`;
const fmt1 = (n: number | null | undefined) =>
  n == null
    ? "—"
    : new Intl.NumberFormat("ru-RU", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(n);
const fmt = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("ru-RU").format(n);

function ihsColorHsl(pct: number | null): string {
  if (pct == null) return "#52525b";
  const clamped = Math.max(0, Math.min(60, pct));
  const hue = (clamped / 60) * 120;
  return `hsl(${hue.toFixed(0)} 75% 55%)`;
}
function prodColorHsl(p: number | null): string {
  if (p == null) return "#52525b";
  const clamped = Math.max(0, Math.min(40, p));
  const hue = (clamped / 40) * 120;
  return `hsl(${hue.toFixed(0)} 75% 55%)`;
}

// ─── filter state ───────────────────────────────────────────────────────

type FilterState = {
  selChannels: string[] | null;
  selRegions: string[] | null;
  selCities: string[];
  selTypes: string[];
  selWeeks: number[];
  selYear: number | null;
  selMonth: number | null;
};

function buildQuery(s: FilterState): string {
  const qs = new URLSearchParams();
  if (s.selChannels && s.selChannels.length) qs.set("channels", s.selChannels.join(","));
  if (s.selRegions && s.selRegions.length) qs.set("regions", s.selRegions.join(","));
  if (s.selCities.length) qs.set("cities", s.selCities.join(","));
  if (s.selTypes.length) qs.set("shop_types", s.selTypes.join(","));
  if (s.selWeeks.length) qs.set("weeks", s.selWeeks.join(","));
  if (s.selYear != null) qs.set("year", String(s.selYear));
  if (s.selMonth != null) qs.set("month", String(s.selMonth));
  return qs.toString();
}

export default function MapPageRoute() {
  const { user } = useAuth();
  const [meta, setMeta] = useState<FiltersMeta | null>(null);
  const [ihs, setIhs] = useState<IhsPage | null>(null);
  const [prod, setProd] = useState<ProdPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [selChannels, setSelChannels] = useState<string[] | null>(null);
  const [selRegions, setSelRegions] = useState<string[] | null>(null);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selTypes, setSelTypes] = useState<string[]>(["Retail"]);
  const [selWeeks, setSelWeeks] = useState<number[]>([]);
  // Дефолтный год = текущий календарный (сейчас 2026). На следующий
  // январь сам переключится без правки кода.
  const [selYear, setSelYear] = useState<number | null>(
    new Date().getFullYear(),
  );
  const [selMonth, setSelMonth] = useState<number | null>(null);

  const state: FilterState = {
    selChannels, selRegions, selCities, selTypes, selWeeks, selYear, selMonth,
  };

  // Выбор месяца → авто-простановка всех недель месяца (квартала здесь нет).
  const { handleMonthChange, resetPeriodPending } = usePeriodWeeks({
    availableWeeks: meta?.available_weeks,
    setSelWeeks,
    setSelMonth,
  });

  const resetAll = useCallback(() => {
    setSelChannels(null);
    setSelRegions(null);
    setSelCities([]);
    setSelTypes(["Retail"]);
    setSelWeeks([]);
    setSelYear(new Date().getFullYear());
    setSelMonth(null);
    resetPeriodPending();
  }, [resetPeriodPending]);

  useEffect(() => {
    let cancel = false;
    const q = buildQuery({ ...state, selWeeks: [] });
    // Метаданные от IHS (одинаковый набор городов/типов)
    api<FiltersMeta>(`/api/ihs/filters${q ? "?" + q : ""}`)
      .then((m) => !cancel && setMeta(m))
      .catch((e) => !cancel && setError(String(e)));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selTypes, selYear, selMonth]);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    const q = buildQuery(state);
    Promise.all([
      api<IhsPage>(`/api/ihs/page${q ? "?" + q : ""}`),
      api<ProdPage>(`/api/productivity/page${q ? "?" + q : ""}`),
    ])
      .then(([i, p]) => {
        if (cancel) return;
        setIhs(i);
        setProd(p);
        setError(null);
      })
      .catch((e) => !cancel && setError(String(e)))
      .finally(() => !cancel && setLoading(false));
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selChannels, selRegions, selCities, selTypes, selWeeks, selYear, selMonth]);

  // ── build map points ──────────────────────────────────────────────────
  const ihsPoints = useMemo<MapPoint[]>(() => {
    if (!ihs) return [];
    return ihs.cities.map((c) => ({
      city: c.city,
      value: c.ihs_pct,
      label: fmtPct(c.ihs_pct),
      weight: Math.abs(c.nova_so) || 0,
      details: [
        `Nova SO: ${fmt(c.nova_so)}`,
        `Store SO: ${fmt1(c.store_so)}`,
      ],
    }));
  }, [ihs]);

  const prodPoints = useMemo<MapPoint[]>(() => {
    if (!prod) return [];
    return prod.cities.map((c) => ({
      city: c.city,
      value: c.productivity,
      label: `${fmt1(c.productivity)} шт/пром-нед`,
      weight: c.sales || 0,
      details: [
        `Sales: ${fmt1(c.sales)}`,
        `Promoter-weeks: ${fmt(c.promoter_weeks)}`,
        `Shops: ${c.shops}`,
      ],
    }));
  }, [prod]);

  if (!user) return null;

  const allowedChannels =
    ihs?.filters.ihs_channels ?? ihs?.filters.allowed_channels ?? [];
  const allowedRegions = ihs?.filters.allowed_regions ?? user.regions;
  const weeks = ihs?.filters.available_weeks ?? [];

  const activeCount =
    selCities.length + selWeeks.length +
    (selTypes.length > 0 && !(selTypes.length === 1 && selTypes[0] === "Retail") ? 1 : 0) +
    (selYear != null && selYear !== new Date().getFullYear() ? 1 : 0) +
    (selMonth != null ? 1 : 0) +
    (selChannels !== null && selChannels.length > 0 && selChannels.length < allowedChannels.length ? 1 : 0) +
    (selRegions !== null && selRegions.length > 0 && selRegions.length < allowedRegions.length ? 1 : 0);

  const filtersContent = meta ? (
    <FiltersBlock
      meta={meta}
      allowedChannels={allowedChannels}
      allowedRegions={allowedRegions}
      state={state}
      setters={{
        setSelChannels, setSelRegions, setSelCities, setSelTypes,
        setSelWeeks, setSelYear, setSelMonth: handleMonthChange,
      }}
    />
  ) : null;

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Dashboard</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)] flex items-center gap-2">
            <MapIcon size={20} className="text-indigo-400" />
            Карта · IHS и Productivity по городам
          </h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Размер маркера — объём (Nova SO / Sales), цвет — значение метрики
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
              {ihs?.filters.effective_week_labels?.join(", ") ?? ""}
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

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <Card
          title="IHS · доля Nova"
          subtitle={`${ihsPoints.length} городов`}
          icon={<Activity size={14} className="text-amber-400" />}
          legend={<LegendBar from="0 %" to="60 %" colorFn={ihsColorHsl} />}
        >
          <CityMap
            points={ihsPoints}
            colorFor={ihsColorHsl}
            metricName="IHS"
          />
        </Card>
        <Card
          title="Productivity"
          subtitle={`${prodPoints.length} городов · phones / promoter-week`}
          icon={<TrendingUp size={14} className="text-emerald-400" />}
          legend={<LegendBar from="0" to="40+" colorFn={prodColorHsl} />}
        >
          <CityMap
            points={prodPoints}
            colorFor={prodColorHsl}
            metricName="Productivity"
          />
        </Card>
      </div>
    </div>
  );
}

// ─── building blocks ────────────────────────────────────────────────────

function Card({
  title, subtitle, icon, legend, children,
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  legend?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      <div className="flex items-baseline justify-between mb-3 lg:mb-4 gap-2">
        <div className="flex items-center gap-2">
          {icon}
          <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
          {subtitle && <div className="text-xs text-[var(--text-subtle)]">· {subtitle}</div>}
        </div>
        {legend}
      </div>
      {children}
    </section>
  );
}

function LegendBar({
  from, to, colorFn,
}: {
  from: string;
  to: string;
  colorFn: (v: number) => string;
}) {
  // Берём 10 ступенек цвета
  const steps = Array.from({ length: 10 }, (_, i) =>
    colorFn((i + 0.5) * 4) // 2,6,10,...,38 — попадаем в шкалу 0..40
  );
  return (
    <div className="hidden sm:flex items-center gap-2 text-[10px] text-[var(--text-subtle)]">
      <span>{from}</span>
      <div className="flex h-2 w-24 rounded overflow-hidden">
        {steps.map((c, i) => (
          <div key={i} className="flex-1" style={{ backgroundColor: c }} />
        ))}
      </div>
      <span>{to}</span>
    </div>
  );
}

function MapPlaceholder() {
  return (
    <div className="h-[460px] rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center text-sm text-[var(--text-subtle)]">
      <Loader2 size={16} className="animate-spin mr-2" />
      Загрузка карты...
    </div>
  );
}

// ─── filters ────────────────────────────────────────────────────────────

type Setters = {
  setSelChannels: (v: string[] | null) => void;
  setSelRegions: (v: string[] | null) => void;
  setSelCities: (v: string[]) => void;
  setSelTypes: (v: string[]) => void;
  setSelWeeks: (v: number[]) => void;
  setSelYear: (v: number | null) => void;
  setSelMonth: (v: number | null) => void;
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
    selChannels, selRegions, selCities, selTypes, selWeeks, selYear, selMonth,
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
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <MultiSelect label="City" options={meta.cities} selected={selCities} onChange={setters.setSelCities} />
        <MultiSelect label="Type" options={meta.shop_types} selected={selTypes} onChange={setters.setSelTypes} />
        <WeeksMultiSelect
          label="Weeks"
          options={meta.available_weeks}
          selected={selWeeks}
          onChange={setters.setSelWeeks}
        />
        <SingleSelect
          label="Year"
          options={meta.years.map((y) => ({ value: String(y), label: String(y) }))}
          value={selYear == null ? null : String(selYear)}
          onChange={(v) => setters.setSelYear(v == null ? null : Number(v))}
        />
        <SingleSelect
          label="Month"
          options={meta.months.map((m) => ({ value: String(m.value), label: m.label }))}
          value={selMonth == null ? null : String(selMonth)}
          onChange={(v) => setters.setSelMonth(v == null ? null : Number(v))}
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

function toggle(arr: string[], v: string) {
  return arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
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
        const bg = colorMap?.[opt];
        return (
          <button
            key={opt}
            onClick={() => onToggle(opt)}
            className={`rounded-full px-2.5 py-1 text-xs font-medium border transition ${
              active ? "text-neutral-900 border-transparent" : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:border-[#464c58] hover:text-[var(--text)]"
            }`}
            style={active ? { backgroundColor: bg ?? "#e6e8eb" } : undefined}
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
