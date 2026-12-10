"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock, Loader2, Paperclip, Send, XCircle } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { CloseSick, sickOpen } from "@/components/requests/CloseSick";

type Step = { position: number; approver_name: string | null; status: string; is_current: boolean; comment: string | null };
type Req = {
  id: number; kind: string; kind_label: string; status: string; title: string;
  created_at: string; summary: [string, string][]; steps: Step[]; files: { id: number }[];
  payload?: Record<string, unknown>;
};
// 23.11.2026: к отпуску и БС — заявление обязательно; больничный открывают датой
// начала и закрывают справкой.
const STATEMENT = ["staff_vacation", "staff_unpaid_leave"];
type My = { approvers: string[]; approvers_by_kind?: Record<string, string[]>; kinds: { key: string; label: string }[]; requests: Req[] };

function uploadDoc(requestId: number, file: File, kind = "certificate") {
  const form = new FormData();
  form.append("file", file);
  form.append("kind", kind);
  return apiForm(`/api/crm/staff/my/requests/${requestId}/files`, form);
}

const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "На согласовании", cls: "bg-amber-500/15 text-amber-500" },
  approved: { label: "Одобрена", cls: "bg-emerald-500/15 text-emerald-500" },
  rejected: { label: "Отклонена", cls: "bg-red-500/15 text-red-400" },
  cancelled: { label: "Отозвана", cls: "bg-[var(--surface-3)] text-[var(--text-muted)]" },
  draft: { label: "Возвращена", cls: "bg-[var(--surface-3)] text-[var(--text-muted)]" },
};
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]";
const HIDE = new Set(["Сотрудник", "Регион"]);

