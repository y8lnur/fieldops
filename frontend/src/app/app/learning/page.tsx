"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GraduationCap, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { canManageContent, useAuth } from "@/lib/auth";

type Row = {
  id: number;
  title: string;
  category: string | null;
  status: "draft" | "published" | "archived";
  required: boolean;
  deadline_at: string | null;
  onboarding_days?: number | null;
  points: number;
  source: string;
  lessons: number;
  started: number;
  completed: number;
  updated_at: string;
};

const STATUS: Record<Row["status"], [string, string]> = {
  draft: ["Черновик", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
  published: ["Опубликован", "bg-emerald-500/15 text-emerald-500"],
  archived: ["Архив", "bg-neutral-500/15 text-neutral-400"],
};

export default function LearningAdminPage() {
  const router = useRouter();
  const { user } = useAuth();
  const editor = canManageContent(user);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<"" | Row["status"]>("");
  const [q, setQ] = useState("");

  useEffect(() => {
    api<Row[]>("/api/lms/admin/courses").then(setRows).catch((e) => setErr(e.message));
  }, []);

  async function create() {
    try {
      const c = await api<{ id: number }>("/api/lms/admin/courses", {
        method: "POST",
        body: { title: "Новый курс", status: "draft", lessons: [] },
      });
      router.push(`/app/learning/${c.id}`);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const list = (rows ?? []).filter(
    (r) => (!filter || r.status === filter) && (!q || r.title.toLowerCase().includes(q.toLowerCase())),
  );

  return (
    <div className="p-6 space-y-4 max-w-6xl">
      <div className="flex items-center gap-3">
        <GraduationCap className="text-indigo-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">Обучение</h1>
        {editor && <button onClick={create}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-2 text-sm">
          <Plus size={16} /> Новый курс
        </button>}
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по названию"
               className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm w-64" />
        {(["", "published", "draft", "archived"] as const).map((s) => (
          <button key={s} onClick={() => setFilter(s)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${filter === s ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
            {s ? STATUS[s][0] : "Все"}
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
                <th className="px-3 py-2">Курс</th>
                <th className="px-3 py-2">Статус</th>
                <th className="px-3 py-2 text-right">Уроков</th>
                <th className="px-3 py-2 text-right">Начали</th>
                <th className="px-3 py-2 text-right">Прошли</th>
                <th className="px-3 py-2">Дедлайн</th>
                <th className="px-3 py-2 text-right">Баллы</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className="border-t border-[var(--border)] hover:bg-[var(--surface-2)]">
                  <td className="px-3 py-2">
                    <Link href={`/app/learning/${r.id}`} className="text-[var(--text)] hover:text-indigo-400">
                      {r.title}
                    </Link>
                    <div className="text-[11px] text-[var(--text-subtle)]">
                      {[r.category, r.required && "обязательный", r.source === "ekvio" && "из EKVIO"].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] ${STATUS[r.status][1]}`}>{STATUS[r.status][0]}</span>
                  </td>
                  <td className="px-3 py-2 text-right">{r.lessons}</td>
                  <td className="px-3 py-2 text-right">{r.started}</td>
                  <td className="px-3 py-2 text-right">{r.completed}</td>
                  <td className="px-3 py-2">
                    {r.deadline_at ? new Date(r.deadline_at).toLocaleDateString("ru-RU") : "—"}
                    {!!r.onboarding_days && <div className="text-[11px] text-indigo-400">новичкам: {r.onboarding_days} дн.</div>}
                  </td>
                  <td className="px-3 py-2 text-right">{r.points || "—"}</td>
                </tr>
              ))}
              {list.length === 0 && (
                <tr><td colSpan={7} className="px-3 py-8 text-center text-[var(--text-subtle)]">Курсов нет</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
