"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Loader2,
  RefreshCw,
  Users,
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, ApiError } from "@/lib/api";
import { MultiSelect } from "@/components/MultiSelect";
import { downloadXlsx } from "@/lib/exportXlsx";

type Bucket = { key: string; active: number; slots: number; pct: number | null };
type TrendPoint = { week_key: number; label: string; active: number; slots: number; pct: number | null };
type Uncovered = { shop_name: string; channel: string; region: string | null; city: string | null; status: string };
type CoverageOut = {
  week_keys: number[];
  overall: Bucket;
  by_channel: Bucket[];
  by_region: Bucket[];
  by_city: Bucket[];
  trend: TrendPoint[];
  uncovered: Uncovered[];
  channels: string[];
  regions: string[];
  cities: string[];
  years: number[];
  months: { value: number; label: string }[];
  shop_types: string[];
  store_grades: string[];
  available_weeks: { week_key: number; label: string }[];
};

const STATUS_LABEL: Record<string, string> = {
  vacancy: "вакансия",
  vacation: "отпуск",
  sick_leave: "больничный",
};
const STATUS_STYLE: Record<string, string> = {
  vacancy: "bg-rose-500/15 text-rose-300",
  vacation: "bg-sky-500/15 text-sky-300",
  sick_leave: "bg-amber-500/15 text-amber-300",
};

// Цвет полоски по уровню покрытия (число рядом всегда — не только цвет).
function pctTone(p: number | null): string {
  if (p == null) return "bg-[var(--surface-3)]";
  if (p >= 85) return "bg-emerald-500";
  if (p >= 60) return "bg-indigo-500";
  if (p >= 40) return "bg-amber-500";
  return "bg-rose-500";
}

