"use client";

import { useLearnBase } from "@/lib/learn";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { CheckCircle2, ChevronLeft, ExternalLink, Timer, XCircle } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { getLang } from "@/lib/lang";
import { Block, BlocksView } from "@/components/lms/Blocks";
import { Protected } from "@/components/lms/Protected";



type Item = {
  id: number;
  type: "single" | "multi" | "text" | "number" | "info";
  label: string;
  required: boolean;
  config: { options?: { id: string; text: string }[] };
};
type Lesson = {
  id: number;
  course_id: number;
  course_title: string;
  title: string;
  kind: "video" | "pdf" | "text" | "link" | "test" | "blocks";
  body: string | null;
  blocks: Block[] | null;
  url: string | null;
  file: { url: string; name: string } | null;
  next_lesson_id: number | null;
  watermark?: string;
  form?: { title: string; description: string | null; items: Item[]; settings: { pass_percent?: number; time_limit_min?: number } };
  test_started_at?: string | null;
  attempts?: { no: number; score: number; max_score: number; passed: boolean }[];
  attempts_left?: number | null;
};
type Result = {
  score: number;
  max_score: number;
  passed: boolean | null;
  attempts_left: number | null;
  course_completed?: boolean;
  points_awarded?: number;
  next_lesson_id?: number | null;
  per_item?: Record<string, boolean>;
  late?: boolean;
};

