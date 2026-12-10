"use client";

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { Eye, MonitorSmartphone, Plus, Printer, QrCode, Search, Trash2, Upload, X } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { MultiSelect } from "@/components/MultiSelect";
import { WallsTab } from "@/components/ShowcaseWalls";

/* ── Типы ─────────────────────────────────────────────────────────────── */

type Kind = "video" | "image" | "price" | "promo";
type Status = "draft" | "published" | "archived";
type Targets = { channels?: string[]; regions?: string[]; cities?: string[]; shop_ids?: string[]; models?: string[] };
type ChPrice = { price: number | null; old_price: number | null };
type Card = {
  id: number; kind: Kind; title: string; heading: string | null; body: string | null;
  price: number | null; old_price: number | null; price_note: string | null;
  channel_prices: Record<string, ChPrice>; file_id: number | null;
  file: { id: number; name: string; kind: string; size: number; url: string } | null;
  duration_s: number; starts_on: string | null; ends_on: string | null; position: number; status: Status;
  targets: Targets; kk: { heading: string | null; body: string | null; price_note: string | null };
  bg: string[]; // цвета фона «Цены»/«Акции»; пусто — фирменный градиент
  style: TextStyle; // оформление текста (с 0.4.3); пусто — как раньше
  media: MediaStyle; // как вписать ролик/картинку в экран (с 0.5.2); пусто — как раньше
  repeat: number; // сколько раз подряд за один круг (с 0.5.3)
  stats_7d?: { shows: number; seconds: number; shops: number } | null; // показы за 7 дней (с 0.3.3)
};
type Font = "sans" | "condensed" | "serif" | "mono" | "light" | "black";
type TextStyle = {
  font?: Font; align?: "left" | "center" | "right"; valign?: "top" | "center" | "bottom";
  heading_size?: number; body_size?: number; price_size?: number;
  color?: string; price_color?: string; note_color?: string;
  upper?: boolean; italic?: boolean; shade?: number;
};
/** Размеры по умолчанию — как в приложении (sp). */
const SIZE_DEF = { heading_size: 44, body_size: 22, price_size: 60 } as const;
const FONTS: { k: Font; name: string; css: CSSProperties }[] = [
  { k: "sans", name: "Обычный", css: {} },
  { k: "condensed", name: "Узкий", css: { fontFamily: "'Roboto Condensed','Arial Narrow',sans-serif", fontStretch: "condensed" } },
  { k: "light", name: "Тонкий", css: { fontWeight: 300 } },
  { k: "black", name: "Жирный", css: { fontWeight: 900 } },
  { k: "serif", name: "С засечками", css: { fontFamily: "Georgia,'Noto Serif',serif" } },
  { k: "mono", name: "Моно", css: { fontFamily: "'Roboto Mono',monospace" } },
];
type MediaStyle = { fit?: "cover" | "contain" | "stretch"; ax?: number; ay?: number; zoom?: number; bg?: string };
/** CSS-вид ролика/картинки по настройкам — так же считает приложение (Fit.kt). */
function mediaCss(kind: Kind, m: MediaStyle | undefined): CSSProperties {
  const has = m && Object.keys(m).length > 0;
  const fit = has ? (m!.fit ?? "cover") : kind === "video" ? "contain" : "cover";
  const ax = (m?.ax ?? 0.5) * 100, ay = (m?.ay ?? 0.5) * 100;
  const z = (m?.zoom ?? 100) / 100;
  return {
    objectFit: fit === "stretch" ? "fill" : fit, objectPosition: `${ax}% ${ay}%`,
    transform: z !== 1 ? `scale(${z})` : undefined, transformOrigin: `${ax}% ${ay}%`,
    background: m?.bg ?? "#000",
  };
}
type Options = { channels: string[]; regions: string[]; cities: string[]; models: string[] };
type Shop = { id: number; name: string; channel: string; region: string | null; city: string | null };
type Device = {
  id: number; shop_id: number | null; shop: string | null; channel: string | null; city: string | null;
  model: string | null; android_model: string | null; device_name?: string | null; app_version: string | null; label: string | null;
  is_active: boolean; last_seen_at: string | null; online: boolean; battery: number | null; charging: boolean | null;
  crash: string | null;
  files_missing?: number; shows_today?: number; issues?: Issue[];
};
type Issue = "offline_1h" | "offline_24h" | "old_version" | "low_battery" | "files_missing" | "crash" | "no_shows";
type Summary = {
  total: number; online: number; shops: number; no_model: number; ok?: number;
} & Partial<Record<Issue, number>>;
/** Проблемы телефона простыми словами (вкладка «Телефоны»). */
const ISSUE: Record<Issue, string> = {
  offline_24h: "не на связи больше суток",
  offline_1h: "не на связи больше часа",
  old_version: "старая версия приложения",
  low_battery: "батарея меньше 20%, не заряжается",
  files_missing: "не скачаны ролики/картинки",
  crash: "был сбой приложения",
  no_shows: "на связи, но заставка сегодня не показывалась",
};
type DeviceCard = { id: number; kind: Kind; heading: string | null; price: number | null; old_price: number | null };

const KIND: Record<Kind, string> = { video: "Ролик", image: "Картинка", price: "Цена", promo: "Акция" };
const ST: Record<Status, string> = { draft: "Черновик", published: "Показывается", archived: "В архиве" };
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]";
const btn = "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm";
const tenge = (n: number | null | undefined) => (n == null ? "" : `${n.toLocaleString("ru-RU")} ₸`);
const num = (s: string) => (s.trim() === "" ? null : Math.max(0, Math.round(Number(s.replace(/\s/g, "")) || 0)));
/** Готовые фоны для «Цены»/«Акции». Пустой список = фирменный NOVA (как раньше). */
const BG_PRESETS: { name: string; colors: string[] }[] = [
  { name: "NOVA", colors: [] },
  { name: "Чёрный", colors: ["#000000", "#2B2B2B"] },
  { name: "Красный", colors: ["#6E000E", "#E0182D"] },
  { name: "Оранжевый", colors: ["#A33500", "#FF7A1A"] },
  { name: "Золото", colors: ["#2E2200", "#B8860B"] },
  { name: "Зелёный", colors: ["#003D28", "#0F8F5F"] },
  { name: "Бирюза", colors: ["#003347", "#0FA3B1"] },
  { name: "Фиолетовый", colors: ["#26094A", "#8E2CA0"] },
];
const DEFAULT_BG = ["#0B1D4F", "#1C3F9E", "#5A2CA0"];
const bgCss = (cols: string[]) => {
  const c = cols.length ? cols : DEFAULT_BG;
  return c.length === 1 ? c[0] : `linear-gradient(135deg, ${c.join(", ")})`;
};
const today = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10); // Алматы

