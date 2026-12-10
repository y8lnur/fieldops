"use client";

import { useEffect, useMemo, useState } from "react";
import { KeyRound, Plus, Search, X } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

type U = { id: number; name: string | null; email: string | null; phone: string | null; regions: string[] };
type Perm = { key: string; label: string; description: string; user_ids: number[] };
type Data = { permissions: Perm[]; users: U[] };

/**
 * Доступы «от права к людям»: у каждого права — список менеджеров, которым оно
 * выдано. Те же флаги, что в карточке пользователя (/app/admin/users), просто
 * с другой стороны. Админам права не нужны — им открыто всё.
 */
export default function AccessPage() {
  const { user } = useAuth();
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    api<Data>("/api/admin/access").then(setData).catch((e) => setErr(e.message));
  }, []);

  const byId = useMemo(() => new Map((data?.users ?? []).map((u) => [u.id, u])), [data]);
  const label = (u: U) => u.name || u.email || u.phone || `#${u.id}`;

  async function save(key: string, ids: number[]) {
    setBusy(key);
    setErr(null);
    try {
      const r = await api<{ user_ids: number[] }>(`/api/admin/access/${key}`, { method: "PUT", body: { user_ids: ids } });
      setData((d) => d && { ...d, permissions: d.permissions.map((p) => (p.key === key ? { ...p, user_ids: r.user_ids } : p)) });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (user && user.role !== "admin") return <div className="p-6 text-sm text-[var(--text-subtle)]">Раздел только для админов.</div>;
  if (err && !data) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!data) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  return (
    <div className="p-6 space-y-4 max-w-5xl">
      <div className="flex items-center gap-3">
        <KeyRound className="text-indigo-400" />
        <h1 className="text-xl font-semibold text-[var(--text)]">Доступы</h1>
      </div>
      <p className="text-sm text-[var(--text-muted)]">
        У каждого права — менеджеры, которым оно выдано. Что именно человек увидит, дополнительно режет его скоуп
        (каналы / регионы / города в карточке пользователя). Админам открыто всё без прав.
      </p>
      {err && <div className="text-sm text-red-400">{err}</div>}

      {data.permissions.map((p) => {
        const ids = new Set(p.user_ids);
        const candidates = data.users.filter(
          (u) => !ids.has(u.id) && (!q || label(u).toLowerCase().includes(q.toLowerCase()) || u.regions.join(" ").toLowerCase().includes(q.toLowerCase())),
        );
        return (
          <section key={p.key} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
            <div className="flex items-start gap-3">
              <div className="flex-1">
                <div className="font-semibold text-[var(--text)]">
                  {p.label} <span className="text-[var(--text-subtle)] font-normal">· {p.user_ids.length}</span>
                </div>
                <div className="text-xs text-[var(--text-muted)]">{p.description}</div>
              </div>
              <button
                onClick={() => { setAdding(adding === p.key ? null : p.key); setQ(""); }}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)]"
              >
                <Plus size={14} /> Добавить
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {p.user_ids.length === 0 && <span className="text-xs text-[var(--text-subtle)]">Ни у кого</span>}
              {p.user_ids.map((id) => {
                const u = byId.get(id);
                if (!u) return null;
                return (
                  <span key={id} className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/10 text-indigo-300 pl-3 pr-1 py-1 text-xs">
                    {label(u)}
                    {u.regions.length > 0 && <span className="text-[var(--text-subtle)]">· {u.regions.join(", ")}</span>}
                    <button
                      disabled={busy === p.key}
                      onClick={() => save(p.key, p.user_ids.filter((x) => x !== id))}
                      className="p-0.5 rounded-full hover:bg-indigo-500/20"
                      title="Забрать право"
                    >
                      <X size={12} />
                    </button>
                  </span>
                );
              })}
            </div>

            {adding === p.key && (
              <div className="rounded-lg border border-[var(--border)] p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <Search size={14} className="text-[var(--text-subtle)]" />
                  <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Имя или регион"
                         className="flex-1 bg-transparent text-sm outline-none" />
                  {candidates.length > 0 && (
                    <button disabled={busy === p.key}
                            onClick={() => save(p.key, [...p.user_ids, ...candidates.map((u) => u.id)])}
                            className="text-xs text-indigo-400">
                      Добавить всех найденных ({candidates.length})
                    </button>
                  )}
                </div>
                <div className="max-h-60 overflow-y-auto divide-y divide-[var(--border)]">
                  {candidates.map((u) => (
                    <button key={u.id} disabled={busy === p.key}
                            onClick={() => save(p.key, [...p.user_ids, u.id])}
                            className="w-full text-left px-2 py-1.5 text-sm hover:bg-[var(--surface-2)] flex justify-between gap-2">
                      <span className="text-[var(--text)]">{label(u)}</span>
                      <span className="text-xs text-[var(--text-subtle)]">{u.regions.join(", ")}</span>
                    </button>
                  ))}
                  {candidates.length === 0 && <div className="px-2 py-2 text-xs text-[var(--text-subtle)]">Все менеджеры уже с этим правом</div>}
                </div>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
