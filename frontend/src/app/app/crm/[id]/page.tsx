"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Ban,
  Check,
  CircleDot,
  Loader2,
  MessageSquare,
  Pencil,
  RotateCcw,
  Send,
  UserCheck,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CloseSick, sickOpen } from "@/components/requests/CloseSick";
import {
  CrmMeta,
  DOW,
  ErrorBox,
  FileList,
  FilePicker,
  FormButtons,
  HireFields,
  LEAVE_KINDS,
  SCHEDULE_KINDS,
  STAFF_KINDS,
  LeaveFields,
  LeavePayload,
  leaveDays,
  HirePayload,
  Modal,
  RequestDetail,
  StatusBadge,
  fmtDate,
  fmtDateTime,
  fmtMoney,
  inputCls,
  toHirePayload,
  toLeavePayload,
  uploadCrmFile,
  waitingText,
} from "../parts";

const EVENT_LABEL: Record<string, string> = {
  created: "заявка создана",
  updated: "карточка изменена",
  submitted: "отправлена на согласование",
  approved: "согласовано",
  rejected: "отклонено",
  returned: "возвращена на доработку",
  cancelled: "заявка отозвана",
  comment: "комментарий",
  promoter_created: "промоутер добавлен в реестр",
  file_added: "приложен документ",
  file_removed: "документ убран",
};

