"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Eye, FileText, Folder, FolderPlus, Plus, Trash2, Upload } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { AudienceEditor, AudienceRule } from "@/components/lms/AudienceEditor";

type FileOut = { id: number; name: string; kind: string; url: string; size: number };
type FolderRow = {
  id: number; parent_id: number | null; title: string; description: string | null; position: number;
  status: "published" | "archived"; source: string; audience: AudienceRule[] | null;
};
type DocRow = {
  id: number; folder_id: number; title: string; description: string | null; body: string | null;
  file: FileOut | null; cover_file_id: number | null; position: number;
  status: "published" | "draft" | "archived"; source: string; views: number; staff_only: boolean;
};
type Tree = { folders: FolderRow[]; documents: DocRow[] };
type Sel = { kind: "folder"; id: number } | { kind: "doc"; id: number } | null;
type View = { name: string; role: string; region: string | null; first: string; last: string; views: number };

const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm";
const STATUS: Record<string, string> = { published: "Опубликован", draft: "Черновик", archived: "Архив" };

/** Редактор дерева папок/документов. space: docs — «Документы», posm — «POSM». */
export function DocsAdmin({ space, title }: { space: "docs" | "posm" | "apk"; title: string }) {
  const [t, setT] = useState<Tree | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<Sel>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [showArchived, setShowArchived] = useState(false);

  const load = useCallback(() => api<Tree>(`/api/lms/admin/docs?space=${space}`).then(setT).catch((e) => setErr(e.message)), [space]);
  useEffect(() => { void load(); }, [load]);

  const kids = useMemo(() => {
    const m = new Map<number | null, FolderRow[]>();
    for (const f of t?.folders ?? []) {
      if (!showArchived && f.status === "archived") continue;
      m.set(f.parent_id, [...(m.get(f.parent_id) ?? []), f]);
    }
    return m;
  }, [t, showArchived]);
  const docsIn = (fid: number) =>
    (t?.documents ?? []).filter((d) => d.folder_id === fid && (showArchived || d.status !== "archived"));

  async function addFolder(parent: number | null) {
    const r = await api<{ id: number }>("/api/lms/admin/doc-folders", { method: "POST", body: { space, parent_id: parent, title: "Новая папка" } });
    if (parent) setOpen((o) => new Set(o).add(parent));
    await load();
    setSel({ kind: "folder", id: r.id });
  }
  async function addDoc(folder: number) {
    const r = await api<{ id: number }>("/api/lms/admin/docs", { method: "POST", body: { folder_id: folder, title: "Новый документ", status: "draft" } });
    setOpen((o) => new Set(o).add(folder));
    await load();
    setSel({ kind: "doc", id: r.id });
  }

  function renderFolder(f: FolderRow, depth: number): React.ReactNode {
    const isOpen = open.has(f.id);
    const active = sel?.kind === "folder" && sel.id === f.id;
    return (
      <div key={f.id}>
        <div className={`flex items-center gap-1 rounded-lg pr-2 ${active ? "bg-indigo-500/10" : "hover:bg-[var(--surface-2)]"}`}
             style={{ paddingLeft: depth * 14 }}>
          <button onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(f.id)) n.delete(f.id); else n.add(f.id); return n; })}
                  className="p-1 text-[var(--text-subtle)]">
            {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          <button onClick={() => setSel({ kind: "folder", id: f.id })} className="flex-1 flex items-center gap-2 py-1.5 text-left text-sm min-w-0">
            <Folder size={15} className="text-amber-400 shrink-0" />
            <span className={`truncate ${f.status === "archived" ? "line-through text-[var(--text-subtle)]" : "text-[var(--text)]"}`}>{f.title}</span>
          </button>
        </div>
        {isOpen && (
          <>
            {(kids.get(f.id) ?? []).map((c) => renderFolder(c, depth + 1))}
            {docsIn(f.id).map((d) => (
              <button key={d.id} onClick={() => setSel({ kind: "doc", id: d.id })}
                      className={`w-full flex items-center gap-2 rounded-lg py-1.5 pr-2 text-left text-sm ${sel?.kind === "doc" && sel.id === d.id ? "bg-indigo-500/10" : "hover:bg-[var(--surface-2)]"}`}
                      style={{ paddingLeft: (depth + 1) * 14 + 22 }}>
                <FileText size={14} className="text-indigo-400 shrink-0" />
                <span className={`truncate ${d.status !== "published" ? "text-[var(--text-subtle)]" : "text-[var(--text-muted)]"}`}>{d.title}</span>
                {d.status === "draft" && <span className="text-[10px] text-amber-500">черновик</span>}
                {d.staff_only && <span className="text-[10px] text-sky-400">сотр.</span>}
              </button>
            ))}
          </>
        )}
      </div>
    );
  }

  if (err && !t) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!t) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  const folder = sel?.kind === "folder" ? t.folders.find((f) => f.id === sel.id) : undefined;
  const doc = sel?.kind === "doc" ? t.documents.find((d) => d.id === sel.id) : undefined;

  return (
    <div className="p-6 space-y-4 max-w-7xl">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">{title}</h1>
        <label className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> показать архив
        </label>
        <button onClick={() => void addFolder(null)} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-2 text-sm">
          <FolderPlus size={16} /> Новая папка
        </button>
      </div>
      <div className="grid lg:grid-cols-[340px_1fr] gap-4 items-start">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 max-h-[75vh] overflow-y-auto">
          {(kids.get(null) ?? []).map((f) => renderFolder(f, 0))}
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          {folder ? (
            <FolderEditor key={folder.id} f={folder} folders={t.folders} onSaved={load} onAddFolder={() => addFolder(folder.id)} onAddDoc={() => addDoc(folder.id)}
                          countDocs={(id) => countIn(t, id)} onDeleted={() => { setSel(null); void load(); }} />
          ) : doc ? (
            <DocEditor key={doc.id} d={doc} folders={t.folders} onSaved={load} />
          ) : (
            <div className="py-16 text-center text-sm text-[var(--text-subtle)]">Выберите папку или документ слева</div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Сколько подпапок и документов внутри папки (вместе с ней самой). */
function countIn(t: Tree, id: number): { folders: number; docs: number } {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of t.folders) if (f.parent_id && ids.has(f.parent_id) && !ids.has(f.id)) { ids.add(f.id); grew = true; }
  }
  return { folders: ids.size - 1, docs: t.documents.filter((d) => ids.has(d.folder_id)).length };
}

function folderLabel(folders: FolderRow[], id: number): string {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: string[] = [];
  let cur = byId.get(id);
  while (cur) {
    out.unshift(cur.title);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return out.join(" / ");
}

function SaveBar({ busy, saved, err, onSave }: { busy: boolean; saved: boolean; err: string | null; onSave: () => void }) {
  return (
    <div className="flex items-center gap-3 pt-2">
      <button onClick={onSave} disabled={busy} className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">
        {busy ? "Сохраняем…" : "Сохранить"}
      </button>
      {saved && <span className="text-sm text-emerald-500">Сохранено</span>}
      {err && <span className="text-sm text-red-400">{err}</span>}
    </div>
  );
}

function FolderEditor({ f, folders, onSaved, onAddFolder, onAddDoc, countDocs, onDeleted }: {
  f: FolderRow; folders: FolderRow[]; onSaved: () => void; onAddFolder: () => void; onAddDoc: () => void;
  countDocs: (id: number) => { folders: number; docs: number }; onDeleted: () => void;
}) {
  const [v, setV] = useState(f);
  const [aud, setAud] = useState<AudienceRule[]>(f.audience ?? []);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true); setErr(null);
    try {
      await api(`/api/lms/admin/doc-folders/${f.id}`, { method: "PUT", body: { space: "docs", parent_id: v.parent_id, title: v.title, description: v.description, position: v.position, status: v.status } });
      if (v.parent_id === null) await api(`/api/lms/audience/doc_folder/${f.id}`, { method: "PUT", body: aud });
      setSaved(true);
      onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button onClick={onAddDoc} className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm"><Plus size={14} /> Документ</button>
        <button onClick={onAddFolder} className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm"><FolderPlus size={14} /> Подпапка</button>
      </div>
      <input className={input} value={v.title} onChange={(e) => { setV({ ...v, title: e.target.value }); setSaved(false); }} placeholder="Название папки" />
      <textarea className={input} rows={3} value={v.description ?? ""} onChange={(e) => { setV({ ...v, description: e.target.value }); setSaved(false); }} placeholder="Описание (необязательно)" />
      <div className="grid sm:grid-cols-3 gap-3 text-xs text-[var(--text-muted)]">
        <label className="space-y-1 sm:col-span-2"><span>Лежит в</span>
          <select className={input} value={v.parent_id ?? ""} onChange={(e) => setV({ ...v, parent_id: e.target.value ? Number(e.target.value) : null })}>
            <option value="">— корень —</option>
            {folders.filter((x) => x.id !== f.id).map((x) => <option key={x.id} value={x.id}>{folderLabel(folders, x.id)}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span>Порядок</span>
          <input type="number" className={input} value={v.position} onChange={(e) => setV({ ...v, position: Number(e.target.value) || 0 })} />
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm text-[var(--text)]">
        <input type="checkbox" checked={v.status === "archived"} onChange={(e) => setV({ ...v, status: e.target.checked ? "archived" : "published" })} /> В архиве (промоутеры не видят)
      </label>
      {v.parent_id === null ? (
        <div className="space-y-2">
          <div className="text-sm font-medium text-[var(--text)]">Кому видна папка</div>
          <AudienceEditor value={aud} onChange={setAud} />
        </div>
      ) : (
        <div className="text-xs text-[var(--text-subtle)]">Кому видно — как у корневой папки «{folderLabel(folders, f.id).split(" / ")[0]}».</div>
      )}
      <SaveBar busy={busy} saved={saved} err={err} onSave={() => void save()} />
      <div className="border-t border-[var(--border)] pt-3">
        <button
          onClick={async () => {
            const c = countDocs(f.id);
            const what = [c.folders && `${c.folders} подпап.`, c.docs && `${c.docs} документ(ов)`].filter(Boolean).join(" и ");
            if (!window.confirm(`Удалить папку «${f.title}»${what ? ` вместе с содержимым: ${what}` : ""}? Восстановить нельзя.`)) return;
            setBusy(true); setErr(null);
            try {
              await api(`/api/lms/admin/doc-folders/${f.id}`, { method: "DELETE" });
              onDeleted();
            } catch (e) { setErr((e as Error).message); setBusy(false); }
          }}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-red-400 hover:bg-red-500/10 disabled:opacity-50">
          <Trash2 size={14} /> Удалить папку вместе с содержимым
        </button>
        <div className="text-[11px] text-[var(--text-subtle)] mt-1">Если нужно просто скрыть — отметьте «В архиве»: это можно вернуть.</div>
      </div>
    </div>
  );
}

function DocEditor({ d, folders, onSaved }: { d: DocRow; folders: FolderRow[]; onSaved: () => void }) {
  const [v, setV] = useState(d);
  const [busy, setBusy] = useState(false);
  const [up, setUp] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [views, setViews] = useState<View[] | null>(null);
  const set = (p: Partial<DocRow>) => { setV((x) => ({ ...x, ...p })); setSaved(false); };

  async function upload(file: File, what: "file" | "cover") {
    setUp(what); setErr(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await apiForm<FileOut>("/api/lms/files", fd);
      if (what === "file") set({ file: r });
      else set({ cover_file_id: r.id });
    } catch (e) { setErr((e as Error).message); } finally { setUp(null); }
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      await api(`/api/lms/admin/docs/${d.id}`, { method: "PUT", body: {
        folder_id: v.folder_id, title: v.title, description: v.description, body: v.body,
        file_id: v.file?.id ?? null, cover_file_id: v.cover_file_id, position: v.position, status: v.status,
        staff_only: v.staff_only } });
      setSaved(true);
      onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-3">
      <input className={input} value={v.title} onChange={(e) => set({ title: e.target.value })} placeholder="Название документа" />
      <textarea className={input} rows={2} value={v.description ?? ""} onChange={(e) => set({ description: e.target.value })} placeholder="Короткое описание (видно в списке)" />
      <textarea className={input} rows={6} value={v.body ?? ""} onChange={(e) => set({ body: e.target.value })} placeholder="Текст документа (необязательно)" />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {v.file && <a href={v.file.url} target="_blank" rel="noreferrer" className="text-indigo-400 truncate max-w-xs">{v.file.name}</a>}
        <Pick label={up === "file" ? "Загрузка…" : v.file ? "Заменить файл" : "Загрузить файл"} accept="*/*" onFile={(f) => void upload(f, "file")} />
        {v.file && <button onClick={() => set({ file: null })} className="text-xs text-[var(--text-subtle)]">убрать файл</button>}
      </div>
      <div className="flex items-center gap-3 text-sm">
        {v.cover_file_id && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/api/lms/files/${v.cover_file_id}`} alt="" className="h-14 w-14 rounded-lg object-cover" />
        )}
        <Pick label={up === "cover" ? "Загрузка…" : v.cover_file_id ? "Сменить обложку" : "Обложка"} accept="image/*" onFile={(f) => void upload(f, "cover")} />
      </div>
      <div className="grid sm:grid-cols-3 gap-3 text-xs text-[var(--text-muted)]">
        <label className="space-y-1"><span>Папка</span>
          <select className={input} value={v.folder_id} onChange={(e) => set({ folder_id: Number(e.target.value) })}>
            {folders.map((x) => <option key={x.id} value={x.id}>{folderLabel(folders, x.id)}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span>Статус</span>
          <select className={input} value={v.status} onChange={(e) => set({ status: e.target.value as DocRow["status"] })}>
            {Object.entries(STATUS).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span>Порядок</span>
          <input type="number" className={input} value={v.position} onChange={(e) => set({ position: Number(e.target.value) || 0 })} />
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm text-[var(--text)]">
        <input type="checkbox" checked={v.staff_only} onChange={(e) => set({ staff_only: e.target.checked })} />
        Только сотрудникам (промоутеры не видят)
      </label>
      <SaveBar busy={busy} saved={saved} err={err} onSave={() => void save()} />
      <div className="border-t border-[var(--border)] pt-3">
        <button onClick={() => api<View[]>(`/api/lms/admin/docs/${d.id}/views`).then(setViews)}
                className="inline-flex items-center gap-1.5 text-sm text-indigo-400"><Eye size={14} /> Кто открывал · {d.views}</button>
        {views && (
          <div className="mt-2 max-h-72 overflow-y-auto text-sm">
            {views.map((x, i) => (
              <div key={i} className="flex gap-3 py-1 border-b border-[var(--border)]">
                <span className="flex-1 text-[var(--text)]">{x.name}</span>
                <span className="text-xs text-[var(--text-subtle)]">{x.region ?? ""}</span>
                <span className="text-xs text-[var(--text-subtle)] tabular-nums">{new Date(x.last).toLocaleDateString("ru-RU")}</span>
              </div>
            ))}
            {views.length === 0 && <div className="text-[var(--text-subtle)]">Пока никто</div>}
          </div>
        )}
      </div>
    </div>
  );
}

function Pick({ label, accept, onFile }: { label: string; accept: string; onFile: (f: File) => void }) {
  return (
    <label className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm cursor-pointer">
      <Upload size={14} /> {label}
      <input type="file" accept={accept} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
    </label>
  );
}
