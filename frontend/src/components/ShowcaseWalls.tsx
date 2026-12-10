"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Plus, Trash2, Upload, X } from "lucide-react";
import { api, apiForm } from "@/lib/api";

/**
 * «Стена» (Витрина, с приложения 0.5.0): несколько телефонов в ряд показывают один ролик,
 * картинку, бегущую строку или проезжающую картинку — каждый свой кусок, будто один экран.
 */
type WallKind = "video" | "image" | "move" | "text" | "numbers";
type FileOut = { id: number; name: string; kind: string; size: number; url: string };
type WallStyle = { color?: string; bg?: string; size_pct?: number; speed_mm_s?: number; dir?: "ltr" | "rtl"; font?: string };
type WallDevice = { id: number; shop: string | null; model: string | null; label: string | null;
  app_version: string | null; ok_version: boolean; online: boolean; is_active: boolean };
type Wall = { id: number; title: string; device_ids: number[]; devices: WallDevice[]; kind: WallKind;
  file_id: number | null; file: FileOut | null; text: string | null; style: WallStyle; gap_mm: number; is_active: boolean };
type Dev = { id: number; shop: string | null; model: string | null; label: string | null; is_active: boolean; app_version: string | null };

const KIND: Record<WallKind, { name: string; hint: string }> = {
  numbers: { name: "Номера", hint: "Крупный номер на каждом телефоне и бегущая полоса — расставить по порядку и подобрать зазор" },
  text: { name: "Бегущая строка", hint: "Текст едет через все телефоны" },
  move: { name: "Проезд картинки", hint: "Картинка (например, машина в PNG без фона или GIF с крутящимися колёсами) проезжает через все экраны" },
  video: { name: "Ролик на весь ряд", hint: "Широкий ролик растягивается на весь ряд, каждый телефон показывает свою часть" },
  image: { name: "Картинка на весь ряд", hint: "Широкая картинка или GIF на весь ряд (можно PDF — возьмём первую страницу)" },
};
const btn = "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm";
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]";
const devName = (d: { id: number; shop: string | null; model: string | null; label: string | null }) =>
  `№${d.id} · ${d.shop ?? "без магазина"}${d.model ? ` · ${d.model}` : ""}${d.label ? ` · ${d.label}` : ""}`;

/** «0.5.0» → 500 (как versionCode приложения). */
const verCode = (v: string | null | undefined) => {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? "");
  return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : 0;
};

