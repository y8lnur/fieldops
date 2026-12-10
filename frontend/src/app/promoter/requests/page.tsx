"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, CheckCircle2, Clock, Loader2, Paperclip, Send, XCircle } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { CloseSick, sickOpen } from "@/components/requests/CloseSick";
import { DISMISS_REASONS } from "@/lib/dismissReasons";

type Step = { position: number; approver_name: string | null; status: string; is_current: boolean; comment: string | null };
type Req = {
  id: number; kind: string; kind_label: string; status: string; title: string;
  created_at: string; summary: [string, string][]; steps: Step[]; files: { id: number }[];
  payload?: Record<string, unknown>;
};
type Day = { date: string; dow: string; off: boolean; hours: string | null; why: string };
type My = {
  schedule: { text: string; why: string; start: string; end: string; days_off: number[] };
  days: Day[];
  approvers: string[];
  approvers_by_kind?: Record<string, string[]>;
  kinds: { key: string; label: string }[];
  schedule_limit?: number;
  schedule_used?: Record<string, number>;
  requests: Req[];
};

const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "На согласовании", cls: "bg-amber-500/15 text-amber-500" },
  approved: { label: "Одобрена", cls: "bg-emerald-500/15 text-emerald-500" },
  rejected: { label: "Отклонена", cls: "bg-red-500/15 text-red-400" },
  cancelled: { label: "Отозвана", cls: "bg-[var(--surface-3)] text-[var(--text-muted)]" },
  draft: { label: "Возвращена", cls: "bg-[var(--surface-3)] text-[var(--text-muted)]" },
};
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]";
const LEAVE = ["vacation", "unpaid_leave", "sick_leave"];
const SCHEDULE = ["day_off_change", "schedule_change"];
// 23.11.2026: к отпуску, БС, переносу выходного и смене графика на день — фото заявления обязательно.
const STATEMENT = ["vacation", "unpaid_leave", "day_off_change", "schedule_change", "dismissal"];
const MONTHS = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];

/** Фото справки / заявления: с телефона откроется камера или галерея. */
function uploadDoc(requestId: number, file: File, kind = "certificate") {
  const form = new FormData();
  form.append("file", file);
  form.append("kind", kind);
  return apiForm(`/api/crm/my/requests/${requestId}/files`, form);
}

/** Свой график и заявки: перенос выходного, смена графика, отпуск, БС, больничный.
 *  Согласует РМ промоутера (больничный — только он), дальше по цепочке типа. */
