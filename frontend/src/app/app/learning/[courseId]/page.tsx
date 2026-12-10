"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronLeft, Copy, Download, Eye, Languages, Plus, Trash2, Upload } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { canManageContent, useAuth } from "@/lib/auth";
import { downloadXlsx } from "@/lib/exportXlsx";
import { AudienceEditor, AudienceRule } from "@/components/lms/AudienceEditor";
import { Block, BlocksEditor } from "@/components/lms/Blocks";

type FileOut = { id: number; name: string; kind: string; url: string };
type Opt = { id: string; text: string };
type Question = { id?: number; type: "single" | "multi"; label: string; config: { options: Opt[]; correct: string[] } };
type Test = { id?: number; pass_percent: number; max_attempts: number; time_limit_min?: number; items: Question[] };
/** Казахская версия урока поверх той же структуры (пустое поле → промоутер видит русское). */
type KkLesson = {
  title?: string; body?: string | null; url?: string | null;
  file_id?: number | null; file?: FileOut | null; blocks?: Block[];
  items?: Record<string, { label?: string; options?: Record<string, string> }>;
};
type Lesson = {
  id?: number;
  key: string;
  title: string;
  kind: "video" | "pdf" | "text" | "link" | "test" | "blocks";
  body: string | null;
  blocks?: Block[] | null;
  file_id: number | null;
  file: FileOut | null;
  url: string | null;
  form_id: number | null;
  test?: Test;
  i18n?: { kk?: KkLesson };
};
type Course = {
  id: number;
  title: string;
  description: string | null;
  category: string | null;
  cover_file_id: number | null;
  cover_url: string | null;
  status: "draft" | "published" | "archived";
  required: boolean;
  sequential: boolean;
  quiz_attempts?: number;
  deadline_at: string | null;
  onboarding_days?: number | null;
  onboarding_since?: string | null;
  points: number;
  late_penalty?: number;
  fail_penalty?: number;
  audience: AudienceRule[];
  lessons: Lesson[];
  i18n?: { kk?: { title?: string; description?: string | null } };
  staff_positions?: string[] | null;
};
type ReportRow = {
  user_id: number; name: string; channel: string | null; region: string | null; city: string | null;
  status: string; progress: number; score: number | null; completed_at: string | null; overdue: boolean;
  deadline_at?: string | null; newcomer?: boolean; out_of_tries?: number;
};
type Report = {
  summary: { assigned: number; completed: number; in_progress: number; not_started: number; overdue: number; percent: number };
  rows: ReportRow[];
};

const KINDS: [Lesson["kind"], string][] = [
  ["blocks", "Конструктор"], ["video", "Видео"], ["pdf", "PDF"], ["text", "Текст"], ["link", "Ссылка"], ["test", "Тест"],
];
const KIND_NAME = Object.fromEntries(KINDS) as Record<Lesson["kind"], string>;
const rid = () => Math.random().toString(36).slice(2, 9);
const kkOf = (l: Lesson): KkLesson => l.i18n?.kk ?? {};
const kkEmpty = (l: Lesson) => {
  const k = kkOf(l);
  return !(k.title || k.body || k.url || k.file_id || k.blocks?.length || (k.items && Object.keys(k.items).length));
};
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm";

