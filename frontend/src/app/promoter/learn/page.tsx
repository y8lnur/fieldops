"use client";

import { useLearnBase } from "@/lib/learn";
import { useEffect, useState } from "react";
import Link from "next/link";

import { CheckCircle2, Clock, GraduationCap, Star } from "lucide-react";
import { getLang } from "@/lib/lang";
import { api } from "@/lib/api";



type Course = {
  id: number;
  title: string;
  description: string | null;
  category: string | null;
  cover_url: string | null;
  required: boolean;
  deadline_at: string | null;
  points: number;
  lessons: number;
  status: "new" | "in_progress" | "completed";
  progress: number;
};

function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
}

function fmtDate(s: string | null) {
  return s ? new Date(s).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) : "";
}

/** Мои курсы: сначала обязательные незавершённые по дедлайну, завершённые в конце. */
export default function LearnPage() {
  const base = useLearnBase();
  const [rows, setRows] = useState<Course[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"todo" | "done">("todo");

  useEffect(() => {
    api<Course[]>(`/api/lms/courses?lang=${getLang()}`).then(setRows).catch((e) => setErr(e.message));
  }, []);

  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!rows) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  const todo = rows.filter((r) => r.status !== "completed");
  const done = rows.filter((r) => r.status === "completed");
  const list = tab === "todo" ? todo : done;

  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4">
      <div className="flex gap-2">
        {([["todo", `К прохождению · ${todo.length}`], ["done", `Пройдено · ${done.length}`]] as const).map(
          ([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`flex-1 rounded-lg py-2 text-sm font-medium transition ${
                tab === k
                  ? "bg-indigo-500 text-white"
                  : "bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              {label}
            </button>
          ),
        )}
      </div>

      {list.length === 0 && (
        <div className="text-center py-16 text-sm text-[var(--text-subtle)]">
          <GraduationCap className="mx-auto mb-2 opacity-50" size={36} />
          {tab === "todo" ? "Новых курсов нет" : "Пока ничего не пройдено"}
        </div>
      )}

      {list.map((c) => {
        const overdue = c.deadline_at && c.status !== "completed" && new Date(c.deadline_at) < new Date();
        return (
          <Link
            key={c.id}
            href={`${base}/${c.id}`}
            className="block rounded-xl overflow-hidden bg-[var(--surface)] border border-[var(--border)] hover:border-indigo-500/50 transition"
          >
            {c.cover_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={c.cover_url} alt="" className="w-full h-36 object-cover" />
            ) : (
              <div className="h-20 bg-gradient-to-r from-indigo-600 to-fuchsia-600" />
            )}
            <div className="p-4 space-y-2">
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {c.required && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-500">Обязательный</span>
                )}
                {c.category && (
                  <span className="px-2 py-0.5 rounded-full bg-[var(--surface-3)] text-[var(--text-muted)]">
                    {c.category}
                  </span>
                )}
                {c.deadline_at && (
                  <span
                    className={`px-2 py-0.5 rounded-full flex items-center gap-1 ${
                      overdue ? "bg-red-500/15 text-red-400" : "bg-[var(--surface-3)] text-[var(--text-muted)]"
                    }`}
                  >
                    <Clock size={11} /> до {fmtDate(c.deadline_at)}
                  </span>
                )}
              </div>
              <div className="font-semibold text-[var(--text)] leading-snug">{c.title}</div>
              <div className="flex items-center justify-between text-xs text-[var(--text-subtle)]">
                <span>{c.lessons} {plural(c.lessons, "урок", "урока", "уроков")}</span>
                {c.points > 0 && (
                  <span className="flex items-center gap-1 text-amber-500">
                    <Star size={12} /> {c.points}
                  </span>
                )}
              </div>
              {c.status === "completed" ? (
                <div className="flex items-center gap-1.5 text-xs text-emerald-500">
                  <CheckCircle2 size={14} /> Пройден
                </div>
              ) : (
                <div className="h-1.5 rounded-full bg-[var(--surface-3)] overflow-hidden">
                  <div className="h-full bg-indigo-500" style={{ width: `${c.progress}%` }} />
                </div>
              )}
            </div>
          </Link>
        );
      })}
    </div>
  );
}