export default function PromoterCoveragePage() {
  const [data, setData] = useState<CoverageOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selChannels, setSelChannels] = useState<string[]>([]);
  const [selRegions, setSelRegions] = useState<string[]>([]);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selTypes, setSelTypes] = useState<string[]>([]);
  const [selGrades, setSelGrades] = useState<string[]>([]);
  const [selYears, setSelYears] = useState<number[]>([]);
  const [selMonths, setSelMonths] = useState<number[]>([]);
  const [selWeeks, setSelWeeks] = useState<number[]>([]);

  // Смена года/месяца сбрасывает выбранные недели (они могут быть вне периода).
  const setYears = (v: number[]) => { setSelYears(v); setSelWeeks([]); };
  const setMonths = (v: number[]) => { setSelMonths(v); setSelWeeks([]); };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (selChannels.length) qs.set("channels", selChannels.join(","));
      if (selRegions.length) qs.set("regions", selRegions.join(","));
      if (selCities.length) qs.set("cities", selCities.join(","));
      if (selTypes.length) qs.set("shop_types", selTypes.join(","));
      if (selGrades.length) qs.set("store_grades", selGrades.join(","));
      // Год/месяц сужают недели; выбранные недели (если есть) уточняют период.
      if (selYears.length) qs.set("years", selYears.join(","));
      if (selMonths.length) qs.set("months", selMonths.join(","));
      if (selWeeks.length) qs.set("weeks", selWeeks.join(","));
      const r = await api<CoverageOut>(`/api/promoter-coverage/page?${qs.toString()}`);
      setData(r);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [selChannels, selRegions, selCities, selTypes, selGrades, selYears, selMonths, selWeeks]);

  useEffect(() => {
    void load();
  }, [load]);

  const periodLabel = useMemo(() => {
    if (!data) return "";
    if (selWeeks.length === 1) {
      return data.available_weeks.find((w) => w.week_key === selWeeks[0])?.label ?? "";
    }
    if (selWeeks.length > 1) return `${selWeeks.length} недель`;
    if (selYears.length || selMonths.length) {
      const parts: string[] = [];
      if (selYears.length) parts.push(selYears.join(", "));
      if (selMonths.length) parts.push(data.months.filter((mo) => selMonths.includes(mo.value)).map((mo) => mo.label).join(", "));
      return `${parts.join(" · ")} (${data.week_keys.length} нед.)`;
    }
    return data.available_weeks.find((w) => w.week_key === data.week_keys[0])?.label ?? "";
  }, [data, selWeeks, selYears, selMonths]);

  const exportXlsx = () => {
    if (!data) return;
    void downloadXlsx<Uncovered>(
      "promoter_coverage_uncovered",
      "Непокрытые",
      [
        { header: "Канал", value: (r) => r.channel },
        { header: "Магазин", value: (r) => r.shop_name },
        { header: "Регион", value: (r) => r.region },
        { header: "Город", value: (r) => r.city },
        { header: "Статус", value: (r) => STATUS_LABEL[r.status] ?? r.status },
      ],
      data.uncovered,
    );
  };

  return (
    <div className="space-y-5">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Аналитика</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">
            Покрытие промоутерами
          </h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Доля магазинов с работающим промоутером от магазинов со слотом
            (active / active+вакансии+отпуска+больничные).
          </p>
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
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">{error}</div>
      )}

      {/* Фильтры */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-4">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          <MultiSelect label="Канал" options={data?.channels ?? []} selected={selChannels} onChange={setSelChannels} />
          <MultiSelect label="Регион" options={data?.regions ?? []} selected={selRegions} onChange={setSelRegions} />
          <MultiSelect label="Город" options={data?.cities ?? []} selected={selCities} onChange={setSelCities} />
          <MultiSelect label="Тип магазина" options={data?.shop_types ?? []} selected={selTypes} onChange={setSelTypes} />
          <MultiSelect label="Грейд" options={data?.store_grades ?? []} selected={selGrades} onChange={setSelGrades} hideSearch />
          <MultiSelect
            label="Год"
            options={(data?.years ?? []).map(String)}
            hideSearch
            selected={selYears.map(String)}
            onChange={(v) => setYears(v.map(Number))}
          />
          <MultiSelect
            label="Месяц"
            options={(data?.months ?? []).map((mo) => String(mo.value))}
            optionLabels={Object.fromEntries((data?.months ?? []).map((mo) => [String(mo.value), mo.label]))}
            hideSearch
            selected={selMonths.map(String)}
            onChange={(v) => setMonths(v.map(Number))}
          />
          <MultiSelect
            label="Неделя"
            options={(data?.available_weeks ?? []).map((w) => String(w.week_key))}
            optionLabels={Object.fromEntries((data?.available_weeks ?? []).map((w) => [String(w.week_key), w.label]))}
            placeholder={selYears.length || selMonths.length ? "весь период" : "последняя"}
            selected={selWeeks.map(String)}
            onChange={(v) => setSelWeeks(v.map(Number))}
          />
        </div>
      </section>

      {/* KPI + тренд */}
      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 flex flex-col justify-center">
            <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] flex items-center gap-1.5">
              <Users size={13} /> Покрытие {periodLabel}
            </div>
            <div className="mt-2 text-5xl font-semibold tabular-nums tracking-tight text-[var(--text)]">
              {data.overall.pct != null ? `${data.overall.pct}%` : "—"}
            </div>
            <div className="text-sm text-[var(--text-muted)] mt-1">
              {data.overall.active} из {data.overall.slots} слотов закрыто
            </div>
          </section>

          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:col-span-2">
            <div className="text-sm font-semibold text-[var(--text)] mb-2">Динамика покрытия</div>
            <div className="h-[160px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data.trend} margin={{ top: 5, right: 8, bottom: 0, left: -20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: "var(--text-subtle)" }} tickFormatter={(l) => String(l).replace("2026-", "")} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: "var(--text-subtle)" }} unit="%" />
                  <Tooltip
                    contentStyle={{ background: "var(--surface)", border: "1px solid var(--border-strong)", borderRadius: 8, fontSize: 12 }}
                    formatter={(v: number, _n, p) => [`${v}% (${(p.payload as TrendPoint).active}/${(p.payload as TrendPoint).slots})`, "покрытие"]}
                  />
                  <Line type="monotone" dataKey="pct" stroke="#0d7dff" strokeWidth={2} dot={{ r: 2 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>
        </div>
      )}

      {/* Разрезы */}
      {data && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <CoverageBars title="По каналам" buckets={data.by_channel} />
          <CoverageBars title="По регионам" buckets={data.by_region} />
          {data.by_city.length > 0 && (
            <div className="md:col-span-2">
              <CoverageBars title="По городам (топ-20)" buckets={data.by_city} sortable />
            </div>
          )}
        </div>
      )}

      {/* Непокрытые магазины */}
      {data && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
          <div className="flex items-baseline justify-between mb-3 gap-2">
            <div className="text-sm font-semibold text-[var(--text)]">
              Непокрытые магазины <span className="text-[var(--text-subtle)] font-normal">({data.uncovered.length})</span>
            </div>
            {data.uncovered.length > 0 && (
              <button onClick={exportXlsx} className="text-xs text-[var(--text-muted)] hover:text-[var(--text)] underline">
                Excel
              </button>
            )}
          </div>
          {data.uncovered.length === 0 ? (
            <div className="py-8 text-center text-sm text-[var(--text-subtle)]">Все слоты закрыты 🎉</div>
          ) : (
            <div className="-mx-5 max-h-[420px] overflow-auto">
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className="text-left px-5 py-2 font-medium">Магазин</th>
                    <th className="text-left px-3 py-2 font-medium">Канал</th>
                    <th className="text-left px-3 py-2 font-medium">Регион / город</th>
                    <th className="text-left px-3 py-2 font-medium">Статус</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]/40">
                  {data.uncovered.map((u, i) => (
                    <tr key={i} className="hover:bg-[var(--surface-2)]">
                      <td className="px-5 py-1.5 text-[var(--text)] text-xs max-w-[240px] truncate">{u.shop_name}</td>
                      <td className="px-3 py-1.5 text-xs text-[var(--text-muted)]">{u.channel}</td>
                      <td className="px-3 py-1.5 text-xs text-[var(--text-muted)]">{[u.region, u.city].filter(Boolean).join(" · ") || "—"}</td>
                      <td className="px-3 py-1.5">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] ${STATUS_STYLE[u.status] ?? ""}`}>
                          {STATUS_LABEL[u.status] ?? u.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

type SortKey = "pct" | "slots" | "name";

function CoverageBars({ title, buckets, sortable }: { title: string; buckets: Bucket[]; sortable?: boolean }) {
  const [sortKey, setSortKey] = useState<SortKey>("slots");
  const [asc, setAsc] = useState(false);

  const rows = useMemo(() => {
    if (!sortable) return buckets;
    const arr = [...buckets];
    arr.sort((a, b) => {
      let d: number;
      if (sortKey === "name") d = a.key.localeCompare(b.key);
      else if (sortKey === "pct") d = (a.pct ?? -1) - (b.pct ?? -1);
      else d = a.slots - b.slots;
      return asc ? d : -d;
    });
    return arr;
  }, [buckets, sortable, sortKey, asc]);

  const SortBtn = ({ k, label }: { k: SortKey; label: string }) => (
    <button
      onClick={() => (sortKey === k ? setAsc((v) => !v) : (setSortKey(k), setAsc(false)))}
      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] transition ${
        sortKey === k ? "bg-indigo-500/15 text-indigo-300" : "text-[var(--text-subtle)] hover:text-[var(--text)]"
      }`}
    >
      {label}
      {sortKey === k && (asc ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
    </button>
  );

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
        {sortable && buckets.length > 0 && (
          <div className="flex items-center gap-1">
            <span className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mr-0.5">сорт.</span>
            <SortBtn k="pct" label="%" />
            <SortBtn k="slots" label="слоты" />
            <SortBtn k="name" label="назв." />
          </div>
        )}
      </div>
      {buckets.length === 0 ? (
        <div className="py-4 text-center text-xs text-[var(--text-subtle)]">Нет данных</div>
      ) : (
        <div className="space-y-2.5">
          {rows.map((b) => (
            <div key={b.key}>
              <div className="flex items-center justify-between text-xs mb-0.5">
                <span className="text-[var(--text)]">{b.key}</span>
                <span className="tabular-nums text-[var(--text-muted)]">
                  <b className="text-[var(--text)]">{b.pct != null ? `${b.pct}%` : "—"}</b>
                  <span className="text-[var(--text-subtle)]"> · {b.active}/{b.slots}</span>
                </span>
              </div>
              <div className="h-2 rounded-full bg-[var(--surface-3)] overflow-hidden">
                <div className={`h-full rounded-full ${pctTone(b.pct)}`} style={{ width: `${b.pct ?? 0}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
