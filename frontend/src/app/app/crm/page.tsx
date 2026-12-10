"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  FilePlus2,
  FileText,
  Inbox,
  Loader2,
  Paperclip,
  Route as RouteIcon,
  Trash2,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  CrmMeta,
  ErrorBox,
  FilePicker,
  FormButtons,
  HireFields,
  HirePayload,
  DismissalFields,
  DismissalPayload,
  LEAVE_KINDS,
  LeaveFields,
  LeavePayload,
  Modal,
  RequestRow,
  STATUS,
  StatusBadge,
  fmtDateTime,
  fmtSize,
  leaveDays,
  toHirePayload,
  toLeavePayload,
  uploadCrmFile,
  waitingText,
} from "./parts";

type Box = "mine" | "inbox" | "all";

export default function CrmPage() {
  const { user } = useAuth();
  const [meta, setMeta] = useState<CrmMeta | null>(null);
  const [box, setBox] = useState<Box>("inbox");
  const [rows, setRows] = useState<RequestRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("");
  // Ключ выборки, для которой список уже загружен: пока он не совпал с текущим
  // (вкладка + фильтр), показываем «загрузка…».
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [routeOpen, setRouteOpen] = useState(false);
  // Быстрое согласование из списка (16.11.2026): по одной или выбранные пачкой.
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [approving, setApproving] = useState<Set<number>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);

  const loadMeta = useCallback(async () => {
    try {
      setMeta(await api<CrmMeta>("/api/crm/meta"));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }, []);

  const loadRows = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ box });
      if (statusFilter) qs.set("status", statusFilter);
      setRows(await api<RequestRow[]>(`/api/crm/requests?${qs}`));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoadedKey(`${box}|${statusFilter}`);
    }
  }, [box, statusFilter]);

  const loading = loadedKey !== `${box}|${statusFilter}`;

  async function approve(ids: number[]) {
    if (ids.length === 0) return;
    if (ids.length > 1 && !confirm(`Согласовать выбранные заявки (${ids.length})?`)) return;
    setApproving(new Set(ids));
    setError(null);
    setNotice(null);
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await api(`/api/crm/requests/${id}/decide`, { method: "POST", body: { decision: "approve", comment: null } });
      } catch (e) {
        failed.push(`№${id}: ${e instanceof ApiError ? e.message : String(e)}`);
      }
    }
    setApproving(new Set());
    setPicked(new Set());
    const ok = ids.length - failed.length;
    if (ok) setNotice(ok === 1 ? "Заявка согласована" : `Согласовано заявок: ${ok}`);
    if (failed.length) setError(failed.join("; "));
    void loadRows();
    void loadMeta();
  }
  const myTurnIds = rows.filter((r) => r.my_turn).map((r) => r.id);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);
  useEffect(() => {
    void loadRows();
  }, [loadRows]);

  const canCreateSomething = useMemo(
    () => (meta?.kinds ?? []).some((k) => k.can_create),
    [meta],
  );

  if (!user) return null;

  const tabs: { key: Box; label: string; badge?: number }[] = [
    { key: "inbox", label: "На моём согласовании", badge: meta?.inbox_count },
    { key: "mine", label: "Мои заявки" },
    { key: "all", label: "Все" },
  ];

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            CRM
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
            Заявки
          </h1>
          <p className="text-sm text-[var(--text-subtle)] mt-1">
            Заявка идёт по цепочке согласующих по очереди. Согласовал последний —
            изменения применяются на платформе автоматически.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {meta?.is_admin && (
            <button
              onClick={() => setRouteOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              <RouteIcon size={16} />
              Маршрут согласования
            </button>
          )}
          {canCreateSomething && (
            <button
              onClick={() => setCreating(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-3.5 py-2.5 shadow-sm"
            >
              <FilePlus2 size={16} />
              Новая заявка
            </button>
          )}
        </div>
      </header>

      <ErrorBox msg={error} />
      {notice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-sm text-emerald-300">{notice}</div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setBox(t.key)}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium border transition ${
              box === t.key
                ? "bg-[var(--surface-3)] border-[var(--border)] text-[var(--text)]"
                : "border-transparent text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
            }`}
          >
            {t.key === "inbox" && <Inbox size={14} />}
            {t.label}
            {!!t.badge && (
              <span className="rounded-full bg-amber-500/20 text-amber-300 px-1.5 py-0.5 text-[11px] font-semibold">
                {t.badge}
              </span>
            )}
          </button>
        ))}
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="ml-auto rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]"
        >
          <option value="">Все статусы</option>
          {Object.entries(STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-[var(--text-subtle)]">
          <Loader2 size={14} className="animate-spin" /> Загрузка…
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border)] p-10 text-center text-sm text-[var(--text-subtle)]">
          {box === "inbox"
            ? "Заявок, ждущих вашего решения, нет."
            : box === "mine"
              ? "Вы ещё не заводили заявок."
              : "Заявок нет."}
        </div>
      ) : (
        <div className="space-y-2">
          {myTurnIds.length > 1 && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm">
              <label className="inline-flex items-center gap-2 text-[var(--text-muted)]">
                <input
                  type="checkbox"
                  checked={picked.size > 0 && picked.size === myTurnIds.length}
                  onChange={(e) => setPicked(e.target.checked ? new Set(myTurnIds) : new Set())}
                />
                Выбрать все, что ждут вашего решения ({myTurnIds.length})
              </label>
              {picked.size > 0 && (
                <button
                  onClick={() => void approve([...picked])}
                  disabled={approving.size > 0}
                  className="ml-auto inline-flex items-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-3.5 py-2 disabled:opacity-60"
                >
                  {approving.size > 0 ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                  Согласовать выбранные ({picked.size})
                </button>
              )}
            </div>
          )}
          {rows.map((r) => {
            const wait = r.status === "pending" ? waitingText(r.waiting_since) : null;
            return (
            <div
              key={r.id}
              className={`flex items-center gap-3 rounded-xl border pl-3 pr-2 sm:pr-3 py-3 transition hover:bg-[var(--surface-2)] ${
                r.my_turn
                  ? "border-amber-500/40 bg-amber-500/[0.04]"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              {myTurnIds.length > 1 && (
                <input
                  type="checkbox"
                  aria-label={`Выбрать заявку №${r.id}`}
                  className={r.my_turn ? "" : "invisible"}
                  disabled={!r.my_turn}
                  checked={picked.has(r.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(r.id); else next.delete(r.id);
                    setPicked(next);
                  }}
                />
              )}
              <Link href={`/app/crm/${r.id}`} className="min-w-0 flex-1 flex items-center gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-[var(--text-subtle)]">
                      №{r.id}
                    </span>
                    <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)]">
                      {r.kind_label}
                    </span>
                    <StatusBadge status={r.status} />
                    {r.my_turn && (
                      <span className="rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 px-2 py-0.5 text-[11px] font-medium">
                        ждёт вашего решения
                      </span>
                    )}
                    {wait && (
                      <span className={`text-[11px] ${wait.late ? "text-rose-400 font-medium" : "text-[var(--text-subtle)]"}`}>
                        {wait.text}
                      </span>
                    )}
                    {r.files_count > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-subtle)]">
                        <Paperclip size={11} />
                        {r.files_count}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-sm font-medium text-[var(--text)] truncate">
                    {r.title}
                    {r.brief && <span className="font-normal text-[var(--text-muted)]">{` · ${r.brief}`}</span>}
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--text-subtle)] truncate">
                    {r.shop_name ? `${r.shop_name} · ` : ""}
                    {r.city ? `${r.city} · ` : ""}
                    {r.author_name}
                    {" · "}
                    {fmtDateTime(r.submitted_at ?? r.created_at)}
                  </div>
                </div>
                <div className="hidden sm:block text-right shrink-0">
                  {r.status === "pending" ? (
                    <>
                      <div className="text-xs text-[var(--text-muted)]">
                        ждём: {r.waiting_for ?? "—"}
                      </div>
                      <div className="text-[11px] text-[var(--text-subtle)]">
                        шаг {r.steps_done + 1} из {r.steps_total}
                      </div>
                    </>
                  ) : r.steps_total > 0 ? (
                    <div className="text-[11px] text-[var(--text-subtle)]">
                      согласований: {r.steps_done} из {r.steps_total}
                    </div>
                  ) : null}
                </div>
                {!r.my_turn && <ChevronRight size={16} className="text-[var(--text-subtle)] shrink-0" />}
              </Link>
              {r.my_turn && (
                <button
                  onClick={() => void approve([r.id])}
                  disabled={approving.size > 0}
                  title="Согласовать без комментария. Отклонить — в карточке заявки."
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-3 py-2 disabled:opacity-60"
                >
                  {approving.has(r.id) ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                  <span className="hidden sm:inline">Согласовать</span>
                </button>
              )}
            </div>
            );
          })}
        </div>
      )}

      {creating && meta && (
        <CreateModal
          meta={meta}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            void loadRows();
            void loadMeta();
          }}
        />
      )}
      {routeOpen && meta && (
        <RouteModal
          meta={meta}
          onClose={() => {
            setRouteOpen(false);
            void loadMeta();
          }}
        />
      )}
    </div>
  );
}

