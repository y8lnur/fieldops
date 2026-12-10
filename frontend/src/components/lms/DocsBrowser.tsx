"use client";

/** Раздел «Документы» для промоутера: папки → документы, поиск, просмотр. */

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Folder, Image as ImageIcon,
  Search, Video, CheckCircle2,
} from "lucide-react";
import { api } from "@/lib/api";

type DocCard = {
  id: number; title: string; description: string | null; cover_url: string | null;
  file_kind: string | null; file_name: string | null; viewed: boolean; folder?: string;
};
type Browse = {
  path: { id: number; title: string }[];
  description?: string | null;
  folders: { id: number; title: string; description: string | null; documents: number }[];
  documents: DocCard[];
};
type Doc = {
  id: number; title: string; description: string | null; body: string | null; cover_url: string | null;
  file: { url: string; name: string; kind: string; size: number } | null;
  path: { id: number; title: string }[];
};

const KIND_ICON: Record<string, typeof FileText> = { video: Video, image: ImageIcon };

export function DocsBrowser({ folderId, base, space = "docs", single = false }: {
  folderId: number | null; base: string; space?: "docs" | "posm" | "apk"; single?: boolean;
}) {
  const [d, setD] = useState<Browse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<DocCard[] | null>(null);

  useEffect(() => {
    api<Browse>(`/api/lms/docs?space=${space}${folderId ? `&folder_id=${folderId}` : ""}`).then(setD).catch((e) => setErr(e.message));
  }, [folderId, space]);
  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) return void setFound(null);
    const t = setTimeout(() => {
      api<Browse>(`/api/lms/docs?space=${space}&q=${encodeURIComponent(s)}`).then((r) => setFound(r.documents));
    }, 300);
    return () => clearTimeout(t);
  }, [q, space]);

  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!d) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  // В разделе одна папка (как в APK) — сразу показываем её содержимое.
  if (!folderId && !found && d.folders.length === 1 && d.documents.length === 0)
    return <DocsBrowser folderId={d.folders[0].id} base={base} space={space} single />;
  const parent = d.path.length > 1 ? `${base}/f/${d.path[d.path.length - 2].id}` : base;

  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-3">
      <label className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
        <Search size={16} className="text-[var(--text-subtle)]" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={space === "posm" ? "Поиск: модель, сеть…" : "Поиск документа"}
               className="flex-1 bg-transparent outline-none text-sm text-[var(--text)]" />
      </label>

      {found ? (
        <>
          <div className="text-xs text-[var(--text-subtle)]">Найдено: {found.length}</div>
          {found.map((x) => <DocRow key={x.id} x={x} base={base} />)}
        </>
      ) : (
        <>
          {folderId && !single && (
            <div className="space-y-1">
              <Link href={parent} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
                <ChevronLeft size={16} /> {d.path.length > 1 ? d.path[d.path.length - 2].title : space === "posm" ? "Весь POSM" : "Все документы"}
              </Link>
              <h1 className="text-lg font-semibold text-[var(--text)]">{d.path[d.path.length - 1]?.title}</h1>
              {d.description && <div className="text-sm text-[var(--text-muted)] whitespace-pre-line">{d.description}</div>}
            </div>
          )}
          {d.folders.map((f) => (
            <Link key={f.id} href={`${base}/f/${f.id}`}
                  className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 hover:border-indigo-500/50">
              <Folder size={22} className="text-amber-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="font-medium text-[var(--text)] truncate">{f.title}</div>
                <div className="text-xs text-[var(--text-subtle)]">{f.documents} док.</div>
              </div>
              <ChevronRight size={18} className="text-[var(--text-subtle)]" />
            </Link>
          ))}
          {d.documents.map((x) => <DocRow key={x.id} x={x} base={base} />)}
          {d.folders.length === 0 && d.documents.length === 0 && (
            <div className="text-center py-16 text-sm text-[var(--text-subtle)]">
              <FileText className="mx-auto mb-2 opacity-50" size={36} /> Здесь пока пусто
            </div>
          )}
        </>
      )}
    </div>
  );
}

function DocRow({ x, base }: { x: DocCard; base: string }) {
  const Icon = KIND_ICON[x.file_kind ?? ""] ?? FileText;
  return (
    <Link href={`${base}/d/${x.id}`}
          className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 hover:border-indigo-500/50">
      {x.cover_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={x.cover_url} alt="" className="h-14 w-14 rounded-lg object-cover shrink-0" loading="lazy" />
      ) : (
        <div className="h-14 w-14 rounded-lg bg-[var(--surface-2)] flex items-center justify-center shrink-0">
          <Icon size={22} className="text-indigo-400" />
        </div>
      )}
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-[var(--text)] leading-snug line-clamp-2">{x.title}</div>
        {x.folder && <div className="text-[11px] text-[var(--text-subtle)] truncate">{x.folder}</div>}
        {!x.folder && x.description && <div className="text-xs text-[var(--text-subtle)] line-clamp-1">{x.description}</div>}
      </div>
      {x.viewed && <CheckCircle2 size={16} className="text-emerald-500 shrink-0" />}
    </Link>
  );
}

