"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClipboardList, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { canManageContent, useAuth } from "@/lib/auth";

type Row = {
  id: number;
  title: string;
  status: "draft" | "published" | "archived";
  category: string | null;
  recurrence: "once" | "weekly" | "always";
  deadline_at: string | null;
  points: number;
  pending: number;
  total: number;
  approved: number;
  source: string;
};

const TASK_STATUS: Record<Row["status"], [string, string]> = {
  draft: ["Черновик", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
  published: ["Активно", "bg-emerald-500/15 text-emerald-500"],
  archived: ["Архив", "bg-neutral-500/15 text-neutral-400"],
};

export default function TasksAdminPage() {
  const router = useRouter();
  const { user } = useAuth();
  const editor = canManageContent(user);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // По умолчанию — рабочие (без архива: там история, импортированная из EKVIO).
  const [filter, setFilter] = useState<"work" | "" | Row["status"]>("work");

  useEffect(() => {
    api<Row[]>("/api/lms/admin/tasks").then(setRows).catch((e) => setErr(e.message));
  }, []);

  async function create() {
    try {
      const t = await api<{ id: number }>("/api/lms/admin/tasks", {
        method: "POST",
        body: { title: "Новое задание", settings: { status: "draft" }, items: [] },
      });
      router.push(`/app/tasks/${t.id}`);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  // Без права редактирования «Рабочие» — только опубликованные (черновики им не нужны).
  const list = (rows ?? []).filter((r) =>
    filter === "work" ? (editor ? r.status !== "archived" : r.status === "published") : !filter || r.status === filter);
  const pendingAll = (rows ?? []).reduce((a, r) => a + r.pending, 0);

  return (
    <div className="p-6 space-y-4 max-w-6xl">
      <div className="flex items-center gap-3">
        <ClipboardList className="text-indigo-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">
          Задания {pendingAll > 0 && <span className="ml-2 text-sm text-amber-500">ждут проверки: {pendingAll}</span>}
        </h1>
        {editor && (
          <button onClick={create} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-2 text-sm">
            <Plus size={16} /> Новое задание
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {(["work", "published", "draft", "archived", ""] as const).map((s) => (
          <button key={s} onClick={() => setFilter(s)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${filter === s ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
            {s === "work" ? "Рабочие" : s ? TASK_STATUS[s][0] : "Все"}
          </button>
        ))}
      </div>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {!rows ? (
        <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>
      ) : (
        <div className="rounded-xl border border-[var(--border)] overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface-2)] text-[var(--text-muted)] text-left">
              <tr>
                <th className="px-3 py-2">Задание</th>
                <th className="px-3 py-2">Статус</th>
                <th className="px-3 py-2">Как часто</th>
                <th className="px-3 py-2 text-right">На проверке</th>
                <th className="px-3 py-2 text-right">Принято</th>
                <th className="px-3 py-2 text-right">Всего ответов</th>
                <th className="px-3 py-2 text-right">Баллы</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className="border-t border-[var(--border)] hover:bg-[var(--surface-2)]">
                  <td className="px-3 py-2">
                    <Link href={`/app/tasks/${r.id}`} className="text-[var(--text)] hover:text-indigo-400">{r.title}</Link>
                    {(r.category || r.source === "ekvio") && (
                      <div className="text-[11px] text-[var(--text-subtle)]">
                        {[r.category, r.source === "ekvio" && "из EKVIO"].filter(Boolean).join(" · ")}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] ${TASK_STATUS[r.status][1]}`}>{TASK_STATUS[r.status][0]}</span>
                  </td>
                  <td className="px-3 py-2">{r.recurrence === "weekly" ? "каждую неделю" : r.recurrence === "always" ? "сколько угодно" : "один раз"}</td>
                  <td className={`px-3 py-2 text-right ${r.pending ? "text-amber-500 font-medium" : ""}`}>
                    {r.pending ? <Link href={`/app/tasks/${r.id}?tab=review`}>{r.pending}</Link> : "—"}
                  </td>
                  <td className="px-3 py-2 text-right">{r.approved}</td>
                  <td className="px-3 py-2 text-right">{r.total}</td>
                  <td className="px-3 py-2 text-right">{r.points || "—"}</td>
                </tr>
              ))}
              {list.length === 0 && (
                <tr><td colSpan={7} className="px-3 py-8 text-center text-[var(--text-subtle)]">Заданий нет</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
