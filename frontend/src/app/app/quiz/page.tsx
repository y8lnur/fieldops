"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Brain, Check, Languages, Pencil, Plus, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";

type Kk = { question?: string; options?: string[]; explanation?: string };
type QuizQ = {
  id: number; day: string; position: number; question: string; options: string[]; correct: number;
  explanation: string | null; points: number; kk: Kk;
  stats: { opened: number; answered: number; correct: number };
};
type Draft = Omit<QuizQ, "id" | "stats"> & { id?: number };
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]";

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("ru-RU", { weekday: "short", day: "numeric", month: "long" });

/** «Викторина дня» — ведут контент-менеджеры: вопросы на каждый день заранее. */
export default function QuizAdminPage() {
  const [d, setD] = useState<{ today: string; seconds: number; questions: QuizQ[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<Draft | null>(null);
  const load = useCallback(() => {
    api<{ today: string; seconds: number; questions: QuizQ[] }>("/api/lms/admin/quiz").then(setD).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  // Дни: прошлая неделя (если были вопросы) + сегодня и 14 дней вперёд — видно пустые дни
  const days = useMemo(() => {
    if (!d) return [];
    const by = new Map<string, QuizQ[]>();
    for (const q of d.questions) by.set(q.day, [...(by.get(q.day) ?? []), q]);
    const keys = new Set(by.keys());
    for (let i = 0; i <= 14; i++) keys.add(addDays(d.today, i));
    return [...keys].sort().map((k) => ({ day: k, qs: by.get(k) ?? [] }));
  }, [d]);

  const blank = (day: string, n: number): Draft => ({
    day, position: n + 1, question: "", options: ["", "", "", ""], correct: 0, explanation: "", points: 1, kk: {} });

  return (
    <div className="space-y-4 max-w-4xl">
      <div className="flex items-center gap-3">
        <Brain className="text-violet-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">Викторина дня</h1>
        {d && (
          <button onClick={() => setEdit(blank(d.today, days.find((x) => x.day === d.today)?.qs.length ?? 0))}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-1.5 text-sm">
            <Plus size={15} /> Вопрос
          </button>
        )}
      </div>
      <p className="text-sm text-[var(--text-muted)]">
        Промоутеры отвечают на вопросы своего дня: {d?.seconds ?? 30} секунд на вопрос, одна попытка, баллы — за верный ответ.
        Верный вариант и пояснение показываются только после ответа. Вопросы можно готовить заранее.
      </p>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {!d && !err && <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>}

      {days.map(({ day, qs }) => (
        <div key={day} className="space-y-2">
          <div className="flex items-center gap-2">
            <div className={`text-sm font-semibold ${day === d?.today ? "text-violet-400" : "text-[var(--text)]"}`}>
              {dayLabel(day)}{day === d?.today ? " · сегодня" : ""}
            </div>
            {qs.length === 0 && day >= (d?.today ?? "") && <span className="text-xs text-amber-500">нет вопросов</span>}
            <button onClick={() => setEdit(blank(day, qs.length))}
                    className="ml-auto inline-flex items-center gap-1 text-xs text-indigo-400"><Plus size={13} /> добавить</button>
          </div>
          {qs.map((q) => (
            <div key={q.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
              <div className="flex items-start gap-2">
                <div className="flex-1 text-sm font-medium text-[var(--text)]">{q.position}. {q.question}</div>
                <span className="text-xs text-amber-500 whitespace-nowrap">+{q.points}</span>
                <button onClick={() => setEdit({ ...q, explanation: q.explanation ?? "" })} className="text-[var(--text-muted)]" aria-label="Изменить">
                  <Pencil size={15} />
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {q.options.map((o, i) => (
                  <span key={i} className={`rounded-md px-2 py-0.5 text-xs ${i === q.correct
                    ? "bg-emerald-500/15 text-emerald-500" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
                    {i === q.correct && <Check size={11} className="inline mr-0.5" />}{o}
                  </span>
                ))}
              </div>
              <div className="text-[11px] text-[var(--text-subtle)]">
                {q.stats.opened
                  ? `открыли ${q.stats.opened} · верно ${q.stats.correct} (${Math.round((q.stats.correct / q.stats.opened) * 100)}%)`
                  : "ещё никто не отвечал"}
                {!q.kk.question && " · нет казахского"}
              </div>
            </div>
          ))}
        </div>
      ))}

      {edit && <Editor v0={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function Editor({ v0, onClose, onSaved }: { v0: Draft; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Draft>(v0);
  const [kk, setKk] = useState<Kk>(v0.kk ?? {});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sure, setSure] = useState(false);

  const setOpt = (i: number, t: string) => setV({ ...v, options: v.options.map((o, j) => (j === i ? t : o)) });
  const dropOpt = (i: number) => {
    setV({ ...v, options: v.options.filter((_, j) => j !== i), correct: v.correct > i ? v.correct - 1 : v.correct === i ? 0 : v.correct });
    setKk({ ...kk, options: kk.options?.filter((_, j) => j !== i) });
  };

  async function translate() {
    setBusy(true);
    setErr(null);
    try {
      setKk(await api<Kk>("/api/lms/admin/quiz/translate", { method: "POST",
        body: { question: v.question, options: v.options, explanation: v.explanation || null } }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!v.question.trim() || v.options.some((o) => !o.trim())) {
      setErr("Заполните вопрос и все варианты");
      return;
    }
    setBusy(true);
    setErr(null);
    const kkOpts = kk.options?.some((o) => o?.trim()) ? v.options.map((_, i) => kk.options?.[i]?.trim() ?? "") : undefined;
    const body = { day: v.day, position: v.position, question: v.question, options: v.options, correct: v.correct,
      explanation: v.explanation || null, points: v.points,
      kk: { question: kk.question?.trim() || null, options: kkOpts, explanation: kk.explanation?.trim() || null } };
    try {
      await api(v.id ? `/api/lms/admin/quiz/${v.id}` : "/api/lms/admin/quiz", { method: v.id ? "PUT" : "POST", body });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    try {
      await api(`/api/lms/admin/quiz/${v.id}`, { method: "DELETE" });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-3"
           onClick={(e) => e.stopPropagation()}>
        <div className="grid grid-cols-3 gap-3 text-xs text-[var(--text-muted)]">
          <label className="space-y-1 block"><span>День</span>
            <input type="date" className={input} value={v.day} onChange={(e) => setV({ ...v, day: e.target.value })} />
          </label>
          <label className="space-y-1 block"><span>Номер в дне</span>
            <input type="number" min={0} className={input} value={v.position} onChange={(e) => setV({ ...v, position: Number(e.target.value) || 0 })} />
          </label>
          <label className="space-y-1 block"><span>Баллы за верный</span>
            <input type="number" min={0} className={input} value={v.points} onChange={(e) => setV({ ...v, points: Number(e.target.value) || 0 })} />
          </label>
        </div>
        <label className="block space-y-1 text-xs text-[var(--text-muted)]"><span>Вопрос</span>
          <textarea rows={2} className={input} value={v.question} onChange={(e) => setV({ ...v, question: e.target.value })} />
        </label>
        <div className="space-y-1.5">
          <div className="text-xs text-[var(--text-muted)]">Варианты — отметьте верный</div>
          {v.options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <input type="radio" name="correct" checked={v.correct === i} onChange={() => setV({ ...v, correct: i })} />
              <input className={input} value={o} onChange={(e) => setOpt(i, e.target.value)} />
              {v.options.length > 2 && (
                <button onClick={() => dropOpt(i)} className="text-[var(--text-subtle)]" aria-label="Убрать"><X size={15} /></button>
              )}
            </div>
          ))}
          {v.options.length < 6 && (
            <button onClick={() => setV({ ...v, options: [...v.options, ""] })} className="text-xs text-indigo-400">+ вариант</button>
          )}
        </div>
        <label className="block space-y-1 text-xs text-[var(--text-muted)]"><span>Пояснение после ответа (почему так — аргумент для покупателя)</span>
          <textarea rows={2} className={input} value={v.explanation ?? ""} onChange={(e) => setV({ ...v, explanation: e.target.value })} />
        </label>

        <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
          <div className="flex items-center gap-2">
            <div className="text-sm font-medium text-[var(--text)] flex-1">Қазақша</div>
            <button onClick={() => void translate()} disabled={busy || !v.question.trim()}
                    className="inline-flex items-center gap-1 text-xs text-indigo-400 disabled:opacity-50">
              <Languages size={13} /> Перевести автоматически
            </button>
          </div>
          <div className="text-[11px] text-[var(--text-subtle)]">Пусто — покажется русский текст. Варианты-цифры и названия моделей переводить не нужно.</div>
          <textarea rows={2} className={input} placeholder="Сұрақ" value={kk.question ?? ""}
                    onChange={(e) => setKk({ ...kk, question: e.target.value })} />
          {v.options.map((o, i) => (
            <input key={i} className={input} placeholder={o || `Вариант ${i + 1}`} value={kk.options?.[i] ?? ""}
                   onChange={(e) => setKk({ ...kk, options: v.options.map((_, j) => (j === i ? e.target.value : kk.options?.[j] ?? "")) })} />
          ))}
          <textarea rows={2} className={input} placeholder="Түсініктеме" value={kk.explanation ?? ""}
                    onChange={(e) => setKk({ ...kk, explanation: e.target.value })} />
        </div>

        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <button onClick={() => void save()} disabled={busy}
                  className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">{busy ? "Сохраняем…" : "Сохранить"}</button>
          <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)]">Закрыть</button>
          <span className="flex-1" />
          {v.id && (sure ? (
            <button onClick={() => void remove()} className="rounded-lg bg-red-500 text-white px-3 py-2 text-sm">Точно удалить</button>
          ) : (
            <button onClick={() => setSure(true)} className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm text-red-400">
              <Trash2 size={14} /> Удалить
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
