"use client";

// Общие для мини-CRM типы и куски интерфейса: их делят список заявок
// (/app/crm) и карточка заявки (/app/crm/[id]).

import { DISMISS_REASONS } from "@/lib/dismissReasons";
import { useEffect, useRef, useState } from "react";
import { Check, Download, FileText, Loader2, Paperclip, X } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { CHANNEL_COLORS } from "@/lib/channels";

export type KindMeta = {
  key: string;
  label: string;
  can_create: boolean;
  approvers: string[];
};

export type CrmMeta = {
  is_admin: boolean;
  kinds: KindMeta[];
  inbox_count: number;
  channels: string[];
  promoter_types: string[];
  /** Тип документа → подпись: удостоверение / резюме / справка / другое. */
  file_kinds: Record<string, string>;
  max_file_mb: number;
};

export type CrmFile = {
  id: number;
  kind: string;
  kind_label: string;
  original_name: string;
  size_bytes: number;
  uploaded_by_name: string | null;
  uploaded_at: string;
  can_delete: boolean;
};

export type RequestRow = {
  id: number;
  kind: string;
  kind_label: string;
  status: string;
  title: string;
  author_id: number;
  author_name: string;
  channel: string | null;
  region: string | null;
  city: string | null;
  shop_name: string | null;
  waiting_for: string | null;
  my_turn: boolean;
  steps_done: number;
  steps_total: number;
  files_count: number;
  created_at: string;
  submitted_at: string | null;
  decided_at: string | null;
  /** Суть одной строкой: даты / период / часы. */
  brief?: string | null;
  /** С какого момента ждёт текущего согласующего. */
  waiting_since?: string | null;
};

export type StepOut = {
  position: number;
  approver_user_id: number;
  approver_name: string | null;
  status: string;
  is_current: boolean;
  comment: string | null;
  decided_at: string | null;
  decided_by_name: string | null;
};

export type EventOut = {
  id: number;
  kind: string;
  user_name: string | null;
  text: string | null;
  created_at: string;
};

export type RequestDetail = RequestRow & {
  payload: Record<string, unknown>;
  /** Строки «поле — значение» для графиковых заявок и отсутствий. */
  summary?: [string, string][];
  steps: StepOut[];
  events: EventOut[];
  files: CrmFile[];
  result_promoter_id: number | null;
  can_edit: boolean;
  can_submit: boolean;
  can_decide: boolean;
  can_cancel: boolean;
  can_upload: boolean;
  can_return?: boolean;
};

export type ShopOption = {
  id: number;
  name: string;
  channel: string;
  region: string | null;
  city: string | null;
};

export type HirePayload = {
  full_name: string;
  phone: string | null;
  email: string | null;
  iin: string | null;
  birth_date: string | null;
  channel: string;
  promoter_type: string;
  shop_id: number;
  start_date: string;
  weekly_dayoff: number | null;
  work_schedule: string | null;
  salary: number | null;
  comment: string | null;
};

export type PromoterOption = {
  id: number;
  full_name: string;
  channel: string;
  shop_name: string | null;
  region: string | null;
  city: string | null;
};

/** Отпуск / БС / больничный — общая форма, тип задаётся видом заявки. */
export type LeavePayload = {
  promoter_id: number;
  date_from: string;
  date_to: string;
  replacement: string | null;
  comment: string | null;
};

/** Увольнение (23.11.2026): промоутер, последний рабочий день, причина. */
export type DismissalPayload = {
  promoter_id: number;
  last_day: string;
  reason: string;
  comment: string | null;
};

