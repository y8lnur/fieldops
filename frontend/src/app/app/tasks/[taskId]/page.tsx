"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronLeft, Download, Languages, Plus, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { canManageContent, useAuth } from "@/lib/auth";
import { downloadXlsx } from "@/lib/exportXlsx";
import { AudienceEditor, AudienceRule } from "@/components/lms/AudienceEditor";
import { PhotoViewer } from "@/components/lms/PhotoViewer";

type FieldType = "text" | "link" | "number" | "photo" | "single" | "multi" | "info" | "shop";
type Opt = { id: string; text: string };
type Field = { id?: number; key: string; type: FieldType; label: string; required: boolean; config: { options?: Opt[] } };
type Settings = {
  status: "draft" | "published" | "archived";
  recurrence: "once" | "weekly" | "always";
  staff_positions: string[] | null;
  deadline_at: string | null;
  needs_review: boolean;
  points: number;
  category: string | null;
  needs_geo: boolean;
  hide_home?: boolean;
  submitted_text: string;
  success_text: string;
  /** Казахская версия: по id поля и варианта; пустое — промоутер увидит русский текст. */
  kk?: KkTask | null;
};
type KkItem = { label?: string; options?: Record<string, string> };
type KkTask = { title?: string; description?: string | null; items?: Record<string, KkItem> };
type Task = { id: number; title: string; description: string | null; settings: Settings; items: Field[]; audience: AudienceRule[] };
type SubRow = {
  id: number; status: string; answers: Record<string, unknown>; attempt: number; submitted_at: string | null;
  reviewed_at: string | null; review_note: string | null; user_id: number; name: string; login: string | null;
  channel: string | null; region: string | null; city: string | null; reviewed_by: string | null;
  lat: number | null; lon: number | null; is_me?: boolean; position?: string | null;
  /** неделя ответа «02.11–08.11» (за какую сдан; у еженедельных заданий) */
  week?: string | null;
};
type Subs = {
  items: { id: number; type: FieldType; label: string; options?: Record<string, string> }[]; rows: SubRow[];
  recurrence?: string; shops?: Record<string, string>;
  shop_options?: Record<string, { id: number; text: string }[]>;
};

