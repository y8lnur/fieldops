"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  Check,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { CHANNEL_COLORS } from "@/lib/channels";
import { SortableTh } from "@/components/SortableTh";
import { useSort } from "@/lib/useSort";

type Alias = {
  id: number;
  channel: string | null;
  alias: string;
  canonical: string;
  comment: string | null;
  created_at: string;
};

type Suggestion = { name: string; score: number };

type PendingItem = {
  channel: string;
  alias: string;
  fact_qty: number;
  suggestions: Suggestion[];
};

type PendingResp = { total_unmatched: number; shown: number; items: PendingItem[] };

type ReseedStatus = {
  running: boolean;
  started_at: string | null;
  finished_at: string | null;
  result_tail: string | null;
  error: string | null;
};

const CANONICAL_CHANNELS = ["MM", "TD", "SU", "EV", "BEE", "KC", "ALS"];

export default function ShopAliasesPage() {
  const [tab, setTab] = useState<"active" | "pending">("active");
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [pending, setPending] = useState<PendingResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Alias | "new" | null>(null);
  const [prefill, setPrefill] = useState<Partial<Alias> | null>(null);
  const [reseedStatus, setReseedStatus] = useState<ReseedStatus | null>(null);
  const [threshold, setThreshold] = useState(0);
  const [search, setSearch] = useState("");
  const [pendingSearch, setPendingSearch] = useState("");

  const loadActive = useCallback(async () => {
    try {
      const list = await api<Alias[]>("/api/admin/shop-aliases");
      setAliases(list);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPending = useCallback(async () => {
    try {
      setLoading(true);
      const qs = new URLSearchParams({
        threshold: String(threshold),
        limit: "500",
      });
      if (pendingSearch.trim()) qs.set("search", pendingSearch.trim());
      const res = await api<PendingResp>(
        `/api/admin/shop-aliases/pending?${qs.toString()}`,
      );
      setPending(res);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [threshold, pendingSearch]);

  const refreshReseedStatus = useCallback(async () => {
    try {
      const s = await api<ReseedStatus>("/api/admin/shop-aliases/reseed/status");
      setReseedStatus(s);
      return s;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    void loadActive();
    void refreshReseedStatus();
  }, [loadActive, refreshReseedStatus]);

  useEffect(() => {
    if (tab === "pending") void loadPending();
  }, [tab, loadPending]);

  // Poll reseed status while running
  useEffect(() => {
    if (!reseedStatus?.running) return;
    const id = setInterval(() => {
      void refreshReseedStatus();
    }, 2500);
    return () => clearInterval(id);
  }, [reseedStatus?.running, refreshReseedStatus]);

  const triggerReseed = async () => {
    try {
      await api("/api/admin/shop-aliases/reseed", { method: "POST" });
      await refreshReseedStatus();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };

  const filteredAliases = search
    ? aliases.filter(
        (a) =>
          a.alias.toLowerCase().includes(search.toLowerCase()) ||
          a.canonical.toLowerCase().includes(search.toLowerCase()),
      )
    : aliases;
  const sortedActive = useSort<Alias, "id" | "channel" | "alias" | "canonical">(
    filteredAliases,
    "id",
    "asc",
  );
  const sortedPending = useSort<PendingItem, "channel" | "alias" | "fact_qty">(
    pending?.items ?? [],
    "fact_qty",
    "desc",
  );

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            Admin
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
            Shop aliases
          </h1>
          <p className="text-sm text-[var(--text-subtle)] mt-1">
            Замены имени магазина · применяются при загрузке фактов
          </p>
        </div>
      </header>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-[var(--border)]">
        <TabBtn active={tab === "active"} onClick={() => setTab("active")}>
          Active <span className="text-[var(--text-subtle)] ml-1">({aliases.length})</span>
        </TabBtn>
        <TabBtn active={tab === "pending"} onClick={() => setTab("pending")}>
          Pending
          {pending && (
            <span className="text-[var(--text-subtle)] ml-1">({pending.total_unmatched})</span>
          )}
        </TabBtn>
      </div>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {tab === "active" ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 flex-1 max-w-md">
              <Search size={14} className="text-[var(--text-subtle)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Поиск по alias/canonical..."
                className="flex-1 bg-transparent text-sm text-[var(--text)] placeholder:text-[var(--text-subtle)] focus:outline-none"
              />
            </div>
            <button
              onClick={() => {
                setPrefill(null);
                setEditing("new");
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-3.5 py-2 shadow-sm"
            >
              <Plus size={16} />
              Добавить
            </button>
          </div>

          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
            {loading && aliases.length === 0 ? (
              <div className="py-12 text-center text-sm text-[var(--text-subtle)]">
                <Loader2 size={14} className="animate-spin inline mr-2" />
                Загрузка...
              </div>
            ) : filteredAliases.length === 0 ? (
              <div className="py-12 text-center text-sm text-[var(--text-subtle)]">
                {search ? "Ничего не найдено" : "Алиасов пока нет"}
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[640px] overflow-y-auto">
                <table className="min-w-full text-sm">
                  <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                    <tr>
                      <SortableTh field="channel" sort={sortedActive.sort}>Ch</SortableTh>
                      <SortableTh field="alias" sort={sortedActive.sort}>Alias (как приходит)</SortableTh>
                      <SortableTh field="canonical" sort={sortedActive.sort}>Canonical</SortableTh>
                      <th className="text-left px-5 py-3 font-medium">Comment</th>
                      <th className="text-right px-5 py-3 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {sortedActive.rows.map((a) => (
                      <tr key={a.id} className="hover:bg-[var(--surface-2)] transition-colors">
                        <td className="px-5 py-2 whitespace-nowrap">
                          {a.channel ? <ChannelBadge channel={a.channel} /> : <span className="text-[var(--text-subtle)] text-xs">all</span>}
                        </td>
                        <td className="px-5 py-2 text-[var(--text)] max-w-[28rem] truncate">{a.alias}</td>
                        <td className="px-5 py-2 text-[var(--text-muted)] max-w-[28rem] truncate">{a.canonical}</td>
                        <td className="px-5 py-2 text-[var(--text-subtle)] text-xs max-w-[16rem] truncate">{a.comment ?? "—"}</td>
                        <td className="px-5 py-2 text-right">
                          <div className="inline-flex items-center gap-1">
                            <IconButton title="Edit" onClick={() => setEditing(a)}>
                              <Pencil size={14} />
                            </IconButton>
                            <IconButton
                              title="Delete"
                              danger
                              onClick={async () => {
                                if (!confirm(`Удалить алиас «${a.alias}»?`)) return;
                                await api(`/api/admin/shop-aliases/${a.id}`, { method: "DELETE" });
                                void loadActive();
                              }}
                            >
                              <Trash2 size={14} />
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
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 min-w-[260px]">
                <Search size={14} className="text-[var(--text-subtle)]" />
                <input
                  type="text"
                  value={pendingSearch}
                  onChange={(e) => setPendingSearch(e.target.value)}
                  placeholder="Поиск по имени магазина..."
                  className="flex-1 bg-transparent text-sm text-[var(--text)] placeholder:text-[var(--text-subtle)] focus:outline-none"
                />
              </div>
              <label className="text-xs text-[var(--text-subtle)] uppercase tracking-wider">
                Min score
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value) || 0)}
                className="w-20 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)] focus:border-indigo-500 focus:outline-none"
              />
              <button
                onClick={() => void loadPending()}
                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)] hover:border-[#464c58]"
              >
                <RefreshCw size={14} />
                Обновить
              </button>
            </div>
            {pending && (
              <div className="text-xs text-[var(--text-subtle)]">
                всего unmatched: <span className="text-[var(--text-muted)]">{pending.total_unmatched}</span>
                {" · "}показано: <span className="text-[var(--text-muted)]">{pending.shown}</span>
              </div>
            )}
          </div>

          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
            {loading ? (
              <div className="py-12 text-center text-sm text-[var(--text-subtle)]">
                <Loader2 size={14} className="animate-spin inline mr-2" />
                Считаем fuzzy-кандидатов...
              </div>
            ) : !pending || pending.items.length === 0 ? (
              <div className="py-12 text-center text-sm text-[var(--text-subtle)]">
                Все магазины сопоставлены или повысьте порог
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[640px] overflow-y-auto">
                <table className="min-w-full text-sm">
                  <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                    <tr>
                      <SortableTh field="channel" sort={sortedPending.sort}>Ch</SortableTh>
                      <SortableTh field="alias" sort={sortedPending.sort}>Alias (текущее имя)</SortableTh>
                      <SortableTh field="fact_qty" sort={sortedPending.sort} align="right">Qty total</SortableTh>
                      <th className="text-left px-5 py-3 font-medium">Кандидаты</th>
                      <th className="text-right px-5 py-3 font-medium">Действие</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {sortedPending.rows.map((item) => (
                      <tr
                        key={`${item.channel}|${item.alias}`}
                        className="hover:bg-[var(--surface-2)] transition-colors"
                      >
                        <td className="px-5 py-2 whitespace-nowrap">
                          <ChannelBadge channel={item.channel} />
                        </td>
                        <td className="px-5 py-2 text-[var(--text)] max-w-[20rem] truncate">{item.alias}</td>
                        <td className="px-5 py-2 text-right tabular-nums text-[var(--text-muted)]">
                          {item.fact_qty}
                        </td>
                        <td className="px-5 py-2">
                          <div className="space-y-1">
                            {item.suggestions.length === 0 ? (
                              <span className="text-xs text-[var(--text-subtle)]">нет канонических магазинов в канале</span>
                            ) : (
                              item.suggestions.map((s, i) => (
                                <button
                                  key={i}
                                  onClick={() => {
                                    setPrefill({
                                      channel: item.channel,
                                      alias: item.alias,
                                      canonical: s.name,
                                    });
                                    setEditing("new");
                                  }}
                                  className="block text-left text-xs text-[var(--text-muted)] hover:text-indigo-300 transition truncate max-w-[36rem]"
                                >
                                  <ScorePill score={s.score} /> {s.name}
                                </button>
                              ))
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-2 text-right">
                          <button
                            onClick={() => {
                              setPrefill({
                                channel: item.channel,
                                alias: item.alias,
                                canonical:
                                  item.suggestions[0]?.name ?? "",
                              });
                              setEditing("new");
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-indigo-500/15 text-indigo-300 hover:bg-indigo-500/25 px-2.5 py-1 text-xs"
                          >
                            <Plus size={12} />
                            Добавить
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {editing && (
        <AliasFormModal
          mode={editing === "new" ? "create" : "edit"}
          existing={editing === "new" ? null : editing}
          prefill={prefill}
          onClose={() => {
            setEditing(null);
            setPrefill(null);
          }}
          onSaved={() => {
            setEditing(null);
            setPrefill(null);
            void loadActive();
            if (tab === "pending") void loadPending();
          }}
        />
      )}
    </div>
  );
}

// ─── components ────────────────────────────────────────────────────────

function TabBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`px-4 py-2 text-sm font-medium transition border-b-2 -mb-px ${
        active
          ? "border-indigo-500 text-[var(--text)]"
          : "border-transparent text-[var(--text-subtle)] hover:text-[var(--text-muted)]"
      }`}
    >
      {children}
    </button>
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

function ScorePill({ score }: { score: number }) {
  const color =
    score >= 90
      ? "bg-emerald-500/15 text-emerald-300"
      : score >= 75
        ? "bg-amber-500/15 text-amber-300"
        : "bg-neutral-500/15 text-[var(--text-muted)]";
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] tabular-nums ${color} mr-1`}>
      {score}%
    </span>
  );
}

function IconButton({
  title,
  onClick,
  danger,
  children,
}: {
  title: string;
  onClick: () => void;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      title={title}
      onClick={onClick}
      className={`p-1.5 rounded-md transition ${
        danger
          ? "text-rose-400 hover:bg-rose-500/15"
          : "text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
      }`}
    >
      {children}
    </button>
  );
}

function ReseedButton({
  status,
  onClick,
}: {
  status: ReseedStatus | null;
  onClick: () => void;
}) {
  const running = status?.running ?? false;
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={onClick}
        disabled={running}
        className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-white text-sm font-medium px-3.5 py-2 shadow-sm disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
        {running ? "Re-seed идёт..." : "Применить (re-seed)"}
      </button>
      {status?.finished_at && !running && (
        <span className="text-[10px] text-[var(--text-subtle)]">
          последний: {new Date(status.finished_at).toLocaleTimeString()}
          {status.error ? " · ошибка" : " ✓"}
        </span>
      )}
    </div>
  );
}

function AliasFormModal({
  mode,
  existing,
  prefill,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  existing: Alias | null;
  prefill: Partial<Alias> | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const seed = existing ?? prefill ?? {};
  const [channel, setChannel] = useState<string>(seed.channel ?? "");
  const [alias, setAlias] = useState<string>(seed.alias ?? "");
  const [canonical, setCanonical] = useState<string>(seed.canonical ?? "");
  const [comment, setComment] = useState<string>(seed.comment ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = {
        channel: channel || null,
        alias,
        canonical,
        comment: comment || null,
      };
      if (mode === "create") {
        await api("/api/admin/shop-aliases", { method: "POST", body });
      } else if (existing) {
        await api(`/api/admin/shop-aliases/${existing.id}`, { method: "PATCH", body });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl shadow-black/60">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <h2 className="text-base font-semibold text-[var(--text)]">
            {mode === "create" ? "Новый алиас" : "Редактирование"}
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
          >
            <X size={16} />
          </button>
        </div>
        <form onSubmit={onSubmit} className="p-5 space-y-4">
          <Field label="Channel">
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="block w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)] focus:border-indigo-500 focus:outline-none"
            >
              <option value="">— все —</option>
              {CANONICAL_CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Alias · как приходит в данных">
            <textarea
              required
              rows={2}
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              className="block w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)] focus:border-indigo-500 focus:outline-none resize-none"
            />
          </Field>
          <Field label="Canonical · правильное имя (как в shop_map)">
            <textarea
              required
              rows={2}
              value={canonical}
              onChange={(e) => setCanonical(e.target.value)}
              className="block w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)] focus:border-indigo-500 focus:outline-none resize-none"
            />
          </Field>
          <Field label="Comment (опционально)">
            <input
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              className="block w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)] focus:border-indigo-500 focus:outline-none"
              placeholder="напр. 'снят суффикс Брак'"
            />
          </Field>

          {error && (
            <p className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={onClose}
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
              {mode === "create" ? "Создать" : "Сохранить"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
        {label}
      </span>
      {children}
    </label>
  );
}