export default function RequestsPage() {
  const [d, setD] = useState<My | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const load = useCallback(() => {
    api<My>("/api/crm/my").then(setD).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  async function cancel(id: number) {
    if (!confirm("Отозвать заявку?")) return;
    try { await api(`/api/crm/my/requests/${id}/cancel`, { method: "POST" }); load(); }
    catch (e) { setErr((e as Error).message); }
  }
  async function attach(id: number, kind: string, files: FileList | null) {
    if (!files?.length) return;
    setUploading(id);
    setErr(null);
    try { for (const f of Array.from(files)) await uploadDoc(id, f, STATEMENT.includes(kind) ? "statement" : "certificate"); load(); }
    catch (e) { setErr((e as Error).message); }
    finally { setUploading(null); }
  }

  if (err && !d) return <div className="p-6 text-sm text-red-400">{err}</div>;
  if (!d) return <div className="p-6 text-sm text-[var(--text-subtle)]">Загрузка…</div>;

  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-5">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
          <CalendarClock size={18} className="text-indigo-400" /> Мой график
        </div>
        <div className="text-lg font-semibold text-[var(--text)]">{d.schedule.text}</div>
        <div className="grid grid-cols-7 gap-1 text-center">
          {d.days.slice(0, 14).map((x) => (
            <div key={x.date} title={x.why}
                 className={`rounded-lg py-1.5 text-[11px] leading-tight ${x.off ? "bg-[var(--surface-3)] text-[var(--text-subtle)]" : "bg-indigo-500/10 text-[var(--text)]"}`}>
              <div className="font-medium">{x.dow}</div>
              <div>{new Date(x.date + "T00:00:00").getDate()}</div>
              <div className="text-[10px]">
                {x.off
                  ? (x.why === "стандартный график" || x.why.startsWith("график") ? "выходной" : x.why)
                  : (x.hours ?? "").replace(/:00/g, "")}
              </div>
            </div>
          ))}
        </div>
        <div className="text-xs text-[var(--text-subtle)]">
          Приходите к началу смены: опоздание больше 5 минут и ранний уход видны руководителю.
        </div>
      </section>

      <section className="space-y-2">
        <div className="text-sm font-semibold text-[var(--text)]">Подать заявку</div>
        <div className="grid grid-cols-2 gap-2">
          {d.kinds.map((k) => (
            <button key={k.key} onClick={() => setKind(kind === k.key ? null : k.key)}
                    className={`rounded-xl border px-3 py-3 text-sm text-left transition ${kind === k.key
                      ? "border-indigo-500 bg-indigo-500/10 text-[var(--text)] font-medium" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]"}`}>
              {k.label}
            </button>
          ))}
        </div>
        {kind && <RequestForm key={kind} kind={kind} schedule={d.schedule}
                              approvers={d.approvers_by_kind?.[kind] ?? d.approvers}
                              limit={d.schedule_limit ?? 2} used={d.schedule_used ?? {}}
                              onDone={(msg) => { setKind(null); setErr(msg ?? null); load(); }} />}
      </section>

      <section className="space-y-2">
        <div className="text-sm font-semibold text-[var(--text)]">Мои заявки</div>
        {err && <div className="text-sm text-red-400">{err}</div>}
        {d.requests.length === 0 && <div className="py-6 text-center text-sm text-[var(--text-subtle)]">Заявок пока нет</div>}
        {d.requests.map((r) => {
          const st = STATUS[r.status] ?? STATUS.pending;
          const notes = r.steps.filter((s) => s.comment);
          const open = r.status === "pending" || r.status === "draft";
          return (
            <div key={r.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-[var(--text)]">{r.kind_label}</div>
                  <div className="text-xs text-[var(--text-subtle)]">
                    {r.summary.filter(([k]) => k !== "Промоутер" && k !== "Текущий график").map(([k, v]) => `${k}: ${v}`).join(" · ")}
                  </div>
                </div>
                <span className={`shrink-0 rounded px-2 py-0.5 text-[11px] ${st.cls}`}>{st.label}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {r.steps.map((s) => (
                  <span key={s.position} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${
                    s.status === "approved" ? "bg-emerald-500/15 text-emerald-500"
                      : s.status === "rejected" ? "bg-red-500/15 text-red-400"
                      : s.is_current ? "bg-amber-500/15 text-amber-500" : "bg-[var(--surface-2)] text-[var(--text-subtle)]"}`}>
                    {s.status === "approved" ? <CheckCircle2 size={11} /> : s.status === "rejected" ? <XCircle size={11} /> : <Clock size={11} />}
                    {s.approver_name}
                  </span>
                ))}
              </div>
              {notes.length > 0 && (
                <div className={`text-xs ${r.status === "rejected" ? "rounded-lg bg-red-500/10 px-2 py-1.5 text-red-400" : "text-[var(--text-muted)]"}`}>
                  {r.status === "rejected" && "Причина: "}
                  {notes.map((s) => `${s.approver_name}: ${s.comment}`).join(" · ")}
                </div>
              )}
              {r.status === "rejected" && (
                <div className="text-xs text-[var(--text-subtle)]">Можно исправить и подать заявку заново.</div>
              )}
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {r.files?.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-[var(--text-subtle)]"><Paperclip size={12} /> документов: {r.files.length}</span>
                )}
                {open && (LEAVE.includes(r.kind) || STATEMENT.includes(r.kind)) && !sickOpen(r) && (
                  <label className="inline-flex items-center gap-1 text-indigo-400 cursor-pointer">
                    {uploading === r.id ? <Loader2 size={12} className="animate-spin" /> : <Paperclip size={12} />}
                    {r.kind === "sick_leave" ? "Приложить фото справки" : "Приложить документ"}
                    <input type="file" accept="image/*,.pdf" multiple className="hidden"
                           onChange={(e) => { void attach(r.id, r.kind, e.target.files); e.target.value = ""; }} />
                  </label>
                )}
                {open && (
                  <button onClick={() => void cancel(r.id)} className="text-red-400">Отозвать заявку</button>
                )}
              </div>
              {sickOpen(r) && (
                <div className="space-y-1">
                  <div className="text-xs text-[var(--text-subtle)]">
                    Выздоровели? Закройте больничный: укажите последний день и приложите справку.
                  </div>
                  <CloseSick requestId={r.id} base="/api/crm/my" dateFrom={String(r.payload?.date_from ?? "")}
                             onDone={() => load()} />
                </div>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}

function RequestForm({ kind, schedule, approvers, limit, used, onDone }: {
  kind: string; schedule: My["schedule"]; approvers: string[]; limit: number;
  used: Record<string, number>; onDone: (msg?: string) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [v, setV] = useState<Record<string, string>>({ start_time: schedule.start, end_time: schedule.end, day: today });
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const leave = LEAVE.includes(kind);
  const sched = SCHEDULE.includes(kind);
  const sick = kind === "sick_leave";
  const needStatement = STATEMENT.includes(kind);

  // Лимит графиковых заявок: месяц — по выбранной дате.
  const schedDate = kind === "day_off_change" ? v.off_date : v.day;
  const month = (schedDate || today).slice(0, 7);
  const left = Math.max(0, limit - (used[month] ?? 0));
  const monthName = MONTHS[Number(month.slice(5, 7)) - 1];

  async function send() {
    setErr(null);
    let payload: Record<string, unknown>;
    if (kind === "day_off_change") {
      if (!v.off_date) return setErr("Укажите день, который хотите взять выходным");
      if (v.work_date && v.work_date === v.off_date) return setErr("Дни выходного и отработки совпадают");
      payload = { off_date: v.off_date, work_date: v.work_date || null, comment: v.comment || null };
    } else if (kind === "schedule_change") {
      if (!v.day) return setErr("Укажите день");
      if (v.end_time <= v.start_time) return setErr("Время ухода должно быть позже времени прихода");
      payload = { day: v.day, start_time: v.start_time, end_time: v.end_time, comment: v.comment || null };
    } else if (kind === "dismissal") {
      if (!v.last_day) return setErr("Укажите последний рабочий день");
      if (!v.reason) return setErr("Выберите причину увольнения");
      if (v.reason === "other" && !(v.comment ?? "").trim()) return setErr("Опишите причину в комментарии");
      payload = { last_day: v.last_day, reason: v.reason, comment: v.comment || null };
    } else if (sick) {
      if (!v.date_from) return setErr("Укажите, с какого дня болеете");
      payload = { date_from: v.date_from, comment: v.comment || null };
    } else {
      if (!v.date_from || !v.date_to) return setErr("Укажите период");
      if (v.date_to < v.date_from) return setErr("Дата «по» раньше даты «с»");
      payload = { date_from: v.date_from, date_to: v.date_to, comment: v.comment || null };
    }
    if (sched && left === 0) return setErr(`В ${monthName} уже ${limit} заявки — больше нельзя`);
    if (needStatement && files.length === 0) return setErr("Приложите фото заявления — без него заявку не отправить");
    setBusy(true);
    try {
      // заявка и документы — одним запросом: без заявления сервер её не примет
      const form = new FormData();
      form.append("kind", kind);
      form.append("payload", JSON.stringify(payload));
      for (const f of files) form.append("files", f);
      await apiForm("/api/crm/my/requests/form", form);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const days = leave && !sick && v.date_from && v.date_to && v.date_to >= v.date_from
    ? Math.round((new Date(v.date_to).getTime() - new Date(v.date_from).getTime()) / 86400000) + 1 : 0;

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 text-sm">
      {sched && (
        <div className={`rounded-lg px-3 py-2 text-xs ${left === 0 ? "bg-red-500/10 text-red-400" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
          {left === 0
            ? `В ${monthName} лимит заявок исчерпан: ${limit} из ${limit} (перенос выходного и смена графика вместе)`
            : `В ${monthName} можно подать ещё ${left} из ${limit} (перенос выходного и смена графика вместе)`}
        </div>
      )}
      {kind === "day_off_change" && (
        <>
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">Хочу выходной в день</span>
            <input type="date" className={input} value={v.off_date ?? ""} onChange={set("off_date")} /></label>
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">А отработаю в день (обычно мой выходной) — можно не указывать</span>
            <input type="date" className={input} value={v.work_date ?? ""} onChange={set("work_date")} /></label>
        </>
      )}
      {kind === "schedule_change" && (
        <>
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">В какой день</span>
            <input type="date" className={input} value={v.day ?? ""} onChange={set("day")} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">Приду в</span>
              <input type="time" className={input} value={v.start_time} onChange={set("start_time")} /></label>
            <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">Уйду в</span>
              <input type="time" className={input} value={v.end_time} onChange={set("end_time")} /></label>
          </div>
        </>
      )}
      {leave && !sick && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">С</span>
              <input type="date" className={input} value={v.date_from ?? ""} onChange={set("date_from")} /></label>
            <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">По</span>
              <input type="date" className={input} min={v.date_from} value={v.date_to ?? ""} onChange={set("date_to")} /></label>
          </div>
          {days > 0 && <div className="text-xs text-[var(--text-subtle)]">{`Дней: ${days}`}</div>}
        </>
      )}
      {kind === "dismissal" && (
        <>
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">Последний рабочий день</span>
            <input type="date" className={input} min={today} value={v.last_day ?? ""} onChange={set("last_day")} /></label>
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">Причина</span>
            <select className={input} value={v.reason ?? ""} onChange={(e) => setV((x) => ({ ...x, reason: e.target.value }))}>
              <option value="" disabled>Выберите причину</option>
              {DISMISS_REASONS.filter((r) => r.self).map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select></label>
          <div className="rounded-lg bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-muted)]">
            Приложите фото заявления. После согласования, на следующий день после последнего рабочего дня,
            вход в приложение закроется.
          </div>
        </>
      )}
      {sick && (
        <>
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">С какого дня болею</span>
            <input type="date" className={input} value={v.date_from ?? ""} onChange={set("date_from")} /></label>
          <div className="rounded-lg bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-muted)]">
            Больничный откроется с этого дня. Когда выздоровеете — нажмите «Закрыть больничный» в «Мои заявки»,
            укажите последний день и приложите фото справки.
          </div>
        </>
      )}
      {needStatement && (
        <div className="space-y-1">
          <label className={`inline-flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-xs cursor-pointer ${
            files.length ? "border-emerald-500/50 text-emerald-500" : "border-indigo-500/60 text-indigo-400"}`}>
            <Paperclip size={14} /> Фото заявления (обязательно)
            <input type="file" accept="image/*,.pdf" multiple className="hidden"
                   onChange={(e) => { const picked = Array.from(e.target.files ?? []); e.target.value = ""; setFiles((x) => [...x, ...picked]); }} />
          </label>
          {files.length > 0 && <div className="text-xs text-[var(--text-subtle)]">{`Выбрано файлов: ${files.length}`}</div>}
        </div>
      )}
      <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">Причина / комментарий</span>
        <textarea rows={2} className={input} value={v.comment ?? ""} onChange={set("comment")} /></label>
      {approvers.length > 0 && (
        <div className="text-xs text-[var(--text-subtle)]">{`Согласуют: ${approvers.join(" → ")}`}</div>
      )}
      {err && <div className="text-sm text-red-400">{err}</div>}
      <button onClick={() => void send()} disabled={busy || (sched && left === 0)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-500 text-white py-3 font-medium disabled:opacity-60">
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Отправить на согласование
      </button>
    </div>
  );
}
