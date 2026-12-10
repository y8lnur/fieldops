"use client";

/** Аватар с загрузкой по нажатию. uploadUrl — куда слать файл (своё фото:
 *  /api/lms/avatar; админ чужое: /api/lms/admin/users/{id}/avatar). */

import { useState } from "react";
import { Camera, Loader2, X } from "lucide-react";
import { api, apiForm } from "@/lib/api";

export function initials(name: string | null | undefined): string {
  if (!name) return "?";
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[1]?.[0] ?? "")).toUpperCase() || "?";
}

/** Аватар для просмотра: нажать — фото крупно (видят все, кто вошёл). */
export function AvatarView({ url, name, size = 36 }: {
  url: string | null | undefined; name: string | null | undefined; size?: number;
}) {
  const [open, setOpen] = useState(false);
  const box = { width: size, height: size };
  if (!url)
    return (
      <div className="rounded-full bg-[var(--surface-2)] text-[var(--text-subtle)] flex items-center justify-center font-bold shrink-0"
           style={{ ...box, fontSize: Math.max(10, size / 3) }}>
        {initials(name)}
      </div>
    );
  return (
    <>
      <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(true); }}
              className="shrink-0 rounded-full" style={box} aria-label="Открыть фото">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="" className="rounded-full object-cover" style={box} />
      </button>
      {open && (
        <div className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex flex-col items-center justify-center p-6 gap-3"
             onClick={() => setOpen(false)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="" className="max-w-[min(90vw,480px)] max-h-[70vh] rounded-2xl object-contain" />
          {name && <div className="text-white text-base font-medium text-center">{name}</div>}
          <button className="text-white/70 text-sm">Закрыть</button>
        </div>
      )}
    </>
  );
}

export function AvatarEdit({ url, name, uploadUrl, size = 36, onChanged, readOnly }: {
  url: string | null | undefined; name: string | null | undefined; uploadUrl: string; size?: number;
  onChanged: () => void; readOnly?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  async function upload(f: File) {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      await apiForm(uploadUrl, fd);
      onChanged();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!confirm("Убрать фото?")) return;
    setBusy(true);
    try { await api(uploadUrl, { method: "DELETE" }); onChanged(); }
    catch (e) { alert((e as Error).message); }
    finally { setBusy(false); }
  }
  const box = { width: size, height: size };
  if (readOnly) return <AvatarView url={url} name={name} size={size} />;
  return (
    <div className="relative shrink-0 group" style={box}>
      <label className="block cursor-pointer" style={box} title={url ? "Сменить фото" : "Загрузить фото"}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" className="rounded-full object-cover" style={box} />
        ) : (
          <div className="rounded-full bg-indigo-500/15 text-indigo-400 flex items-center justify-center font-bold"
               style={{ ...box, fontSize: Math.max(10, size / 3) }}>
            {initials(name)}
          </div>
        )}
        <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text-muted)] flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
          <Camera size={9} />
        </span>
        {busy && (
          <span className="absolute inset-0 rounded-full bg-black/50 flex items-center justify-center">
            <Loader2 size={14} className="animate-spin text-white" />
          </span>
        )}
        <input type="file" accept="image/*" className="hidden" disabled={busy}
               onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
      </label>
      {url && !busy && (
        <button type="button" onClick={() => void remove()} title="Убрать фото"
                className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-black/70 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
          <X size={9} />
        </button>
      )}
    </div>
  );
}
