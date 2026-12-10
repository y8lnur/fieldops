"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Loader2,
  MapPin,
  Pencil,
  Search,
  Upload as UploadIcon,
  UserPlus,
  UserX,
  X,
} from "lucide-react";
import { api, ApiError, API_URL } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CHANNEL_COLORS } from "@/lib/channels";

type Promoter = {
  id: number;
  lms_id: number;
  full_name: string;
  email: string | null;
  phone: string | null;
  channel: string;
  promoter_type: "SMKT" | "JMKT";
  lms_region: string | null;
  lms_city: string | null;
  hired_at: string | null;
  fired_at: string | null;
  is_active: boolean;
  weekly_dayoff: number | null;
  current_shop_id: number | null;
  current_shop_name: string | null;
  current_shop_city: string | null;
  needs_manual_match: boolean;
  user_id: number | null;
  has_account: boolean;
  account_login: string | null;
};

type CreateUserResult = {
  promoter_id: number;
  user_id: number;
  login: string;
  password: string;
  full_name: string;
  created: boolean;
};

type BulkCreateResult = {
  created: CreateUserResult[];
  skipped: { promoter_id: number; full_name?: string; reason: string }[];
};

type ImportRow = {
  promoter_id: number;
  promoter_name: string;
  shop_id: number;
  shop_name: string;
  channel: string;
};
type ImportUnmatched = {
  row_index: number;
  lms_id: number | null;
  promoter_name: string | null;
  shop_label: string | null;
  channel: string | null;
  reason: string;
};
type ImportResult = {
  rows_total: number;
  created: ImportRow[];
  skipped_existing: number;
  moved: number;
  unmatched: ImportUnmatched[];
};

type ShopOption = { id: number; name: string; channel: string; city: string | null };

const CHANNELS = ["MM", "SU", "TD", "EV", "DNS"] as const;
const TYPES = ["SMKT", "JMKT"] as const;

