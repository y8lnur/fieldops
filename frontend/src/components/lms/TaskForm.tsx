"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Camera, CheckCircle2, ChevronLeft, Clock, ImagePlus, ListChecks, Loader2, X } from "lucide-react";
import { api, apiForm, ApiError } from "@/lib/api";
import { getLang } from "@/lib/lang";
import { PhotoViewer } from "@/components/lms/PhotoViewer";

type Item = {
  id: number;
  type: "text" | "link" | "number" | "photo" | "single" | "multi" | "info" | "shop";
  label: string;
  required: boolean;
  config: { options?: { id: string | number; text: string }[]; done?: ShopDone[] };
};
type ShopDone = { id: number; text: string; n: number; last: string; who: string[] };
type Sub = { id: number; status: string; answers: Record<string, unknown>; review_note: string | null; submitted_at: string | null };
/** еженедельное задание: неделя, которую сейчас можно сдать (key — понедельник) */
type Week = { key: string; label: string; current: boolean; submission: Sub | null };
type Task = {
  id: number;
  title: string;
  description: string | null;
  items: Item[];
  recurrence: "once" | "weekly" | "always";
  my_count?: number | null;
  deadline_at: string | null;
  points: number;
  needs_geo: boolean;
  submitted_text: string;
  success_text: string;
  submission: Sub | null;
  can_submit: boolean;
  weeks?: Week[] | null;
  /** понедельник до 12:00 — ответ сам идёт за прошлую неделю */
  week_auto?: string | null;
};

const STATUS: Record<string, [string, string]> = {
  submitted: ["На проверке", "bg-amber-500/10 text-amber-500"],
  rework: ["Требует доработки — исправьте и отправьте снова", "bg-sky-500/10 text-sky-400"],
  rejected: ["Отклонено", "bg-red-500/10 text-red-400"],
  approved: ["Принято", "bg-emerald-500/10 text-emerald-500"],
  archived: ["Архив EKVIO", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
};
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2.5 text-sm";

function getGeo(): Promise<{ lat: number; lon: number } | null> {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition(
      (p) => res({ lat: p.coords.latitude, lon: p.coords.longitude }),
      () => res(null),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  });
}

