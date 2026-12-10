"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  Clock,
  Gauge,
  Loader2,
  MapPin,
  RefreshCw,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { MultiSelect } from "@/components/MultiSelect";
import { DownloadButton } from "@/components/DownloadButton";
import { downloadXlsx, type ExportColumn } from "@/lib/exportXlsx";

type TopPath = { path: string; count: number };
type TopPage = { page: string; page_key: string; count: number };
type TopUser = {
  user_id: number | null;
  email: string | null;
  full_name: string | null;
  role: string | null;
  regions: string[];
  cities: string[];
  count: number;
};
type DayBucket = { date: string; count: number; users: number };
type HeatmapCell = { dow: number; hour: number; count: number };
type RegionBucket = { region: string; count: number; users: number };
type CityBucket = { city: string; count: number; users: number };
type DeviceBucket = { label: string; count: number; users: number };
type SlowRow = {
  path: string;
  page: string;
  avg_ms: number;
  p95_ms: number;
  count: number;
};
type ErrorRow = { path: string; page: string; status_code: number; count: number };

type SummaryOut = {
  total_range: number;
  users_range: number;
  total_24h: number;
  unique_users_24h: number;
  errors_4xx: number;
  errors_5xx: number;
  avg_ms: number;
  p95_ms: number;
  range_start: string;
  range_end: string;
  top_paths: TopPath[];
  top_pages: TopPage[];
  top_users: TopUser[];
  by_day: DayBucket[];
  heatmap: HeatmapCell[];
  by_region: RegionBucket[];
  by_city: CityBucket[];
  by_device: DeviceBucket[];
  by_browser: DeviceBucket[];
  slowest: SlowRow[];
  top_errors: ErrorRow[];
  all_regions: string[];
  all_cities: string[];
  all_roles: string[];
};

type RecentRow = {
  id: number;
  user_id: number | null;
  email: string | null;
  full_name: string | null;
  method: string;
  path: string;
  page: string;
  page_key: string;
  status_code: number | null;
  duration_ms: number | null;
  ts: string;
  ip: string | null;
};

type RecentOut = { rows: RecentRow[]; total: number };

type PageMeta = { key: string; label: string };

const fmt = (n: number) => new Intl.NumberFormat("ru-RU").format(n);