export function WallsTab() {
  const [rows, setRows] = useState<Wall[] | null>(null);
  const [devs, setDevs] = useState<Dev[]>([]);
  const [edit, setEdit] = useState<Wall | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    api<Wall[]>("/api/showcase/admin/walls").then(setRows).catch((e) => setErr(e.message));
    api<{ devices: Dev[] }>("/api/showcase/admin/devices").then((r) => setDevs(r.devices)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  async function create() {
    try {
      const w = await api<Wall>("/api/showcase/admin/walls", { method: "POST", body: { title: "Новая стена", kind: "numbers" } });
      load();
      setEdit(w);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-[var(--text-muted)]">
        Поставьте несколько телефонов в ряд — они покажут одну бегущую строку, проезжающую машину или широкий ролик,
        будто это один экран. Телефоны сверяют часы с сервером и попадают в один кадр сами. Пока «стена» включена,
        её телефоны показывают только её. Нужна версия приложения 0.5.0; лучше, чтобы телефоны были одной модели.
      </p>
      <button onClick={() => void create()} className={`${btn} bg-indigo-500 text-white`}><Plus size={15} /> Новая стена</button>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {rows === null && !err && <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>}
      {rows?.length === 0 && <div className="text-sm text-[var(--text-subtle)]">Стен пока нет.</div>}
      <div className="grid gap-3 sm:grid-cols-2">
        {rows?.map((w) => (
          <button key={w.id} onClick={() => setEdit(w)}
                  className="text-left rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2 hover:border-indigo-400/60">
            <div className="flex items-center gap-2">
              <span className="font-medium text-[var(--text)] flex-1">{w.title}</span>
              <span className={`rounded px-1.5 py-0.5 text-[11px] ${w.is_active ? "bg-emerald-500/15 text-emerald-400" : "bg-[var(--surface-3)] text-[var(--text-muted)]"}`}>
                {w.is_active ? "Включена" : "Выключена"}
              </span>
            </div>
            <div className="text-xs text-[var(--text-muted)]">{KIND[w.kind].name} · {w.devices.length} тел. · зазор {w.gap_mm} мм</div>
            <WallPreview w={w} small />
          </button>
        ))}
      </div>
      {edit && <WallEditor w={edit} devs={devs} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

/** Примерный вид: ряд телефонов с зазорами, у каждого — свой кусок общего холста. */
function WallPreview({ w, small }: { w: Pick<Wall, "kind" | "file" | "text" | "style" | "gap_mm" | "device_ids">; small?: boolean }) {
  const n = Math.max(w.device_ids.length, 2);
  const fw = small ? 44 : 84;               // ширина экрана в превью, px (≈ 72 мм)
  const fh = Math.round(fw * 2.17);
  const k = fw / 72;                        // px превью на мм
  const gap = Math.round(w.gap_mm * k);
  const total = n * fw + (n - 1) * gap;
  const st = w.style ?? {};
  const speed = Math.max(5, st.speed_mm_s ?? 60) * k; // px/с
  const sizePct = st.size_pct ?? (w.kind === "move" ? 40 : 35);
  const ltr = st.dir === "ltr";
  const dur = (total * 1.6) / speed;
  const anim = `wall-run-${ltr ? "l" : "r"}`;
  const runner = (child: ReactNode) => (
    <div className="absolute top-0 bottom-0 flex items-center whitespace-nowrap"
         style={{ left: 0, animation: `${anim} ${dur.toFixed(2)}s linear infinite` }}>{child}</div>
  );
  return (
    <div className="flex items-end overflow-x-auto pb-1" style={{ gap }}>
      <style>{`@keyframes wall-run-r { from { transform: translateX(${total}px) } to { transform: translateX(-100%) } }
@keyframes wall-run-l { from { transform: translateX(-100%) } to { transform: translateX(${total}px) } }`}</style>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="relative shrink-0 overflow-hidden rounded-[8px] border-2 border-neutral-700"
             style={{ width: fw, height: fh, background: st.bg ?? "#000" }}>
          <div className="absolute top-0 bottom-0" style={{ left: -i * (fw + gap), width: total }}>
            {w.kind === "video" && w.file && (
              <video src={w.file.url} muted loop autoPlay playsInline className="absolute inset-0 w-full h-full object-cover" />
            )}
            {w.kind === "image" && w.file && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={w.file.url} alt="" className="absolute inset-0 w-full h-full object-cover" />
            )}
            {w.kind === "text" && runner(
              <span style={{ color: st.color ?? "#fff", fontSize: fh * sizePct / 100, fontWeight: 700, lineHeight: 1 }}>{w.text || "Текст"}</span>)}
            {w.kind === "move" && w.file && runner(
              // eslint-disable-next-line @next/next/no-img-element
              <img src={w.file.url} alt="" style={{ height: fh * sizePct / 100, maxWidth: "none" }} />)}
          </div>
          {w.kind === "numbers" && (
            <div className="absolute inset-0 flex items-center justify-center font-bold text-white" style={{ fontSize: fh * 0.3 }}>{i + 1}</div>
          )}
        </div>
      ))}
    </div>
  );
}

function WallEditor({ w, devs, onClose, onSaved }: { w: Wall; devs: Dev[]; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Wall>(w);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const set = (p: Partial<Wall>) => setV((x) => ({ ...x, ...p }));
  const setSt = (p: Partial<WallStyle>) => setV((x) => ({ ...x, style: { ...x.style, ...p } }));
  const byId = new Map(devs.map((d) => [d.id, d]));
  const info = new Map(w.devices.map((d) => [d.id, d]));
  const free = devs.filter((d) => d.is_active && !v.device_ids.includes(d.id));
  const needsFile = v.kind === "video" || v.kind === "image" || v.kind === "move";

  const move = (i: number, dir: -1 | 1) => {
    const ids = [...v.device_ids];
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    set({ device_ids: ids });
  };

  async function upload(f: File) {
    const fd = new FormData();
    fd.append("file", f);
    setUploading(true);
    setErr(null);
    try {
      if (/\.pdf$/i.test(f.name) || f.type === "application/pdf") {
        const r = await apiForm<{ files: FileOut[] }>("/api/showcase/admin/pdf", fd);
        set({ file_id: r.files[0].id, file: r.files[0] });
      } else {
        const r = await apiForm<FileOut>("/api/lms/files", fd);
        set({ file_id: r.id, file: r });
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function save(active?: boolean) {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/showcase/admin/walls/${w.id}`, { method: "PUT", body: {
        title: v.title, device_ids: v.device_ids, kind: v.kind, file_id: needsFile ? v.file_id : null,
        text: v.text, style: v.style, gap_mm: v.gap_mm, is_active: active ?? v.is_active,
      } });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    try {
      await api(`/api/showcase/admin/walls/${w.id}`, { method: "DELETE" });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-3xl max-h-[94vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-4"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <input className={`${input} text-base font-medium`} value={v.title} onChange={(e) => set({ title: e.target.value })} />
          <button onClick={onClose} className="text-[var(--text-subtle)]"><X size={20} /></button>
        </div>

        <div className="space-y-2">
          <div className="text-sm font-medium text-[var(--text)]">Телефоны слева направо</div>
          {v.device_ids.length === 0 && <div className="text-xs text-[var(--text-subtle)]">Добавьте хотя бы два телефона.</div>}
          {v.device_ids.map((id, i) => {
            const d = byId.get(id);
            const inf = info.get(id);
            const ver = d?.app_version ?? inf?.app_version;
            const okVer = verCode(ver) >= 500;
            return (
              <div key={id} className="flex items-center gap-2 rounded-lg border border-[var(--border)] px-2 py-1.5 text-sm">
                <span className="w-6 text-center font-bold text-indigo-400">{i + 1}</span>
                <span className="flex-1 text-[var(--text)]">{d ? devName(d) : `№${id}`}</span>
                {!okVer && <span className="text-[11px] text-amber-500">версия {ver ?? "?"} — нужна 0.5.0</span>}
                <button onClick={() => move(i, -1)} disabled={i === 0} className="text-[var(--text-subtle)] disabled:opacity-30"><ArrowLeft size={15} /></button>
                <button onClick={() => move(i, 1)} disabled={i === v.device_ids.length - 1} className="text-[var(--text-subtle)] disabled:opacity-30"><ArrowRight size={15} /></button>
                <button onClick={() => set({ device_ids: v.device_ids.filter((x) => x !== id) })} className="text-[var(--text-subtle)] hover:text-red-400"><X size={15} /></button>
              </div>
            );
          })}
          {free.length > 0 && (
            <select className={`${input} w-auto`} value="" onChange={(e) => e.target.value && set({ device_ids: [...v.device_ids, Number(e.target.value)] })}>
              <option value="">+ телефон…</option>
              {free.map((d) => <option key={d.id} value={d.id}>{devName(d)}</option>)}
            </select>
          )}
          <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            Зазор между экранами (рамки телефонов), мм:
            <input type="number" min={0} max={100} className={`${input} w-20`} value={v.gap_mm}
                   onChange={(e) => set({ gap_mm: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })} />
          </label>
          <div className="text-[11px] text-[var(--text-subtle)]">
            Номер телефона на платформе виден на вкладке «Телефоны». Удобно сначала включить «Номера»: на каждом телефоне
            появится крупная цифра — расставьте по порядку; по бегущей полосе подберите зазор, чтобы она шла ровно.
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-sm font-medium text-[var(--text)]">Что показывать</div>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(KIND) as WallKind[]).map((k) => (
              <button key={k} onClick={() => set({ kind: k })}
                      className={`rounded-lg border px-3 py-1.5 text-sm ${v.kind === k ? "border-indigo-400 text-[var(--text)]" : "border-[var(--border)] text-[var(--text-muted)]"}`}>
                {KIND[k].name}
              </button>
            ))}
          </div>
          <div className="text-xs text-[var(--text-subtle)]">{KIND[v.kind].hint}</div>

          {needsFile && (
            <div className="flex flex-wrap items-center gap-2">
              <label className={`${btn} bg-[var(--surface-2)] border border-[var(--border)] cursor-pointer text-[var(--text)]`}>
                <Upload size={14} /> {uploading ? "Загружаем…" : v.file ? "Заменить файл" : "Загрузить файл"}
                <input type="file" className="hidden" disabled={uploading}
                       accept={v.kind === "video" ? "video/mp4,video/*" : v.kind === "image" ? "image/*,application/pdf,.pdf" : "image/png,image/webp,image/*"}
                       onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
              </label>
              {v.file && <span className="text-xs text-[var(--text-muted)]">{v.file.name} · {(v.file.size / 1e6).toFixed(1)} МБ</span>}
            </div>
          )}
          {v.kind === "video" && (
            <div className="text-[11px] text-[var(--text-subtle)]">
              Ролик лучше снимать широким: ширина ≈ число телефонов × ширина одного (например, для 4 телефонов — 4320×2340).
              Звука нет. Ролик крутится по кругу.
            </div>
          )}
          {v.kind === "text" && (
            <input className={input} placeholder="Например: NOVA Z9e Pro — 129 990 ₸ · Kaspi 0-0-12" value={v.text ?? ""}
                   onChange={(e) => set({ text: e.target.value })} />
          )}
          {(v.kind === "text" || v.kind === "move") && (
            <div className="grid sm:grid-cols-2 gap-3 text-xs text-[var(--text-muted)]">
              <label className="block space-y-1">
                <span>Размер: <b className="text-[var(--text)]">{v.style.size_pct ?? (v.kind === "move" ? 40 : 35)}%</b> высоты экрана</span>
                <input type="range" min={10} max={90} value={v.style.size_pct ?? (v.kind === "move" ? 40 : 35)} className="w-full accent-indigo-500"
                       onChange={(e) => setSt({ size_pct: Number(e.target.value) })} />
              </label>
              <label className="block space-y-1">
                <span>Скорость: <b className="text-[var(--text)]">{v.style.speed_mm_s ?? 60}</b> мм/с</span>
                <input type="range" min={10} max={400} step={5} value={v.style.speed_mm_s ?? 60} className="w-full accent-indigo-500"
                       onChange={(e) => setSt({ speed_mm_s: Number(e.target.value) })} />
              </label>
              <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 w-fit">
                {([["rtl", "← справа налево"], ["ltr", "слева направо →"]] as const).map(([k, n]) => (
                  <button key={k} onClick={() => setSt({ dir: k })}
                          className={`rounded-lg px-2.5 py-1 ${(v.style.dir ?? "rtl") === k ? "bg-[var(--bg-elevated)] text-[var(--text)] font-medium shadow-sm" : ""}`}>{n}</button>
                ))}
              </div>
              <div className="flex items-center gap-3">
                {v.kind === "text" && (
                  <label className="flex items-center gap-1.5">
                    <input type="color" value={v.style.color ?? "#FFFFFF"} onChange={(e) => setSt({ color: e.target.value.toUpperCase() })}
                           className="w-8 h-8 rounded border border-[var(--border)] p-0" /> текст
                  </label>
                )}
                <label className="flex items-center gap-1.5">
                  <input type="color" value={v.style.bg ?? "#000000"} onChange={(e) => setSt({ bg: e.target.value.toUpperCase() })}
                         className="w-8 h-8 rounded border border-[var(--border)] p-0" /> фон
                </label>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-1">
          <div className="text-xs text-[var(--text-muted)]">Как будет (примерно)</div>
          <div className="rounded-xl bg-neutral-900 p-3"><WallPreview w={v} /></div>
        </div>

        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="flex flex-wrap items-center gap-2">
          {v.is_active ? (
            <>
              <button onClick={() => void save(true)} disabled={busy || uploading} className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">
                {busy ? "Сохраняем…" : "Сохранить"}
              </button>
              <button onClick={() => void save(false)} disabled={busy} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--text)]">Выключить</button>
            </>
          ) : (
            <>
              <button onClick={() => void save(true)} disabled={busy || uploading} className="rounded-lg bg-emerald-600 text-white px-4 py-2 text-sm disabled:opacity-50">
                {busy ? "Включаем…" : "Сохранить и включить"}
              </button>
              <button onClick={() => void save(false)} disabled={busy || uploading} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--text)]">Сохранить черновик</button>
            </>
          )}
          <span className="flex-1" />
          {sure ? (
            <button onClick={() => void remove()} className="rounded-lg bg-red-500 text-white px-3 py-2 text-sm">Точно удалить</button>
          ) : (
            <button onClick={() => setSure(true)} className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm text-red-400"><Trash2 size={14} /> Удалить</button>
          )}
        </div>
        <div className="text-[11px] text-[var(--text-subtle)]">Телефоны узнают об изменениях в течение 3 минут. Показ идёт, когда телефон в режиме заставки.</div>
      </div>
    </div>
  );
}
