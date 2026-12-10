"use client";

import { fmtDateTime } from "@/lib/format";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  FileSpreadsheet,
  Loader2,
  RotateCcw,
  Search,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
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

type IHSShopCell = {
  shop_name: string;
  channel: string;
  region: string | null;
  city: string | null;
  share_pct: number | null;
  comment: string | null;
  set_by_user_id: number | null;
  set_by_email: string | null;
  set_at: string | null;
  is_imported: boolean;
  is_manual: boolean;
  has_promoter: boolean;
};

type ShopsOut = {
  week_key: number;
  can_edit: boolean;
  shops: IHSShopCell[];
};

type RowState = "idle" | "saving" | "saved" | "error";

const ALL_CHANNELS = ["MM", "TD", "SU", "EV"];
const DEFAULT_CHANNELS = ["SU", "EV"]; // канал у которых ТОЛЬКО ручной ввод

export default function IHSEditorPage() {
  const { user } = useAuth();
  const canAccess = user?.role === "admin" || user?.can_edit_ihs;

  const [weeks, setWeeks] = useState<Week[]>([]);
  const [selectedWeek, setSelectedWeek] = useState<number | null>(null);
  const [rows, setRows] = useState<IHSShopCell[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rowState, setRowState] = useState<Record<string, RowState>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});

  // Filters
  const [search, setSearch] = useState("");
  const [channelFilter, setChannelFilter] = useState<string[]>(DEFAULT_CHANNELS);
  const [regionFilter, setRegionFilter] = useState<string[]>([]);
  const [cityFilter, setCityFilter] = useState<string[]>([]);
  const [hideEmptyOnly, setHideEmptyOnly] = useState(false);
  // По умолчанию показываем только магазины с промоутером.
  const [withPromoterOnly, setWithPromoterOnly] = useState(true);

  // Load weeks once
  useEffect(() => {
    if (!canAccess) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const data = await api<RecentWeeksOut>("/api/ihs-editor/recent-weeks");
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

  const reloadShops = useCallback(
    async (wk: number, chs: string[]) => {
      setLoading(true);
      setError(null);
      try {
        const chParam = chs.length > 0 ? `&channels=${chs.join(",")}` : "";
        const data = await api<ShopsOut>(
          `/api/ihs-editor/shops?week=${wk}${chParam}`,
        );
        setRows(data.shops);
        setRowState({});
        setRowError({});
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (selectedWeek != null) {
      void reloadShops(selectedWeek, channelFilter);
    }
  }, [selectedWeek, channelFilter, reloadShops]);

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
      if (regionFilter.length > 0 && (!r.region || !regionFilter.includes(r.region))) return false;
      if (cityFilter.length > 0 && (!r.city || !cityFilter.includes(r.city))) return false;
      if (hideEmptyOnly && r.share_pct != null) return false;
      if (withPromoterOnly && !r.has_promoter) return false;
      return true;
    });
  }, [rows, search, regionFilter, cityFilter, hideEmptyOnly, withPromoterOnly]);

  // Per-row debounce
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const rowKey = (r: { shop_name: string; channel: string }) =>
    `${r.shop_name}__${r.channel}`;

  const saveRow = useCallback(
    (r: IHSShopCell) => {
      if (selectedWeek == null) return;
      const key = rowKey(r);
      setRowState((p) => ({ ...p, [key]: "saving" }));
      setRowError((p) => {
        const { [key]: _omit, ...rest } = p;
        return rest;
      });
      api<IHSShopCell>("/api/ihs-editor/cell", {
        method: "PUT",
        body: {
          shop_name: r.shop_name,
          channel: r.channel,
          week_key: selectedWeek,
          share_pct: r.share_pct,
          comment: r.comment,
        },
      })
        .then((resp) => {
          setRows((prev) =>
            prev.map((row) =>
              rowKey(row) === key
                ? {
                    ...row,
                    set_at: resp.set_at,
                    set_by_email: resp.set_by_email,
                    set_by_user_id: resp.set_by_user_id,
                    is_imported: false,
                    is_manual: true,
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
    [selectedWeek],
  );

  const scheduleSave = useCallback(
    (r: IHSShopCell) => {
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
    (key: string, patch: Partial<IHSShopCell>) => {
      setRows((prev) => {
        const next = prev.map((row) => {
          if (rowKey(row) !== key) return row;
          const merged = { ...row, ...patch };
          scheduleSave(merged);
          return merged;
        });
        return next;
      });
    },
    [scheduleSave],
  );

  const resetCell = useCallback(
    async (r: IHSShopCell) => {
      if (selectedWeek == null) return;
      if (!confirm(`Удалить ручную правку для ${r.shop_name}?`)) return;
      const key = rowKey(r);
      try {
        await api("/api/ihs-editor/cell", {
          method: "DELETE",
          body: {
            shop_name: r.shop_name,
            channel: r.channel,
            week_key: selectedWeek,
          },
        });
        setRows((prev) =>
          prev.map((row) =>
            rowKey(row) === key
              ? {
                  ...row,
                  share_pct: null,
                  comment: null,
                  is_manual: false,
                  is_imported: false,
                  set_by_email: null,
                  set_by_user_id: null,
                  set_at: null,
                }
              : row,
          ),
        );
      } catch (e) {
        setRowError((p) => ({
          ...p,
          [key]: e instanceof ApiError ? e.message : String(e),
        }));
      }
    },
    [selectedWeek],
  );

  if (!user) return null;
  if (!canAccess) {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200">
        <div className="flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div>
            <div className="font-medium">Доступ запрещён</div>
            <div className="text-sm mt-1 text-amber-200/80">
              Эта страница доступна только администраторам и менеджерам с правом
              «Заполнение IHS вручную».
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 md:space-y-5">
      <header>
        <div className="text-[10px] md:text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
          Manager
        </div>
        <h1 className="text-xl md:text-2xl font-semibold tracking-tight text-[var(--text)]">
          IHS вручную
        </h1>
        <p className="hidden md:block text-sm text-[var(--text-subtle)] mt-1">
          Ручной ввод доли Nova (share_pct) для магазинов SU/EV — их партнёры
          IHS не выгружают. Для MM/TD можно переопределять импортированные значения.
          Изменения сохраняются автоматически.
        </p>
        <p className="md:hidden text-xs text-[var(--text-subtle)] mt-1">
          Автосохранение. % продаж Nova от общих продаж магазина.
        </p>
      </header>

      <WeekSelector
        weeks={weeks}
        selectedWeek={selectedWeek}
        onSelect={setSelectedWeek}
      />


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
          {ALL_CHANNELS.map((c) => {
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
        <label className="inline-flex items-center gap-1.5 text-xs md:text-sm text-[var(--text-muted)] cursor-pointer select-none ml-1">
          <input
            type="checkbox"
            checked={withPromoterOnly}
            onChange={(e) => setWithPromoterOnly(e.target.checked)}
            className="accent-indigo-500"
          />
          Только с промоутером
        </label>
        <label className="inline-flex items-center gap-1.5 text-xs md:text-sm text-[var(--text-muted)] cursor-pointer select-none ml-1">
          <input
            type="checkbox"
            checked={hideEmptyOnly}
            onChange={(e) => setHideEmptyOnly(e.target.checked)}
            className="accent-indigo-500"
          />
          Только незаполненные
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

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-sm text-[var(--text-subtle)]">
            <Loader2 size={14} className="animate-spin" />
            Загрузка…
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="text-center py-14 text-sm text-[var(--text-subtle)]">
            {rows.length === 0
              ? "В вашем скоупе нет магазинов с выбранными каналами."
              : "Ничего не найдено по фильтрам."}
          </div>
        ) : (
          <>
            {/* Mobile cards */}
            <div className="md:hidden divide-y divide-[var(--border)]">
              {filteredRows.map((r) => (
                <MobileCard
                  key={`${r.shop_name}__${r.channel}`}
                  r={r}
                  rk={`${r.shop_name}__${r.channel}`}
                  st={rowState[`${r.shop_name}__${r.channel}`] ?? "idle"}
                  err={rowError[`${r.shop_name}__${r.channel}`]}
                  onChange={updateRow}
                  onReset={() => resetCell(r)}
                />
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium">Магазин</th>
                    <th className="text-left px-3 py-3 font-medium">Канал</th>
                    <th className="text-left px-3 py-3 font-medium">Город / регион</th>
                    <th className="text-center px-3 py-3 font-medium">Share %</th>
                    <th className="text-left px-3 py-3 font-medium">Комментарий</th>
                    <th className="text-left px-3 py-3 font-medium">Источник</th>
                    <th className="text-right px-3 py-3 font-medium w-32"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredRows.map((r) => {
                    const k = `${r.shop_name}__${r.channel}`;
                    const st = rowState[k] ?? "idle";
                    return (
                      <tr key={k} className="hover:bg-[var(--surface-2)]">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-[var(--text)]">
                            {r.shop_name}
                          </div>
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
                          <PercentInput
                            value={r.share_pct}
                            onChange={(v) => updateRow(k, { share_pct: v })}
                          />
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
                              импорт ETL
                            </span>
                          ) : r.is_manual ? (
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
                          <div className="inline-flex items-center gap-1.5">
                            <SaveIndicator state={st} error={rowError[k]} />
                            {r.is_manual && (
                              <button
                                onClick={() => resetCell(r)}
                                className="p-1.5 rounded text-[var(--text-subtle)] hover:text-rose-300 hover:bg-rose-500/10"
                                title="Удалить ручную правку"
                              >
                                <RotateCcw size={12} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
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

function PercentInput({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  // value хранится 0..1, показываем как 0..100
  const [text, setText] = useState<string>(
    value == null ? "" : (value * 100).toFixed(1).replace(/\.0$/, ""),
  );
  useEffect(() => {
    setText(value == null ? "" : (value * 100).toFixed(1).replace(/\.0$/, ""));
  }, [value]);

  return (
    <div className="inline-flex items-center gap-1">
      <input
        type="text"
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          const t = e.target.value.replace(",", ".");
          setText(t);
          if (t.trim() === "") {
            onChange(null);
            return;
          }
          const n = parseFloat(t);
          if (!isNaN(n) && n >= 0 && n <= 100) {
            onChange(n / 100);
          }
        }}
        className="w-16 rounded bg-[var(--surface-2)] border border-[var(--border-strong)] text-center text-sm py-1 text-[var(--text)]"
      />
      <span className="text-xs text-[var(--text-subtle)]">%</span>
    </div>
  );
}

function MobileCard({
  r,
  rk,
  st,
  err,
  onChange,
  onReset,
}: {
  r: IHSShopCell;
  rk: string;
  st: RowState;
  err?: string;
  onChange: (k: string, patch: Partial<IHSShopCell>) => void;
  onReset: () => void;
}) {
  return (
    <div className="px-3 py-3">
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className="rounded px-1.5 py-0.5 text-[10px] font-mono shrink-0"
              style={{
                backgroundColor: CHANNEL_COLORS[r.channel] ?? "#262a33",
                color: CHANNEL_COLORS[r.channel] ? "#0f172a" : "#cbd5e1",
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
        </div>
        <SaveIndicator state={st} error={err} />
      </div>

      <div className="flex items-center gap-2">
        <PercentInput
          value={r.share_pct}
          onChange={(v) => onChange(rk, { share_pct: v })}
        />
        <input
          type="text"
          value={r.comment ?? ""}
          onChange={(e) => onChange(rk, { comment: e.target.value || null })}
          placeholder="комментарий"
          className="flex-1 rounded bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-2 py-1.5 text-[var(--text)] placeholder:text-[var(--text-subtle)]"
        />
        {r.is_manual && (
          <button
            onClick={onReset}
            className="p-1.5 rounded text-[var(--text-subtle)] hover:text-rose-300"
            title="Удалить правку"
          >
            <RotateCcw size={14} />
          </button>
        )}
      </div>

      <div className="text-[10px] mt-1.5">
        {r.is_imported ? (
          <span className="text-[var(--text-subtle)]">импорт из ETL</span>
        ) : r.is_manual ? (
          <span className="text-[var(--text-subtle)]">
            {r.set_by_email} · {fmtDateTime(r.set_at)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function SaveIndicator({ state, error }: { state: RowState; error?: string }) {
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

