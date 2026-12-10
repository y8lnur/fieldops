"use client";

import { useEffect, useState } from "react";
import { Award, Star, TrendingUp, Trophy } from "lucide-react";
import { api } from "@/lib/api";
import { Leaderboard } from "@/components/lms/Leaderboard";

type Rank = { place: number; of: number } | null;
type Points = {
  is_staff?: boolean;
  balance: number;
  earned_total: number;
  earned_month: number;
  rank_total: Rank;
  rank_month: Rank;
  rank_month_region: Rank;
  region: string | null;
  history: { id: number; amount: number; label: string; title: string | null; comment: string | null; at: string }[];
};

const MONTH = new Date().toLocaleDateString("ru-RU", { month: "long" });

export default function PromoterPointsPage() {
  const [d, setD] = useState<Points | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<Points>("/api/lms/me/points").then(setD).catch((e) => setErr(e.message));
  }, []);
  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!d) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4">
      <div className="rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 p-5 text-white">
        <div className="text-sm opacity-90 flex items-center gap-1.5"><Star size={16} /> Мои баллы</div>
        <div className="text-5xl font-bold tabular-nums mt-1">{d.balance}</div>
        <div className="text-sm opacity-90 mt-2">
          за {MONTH}: +{d.earned_month} · всего заработано: {d.earned_total}
        </div>
      </div>

      {/* Рейтинг — среди промоутеров; сотрудникам не показываем */}
      {!d.is_staff && (
        <div className="grid grid-cols-2 gap-3">
          <RankCard icon={Trophy} title={`Место за ${MONTH}`} r={d.rank_month} />
          <RankCard icon={TrendingUp} title={d.region ? `В регионе ${d.region}` : "В регионе"} r={d.rank_month_region} />
        </div>
      )}

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--text-muted)] space-y-1">
        <div className="font-medium text-[var(--text)]">Как получить баллы</div>
        <div>· пройти курс в «{d.is_staff ? "Моё обучение → Курсы" : "Обучении"}»</div>
        <div>· сдать задание{d.is_staff ? " в «Мои задания»" : ", которое примет тренер"}</div>
        {!d.is_staff && <div>· отвечать на «Викторину дня» — +1 за верный ответ</div>}
        <div>· потратить — в «Подарки»</div>
      </div>

      <Leaderboard />

      <div className="space-y-2">
        <div className="text-sm font-semibold text-[var(--text)]">История</div>
        {d.history.length === 0 && (
          <div className="text-center py-10 text-sm text-[var(--text-subtle)]">
            <Award className="mx-auto mb-2 opacity-50" size={32} /> Пока начислений нет
          </div>
        )}
        {d.history.map((h) => (
          <div key={h.id} className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex-1 min-w-0">
              <div className="text-sm text-[var(--text)] truncate">{h.title ?? h.label}</div>
              <div className="text-[11px] text-[var(--text-subtle)] truncate">
                {h.title ? `${h.label} · ` : ""}{new Date(h.at).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}
                {h.comment && !h.title ? ` · ${h.comment}` : ""}
              </div>
            </div>
            <div className={`text-base font-semibold tabular-nums ${h.amount > 0 ? "text-emerald-500" : "text-red-400"}`}>
              {h.amount > 0 ? "+" : ""}{h.amount}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function RankCard({ icon: Icon, title, r }: { icon: typeof Trophy; title: string; r: Rank }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="text-[11px] text-[var(--text-subtle)] flex items-center gap-1"><Icon size={13} /> {title}</div>
      {r ? (
        <div className="mt-1">
          <span className="text-2xl font-bold text-[var(--text)] tabular-nums">{r.place}</span>
          <span className="text-sm text-[var(--text-subtle)]"> из {r.of}</span>
        </div>
      ) : (
        <div className="mt-1 text-sm text-[var(--text-subtle)]">заработайте первые баллы</div>
      )}
    </div>
  );
}