export default function AdminPromotersPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Promoter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterCh, setFilterCh] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<"SMKT" | "JMKT" | null>(null);
  const [onlyUnmatched, setOnlyUnmatched] = useState(false);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [editing, setEditing] = useState<Promoter | null>(null);
  const [reassigning, setReassigning] = useState<Promoter | null>(null);
  const [accountResult, setAccountResult] = useState<CreateUserResult | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkCreateResult | null>(null);
  const [busyAccountId, setBusyAccountId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  const handleImport = async (file: File) => {
    setImportBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file, file.name);
      const res = await fetch(
        `${API_URL}/api/admin/promoters/_/import-assignments`,
        { method: "POST", credentials: "include", body: fd },
      );
      if (!res.ok) {
        const t = await res.text();
        throw new Error(`HTTP ${res.status}: ${t.slice(0, 400)}`);
      }
      const data: ImportResult = await res.json();
      setImportResult(data);
      await reload();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setImportBusy(false);
    }
  };

  const handleCreateAccount = async (p: Promoter) => {
    setBusyAccountId(p.id);
    try {
      const res = await api<CreateUserResult>(
        `/api/admin/promoters/${p.id}/create-user`,
        { method: "POST" },
      );
      setAccountResult(res);
      await reload();
    } catch (e) {
      alert(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleResetPassword = async (p: Promoter) => {
    if (!window.confirm(
      `Сбросить пароль для «${p.full_name}»? Старый перестанет работать.`,
    )) return;
    setBusyAccountId(p.id);
    try {
      const res = await api<CreateUserResult>(
        `/api/admin/promoters/${p.id}/reset-password`,
        { method: "POST" },
      );
      setAccountResult(res);
    } catch (e) {
      alert(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleBulkCreate = async () => {
    const withoutAcc = rows.filter((r) => !r.has_account && r.is_active).length;
    if (withoutAcc === 0) {
      alert("Все активные промоутеры уже имеют учётки.");
      return;
    }
    if (!window.confirm(
      `Создать учётки для ${withoutAcc} активных промоутеров без учётки? ` +
      `Пароли будут показаны один раз — обязательно скопируй или скачай.`,
    )) return;
    setBulkBusy(true);
    try {
      const res = await api<BulkCreateResult>(
        "/api/admin/promoters/_/bulk-create-users",
        { method: "POST", body: { only_active: true } },
      );
      setBulkResult(res);
      await reload();
    } catch (e) {
      alert(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBulkBusy(false);
    }
  };

  const reload = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filterCh) qs.set("channel", filterCh);
      if (filterType) qs.set("promoter_type", filterType);
      if (onlyUnmatched) qs.set("only_unmatched", "true");
      if (includeInactive) qs.set("include_inactive", "true");
      const data = await api<Promoter[]>(
        `/api/admin/promoters${qs.toString() ? "?" + qs.toString() : ""}`
      );
      setRows(data);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterCh, filterType, onlyUnmatched, includeInactive]);

  const filtered = useMemo(() => {
    if (!search) return rows;
    const s = search.toLowerCase();
    return rows.filter(
      (r) =>
        r.full_name.toLowerCase().includes(s) ||
        (r.email && r.email.toLowerCase().includes(s)) ||
        (r.current_shop_name && r.current_shop_name.toLowerCase().includes(s))
    );
  }, [rows, search]);

  const summary = useMemo(() => {
    const byCh: Record<string, number> = {};
    const byType: Record<string, number> = {};
    let unmatched = 0;
    rows.forEach((r) => {
      byCh[r.channel] = (byCh[r.channel] || 0) + 1;
      byType[r.promoter_type] = (byType[r.promoter_type] || 0) + 1;
      if (r.needs_manual_match) unmatched++;
    });
    return { total: rows.length, byCh, byType, unmatched };
  }, [rows]);

  if (!user) return null;

  const withoutAccCount = rows.filter((r) => !r.has_account && r.is_active).length;

  return (
    <div className="space-y-5">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Admin</div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
            Promoters
          </h1>
          <p className="text-sm text-[var(--text-subtle)] mt-1">
            Реестр промоутеров из LMS · {summary.total}
            {summary.unmatched > 0 && (
              <>
                {" · "}
                <span className="text-amber-400">
                  {summary.unmatched} без точного магазина
                </span>
              </>
            )}
            {withoutAccCount > 0 && (
              <>
                {" · "}
                <span className="text-sky-300">
                  {withoutAccCount} без учётки
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[#464c58] text-xs font-medium text-[var(--text)] px-3 py-2 cursor-pointer">
            {importBusy ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <UploadIcon size={13} />
            )}
            Импорт назначений
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              disabled={importBusy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImport(f);
                e.target.value = "";
              }}
            />
          </label>
          {withoutAccCount > 0 && (
            <button
              onClick={handleBulkCreate}
              disabled={bulkBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3 py-2 disabled:opacity-50"
            >
              {bulkBusy ? <Loader2 size={13} className="animate-spin" /> : <UserPlus size={13} />}
              Создать учётки всем ({withoutAccCount})
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {/* Filters */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-20">
            Channel
          </span>
          <button
            onClick={() => setFilterCh(null)}
            className={pill(filterCh === null)}
          >
            Все
          </button>
          {CHANNELS.map((c) => (
            <button
              key={c}
              onClick={() => setFilterCh(c === filterCh ? null : c)}
              className={pill(filterCh === c)}
              style={
                filterCh === c
                  ? { backgroundColor: CHANNEL_COLORS[c], color: "#0f172a" }
                  : undefined
              }
            >
              {c} {summary.byCh[c] ? `(${summary.byCh[c]})` : ""}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-20">
            Type
          </span>
          <button
            onClick={() => setFilterType(null)}
            className={pill(filterType === null)}
          >
            Все
          </button>
          {TYPES.map((t) => (
            <button
              key={t}
              onClick={() => setFilterType(t === filterType ? null : t)}
              className={pill(filterType === t)}
            >
              {t} {summary.byType[t] ? `(${summary.byType[t]})` : ""}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--border)]">
          <div className="flex items-center gap-2 flex-1 min-w-[240px]">
            <Search size={14} className="text-[var(--text-subtle)]" />
            <input
              type="text"
              placeholder="ФИО, email, магазин..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="flex-1 bg-transparent text-sm text-[var(--text)] outline-none placeholder:text-[var(--text-subtle)]"
            />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
            <input
              type="checkbox"
              checked={onlyUnmatched}
              onChange={(e) => setOnlyUnmatched(e.target.checked)}
            />
            Только без магазина
          </label>
          <label className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => setIncludeInactive(e.target.checked)}
            />
            Показывать уволенных
          </label>
        </div>
      </section>

      {/* Table */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--text-subtle)]">
            <Loader2 size={14} className="animate-spin" />
            Загрузка...
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-12 text-sm text-[var(--text-subtle)]">
            Промоутеров не найдено
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">ФИО</th>
                  <th className="text-left px-5 py-3 font-medium">Ch / Type</th>
                  <th className="text-left px-5 py-3 font-medium">Регион</th>
                  <th className="text-left px-5 py-3 font-medium">Магазин</th>
                  <th className="text-left px-5 py-3 font-medium">Статус</th>
                  <th className="text-left px-5 py-3 font-medium">Учётка</th>
                  <th className="text-right px-5 py-3 font-medium">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-[var(--surface-2)]">
                    <td className="px-5 py-3 max-w-[18rem]">
                      <div className="font-medium text-[var(--text)] truncate">
                        {p.full_name}
                      </div>
                      <div className="text-[10px] text-[var(--text-subtle)] truncate">
                        {p.email ?? "—"}
                      </div>
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="rounded px-1.5 py-0.5 text-[11px] font-mono text-neutral-900"
                          style={{ backgroundColor: CHANNEL_COLORS[p.channel] ?? "#9aa3ad" }}
                        >
                          {p.channel}
                        </span>
                        <TypeBadge type={p.promoter_type} />
                      </div>
                    </td>
                    <td className="px-5 py-3 text-[var(--text-muted)] text-xs">
                      {[p.lms_region, p.lms_city].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="px-5 py-3 max-w-[20rem]">
                      {p.needs_manual_match ? (
                        <div className="flex items-center gap-1.5">
                          <AlertTriangle size={12} className="text-amber-400 shrink-0" />
                          <span className="text-xs text-amber-300 truncate">
                            {p.current_shop_name ?? "—"}
                          </span>
                        </div>
                      ) : p.current_shop_name ? (
                        <div>
                          <div className="text-xs text-[var(--text)] truncate">
                            {p.current_shop_name}
                          </div>
                          {p.current_shop_city && (
                            <div className="text-[10px] text-[var(--text-subtle)]">
                              {p.current_shop_city}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-[var(--text-subtle)]">не назначен</span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {p.is_active ? (
                        <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                          active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-[var(--text-subtle)]">
                          <span className="w-1.5 h-1.5 rounded-full bg-neutral-500" />
                          fired {p.fired_at}
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {p.has_account ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                            <Check size={12} />
                            есть
                          </span>
                          <span className="text-[10px] text-[var(--text-subtle)] font-mono truncate max-w-[180px]">
                            {p.account_login}
                          </span>
                        </div>
                      ) : (
                        <button
                          onClick={() => handleCreateAccount(p)}
                          disabled={busyAccountId === p.id || !p.is_active}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 text-[11px] font-medium px-2 py-1 disabled:opacity-40"
                          title={p.is_active ? "Создать учётку" : "Промоутер уволен"}
                        >
                          {busyAccountId === p.id ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <UserPlus size={11} />
                          )}
                          Создать
                        </button>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {p.has_account && (
                          <IconButton
                            title="Сбросить пароль"
                            onClick={() => handleResetPassword(p)}
                          >
                            {busyAccountId === p.id ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : (
                              <KeyRound size={14} />
                            )}
                          </IconButton>
                        )}
                        <IconButton title="Назначить магазин" onClick={() => setReassigning(p)}>
                          <MapPin size={14} />
                        </IconButton>
                        <IconButton title="Edit" onClick={() => setEditing(p)}>
                          <Pencil size={14} />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editing && (
        <EditPromoterModal
          promoter={editing}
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
      {accountResult && (
        <AccountResultModal
          result={accountResult}
          onClose={() => setAccountResult(null)}
        />
      )}
      {bulkResult && (
        <BulkResultModal
          result={bulkResult}
          onClose={() => setBulkResult(null)}
        />
      )}
      {importResult && (
        <ImportResultModal
          result={importResult}
          onClose={() => setImportResult(null)}
        />
      )}
    </div>
  );
}

function pill(active: boolean) {
  return `rounded-full px-2.5 py-1 text-xs font-medium border transition ${
    active
      ? "text-neutral-900 border-transparent bg-indigo-300"
      : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
  }`;
}

function TypeBadge({ type }: { type: "SMKT" | "JMKT" }) {
  const cls =
    type === "SMKT"
      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
      : "bg-amber-500/15 text-amber-300 border-amber-500/30";
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold border ${cls}`}>
      {type}
    </span>
  );
}

function IconButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      title={title}
      onClick={onClick}
      className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
    >
      {children}
    </button>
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
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg max-h-[92vh] overflow-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl shadow-black/60">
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

function EditPromoterModal({
  promoter,
  onClose,
  onSaved,
}: {
  promoter: Promoter;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [fullName, setFullName] = useState(promoter.full_name);
  const [email, setEmail] = useState(promoter.email ?? "");
  const [phone, setPhone] = useState(promoter.phone ?? "");
  const [channel, setChannel] = useState(promoter.channel);
  const [type, setType] = useState(promoter.promoter_type);
  const [isActive, setIsActive] = useState(promoter.is_active);
  const [weeklyDayoff, setWeeklyDayoff] = useState<number | null>(promoter.weekly_dayoff);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/promoters/${promoter.id}`, {
        method: "PATCH",
        body: {
          full_name: fullName,
          email: email || null,
          phone: phone || null,
          channel,
          promoter_type: type,
          is_active: isActive,
          weekly_dayoff: weeklyDayoff,
        },
      });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onFire() {
    if (!confirm(`Уволить ${promoter.full_name}? Текущий магазин будет закрыт.`)) return;
    setBusy(true);
    try {
      await api(`/api/admin/promoters/${promoter.id}/fire`, { method: "POST" });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Редактировать · ${promoter.full_name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-3">
        <Field label="ФИО">
          <input className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Email">
            <input className="input" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Телефон">
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Канал">
            <select className="input" value={channel} onChange={(e) => setChannel(e.target.value)}>
              {CHANNELS.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Field label="Тип">
            <select
              className="input"
              value={type}
              onChange={(e) => setType(e.target.value as "SMKT" | "JMKT")}
            >
              {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Плановый выходной">
          <select
            className="input"
            value={weeklyDayoff ?? ""}
            onChange={(e) => setWeeklyDayoff(e.target.value === "" ? null : Number(e.target.value))}
          >
            <option value="">— не задан —</option>
            <option value="0">Понедельник</option>
            <option value="1">Вторник</option>
            <option value="2">Среда</option>
            <option value="3">Четверг</option>
            <option value="4">Пятница</option>
            <option value="5">Суббота</option>
            <option value="6">Воскресенье</option>
          </select>
        </Field>

        <Field label="Статус">
          <button
            type="button"
            onClick={() => setIsActive((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              isActive
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${isActive ? "bg-emerald-400" : "bg-neutral-500"}`} />
            {isActive ? "active" : "inactive"}
          </button>
        </Field>

        {error && (
          <p className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex justify-between gap-2 pt-3 border-t border-[var(--border)]">
          {promoter.is_active && (
            <button
              type="button"
              onClick={onFire}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 text-sm font-medium px-3 py-2 disabled:opacity-60"
            >
              <UserX size={14} />
              Уволить
            </button>
          )}
          <div className="flex gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--border)]"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
              Сохранить
            </button>
          </div>
        </div>
      </form>

      <FieldStyles />
    </Modal>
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
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<ShopOption[]>([]);
  const [selected, setSelected] = useState<ShopOption | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handler = setTimeout(() => {
      const qs = new URLSearchParams({ channel: promoter.channel });
      if (query) qs.set("q", query);
      api<ShopOption[]>(`/api/admin/promoters/_/shop-options?${qs.toString()}`)
        .then(setOptions)
        .catch(() => setOptions([]));
    }, 250);
    return () => clearTimeout(handler);
  }, [query, promoter.channel]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) {
      setError("Выберите магазин");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/promoters/${promoter.id}/reassign`, {
        method: "POST",
        body: { shop_id: selected.id, note: note || null },
      });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Магазин · ${promoter.full_name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-3">
        <div className="text-xs text-[var(--text-subtle)]">
          Текущий:{" "}
          {promoter.current_shop_name ? (
            <span className={promoter.needs_manual_match ? "text-amber-300" : "text-[var(--text)]"}>
              {promoter.current_shop_name}
              {promoter.needs_manual_match && " (требует ручного матча)"}
            </span>
          ) : (
            <span className="text-[var(--text-subtle)]">не назначен</span>
          )}
        </div>

        <Field label={`Магазин в канале ${promoter.channel}`}>
          <input
            className="input"
            placeholder="Поиск по названию..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </Field>

        <div className="max-h-64 overflow-y-auto border border-[var(--border)] rounded-lg divide-y divide-[var(--border)]">
          {options.length === 0 ? (
            <div className="text-xs text-[var(--text-subtle)] p-3">Нет вариантов</div>
          ) : (
            options.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => setSelected(o)}
                className={`w-full text-left px-3 py-2 text-xs hover:bg-[var(--surface-2)] ${
                  selected?.id === o.id ? "bg-indigo-500/15 text-indigo-200" : "text-[var(--text-muted)]"
                }`}
              >
                <div className="font-medium">{o.name}</div>
                <div className="text-[10px] text-[var(--text-subtle)]">{o.city ?? "—"}</div>
              </button>
            ))
          )}
        </div>

        <Field label="Заметка (опционально)">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Причина перевода..." />
        </Field>

        {error && (
          <p className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--border)]"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={busy || !selected}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            Назначить
          </button>
        </div>
      </form>

      <FieldStyles />
    </Modal>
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

function FieldStyles() {
  return (
    <style jsx global>{`
      .input {
        display: block;
        width: 100%;
        background: #20242c;
        border: 1px solid #2e333d;
        border-radius: 8px;
        color: #ebedf0;
        font-size: 14px;
        padding: 8px 12px;
      }
      .input:focus {
        outline: none;
        border-color: #6366f1;
        box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
      }
      .input::placeholder { color: #5b6370; }
    `}</style>
  );
}

// ─── Account result modals ─────────────────────────────────────────────

function CopyButton({ value, label = "Скопировать" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* ignore */
        }
      }}
      className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] hover:bg-[var(--surface-2)] text-[11px] text-[var(--text-muted)] px-1.5 py-0.5"
      title={label}
    >
      {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
      {copied ? "OK" : label}
    </button>
  );
}

function AccountResultModal({
  result,
  onClose,
}: {
  result: CreateUserResult;
  onClose: () => void;
}) {
  const both = `${result.login} / ${result.password}`;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
        <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--border)]">
          <div className="text-sm font-semibold text-[var(--text)]">
            {result.created ? "Учётка создана" : "Пароль обновлён"}
          </div>
          <button onClick={onClose} className="text-[var(--text-muted)] hover:text-[var(--text)]">
            <X size={16} />
          </button>
        </div>
        <div className="px-5 py-4 space-y-3">
          <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-900/50 rounded-lg p-2.5 flex items-start gap-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              Пароль показывается <b>один раз</b>. Скопируй и передай промоутеру —
              позже его можно будет только сбросить.
            </span>
          </div>
          <div className="space-y-2">
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
              ФИО
            </div>
            <div className="text-sm text-[var(--text)]">{result.full_name}</div>
          </div>
          <div className="space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
              Логин (телефон или email)
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text)] font-mono break-all">
                {result.login}
              </code>
              <CopyButton value={result.login} label="" />
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
              Пароль
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text)] font-mono break-all">
                {result.password}
              </code>
              <CopyButton value={result.password} label="" />
            </div>
          </div>
          <div className="pt-2 flex items-center justify-between gap-2">
            <CopyButton value={both} label="Скопировать логин + пароль" />
            <button
              onClick={onClose}
              className="rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium px-3 py-1.5"
            >
              Закрыть
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function BulkResultModal({
  result,
  onClose,
}: {
  result: BulkCreateResult;
  onClose: () => void;
}) {
  const csv = useMemo(() => {
    const header = "full_name,login,password";
    const rows = result.created.map(
      (r) =>
        `"${(r.full_name ?? "").replace(/"/g, '""')}","${r.login}","${r.password}"`,
    );
    return [header, ...rows].join("\n");
  }, [result]);

  const downloadCsv = () => {
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `promoter-credentials-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-2xl max-h-[85vh] rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--border)]">
          <div className="text-sm font-semibold text-[var(--text)]">
            Массовое создание учёток · {result.created.length} создано
            {result.skipped.length > 0 && `, ${result.skipped.length} пропущено`}
          </div>
          <button onClick={onClose} className="text-[var(--text-muted)] hover:text-[var(--text)]">
            <X size={16} />
          </button>
        </div>
        <div className="px-5 py-3 border-b border-[var(--border)] bg-amber-950/20 text-xs text-amber-300 flex items-start gap-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>
            Пароли показываются <b>один раз</b>. Обязательно скачай CSV или
            скопируй прямо сейчас — повторно их получить нельзя, только сбросить.
          </span>
        </div>
        <div className="flex items-center gap-2 px-5 py-2 border-b border-[var(--border)]">
          <button
            onClick={downloadCsv}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3 py-1.5"
          >
            <Copy size={12} />
            Скачать CSV
          </button>
          <CopyButton value={csv} label="Скопировать всё в буфер" />
        </div>
        <div className="flex-1 overflow-auto">
          {result.created.length > 0 && (
            <table className="min-w-full text-xs">
              <thead className="sticky top-0 bg-[var(--surface-2)] text-[var(--text-subtle)] uppercase tracking-wider">
                <tr>
                  <th className="text-left px-5 py-2 font-medium">ФИО</th>
                  <th className="text-left px-5 py-2 font-medium">Логин</th>
                  <th className="text-left px-5 py-2 font-medium">Пароль</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]/40">
                {result.created.map((r) => (
                  <tr key={r.promoter_id} className="hover:bg-[var(--surface-2)]">
                    <td className="px-5 py-1.5 text-[var(--text)]">{r.full_name}</td>
                    <td className="px-5 py-1.5 font-mono text-[var(--text-muted)]">
                      {r.login}
                    </td>
                    <td className="px-5 py-1.5 font-mono text-[var(--text-muted)]">
                      {r.password}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {result.skipped.length > 0 && (
            <div className="px-5 py-3 border-t border-[var(--border)]">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
                Пропущены ({result.skipped.length})
              </div>
              <ul className="space-y-1 text-xs text-[var(--text-muted)]">
                {result.skipped.map((s) => (
                  <li key={s.promoter_id}>
                    <span className="text-[var(--text)]">
                      {s.full_name || `#${s.promoter_id}`}
                    </span>{" "}
                    — <span className="text-rose-300">{s.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ImportResultModal({
  result,
  onClose,
}: {
  result: ImportResult;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-2xl max-h-[85vh] rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--border)]">
          <div className="text-sm font-semibold text-[var(--text)]">
            Импорт назначений · из {result.rows_total} строк
          </div>
          <button onClick={onClose} className="text-[var(--text-muted)] hover:text-[var(--text)]">
            <X size={16} />
          </button>
        </div>
        <div className="px-5 py-3 border-b border-[var(--border)] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <Stat label="Создано" value={result.created.length} tone="emerald" />
          <Stat label="Переведено" value={result.moved} tone="indigo" />
          <Stat label="Уже было" value={result.skipped_existing} tone="neutral" />
          <Stat label="Не сматчено" value={result.unmatched.length} tone="rose" />
        </div>
        <div className="flex-1 overflow-auto">
          {result.unmatched.length > 0 && (
            <div className="px-5 py-3 border-b border-[var(--border)]">
              <div className="text-[11px] uppercase tracking-wider text-rose-300 mb-2">
                Не сматчено ({result.unmatched.length})
              </div>
              <table className="min-w-full text-xs">
                <thead className="text-[var(--text-subtle)] uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="text-left py-1 pr-3">№</th>
                    <th className="text-left py-1 pr-3">Промоутер</th>
                    <th className="text-left py-1 pr-3">Магазин</th>
                    <th className="text-left py-1">Причина</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]/40">
                  {result.unmatched.map((u, i) => (
                    <tr key={i}>
                      <td className="py-1 pr-3 text-[var(--text-subtle)] tabular-nums">
                        {u.row_index}
                      </td>
                      <td className="py-1 pr-3 text-[var(--text)] truncate max-w-[180px]">
                        {u.promoter_name ?? `lms#${u.lms_id ?? "?"}`}
                      </td>
                      <td className="py-1 pr-3 text-[var(--text-muted)] truncate max-w-[180px]">
                        {u.shop_label ?? "—"}
                        {u.channel && (
                          <span className="ml-1 text-[var(--text-subtle)]">
                            ({u.channel})
                          </span>
                        )}
                      </td>
                      <td className="py-1 text-rose-300 text-[11px]">{u.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {result.created.length > 0 && (
            <div className="px-5 py-3">
              <div className="text-[11px] uppercase tracking-wider text-emerald-300 mb-2">
                Привязки созданы ({result.created.length})
              </div>
              <table className="min-w-full text-xs">
                <thead className="text-[var(--text-subtle)] uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="text-left py-1 pr-3">Промоутер</th>
                    <th className="text-left py-1 pr-3">Магазин</th>
                    <th className="text-left py-1">Канал</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]/40">
                  {result.created.map((r) => (
                    <tr key={r.promoter_id}>
                      <td className="py-1 pr-3 text-[var(--text)] truncate max-w-[200px]">
                        {r.promoter_name}
                      </td>
                      <td className="py-1 pr-3 text-[var(--text-muted)] truncate max-w-[260px]">
                        {r.shop_name}
                      </td>
                      <td className="py-1 text-[var(--text-muted)]">{r.channel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {result.created.length === 0 &&
            result.moved === 0 &&
            result.unmatched.length === 0 && (
              <div className="px-5 py-6 text-sm text-[var(--text-subtle)] text-center">
                Все строки уже привязаны к тем же магазинам — изменений нет.
              </div>
            )}
        </div>
        <div className="px-5 py-3 border-t border-[var(--border)] flex justify-end">
          <button
            onClick={onClose}
            className="rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium px-3 py-1.5"
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "emerald" | "indigo" | "neutral" | "rose";
}) {
  const cls: Record<string, string> = {
    emerald: "text-emerald-300",
    indigo: "text-indigo-300",
    rose: "text-rose-300",
    neutral: "text-[var(--text-muted)]",
  };
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
        {label}
      </div>
      <div className={`text-lg font-semibold tabular-nums ${cls[tone]}`}>{value}</div>
    </div>
  );
}