/** Поля заявки на увольнение (раздел «Заявки», РМ/админ). */
export function DismissalFields({
  value,
  onChange,
}: {
  value: Partial<DismissalPayload>;
  onChange: (patch: Partial<DismissalPayload>) => void;
}) {
  return (
    <div className="space-y-4">
      <Field label="Промоутер">
        <PromoterPicker
          value={value.promoter_id ?? null}
          onChange={(id) => onChange({ promoter_id: id ?? undefined })}
        />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Последний рабочий день">
          <input
            type="date"
            value={value.last_day ?? ""}
            onChange={(e) => onChange({ last_day: e.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="Причина">
          <select
            value={value.reason ?? "own"}
            onChange={(e) => onChange({ reason: e.target.value })}
            className={inputCls}
          >
            {DISMISS_REASONS.map((r) => (
              <option key={r.key} value={r.key}>{r.label}</option>
            ))}
          </select>
        </Field>
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        После согласования, на следующий день после последнего рабочего дня, промоутер увольняется
        автоматически: убирается из активных, магазин освобождается, вход в приложение закрывается.
        Заявление приложите, если оно есть.
      </p>
      <Field label="Комментарий">
        <textarea
          value={value.comment ?? ""}
          onChange={(e) => onChange({ comment: e.target.value })}
          rows={3}
          className={inputCls}
        />
      </Field>
    </div>
  );
}

/** Типы заявок об отсутствии: у них форма LeaveFields, а не HireFields. */
export const LEAVE_KINDS = ["vacation", "unpaid_leave", "sick_leave"];
/** Подаёт сам промоутер в приложении: перенос выходного, смена графика. */
export const SCHEDULE_KINDS = ["day_off_change", "schedule_change"];
/** Отпуск / БС / больничный сотрудника (БА подаёт сам в /app/my-requests). */
export const STAFF_KINDS = ["staff_vacation", "staff_unpaid_leave", "staff_sick_leave"];

export const DOW = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export const STATUS: Record<string, { label: string; cls: string }> = {
  draft: {
    label: "Черновик",
    cls: "bg-[var(--surface-3)] text-[var(--text-muted)] border-[var(--border)]",
  },
  pending: {
    label: "На согласовании",
    cls: "bg-amber-500/10 text-amber-300 border-amber-500/30",
  },
  approved: {
    label: "Согласована",
    cls: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  },
  rejected: {
    label: "Отклонена",
    cls: "bg-rose-500/10 text-rose-300 border-rose-500/30",
  },
  cancelled: {
    label: "Отозвана",
    cls: "bg-[var(--surface-3)] text-[var(--text-subtle)] border-[var(--border)]",
  },
};

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, cls: "border-[var(--border)]" };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${s.cls}`}
    >
      {s.label}
    </span>
  );
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** «ждёт 5 ч» / «ждёт 2 дн.»; late — дольше суток (подсвечиваем). */
export function waitingText(iso: string | null | undefined): { text: string; late: boolean } | null {
  if (!iso) return null;
  const h = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 3600000));
  return { text: h < 1 ? "ждёт меньше часа" : h < 48 ? `ждёт ${h} ч` : `ждёт ${Math.floor(h / 24)} дн.`, late: h >= 24 };
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export function fmtMoney(v: unknown): string {
  const n = typeof v === "number" ? v : Number(v);
  if (!v && v !== 0) return "—";
  if (Number.isNaN(n)) return String(v);
  return `${n.toLocaleString("ru-RU")} ₸`;
}

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

/** Тот же список, что ALLOWED_FILE_EXT на бэке — держать в синхроне. */
export const FILE_ACCEPT =
  ".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx,.odt,.rtf,.txt";

export function uploadCrmFile(
  requestId: number,
  file: File,
  kind: string,
): Promise<RequestDetail> {
  const form = new FormData();
  form.append("file", file);
  form.append("kind", kind);
  return apiForm<RequestDetail>(`/api/crm/requests/${requestId}/files`, form);
}

/** Выбор типа документа + сам файл. Возвращает выбранное наверх, показ списка —
 *  на вызывающем: в форме создания файлы копятся до появления заявки, в
 *  карточке уходят на сервер сразу. */
export function FilePicker({
  meta,
  busy,
  onPick,
}: {
  meta: CrmMeta;
  busy?: boolean;
  onPick: (files: File[], kind: string) => void;
}) {
  const kinds = Object.entries(meta.file_kinds);
  const [kind, setKind] = useState(kinds[0]?.[0] ?? "other");
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={kind}
        onChange={(e) => setKind(e.target.value)}
        className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]"
      >
        {kinds.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={FILE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length) onPick(picked, kind);
          e.target.value = ""; // чтобы тот же файл можно было выбрать повторно
        }}
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
        className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-60"
      >
        {busy ? (
          <Loader2 size={14} className="animate-spin" />
        ) : (
          <Paperclip size={14} />
        )}
        Прикрепить файл
      </button>
      <span className="text-[11px] text-[var(--text-subtle)]">
        pdf, фото, doc/docx · до {meta.max_file_mb} МБ
      </span>
    </div>
  );
}

/** Список приложенных документов: скачать / удалить. */
export function FileList({
  requestId,
  files,
  onDelete,
}: {
  requestId: number;
  files: CrmFile[];
  onDelete?: (fileId: number) => void;
}) {
  if (files.length === 0) {
    return (
      <p className="text-xs text-[var(--text-subtle)]">Документов пока нет.</p>
    );
  }
  return (
    <ul className="space-y-1.5">
      {files.map((f) => (
        <li
          key={f.id}
          className="flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2"
        >
          <FileText size={15} className="text-[var(--text-subtle)] shrink-0" />
          <div className="min-w-0 flex-1">
            <a
              href={`/api/crm/requests/${requestId}/files/${f.id}`}
              target="_blank"
              rel="noreferrer"
              className="text-sm text-[var(--text)] hover:text-indigo-300 truncate block"
            >
              {f.original_name}
            </a>
            <div className="text-[11px] text-[var(--text-subtle)] truncate">
              {f.kind_label} · {fmtSize(f.size_bytes)}
              {f.uploaded_by_name ? ` · ${f.uploaded_by_name}` : ""}
            </div>
          </div>
          <a
            href={`/api/crm/requests/${requestId}/files/${f.id}?download=1`}
            title="Скачать"
            className="p-1.5 rounded text-[var(--text-subtle)] hover:text-indigo-300"
          >
            <Download size={14} />
          </a>
          {onDelete && f.can_delete && (
            <button
              type="button"
              onClick={() => onDelete(f.id)}
              className="p-1.5 rounded text-[var(--text-subtle)] hover:text-rose-300"
              title="Удалить"
            >
              <X size={14} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export const inputCls =
  "block w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-base text-[var(--text)]";

export function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
        {label}
      </span>
      {children}
    </label>
  );
}

export function ErrorBox({ msg }: { msg: string | null }) {
  if (!msg) return null;
  return (
    <p className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
      {msg}
    </p>
  );
}

export function Modal({
  title,
  onClose,
  wide,
  children,
}: {
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        className={`relative w-full ${wide ? "max-w-2xl" : "max-w-lg"} max-h-[92vh] overflow-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl shadow-black/60`}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <h2 className="text-base font-semibold text-[var(--text)]">{title}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
          >
            <X size={16} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function FormButtons({
  busy,
  label,
  onCancel,
  secondary,
}: {
  busy: boolean;
  label: string;
  onCancel: () => void;
  secondary?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
      <button
        type="button"
        onClick={onCancel}
        className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
      >
        Отмена
      </button>
      {secondary && (
        <button
          type="button"
          disabled={busy}
          onClick={secondary.onClick}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-60"
        >
          {secondary.label}
        </button>
      )}
      <button
        type="submit"
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
        {label}
      </button>
    </div>
  );
}

export function Pills({
  options,
  value,
  onChange,
  colorMap,
}: {
  options: string[];
  value: string | null;
  onChange: (v: string) => void;
  colorMap?: Record<string, string>;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => {
        const active = value === opt;
        return (
          <button
            type="button"
            key={opt}
            onClick={() => onChange(opt)}
            className={`rounded-full px-3.5 py-2 text-sm font-medium border transition ${
              active
                ? "text-neutral-900 border-transparent"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
            style={
              active
                ? { backgroundColor: colorMap?.[opt] ?? "#e6e8eb" }
                : undefined
            }
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}

/** Селект магазина в скоупе автора заявки (те же правила, что в promoter-mgmt). */
export function ShopPicker({
  channel,
  value,
  onChange,
}: {
  channel: string | null;
  value: number | null;
  onChange: (id: number | null) => void;
}) {
  const [shops, setShops] = useState<ShopOption[]>([]);
  // Для какого канала список уже загружен — из этого выводим «загрузка…»,
  // не трогая состояние синхронно в эффекте.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!channel) return;
    let cancelled = false;
    api<ShopOption[]>(`/api/crm/shops?channel=${encodeURIComponent(channel)}`)
      .then((r) => {
        if (!cancelled) setShops(r);
      })
      .catch(() => {
        if (!cancelled) setShops([]);
      })
      .finally(() => {
        if (!cancelled) setLoadedFor(channel);
      });
    return () => {
      cancelled = true;
    };
  }, [channel]);

  const loading = !!channel && loadedFor !== channel;
  const list = channel ? shops.filter((s) => s.channel === channel) : [];
  const selected = list.find((s) => s.id === value) ?? null;
  const labelOf = (s: ShopOption) => (s.city ? `${s.name} · ${s.city}` : s.name);
  const ql = query.trim().toLowerCase();
  const filtered = ql
    ? list.filter(
        (s) =>
          s.name.toLowerCase().includes(ql) ||
          (s.city ?? "").toLowerCase().includes(ql),
      )
    : list;

  const placeholder = !channel
    ? "сначала выберите канал"
    : loading
      ? "загрузка…"
      : list.length === 0
        ? "нет магазинов в вашем скоупе"
        : "поиск по названию…";

  return (
    <div className="relative">
      <input
        type="text"
        inputMode="search"
        disabled={!channel || loading}
        value={open ? query : selected ? labelOf(selected) : ""}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onFocus={() => {
          setOpen(true);
          setQuery("");
        }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        placeholder={placeholder}
        className={`${inputCls} disabled:opacity-60`}
      />
      {value != null && !open && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--text-subtle)] hover:text-[var(--text)]"
          title="Очистить"
        >
          <X size={15} />
        </button>
      )}
      {open && channel && (
        <ul className="absolute z-20 mt-1 w-full max-h-64 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-xl shadow-black/40">
          {filtered.length === 0 ? (
            <li className="px-3 py-2.5 text-sm text-[var(--text-subtle)]">
              Ничего не найдено
            </li>
          ) : (
            filtered.slice(0, 200).map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChange(s.id);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2.5 text-base hover:bg-[var(--surface-2)] ${
                    s.id === value ? "text-indigo-300" : "text-[var(--text)]"
                  }`}
                >
                  {s.name}
                  {s.city && (
                    <span className="text-[var(--text-subtle)] text-sm">
                      {" · "}
                      {s.city}
                    </span>
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

/** Выбор промоутера для заявки об отсутствии. Список — только свой скоуп. */
export function PromoterPicker({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (id: number | null, p: PromoterOption | null) => void;
}) {
  const [people, setPeople] = useState<PromoterOption[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<PromoterOption[]>("/api/crm/promoters")
      .then((r) => {
        if (!cancelled) setPeople(r);
      })
      .catch(() => {
        if (!cancelled) setPeople([]);
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selected = people.find((p) => p.id === value) ?? null;
  const labelOf = (p: PromoterOption) =>
    p.shop_name ? `${p.full_name} · ${p.shop_name}` : p.full_name;
  const ql = query.trim().toLowerCase();
  const filtered = ql
    ? people.filter(
        (p) =>
          p.full_name.toLowerCase().includes(ql) ||
          (p.shop_name ?? "").toLowerCase().includes(ql),
      )
    : people;

  const placeholder = !loaded
    ? "загрузка…"
    : people.length === 0
      ? "нет промоутеров в вашем скоупе"
      : "поиск по ФИО или магазину…";

  return (
    <div className="relative">
      <input
        type="text"
        inputMode="search"
        disabled={!loaded}
        value={open ? query : selected ? labelOf(selected) : ""}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onFocus={() => {
          setOpen(true);
          setQuery("");
        }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        placeholder={placeholder}
        className={`${inputCls} disabled:opacity-60`}
      />
      {value != null && !open && (
        <button
          type="button"
          onClick={() => onChange(null, null)}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--text-subtle)] hover:text-[var(--text)]"
          title="Очистить"
        >
          <X size={15} />
        </button>
      )}
      {open && (
        <ul className="absolute z-20 mt-1 w-full max-h-64 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-xl shadow-black/40">
          {filtered.length === 0 ? (
            <li className="px-3 py-2.5 text-sm text-[var(--text-subtle)]">
              Ничего не найдено
            </li>
          ) : (
            filtered.slice(0, 200).map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChange(p.id, p);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2.5 text-base hover:bg-[var(--surface-2)] ${
                    p.id === value ? "text-indigo-300" : "text-[var(--text)]"
                  }`}
                >
                  {p.full_name}
                  {p.shop_name && (
                    <span className="text-[var(--text-subtle)] text-sm">
                      {" · "}
                      {p.shop_name}
                    </span>
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

/** Сколько дней в периоде включительно. 0, если даты не заданы или перепутаны. */
export function leaveDays(from: string | null | undefined, to: string | null | undefined): number {
  if (!from || !to) return 0;
  const a = new Date(from);
  const b = new Date(to);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000) + 1;
}

/** Поля заявки об отсутствии: кто, с какого по какое, кто подменит. */
export function LeaveFields({
  kindLabel,
  value,
  onChange,
}: {
  kindLabel: string;
  value: Partial<LeavePayload>;
  onChange: (patch: Partial<LeavePayload>) => void;
}) {
  const days = leaveDays(value.date_from, value.date_to);
  const badDates =
    !!value.date_from && !!value.date_to && days === 0;

  return (
    <div className="space-y-4">
      <Field label="Промоутер">
        <PromoterPicker
          value={value.promoter_id ?? null}
          onChange={(id) => onChange({ promoter_id: id ?? undefined })}
        />
      </Field>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="С какого числа">
          <input
            type="date"
            value={value.date_from ?? ""}
            onChange={(e) => onChange({ date_from: e.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="По какое включительно">
          <input
            type="date"
            value={value.date_to ?? ""}
            onChange={(e) => onChange({ date_to: e.target.value })}
            className={inputCls}
          />
        </Field>
      </div>

      {days > 0 && (
        <p className="text-xs text-[var(--text-muted)]">
          {kindLabel} на <b>{days}</b>{" "}
          {days === 1 ? "день" : days < 5 ? "дня" : "дней"}. После согласования
          эти дни закрасятся в табеле.
        </p>
      )}
      {badDates && (
        <p className="text-xs text-rose-300">
          Дата окончания раньше даты начала.
        </p>
      )}

      <Field label="Кто подменяет">
        <input
          type="text"
          value={value.replacement ?? ""}
          onChange={(e) => onChange({ replacement: e.target.value })}
          placeholder="ФИО или «магазин без промоутера»"
          className={inputCls}
        />
      </Field>

      <Field label="Комментарий">
        <textarea
          value={value.comment ?? ""}
          onChange={(e) => onChange({ comment: e.target.value })}
          rows={3}
          className={inputCls}
        />
      </Field>
    </div>
  );
}

export function toLeavePayload(v: Partial<LeavePayload>): Record<string, unknown> {
  const s = (x: string | null | undefined) => {
    const t = (x ?? "").trim();
    return t === "" ? null : t;
  };
  return {
    promoter_id: v.promoter_id,
    date_from: v.date_from,
    date_to: v.date_to,
    replacement: s(v.replacement),
    comment: s(v.comment),
  };
}

/** Поля карточки кандидата. Используется и при создании, и при правке черновика. */
export function HireFields({
  meta,
  value,
  onChange,
}: {
  meta: CrmMeta;
  value: Partial<HirePayload>;
  onChange: (patch: Partial<HirePayload>) => void;
}) {
  return (
    <>
      {/* maxLength держим в синхроне с лимитами HirePromoterPayload на бэке —
          иначе форма молча отправит слишком длинное значение и словит 422. */}
      <Field label="ФИО кандидата">
        <input
          required
          minLength={2}
          maxLength={255}
          value={value.full_name ?? ""}
          onChange={(e) => onChange({ full_name: e.target.value })}
          className={inputCls}
          placeholder="Имя Фамилия"
        />
      </Field>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Телефон">
          <input
            value={value.phone ?? ""}
            maxLength={20}
            onChange={(e) => onChange({ phone: e.target.value })}
            className={inputCls}
            placeholder="+7…"
          />
        </Field>
        <Field label="Email">
          <input
            value={value.email ?? ""}
            maxLength={255}
            onChange={(e) => onChange({ email: e.target.value })}
            className={inputCls}
            placeholder="необязательно"
          />
        </Field>
      </div>
      <Field label="Дата рождения — для поздравления в ленте">
        <input
          required
          type="date"
          min="1950-01-01"
          max={new Date().toISOString().slice(0, 10)}
          value={value.birth_date ?? ""}
          onChange={(e) => onChange({ birth_date: e.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="ИИН">
        <input
          value={value.iin ?? ""}
          onChange={(e) => onChange({ iin: e.target.value })}
          className={inputCls}
          maxLength={12}
          placeholder="12 цифр, необязательно"
        />
      </Field>
      <Field label="Канал">
        <Pills
          options={meta.channels}
          value={value.channel ?? null}
          onChange={(v) => onChange({ channel: v, shop_id: undefined })}
          colorMap={CHANNEL_COLORS}
        />
      </Field>
      <Field label="Тип">
        <Pills
          options={meta.promoter_types}
          value={value.promoter_type ?? "SMKT"}
          onChange={(v) => onChange({ promoter_type: v })}
        />
      </Field>
      <Field label="Магазин">
        <ShopPicker
          channel={value.channel ?? null}
          value={value.shop_id ?? null}
          onChange={(id) => onChange({ shop_id: id ?? undefined })}
        />
      </Field>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Дата выхода">
          <input
            required
            type="date"
            value={value.start_date ?? ""}
            onChange={(e) => onChange({ start_date: e.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="Выходной день">
          <select
            value={value.weekly_dayoff ?? ""}
            onChange={(e) =>
              onChange({
                weekly_dayoff: e.target.value === "" ? null : Number(e.target.value),
              })
            }
            className={inputCls}
          >
            <option value="">—</option>
            {DOW.map((d, i) => (
              <option key={i} value={i}>
                {d}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="График работы">
          <input
            value={value.work_schedule ?? ""}
            maxLength={255}
            onChange={(e) => onChange({ work_schedule: e.target.value })}
            className={inputCls}
            placeholder="5/2, 10:00–22:00"
          />
        </Field>
        <Field label="Оклад, ₸">
          <input
            type="number"
            min={0}
            step={1000}
            value={value.salary ?? ""}
            onChange={(e) =>
              onChange({
                salary: e.target.value === "" ? null : Number(e.target.value),
              })
            }
            className={inputCls}
            placeholder="250000"
          />
        </Field>
      </div>
      <Field label="Комментарий для согласующих">
        <textarea
          value={value.comment ?? ""}
          onChange={(e) => onChange({ comment: e.target.value })}
          className={`${inputCls} min-h-[72px]`}
          placeholder="Опыт, причина найма, замена кого-то…"
        />
      </Field>
    </>
  );
}

/** Приводит форму к payload'у API (пустые строки → null). */
export function toHirePayload(v: Partial<HirePayload>): Record<string, unknown> {
  const s = (x: string | null | undefined) => {
    const t = (x ?? "").trim();
    return t === "" ? null : t;
  };
  return {
    full_name: (v.full_name ?? "").trim(),
    phone: s(v.phone),
    email: s(v.email),
    iin: s(v.iin),
    birth_date: v.birth_date || null,
    channel: v.channel,
    promoter_type: v.promoter_type ?? "SMKT",
    shop_id: v.shop_id,
    start_date: v.start_date,
    weekly_dayoff: v.weekly_dayoff ?? null,
    work_schedule: s(v.work_schedule),
    salary: v.salary ?? null,
    comment: s(v.comment),
  };
}
