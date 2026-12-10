"use client";
import { BannerCarousel } from "@/components/lms/BannerCarousel";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Brain, CalendarCheck, CalendarX, ChevronRight, ClipboardList, Smartphone, Target, X } from "lucide-react";
import { api } from "@/lib/api";
import { getLang } from "@/lib/lang";
import { useAuth } from "@/lib/auth";
import { pctTone } from "@/components/KpiProgress";
import { FeedList } from "@/components/lms/FeedList";
import { ShiftHero } from "@/components/promoter/ShiftHero";
import { ContestCards } from "@/components/promoter/ContestCard";

type KpiShort = { has_target: boolean; month_label?: string | null; series_scheme?: boolean; shop?: { kpi_pct: number | null } };

/** Плашка «Выполнение плана» → полная страница /promoter/me. */
function PlanCard() {
  const [k, setK] = useState<KpiShort | null>(null);
  useEffect(() => { api<KpiShort>("/api/promoter/me/kpi").then(setK).catch(() => setK(null)); }, []);
  const pct = k?.has_target ? k.shop?.kpi_pct ?? null : null;
  return (
    <Link href="/promoter/me"
          className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="w-10 h-10 rounded-lg bg-indigo-500/15 text-indigo-400 flex items-center justify-center shrink-0">
        <Target size={18} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-[var(--text)]">Моё выполнение</div>
        <div className="text-xs text-[var(--text-muted)] truncate">
          {k?.has_target ? `План магазина${k.month_label ? ` · ${k.month_label}` : ""}` : "Продажи и план магазина"}
        </div>
      </div>
      {pct != null && (
        <div className={`text-xl font-bold tabular-nums ${pctTone(pct, !!k?.series_scheme)}`}>{Math.round(pct)}%</div>
      )}
      <ChevronRight size={18} className="text-[var(--text-subtle)] shrink-0" />
    </Link>
  );
}

/** Плашка «Викторина дня» → /promoter/quiz; прячется, если на сегодня вопросов нет. */
function QuizCard() {
  const [q, setQ] = useState<{ total: number; done: number; earned: number; max: number } | null>(null);
  useEffect(() => {
    api<{ questions: { state: string }[]; earned_today: number; max_points: number }>(`/api/lms/quiz/today?lang=${getLang()}`)
      .then((d) => setQ({ total: d.questions.length, done: d.questions.filter((x) => x.state === "done").length,
                          earned: d.earned_today, max: d.max_points }))
      .catch(() => setQ(null));
  }, []);
  if (!q || q.total === 0) return null;
  const finished = q.done === q.total;
  return (
    <Link href="/promoter/quiz"
          className={`flex items-center gap-3 rounded-xl border p-4 ${finished ? "border-[var(--border)] bg-[var(--surface)]" : "border-violet-500/50 bg-violet-500/10"}`}>
      <div className="w-10 h-10 rounded-lg bg-violet-500/15 text-violet-400 flex items-center justify-center shrink-0">
        <Brain size={18} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-[var(--text)]">Викторина дня</div>
        <div className="text-xs text-[var(--text-muted)] truncate">
          {finished ? "На сегодня всё — новые вопросы завтра" : `Ответьте на ${q.total} вопроса — до +${q.max} баллов`}
        </div>
      </div>
      {q.done > 0 && <div className="text-lg font-bold tabular-nums text-emerald-500">+{q.earned}</div>}
      <ChevronRight size={18} className="text-[var(--text-subtle)] shrink-0" />
    </Link>
  );
}

/** Плашки новых заданий: разовые, ещё не сданные, с баллами — сверху главной, пока не сдано.
 *  Название уже на языке промоутера (?lang). Больше двух не показываем — остальные в «Заданиях». */
