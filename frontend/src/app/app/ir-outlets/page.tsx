"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  MapPin,
  Phone,
  Search,
  ShoppingBag,
  Store,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useSort } from "@/lib/useSort";
import { SortableTh } from "@/components/SortableTh";
import { DownloadButton } from "@/components/DownloadButton";
import { downloadXlsx } from "@/lib/exportXlsx";
import { IrAnalytics } from "@/components/IrAnalytics";
import { BottomSheet } from "@/components/BottomSheet";
import type { OutletPoint } from "@/components/OutletMap";

const OutletMap = dynamic(
  () => import("@/components/OutletMap").then((m) => m.OutletMap),
  {
    ssr: false,
    loading: () => (
      <div className="h-[520px] rounded-xl border border-[var(--border)] bg-[var(--surface)] grid place-items-center text-[var(--text-subtle)]">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    ),
  },
);

type Outlet = OutletPoint & {
  name_sub: string | null;
  gis_url: string | null;
  website: string | null;
  instagram: string | null;
  rating: number | null;
  reviews_count: number | null;
  branch_count: number | null;
  biz_type: string | null;
  schedule_text: string | null;
  is_24x7: boolean;
  city: string;
  sources: string | null;
  phone: string | null;
  brands_2gis: string | null;
  on_kaspi: boolean;
  kaspi_offline: boolean;
  has_nova_kaspi: boolean;
  kaspi_seller: string | null;
  kaspi_conf: string | null;
  kaspi_offers: number | null;
  nova_offers: number | null;
  cluster_id: number | null;
  rv_last: string | null;
  rv_days_since: number | null;
  rv_90d: number | null;
  rv_alive: boolean;
  rv_complaints: Record<string, number> | null;
  rv_complaints_total: number | null;
  rv_brands: Record<string, number> | null;
  rv_nova_quotes: string | null;
  photos_total: number | null;
  status: string;
  manager_note: string | null;
  last_visit_at: string | null;
};

type ChecklistItem = {
  code: string;
  q: string;
  type: "single" | "multi" | "number" | "text" | "bool";
  required?: boolean;
  options?: [string, string][];
};
type ChecklistSection = { section: string; items: ChecklistItem[] };
type Checklist = {
  version: string;
  sections: ChecklistSection[];
  purchase_sections: ChecklistSection[];
};

type Visit = {
  id: number;
  outlet_id: number;
  user_name: string | null;
  visited_at: string;
  nova_present: string | null;
  first_recommend_brand: string | null;
  potential: string | null;
  purchase_done: boolean;
  purchase_model: string | null;
  purchase_price: number | null;
  comment: string | null;
  answers: Record<string, unknown> | null;
};

type Filters = {
  districts: string[];
  formats: string[];
  routes: string[];
  cities: string[];
  statuses: string[];
};

type Stats = {
  total: number;
  pilot: number;
  has_nova_2gis: number;
  visits: number;
  outlets_visited: number;
  by_format: Record<string, number>;
  by_status: Record<string, number>;
};

const STATUS_LABELS: Record<string, string> = {
  new: "Не посещали",
  visited: "Посетили",
  in_progress: "В работе",
  partner: "Партнёр",
  rejected: "Отказ",
};

// Статус — то, что в таблице ищут глазами чаще всего, поэтому цветом, а не текстом.
const STATUS_BADGE: Record<string, string> = {
  new: "bg-[var(--surface-3)] text-[var(--text-subtle)] border-[var(--border)]",
  visited: "bg-sky-500/10 text-sky-300 border-sky-500/30",
  in_progress: "bg-amber-500/10 text-amber-300 border-amber-500/30",
  partner: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  rejected: "bg-rose-500/10 text-rose-300 border-rose-500/30",
};

// Категории из разбора негативных отзывов 2GIS (отзывы на 1-2 звезды).
const COMPLAINT_LABELS: Record<string, string> = {
  repair: "плохо сделали работу",
  staff: "персонал",
  deceit: "обман при продаже",
  refuse: "отказ в возврате",
  defect: "брак товара",
  price: "цена",
  closed: "закрыто / не дозвониться",
  delay: "сроки",
};

/** Колонки, по которым можно сортировать: имя поля в Outlet. */
type SortKey =
  | "outlet_code" | "name" | "address" | "district" | "format"
  | "route_id" | "has_nova_2gis" | "schedule_text" | "rating"
  | "rv_days_since" | "priority" | "status" | "visits_count";

/** «8 дн» / «3 мес» / «2 г» — в таблице важна давность, а не сама дата. */
function ago(days: number | null): string {
  if (days == null) return "—";
  if (days < 1) return "сегодня";
  if (days < 45) return `${days} дн`;
  if (days < 365) return `${Math.round(days / 30)} мес`;
  const y = days / 365;
  return y < 2 ? "1 г" : `${Math.floor(y)} г`;
}

const PAGE = 100;

const DESKTOP = "(min-width: 768px)";

/**
 * Ширина экрана как источник правды для монтирования карты.
 * Прятать её через CSS нельзя: Leaflet, отрисованный в display:none,
 * потом считает размеры контейнера нулевыми и показывает серый квадрат.
 */
function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(DESKTOP);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(DESKTOP).matches,
    () => true,
  );
}

const NOVA_LABELS: Record<string, string> = {
  yes: "есть",
  order_only: "под заказ",
  was_before: "был раньше",
  never: "нет",
};