export default function CourseEditorPage() {
  const { courseId } = useParams<{ courseId: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const editor = canManageContent(user);
  const [tabSel, setTab] = useState<"edit" | "report">("edit");
  // RM/BA/тренеры без права редактирования — только отчёт по своим промоутерам.
  const tab = editor ? tabSel : "report";
  const [c, setC] = useState<Course | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  // Автосохранение: rev растёт на каждую правку; dirty — есть несохранённое.
  const rev = useRef(0);
  const [dirty, setDirty] = useState(false);
  const [autoAt, setAutoAt] = useState<string | null>(null);
  const markDirty = () => { rev.current += 1; setDirty(true); setSaved(false); };

  const load = useCallback(async () => {
    try {
      const data = await api<Course>(`/api/lms/admin/courses/${courseId}`);
      // Подтягиваем вопросы тестов в уроки.
      for (const l of data.lessons) {
        l.key = String(l.id ?? rid());
        if (l.kind === "test" && l.form_id && editor) {
          const f = await api<{ id: number; settings: { pass_percent?: number; max_attempts?: number; time_limit_min?: number }; items: Question[] }>(
            `/api/lms/forms/${l.form_id}`,
          );
          l.test = {
            id: f.id, pass_percent: f.settings.pass_percent ?? 80, max_attempts: f.settings.max_attempts ?? 0, time_limit_min: f.settings.time_limit_min ?? 0,
            items: f.items.filter((i) => i.type === "single" || i.type === "multi"),
          };
        }
      }
      data.deadline_at = data.deadline_at ? data.deadline_at.slice(0, 10) : null;
      data.onboarding_since = data.onboarding_since
        ? new Date(data.onboarding_since).toLocaleDateString("sv-SE", { timeZone: "Asia/Almaty" }) : null;
      setC(data);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [courseId, editor]);
  useEffect(() => { load(); }, [load]);

  const patch = (p: Partial<Course>) => { setC((x) => (x ? { ...x, ...p } : x)); markDirty(); };
  const patchLesson = (key: string, p: Partial<Lesson>) =>
    patch({ lessons: c!.lessons.map((l) => (l.key === key ? { ...l, ...p } : l)) });
  // Казахская версия — функциональные апдейты: перевод «всего курса» идёт по урокам асинхронно.
  const patchKkCourse = (p: { title?: string; description?: string | null }) => {
    setC((x) => (x ? { ...x, i18n: { ...x.i18n, kk: { ...x.i18n?.kk, ...p } } } : x));
    markDirty();
  };
  const patchKk = (key: string, p: KkLesson) => {
    setC((x) => (x ? {
      ...x,
      lessons: x.lessons.map((l) => (l.key === key ? { ...l, i18n: { ...l.i18n, kk: { ...kkOf(l), ...p } } } : l)),
    } : x));
    markDirty();
  };
  const [lang, setLangEd] = useState<"ru" | "kk">("ru");
  const [translating, setTranslating] = useState<string | null>(null);

  async function translateLesson(l: Lesson) {
    const r = await api<{ lesson: KkLesson }>("/api/lms/admin/translate", {
      method: "POST",
      body: { lesson: {
        id: l.id, title: l.title || "Урок", kind: l.kind, body: l.body, url: l.url, file_id: l.file_id,
        form_id: l.form_id, blocks: l.kind === "blocks" ? l.blocks ?? [] : null,
      } },
    });
    const k: KkLesson = { title: r.lesson.title, body: r.lesson.body };
    if (r.lesson.blocks) k.blocks = r.lesson.blocks;
    if (r.lesson.items) k.items = r.lesson.items;
    patchKk(l.key, k);
  }

  async function runTranslate(what: "all" | string) {
    if (!c) return;
    setTranslating(what);
    setErr(null);
    try {
      if (what === "all") {
        if (!c.i18n?.kk?.title) {
          const r = await api<{ course: { title: string; description: string | null } }>("/api/lms/admin/translate", {
            method: "POST", body: { course: { title: c.title, description: c.description } },
          });
          patchKkCourse(r.course);
        }
        for (const l of c.lessons) if (kkEmpty(l)) await translateLesson(l);
      } else {
        const l = c.lessons.find((x) => x.key === what);
        if (l) await translateLesson(l);
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setTranslating(null);
    }
  }

  async function upload(file: File, key: string): Promise<FileOut | null> {
    setUploading(key);
    try {
      const fd = new FormData();
      fd.append("file", file);
      return await apiForm<FileOut>("/api/lms/files", fd);
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setUploading(null);
    }
  }

  async function save(status?: Course["status"], auto = false) {
    if (!c) return;
    const startRev = rev.current;
    setSaving(true);
    if (!auto) setErr(null);
    try {
      const lessons = [];
      // id, выданные сервером новым тестам/вопросам — по ключу урока
      const forms: Record<string, { id: number; items: number[] }> = {};
      for (const l of c.lessons) {
        let form_id = l.form_id;
        if (l.kind === "test" && l.test) {
          const body = {
            kind: "test", title: l.title,
            settings: { pass_percent: l.test.pass_percent, max_attempts: l.test.max_attempts || null, time_limit_min: l.test.time_limit_min || null },
            items: l.test.items.map((q) => ({ id: q.id, type: q.type, label: q.label, required: true, config: q.config })),
          };
          const f = l.test.id
            ? await api<{ id: number; items: { id: number }[] }>(`/api/lms/forms/${l.test.id}`, { method: "PUT", body })
            : await api<{ id: number; items: { id: number }[] }>("/api/lms/forms", { method: "POST", body });
          form_id = f.id;
          forms[l.key] = { id: f.id, items: (f.items ?? []).map((i) => i.id) };
        }
        lessons.push({ id: l.id, title: l.title, kind: l.kind, body: l.body, blocks: l.kind === "blocks" ? l.blocks ?? [] : null, file_id: l.file_id, url: l.url, form_id, i18n: l.i18n ?? null });
      }
      const sentKeys = c.lessons.map((l) => l.key);
      const res = await api<{ lessons: { id: number }[] }>(`/api/lms/admin/courses/${c.id}`, {
        method: "PUT",
        body: {
          title: c.title, description: c.description, category: c.category, cover_file_id: c.cover_file_id,
          status: status ?? c.status, required: c.required, sequential: c.sequential, quiz_attempts: c.quiz_attempts ?? 1,
          deadline_at: c.deadline_at ? `${c.deadline_at}T23:59:00+05:00` : null, points: c.points, lessons,
          late_penalty: c.late_penalty ?? 0, fail_penalty: c.fail_penalty ?? 0,
          onboarding_days: c.onboarding_days || null,
          onboarding_since: c.onboarding_days && c.onboarding_since ? `${c.onboarding_since}T00:00:00+05:00` : null,
          i18n: c.i18n ?? null,
          staff_positions: c.staff_positions?.length ? c.staff_positions : null,
        },
      });
      await api(`/api/lms/audience/course/${c.id}`, { method: "PUT", body: c.audience });
      if (rev.current === startRev) {
        if (!auto) await load();
        else mergeIds(sentKeys, res.lessons, forms);
        setDirty(false);
      } else {
        // Пока сохраняли, тренер продолжил печатать — не перезагружаем (сбили бы
        // ввод), только проставляем выданные id; dirty остаётся → сохраним ещё раз.
        mergeIds(sentKeys, res.lessons, forms);
      }
      if (auto) setAutoAt(new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }));
      else setSaved(true);
    } catch (e) {
      setErr((auto ? "Автосохранение не удалось: " : "") + (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  /** Новым урокам/тестам/вопросам — id с сервера, чтобы следующее сохранение их не задвоило. */
  function mergeIds(keys: string[], saved: { id: number }[], forms: Record<string, { id: number; items: number[] }>) {
    const ids: Record<string, number> = {};
    keys.forEach((k, i) => { if (saved[i]) ids[k] = saved[i].id; });
    setC((x) => (x ? {
      ...x,
      lessons: x.lessons.map((l) => {
        const f = forms[l.key];
        const test = l.test && f ? { ...l.test, id: f.id,
          items: l.test.items.map((q, i) => (q.id || f.items[i] == null ? q : { ...q, id: f.items[i] })) } : l.test;
        return { ...l, id: l.id ?? ids[l.key], form_id: f ? f.id : l.form_id, test };
      }),
    } : x));
  }

  // Автосохранение: через 3 с после последней правки. Опубликованный курс —
  // только вручную (иначе промоутеры увидят урок на середине правки).
  useEffect(() => {
    if (!c || !dirty || saving || !editor || c.status === "published") return;
    const t = setTimeout(() => void save(undefined, true), 3000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c, dirty, saving, editor]);

  // Уходят со страницы с несохранённым — браузер переспросит.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  if (err && !c) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!c) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  const move = (i: number, d: number) => {
    const arr = [...c.lessons];
    [arr[i], arr[i + d]] = [arr[i + d], arr[i]];
    patch({ lessons: arr });
  };

  return (
    <div className="p-6 space-y-5 max-w-4xl">
      <Link href="/app/learning" className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
        <ChevronLeft size={16} /> Все курсы
      </Link>
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1 truncate">{c.title}</h1>
        {/* Предпросмотр показывает сохранённую версию — редактор сначала сохраняет. */}
        <button
          onClick={async () => {
            if (editor) await save();
            router.push(`/app/learning/${c.id}/preview`);
          }}
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
        >
          <Eye size={15} /> Посмотреть как промоутер
        </button>
        {(editor ? (["edit", "report"] as const) : (["report"] as const)).map((t) => (
          <button key={t} onClick={() => setTab(t)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${tab === t ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
            {t === "edit" ? "Курс" : "Отчёт"}
          </button>
        ))}
      </div>

      {tab === "report" ? (
        <CourseReport courseId={c.id} title={c.title} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-lg bg-[var(--surface-2)] p-0.5 text-sm">
              {(["ru", "kk"] as const).map((x) => (
                <button key={x} onClick={() => setLangEd(x)}
                        className={`rounded-md px-3 py-1 font-medium ${lang === x ? "bg-[var(--bg-elevated)] text-[var(--text)] shadow-sm" : "text-[var(--text-muted)]"}`}>
                  {x === "ru" ? "РУС" : "ҚАЗ"}
                </button>
              ))}
            </div>
            {lang === "kk" && (
              <>
                <span className="text-xs text-[var(--text-subtle)]">
                  переведено уроков: {c.lessons.filter((l) => !kkEmpty(l)).length} из {c.lessons.length}
                </span>
                <button onClick={() => runTranslate("all")} disabled={!!translating}
                        className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-1.5 text-sm disabled:opacity-50">
                  <Languages size={15} /> {translating === "all" ? "Переводим…" : "Перевести всё непереведённое"}
                </button>
              </>
            )}
          </div>
          {lang === "kk" ? (
            <KkCourseEditor
              c={c} uploading={uploading} translating={translating} upload={upload}
              patchKkCourse={patchKkCourse} patchKk={patchKk} onTranslate={(key) => runTranslate(key)}
            />
          ) : (<>
          <Section title="Описание">
            <input className={input} value={c.title} onChange={(e) => patch({ title: e.target.value })} placeholder="Название" />
            <textarea className={input} rows={3} value={c.description ?? ""} onChange={(e) => patch({ description: e.target.value })} placeholder="Описание" />
            <div className="grid sm:grid-cols-3 gap-3">
              <label className="text-xs text-[var(--text-muted)] space-y-1">
                <span>Категория</span>
                <input className={input} value={c.category ?? ""} onChange={(e) => patch({ category: e.target.value })} />
              </label>
              <label className="text-xs text-[var(--text-muted)] space-y-1">
                <span>Дедлайн</span>
                <input type="date" className={input} value={c.deadline_at ?? ""} onChange={(e) => patch({ deadline_at: e.target.value || null })} />
              </label>
              <label className="text-xs text-[var(--text-muted)] space-y-1">
                <span>Срок для новичков, дней</span>
                <input type="number" min={1} max={365} className={input} placeholder="нет"
                       value={c.onboarding_days ?? ""}
                       onChange={(e) => {
                         const n = Number(e.target.value) || null;
                         patch({ onboarding_days: n, onboarding_since: n ? c.onboarding_since ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Almaty" }) : null });
                       }} />
              </label>
              {!!c.onboarding_days && (
                <label className="text-xs text-[var(--text-muted)] space-y-1">
                  <span>Новички — добавленные с</span>
                  <input type="date" className={input} value={c.onboarding_since ?? ""} onChange={(e) => patch({ onboarding_since: e.target.value || null })} />
                </label>
              )}
              <label className="text-xs text-[var(--text-muted)] space-y-1">
                <span>Баллы за курс</span>
                <input type="number" min={0} className={input} value={c.points} onChange={(e) => patch({ points: Number(e.target.value) || 0 })} />
              </label>
              <label className="text-xs text-[var(--text-muted)] space-y-1" title="Списывается само после дедлайна, если курс не пройден. Прошёл позже — баллы за курс не начисляются.">
                <span>Штраф, если не прошёл в срок</span>
                <input type="number" min={0} className={input} placeholder="0" value={c.late_penalty || ""} onChange={(e) => patch({ late_penalty: Number(e.target.value) || 0 })} />
              </label>
              <label className="text-xs text-[var(--text-muted)] space-y-1" title="Для курса с тестом: сдавал, но набрал меньше порога (попытки кончились или вышел срок). Вместо штрафа за срок, не вместе с ним.">
                <span>Штраф, если тест не сдан</span>
                <input type="number" min={0} className={input} placeholder="0" value={c.fail_penalty || ""} onChange={(e) => patch({ fail_penalty: Number(e.target.value) || 0 })} />
              </label>
              <label className="text-xs text-[var(--text-muted)] space-y-1">
                <span>Попыток на вопрос в уроке</span>
                <select className={input} value={c.quiz_attempts ?? 1} onChange={(e) => patch({ quiz_attempts: Number(e.target.value) })}>
                  {[1, 2, 3, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                  <option value={0}>без ограничений</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap gap-4 text-sm text-[var(--text)]">
              <label className="flex items-center gap-2"><input type="checkbox" checked={c.required} onChange={(e) => patch({ required: e.target.checked })} /> Обязательный</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={c.sequential} onChange={(e) => patch({ sequential: e.target.checked })} /> Уроки по порядку</label>
            </div>
            <div className="flex items-center gap-3">
              {c.cover_url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={c.cover_url} alt="" className="h-16 w-28 object-cover rounded-lg" />
              )}
              <FilePick label={c.cover_url ? "Сменить обложку" : "Загрузить обложку"} accept="image/*" busy={uploading === "cover"}
                        onFile={async (f) => { const r = await upload(f, "cover"); if (r) patch({ cover_file_id: r.id, cover_url: r.url }); }} />
            </div>
          </Section>

          <Section title={`Уроки · ${c.lessons.length}`}>
            {c.lessons.map((l, i) => (
              <div key={l.key} className="rounded-xl border border-[var(--border)] p-4 space-y-3 bg-[var(--surface)]">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-[var(--text-subtle)] w-5">{i + 1}</span>
                  <select className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-2 text-sm"
                          value={l.kind}
                          onChange={(e) => {
                            const kind = e.target.value as Lesson["kind"];
                            patchLesson(l.key, { kind, test: kind === "test" ? l.test ?? { pass_percent: 80, max_attempts: 0, items: [] } : l.test });
                          }}>
                    {KINDS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                  </select>
                  <input className={input} value={l.title} onChange={(e) => patchLesson(l.key, { title: e.target.value })} placeholder="Название урока" />
                  <button disabled={i === 0} onClick={() => move(i, -1)} className="p-1.5 disabled:opacity-30"><ArrowUp size={16} /></button>
                  <button disabled={i === c.lessons.length - 1} onClick={() => move(i, 1)} className="p-1.5 disabled:opacity-30"><ArrowDown size={16} /></button>
                  <button onClick={() => patch({ lessons: c.lessons.filter((x) => x.key !== l.key) })} className="p-1.5 text-red-400"><Trash2 size={16} /></button>
                </div>
                {(l.kind === "video" || l.kind === "pdf") && (
                  <div className="flex items-center gap-3 text-sm">
                    {l.file && <a href={l.file.url} target="_blank" className="text-indigo-400 truncate">{l.file.name}</a>}
                    <FilePick label={l.file ? "Заменить файл" : "Загрузить файл"} busy={uploading === l.key}
                              accept={l.kind === "video" ? "video/*" : "application/pdf"}
                              onFile={async (f) => { const r = await upload(f, l.key); if (r) patchLesson(l.key, { file_id: r.id, file: r }); }} />
                  </div>
                )}
                {l.kind === "link" && (
                  <input className={input} value={l.url ?? ""} onChange={(e) => patchLesson(l.key, { url: e.target.value })} placeholder="https://…" />
                )}
                {l.kind === "blocks" && (
                  <BlocksEditor value={l.blocks ?? []} onChange={(b) => patchLesson(l.key, { blocks: b })} />
                )}
                {l.kind !== "test" && l.kind !== "blocks" && (
                  <textarea className={input} rows={l.kind === "text" ? 6 : 2} value={l.body ?? ""}
                            onChange={(e) => patchLesson(l.key, { body: e.target.value })}
                            placeholder={l.kind === "text" ? "Текст урока" : "Пояснение (необязательно)"} />
                )}
                {l.kind === "test" && l.test && (
                  <TestEditor test={l.test} onChange={(t) => patchLesson(l.key, { test: t })} />
                )}
              </div>
            ))}
            <button onClick={() => patch({ lessons: [...c.lessons, { key: rid(), title: "", kind: "blocks", blocks: [], body: null, file_id: null, file: null, url: null, form_id: null }] })}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[var(--border)] px-3 py-2 text-sm text-[var(--text-muted)]">
              <Plus size={16} /> Добавить урок
            </button>
          </Section>

          <Section title="Кому назначить">
            <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
              <div className="text-sm font-medium text-[var(--text)]">Промоутеры</div>
              <AudienceEditor value={c.audience} onChange={(a) => patch({ audience: a })} />
            </div>
            <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
              <div className="text-sm font-medium text-[var(--text)]">Сотрудники</div>
              <div className="flex flex-wrap gap-3 text-sm text-[var(--text)]">
                {(["RM", "BA", "TRAINER", "KAM"] as const).map((p) => (
                  <label key={p} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={!!c.staff_positions?.includes(p)}
                           onChange={(e) => ((v: string[]) => patch({ staff_positions: v.length ? v : null }))(e.target.checked
                             ? [...(c.staff_positions ?? []), p] : (c.staff_positions ?? []).filter((x) => x !== p))} />
                    {p === "TRAINER" ? "Тренеры" : p}
                  </label>
                ))}
              </div>
              <div className="text-xs text-[var(--text-subtle)]">Отмеченные увидят курс в «Академия → Моё обучение → Курсы» и пройдут его с баллами.</div>
            </div>
          </Section>
          </>)}

          {err && <div className="text-sm text-red-400">{err}</div>}
          <div className="flex flex-wrap items-center gap-2 sticky bottom-0 py-3 bg-[var(--bg)]">
            <button onClick={() => save()} disabled={saving}
                    className="rounded-lg bg-[var(--surface-3)] text-[var(--text)] px-4 py-2 text-sm disabled:opacity-50">
              {saving ? "Сохраняем…" : "Сохранить"}
            </button>
            {c.status !== "published" ? (
              <button onClick={() => save("published")} disabled={saving}
                      className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">Опубликовать</button>
            ) : (
              <button onClick={() => save("draft")} disabled={saving}
                      className="rounded-lg bg-[var(--surface-2)] text-[var(--text-muted)] px-4 py-2 text-sm">Снять с публикации</button>
            )}
            {c.status !== "archived" && (
              <button onClick={() => save("archived")} disabled={saving} className="rounded-lg px-4 py-2 text-sm text-[var(--text-subtle)]">В архив</button>
            )}
            {saved && !dirty && <span className="text-sm text-emerald-500">Сохранено</span>}
            {!saved && (c.status === "published"
              ? dirty && <span className="text-sm text-amber-500">Курс опубликован — изменения сохраняются только кнопкой</span>
              : saving ? <span className="text-sm text-[var(--text-subtle)]">Сохраняем…</span>
              : dirty ? <span className="text-sm text-[var(--text-subtle)]">Есть изменения — сохраним автоматически</span>
              : autoAt && <span className="text-sm text-emerald-500">{`Сохранено автоматически в ${autoAt}`}</span>)}
          </div>
        </>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-[var(--text-muted)] uppercase tracking-wide">{title}</h2>
      {children}
    </section>
  );
}

/** ҚАЗ-режим: те же уроки, поля — казахская версия. Порядок, типы, файлы и правильные
 *  ответы общие (меняются в РУС). Пустое поле промоутер увидит на русском. */
function KkCourseEditor({ c, uploading, translating, upload, patchKkCourse, patchKk, onTranslate }: {
  c: Course;
  uploading: string | null;
  translating: string | null;
  upload: (f: File, key: string) => Promise<FileOut | null>;
  patchKkCourse: (p: { title?: string; description?: string | null }) => void;
  patchKk: (key: string, p: KkLesson) => void;
  onTranslate: (key: string) => void;
}) {
  const kc = c.i18n?.kk ?? {};
  return (
    <>
      <div className="rounded-xl bg-indigo-500/10 text-sm text-[var(--text-muted)] p-3">
        Казахская версия этого же курса. Уроки, порядок, файлы и правильные ответы — общие, меняются в «РУС».
        Если поле пустое, промоутер с казахским языком увидит русский текст.
      </div>
      <Section title="Описание">
        <input className={input} value={kc.title ?? ""} onChange={(e) => patchKkCourse({ title: e.target.value })} placeholder={c.title} />
        <textarea className={input} rows={3} value={kc.description ?? ""} onChange={(e) => patchKkCourse({ description: e.target.value })}
                  placeholder={c.description ?? "Сипаттама"} />
      </Section>
      <Section title={`Уроки · ${c.lessons.length}`}>
        {c.lessons.map((l, i) => {
          const k = kkOf(l);
          return (
            <div key={l.key} className="rounded-xl border border-[var(--border)] p-4 space-y-3 bg-[var(--surface)]">
              <div className="flex items-center gap-2">
                <span className="text-xs text-[var(--text-subtle)] w-5">{i + 1}</span>
                <span className="text-xs rounded bg-[var(--surface-2)] px-2 py-1 text-[var(--text-muted)] shrink-0">{KIND_NAME[l.kind]}</span>
                <input className={input} value={k.title ?? ""} onChange={(e) => patchKk(l.key, { title: e.target.value })} placeholder={l.title || "Сабақ атауы"} />
                {kkEmpty(l) && <span className="text-[11px] text-amber-500 shrink-0">нет перевода</span>}
                <button onClick={() => onTranslate(l.key)} disabled={!!translating} title="Перевести урок на казахский"
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] shrink-0 disabled:opacity-50">
                  <Languages size={14} /> {translating === l.key ? "…" : "Перевести"}
                </button>
              </div>
              {(l.kind === "video" || l.kind === "pdf") && (
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="text-[var(--text-subtle)]">Общий файл: {l.file?.name ?? "—"}</span>
                  {k.file && <a href={k.file.url} target="_blank" className="text-indigo-400 truncate">ҚАЗ: {k.file.name}</a>}
                  <FilePick label={k.file ? "Заменить казахский файл" : "Свой файл на казахском (необязательно)"} busy={uploading === `kk-${l.key}`}
                            accept={l.kind === "video" ? "video/*" : "application/pdf"}
                            onFile={async (f) => { const r = await upload(f, `kk-${l.key}`); if (r) patchKk(l.key, { file_id: r.id, file: r }); }} />
                  {k.file && <button onClick={() => patchKk(l.key, { file_id: null, file: null })} className="text-xs text-red-400">убрать</button>}
                </div>
              )}
              {l.kind === "link" && (
                <input className={input} value={k.url ?? ""} onChange={(e) => patchKk(l.key, { url: e.target.value })}
                       placeholder={`${l.url ?? ""} (своя ссылка — необязательно)`} />
              )}
              {l.kind === "blocks" && (
                k.blocks?.length ? (
                  <BlocksEditor value={k.blocks} onChange={(b) => patchKk(l.key, { blocks: b })} />
                ) : (
                  <button onClick={() => patchKk(l.key, { blocks: structuredClone(l.blocks ?? []) })}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[var(--border)] px-3 py-2 text-sm text-[var(--text-muted)]">
                    <Copy size={14} /> Скопировать блоки из русского и перевести тексты вручную
                  </button>
                )
              )}
              {l.kind !== "test" && l.kind !== "blocks" && (
                <textarea className={input} rows={l.kind === "text" ? 6 : 2} value={k.body ?? ""}
                          onChange={(e) => patchKk(l.key, { body: e.target.value })} placeholder={l.body ?? ""} />
              )}
              {l.kind === "test" && l.test && (
                <div className="space-y-3">
                  {l.test.items.map((q, qi) => {
                    if (!q.id) return (
                      <div key={qi} className="text-xs text-amber-500">Вопрос {qi + 1} ещё не сохранён — сохраните курс, потом переведите.</div>
                    );
                    const t = k.items?.[String(q.id)] ?? {};
                    const setT = (p: { label?: string; options?: Record<string, string> }) =>
                      patchKk(l.key, { items: { ...k.items, [String(q.id)]: { ...t, ...p } } });
                    return (
                      <div key={q.id} className="rounded-lg bg-[var(--surface-2)] p-3 space-y-2">
                        <input className={input} value={t.label ?? ""} onChange={(e) => setT({ label: e.target.value })} placeholder={q.label || `Вопрос ${qi + 1}`} />
                        {q.config.options.map((o) => (
                          <div key={o.id} className="flex items-center gap-2">
                            <span className={`w-4 text-center text-xs ${q.config.correct.includes(o.id) ? "text-emerald-500" : "text-[var(--text-subtle)]"}`}>
                              {q.config.correct.includes(o.id) ? "✓" : "·"}
                            </span>
                            <input className={input} value={t.options?.[o.id] ?? ""} placeholder={o.text}
                                   onChange={(e) => setT({ options: { ...t.options, [o.id]: e.target.value } })} />
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </Section>
    </>
  );
}

function FilePick({ label, accept, busy, onFile }: { label: string; accept: string; busy: boolean; onFile: (f: File) => void }) {
  return (
    <label className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm cursor-pointer">
      <Upload size={14} /> {busy ? "Загрузка…" : label}
      <input type="file" accept={accept} className="hidden" disabled={busy}
             onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
    </label>
  );
}

function TestEditor({ test, onChange }: { test: Test; onChange: (t: Test) => void }) {
  const setQ = (i: number, q: Partial<Question>) =>
    onChange({ ...test, items: test.items.map((x, j) => (j === i ? { ...x, ...q } : x)) });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-4 text-xs text-[var(--text-muted)]">
        <label className="flex items-center gap-2">Проходной %
          <input type="number" min={1} max={100} className="w-20 rounded bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1"
                 value={test.pass_percent} onChange={(e) => onChange({ ...test, pass_percent: Number(e.target.value) || 80 })} />
        </label>
        <label className="flex items-center gap-2">Попыток (0 = без лимита)
          <input type="number" min={0} className="w-20 rounded bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1"
                 value={test.max_attempts} onChange={(e) => onChange({ ...test, max_attempts: Number(e.target.value) || 0 })} />
        </label>
        <label className="flex items-center gap-2" title="Время идёт после «Начать тест»; когда выйдет — ответы отправятся сами, неотвеченные = неверно">
          Время на тест, мин (0 = без лимита)
          <input type="number" min={0} max={300} className="w-20 rounded bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1"
                 value={test.time_limit_min ?? 0} onChange={(e) => onChange({ ...test, time_limit_min: Number(e.target.value) || 0 })} />
        </label>
      </div>
      {test.items.map((q, i) => (
        <div key={q.id ?? i} className="rounded-lg bg-[var(--surface-2)] p-3 space-y-2">
          <div className="flex gap-2">
            <input className={input} value={q.label} onChange={(e) => setQ(i, { label: e.target.value })} placeholder={`Вопрос ${i + 1}`} />
            <select className="rounded-lg bg-[var(--surface)] border border-[var(--border)] px-2 text-sm" value={q.type}
                    onChange={(e) => setQ(i, { type: e.target.value as Question["type"], config: { ...q.config, correct: q.config.correct.slice(0, 1) } })}>
              <option value="single">Один ответ</option>
              <option value="multi">Несколько</option>
            </select>
            <button onClick={() => onChange({ ...test, items: test.items.filter((_, j) => j !== i) })} className="p-1.5 text-red-400"><Trash2 size={16} /></button>
          </div>
          {q.config.options.map((o, k) => {
            const ok = q.config.correct.includes(o.id);
            return (
              <div key={o.id} className="flex items-center gap-2">
                <input type={q.type === "single" ? "radio" : "checkbox"} checked={ok} title="Правильный ответ"
                       onChange={() => setQ(i, { config: { ...q.config, correct: q.type === "single" ? [o.id] : ok ? q.config.correct.filter((x) => x !== o.id) : [...q.config.correct, o.id] } })} />
                <input className={input} value={o.text} placeholder={`Вариант ${k + 1}`}
                       onChange={(e) => setQ(i, { config: { ...q.config, options: q.config.options.map((x) => (x.id === o.id ? { ...x, text: e.target.value } : x)) } })} />
                <button onClick={() => setQ(i, { config: { options: q.config.options.filter((x) => x.id !== o.id), correct: q.config.correct.filter((x) => x !== o.id) } })}
                        className="p-1 text-[var(--text-subtle)]"><Trash2 size={14} /></button>
              </div>
            );
          })}
          <button onClick={() => setQ(i, { config: { ...q.config, options: [...q.config.options, { id: rid(), text: "" }] } })}
                  className="text-xs text-indigo-400">+ вариант</button>
          {q.config.correct.length === 0 && <div className="text-[11px] text-amber-500">Отметьте правильный ответ</div>}
        </div>
      ))}
      <button onClick={() => onChange({ ...test, items: [...test.items, { type: "single", label: "", config: { options: [{ id: rid(), text: "" }, { id: rid(), text: "" }], correct: [] } }] })}
              className="inline-flex items-center gap-1 text-sm text-indigo-400"><Plus size={14} /> Вопрос</button>
    </div>
  );
}

function CourseReport({ courseId, title }: { courseId: number; title: string }) {
  const [r, setR] = useState<Report | null>(null);
  const [only, setOnly] = useState<"" | "completed" | "not_done" | "overdue">("");
  const [fCh, setFCh] = useState("");
  const [fRg, setFRg] = useState("");
  const [fCt, setFCt] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const load = useCallback(() => api<Report>(`/api/lms/admin/courses/${courseId}/report`).then(setR), [courseId]);
  useEffect(() => { load(); }, [load]);
  const retry = async (x: ReportRow) => {
    if (!confirm(`Дать ${x.name} ещё одну попытку?`)) return;
    setBusy(x.user_id);
    try {
      await api(`/api/lms/admin/courses/${courseId}/retry`, { method: "POST", body: { user_id: x.user_id } });
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  if (!r) return <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  const STATUS: Record<string, string> = { new: "Не начал", in_progress: "В процессе", completed: "Прошёл" };
  const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort();
  // Канал / регион / город: списки сужаются по уже выбранному (город — только в выбранном регионе).
  const byCh = r.rows.filter((x) => !fCh || x.channel === fCh);
  const byRg = byCh.filter((x) => !fRg || x.region === fRg);
  const scoped = byRg.filter((x) => !fCt || x.city === fCt);
  const rows = scoped.filter((x) =>
    !only || (only === "completed" ? x.status === "completed" : only === "overdue" ? x.overdue : x.status !== "completed"));
  const filtered = !!(fCh || fRg || fCt);
  const done = scoped.filter((x) => x.status === "completed").length;
  const s = filtered ? {
    assigned: scoped.length, completed: done,
    in_progress: scoped.filter((x) => x.status === "in_progress").length,
    not_started: scoped.filter((x) => x.status === "new").length,
    overdue: scoped.filter((x) => x.overdue).length,
    percent: scoped.length ? Math.round((done * 100) / scoped.length) : 0,
  } : r.summary;
  const sel = "rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2.5 py-1.5 text-sm text-[var(--text)]";
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[["Назначено", s.assigned], ["Прошли", `${s.completed} · ${s.percent}%`], ["В процессе", s.in_progress], ["Не начали", s.not_started], ["Просрочили", s.overdue]].map(([k, v]) => (
          <div key={k as string} className="rounded-xl bg-[var(--surface)] border border-[var(--border)] p-3">
            <div className="text-[11px] text-[var(--text-subtle)]">{k}</div>
            <div className="text-lg font-semibold text-[var(--text)]">{v}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        <select className={sel} value={fCh} onChange={(e) => { setFCh(e.target.value); setFRg(""); setFCt(""); }}>
          <option value="">Все каналы</option>
          {uniq(r.rows.map((x) => x.channel)).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <select className={sel} value={fRg} onChange={(e) => { setFRg(e.target.value); setFCt(""); }}>
          <option value="">Все регионы</option>
          {uniq(byCh.map((x) => x.region)).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <select className={sel} value={fCt} onChange={(e) => setFCt(e.target.value)}>
          <option value="">Все города</option>
          {uniq(byRg.map((x) => x.city)).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        {filtered && (
          <button onClick={() => { setFCh(""); setFRg(""); setFCt(""); }} className="text-xs text-[var(--text-muted)] underline">сбросить</button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {([["", "Все"], ["completed", "Прошли"], ["not_done", "Не прошли"], ["overdue", "Просрочили"]] as const).map(([k, n]) => (
          <button key={k} onClick={() => setOnly(k)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${only === k ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>{n}</button>
        ))}
        <button onClick={() => downloadXlsx(`Курс_${title}`.slice(0, 60), "Отчёт", [
          { header: "Промоутер", value: (x: ReportRow) => x.name },
          { header: "Канал", value: (x) => x.channel },
          { header: "Регион", value: (x) => x.region },
          { header: "Город", value: (x) => x.city },
          { header: "Статус", value: (x) => STATUS[x.status] ?? x.status },
          { header: "Прогресс %", value: (x) => x.progress },
          { header: "Баллы теста", value: (x) => x.score },
          { header: "Пройден", value: (x) => (x.completed_at ? new Date(x.completed_at).toLocaleDateString("ru-RU") : "") },
          { header: "Срок", value: (x) => (x.deadline_at ? new Date(x.deadline_at).toLocaleDateString("ru-RU") : "") },
          { header: "Просрочен", value: (x) => (x.overdue ? "да" : "") },
        ], rows)}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)]">
          <Download size={14} /> Excel
        </button>
      </div>
      <div className="rounded-xl border border-[var(--border)] overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-[var(--surface-2)] text-[var(--text-muted)] text-left">
            <tr><th className="px-3 py-2">Промоутер</th><th className="px-3 py-2">Канал</th><th className="px-3 py-2">Регион / город</th>
              <th className="px-3 py-2">Статус</th><th className="px-3 py-2 text-right">Прогресс</th><th className="px-3 py-2 text-right">Тест</th><th className="px-3 py-2">Пройден</th><th className="px-3 py-2">Срок</th></tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.user_id} className="border-t border-[var(--border)]">
                <td className="px-3 py-2 text-[var(--text)]">{x.name}</td>
                <td className="px-3 py-2">{x.channel}</td>
                <td className="px-3 py-2">{[x.region, x.city].filter(Boolean).join(" / ")}</td>
                <td className={`px-3 py-2 ${x.overdue ? "text-red-400" : x.status === "completed" ? "text-emerald-500" : ""}`}>
                  {STATUS[x.status] ?? x.status}{x.overdue ? " · просрочен" : ""}
                </td>
                <td className="px-3 py-2 text-right">{x.progress}%</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  {x.score ?? "—"}
                  {!!x.out_of_tries && (
                    <button onClick={() => retry(x)} disabled={busy === x.user_id}
                            title="Попытки кончились — дать ещё одну"
                            className="ml-2 rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-500 disabled:opacity-50">
                      {busy === x.user_id ? "…" : "Дать попытку"}
                    </button>
                  )}
                </td>
                <td className="px-3 py-2">{x.completed_at ? new Date(x.completed_at).toLocaleDateString("ru-RU") : "—"}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {x.deadline_at ? new Date(x.deadline_at).toLocaleDateString("ru-RU") : "—"}
                  {x.newcomer && <span className="ml-1.5 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-400">новичок</span>}
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-8 text-center text-[var(--text-subtle)]">Никого</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
