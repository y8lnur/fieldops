"use client";

import { fmtDateTime } from "@/lib/format";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Download,
  FileSpreadsheet,
  Loader2,
  RotateCcw,
  Search,
} from "lucide-react";
import { api, ApiError, API_URL } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CHANNEL_COLORS } from "@/lib/channels";
import { WeekSelector } from "@/components/WeekSelector";
import { MultiSelect } from "@/components/MultiSelect";

type Week = {
  week_key: number;
  label: string;
  week_start: string;
  week_end: string;
};

type RecentWeeksOut = {
  weeks: Week[];
  default_week_key: number | null;
};

type PromoterStatusCell = {
  promoter_id: number;
  full_name: string;
  status: string;
  comment: string | null;
  set_by_email: string | null;
  set_at: string | null;
  auto?: boolean; // поставлено автоматически из отметок/заявок
};

type ShopCell = {
  shop_name: string;
  channel: string;
  region: string | null;
  city: string | null;
  type: string | null;
  store_grade: string | null;
  promoter_count: number;
  status: string;
  comment: string | null;
  set_by_user_id: number | null;
  set_by_email: string | null;
  set_at: string | null;
  is_imported: boolean;
  carried?: boolean; // статус перенесён с прошлой недели автоматически
  auto?: boolean; // статус посчитан из отметок/заявок промоутеров
  vacancy_streak_weeks: number;
  competitors: Record<string, number>;
  competitors_carried?: boolean; // цифры конкурентов перенесены автоматически
  promoters: PromoterStatusCell[];
};

// Статус магазина посчитан из отметок/заявок его промоутеров — РМ перепроверяет.
const AUTO_NOTE = "авто по отметкам и заявкам — проверьте";

/** Цифры конкурентов взяты с прошлой недели — никто их не подтверждал. */
function CarriedNote() {
  return (
    <div className="mt-1 text-[10px] text-amber-500">
      перенесено с прошлой недели — проверьте и исправьте, если изменилось
    </div>
  );
}

// Фиксированный список конкурентов (зеркалит backend COMPETITORS)
const COMPETITORS = ["SS", "Vivo", "Oppo", "Apple", "Huawei"] as const;

type ShopsOut = {
  week_key: number;
  can_edit: boolean;
  shops: ShopCell[];
};

type ClosedShop = {
  shop_name: string;
  channel: string;
  region: string | null;
  city: string | null;
  closed_week_key: number;
  set_by_email: string | null;
  set_at: string | null;
};

type ClosedShopsOut = {
  week_key: number;
  shops: ClosedShop[];
};

type RowState = "idle" | "saving" | "saved" | "error";

const STATUS_OPTIONS: { value: string; label: string; color: string }[] = [
  { value: "active", label: "Активен", color: "text-emerald-300" },
  { value: "vacancy", label: "Вакансия", color: "text-rose-300" },
  { value: "sick_leave", label: "Больничный", color: "text-amber-300" },
  { value: "vacation", label: "Отпуск", color: "text-sky-300" },
  { value: "absent", label: "Не работал", color: "text-orange-300" },
  { value: "closed", label: "Закрыт", color: "text-[var(--text-muted)]" },
  { value: "unknown", label: "—", color: "text-[var(--text-subtle)]" },
];

function statusColor(s: string): string {
  return STATUS_OPTIONS.find((o) => o.value === s)?.color ?? "text-[var(--text-subtle)]";
}

function weekLabel(wk: number): string {
  const y = Math.floor(wk / 100);
  const w = wk % 100;
  return `${y}-W${String(w).padStart(2, "0")}`;
}