export default function IrOutletsPage() {
  const { user } = useAuth();
  const allowed = !!user && (user.role === "admin" || user.can_edit_ir_outlets);

  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [filters, setFilters] = useState<Filters | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const [q, setQ] = useState("");
  // Поле поиска шлёт запрос на каждую букву: 'Мобайл' — шесть запросов подряд,
  // и приходят они не по порядку. В API уходит отложенное значение.
  const [qDebounced, setQDebounced] = useState("");
  const [district, setDistrict] = useState("");
  const [format, setFormat] = useState("");
  const [routeId, setRouteId] = useState("");
  const [status, setStatus] = useState("");
  const [pilotOnly, setPilotOnly] = useState(true);
  const [novaOnly, setNovaOnly] = useState(false);
  const [notVisited, setNotVisited] = useState(false);
  const [retailOnly, setRetailOnly] = useState(true);
  const [aliveOnly, setAliveOnly] = useState(false);
  const [withComplaints, setWithComplaints] = useState(false);
  // Продавец на Kaspi + живой магазин с адресом: короткий список, куда ехать
  // сверять цену с витриной.
  const [kaspiOffline, setKaspiOffline] = useState(false);
  const [novaKaspi, setNovaKaspi] = useState(false);

  // Пилот и «без интернет-магазинов» включены по умолчанию: из 1291 точки на
  // экране сразу 39, и без явного счётчика это читается как пустая база.
  // Считаем именно отличия от дефолта, а не «сколько фильтров включено».
  const activeFilters =
    (q.trim() ? 1 : 0) +
    (district ? 1 : 0) +
    (format ? 1 : 0) +
    (routeId ? 1 : 0) +
    (status ? 1 : 0) +
    (pilotOnly ? 0 : 1) +
    (retailOnly ? 0 : 1) +
    (novaOnly ? 1 : 0) +
    (notVisited ? 1 : 0) +
    (aliveOnly ? 1 : 0) +
    (withComplaints ? 1 : 0) +
    (kaspiOffline ? 1 : 0) +
    (novaKaspi ? 1 : 0);

  useEffect(() => {
    const t = setTimeout(() => setQDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const resetFilters = useCallback(() => {
    setQ("");
    setQDebounced("");
    setDistrict("");
    setFormat("");
    setRouteId("");
    setStatus("");
    setPilotOnly(true);
    setRetailOnly(true);
    setNovaOnly(false);
    setNotVisited(false);
    setAliveOnly(false);
    setWithComplaints(false);
    setKaspiOffline(false);
    setNovaKaspi(false);
  }, []);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [formOpen, setFormOpen] = useState(false);

  // На телефоне карта занимала почти весь первый экран — прячем её под кнопку.
  const isDesktop = useIsDesktop();
  const [mapOpen, setMapOpen] = useState(false);
  const showMap = isDesktop || mapOpen;

  const selected = useMemo(
    () => outlets.find((o) => o.id === selectedId) ?? null,
    [outlets, selectedId],
  );

  // Сортировка по любой колонке; по умолчанию — приоритет вниз, как раньше в API.
  const { rows: sortedOutlets, sort } = useSort<Outlet, SortKey>(
    outlets,
    "priority",
    "desc",
  );
  // Фильтры могут вернуть до 2000 точек — рисуем порциями, иначе таблица тормозит.
  const [limit, setLimit] = useState(PAGE);
  const visible = useMemo(() => sortedOutlets.slice(0, limit), [sortedOutlets, limit]);

  const loadOutlets = useCallback(async () => {
    setLoading(true);
    setErr(null);
    const p = new URLSearchParams();
    if (qDebounced.trim()) p.set("q", qDebounced.trim());
    if (district) p.set("district", district);
    if (format) p.set("format", format);
    if (routeId) p.set("route_id", routeId);
    if (status) p.set("status", status);
    if (pilotOnly) p.set("in_pilot", "true");
    if (novaOnly) p.set("has_nova", "true");
    if (notVisited) p.set("visited", "false");
    if (retailOnly) p.set("retail_only", "true");
    if (aliveOnly) p.set("alive", "true");
    if (withComplaints) p.set("has_complaints", "true");
    if (kaspiOffline) p.set("kaspi_offline", "true");
    if (novaKaspi) p.set("has_nova_kaspi", "true");
    p.set("limit", "2000");
    setLimit(PAGE);
    try {
      setOutlets(await api<Outlet[]>(`/api/ir-outlets/outlets?${p}`));
    } catch (e) {
      setErr(e instanceof ApiError ? String(e.body ?? e.message) : "Ошибка загрузки");
    } finally {
      setLoading(false);
    }
  }, [qDebounced, district, format, routeId, status, pilotOnly, novaOnly, notVisited,
      retailOnly, aliveOnly, withComplaints, kaspiOffline, novaKaspi]);

  useEffect(() => {
    if (!allowed) return;
    void loadOutlets();
  }, [allowed, loadOutlets]);

  useEffect(() => {
    if (!allowed) return;
    void (async () => {
      try {
        const [f, s, c] = await Promise.all([
          api<Filters>("/api/ir-outlets/filters"),
          api<Stats>("/api/ir-outlets/stats"),
          api<Checklist>("/api/ir-outlets/checklist"),
        ]);
        setFilters(f);
        setStats(s);
        setChecklist(c);
      } catch {
        /* шапка не критична — таблица работает и без неё */
      }
    })();
  }, [allowed]);

  const openOutlet = useCallback(async (id: number) => {
    setSelectedId(id);
    setFormOpen(false);
    try {
      setVisits(await api<Visit[]>(`/api/ir-outlets/outlets/${id}/visits`));
    } catch {
      setVisits([]);
    }
  }, []);

  const closePanel = useCallback(() => {
    setSelectedId(null);
    setFormOpen(false);
  }, []);

  const refreshAfterVisit = useCallback(async () => {
    setFormOpen(false);
    if (selectedId) {
      setVisits(await api<Visit[]>(`/api/ir-outlets/outlets/${selectedId}/visits`));
    }
    void loadOutlets();
    try {
      setStats(await api<Stats>("/api/ir-outlets/stats"));
    } catch {
      /* пусто */
    }
  }, [selectedId, loadOutlets]);

  if (!user) {
    return (
      <div className="p-6 text-[var(--text-subtle)]">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (!allowed) {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200 flex items-start gap-3">
        <Lock className="h-5 w-5 shrink-0 mt-0.5" />
        <div>
          <div className="font-medium">Раздел недоступен</div>
          <div className="text-sm opacity-80 mt-1">
            База независимой розницы открыта администраторам и пользователям с
            правом «can_edit_ir_outlets». Запросите доступ у администратора.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-10">
      <header className="flex flex-wrap items-center gap-3 justify-between">
        <div className="flex items-center gap-2">
          <Store className="h-5 w-5 text-[var(--text-muted)]" />
          <h1 className="text-lg font-semibold">Независимая розница</h1>
        </div>
        {stats ? (
          <div className="flex flex-wrap gap-2 text-xs">
            <Stat label="Всего точек" value={stats.total} />
            <Stat label="В пилоте" value={stats.pilot} />
            <Stat label="NOVA в 2GIS" value={stats.has_nova_2gis} />
            <Stat label="Визитов" value={stats.visits} />
            <Stat label="Точек посещено" value={stats.outlets_visited} />
          </div>
        ) : null}
      </header>

      <IrAnalytics />

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-[var(--text-subtle)]" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Название или адрес"
            className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] pl-8 pr-3 py-2 text-sm text-[var(--text)]"
          />
        </label>
        <Select value={district} onChange={setDistrict} placeholder="Все районы"
                options={filters?.districts ?? []} />
        <Select value={format} onChange={setFormat} placeholder="Все форматы"
                options={filters?.formats ?? []} />
        <Select value={routeId} onChange={setRouteId} placeholder="Все маршруты"
                options={filters?.routes ?? []} />
        <Select
          value={status}
          onChange={setStatus}
          placeholder="Любой статус"
          options={(filters?.statuses ?? []).map((s) => [s, STATUS_LABELS[s] ?? s])}
        />
        <div className="flex flex-wrap items-center gap-3 text-sm lg:col-span-3">
          <Check label="только пилот" checked={pilotOnly} onChange={setPilotOnly} />
          <Check label="продают NOVA" checked={novaOnly} onChange={setNovaOnly} />
          <Check label="ещё не посещали" checked={notVisited} onChange={setNotVisited} />
          <Check label="без интернет-магазинов" checked={retailOnly} onChange={setRetailOnly} />
          <Check label="только живые" checked={aliveOnly} onChange={setAliveOnly} />
          <Check label="есть жалобы" checked={withComplaints} onChange={setWithComplaints} />
          <Check label="Kaspi + живой магазин" checked={kaspiOffline} onChange={setKaspiOffline} />
          <Check label="NOVA на Kaspi" checked={novaKaspi} onChange={setNovaKaspi} />
          {activeFilters > 0 ? (
            <button
              type="button"
              onClick={resetFilters}
              className="ml-auto inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] transition"
            >
              <X className="h-3 w-3" />
              Сбросить фильтры ({activeFilters})
            </button>
          ) : null}
        </div>
      </section>

      {!isDesktop ? (
        <button
          type="button"
          onClick={() => setMapOpen((v) => !v)}
          className="w-full flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--text-muted)] active:bg-[var(--surface-2)] transition"
        >
          <MapPin className="h-4 w-4" />
          {mapOpen ? "Скрыть карту" : `Показать карту · ${outlets.length}`}
          {mapOpen ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </button>
      ) : null}

      {showMap ? (
        <OutletMap
          points={outlets}
          selectedId={selectedId}
          onSelect={(id) => void openOutlet(id)}
          height={isDesktop ? 520 : 360}
        />
      ) : null}

      {err ? (
        <div className="rounded-lg border border-red-800/50 bg-red-950/30 px-3 py-2 text-sm text-red-200">
          {err}
        </div>
      ) : null}

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--surface-2)] text-sm text-[var(--text-muted)] flex items-center gap-2 flex-wrap">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          <span>
            Точек: <span className="tabular-nums text-[var(--text)]">{outlets.length}</span>
            {stats && outlets.length < stats.total ? (
              <span className="text-[var(--text-subtle)]">
                {" "}из <span className="tabular-nums">{stats.total}</span>
              </span>
            ) : null}
            {visible.length < outlets.length ? (
              <span className="text-[var(--text-subtle)]">
                {" "}· показано {visible.length}
              </span>
            ) : null}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <span className="hidden sm:inline text-[11px] text-[var(--text-subtle)]">
              клик по строке — карточка точки
            </span>
            <DownloadButton
              onClick={() => void exportXlsx(sortedOutlets)}
              title="Скачать текущую выборку (Excel)"
              label="Excel"
            />
            <DownloadButton
              onClick={() => exportCsv(sortedOutlets)}
              title="Скачать текущую выборку (CSV)"
              label="CSV"
            />
          </span>
        </div>
        {/* Телефон: 12 колонок не ужать — показываем карточки. Сортировка селектом. */}
        <div className="md:hidden">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--border)] bg-[var(--surface-2)]/50">
            <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)]">
              Сортировка
            </span>
            <select
              value={sort.key ?? "priority"}
              onChange={(e) => {
                const k = e.target.value as SortKey;
                if (k !== sort.key) sort.toggle(k);
              }}
              className="flex-1 min-w-0 rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-1.5 text-sm text-[var(--text)]"
            >
              {MOBILE_SORT.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => sort.key && sort.toggle(sort.key)}
              title={sort.dir === "asc" ? "По возрастанию" : "По убыванию"}
              className="shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-1.5 text-[var(--text-muted)]"
            >
              {sort.dir === "asc" ? (
                <ArrowUp className="h-4 w-4" />
              ) : (
                <ArrowDown className="h-4 w-4" />
              )}
            </button>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {visible.map((o) => (
              <OutletCard
                key={o.id}
                o={o}
                selected={o.id === selectedId}
                onOpen={() => void openOutlet(o.id)}
              />
            ))}
            {!loading && outlets.length === 0 ? (
              <div className="px-4 py-8 text-center text-[var(--text-subtle)] text-sm">
                Ничего не найдено.
                {activeFilters > 0 ? (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="ml-1 underline underline-offset-2 hover:text-[var(--text)]"
                  >
                    Сбросить фильтры
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div className="hidden md:block max-h-[70vh] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider shadow-[0_1px_0_var(--border)]">
              <tr>
                <SortableTh field="outlet_code" sort={sort} className="px-3! py-2!">Код</SortableTh>
                <SortableTh field="name" sort={sort} className="px-3! py-2!">Название</SortableTh>
                <SortableTh field="address" sort={sort} className="px-3! py-2!">Адрес</SortableTh>
                <SortableTh field="district" sort={sort} className="px-3! py-2!">Район</SortableTh>
                <SortableTh field="format" sort={sort} className="px-3! py-2!">Формат</SortableTh>
                <SortableTh field="route_id" sort={sort} className="px-3! py-2!">Маршрут</SortableTh>
                <SortableTh field="has_nova_2gis" sort={sort} className="px-3! py-2!">NOVA</SortableTh>
                <SortableTh field="schedule_text" sort={sort} className="px-3! py-2!">Часы</SortableTh>
                <SortableTh field="rating" sort={sort} align="right" className="px-3! py-2!">Рейтинг</SortableTh>
                <SortableTh field="rv_days_since" sort={sort} align="right" className="px-3! py-2!">Отзыв</SortableTh>
                <SortableTh field="priority" sort={sort} align="right" className="px-3! py-2!">Приор.</SortableTh>
                <SortableTh field="status" sort={sort} className="px-3! py-2!">Статус</SortableTh>
                <SortableTh field="visits_count" sort={sort} align="right" className="px-3! py-2!">Визиты</SortableTh>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]/60">
              {visible.map((o) => {
                const isSel = o.id === selectedId;
                return (
                  <tr
                    key={o.id}
                    onClick={() => void openOutlet(o.id)}
                    className={`cursor-pointer transition-colors ${
                      isSel
                        ? "bg-indigo-500/10"
                        : "odd:bg-[var(--surface)] even:bg-[var(--surface-2)]/40 hover:bg-[var(--surface-2)]"
                    }`}
                  >
                    <Td
                      className={`whitespace-nowrap text-[var(--text-subtle)] tabular-nums border-l-2 ${
                        isSel ? "border-l-indigo-400" : "border-l-transparent"
                      }`}
                    >
                      {o.outlet_code}
                    </Td>
                    <Td className="font-medium max-w-[220px]">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate" title={o.name || ""}>
                          {o.name || "(без названия)"}
                        </span>
                        {o.rv_complaints_total ? (
                          <AlertTriangle
                            className="h-3.5 w-3.5 shrink-0 text-amber-400"
                            aria-label="в отзывах есть жалобы"
                          />
                        ) : null}
                      </span>
                    </Td>
                    <Td className="text-[var(--text-muted)] max-w-[260px]">
                      <span className="block truncate" title={o.address || ""}>
                        {o.address || "—"}
                      </span>
                    </Td>
                    <Td className="text-[var(--text-muted)] whitespace-nowrap">
                      {(o.district || "—").replace(/\s*район$/i, "")}
                    </Td>
                    <Td className="whitespace-nowrap text-[var(--text-muted)]">{o.format}</Td>
                    <Td className="whitespace-nowrap tabular-nums">
                      {o.route_id ? (
                        <span>
                          {o.route_id}
                          <span className="text-[var(--text-subtle)]"> · {o.route_order}</span>
                        </span>
                      ) : (
                        <span className="text-[var(--text-subtle)]">—</span>
                      )}
                    </Td>
                    <Td>
                      {o.has_nova_2gis ? (
                        <Pill className="bg-emerald-500/10 text-emerald-300 border-emerald-500/30">
                          есть
                        </Pill>
                      ) : (
                        <span className="text-[var(--text-subtle)]">—</span>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap text-[var(--text-muted)] max-w-[170px]">
                      {o.is_24x7 ? (
                        <Pill className="bg-sky-500/10 text-sky-300 border-sky-500/30">24/7</Pill>
                      ) : (
                        <span className="block truncate" title={o.schedule_text || ""}>
                          {o.schedule_text || "—"}
                        </span>
                      )}
                    </Td>
                    <Td className="tabular-nums whitespace-nowrap text-right">
                      {o.rating ? (
                        <>
                          {o.rating}
                          {o.reviews_count ? (
                            <span className="text-[var(--text-subtle)] text-[11px]">
                              {" "}/ {o.reviews_count}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-[var(--text-subtle)]">—</span>
                      )}
                    </Td>
                    <Td
                      className={`tabular-nums text-right whitespace-nowrap ${
                        o.rv_alive ? "text-[var(--text-muted)]" : "text-rose-400"
                      }`}
                      title={o.rv_last ? `последний отзыв ${o.rv_last}` : "отзывов нет"}
                    >
                      {ago(o.rv_days_since)}
                    </Td>
                    <Td className="tabular-nums text-right">{o.priority ?? "—"}</Td>
                    <Td className="whitespace-nowrap">
                      <Pill
                        className={
                          STATUS_BADGE[o.status] ?? "border-[var(--border)] text-[var(--text-muted)]"
                        }
                      >
                        {STATUS_LABELS[o.status] ?? o.status}
                      </Pill>
                    </Td>
                    <Td className="tabular-nums text-right">
                      {o.visits_count || <span className="text-[var(--text-subtle)]">—</span>}
                    </Td>
                  </tr>
                );
              })}
              {!loading && outlets.length === 0 ? (
                <tr>
                  <td colSpan={13} className="px-4 py-8 text-center text-[var(--text-subtle)]">
                    {activeFilters > 0 ? (
                      <>
                        Под фильтры не попала ни одна точка.{" "}
                        <button
                          type="button"
                          onClick={resetFilters}
                          className="underline underline-offset-2 hover:text-[var(--text)]"
                        >
                          Сбросить фильтры
                        </button>
                      </>
                    ) : (
                      // Фильтров нет, а точек ноль — это пустая база, а не выборка.
                      <>
                        База пуста — залейте универс скриптом
                        scripts.import_ir_outlets.
                      </>
                    )}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {visible.length < outlets.length ? (
          <button
            type="button"
            onClick={() => setLimit((n) => n + PAGE)}
            className="w-full border-t border-[var(--border)] bg-[var(--surface-2)] px-4 py-2.5 text-sm text-[var(--text-muted)] hover:text-[var(--text)] transition"
          >
            Показать ещё {Math.min(PAGE, outlets.length - visible.length)} из{" "}
            {outlets.length - visible.length}
          </button>
        ) : null}
      </section>

      {/*
        На десктопе панель точки живёт под таблицей. На телефоне до неё пришлось бы
        прокручивать весь список, поэтому там она открывается шторкой поверх экрана.
      */}
      {selected && isDesktop ? (
        <OutletPanel
          outlet={selected}
          visits={visits}
          checklist={checklist}
          formOpen={formOpen}
          onOpenForm={() => setFormOpen(true)}
          onClose={closePanel}
          onSaved={refreshAfterVisit}
          onPatched={loadOutlets}
        />
      ) : null}

      <BottomSheet
        open={!!selected && !isDesktop}
        onClose={closePanel}
        title={selected?.name || "Точка"}
      >
        {selected ? (
          <OutletPanel
            embedded
            outlet={selected}
            visits={visits}
            checklist={checklist}
            formOpen={formOpen}
            onOpenForm={() => setFormOpen(true)}
            onClose={closePanel}
            onSaved={refreshAfterVisit}
            onPatched={loadOutlets}
          />
        ) : null}
      </BottomSheet>
    </div>
  );
}

// ───────────────────────────── панель точки ─────────────────────────────

function OutletPanel({
  outlet,
  visits,
  checklist,
  formOpen,
  onOpenForm,
  onClose,
  onSaved,
  onPatched,
  embedded = false,
}: {
  outlet: Outlet;
  visits: Visit[];
  checklist: Checklist | null;
  formOpen: boolean;
  onOpenForm: () => void;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  onPatched: () => void | Promise<void>;
  /** Внутри шторки: своей рамки, отступов и крестика не рисуем — они уже есть. */
  embedded?: boolean;
}) {
  const [note, setNote] = useState(outlet.manager_note ?? "");
  const [status, setStatus] = useState(outlet.status);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLElement | null>(null);

  // На десктопе панель под таблицей: подводим к ней страницу, чтобы не искать руками.
  useEffect(() => {
    if (embedded) return;
    box.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [outlet.id, embedded]);

  useEffect(() => {
    setNote(outlet.manager_note ?? "");
    setStatus(outlet.status);
  }, [outlet.id, outlet.manager_note, outlet.status]);

  const savePatch = async () => {
    setSaving(true);
    try {
      await api(`/api/ir-outlets/outlets/${outlet.id}`, {
        method: "PATCH",
        body: { status, manager_note: note },
      });
      await onPatched();
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      ref={box}
      className={
        embedded
          ? ""
          : "scroll-mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]"
      }
    >
      <div
        className={`flex items-start justify-between gap-3 ${
          embedded
            ? "pb-3 border-b border-[var(--border)]"
            : "px-4 py-3 border-b border-[var(--border)] bg-[var(--surface-2)]"
        }`}
      >
        <div className="min-w-0 flex-1">
          {embedded ? null : (
            <div className="font-semibold">{outlet.name || "(без названия)"}</div>
          )}
          <div className="text-sm text-[var(--text-muted)] break-words">
            {outlet.outlet_code} · {outlet.address}
          </div>
          <div className="text-xs text-[var(--text-subtle)] mt-1 break-words">
            {outlet.format} · {outlet.district || "вне районов"}
            {outlet.rating ? ` · ★ ${outlet.rating}` : ""}
            {outlet.reviews_count ? ` (${outlet.reviews_count} отзывов)` : ""}
            {outlet.branch_count && outlet.branch_count > 1
              ? ` · ${outlet.branch_count} филиалов`
              : ""}
            {outlet.biz_type ? ` · ${outlet.biz_type}` : ""}
          </div>
          <div className="text-xs text-[var(--text-subtle)] mt-0.5">
            {outlet.is_24x7 ? "круглосуточно" : outlet.schedule_text || "часы работы неизвестны"}
          </div>
          {outlet.brands_2gis ? (
            <div className="text-xs text-[var(--text-subtle)] mt-0.5 break-words">
              бренды: {outlet.brands_2gis}
            </div>
          ) : null}
        </div>
        {embedded ? null : (
          <button
            onClick={onClose}
            className="shrink-0 rounded-md p-1 text-[var(--text-subtle)] hover:text-[var(--text)]"
            aria-label="Закрыть"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className={`grid gap-4 lg:grid-cols-2 ${embedded ? "pt-4" : "p-4"}`}>
        <div className="min-w-0 space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="min-w-0 text-sm">
              <span className="text-[var(--text-subtle)] text-xs">Статус</span>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="mt-1 w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-2 text-sm"
              >
                {Object.entries(STATUS_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block min-w-0 text-sm">
            <span className="text-[var(--text-subtle)] text-xs">Заметка менеджера</span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-2 text-sm"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => void savePatch()}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm hover:text-[var(--text)] disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Сохранить
            </button>
            {!formOpen ? (
              <button
                onClick={onOpenForm}
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm"
              >
                <ClipboardList className="h-4 w-4" />
                Заполнить визит
              </button>
            ) : null}
            {outlet.gis_url ? (
              <a
                href={outlet.gis_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm"
              >
                <ExternalLink className="h-4 w-4" />
                Карточка 2GIS
              </a>
            ) : outlet.latitude != null ? (
              <a
                href={`https://2gis.kz/almaty/geo/${outlet.longitude},${outlet.latitude}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm"
              >
                <MapPin className="h-4 w-4" />
                Место на карте
              </a>
            ) : null}
            {outlet.phone ? (
              <a
                href={`tel:${outlet.phone.split(";")[0].trim()}`}
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm"
              >
                <Phone className="h-4 w-4" />
                {outlet.phone.split(";")[0].trim()}
              </a>
            ) : null}
            {outlet.website ? (
              <a
                href={siteUrl(outlet.website)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text-muted)]"
                title={outlet.website.split(";")[0].trim()}
              >
                <Globe className="h-4 w-4" />
                Интернет-магазин
              </a>
            ) : null}
            {outlet.instagram ? (
              <a
                href={outlet.instagram}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text-muted)]"
              >
                Instagram
              </a>
            ) : null}
          </div>
        </div>

        <div className="min-w-0">
          <ReviewsBlock outlet={outlet} />
          <KaspiBlock outlet={outlet} />
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-2">
            Визиты ({visits.length})
          </div>
          {visits.length === 0 ? (
            <div className="text-sm text-[var(--text-subtle)]">Визитов ещё не было.</div>
          ) : (
            <ul className="space-y-2">
              {visits.map((v) => (
                <li
                  key={v.id}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/40 p-3 text-sm"
                >
                  <div className="flex justify-between gap-2">
                    <span className="font-medium">
                      {new Date(v.visited_at).toLocaleDateString("ru-RU")}
                    </span>
                    <span className="text-[var(--text-subtle)]">{v.user_name}</span>
                  </div>
                  <div className="text-[var(--text-muted)] mt-1">
                    NOVA: {NOVA_LABELS[v.nova_present ?? ""] ?? "—"}
                    {v.first_recommend_brand ? ` · советует ${v.first_recommend_brand}` : ""}
                    {v.potential ? ` · потенциал ${v.potential}` : ""}
                  </div>
                  {v.purchase_done ? (
                    <div className="mt-1 flex items-center gap-1.5 text-[var(--text-muted)]">
                      <ShoppingBag className="h-3.5 w-3.5" />
                      Закупка: {v.purchase_model} — {v.purchase_price} ₸
                    </div>
                  ) : null}
                  {v.comment ? (
                    <div className="mt-1 opacity-80 break-words">{v.comment}</div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {formOpen && checklist ? (
        <VisitForm
          outletId={outlet.id}
          checklist={checklist}
          onCancel={() => onSaved()}
          onSaved={onSaved}
        />
      ) : null}
    </section>
  );
}

// ───────────────────────────── форма визита ─────────────────────────────

function VisitForm({
  outletId,
  checklist,
  onCancel,
  onSaved,
}: {
  outletId: number;
  checklist: Checklist;
  onCancel: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [purchase, setPurchase] = useState(false);
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [gps, setGps] = useState<{ lat: number; lon: number } | null>(null);

  const set = (code: string, value: unknown) =>
    setAnswers((a) => ({ ...a, [code]: value }));

  const grabGps = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (p) => setGps({ lat: p.coords.latitude, lon: p.coords.longitude }),
      () => setGps(null),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const submit = async () => {
    setSaving(true);
    setErr(null);
    try {
      await api(`/api/ir-outlets/outlets/${outletId}/visits`, {
        method: "POST",
        body: {
          answers,
          comment: comment || null,
          purchase_done: purchase,
          gps_lat: gps?.lat ?? null,
          gps_lon: gps?.lon ?? null,
        },
      });
      await onSaved();
    } catch (e) {
      const body = e instanceof ApiError ? e.body : null;
      const detail =
        body && typeof body === "object" && "detail" in body
          ? String((body as { detail: unknown }).detail)
          : "Не удалось сохранить визит";
      setErr(detail);
    } finally {
      setSaving(false);
    }
  };

  const sections = [
    ...checklist.sections,
    ...(purchase ? checklist.purchase_sections : []),
  ];

  return (
    <div className="border-t border-[var(--border)] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">Чек-лист визита</div>
        <div className="flex items-center gap-3 text-sm">
          <Check label="контрольная закупка" checked={purchase} onChange={setPurchase} />
          <button
            onClick={grabGps}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-xs"
          >
            <MapPin className="h-3.5 w-3.5" />
            {gps ? "GPS записан" : "Отметить GPS"}
          </button>
        </div>
      </div>

      {sections.map((sec) => (
        <div key={sec.section} className="rounded-lg border border-[var(--border)] p-3">
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-3">
            {sec.section}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {sec.items.map((item) => (
              <Field
                key={item.code}
                item={item}
                value={answers[item.code]}
                onChange={(v) => set(item.code, v)}
              />
            ))}
          </div>
        </div>
      ))}

      <label className="block text-sm">
        <span className="text-[var(--text-subtle)] text-xs">Комментарий</span>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          className="mt-1 w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-2 text-sm"
        />
      </label>

      {err ? (
        <div className="rounded-lg border border-red-800/50 bg-red-950/30 px-3 py-2 text-sm text-red-200">
          {err}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => void submit()}
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Сохранить визит
        </button>
        <button
          onClick={onCancel}
          className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text-muted)]"
        >
          Отмена
        </button>
      </div>
    </div>
  );
}

function Field({
  item,
  value,
  onChange,
}: {
  item: ChecklistItem;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const label = (
    <span className="text-[var(--text-subtle)] text-xs">
      {item.q}
      {item.required ? <span className="text-amber-400"> *</span> : null}
    </span>
  );
  const cls =
    "mt-1 w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-2 text-sm text-[var(--text)]";

  if (item.type === "single") {
    return (
      <label className="block text-sm">
        {label}
        <select
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          className={cls}
        >
          <option value="">—</option>
          {(item.options ?? []).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (item.type === "multi") {
    const arr = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="text-sm">
        {label}
        <div className="mt-1 flex flex-wrap gap-2">
          {(item.options ?? []).map(([v, l]) => {
            const on = arr.includes(v);
            return (
              <button
                key={v}
                type="button"
                onClick={() =>
                  onChange(on ? arr.filter((x) => x !== v) : [...arr, v])
                }
                className={`rounded-md border px-2 py-1 text-xs ${
                  on
                    ? "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)]"
                    : "border-[var(--border)] text-[var(--text-subtle)]"
                }`}
              >
                {l}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (item.type === "bool") {
    return (
      <div className="text-sm">
        {label}
        <div className="mt-1">
          <Check
            label={value === true ? "да" : "нет"}
            checked={value === true}
            onChange={(v) => onChange(v)}
          />
        </div>
      </div>
    );
  }

  return (
    <label className="block text-sm">
      {label}
      <input
        type={item.type === "number" ? "number" : "text"}
        value={(value as string | number) ?? ""}
        onChange={(e) =>
          onChange(
            item.type === "number"
              ? e.target.value === ""
                ? null
                : Number(e.target.value)
              : e.target.value,
          )
        }
        className={cls}
      />
    </label>
  );
}

// ───────────────────────────── мелочи ─────────────────────────────

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5">
      <div className="text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
        {label}
      </div>
      <div className="tabular-nums font-semibold">{value}</div>
    </div>
  );
}

function Select({
  value,
  onChange,
  options,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  options: (string | [string, string])[];
  placeholder: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-2 text-sm text-[var(--text)]"
    >
      <option value="">{placeholder}</option>
      {options.map((o) => {
        const [v, l] = Array.isArray(o) ? o : [o, o];
        return (
          <option key={v} value={v}>
            {l}
          </option>
        );
      })}
    </select>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="inline-flex items-center gap-2 cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-[var(--accent,#3b82f6)]"
      />
      <span className="text-[var(--text-muted)]">{label}</span>
    </label>
  );
}


/** Что известно про точку на Kaspi. Показываем только когда связка найдена:
    в выгрузке цен нет адресов, и у большинства точек Kaspi-двойника просто нет. */
function KaspiBlock({ outlet }: { outlet: Outlet }) {
  if (!outlet.on_kaspi) return null;
  return (
    <div className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/40 p-3">
      <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-2">
        Kaspi
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {outlet.kaspi_offline ? (
          <Pill className="bg-emerald-500/10 text-emerald-300 border-emerald-500/30">
            есть на Kaspi и это живой магазин
          </Pill>
        ) : (
          <Pill className="border-[var(--border)] text-[var(--text-muted)]">
            связка есть, но офлайн не подтверждён
          </Pill>
        )}
        {outlet.has_nova_kaspi ? (
          <Pill className="bg-amber-500/10 text-amber-300 border-amber-500/30">
            NOVA · {outlet.nova_offers} офферов
          </Pill>
        ) : (
          <Pill className="border-[var(--border)] text-[var(--text-muted)]">
            NOVA на Kaspi нет
          </Pill>
        )}
        {outlet.kaspi_offers ? (
          <Pill className="border-[var(--border)] text-[var(--text-muted)]">
            всего {outlet.kaspi_offers} офферов
          </Pill>
        ) : null}
      </div>
      {outlet.kaspi_seller ? (
        <div className="mt-2 text-xs text-[var(--text-muted)]">
          Продавец на Kaspi: <span className="text-[var(--text)]">{outlet.kaspi_seller}</span>
          {outlet.kaspi_conf ? ` · уверенность связки: ${outlet.kaspi_conf}` : null}
        </div>
      ) : null}
    </div>
  );
}


/** Что об этой точке говорят отзывы 2GIS — читается перед выездом. */
function ReviewsBlock({ outlet }: { outlet: Outlet }) {
  const compl = Object.entries(outlet.rv_complaints ?? {});
  const brands = Object.entries(outlet.rv_brands ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const quotes = (outlet.rv_nova_quotes ?? "")
    .split(" || ")
    .map((t) => t.trim())
    .filter(Boolean);

  return (
    <div className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/40 p-3">
      <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-2">
        Отзывы 2GIS
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {outlet.rv_alive ? (
          <Pill className="bg-emerald-500/10 text-emerald-300 border-emerald-500/30">
            живая · отзыв {ago(outlet.rv_days_since)} назад
          </Pill>
        ) : (
          <Pill className="bg-rose-500/10 text-rose-300 border-rose-500/30">
            {outlet.rv_days_since == null
              ? "отзывов нет — работает ли, неизвестно"
              : `тишина ${ago(outlet.rv_days_since)} — возможно, закрыта`}
          </Pill>
        )}
        {outlet.rv_90d ? (
          <Pill className="border-[var(--border)] text-[var(--text-muted)]">
            {outlet.rv_90d} за 90 дней
          </Pill>
        ) : null}
        {outlet.photos_total ? (
          <Pill className="border-[var(--border)] text-[var(--text-muted)]">
            {outlet.photos_total} фото
          </Pill>
        ) : null}
      </div>

      {compl.length ? (
        <div className="mt-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {compl.map(([k, n]) => (
              <Pill key={k} className="bg-amber-500/10 text-amber-300 border-amber-500/30">
                {COMPLAINT_LABELS[k] ?? k}: {n}
              </Pill>
            ))}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-subtle)]">
            Разбор отзывов на 1–2 звезды, точность по категориям 0.4–0.8 — повод
            прочитать отзывы, а не доказанный факт.
          </div>
        </div>
      ) : null}

      {brands.length ? (
        <div className="mt-2 text-[12px] text-[var(--text-muted)] break-words">
          покупатели называют:{" "}
          {brands.map(([b, n]) => `${b} (${n})`).join(", ")}
        </div>
      ) : null}

      {quotes.length ? (
        <div className="mt-2 space-y-1">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)]">
            про NOVA
          </div>
          {quotes.map((t, i) => (
            <div
              key={i}
              className="text-[12px] text-[var(--text-muted)] border-l-2 border-[var(--border-strong)] pl-2 break-words"
            >
              {t}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const MOBILE_SORT: [SortKey, string][] = [
  ["priority", "Приоритет"],
  ["name", "Название"],
  ["district", "Район"],
  ["format", "Формат"],
  ["route_id", "Маршрут"],
  ["rating", "Рейтинг"],
  ["status", "Статус"],
  ["visits_count", "Визиты"],
  ["outlet_code", "Код"],
];

/** Строка таблицы для телефона: то же самое, но в две-три строки и без скролла вбок. */
function OutletCard({
  o,
  selected,
  onOpen,
}: {
  o: Outlet;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`w-full text-left px-4 py-3 transition-colors border-l-2 ${
        selected
          ? "bg-indigo-500/10 border-l-indigo-400"
          : "border-l-transparent active:bg-[var(--surface-2)]"
      }`}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium truncate">{o.name || "(без названия)"}</div>
          <div className="text-[var(--text-muted)] text-[13px] leading-snug line-clamp-2 mt-0.5">
            {o.address || "—"}
          </div>
        </div>
        {o.priority != null ? (
          <span
            className="shrink-0 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-muted)]"
            title="Приоритет"
          >
            {o.priority}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 mt-2">
        <Pill
          className={STATUS_BADGE[o.status] ?? "border-[var(--border)] text-[var(--text-muted)]"}
        >
          {STATUS_LABELS[o.status] ?? o.status}
        </Pill>
        {o.has_nova_2gis ? (
          <Pill className="bg-emerald-500/10 text-emerald-300 border-emerald-500/30">
            NOVA
          </Pill>
        ) : null}
        {o.is_24x7 ? (
          <Pill className="bg-sky-500/10 text-sky-300 border-sky-500/30">24/7</Pill>
        ) : null}
        {o.route_id ? (
          <Pill className="border-[var(--border)] text-[var(--text-muted)]">
            {o.route_id} · {o.route_order}
          </Pill>
        ) : null}
        {o.rv_alive ? null : (
          <Pill className="bg-rose-500/10 text-rose-300 border-rose-500/30">
            {o.rv_days_since == null ? "нет отзывов" : `тишина ${ago(o.rv_days_since)}`}
          </Pill>
        )}
        {o.rv_complaints_total ? (
          <Pill className="bg-amber-500/10 text-amber-300 border-amber-500/30">
            жалобы: {o.rv_complaints_total}
          </Pill>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-1.5 text-[12px] text-[var(--text-subtle)]">
        <span className="tabular-nums">{o.outlet_code}</span>
        {o.district ? <span>{o.district.replace(/\s*район$/i, "")}</span> : null}
        {o.format ? <span>{o.format}</span> : null}
        {o.rating ? (
          <span className="tabular-nums">
            ★ {o.rating}
            {o.reviews_count ? ` / ${o.reviews_count}` : ""}
          </span>
        ) : null}
        {o.rv_alive && o.rv_days_since != null ? (
          <span className="tabular-nums">отзыв {ago(o.rv_days_since)} назад</span>
        ) : null}
        {o.visits_count ? (
          <span className="tabular-nums">визитов: {o.visits_count}</span>
        ) : null}
      </div>
    </button>
  );
}

function Pill({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${className}`}
    >
      {children}
    </span>
  );
}

/** Сайт из 2GIS: схемы нет ни у одного адреса, а сам адрес бывает продублирован
    через ';' ('ispace.kz; ispace.kz'). Берём первый и достраиваем https —
    иначе браузер считает ссылку относительной и уводит внутрь платформы. */
function siteUrl(raw: string): string {
  const first = raw.split(";")[0].trim();
  return /^https?:\/\//i.test(first) ? first : `https://${first}`;
}

const CSV_COLS: [string, (o: Outlet) => string | number | null][] = [
  ["Код", (o) => o.outlet_code],
  ["Название", (o) => o.name],
  ["Адрес", (o) => o.address],
  ["Район", (o) => o.district],
  ["Формат", (o) => o.format],
  ["Маршрут", (o) => o.route_id],
  ["Шаг маршрута", (o) => o.route_order],
  ["NOVA в 2GIS", (o) => (o.has_nova_2gis ? "да" : "нет")],
  ["Часы", (o) => (o.is_24x7 ? "круглосуточно" : o.schedule_text)],
  ["Рейтинг", (o) => o.rating],
  ["Отзывов", (o) => o.reviews_count],
  ["Последний отзыв", (o) => o.rv_last],
  ["Дней с отзыва", (o) => o.rv_days_since],
  ["Отзывов за 90 дней", (o) => o.rv_90d],
  ["Живая", (o) => (o.rv_alive ? "да" : "нет")],
  ["Жалоб в отзывах", (o) => o.rv_complaints_total],
  [
    "Типы жалоб",
    (o) =>
      o.rv_complaints
        ? Object.entries(o.rv_complaints)
            .map(([k, n]) => `${COMPLAINT_LABELS[k] ?? k}: ${n}`)
            .join(", ")
        : null,
  ],
  ["Kaspi + живой магазин", (o) => (o.kaspi_offline ? "да" : "нет")],
  ["Продавец на Kaspi", (o) => o.kaspi_seller],
  ["Офферов на Kaspi", (o) => o.kaspi_offers],
  ["Офферов NOVA", (o) => o.nova_offers],
  ["Приоритет", (o) => o.priority],
  ["Статус", (o) => STATUS_LABELS[o.status] ?? o.status],
  ["Визитов", (o) => o.visits_count],
  ["Телефон", (o) => o.phone],
  ["Интернет-магазин", (o) => (o.website ? siteUrl(o.website) : null)],
  ["Instagram", (o) => o.instagram],
  ["Карточка 2GIS", (o) => o.gis_url],
];

/** То же, что CSV, но книгой Excel: числа остаются числами, а не текстом. */
function exportXlsx(rows: Outlet[]) {
  return downloadXlsx(
    "ir-outlets",
    "Точки",
    CSV_COLS.map(([header, value]) => ({ header, value })),
    rows,
  );
}

/** Выгрузка текущей выборки в том же порядке, что на экране. */
function exportCsv(rows: Outlet[]) {
  const esc = (v: string | number | null) => {
    const s = v == null ? "" : String(v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [
    CSV_COLS.map(([h]) => esc(h)).join(";"),
    ...rows.map((o) => CSV_COLS.map(([, get]) => esc(get(o))).join(";")),
  ].join("\r\n");
  // BOM — иначе Excel открывает кириллицу кракозябрами
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ir-outlets-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function Td({
  children,
  className = "",
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <td className={`px-3 py-2 ${className}`} title={title}>
      {children}
    </td>
  );
}