const fmtMs = (n: number) =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)} с` : `${n} мс`;

function fmtDate(d: string): string {
  const [, m, dd] = d.split("-");
  return dd && m ? `${dd}.${m}` : d;
}

const DOW_LABELS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

// Значения ДОЛЖНЫ совпадать с метками CASE на бэке (DEVICE_EXPR/BROWSER_EXPR).
const DEVICE_OPTIONS = ["Десктоп", "Мобильный", "Планшет", "Бот/API", "Неизвестно"];
const BROWSER_OPTIONS = [
  "Chrome",
  "Safari",
  "Firefox",
  "Edge",
  "Opera",
  "Yandex",
  "Samsung",
  "Другое",
  "Неизвестно",
];
const METHOD_OPTIONS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Все статусы" },
  { value: "errors", label: "Только ошибки (4xx/5xx)" },
  { value: "success", label: "Успешные (<400)" },
  { value: "2xx", label: "2xx" },
  { value: "3xx", label: "3xx" },
  { value: "4xx", label: "4xx" },
  { value: "5xx", label: "5xx" },
];

function fmtTs(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

function statusColor(s: number | null): string {
  if (s === null) return "text-neutral-500";
  if (s >= 500) return "text-rose-400";
  if (s >= 400) return "text-amber-400";
  if (s >= 300) return "text-sky-400";
  return "text-emerald-400";
}

function msColor(ms: number): string {
  if (ms >= 1500) return "text-rose-400";
  if (ms >= 600) return "text-amber-400";
  return "text-emerald-400";
}

export default function ActivityPage() {
  const { user } = useAuth();
  const [days, setDays] = useState(7);
  const [summary, setSummary] = useState<SummaryOut | null>(null);
  const [recent, setRecent] = useState<RecentOut | null>(null);
  const [pages, setPages] = useState<PageMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Фильтры (применяются ко ВСЕМУ дашборду — и к графикам, и к таблицам)
  const [selRegions, setSelRegions] = useState<string[]>([]);
  const [selCities, setSelCities] = useState<string[]>([]);
  const [selRoles, setSelRoles] = useState<string[]>([]);
  const [selUserEmails, setSelUserEmails] = useState<string[]>([]);
  const [selMethods, setSelMethods] = useState<string[]>([]);
  const [selDevices, setSelDevices] = useState<string[]>([]);
  const [selBrowsers, setSelBrowsers] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [pageFilter, setPageFilter] = useState<string>(""); // page_key
  const [pathFilter, setPathFilter] = useState("");
  const [insights, setInsights] = useState<InsightsOut | null>(null);
  const [inactiveDays, setInactiveDays] = useState(3);

  const customRange = Boolean(dateFrom && dateTo);

  // user_ids для бэкенда — резолвим через summary.top_users по email
  const userEmailToId = useMemo(() => {
    const map = new Map<string, number>();
    if (summary) {
      for (const u of summary.top_users) {
        if (u.email && u.user_id != null) map.set(u.email, u.user_id);
      }
    }
    return map;
  }, [summary]);

  // Стабильный ключ → массив id меняет ссылку ТОЛЬКО когда реально меняется
  // набор id. Иначе каждое (авто)обновление summary пересоздавало бы массив
  // (через userEmailToId → useMemo) и зацикливало бы load → бесконечный фетч.
  const selUserIdsKey = selUserEmails
    .map((e) => userEmailToId.get(e))
    .filter((id): id is number => typeof id === "number")
    .sort((a, b) => a - b)
    .join(",");
  const selUserIds = useMemo(
    () => (selUserIdsKey ? selUserIdsKey.split(",").map(Number) : []),
    [selUserIdsKey],
  );

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (dateFrom && dateTo) {
        qs.set("date_from", dateFrom);
        qs.set("date_to", dateTo);
      } else {
        qs.set("days", String(days));
      }
      if (selRegions.length) qs.set("regions", selRegions.join(","));
      if (selCities.length) qs.set("cities", selCities.join(","));
      if (selRoles.length) qs.set("roles", selRoles.join(","));
      if (selUserIds.length) qs.set("user_ids", selUserIds.join(","));
      if (selMethods.length) qs.set("methods", selMethods.join(","));
      if (status) qs.set("status", status);
      if (selDevices.length) qs.set("devices", selDevices.join(","));
      if (selBrowsers.length) qs.set("browsers", selBrowsers.join(","));
      if (pageFilter) qs.set("page", pageFilter);
      if (pathFilter) qs.set("path_contains", pathFilter);

      // Все фильтры применяются одинаково к summary и к recent.
      const recentQs = new URLSearchParams(qs);
      recentQs.set("limit", "300");

      const insQs = new URLSearchParams(qs);
      insQs.set("inactive_days", String(inactiveDays));

      const [s, r, ins] = await Promise.all([
        api<SummaryOut>(`/api/admin/activity/summary?${qs.toString()}`),
        api<RecentOut>(`/api/admin/activity/recent?${recentQs.toString()}`),
        api<InsightsOut>(`/api/admin/activity/insights?${insQs.toString()}`),
      ]);
      setSummary(s);
      setRecent(r);
      setInsights(ins);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [
    days,
    dateFrom,
    dateTo,
    selRegions,
    selCities,
    selRoles,
    selUserIds,
    selMethods,
    status,
    selDevices,
    selBrowsers,
    pathFilter,
    pageFilter,
    inactiveDays,
  ]);

  // Фетч при реальном изменении фильтров. load теперь стабилен между ними
  // (см. selUserIds выше), поэтому этот эффект не зацикливается на summary.
  useEffect(() => {
    void load();
  }, [load]);

  // Авто-обновление раз в минуту — «тихое»: не трогает глобальный loading,
  // не мигает спиннером и не сбрасывает взаимодействие. Интервал ставится
  // один раз; актуальный load берём через ref.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  useEffect(() => {
    const id = setInterval(() => {
      void loadRef.current(true);
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  // Один раз подгружаем список pages для селектора
  useEffect(() => {
    (async () => {
      try {
        const data = await api<PageMeta[]>("/api/admin/activity/pages");
        setPages(data);
      } catch {
        /* not fatal */
      }
    })();
  }, []);


  const heatmapMatrix = useMemo(() => {
    const m: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
    if (!summary) return m;
    for (const c of summary.heatmap) {
      if (c.dow >= 0 && c.dow < 7 && c.hour >= 0 && c.hour < 24) {
        m[c.dow][c.hour] = c.count;
      }
    }
    return m;
  }, [summary]);

  const heatmapMax = useMemo(() => {
    let max = 0;
    for (const row of heatmapMatrix) for (const v of row) if (v > max) max = v;
    return max;
  }, [heatmapMatrix]);

  // Опции для user-multiselect — все юзеры из summary.top_users (включая 0)
  const userOptions = useMemo(() => {
    if (!summary) return [];
    return summary.top_users
      .filter((u) => u.email)
      .map((u) => u.email!)
      .sort();
  }, [summary]);

  // Превращаем email в "Иван Иванов (ivan@…)" для отображения
  const userLabelByEmail = useMemo(() => {
    const m = new Map<string, string>();
    if (summary) {
      for (const u of summary.top_users) {
        if (u.email) {
          m.set(u.email, u.full_name ? `${u.full_name} (${u.email})` : u.email);
        }
      }
    }
    return m;
  }, [summary]);

  if (!user) return null;
  if (user.role !== "admin") {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200">
        <div className="flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div>
            <div className="font-medium">Доступ запрещён</div>
            <div className="text-sm mt-1 text-amber-200/80">
              Эта страница доступна только администраторам.
            </div>
          </div>
        </div>
      </div>
    );
  }

  const activeFilterCount =
    (selRegions.length ? 1 : 0) +
    (selCities.length ? 1 : 0) +
    (selRoles.length ? 1 : 0) +
    (selUserEmails.length ? 1 : 0) +
    (selMethods.length ? 1 : 0) +
    (selDevices.length ? 1 : 0) +
    (selBrowsers.length ? 1 : 0) +
    (status ? 1 : 0) +
    (pathFilter ? 1 : 0) +
    (pageFilter ? 1 : 0) +
    (customRange ? 1 : 0);
  const hasFilters = activeFilterCount > 0;

  const resetFilters = () => {
    setSelRegions([]);
    setSelCities([]);
    setSelRoles([]);
    setSelUserEmails([]);
    setSelMethods([]);
    setSelDevices([]);
    setSelBrowsers([]);
    setStatus("");
    setDateFrom("");
    setDateTo("");
    setPathFilter("");
    setPageFilter("");
  };

  const totalErrors = summary ? summary.errors_4xx + summary.errors_5xx : 0;
  const periodLabel = customRange ? `${dateFrom} → ${dateTo}` : `${days} дн.`;

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            Admin
          </div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">
            Активность пользователей
          </h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Кто на какие страницы заходит, как часто и когда. Логируются все API-вызовы; история хранится без удаления.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={customRange ? "" : days}
            onChange={(e) => {
              setDays(Number(e.target.value));
              setDateFrom("");
              setDateTo("");
            }}
            title={customRange ? "Активен произвольный диапазон дат" : undefined}
            className={`rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)] ${customRange ? "opacity-50" : ""}`}
          >
            {customRange && <option value="">Диапазон дат</option>}
            <option value={1}>24 часа</option>
            <option value={7}>7 дней</option>
            <option value={30}>30 дней</option>
            <option value={90}>90 дней</option>
            <option value={180}>180 дней</option>
            <option value={365}>Год</option>
          </select>
          <button
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
          >
            {loading ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <RefreshCw size={13} />
            )}
            Обновить
          </button>
        </div>
      </header>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {/* ── Фильтры (применяются ко ВСЕМУ дашборду) ─────────────────── */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2 text-xs text-[var(--text-subtle)]">
            <SlidersHorizontal size={13} />
            Фильтры
            {activeFilterCount > 0 && (
              <span className="rounded-full bg-indigo-500/15 text-indigo-300 px-1.5 py-0.5 text-[10px] font-medium">
                {activeFilterCount} активн.
              </span>
            )}
          </div>
          {hasFilters && (
            <button
              onClick={resetFilters}
              className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              <X size={12} />
              Сбросить всё
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          <MultiSelect
            label="Регионы"
            options={summary?.all_regions ?? []}
            selected={selRegions}
            onChange={setSelRegions}
            placeholder="Все"
          />
          <MultiSelect
            label="Города"
            options={summary?.all_cities ?? []}
            selected={selCities}
            onChange={setSelCities}
            placeholder="Все"
          />
          <MultiSelect
            label="Роли"
            options={summary?.all_roles ?? []}
            selected={selRoles}
            onChange={setSelRoles}
            placeholder="Все"
            hideSearch
          />
          <MultiSelect
            label="Пользователи"
            options={userOptions}
            selected={selUserEmails}
            onChange={setSelUserEmails}
            placeholder="Все"
          />
          <MultiSelect
            label="HTTP-метод"
            options={METHOD_OPTIONS}
            selected={selMethods}
            onChange={setSelMethods}
            placeholder="Все"
            hideSearch
          />
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
              Статус ответа
            </div>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)]"
            >
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <MultiSelect
            label="Устройство"
            options={DEVICE_OPTIONS}
            selected={selDevices}
            onChange={setSelDevices}
            placeholder="Все"
            hideSearch
          />
          <MultiSelect
            label="Браузер"
            options={BROWSER_OPTIONS}
            selected={selBrowsers}
            onChange={setSelBrowsers}
            placeholder="Все"
            hideSearch
          />
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
              Страница
            </div>
            <select
              value={pageFilter}
              onChange={(e) => setPageFilter(e.target.value)}
              className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)]"
            >
              <option value="">Все страницы</option>
              {pages.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
              Путь содержит
            </div>
            <input
              type="text"
              value={pathFilter}
              onChange={(e) => setPathFilter(e.target.value)}
              placeholder="напр. /api/regions"
              className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)] placeholder:text-[var(--text-subtle)]"
            />
          </div>
          <div className="sm:col-span-2">
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
              Произвольный период{" "}
              {customRange && (
                <span className="text-indigo-300 normal-case">
                  (переопределяет пресет)
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={dateFrom}
                max={dateTo || undefined}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)]"
              />
              <span className="text-[var(--text-subtle)] text-xs shrink-0">—</span>
              <input
                type="date"
                value={dateTo}
                min={dateFrom || undefined}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)]"
              />
              {customRange && (
                <button
                  onClick={() => {
                    setDateFrom("");
                    setDateTo("");
                  }}
                  title="Сбросить период"
                  className="shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-1.5 text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
        </div>

        {hasFilters && (
          <div className="mt-3 text-xs text-[var(--text-subtle)]">
            Все фильтры применяются и к KPI, и к графикам, и к таблицам ниже.
          </div>
        )}
      </section>

      {!summary && loading && <DashboardSkeleton />}

      {summary && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 lg:gap-4">
            <KpiCard
              icon={Activity}
              tone="indigo"
              title="Действий (период)"
              value={fmt(summary.total_range)}
              subtitle={periodLabel}
            />
            <KpiCard
              icon={Users}
              tone="emerald"
              title="Юзеров (период)"
              value={fmt(summary.users_range)}
              subtitle="уникальных"
            />
            <KpiCard
              icon={Clock}
              tone="amber"
              title="Действий 24h"
              value={fmt(summary.total_24h)}
              subtitle="за сутки"
            />
            <KpiCard
              icon={Users}
              tone="sky"
              title="Юзеров 24h"
              value={fmt(summary.unique_users_24h)}
            />
            <KpiCard
              icon={AlertOctagon}
              tone="rose"
              title="Ошибки"
              value={fmt(totalErrors)}
              subtitle={`${fmt(summary.errors_4xx)} · 4xx / ${fmt(summary.errors_5xx)} · 5xx`}
            />
            <KpiCard
              icon={Gauge}
              tone="violet"
              title="Ответ p95"
              value={fmtMs(summary.p95_ms)}
              subtitle={`среднее ${fmtMs(summary.avg_ms)}`}
            />
          </div>

          {insights && (
            <InsightsBlock
              data={insights}
              inactiveDays={inactiveDays}
              setInactiveDays={setInactiveDays}
              periodLabel={periodLabel}
            />
          )}

          <Card
            title="Активность по дням"
            subtitle={
              customRange
                ? `${periodLabel} (UTC+5), действия + DAU`
                : "последние 30 дней (UTC+5), действия + DAU"
            }
          >
            <DayChart data={summary.by_day} />
          </Card>

          <Card
            title="Heatmap: день недели × час"
            subtitle={`за ${periodLabel} (время Almaty)`}
          >
            <Heatmap matrix={heatmapMatrix} max={heatmapMax} />
          </Card>

          {/* ── По устройствам / браузерам ─────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card
              title="Устройства"
              subtitle={`${summary.by_device.length} тип(ов)`}
            >
              <GeoBars
                firstColLabel="Устройство"
                rows={summary.by_device.map((b) => ({
                  key: b.label,
                  label: b.label,
                  count: b.count,
                  users: b.users,
                }))}
                colorClass="bg-indigo-500"
              />
            </Card>
            <Card
              title="Браузеры"
              subtitle={`${summary.by_browser.length} шт.`}
            >
              <GeoBars
                firstColLabel="Браузер"
                rows={summary.by_browser.map((b) => ({
                  key: b.label,
                  label: b.label,
                  count: b.count,
                  users: b.users,
                }))}
                colorClass="bg-violet-500"
              />
            </Card>
          </div>

          {/* ── Медленные эндпоинты / Ошибки ───────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card
              title="Самые медленные эндпоинты"
              subtitle="от 5 вызовов, по среднему времени"
            >
              <SlowestTable rows={summary.slowest} />
            </Card>
            <Card
              title="Ошибки (4xx / 5xx)"
              subtitle={
                totalErrors > 0 ? `${fmt(totalErrors)} за ${periodLabel}` : "чисто"
              }
            >
              <ErrorsTable
                rows={summary.top_errors}
                onSelect={(path) => setPathFilter(path)}
              />
            </Card>
          </div>

          {/* ── По регионам / по городам ───────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card
              title="По регионам"
              subtitle={`${summary.by_region.length} регион(ов)`}
            >
              <GeoBars
                rows={summary.by_region.map((b) => ({
                  key: b.region,
                  label: b.region,
                  count: b.count,
                  users: b.users,
                }))}
                onSelect={(label) => {
                  if (label === "(без региона)") return;
                  setSelRegions((s) =>
                    s.includes(label) ? s.filter((x) => x !== label) : [...s, label],
                  );
                }}
                colorClass="bg-indigo-500"
              />
            </Card>
            <Card
              title="По городам"
              subtitle={`топ ${Math.min(summary.by_city.length, 30)}`}
            >
              <GeoBars
                rows={summary.by_city.map((b) => ({
                  key: b.city,
                  label: b.city,
                  count: b.count,
                  users: b.users,
                }))}
                colorClass="bg-emerald-500"
              />
            </Card>
          </div>

          {/* ── Топ страниц / Все пользователи ──────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card
              title="Топ страниц"
              subtitle={`${summary.top_pages.length} страниц(ы)`}
            >
              <PagesTable
                rows={summary.top_pages}
                onSelect={(key) => setPageFilter(key)}
              />
            </Card>
            <Card
              title="Пользователи"
              subtitle={`${summary.top_users.length} всего (включая ни разу не заходивших)`}
            >
              <UsersTable
                rows={summary.top_users}
                onSelect={(email) => {
                  if (!email) return;
                  setSelUserEmails((s) =>
                    s.includes(email) ? s.filter((x) => x !== email) : [...s, email],
                  );
                }}
              />
            </Card>
          </div>
        </>
      )}

      <Card
        title="Последние события"
        subtitle={recent ? `${recent.rows.length} из ${fmt(recent.total)}` : ""}
      >
        <RecentTable
          rows={recent?.rows ?? []}
          userLabelByEmail={userLabelByEmail}
        />
      </Card>
    </div>
  );
}

// ─── components ──────────────────────────────────────────────────────────

function Card({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      <div className="flex items-baseline justify-between mb-3 lg:mb-4 gap-2">
        <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
        {subtitle && (
          <div className="text-xs text-[var(--text-subtle)]">{subtitle}</div>
        )}
      </div>
      {children}
    </section>
  );
}

const TONE_BG: Record<string, string> = {
  indigo: "bg-indigo-500/10 text-indigo-400",
  rose: "bg-rose-500/10 text-rose-400",
  emerald: "bg-emerald-500/10 text-emerald-400",
  amber: "bg-amber-500/10 text-amber-400",
  sky: "bg-sky-500/10 text-sky-400",
  violet: "bg-violet-500/10 text-violet-400",
};

function KpiCard({
  icon: Icon,
  tone,
  title,
  value,
  subtitle,
}: {
  icon: typeof Activity;
  tone: keyof typeof TONE_BG;
  title: string;
  value: string;
  subtitle?: string;
}) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-5">
      <div className="flex items-start justify-between">
        <div className="text-[10px] lg:text-xs uppercase tracking-wider text-[var(--text-subtle)]">
          {title}
        </div>
        <div
          className={`w-7 h-7 lg:w-8 lg:h-8 rounded-lg flex items-center justify-center ${TONE_BG[tone]}`}
        >
          <Icon size={14} className="lg:hidden" />
          <Icon size={16} className="hidden lg:inline" />
        </div>
      </div>
      <div className="mt-2 lg:mt-3 text-xl lg:text-3xl font-semibold tabular-nums tracking-tight text-[var(--text)]">
        {value}
      </div>
      {subtitle && (
        <div className="text-[10px] lg:text-xs text-[var(--text-subtle)] mt-1 truncate">
          {subtitle}
        </div>
      )}
    </div>
  );
}

// ─── интерактивный график по дням (действия-бары + линия DAU) ────────────

function DayChart({ data }: { data: DayBucket[] }) {
  const [active, setActive] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-6 text-center">
        Нет данных
      </div>
    );
  }

  const GUT = 40; // левое поле под ось Y
  const STEP = 28; // ширина «колонки» одного дня
  const BARW = 15;
  const TOP = 10;
  const PLOT = 150; // высота области рисования
  const H = TOP + PLOT + 26;
  const W = GUT + data.length * STEP + 10;

  const evMax = data.reduce((a, b) => Math.max(a, b.count), 0) || 1;
  const usMax = data.reduce((a, b) => Math.max(a, b.users), 0) || 1;
  const yFor = (v: number, max: number) => TOP + PLOT - (v / max) * PLOT;
  const labelEvery = Math.max(1, Math.ceil(data.length / 14));
  const gridVals = [1, 0.5, 0].map((f) => Math.round(evMax * f));
  const linePts = data
    .map((d, i) => `${GUT + i * STEP + STEP / 2},${yFor(d.users, usMax)}`)
    .join(" ");

  const act = active != null ? data[active] : null;
  const actCx = active != null ? GUT + active * STEP + STEP / 2 : 0;

  return (
    <div>
      <div className="flex items-center gap-4 mb-2 text-[11px] text-[var(--text-subtle)]">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-2 rounded-sm bg-indigo-500/70" />
          Действия
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-4 h-[2px] rounded bg-emerald-400" />
          Пользователи (DAU)
        </span>
      </div>
      <div
        className="relative overflow-x-auto -mx-1 px-1"
        onMouseLeave={() => setActive(null)}
      >
        <svg width={W} height={H} className="block">
          {gridVals.map((gv, gi) => {
            const y = yFor(gv, evMax);
            return (
              <g key={gi}>
                <line
                  x1={GUT}
                  y1={y}
                  x2={W - 6}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray="2 3"
                />
                <text
                  x={GUT - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-[var(--text-subtle)]"
                  style={{ fontSize: 9 }}
                >
                  {fmt(gv)}
                </text>
              </g>
            );
          })}

          {active != null && (
            <rect
              x={GUT + active * STEP}
              y={TOP}
              width={STEP}
              height={PLOT}
              fill="var(--surface-2)"
              opacity={0.6}
            />
          )}

          {data.map((d, i) => {
            const h = (d.count / evMax) * PLOT;
            const x = GUT + i * STEP + (STEP - BARW) / 2;
            return (
              <rect
                key={i}
                x={x}
                y={TOP + PLOT - h}
                width={BARW}
                height={Math.max(h, 0)}
                rx={2}
                className={active === i ? "fill-indigo-400" : "fill-indigo-500"}
                fillOpacity={active === i ? 1 : 0.72}
              />
            );
          })}

          <polyline
            points={linePts}
            fill="none"
            className="stroke-emerald-400"
            strokeWidth={1.5}
          />
          {data.map((d, i) => (
            <circle
              key={i}
              cx={GUT + i * STEP + STEP / 2}
              cy={yFor(d.users, usMax)}
              r={active === i ? 3.5 : 2}
              className="fill-emerald-400"
            />
          ))}

          {data.map((d, i) =>
            i % labelEvery === 0 ? (
              <text
                key={i}
                x={GUT + i * STEP + STEP / 2}
                y={TOP + PLOT + 16}
                textAnchor="middle"
                className="fill-[var(--text-subtle)]"
                style={{ fontSize: 9 }}
              >
                {d.date.slice(5)}
              </text>
            ) : null,
          )}

          {data.map((d, i) => (
            <rect
              key={i}
              x={GUT + i * STEP}
              y={TOP}
              width={STEP}
              height={PLOT}
              fill="transparent"
              onMouseEnter={() => setActive(i)}
            />
          ))}
        </svg>

        {act && (
          <div
            className="pointer-events-none absolute z-10 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 shadow-lg text-[11px] whitespace-nowrap"
            style={{
              left: Math.max(64, Math.min(actCx, W - 64)),
              top: 2,
              transform: "translateX(-50%)",
            }}
          >
            <div className="text-[var(--text)] font-medium mb-0.5">
              {fmtDate(act.date)}
            </div>
            <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
              <span className="w-2 h-2 rounded-sm bg-indigo-400" />
              Действия:
              <span className="text-[var(--text)] tabular-nums">
                {fmt(act.count)}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              Юзеров:
              <span className="text-[var(--text)] tabular-nums">
                {fmt(act.users)}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Heatmap({ matrix, max }: { matrix: number[][]; max: number }) {
  const rowTotals = matrix.map((r) => r.reduce((a, b) => a + b, 0));
  return (
    <div>
      <div className="overflow-x-auto -mx-1 px-1">
        <div className="inline-block">
          <div
            className="grid gap-0.5"
            style={{
              gridTemplateColumns: `auto repeat(24, minmax(14px, 1fr)) auto`,
            }}
          >
            <div />
            {Array.from({ length: 24 }).map((_, h) => (
              <div
                key={h}
                className="text-[9px] text-[var(--text-subtle)] text-center"
              >
                {h % 3 === 0 ? h : ""}
              </div>
            ))}
            <div className="text-[9px] text-[var(--text-subtle)] text-center pl-1.5">
              Σ
            </div>
            {matrix.map((row, dow) => (
              <RowCells
                key={dow}
                dow={dow}
                row={row}
                max={max}
                total={rowTotals[dow]}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2 text-[10px] text-[var(--text-subtle)]">
        <span>меньше</span>
        <div className="flex gap-0.5">
          {[0, 0.25, 0.5, 0.75, 1].map((f, i) => (
            <div
              key={i}
              className="w-5 h-3 rounded-sm border border-[var(--border)]/50"
              style={{
                backgroundColor:
                  f === 0
                    ? "var(--surface-2)"
                    : `hsl(230 75% ${85 - f * 50}% / ${0.2 + f * 0.8})`,
              }}
            />
          ))}
        </div>
        <span>больше</span>
      </div>
    </div>
  );
}

function RowCells({
  dow,
  row,
  max,
  total,
}: {
  dow: number;
  row: number[];
  max: number;
  total: number;
}) {
  return (
    <>
      <div className="text-[10px] text-[var(--text-muted)] pr-1.5 flex items-center">
        {DOW_LABELS[dow]}
      </div>
      {row.map((v, h) => {
        const intensity = max > 0 ? v / max : 0;
        const bg =
          v === 0
            ? "var(--surface-2)"
            : `hsl(230 75% ${85 - intensity * 50}% / ${0.2 + intensity * 0.8})`;
        return (
          <div
            key={h}
            className="aspect-square min-w-[14px] rounded-sm border border-[var(--border)]/50"
            style={{ backgroundColor: bg }}
            title={`${DOW_LABELS[dow]} ${h}:00 — ${fmt(v)}`}
          />
        );
      })}
      <div className="text-[10px] text-[var(--text-muted)] tabular-nums pl-1.5 flex items-center justify-end">
        {fmt(total)}
      </div>
    </>
  );
}

function PagesTable({
  rows,
  onSelect,
}: {
  rows: TopPage[];
  onSelect: (page_key: string) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-4 text-center">
        Нет данных
      </div>
    );
  }
  const max = rows[0]?.count ?? 1;
  return (
    <div className="-mx-5 max-h-[420px] overflow-y-auto">
      <table className="min-w-full text-sm">
        <tbody className="divide-y divide-[var(--border)]/40">
          {rows.map((r) => (
            <tr
              key={r.page_key}
              className="hover:bg-[var(--surface-2)] cursor-pointer"
              onClick={() => onSelect(r.page_key)}
            >
              <td className="px-5 py-1.5 max-w-[400px] truncate">
                <span className="text-[var(--text)] text-xs">{r.page}</span>
              </td>
              <td className="px-5 py-1.5 text-right tabular-nums w-24">
                <span className="text-[var(--text)] font-medium">
                  {fmt(r.count)}
                </span>
              </td>
              <td className="px-2 py-1.5 w-32">
                <div className="h-1.5 rounded-full bg-[var(--surface-2)] overflow-hidden">
                  <div
                    className="h-full bg-indigo-500"
                    style={{ width: `${(r.count / max) * 100}%` }}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function UsersTable({
  rows,
  onSelect,
}: {
  rows: TopUser[];
  onSelect: (email: string | null) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-4 text-center">
        Нет данных
      </div>
    );
  }
  const max = rows[0]?.count ?? 1;
  return (
    <div className="-mx-5 max-h-[420px] overflow-y-auto">
      <table className="min-w-full text-sm">
        <tbody className="divide-y divide-[var(--border)]/40">
          {rows.map((r) => {
            const inactive = r.count === 0;
            return (
              <tr
                key={r.user_id ?? "anon"}
                className={`hover:bg-[var(--surface-2)] cursor-pointer ${inactive ? "opacity-55" : ""}`}
                onClick={() => onSelect(r.email)}
                title={
                  r.regions.length
                    ? `Регионы: ${r.regions.join(", ")}`
                    : "Без региона (admin)"
                }
              >
                <td className="px-5 py-1.5 max-w-[300px]">
                  <div className="text-[var(--text)] text-xs truncate">
                    {r.full_name || r.email || `user#${r.user_id ?? "?"}`}
                  </div>
                  <div className="text-[var(--text-subtle)] text-[10px] truncate flex items-center gap-1.5">
                    {r.full_name && r.email && <span>{r.email}</span>}
                    {r.role === "admin" && (
                      <span className="rounded bg-rose-500/15 text-rose-300 px-1 text-[9px] uppercase">
                        admin
                      </span>
                    )}
                    {r.regions.length > 0 && (
                      <span className="text-[var(--text-subtle)] flex items-center gap-0.5">
                        <MapPin size={9} />
                        {r.regions.length === 1 ? r.regions[0] : `${r.regions.length} рег.`}
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-5 py-1.5 text-right tabular-nums w-24">
                  <span
                    className={
                      inactive
                        ? "text-[var(--text-subtle)]"
                        : "text-[var(--text)] font-medium"
                    }
                  >
                    {fmt(r.count)}
                  </span>
                </td>
                <td className="px-2 py-1.5 w-32">
                  <div className="h-1.5 rounded-full bg-[var(--surface-2)] overflow-hidden">
                    <div
                      className="h-full bg-emerald-500"
                      style={{ width: `${(r.count / max) * 100}%` }}
                    />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function GeoBars({
  rows,
  onSelect,
  colorClass,
  firstColLabel = "Локация",
}: {
  rows: { key: string; label: string; count: number; users: number }[];
  onSelect?: (label: string) => void;
  colorClass: string;
  firstColLabel?: string;
}) {
  if (rows.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-4 text-center">
        Нет данных
      </div>
    );
  }
  const max = rows[0]?.count ?? 1;
  return (
    <div className="-mx-5 max-h-[420px] overflow-y-auto">
      <table className="min-w-full text-sm">
        <thead className="text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
          <tr>
            <th className="text-left px-5 py-1.5 font-medium">{firstColLabel}</th>
            <th className="text-right px-3 py-1.5 font-medium">Юзеров</th>
            <th className="text-right px-3 py-1.5 font-medium">Действий</th>
            <th className="px-2 py-1.5 w-32" />
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/40">
          {rows.map((r) => (
            <tr
              key={r.key}
              className={`hover:bg-[var(--surface-2)] ${onSelect ? "cursor-pointer" : ""}`}
              onClick={() => onSelect?.(r.label)}
            >
              <td className="px-5 py-1.5 max-w-[200px] truncate text-[var(--text)] text-xs">
                {r.label}
              </td>
              <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)] text-xs">
                {fmt(r.users)}
              </td>
              <td className="px-3 py-1.5 text-right tabular-nums">
                <span className="text-[var(--text)] font-medium">{fmt(r.count)}</span>
              </td>
              <td className="px-2 py-1.5 w-32">
                <div className="h-1.5 rounded-full bg-[var(--surface-2)] overflow-hidden">
                  <div
                    className={`h-full ${colorClass}`}
                    style={{ width: `${(r.count / max) * 100}%` }}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SlowestTable({ rows }: { rows: SlowRow[] }) {
  if (rows.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-4 text-center">
        Нет данных о времени ответа
      </div>
    );
  }
  return (
    <div className="-mx-5 max-h-[420px] overflow-y-auto">
      <table className="min-w-full text-sm">
        <thead className="text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
          <tr>
            <th className="text-left px-5 py-1.5 font-medium">Эндпоинт</th>
            <th className="text-right px-3 py-1.5 font-medium">Вызовов</th>
            <th className="text-right px-3 py-1.5 font-medium">Сред.</th>
            <th className="text-right px-5 py-1.5 font-medium">p95</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/40">
          {rows.map((r, i) => (
            <tr key={i} className="hover:bg-[var(--surface-2)]">
              <td className="px-5 py-1.5 max-w-[320px]">
                <div className="text-[var(--text)] text-xs truncate">{r.page}</div>
                <div className="text-[var(--text-subtle)] text-[10px] font-mono truncate">
                  {r.path}
                </div>
              </td>
              <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)] text-xs">
                {fmt(r.count)}
              </td>
              <td
                className={`px-3 py-1.5 text-right tabular-nums text-xs font-medium ${msColor(r.avg_ms)}`}
              >
                {fmtMs(r.avg_ms)}
              </td>
              <td
                className={`px-5 py-1.5 text-right tabular-nums text-xs ${msColor(r.p95_ms)}`}
              >
                {fmtMs(r.p95_ms)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ErrorsTable({
  rows,
  onSelect,
}: {
  rows: ErrorRow[];
  onSelect: (path: string) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-6 text-center">
        Ошибок за период нет 🎉
      </div>
    );
  }
  return (
    <div className="-mx-5 max-h-[420px] overflow-y-auto">
      <table className="min-w-full text-sm">
        <thead className="text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
          <tr>
            <th className="text-left px-5 py-1.5 font-medium">Эндпоинт</th>
            <th className="text-center px-3 py-1.5 font-medium">Статус</th>
            <th className="text-right px-5 py-1.5 font-medium">Кол-во</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/40">
          {rows.map((r, i) => {
            const is5xx = r.status_code >= 500;
            return (
              <tr
                key={i}
                className="hover:bg-[var(--surface-2)] cursor-pointer"
                onClick={() => onSelect(r.path)}
                title="Открыть в «Последних событиях»"
              >
                <td className="px-5 py-1.5 max-w-[320px]">
                  <div className="text-[var(--text)] text-xs truncate">{r.page}</div>
                  <div className="text-[var(--text-subtle)] text-[10px] font-mono truncate">
                    {r.path}
                  </div>
                </td>
                <td className="px-3 py-1.5 text-center">
                  <span
                    className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                      is5xx
                        ? "bg-rose-500/15 text-rose-300"
                        : "bg-amber-500/15 text-amber-300"
                    }`}
                  >
                    {r.status_code}
                  </span>
                </td>
                <td className="px-5 py-1.5 text-right tabular-nums text-[var(--text)] font-medium">
                  {fmt(r.count)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RecentTable({
  rows,
  userLabelByEmail,
}: {
  rows: RecentRow[];
  userLabelByEmail: Map<string, string>;
}) {
  if (rows.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-4 text-center">
        Нет данных
      </div>
    );
  }
  return (
    <div className="-mx-5 max-h-[560px] overflow-auto">
      <table className="min-w-full text-sm">
        <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
          <tr>
            <th className="text-left px-5 py-2 font-medium">Время</th>
            <th className="text-left px-3 py-2 font-medium">Юзер</th>
            <th className="text-left px-3 py-2 font-medium">Страница</th>
            <th className="text-left px-3 py-2 font-medium">Путь</th>
            <th className="text-right px-3 py-2 font-medium">Status</th>
            <th className="text-right px-5 py-2 font-medium">ms</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/40">
          {rows.map((r) => {
            const userLabel =
              r.full_name ??
              (r.email ? userLabelByEmail.get(r.email) ?? r.email : null);
            return (
              <tr key={r.id} className="hover:bg-[var(--surface-2)]">
                <td className="px-5 py-1.5 text-[var(--text-muted)] text-[11px] tabular-nums whitespace-nowrap">
                  {fmtTs(r.ts)}
                </td>
                <td className="px-3 py-1.5 max-w-[220px] truncate text-[var(--text)] text-xs">
                  {userLabel ?? (
                    <span className="text-[var(--text-subtle)]">—</span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-xs text-[var(--text)] max-w-[160px] truncate">
                  {r.page}
                </td>
                <td className="px-3 py-1.5 max-w-[360px] truncate font-mono text-[var(--text-subtle)] text-[10px]">
                  <span className="text-[var(--text-muted)] mr-1">{r.method}</span>
                  {r.path}
                </td>
                <td
                  className={`px-3 py-1.5 text-right tabular-nums text-xs ${statusColor(r.status_code)}`}
                >
                  {r.status_code ?? "—"}
                </td>
                <td className="px-5 py-1.5 text-right tabular-nums text-[var(--text-subtle)] text-[11px]">
                  {r.duration_ms ?? "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ─── скелетон первой загрузки ────────────────────────────────────────────

function DashboardSkeleton() {
  return (
    <div className="space-y-5 lg:space-y-6 animate-pulse">
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 lg:gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-5 h-[92px] lg:h-[116px]"
          >
            <div className="h-2.5 w-16 rounded bg-[var(--surface-2)]" />
            <div className="mt-4 h-6 w-12 rounded bg-[var(--surface-2)]" />
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
        <div className="h-3 w-40 rounded bg-[var(--surface-2)] mb-4" />
        <div className="h-40 rounded-lg bg-[var(--surface-2)]" />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {Array.from({ length: 2 }).map((_, i) => (
          <div
            key={i}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5"
          >
            <div className="h-3 w-28 rounded bg-[var(--surface-2)] mb-4" />
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, j) => (
                <div key={j} className="h-4 rounded bg-[var(--surface-2)]" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Insights: охват по ролям, разделы, действия, кто не заходит ───────

type GroupCoverage = { group: string; total: number; active: number; pct: number };
type ActionDay = { day: string; checkins: number; lessons: number; submissions: number; gift_orders: number };
type ActionUser = ActionDay & { user_id: number; name: string | null; group: string };
type InactiveUser = {
  user_id: number; name: string | null; group: string; region: string | null;
  city: string | null; last_seen: string | null; days_ago: number | null;
};
type InsightsOut = {
  history_since: string | null;
  coverage: GroupCoverage[];
  coverage_by_day: { day: string; counts: Record<string, number> }[];
  sections: { section: string; users: number; requests: number }[];
  sections_by_day: { day: string; users: Record<string, number> }[];
  inactive: InactiveUser[];
  actions_total: ActionDay;
  actions_by_day: ActionDay[];
  top_actors: ActionUser[];
};

const ACTION_LABELS: [keyof Omit<ActionDay, "day">, string][] = [
  ["checkins", "Отметки"],
  ["lessons", "Уроки пройдены"],
  ["submissions", "Сдачи заданий"],
  ["gift_orders", "Заказы подарков"],
];

const INACTIVE_CSV: ExportColumn<InactiveUser>[] = [
  { header: "Имя", value: (r) => r.name },
  { header: "Роль", value: (r) => r.group },
  { header: "Регион", value: (r) => r.region },
  { header: "Город", value: (r) => r.city },
  { header: "Последний вход", value: (r) => (r.last_seen ? fmtTs(r.last_seen) : "ни разу") },
  { header: "Дней назад", value: (r) => r.days_ago },
];

function DayGrid<T extends { day: string }>({
  rows, cols,
}: {
  rows: T[];
  cols: { key: string; label: string; get: (r: T) => number }[];
}) {
  const max = Math.max(1, ...rows.flatMap((r) => cols.map((c) => c.get(r))));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[var(--text-subtle)]">
            <th className="text-left font-medium py-1.5 pr-3">День</th>
            {cols.map((c) => (
              <th key={c.key} className="text-right font-medium py-1.5 px-2">{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...rows].reverse().map((r) => (
            <tr key={r.day} className="border-t border-[var(--border)]">
              <td className="py-1.5 pr-3 text-[var(--text-muted)] whitespace-nowrap">{fmtDate(r.day)}</td>
              {cols.map((c) => {
                const v = c.get(r);
                return (
                  <td key={c.key} className="py-1.5 px-2 text-right tabular-nums">
                    <span
                      className="inline-block rounded px-1.5"
                      style={{ background: v ? `rgba(129,140,248,${0.12 + (0.5 * v) / max})` : undefined }}
                    >
                      {v ? fmt(v) : "—"}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InsightsBlock({
  data, inactiveDays, setInactiveDays, periodLabel,
}: {
  data: InsightsOut;
  inactiveDays: number;
  setInactiveDays: (n: number) => void;
  periodLabel: string;
}) {
  const groups = data.coverage.map((c) => c.group);
  const sectionNames = data.sections.map((s) => s.section);
  return (
    <>
      <Card title="Охват по ролям" subtitle={`заходили хотя бы раз за ${periodLabel}`}>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
          {data.coverage.map((c) => (
            <div key={c.group} className="rounded-lg bg-[var(--surface-2)] p-3">
              <div className="text-xs text-[var(--text-subtle)]">{c.group}</div>
              <div className="text-lg font-semibold text-[var(--text)] tabular-nums">
                {c.active} <span className="text-xs font-normal text-[var(--text-subtle)]">из {c.total}</span>
              </div>
              <div className={`text-xs tabular-nums ${c.pct >= 90 ? "text-emerald-400" : c.pct >= 60 ? "text-amber-400" : "text-rose-400"}`}>
                {c.pct}%
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4">
          <DayGrid
            rows={data.coverage_by_day}
            cols={groups.map((g) => ({ key: g, label: g, get: (r: InsightsOut["coverage_by_day"][number]) => r.counts[g] ?? 0 }))}
          />
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="По разделам" subtitle="людей и запросов за период">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-[var(--text-subtle)]">
                <th className="text-left font-medium py-1.5">Раздел</th>
                <th className="text-right font-medium py-1.5">Людей</th>
                <th className="text-right font-medium py-1.5">Запросов</th>
              </tr>
            </thead>
            <tbody>
              {data.sections.map((s) => (
                <tr key={s.section} className="border-t border-[var(--border)]">
                  <td className="py-1.5 text-[var(--text)]">{s.section}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(s.users)}</td>
                  <td className="py-1.5 text-right tabular-nums text-[var(--text-muted)]">{fmt(s.requests)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-4">
            <DayGrid
              rows={data.sections_by_day}
              cols={sectionNames.map((n) => ({ key: n, label: n, get: (r: InsightsOut["sections_by_day"][number]) => r.users[n] ?? 0 }))}
            />
          </div>
        </Card>

        <Card title="Действия" subtitle={`дела, а не запросы · за ${periodLabel}`}>
          <div className="grid grid-cols-2 gap-3 mb-4">
            {ACTION_LABELS.map(([k, lb]) => (
              <div key={k} className="rounded-lg bg-[var(--surface-2)] p-3">
                <div className="text-xs text-[var(--text-subtle)]">{lb}</div>
                <div className="text-lg font-semibold text-[var(--text)] tabular-nums">{fmt(data.actions_total[k])}</div>
              </div>
            ))}
          </div>
          <DayGrid
            rows={data.actions_by_day}
            cols={ACTION_LABELS.map(([k, lb]) => ({ key: k, label: lb, get: (r: ActionDay) => r[k] }))}
          />
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Самые активные" subtitle="топ-30 по числу действий">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[var(--text-subtle)]">
                  <th className="text-left font-medium py-1.5">Кто</th>
                  {ACTION_LABELS.map(([k, lb]) => (
                    <th key={k} className="text-right font-medium py-1.5 px-1">{lb}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.top_actors.map((u) => (
                  <tr key={u.user_id} className="border-t border-[var(--border)]">
                    <td className="py-1.5 pr-2">
                      <div className="text-[var(--text)]">{u.name ?? `#${u.user_id}`}</div>
                      <div className="text-[var(--text-subtle)]">{u.group}</div>
                    </td>
                    {ACTION_LABELS.map(([k]) => (
                      <td key={k} className="py-1.5 px-1 text-right tabular-nums">{u[k] || "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card
          title={`Кто не заходит: ${data.inactive.length}`}
          subtitle={data.history_since ? `история с ${fmtTs(data.history_since)}` : undefined}
        >
          <div className="flex items-center gap-2 mb-3 text-xs text-[var(--text-muted)]">
            <span>не заходили</span>
            <select
              value={inactiveDays}
              onChange={(e) => setInactiveDays(Number(e.target.value))}
              className="rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-1 text-[var(--text)]"
            >
              {[1, 3, 7, 14, 30].map((n) => (
                <option key={n} value={n}>{n} дн.</option>
              ))}
            </select>
            <span className="ml-auto">
              <DownloadButton onClick={() => downloadXlsx("activity_inactive", "Кто не заходит", INACTIVE_CSV, data.inactive)} />
            </span>
          </div>
          <div className="max-h-96 overflow-y-auto">
            <table className="w-full text-xs">
              <tbody>
                {data.inactive.map((u) => (
                  <tr key={u.user_id} className="border-t border-[var(--border)]">
                    <td className="py-1.5 pr-2">
                      <div className="text-[var(--text)]">{u.name ?? `#${u.user_id}`}</div>
                      <div className="text-[var(--text-subtle)]">
                        {[u.group, u.region, u.city].filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    <td className="py-1.5 text-right whitespace-nowrap">
                      {u.last_seen ? (
                        <span className="text-amber-400">{u.days_ago} дн. назад</span>
                      ) : (
                        <span className="text-rose-400">ни разу</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </>
  );
}