/** БА: свои заявки на отпуск, БС, больничный. Согласует РМ региона (больничный — только он), затем руководство. */
export default function MyRequestsPage() {
  const [d, setD] = useState<My | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const load = useCallback(() => {
    api<My>("/api/crm/staff/my").then(setD).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  async function cancel(id: number) {
    if (!confirm("Отозвать заявку?")) return;
    try { await api(`/api/crm/staff/my/requests/${id}/cancel`, { method: "POST" }); load(); }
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
    <div className="max-w-2xl mx-auto w-full px-4 py-2 space-y-5">
      <h1 className="text-xl font-semibold text-[var(--text)]">Мои заявки</h1>
      <section className="space-y-2">
        <div className="text-sm font-semibold text-[var(--text)]">Подать заявку</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {d.kinds.map((k) => (
            <button key={k.key} onClick={() => setKind(kind === k.key ? null : k.key)}
                    className={`rounded-xl border px-3 py-3 text-sm text-left transition ${kind === k.key
                      ? "border-indigo-500 bg-indigo-500/10 text-[var(--text)] font-medium" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]"}`}>
              {k.label}
            </button>
          ))}
        </div>
        {kind && <RequestForm key={kind} kind={kind} approvers={d.approvers_by_kind?.[kind] ?? d.approvers}
                              onDone={(msg) => { setKind(null); setErr(msg ?? null); load(); }} />}
      </section>

      <section className="space-y-2">
        <div className="text-sm font-semibold text-[var(--text)]">История</div>
        {err && <div className="text-sm text-red-400">{err}</div>}
        {d.requests.length === 0 && <div className="py-6 text-center text-sm text-[var(--text-subtle)]">Заявок пока нет</div>}
        {d.requests.map((r) => {
          const st = STATUS[r.status] ?? STATUS.pending;
          const vid = r.summary.find(([k]) => k === "Вид")?.[1] ?? r.kind_label;
          return (
            <div key={r.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-[var(--text)]">{vid}</div>
                  <div className="text-xs text-[var(--text-subtle)] break-words">
                    {r.summary.filter(([k]) => !HIDE.has(k) && k !== "Вид").map(([k, v]) => `${k}: ${v}`).join(" · ")}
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
              {r.steps.find((s) => s.comment) && (
                <div className="text-xs text-[var(--text-muted)]">{r.steps.filter((s) => s.comment).map((s) => `${s.approver_name}: ${s.comment}`).join(" · ")}</div>
              )}
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {r.files?.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-[var(--text-subtle)]"><Paperclip size={12} /> документов: {r.files.length}</span>
                )}
                {(r.status === "pending" || r.status === "draft") && !sickOpen(r) && (
                  <label className="inline-flex items-center gap-1 text-indigo-400 cursor-pointer">
                    {uploading === r.id ? <Loader2 size={12} className="animate-spin" /> : <Paperclip size={12} />}
                    {r.kind === "staff_sick_leave" ? "Приложить фото справки" : "Приложить документ"}
                    <input type="file" accept="image/*,.pdf" multiple className="hidden"
                           onChange={(e) => { void attach(r.id, r.kind, e.target.files); e.target.value = ""; }} />
                  </label>
                )}
                {(r.status === "pending" || r.status === "draft") && (
                  <button onClick={() => void cancel(r.id)} className="text-red-400">Отозвать заявку</button>
                )}
              </div>
              {sickOpen(r) && (
                <div className="space-y-1">
                  <div className="text-xs text-[var(--text-subtle)]">
                    Выздоровели? Закройте больничный: укажите последний день и приложите справку.
                  </div>
                  <CloseSick requestId={r.id} base="/api/crm/staff/my" dateFrom={String(r.payload?.date_from ?? "")}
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

function RequestForm({ kind, approvers, onDone }: { kind: string; approvers: string[]; onDone: (msg?: string) => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  const sick = kind === "staff_sick_leave";
  const needStatement = STATEMENT.includes(kind);

  async function send() {
    setErr(null);
    if (sick) {
      if (!v.date_from) return setErr("Укажите, с какого дня болеете");
    } else {
      if (!v.date_from || !v.date_to) return setErr("Укажите период");
      if (v.date_to < v.date_from) return setErr("Дата окончания раньше даты начала");
    }
    if (needStatement && files.length === 0) return setErr("Приложите заявление — без него заявку не отправить");
    setBusy(true);
    try {
      const form = new FormData();
      form.append("kind", kind);
      form.append("payload", JSON.stringify({
        date_from: v.date_from, date_to: sick ? null : v.date_to,
        replacement: v.replacement || null, comment: v.comment || null,
      }));
      for (const f of files) form.append("files", f);
      await apiForm("/api/crm/staff/my/requests/form", form);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 text-sm">
      {sick ? (
        <>
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">С какого дня болею</span>
            <input type="date" className={input} value={v.date_from ?? ""} onChange={set("date_from")} /></label>
          <div className="rounded-lg bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-muted)]">
            Больничный откроется с этого дня. Когда выздоровеете — нажмите «Закрыть больничный» в истории ниже,
            укажите последний день и приложите справку.
          </div>
        </>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">С</span>
            <input type="date" className={input} value={v.date_from ?? ""} onChange={set("date_from")} /></label>
          <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">По</span>
            <input type="date" className={input} min={v.date_from} value={v.date_to ?? ""} onChange={set("date_to")} /></label>
        </div>
      )}
      {needStatement && (
        <>
          <label className={`inline-flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-xs cursor-pointer ${
            files.length ? "border-emerald-500/50 text-emerald-500" : "border-indigo-500/60 text-indigo-400"}`}>
            <Paperclip size={14} /> Заявление — фото или файл (обязательно)
            <input type="file" accept="image/*,.pdf,.doc,.docx" multiple className="hidden"
                   onChange={(e) => { const picked = Array.from(e.target.files ?? []); e.target.value = ""; setFiles((x) => [...x, ...picked]); }} />
          </label>
          {files.length > 0 && <div className="text-xs text-[var(--text-subtle)]">{`Выбрано файлов: ${files.length}`}</div>}
        </>
      )}
      <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">Кто подменяет (если есть)</span>
        <input className={input} value={v.replacement ?? ""} onChange={set("replacement")} /></label>
      <label className="block space-y-1"><span className="text-xs text-[var(--text-muted)]">Причина / комментарий</span>
        <textarea rows={2} className={input} value={v.comment ?? ""} onChange={set("comment")} /></label>
      {approvers.length > 0 && (
        <div className="text-xs text-[var(--text-subtle)]">{`Согласуют: ${approvers.join(" → ")}`}</div>
      )}
      {err && <div className="text-sm text-red-400">{err}</div>}
      <button onClick={() => void send()} disabled={busy}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-500 text-white py-3 font-medium disabled:opacity-60">
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Отправить на согласование
      </button>
    </div>
  );
}