/** Форма задания — у промоутера и у сотрудников; base — куда «К заданиям». */
export function TaskForm({ taskId, base }: { taskId: string; base: string }) {
  const [t, setT] = useState<Task | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [missing, setMissing] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ ids: number[]; i: number } | null>(null);
  const [week, setWeek] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Task>(`/api/lms/tasks/${taskId}?lang=${getLang()}`)
      .then((d) => {
        setT(d);
        const ws = d.weeks ?? [];
        const w = d.week_auto ?? (ws.length === 1 ? ws[0].key : null);
        setWeek(w);
        const s = w ? ws.find((x) => x.key === w)?.submission ?? null : d.submission;
        // На доработке — подставляем прошлый ответ, чтобы не заполнять заново.
        setAnswers(s?.status === "rework" ? s.answers : {});
      })
      .catch((e) => setErr(e.message));
  }, [taskId]);
  useEffect(load, [load]);

  const set = (id: number, v: unknown) => setAnswers((a) => ({ ...a, [id]: v }));

  async function addPhotos(it: Item, files: FileList) {
    setUploading(it.id);
    try {
      const ids = Array.isArray(answers[it.id]) ? [...(answers[it.id] as number[])] : [];
      for (const f of Array.from(files)) {
        const fd = new FormData();
        fd.append("file", f);
        const r = await apiForm<{ id: number }>("/api/lms/files", fd);
        ids.push(r.id);
      }
      set(it.id, ids);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setUploading(null);
    }
  }

  async function submit() {
    if (!t) return;
    if ((t.weeks?.length ?? 0) > 1 && !week) {
      setErr("Выберите, за какую неделю отчёт");
      return;
    }
    setBusy(true);
    setErr(null);
    setMissing([]);
    try {
      const geo = t.needs_geo ? await getGeo() : null;
      const r = await api<{ message: string }>(`/api/lms/tasks/${t.id}/submit`, {
        method: "POST",
        body: { answers, lat: geo?.lat ?? null, lon: geo?.lon ?? null, week },
      });
      setDone(r.message);
    } catch (e) {
      const d = e instanceof ApiError ? (e.body as { detail?: { missing?: number[]; message?: string } }) : null;
      if (d?.detail?.missing) {
        setMissing(d.detail.missing);
        setErr(d.detail.message ?? "Заполните все поля");
      } else setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!t) return <div className="p-6 text-sm text-[var(--text-subtle)]">{err ?? "Загрузка…"}</div>;

  if (done)
    return (
      <div className="max-w-2xl mx-auto w-full px-4 py-16 text-center space-y-3">
        <CheckCircle2 size={56} className="mx-auto text-emerald-500" />
        <div className="text-lg font-semibold text-[var(--text)]">Отправлено</div>
        <div className="text-sm text-[var(--text-muted)]">{done}</div>
        <div className="flex flex-wrap justify-center gap-2 mt-4">
          {t.recurrence === "always" && (
            <button onClick={() => { setDone(null); setAnswers({}); load(); }}
                    className="rounded-xl bg-indigo-500 text-white px-6 py-3">Ещё один отчёт</button>
          )}
          <Link href={base} className={`rounded-xl px-6 py-3 ${t.recurrence === "always" ? "bg-[var(--surface-2)] text-[var(--text)]" : "bg-indigo-500 text-white"}`}>К заданиям</Link>
        </div>
      </div>
    );

  const weeks = t.weeks ?? [];
  const sel = weeks.find((w) => w.key === week) ?? null;
  // открытых недель две и неделя не выбрана — ответа ещё нет
  const sub = weeks.length ? sel?.submission ?? null : t.submission;
  const readOnly = !t.can_submit;
  const pickWeek = (w: Week) => {
    setWeek(w.key);
    setErr(null);
    if (w.submission?.status === "rework") setAnswers(w.submission.answers);
  };
  const shown = readOnly ? (sub?.answers ?? {}) : answers;

  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4 pb-28">
      <div className="flex items-center gap-3">
        <Link href={base} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
          <ChevronLeft size={16} /> Задания
        </Link>
        {/* Сотрудникам: свои прошлые ответы и ответы подопечных — на странице проверки. */}
        {base.startsWith("/app/") && (
          <Link href={`/app/tasks/${t.id}?tab=review&who=me`}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)]">
            <ListChecks size={14} /> Ответы: мои и команды
          </Link>
        )}
      </div>
      <h1 className="text-lg font-semibold text-[var(--text)]">{t.title}</h1>
      {t.deadline_at && (
        <div className="text-xs text-[var(--text-muted)] flex items-center gap-1">
          <Clock size={12} /> Срок: {new Date(t.deadline_at).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}
        </div>
      )}
      {t.description && <div className="text-sm text-[var(--text)] whitespace-pre-line leading-relaxed">{t.description}</div>}
      {t.recurrence === "always" && (
        <div className="text-xs text-[var(--text-muted)]">Сдаётся по каждому визиту · вы уже отправили: {t.my_count ?? 0}</div>
      )}

      {weeks.length > 1 && (
        <div className={`rounded-xl border p-3 space-y-2 bg-[var(--surface)] ${err && !week ? "border-red-500" : "border-[var(--border)]"}`}>
          <div className="text-sm font-medium text-[var(--text)]">За какую неделю отчёт?</div>
          <div className="grid grid-cols-2 gap-2">
            {weeks.map((w) => (
              <button key={w.key} type="button" onClick={() => pickWeek(w)}
                      className={`rounded-lg border px-3 py-2.5 text-sm text-left ${week === w.key ? "border-indigo-500 bg-indigo-500/10" : "border-[var(--border)]"}`}>
                <div className="font-medium text-[var(--text)]">{w.current ? "За эту неделю" : "За прошлую неделю"}</div>
                <div className="text-xs text-[var(--text-muted)]">{w.label}</div>
                {w.submission?.status === "rework" && <div className="text-xs text-sky-400">Требует доработки</div>}
              </button>
            ))}
          </div>
        </div>
      )}
      {weeks.length === 1 && !weeks[0].current && (
        <div className="rounded-xl p-3 text-sm bg-indigo-500/10 text-indigo-400">
          <div className="font-medium">Отчёт за прошлую неделю</div>
          <div className="text-xs opacity-80">{weeks[0].label}</div>
        </div>
      )}

      {sub && (
        <div className={`rounded-xl p-3 text-sm ${STATUS[sub.status]?.[1] ?? ""}`}>
          <div className="font-medium">{STATUS[sub.status]?.[0] ?? sub.status}</div>
          {sub.review_note && <div className="mt-1 text-[var(--text)]">Комментарий: {sub.review_note}</div>}
          {t.recurrence === "weekly" && sub.status !== "rework" && <div className="mt-1 text-xs opacity-80">Следующий отчёт — с понедельника.</div>}
        </div>
      )}

      {t.items.map((it) => {
        const v = shown[it.id];
        const bad = missing.includes(it.id);
        if (it.type === "info") return <div key={it.id} className="text-sm text-[var(--text-muted)] whitespace-pre-line">{it.label}</div>;
        return (
          <div key={it.id} className={`rounded-xl border p-4 space-y-2 bg-[var(--surface)] ${bad ? "border-red-500" : "border-[var(--border)]"}`}>
            <div className="text-sm font-medium text-[var(--text)]">{it.label}{it.required && <span className="text-red-400"> *</span>}</div>
            {(it.type === "text" || it.type === "link" || it.type === "number") && (
              it.type === "text" ? (
                <textarea className={input} rows={2} disabled={readOnly} value={(v as string) ?? ""} onChange={(e) => set(it.id, e.target.value)} />
              ) : (
                <input className={input} disabled={readOnly} inputMode={it.type === "number" ? "decimal" : "url"}
                       type={it.type === "number" ? "number" : "url"} placeholder={it.type === "link" ? "https://…" : ""}
                       value={(v as string) ?? ""} onChange={(e) => set(it.id, e.target.value)} />
              )
            )}
            {(it.type === "single" || it.type === "multi") && it.config.options?.map((o) => {
              const checked = it.type === "single" ? v === o.id : Array.isArray(v) && v.includes(o.id);
              return (
                <label key={o.id} className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm border ${checked ? "border-indigo-500 bg-indigo-500/10" : "border-[var(--border)]"}`}>
                  <input type={it.type === "single" ? "radio" : "checkbox"} disabled={readOnly} checked={checked}
                         onChange={() => {
                           if (it.type === "single") return set(it.id, o.id);
                           const arr = Array.isArray(v) ? (v as (string | number)[]) : [];
                           set(it.id, arr.includes(o.id) ? arr.filter((x) => x !== o.id) : [...arr, o.id]);
                         }} />
                  <span className="text-[var(--text)]">{o.text}</span>
                </label>
              );
            })}
            {it.type === "shop" && (
              <ShopSelect options={(it.config.options ?? []).map((o) =>
                            it.config.done?.some((x) => x.id === o.id) ? { ...o, text: `✓ ${o.text}` } : o)}
                          value={v as number | undefined} disabled={readOnly}
                          onChange={(id) => set(it.id, id)} />
            )}
            {it.type === "shop" && it.config.done && <ShopsDone done={it.config.done} total={it.config.options?.length ?? 0} />}
            {it.type === "photo" && (
              <div className="flex flex-wrap gap-2">
                {(Array.isArray(v) ? (v as number[]) : []).map((id, i, all) => (
                  <div key={id} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/lms/files/${id}`} alt="" className="h-24 w-24 object-cover rounded-lg cursor-zoom-in"
                         onClick={() => setViewer({ ids: all, i })} />
                    {!readOnly && (
                      <button onClick={() => set(it.id, (v as number[]).filter((x) => x !== id))}
                              className="absolute -top-2 -right-2 rounded-full bg-black/70 text-white p-0.5"><X size={14} /></button>
                    )}
                  </div>
                ))}
                {!readOnly && (
                  // Две кнопки: на Android выбор с «multiple» сразу открывает галерею без
                  // камеры, поэтому камера — отдельным полем с capture.
                  <>
                    <label className="h-24 w-24 rounded-lg border border-dashed border-indigo-400/60 flex flex-col items-center justify-center text-xs text-indigo-400 cursor-pointer">
                      {uploading === it.id ? <Loader2 className="animate-spin" size={20} /> : <Camera size={20} />}
                      <span className="mt-1">Камера</span>
                      <input type="file" accept="image/*" capture="environment" className="hidden" disabled={uploading !== null}
                             onChange={(e) => { if (e.target.files?.length) void addPhotos(it, e.target.files); e.target.value = ""; }} />
                    </label>
                    <label className="h-24 w-24 rounded-lg border border-dashed border-[var(--border)] flex flex-col items-center justify-center text-xs text-[var(--text-muted)] cursor-pointer">
                      <ImagePlus size={20} />
                      <span className="mt-1">Галерея</span>
                      <input type="file" accept="image/*" multiple className="hidden" disabled={uploading !== null}
                             onChange={(e) => { if (e.target.files?.length) void addPhotos(it, e.target.files); e.target.value = ""; }} />
                    </label>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}

      {viewer && <PhotoViewer ids={viewer.ids} index={viewer.i} onIndex={(i) => setViewer({ ...viewer, i })} onClose={() => setViewer(null)} />}
      {err && <div className="text-sm text-red-400">{err}</div>}
      {!readOnly && (
        <button onClick={submit} disabled={busy || uploading !== null}
                style={{ bottom: "calc(1rem + env(safe-area-inset-bottom))" }}
                className="fixed left-4 right-4 max-w-2xl mx-auto rounded-xl bg-indigo-500 text-white py-3 font-medium disabled:opacity-50">
          {busy ? "Отправляем…" : sub?.status === "rework" ? "Отправить исправленный ответ" : "Отправить"}
        </button>
      )}
    </div>
  );
}

/** Выбор магазина: поиск по городу/названию (магазинов в скоупе бывает много). */
function ShopSelect({ options, value, disabled, onChange }: {
  options: { id: string | number; text: string }[]; value: number | undefined; disabled: boolean; onChange: (id: number) => void;
}) {
  const [q, setQ] = useState("");
  const chosen = options.find((o) => Number(o.id) === value);
  const list = q.trim() ? options.filter((o) => o.text.toLowerCase().includes(q.trim().toLowerCase())) : options;
  if (disabled) return <div className="text-sm text-[var(--text)]">{chosen?.text ?? "—"}</div>;
  if (options.length === 0) return <div className="text-sm text-amber-500">В вашем регионе нет магазинов — обратитесь к администратору</div>;
  return (
    <div className="space-y-2">
      {chosen && <div className="rounded-lg border border-indigo-500 bg-indigo-500/10 px-3 py-2 text-sm text-[var(--text)]">{chosen.text}</div>}
      <input className={input} value={q} onChange={(e) => setQ(e.target.value)}
             placeholder={chosen ? "Сменить магазин: поиск…" : `Поиск по городу или адресу · всего ${options.length}`} />
      <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--border)] divide-y divide-[var(--border)]">
        {list.slice(0, 200).map((o) => (
          <button key={o.id} type="button" onClick={() => { onChange(Number(o.id)); setQ(""); }}
                  className={`w-full text-left px-3 py-2 text-sm ${Number(o.id) === value ? "bg-indigo-500/10 text-[var(--text)]" : "text-[var(--text-muted)] hover:bg-[var(--surface-2)]"}`}>
            {o.text}
          </button>
        ))}
        {list.length === 0 && <div className="px-3 py-2 text-sm text-[var(--text-subtle)]">Ничего не найдено</div>}
      </div>
    </div>
  );
}

/** Сотрудникам: в каких магазинах задание уже сдано (кем угодно) — чтобы не дублировать. */
function ShopsDone({ done, total }: { done: ShopDone[]; total: number }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState(7);
  const since = Date.now() - days * 864e5;
  const list = days ? done.filter((x) => new Date(x.last).getTime() >= since) : done;
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/50 p-2.5 text-sm">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full text-left text-emerald-500">
        ✓ Уже сделано: {list.length} из {total} магазинов {open ? "▴" : "▾"}
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <div className="flex gap-1.5">
            {[[7, "Неделя"], [30, "Месяц"], [0, "Всё время"]].map(([d, lb]) => (
              <button key={d} type="button" onClick={() => setDays(d as number)}
                      className={`rounded-md px-2 py-1 text-xs ${days === d ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
                {lb}
              </button>
            ))}
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border)]">
            {list.map((x) => (
              <div key={x.id} className="py-1.5">
                <div className="text-[var(--text)]">{x.text}</div>
                <div className="text-xs text-[var(--text-subtle)]">
                  {new Date(x.last).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} · {x.who.join(", ")}
                  {x.n > 1 ? ` · ${x.n} раз` : ""}
                </div>
              </div>
            ))}
            {list.length === 0 && <div className="py-2 text-xs text-[var(--text-subtle)]">За этот период пока нигде</div>}
          </div>
        </div>
      )}
    </div>
  );
}