export default function CrmRequestPage() {
  const { user } = useAuth();
  const params = useParams<{ id: string }>();
  const id = Number(params?.id);
  const [req, setReq] = useState<RequestDetail | null>(null);
  const [meta, setMeta] = useState<CrmMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [comment, setComment] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    if (!Number.isFinite(id)) return;
    try {
      const [r, m] = await Promise.all([
        api<RequestDetail>(`/api/crm/requests/${id}`),
        api<CrmMeta>("/api/crm/meta"),
      ]);
      setReq(r);
      setMeta(m);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function addFiles(files: File[], kind: string) {
    setUploading(true);
    setError(null);
    try {
      let last: RequestDetail | null = null;
      for (const f of files) last = await uploadCrmFile(id, f, kind);
      if (last) setReq(last);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      await load(); // часть файлов могла уже загрузиться — показываем как есть
    } finally {
      setUploading(false);
    }
  }

  async function removeFile(fileId: number) {
    setError(null);
    try {
      setReq(
        await api<RequestDetail>(`/api/crm/requests/${id}/files/${fileId}`, {
          method: "DELETE",
        }),
      );
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function act(path: string, body?: unknown) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<RequestDetail>(`/api/crm/requests/${id}/${path}`, {
        method: "POST",
        body,
      });
      setReq(r);
      setDecisionNote("");
      setComment("");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!user) return null;
  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-[var(--text-subtle)]">
        <Loader2 size={14} className="animate-spin" /> Загрузка…
      </div>
    );
  }
  if (!req) {
    return (
      <div className="space-y-4">
        <BackLink />
        <ErrorBox msg={error ?? "Заявка не найдена"} />
      </div>
    );
  }

  const isLeave = LEAVE_KINDS.includes(req.kind);
  const isSchedule = SCHEDULE_KINDS.includes(req.kind) || req.kind === "dismissal";
  const isStaff = STAFF_KINDS.includes(req.kind);
  // Payload читаем как объединение: набор полей зависит от типа заявки.
  const p = req.payload as Partial<HirePayload> & Partial<LeavePayload>;

  return (
    <div className="space-y-6">
      <BackLink />

      <header className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-subtle)]">
            <span>№{req.id}</span>
            <span className="uppercase tracking-wider">{req.kind_label}</span>
            <StatusBadge status={req.status} />
          </div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[var(--text)]">
            {req.title}
          </h1>
          <p className="text-sm text-[var(--text-subtle)] mt-1">
            Автор: {req.author_name} · создана {fmtDateTime(req.created_at)}
            {req.submitted_at ? ` · отправлена ${fmtDateTime(req.submitted_at)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {req.can_edit && !isSchedule && !isStaff && (
            <button
              onClick={() => setEditing(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              <Pencil size={14} /> Редактировать
            </button>
          )}
          {req.can_submit && (
            <button
              onClick={() => void act("submit")}
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-3.5 py-2 disabled:opacity-60"
            >
              <Send size={14} /> Отправить на согласование
            </button>
          )}
          {req.can_cancel && (
            <button
              onClick={() => {
                if (confirm("Отозвать заявку? Согласование остановится."))
                  void act("cancel");
              }}
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text-muted)] hover:text-rose-300"
            >
              <Ban size={14} /> Отозвать
            </button>
          )}
        </div>
      </header>

      <ErrorBox msg={error} />

      {req.status === "approved" && isLeave && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-4 py-3 text-sm text-emerald-300">
          <UserCheck size={16} />
          Дни периода проставлены в табеле.
          <Link href="/app/timesheets" className="underline underline-offset-2">
            Открыть табели
          </Link>
        </div>
      )}

      {req.status === "approved" && req.result_promoter_id && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-4 py-3 text-sm text-emerald-300">
          <UserCheck size={16} />
          Промоутер заведён в реестре платформы.
          <Link href="/app/promoter-mgmt" className="underline underline-offset-2">
            Открыть промоутеров
          </Link>
        </div>
      )}

      <div className="grid lg:grid-cols-[1fr_360px] gap-6 items-start">
        {/* Карточка заявки */}
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-[var(--text)]">
            {isStaff ? "Отсутствие сотрудника" : req.kind === "dismissal" ? "Увольнение" : isSchedule ? "Изменение графика" : isLeave ? "Период отсутствия" : "Данные кандидата"}
          </h2>
          {isSchedule || isStaff ? (
            <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-3">
              {(req.summary ?? []).filter(([k]) => k !== "Комментарий").map(([k, v]) => <Row key={k} label={k} value={v} />)}
              {!isStaff && <Row label="Магазин" value={req.shop_name} />}
            </dl>
          ) : isLeave ? (
            <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-3">
              <Row label="Промоутер" value={req.title.split(" · ")[0]} />
              <Row label="Магазин" value={req.shop_name} />
              <Row
                label="Канал / город"
                value={[req.channel, req.city].filter(Boolean).join(" · ")}
              />
              <Row label="Вид" value={req.kind_label} />
              <Row label="С какого" value={fmtDate(p.date_from)} />
              <Row label="По какое" value={fmtDate(p.date_to)} />
              <Row
                label="Дней"
                value={String(leaveDays(p.date_from, p.date_to) || "—")}
              />
              <Row label="Подменяет" value={p.replacement} />
            </dl>
          ) : (
          <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-3">
            <Row label="ФИО" value={p.full_name} />
            <Row label="Телефон" value={p.phone} />
            <Row label="Email" value={p.email} />
            <Row label="ИИН" value={p.iin} />
            <Row label="Дата рождения" value={p.birth_date ? fmtDate(p.birth_date) : null} />
            <Row label="Магазин" value={req.shop_name} />
            <Row
              label="Канал / город"
              value={[req.channel, req.city].filter(Boolean).join(" · ")}
            />
            <Row label="Тип" value={p.promoter_type} />
            <Row label="Дата выхода" value={fmtDate(p.start_date)} />
            <Row
              label="Выходной"
              value={
                p.weekly_dayoff === null || p.weekly_dayoff === undefined
                  ? "—"
                  : DOW[p.weekly_dayoff]
              }
            />
            <Row label="График" value={p.work_schedule} />
            <Row label="Оклад" value={fmtMoney(p.salary)} />
          </dl>
          )}
          {p.comment && (
            <div>
              <div className="text-xs text-[var(--text-subtle)] mb-1">
                Комментарий автора
              </div>
              <p className="text-sm text-[var(--text)] whitespace-pre-wrap">
                {p.comment}
              </p>
            </div>
          )}

          <div className="pt-2 border-t border-[var(--border)] space-y-3">
            <h3 className="text-sm font-semibold text-[var(--text)]">
              Документы
            </h3>
            <FileList
              requestId={req.id}
              files={req.files}
              onDelete={
                req.can_upload
                  ? (fileId) => {
                      if (confirm("Убрать документ из заявки?"))
                        void removeFile(fileId);
                    }
                  : undefined
              }
            />
            {req.can_upload && meta && (
              <FilePicker meta={meta} busy={uploading} onPick={addFiles} />
            )}
            {sickOpen(req) && (
              <div className="space-y-1">
                <div className="text-xs text-[var(--text-subtle)]">
                  Больничный открыт. Закрыть можно за сотрудника: последний день + справка (письмо уйдёт в кадры).
                </div>
                <CloseSick requestId={req.id} base="/api/crm" dateFrom={String(req.payload?.date_from ?? "")}
                           onDone={() => void load()} />
              </div>
            )}
          </div>
        </section>

        {/* Согласование */}
        <aside className="space-y-4">
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <h2 className="text-sm font-semibold text-[var(--text)] mb-3">
              Цепочка согласования
            </h2>
            {req.steps.length === 0 ? (
              <p className="text-xs text-[var(--text-subtle)]">
                {req.status === "draft"
                  ? "Маршрут снимется при отправке заявки."
                  : "Шагов нет."}
              </p>
            ) : (
              <ol className="space-y-3">
                {req.steps.map((s) => (
                  <li key={s.position} className="flex gap-3">
                    <StepIcon status={s.status} current={s.is_current} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm text-[var(--text)] truncate">
                        {s.approver_name}
                      </div>
                      <div className="text-[11px] text-[var(--text-subtle)]">
                        {s.status === "approved"
                          ? `согласовал ${fmtDateTime(s.decided_at)}`
                          : s.status === "rejected"
                            ? `отклонил ${fmtDateTime(s.decided_at)}`
                            : s.is_current
                              ? `сейчас у него · ${waitingText(req.waiting_since)?.text ?? ""}`
                              : "ожидает очереди"}
                        {s.decided_by_name ? ` · за него: ${s.decided_by_name}` : ""}
                      </div>
                      {s.comment && (
                        <p className="mt-1 text-xs text-[var(--text-muted)] whitespace-pre-wrap">
                          «{s.comment}»
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {req.can_decide && (
            <section className="rounded-xl border border-amber-500/30 bg-amber-500/[0.04] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[var(--text)]">
                Ваше решение
              </h2>
              <textarea
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
                placeholder={req.can_return ? "Комментарий (обязателен при отказе и возврате)" : "Комментарий (при отказе обязателен — автор увидит причину)"}
                className={`${inputCls} min-h-[72px] text-sm`}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() =>
                    void act("decide", {
                      decision: "approve",
                      comment: decisionNote || null,
                    })
                  }
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-3.5 py-2 disabled:opacity-60"
                >
                  <Check size={14} /> Согласовать
                </button>
                {/* Промоутер и сотрудник заявку не правят — вместо возврата отклонить с комментарием. */}
                {req.can_return && <button
                  onClick={() => {
                    if (!decisionNote.trim()) {
                      setError("Напишите, что поправить — комментарий обязателен");
                      return;
                    }
                    void act("decide", { decision: "return", comment: decisionNote });
                  }}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-60"
                >
                  <RotateCcw size={14} /> Вернуть автору
                </button>}
                <button
                  onClick={() => {
                    if (!decisionNote.trim()) {
                      setError("Укажите причину отказа");
                      return;
                    }
                    if (confirm("Отклонить заявку? Согласование прекратится."))
                      void act("decide", { decision: "reject", comment: decisionNote });
                  }}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-lg border border-rose-900/50 bg-rose-950/30 px-3 py-2 text-sm text-rose-300 hover:bg-rose-950/50 disabled:opacity-60"
                >
                  <X size={14} /> Отклонить
                </button>
              </div>
              {meta?.is_admin && !req.steps.some((s) => s.is_current && s.approver_user_id === user.id) && (
                <p className="text-[11px] text-[var(--text-subtle)]">
                  Вы решаете за текущего согласующего — это будет видно в истории.
                </p>
              )}
            </section>
          )}
        </aside>
      </div>

      {/* Лента */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <h2 className="text-sm font-semibold text-[var(--text)]">История</h2>
        <ol className="space-y-3">
          {req.events.map((e) => (
            <li key={e.id} className="flex gap-3 text-sm">
              <div className="w-32 shrink-0 text-[11px] text-[var(--text-subtle)] pt-0.5">
                {fmtDateTime(e.created_at)}
              </div>
              <div className="min-w-0">
                <span className="text-[var(--text)]">{e.user_name ?? "Система"}</span>
                <span className="text-[var(--text-subtle)]">
                  {" — "}
                  {EVENT_LABEL[e.kind] ?? e.kind}
                </span>
                {e.text && (
                  <p className="text-[var(--text-muted)] whitespace-pre-wrap">
                    {e.text}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
        <form
          onSubmit={(ev: FormEvent<HTMLFormElement>) => {
            ev.preventDefault();
            if (comment.trim()) void act("comment", { text: comment });
          }}
          className="flex gap-2"
        >
          <input
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Написать комментарий…"
            className={`${inputCls} text-sm`}
          />
          <button
            type="submit"
            disabled={busy || !comment.trim()}
            className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
          >
            <MessageSquare size={14} /> Отправить
          </button>
        </form>
      </section>

      {editing && meta && (
        <EditModal
          meta={meta}
          req={req}
          onClose={() => setEditing(false)}
          onSaved={(r) => {
            setReq(r);
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link
      href="/app/crm"
      className="inline-flex items-center gap-1.5 text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
    >
      <ArrowLeft size={14} /> Все заявки
    </Link>
  );
}

function Row({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <dt className="text-xs text-[var(--text-subtle)]">{label}</dt>
      <dd className="text-sm text-[var(--text)]">{value || "—"}</dd>
    </div>
  );
}

function StepIcon({ status, current }: { status: string; current: boolean }) {
  if (status === "approved")
    return (
      <span className="mt-0.5 h-5 w-5 shrink-0 rounded-full bg-emerald-500/15 text-emerald-300 flex items-center justify-center">
        <Check size={12} />
      </span>
    );
  if (status === "rejected")
    return (
      <span className="mt-0.5 h-5 w-5 shrink-0 rounded-full bg-rose-500/15 text-rose-300 flex items-center justify-center">
        <X size={12} />
      </span>
    );
  return (
    <span
      className={`mt-0.5 h-5 w-5 shrink-0 rounded-full flex items-center justify-center ${
        current
          ? "bg-amber-500/15 text-amber-300"
          : "bg-[var(--surface-3)] text-[var(--text-subtle)]"
      }`}
    >
      <CircleDot size={12} />
    </span>
  );
}

function EditModal({
  meta,
  req,
  onClose,
  onSaved,
}: {
  meta: CrmMeta;
  req: RequestDetail;
  onClose: () => void;
  onSaved: (r: RequestDetail) => void;
}) {
  const isLeave = LEAVE_KINDS.includes(req.kind);
  const [form, setForm] = useState<Partial<HirePayload>>(
    req.payload as Partial<HirePayload>,
  );
  const [leave, setLeave] = useState<Partial<LeavePayload>>(
    req.payload as Partial<LeavePayload>,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isLeave) {
      if (!leave.promoter_id || !leave.date_from || !leave.date_to) {
        setError("Укажите промоутера и период");
        return;
      }
      if (leaveDays(leave.date_from, leave.date_to) === 0) {
        setError("Дата окончания раньше даты начала");
        return;
      }
    } else if (!form.channel || !form.shop_id) {
      setError("Выберите канал и магазин");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<RequestDetail>(`/api/crm/requests/${req.id}`, {
        method: "PATCH",
        body: { payload: isLeave ? toLeavePayload(leave) : toHirePayload(form) },
      });
      onSaved(r);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Заявка №${req.id}`} onClose={onClose} wide>
      <form onSubmit={onSubmit} className="space-y-4">
        {isLeave ? (
          <LeaveFields
            kindLabel={req.kind_label}
            value={leave}
            onChange={(patch) => setLeave((f) => ({ ...f, ...patch }))}
          />
        ) : (
          <HireFields
            meta={meta}
            value={form}
            onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
          />
        )}
        <ErrorBox msg={error} />
        <FormButtons busy={busy} label="Сохранить" onCancel={onClose} />
      </form>
    </Modal>
  );
}
