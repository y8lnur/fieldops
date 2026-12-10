"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { DownloadButton } from "@/components/DownloadButton";
import { downloadXlsx } from "@/lib/exportXlsx";

type Lead = {
  id: number;
  full_name: string;
  company: string;
  kind: string | null;
  contact: string;
  cities: string | null;
  volume: string | null;
  comment: string | null;
  legal_form: string | null;
  company_id_no: string | null;
  points_count: number | null;
  formats: string[] | null;
  segments: string[] | null;
  categories: string[] | null;
  contact_channels: string[] | null;
  brands: string | null;
  supply: string | null;
  turnover: string | null;
  margin: string | null;
  links: string | null;
  contact_time: string | null;
  status: string;
  manager_note: string | null;
  source: string | null;
  ip: string | null;
  created_at: string;
};

const STATUSES: { value: string; label: string }[] = [
  { value: "new", label: "Новая" },
  { value: "in_progress", label: "В работе" },
  { value: "done", label: "Закрыта" },
  { value: "rejected", label: "Отказ" },
];

const KIND_LABELS: Record<string, string> = {
  retail: "Розничный магазин",
  chain: "Небольшая сеть",
  online: "Интернет-магазин",
  marketplace: "Маркетплейс",
  distributor: "Дистрибьютор / опт",
  other: "Другое",
};

const VOLUME_LABELS: Record<string, string> = {
  lt50: "до 50",
  "50_200": "50–200",
  "200_1000": "200–1000",
  gt1000: "1000+",
};

const LEGAL_LABELS: Record<string, string> = {
  too: "ТОО",
  ip: "ИП",
  person: "Физлицо",
  other: "Другое",
};

const FORMAT_LABELS: Record<string, string> = {
  offline: "Офлайн",
  online: "Свой сайт / соцсети",
  marketplace: "Маркетплейсы",
};

const SEGMENT_LABELS: Record<string, string> = {
  lt50: "до 50к",
  "50_100": "50–100к",
  "100_150": "100–150к",
  "150_200": "150–200к",
  "200_250": "200–250к",
  "250_300": "250–300к",
  "300_350": "300–350к",
  "350_400": "350–400к",
  gt400: "400к+",
};

const CATEGORY_LABELS: Record<string, string> = {
  smartphones: "Смартфоны",
  tablets: "Планшеты",
  laptops: "Ноутбуки",
  wearables: "Часы и браслеты",
  audio: "Аудио",
  tv_home: "ТВ и дом",
  accessories: "Аксессуары",
};

const CHANNEL_LABELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  call: "Звонок",
  email: "Email",
};

const SUPPLY_LABELS: Record<string, string> = {
  distributor: "У дистрибьютора",
  vendor: "Напрямую у вендора",
  marketplace: "Через маркетплейс",
  wholesale: "Оптовый рынок",
  none: "Пока не закупает",
};

const TURNOVER_LABELS: Record<string, string> = {
  lt5: "до 5 млн ₸",
  "5_20": "5–20 млн ₸",
  "20_50": "20–50 млн ₸",
  gt50: "50+ млн ₸",
};

/** "budget, premium" → "Бюджет, Премиум"; пустой список не показываем. */
function labelList(
  values: string[] | null,
  dict: Record<string, string>,
): string | null {
  if (!values || values.length === 0) return null;
  return values.map((v) => dict[v] ?? v).join(", ");
}

const STATUS_CLASS: Record<string, string> = {
  new: "bg-indigo-500/15 text-indigo-400",
  in_progress: "bg-amber-500/15 text-amber-500",
  done: "bg-emerald-500/15 text-emerald-500",
  rejected: "bg-red-500/15 text-red-400",
};