// ─── Новая заявка ─────────────────────────────────────────────────────────

function CreateModal({
  meta,
  onClose,
  onSaved,
}: {
  meta: CrmMeta;
  onClose: () => void;
  onSaved: () => void;
}) {
  const router = useRouter();
  const kinds = meta.kinds.filter((k) => k.can_create);
  const [kind, setKind] = useState(kinds[0]?.key ?? "hire_promoter");
  const [form, setForm] = useState<Partial<HirePayload>>({
    promoter_type: "SMKT",
    channel: meta.channels.length === 1 ? meta.channels[0] : undefined,
  });
  // Отсутствия ведут свою форму: у них нет ни магазина, ни оклада.
  const [leave, setLeave] = useState<Partial<LeavePayload>>({});
  const isLeave = LEAVE_KINDS.includes(kind);
  const isDismissal = kind === "dismissal";
  const [dismissal, setDismissal] = useState<Partial<DismissalPayload>>({ reason: "own" });
  const kindLabel = kinds.find((k) => k.key === kind)?.label ?? "Отсутствие";
  // Документы, выбранные до создания заявки: заливаем сразу после того, как у
  // неё появится id, и только потом отправляем на согласование.
  const [pending, setPending] = useState<{ file: File; kind: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chain = meta.kinds.find((k) => k.key === kind)?.approvers ?? [];

  async function save(submit: boolean) {
    if (isDismissal) {
      if (!dismissal.promoter_id) {
        setError("Выберите промоутера");
        return;
      }
      if (!dismissal.last_day) {
        setError("Укажите последний рабочий день");
        return;
      }
      if (dismissal.reason === "other" && !(dismissal.comment ?? "").trim()) {
        setError("«Другая причина» — опишите её в комментарии");
        return;
      }
    } else if (isLeave) {
      if (!leave.promoter_id) {
        setError("Выберите промоутера");
        return;
      }
      if (!leave.date_from || !leave.date_to) {
        setError("Укажите период: с какого и по какое число");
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
    let createdId: number | null = null;
    try {
      const created = await api<{ id: number }>("/api/crm/requests", {
        method: "POST",
        body: {
          kind,
          payload: isDismissal
            ? { promoter_id: dismissal.promoter_id, last_day: dismissal.last_day,
                reason: dismissal.reason ?? "own", comment: (dismissal.comment ?? "").trim() || null }
            : isLeave ? toLeavePayload(leave) : toHirePayload(form),
          submit: false,
        },
      });
      createdId = created.id;
      for (const p of pending) {
        await uploadCrmFile(created.id, p.file, p.kind);
      }
      if (submit) {
        await api(`/api/crm/requests/${created.id}/submit`, { method: "POST" });
      }
      onSaved();
      router.push(`/app/crm/${created.id}`);
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : String(e);
      // Заявка уже создана, споткнулись на файле или отправке — не теряем её,
      // уводим в карточку, где видно что приложилось и есть кнопка «Отправить».
      if (createdId) {
        setError(`${msg}. Заявка сохранена черновиком №${createdId}.`);
        onSaved();
        router.push(`/app/crm/${createdId}`);
      } else {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Новая заявка" onClose={onClose} wide>
      <form
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          void save(true);
        }}
        className="space-y-4"
      >
        {kinds.length > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {kinds.map((k) => (
              <button
                type="button"
                key={k.key}
                onClick={() => setKind(k.key)}
                className={`rounded-full px-3.5 py-2 text-sm font-medium border ${
                  kind === k.key
                    ? "bg-indigo-500 text-white border-transparent"
                    : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)]"
                }`}
              >
                {k.label}
              </button>
            ))}
          </div>
        )}

        {isDismissal ? (
          <DismissalFields
            value={dismissal}
            onChange={(patch) => setDismissal((f) => ({ ...f, ...patch }))}
          />
        ) : isLeave ? (
          <LeaveFields
            kindLabel={kindLabel}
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

        <div className="space-y-2">
          <div className="text-xs font-medium text-[var(--text-muted)]">
            {isDismissal
              ? "Документы — заявление об увольнении (если есть)"
              : isLeave
              ? "Документы — справка, больничный лист, заявление"
              : "Документы — удостоверение, резюме, справки"}
          </div>
          <FilePicker
            meta={meta}
            onPick={(files, k) =>
              setPending((prev) => [
                ...prev,
                ...files.map((file) => ({ file, kind: k })),
              ])
            }
          />
          {pending.length > 0 && (
            <ul className="space-y-1.5">
              {pending.map((p, i) => (
                <li
                  key={`${p.file.name}-${i}`}
                  className="flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2"
                >
                  <FileText size={15} className="text-[var(--text-subtle)] shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-[var(--text)] truncate">
                      {p.file.name}
                    </div>
                    <div className="text-[11px] text-[var(--text-subtle)]">
                      {meta.file_kinds[p.kind] ?? p.kind} · {fmtSize(p.file.size)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPending((prev) => prev.filter((_, j) => j !== i))
                    }
                    className="p-1.5 rounded text-[var(--text-subtle)] hover:text-rose-300"
                    title="Убрать"
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
          <div className="text-xs font-medium text-[var(--text-muted)] mb-1">
            Маршрут согласования
          </div>
          {chain.length === 0 ? (
            <p className="text-xs text-amber-300">
              Цепочка не настроена — отправить заявку не получится. Попросите
              админа задать согласующих.
            </p>
          ) : (
            <ol className="text-xs text-[var(--text-muted)] space-y-0.5">
              {chain.map((name, i) => (
                <li key={i}>
                  {i + 1}. {name}
                </li>
              ))}
            </ol>
          )}
        </div>

        <ErrorBox msg={error} />
        <FormButtons
          busy={busy}
          label="Отправить на согласование"
          onCancel={onClose}
          secondary={isDismissal ? undefined : { label: "Сохранить черновик", onClick: () => void save(false) }}
        />
      </form>
    </Modal>
  );
}

// ─── Маршрут согласования (админ) ─────────────────────────────────────────

type ApproverOption = {
  user_id: number;
  name: string;
  email: string | null;
  role: string;
};

function RouteModal({ meta, onClose }: { meta: CrmMeta; onClose: () => void }) {
  const [kind, setKind] = useState(meta.kinds[0]?.key ?? "hire_promoter");
  const [chain, setChain] = useState<ApproverOption[]>([]);
  const [options, setOptions] = useState<ApproverOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([
      api<ApproverOption[]>(`/api/crm/approvers?kind=${encodeURIComponent(kind)}`),
      api<ApproverOption[]>("/api/crm/approver-options"),
    ])
      .then(([c, o]) => {
        setChain(c);
        setOptions(o);
        setError(null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, [kind]);

  const free = options.filter((o) => !chain.some((c) => c.user_id === o.user_id));

  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= chain.length) return;
    const next = [...chain];
    [next[i], next[j]] = [next[j], next[i]];
    setChain(next);
    setSaved(false);
  };

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api("/api/crm/approvers", {
        method: "PUT",
        body: { kind, user_ids: chain.map((c) => c.user_id) },
      });
      setSaved(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Маршрут согласования" onClose={onClose}>
      <div className="space-y-4">
        {meta.kinds.length > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {meta.kinds.map((k) => (
              <button
                key={k.key}
                onClick={() => {
                  setKind(k.key);
                  setSaved(false);
                }}
                className={`rounded-full px-3.5 py-2 text-sm font-medium border ${
                  kind === k.key
                    ? "bg-indigo-500 text-white border-transparent"
                    : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)]"
                }`}
              >
                {k.label}
              </button>
            ))}
          </div>
        )}

        <p className="text-xs text-[var(--text-subtle)]">
          Заявка идёт сверху вниз: следующий получает письмо, только когда
          предыдущий согласовал. Изменения действуют на новые заявки — уже
          запущенные идут по своей копии маршрута.
        </p>

        <ol className="space-y-2">
          {chain.length === 0 && (
            <li className="text-sm text-amber-300">
              Цепочка пуста — заявки этого типа отправить нельзя.
            </li>
          )}
          {chain.map((c, i) => (
            <li
              key={c.user_id}
              className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2"
            >
              <span className="w-5 text-xs text-[var(--text-subtle)]">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="text-sm text-[var(--text)] truncate">{c.name}</div>
                <div className="text-[11px] text-[var(--text-subtle)] truncate">
                  {c.email}
                </div>
              </div>
              <button
                onClick={() => move(i, -1)}
                disabled={i === 0}
                className="p-1.5 rounded text-[var(--text-subtle)] hover:text-[var(--text)] disabled:opacity-30"
                title="Выше"
              >
                <ArrowUp size={14} />
              </button>
              <button
                onClick={() => move(i, 1)}
                disabled={i === chain.length - 1}
                className="p-1.5 rounded text-[var(--text-subtle)] hover:text-[var(--text)] disabled:opacity-30"
                title="Ниже"
              >
                <ArrowDown size={14} />
              </button>
              <button
                onClick={() => {
                  setChain(chain.filter((x) => x.user_id !== c.user_id));
                  setSaved(false);
                }}
                className="p-1.5 rounded text-rose-400 hover:text-rose-300"
                title="Убрать"
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ol>

        <select
          value=""
          onChange={(e) => {
            const u = free.find((o) => o.user_id === Number(e.target.value));
            if (u) {
              setChain([...chain, u]);
              setSaved(false);
            }
          }}
          className="block w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-sm text-[var(--text)]"
        >
          <option value="">+ добавить согласующего…</option>
          {free.map((o) => (
            <option key={o.user_id} value={o.user_id}>
              {o.name} {o.email ? `(${o.email})` : ""}
            </option>
          ))}
        </select>

        <ErrorBox msg={error} />
        {saved && (
          <p className="text-sm text-emerald-300">Маршрут сохранён.</p>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
          >
            Закрыть
          </button>
          <button
            onClick={() => void save()}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
          >
            {busy && <Loader2 size={14} className="animate-spin" />}
            Сохранить маршрут
          </button>
        </div>
      </div>
    </Modal>
  );
}
