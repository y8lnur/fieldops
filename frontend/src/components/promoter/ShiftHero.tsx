"use client";

/** Приветствие + статус смены + кнопка чекина — верх главной промоутера. */

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock, MapPin } from "lucide-react";
import { api } from "@/lib/api";

// ── Hero: приветствие + статус смены (живёт от чекин-контекста) ──────────

type CheckinCtx = {
  open_session: { id: number; checkin_at: string | null } | null;
  today: { id: number; checkin_at: string | null; checkout_at: string | null; duration_hours: number | null }[];
};

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return "Доброй ночи";
  if (h < 12) return "Доброе утро";
  if (h < 18) return "Добрый день";
  return "Добрый вечер";
}

function firstName(full: string): string {
  // full_name у нас «Фамилия Имя [Отчество]» — берём второе слово, если есть.
  const parts = full.trim().split(/\s+/);
  return parts[1] ?? parts[0] ?? "";
}

const fmtClock = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : "—";

export function ShiftHero({ fullName }: { fullName: string }) {
  const [ctx, setCtx] = useState<CheckinCtx | null>(null);
  useEffect(() => {
    api<CheckinCtx>("/api/promoter/checkin/context")
      .then(setCtx)
      .catch(() => setCtx(null));
  }, []);

  const open = ctx?.open_session ?? null;
  const doneToday = (ctx?.today ?? []).filter((s) => s.checkout_at).length;

  return (
    <section className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-indigo-700 via-indigo-500 to-cyan-400 p-5 text-white shadow-lg">
      {/* декоративные круги */}
      <div className="pointer-events-none absolute -top-10 -right-10 w-44 h-44 rounded-full bg-white/10" />
      <div className="pointer-events-none absolute -bottom-16 -right-2 w-32 h-32 rounded-full bg-white/10" />

      <div className="text-sm text-white/75">{greeting()},</div>
      <div className="text-2xl font-bold tracking-tight leading-tight">
        {firstName(fullName)}!
      </div>

      <div className="mt-3 flex items-center gap-2 text-sm">
        {open ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
            </span>
            На смене с {fmtClock(open.checkin_at)}
          </span>
        ) : ctx ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1">
            <Clock size={13} />
            {doneToday > 0 ? "Смена сегодня завершена" : "Вы ещё не на смене"}
          </span>
        ) : null}
      </div>

      <Link
        href="/promoter/checkin"
        className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-white text-indigo-700 font-semibold py-3 text-sm shadow hover:bg-white/90 transition"
      >
        <MapPin size={16} />
        {open ? "Завершить смену" : "Отметиться на смене"}
      </Link>
    </section>
  );
}
