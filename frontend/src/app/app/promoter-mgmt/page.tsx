"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  Loader2,
  MapPin,
  Pencil,
  RotateCcw,
  Store,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CHANNEL_COLORS } from "@/lib/channels";
import { MultiSelect } from "@/components/MultiSelect";
import { AvatarEdit } from "@/components/AvatarEdit";

type Scope = {
  is_admin: boolean;
  channels: string[];
  regions: string[];
  cities: string[];
  promoter_types: string[];
};

type Promoter = {
  id: number;
  full_name: string;
  email: string | null;
  phone: string | null;
  channel: string;
  promoter_type: string;
  is_active: boolean;
  weekly_dayoff: number | null;
  birth_date: string | null;
  hired_at: string | null;
  avatar_url: string | null;
  lms_region: string | null;
  lms_city: string | null;
  current_shop_id: number | null;
  current_shop_name: string | null;
  current_shop_city: string | null;
  needs_manual_match: boolean;
  has_account: boolean;
  roster_confirmed?: boolean;
};

type RosterRow = {
  region: string | null;
  city: string | null;
  active: number;
  confirmed: number;
  no_shop: number;
  no_account: number;
  blocked_since: number;
  added_since: number;
};

type ShopOption = {
  id: number;
  name: string;
  channel: string;
  region: string | null;
  city: string | null;
};

