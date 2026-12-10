"use client";

import { FormEvent, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";

/* Значения списочных полей дублируют белый список в backend/app/api/ir.py —
   при добавлении варианта правим оба места. */

const KINDS = [
  { value: "", label: "— выберите —" },
  { value: "retail", label: "Розничный магазин" },
  { value: "chain", label: "Небольшая сеть" },
  { value: "online", label: "Интернет-магазин" },
  { value: "marketplace", label: "Продавец на маркетплейсе" },
  { value: "distributor", label: "Дистрибьютор / опт" },
  { value: "other", label: "Другое" },
];

const LEGAL_FORMS = [
  { value: "", label: "— выберите —" },
  { value: "too", label: "ТОО" },
  { value: "ip", label: "ИП" },
  { value: "person", label: "Физлицо" },
  { value: "other", label: "Другое" },
];

const FORMATS = [
  { value: "offline", label: "Офлайн-точка" },
  { value: "online", label: "Свой сайт / соцсети" },
  { value: "marketplace", label: "Маркетплейсы (Kaspi, Wildberries…)" },
];

// Ценовые сегменты — шаг 50 000 ₸; значения продублированы в ALLOWED
// (backend/app/api/ir.py).
const SEGMENTS = [
  { value: "lt50", label: "до 50 000 ₸" },
  { value: "50_100", label: "50–100 000 ₸" },
  { value: "100_150", label: "100–150 000 ₸" },
  { value: "150_200", label: "150–200 000 ₸" },
  { value: "200_250", label: "200–250 000 ₸" },
  { value: "250_300", label: "250–300 000 ₸" },
  { value: "300_350", label: "300–350 000 ₸" },
  { value: "350_400", label: "350–400 000 ₸" },
  { value: "gt400", label: "от 400 000 ₸" },
];

const CATEGORIES = [
  { value: "smartphones", label: "Смартфоны" },
  { value: "tablets", label: "Планшеты" },
  { value: "laptops", label: "Ноутбуки" },
  { value: "wearables", label: "Часы и браслеты" },
  { value: "audio", label: "Наушники и аудио" },
  { value: "tv_home", label: "ТВ и техника для дома" },
  { value: "accessories", label: "Аксессуары" },
];

const SUPPLY = [
  { value: "", label: "— выберите —" },
  { value: "distributor", label: "У дистрибьютора" },
  { value: "vendor", label: "Напрямую у вендора" },
  { value: "marketplace", label: "Через маркетплейс" },
  { value: "wholesale", label: "На оптовом рынке" },
  { value: "none", label: "Пока не закупаю" },
];

const VOLUMES = [
  { value: "", label: "Пока неизвестен" },
  { value: "lt50", label: "до 50 заказов" },
  { value: "50_200", label: "50–200 заказов" },
  { value: "200_1000", label: "200–1000 заказов" },
  { value: "gt1000", label: "больше 1000 заказов" },
];

const TURNOVERS = [
  { value: "", label: "Не укажу" },
  { value: "lt5", label: "до 5 млн ₸" },
  { value: "5_20", label: "5–20 млн ₸" },
  { value: "20_50", label: "20–50 млн ₸" },
  { value: "gt50", label: "больше 50 млн ₸" },
];

const CHANNELS = [
  { value: "whatsapp", label: "WhatsApp" },
  { value: "telegram", label: "Telegram" },
  { value: "call", label: "Звонок" },
  { value: "email", label: "Email" },
];

const EMPTY = {
  full_name: "",
  company: "",
  kind: "",
  contact: "",
  cities: "",
  volume: "",
  comment: "",
  legal_form: "",
  company_id_no: "",
  points_count: "",
  brands: "",
  supply: "",
  turnover: "",
  margin: "",
  links: "",
  contact_time: "",
};

const EMPTY_LISTS = {
  formats: [] as string[],
  segments: [] as string[],
  categories: [] as string[],
  contact_channels: [] as string[],
};

const INPUT =
  "block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100";

/** Русские названия полей для сообщения об ошибке валидации. */
const FIELD_NAMES: Record<string, string> = {
  full_name: "ФИО",
  company: "Компания",
  contact: "Email или телефон",
  cities: "Города",
  points_count: "Сколько точек продаж",
  company_id_no: "БИН / ИИН",
  brands: "Бренды",
  margin: "Привычная маржинальность",
  links: "Ссылки",
  contact_time: "Удобное время для связи",
  comment: "Комментарий",
};

/** Из ответа FastAPI 422 достаём имена полей, которые он забраковал. */
function invalidFields(body: unknown): string {
  const detail = (body as { detail?: unknown })?.detail;
  if (!Array.isArray(detail)) return "заполненные данные";
  const names = detail
    .map((d) => {
      const loc = (d as { loc?: unknown[] })?.loc;
      const field = Array.isArray(loc) ? String(loc[loc.length - 1]) : "";
      return FIELD_NAMES[field] ?? field;
    })
    .filter(Boolean);
  return names.length ? Array.from(new Set(names)).join(", ") : "заполненные данные";
}

export default function IrLandingPage() {
  const [form, setForm] = useState({ ...EMPTY });
  const [lists, setLists] = useState({ ...EMPTY_LISTS });
  // Honeypot: поле скрыто от людей, боты его заполняют.
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const set = (k: keyof typeof EMPTY) => (v: string) =>
    setForm((prev) => ({ ...prev, [k]: v }));

  const toggle = (k: keyof typeof EMPTY_LISTS, v: string) =>
    setLists((prev) => ({
      ...prev,
      [k]: prev[k].includes(v) ? prev[k].filter((x) => x !== v) : [...prev[k], v],
    }));

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/ir/leads", {
        method: "POST",
        body: {
          ...form,
          points_count: form.points_count ? Number(form.points_count) : null,
          ...lists,
          website,
          source: typeof window === "undefined" ? null : window.location.href,
        },
      });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError("Слишком много заявок с этого адреса. Попробуйте позже.");
      } else if (err instanceof ApiError && err.status === 422) {
        setError(`Проверьте поля: ${invalidFields(err.body)}.`);
      } else {
        setError(
          "Не удалось отправить заявку. Попробуйте ещё раз или напишите нам на privacy@pvz.kz.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl px-5 py-12 sm:py-16">
      <header className="mb-10">
        <div className="mb-6 inline-flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white">
            IR
          </div>
          <span className="text-sm font-semibold tracking-tight">
            Independent Retail
          </span>
        </div>
        <p className="mt-3 text-slate-600">
          Анкета предназначена для независимых магазинов, розничных сетей и
          онлайн-продавцов, заинтересованных в сотрудничестве. Поля, отмеченные
          звёздочкой, обязательны для заполнения; остальные сведения указываются по
          усмотрению заявителя и используются для подготовки коммерческого
          предложения.
        </p>
      </header>

      {done ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-8 text-center">
          <CheckCircle2 className="mx-auto mb-3 text-emerald-600" size={32} />
          <h2 className="text-lg font-semibold">Заявка отправлена</h2>
          <p className="mt-2 text-slate-600">
            Мы рассмотрим её и, если ваш профиль подойдёт под текущие условия
            сотрудничества, свяжемся с вами по указанному контакту.
          </p>
          <button
            type="button"
            onClick={() => {
              setForm({ ...EMPTY });
              setLists({ ...EMPTY_LISTS });
              setDone(false);
            }}
            className="mt-6 text-sm font-medium text-blue-700 hover:underline"
          >
            Отправить ещё одну заявку
          </button>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          <Section title="Контакты" subtitle="Данные для обратной связи по заявке">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="ФИО" required>
                <input
                  required
                  minLength={2}
                  maxLength={255}
                  value={form.full_name}
                  onChange={(e) => set("full_name")(e.target.value)}
                  placeholder="Иванов Иван"
                  className={INPUT}
                />
              </Field>
              <Field label="Email или телефон" required>
                <input
                  required
                  minLength={3}
                  maxLength={255}
                  value={form.contact}
                  onChange={(e) => set("contact")(e.target.value)}
                  placeholder="+7 … или mail@company.kz"
                  className={INPUT}
                />
              </Field>
            </div>
            <Field label="Как удобнее связаться">
              <Chips
                options={CHANNELS}
                selected={lists.contact_channels}
                onToggle={(v) => toggle("contact_channels", v)}
              />
            </Field>
            <Field label="Удобное время для связи">
              <input
                maxLength={100}
                value={form.contact_time}
                onChange={(e) => set("contact_time")(e.target.value)}
                placeholder="Например: будни, 10:00–18:00"
                className={INPUT}
              />
            </Field>
          </Section>

          <Section title="О компании">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Компания" required>
                <input
                  required
                  minLength={2}
                  maxLength={255}
                  value={form.company}
                  onChange={(e) => set("company")(e.target.value)}
                  placeholder="ТОО «Мой магазин»"
                  className={INPUT}
                />
              </Field>
              <Field label="Кто вы">
                <select
                  value={form.kind}
                  onChange={(e) => set("kind")(e.target.value)}
                  className={INPUT}
                >
                  {KINDS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Форма собственности">
                <select
                  value={form.legal_form}
                  onChange={(e) => set("legal_form")(e.target.value)}
                  className={INPUT}
                >
                  {LEGAL_FORMS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="БИН / ИИН">
                <input
                  maxLength={32}
                  inputMode="numeric"
                  value={form.company_id_no}
                  onChange={(e) => set("company_id_no")(e.target.value)}
                  placeholder="Если готовы указать сразу"
                  className={INPUT}
                />
              </Field>
              <Field label="Города">
                <input
                  maxLength={255}
                  value={form.cities}
                  onChange={(e) => set("cities")(e.target.value)}
                  placeholder="Алматы, Астана…"
                  className={INPUT}
                />
              </Field>
              <Field label="Сколько точек продаж">
                <input
                  type="number"
                  min={0}
                  max={100000}
                  value={form.points_count}
                  onChange={(e) => set("points_count")(e.target.value)}
                  placeholder="Например: 3"
                  className={INPUT}
                />
              </Field>
            </div>
            <Field label="Где продаёте">
              <Chips
                options={FORMATS}
                selected={lists.formats}
                onToggle={(v) => toggle("formats", v)}
              />
            </Field>
            <Field label="Сайт, Instagram, магазин на Kaspi">
              <input
                maxLength={500}
                value={form.links}
                onChange={(e) => set("links")(e.target.value)}
                placeholder="Ссылки через запятую"
                className={INPUT}
              />
            </Field>
          </Section>

          <Section
            title="Что продаёте"
            subtitle="Поможет подобрать ассортимент и условия"
          >
            <Field label="Любимый ценовой сегмент">
              <Chips
                options={SEGMENTS}
                selected={lists.segments}
                onToggle={(v) => toggle("segments", v)}
              />
            </Field>
            <Field label="Категории товаров">
              <Chips
                options={CATEGORIES}
                selected={lists.categories}
                onToggle={(v) => toggle("categories", v)}
              />
            </Field>
            <Field label="С какими брендами уже работаете">
              <input
                maxLength={500}
                value={form.brands}
                onChange={(e) => set("brands")(e.target.value)}
                placeholder="Samsung, Xiaomi, Apple…"
                className={INPUT}
              />
            </Field>
          </Section>

          <Section title="Как работаете">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Где закупаете сейчас">
                <select
                  value={form.supply}
                  onChange={(e) => set("supply")(e.target.value)}
                  className={INPUT}
                >
                  {SUPPLY.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Объём заказов в месяц">
                <select
                  value={form.volume}
                  onChange={(e) => set("volume")(e.target.value)}
                  className={INPUT}
                >
                  {VOLUMES.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Оборот в месяц">
                <select
                  value={form.turnover}
                  onChange={(e) => set("turnover")(e.target.value)}
                  className={INPUT}
                >
                  {TURNOVERS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Привычная маржинальность">
                <input
                  maxLength={32}
                  value={form.margin}
                  onChange={(e) => set("margin")(e.target.value)}
                  placeholder="Например: 12 % или 10–15 %"
                  className={INPUT}
                />
              </Field>
            </div>
            <Field label="Комментарий">
              <textarea
                rows={4}
                maxLength={4000}
                value={form.comment}
                onChange={(e) => set("comment")(e.target.value)}
                placeholder="Расскажите о вашем потоке, формате приёмки или задайте вопрос"
                className={`${INPUT} resize-y`}
              />
            </Field>
          </Section>

          <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              className="hidden"
            />

            {error && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60"
            >
              {busy && <Loader2 size={16} className="animate-spin" />}
              Отправить заявку
            </button>
          </div>
        </form>
      )}
    </main>
  );
}

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div>
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

/** Мультивыбор «таблетками»: на телефоне попасть проще, чем в чекбоксы. */
function Chips({
  options,
  selected,
  onToggle,
}: {
  options: { value: string; label: string }[];
  selected: string[];
  onToggle: (v: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = selected.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(o.value)}
            className={`rounded-full border px-3.5 py-1.5 text-sm transition ${
              on
                ? "border-blue-600 bg-blue-50 text-blue-700"
                : "border-slate-300 bg-white text-slate-700 hover:border-slate-400"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-slate-700">
        {label}
        {required && <span className="text-red-500"> *</span>}
      </span>
      {children}
    </label>
  );
}