export default function LessonPage() {
  const base = useLearnBase();
  const { lessonId } = useParams<{ lessonId: string }>();
  const router = useRouter();
  const [l, setL] = useState<Lesson | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [missing, setMissing] = useState<number[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [quizzesOk, setQuizzesOk] = useState(false);
  const [done, setDone] = useState<{ course_completed: boolean; points_awarded: number; points_max?: number } | null>(null);

  // Таймер теста: время идёт с «Начать тест» (сервер помнит старт), в 0 — отправка сама.
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const sentRef = useRef(false);
  const limitMin = l?.kind === "test" ? l.form?.settings.time_limit_min ?? 0 : 0;
  const leftS = limitMin && startedAt
    ? Math.max(0, Math.round((Date.parse(startedAt) + limitMin * 60000 - now) / 1000)) : null;
  useEffect(() => {
    if (!limitMin || !startedAt || result) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [limitMin, startedAt, result]);
  useEffect(() => {
    if (leftS === 0 && !result && !sentRef.current) {
      sentRef.current = true;
      void submit(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftS, result]);

  async function startTest() {
    if (!l) return;
    setBusy(true);
    try {
      const r = await api<{ test_started_at: string }>(`/api/lms/lessons/${l.id}/start`, { method: "POST" });
      sentRef.current = false;
      setNow(Date.now());
      setStartedAt(r.test_started_at);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(() => {
    setResult(null);
    setAnswers({});
    setStartedAt(null);
    api<Lesson>(`/api/lms/lessons/${lessonId}?lang=${getLang()}`)
      .then((x) => { setL(x); setStartedAt(x.test_started_at ?? null); setNow(Date.now()); })
      .catch((e) => setErr(e.message));
  }, [lessonId]);
  useEffect(load, [load]);

  const goNext = (nextId: number | null | undefined, courseId: number) =>
    router.push(nextId ? `${base}/lesson/${nextId}` : `${base}/${courseId}`);

  async function complete() {
    if (!l) return;
    setBusy(true);
    try {
      const r = await api<{ course_completed: boolean; points_awarded: number; points_max: number; next_lesson_id: number | null }>(
        `/api/lms/lessons/${l.id}/complete`, { method: "POST" },
      );
      if (r.course_completed || isLast) setDone(r);
      else goNext(r.next_lesson_id, l.course_id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(timeout = false) {
    if (!l) return;
    setBusy(true);
    setMissing([]);
    try {
      const r = await api<Result>(`/api/lms/lessons/${l.id}/submit`, {
        method: "POST", body: { answers: answersRef.current, timeout },
      });
      setResult(r);
    } catch (e) {
      const d = e instanceof ApiError ? (e.body as { detail?: { missing?: number[] } }) : null;
      if (d?.detail?.missing) setMissing(d.detail.missing);
      else setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!l) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  if (done)
    return (
      <div className="max-w-2xl mx-auto w-full px-4 py-16 text-center space-y-3">
        <CheckCircle2 size={56} className={`mx-auto ${done.course_completed ? "text-emerald-500" : "text-amber-500"}`} />
        <div className="text-lg font-semibold text-[var(--text)]">
          {done.course_completed ? "Курс пройден!" : "Остались непройденные уроки"}
        </div>
        {done.course_completed && !!done.points_max && (
          <div className="text-amber-500">
            {`+${done.points_awarded} баллов из ${done.points_max}`}
            {done.points_awarded < done.points_max && (
              <div className="text-xs text-[var(--text-muted)]">Баллы начисляются за верные ответы на вопросы в уроках</div>
            )}
          </div>
        )}
        <Link href={done.course_completed ? base : `${base}/${l.course_id}`}
              className="inline-block mt-4 rounded-xl bg-indigo-500 text-white px-6 py-3">
          {done.course_completed ? "К курсам" : "К урокам курса"}
        </Link>
      </div>
    );

  const passedBefore = l.attempts?.some((a) => a.passed);
  const isLast = l.next_lesson_id == null;

  return (
    <Protected watermark={l.watermark}>
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4 pb-24">
      <Link href={`${base}/${l.course_id}`} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)]">
        <ChevronLeft size={16} /> {l.course_title}
      </Link>
      <h1 className="text-lg font-semibold text-[var(--text)]">{l.title}</h1>

      {l.kind === "video" && l.file && (
        <video src={l.file.url} controls playsInline preload="metadata" className="w-full rounded-xl bg-black"
               controlsList="nodownload" disablePictureInPicture onContextMenu={(e) => e.preventDefault()} />
      )}
      {l.kind === "pdf" && l.file && (
        <div className="space-y-2">
          <iframe src={l.file.url} className="hidden md:block w-full h-[70vh] rounded-xl border border-[var(--border)] bg-white" />
          <a href={l.file.url} className="flex items-center justify-center gap-2 rounded-xl bg-indigo-500 text-white py-3 text-sm font-medium">
            <ExternalLink size={16} /> Открыть PDF
          </a>
        </div>
      )}
      {l.kind === "link" && l.url && (
        <a href={l.url} target="_blank" rel="noreferrer"
           className="flex items-center gap-2 rounded-xl border border-[var(--border)] p-4 text-indigo-400">
          <ExternalLink size={16} /> Открыть материал
        </a>
      )}
      {l.kind === "blocks" && l.blocks && (
        <BlocksView key={l.id} blocks={l.blocks} quizUrl={(id) => `/api/lms/lessons/${l.id}/quiz/${id}?lang=${getLang()}`} onAllAnswered={setQuizzesOk} />
      )}
      {l.kind !== "blocks" && l.body && <div className="text-sm leading-relaxed text-[var(--text)] whitespace-pre-line">{l.body}</div>}

      {l.kind !== "test" && (
        <button onClick={complete}
                disabled={busy || (l.kind === "blocks" && !quizzesOk && (l.blocks ?? []).some((b) => b.type === "quiz"))}
                style={{ bottom: "calc(1rem + env(safe-area-inset-bottom))" }}
                className="fixed left-4 right-4 max-w-2xl mx-auto rounded-xl bg-indigo-500 text-white py-3 font-medium disabled:opacity-50">
          {busy ? "…" : l.kind === "blocks" && !quizzesOk && (l.blocks ?? []).some((b) => b.type === "quiz")
            ? "Ответьте на вопросы в уроке" : isLast ? "Завершить курс" : "Изучил(а), дальше"}
        </button>
      )}

      {l.kind === "test" && l.form && !result && (
        passedBefore ? (
          <div className="rounded-xl bg-emerald-500/10 text-emerald-500 p-4 text-sm">Тест уже сдан.</div>
        ) : l.attempts_left === 0 ? (
          <div className="rounded-xl bg-red-500/10 text-red-400 p-4 text-sm">Попытки закончились — обратитесь к тренеру.</div>
        ) : limitMin > 0 && !startedAt ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3 text-center">
            <Timer size={36} className="mx-auto text-indigo-400" />
            <div className="text-sm text-[var(--text)]">
              На тест — <b>{limitMin} мин</b>. Вопросов: {l.form.items.filter((x) => x.type !== "info").length}.
            </div>
            <div className="text-xs text-[var(--text-muted)]">
              Время пойдёт после нажатия «Начать». Когда оно выйдет, ответы отправятся сами.
              {l.attempts_left != null ? ` Осталось попыток: ${l.attempts_left}.` : ""}
            </div>
            <button onClick={startTest} disabled={busy}
                    className="w-full rounded-xl bg-indigo-500 text-white py-3 font-medium disabled:opacity-50">
              {busy ? "…" : "Начать тест"}
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {leftS != null && (
              <div className={`sticky top-2 z-30 flex items-center justify-center gap-2 rounded-xl py-2 text-sm font-semibold ${
                leftS <= 60 ? "bg-red-500 text-white" : "bg-[var(--surface-2)] text-[var(--text)] border border-[var(--border)]"}`}>
                <Timer size={16} /> {Math.floor(leftS / 60)}:{String(leftS % 60).padStart(2, "0")}
              </div>
            )}
            {l.form.settings.pass_percent && (
              <div className="text-xs text-[var(--text-subtle)]">
                Нужно ответить верно на {l.form.settings.pass_percent}%
                {l.attempts_left != null ? ` · осталось попыток: ${l.attempts_left}` : ""}
              </div>
            )}
            {l.form.items.map((it, i) => (
              <div key={it.id}
                   className={`rounded-xl border p-4 space-y-3 bg-[var(--surface)] ${
                     missing.includes(it.id) ? "border-red-500" : "border-[var(--border)]"}`}>
                <div className="text-sm font-medium text-[var(--text)]">{i + 1}. {it.label}</div>
                {(it.type === "single" || it.type === "multi") && it.config.options?.map((o) => {
                  const cur = answers[it.id];
                  const checked = it.type === "single" ? cur === o.id : Array.isArray(cur) && cur.includes(o.id);
                  return (
                    <label key={o.id}
                           className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm cursor-pointer border ${
                             checked ? "border-indigo-500 bg-indigo-500/10" : "border-[var(--border)]"}`}>
                      <input
                        type={it.type === "single" ? "radio" : "checkbox"}
                        name={`q${it.id}`}
                        checked={checked}
                        onChange={() =>
                          setAnswers((a) => {
                            if (it.type === "single") return { ...a, [it.id]: o.id };
                            const arr = Array.isArray(a[it.id]) ? (a[it.id] as string[]) : [];
                            return { ...a, [it.id]: arr.includes(o.id) ? arr.filter((x) => x !== o.id) : [...arr, o.id] };
                          })
                        }
                      />
                      <span className="text-[var(--text)]">{o.text}</span>
                    </label>
                  );
                })}
                {(it.type === "text" || it.type === "number") && (
                  <input
                    type={it.type === "number" ? "number" : "text"}
                    className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm"
                    value={(answers[it.id] as string) ?? ""}
                    onChange={(e) => setAnswers((a) => ({ ...a, [it.id]: e.target.value }))}
                  />
                )}
              </div>
            ))}
            {missing.length > 0 && <div className="text-sm text-red-400">Ответьте на все вопросы</div>}
            <button onClick={() => submit()} disabled={busy}
                    className="w-full rounded-xl bg-indigo-500 text-white py-3 font-medium disabled:opacity-50">
              {busy ? "Проверяем…" : "Отправить ответы"}
            </button>
          </div>
        )
      )}

      {result && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center space-y-3">
          {result.passed !== false ? (
            <CheckCircle2 size={48} className="mx-auto text-emerald-500" />
          ) : (
            <XCircle size={48} className="mx-auto text-red-400" />
          )}
          <div className="text-lg font-semibold text-[var(--text)]">
            {result.passed !== false ? "Тест сдан" : "Не сдан"}
          </div>
          {result.late ? (
            <div className="text-sm text-red-400">Ответы пришли после окончания времени — попытка не засчитана</div>
          ) : result.max_score > 0 && (
            <div className="text-sm text-[var(--text-muted)]">Верно {result.score} из {result.max_score}</div>
          )}
          {result.points_awarded ? <div className="text-amber-500">+{result.points_awarded} баллов за курс</div> : null}
          {result.passed !== false ? (
            <button onClick={() => (result.course_completed || isLast
                      ? setDone({ course_completed: !!result.course_completed, points_awarded: result.points_awarded ?? 0 })
                      : goNext(result.next_lesson_id, l.course_id))}
                    className="w-full rounded-xl bg-indigo-500 text-white py-3 font-medium">
              {result.course_completed || isLast ? "Завершить курс" : "Дальше"}
            </button>
          ) : result.attempts_left !== 0 ? (
            <button onClick={load} className="w-full rounded-xl bg-indigo-500 text-white py-3 font-medium">
              Попробовать ещё раз
            </button>
          ) : (
            <div className="text-sm text-red-400">Попытки закончились — обратитесь к тренеру.</div>
          )}
        </div>
      )}
    </div>
    </Protected>
  );
}
