"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ClipboardList, Clock, Infinity as Many, Repeat, Star } from "lucide-react";
import { api } from "@/lib/api";
import { getLang } from "@/lib/lang";

type Task = {
  id: number;
  title: string;
  description: string | null;
  category: string | null;
  recurrence: "once" | "weekly" | "always";
  my_count?: number | null;
  deadline_at: string | null;
  points: number;
  status: "new" | "submitted" | "rework" | "rejected" | "approved" | "archived";
  can_submit: boolean;
  /** еженедельное: прошлая неделя ещё не сдана (или на доработке) */
  prev_open?: boolean;
};

const STATUS: Record<Task["status"], [string, string]> = {
  new: ["Нужно сдать", "bg-indigo-500/15 text-indigo-400"],
  rework: ["Требует доработки", "bg-sky-500/15 text-sky-400"],
  submitted: ["На проверке", "bg-amber-500/15 text-amber-500"],
  rejected: ["Отклонено", "bg-red-500/15 text-red-400"],
  approved: ["Принято", "bg-emerald-500/15 text-emerald-500"],
  archived: ["Архив EKVIO", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
};

/** Список «мои задания» — у промоутера (/promoter/tasks) и у сотрудников (/app/my-tasks). */
export function TaskList({ base }: { base: string }) {
  const [rows, setRows] = useState<Task[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<Task[]>(`/api/lms/tasks?lang=${getLang()}`).then(setRows).catch((e) => setErr(e.message));
  }, []);

  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!rows) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-3">
      {rows.length === 0 && (
        <div className="text-center py-16 text-sm text-[var(--text-subtle)]">
          <ClipboardList className="mx-auto mb-2 opacity-50" size={36} />
          Заданий пока нет
        </div>
      )}
      {rows.map((t) => {
        const overdue = t.deadline_at && t.can_submit && new Date(t.deadline_at) < new Date();
        return (
          <Link key={t.id} href={`${base}/${t.id}`}
                className="block rounded-xl bg-[var(--surface)] border border-[var(--border)] p-4 space-y-2 hover:border-indigo-500/50 transition">
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {t.recurrence === "always" ? (
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-400 flex items-center gap-1">
                  <Many size={11} /> сдавать по каждому визиту · сдано {t.my_count ?? 0}
                </span>
              ) : (
                <span className={`px-2 py-0.5 rounded-full ${STATUS[t.status][1]}`}>{STATUS[t.status][0]}</span>
              )}
              {t.recurrence === "weekly" && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--surface-3)] text-[var(--text-muted)] flex items-center gap-1">
                  <Repeat size={11} /> каждую неделю
                </span>
              )}
              {t.prev_open && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-500">не сдана прошлая неделя</span>
              )}
              {t.deadline_at && (
                <span className={`px-2 py-0.5 rounded-full flex items-center gap-1 ${overdue ? "bg-red-500/15 text-red-400" : "bg-[var(--surface-3)] text-[var(--text-muted)]"}`}>
                  <Clock size={11} /> до {new Date(t.deadline_at).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}
                </span>
              )}
            </div>
            <div className="font-semibold text-[var(--text)] leading-snug">{t.title}</div>
            {t.description && <div className="text-xs text-[var(--text-muted)] line-clamp-2">{t.description}</div>}
            {t.points > 0 && (
              <div className="flex items-center gap-1 text-xs text-amber-500"><Star size={12} /> {t.points}</div>
            )}
          </Link>
        );
      })}
    </div>
  );
}
