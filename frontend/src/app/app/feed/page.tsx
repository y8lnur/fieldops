"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Newspaper, Pin, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { UpcomingBirthdays } from "@/components/lms/UpcomingBirthdays";
import { UpcomingAnniversaries } from "@/components/lms/UpcomingAnniversaries";

type Row = {
  id: number;
  title: string | null;
  excerpt: string;
  status: "draft" | "published" | "archived";
  pinned: boolean;
  require_ack: boolean;
  publish_at: string | null;
  created_at: string;
  files: number;
  read: number;
  acked: number;
  likes: number;
  comments: number;
};

const STATUS: Record<Row["status"], [string, string]> = {
  draft: ["Черновик", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
  published: ["Опубликован", "bg-emerald-500/15 text-emerald-500"],
  archived: ["Архив", "bg-neutral-500/15 text-neutral-400"],
};

export default function FeedAdminPage() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<Row[]>("/api/lms/admin/posts").then(setRows).catch((e) => setErr(e.message));
  }, []);

  async function create() {
    try {
      const p = await api<{ id: number }>("/api/lms/admin/posts", { method: "POST", body: { status: "draft" } });
      router.push(`/app/feed/${p.id}`);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="p-6 space-y-4 max-w-5xl">
      <div className="flex items-center gap-3">
        <Newspaper className="text-indigo-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">Лента</h1>
        <button onClick={create} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-2 text-sm">
          <Plus size={16} /> Новый пост
        </button>
      </div>
      {err && <div className="text-sm text-red-400">{err}</div>}
      <UpcomingBirthdays />
      <UpcomingAnniversaries />
      {!rows ? (
        <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>
      ) : (
        <div className="rounded-xl border border-[var(--border)] overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface-2)] text-[var(--text-muted)] text-left">
              <tr>
                <th className="px-3 py-2">Пост</th>
                <th className="px-3 py-2">Статус</th>
                <th className="px-3 py-2">Публикация</th>
                <th className="px-3 py-2 text-right">Прочитали</th>
                <th className="px-3 py-2 text-right">Ознакомились</th>
                <th className="px-3 py-2 text-right">♥</th>
                <th className="px-3 py-2 text-right">💬</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const scheduled = r.status === "published" && r.publish_at && new Date(r.publish_at) > new Date();
                return (
                  <tr key={r.id} className="border-t border-[var(--border)] hover:bg-[var(--surface-2)]">
                    <td className="px-3 py-2 max-w-md">
                      <Link href={`/app/feed/${r.id}`} className="text-[var(--text)] hover:text-indigo-400 flex items-center gap-1.5">
                        {r.pinned && <Pin size={12} className="text-indigo-400 shrink-0" />}
                        <span className="truncate">{r.title || r.excerpt || "Без текста"}</span>
                      </Link>
                      <div className="text-[11px] text-[var(--text-subtle)]">
                        {[r.files ? `вложений: ${r.files}` : null, r.require_ack && "нужно «ознакомлен»"].filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] ${scheduled ? "bg-amber-500/15 text-amber-500" : STATUS[r.status][1]}`}>
                        {scheduled ? "Запланирован" : STATUS[r.status][0]}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[var(--text-muted)]">
                      {new Date(r.publish_at ?? r.created_at).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </td>
                    <td className="px-3 py-2 text-right">{r.read}</td>
                    <td className="px-3 py-2 text-right">{r.require_ack ? r.acked : "—"}</td>
                    <td className="px-3 py-2 text-right">{r.likes}</td>
                    <td className="px-3 py-2 text-right">{r.comments}</td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-[var(--text-subtle)]">Постов нет</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