const FIELD_TYPES: [FieldType, string][] = [
  ["text", "Текст"], ["link", "Ссылка"], ["photo", "Фото / скриншот"], ["number", "Число"],
  ["single", "Выбор одного"], ["multi", "Выбор нескольких"], ["shop", "Магазин (из своего региона)"], ["info", "Пояснение (без ответа)"],
];
const SUB_STATUS: Record<string, [string, string]> = {
  submitted: ["На проверке", "bg-amber-500/15 text-amber-500"],
  rework: ["Требует доработки", "bg-sky-500/15 text-sky-400"],
  rejected: ["Отклонено", "bg-red-500/15 text-red-400"],
  approved: ["Принято", "bg-emerald-500/15 text-emerald-500"],
  archived: ["Архив EKVIO", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
};
const rid = () => Math.random().toString(36).slice(2, 9);
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm";
const fmt = (s: string | null) => (s ? new Date(s).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");

export default function TaskEditorPage() {
  const { taskId } = useParams<{ taskId: string }>();
  const { user } = useAuth();
  const editor = canManageContent(user);
  const [tabSel, setTab] = useState<"main" | "fields" | "kk" | "access" | "review">("main");
  // RM/BA/тренеры без права редактирования — только проверка ответов своих промоутеров.
  const tab = editor ? tabSel : "review";
  const [t, setT] = useState<Task | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api<Task>(`/api/lms/admin/tasks/${taskId}`);
      d.items.forEach((i) => (i.key = String(i.id ?? rid())));
      d.settings.deadline_at = d.settings.deadline_at ? d.settings.deadline_at.slice(0, 10) : null;
      setT(d);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [taskId]);
  useEffect(() => {
    void load();
    if (new URLSearchParams(window.location.search).get("tab") === "review") setTab("review");
  }, [load]);

  const patch = (p: Partial<Task>) => { setT((x) => (x ? { ...x, ...p } : x)); setSaved(false); };
  const patchS = (p: Partial<Settings>) => t && patch({ settings: { ...t.settings, ...p } });
  const setField = (key: string, p: Partial<Field>) => t && patch({ items: t.items.map((f) => (f.key === key ? { ...f, ...p } : f)) });

  async function save(status?: Settings["status"]) {
    if (!t) return;
    setSaving(true);
    setErr(null);
    try {
      const s = { ...t.settings, status: status ?? t.settings.status,
                  deadline_at: t.settings.deadline_at ? `${t.settings.deadline_at}T23:59:00+05:00` : null };
      await api(`/api/lms/admin/tasks/${t.id}`, {
        method: "PUT",
        body: { title: t.title, description: t.description, settings: s,
                items: t.items.map((f) => ({ id: f.id, type: f.type, label: f.label, required: f.type !== "info" && f.required, config: f.config })) },
      });
      await api(`/api/lms/audience/task/${t.id}`, { method: "PUT", body: t.audience });
      await load();
      setSaved(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (err && !t) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!t) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  const s = t.settings;
  const move = (i: number, d: number) => { const a = [...t.items]; [a[i], a[i + d]] = [a[i + d], a[i]]; patch({ items: a }); };

  return (
    <div className="p-6 space-y-5 max-w-5xl">
      <Link href="/app/tasks" className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
        <ChevronLeft size={16} /> Все задания
      </Link>
      <h1 className="text-xl font-semibold text-[var(--text)] truncate">{t.title}</h1>
      <div className="flex flex-wrap gap-2">
        {(editor
          ? ([["main", "Основное"], ["fields", `Поля формы · ${t.items.length}`], ["kk", "ҚАЗ"], ["access", "Кому"], ["review", "Проверка"]] as const)
          : ([["review", "Проверка"]] as const)).map(([k, n]) => (
          <button key={k} onClick={() => setTab(k)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${tab === k ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>{n}</button>
        ))}
      </div>

      {tab === "review" ? (
        <Review taskId={t.id} title={t.title} />
      ) : (
        <>
          {tab === "main" && (
            <div className="space-y-3">
              <input className={input} value={t.title} onChange={(e) => patch({ title: e.target.value })} placeholder="Название" />
              <textarea className={input} rows={4} value={t.description ?? ""} onChange={(e) => patch({ description: e.target.value })}
                        placeholder="Описание: что сделать и до какого срока" />
              <div className="grid sm:grid-cols-4 gap-3">
                <Lbl t="Категория"><input className={input} value={s.category ?? ""} onChange={(e) => patchS({ category: e.target.value || null })} /></Lbl>
                <Lbl t="Как часто сдавать">
                  <select className={input} value={s.recurrence} onChange={(e) => patchS({ recurrence: e.target.value as Settings["recurrence"] })}>
                    <option value="once">Один раз</option>
                    <option value="weekly">Каждую неделю (пн–вс)</option>
                    <option value="always">Сколько угодно раз (по каждому визиту)</option>
                  </select>
                </Lbl>
                <Lbl t="Срок (необязательно)">
                  <input type="date" className={input} value={s.deadline_at ?? ""} onChange={(e) => patchS({ deadline_at: e.target.value || null })} />
                </Lbl>
                <Lbl t="Баллы за принятый ответ">
                  <input type="number" min={0} className={input} value={s.points} onChange={(e) => patchS({ points: Number(e.target.value) || 0 })} />
                </Lbl>
              </div>
              <div className="flex flex-wrap gap-4 text-sm text-[var(--text)]">
                <label className="flex items-center gap-2"><input type="checkbox" checked={s.needs_review} onChange={(e) => patchS({ needs_review: e.target.checked })} /> Проверять ответы вручную</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={s.needs_geo} onChange={(e) => patchS({ needs_geo: e.target.checked })} /> Записывать геолокацию при отправке</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={!!s.hide_home} onChange={(e) => patchS({ hide_home: e.target.checked })} /> Не показывать на главной промоутера</label>
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <Lbl t="Текст после отправки на проверку"><input className={input} value={s.submitted_text} onChange={(e) => patchS({ submitted_text: e.target.value })} /></Lbl>
                <Lbl t="Текст после принятия"><input className={input} value={s.success_text} onChange={(e) => patchS({ success_text: e.target.value })} /></Lbl>
              </div>
            </div>
          )}

          {tab === "fields" && (
            <div className="space-y-3">
              {t.items.map((f, i) => (
                <div key={f.key} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-[var(--text-subtle)] w-5">{i + 1}</span>
                    <select className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-2 text-sm" value={f.type}
                            onChange={(e) => {
                              const type = e.target.value as FieldType;
                              setField(f.key, { type, config: type === "single" || type === "multi" ? { options: f.config.options ?? [{ id: rid(), text: "" }, { id: rid(), text: "" }] } : {} });
                            }}>
                      {FIELD_TYPES.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                    </select>
                    <input className={`${input} flex-1 min-w-[200px]`} value={f.label} onChange={(e) => setField(f.key, { label: e.target.value })}
                           placeholder={f.type === "info" ? "Текст пояснения" : "Название поля, напр. «Ссылка на пост №1»"} />
                    {f.type !== "info" && (
                      <label className="flex items-center gap-1 text-xs text-[var(--text-muted)]">
                        <input type="checkbox" checked={f.required} onChange={(e) => setField(f.key, { required: e.target.checked })} /> обязательное
                      </label>
                    )}
                    <button disabled={i === 0} onClick={() => move(i, -1)} className="p-1.5 disabled:opacity-30"><ArrowUp size={16} /></button>
                    <button disabled={i === t.items.length - 1} onClick={() => move(i, 1)} className="p-1.5 disabled:opacity-30"><ArrowDown size={16} /></button>
                    <button onClick={() => patch({ items: t.items.filter((x) => x.key !== f.key) })} className="p-1.5 text-red-400"><Trash2 size={16} /></button>
                  </div>
                  {(f.type === "single" || f.type === "multi") && (
                    <div className="pl-7 space-y-1.5">
                      {(f.config.options ?? []).map((o, k) => (
                        <div key={o.id} className="flex gap-2">
                          <input className={input} value={o.text} placeholder={`Вариант ${k + 1}`}
                                 onChange={(e) => setField(f.key, { config: { options: f.config.options!.map((x) => (x.id === o.id ? { ...x, text: e.target.value } : x)) } })} />
                          <button onClick={() => setField(f.key, { config: { options: f.config.options!.filter((x) => x.id !== o.id) } })} className="p-1 text-[var(--text-subtle)]"><Trash2 size={14} /></button>
                        </div>
                      ))}
                      <button onClick={() => setField(f.key, { config: { options: [...(f.config.options ?? []), { id: rid(), text: "" }] } })} className="text-xs text-indigo-400">+ вариант</button>
                    </div>
                  )}
                </div>
              ))}
              <button onClick={() => patch({ items: [...t.items, { key: rid(), type: "text", label: "", required: true, config: {} }] })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[var(--border)] px-3 py-2 text-sm text-[var(--text-muted)]">
                <Plus size={16} /> Добавить поле
              </button>
            </div>
          )}

          {tab === "kk" && (
            <KkTaskEditor t={t} onChange={(kk) => patchS({ kk })} onError={setErr} />
          )}

          {tab === "access" && (
            <div className="space-y-3">
              <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                <div className="text-sm font-medium text-[var(--text)]">Промоутеры</div>
                <AudienceEditor value={t.audience} onChange={(a) => patch({ audience: a })} />
              </div>
              <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                <div className="text-sm font-medium text-[var(--text)]">Сотрудники</div>
                <div className="flex flex-wrap gap-3 text-sm text-[var(--text)]">
                  {(["RM", "BA", "TRAINER", "KAM"] as const).map((p) => (
                    <label key={p} className="flex items-center gap-1.5">
                      <input type="checkbox" checked={!!s.staff_positions?.includes(p)}
                             onChange={(e) => ((v: string[]) => patchS({ staff_positions: v.length ? v : null }))(e.target.checked
                               ? [...(s.staff_positions ?? []), p] : (s.staff_positions ?? []).filter((x) => x !== p))} />
                      {p === "TRAINER" ? "Тренеры" : p}
                    </label>
                  ))}
                </div>
                <div className="text-xs text-[var(--text-subtle)]">Отмеченные увидят задание в «Академия → Мои задания». Поле «Магазин» — магазины их скоупа.</div>
              </div>
            </div>
          )}

          {err && <div className="text-sm text-red-400">{err}</div>}
          <div className="flex flex-wrap items-center gap-2 sticky bottom-0 py-3 bg-[var(--bg)]">
            <button onClick={() => save()} disabled={saving} className="rounded-lg bg-[var(--surface-3)] text-[var(--text)] px-4 py-2 text-sm disabled:opacity-50">
              {saving ? "Сохраняем…" : "Сохранить"}
            </button>
            {s.status !== "published" ? (
              <button onClick={() => save("published")} disabled={saving} className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">Опубликовать</button>
            ) : (
              <button onClick={() => save("draft")} disabled={saving} className="rounded-lg bg-[var(--surface-2)] text-[var(--text-muted)] px-4 py-2 text-sm">Снять с публикации</button>
            )}
            {s.status !== "archived" && <button onClick={() => save("archived")} disabled={saving} className="rounded-lg px-4 py-2 text-sm text-[var(--text-subtle)]">В архив</button>}
            {saved && <span className="text-sm text-emerald-500">Сохранено</span>}
          </div>
        </>
      )}
    </div>
  );
}

function Lbl({ t, children }: { t: string; children: React.ReactNode }) {
  return <label className="text-xs text-[var(--text-muted)] space-y-1 block"><span>{t}</span>{children}</label>;
}

/** Ответ на вопрос с вариантами хранит id варианта — показываем текст варианта. */
function optText(v: unknown, options?: Record<string, string>): string {
  const one = (x: unknown) => options?.[String(x)] || String(x);
  return Array.isArray(v) ? v.map(one).join(", ") : one(v);
}

/** Значение ответа для показа: фото — превью, ссылка — ссылка. */
function AnswerValue({ type, v, shops, options }: { type: FieldType; v: unknown; shops?: Record<string, string>; options?: Record<string, string> }) {
  if (v == null || v === "") return <span className="text-[var(--text-subtle)]">—</span>;
  if (type === "single" || type === "multi") return <span>{optText(v, options)}</span>;
  if (type === "shop") return <span>{shops?.[String(v)] ?? `магазин #${String(v)}`}</span>;
  if (type === "photo" && Array.isArray(v)) {
    // ответы из EKVIO: пока фото не перенесено (scripts/ekvio_answer_photos.py), там {ekvio_url}
    const ids = v.filter((x): x is number => typeof x === "number");
    const left = v.length - ids.length;
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        {ids.length > 0 && <Photos ids={ids} />}
        {left > 0 && <span className="text-xs text-[var(--text-subtle)]">фото в EKVIO ({left}) — не перенесено</span>}
      </span>
    );
  }
  if (type === "link")
    return <a href={String(v)} target="_blank" rel="noreferrer" className="text-indigo-400 underline break-all">{String(v)}</a>;
  return <span className="whitespace-pre-line">{Array.isArray(v) ? v.join(", ") : String(v)}</span>;
}

/** Фото ответа: превью, по нажатию — на весь экран. */
function Photos({ ids }: { ids: number[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="flex flex-wrap gap-2">
      {ids.map((id, i) => (
        <button key={id} type="button" onClick={() => setOpen(i)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/lms/files/${id}`} alt="" className="h-40 rounded-lg border border-[var(--border)]" />
        </button>
      ))}
      {open !== null && <PhotoViewer ids={ids} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Review({ taskId, title }: { taskId: number; title: string }) {
  const [status, setStatus] = useState("submitted");
  const [d, setD] = useState<Subs | null>(null);
  const [open, setOpen] = useState<SubRow | null>(null);
  const [byShop, setByShop] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  // Чьи ответы: все видимые / только мои / только подопечных (RM — BA и промоутеры, BA — промоутеры).
  const [who, setWho] = useState<"" | "me" | "team">("");
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("who") === "me") { setWho("me"); setStatus(""); }
  }, []);
  const load = useCallback(() => {
    const qs = new URLSearchParams();
    if (status) qs.set("status", status);
    if (from) qs.set("date_from", from);
    if (to) qs.set("date_to", to);
    api<Subs>(`/api/lms/admin/tasks/${taskId}/submissions?${qs.toString()}`).then(setD);
  }, [taskId, status, from, to]);
  const shopItem = d?.items.find((it) => it.type === "shop");
  useEffect(load, [load]);
  const rows = (d?.rows ?? []).filter((r) => (who === "me" ? r.is_me : who === "team" ? !r.is_me : true));
  const shown = d ? { ...d, rows } : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        <div className="flex rounded-lg bg-[var(--surface-2)] p-0.5">
          {([["", "Все"], ["me", "Мои"], ["team", "Команды"]] as const).map(([k, n]) => (
            <button key={k} onClick={() => setWho(k)}
                    className={`rounded-md px-3 py-1 text-sm ${who === k ? "bg-indigo-500 text-white" : "text-[var(--text-muted)]"}`}>{n}</button>
          ))}
        </div>
        {[["submitted", "На проверке"], ["rework", "Доработка"], ["rejected", "Отклонено"], ["approved", "Принято"], ["archived", "Архив EKVIO"], ["", "Все"]].map(([k, n]) => (
          <button key={k} onClick={() => setStatus(k)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${status === k ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>{n}</button>
        ))}
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} title="с даты"
               className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1 text-sm" />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} title="по дату"
               className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1 text-sm" />
        {shopItem && (
          <button onClick={() => { if (!byShop) setStatus(""); setByShop(!byShop); }}
                  className={`rounded-lg px-3 py-1.5 text-sm ${byShop ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
            🏬 По магазинам
          </button>
        )}
        {d && !byShop && (
          <button onClick={() => downloadXlsx(`Задание_${title}`.slice(0, 60), "Ответы", [
            { header: "Дата", value: (x: SubRow) => fmt(x.submitted_at) },
            ...(d.recurrence === "weekly" ? [{ header: "Неделя", value: (x: SubRow) => x.week ?? "" }] : []),
            { header: "Кто", value: (x) => (x.position ? `${x.name} (${x.position})` : x.name) },
            { header: "Регион", value: (x) => x.region },
            { header: "Город", value: (x) => x.city },
            { header: "Статус", value: (x) => SUB_STATUS[x.status]?.[0] ?? x.status },
            ...d.items.map((it) => ({
              header: it.label,
              value: (x: SubRow) => {
                const v = x.answers[String(it.id)];
                if (it.type === "shop") return d.shops?.[String(v)] ?? (v as string) ?? "";
                if ((it.type === "single" || it.type === "multi") && v != null && v !== "") return optText(v, it.options);
                return it.type === "photo" && Array.isArray(v)
                  ? v.map((id) => (typeof id === "number" ? `${location.origin}/api/lms/files/${id}` : "фото в EKVIO")).join(" ")
                  : Array.isArray(v) ? v.join(", ") : (v as string) ?? "";
              },
            })),
            { header: "Комментарий", value: (x) => x.review_note },
            { header: "Проверил", value: (x) => x.reviewed_by },
          ], rows)}
                  className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)]">
            <Download size={14} /> Excel
          </button>
        )}
      </div>
      {!shown ? (
        <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>
      ) : byShop && shopItem ? (
        <ShopSummary d={shown} itemId={shopItem.id} title={title} onOpen={setOpen} />
      ) : (
        <div className="space-y-2">
          <div className="text-xs text-[var(--text-subtle)]">{rows.length} ответов</div>
          {rows.map((r) => (
            <button key={r.id} onClick={() => setOpen(r)}
                    className="w-full text-left rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 flex flex-wrap items-center gap-x-4 gap-y-1 hover:border-indigo-500/50">
              <span className="text-sm text-[var(--text)] font-medium min-w-[180px]">
                {r.is_me ? "Я" : r.name}
                {r.position && !r.is_me && <span className="ml-1.5 rounded bg-[var(--surface-3)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">{r.position}</span>}
              </span>
              <span className="text-xs text-[var(--text-subtle)]">{[r.channel, r.region, r.city].filter(Boolean).join(" · ")}</span>
              {shown.items.filter((it) => it.type === "shop").map((it) => (
                <span key={it.id} className="text-xs text-[var(--text-muted)]">🏬 {shown.shops?.[String(r.answers[String(it.id)])] ?? "—"}</span>
              ))}
              {shown.recurrence === "weekly" && r.week && (
                <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[11px] text-indigo-400 tabular-nums" title="За какую неделю">нед. {r.week}</span>
              )}
              <span className="text-xs text-[var(--text-subtle)] tabular-nums">{fmt(r.submitted_at)}{r.attempt > 1 ? ` · попытка ${r.attempt}` : ""}</span>
              <span className={`ml-auto rounded-full px-2 py-0.5 text-[11px] ${SUB_STATUS[r.status]?.[1]}`}>{SUB_STATUS[r.status]?.[0] ?? r.status}</span>
            </button>
          ))}
          {rows.length === 0 && <div className="py-10 text-center text-sm text-[var(--text-subtle)]">Ответов нет</div>}
        </div>
      )}
      {open && d && <ReviewModal row={open} items={d.items} shops={d.shops} onClose={() => setOpen(null)} onDone={() => { setOpen(null); load(); }} />}
    </div>
  );
}

function ReviewModal({ row, items, shops, onClose, onDone }: { row: SubRow; items: Subs["items"]; shops?: Record<string, string>; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState(row.review_note ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function act(status: string) {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/lms/admin/task-submissions/${row.id}/review`, { method: "POST", body: { status, note } });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <div className="font-semibold text-[var(--text)]">{row.name}</div>
            <div className="text-xs text-[var(--text-subtle)]">
              {[row.login, row.region, row.city].filter(Boolean).join(" · ")} · {fmt(row.submitted_at)}{row.week ? ` · за неделю ${row.week}` : ""}
              {row.lat != null && row.lon != null && (
                <> · <a className="text-indigo-400 underline" target="_blank" rel="noreferrer" href={`https://2gis.kz/geo/${row.lon},${row.lat}`}>где отправил</a></>
              )}
            </div>
          </div>
          <button onClick={onClose} className="p-1 text-[var(--text-muted)]"><X size={18} /></button>
        </div>
        {items.map((it) => (
          <div key={it.id} className="space-y-1">
            <div className="text-xs text-[var(--text-muted)]">{it.label}</div>
            <div className="text-sm text-[var(--text)]"><AnswerValue type={it.type} v={row.answers[String(it.id)]} shops={shops} options={it.options} /></div>
          </div>
        ))}
        {row.is_me ? (
          <div className="rounded-lg bg-[var(--surface-2)] p-3 text-sm text-[var(--text-muted)]">
            {SUB_STATUS[row.status]?.[0] ?? row.status}
            {row.review_note && <div className="mt-1 text-[var(--text)]">Комментарий: {row.review_note}</div>}
          </div>
        ) : (<>
        <textarea className={input} rows={2} value={note} onChange={(e) => setNote(e.target.value)}
                  placeholder="Комментарий промоутеру (обязателен для доработки и отклонения)" />
        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="grid grid-cols-3 gap-2">
          <button disabled={busy} onClick={() => act("approved")} className="rounded-lg bg-emerald-600 text-white py-2.5 text-sm disabled:opacity-50">Принять</button>
          <button disabled={busy} onClick={() => act("rework")} className="rounded-lg bg-sky-600 text-white py-2.5 text-sm disabled:opacity-50">На доработку</button>
          <button disabled={busy} onClick={() => act("rejected")} className="rounded-lg bg-red-600 text-white py-2.5 text-sm disabled:opacity-50">Отклонить</button>
        </div>
        </>)}
      </div>
    </div>
  );
}

/** Сдачи задания по магазинам (поле «Магазин»): кто сдал, сколько раз, когда последний; и кто ещё не сдавал. */
function ShopSummary({ d, itemId, title, onOpen }: { d: Subs; itemId: number; title: string; onOpen: (r: SubRow) => void }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  type Agg = { id: string; name: string; n: number; last: string | null; who: string[]; subs: SubRow[] };
  const m = new Map<string, Agg>();
  for (const r of d.rows) {
    const id = String(r.answers[String(itemId)] ?? "");
    if (!id) continue;
    const a = m.get(id) ?? { id, name: d.shops?.[id] ?? `магазин #${id}`, n: 0, last: null, who: [], subs: [] };
    a.n += 1;
    a.subs.push(r);
    if (r.submitted_at && (!a.last || r.submitted_at > a.last)) a.last = r.submitted_at;
    if (!a.who.includes(r.name)) a.who.push(r.name);
    m.set(id, a);
  }
  const done = [...m.values()].sort((a, b) => (b.last ?? "").localeCompare(a.last ?? ""));
  const missing = (d.shop_options?.[String(itemId)] ?? []).filter((o) => !m.has(String(o.id)));
  const xls = () => downloadXlsx(`Фотоотчёт_магазины_${title}`.slice(0, 60), "По магазинам", [
    { header: "Магазин", value: (x: Agg & { done: boolean }) => x.name },
    { header: "Сдано", value: (x) => (x.done ? "да" : "нет") },
    { header: "Сколько раз", value: (x) => x.n },
    { header: "Последний", value: (x) => fmt(x.last) },
    { header: "Кто сдавал", value: (x) => x.who.join(", ") },
  ], [...done.map((x) => ({ ...x, done: true })),
      ...missing.map((o) => ({ id: String(o.id), name: o.text, n: 0, last: null, who: [], subs: [], done: false }))]);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-emerald-500">Сдали: {done.length}</span>
        <span className="text-amber-500">Не сдавали: {missing.length}</span>
        <button onClick={xls} className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)]">
          <Download size={14} /> Excel
        </button>
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)]">
        {done.map((x) => (
          <div key={x.id}>
            {/* Магазин → его отчёт (один — сразу карточка с фото, несколько — список сдач) */}
            <button type="button" onClick={() => (x.subs.length === 1 ? onOpen(x.subs[0]) : setExpanded(expanded === x.id ? null : x.id))}
                    className="w-full text-left p-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm hover:bg-[var(--surface-2)]">
              <span className="flex-1 min-w-[220px] text-[var(--text)]">{x.name}</span>
              <span className="text-xs text-[var(--text-muted)]">{x.who.join(", ")}</span>
              <span className="text-xs tabular-nums text-[var(--text-subtle)]">{fmt(x.last)}</span>
              <span className="rounded-full bg-emerald-500/15 text-emerald-500 px-2 py-0.5 text-[11px] tabular-nums">{x.n} раз</span>
              <span className="text-indigo-400 text-xs">📷 {x.subs.length > 1 ? (expanded === x.id ? "▴" : "▾") : "›"}</span>
            </button>
            {expanded === x.id && (
              <div className="pb-2 pl-6 pr-3 space-y-1">
                {x.subs.map((r) => (
                  <button key={r.id} type="button" onClick={() => onOpen(r)}
                          className="w-full text-left rounded-lg bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-muted)] flex gap-3">
                    <span className="tabular-nums">{fmt(r.submitted_at)}</span><span className="text-[var(--text)]">{r.name}</span>
                    <span className="ml-auto text-indigo-400">📷 ›</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {done.length === 0 && <div className="p-6 text-center text-sm text-[var(--text-subtle)]">За выбранный период сдач нет</div>}
      </div>
      {missing.length > 0 && (
        <div>
          <button onClick={() => setShowMissing((v) => !v)} className="text-sm text-amber-500">
            {showMissing ? "Скрыть" : "Показать"} магазины без фотоотчёта ({missing.length})
          </button>
          {showMissing && (
            <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)] max-h-[60vh] overflow-y-auto">
              {missing.map((o) => <div key={o.id} className="p-2.5 text-sm text-[var(--text-muted)]">{o.text}</div>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** ҚАЗ-вкладка: казахская версия этого же задания. Поля, их порядок, типы и варианты —
 *  общие (меняются в «Поля формы»); здесь только тексты. Пустое — промоутер увидит русский. */
function KkTaskEditor({ t, onChange, onError }: { t: Task; onChange: (kk: KkTask) => void; onError: (e: string | null) => void }) {
  const kk = t.settings.kk ?? {};
  const [busy, setBusy] = useState(false);
  const setItem = (id: number, p: KkItem) =>
    onChange({ ...kk, items: { ...kk.items, [String(id)]: { ...kk.items?.[String(id)], ...p } } });
  const saved = t.items.filter((f) => f.id);
  const filled = saved.filter((f) => kk.items?.[String(f.id)]?.label).length;

  async function translateAll() {
    setBusy(true);
    onError(null);
    try {
      const r = await api<{ task: KkTask }>("/api/lms/admin/translate", {
        method: "POST",
        body: { task: { title: t.title, description: t.description,
                        items: saved.map((f) => ({ id: f.id, label: f.label, options: f.config.options ?? [] })) } },
      });
      // переведённое — только в пустые поля, ручные правки не затираем
      const items: Record<string, KkItem> = { ...kk.items };
      for (const [id, v] of Object.entries(r.task.items ?? {})) {
        const cur = items[id] ?? {};
        const mine = Object.fromEntries(Object.entries(cur.options ?? {}).filter(([, x]) => x));
        items[id] = { label: cur.label || v.label, options: { ...v.options, ...mine } };
      }
      onChange({ title: kk.title || r.task.title, description: kk.description || r.task.description, items });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-indigo-500/10 text-sm text-[var(--text-muted)] p-3">
        Казахская версия этого же задания. Поля, порядок и варианты — общие, меняются во вкладке «Поля формы».
        Если поле здесь пустое, промоутер с казахским языком увидит русский текст. После правок нажмите «Сохранить».
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs text-[var(--text-subtle)]">переведено полей: {filled} из {saved.length}</span>
        <button onClick={() => void translateAll()} disabled={busy}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-1.5 text-sm disabled:opacity-50">
          <Languages size={15} /> {busy ? "Переводим…" : "Перевести непереведённое"}
        </button>
      </div>
      <input className={input} value={kk.title ?? ""} onChange={(e) => onChange({ ...kk, title: e.target.value })} placeholder={t.title} />
      <textarea className={input} rows={3} value={kk.description ?? ""} onChange={(e) => onChange({ ...kk, description: e.target.value })}
                placeholder={t.description ?? "Сипаттама"} />
      {t.items.map((f, i) => {
        if (!f.id) return (
          <div key={f.key} className="text-xs text-amber-500">Поле {i + 1} ещё не сохранено — сохраните задание, потом переведите.</div>
        );
        const k = kk.items?.[String(f.id)] ?? {};
        return (
          <div key={f.key} className="rounded-xl border border-[var(--border)] p-3 space-y-2 bg-[var(--surface)]">
            <div className="flex items-center gap-2">
              <span className="text-xs text-[var(--text-subtle)] w-5">{i + 1}</span>
              <input className={input} value={k.label ?? ""} onChange={(e) => setItem(f.id!, { label: e.target.value })} placeholder={f.label} />
              {!k.label && <span className="text-[11px] text-amber-500 shrink-0">нет перевода</span>}
            </div>
            {(f.config.options ?? []).map((o) => (
              <div key={o.id} className="flex items-center gap-2 pl-7">
                <span className="text-xs text-[var(--text-subtle)]">·</span>
                <input className={input} value={k.options?.[o.id] ?? ""} placeholder={o.text}
                       onChange={(e) => setItem(f.id!, { options: { ...k.options, [o.id]: e.target.value } })} />
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
