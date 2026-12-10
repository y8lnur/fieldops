"use client";

/** «Посмотреть как промоутер»: курс в рамке телефона так, как его увидит промоутер
 *  (в т.ч. черновик). Прогресс не пишется (?preview=1), тест — только просмотр. */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  BookOpen, ChevronLeft, ExternalLink, FileText, Link2, ListChecks, PlayCircle, Star, Type,
} from "lucide-react";
import { api } from "@/lib/api";
import { Block, BlocksView } from "@/components/lms/Blocks";

type LessonBrief = { id: number; title: string; kind: string };
type Course = {
  id: number; title: string; description: string | null; cover_url: string | null;
  points: number; deadline_at: string | null; lessons: LessonBrief[];
};
type Item = { id: number; type: string; label: string; config: { options?: { id: string; text: string }[] } };
type Lesson = {
  id: number; title: string; kind: string; body: string | null; url: string | null;
  file: { url: string; name: string } | null; blocks: Block[] | null;
  form?: { items: Item[]; settings: { pass_percent?: number } };
};

const KIND_ICON: Record<string, typeof PlayCircle> = {
  video: PlayCircle, pdf: FileText, text: Type, link: Link2, test: ListChecks, blocks: BookOpen,
};
const KIND_LABEL: Record<string, string> = {
  video: "Видео", pdf: "PDF", text: "Текст", link: "Ссылка", test: "Тест", blocks: "Урок",
};

export default function CoursePreviewPage() {
  const { courseId } = useParams<{ courseId: string }>();
  const [c, setC] = useState<Course | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lessonId, setLessonId] = useState<number | null>(null);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [lang, setLang] = useState<"ru" | "kk">("ru");

  useEffect(() => {
    api<Course>(`/api/lms/courses/${courseId}?lang=${lang}`).then(setC).catch((e) => setErr(e.message));
  }, [courseId, lang]);
  useEffect(() => {
    if (lessonId == null) return void setLesson(null);
    setLesson(null);
    api<Lesson>(`/api/lms/lessons/${lessonId}?preview=1&lang=${lang}`).then(setLesson).catch((e) => setErr(e.message));
  }, [lessonId, lang]);

  const idx = c ? c.lessons.findIndex((l) => l.id === lessonId) : -1;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link href={`/app/learning/${courseId}`} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
          <ChevronLeft size={16} /> К редактору
        </Link>
        <span className="text-xs rounded-full bg-amber-500/15 text-amber-500 px-2 py-0.5">
          Предпросмотр: так видит промоутер · прогресс не сохраняется
        </span>
        <div className="ml-auto inline-flex rounded-lg bg-[var(--surface-2)] p-0.5 text-xs">
          {(["ru", "kk"] as const).map((x) => (
            <button key={x} onClick={() => setLang(x)}
                    className={`rounded-md px-2.5 py-1 font-medium ${lang === x ? "bg-[var(--bg-elevated)] text-[var(--text)] shadow-sm" : "text-[var(--text-muted)]"}`}>
              {x === "ru" ? "Русский" : "Қазақша"}
            </button>
          ))}
        </div>
      </div>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {/* Рамка телефона */}
      <div className="mx-auto w-full max-w-[390px] rounded-[2rem] border-8 border-neutral-800 bg-[var(--bg)] shadow-2xl overflow-hidden">
        <div className="h-[720px] overflow-y-auto px-4 py-4 space-y-4">
          {!c ? (
            <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>
          ) : lessonId == null ? (
            <>
              {c.cover_url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={c.cover_url} alt="" className="w-full h-40 object-cover rounded-xl" />
              )}
              <div>
                <h1 className="text-lg font-semibold text-[var(--text)]">{c.title}</h1>
                {c.description && <p className="mt-1 text-sm text-[var(--text-muted)] whitespace-pre-line">{c.description}</p>}
              </div>
              {c.points > 0 && (
                <div className="flex items-center gap-1 text-sm text-amber-500"><Star size={14} /> {c.points} баллов за курс</div>
              )}
              <div className="space-y-2">
                {c.lessons.map((l, i) => {
                  const I = KIND_ICON[l.kind] ?? BookOpen;
                  return (
                    <button key={l.id} onClick={() => setLessonId(l.id)}
                            className="w-full flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left">
                      <span className="w-6 text-xs text-[var(--text-subtle)]">{i + 1}</span>
                      <I size={18} className="text-indigo-400 shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm text-[var(--text)] truncate">{l.title || "Без названия"}</div>
                        <div className="text-[11px] text-[var(--text-subtle)]">{KIND_LABEL[l.kind] ?? l.kind}</div>
                      </div>
                    </button>
                  );
                })}
                {c.lessons.length === 0 && <div className="text-sm text-[var(--text-subtle)]">Уроков пока нет</div>}
              </div>
            </>
          ) : !lesson ? (
            <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>
          ) : (
            <>
              <button onClick={() => setLessonId(null)} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
                <ChevronLeft size={16} /> {c.title}
              </button>
              <h1 className="text-lg font-semibold text-[var(--text)]">{lesson.title}</h1>
              {lesson.kind === "video" && lesson.file && (
                <video src={lesson.file.url} controls playsInline preload="metadata" className="w-full rounded-xl bg-black" />
              )}
              {lesson.kind === "pdf" && lesson.file && (
                <a href={lesson.file.url} target="_blank" rel="noreferrer"
                   className="flex items-center justify-center gap-2 rounded-xl bg-indigo-500 text-white py-3 text-sm font-medium">
                  <ExternalLink size={16} /> Открыть PDF
                </a>
              )}
              {lesson.kind === "link" && lesson.url && (
                <a href={lesson.url} target="_blank" rel="noreferrer"
                   className="flex items-center gap-2 rounded-xl border border-[var(--border)] p-4 text-indigo-400">
                  <ExternalLink size={16} /> Открыть материал
                </a>
              )}
              {lesson.kind === "blocks" && lesson.blocks && <BlocksView key={lesson.id} blocks={lesson.blocks} quizUrl={(id) => `/api/lms/lessons/${lesson.id}/quiz/${id}?preview=1&lang=${lang}`} onAllAnswered={() => {}} />}
              {lesson.kind !== "blocks" && lesson.body && (
                <div className="text-sm leading-relaxed text-[var(--text)] whitespace-pre-line">{lesson.body}</div>
              )}
              {lesson.kind === "test" && lesson.form && (
                <div className="space-y-3">
                  {lesson.form.settings.pass_percent && (
                    <div className="text-xs text-[var(--text-subtle)]">Нужно ответить верно на {lesson.form.settings.pass_percent}%</div>
                  )}
                  {lesson.form.items.map((it, i) => (
                    <div key={it.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
                      <div className="text-sm font-medium text-[var(--text)]">{i + 1}. {it.label}</div>
                      {it.config.options?.map((o) => (
                        <div key={o.id} className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]">{o.text}</div>
                      ))}
                    </div>
                  ))}
                  <div className="text-[11px] text-center text-[var(--text-subtle)]">В предпросмотре тест не отправляется</div>
                </div>
              )}
              <div className="flex gap-2 pt-2">
                <button disabled={idx <= 0} onClick={() => setLessonId(c.lessons[idx - 1]?.id ?? null)}
                        className="flex-1 rounded-xl bg-[var(--surface-2)] py-3 text-sm disabled:opacity-40">← Назад</button>
                <button onClick={() => setLessonId(c.lessons[idx + 1]?.id ?? null)}
                        className="flex-1 rounded-xl bg-indigo-500 text-white py-3 text-sm">
                  {idx >= c.lessons.length - 1 ? "Завершить курс" : "Дальше →"}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
