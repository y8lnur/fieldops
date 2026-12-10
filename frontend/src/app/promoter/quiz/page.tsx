"use client";

import { useCallback, useEffect, useState } from "react";
import { Brain, Check, Clock, Lock, X } from "lucide-react";
import { api } from "@/lib/api";
import { getLang } from "@/lib/lang";

type Q = {
  id: number; position: number; points: number; state: "new" | "open" | "done";
  question?: string; options?: string[]; seconds_left?: number;
  explanation?: string | null; choice?: number | null; correct?: number;
  is_correct?: boolean; timeout?: boolean; earned?: number;
};
type Today = {
  day: string; seconds: number; questions: Q[]; max_points: number; earned_today: number;
  month: { answered: number; correct: number; points: number };
};

/** «Викторина дня»: вопросы по одному, таймер, одна попытка, баллы за верный ответ. */
export default function QuizPage() {
  const [d, setD] = useState<Today | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api<Today>(`/api/lms/quiz/today?lang=${getLang()}`).then(setD).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  const put = (q: Q) => setD((p) => p && { ...p, questions: p.questions.map((x) => (x.id === q.id ? q : x)),
    earned_today: p.earned_today + (q.earned ?? 0) - (p.questions.find((x) => x.id === q.id)?.earned ?? 0) });

  async function call(path: string, body?: unknown) {
    if (busy) return;
    setBusy(true);
    try {
      put(await api<Q>(`${path}?lang=${getLang()}`, { method: "POST", body }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!d) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  // Открыть можно только следующий по порядку вопрос
  const next = d.questions.find((q) => q.state !== "done");
  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4">
      <div className="rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-700 p-5 text-white">
        <div className="text-sm opacity-90 flex items-center gap-1.5"><Brain size={16} /> Викторина дня</div>
        {d.questions.length > 0 ? (
          <>
            <div className="text-4xl font-bold tabular-nums mt-1">+{d.earned_today} <span className="text-lg font-medium opacity-80">/ {d.max_points}</span></div>
            <div className="text-sm opacity-90 mt-2">{`На ответ ${d.seconds} секунд, попытка одна`}</div>
          </>
        ) : (
          <div className="text-sm opacity-90 mt-2">Сегодня вопросов нет — загляните завтра</div>
        )}
      </div>

      {d.questions.map((q, i) =>
        q.state === "done" ? <Done key={q.id} q={q} n={i + 1} />
          : q.state === "open" ? <Open key={q.id} q={q} n={i + 1} busy={busy}
                                       onAnswer={(c) => call(`/api/lms/quiz/${q.id}/answer`, { choice: c })} />
            : (
              <div key={q.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 flex items-center gap-3">
                <div className="flex-1">
                  <div className="text-sm font-semibold text-[var(--text)]">{`Вопрос ${i + 1}`}</div>
                  <div className="text-xs text-[var(--text-muted)]">{`+${q.points} ${q.points % 10 === 1 && q.points % 100 !== 11 ? "балл" : [2, 3, 4].includes(q.points % 10) && ![12, 13, 14].includes(q.points % 100) ? "балла" : "баллов"} за верный ответ`}</div>
                </div>
                {next?.id === q.id ? (
                  <button disabled={busy} onClick={() => call(`/api/lms/quiz/${q.id}/open`)}
                          className="rounded-lg bg-indigo-600 text-white text-sm font-medium px-4 py-2 disabled:opacity-50">
                    Начать
                  </button>
                ) : <Lock size={18} className="text-[var(--text-subtle)]" />}
              </div>
            ))}

      {next?.state === "new" && (
        <div className="text-xs text-[var(--text-subtle)] text-center">После «Начать» сразу пойдёт таймер — выйти и вернуться не получится</div>
      )}

      {d.month.answered > 0 && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--text-muted)]">
          {`За месяц: верно ${d.month.correct} из ${d.month.answered} · +${d.month.points} баллов`}
        </div>
      )}
    </div>
  );
}

function Open({ q, n, busy, onAnswer }: { q: Q; n: number; busy: boolean; onAnswer: (c: number) => void }) {
  const [left, setLeft] = useState(q.seconds_left ?? 0);
  const [total] = useState(Math.max(q.seconds_left ?? 1, 1));
  useEffect(() => {
    const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, []);
  // время вышло — отправляем «без ответа» (сервер засчитает как неверный)
  useEffect(() => { if (left === 0) onAnswer(9); }, [left]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="rounded-xl border border-indigo-500/50 bg-[var(--surface)] p-4 space-y-3">
      <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
        <span className="font-semibold text-[var(--text)]">{`Вопрос ${n}`}</span>
        <span className={`ml-auto flex items-center gap-1 tabular-nums font-semibold ${left <= 10 ? "text-red-400" : ""}`}>
          <Clock size={14} /> {left}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-[var(--surface-2)] overflow-hidden">
        <div className={`h-full transition-all duration-1000 ease-linear ${left <= 10 ? "bg-red-500" : "bg-indigo-500"}`}
             style={{ width: `${(left / total) * 100}%` }} />
      </div>
      <div data-no-translate className="space-y-3">
        <div className="text-base font-medium text-[var(--text)]">{q.question}</div>
        <div className="space-y-2">
          {q.options?.map((o, i) => (
            <button key={i} disabled={busy || left === 0} onClick={() => onAnswer(i)}
                    className="w-full text-left rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-3 text-sm text-[var(--text)] active:bg-indigo-500/20 disabled:opacity-60">
              {o}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Done({ q, n }: { q: Q; n: number }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-semibold text-[var(--text)]">{`Вопрос ${n}`}</span>
        <span className={`ml-auto font-semibold ${q.is_correct ? "text-emerald-500" : "text-red-400"}`}>
          {q.is_correct ? `Верно · +${q.earned}` : q.timeout ? "Время вышло" : "Неверно"}
        </span>
      </div>
      <div data-no-translate className="space-y-3">
        <div className="text-sm font-medium text-[var(--text)]">{q.question}</div>
        <div className="space-y-1.5">
          {q.options?.map((o, i) => {
            const ok = i === q.correct, mine = i === q.choice;
            return (
              <div key={i} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                ok ? "border-emerald-500/60 bg-emerald-500/10 text-[var(--text)]"
                  : mine ? "border-red-500/60 bg-red-500/10 text-[var(--text)]"
                    : "border-[var(--border)] text-[var(--text-muted)]"}`}>
                <span className="flex-1">{o}</span>
                {ok && <Check size={16} className="text-emerald-500" />}
                {mine && !ok && <X size={16} className="text-red-400" />}
              </div>
            );
          })}
        </div>
        {q.explanation && (
          <div className="rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-muted)]">{q.explanation}</div>
        )}
      </div>
    </div>
  );
}
