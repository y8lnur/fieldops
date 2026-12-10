"use client";

import { useLearnBase } from "@/lib/learn";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { BookOpen, CheckCircle2, ChevronLeft, FileText, Link2, ListChecks, Lock, PlayCircle, Type } from "lucide-react";
import { getLang } from "@/lib/lang";
import { api } from "@/lib/api";



type Lesson = { id: number; title: string; kind: string; status: "new" | "started" | "completed"; locked: boolean };
type Course = {
  id: number;
  title: string;
  description: string | null;
  cover_url: string | null;
  points: number;
  deadline_at: string | null;
  status: string;
  progress: number;
  lessons: Lesson[];
};

const KIND_ICON: Record<string, typeof PlayCircle> = {
  video: PlayCircle, pdf: FileText, text: Type, link: Link2, test: ListChecks, blocks: BookOpen,
};
const KIND_LABEL: Record<string, string> = {
  video: "Видео", pdf: "PDF", text: "Текст", link: "Ссылка", test: "Тест", blocks: "Урок",
};

export default function CoursePage() {
  const base = useLearnBase();
  const { courseId } = useParams<{ courseId: string }>();
  const [c, setC] = useState<Course | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<Course>(`/api/lms/courses/${courseId}?lang=${getLang()}`).then(setC).catch((e) => setErr(e.message));
  }, [courseId]);

  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!c) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  const next = c.lessons.find((l) => l.status !== "completed" && !l.locked);

  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4">
      <Link href={base} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
        <ChevronLeft size={16} /> Все курсы
      </Link>
      {c.cover_url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={c.cover_url} alt="" className="w-full h-44 object-cover rounded-xl" />
      )}
      <div>
        <h1 className="text-lg font-semibold text-[var(--text)]">{c.title}</h1>
        {c.description && (
          <p className="mt-1 text-sm text-[var(--text-muted)] whitespace-pre-line">{c.description}</p>
        )}
      </div>
      <div className="space-y-1">
        <div className="flex justify-between text-xs text-[var(--text-subtle)]">
          <span>Прогресс</span>
          <span>{c.progress}%</span>
        </div>
        <div className="h-2 rounded-full bg-[var(--surface-3)] overflow-hidden">
          <div className="h-full bg-indigo-500 transition-all" style={{ width: `${c.progress}%` }} />
        </div>
      </div>

      {next && (
        <Link
          href={`${base}/lesson/${next.id}`}
          className="block text-center rounded-xl bg-indigo-500 text-white py-3 font-medium"
        >
          {c.progress > 0 ? "Продолжить" : "Начать курс"}
        </Link>
      )}
      {c.status === "completed" && (
        <div className="rounded-xl bg-emerald-500/10 text-emerald-500 p-3 text-sm flex items-center gap-2">
          <CheckCircle2 size={18} /> Курс пройден{c.points > 0 ? ` · +${c.points} баллов` : ""}
        </div>
      )}

      <ol className="rounded-xl border border-[var(--border)] divide-y divide-[var(--border)] bg-[var(--surface)]">
        {c.lessons.map((l, i) => {
          const Icon = KIND_ICON[l.kind] ?? FileText;
          const inner = (
            <div className={`flex items-center gap-3 px-4 py-3 ${l.locked ? "opacity-50" : ""}`}>
              <span className="w-6 text-xs text-[var(--text-subtle)]">{i + 1}</span>
              <Icon size={18} className="text-indigo-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm text-[var(--text)] truncate">{l.title}</div>
                <div className="text-[11px] text-[var(--text-subtle)]">{KIND_LABEL[l.kind]}</div>
              </div>
              {l.status === "completed" ? (
                <CheckCircle2 size={18} className="text-emerald-500" />
              ) : l.locked ? (
                <Lock size={16} className="text-[var(--text-subtle)]" />
              ) : null}
            </div>
          );
          return (
            <li key={l.id}>
              {l.locked ? inner : <Link href={`${base}/lesson/${l.id}`}>{inner}</Link>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