const DOW = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export default function PromoterMgmtPage() {
  const { user } = useAuth();
  const [scope, setScope] = useState<Scope | null>(null);
  const [rows, setRows] = useState<Promoter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [channelFilter, setChannelFilter] = useState<string[]>([]);
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [regionFilter, setRegionFilter] = useState<string[]>([]);
  const [cityFilter, setCityFilter] = useState<string[]>([]);
  const [shopFilter, setShopFilter] = useState<"" | "with" | "without">("");
  // «Сверка состава»: только не подтверждённые + прогресс по городам.
  const [onlyUnchecked, setOnlyUnchecked] = useState(false);
  const [roster, setRoster] = useState<{ since: string; rows: RosterRow[] } | null>(null);
  const [showProgress, setShowProgress] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Promoter | null>(null);
  const [reassigning, setReassigning] = useState<Promoter | null>(null);
  // Выданный доступ (логин/пароль/сообщение) — показываем один раз.
  const [access, setAccess] = useState<{ name: string; creds: Creds } | null>(null);

  const reload = useCallback(async () => {
    try {
      const [sc, ps] = await Promise.all([
        api<Scope>("/api/promoter-mgmt/scope"),
        api<Promoter[]>(
          `/api/promoter-mgmt/promoters${includeInactive ? "?include_inactive=true" : ""}`,
        ),
      ]);
      setScope(sc);
      setRows(ps);
      setError(null);
      api<{ since: string; rows: RosterRow[] }>("/api/promoter-mgmt/roster-progress")
        .then(setRoster)
        .catch(() => {});
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [includeInactive]);

  const toggleBlock = async (p: Promoter) => {
    setBusyId(p.id);
    setError(null);
    try {
      await api(`/api/promoter-mgmt/promoters/${p.id}/set-active`, {
        method: "POST",
        body: { is_active: !p.is_active },
      });
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const confirmPromoter = async (p: Promoter) => {
    setBusyId(p.id);
    setError(null);
    try {
      const upd = await api<Promoter>(`/api/promoter-mgmt/promoters/${p.id}/confirm`, { method: "POST" });
      setRows((rs) => rs.map((r) => (r.id === p.id ? { ...r, ...upd } : r)));
      api<{ since: string; rows: RosterRow[] }>("/api/promoter-mgmt/roster-progress").then(setRoster).catch(() => {});
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const giveAccess = async (p: Promoter) => {
    if (
      p.has_account &&
      !confirm(
        `Выдать «${p.full_name}» новый пароль?\n\nСтарый пароль перестанет работать.`,
      )
    )
      return;
    setBusyId(p.id);
    setError(null);
    try {
      const creds = await api<Creds>(`/api/promoter-mgmt/promoters/${p.id}/access`, { method: "POST" });
      setAccess({ name: p.full_name, creds });
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const removePromoter = async (p: Promoter) => {
    if (
      !confirm(
        `Удалить промоутера «${p.full_name}» безвозвратно?\n\n` +
          `Будут удалены его назначения и timesheet-данные, отметки уйдут в архив ` +
          `(их можно вернуть в «Чекины» → «Удалённые»). Вход будет отключён.\n\n` +
          `Если человек просто ушёл — используйте «Блок».`,
      )
    )
      return;
    setBusyId(p.id);
    setError(null);
    try {
      await api(`/api/promoter-mgmt/promoters/${p.id}`, { method: "DELETE" });
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  useEffect(() => {
    void reload();
  }, [reload]);

  const channelOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.channel))).sort(),
    [rows],
  );
  const regionOptions = useMemo(
    () =>
      Array.from(
        new Set(rows.map((r) => r.lms_region).filter((x): x is string => !!x)),
      ).sort((a, b) => a.localeCompare(b, "ru")),
    [rows],
  );
  const cityOf = (r: Promoter) => r.current_shop_city ?? r.lms_city;
  const cityOptions = useMemo(() => {
    const scoped = regionFilter.length
      ? rows.filter((r) => r.lms_region && regionFilter.includes(r.lms_region))
      : rows;
    return Array.from(
      new Set(scoped.map(cityOf).filter((x): x is string => !!x)),
    ).sort((a, b) => a.localeCompare(b, "ru"));
  }, [rows, regionFilter]);

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (ql && !r.full_name.toLowerCase().includes(ql)) return false;
      if (channelFilter.length && !channelFilter.includes(r.channel)) return false;
      if (typeFilter && r.promoter_type !== typeFilter) return false;
      if (regionFilter.length && (!r.lms_region || !regionFilter.includes(r.lms_region)))
        return false;
      if (cityFilter.length) {
        const c = cityOf(r);
        if (!c || !cityFilter.includes(c)) return false;
      }
      if (shopFilter === "with" && r.current_shop_id == null) return false;
      if (shopFilter === "without" && r.current_shop_id != null) return false;
      if (onlyUnchecked && (!r.is_active || r.roster_confirmed)) return false;
      return true;
    });
  }, [rows, q, channelFilter, typeFilter, regionFilter, cityFilter, shopFilter, onlyUnchecked]);

  const activeFilterCount =
    channelFilter.length +
    (typeFilter ? 1 : 0) +
    regionFilter.length +
    cityFilter.length +
    (shopFilter ? 1 : 0);

  if (!user) return null;

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            Управление
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
            Промоутеры
          </h1>
          <p className="text-sm text-[var(--text-subtle)] mt-1">
            {scope?.is_admin
              ? "Все промоутеры. Создание, перевод магазина и смена канала."
              : "Промоутеры вашего скоупа (каналы / регионы / города)."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          {scope?.is_admin && (
            <a href="/app/admin/promoters" title="Все промоутеры, включая уволенных, со служебными полями"
               className="inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] text-sm px-3.5 py-2.5 flex-1 sm:flex-none">
              Реестр (все поля)
            </a>
          )}
          <button
            onClick={() => setCreating(true)}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-3.5 py-2.5 shadow-sm flex-1 sm:flex-none"
          >
            <UserPlus size={16} />
            Добавить промоутера
          </button>
        </div>
      </header>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Поиск по имени…"
          inputMode="search"
          className="flex-1 min-w-[200px] sm:max-w-xs rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-base sm:text-sm text-[var(--text)]"
        />
        <span className="text-xs text-[var(--text-subtle)] whitespace-nowrap">
          {filtered.length} из {rows.length}
        </span>
        {activeFilterCount > 0 && (
          <button
            onClick={() => {
              setChannelFilter([]);
              setTypeFilter("");
              setRegionFilter([]);
              setCityFilter([]);
              setShopFilter("");
            }}
            className="inline-flex items-center gap-1 text-xs text-indigo-300 hover:text-indigo-200"
          >
            <X size={12} /> сбросить ({activeFilterCount})
          </button>
        )}
        <label className="ml-auto inline-flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(e) => setIncludeInactive(e.target.checked)}
            className="accent-indigo-500 w-4 h-4"
          />
          Показывать заблокированных
        </label>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {channelOptions.length > 1 &&
          channelOptions.map((c) => {
            const active = channelFilter.includes(c);
            return (
              <button
                type="button"
                key={c}
                onClick={() =>
                  setChannelFilter((prev) =>
                    prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c],
                  )
                }
                className={`rounded-full px-2.5 py-1 text-xs font-medium border transition ${
                  active
                    ? "text-neutral-900 border-transparent"
                    : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
                style={active ? { backgroundColor: CHANNEL_COLORS[c] ?? "#e6e8eb" } : undefined}
              >
                {c}
              </button>
            );
          })}
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 text-sm text-[var(--text)]"
        >
          <option value="">все типы</option>
          <option value="SMKT">SMKT</option>
          <option value="JMKT">JMKT</option>
        </select>
        <div className="min-w-[150px]">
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
        <div className="min-w-[150px]">
          <MultiSelect
            label="Город"
            options={cityOptions}
            selected={cityFilter}
            onChange={setCityFilter}
          />
        </div>
        <select
          value={shopFilter}
          onChange={(e) => setShopFilter(e.target.value as "" | "with" | "without")}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 text-sm text-[var(--text)]"
        >
          <option value="">магазин: любой</option>
          <option value="with">с магазином</option>
          <option value="without">без магазина</option>
        </select>
      </div>

      {roster && (() => {
        const tot = roster.rows.reduce(
          (a, r) => ({ active: a.active + r.active, confirmed: a.confirmed + r.confirmed,
                       blocked: a.blocked + r.blocked_since, added: a.added + r.added_since }),
          { active: 0, confirmed: 0, blocked: 0, added: 0 },
        );
        const pct = tot.active ? Math.round((tot.confirmed * 100) / tot.active) : 0;
        return (
          <section className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-[240px]">
                <div className="text-sm font-semibold text-[var(--text)]">
                  Сверка состава · подтверждено {tot.confirmed} из {tot.active} ({pct}%)
                </div>
                <div className="text-xs text-[var(--text-muted)] mt-0.5">
                  Пройдите своих промоутеров: работает — «Подтвердить», ушёл — «Блок», не тот магазин —
                  «Магазин», кого нет в списке — «+ Новый промоутер». С начала сверки: заблокировано {tot.blocked},
                  добавлено {tot.added}.
                </div>
                <div className="mt-2 h-1.5 rounded-full bg-[var(--surface-3)] overflow-hidden">
                  <div className="h-full bg-indigo-500" style={{ width: `${pct}%` }} />
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                <input type="checkbox" checked={onlyUnchecked} onChange={(e) => setOnlyUnchecked(e.target.checked)} />
                Только не сверенные
              </label>
              <button onClick={() => setShowProgress((v) => !v)} className="text-xs text-indigo-400 underline">
                {showProgress ? "Скрыть по городам" : "По городам"}
              </button>
            </div>
            {showProgress && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-[var(--text-subtle)] text-left">
                    <tr>
                      <th className="py-1">Регион</th><th>Город</th>
                      <th className="text-right">Активных</th><th className="text-right">Подтверждено</th>
                      <th className="text-right">Без магазина</th><th className="text-right">Без входа</th>
                      <th className="text-right">Заблок.</th><th className="text-right">Добавлено</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {roster.rows.map((r) => (
                      <tr key={`${r.region}-${r.city}`}>
                        <td className="py-1">{r.region ?? "—"}</td>
                        <td>{r.city ?? "—"}</td>
                        <td className="text-right">{r.active}</td>
                        <td className={`text-right ${r.confirmed === r.active && r.active ? "text-emerald-500" : ""}`}>
                          {r.confirmed}
                        </td>
                        <td className={`text-right ${r.no_shop ? "text-amber-400" : ""}`}>{r.no_shop}</td>
                        <td className={`text-right ${r.no_account ? "text-amber-400" : ""}`}>{r.no_account}</td>
                        <td className="text-right">{r.blocked_since}</td>
                        <td className="text-right">{r.added_since}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })()}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--text-subtle)]">
          <Loader2 size={14} className="animate-spin" />
          Загрузка…
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] text-center py-12 text-sm text-[var(--text-subtle)]">
          Промоутеров нет
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          {filtered.map((p) => (
            <div
              key={p.id}
              className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 ${
                p.is_active ? "" : "opacity-60"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                {p.has_account ? (
                  <AvatarEdit url={p.avatar_url} name={p.full_name} size={40}
                              uploadUrl={`/api/promoter-mgmt/promoters/${p.id}/avatar`} onChanged={() => void reload()} />
                ) : (
                  <AvatarEdit url={null} name={p.full_name} size={40} uploadUrl="" onChanged={() => {}} readOnly />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-[var(--text)] flex items-center gap-2 flex-wrap">
                    <span className="break-words">{p.full_name}</span>
                    {!p.is_active && (
                      <span className="rounded bg-rose-500/15 text-rose-300 px-1.5 py-0.5 text-[10px] uppercase tracking-wider">
                        заблокирован
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-0.5">
                    {p.phone || p.email || "—"}
                    {!p.has_account && (
                      <span className="ml-2 text-amber-400/80">нет учётки</span>
                    )}
                    {p.is_active && (
                      p.roster_confirmed ? (
                        <span className="ml-2 text-emerald-500">✓ сверен</span>
                      ) : (
                        <span className="ml-2 text-indigo-400">не сверен</span>
                      )
                    )}
                  </div>
                </div>
                </div>
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-mono text-neutral-900"
                  style={{ backgroundColor: CHANNEL_COLORS[p.channel] ?? "#9aa3ad" }}
                >
                  {p.channel}
                </span>
              </div>

              <div className="mt-3 flex items-start gap-1.5 text-sm">
                <Store size={15} className="text-[var(--text-subtle)] shrink-0 mt-0.5" />
                {p.current_shop_name ? (
                  <div className="min-w-0">
                    <div className="text-[var(--text)] break-words flex items-center gap-1">
                      {p.current_shop_name}
                      {p.needs_manual_match && (
                        <span className="text-amber-400" title="Не сматчен с реестром">
                          <MapPin size={12} />
                        </span>
                      )}
                    </div>
                    {p.current_shop_city && (
                      <div className="text-xs text-[var(--text-subtle)]">{p.current_shop_city}</div>
                    )}
                  </div>
                ) : (
                  <span className="text-[var(--text-subtle)] italic">нет магазина</span>
                )}
              </div>

              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-subtle)]">
                <span>Тип: <span className="text-[var(--text-muted)]">{p.promoter_type}</span></span>
                <span>
                  Выходной:{" "}
                  <span className="text-[var(--text-muted)]">
                    {p.weekly_dayoff != null ? DOW[p.weekly_dayoff] : "—"}
                  </span>
                </span>
                <span>
                  ДР:{" "}
                  <span className={p.birth_date ? "text-[var(--text-muted)]" : "text-amber-500"}>
                    {p.birth_date ? new Date(p.birth_date).toLocaleDateString("ru-RU") : "не указана"}
                  </span>
                </span>
                <span>
                  Принят:{" "}
                  <span className={p.hired_at ? "text-[var(--text-muted)]" : "text-amber-500"}>
                    {p.hired_at ? new Date(p.hired_at).toLocaleDateString("ru-RU") : "не указана"}
                  </span>
                </span>
              </div>

              <div className="mt-3 pt-3 border-t border-[var(--border)]">
                {busyId === p.id ? (
                  <div className="flex items-center gap-2 text-sm text-[var(--text-subtle)] py-1">
                    <Loader2 size={14} className="animate-spin" /> Сохраняем…
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {p.is_active && !p.roster_confirmed && (
                      <CardAction
                        onClick={() => void confirmPromoter(p)}
                        icon={Check}
                        label="Подтвердить"
                        tone="emerald"
                      />
                    )}
                    {p.is_active && (
                      <CardAction onClick={() => setReassigning(p)} icon={Store} label="Магазин" />
                    )}
                    <CardAction onClick={() => setEditing(p)} icon={Pencil} label="Изменить" />
                    {p.is_active && (
                      <CardAction onClick={() => void giveAccess(p)} icon={KeyRound} label="Доступ" />
                    )}
                    {p.is_active ? (
                      <CardAction
                        onClick={() => void toggleBlock(p)}
                        icon={Ban}
                        label="Блок"
                        tone="amber"
                      />
                    ) : (
                      <CardAction
                        onClick={() => void toggleBlock(p)}
                        icon={RotateCcw}
                        label="Разблок."
                        tone="emerald"
                      />
                    )}
                    {user?.role === "admin" && (
                      <CardAction
                        onClick={() => void removePromoter(p)}
                        icon={Trash2}
                        label="Удалить"
                        tone="rose"
                      />
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {creating && scope && (
        <CreateModal
          scope={scope}
          onClose={() => setCreating(false)}
          onSaved={(created) => {
            setCreating(false);
            if (created) setAccess(created);
            void reload();
          }}
        />
      )}
      {access && <AccessModal name={access.name} creds={access.creds} onClose={() => setAccess(null)} />}
      {editing && scope && (
        <EditModal
          promoter={editing}
          scope={scope}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}
      {reassigning && (
        <ReassignModal
          promoter={reassigning}
          onClose={() => setReassigning(null)}
          onSaved={() => {
            setReassigning(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function CardAction({
  onClick,
  icon: Icon,
  label,
  tone,
}: {
  onClick: () => void;
  icon: typeof Store;
  label: string;
  tone?: "amber" | "emerald" | "rose";
}) {
  const toneCls =
    tone === "amber"
      ? "text-amber-400 hover:bg-amber-500/10 border-amber-500/20"
      : tone === "emerald"
        ? "text-emerald-400 hover:bg-emerald-500/10 border-emerald-500/20"
        : tone === "rose"
          ? "text-rose-400 hover:bg-rose-500/10 border-rose-500/20"
          : "text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] border-[var(--border)]";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition ${toneCls}`}
    >
      <Icon size={15} /> {label}
    </button>
  );
}

// ─── Shop picker ────────────────────────────────────────────────────────

function ShopPicker({
  channel,
  value,
  onChange,
}: {
  channel: string | null;
  value: number | null;
  onChange: (id: number | null) => void;
}) {
  const [shops, setShops] = useState<ShopOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!channel) {
      setShops([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api<ShopOption[]>(`/api/promoter-mgmt/shops?channel=${encodeURIComponent(channel)}`)
      .then((r) => {
        if (!cancelled) setShops(r);
      })
      .catch(() => {
        if (!cancelled) setShops([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [channel]);

  const selected = shops.find((s) => s.id === value) ?? null;
  const labelOf = (s: ShopOption) => (s.city ? `${s.name} · ${s.city}` : s.name);
  const ql = query.trim().toLowerCase();
  const filtered = ql
    ? shops.filter(
        (s) =>
          s.name.toLowerCase().includes(ql) ||
          (s.city ?? "").toLowerCase().includes(ql),
      )
    : shops;

  const placeholder = !channel
    ? "сначала выберите канал"
    : loading
      ? "загрузка…"
      : shops.length === 0
        ? "нет магазинов в скоупе"
        : "поиск по названию…";

  return (
    <div className="relative">
      <input
        type="text"
        inputMode="search"
        disabled={!channel || loading}
        value={open ? query : selected ? labelOf(selected) : ""}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onFocus={() => {
          setOpen(true);
          setQuery("");
        }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        placeholder={placeholder}
        className="block w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-base text-[var(--text)] disabled:opacity-60"
      />
      {value != null && !open && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--text-subtle)] hover:text-[var(--text)]"
          title="Очистить"
        >
          <X size={15} />
        </button>
      )}
      {open && channel && (
        <ul className="absolute z-20 mt-1 w-full max-h-64 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-xl shadow-black/40">
          {filtered.length === 0 ? (
            <li className="px-3 py-2.5 text-sm text-[var(--text-subtle)]">Ничего не найдено</li>
          ) : (
            filtered.slice(0, 200).map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChange(s.id);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2.5 text-base hover:bg-[var(--surface-2)] ${
                    s.id === value ? "text-indigo-300" : "text-[var(--text)]"
                  }`}
                >
                  {s.name}
                  {s.city && (
                    <span className="text-[var(--text-subtle)] text-sm"> · {s.city}</span>
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

// ─── Modals ──────────────────────────────────────────────────────────────

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    // Пока окно открыто, страница под ним не прокручивается (на телефоне свайп
    // крутил фон, а само окно стояло на месте).
    // Прокручивается не body, а <main> из layout — блокируем его.
    const scroller = document.querySelector("main") ?? document.body;
    const prev = scroller.style.overflow;
    scroller.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      scroller.style.overflow = prev;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg max-h-[92dvh] overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch] rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl shadow-black/60">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <h2 className="text-base font-semibold text-[var(--text)]">{title}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
          >
            <X size={16} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">{label}</span>
      {children}
    </label>
  );
}

function Pills({
  options,
  value,
  onChange,
  colorMap,
}: {
  options: string[];
  value: string | null;
  onChange: (v: string) => void;
  colorMap?: Record<string, string>;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => {
        const active = value === opt;
        const bg = colorMap?.[opt];
        return (
          <button
            type="button"
            key={opt}
            onClick={() => onChange(opt)}
            className={`rounded-full px-3.5 py-2 text-sm font-medium border transition ${
              active
                ? "text-neutral-900 border-transparent"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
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

const inputCls =
  "block w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-base text-[var(--text)]";

function FormButtons({
  busy,
  label,
  onCancel,
}: {
  busy: boolean;
  label: string;
  onCancel: () => void;
}) {
  return (
    <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
      <button
        type="button"
        onClick={onCancel}
        className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
      >
        Отмена
      </button>
      <button
        type="submit"
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
        {label}
      </button>
    </div>
  );
}

function ErrorBox({ msg }: { msg: string | null }) {
  if (!msg) return null;
  return (
    <p className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
      {msg}
    </p>
  );
}

function CreateModal({
  scope,
  onClose,
  onSaved,
}: {
  scope: Scope;
  onClose: () => void;
  onSaved: (created: { name: string; creds: Creds } | null) => void;
}) {
  const [fullName, setFullName] = useState("");
  const [channel, setChannel] = useState<string | null>(
    scope.channels.length === 1 ? scope.channels[0] : null,
  );
  const [type, setType] = useState<string>("SMKT");
  const [shopId, setShopId] = useState<number | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [dayoff, setDayoff] = useState<string>("");
  const [birthDate, setBirthDate] = useState("");
  // Дата приёма — по умолчанию день добавления (годовщина в ленте считается от неё)
  const [hiredAt, setHiredAt] = useState(() => new Date().toLocaleDateString("sv-SE"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!channel || !shopId) {
      setError("Выберите канал и магазин");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ credentials?: Creds | null }>("/api/promoter-mgmt/promoters", {
        method: "POST",
        body: {
          full_name: fullName,
          channel,
          promoter_type: type,
          shop_id: shopId,
          phone: phone || null,
          email: email || null,
          weekly_dayoff: dayoff === "" ? null : Number(dayoff),
          birth_date: birthDate,
          hired_at: hiredAt || null,
        },
      });
      onSaved(res.credentials ? { name: fullName, creds: res.credentials } : null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Новый промоутер" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="ФИО">
          <input
            required
            minLength={2}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className={inputCls}
            placeholder="Имя Фамилия"
          />
        </Field>
        <Field label="Канал">
          <Pills
            options={scope.channels}
            value={channel}
            onChange={(v) => {
              setChannel(v);
              setShopId(null);
            }}
            colorMap={CHANNEL_COLORS}
          />
        </Field>
        <Field label="Тип">
          <Pills options={scope.promoter_types} value={type} onChange={setType} />
        </Field>
        <Field label="Магазин (в вашем скоупе)">
          <ShopPicker channel={channel} value={shopId} onChange={setShopId} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Телефон (логин для входа)">
            <input
              required
              minLength={10}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={inputCls}
              placeholder="+7…"
            />
          </Field>
          <Field label="Email">
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputCls}
              placeholder="необязательно"
            />
          </Field>
        </div>
        <Field label="Дата рождения — для поздравления в ленте">
          <input
            required
            type="date"
            min="1950-01-01"
            max={new Date().toISOString().slice(0, 10)}
            value={birthDate}
            onChange={(e) => setBirthDate(e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="Дата приёма — для поздравления с годовщиной">
          <input
            type="date"
            min="2015-01-01"
            value={hiredAt}
            onChange={(e) => setHiredAt(e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="Выходной день (необязательно)">
          <select
            value={dayoff}
            onChange={(e) => setDayoff(e.target.value)}
            className={inputCls}
          >
            <option value="">—</option>
            {DOW.map((d, i) => (
              <option key={i} value={i}>
                {d}
              </option>
            ))}
          </select>
        </Field>
        <p className="text-[11px] text-[var(--text-subtle)]">
          Учётку для входа в платформу создаёт администратор отдельно.
        </p>
        <ErrorBox msg={error} />
        <FormButtons busy={busy} label="Создать" onCancel={onClose} />
      </form>
    </Modal>
  );
}

function EditModal({
  promoter,
  scope,
  onClose,
  onSaved,
}: {
  promoter: Promoter;
  scope: Scope;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [fullName, setFullName] = useState(promoter.full_name);
  const [phone, setPhone] = useState(promoter.phone ?? "");
  const [email, setEmail] = useState(promoter.email ?? "");
  const [channel, setChannel] = useState<string>(promoter.channel);
  const [type, setType] = useState<string>(promoter.promoter_type);
  const [birthDate, setBirthDate] = useState(promoter.birth_date ?? "");
  const [hiredAt, setHiredAt] = useState(promoter.hired_at ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Гарантируем, что текущий канал есть в опциях (на случай если вне скоупа).
  const channelOpts = scope.channels.includes(promoter.channel)
    ? scope.channels
    : [promoter.channel, ...scope.channels];

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/promoter-mgmt/promoters/${promoter.id}`, {
        method: "PATCH",
        body: {
          full_name: fullName,
          phone: phone || null,
          email: email || null,
          channel,
          promoter_type: type,
          birth_date: birthDate || null,
          ...(hiredAt ? { hired_at: hiredAt } : {}),
        },
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Редактировать · ${promoter.full_name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="ФИО">
          <input
            required
            minLength={2}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className={inputCls}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Телефон">
            <input value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Email">
            <input value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
          </Field>
        </div>
        <Field label="Канал">
          <Pills options={channelOpts} value={channel} onChange={setChannel} colorMap={CHANNEL_COLORS} />
        </Field>
        {channel !== promoter.channel && promoter.current_shop_name && (
          <p className="text-[11px] text-amber-400/90">
            Канал отличается от канала текущего магазина «{promoter.current_shop_name}».
            После смены канала переведите промоутера в магазин нового канала.
          </p>
        )}
        <Field label="Тип">
          <Pills options={scope.promoter_types} value={type} onChange={setType} />
        </Field>
        <Field label="Дата рождения — для поздравления в ленте">
          <input
            type="date"
            min="1950-01-01"
            max={new Date().toISOString().slice(0, 10)}
            value={birthDate}
            onChange={(e) => setBirthDate(e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="Дата приёма — для поздравления с годовщиной">
          <input
            type="date"
            min="2015-01-01"
            value={hiredAt}
            onChange={(e) => setHiredAt(e.target.value)}
            className={inputCls}
          />
        </Field>
        <ErrorBox msg={error} />
        <FormButtons busy={busy} label="Сохранить" onCancel={onClose} />
      </form>
      <ScheduleEditor promoterId={promoter.id} />
    </Modal>
  );
}

/** Рабочий график промоутера с даты: часы на каждый день недели (стандарт — 11:00–19:00, выходной Ср). */
function ScheduleEditor({ promoterId }: { promoterId: number }) {
  type Hist = { id: number; valid_from: string; text: string; note: string | null; by_request: number | null };
  type Week = ([string, string] | null)[];
  type Out = { current: { text: string; why: string }; week: Week; history: Hist[] };
  const [d, setD] = useState<Out | null>(null);
  const [from, setFrom] = useState(new Date().toISOString().slice(0, 10));
  const [week, setWeek] = useState<Week>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => {
    api<Out>(`/api/promoter-mgmt/promoters/${promoterId}/schedule`)
      .then((r) => { setD(r); setWeek(r.week); }).catch((e) => setMsg(e.message));
  }, [promoterId]);
  useEffect(load, [load]);

  const setDay = (i: number, v: [string, string] | null) => setWeek((w) => w.map((x, k) => (k === i ? v : x)));
  const sameForAll = () => {
    const first = week.find((x) => x) ?? ["11:00", "19:00"];
    setWeek((w) => w.map((x) => (x ? [first[0], first[1]] : x)));
  };

  async function save() {
    const work = week.map((x, i) => [i, x] as const).filter(([, x]) => x) as [number, [string, string]][];
    if (!work.length) { setMsg("Нужен хотя бы один рабочий день"); return; }
    // Основные часы — самые частые; остальные дни уходят в day_hours.
    const freq = new Map<string, number>();
    for (const [, h] of work) freq.set(h.join("-"), (freq.get(h.join("-")) ?? 0) + 1);
    const [mainStart, mainEnd] = [...freq.entries()].sort((a, b) => b[1] - a[1])[0][0].split("-");
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ rechecked: number }>(`/api/promoter-mgmt/promoters/${promoterId}/schedule`, {
        method: "PUT",
        body: {
          valid_from: from, start_time: mainStart, end_time: mainEnd,
          days_off: week.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0),
          day_hours: Object.fromEntries(work.map(([i, h]) => [i, h])),
        },
      });
      setMsg(`Сохранено. Отметок пересчитано: ${r.rechecked}`);
      load();
    } catch (e) { setMsg(e instanceof ApiError ? e.message : String(e)); } finally { setBusy(false); }
  }
  async function remove(id: number) {
    try { await api(`/api/promoter-mgmt/promoters/${promoterId}/schedule/${id}`, { method: "DELETE" }); load(); }
    catch (e) { setMsg(e instanceof ApiError ? e.message : String(e)); }
  }

  return (
    <div className="mt-6 pt-4 border-t border-[var(--border)] space-y-3">
      <div className="text-sm font-semibold text-[var(--text)]">Рабочий график</div>
      {d && (
        <div className="text-sm text-[var(--text-muted)]">
          Сейчас: <span className="text-[var(--text)]">{d.current.text}</span> <span className="text-[var(--text-subtle)]">({d.current.why})</span>
        </div>
      )}
      <Field label="Новый график действует с">
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
      </Field>
      <div className="space-y-1.5">
        {week.map((h, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="w-7 text-sm font-medium text-[var(--text)]">{DOW[i]}</span>
            {h ? (
              <>
                <input type="time" value={h[0]} onChange={(e) => setDay(i, [e.target.value, h[1]])} className={`${inputCls} !w-28`} />
                <span className="text-[var(--text-subtle)]">–</span>
                <input type="time" value={h[1]} onChange={(e) => setDay(i, [h[0], e.target.value])} className={`${inputCls} !w-28`} />
              </>
            ) : (
              <span className="flex-1 text-sm text-[var(--text-subtle)]">выходной</span>
            )}
            <button type="button" onClick={() => setDay(i, h ? null : ["11:00", "19:00"])}
                    className={`ml-auto rounded-lg px-2.5 py-1 text-xs ${h ? "bg-[var(--surface-2)] text-[var(--text-muted)]" : "bg-indigo-500/15 text-indigo-400"}`}>
              {h ? "сделать выходным" : "рабочий"}
            </button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={sameForAll}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-muted)]">Одинаково во все рабочие дни</button>
        <button type="button" onClick={() => void save()} disabled={busy}
                className="rounded-lg bg-indigo-500 text-white px-4 py-1.5 text-sm disabled:opacity-50">{busy ? "Сохраняем…" : "Сохранить график"}</button>
      </div>
      {msg && <div className="text-xs text-[var(--text-muted)]">{msg}</div>}
      {d && d.history.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs text-[var(--text-subtle)]">История графиков</div>
          {d.history.map((hh) => (
            <div key={hh.id} className="flex items-center gap-2 text-xs">
              <span className="text-[var(--text-muted)]">с {new Date(hh.valid_from).toLocaleDateString("ru-RU")}:</span>
              <span className="text-[var(--text)] flex-1">{hh.text}{hh.by_request ? ` · заявка №${hh.by_request}` : ""}</span>
              <button type="button" onClick={() => void remove(hh.id)} className="text-red-400">удалить</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ReassignModal({
  promoter,
  onClose,
  onSaved,
}: {
  promoter: Promoter;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [shopId, setShopId] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!shopId) {
      setError("Выберите магазин");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/promoter-mgmt/promoters/${promoter.id}/reassign`, {
        method: "POST",
        body: { shop_id: shopId, note: note || null },
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Магазин · ${promoter.full_name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="text-sm text-[var(--text-muted)]">
          Текущий магазин:{" "}
          <span className="text-[var(--text)]">
            {promoter.current_shop_name ?? "нет"}
          </span>
        </div>
        <Field label={`Новый магазин (канал ${promoter.channel})`}>
          <ShopPicker channel={promoter.channel} value={shopId} onChange={setShopId} />
        </Field>
        <Field label="Комментарий (необязательно)">
          <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </Field>
        <ErrorBox msg={error} />
        <FormButtons busy={busy} label="Перевести" onCancel={onClose} />
      </form>
    </Modal>
  );
}


type Creds = { login: string; password: string; message: string };

/** Доступ для входа: пароль виден только сейчас — скопировать и отправить промоутеру. */
function AccessModal({ name, creds, onClose }: { name: string; creds: Creds; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(creds.message);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Modal title={`Доступ для входа · ${name}`} onClose={onClose}>
      <div className="space-y-3">
        <div className="grid grid-cols-[80px_1fr] gap-y-1 text-sm">
          <span className="text-[var(--text-subtle)]">Логин</span>
          <span className="font-mono text-[var(--text)]">{creds.login}</span>
          <span className="text-[var(--text-subtle)]">Пароль</span>
          <span className="font-mono text-[var(--text)]">{creds.password}</span>
        </div>
        <textarea
          readOnly
          value={creds.message}
          rows={7}
          className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-xs p-2 text-[var(--text)]"
        />
        <div className="text-[11px] text-amber-400">
          Пароль показывается один раз. Если потеряется — нажмите «Доступ» ещё раз, будет выдан новый.
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void copy()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-2 text-sm"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "Скопировано" : "Скопировать сообщение"}
          </button>
          <button onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)]">
            Готово
          </button>
        </div>
      </div>
    </Modal>
  );
}