function NewTasksCard() {
  type T = { id: number; title: string; points: number; status: string; recurrence: string; can_submit: boolean; deadline_at: string | null; hide_home?: boolean };
  const [rows, setRows] = useState<T[]>([]);
  useEffect(() => {
    api<T[]>(`/api/lms/tasks?lang=${getLang()}`)
      .then((d) => setRows(d.filter((t) => t.status === "new" && t.recurrence === "once" && t.can_submit && t.points > 0 && !t.hide_home
                                   && (!t.deadline_at || new Date(t.deadline_at) > new Date()))
                          .sort((a, b) => b.points - a.points).slice(0, 2)))
      .catch(() => setRows([]));
  }, []);
  return (
    <>
      {rows.map((t) => (
        <Link key={t.id} href={`/promoter/tasks/${t.id}`}
              className="flex items-center gap-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-4">
          <div className="w-10 h-10 rounded-lg bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
            <ClipboardList size={18} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-xs font-medium text-amber-500">Новое задание</div>
            <div data-no-translate className="text-sm font-semibold text-[var(--text)] truncate">{t.title}</div>
          </div>
          <div className="text-lg font-bold tabular-nums text-amber-500">+{t.points}</div>
          <ChevronRight size={18} className="text-[var(--text-subtle)] shrink-0" />
        </Link>
      ))}
    </>
  );
}

/** Решения по своим заявкам за неделю (16.11.2026): письма промоутерам не доходят,
 *  поэтому показываем здесь. Закрытая плашка больше не появляется (localStorage). */
function RequestUpdatesCard() {
  type U = { id: number; kind_label: string; status: string; brief: string | null; comment: string | null; decided_at: string };
  const KEY = "crm_updates_seen";
  const [rows, setRows] = useState<U[]>([]);
  const seen = (): string[] => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } };
  useEffect(() => {
    api<U[]>("/api/crm/my/updates")
      .then((d) => { const s = seen(); setRows(d.filter((u) => !s.includes(`${u.id}:${u.status}`))); })
      .catch(() => setRows([]));
  }, []);
  function hide(u: U) {
    try { localStorage.setItem(KEY, JSON.stringify([...seen(), `${u.id}:${u.status}`].slice(-50))); } catch { /* приватный режим */ }
    setRows((x) => x.filter((y) => y.id !== u.id));
  }
  return (
    <>
      {rows.map((u) => {
        const ok = u.status === "approved";
        return (
          <div key={u.id} className={`flex items-start gap-3 rounded-xl border p-4 ${ok ? "border-emerald-500/50 bg-emerald-500/10" : "border-red-500/50 bg-red-500/10"}`}>
            <Link href="/promoter/requests" className="flex flex-1 min-w-0 items-start gap-3">
              <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${ok ? "bg-emerald-500/15 text-emerald-500" : "bg-red-500/15 text-red-400"}`}>
                {ok ? <CalendarCheck size={18} /> : <CalendarX size={18} />}
              </div>
              <div className="flex-1 min-w-0">
                <div className={`text-xs font-medium ${ok ? "text-emerald-500" : "text-red-400"}`}>
                  {ok ? "Заявка одобрена" : u.status === "draft" ? "Заявку вернули" : "Заявка отклонена"}
                </div>
                <div className="text-sm font-semibold text-[var(--text)]">
                  {u.kind_label}{u.brief ? ` · ${u.brief}` : ""}
                </div>
                {!ok && u.comment && <div className="text-xs text-[var(--text-muted)] mt-0.5">{`Причина: ${u.comment}`}</div>}
              </div>
            </Link>
            <button onClick={() => hide(u)} aria-label="Скрыть" className="p-1 text-[var(--text-subtle)] shrink-0"><X size={16} /></button>
          </div>
        );
      })}
    </>
  );
}

/** Плашка → шпаргалка /promoter/compare (наша модель против конкурентов). */
function CompareCard() {
  return (
    <Link href="/promoter/compare"
          className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="w-10 h-10 rounded-lg bg-indigo-500/15 text-indigo-400 flex items-center justify-center shrink-0">
        <Smartphone size={18} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-[var(--text)]">Сравнение смартфонов</div>
        <div className="text-xs text-[var(--text-muted)] truncate">Наши модели против конкурентов</div>
      </div>
      <ChevronRight size={18} className="text-[var(--text-subtle)] shrink-0" />
    </Link>
  );
}

/** Главная промоутера: смена, выполнение, викторина дня, сравнение смартфонов, ниже — общая лента новостей. */
export default function FeedPage() {
  const { user } = useAuth();
  return (
    <div className="space-y-4">
      <BannerCarousel />
      {user?.full_name && <ShiftHero fullName={user.full_name} />}
      <ContestCards />
      <RequestUpdatesCard />
      <NewTasksCard />
      <PlanCard />
      <QuizCard />
      <CompareCard />
      <FeedList />
    </div>
  );
}