/** Витрина: заставка на демо-телефонах в магазинах (ролики, цены, акции). */
export default function ShowcasePage() {
  const [tab, setTab] = useState<"cards" | "walls" | "devices" | "qr">("cards");
  const [opt, setOpt] = useState<Options | null>(null);
  useEffect(() => {
    api<Options>("/api/showcase/admin/options").then(setOpt).catch(() => setOpt(null));
  }, []);
  return (
    <div className="space-y-4 max-w-6xl">
      <div className="flex items-center gap-3">
        <MonitorSmartphone className="text-indigo-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">Витрина</h1>
      </div>
      <p className="text-sm text-[var(--text-muted)]">
        Заставка на демо-телефонах в магазинах. Если телефон никто не трогает минуту, по кругу идут ролики,
        цены и акции отсюда. Покупатель коснулся экрана — заставка уходит, телефоном можно пользоваться.
        Телефоны проверяют изменения раз в 3 минуты.
      </p>
      <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 text-sm w-fit">
        {([["cards", "Что показывать"], ["walls", "Стены"], ["devices", "Телефоны"], ["qr", "Привязать телефон"]] as const).map(([k, n]) => (
          <button key={k} onClick={() => setTab(k)}
                  className={`rounded-lg px-4 py-1.5 ${tab === k ? "bg-[var(--bg-elevated)] text-[var(--text)] font-medium shadow-sm" : "text-[var(--text-muted)]"}`}>{n}</button>
        ))}
      </div>
      {tab === "cards" && <CardsTab opt={opt} />}
      {tab === "walls" && <WallsTab />}
      {tab === "devices" && <DevicesTab opt={opt} />}
      {tab === "qr" && <QrTab />}
    </div>
  );
}

/* ── Карточки ─────────────────────────────────────────────────────────── */

