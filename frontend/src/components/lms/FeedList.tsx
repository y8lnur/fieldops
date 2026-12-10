"use client";

/** Лента новостей — одна и та же у промоутеров (/promoter/feed) и сотрудников (/app).
 *  Посты по адресации; «прочитано» ставится, когда пост показался на экране;
 *  лайк, «Ознакомлен(а)», комментарии. */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, FileText, Heart, MessageCircle, Newspaper, Pin, Send, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { AvatarView } from "@/components/AvatarEdit";
import { getLang } from "@/lib/lang";

type FileOut = { id: number; name: string; kind: string; url: string };
type Post = {
  id: number;
  title: string | null;
  body: string;
  pinned: boolean;
  require_ack: boolean;
  published_at: string;
  files: FileOut[];
  read: boolean;
  acked: boolean;
  liked: boolean;
  likes: number;
  allow_comments: boolean;
  comments: number;
};
type Comment = { id: number; body: string; created_at: string; author: string; staff: boolean; mine: boolean; avatar_url: string | null };
type Feed = { items: Post[]; total: number; unread: number };

const PAGE = 20;

function fmt(s: string) {
  const d = new Date(s);
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  return same
    ? d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
}

/** Комментарии под постом: список + поле ввода. Свои можно удалить. */
function Comments({ post, onCount }: { post: Post; onCount: (n: number) => void }) {
  const [rows, setRows] = useState<Comment[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<Comment[]>(`/api/lms/feed/${post.id}/comments`).then(setRows).catch((e) => setErr(e.message));
  }, [post.id]);
  const apply = (r: Comment[]) => { setRows(r); onCount(r.length); };

  async function send() {
    if (!text.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      apply(await api<Comment[]>(`/api/lms/feed/${post.id}/comments`, { method: "POST", body: { body: text } }));
      setText("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(c: Comment) {
    if (!confirm("Удалить комментарий?")) return;
    await api(`/api/lms/feed/comments/${c.id}`, { method: "DELETE" });
    apply((rows ?? []).filter((x) => x.id !== c.id));
  }

  return (
    <div className="border-t border-[var(--border)] px-4 py-3 space-y-3">
      {rows === null && !err && <div className="text-xs text-[var(--text-subtle)]">Загрузка…</div>}
      {rows?.length === 0 && <div className="text-xs text-[var(--text-subtle)]">Комментариев пока нет</div>}
      {rows?.map((c) => (
        <div key={c.id} className="flex gap-2">
          {c.avatar_url ? (
            <AvatarView url={c.avatar_url} name={c.author} size={28} />
          ) : (
            <div className={`w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-[10px] font-bold ${
              c.staff ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
              {c.staff ? "F" : (c.author.split(/\s+/)[1]?.[0] ?? c.author[0] ?? "?")}
            </div>
          )}
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-subtle)]">
              <span className="font-medium text-[var(--text)]" data-no-translate>{c.author}</span>
              {c.staff && <span className="rounded bg-indigo-500/15 text-indigo-400 px-1">NOVA</span>}
              <span>{fmt(c.created_at)}</span>
              {c.mine && (
                <button onClick={() => remove(c)} className="ml-auto p-0.5 text-[var(--text-subtle)]" aria-label="Удалить">
                  <Trash2 size={12} />
                </button>
              )}
            </div>
            <div className="text-sm text-[var(--text)] whitespace-pre-line break-words" data-no-translate>{c.body}</div>
          </div>
        </div>
      ))}
      {err && <div className="text-xs text-red-400">{err}</div>}
      {post.allow_comments ? (
        <div className="flex items-end gap-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={1000}
                    placeholder="Написать комментарий…"
                    className="flex-1 resize-none rounded-xl bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm" />
          <button onClick={send} disabled={busy || !text.trim()} aria-label="Отправить"
                  className="rounded-xl bg-indigo-500 text-white p-2.5 disabled:opacity-40">
            <Send size={16} />
          </button>
        </div>
      ) : (
        <div className="text-xs text-[var(--text-subtle)]">Комментарии к этому посту отключены</div>
      )}
    </div>
  );
}

/** limit — показать только последние N постов и ссылку «Все новости» (moreHref). */
export function FeedList({ limit, moreHref }: { limit?: number; moreHref?: string } = {}) {
  const [items, setItems] = useState<Post[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [openComments, setOpenComments] = useState<Set<number>>(new Set());
  const toggleComments = (id: number) =>
    setOpenComments((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pending = useRef<Set<number>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const observer = useRef<IntersectionObserver | null>(null);

  const load = useCallback(async (offset: number) => {
    setLoading(true);
    try {
      const f = await api<Feed>(`/api/lms/feed?limit=${limit ?? PAGE}&offset=${offset}&lang=${getLang()}`);
      setItems((x) => (offset ? [...x, ...f.items] : f.items));
      setTotal(f.total);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [limit]);
  useEffect(() => { load(0); }, [load]);

  // Отметка «прочитано» пачкой раз в 1.5 с.
  const flush = useCallback(() => {
    const ids = [...pending.current];
    pending.current.clear();
    if (!ids.length) return;
    api("/api/lms/feed/read", { method: "POST", body: { post_ids: ids } })
      .then(() => window.dispatchEvent(new Event("lms-feed-read")))
      .catch(() => {});
  }, []);
  useEffect(() => {
    observer.current = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const id = Number((e.target as HTMLElement).dataset.id);
          pending.current.add(id);
          setItems((x) => x.map((p) => (p.id === id ? { ...p, read: true } : p)));
          observer.current?.unobserve(e.target);
        }
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(flush, 1500);
      },
      { threshold: 0.6 },
    );
    return () => { observer.current?.disconnect(); flush(); };
  }, [flush]);
  const watch = useCallback((el: HTMLElement | null) => {
    if (el && el.dataset.read === "0") observer.current?.observe(el);
  }, []);

  async function like(p: Post) {
    const r = await api<{ liked: boolean; likes: number }>(`/api/lms/feed/${p.id}/like`, { method: "POST" });
    setItems((x) => x.map((q) => (q.id === p.id ? { ...q, ...r } : q)));
  }
  async function ack(p: Post) {
    await api(`/api/lms/feed/${p.id}/ack`, { method: "POST" });
    setItems((x) => x.map((q) => (q.id === p.id ? { ...q, acked: true, read: true } : q)));
    window.dispatchEvent(new Event("lms-feed-read"));
  }

  if (err) return <div className="p-4 text-sm text-red-400">{err}</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between px-1 pt-1">
        <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-subtle)]">Новости</div>
        {limit && moreHref && total > 0 && (
          <Link href={moreHref} className="text-xs text-indigo-400 hover:underline">Все новости · {total} →</Link>
        )}
      </div>
      {!loading && items.length === 0 && (
        <div className="text-center py-16 text-sm text-[var(--text-subtle)]">
          <Newspaper className="mx-auto mb-2 opacity-50" size={36} />
          Новостей пока нет
        </div>
      )}
      {items.map((p) => {
        const images = p.files.filter((f) => f.kind === "image");
        const docs = p.files.filter((f) => f.kind !== "image");
        return (
          <article
            key={p.id}
            ref={watch}
            data-id={p.id}
            data-read={p.read ? "1" : "0"}
            className={`rounded-xl bg-[var(--surface)] border overflow-hidden ${
              p.require_ack && !p.acked ? "border-amber-500/60" : "border-[var(--border)]"
            }`}
          >
            <div className="px-4 pt-3 flex items-center gap-2 text-[11px] text-[var(--text-subtle)]">
              {p.pinned && <Pin size={12} className="text-indigo-400" />}
              <span>{fmt(p.published_at)}</span>
              {!p.read && <span className="ml-auto w-2 h-2 rounded-full bg-indigo-500" />}
            </div>
            <div className="px-4 py-2 space-y-2">
              {p.title && <h2 className="font-semibold text-[var(--text)] leading-snug">{p.title}</h2>}
              {p.body && <p className="text-sm text-[var(--text)] whitespace-pre-line leading-relaxed">{p.body}</p>}
            </div>
            {images.length > 0 && (
              <div className="flex overflow-x-auto snap-x snap-mandatory">
                {images.map((f) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={f.id} src={f.url} alt="" loading="lazy"
                       className={`snap-center shrink-0 object-cover max-h-96 ${images.length > 1 ? "w-[85%]" : "w-full"}`} />
                ))}
              </div>
            )}
            {docs.length > 0 && (
              <div className="px-4 pt-2 space-y-1.5">
                {docs.map((f) => (
                  <a key={f.id} href={f.url} target="_blank"
                     className="flex items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm text-indigo-400">
                    <FileText size={16} /> <span className="truncate">{f.name}</span>
                  </a>
                ))}
              </div>
            )}
            <div className="px-4 py-3 flex items-center gap-3">
              <button onClick={() => like(p)}
                      className={`inline-flex items-center gap-1.5 text-sm ${p.liked ? "text-rose-500" : "text-[var(--text-muted)]"}`}>
                <Heart size={18} fill={p.liked ? "currentColor" : "none"} /> {p.likes || ""}
              </button>
              {(p.allow_comments || p.comments > 0) && (
                <button onClick={() => toggleComments(p.id)}
                        className={`inline-flex items-center gap-1.5 text-sm ${openComments.has(p.id) ? "text-indigo-400" : "text-[var(--text-muted)]"}`}>
                  <MessageCircle size={18} /> {p.comments || ""}
                </button>
              )}
              {p.require_ack && (
                p.acked ? (
                  <span className="ml-auto inline-flex items-center gap-1 text-sm text-emerald-500">
                    <CheckCircle2 size={16} /> Ознакомлен(а)
                  </span>
                ) : (
                  <button onClick={() => ack(p)}
                          className="ml-auto rounded-lg bg-amber-500 text-white px-4 py-1.5 text-sm font-medium">
                    Ознакомлен(а)
                  </button>
                )
              )}
            </div>
            {openComments.has(p.id) && (
              <Comments post={p} onCount={(n) => setItems((x) => x.map((q) => (q.id === p.id ? { ...q, comments: n } : q)))} />
            )}
          </article>
        );
      })}
      {!limit && items.length < total && (
        <button onClick={() => load(items.length)} disabled={loading}
                className="w-full rounded-xl bg-[var(--surface-2)] py-3 text-sm text-[var(--text-muted)]">
          {loading ? "Загрузка…" : "Показать ещё"}
        </button>
      )}
    </div>
  );
}
