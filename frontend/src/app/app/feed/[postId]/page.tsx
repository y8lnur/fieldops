"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronLeft, Download, FileText, Languages, Trash2, Upload } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { downloadXlsx } from "@/lib/exportXlsx";
import { AudienceEditor, AudienceRule } from "@/components/lms/AudienceEditor";

type FileOut = { id: number; name: string; kind: string; url: string };
type Post = {
  id: number;
  title: string | null;
  body: string;
  file_ids: number[];
  files: FileOut[];
  pinned: boolean;
  require_ack: boolean;
  allow_comments: boolean;
  status: "draft" | "published" | "archived";
  publish_at: string | null;
  audience: AudienceRule[];
  i18n?: { kk?: { title?: string | null; body?: string } };
};
type AdminComment = { id: number; body: string; created_at: string; author: string; staff: boolean; deleted: boolean };
type ReportRow = {
  user_id: number; name: string; channel: string | null; region: string | null; city: string | null;
  read_at: string | null; acked_at: string | null; liked: boolean;
};
type Report = {
  post: { require_ack: boolean };
  summary: { audience: number; read: number; acked: number; read_percent: number; ack_percent: number };
  rows: ReportRow[];
};

const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm";

/** datetime-local ⇄ ISO в локальном времени браузера. */
function toLocalInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function PostEditorPage() {
  const { postId } = useParams<{ postId: string }>();
  const [tab, setTab] = useState<"edit" | "report" | "comments">("edit");
  const [p, setP] = useState<Post | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [lang, setLang] = useState<"ru" | "kk">("ru");
  const [translating, setTranslating] = useState(false);

  const load = useCallback(() => {
    api<Post>(`/api/lms/admin/posts/${postId}`).then(setP).catch((e) => setErr(e.message));
  }, [postId]);
  useEffect(load, [load]);

  const patch = (x: Partial<Post>) => { setP((o) => (o ? { ...o, ...x } : o)); setSaved(false); };
  const patchKk = (x: { title?: string | null; body?: string }) => {
    setP((o) => (o ? { ...o, i18n: { ...o.i18n, kk: { ...o.i18n?.kk, ...x } } } : o));
    setSaved(false);
  };

  async function translate() {
    if (!p) return;
    setTranslating(true);
    setErr(null);
    try {
      const r = await api<{ post: { title: string | null; body: string } }>("/api/lms/admin/translate", {
        method: "POST", body: { post: { title: p.title, body: p.body } },
      });
      patchKk(r.post);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setTranslating(false);
    }
  }

  async function addFiles(list: FileList) {
    if (!p) return;
    setUploading(true);
    try {
      const added: FileOut[] = [];
      for (const f of Array.from(list)) {
        const fd = new FormData();
        fd.append("file", f);
        added.push(await apiForm<FileOut>("/api/lms/files", fd));
      }
      patch({ files: [...p.files, ...added], file_ids: [...p.file_ids, ...added.map((f) => f.id)] });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function save(status?: Post["status"]) {
    if (!p) return;
    setSaving(true);
    setErr(null);
    try {
      await api(`/api/lms/admin/posts/${p.id}`, {
        method: "PUT",
        body: {
          title: p.title || null, body: p.body, file_ids: p.file_ids, pinned: p.pinned,
          require_ack: p.require_ack, allow_comments: p.allow_comments, status: status ?? p.status,
          publish_at: p.publish_at ? new Date(p.publish_at).toISOString() : null,
          i18n: p.i18n ?? null,
        },
      });
      await api(`/api/lms/audience/post/${p.id}`, { method: "PUT", body: p.audience });
      load();
      setSaved(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (err && !p) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!p) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  return (
    <div className="p-6 space-y-5 max-w-3xl">
      <Link href="/app/feed" className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
        <ChevronLeft size={16} /> Все посты
      </Link>
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1 truncate">{p.title || "Пост"}</h1>
        {(["edit", "comments", "report"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${tab === t ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
            {t === "edit" ? "Пост" : t === "comments" ? "Комментарии" : "Кто прочитал"}
          </button>
        ))}
      </div>

      {tab === "report" ? (
        <PostReport postId={p.id} title={p.title || "Пост"} />
      ) : tab === "comments" ? (
        <PostComments postId={p.id} />
      ) : (
        <>
          <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex rounded-lg bg-[var(--surface-2)] p-0.5 text-sm">
                {(["ru", "kk"] as const).map((x) => (
                  <button key={x} onClick={() => setLang(x)}
                          className={`rounded-md px-3 py-1 font-medium ${lang === x ? "bg-[var(--bg-elevated)] text-[var(--text)] shadow-sm" : "text-[var(--text-muted)]"}`}>
                    {x === "ru" ? "РУС" : "ҚАЗ"}
                  </button>
                ))}
              </div>
              {lang === "kk" && (
                <>
                  <span className="text-xs text-[var(--text-subtle)]">Пустое поле промоутер увидит на русском. Фото и настройки — общие.</span>
                  <button onClick={translate} disabled={translating || !p.body.trim()}
                          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-1.5 text-sm disabled:opacity-50">
                    <Languages size={15} /> {translating ? "Переводим…" : "Перевести на казахский"}
                  </button>
                </>
              )}
            </div>
            {lang === "kk" ? (
              <>
                <input className={input} value={p.i18n?.kk?.title ?? ""} onChange={(e) => patchKk({ title: e.target.value })}
                       placeholder={p.title || "Тақырып (міндетті емес)"} />
                <textarea className={input} rows={8} value={p.i18n?.kk?.body ?? ""} onChange={(e) => patchKk({ body: e.target.value })}
                          placeholder={p.body || "Жазба мәтіні"} />
              </>
            ) : (
              <>
                <input className={input} value={p.title ?? ""} onChange={(e) => patch({ title: e.target.value })} placeholder="Заголовок (необязательно)" />
                <textarea className={input} rows={8} value={p.body} onChange={(e) => patch({ body: e.target.value })} placeholder="Текст поста" />
              </>
            )}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {p.files.map((f) => (
                  <div key={f.id} className="relative group">
                    {f.kind === "image" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={f.url} alt="" className="h-24 w-24 object-cover rounded-lg" />
                    ) : (
                      <div className="h-24 w-40 rounded-lg bg-[var(--surface-2)] flex flex-col items-center justify-center gap-1 px-2 text-xs text-[var(--text-muted)]">
                        <FileText size={20} /> <span className="truncate w-full text-center">{f.name}</span>
                      </div>
                    )}
                    <button onClick={() => patch({ files: p.files.filter((x) => x.id !== f.id), file_ids: p.file_ids.filter((x) => x !== f.id) })}
                            className="absolute top-1 right-1 p-1 rounded bg-black/60 text-white"><Trash2 size={12} /></button>
                  </div>
                ))}
              </div>
              <label className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm cursor-pointer">
                <Upload size={14} /> {uploading ? "Загрузка…" : "Фото / файлы"}
                <input type="file" multiple className="hidden" disabled={uploading}
                       accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,video/*"
                       onChange={(e) => { if (e.target.files?.length) addFiles(e.target.files); e.target.value = ""; }} />
              </label>
            </div>
            <div className="flex flex-wrap gap-4 text-sm text-[var(--text)]">
              <label className="flex items-center gap-2"><input type="checkbox" checked={p.pinned} onChange={(e) => patch({ pinned: e.target.checked })} /> Закрепить наверху</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={p.require_ack} onChange={(e) => patch({ require_ack: e.target.checked })} /> Требовать «Ознакомлен»</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={p.allow_comments} onChange={(e) => patch({ allow_comments: e.target.checked })} /> Разрешить комментарии</label>
            </div>
            <label className="block text-xs text-[var(--text-muted)] space-y-1 max-w-xs">
              <span>Опубликовать в (пусто — сразу)</span>
              <input type="datetime-local" className={input} value={toLocalInput(p.publish_at)}
                     onChange={(e) => patch({ publish_at: e.target.value || null })} />
            </label>
          </section>

          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-[var(--text-muted)] uppercase tracking-wide">Кому показать</h2>
            <AudienceEditor value={p.audience} onChange={(a) => patch({ audience: a })} />
          </section>

          {err && <div className="text-sm text-red-400">{err}</div>}
          <div className="flex flex-wrap items-center gap-2 sticky bottom-0 py-3 bg-[var(--bg)]">
            <button onClick={() => save()} disabled={saving} className="rounded-lg bg-[var(--surface-3)] text-[var(--text)] px-4 py-2 text-sm disabled:opacity-50">
              {saving ? "Сохраняем…" : "Сохранить"}
            </button>
            {p.status !== "published" ? (
              <button onClick={() => save("published")} disabled={saving} className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">
                {p.publish_at ? "Запланировать" : "Опубликовать"}
              </button>
            ) : (
              <button onClick={() => save("draft")} disabled={saving} className="rounded-lg bg-[var(--surface-2)] text-[var(--text-muted)] px-4 py-2 text-sm">Снять с публикации</button>
            )}
            {p.status !== "archived" && (
              <button onClick={() => save("archived")} disabled={saving} className="rounded-lg px-4 py-2 text-sm text-[var(--text-subtle)]">В архив</button>
            )}
            {saved && <span className="text-sm text-emerald-500">Сохранено</span>}
          </div>
        </>
      )}
    </div>
  );
}

/** Модерация: все комментарии (удалённые — серым), ответ от имени NOVA. */
function PostComments({ postId }: { postId: number }) {
  const [rows, setRows] = useState<AdminComment[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<AdminComment[]>(`/api/lms/admin/posts/${postId}/comments`).then(setRows).catch((e) => setErr(e.message));
  }, [postId]);
  const dt = (s: string) => new Date(s).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  async function reply() {
    setBusy(true);
    setErr(null);
    try {
      setRows(await api<AdminComment[]>(`/api/lms/admin/posts/${postId}/comments`, { method: "POST", body: { body: text } }));
      setText("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(c: AdminComment) {
    if (!confirm(`Скрыть комментарий «${c.body.slice(0, 40)}»?`)) return;
    await api(`/api/lms/admin/comments/${c.id}`, { method: "DELETE" });
    setRows((r) => (r ?? []).map((x) => (x.id === c.id ? { ...x, deleted: true } : x)));
  }

  if (!rows) return <div className="text-sm text-[var(--text-subtle)]">{err ?? "Загрузка…"}</div>;
  return (
    <div className="space-y-3">
      {rows.length === 0 && <div className="text-sm text-[var(--text-subtle)]">Комментариев пока нет</div>}
      {rows.map((c) => (
        <div key={c.id} className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 ${c.deleted ? "opacity-50" : ""}`}>
          <div className="flex items-center gap-2 text-xs text-[var(--text-subtle)]">
            <span className="font-medium text-[var(--text)]">{c.author}</span>
            {c.staff && <span className="rounded bg-indigo-500/15 text-indigo-400 px-1">NOVA</span>}
            <span>{dt(c.created_at)}</span>
            {c.deleted ? (
              <span className="ml-auto">удалён</span>
            ) : (
              <button onClick={() => remove(c)} className="ml-auto p-1 text-red-400" title="Удалить"><Trash2 size={14} /></button>
            )}
          </div>
          <div className="mt-1 text-sm text-[var(--text)] whitespace-pre-line break-words">{c.body}</div>
        </div>
      ))}
      <div className="space-y-2">
        <textarea className={input} rows={3} value={text} maxLength={1000} onChange={(e) => setText(e.target.value)}
                  placeholder="Ответить от имени NOVA…" />
        {err && <div className="text-sm text-red-400">{err}</div>}
        <button onClick={reply} disabled={busy || !text.trim()}
                className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">
          {busy ? "Отправляем…" : "Ответить"}
        </button>
      </div>
    </div>
  );
}

function PostReport({ postId, title }: { postId: number; title: string }) {
  const [r, setR] = useState<Report | null>(null);
  const [only, setOnly] = useState<"" | "unread" | "noack">("");
  useEffect(() => { api<Report>(`/api/lms/admin/posts/${postId}/report`).then(setR); }, [postId]);
  if (!r) return <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  const dt = (s: string | null) => (s ? new Date(s).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
  const rows = r.rows.filter((x) => !only || (only === "unread" ? !x.read_at : !x.acked_at));
  const s = r.summary;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {[["Адресатов", s.audience], ["Прочитали", `${s.read} · ${s.read_percent}%`], ...(r.post.require_ack ? [["Ознакомились", `${s.acked} · ${s.ack_percent}%`]] : [])].map(([k, v]) => (
          <div key={k as string} className="rounded-xl bg-[var(--surface)] border border-[var(--border)] p-3">
            <div className="text-[11px] text-[var(--text-subtle)]">{k}</div>
            <div className="text-lg font-semibold text-[var(--text)]">{v}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {([["", "Все"], ["unread", "Не прочитали"], ...(r.post.require_ack ? [["noack", "Не ознакомились"]] : [])] as [typeof only, string][]).map(([k, n]) => (
          <button key={k} onClick={() => setOnly(k)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${only === k ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>{n}</button>
        ))}
        <button onClick={() => downloadXlsx(`Пост_${title}`.slice(0, 60), "Прочтения", [
          { header: "Промоутер", value: (x: ReportRow) => x.name },
          { header: "Канал", value: (x) => x.channel },
          { header: "Регион", value: (x) => x.region },
          { header: "Город", value: (x) => x.city },
          { header: "Прочитал", value: (x) => (x.read_at ? dt(x.read_at) : "") },
          { header: "Ознакомлен", value: (x) => (x.acked_at ? dt(x.acked_at) : "") },
        ], rows)}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)]">
          <Download size={14} /> Excel
        </button>
      </div>
      <div className="rounded-xl border border-[var(--border)] overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-[var(--surface-2)] text-[var(--text-muted)] text-left">
            <tr><th className="px-3 py-2">Промоутер</th><th className="px-3 py-2">Канал</th><th className="px-3 py-2">Регион / город</th>
              <th className="px-3 py-2">Прочитал</th>{r.post.require_ack && <th className="px-3 py-2">Ознакомлен</th>}</tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.user_id} className="border-t border-[var(--border)]">
                <td className="px-3 py-2 text-[var(--text)]">{x.name}</td>
                <td className="px-3 py-2">{x.channel}</td>
                <td className="px-3 py-2">{[x.region, x.city].filter(Boolean).join(" / ")}</td>
                <td className={`px-3 py-2 ${x.read_at ? "text-emerald-500" : "text-[var(--text-subtle)]"}`}>{dt(x.read_at)}</td>
                {r.post.require_ack && <td className={`px-3 py-2 ${x.acked_at ? "text-emerald-500" : "text-amber-500"}`}>{dt(x.acked_at)}</td>}
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-[var(--text-subtle)]">Никого</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
