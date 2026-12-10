"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Banknote,
  ChevronDown,
  Download,
  Loader2,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import { api, API_URL, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { SortableTh } from "@/components/SortableTh";
import { useSort } from "@/lib/useSort";

// ─── types (mirror backend bonus_admin.py) ──────────────────────────────

type BonusRow = {
  promoter_id: number;
  full_name: string;
  channel: string;
  region: string | null;
  city: string | null;
  shop_name: string | null;
  grade: string | null;
  status: string;
  base_total_kzt: number;
  shop_base_kzt: number;
  share_count: number;
  kpi_pct: number | null;
  coefficient: number;
  kpi_available: boolean;
  total_kzt: number;
  unrated_units: number;
  pending_units: number;
  notes: string[];
};

type BonusTotals = {
  promoters: number;
  with_bonus: number;
  base_sum_kzt: number;
  total_sum_kzt: number;
};

type BonusListOut = {
  year_month: string | null;
  available_months: string[];
  rows: BonusRow[];
  totals: BonusTotals;
};

type BonusLine = {
  device_short: string;
  category: string | null;
  units: number;
  rate_kzt: number;
  sum_kzt: number;
  price: number | null;
  source: string;
};
type KpiComponent = { actual: number; target: number; ach: number | null };
type KpiBreakdown = {
  so: KpiComponent;
  keymodel: KpiComponent;
  n600: KpiComponent;
  n600lite: KpiComponent;
  n400z9d: KpiComponent | null;
  w_so: number;
  w_keymodel: number;
  w_n600: number;
  w_n600lite: number;
  w_n400z9d: number;
  // Схема с октября 2026: показатели и веса зависят от типа магазина
  components?: SeriesComponent[];
  kpi_group_label?: string | null;
};
type SeriesComponent = {
  key: string;
  label: string;
  weight: number;
  actual: number;
  target: number;
  ach: number | null;
};
type PendingCategory = {
  key: string;
  label: string;
  rate_hint: string;
  units: number;
};
type KpiWeek = {
  week_key: number;
  label: string;
  so: KpiComponent;
  n600: KpiComponent;
  n600lite: KpiComponent;
  n400z9d: KpiComponent | null;
  overall_pct: number | null;
  worked: boolean;
};
type WeekBase = {
  week_key: number;
  label: string;
  base_kzt: number;
  worked: boolean;
};
type BonusDetail = {
  status: string;
  grade_used: string | null;
  shop_name: string | null;
  total_kzt: number;
  base_total_kzt: number;
  shop_base_kzt: number;
  promoter_share_count: number;
  kpi_pct: number | null;
  coefficient: number;
  kpi_available: boolean;
  kpi_breakdown: KpiBreakdown | null;
  kpi_weeks: KpiWeek[];
  week_base: WeekBase[];
  unrated_units: number;
  pending_categories: PendingCategory[];
  notes: string[];
  lines: BonusLine[];
};

// ─── helpers ─────────────────────────────────────────────────────────────

const kzt = (n: number) =>
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(
    Math.round(n),
  );
const fmt = (n: number) => new Intl.NumberFormat("ru-RU").format(n);

const STATUS_META: Record<string, { label: string; cls: string }> = {
  ok: { label: "OK", cls: "bg-emerald-500/15 text-emerald-300" },
  no_assignment: { label: "Нет магазина", cls: "bg-amber-500/15 text-amber-300" },
  no_grade: { label: "Нет грейда", cls: "bg-amber-500/15 text-amber-300" },
  no_grid: { label: "Нет сетки", cls: "bg-neutral-500/15 text-neutral-300" },
  no_sales: { label: "Нет продаж", cls: "bg-neutral-500/15 text-neutral-400" },
  not_smkt: { label: "Не SMKT", cls: "bg-neutral-500/15 text-neutral-400" },
};

function StatusBadge({ status }: { status: string }) {
  const m = STATUS_META[status] ?? {
    label: status,
    cls: "bg-neutral-500/15 text-neutral-400",
  };
  return (
    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${m.cls}`}>
      {m.label}
    </span>
  );
}

function kpiColor(pct: number | null): string {
  if (pct == null) return "text-[var(--text-subtle)]";
  if (pct < 70) return "text-rose-400";
  if (pct < 100) return "text-amber-400";
  return "text-emerald-400";
}

function coefColor(c: number): string {
  if (c === 0) return "text-rose-400";
  if (c > 1) return "text-emerald-400";
  return "text-[var(--text-muted)]";
}

const monthLabel = (ym: string) => {
  const [y, m] = ym.split("-");
  const names = [
    "Янв", "Фев", "Мар", "Апр", "Май", "Июн",
    "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек",
  ];
  return `${names[Number(m) - 1] ?? m} ${y}`;
};

// ─── page ────────────────────────────────────────────────────────────────

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "", label: "Все" },
  { value: "ok", label: "OK" },
  { value: "no_assignment", label: "Нет магазина" },
  { value: "no_grade", label: "Нет грейда" },
  { value: "no_sales", label: "Нет продаж" },
];

export default function PromoterBonusesPage() {
  const { user } = useAuth();
  const [data, setData] = useState<BonusListOut | null>(null);
  const [ym, setYm] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  const load = useCallback(
    async (monthArg?: string) => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        const month = monthArg ?? ym;
        if (month) qs.set("year_month", month);
        const d = await api<BonusListOut>(
          `/api/admin/promoter-bonuses${qs.toString() ? "?" + qs : ""}`,
        );
        setData(d);
        if (!month && d.year_month) setYm(d.year_month);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [ym],
  );

  useEffect(() => {
    void load();
    // первый заход — без месяца, бэк отдаст последний доступный
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onMonth = (m: string) => {
    setYm(m);
    void load(m);
  };

  const filtered = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.rows.filter((r) => {
      if (statusFilter && r.status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.full_name.toLowerCase().includes(q) ||
        (r.shop_name ?? "").toLowerCase().includes(q) ||
        (r.region ?? "").toLowerCase().includes(q)
      );
    });
  }, [data, search, statusFilter]);

  const { rows: sorted, sort } = useSort<BonusRow, keyof BonusRow & string>(
    filtered,
    "total_kzt",
    "desc",
  );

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

  const totals = data?.totals;

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            Admin
          </div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">
            Бонусы промоутеров
          </h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Оценка месячного бонуса по каждому SMKT-промоутеру — та же логика, что
            промоутер видит у себя на scorecard. База × KPI-коэффициент.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={ym}
            onChange={(e) => onMonth(e.target.value)}
            className="rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)]"
          >
            {(data?.available_months ?? []).map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
            {(!data || data.available_months.length === 0) && (
              <option value="">—</option>
            )}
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
          <button
            onClick={() => {
              const qs = ym ? `?year_month=${ym}` : "";
              window.open(
                `${API_URL}/api/admin/promoter-bonuses/export${qs}`,
                "_blank",
              );
            }}
            disabled={!data || data.available_months.length === 0}
            title="Выгрузить полный расчёт в Excel: сводка, детализация по моделям, KPI по неделям"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/50 bg-emerald-600/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-600/25 disabled:opacity-50"
          >
            <Download size={13} />
            Excel
          </button>
        </div>
      </header>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {/* KPI summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 lg:gap-4">
        <KpiCard
          icon={Users}
          tone="indigo"
          title="Промоутеров"
          value={totals ? fmt(totals.promoters) : "—"}
          subtitle="активных SMKT"
        />
        <KpiCard
          icon={Banknote}
          tone="emerald"
          title="С бонусом"
          value={totals ? fmt(totals.with_bonus) : "—"}
          subtitle="итог > 0"
        />
        <KpiCard
          icon={Banknote}
          tone="amber"
          title="Σ База"
          value={totals ? kzt(totals.base_sum_kzt) : "—"}
          subtitle="₸ до коэффициента"
        />
        <KpiCard
          icon={Banknote}
          tone="rose"
          title="Σ Итог"
          value={totals ? kzt(totals.total_sum_kzt) : "—"}
          subtitle="₸ к выплате"
        />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px] max-w-md">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск: промоутер, магазин, регион…"
            className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm pl-9 pr-3 py-1.5 text-[var(--text)] placeholder:text-[var(--text-subtle)]"
          />
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {STATUS_FILTERS.map((f) => {
            const active = statusFilter === f.value;
            return (
              <button
                key={f.value}
                onClick={() => setStatusFilter(f.value)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
                  active
                    ? "border-indigo-500 bg-indigo-500/15 text-indigo-200"
                    : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Table */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
              <tr>
                <th className="px-3 py-3 w-8" />
                <SortableTh field="full_name" sort={sort}>Промоутер</SortableTh>
                <SortableTh field="shop_name" sort={sort}>Магазин</SortableTh>
                <SortableTh field="region" sort={sort}>Регион</SortableTh>
                <SortableTh field="grade" sort={sort}>Грейд</SortableTh>
                <SortableTh field="base_total_kzt" sort={sort} align="right">База ₸</SortableTh>
                <SortableTh field="kpi_pct" sort={sort} align="right">KPI %</SortableTh>
                <SortableTh field="coefficient" sort={sort} align="right">Coef</SortableTh>
                <SortableTh field="total_kzt" sort={sort} align="right">Итог ₸</SortableTh>
                <SortableTh field="status" sort={sort}>Статус</SortableTh>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]/60">
              {sorted.map((r) => (
                <BonusTableRow key={r.promoter_id} row={r} ym={ym} />
              ))}
              {sorted.length === 0 && !loading && (
                <tr>
                  <td
                    colSpan={10}
                    className="px-5 py-8 text-center text-sm text-[var(--text-subtle)]"
                  >
                    Нет данных
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {data && (
        <p className="text-xs text-[var(--text-subtle)]">
          Показано {fmt(sorted.length)} из {fmt(data.rows.length)}. Делится база
          между несколькими промиками поровну; KPI — по продажам магазина. Цифры
          совпадают с тем, что промоутер видит на своём scorecard.
        </p>
      )}
    </div>
  );
}

// ─── row with lazy-loaded detail ─────────────────────────────────────────

function BonusTableRow({ row, ym }: { row: BonusRow; ym: string }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<BonusDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const toggle = useCallback(async () => {
    const next = !open;
    setOpen(next);
    if (next && !detail && !loading) {
      setLoading(true);
      setErr(null);
      try {
        const qs = ym ? `?year_month=${ym}` : "";
        const d = await api<BonusDetail>(
          `/api/admin/promoter-bonuses/${row.promoter_id}${qs}`,
        );
        setDetail(d);
      } catch (e) {
        setErr(e instanceof ApiError ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    }
  }, [open, detail, loading, row.promoter_id, ym]);

  return (
    <>
      <tr
        className="hover:bg-[var(--surface-2)] cursor-pointer"
        onClick={() => void toggle()}
      >
        <td className="px-3 py-2 text-[var(--text-subtle)]">
          <ChevronDown
            size={14}
            className={`transition ${open ? "rotate-180 text-indigo-400" : ""}`}
          />
        </td>
        <td className="px-5 py-2 font-medium text-[var(--text)] whitespace-nowrap">
          {row.full_name}
          <span className="ml-1.5 text-[10px] text-[var(--text-subtle)] uppercase">
            {row.channel}
          </span>
        </td>
        <td className="px-5 py-2 text-[var(--text-muted)] max-w-[18rem] truncate">
          {row.shop_name ?? "—"}
          {row.share_count > 1 && (
            <span className="ml-1.5 rounded bg-indigo-500/15 text-indigo-300 px-1 text-[10px]">
              ÷{row.share_count}
            </span>
          )}
        </td>
        <td className="px-5 py-2 text-[var(--text-muted)] whitespace-nowrap">
          {row.region ?? "—"}
        </td>
        <td className="px-5 py-2 text-[var(--text-muted)]">{row.grade ?? "—"}</td>
        <td className="px-5 py-2 text-right tabular-nums text-[var(--text)]">
          {kzt(row.base_total_kzt)}
        </td>
        <td
          className={`px-5 py-2 text-right tabular-nums ${kpiColor(row.kpi_pct)}`}
        >
          {row.kpi_available && row.kpi_pct != null
            ? `${row.kpi_pct.toFixed(0)}%`
            : "—"}
        </td>
        <td
          className={`px-5 py-2 text-right tabular-nums ${coefColor(row.coefficient)}`}
        >
          {row.kpi_available ? `×${row.coefficient.toFixed(1)}` : "—"}
        </td>
        <td className="px-5 py-2 text-right tabular-nums font-semibold text-[var(--text)]">
          {kzt(row.total_kzt)}
        </td>
        <td className="px-5 py-2">
          <StatusBadge status={row.status} />
        </td>
      </tr>
      {open && (
        <tr className="bg-[var(--surface-2)]/40">
          <td colSpan={10} className="px-5 py-4">
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-[var(--text-subtle)]">
                <Loader2 size={14} className="animate-spin" /> Загрузка разбора…
              </div>
            ) : err ? (
              <div className="text-sm text-rose-300">{err}</div>
            ) : detail ? (
              <BonusDetailBlock detail={detail} />
            ) : null}
          </td>
        </tr>
      )}
    </>
  );
}

function BonusDetailBlock({ detail }: { detail: BonusDetail }) {
  const b = detail.kpi_breakdown;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* База по моделям */}
      <div>
        <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
          База по моделям{" "}
          {detail.promoter_share_count > 1 && (
            <span className="text-indigo-300 normal-case">
              (магазин ÷{detail.promoter_share_count}; ниже — полная база магазина)
            </span>
          )}
        </div>
        {detail.lines.length === 0 ? (
          <div className="text-sm text-[var(--text-subtle)]">Нет оплачиваемых продаж</div>
        ) : (
          <div className="rounded-lg border border-[var(--border)] overflow-hidden">
            <table className="min-w-full text-xs">
              <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="text-left px-3 py-1.5 font-medium">Модель</th>
                  <th className="text-right px-3 py-1.5 font-medium">Шт</th>
                  <th className="text-right px-3 py-1.5 font-medium">Ставка ₸</th>
                  <th className="text-right px-3 py-1.5 font-medium">Сумма ₸</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]/50">
                {detail.lines.map((ln) => (
                  <tr key={ln.device_short}>
                    <td className="px-3 py-1.5 text-[var(--text)]">
                      {ln.device_short}
                      {ln.source === "reference" && (
                        <span
                          className="ml-1 text-[9px] text-amber-400"
                          title="Использована reference-ставка из сетки (нет промо-цены)"
                        >
                          ref
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
                      {fmt(ln.units)}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
                      {kzt(ln.rate_kzt)}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text)]">
                      {kzt(ln.sum_kzt)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-[var(--surface-2)] border-t border-[var(--border)]">
                <tr className="font-semibold">
                  <td className="px-3 py-1.5 text-[var(--text-muted)]" colSpan={3}>
                    База магазина
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text)]">
                    {kzt(detail.shop_base_kzt)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {detail.pending_categories.length > 0 && (
          <div className="mt-2 text-[11px] text-[var(--text-subtle)]">
            Скоро в бонусе (ставки не утверждены):{" "}
            {detail.pending_categories
              .map((p) => `${p.label} — ${fmt(p.units)} шт (${p.rate_hint})`)
              .join("; ")}
          </div>
        )}
        {detail.unrated_units > 0 && (
          <div className="mt-1 text-[11px] text-[var(--text-subtle)]">
            Без ставки (не в бонусе): {fmt(detail.unrated_units)} шт.
          </div>
        )}
      </div>

      {/* KPI + пометки */}
      <div className="space-y-3">
        <div>
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
            KPI — коэффициент к базе
          </div>
          {!detail.kpi_available || !b ? (
            <div className="text-sm text-[var(--text-subtle)]">
              Таргетов за месяц нет — коэффициент 1.0 (показана только база).
            </div>
          ) : (
            <div className="rounded-lg border border-[var(--border)] p-3 space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-[var(--text-muted)]">Общий KPI</span>
                <span className={`font-semibold ${kpiColor(detail.kpi_pct)}`}>
                  {detail.kpi_pct != null ? `${detail.kpi_pct.toFixed(1)}%` : "—"}
                  <span className={`ml-2 ${coefColor(detail.coefficient)}`}>
                    → ×{detail.coefficient.toFixed(1)}
                  </span>
                </span>
              </div>
              {(b.components?.length ?? 0) > 0 ? (
                <>
                  {b.kpi_group_label && (
                    <div className="text-[11px] text-[var(--text-subtle)]">
                      {b.kpi_group_label} · показатель &lt; 70% → в KPI 0, KPI &lt; 70% → бонус 0
                    </div>
                  )}
                  {b.components!.map((x) => (
                    <KpiBar
                      key={x.key}
                      label={`${x.label} (вес ${Math.round(x.weight * 100)}%)`}
                      c={{ actual: x.actual, target: x.target, ach: x.ach }}
                    />
                  ))}
                </>
              ) : (
              <>
              <KpiBar
                label={`SO / TTL TC (вес ${Math.round(b.w_so * 100)}%)`}
                c={b.so}
              />
              {b.w_n400z9d > 0 ? (
                <>
                  <KpiBar
                    label={`N600 (вес ${Math.round(b.w_n600 * 100)}%)`}
                    c={b.n600}
                  />
                  <KpiBar
                    label={`N600 lite (вес ${Math.round(b.w_n600lite * 100)}%)`}
                    c={b.n600lite}
                  />
                  {b.n400z9d && (
                    <KpiBar
                      label={`N400/Z9d (вес ${Math.round(b.w_n400z9d * 100)}%)`}
                      c={b.n400z9d}
                    />
                  )}
                </>
              ) : (
                <KpiBar
                  label={`Key Model N600+lite (вес ${Math.round(b.w_keymodel * 100)}%)`}
                  c={b.keymodel}
                />
              )}
              </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between rounded-lg bg-[var(--surface-2)] px-3 py-2">
          <span className="text-sm text-[var(--text-muted)]">Итог к выплате</span>
          <span className="text-lg font-semibold tabular-nums text-[var(--text)]">
            {kzt(detail.total_kzt)} ₸
          </span>
        </div>

        {detail.notes.length > 0 && (
          <ul className="space-y-1">
            {detail.notes.map((n, i) => (
              <li
                key={i}
                className="text-[11px] text-[var(--text-subtle)] flex gap-1.5"
              >
                <span className="text-[var(--text-muted)]">•</span>
                {n}
              </li>
            ))}
          </ul>
        )}
      </div>
      </div>

      <WeeklyBreakdown detail={detail} />
    </div>
  );
}

function WeeklyBreakdown({ detail }: { detail: BonusDetail }) {
  const weeks = useMemo(() => {
    const map = new Map<
      number,
      { label: string; worked: boolean; base: number | null; kpi: KpiWeek | null }
    >();
    for (const wb of detail.week_base) {
      map.set(wb.week_key, {
        label: wb.label,
        worked: wb.worked,
        base: wb.base_kzt,
        kpi: null,
      });
    }
    for (const kw of detail.kpi_weeks) {
      const e = map.get(kw.week_key);
      if (e) e.kpi = kw;
      else
        map.set(kw.week_key, {
          label: kw.label,
          worked: kw.worked,
          base: null,
          kpi: kw,
        });
    }
    return [...map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([week_key, v]) => ({ week_key, ...v }));
  }, [detail]);

  const v2 = (detail.kpi_breakdown?.w_n400z9d ?? 0) > 0;

  if (weeks.length === 0) return null;
  const baseTotal = detail.week_base.reduce((s, w) => s + w.base_kzt, 0);

  return (
    <div>
      <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
        Разбивка по неделям
      </div>
      <div className="rounded-lg border border-[var(--border)] overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] uppercase tracking-wider text-[10px]">
            <tr>
              <th className="text-left px-3 py-1.5 font-medium">Неделя</th>
              <th className="text-right px-3 py-1.5 font-medium">База ₸</th>
              <th className="text-right px-3 py-1.5 font-medium">
                {v2 ? "TTL TC факт/тарг" : "SO факт/тарг"}
              </th>
              <th className="text-right px-3 py-1.5 font-medium">N600</th>
              <th className="text-right px-3 py-1.5 font-medium">N600 lite</th>
              {v2 && (
                <th className="text-right px-3 py-1.5 font-medium">N400/Z9d</th>
              )}
              <th className="text-right px-3 py-1.5 font-medium">Общий %</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]/50">
            {weeks.map((w) => (
              <tr key={w.week_key} className={w.worked ? "" : "opacity-50"}>
                <td className="px-3 py-1.5 text-[var(--text)] whitespace-nowrap">
                  {w.label}
                  {!w.worked && (
                    <span className="ml-1.5 rounded bg-amber-500/15 text-amber-300 px-1 text-[9px]">
                      не работал
                    </span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text)]">
                  {w.base != null ? kzt(w.base) : "—"}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
                  <WeekCell c={w.kpi?.so} />
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
                  <WeekCell c={w.kpi?.n600} />
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
                  <WeekCell c={w.kpi?.n600lite} />
                </td>
                {v2 && (
                  <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)]">
                    <WeekCell c={w.kpi?.n400z9d ?? undefined} />
                  </td>
                )}
                <td
                  className={`px-3 py-1.5 text-right tabular-nums ${kpiColor(
                    w.kpi?.overall_pct ?? null,
                  )}`}
                >
                  {w.kpi?.overall_pct != null
                    ? `${w.kpi.overall_pct.toFixed(0)}%`
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-[var(--surface-2)] border-t border-[var(--border)]">
            <tr className="font-semibold">
              <td className="px-3 py-1.5 text-[var(--text-muted)]">Итого база</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text)]">
                {kzt(baseTotal)}
              </td>
              <td
                colSpan={v2 ? 5 : 4}
                className="px-3 py-1.5 text-right text-[10px] font-normal text-[var(--text-subtle)]"
              >
                {detail.kpi_available
                  ? `× коэф. ${detail.coefficient.toFixed(1)} (KPI на месяц)`
                  : "коэф. 1.0"}{" "}
                → итог {kzt(detail.total_kzt)} ₸
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function WeekCell({ c }: { c?: KpiComponent }) {
  if (!c) return <span className="text-[var(--text-subtle)]">—</span>;
  return (
    <span>
      {fmt(Math.round(c.actual))}
      <span className="text-[var(--text-subtle)]">
        /{fmt(Math.round(c.target))}
      </span>
    </span>
  );
}

function KpiBar({ label, c }: { label: string; c: KpiComponent }) {
  const pct = c.ach != null ? Math.round(c.ach * 100) : null;
  const width = pct != null ? Math.min(100, pct) : 0;
  const barColor =
    pct == null
      ? "bg-neutral-500"
      : pct < 70
        ? "bg-rose-500"
        : pct < 100
          ? "bg-amber-500"
          : "bg-emerald-500";
  return (
    <div className="text-xs">
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <span className="text-[var(--text-muted)]">{label}</span>
        <span className="tabular-nums text-[var(--text-subtle)]">
          {fmt(Math.round(c.actual))} / {fmt(Math.round(c.target))}
          <span
            className={`ml-1.5 font-medium ${
              pct == null
                ? "text-[var(--text-subtle)]"
                : pct < 70
                  ? "text-rose-400"
                  : pct < 100
                    ? "text-amber-400"
                    : "text-emerald-400"
            }`}
          >
            {pct != null ? `${pct}%` : "—"}
          </span>
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-[var(--surface-2)] overflow-hidden">
        <div className={`h-full ${barColor}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

// ─── KPI card ────────────────────────────────────────────────────────────

const TONE_BG: Record<string, string> = {
  indigo: "bg-indigo-500/10 text-indigo-400",
  rose: "bg-rose-500/10 text-rose-400",
  emerald: "bg-emerald-500/10 text-emerald-400",
  amber: "bg-amber-500/10 text-amber-400",
};

function KpiCard({
  icon: Icon,
  tone,
  title,
  value,
  subtitle,
}: {
  icon: typeof Banknote;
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
          <Icon size={15} />
        </div>
      </div>
      <div className="mt-2 lg:mt-3 text-lg lg:text-2xl font-semibold tabular-nums tracking-tight text-[var(--text)]">
        {value}
      </div>
      {subtitle && (
        <div className="text-[10px] lg:text-xs text-[var(--text-subtle)] mt-1">
          {subtitle}
        </div>
      )}
    </div>
  );
}
