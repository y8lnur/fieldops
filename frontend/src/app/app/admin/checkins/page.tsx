"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Briefcase,
  CalendarCheck,
  Camera,
  Clock,
  FileSpreadsheet,
  Loader2,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Users,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { canReviewCheckins, isCheckinAdmin, useAuth } from "@/lib/auth";
import { downloadXlsx } from "@/lib/exportXlsx";
import { StaffVisits } from "@/components/checkins/StaffVisits";
import { CheckinAttempts } from "@/components/checkins/CheckinAttempts";

type Row = {
  id: number;
  promoter_id: number;
  promoter_name: string | null;
  channel: string | null;
  shop_id: number | null;
  shop_name: string | null;
  region: string | null;
  city: string | null;
  checkin_at: string | null;
  checkout_at: string | null;
  duration_hours: number | null;
  distance_m: number | null;
  checkin_geo_age_s?: number | null;
  checkout_geo_age_s?: number | null;
  fraud_score: number;
  fraud_flags: string | null;
  who?: string;
  source: string;
  has_checkin_photo: boolean;
  has_checkout_photo: boolean;
  review_status: string;
  review_note: string | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  checkin_challenge_code: string | null;
  checkin_challenge_ok: boolean | null;
  checkout_challenge_code: string | null;
  checkout_challenge_ok: boolean | null;
  face_match_cos: number | null;
  checkin_lat?: number | null;
  checkin_lon?: number | null;
  checkout_lat?: number | null;
  checkout_lon?: number | null;
  shop_has_coords?: boolean;
};

type Summary = {
  total: number;
  flagged: number;
  open_now: number;
  promoters: number;
  app_count: number;
  import_count: number;
  pending: number;
  open_promoters: number;
  open_staff: number;
  staff: number;
};

type ListOut = {
  rows: Row[];
  total: number;
  summary: Summary;
  channels: string[];
  regions: string[];
  cities?: string[];
};

const FLAG_LABEL: Record<string, string> = {
  far: "далеко (чекин)",
  checkout_far: "далеко (чекаут)",
  staticgps: "подмена GPS?",
  screenphoto: "фото с экрана?",
  lowacc: "слабый GPS",
  geo_old: "старое место (чекин)",
  geo_old_out: "старое место (чекаут)",
  longdur: "длинная смена",
  shortdur: "короткая смена",
  nocheckout: "без чекаута",
  offhours: "вне рабочих часов",
  shop_nogeo: "нет координат",
  nonce_fail: "число не в кадре",
  nonce_none: "без числа",
  noface: "нет лица",
  wrongface: "не тот человек?",
  slowcode: "долго снимал (чекин)",
  slowcode_out: "долго снимал (чекаут)",
  samephoto: "то же фото (чекин)",
  samephoto_out: "то же фото (чекаут)",
  late: "опоздание",
  early: "ранний уход",
  offday: "отметка в выходной",
};

// Порог SFace: cos >= 0.363 — тот же человек (см. backend app/core/face.py).
const FACE_SAME_THRESHOLD = 0.363;

// Отметки без пометок сервер принимает сам через сутки (auto_accept_clean) с этой заметкой.
const AUTO_NOTE = "Принято автоматически: без пометок";
const isAuto = (r: { reviewed_by: string | null; review_note: string | null }) => !r.reviewed_by && r.review_note === AUTO_NOTE;

const REVIEW_LABEL: Record<string, string> = {
  pending: "не проверен",
  fraud: "фрод",
  ok: "ок",
  archived: "архив EKVIO",
};
const REVIEW_BADGE: Record<string, string> = {
  pending: "bg-[var(--surface-3)] text-[var(--text-muted)]",
  fraud: "bg-rose-500/15 text-rose-300",
  ok: "bg-emerald-500/15 text-emerald-300",
  archived: "bg-[var(--surface-3)] text-[var(--text-muted)]",
};

const inputCls =
  "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)] placeholder:text-[var(--text-subtle)]";

const fmt = (n: number) => new Intl.NumberFormat("ru-RU").format(n);

const fmtTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

const fmtDur = (h: number | null) => {
  if (h == null) return "—";
  const t = Math.round(h * 60);
  return t >= 60 ? `${Math.floor(t / 60)} ч ${t % 60} м` : `${t} м`;
};