export default function IrLeadsPage() {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("");
  const [savingId, setSavingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = filter ? `?lead_status=${filter}` : "";
      setLeads(await api<Lead[]>(`/api/ir/leads${qs}`));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  // Excel: ровно те заявки, что показаны (учитывает фильтр по статусу).
  async function exportXlsx() {
    await downloadXlsx<Lead>("ir_leads", "Заявки IR", [
      { header: "ID", value: (x) => x.id },
      { header: "Дата", value: (x) => new Date(x.created_at).toLocaleString("ru-RU") },
      { header: "Статус", value: (x) => STATUSES.find((s) => s.value === x.status)?.label ?? x.status },
      { header: "Компания", value: (x) => x.company },
      { header: "ФИО", value: (x) => x.full_name },
      { header: "Контакт", value: (x) => x.contact },
      { header: "Канал связи", value: (x) => labelList(x.contact_channels, CHANNEL_LABELS) },
      { header: "Удобное время", value: (x) => x.contact_time },
      { header: "Тип бизнеса", value: (x) => (x.kind ? KIND_LABELS[x.kind] ?? x.kind : null) },
      { header: "Форма собственности", value: (x) => (x.legal_form ? LEGAL_LABELS[x.legal_form] ?? x.legal_form : null) },
      { header: "БИН / ИИН", value: (x) => x.company_id_no },
      { header: "Города", value: (x) => x.cities },
      { header: "Точек продаж", value: (x) => x.points_count },
      { header: "Где продаёт", value: (x) => labelList(x.formats, FORMAT_LABELS) },
      { header: "Ссылки", value: (x) => x.links },
      { header: "Ценовой сегмент", value: (x) => labelList(x.segments, SEGMENT_LABELS) },
      { header: "Категории", value: (x) => labelList(x.categories, CATEGORY_LABELS) },
      { header: "Бренды", value: (x) => x.brands },
      { header: "Где закупает", value: (x) => (x.supply ? SUPPLY_LABELS[x.supply] ?? x.supply : null) },
      { header: "Объём заказов", value: (x) => (x.volume ? VOLUME_LABELS[x.volume] ?? x.volume : null) },
      { header: "Оборот", value: (x) => (x.turnover ? TURNOVER_LABELS[x.turnover] ?? x.turnover : null) },
      { header: "Маржинальность", value: (x) => x.margin },
      { header: "Комментарий", value: (x) => x.comment },
      { header: "Заметка менеджера", value: (x) => x.manager_note },
      { header: "Источник", value: (x) => x.source },
      { header: "IP", value: (x) => x.ip },
    ], leads);
  }

  async function patch(lead: Lead, body: Record<string, unknown>) {
    setSavingId(lead.id);
    try {
      const updated = await api<Lead>(`/api/ir/leads/${lead.id}`, {
        method: "PATCH",
        body,
      });
      setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">
          Заявки Independent Retail
        </h1>
        <span className="text-sm text-[var(--text-subtle)]">
          с формы ir.example.com
        </span>
        <div className="ml-auto flex items-center gap-2">
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)]"
          >
            <option value="">Все статусы</option>
            {STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)]"
          >
            <RefreshCw size={14} /> Обновить
          </button>
          <DownloadButton onClick={() => void exportXlsx()} />
        </div>
      </div>

      {error && (
        <p className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-[var(--danger)]">
          {error}
        </p>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-[var(--text-subtle)]">
          <Loader2 size={16} className="animate-spin" /> Загрузка…
        </div>
      ) : leads.length === 0 ? (
        <p className="text-sm text-[var(--text-subtle)]">Заявок пока нет.</p>
      ) : (
        <div className="space-y-3">
          {leads.map((lead) => (
            <div
              key={lead.id}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-medium text-[var(--text)]">{lead.company}</span>
                <span className="text-sm text-[var(--text-muted)]">
                  {lead.full_name}
                </span>
                <span className="text-sm text-[var(--text)]">{lead.contact}</span>
                <span
                  className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                    STATUS_CLASS[lead.status] ?? ""
                  }`}
                >
                  {STATUSES.find((s) => s.value === lead.status)?.label ?? lead.status}
                </span>
                <span className="ml-auto text-xs text-[var(--text-subtle)]">
                  {new Date(lead.created_at).toLocaleString("ru-RU")}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-[var(--text-muted)]">
                {lead.kind && <span>{KIND_LABELS[lead.kind] ?? lead.kind}</span>}
                {lead.legal_form && (
                  <span>{LEGAL_LABELS[lead.legal_form] ?? lead.legal_form}</span>
                )}
                {lead.company_id_no && <span>БИН/ИИН {lead.company_id_no}</span>}
                {lead.cities && <span>Города: {lead.cities}</span>}
                {lead.points_count !== null && <span>Точек: {lead.points_count}</span>}
                {labelList(lead.formats, FORMAT_LABELS) && (
                  <span>Где продаёт: {labelList(lead.formats, FORMAT_LABELS)}</span>
                )}
                {labelList(lead.segments, SEGMENT_LABELS) && (
                  <span>Сегмент: {labelList(lead.segments, SEGMENT_LABELS)}</span>
                )}
                {labelList(lead.categories, CATEGORY_LABELS) && (
                  <span>Категории: {labelList(lead.categories, CATEGORY_LABELS)}</span>
                )}
                {lead.brands && <span>Бренды: {lead.brands}</span>}
                {lead.supply && (
                  <span>Закупка: {SUPPLY_LABELS[lead.supply] ?? lead.supply}</span>
                )}
                {lead.volume && (
                  <span>
                    Объём: {VOLUME_LABELS[lead.volume] ?? lead.volume} заказов/мес
                  </span>
                )}
                {lead.turnover && (
                  <span>
                    Оборот: {TURNOVER_LABELS[lead.turnover] ?? lead.turnover}
                  </span>
                )}
                {lead.margin && <span>Маржа: {lead.margin}</span>}
                {labelList(lead.contact_channels, CHANNEL_LABELS) && (
                  <span>Связь: {labelList(lead.contact_channels, CHANNEL_LABELS)}</span>
                )}
                {lead.contact_time && <span>Время: {lead.contact_time}</span>}
                {lead.links && <span>Ссылки: {lead.links}</span>}
                {lead.ip && <span className="text-[var(--text-subtle)]">IP {lead.ip}</span>}
              </div>

              {lead.comment && (
                <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--text)]">
                  {lead.comment}
                </p>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <select
                  value={lead.status}
                  onChange={(e) => void patch(lead, { status: e.target.value })}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-sm text-[var(--text)]"
                >
                  {STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <input
                  defaultValue={lead.manager_note ?? ""}
                  placeholder="Заметка менеджера"
                  onBlur={(e) => {
                    const v = e.target.value;
                    if (v !== (lead.manager_note ?? "")) {
                      void patch(lead, { manager_note: v });
                    }
                  }}
                  className="min-w-[240px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-sm text-[var(--text)]"
                />
                {savingId === lead.id && (
                  <Loader2 size={14} className="animate-spin text-[var(--text-subtle)]" />
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
