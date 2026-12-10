"use client";

/** Админка ленты: годовщины работы в NOVA в ближайшие 30 дней + предпросмотр поста.
 *  Пост создаётся автоматически в день годовщины (backend services/anniversaries.py). */

import { useEffect, useState } from "react";
import Link from "next/link";
import { Award, ChevronDown, ChevronUp } from "lucide-react";
import { api } from "@/lib/api";
import { AvatarView } from "@/components/AvatarEdit";

type Item = {
  key: string; full_name: string; first_name: string; date: string; in_days: number; years_text: string;
  hired_at: string; channel: string | null; city: string | null; staff: boolean; avatar_url: string | null;
  post_id: number | null; text: { ru: { title: string; body: string }; kk: { title: string; body: string } };
};
type Out = { items: Item[]; no_date: number };

function when(n: number, d: string) {
  const dm = new Date(d).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
  return n === 0 ? `Сегодня · ${dm}` : n === 1 ? `Завтра · ${dm}` : `${dm} · через ${n} дн.`;
}

export function UpcomingAnniversaries() {
  const [d, setD] = useState<Out | null>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [lang, setLang] = useState<"ru" | "kk">("ru");
  useEffect(() => { api<Out>("/api/lms/admin/anniversaries?days=30").then(setD).catch(() => setD(null)); }, []);
  if (!d) return null;

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-2 px-4 py-3 text-left">
        <Award size={18} className="text-amber-400" />
        <span className="font-medium text-[var(--text)] flex-1">
          Годовщины работы · ближайшие 30 дней: {d.items.length}
        </span>
        {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {open && (
        <div className="border-t border-[var(--border)] divide-y divide-[var(--border)]">
          {d.items.length === 0 && <div className="px-4 py-3 text-sm text-[var(--text-subtle)]">В ближайшие 30 дней годовщин нет</div>}
          {d.items.map((x) => (
            <div key={x.key} className="px-4 py-2.5">
              <div className="flex items-center gap-3">
                {x.avatar_url ? (
                  <AvatarView url={x.avatar_url} name={x.first_name} size={36} />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-[var(--surface-2)] flex items-center justify-center text-xs text-[var(--text-subtle)] shrink-0" title="Нет аватарки — пост будет без фото">
                    {x.first_name[0] ?? "?"}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-[var(--text)] truncate">
                    {x.full_name} <span className="text-[var(--text-subtle)]">· {x.years_text}</span>
                  </div>
                  <div className="text-xs text-[var(--text-subtle)]">
                    {[x.channel, x.city, `принят ${new Date(x.hired_at).toLocaleDateString("ru-RU")}`].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className={`text-xs ${x.in_days === 0 ? "text-amber-400 font-medium" : "text-[var(--text-muted)]"}`}>{when(x.in_days, x.date)}</div>
                  <div className="text-[11px] text-[var(--text-subtle)]">
                    {x.post_id ? <Link href={`/app/feed/${x.post_id}`} className="text-emerald-500">опубликовано →</Link> : "запланировано"}
                  </div>
                </div>
                <button onClick={() => setPreview(preview === x.key ? null : x.key)}
                        className="text-xs text-indigo-400 shrink-0">{preview === x.key ? "скрыть" : "пост"}</button>
              </div>
              {preview === x.key && (
                <div className="mt-2 ml-12 max-w-md rounded-xl border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
                  <div className="flex gap-1 p-2">
                    {(["ru", "kk"] as const).map((l) => (
                      <button key={l} onClick={() => setLang(l)}
                              className={`rounded px-2 py-0.5 text-[11px] ${lang === l ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
                        {l === "ru" ? "РУС" : "ҚАЗ"}
                      </button>
                    ))}
                  </div>
                  <div className="px-3 pb-2 font-semibold text-sm text-[var(--text)]">{x.text[lang].title}</div>
                  <div className="px-3 pb-3 text-sm text-[var(--text)] whitespace-pre-line">{x.text[lang].body}</div>
                  {x.avatar_url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={x.avatar_url} alt="" className="w-full max-h-72 object-cover" />
                  )}
                </div>
              )}
            </div>
          ))}
          {d.no_date > 0 && (
            <div className="px-4 py-2.5 text-xs text-amber-500">
              Без даты приёма: {d.no_date} активных промоутеров — их не поздравим.{" "}
              <Link href="/app/promoter-mgmt" className="underline">Заполнить в «Управлении промоутерами»</Link>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