const fmtAge = (s: number) => (s < 120 ? `${s} с` : `${Math.round(s / 60)} мин`);
const fmtDist = (m: number | null) => {
  if (m == null) return "—";
  return m >= 1000 ? `${(m / 1000).toFixed(1)} км` : `${Math.round(m)} м`;
};

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  // Местная дата (не toISOString: в UTC до 05:00 по Алматы это ещё вчера).
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function AdminCheckinsPage() {
  const { user } = useAuth();
  const [data, setData] = useState<ListOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);

  const [dateFrom, setDateFrom] = useState(isoDaysAgo(0));
  const [dateTo, setDateTo] = useState(isoDaysAgo(0));
  const [channel, setChannel] = useState("");
  const [region, setRegion] = useState("");
  const [city, setCity] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [reviewFilter, setReviewFilter] = useState("");
  const [who, setWho] = useState("");
  const [showVisits, setShowVisits] = useState(false);
  const [showAttempts, setShowAttempts] = useState(false);
  const [openOnly, setOpenOnly] = useState(false);
  const [q, setQ] = useState("");
  const [reviewRow, setReviewRow] = useState<Row | null>(null);

  const [loadingMore, setLoadingMore] = useState(false);
  const [exporting, setExporting] = useState(false);

  const buildQs = useCallback(() => {
    const qs = new URLSearchParams();
    qs.set("date_from", dateFrom);
    qs.set("date_to", dateTo);
    if (channel) qs.set("channel", channel);
    if (region) qs.set("region", region);
    if (city) qs.set("city", city);
    if (flaggedOnly) qs.set("flagged_only", "true");
    if (reviewFilter) qs.set("review_status", reviewFilter);
    if (who) qs.set("who", who);
    if (openOnly) qs.set("open_only", "true");
    if (q.trim()) qs.set("q", q.trim());
    return qs;
  }, [dateFrom, dateTo, channel, region, city, flaggedOnly, reviewFilter, who, openOnly, q]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await api<ListOut>(`/api/admin/checkins?${buildQs().toString()}`);
      setData(r);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [buildQs]);

  // Догрузить следующую страницу (offset = сколько уже показано).
  const loadMore = useCallback(async () => {
    if (!data) return;
    setLoadingMore(true);
    try {
      const qs = buildQs();
      qs.set("offset", String(data.rows.length));
      const r = await api<ListOut>(`/api/admin/checkins?${qs.toString()}`);
      setData((prev) => (prev ? { ...prev, rows: [...prev.rows, ...r.rows] } : r));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }, [data, buildQs]);

  // Excel: тянем ВЕСЬ диапазон по текущим фильтрам (не только показанное).
  const exportXlsx = useCallback(async () => {
    setExporting(true);
    try {
      const qs = buildQs();
      qs.set("limit", "20000");
      const r = await api<ListOut>(`/api/admin/checkins?${qs.toString()}`);
      await downloadXlsx<Row>("checkins", "Чекины", [
        { header: "Промоутер", value: (x) => x.promoter_name ?? `#${x.promoter_id}` },
        { header: "Канал", value: (x) => x.channel },
        { header: "Магазин", value: (x) => x.shop_name },
        { header: "Регион", value: (x) => x.region },
        { header: "Город", value: (x) => x.city },
        { header: "Чекин", value: (x) => x.checkin_at?.replace("T", " ").slice(0, 16) },
        { header: "Чекаут", value: (x) => x.checkout_at?.replace("T", " ").slice(0, 16) },
        { header: "Часы", value: (x) => x.duration_hours },
        { header: "Дистанция, м", value: (x) => x.distance_m },
        { header: "Флаги", value: (x) => (x.fraud_flags ?? "").split(",").filter(Boolean).map((f) => FLAG_LABEL[f] ?? f).join(", ") },
        { header: "Фрод-балл", value: (x) => x.fraud_score },
        { header: "Число (чекин)", value: (x) => x.checkin_challenge_code ? `${x.checkin_challenge_code} ${x.checkin_challenge_ok === true ? "да" : x.checkin_challenge_ok === false ? "НЕТ" : "?"}` : null },
        { header: "Число (чекаут)", value: (x) => x.checkout_challenge_code ? `${x.checkout_challenge_code} ${x.checkout_challenge_ok === true ? "да" : x.checkout_challenge_ok === false ? "НЕТ" : "?"}` : null },
        { header: "Лицо (cos)", value: (x) => x.face_match_cos },
        { header: "Проверка", value: (x) => REVIEW_LABEL[x.review_status] ?? x.review_status },
        { header: "Заметка", value: (x) => x.review_note },
        { header: "Источник", value: (x) => x.source },
      ], r.rows);
    } finally {
      setExporting(false);
    }
  }, [buildQs]);

  // Сохранить статус модерации; обновляем строку локально (без полной перезагрузки).
  const saveReview = useCallback(
    async (id: number, status: string, note: string) => {
      const updated = await api<Row>(`/api/admin/checkins/${id}/review`, {
        method: "POST",
        body: { status, note },
      });
      setData((prev) =>
        prev ? { ...prev, rows: prev.rows.map((r) => (r.id === id ? updated : r)) } : prev,
      );
    },
    [],
  );

  // Удаление (admin): строка уходит из списка сразу.
  const deleteCheckin = useCallback(async (id: number, reason: string) => {
    await api(`/api/admin/checkins/${id}/delete`, { method: "POST", body: { reason } });
    setData((prev) => (prev ? { ...prev, rows: prev.rows.filter((r) => r.id !== id) } : prev));
  }, []);
  const [showDeleted, setShowDeleted] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  if (!user) return null;
  if (!isCheckinAdmin(user)) {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200 flex items-start gap-3">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
        <div>Раздел недоступен.</div>
      </div>
    );
  }

  const s = data?.summary;

  return (
    <div className="space-y-5">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Admin</div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">Чекины промоутеров</h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Отметки на смене: время, магазин, дистанция, фото и фрод-флаги.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowVisits(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            Визиты РМ/БА
          </button>
          {showVisits && <StaffVisits onClose={() => setShowVisits(false)} isAdmin={user.role === "admin"} />}
          <button
            onClick={() => setShowAttempts(true)}
            title="Все нажатия «Отметиться» с телефонов, включая сорвавшиеся"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            Попытки
          </button>
          {showAttempts && <CheckinAttempts onClose={() => setShowAttempts(false)} />}
          {user.role === "admin" && (
            <button
              onClick={() => setShowDeleted(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              Удалённые
            </button>
          )}
          <button
            onClick={() => void exportXlsx()}
            disabled={exporting || loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
          >
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <FileSpreadsheet size={13} />}
            Excel
          </button>
          <button
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
          >
            {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            Обновить
          </button>
        </div>
      </header>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">{error}</div>
      )}

      {/* KPIs */}
      {s && (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          {/* Карточки — быстрые фильтры: нажатие ставит фильтр, повторное — снимает. */}
          {(() => {
            const preset = (p: { who?: string; open?: boolean; flagged?: boolean; review?: string }) => ({
              active: who === (p.who ?? "") && openOnly === !!p.open && flaggedOnly === !!p.flagged && reviewFilter === (p.review ?? ""),
              apply: () => {
                const same = who === (p.who ?? "") && openOnly === !!p.open && flaggedOnly === !!p.flagged && reviewFilter === (p.review ?? "");
                setWho(same ? "" : p.who ?? "");
                setOpenOnly(same ? false : !!p.open);
                setFlaggedOnly(same ? false : !!p.flagged);
                setReviewFilter(same ? "" : p.review ?? "");
              },
            });
            const cards = [
              { p: {}, icon: CalendarCheck, tone: "indigo" as const, title: "Отметок", value: s.total, sub: "все за период" },
              // Все, кто отметился за период (и закончившие смену); на смене — подписью.
              { p: { who: "promoter" }, icon: Users, tone: "emerald" as const, title: "Промоутеры", value: s.promoters, sub: `отметились · на смене ${fmt(s.open_promoters)}` },
              { p: { who: "staff_all" }, icon: Briefcase, tone: "sky" as const, title: "Менеджеры", value: s.staff, sub: `RM / BA / тренеры · на смене ${fmt(s.open_staff)}` },
              { p: { open: true }, icon: Clock, tone: "amber" as const, title: "Сейчас на смене", value: s.open_promoters + s.open_staff, sub: "без чекаута, все" },
              { p: { flagged: true }, icon: ShieldAlert, tone: "rose" as const, title: "С флагами", value: s.flagged, sub: "требуют внимания" },
              { p: { flagged: true, review: "pending" }, icon: AlertTriangle, tone: "amber" as const, title: "Непроверенных", value: s.pending, sub: "с флагами, в очереди" },
            ];
            return cards.map((c) => {
              const pr = preset(c.p);
              return (
                <Kpi key={c.title} icon={c.icon} tone={c.tone} title={c.title} value={fmt(c.value)} subtitle={c.sub}
                     active={c.title !== "Отметок" && pr.active} onClick={pr.apply} />
              );
            });
          })()}
        </div>
      )}

      {/* Filters */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 lg:p-4">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-3">
          <Field label="С даты">
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={inputCls} />
          </Field>
          <Field label="По дату">
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Канал">
            <select value={channel} onChange={(e) => setChannel(e.target.value)} className={inputCls}>
              <option value="">Все</option>
              {(data?.channels ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Регион">
            <select value={region} onChange={(e) => { setRegion(e.target.value); setCity(""); }} className={inputCls}>
              <option value="">Все</option>
              {(data?.regions ?? []).map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </Field>
          <Field label="Город">
            <select value={city} onChange={(e) => setCity(e.target.value)} className={inputCls}>
              <option value="">Все</option>
              {(data?.cities ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Кто">
            <select value={who} onChange={(e) => setWho(e.target.value)} className={inputCls}>
              <option value="">Все</option>
              {Object.entries(WHO_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Проверка">
            <select value={reviewFilter} onChange={(e) => setReviewFilter(e.target.value)} className={inputCls}>
              <option value="">Все</option>
              <option value="pending">Не проверены</option>
              <option value="fraud">Фрод</option>
              <option value="ok">Ок</option>
            </select>
          </Field>
          <Field label="Поиск">
            <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="промоутер / магазин" className={inputCls} />
          </Field>
          <Field label="">
            <label className="flex items-center gap-2 h-[34px] px-1 cursor-pointer select-none">
              <input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} className="accent-rose-500" />
              <span className="text-sm text-[var(--text-muted)]">Только с флагами</span>
            </label>
          </Field>
        </div>
      </section>

      {/* Table */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
        <div className="flex items-baseline justify-between mb-3 gap-2">
          <div className="text-sm font-semibold text-[var(--text)]">Список чекинов</div>
          <div className="text-xs text-[var(--text-subtle)]">
            {data ? `${data.rows.length} из ${fmt(data.total)}` : ""}
          </div>
        </div>
        {loading && !data ? (
          <div className="py-10 text-center text-sm text-[var(--text-subtle)]">
            <Loader2 size={16} className="animate-spin inline mr-2" />Загружаем…
          </div>
        ) : data && data.rows.length === 0 ? (
          <div className="py-10 text-center text-sm text-[var(--text-subtle)]">За выбранный период чекинов нет.</div>
        ) : (
          <div className="md:-mx-5 md:max-h-[640px] md:overflow-auto">
            {/* Телефон: карточки вместо широкой таблицы */}
            <div className="md:hidden space-y-2">
              {(data?.rows ?? []).map((r) => (
                <CheckinCard
                  key={r.id}
                  r={r}
                  canReview={canReviewCheckins(user) || user.role === "admin"}
                  onPhoto={setPhoto}
                  onReview={() => setReviewRow(r)}
                />
              ))}
            </div>
            <table className="min-w-full text-sm hidden md:table">
              <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
                <tr>
                  <th className="text-left px-5 py-2 font-medium">Промоутер</th>
                  <th className="text-left px-3 py-2 font-medium">Магазин</th>
                  <th className="text-left px-3 py-2 font-medium">Чекин → Чекаут</th>
                  <th className="text-right px-3 py-2 font-medium">Длит.</th>
                  <th className="text-right px-3 py-2 font-medium">Дист.</th>
                  <th className="text-left px-3 py-2 font-medium">Флаги</th>
                  <th className="text-center px-3 py-2 font-medium">Число</th>
                  <th className="text-center px-3 py-2 font-medium">Фото</th>
                  <th className="text-left px-3 py-2 font-medium">Проверка</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]/40">
                {(data?.rows ?? []).map((r) => {
                  const flags = (r.fraud_flags ?? "").split(",").filter(Boolean);
                  return (
                    <tr key={r.id} className="hover:bg-[var(--surface-2)]">
                      <td className="px-5 py-1.5 max-w-[180px]">
                        <div className="text-[var(--text)] text-xs truncate">{r.promoter_name ?? `#${r.promoter_id}`}</div>
                        <div className="text-[10px] text-[var(--text-subtle)] flex items-center gap-1.5">
                          {r.channel && <span className="rounded bg-[var(--surface-3)] px-1">{r.channel}</span>}
                          {r.source === "app" ? null : r.source === "staff" ? (
                            <span className="text-sky-400">{WHO_LABEL[r.who ?? "staff"] ?? "сотрудник"}</span>
                          ) : (
                            <span className="text-[var(--text-subtle)]">импорт</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-1.5 max-w-[200px]">
                        <div className="text-[var(--text)] text-xs truncate">{r.shop_name ?? "—"}</div>
                        <div className="text-[10px] text-[var(--text-subtle)] flex items-center gap-1 truncate">
                          {(r.region || r.city) && <MapPin size={9} />}
                          {[r.region, r.city].filter(Boolean).join(" · ")}
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-xs text-[var(--text-muted)] whitespace-nowrap tabular-nums">
                        {fmtTime(r.checkin_at)}
                        <span className="text-[var(--text-subtle)]"> → </span>
                        {r.checkout_at ? (
                          fmtTime(r.checkout_at)
                        ) : r.checkin_at && new Date(r.checkin_at).toDateString() !== new Date().toDateString() ? (
                          <span className="text-amber-300">без чекаута</span>
                        ) : (
                          <span className="text-emerald-300">на смене</span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-[var(--text-muted)] text-xs">{fmtDur(r.duration_hours)}</td>
                      <td className={`px-3 py-1.5 text-right tabular-nums text-xs ${r.distance_m != null && r.distance_m > 1000 ? "text-rose-400" : "text-[var(--text-muted)]"}`}>
                        {fmtDist(r.distance_m)}
                        {r.checkin_lat != null && r.checkin_lon != null && (
                          <a
                            href={gisUrl(r.checkin_lat, r.checkin_lon)}
                            target="_blank"
                            rel="noreferrer"
                            className="ml-1 text-indigo-400 hover:underline"
                            title="Где была отметка — открыть в 2GIS"
                          >
                            2GIS
                          </a>
                        )}
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex flex-wrap gap-1">
                          {flags.length === 0 ? (
                            <span className="text-[var(--text-subtle)] text-xs">—</span>
                          ) : (
                            flags.map((f) => (
                              <span key={f} className="rounded bg-amber-500/15 text-amber-300 px-1.5 py-0.5 text-[10px] whitespace-nowrap">
                                {FLAG_LABEL[f] ?? f}
                              </span>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex flex-col items-start gap-0.5">
                          {/* Число-челлендж — только у промоутеров; у RM/BA его нет по правилам. */}
                          {r.source !== "staff" && (
                            <>
                              <ChallengeBadge code={r.checkin_challenge_code} ok={r.checkin_challenge_ok} label="in" />
                              <ChallengeBadge code={r.checkout_challenge_code} ok={r.checkout_challenge_ok} label="out" />
                            </>
                          )}
                          {r.face_match_cos != null && (
                            <span
                              className={`text-[10px] tabular-nums ${r.face_match_cos >= FACE_SAME_THRESHOLD ? "text-emerald-300" : "text-rose-300"}`}
                              title={`сверка лица с эталоном (cos, порог ${FACE_SAME_THRESHOLD})`}
                            >
                              лицо: {r.face_match_cos.toFixed(2)} {r.face_match_cos >= FACE_SAME_THRESHOLD ? "✓" : "✗"}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex items-center justify-center gap-1">
                          <PhotoThumb show={r.has_checkin_photo} id={r.id} which="checkin" onOpen={setPhoto} label="in" />
                          <PhotoThumb show={r.has_checkout_photo} id={r.id} which="checkout" onOpen={setPhoto} label="out" />
                        </div>
                      </td>
                      <td className="px-3 py-1.5">
                        <button
                          onClick={() => canReviewCheckins(user) && setReviewRow(r)}
                          disabled={!canReviewCheckins(user)}
                          title={r.review_note ?? (r.reviewed_by ? `проверил: ${r.reviewed_by}` : "проверить")}
                          className={`rounded px-1.5 py-0.5 text-[10px] whitespace-nowrap hover:ring-1 hover:ring-[var(--border-strong)] ${REVIEW_BADGE[r.review_status] ?? REVIEW_BADGE.pending}`}
                        >
                          {REVIEW_LABEL[r.review_status] ?? r.review_status}
                          {r.review_note && !isAuto(r) ? " ✎" : isAuto(r) ? " · авто" : ""}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {data && data.rows.length < data.total && (
              <div className="py-3 text-center">
                <button
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
                >
                  {loadingMore ? <Loader2 size={13} className="animate-spin inline mr-1" /> : null}
                  Показать ещё ({fmt(data.total - data.rows.length)} осталось)
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Review modal */}
      {reviewRow && (
        <ReviewModal
          row={reviewRow}
          canResetFaceRef={canReviewCheckins(user)}
          isAdmin={user.role === "admin"}
          canDelete={user.role === "admin"}
          onClose={() => setReviewRow(null)}
          onSave={saveReview}
          onDelete={deleteCheckin}
        />
      )}

      {showDeleted && <DeletedPanel onClose={() => setShowDeleted(false)} onRestored={() => void load()} />}

      {/* Photo lightbox */}
      {photo && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPhoto(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo} alt="Фото чекина" className="max-h-[90vh] max-w-[90vw] rounded-lg shadow-2xl" />
        </div>
      )}
    </div>
  );
}

function ReviewModal({
  row,
  canResetFaceRef,
  isAdmin,
  canDelete,
  onClose,
  onSave,
  onDelete,
}: {
  row: Row;
  canResetFaceRef: boolean;
  isAdmin: boolean;
  canDelete: boolean;
  onClose: () => void;
  onSave: (id: number, status: string, note: string) => Promise<void>;
  onDelete: (id: number, reason: string) => Promise<void>;
}) {
  const [note, setNote] = useState(isAuto(row) ? "" : row.review_note ?? "");
  const [saving, setSaving] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [refReset, setRefReset] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const [shopCoordsSet, setShopCoordsSet] = useState(false);
  const setShopCoords = async (overwrite = false) => {
    setErr(null);
    try {
      await api(`/api/admin/checkins/${row.id}/shop-coords`, { method: "POST", body: { which: "checkin", overwrite } });
      setShopCoordsSet(true);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    }
  };
  const [delReason, setDelReason] = useState("");
  const flags = (row.fraud_flags ?? "").split(",").filter(Boolean);

  const doDelete = async () => {
    setSaving("delete");
    setErr(null);
    try {
      await onDelete(row.id, delReason);
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSaving(null);
    }
  };

  const resetFaceRef = async () => {
    setErr(null);
    try {
      await api(`/api/admin/checkins/face-ref/reset`, {
        method: "POST",
        body: { promoter_id: row.promoter_id },
      });
      setRefReset(true);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    }
  };

  const apply = async (status: string) => {
    setSaving(status);
    setErr(null);
    try {
      await onSave(row.id, status, note);
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div>
          <div className="text-sm font-semibold text-[var(--text)]">Проверка чекина</div>
          <div className="text-xs text-[var(--text-subtle)] mt-1">
            {row.promoter_name ?? `#${row.promoter_id}`} · {row.shop_name ?? "—"}
          </div>
          <div className="text-xs text-[var(--text-subtle)]">{fmtTime(row.checkin_at)}</div>
          <div className="flex flex-wrap gap-3 mt-1 text-xs">
            {row.checkin_lat != null && row.checkin_lon != null && (
              <a href={gisUrl(row.checkin_lat, row.checkin_lon)} target="_blank" rel="noreferrer" className="text-indigo-400 underline">
                Чекин на карте 2GIS
              </a>
            )}
            {row.checkout_lat != null && row.checkout_lon != null && (
              <a href={gisUrl(row.checkout_lat, row.checkout_lon)} target="_blank" rel="noreferrer" className="text-indigo-400 underline">
                Чекаут на карте 2GIS
              </a>
            )}
          </div>
          {!row.shop_has_coords && row.checkin_lat != null && canResetFaceRef && (
            <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] text-[var(--text-muted)]">
              {shopCoordsSet ? (
                <span className="text-emerald-400">Координаты магазина сохранены из этой отметки</span>
              ) : (
                <>
                  У магазина нет координат. Если отметка точно в магазине (проверьте по 2GIS):{" "}
                  <button onClick={() => void setShopCoords()} className="text-amber-300 underline">
                    взять координаты магазина из этой отметки
                  </button>
                </>
              )}
            </div>
          )}
          {/* Магазин с координатами, но отметка далеко: если в 2GIS видно, что
              человек в магазине — значит, неверна точка магазина (только админ). */}
          {/* Телефон прислал место из памяти (GPS в помещении не поймался) — оно
              могло быть с дороги к магазину, поэтому «далеко» не значит «не был». */}
          {(row.checkin_geo_age_s ?? 0) > 60 && (
            <div className="mt-2 rounded-lg border border-sky-500/30 bg-sky-500/5 p-2 text-[11px] text-[var(--text-muted)]">
              Место на чекине телефон получил {fmtAge(row.checkin_geo_age_s ?? 0)} назад — свежего GPS не было
              (обычно в помещении). Оно могло быть с дороги к магазину: смотрите фото.
            </div>
          )}
          {row.shop_has_coords && isAdmin && row.checkin_lat != null && (row.distance_m ?? 0) > 1000
            && (row.checkin_geo_age_s ?? 0) <= 60 && (
            <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] text-[var(--text-muted)]">
              {shopCoordsSet ? (
                <span className="text-emerald-400">Координаты магазина исправлены по этой отметке</span>
              ) : (
                <>
                  Отметка в {fmtDist(row.distance_m)} от магазина. Если по 2GIS человек точно в магазине — неверна точка магазина:{" "}
                  <button onClick={() => void setShopCoords(true)} className="text-amber-300 underline">
                    исправить координаты магазина по этой отметке
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {flags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {flags.map((f) => (
              <span key={f} className="rounded bg-amber-500/15 text-amber-300 px-1.5 py-0.5 text-[10px]">
                {FLAG_LABEL[f] ?? f}
              </span>
            ))}
          </div>
        )}

        {row.review_status === "ok" && !row.reviewed_by && row.review_note && (
          <div className="text-[11px] text-[var(--text-subtle)]">
            {row.review_note}{row.reviewed_at ? ` · ${fmtTime(row.reviewed_at)}` : ""}
          </div>
        )}
        {row.review_status !== "pending" && row.reviewed_by && (
          <div className="text-[11px] text-[var(--text-subtle)]">
            Текущий статус: <b>{REVIEW_LABEL[row.review_status]}</b> · {row.reviewed_by}
            {row.reviewed_at ? ` · ${fmtTime(row.reviewed_at)}` : ""}
          </div>
        )}

        <div>
          <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">Заметка</div>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            placeholder="комментарий модератора (необязательно)"
            className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-subtle)] resize-none"
          />
        </div>

        {/* Сброс эталона лица (только админ): если wrongface ложный или человек сменился */}
        {canResetFaceRef && (
          <div className="text-[11px]">
            {refReset ? (
              <span className="text-emerald-300">Эталон сброшен — следующее селфи станет новым эталоном</span>
            ) : (
              <button onClick={() => void resetFaceRef()} className="text-[var(--text-subtle)] underline hover:text-[var(--text)]">
                Сбросить эталон лица промоутера
              </button>
            )}
          </div>
        )}

        {/* Удаление (только admin): отметка уходит в архив, табель/бонус её не видят;
            вернуть можно во вкладке «Удалённые». */}
        {canDelete && (
          <div className="rounded-lg border border-rose-500/30 p-3 space-y-2">
            {!delOpen ? (
              <button onClick={() => setDelOpen(true)} className="text-xs text-rose-300 underline">
                Удалить отметку…
              </button>
            ) : (
              <>
                <div className="text-[11px] text-[var(--text-subtle)]">
                  Отметка пропадёт из табеля, бонуса и покрытия. Вернуть можно во вкладке «Удалённые».
                </div>
                <input
                  autoFocus
                  value={delReason}
                  onChange={(e) => setDelReason(e.target.value)}
                  placeholder="Причина удаления (обязательно)"
                  className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1.5 text-[var(--text)]"
                />
                <div className="flex gap-2">
                  <button
                    onClick={() => void doDelete()}
                    disabled={!!saving || delReason.trim().length < 3}
                    className="rounded-lg bg-rose-600 text-white px-3 py-1.5 text-xs font-medium disabled:opacity-40"
                  >
                    {saving === "delete" ? "…" : "Удалить"}
                  </button>
                  <button onClick={() => setDelOpen(false)} className="text-xs text-[var(--text-subtle)]">
                    Отмена
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {err && <div className="text-xs text-rose-300">{err}</div>}

        <div className="flex items-center gap-2">
          <button
            onClick={() => apply("fraud")}
            disabled={!!saving}
            className="flex-1 rounded-lg bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 px-3 py-2 text-sm font-medium disabled:opacity-50"
          >
            {saving === "fraud" ? "…" : "Фрод"}
          </button>
          <button
            onClick={() => apply("ok")}
            disabled={!!saving}
            className="flex-1 rounded-lg bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 px-3 py-2 text-sm font-medium disabled:opacity-50"
          >
            {saving === "ok" ? "…" : "Ок"}
          </button>
          {row.review_status !== "pending" && (
            <button
              onClick={() => apply("pending")}
              disabled={!!saving}
              className="rounded-lg border border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text)] px-3 py-2 text-sm disabled:opacity-50"
            >
              {saving === "pending" ? "…" : "Снять"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ChallengeBadge({ code, ok, label }: { code: string | null; ok: boolean | null; label: string }) {
  if (!code) return <span className="text-[10px] text-[var(--text-subtle)]">{label}: —</span>;
  const cls = ok === true ? "text-emerald-300" : ok === false ? "text-rose-300" : "text-[var(--text-muted)]";
  const mark = ok === true ? "✓" : ok === false ? "✗" : "?";
  return (
    <span className={`text-[10px] tabular-nums ${cls}`} title={ok === null ? "OCR не проверял" : ok ? "число найдено" : "число НЕ найдено"}>
      {label}: {code} {mark}
    </span>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1 min-h-[14px]">
        {label}
      </div>
      {children}
    </div>
  );
}

function PhotoThumb({
  show,
  id,
  which,
  onOpen,
  label,
}: {
  show: boolean;
  id: number;
  which: "checkin" | "checkout";
  onOpen: (url: string) => void;
  label: string;
}) {
  const url = `/api/promoter/checkin/photo/${id}/${which}`;
  if (!show) {
    return <span className="w-9 h-9 rounded bg-[var(--surface-2)] flex items-center justify-center text-[var(--text-subtle)]" title={`нет фото (${label})`}><Camera size={12} /></span>;
  }
  return (
    <button
      onClick={() => onOpen(url)}
      className="w-9 h-9 rounded overflow-hidden border border-[var(--border)] hover:ring-2 hover:ring-indigo-500 transition"
      title={`Фото ${label}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`${url}?thumb=1`} alt={which} className="w-full h-full object-cover" loading="lazy" />
    </button>
  );
}

const TONE_BG: Record<string, string> = {
  indigo: "bg-indigo-500/10 text-indigo-400",
  rose: "bg-rose-500/10 text-rose-400",
  emerald: "bg-emerald-500/10 text-emerald-400",
  amber: "bg-amber-500/10 text-amber-400",
  sky: "bg-sky-500/10 text-sky-400",
};

function Kpi({
  icon: Icon,
  tone,
  title,
  value,
  subtitle,
  active,
  onClick,
}: {
  icon: typeof Users;
  tone: keyof typeof TONE_BG;
  title: string;
  value: string;
  subtitle?: string;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`text-left rounded-xl border bg-[var(--surface)] p-3 lg:p-5 transition hover:border-indigo-400/60 ${
        active ? "border-indigo-500 ring-1 ring-indigo-500/40" : "border-[var(--border)]"
      }`}
    >
      <div className="flex items-start justify-between">
        <div className="text-[10px] lg:text-xs uppercase tracking-wider text-[var(--text-subtle)]">{title}</div>
        <div className={`w-7 h-7 lg:w-8 lg:h-8 rounded-lg flex items-center justify-center ${TONE_BG[tone]}`}>
          <Icon size={15} />
        </div>
      </div>
      <div className="mt-2 lg:mt-3 text-xl lg:text-3xl font-semibold tabular-nums tracking-tight text-[var(--text)]">{value}</div>
      {subtitle && <div className="text-[10px] lg:text-xs text-[var(--text-subtle)] mt-1">{subtitle}</div>}
    </button>
  );
}


type DeletedRow = {
  checkin_id: number;
  promoter_name: string | null;
  shop_name: string | null;
  checkin_at: string | null;
  checkout_at: string | null;
  source: string | null;
  fraud_flags: string | null;
  who?: string;
  reason: string | null;
  deleted_by: string | null;
  deleted_at: string;
};

/** Архив удалённых отметок (admin): кто, когда, почему + «Вернуть». */
function DeletedPanel({ onClose, onRestored }: { onClose: () => void; onRestored: () => void }) {
  const [rows, setRows] = useState<DeletedRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    api<DeletedRow[]>("/api/admin/checkins/deleted").then(setRows).catch((e) => setErr(String(e)));
  }, []);
  const restore = async (id: number) => {
    setBusy(id);
    setErr(null);
    try {
      await api(`/api/admin/checkins/deleted/${id}/restore`, { method: "POST" });
      setRows((r) => (r ? r.filter((x) => x.checkin_id !== id) : r));
      onRestored();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="w-full max-w-3xl max-h-[80vh] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold text-[var(--text)]">Удалённые отметки</div>
          <button onClick={onClose} className="text-[var(--text-subtle)] text-sm">Закрыть</button>
        </div>
        {err && <div className="text-xs text-rose-300">{err}</div>}
        {!rows ? (
          <div className="text-xs text-[var(--text-subtle)]">Загрузка…</div>
        ) : rows.length === 0 ? (
          <div className="text-xs text-[var(--text-subtle)]">Удалённых отметок нет</div>
        ) : (
          <table className="w-full text-xs">
            <thead className="text-[var(--text-subtle)] text-left">
              <tr>
                <th className="py-1">Кто отмечался</th><th>Магазин</th><th>Когда</th><th>Причина</th><th>Удалил</th><th></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.map((r) => (
                <tr key={r.checkin_id}>
                  <td className="py-1.5 text-[var(--text)]">{r.promoter_name ?? "—"}</td>
                  <td className="max-w-[160px] truncate">{r.shop_name ?? "—"}</td>
                  <td className="whitespace-nowrap">{r.checkin_at ? fmtTime(r.checkin_at) : "—"}</td>
                  <td className="max-w-[180px] truncate" title={r.reason ?? ""}>{r.reason}</td>
                  <td className="whitespace-nowrap">{r.deleted_by ?? "—"} · {fmtTime(r.deleted_at)}</td>
                  <td>
                    <button
                      onClick={() => void restore(r.checkin_id)}
                      disabled={busy === r.checkin_id}
                      className="text-indigo-400 underline disabled:opacity-50"
                    >
                      {busy === r.checkin_id ? "…" : "Вернуть"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}


/** Ссылка на точку в 2GIS (lon,lat — порядок 2GIS). */
function gisUrl(lat: number, lon: number): string {
  return `https://2gis.kz/geo/${lon}%2C${lat}?m=${lon}%2C${lat}%2F18`;
}


/** Карточка отметки для телефона: всё главное без горизонтальной прокрутки. */
function CheckinCard({
  r,
  canReview,
  onPhoto,
  onReview,
}: {
  r: Row;
  canReview: boolean;
  onPhoto: (url: string) => void;
  onReview: () => void;
}) {
  const flags = (r.fraud_flags ?? "").split(",").filter(Boolean);
  const stale = !r.checkout_at && r.checkin_at && new Date(r.checkin_at).toDateString() !== new Date().toDateString();
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-[var(--text)] truncate">{r.promoter_name ?? `#${r.promoter_id}`}</div>
          <div className="text-[11px] text-[var(--text-subtle)] flex items-center gap-1.5 flex-wrap">
            {r.channel && <span className="rounded bg-[var(--surface-3)] px-1">{r.channel}</span>}
            {r.source !== "app" && (
              <span className={r.source === "staff" ? "text-sky-400" : ""}>
                {r.source === "staff" ? (WHO_LABEL[r.who ?? "staff"] ?? "сотрудник") : "импорт"}
              </span>
            )}
          </div>
        </div>
        <button
          onClick={onReview}
          disabled={!canReview}
          className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs ${REVIEW_BADGE[r.review_status] ?? REVIEW_BADGE.pending}`}
        >
          {REVIEW_LABEL[r.review_status] ?? r.review_status}
          {r.review_note && !isAuto(r) ? " ✎" : isAuto(r) ? " · авто" : ""}
        </button>
      </div>

      <div className="text-xs text-[var(--text)] leading-snug">{r.shop_name ?? "—"}</div>
      <div className="text-[11px] text-[var(--text-subtle)]">{[r.region, r.city].filter(Boolean).join(" · ")}</div>

      <div className="grid grid-cols-3 gap-2 text-[11px]">
        <div>
          <div className="text-[var(--text-subtle)]">Время</div>
          <div className="text-[var(--text)] tabular-nums">
            {fmtTime(r.checkin_at)} →{" "}
            {r.checkout_at ? fmtTime(r.checkout_at) : (
              <span className={stale ? "text-amber-300" : "text-emerald-300"}>{stale ? "без чекаута" : "на смене"}</span>
            )}
          </div>
        </div>
        <div>
          <div className="text-[var(--text-subtle)]">Длительность</div>
          <div className="text-[var(--text)] tabular-nums">{fmtDur(r.duration_hours)}</div>
        </div>
        <div>
          <div className="text-[var(--text-subtle)]">До магазина</div>
          <div className={`tabular-nums ${r.distance_m != null && r.distance_m > 1000 ? "text-rose-400" : "text-[var(--text)]"}`}>
            {fmtDist(r.distance_m)}
          </div>
        </div>
      </div>

      {flags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {flags.map((f) => (
            <span key={f} className="rounded bg-amber-500/15 text-amber-300 px-1.5 py-0.5 text-[10px]">{FLAG_LABEL[f] ?? f}</span>
          ))}
        </div>
      )}

      <div className="flex items-center gap-3 pt-1">
        <PhotoThumb show={r.has_checkin_photo} id={r.id} which="checkin" onOpen={onPhoto} label="in" />
        <PhotoThumb show={r.has_checkout_photo} id={r.id} which="checkout" onOpen={onPhoto} label="out" />
        <div className="ml-auto flex gap-3 text-xs">
          {r.checkin_lat != null && r.checkin_lon != null && (
            <a href={gisUrl(r.checkin_lat, r.checkin_lon)} target="_blank" rel="noreferrer" className="text-indigo-400 underline">
              чекин 2GIS
            </a>
          )}
          {r.checkout_lat != null && r.checkout_lon != null && (
            <a href={gisUrl(r.checkout_lat, r.checkout_lon)} target="_blank" rel="noreferrer" className="text-indigo-400 underline">
              чекаут 2GIS
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/** Категории отмечающихся (фильтр «Кто» и метка в строке). */
const WHO_LABEL: Record<string, string> = {
  promoter: "Промоутеры",
  RM: "RM",
  BA: "BA",
  TRAINER: "Тренер",
  KAM: "KAM",
  staff: "Сотрудник",
};