function targetsText(t: Targets): string {
  const parts = [
    t.channels?.join(", "), t.regions?.join(", "), t.cities?.join(", "),
    t.shop_ids?.length ? `${t.shop_ids.length} маг.` : "", t.models?.join(", "),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Все магазины и модели";
}

function liveState(c: Card): { text: string; on: boolean } {
  if (c.status !== "published") return { text: ST[c.status], on: false };
  const d = today();
  if (c.starts_on && d < c.starts_on) return { text: `С ${fmtDate(c.starts_on)}`, on: false };
  if (c.ends_on && d > c.ends_on) return { text: "Срок закончился", on: false };
  return { text: c.ends_on ? `Идёт до ${fmtDate(c.ends_on)}` : "Показывается", on: true };
}

/** Раздел, в который попадает карточка (сверху вниз — от самого важного). */
type Section = "live" | "planned" | "draft" | "ended" | "archived";
const SECTIONS: { key: Section; title: string; hint: string; open: boolean }[] = [
  { key: "live", title: "Сейчас на экранах", hint: "опубликованы и идут сегодня", open: true },
  { key: "planned", title: "Запланированы", hint: "опубликованы, начнутся позже", open: true },
  { key: "draft", title: "Черновики", hint: "ещё не показываются — откройте и поставьте «Показывается»", open: true },
  { key: "ended", title: "Срок закончился", hint: "опубликованы, но дата окончания прошла", open: false },
  { key: "archived", title: "Архив", hint: "сняты с показа", open: false },
];
function sectionOf(c: Card): Section {
  if (c.status === "draft") return "draft";
  if (c.status === "archived") return "archived";
  const d = today();
  if (c.starts_on && d < c.starts_on) return "planned";
  if (c.ends_on && d > c.ends_on) return "ended";
  return "live";
}
/** Группа внутри раздела — для каких моделей карточка. */
function modelGroup(c: Card): string {
  const m = c.targets.models ?? [];
  return m.length ? [...m].sort((a, b) => a.localeCompare(b)).join(", ") : "Все модели";
}

function fmtDate(s: string) {
  const [y, m, d] = s.split("-");
  return `${d}.${m}.${y.slice(2)}`;
}

function CardsTab({ opt }: { opt: Options | null }) {
  const [rows, setRows] = useState<Card[] | null>(null);
  const [edit, setEdit] = useState<Card | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [q, setQ] = useState("");
  const [model, setModel] = useState("");
  const [kind, setKind] = useState<Kind | "">("");
  const load = useCallback(() => {
    api<Card[]>("/api/showcase/admin/cards").then(setRows).catch((e) => setErr(e.message));
  }, []);

  // раздел → группа по моделям → карточки (порядок как на телефоне: «Порядок», потом id)
  const sections = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = (rows ?? []).filter((c) =>
      (!kind || c.kind === kind)
      && (!model || !(c.targets.models?.length) || c.targets.models.includes(model))
      && words.every((w) => [c.title, c.heading, targetsText(c.targets)].join(" ").toLowerCase().includes(w)));
    return SECTIONS.map((sec) => {
      const groups = new Map<string, Card[]>();
      for (const c of list.filter((x) => sectionOf(x) === sec.key)) {
        const g = modelGroup(c);
        groups.set(g, [...(groups.get(g) ?? []), c]);
      }
      const sorted = [...groups.entries()].sort(([a], [b]) =>
        a === "Все модели" ? -1 : b === "Все модели" ? 1 : a.localeCompare(b));
      return { ...sec, groups: sorted, count: sorted.reduce((n, [, cs]) => n + cs.length, 0) };
    });
  }, [rows, q, model, kind]);
  const models = useMemo(() => [...new Set((rows ?? []).flatMap((c) => c.targets.models ?? []))]
    .sort((a, b) => a.localeCompare(b)), [rows]);
  useEffect(load, [load]);

  async function create(kind: Kind) {
    try {
      const c = await api<Card>("/api/showcase/admin/cards", { method: "POST", body: { kind, title: `Новая карточка: ${KIND[kind].toLowerCase()}` } });
      load();
      setEdit(c);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(KIND) as Kind[]).map((k) => (
          <button key={k} onClick={() => void create(k)} className={`${btn} bg-indigo-500 text-white`}>
            <Plus size={15} /> {KIND[k]}
          </button>
        ))}
        <span className="flex-1" />
        <button onClick={() => setShowPreview(true)} className={`${btn} bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)]`}>
          <Eye size={15} /> Что увидит магазин
        </button>
      </div>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {rows === null && !err && <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>}
      {rows?.length === 0 && (
        <div className="py-10 text-center text-sm text-[var(--text-subtle)]">
          Карточек пока нет. Начните с ролика, потом добавьте цены и акции.
        </div>
      )}
      {(rows?.length ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
            <input className={`${input} pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти карточку…" />
          </div>
          <select className={`${input} w-auto`} value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">Все модели</option>
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className={`${input} w-auto`} value={kind} onChange={(e) => setKind(e.target.value as Kind | "")}>
            <option value="">Все типы</option>
            {(Object.keys(KIND) as Kind[]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
          </select>
        </div>
      )}
      {sections.filter((sec) => sec.count > 0).map((sec) => (
        <details key={sec.key} open={sec.open || !!q || !!model || !!kind}
                 className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/40 group">
          <summary className="cursor-pointer select-none list-none px-4 py-3 flex flex-wrap items-baseline gap-x-2">
            <span className="text-[var(--text-subtle)] group-open:rotate-90 transition inline-block">›</span>
            <span className={`text-sm font-semibold ${sec.key === "live" ? "text-emerald-400" : "text-[var(--text)]"}`}>{sec.title}</span>
            <span className="text-sm text-[var(--text-muted)]">{sec.count}</span>
            <span className="text-xs text-[var(--text-subtle)]">· {sec.hint}</span>
          </summary>
          <div className="px-4 pb-4 space-y-4">
            {sec.groups.map(([g, cards]) => (
              <div key={g} className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
                  {g} <span className="text-[var(--text-subtle)] normal-case">· {cards.length}</span>
                </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => {
          const s = liveState(c);
          return (
            <button key={c.id} onClick={() => setEdit(c)}
                    className="text-left rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden hover:border-indigo-400/60 transition">
              <div className="aspect-[9/12] bg-black relative overflow-hidden">
                <CardFace c={c} small />
              </div>
              <div className="p-3 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="rounded px-1.5 py-0.5 text-[11px] bg-[var(--surface-3)] text-[var(--text-muted)]">{KIND[c.kind]}</span>
                  {(c.repeat ?? 1) > 1 && <span className="rounded px-1.5 py-0.5 text-[11px] bg-indigo-500/15 text-indigo-300">×{c.repeat}</span>}
                  <div className="flex-1 min-w-0 text-sm font-medium text-[var(--text)] truncate">{c.title}</div>
                </div>
                <div className={`text-xs ${s.on ? "text-emerald-400" : "text-[var(--text-subtle)]"}`}>● {s.text}</div>
                <div className="text-xs text-[var(--text-subtle)] truncate">{targetsText({ ...c.targets, models: [] })}</div>
                {c.stats_7d && (
                  <div className="text-xs text-[var(--text-muted)]">
                    За 7 дней: {c.stats_7d.shows.toLocaleString("ru-RU")} показов · {c.stats_7d.shops} маг. ·{" "}
                    {Math.round(c.stats_7d.seconds / 60).toLocaleString("ru-RU")} мин на экране
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
              </div>
            ))}
          </div>
        </details>
      ))}
      {edit && opt && (
        <CardEditor c={edit} opt={opt} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />
      )}
      {showPreview && <PreviewDialog opt={opt} onClose={() => setShowPreview(false)} />}
    </div>
  );
}

/** Примерный вид карточки на экране телефона (для списка и редактора). */
function CardFace({ c, small }: { c: Pick<Card, "kind" | "heading" | "body" | "price" | "old_price" | "price_note" | "file" | "bg" | "style" | "media">; small?: boolean }) {
  const st = c.style ?? {};
  const k = small ? 0.4 : 0.66; // sp телефона → px превью
  const font = FONTS.find((f) => f.k === st.font)?.css ?? {};
  const color = st.color ?? "#FFFFFF";
  const align = st.align ?? "left";
  const items = align === "center" ? "items-center" : align === "right" ? "items-end" : "items-start";
  const justify = st.valign === "top" ? "justify-start" : st.valign === "bottom" ? "justify-end" : "justify-center";
  const hw = st.font === "light" ? 300 : st.font === "black" ? 900 : 700;
  if (c.kind === "video" || c.kind === "image") {
    if (!c.file) return <div className="absolute inset-0 flex items-center justify-center text-xs text-white/50">нет файла</div>;
    return c.kind === "video"
      ? <video src={c.file.url} className="absolute inset-0 w-full h-full" style={mediaCss("video", c.media)} muted loop autoPlay={!small} playsInline />
      // eslint-disable-next-line @next/next/no-img-element
      : <img src={c.file.url} alt="" className="absolute inset-0 w-full h-full" style={mediaCss("image", c.media)} />;
  }
  const bgImage = c.file && c.file.kind !== "video" ? c.file.url : null;
  return (
    <div className={`absolute inset-0 flex flex-col ${justify} gap-2 p-4`} style={{ background: bgCss(c.bg ?? []), color, textAlign: align, ...font }}>
      {bgImage && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={bgImage} alt="" className="absolute inset-0 w-full h-full object-cover" />
          {/* затемнение, чтобы текст читался — так же в приложении */}
          {st.shade != null
            ? <div className="absolute inset-0" style={{ background: `rgba(0,0,0,${st.shade / 100})` }} />
            : <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-black/45 to-black/70" />}
        </>
      )}
      <div className={`relative flex flex-col ${items} gap-2 w-full`}>
      {c.kind === "promo" && <div className="uppercase tracking-widest opacity-70" style={{ fontSize: 14 * k }}>Акция</div>}
      <div className="leading-tight" style={{ fontSize: (st.heading_size ?? SIZE_DEF.heading_size) * k, fontWeight: hw,
        textTransform: st.upper ? "uppercase" : undefined, fontStyle: st.italic ? "italic" : undefined }}>{c.heading || "Заголовок"}</div>
      {c.body && <div className={`${small ? "line-clamp-3" : ""} opacity-85 whitespace-pre-line`}
                      style={{ fontSize: (st.body_size ?? SIZE_DEF.body_size) * k }}>{c.body}</div>}
      {c.price != null && (
        <div className="mt-1">
          {c.old_price != null && <div className="line-through opacity-60" style={{ fontSize: 26 * k }}>{tenge(c.old_price)}</div>}
          <div style={{ fontSize: (st.price_size ?? SIZE_DEF.price_size) * k, fontWeight: st.font === "light" ? 300 : 800,
                        color: st.price_color ?? color, lineHeight: 1.1 }}>{tenge(c.price)}</div>
        </div>
      )}
      {c.price_note && (
        <div className={`rounded-full ${small ? "px-2 py-0.5" : "px-3 py-1"}`}
             style={{ fontSize: 20 * k, background: st.note_color ?? "rgba(255,255,255,0.15)" }}>{c.price_note}</div>
      )}
      </div>
    </div>
  );
}

/** Фон «Цены»/«Акции»: готовые цвета, свои 2 цвета или картинка (затемняется под текст). */
function BgPicker({ v, set, uploading, upload }: {
  v: Card; set: (p: Partial<Card>) => void; uploading: boolean; upload: (f: File) => Promise<void>;
}) {
  const cols = v.bg ?? [];
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x.toUpperCase() === b[i].toUpperCase());
  const custom = cols.length > 0 && !BG_PRESETS.some((p) => same(p.colors, cols));
  const c1 = cols[0] ?? DEFAULT_BG[0];
  const c2 = cols[cols.length - 1] ?? DEFAULT_BG[2];
  const hasImage = !!v.file && v.file.kind !== "video";
  return (
    <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
      <div className="text-xs text-[var(--text-muted)]">Фон</div>
      <div className="flex flex-wrap gap-2">
        {BG_PRESETS.map((p) => {
          const on = !hasImage && same(p.colors, cols);
          return (
            <button key={p.name} type="button" title={p.name} onClick={() => set({ bg: p.colors })}
                    className={`flex flex-col items-center gap-1 text-[10px] ${on ? "text-[var(--text)]" : "text-[var(--text-subtle)]"}`}>
              <span className={`block w-10 h-10 rounded-lg border-2 ${on ? "border-indigo-400" : "border-transparent"}`}
                    style={{ background: bgCss(p.colors) }} />
              {p.name}
            </button>
          );
        })}
        <label className={`flex flex-col items-center gap-1 text-[10px] ${custom && !hasImage ? "text-[var(--text)]" : "text-[var(--text-subtle)]"}`}>
          <span className={`flex w-10 h-10 rounded-lg border-2 overflow-hidden ${custom && !hasImage ? "border-indigo-400" : "border-transparent"}`}>
            <input type="color" value={c1} onChange={(e) => set({ bg: [e.target.value.toUpperCase(), c2] })}
                   className="w-1/2 h-full cursor-pointer border-0 p-0" title="Цвет сверху" />
            <input type="color" value={c2} onChange={(e) => set({ bg: [c1, e.target.value.toUpperCase()] })}
                   className="w-1/2 h-full cursor-pointer border-0 p-0" title="Цвет снизу" />
          </span>
          Свой
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <label className={`${btn} bg-[var(--surface-2)] border border-[var(--border)] cursor-pointer text-[var(--text)]`}>
          <Upload size={14} /> {uploading ? "Загружаем…" : hasImage ? "Заменить картинку фона" : "Картинка фоном"}
          <input type="file" accept="image/*,application/pdf,.pdf" className="hidden" disabled={uploading}
                 onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
        </label>
        {v.file && (
          <button type="button" onClick={() => set({ file_id: null, file: null })}
                  className="inline-flex items-center gap-1 text-xs text-[var(--text-subtle)] hover:text-red-400">
            <X size={14} /> убрать картинку ({v.file.name})
          </button>
        )}
      </div>
      <div className="text-[11px] text-[var(--text-subtle)]">
        Картинка (вертикальная 9:16, можно GIF — будет двигаться) затемняется, чтобы цена читалась. Нужна версия приложения 0.3.1 —
        на старых телефонах до обновления будет обычный фон.
      </div>
    </div>
  );
}

/** Оформление текста «Цены»/«Акции»: шрифт, размеры, цвета, выравнивание. */
function StylePicker({ v, set }: { v: Card; set: (p: Partial<Card>) => void }) {
  const st = v.style ?? {};
  const put = (p: Partial<TextStyle>) => {
    const n: TextStyle = { ...st, ...p };
    (Object.keys(n) as (keyof TextStyle)[]).forEach((k) => (n[k] === undefined || n[k] === false) && delete n[k]);
    set({ style: n });
  };
  const hasImage = !!v.file && v.file.kind !== "video";
  const seg = (on: boolean) => `rounded-lg px-2.5 py-1 text-xs ${on ? "bg-[var(--bg-elevated)] text-[var(--text)] font-medium shadow-sm" : "text-[var(--text-muted)]"}`;
  const slider = (label: string, k: "heading_size" | "body_size" | "price_size", min: number, max: number) => (
    <label className="block space-y-1 text-xs text-[var(--text-muted)]">
      <span>{label}: <b className="text-[var(--text)]">{st[k] ?? SIZE_DEF[k]}</b></span>
      <input type="range" min={min} max={max} value={st[k] ?? SIZE_DEF[k]} className="w-full accent-indigo-500"
             onChange={(e) => put({ [k]: Number(e.target.value) === SIZE_DEF[k] ? undefined : Number(e.target.value) })} />
    </label>
  );
  const color = (label: string, k: "color" | "price_color" | "note_color", def: string) => (
    <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
      <input type="color" value={st[k] ?? def} onChange={(e) => put({ [k]: e.target.value.toUpperCase() })}
             className="w-8 h-8 rounded cursor-pointer border border-[var(--border)] p-0" />
      <span>{label}</span>
      {st[k] && <button type="button" onClick={() => put({ [k]: undefined })} className="text-[var(--text-subtle)] hover:text-red-400" title="как было"><X size={12} /></button>}
    </label>
  );
  return (
    <div className="rounded-xl border border-[var(--border)] p-3 space-y-3">
      <div className="flex items-center gap-2">
        <div className="text-xs text-[var(--text-muted)]">Текст</div>
        <span className="flex-1" />
        {Object.keys(st).length > 0 && (
          <button type="button" onClick={() => set({ style: {} })} className="text-xs text-[var(--text-subtle)] hover:text-[var(--text)]">сбросить</button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {FONTS.map((f) => (
          <button key={f.k} type="button" onClick={() => put({ font: f.k === "sans" ? undefined : f.k })}
                  className={`rounded-lg border px-2.5 py-1 text-sm ${(st.font ?? "sans") === f.k ? "border-indigo-400 text-[var(--text)]" : "border-[var(--border)] text-[var(--text-muted)]"}`}
                  style={f.css}>{f.name}</button>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 w-fit" title="По горизонтали">
          {([["left", "Слева"], ["center", "По центру"], ["right", "Справа"]] as const).map(([k, n]) => (
            <button key={k} type="button" onClick={() => put({ align: k === "left" ? undefined : k })} className={seg((st.align ?? "left") === k)}>{n}</button>
          ))}
        </div>
        <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 w-fit" title="По высоте">
          {([["top", "Вверху"], ["center", "В середине"], ["bottom", "Внизу"]] as const).map(([k, n]) => (
            <button key={k} type="button" onClick={() => put({ valign: k === "center" ? undefined : k })} className={seg((st.valign ?? "center") === k)}>{n}</button>
          ))}
        </div>
      </div>
      <div className="grid sm:grid-cols-3 gap-3">
        {slider("Заголовок", "heading_size", 16, 96)}
        {slider("Текст", "body_size", 12, 48)}
        {slider("Цена", "price_size", 24, 120)}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {color("Цвет текста", "color", "#FFFFFF")}
        {color("Цвет цены", "price_color", st.color ?? "#FFFFFF")}
        {color("Плашка", "note_color", "#3D3D5C")}
        <label className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
          <input type="checkbox" checked={!!st.upper} onChange={(e) => put({ upper: e.target.checked })} /> ЗАГЛАВНЫЕ
        </label>
        <label className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
          <input type="checkbox" checked={!!st.italic} onChange={(e) => put({ italic: e.target.checked })} /> <i>курсив</i>
        </label>
      </div>
      {hasImage && (
        <label className="block space-y-1 text-xs text-[var(--text-muted)] max-w-xs">
          <span>Затемнение картинки: <b className="text-[var(--text)]">{st.shade != null ? `${st.shade}%` : "авто"}</b></span>
          <input type="range" min={0} max={90} step={5} value={st.shade ?? 45} className="w-full accent-indigo-500"
                 onChange={(e) => put({ shade: Number(e.target.value) })} />
        </label>
      )}
      <div className="text-[11px] text-[var(--text-subtle)]">Нужна версия приложения 0.4.3 — старые телефоны до обновления покажут обычный текст.</div>
    </div>
  );
}

/** Как показывать ролик/картинку: режим, какая часть кадра на экране, приближение, цвет полей. */
function MediaPicker({ v, set }: { v: Card; set: (p: Partial<Card>) => void }) {
  const m = v.media ?? {};
  const has = Object.keys(m).length > 0;
  const fit = m.fit ?? (has ? "cover" : v.kind === "video" ? "contain" : "cover");
  const put = (p: Partial<MediaStyle>) => {
    const n: MediaStyle = { fit, ...m, ...p };
    (Object.keys(n) as (keyof MediaStyle)[]).forEach((k) => n[k] === undefined && delete n[k]);
    set({ media: n });
  };
  const ax = m.ax ?? 0.5, ay = m.ay ?? 0.5;
  return (
    <div className="rounded-xl border border-[var(--border)] p-3 space-y-3">
      <div className="flex items-center gap-2">
        <div className="text-xs text-[var(--text-muted)]">Как показывать на экране</div>
        <span className="flex-1" />
        {has && <button type="button" onClick={() => set({ media: {} })} className="text-xs text-[var(--text-subtle)] hover:text-[var(--text)]">как было</button>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {([["cover", "Заполнить экран", "края обрежутся"], ["contain", "Целиком", "по краям — поля"], ["stretch", "Растянуть", "пропорции изменятся"]] as const).map(([k, n, hint]) => (
          <button key={k} type="button" onClick={() => put({ fit: k })} title={hint}
                  className={`rounded-lg border px-3 py-1.5 text-sm text-left ${fit === k ? "border-indigo-400 text-[var(--text)]" : "border-[var(--border)] text-[var(--text-muted)]"}`}>
            {n}<div className="text-[10px] text-[var(--text-subtle)]">{hint}</div>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-start gap-5">
        <div className="space-y-1">
          <div className="text-xs text-[var(--text-muted)]">Какую часть кадра держать</div>
          <div className="grid grid-cols-3 gap-1 w-[84px]">
            {[0, 0.5, 1].map((y) => [0, 0.5, 1].map((x) => (
              <button key={`${x}-${y}`} type="button" onClick={() => put({ ax: x, ay: y })}
                      className={`h-6 rounded ${ax === x && ay === y ? "bg-indigo-500" : "bg-[var(--surface-2)] hover:bg-[var(--surface-3)]"}`} />
            )))}
          </div>
        </div>
        <label className="block space-y-1 text-xs text-[var(--text-muted)] flex-1 min-w-[160px]">
          <span>Приближение: <b className="text-[var(--text)]">{m.zoom ?? 100}%</b></span>
          <input type="range" min={100} max={300} step={5} value={m.zoom ?? 100} className="w-full accent-indigo-500"
                 onChange={(e) => put({ zoom: Number(e.target.value) })} />
        </label>
        {fit === "contain" && (
          <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <input type="color" value={m.bg ?? "#000000"} onChange={(e) => put({ bg: e.target.value.toUpperCase() })}
                   className="w-8 h-8 rounded border border-[var(--border)] p-0" /> цвет полей
          </label>
        )}
      </div>
      <div className="text-[11px] text-[var(--text-subtle)]">Нужна версия приложения 0.5.2 — старые телефоны покажут как раньше.</div>
    </div>
  );
}

function CardEditor({ c, opt, onClose, onSaved }: { c: Card; opt: Options; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Card>(c);
  const [lang, setLang] = useState<"ru" | "kk">("ru");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [pdfMore, setPdfMore] = useState<NonNullable<Card["file"]>[]>([]); // страницы PDF после первой
  const media = v.kind === "video" || v.kind === "image";
  const set = (patch: Partial<Card>) => setV((x) => ({ ...x, ...patch }));
  const setT = (k: keyof Targets, vals: string[]) => setV((x) => ({ ...x, targets: { ...x.targets, [k]: vals } }));
  const setKk = (patch: Partial<Card["kk"]>) => setV((x) => ({ ...x, kk: { ...x.kk, ...patch } }));
  const text = lang === "kk"
    ? { heading: v.kk.heading, body: v.kk.body, price_note: v.kk.price_note }
    : { heading: v.heading, body: v.body, price_note: v.price_note };
  const setText = (patch: Partial<Card["kk"]>) => (lang === "kk" ? setKk(patch) : set(patch));

  async function upload(f: File) {
    const fd = new FormData();
    fd.append("file", f);
    setUploading(true);
    setErr(null);
    setPdfMore([]);
    try {
      if (/\.pdf$/i.test(f.name) || f.type === "application/pdf") {
        // PDF сервер режет на картинки по страницам: первая — в эту карточку, остальные — по кнопке
        const r = await apiForm<{ pages: number; files: NonNullable<Card["file"]>[] }>("/api/showcase/admin/pdf", fd);
        set({ file_id: r.files[0].id, file: r.files[0] });
        setPdfMore(r.files.slice(1));
        return;
      }
      const r = await apiForm<Card["file"] & object>("/api/lms/files", fd);
      set({ file_id: r.id, file: r });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/showcase/admin/cards/${c.id}`, { method: "PUT", body: {
        kind: v.kind, title: v.title.trim() || "Карточка", heading: v.heading, body: v.body,
        price: v.price, old_price: v.old_price, price_note: v.price_note, channel_prices: v.channel_prices,
        file_id: v.file_id, bg: media ? null : (v.bg?.length ? v.bg : null),
        style: media || !v.style || !Object.keys(v.style).length ? null : v.style,
        media: media && v.media && Object.keys(v.media).length ? v.media : null, repeat: v.repeat ?? 1, duration_s: v.duration_s, starts_on: v.starts_on || null, ends_on: v.ends_on || null,
        position: v.position, status: v.status, targets: v.targets, kk: v.kk,
      } });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** Остальные страницы PDF → отдельные карточки-черновики с теми же настройками. */
  async function pagesToCards() {
    setBusy(true);
    setErr(null);
    try {
      for (const [i, f] of pdfMore.entries()) {
        await api("/api/showcase/admin/cards", { method: "POST", body: {
          kind: "image", title: `${v.title.trim() || "Карточка"} — стр. ${i + 2}`, file_id: f.id,
          duration_s: v.duration_s, starts_on: v.starts_on || null, ends_on: v.ends_on || null,
          position: v.position, status: "draft", targets: v.targets,
        } });
      }
      setPdfMore([]);
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    try {
      await api(`/api/showcase/admin/cards/${c.id}`, { method: "DELETE" });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const chPrices = Object.entries(v.channel_prices ?? {});
  const freeChannels = opt.channels.filter((ch) => !(ch in (v.channel_prices ?? {})));

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-4xl max-h-[94vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5"
           onClick={(e) => e.stopPropagation()}>
        <div className="grid gap-5 md:grid-cols-[1fr_240px]">
          <div className="space-y-3 min-w-0">
            <div className="grid grid-cols-[1fr_140px] gap-3 text-xs text-[var(--text-muted)]">
              <label className="space-y-1 block"><span>Название (видно только здесь)</span>
                <input className={input} value={v.title} onChange={(e) => set({ title: e.target.value })} />
              </label>
              <label className="space-y-1 block"><span>Тип</span>
                <select className={input} value={v.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
                  {Object.entries(KIND).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                </select>
              </label>
            </div>

            {media && (
              <div className="space-y-1">
                <div className="text-xs text-[var(--text-muted)]">
                  {v.kind === "video" ? "Ролик (mp4, вертикальный 9:16, до 500 МБ)" : "Картинка (jpg/png, GIF — будет двигаться, или PDF; вертикальная 9:16)"}
                </div>
                {v.kind === "video" && (
                  <div className="text-[11px] text-[var(--text-subtle)]">
                    Телефоны магазинов скачивают ролик сразу, при следующей связи с платформой.
                  </div>
                )}
                {v.file && <div className="text-sm text-[var(--text)]">{v.file.name} · {(v.file.size / 1e6).toFixed(1)} МБ</div>}
                <label className={`${btn} bg-[var(--surface-2)] border border-[var(--border)] cursor-pointer text-[var(--text)]`}>
                  <Upload size={14} /> {uploading ? "Загружаем…" : v.file ? "Заменить файл" : "Загрузить файл"}
                  <input type="file" accept={v.kind === "video" ? "video/mp4,video/*" : "image/*,application/pdf,.pdf"} className="hidden" disabled={uploading}
                         onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
                </label>
                {v.kind === "image" && (
                  <div className="text-[11px] text-[var(--text-subtle)]">PDF превращается в картинку: каждая страница — отдельный слайд.</div>
                )}
                {v.file && <MediaPicker v={v} set={set} />}
                {pdfMore.length > 0 && (
                  <div className="rounded-lg border border-indigo-400/40 bg-indigo-500/10 p-2 text-xs text-[var(--text)] space-y-1.5">
                    <div>В PDF ещё {pdfMore.length} стр. Первая страница — в этой карточке.</div>
                    <button type="button" onClick={() => void pagesToCards()} disabled={busy}
                            className={`${btn} bg-indigo-500 text-white disabled:opacity-50`}>
                      Сделать из остальных страниц {pdfMore.length} карточ{pdfMore.length === 1 ? "ку" : pdfMore.length < 5 ? "ки" : "ек"}
                    </button>
                    <div className="text-[var(--text-subtle)]">Появятся черновиками с теми же «где показывать» и датами — опубликуйте их.</div>
                  </div>
                )}
              </div>
            )}

            {!media && (
              <>
                <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 text-sm w-fit">
                  {([["ru", "РУС"], ["kk", "ҚАЗ"]] as const).map(([k, n]) => (
                    <button key={k} onClick={() => setLang(k)}
                            className={`rounded-lg px-4 py-1.5 ${lang === k ? "bg-[var(--bg-elevated)] text-[var(--text)] font-medium shadow-sm" : "text-[var(--text-muted)]"}`}>{n}</button>
                  ))}
                </div>
                {lang === "kk" && <div className="text-xs text-[var(--text-subtle)]">Казахский текст показывается по очереди с русским. Не заполнено — только русский.</div>}
                <label className="block space-y-1 text-xs text-[var(--text-muted)]"><span>Заголовок (например, NOVA Z9c)</span>
                  <input className={input} value={text.heading ?? ""} onChange={(e) => setText({ heading: e.target.value })} />
                </label>
                <label className="block space-y-1 text-xs text-[var(--text-muted)]"><span>Текст (необязательно)</span>
                  <textarea className={input} rows={3} value={text.body ?? ""} onChange={(e) => setText({ body: e.target.value })} />
                </label>
                <label className="block space-y-1 text-xs text-[var(--text-muted)]"><span>Плашка (например, Kaspi 0-0-12, Подарок при покупке)</span>
                  <input className={input} value={text.price_note ?? ""} onChange={(e) => setText({ price_note: e.target.value })} />
                </label>
                <div className="grid grid-cols-2 gap-3 text-xs text-[var(--text-muted)]">
                  <label className="space-y-1 block"><span>Цена, ₸ {v.kind === "promo" && "(необязательно)"}</span>
                    <input className={input} inputMode="numeric" value={v.price ?? ""} onChange={(e) => set({ price: num(e.target.value) })} />
                  </label>
                  <label className="space-y-1 block"><span>Старая цена, ₸ (зачёркнутая)</span>
                    <input className={input} inputMode="numeric" value={v.old_price ?? ""} onChange={(e) => set({ old_price: num(e.target.value) })} />
                  </label>
                </div>
                <BgPicker v={v} set={set} uploading={uploading} upload={upload} />
                <StylePicker v={v} set={set} />
                {(v.price != null || chPrices.length > 0) && (
                  <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                    <div className="text-xs text-[var(--text-muted)]">Если в какой-то сети цена другая:</div>
                    {chPrices.map(([ch, p]) => (
                      <div key={ch} className="grid grid-cols-[60px_1fr_1fr_28px] gap-2 items-center">
                        <span className="text-sm font-medium text-[var(--text)]">{ch}</span>
                        <input className={input} placeholder="цена" inputMode="numeric" value={p.price ?? ""}
                               onChange={(e) => set({ channel_prices: { ...v.channel_prices, [ch]: { ...p, price: num(e.target.value) } } })} />
                        <input className={input} placeholder="старая" inputMode="numeric" value={p.old_price ?? ""}
                               onChange={(e) => set({ channel_prices: { ...v.channel_prices, [ch]: { ...p, old_price: num(e.target.value) } } })} />
                        <button onClick={() => { const n = { ...v.channel_prices }; delete n[ch]; set({ channel_prices: n }); }}
                                className="text-[var(--text-subtle)] hover:text-red-400"><X size={16} /></button>
                      </div>
                    ))}
                    {freeChannels.length > 0 && (
                      <select className={`${input} w-auto`} value=""
                              onChange={(e) => e.target.value && set({ channel_prices: { ...v.channel_prices, [e.target.value]: { price: null, old_price: null } } })}>
                        <option value="">+ сеть…</option>
                        {freeChannels.map((ch) => <option key={ch} value={ch}>{ch}</option>)}
                      </select>
                    )}
                  </div>
                )}
              </>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs text-[var(--text-muted)]">
              <label className="space-y-1 block"><span>Показывать с</span>
                <input type="date" className={input} value={v.starts_on ?? ""} onChange={(e) => set({ starts_on: e.target.value || null })} />
              </label>
              <label className="space-y-1 block"><span>по (включительно)</span>
                <input type="date" className={input} value={v.ends_on ?? ""} onChange={(e) => set({ ends_on: e.target.value || null })} />
              </label>
              {v.kind !== "video" && (
                <label className="space-y-1 block"><span>Секунд на экране</span>
                  <input type="number" min={3} max={600} className={input} value={v.duration_s}
                         onChange={(e) => set({ duration_s: Math.min(600, Math.max(3, Number(e.target.value) || 10)) })} />
                </label>
              )}
              <label className="space-y-1 block"><span>Раз подряд за один круг</span>
                <input type="number" min={1} max={20} className={input} value={v.repeat ?? 1}
                       onChange={(e) => set({ repeat: Math.min(20, Math.max(1, Number(e.target.value) || 1)) })} />
              </label>
              <label className="space-y-1 block"><span>Порядок (меньше — раньше)</span>
                <input type="number" className={input} value={v.position} onChange={(e) => set({ position: Number(e.target.value) || 0 })} />
              </label>
            </div>

            <div className="text-sm font-medium text-[var(--text)] pt-1">Где показывать</div>
            <div className="text-xs text-[var(--text-subtle)]">Ничего не выбрано — во всех магазинах на всех моделях. Выбрано несколько полей — должны совпасть все.</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <MultiSelect label="Сети" options={opt.channels} selected={v.targets.channels ?? []} onChange={(x) => setT("channels", x)} placeholder="любые" />
              <MultiSelect label="Модели телефона" options={opt.models} selected={v.targets.models ?? []} onChange={(x) => setT("models", x)} placeholder="любые" />
              <MultiSelect label="Регионы" options={opt.regions} selected={v.targets.regions ?? []} onChange={(x) => setT("regions", x)} placeholder="любые" />
              <MultiSelect label="Города" options={opt.cities} selected={v.targets.cities ?? []} onChange={(x) => setT("cities", x)} placeholder="любые" />
            </div>
            <ShopPicker value={v.targets.shop_ids ?? []} onChange={(x) => setT("shop_ids", x)} />

            <label className="block space-y-1 text-xs text-[var(--text-muted)] max-w-xs"><span>Статус</span>
              <select className={input} value={v.status} onChange={(e) => set({ status: e.target.value as Status })}>
                {Object.entries(ST).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
              </select>
            </label>
            {err && <div className="text-sm text-red-400">{err}</div>}
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button onClick={() => void save()} disabled={busy || uploading}
                      className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">{busy ? "Сохраняем…" : "Сохранить"}</button>
              <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)]">Закрыть</button>
              <span className="flex-1" />
              {sure ? (
                <button onClick={() => void remove()} className="rounded-lg bg-red-500 text-white px-3 py-2 text-sm">Точно удалить</button>
              ) : (
                <button onClick={() => setSure(true)} className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm text-red-400">
                  <Trash2 size={14} /> Удалить
                </button>
              )}
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-xs text-[var(--text-muted)]">Как будет на телефоне (примерно)</div>
            <div className="aspect-[9/19] rounded-[28px] border-[6px] border-neutral-800 bg-black relative overflow-hidden">
              <CardFace c={{ ...v, ...(lang === "kk" ? {
                heading: v.kk.heading || v.heading, body: v.kk.body || v.body, price_note: v.kk.price_note || v.price_note } : {}) }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Выбор конкретных магазинов: поиск + чипсы. */
function ShopPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { q, setQ, found } = useShopSearch();
  // null — магазин не нашёлся (удалён): больше не запрашиваем
  const [names, setNames] = useState<Record<string, Shop | null>>({});
  useEffect(() => {
    const missing = value.filter((id) => !(id in names));
    if (!missing.length) return;
    api<Shop[]>(`/api/showcase/admin/shops?ids=${missing.join(",")}`)
      .then((r) => {
        const got = Object.fromEntries(r.map((s) => [String(s.id), s]));
        setNames((n) => ({ ...n, ...Object.fromEntries(missing.map((id) => [id, got[id] ?? null])) }));
      })
      .catch(() => setNames((n) => ({ ...n, ...Object.fromEntries(missing.map((id) => [id, null])) })));
  }, [value, names]);
  return (
    <div className="space-y-2">
      <div className="text-xs text-[var(--text-muted)]">Конкретные магазины (необязательно)</div>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 text-indigo-300 px-2.5 py-1 text-xs">
              {names[id] ? `${names[id]!.channel} · ${names[id]!.name}` : `#${id}`}
              <button onClick={() => onChange(value.filter((x) => x !== id))}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <ShopSearch q={q} setQ={setQ} found={found.filter((s) => !value.includes(String(s.id)))}
                  onPick={(s) => { setNames((n) => ({ ...n, [String(s.id)]: s })); onChange([...value, String(s.id)]); setQ(""); }} />
    </div>
  );
}

function ShopSearch({ q, setQ, found, onPick, placeholder = "Найти магазин: «мечта алматы», «sulpak астана»…" }: {
  q: string; setQ: (s: string) => void; found: Shop[]; onPick: (s: Shop) => void; placeholder?: string;
}) {
  return (
    <div className="relative">
      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
      <input className={`${input} pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
      {found.length > 0 && (
        <div className="absolute z-10 mt-1 w-full max-h-64 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] shadow-lg">
          {found.map((s) => (
            <button key={s.id} onClick={() => onPick(s)} className="block w-full text-left px-3 py-2 text-sm hover:bg-[var(--surface-2)]">
              <span className="font-medium text-[var(--text)]">{s.channel}</span>{" "}
              <span className="text-[var(--text)]">{s.name}</span>{" "}
              <span className="text-xs text-[var(--text-subtle)]">{s.city}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function useShopSearch() {
  const [q, setQ] = useState("");
  // результат помнит, по какому запросу он получен: устаревший не показываем
  const [res, setRes] = useState<{ q: string; list: Shop[] }>({ q: "", list: [] });
  useEffect(() => {
    if (q.trim().length < 2) return;
    const t = setTimeout(() => {
      api<Shop[]>(`/api/showcase/admin/shops?q=${encodeURIComponent(q)}`)
        .then((list) => setRes({ q, list })).catch(() => setRes({ q, list: [] }));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const found = res.q === q && q.trim().length >= 2 ? res.list : [];
  return { q, setQ, found, clear: () => setQ("") };
}

/** «Что увидит магазин»: какие карточки сегодня получит телефон модели X в магазине Y. */
function PreviewDialog({ opt, onClose }: { opt: Options | null; onClose: () => void }) {
  const s = useShopSearch();
  const [shop, setShop] = useState<Shop | null>(null);
  const [model, setModel] = useState("");
  const [res, setRes] = useState<{ cards: DeviceCard[] } | null>(null);
  useEffect(() => {
    if (!shop) return;
    api<{ cards: DeviceCard[] }>(`/api/showcase/admin/preview?shop_id=${shop.id}&model=${encodeURIComponent(model)}`)
      .then(setRes).catch(() => setRes(null));
  }, [shop, model]);
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-3"
           onClick={(e) => e.stopPropagation()}>
        <div className="text-base font-semibold text-[var(--text)]">Что сегодня увидит телефон</div>
        {shop ? (
          <div className="flex items-center gap-2 text-sm text-[var(--text)]">
            <span className="flex-1">{shop.channel} · {shop.name} <span className="text-[var(--text-subtle)]">{shop.city}</span></span>
            <button onClick={() => { setShop(null); setRes(null); }} className="text-xs text-indigo-400">другой</button>
          </div>
        ) : (
          <ShopSearch q={s.q} setQ={s.setQ} found={s.found} onPick={(x) => { setShop(x); s.clear(); }} />
        )}
        <select className={input} value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="">Модель не указана</option>
          {opt?.models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        {res && (
          res.cards.length === 0
            ? <div className="text-sm text-[var(--text-subtle)]">Ничего: на этом телефоне заставки не будет.</div>
            : <ol className="space-y-1.5 text-sm text-[var(--text)] list-decimal pl-5">
                {res.cards.map((c) => (
                  <li key={c.id}>
                    <span className="text-[var(--text-subtle)]">{KIND[c.kind]}:</span> {c.heading || "без заголовка"}
                    {c.price != null && <span className="text-emerald-400"> · {tenge(c.price)}</span>}
                  </li>
                ))}
              </ol>
        )}
        <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)]">Закрыть</button>
      </div>
    </div>
  );
}

/* ── Телефоны ─────────────────────────────────────────────────────────── */

function ago(iso: string | null): string {
  if (!iso) return "никогда";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "только что";
  if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} ч назад`;
  return `${Math.round(h / 24)} дн назад`;
}

function DevicesTab({ opt }: { opt: Options | null }) {
  const [data, setData] = useState<{ devices: Device[]; summary: Summary; latest_version: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState<"all" | "offline" | "nomodel" | "problems" | Issue>("all");
  const [showOff, setShowOff] = useState(false);
  const load = useCallback(() => {
    api<typeof data>("/api/showcase/admin/devices").then(setData).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  async function patch(d: Device, p: Partial<Device>) {
    const n = { ...d, ...p };
    try {
      await api(`/api/showcase/admin/devices/${d.id}`, { method: "PUT", body: { model: n.model, label: n.label, is_active: n.is_active } });
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const rows = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (data?.devices ?? []).filter((d) =>
      (showOff || d.is_active)
      && (only !== "offline" || !d.online)
      && (only !== "nomodel" || !d.model)
      && (only !== "problems" || (d.issues?.length ?? 0) > 0)
      && (!(only in ISSUE) || (d.issues ?? []).includes(only as Issue))
      && words.every((w) => [d.shop, d.channel, d.city, d.model, d.label, d.android_model].join(" ").toLowerCase().includes(w)));
  }, [data, q, only, showOff]);

  if (err) return <div className="text-sm text-red-400">{err}</div>;
  if (!data) return <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  const s = data.summary;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          ["Телефонов", s.total], ["На связи сейчас", `${s.online} из ${s.total}`],
          ["Магазинов", s.shops], ["Без модели", s.no_model],
        ].map(([l, n]) => (
          <div key={l as string} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="text-xs text-[var(--text-muted)]">{l}</div>
            <div className="text-2xl font-semibold text-[var(--text)]">{n}</div>
          </div>
        ))}
      </div>
      {/* Здоровье витрин: нажать — показать только такие телефоны */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
          <span className="font-medium text-[var(--text)]">Здоровье витрин</span>
          <span className="text-emerald-400">всё в порядке: {s.ok ?? 0} из {s.total}</span>
          {data.latest_version && <span className="text-xs text-[var(--text-subtle)]">последняя версия приложения {data.latest_version}</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(ISSUE) as Issue[]).map((k) => {
            const n = s[k] ?? 0;
            return (
              <button key={k} onClick={() => setOnly(only === k ? "all" : k)} disabled={!n}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs text-left disabled:opacity-40 ${
                        only === k ? "border-indigo-400 bg-indigo-500/10" : n ? "border-amber-500/50" : "border-[var(--border)]"}`}>
                <b className={n ? "text-amber-500" : "text-[var(--text-subtle)]"}>{n}</b>{" "}
                <span className="text-[var(--text-muted)]">{ISSUE[k]}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
          <input className={`${input} pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Магазин, город, модель…" />
        </div>
        <select className={`${input} w-auto`} value={only} onChange={(e) => setOnly(e.target.value as typeof only)}>
          <option value="all">Все</option>
          <option value="offline">Не на связи</option>
          <option value="nomodel">Без модели</option>
          <option value="problems">С проблемами</option>
          {(Object.keys(ISSUE) as Issue[]).map((k) => <option key={k} value={k}>{ISSUE[k]}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
          <input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> отключённые
        </label>
      </div>
      {data.devices.length === 0 ? (
        <div className="py-10 text-center text-sm text-[var(--text-subtle)]">
          Пока ни один телефон не привязан. Привязка — на вкладке «Привязать телефон».
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface-2)] text-xs text-[var(--text-muted)]">
              <tr>
                <th className="text-left px-3 py-2">Магазин</th>
                <th className="text-left px-3 py-2">Модель</th>
                <th className="text-left px-3 py-2">Где стоит</th>
                <th className="text-left px-3 py-2">Связь</th>
                <th className="text-left px-3 py-2">Заряд</th>
                <th className="text-left px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className={`border-t border-[var(--border)] ${d.is_active ? "" : "opacity-50"}`}>
                  <td className="px-3 py-2 text-[var(--text)]">
                    <div>{d.channel} · {d.shop ?? "—"}</div>
                    <div className="text-xs text-[var(--text-subtle)]">{d.city}</div>
                  </td>
                  <td className="px-3 py-2">
                    <input list="sc-models" defaultValue={d.model ?? ""} placeholder="выбрать"
                           className={`${input} py-1 min-w-[150px] ${d.model ? "" : "border-amber-500/60"}`}
                           onBlur={(e) => e.target.value.trim() !== (d.model ?? "") && void patch(d, { model: e.target.value.trim() || null })} />
                    <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">{[d.android_model, d.device_name].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td className="px-3 py-2">
                    <input defaultValue={d.label ?? ""} placeholder="напр. у кассы" className={`${input} py-1 min-w-[120px]`}
                           onBlur={(e) => e.target.value.trim() !== (d.label ?? "") && void patch(d, { label: e.target.value.trim() || null })} />
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className={d.online ? "text-emerald-400" : "text-red-400"}>●</span>{" "}
                    <span className="text-[var(--text)]">{d.online ? "на связи" : ago(d.last_seen_at)}</span>
                    {d.app_version && <div className="text-[11px] text-[var(--text-subtle)]">версия {d.app_version}</div>}
                    {d.shows_today != null && d.shows_today > 0 && (
                      <div className="text-[11px] text-[var(--text-subtle)]">показов сегодня: {d.shows_today}</div>
                    )}
                    {(d.issues ?? []).filter((x) => x !== "crash" && x !== "offline_1h" && x !== "offline_24h").map((x) => (
                      <div key={x} className="text-[11px] text-amber-500">
                        {ISSUE[x]}{x === "files_missing" && d.files_missing ? ` (${d.files_missing})` : ""}
                      </div>
                    ))}
                    {d.crash && (
                      <details className="text-[11px] text-amber-500 max-w-[260px] whitespace-normal">
                        <summary className="cursor-pointer">был сбой приложения</summary>
                        <pre className="whitespace-pre-wrap break-all text-[10px] text-[var(--text-muted)]">{d.crash.slice(0, 1200)}</pre>
                      </details>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-[var(--text)]">
                    {d.battery != null ? `${d.battery}%${d.charging ? " ⚡" : ""}` : "—"}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button onClick={() => void patch(d, { is_active: !d.is_active })}
                            className={`text-xs ${d.is_active ? "text-red-400" : "text-indigo-400"}`}>
                      {d.is_active ? "Отключить" : "Включить"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <datalist id="sc-models">{opt?.models.map((m) => <option key={m} value={m} />)}</datalist>
        </div>
      )}
      <p className="text-xs text-[var(--text-subtle)]">
        Модель нужна, чтобы карточки «только для Z9c» шли на нужные телефоны. Проставили модель на одном телефоне —
        следующие такие же при привязке получат её сами. «Отключить» — телефон перестанет получать заставку (например, увезли из магазина).
      </p>
    </div>
  );
}

/* ── QR магазина ──────────────────────────────────────────────────────── */

function QrTab() {
  const s = useShopSearch();
  const [shop, setShop] = useState<Shop | null>(null);
  const [code, setCode] = useState<{ id: number; code: string } | null>(null);
  const qrUrl = shop ? `/api/showcase/admin/shops/${shop.id}/qr.svg` : null;
  useEffect(() => {
    if (!shop) return;
    api<{ code: string }>(`/api/showcase/admin/shops/${shop.id}/code`)
      .then((r) => setCode({ id: shop.id, code: r.code })).catch(() => {});
  }, [shop]);
  function print() {
    if (!shop || !qrUrl) return;
    const w = window.open("", "_blank", "width=600,height=800");
    if (!w) return;
    w.document.write(`<html><head><title>QR витрины</title></head><body style="font-family:sans-serif;text-align:center;padding:40px">
      <h2>Витрина NOVA</h2><p>${shop.channel} · ${shop.name}${shop.city ? " · " + shop.city : ""}</p>
      <img src="${qrUrl}" style="width:320px;height:320px" onload="setTimeout(()=>print(),300)"/>
      <p style="color:#666">Откройте приложение «Витрина NOVA» на демо-телефоне и наведите камеру на этот код.</p></body></html>`);
    w.document.close();
  }
  return (
    <div className="grid gap-5 md:grid-cols-[1fr_340px]">
      <div className="space-y-3">
        <div className="text-sm text-[var(--text)]">Как привязать демо-телефон к магазину:</div>
        <ol className="list-decimal pl-5 space-y-1 text-sm text-[var(--text-muted)]">
          <li>Найдите магазин ниже — появится его QR-код. Его можно распечатать или показать с экрана.</li>
          <li>На демо-телефоне установите приложение «Витрина NOVA» (APK будет в «Материалы → APK»).</li>
          <li>В приложении нажмите «Привязать» и наведите камеру на QR. Один QR подходит для всех телефонов магазина.</li>
          <li>Телефон появится на вкладке «Телефоны». Проверьте, что у него стоит модель.</li>
        </ol>
        <ShopSearch q={s.q} setQ={s.setQ} found={s.found} onPick={(x) => { setShop(x); s.clear(); }} />
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col items-center gap-3 min-h-[240px] justify-center">
        {shop && qrUrl ? (
          <>
            <div className="text-sm text-center text-[var(--text)]">{shop.channel} · {shop.name}<div className="text-xs text-[var(--text-subtle)]">{shop.city}</div></div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrUrl} alt="QR магазина" className="w-60 h-60 bg-white rounded-lg p-2" />
            {code?.id === shop.id && (
              <div className="text-center text-xs text-[var(--text-subtle)]">
                Если камера не читает — код вручную:
                <div className="font-mono text-sm text-[var(--text)] select-all break-all">{code.code}</div>
              </div>
            )}
            <button onClick={print} className={`${btn} bg-indigo-500 text-white`}><Printer size={15} /> Распечатать</button>
          </>
        ) : (
          <div className="text-sm text-[var(--text-subtle)] flex flex-col items-center gap-2"><QrCode size={40} /> Выберите магазин</div>
        )}
      </div>
    </div>
  );
}