export default function PromEditorPage() {
  const { user } = useAuth();
  const canAccess = user?.role === "admin" || user?.can_edit_promoter_status;

  const [weeks, setWeeks] = useState<Week[]>([]);
  const [selectedWeek, setSelectedWeek] = useState<number | null>(null);
  const [rows, setRows] = useState<ShopCell[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rowState, setRowState] = useState<Record<string, RowState>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});

  // Filters
  const DEFAULT_CHANNELS = ["MM", "TD", "SU", "EV"];
  const [search, setSearch] = useState("");
  const [channelFilter, setChannelFilter] = useState<string[]>(DEFAULT_CHANNELS);
  const [regionFilter, setRegionFilter] = useState<string[]>([]);
  const [cityFilter, setCityFilter] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [longVacancyOnly, setLongVacancyOnly] = useState(false);
  // По умолчанию прячем магазины без статуса (unknown / «—»).
  const [hideUnknown, setHideUnknown] = useState(true);

  // Закрытые магазины (скрыты со страницы) — для ручного возврата
  const [closedShops, setClosedShops] = useState<ClosedShop[]>([]);
  const [closedOpen, setClosedOpen] = useState(false);
  const [reopening, setReopening] = useState<Record<string, boolean>>({});

  // Load weeks once
  useEffect(() => {
    if (!canAccess) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const data = await api<RecentWeeksOut>("/api/prom-editor/recent-weeks");
        if (cancelled) return;
        setWeeks(data.weeks);
        setSelectedWeek(data.default_week_key);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof ApiError ? e.message : String(e));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canAccess]);

  // Load shops when week changes
  const reloadShops = useCallback(async (wk: number) => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<ShopsOut>(`/api/prom-editor/shops?week=${wk}`);
      setRows(data.shops);
      setRowState({});
      setRowError({});
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const reloadClosed = useCallback(async (wk: number) => {
    try {
      const data = await api<ClosedShopsOut>(
        `/api/prom-editor/closed?week=${wk}`,
      );
      setClosedShops(data.shops);
    } catch {
      setClosedShops([]);
    }
  }, []);

  useEffect(() => {
    if (selectedWeek != null) {
      void reloadShops(selectedWeek);
      void reloadClosed(selectedWeek);
    }
  }, [selectedWeek, reloadShops, reloadClosed]);

  const reopenShop = useCallback(
    async (shop: ClosedShop) => {
      const key = `${shop.shop_name}__${shop.channel}`;
      setReopening((p) => ({ ...p, [key]: true }));
      try {
        await api("/api/prom-editor/reopen", {
          method: "POST",
          body: { shop_name: shop.shop_name, channel: shop.channel },
        });
        setClosedShops((prev) =>
          prev.filter((s) => `${s.shop_name}__${s.channel}` !== key),
        );
        if (selectedWeek != null) void reloadShops(selectedWeek);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setReopening((p) => {
          const { [key]: _omit, ...rest } = p;
          return rest;
        });
      }
    },
    [selectedWeek, reloadShops],
  );

  // Available filter values derived from rows
  const channels = useMemo(
    () => Array.from(new Set(rows.map((r) => r.channel))).sort(),
    [rows],
  );
  const regionOptions = useMemo(
    () =>
      Array.from(
        new Set(rows.map((r) => r.region).filter((x): x is string => !!x)),
      ).sort((a, b) => a.localeCompare(b, "ru")),
    [rows],
  );
  const cityOptions = useMemo(() => {
    const scoped = regionFilter.length
      ? rows.filter((r) => r.region && regionFilter.includes(r.region))
      : rows;
    return Array.from(
      new Set(scoped.map((r) => r.city).filter((x): x is string => !!x)),
    ).sort((a, b) => a.localeCompare(b, "ru"));
  }, [rows, regionFilter]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (q) {
        const hay = `${r.shop_name} ${r.city ?? ""} ${r.region ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (channelFilter.length > 0 && !channelFilter.includes(r.channel)) return false;
      if (regionFilter.length > 0 && (!r.region || !regionFilter.includes(r.region))) return false;
      if (cityFilter.length > 0 && (!r.city || !cityFilter.includes(r.city))) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      if (hideUnknown && statusFilter !== "unknown" && r.status === "unknown")
        return false;
      if (longVacancyOnly && r.vacancy_streak_weeks < 3) return false;
      return true;
    });
  }, [rows, search, channelFilter, regionFilter, cityFilter, statusFilter, hideUnknown, longVacancyOnly]);

  // Per-row debounce timers
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const rowKey = (r: { shop_name: string; channel: string }) =>
    `${r.shop_name}__${r.channel}`;

  const saveRow = useCallback(
    (r: ShopCell) => {
      if (selectedWeek == null) return;
      const key = rowKey(r);
      setRowState((p) => ({ ...p, [key]: "saving" }));
      setRowError((p) => {
        const { [key]: _omit, ...rest } = p;
        return rest;
      });
      api<{ status: string; set_at: string; set_by_email: string }>(
        "/api/prom-editor/cell",
        {
          method: "PUT",
          body: {
            shop_name: r.shop_name,
            channel: r.channel,
            week_key: selectedWeek,
            promoter_count: r.promoter_count,
            status: r.status,
            comment: r.comment,
          },
        },
      )
        .then((resp) => {
          setRows((prev) =>
            prev.map((row) =>
              rowKey(row) === key
                ? {
                    ...row,
                    set_at: resp.set_at,
                    set_by_email: resp.set_by_email,
                    set_by_user_id: user?.id ?? row.set_by_user_id,
                    is_imported: false,
                    carried: false,
                    auto: false,
                  }
                : row,
            ),
          );
          setRowState((p) => ({ ...p, [key]: "saved" }));
          setTimeout(() => {
            setRowState((p) => {
              if (p[key] !== "saved") return p;
              const { [key]: _omit, ...rest } = p;
              return rest;
            });
          }, 1500);
        })
        .catch((e: unknown) => {
          setRowState((p) => ({ ...p, [key]: "error" }));
          setRowError((p) => ({
            ...p,
            [key]: e instanceof ApiError ? e.message : String(e),
          }));
        });
    },
    [selectedWeek, user?.id],
  );

  const scheduleSave = useCallback(
    (r: ShopCell) => {
      const key = rowKey(r);
      if (timers.current[key]) clearTimeout(timers.current[key]);
      timers.current[key] = setTimeout(() => {
        saveRow(r);
        delete timers.current[key];
      }, 700);
    },
    [saveRow],
  );

  const updateRow = useCallback(
    (key: string, patch: Partial<ShopCell>) => {
      setRows((prev) => {
        const next = prev.map((row) => {
          if (rowKey(row) !== key) return row;
          const merged = { ...row, ...patch };
          // Status active → count >=1; иначе count = 0
          if (merged.status === "active" && merged.promoter_count <= 0) {
            merged.promoter_count = 1;
          } else if (merged.status !== "active") {
            merged.promoter_count = 0;
          }
          scheduleSave(merged);
          return merged;
        });
        return next;
      });
    },
    [scheduleSave],
  );

  // ── Конкуренты: debounced save per (shop, competitor) ──────────────
  const compTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const saveCompetitor = useCallback(
    (r: ShopCell, competitor: string, count: number) => {
      if (selectedWeek == null) return;
      const key = rowKey(r);
      setRowState((p) => ({ ...p, [key]: "saving" }));
      setRowError((p) => {
        const { [key]: _omit, ...rest } = p;
        return rest;
      });
      api<{ status: string; set_at: string }>("/api/prom-editor/competitor", {
        method: "PUT",
        body: {
          shop_name: r.shop_name,
          channel: r.channel,
          week_key: selectedWeek,
          competitor,
          promoter_count: count,
        },
      })
        .then(() => {
          setRowState((p) => ({ ...p, [key]: "saved" }));
          setTimeout(() => {
            setRowState((p) => {
              if (p[key] !== "saved") return p;
              const { [key]: _omit, ...rest } = p;
              return rest;
            });
          }, 1500);
        })
        .catch((e: unknown) => {
          setRowState((p) => ({ ...p, [key]: "error" }));
          setRowError((p) => ({
            ...p,
            [key]: e instanceof ApiError ? e.message : String(e),
          }));
        });
    },
    [selectedWeek],
  );

  const updateCompetitor = useCallback(
    (key: string, competitor: string, rawCount: number) => {
      const count = Math.max(0, Math.min(20, Math.floor(rawCount) || 0));
      setRows((prev) =>
        prev.map((row) => {
          if (rowKey(row) !== key) return row;
          const competitors = { ...row.competitors };
          if (count <= 0) delete competitors[competitor];
          else competitors[competitor] = count;
          const ck = `${key}__${competitor}`;
          if (compTimers.current[ck]) clearTimeout(compTimers.current[ck]);
          compTimers.current[ck] = setTimeout(() => {
            saveCompetitor(row, competitor, count);
            delete compTimers.current[ck];
          }, 700);
          return { ...row, competitors, competitors_carried: false };
        }),
      );
    },
    [saveCompetitor],
  );

  // ── Per-promoter статус: сохраняем сразу при выборе ────────────────
  const setPromoterStatus = useCallback(
    (shopKey: string, promoterId: number, statusValue: string) => {
      setRows((prev) =>
        prev.map((row) => {
          if (rowKey(row) !== shopKey) return row;
          return {
            ...row,
            promoters: row.promoters.map((pr) =>
              pr.promoter_id === promoterId
                ? { ...pr, status: statusValue, auto: false }
                : pr,
            ),
          };
        }),
      );
      if (selectedWeek == null) return;
      const key = `p_${promoterId}`;
      setRowState((p) => ({ ...p, [key]: "saving" }));
      setRowError((p) => {
        const { [key]: _omit, ...rest } = p;
        return rest;
      });
      api("/api/prom-editor/promoter-cell", {
        method: "PUT",
        body: {
          promoter_id: promoterId,
          week_key: selectedWeek,
          status: statusValue,
        },
      })
        .then(() => {
          setRowState((p) => ({ ...p, [key]: "saved" }));
          setTimeout(() => {
            setRowState((p) => {
              if (p[key] !== "saved") return p;
              const { [key]: _omit, ...rest } = p;
              return rest;
            });
          }, 1500);
        })
        .catch((e: unknown) => {
          setRowState((p) => ({ ...p, [key]: "error" }));
          setRowError((p) => ({
            ...p,
            [key]: e instanceof ApiError ? e.message : String(e),
          }));
        });
    },
    [selectedWeek],
  );

  const exportXlsx = () => {
    if (selectedWeek == null) return;
    // Новый формат — одна неделя (выбранная), строка на магазин.
    const params = new URLSearchParams();
    params.set("weeks", String(selectedWeek));
    const url = `${API_URL}/api/prom-editor/export?${params.toString()}`;
    window.open(url, "_blank");
  };

  if (!user) return null;
  if (!canAccess) {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200">
        <div className="flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div>
            <div className="font-medium">Доступ запрещён</div>
            <div className="text-sm mt-1 text-amber-200/80">
              Эта страница доступна только администраторам и менеджерам с
              правом «Заполнение статусов промоутеров». Обратитесь к админу
              чтобы получить доступ.
            </div>
          </div>
        </div>
      </div>
    );
  }

  const selWeekObj = weeks.find((w) => w.week_key === selectedWeek);

  return (
    <div className="space-y-4 md:space-y-5">
      <header className="flex items-start md:items-end justify-between gap-3 md:gap-4 flex-wrap">
        <div className="min-w-0">
          <div className="text-[10px] md:text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            Manager
          </div>
          <h1 className="text-xl md:text-2xl font-semibold tracking-tight text-[var(--text)]">
            Заполнить статусы промоутеров
          </h1>
          <p className="hidden md:block text-sm text-[var(--text-subtle)] mt-1">
            Магазины в вашем скоупе. Изменения сохраняются автоматически.
            Эти данные используются на странице Productivity и в IHS-фильтре.
          </p>
          <p className="md:hidden text-xs text-[var(--text-subtle)] mt-1">
            Изменения сохраняются автоматически.
          </p>
        </div>
        <button
          onClick={exportXlsx}
          disabled={selectedWeek == null}
          className="inline-flex items-center gap-1.5 md:gap-2 rounded-lg bg-[var(--surface-3)] hover:bg-[var(--border-strong)] text-[var(--text)] text-xs md:text-sm font-medium px-2.5 md:px-3.5 py-1.5 md:py-2 disabled:opacity-50"
        >
          <Download size={14} className="md:hidden" />
          <Download size={16} className="hidden md:block" />
          <span className="hidden sm:inline">Выгрузить в</span> Excel
        </button>
      </header>

      <WeekSelector
        weeks={weeks}
        selectedWeek={selectedWeek}
        onSelect={setSelectedWeek}
      />

      {/* Закрытые магазины (скрыты со страницы) — ручной возврат */}
      {closedShops.length > 0 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)]">
          <button
            onClick={() => setClosedOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
          >
            <span className="flex items-center gap-2 text-sm font-medium text-[var(--text)]">
              <ChevronDown
                size={16}
                className={`text-[var(--text-subtle)] transition-transform ${
                  closedOpen ? "" : "-rotate-90"
                }`}
              />
              Закрытые магазины
              <span className="rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-xs text-[var(--text-subtle)]">
                {closedShops.length}
              </span>
            </span>
            <span className="hidden sm:inline text-xs text-[var(--text-subtle)]">
              скрыты со страницы — можно вернуть
            </span>
          </button>
          {closedOpen && (
            <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
              {closedShops.map((s) => {
                const key = `${s.shop_name}__${s.channel}`;
                const busy = !!reopening[key];
                return (
                  <li
                    key={key}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm text-[var(--text)]">
                        <span
                          className="mr-1.5 rounded px-1 py-0.5 text-[10px] font-medium text-white"
                          style={{ background: CHANNEL_COLORS[s.channel] }}
                        >
                          {s.channel}
                        </span>
                        {s.shop_name}
                      </div>
                      <div className="truncate text-xs text-[var(--text-subtle)]">
                        {[s.city, s.region].filter(Boolean).join(" · ")}
                        {s.set_by_email ? ` · закрыл ${s.set_by_email}` : ""}
                        {` · с ${weekLabel(s.closed_week_key)}`}
                      </div>
                    </div>
                    <button
                      onClick={() => reopenShop(s)}
                      disabled={busy}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--surface-3)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--border-strong)] disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <RotateCcw size={14} />
                      )}
                      Вернуть
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Filters */}
      <section className="flex flex-wrap items-center gap-2">
        <div className="relative w-full md:w-auto">
          <Search
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="поиск по магазину или городу"
            className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-sm pl-8 pr-3 py-2 w-full md:w-72 text-[var(--text)] placeholder:text-[var(--text-subtle)] focus:border-indigo-500 focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap gap-1 items-center">
          {channels.map((c) => {
            const active = channelFilter.includes(c);
            const bg = CHANNEL_COLORS[c];
            return (
              <button
                type="button"
                key={c}
                onClick={() =>
                  setChannelFilter((prev) =>
                    prev.includes(c)
                      ? prev.filter((x) => x !== c)
                      : [...prev, c],
                  )
                }
                className={`rounded-full px-2.5 py-1 text-xs font-medium border transition ${
                  active
                    ? "text-neutral-900 border-transparent"
                    : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
                style={active ? { backgroundColor: bg ?? "#e6e8eb" } : undefined}
              >
                {c}
              </button>
            );
          })}
        </div>
        <div className="min-w-[140px]">
          <MultiSelect
            label="Регион"
            options={regionOptions}
            selected={regionFilter}
            onChange={(v) => {
              setRegionFilter(v);
              setCityFilter((prev) => prev.filter((c) => cityOptions.includes(c)));
            }}
          />
        </div>
        <div className="min-w-[140px]">
          <MultiSelect
            label="Город"
            options={cityOptions}
            selected={cityFilter}
            onChange={setCityFilter}
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-sm px-3 py-2 text-[var(--text)]"
        >
          <option value="">все статусы</option>
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <label className="inline-flex items-center gap-1.5 text-xs md:text-sm text-[var(--text-muted)] cursor-pointer select-none ml-1">
          <input
            type="checkbox"
            checked={hideUnknown}
            onChange={(e) => setHideUnknown(e.target.checked)}
            className="accent-indigo-500"
          />
          <span className="hidden md:inline">Скрыть без статуса (—)</span>
          <span className="md:hidden">Без «—»</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-xs md:text-sm text-[var(--text-muted)] cursor-pointer select-none ml-1">
          <input
            type="checkbox"
            checked={longVacancyOnly}
            onChange={(e) => setLongVacancyOnly(e.target.checked)}
            className="accent-indigo-500"
          />
          <span className="hidden md:inline">Только длинные вакансии (3+ нед.)</span>
          <span className="md:hidden">3+ нед. вакансии</span>
        </label>
        <div className="md:ml-auto text-xs text-[var(--text-subtle)] w-full md:w-auto md:text-right">
          {filteredRows.length} из {rows.length} магазинов
        </div>
      </section>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {/* Table */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-sm text-[var(--text-subtle)]">
            <Loader2 size={14} className="animate-spin" />
            Загрузка…
          </div>
        ) : selWeekObj == null ? (
          <div className="text-center py-14 text-sm text-[var(--text-subtle)]">
            Выберите неделю
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="text-center py-14 text-sm text-[var(--text-subtle)]">
            {rows.length === 0
              ? "В вашем скоупе нет магазинов с промоутерами."
              : "Ничего не найдено по фильтрам."}
          </div>
        ) : (
          <>
          {/* Mobile cards */}
          <div className="md:hidden divide-y divide-[var(--border)]">
            {filteredRows.map((r) => {
              const k = rowKey(r);
              const st = rowState[k] ?? "idle";
              const hasVacancy = r.vacancy_streak_weeks >= 3;
              return (
                <div
                  key={k}
                  className={`px-3 py-3 ${
                    hasVacancy ? "bg-rose-950/15" : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-mono shrink-0"
                          style={{
                            backgroundColor:
                              CHANNEL_COLORS[r.channel] ?? "#262a33",
                            color: CHANNEL_COLORS[r.channel]
                              ? "#0f172a"
                              : "#cbd5e1",
                          }}
                        >
                          {r.channel}
                        </span>
                        <div className="font-medium text-[var(--text)] text-sm break-words">
                          {r.shop_name}
                        </div>
                      </div>
                      <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">
                        {r.city ?? "—"} · {r.region ?? "—"}
                      </div>
                      {hasVacancy && (
                        <span className="inline-flex items-center gap-1 mt-1 text-[10px] font-medium text-rose-300 bg-rose-500/15 border border-rose-500/30 rounded px-1.5 py-0.5">
                          <AlertTriangle size={10} />
                          Vacancy {r.vacancy_streak_weeks}W
                        </span>
                      )}
                    </div>
                    <SaveIndicator state={st} error={rowError[k]} />
                  </div>

                  <div className="grid grid-cols-[1fr_72px] gap-2">
                    <select
                      value={r.status}
                      onChange={(e) =>
                        updateRow(k, { status: e.target.value })
                      }
                      className={`rounded bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-2 py-2 ${statusColor(
                        r.status,
                      )}`}
                    >
                      {STATUS_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    <PromoterCountSelect
                      value={r.promoter_count}
                      disabled={r.status !== "active"}
                      onChange={(n) => updateRow(k, { promoter_count: n })}
                      className="w-full py-2"
                    />
                  </div>

                  <input
                    type="text"
                    value={r.comment ?? ""}
                    onChange={(e) =>
                      updateRow(k, { comment: e.target.value || null })
                    }
                    placeholder="комментарий"
                    className="w-full rounded bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-2 py-2 mt-2 text-[var(--text)] placeholder:text-[var(--text-subtle)]"
                  />

                  {r.promoters.length > 0 && (
                    <div className="mt-2">
                      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
                        Промоутеры — статус за неделю
                      </div>
                      <PromoterStatusList
                        promoters={r.promoters}
                        shopKey={k}
                        onChange={setPromoterStatus}
                        rowState={rowState}
                        rowError={rowError}
                      />
                    </div>
                  )}

                  <div className="mt-2">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
                      Промоутеры конкурентов
                    </div>
                    <CompetitorCells
                      competitors={r.competitors}
                      onChange={(c, n) => updateCompetitor(k, c, n)}
                      compact
                    />
                    {r.competitors_carried && <CarriedNote />}
                  </div>

                  <div className="text-[10px] mt-1.5">
                    {r.is_imported ? (
                      <span className="inline-flex items-center gap-1 text-[var(--text-subtle)]">
                        <FileSpreadsheet size={10} />
                        импорт из Excel
                      </span>
                    ) : r.auto ? (
                      <span className="text-amber-500">{AUTO_NOTE}</span>
                    ) : r.carried ? (
                      <span className="text-[var(--text-subtle)]">перенесено с прошлой недели автоматически</span>
                    ) : r.set_by_email ? (
                      <span className="text-[var(--text-subtle)]">
                        {r.set_by_email} · {fmtDateTime(r.set_at)}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="text-left px-4 py-3 font-medium">Магазин</th>
                  <th className="text-left px-3 py-3 font-medium">Канал</th>
                  <th className="text-left px-3 py-3 font-medium">Город / регион</th>
                  <th className="text-center px-3 py-3 font-medium">Кол-во</th>
                  <th className="text-left px-3 py-3 font-medium">Статус</th>
                  <th className="text-center px-3 py-3 font-medium">Конкуренты (пром.)</th>
                  <th className="text-left px-3 py-3 font-medium">Комментарий</th>
                  <th className="text-left px-3 py-3 font-medium">Кем</th>
                  <th className="text-right px-3 py-3 font-medium w-24"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {filteredRows.map((r) => {
                  const k = rowKey(r);
                  const st = rowState[k] ?? "idle";
                  const hasVacancy = r.vacancy_streak_weeks >= 3;
                  return (
                    <Fragment key={k}>
                    <tr
                      className={`transition-colors ${
                        hasVacancy
                          ? "bg-rose-950/15 hover:bg-rose-950/25"
                          : "hover:bg-[var(--surface-2)]"
                      }`}
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-[var(--text)]">
                          {r.shop_name}
                        </div>
                        {hasVacancy && (
                          <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] font-medium text-rose-300 bg-rose-500/15 border border-rose-500/30 rounded px-1.5 py-0.5">
                            <AlertTriangle size={10} />
                            Vacancy {r.vacancy_streak_weeks}W
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className="rounded px-1.5 py-0.5 text-[11px] font-mono"
                          style={{
                            backgroundColor:
                              CHANNEL_COLORS[r.channel] ?? "#262a33",
                            color: CHANNEL_COLORS[r.channel]
                              ? "#0f172a"
                              : "#cbd5e1",
                          }}
                        >
                          {r.channel}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="text-[var(--text)]">{r.city ?? "—"}</div>
                        <div className="text-[11px] text-[var(--text-subtle)]">
                          {r.region ?? "—"}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <PromoterCountSelect
                          value={r.promoter_count}
                          disabled={r.status !== "active"}
                          onChange={(n) => updateRow(k, { promoter_count: n })}
                          className="w-16 py-1"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          value={r.status}
                          onChange={(e) =>
                            updateRow(k, { status: e.target.value })
                          }
                          className={`rounded bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-2 py-1 ${statusColor(
                            r.status,
                          )}`}
                        >
                          {STATUS_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2.5">
                        <CompetitorCells
                          competitors={r.competitors}
                          onChange={(c, n) => updateCompetitor(k, c, n)}
                        />
                        {r.competitors_carried && <CarriedNote />}
                      </td>
                      <td className="px-3 py-2.5">
                        <input
                          type="text"
                          value={r.comment ?? ""}
                          onChange={(e) =>
                            updateRow(k, { comment: e.target.value || null })
                          }
                          placeholder="—"
                          className="w-56 rounded bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-2 py-1 text-[var(--text)] placeholder:text-[var(--text-subtle)]"
                        />
                      </td>
                      <td className="px-3 py-2.5 text-[11px]">
                        {r.is_imported ? (
                          <span className="inline-flex items-center gap-1 text-[var(--text-subtle)]">
                            <FileSpreadsheet size={11} />
                            Excel import
                          </span>
                        ) : r.auto ? (
                          <span className="text-amber-500">{AUTO_NOTE}</span>
                        ) : r.carried ? (
                          <span className="text-[var(--text-subtle)]">перенесено с прошлой недели автоматически</span>
                        ) : r.set_by_email ? (
                          <div>
                            <div className="text-[var(--text-muted)]">
                              {r.set_by_email}
                            </div>
                            <div className="text-[var(--text-subtle)]">
                              {fmtDateTime(r.set_at)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[var(--text-subtle)]">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <SaveIndicator
                          state={st}
                          error={rowError[k]}
                        />
                      </td>
                    </tr>
                    {r.promoters.length > 0 && (
                      <tr className={hasVacancy ? "bg-rose-950/15" : ""}>
                        <td colSpan={9} className="px-4 pb-3 pt-0">
                          <div className="flex items-start gap-2">
                            <span className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] shrink-0 mt-2">
                              Промоутеры
                            </span>
                            <PromoterStatusList
                              promoters={r.promoters}
                              shopKey={k}
                              onChange={setPromoterStatus}
                              rowState={rowState}
                              rowError={rowError}
                            />
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>
    </div>
  );
}

/** Список привязанных промоутеров магазина с выбором их недельного статуса. */
function PromoterStatusList({
  promoters,
  shopKey,
  onChange,
  rowState,
  rowError,
}: {
  promoters: PromoterStatusCell[];
  shopKey: string;
  onChange: (shopKey: string, promoterId: number, status: string) => void;
  rowState: Record<string, RowState>;
  rowError: Record<string, string>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {promoters.map((pr) => {
        const pk = `p_${pr.promoter_id}`;
        return (
          <div
            key={pr.promoter_id}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] pl-2 pr-1 py-1"
          >
            <span className="text-xs text-[var(--text)] max-w-[160px] truncate">
              {pr.full_name}
            </span>
            <select
              value={pr.status}
              onChange={(e) => onChange(shopKey, pr.promoter_id, e.target.value)}
              className={`rounded bg-[var(--surface)] border border-[var(--border-strong)] text-xs px-1.5 py-1 ${statusColor(
                pr.status,
              )}`}
            >
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {pr.auto && (
              <span
                className="text-[10px] text-amber-500 max-w-[220px] truncate"
                title={pr.comment ?? undefined}
              >
                {(pr.comment ?? "авто").replace(/^авто: /, "авто · ")}
              </span>
            )}
            <SaveIndicator state={rowState[pk] ?? "idle"} error={rowError[pk]} />
          </div>
        );
      })}
    </div>
  );
}

/**
 * Выбор количества промоутеров в магазине (1–3). Select вместо number-инпута:
 * на телефоне ручной ввод глючил — при стирании поле сбрасывалось в 1
 * (status active → count≥1), а дописанная цифра обрезалась до 3 по max,
 * из-за чего нельзя было поставить 2 (достижимы только 1 и 3).
 * Если значение вне 1–3 (легаси-импорт) — показываем его доп. опцией.
 */
function PromoterCountSelect({
  value,
  disabled,
  onChange,
  className = "",
}: {
  value: number;
  disabled: boolean;
  onChange: (n: number) => void;
  className?: string;
}) {
  const opts = [1, 2, 3];
  const showExtra = !disabled && value > 0 && !opts.includes(value);
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Number(e.target.value))}
      className={`rounded bg-[var(--surface-2)] border border-[var(--border-strong)] text-center text-sm text-[var(--text)] disabled:opacity-50 ${className}`}
    >
      {disabled && <option value={0}>0</option>}
      {showExtra && <option value={value}>{value}</option>}
      {opts.map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  );
}

/** Ряд из мини-инпутов по конкурентам (SS / Vivo / Oppo / Apple / Huawei). */
function CompetitorCells({
  competitors,
  onChange,
  compact = false,
}: {
  competitors: Record<string, number>;
  onChange: (competitor: string, count: number) => void;
  compact?: boolean;
}) {
  return (
    <div className={`flex items-center ${compact ? "gap-1.5 flex-wrap" : "gap-1"}`}>
      {COMPETITORS.map((c) => {
        const val = competitors[c] ?? 0;
        return (
          <label
            key={c}
            className="flex flex-col items-center"
            title={`${c}: промоутеров конкурента`}
          >
            <span className="text-[9px] uppercase tracking-wider text-[var(--text-subtle)] leading-none mb-0.5">
              {c}
            </span>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={20}
              value={val === 0 ? "" : val}
              placeholder="0"
              onChange={(e) => onChange(c, Number(e.target.value) || 0)}
              className={`w-9 rounded bg-[var(--surface-2)] border text-center text-xs py-1 text-[var(--text)] placeholder:text-[var(--text-subtle)] ${
                val > 0
                  ? "border-indigo-500/50"
                  : "border-[var(--border-strong)]"
              }`}
            />
          </label>
        );
      })}
    </div>
  );
}

function SaveIndicator({
  state,
  error,
}: {
  state: RowState;
  error?: string;
}) {
  if (state === "saving") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
        <Loader2 size={11} className="animate-spin" />
        сохраняем
      </span>
    );
  }
  if (state === "saved") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
        <Check size={11} />
        сохранено
      </span>
    );
  }
  if (state === "error") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] text-rose-300"
        title={error ?? "Ошибка"}
      >
        <AlertTriangle size={11} />
        ошибка
      </span>
    );
  }
  return null;
}

function fmtRange(start: string, end: string): string {
  const s = new Date(start);
  const e = new Date(end);
  const fmt = (d: Date) =>
    `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(
      2,
      "0",
    )}`;
  return `${fmt(s)}–${fmt(e)}`;
}

