"use client";

import { useCallback, useEffect, useState } from "react";
import { GalleryHorizontal, Plus, Trash2, Upload } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { AudienceEditor, AudienceRule } from "@/components/lms/AudienceEditor";

type BannerT = {
  id: number; title: string; heading: string | null; subheading: string | null;
  image_file_id: number | null; image_url: string | null; link: string | null;
  position: number; status: "draft" | "published" | "archived"; audience?: AudienceRule[];
  kk?: Kk;
};
/** Казахская версия: своя картинка и тексты; пусто — показывается русская. */
type Kk = { heading: string | null; subheading: string | null; image_file_id: number | null; image_url: string | null };
const EMPTY_KK: Kk = { heading: null, subheading: null, image_file_id: null, image_url: null };
const ST: Record<BannerT["status"], string> = { draft: "Черновик", published: "Опубликован", archived: "В архиве" };
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]";

/** Баннеры на главной (карусель над лентой): ведут контент-менеджеры. */
export default function BannersPage() {
  const [rows, setRows] = useState<BannerT[] | null>(null);
  const [edit, setEdit] = useState<BannerT | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    api<BannerT[]>("/api/lms/admin/banners").then(setRows).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  async function create() {
    try {
      const b = await api<BannerT>("/api/lms/admin/banners", { method: "POST", body: { title: "Новый баннер" } });
      load();
      setEdit(b);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex items-center gap-3">
        <GalleryHorizontal className="text-indigo-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">Баннеры</h1>
        <button onClick={() => void create()} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-1.5 text-sm">
          <Plus size={15} /> Добавить
        </button>
      </div>
      <p className="text-sm text-[var(--text-muted)]">
        Показываются каруселью вверху главной страницы у тех, кому открыт доступ.
      </p>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {rows === null && !err && <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>}
      {rows?.length === 0 && <div className="py-10 text-center text-sm text-[var(--text-subtle)]">Баннеров пока нет</div>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows?.map((b) => (
          <button key={b.id} onClick={() => setEdit(b)}
                  className="text-left rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden hover:border-indigo-400/60 transition">
            {b.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={b.image_url} alt="" className="w-full aspect-[4/3] object-cover" />
            ) : (
              <div className="w-full aspect-[4/3] bg-[var(--surface-2)] flex items-center justify-center text-xs text-[var(--text-subtle)]">
                нет картинки
              </div>
            )}
            <div className="p-3 flex items-center gap-2">
              <div className="flex-1 min-w-0 text-sm font-medium text-[var(--text)] truncate">{b.title}</div>
              <span className={`rounded px-1.5 py-0.5 text-[11px] ${b.status === "published"
                ? "bg-emerald-500/15 text-emerald-400" : "bg-[var(--surface-3)] text-[var(--text-muted)]"}`}>{ST[b.status]}</span>
            </div>
          </button>
        ))}
      </div>
      {edit && <BannerEditor b={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function BannerEditor({ b, onClose, onSaved }: { b: BannerT; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(b);
  const [aud, setAud] = useState<AudienceRule[]>(b.audience ?? [{ kind: "all", value: "" }]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [lang, setLang] = useState<"ru" | "kk">("ru");
  const [kk, setKk] = useState<Kk>(b.kk ?? EMPTY_KK);

  async function upload(f: File) {
    const fd = new FormData();
    fd.append("file", f);
    try {
      const r = await apiForm<{ id: number; url: string }>("/api/lms/files", fd);
      if (lang === "kk") setKk((x) => ({ ...x, image_file_id: r.id, image_url: r.url }));
      else setV((x) => ({ ...x, image_file_id: r.id, image_url: r.url }));
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  // Поля текущей вкладки языка
  const cur = lang === "kk" ? kk : v;
  const setCur = (patch: Partial<Kk>) => (lang === "kk" ? setKk((x) => ({ ...x, ...patch })) : setV((x) => ({ ...x, ...patch })));
  async function save() {
    if (v.status === "published" && !v.image_file_id) {
      setErr("Загрузите картинку: без неё баннер не покажется");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/lms/admin/banners/${b.id}`, { method: "PUT", body: {
        title: v.title.trim() || "Баннер", heading: v.heading?.trim() || null, subheading: v.subheading?.trim() || null,
        image_file_id: v.image_file_id, link: v.link?.trim() || null, position: v.position, status: v.status,
        kk: { heading: kk.heading?.trim() || null, subheading: kk.subheading?.trim() || null, image_file_id: kk.image_file_id } } });
      await api(`/api/lms/audience/banner/${b.id}`, { method: "PUT", body: aud });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    try {
      await api(`/api/lms/admin/banners/${b.id}`, { method: "DELETE" });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-3"
           onClick={(e) => e.stopPropagation()}>
        <label className="block space-y-1 text-xs text-[var(--text-muted)]">
          <span>Название (видно только в этом списке)</span>
          <input className={input} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
        </label>
        <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 text-sm w-fit">
          {([["ru", "РУС"], ["kk", "ҚАЗ"]] as const).map(([k, n]) => (
            <button key={k} onClick={() => setLang(k)}
                    className={`rounded-lg px-4 py-1.5 ${lang === k ? "bg-[var(--bg-elevated)] text-[var(--text)] font-medium shadow-sm" : "text-[var(--text-muted)]"}`}>{n}</button>
          ))}
        </div>
        {lang === "kk" && (
          <div className="text-xs text-[var(--text-subtle)]">Увидят те, у кого выбран казахский язык. Что не заполнено — покажется русская версия.</div>
        )}
        <div className="space-y-2">
          <div className="text-xs text-[var(--text-muted)]">
            {lang === "kk" ? "Картинка на казахском" : "Картинка"} (jpg, png, gif до 10 МБ, лучше квадратная)
          </div>
          {cur.image_url && (
            <div className="flex items-start gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={cur.image_url} alt="" className="max-h-64 rounded-xl" />
              {lang === "kk" && (
                <button onClick={() => setKk((x) => ({ ...x, image_file_id: null, image_url: null }))}
                        className="text-xs text-red-400">Убрать</button>
              )}
            </div>
          )}
          <label className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm cursor-pointer">
            <Upload size={14} /> {cur.image_url ? "Сменить картинку" : "Загрузить картинку"}
            <input type="file" accept="image/*" className="hidden"
                   onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
          </label>
        </div>
        <div className="grid sm:grid-cols-2 gap-3 text-xs text-[var(--text-muted)]">
          <label className="space-y-1 block"><span>Заголовок поверх картинки (необязательно)</span>
            <input className={input} value={cur.heading ?? ""} onChange={(e) => setCur({ heading: e.target.value })} />
          </label>
          <label className="space-y-1 block"><span>Подзаголовок (необязательно)</span>
            <input className={input} value={cur.subheading ?? ""} onChange={(e) => setCur({ subheading: e.target.value })} />
          </label>
        </div>
        <label className="block space-y-1 text-xs text-[var(--text-muted)]">
          <span>Ссылка по нажатию (необязательно): https://… или раздел, например /promoter/learn</span>
          <input className={input} value={v.link ?? ""} onChange={(e) => setV({ ...v, link: e.target.value })} placeholder="https://" />
        </label>
        <div className="grid grid-cols-2 gap-3 text-xs text-[var(--text-muted)]">
          <label className="space-y-1 block"><span>Порядок (меньше — раньше)</span>
            <input type="number" className={input} value={v.position} onChange={(e) => setV({ ...v, position: Number(e.target.value) || 0 })} />
          </label>
          <label className="space-y-1 block"><span>Статус</span>
            <select className={input} value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as BannerT["status"] })}>
              {Object.entries(ST).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
            </select>
          </label>
        </div>
        <div className="text-sm font-medium text-[var(--text)] pt-1">Кому показывать</div>
        <AudienceEditor value={aud} onChange={setAud} />
        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <button onClick={() => void save()} disabled={busy}
                  className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">{busy ? "Сохраняем…" : "Сохранить"}</button>
          <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)]">Закрыть</button>
          <span className="flex-1" />
          {sure ? (
            <button onClick={() => void remove()} className="rounded-lg bg-red-500 text-white px-3 py-2 text-sm">Точно удалить</button>
          ) : (
            <button onClick={() => setSure(true)} className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm text-red-400">
              <Trash2 size={14} /> Удалить
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