export function DocView({ docId, base }: { docId: number; base: string }) {
  const [d, setD] = useState<Doc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<Doc>(`/api/lms/docs/${docId}`).then(setD).catch((e) => setErr(e.message));
  }, [docId]);
  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!d) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  const back = d.path.length ? `${base}/f/${d.path[d.path.length - 1].id}` : base;
  const f = d.file;
  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4 pb-10">
      <Link href={back} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
        <ChevronLeft size={16} /> {d.path[d.path.length - 1]?.title ?? "Документы"}
      </Link>
      <h1 className="text-lg font-semibold text-[var(--text)]">{d.title}</h1>
      {d.description && <div className="text-sm text-[var(--text-muted)] whitespace-pre-line">{d.description}</div>}
      {f?.kind === "video" && <video src={f.url} controls playsInline preload="metadata" className="w-full rounded-xl bg-black" />}
      {f?.kind === "image" && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={f.url} alt="" className="w-full rounded-xl" />
      )}
      {/* PDF во встроенной рамке телефоны не показывают — только на компьютере. */}
      {f?.kind === "pdf" && (
        <iframe src={f.url} className="hidden md:block w-full h-[70vh] rounded-xl border border-[var(--border)] bg-white" />
      )}
      {!f && d.cover_url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={d.cover_url} alt="" className="w-full rounded-xl" />
      )}
      {f && (
        // Тем же окном, не target=_blank: из приложения на главном экране новая
        // вкладка уходит во внешний браузер без входа — файл не открывается.
        <a href={f.url}
           className={`flex items-center gap-3 rounded-xl p-4 ${
             f.kind === "pdf" ? "bg-indigo-500 text-white" : "border border-[var(--border)] bg-[var(--surface)] text-indigo-400"
           }`}>
          {f.kind === "pdf" || f.kind === "image" || f.kind === "video" ? <ExternalLink size={18} /> : <Download size={18} />}
          <span className="flex-1 truncate">{f.kind === "pdf" ? "Открыть документ" : f.name}</span>
          <span className={`text-xs ${f.kind === "pdf" ? "text-white/80" : "text-[var(--text-subtle)]"}`}>{(f.size / 1e6).toFixed(1)} МБ</span>
        </a>
      )}
      {f && <DownloadButton url={f.url} name={f.name} size={f.size} />}
      {d.body && <div className="text-sm leading-relaxed text-[var(--text)] whitespace-pre-line">{d.body}</div>}
    </div>
  );
}


/** «Скачать». iPhone не скачивает файлы ссылкой (PDF/картинки открывает просмотром) —
 *  на телефонах отдаём файл в системное меню «Поделиться» («Сохранить в Файлы» /
 *  «Сохранить изображение»). Safari разрешает share только сразу после нажатия,
 *  поэтому на телефоне файл (до 25 МБ) подгружаем заранее, при открытии документа. */
function DownloadButton({ url, name, size }: { url: string; name: string; size: number }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const touch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

  useEffect(() => {
    if (!touch || size > 25e6) return;
    let off = false;
    fetch(`${url}?download=1`, { credentials: "include" })
      .then((r) => (r.ok ? r.blob() : Promise.reject()))
      .then((b) => { if (!off) setFile(new File([b], name, { type: b.type || "application/octet-stream" })); })
      .catch(() => {});
    return () => { off = true; };
  }, [url, name, size, touch]);

  function save(blob: Blob) {
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  }

  async function go() {
    setErr(null);
    if (touch && file && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name }); // синхронно от нажатия
      } catch (e) {
        const n = (e as Error).name;
        if (n === "NotAllowedError") save(file);
        else if (n !== "AbortError") setErr((e as Error).message);
      }
      return;
    }
    setBusy(true);
    try {
      const r = await fetch(`${url}?download=1`, { credentials: "include" });
      if (!r.ok) throw new Error(`Файл не получен (${r.status})`);
      save(await r.blob());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const waiting = touch && size <= 25e6 && !file;
  return (
    <div className="space-y-1">
      <button onClick={() => void go()} disabled={busy}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] py-3 text-sm text-[var(--text)] disabled:opacity-60">
        <Download size={16} /> {busy ? "Готовим файл…" : waiting ? "Скачать (загружается…)" : "Скачать"}
      </button>
      {touch && <div className="text-[11px] text-[var(--text-subtle)] text-center">На телефоне откроется меню — выберите «Сохранить в Файлы» или «Сохранить изображение»</div>}
      {err && <div className="text-xs text-red-400 text-center">{err}</div>}
    </div>
  );
}
