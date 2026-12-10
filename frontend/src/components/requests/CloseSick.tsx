"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, Paperclip } from "lucide-react";
import { apiForm } from "@/lib/api";

/** Закрытие больничного (23.11.2026): последний день + фото справки.
 *  Подтверждать не нужно — после закрытия данные и справка уходят в кадры. */
export function CloseSick({ requestId, base, dateFrom, onDone }: {
  requestId: number;
  /** "/api/crm/my" (промоутер) или "/api/crm/staff/my" (БА) */
  base: string;
  dateFrom: string;
  onDone: (msg?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [dateTo, setDateTo] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function close() {
    setErr(null);
    if (!dateTo) return setErr("Укажите последний день больничного");
    if (dateTo < dateFrom) return setErr("Последний день раньше начала больничного");
    if (!files.length) return setErr("Приложите фото больничного листа или справки");
    setBusy(true);
    try {
      const form = new FormData();
      form.append("date_to", dateTo);
      for (const f of files) form.append("files", f);
      await apiForm(`${base}/requests/${requestId}/close`, form);
      setOpen(false);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-500">
        <CheckCircle2 size={13} /> Закрыть больничный
      </button>
    );
  }
  return (
    <div className="w-full rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2 text-sm">
      <label className="block space-y-1">
        <span className="text-xs text-[var(--text-muted)]">Последний день больничного</span>
        <input type="date" min={dateFrom} value={dateTo} onChange={(e) => setDateTo(e.target.value)}
               className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]" />
      </label>
      <label className="inline-flex items-center gap-2 rounded-lg border border-dashed border-[var(--border)] px-3 py-2 text-xs text-indigo-400 cursor-pointer">
        <Paperclip size={14} /> Фото больничного листа или справки (обязательно)
        <input type="file" accept="image/*,.pdf" multiple className="hidden"
               onChange={(e) => { const picked = Array.from(e.target.files ?? []); e.target.value = ""; setFiles((x) => [...x, ...picked]); }} />
      </label>
      {files.length > 0 && <div className="text-xs text-[var(--text-subtle)]">{`Выбрано файлов: ${files.length}`}</div>}
      {err && <div className="text-xs text-red-400">{err}</div>}
      <div className="flex gap-2">
        <button onClick={() => void close()} disabled={busy}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 py-2 text-sm font-medium text-white disabled:opacity-60">
          {busy ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Закрыть
        </button>
        <button onClick={() => setOpen(false)} className="rounded-lg px-3 text-xs text-[var(--text-muted)]">Отмена</button>
      </div>
    </div>
  );
}

/** Больничный открыт и ещё не закрыт — показываем кнопку «Закрыть больничный». */
export const sickOpen = (r: { kind: string; status: string; payload?: Record<string, unknown> }) =>
  (r.kind === "sick_leave" || r.kind === "staff_sick_leave") &&
  (r.status === "pending" || r.status === "approved") &&
  !r.payload?.closed_at && !r.payload?.date_to;
