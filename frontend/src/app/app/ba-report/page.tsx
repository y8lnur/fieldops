"use client";

import { fmtDateTime } from "@/lib/format";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, API_URL, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { WeekSelector } from "@/components/WeekSelector";
import { MultiSelect } from "@/components/MultiSelect";

/** Город(а) отчёта хранятся строкой через запятую — территория BA бывает из
 *  нескольких городов (Диляра: Экибастуз + Павлодар + Семей). */
function splitCities(raw: string): string[] {
  return raw
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
}

// ── Типы ответа API ────────────────────────────────────────────────────────

type Week = {
  week_key: number;
  label: string;
  week_start: string;
  week_end: string;
};

type WeeksOut = {
  weeks: Week[];
  default_week_key: number | null;
  edit_window_weeks: number;
};

type Shop = {
  id: number;
  name: string;
  channel: string;
  city: string | null;
  region: string | null;
  has_promoter: boolean;
};

type Suggest = {
  shops_without_promoter: number;
  shops_with_sales: number;
  sales_loaded: boolean;
  promoter_week: number | null;
  so: number | null;
  n600: number | null;
  n600lite: number | null;
  n400z9d: number | null;
  share: number | null;
  share_shops: number;
};

type Plan = {
  year_month: string;
  weeks_in_month: number;
  cities: string[];
  needs_city: boolean;
  so: number | null;
  n600: number | null;
  n600lite: number | null;
  n400z9d: number | null;
  month_so: number | null;
  month_n600: number | null;
  month_n600lite: number | null;
  month_n400z9d: number | null;
};

type Visit = {
  day_idx: number;
  position: number;
  is_dayoff: boolean;
  shop_id: number | null;
  shop_name: string | null;
  purpose: string | null;
  sales_week: number | null;
  nova_share: number | null;
  contact_person: string | null;
  outcome: string | null;
};

type Issue = {
  kind: "stock" | "competitor";
  position: number;
  shop_id: number | null;
  shop_name: string | null;
  text: string;
};

type Report = {
  exists: boolean;
  id: number | null;
  week_key: number;
  week_label: string;
  week_start: string;
  week_end: string;
  user_id: number;
  user_email: string | null;
  ba_name: string | null;
  city: string | null;
  status: string;
  submitted_at: string | null;
  updated_at: string | null;
  can_edit: boolean;
  visits_plan: number | null;
  visits_fact: number | null;
  so_plan: number | null;
  so_fact: number | null;
  n600_plan: number | null;
  n600_fact: number | null;
  n600lite_plan: number | null;
  n600lite_fact: number | null;
  n400z9d_plan: number | null;
  n400z9d_fact: number | null;
  share_plan: number | null;
  share_fact: number | null;
  coffee_breaks: number | null;
  trained_sellers: number | null;
  top_seller: string | null;
  visits: Visit[];
  issues: Issue[];
  shops: Shop[];
  cities: string[];
  suggest: Suggest;
  plan: Plan;
};

type ListRow = {
  user_id: number;
  user_email: string | null;
  ba_name: string | null;
  city: string | null;
  status: string;
  submitted_at: string | null;
  updated_at: string | null;
  visits_count: number;
};

type ListOut = { week_key: number; rows: ListRow[]; missing: ListRow[] };

// ── Локальное состояние формы ──────────────────────────────────────────────

const DAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

type VisitRow = Visit & { uid: string };
type IssueRow = Issue & { uid: string };

/** Числовые метрики блока 1: ключи полей плана/факта + подсказка из базы. */
const METRICS = [
  {
    label: "Количество визитов в магазины",
    plan: "visits_plan",
    fact: "visits_fact",
    suggest: null,
    target: null,
    pct: false,
    int: true,
  },
  {
    label: "Общие продажи (Sell-Out, шт)",
    plan: "so_plan",
    fact: "so_fact",
    suggest: "so",
    target: "so",
    pct: false,
    int: false,
  },
  {
    label: "Продажи N600",
    plan: "n600_plan",
    fact: "n600_fact",
    suggest: "n600",
    target: "n600",
    pct: false,
    int: false,
  },
  {
    label: "Продажи N600 lite",
    plan: "n600lite_plan",
    fact: "n600lite_fact",
    suggest: "n600lite",
    target: "n600lite",
    pct: false,
    int: false,
  },
  {
    label: "Продажи N400/Z9d",
    plan: "n400z9d_plan",
    fact: "n400z9d_fact",
    suggest: "n400z9d",
    target: "n400z9d",
    pct: false,
    int: false,
  },
  {
    label: "Средняя доля Nova в магазинах без промоутеров",
    plan: "share_plan",
    fact: "share_fact",
    suggest: "share",
    target: null,
    pct: true,
    int: false,
  },
] as const;

type MetricKey = (typeof METRICS)[number];
type NumField = MetricKey["plan"] | MetricKey["fact"];

let uidSeq = 0;
const nextUid = () => `r${++uidSeq}`;

/** Из ответа API делаем строки формы: по одной пустой на каждый день без визитов. */
function buildVisitRows(visits: Visit[]): VisitRow[] {
  const out: VisitRow[] = [];
  for (let day = 0; day < 7; day++) {
    const found = visits.filter((v) => v.day_idx === day);
    if (found.length === 0) {
      out.push(emptyVisit(day));
    } else {
      for (const v of found) out.push({ ...v, uid: nextUid() });
    }
  }
  return out;
}

function emptyVisit(day: number): VisitRow {
  return {
    uid: nextUid(),
    day_idx: day,
    position: 0,
    is_dayoff: false,
    shop_id: null,
    shop_name: null,
    purpose: null,
    sales_week: null,
    nova_share: null,
    contact_person: null,
    outcome: null,
  };
}

export default function BaReportPage() {
  const { user } = useAuth();
  const canAccess = user?.role === "admin" || user?.can_fill_ba_report;
  const isAdmin = user?.role === "admin";

  const [weeks, setWeeks] = useState<Week[]>([]);
  const [week, setWeek] = useState<number | null>(null);
  const [ownerId, setOwnerId] = useState<number | null>(null);
  const [data, setData] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Форма
  const [nums, setNums] = useState<Record<string, number | null>>({});
  const [baName, setBaName] = useState("");
  const [city, setCity] = useState("");
  const [coffee, setCoffee] = useState<number | null>(null);
  const [trained, setTrained] = useState<number | null>(null);
  const [topSeller, setTopSeller] = useState("");
  const [visitRows, setVisitRows] = useState<VisitRow[]>([]);
  const [issueRows, setIssueRows] = useState<IssueRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  // Список отчётов недели (для админа)
  const [listing, setListing] = useState<ListOut | null>(null);

  const applyReport = useCallback((r: Report) => {
    setData(r);
    setBaName(r.ba_name ?? "");
    setCity(r.city ?? "");
    // План по продажам приходит с бэкенда уже подставленным из таргетов
    // (поля read-only), здесь только раскладываем ответ по форме.
    const n: Record<string, number | null> = {
      visits_plan: r.visits_plan,
      visits_fact: r.visits_fact,
      so_plan: r.so_plan,
      so_fact: r.so_fact,
      n600_plan: r.n600_plan,
      n600_fact: r.n600_fact,
      n600lite_plan: r.n600lite_plan,
      n600lite_fact: r.n600lite_fact,
      n400z9d_plan: r.n400z9d_plan,
      n400z9d_fact: r.n400z9d_fact,
      share_plan: r.share_plan,
      share_fact: r.share_fact,
    };
    setNums(n);
    setCoffee(r.coffee_breaks);
    setTrained(r.trained_sellers);
    setTopSeller(r.top_seller ?? "");
    setVisitRows(buildVisitRows(r.visits));
    setIssueRows(r.issues.map((i) => ({ ...i, uid: nextUid() })));
    setDirty(false);
  }, []);

  // Недели
  useEffect(() => {
    if (!canAccess) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const w = await api<WeeksOut>("/api/ba-report/weeks");
        if (cancelled) return;
        setWeeks(w.weeks);
        setWeek(w.default_week_key);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof ApiError ? e.message : String(e));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canAccess]);

  // Отчёт выбранной недели
  const loadReport = useCallback(
    async (wk: number, uid: number | null) => {
      setLoading(true);
      setError(null);
      try {
        const qs = uid != null ? `&user_id=${uid}` : "";
        const r = await api<Report>(`/api/ba-report/report?week=${wk}${qs}`);
        applyReport(r);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [applyReport],
  );

  useEffect(() => {
    if (week != null) void loadReport(week, ownerId);
  }, [week, ownerId, loadReport]);

  // Список «кто сдал» — только админу
  useEffect(() => {
    if (!isAdmin || week == null) return;
    let cancelled = false;
    (async () => {
      try {
        const l = await api<ListOut>(`/api/ba-report/list?week=${week}`);
        if (!cancelled) setListing(l);
      } catch {
        if (!cancelled) setListing(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAdmin, week, savedAt]);

  // Подсказка пересчитывается под выбранный город (город меняется до сохранения)
  const cityTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshSuggest = useCallback(
    (nextCity: string) => {
      if (week == null) return;
      if (cityTimer.current) clearTimeout(cityTimer.current);
      cityTimer.current = setTimeout(() => {
        const qs = ownerId != null ? `&user_id=${ownerId}` : "";
        api<Report>(
          `/api/ba-report/report?week=${week}${qs}&city=${encodeURIComponent(nextCity)}`,
        )
          .then((r) =>
            setData((prev) =>
              prev
                ? { ...prev, shops: r.shops, suggest: r.suggest, cities: r.cities }
                : r,
            ),
          )
          .catch(() => undefined);
      }, 400);
    },
    [week, ownerId],
  );

  const setNum = (key: NumField, v: number | null) => {
    setNums((p) => ({ ...p, [key]: v }));
    setDirty(true);
  };

  const patchVisit = (uid: string, patch: Partial<VisitRow>) => {
    setVisitRows((p) => p.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
    setDirty(true);
  };

  const addVisit = (day: number) => {
    setVisitRows((p) => {
      const idx = p.map((r) => r.day_idx).lastIndexOf(day);
      const next = [...p];
      next.splice(idx + 1, 0, emptyVisit(day));
      return next;
    });
    setDirty(true);
  };

  const removeVisit = (uid: string) => {
    setVisitRows((p) => {
      const row = p.find((r) => r.uid === uid);
      if (!row) return p;
      const sameDay = p.filter((r) => r.day_idx === row.day_idx);
      // Последнюю строку дня не удаляем — чистим её.
      if (sameDay.length === 1) {
        return p.map((r) =>
          r.uid === uid ? { ...emptyVisit(row.day_idx), uid } : r,
        );
      }
      return p.filter((r) => r.uid !== uid);
    });
    setDirty(true);
  };

  const addIssue = (kind: "stock" | "competitor") => {
    setIssueRows((p) => [
      ...p,
      { uid: nextUid(), kind, position: 0, shop_id: null, shop_name: null, text: "" },
    ]);
    setDirty(true);
  };

  const patchIssue = (uid: string, patch: Partial<IssueRow>) => {
    setIssueRows((p) => p.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
    setDirty(true);
  };

  const removeIssue = (uid: string) => {
    setIssueRows((p) => p.filter((r) => r.uid !== uid));
    setDirty(true);
  };

  const payload = useCallback(() => {
    const perDay: Record<number, number> = {};
    return {
      week_key: week,
      user_id: ownerId,
      ba_name: baName || null,
      city: city || null,
      ...nums,
      coffee_breaks: coffee,
      trained_sellers: trained,
      top_seller: topSeller || null,
      visits: visitRows.map((r) => {
        const pos = perDay[r.day_idx] ?? 0;
        perDay[r.day_idx] = pos + 1;
        return {
          day_idx: r.day_idx,
          position: pos,
          is_dayoff: r.is_dayoff,
          shop_id: r.shop_id,
          shop_name: r.shop_name,
          purpose: r.purpose,
          sales_week: r.sales_week,
          nova_share: r.nova_share,
          contact_person: r.contact_person,
          outcome: r.outcome,
        };
      }),
      issues: issueRows
        .filter((r) => r.text.trim())
        .map((r, i) => ({
          kind: r.kind,
          position: i,
          shop_id: r.shop_id,
          shop_name: r.shop_name,
          text: r.text,
        })),
    };
  }, [week, ownerId, baName, city, nums, coffee, trained, topSeller, visitRows, issueRows]);

  const save = useCallback(async () => {
    if (week == null) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<Report>("/api/ba-report/report", {
        method: "PUT",
        body: payload(),
      });
      applyReport(r);
      setSavedAt(new Date().toISOString());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [week, payload, applyReport]);

  const submit = useCallback(async () => {
    if (week == null) return;
    if (!confirm("Сдать отчёт? После этого правки будут закрыты.")) return;
    setSaving(true);
    setError(null);
    try {
      // Сначала сохраняем текущие правки, потом закрываем отчёт.
      await api<Report>("/api/ba-report/report", { method: "PUT", body: payload() });
      const r = await api<Report>("/api/ba-report/submit", {
        method: "POST",
        body: { week_key: week, user_id: ownerId },
      });
      applyReport(r);
      setSavedAt(new Date().toISOString());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [week, ownerId, payload, applyReport]);

  const reopen = useCallback(async () => {
    if (week == null) return;
    setSaving(true);
    try {
      const r = await api<Report>("/api/ba-report/reopen", {
        method: "POST",
        body: { week_key: week, user_id: ownerId },
      });
      applyReport(r);
      setSavedAt(new Date().toISOString());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [week, ownerId, applyReport]);

  // Выгружаем неделю целиком: админу — по листу на каждого BA (включая тех, кто
  // не сдал), BA — свой отчёт. Поэтому user_id намеренно НЕ передаём, иначе
  // бэкенд вернёт только выбранного в шапке.
  const exportXlsx = () => {
    if (week == null) return;
    window.open(`${API_URL}/api/ba-report/export.xlsx?week=${week}&_=${Date.now()}`, "_blank");
  };

  const shops = useMemo(() => data?.shops ?? [], [data]);
  const noPromoterShops = useMemo(
    () => shops.filter((s) => !s.has_promoter),
    [shops],
  );
  const readonly = !data?.can_edit;

  // Счётчик визитов из маршрутного листа — подсказка к «Количество визитов».
  const visitsFromRoute = useMemo(
    () =>
      visitRows.filter(
        (r) => !r.is_dayoff && (r.shop_id != null || (r.shop_name ?? "").trim()),
      ).length,
    [visitRows],
  );

  if (!user) return null;
  if (!canAccess) {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200">
        <div className="flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div>
            <div className="font-medium">Доступ запрещён</div>
            <div className="text-sm mt-1 text-amber-200/80">
              Страница доступна администраторам и менеджерам с правом
              «Еженедельный отчёт BA».
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 md:space-y-5 pb-24">
      <header className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="text-[10px] md:text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            BA
          </div>
          <h1 className="text-xl md:text-2xl font-semibold tracking-tight text-[var(--text)]">
            Еженедельный отчёт BA
          </h1>
          <p className="text-sm text-[var(--text-subtle)] mt-1">
            Магазины без промоутеров: результаты недели, маршрутный лист,
            networking и проблемы точек.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={exportXlsx}
            title={
              user?.role === "admin"
                ? "Все BA за выбранную неделю — по листу на каждого"
                : "Ваш отчёт за выбранную неделю"
            }
            className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <Download size={14} />
            {user?.role === "admin" ? "Excel · все BA" : "Excel"}
          </button>
        </div>
      </header>

      <WeekSelector weeks={weeks} selectedWeek={week} onSelect={setWeek} />

      {isAdmin && listing && (
        <BaPicker
          listing={listing}
          selected={ownerId ?? user.id}
          selfId={user.id}
          onSelect={(id) => setOwnerId(id === user.id ? null : id)}
        />
      )}

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {loading || !data ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-[var(--text-subtle)]">
          <Loader2 size={14} className="animate-spin" />
          Загрузка…
        </div>
      ) : (
        <>
          {/* Статус */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <StatusBadge status={data.status} />
            {data.submitted_at && (
              <span className="text-[var(--text-subtle)]">
                сдан {fmtDateTime(data.submitted_at)}
              </span>
            )}
            {!data.submitted_at && data.updated_at && (
              <span className="text-[var(--text-subtle)]">
                изменён {fmtDateTime(data.updated_at)}
              </span>
            )}
            {readonly && (
              <span className="inline-flex items-center gap-1 text-amber-300">
                <Lock size={12} />
                {data.status === "submitted"
                  ? "отчёт сдан — правки закрыты"
                  : "неделя вне окна редактирования"}
              </span>
            )}
            {isAdmin && data.status === "submitted" && (
              <button
                onClick={() => void reopen()}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                <RotateCcw size={12} />
                Вернуть в черновик
              </button>
            )}
          </div>

          {/* Шапка отчёта */}
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 grid gap-3 sm:grid-cols-3">
            <Field label="Период">
              <div className="text-sm text-[var(--text)] py-2">
                {fmtRange(data.week_start, data.week_end)}{" "}
                <span className="text-[var(--text-subtle)]">({data.week_label})</span>
              </div>
            </Field>
            <Field label="ФИО BA">
              <input
                type="text"
                value={baName}
                disabled={readonly}
                onChange={(e) => {
                  setBaName(e.target.value);
                  setDirty(true);
                }}
                placeholder="Имя Фамилия"
                className="inp"
              />
            </Field>
            <Field label="Город(а)">
              <MultiSelect
                label=""
                options={data.cities}
                selected={splitCities(city)}
                disabled={readonly}
                placeholder="все города в скоупе"
                onChange={(v) => {
                  const next = v.join(", ");
                  setCity(next);
                  setDirty(true);
                  refreshSuggest(next);
                }}
              />
            </Field>
          </section>

          {/* 1. Общие результаты недели */}
          <Section
            n={1}
            title="Общие результаты недели (магазины без промоутеров)"
            hint={
              !data.suggest.sales_loaded
                ? "продажи за эту неделю ещё не загружены — подсказок из базы нет, заполняйте руками"
                : data.suggest.shops_without_promoter > 0
                  ? `подсказка посчитана по ${data.suggest.shops_without_promoter} магазинам без промоутера${
                      city ? ` (${city})` : " в вашем скоупе"
                    }`
                  : "магазинов без промоутера не нашлось — подсказки пустые"
            }
          >
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-medium">Показатель</th>
                    <th className="text-center px-3 py-2.5 font-medium w-32">План</th>
                    <th className="text-center px-3 py-2.5 font-medium w-32">Факт</th>
                    <th className="text-center px-3 py-2.5 font-medium w-24">
                      % вып.
                    </th>
                    <th className="text-left px-3 py-2.5 font-medium w-56">
                      Из базы
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {METRICS.map((m) => {
                    const plan = nums[m.plan] ?? null;
                    const fact = nums[m.fact] ?? null;
                    const pct =
                      plan != null && plan !== 0 && fact != null
                        ? (fact / plan) * 100
                        : null;
                    const sug =
                      m.suggest != null
                        ? (data.suggest[m.suggest] as number | null)
                        : m.plan === "visits_plan"
                          ? visitsFromRoute
                          : null;
                    const tgt =
                      m.target != null ? (data.plan[m.target] as number | null) : null;
                    return (
                      <tr key={m.plan} className="hover:bg-[var(--surface-2)]">
                        <td className="px-4 py-2">{m.label}</td>
                        <td className="px-3 py-2 text-center">
                          {tgt != null ? (
                            // План по продажам — из таргетов BA, руками не правится.
                            <span
                              className="inline-flex items-center gap-1 text-sm text-[var(--text)]"
                              title="Недельная доля месячного таргета BA"
                            >
                              {fmtNum(plan ?? tgt)}
                              <Lock size={10} className="text-[var(--text-subtle)]" />
                            </span>
                          ) : (
                            <NumInput
                              value={plan}
                              pct={m.pct}
                              int={m.int}
                              disabled={readonly}
                              onChange={(v) => setNum(m.plan, v)}
                            />
                          )}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <NumInput
                            value={fact}
                            pct={m.pct}
                            int={m.int}
                            disabled={readonly}
                            onChange={(v) => setNum(m.fact, v)}
                          />
                        </td>
                        <td className="px-3 py-2 text-center">
                          <PctCell pct={pct} />
                        </td>
                        <td className="px-3 py-2">
                          {sug == null ? (
                            <span className="text-[var(--text-subtle)] text-xs">—</span>
                          ) : (
                            <button
                              type="button"
                              disabled={readonly}
                              onClick={() => setNum(m.fact, sug)}
                              title="Подставить в «Факт»"
                              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
                            >
                              <Sparkles size={11} className="text-indigo-400" />
                              {m.pct
                                ? `${(sug * 100).toFixed(1)}%`
                                : fmtNum(sug)}
                              {m.plan === "visits_plan" && (
                                <span className="text-[var(--text-subtle)]">
                                  из маршрута
                                </span>
                              )}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="border-t border-[var(--border)] px-4 py-2 space-y-1">
              {data.plan.cities.length > 0 ? (
                <p className="text-[11px] text-[var(--text-subtle)]">
                  <span className="text-[var(--text-muted)]">План по продажам</span>{" "}
                  <Lock size={9} className="inline -mt-0.5" /> не редактируется —
                  месячный таргет BA по магазинам без промоутеров за{" "}
                  {monthLabel(data.plan.year_month)} ({data.plan.cities.join(", ")}:
                  SO {fmtNum(data.plan.month_so ?? 0)}, N600{" "}
                  {fmtNum(data.plan.month_n600 ?? 0)}, N600 lite{" "}
                  {fmtNum(data.plan.month_n600lite ?? 0)}, N400/Z9d{" "}
                  {fmtNum(data.plan.month_n400z9d ?? 0)}) ÷{" "}
                  {data.plan.weeks_in_month} недели месяца. Визиты и доля Nova —
                  руками, таргета на них нет.
                </p>
              ) : data.plan.needs_city ? (
                <p className="text-[11px] text-amber-300/80">
                  <span className="text-amber-300">План</span> — в вашем скоупе много
                  городов с таргетами. Выберите город(а) в шапке отчёта, чтобы
                  подставить план за {monthLabel(data.plan.year_month)}.
                </p>
              ) : (
                <p className="text-[11px] text-[var(--text-subtle)]">
                  <span className="text-[var(--text-muted)]">План</span> — таргета за{" "}
                  {monthLabel(data.plan.year_month)} нет
                  {city ? ` по городам: ${city}` : " (выберите город в шапке)"},
                  вводите руками.
                </p>
              )}
              {data.suggest.sales_loaded && (
                <p className="text-[11px] text-[var(--text-subtle)]">
                  <span className="text-[var(--text-muted)]">Из базы</span> — продажи
                  по {data.suggest.shops_with_sales} магазинам без промоутера, средняя
                  доля Nova по {data.suggest.share_shops}, где IHS за неделю заполнен.
                  {data.suggest.promoter_week != null &&
                    data.suggest.promoter_week !== data.week_key &&
                    ` Расстановка промоутеров взята за ${weekLabel(
                      data.suggest.promoter_week,
                    )} — за эту неделю её ещё не загрузили.`}
                </p>
              )}
            </div>
          </Section>

          {/* 2. Маршрутный лист */}
          <Section
            n={2}
            title="Детализация по посещённым магазинам (маршрутный лист)"
            hint={`в списке магазинов ${noPromoterShops.length} без промоутера${
              shops.length !== noPromoterShops.length
                ? ` (и ещё ${shops.length - noPromoterShops.length} с промоутером — в конце списка)`
                : ""
            }`}
          >
            <div className="divide-y divide-[var(--border)]">
              {DAYS.map((dname, day) => {
                const rows = visitRows.filter((r) => r.day_idx === day);
                return (
                  <div key={day} className="p-3 md:p-4">
                    <div className="flex items-center justify-between mb-2">
                      <div className="text-sm font-medium text-[var(--text)]">
                        {dname}
                        <span className="ml-2 text-[11px] text-[var(--text-subtle)]">
                          {fmtDayDate(data.week_start, day)}
                        </span>
                      </div>
                      {!readonly && (
                        <button
                          onClick={() => addVisit(day)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
                        >
                          <Plus size={12} />
                          ещё магазин
                        </button>
                      )}
                    </div>
                    <div className="space-y-2">
                      {rows.map((r) => (
                        <VisitRowEditor
                          key={r.uid}
                          row={r}
                          shops={shops}
                          readonly={readonly}
                          onChange={(patch) => patchVisit(r.uid, patch)}
                          onRemove={() => removeVisit(r.uid)}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </Section>

          {/* 3. Networking & Лояльность */}
          <Section n={3} title="Networking & Лояльность">
            <div className="p-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Кофе-брейков / питчей за неделю">
                  <NumInput
                    value={coffee}
                    int
                    disabled={readonly}
                    wide
                    onChange={(v) => {
                      setCoffee(v);
                      setDirty(true);
                    }}
                  />
                </Field>
                <Field label="Продавцов партнёра прошли краткий инструктаж">
                  <NumInput
                    value={trained}
                    int
                    disabled={readonly}
                    wide
                    onChange={(v) => {
                      setTrained(v);
                      setDirty(true);
                    }}
                  />
                </Field>
              </div>
              <Field label="Главный лояльный продавец недели (адвокат бренда)">
                <input
                  type="text"
                  value={topSeller}
                  disabled={readonly}
                  onChange={(e) => {
                    setTopSeller(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="ФИО, магазин — продал X устройств Nova за неделю"
                  className="inp"
                />
              </Field>
            </div>
          </Section>

          {/* 4. Проблемы магазинов */}
          <Section n={4} title="Проблемы, боли конкретных магазинов">
            <div className="p-4 grid gap-4 md:grid-cols-2">
              <IssueBlock
                title="Остатки"
                kind="stock"
                rows={issueRows.filter((r) => r.kind === "stock")}
                shops={shops}
                readonly={readonly}
                onAdd={() => addIssue("stock")}
                onChange={patchIssue}
                onRemove={removeIssue}
                placeholder="Нет чёрных N600 256 в магазине …"
              />
              <IssueBlock
                title="Активация конкурентов"
                kind="competitor"
                rows={issueRows.filter((r) => r.kind === "competitor")}
                shops={shops}
                readonly={readonly}
                onAdd={() => addIssue("competitor")}
                onChange={patchIssue}
                onRemove={removeIssue}
                placeholder="Vivo запустили промо — Y07 + наушники"
              />
            </div>
          </Section>

          {/* Панель сохранения */}
          {!readonly && (
            <div className="fixed bottom-0 inset-x-0 lg:left-60 z-20 border-t border-[var(--border)] bg-[var(--bg-elevated)]/95 backdrop-blur px-4 py-3">
              <div className="max-w-[1600px] mx-auto flex items-center gap-3">
                <div className="text-xs text-[var(--text-subtle)] flex-1">
                  {saving ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 size={12} className="animate-spin" />
                      сохраняем…
                    </span>
                  ) : dirty ? (
                    "есть несохранённые изменения"
                  ) : savedAt ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-400">
                      <Check size={12} />
                      сохранено
                    </span>
                  ) : (
                    ""
                  )}
                </div>
                <button
                  onClick={() => void save()}
                  disabled={saving}
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
                >
                  <Save size={14} />
                  Сохранить
                </button>
                <button
                  onClick={() => void submit()}
                  disabled={saving}
                  className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm font-medium px-4 py-2 disabled:opacity-60"
                >
                  <Send size={14} />
                  Сдать отчёт
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <style jsx global>{`
        .inp {
          display: block;
          width: 100%;
          background: var(--surface-2);
          border: 1px solid var(--border-strong);
          border-radius: 8px;
          color: var(--text);
          font-size: 14px;
          padding: 7px 10px;
        }
        .inp:focus {
          outline: none;
          border-color: #6366f1;
        }
        .inp:disabled {
          opacity: 0.6;
        }
        .inp::placeholder {
          color: var(--text-subtle);
        }
      `}</style>
    </div>
  );
}

// ── Подкомпоненты ──────────────────────────────────────────────────────────

function Section({
  n,
  title,
  hint,
  children,
}: {
  n: number;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div className="px-4 py-3 border-b border-[var(--border)] bg-[var(--surface-2)]">
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className="w-5 h-5 rounded-md bg-indigo-500/15 text-indigo-300 text-[11px] font-semibold inline-flex items-center justify-center">
            {n}
          </span>
          <h2 className="text-sm font-semibold text-[var(--text)]">{title}</h2>
          {hint && (
            <span className="text-[11px] text-[var(--text-subtle)]">· {hint}</span>
          )}
        </div>
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="block text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
        {label}
      </span>
      {children}
    </label>
  );
}

/** Числовой ввод. pct — значение хранится 0..1, показывается 0..100. */
function NumInput({
  value,
  onChange,
  pct = false,
  int = false,
  disabled = false,
  wide = false,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  pct?: boolean;
  int?: boolean;
  disabled?: boolean;
  wide?: boolean;
}) {
  const toText = (v: number | null) =>
    v == null ? "" : pct ? String(+(v * 100).toFixed(2)) : String(v);
  const [text, setText] = useState(toText(value));
  useEffect(() => {
    setText(toText(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, pct]);

  return (
    <span className="inline-flex items-center gap-1">
      <input
        type="text"
        inputMode="decimal"
        value={text}
        disabled={disabled}
        onChange={(e) => {
          const t = e.target.value.replace(",", ".");
          setText(t);
          if (t.trim() === "") {
            onChange(null);
            return;
          }
          const n = parseFloat(t);
          if (isNaN(n) || n < 0) return;
          if (pct && n > 100) return;
          onChange(pct ? n / 100 : int ? Math.round(n) : n);
        }}
        className={`rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-center text-sm py-1.5 text-[var(--text)] disabled:opacity-60 ${
          wide ? "w-full" : "w-20"
        }`}
      />
      {pct && <span className="text-xs text-[var(--text-subtle)]">%</span>}
    </span>
  );
}

function PctCell({ pct }: { pct: number | null }) {
  if (pct == null) return <span className="text-[var(--text-subtle)]">—</span>;
  const color =
    pct >= 100
      ? "text-emerald-400"
      : pct >= 80
        ? "text-amber-300"
        : "text-rose-300";
  return <span className={`text-sm font-medium ${color}`}>{pct.toFixed(0)}%</span>;
}

function ShopSelect({
  shops,
  shopId,
  shopName,
  disabled,
  onChange,
  placeholder = "выберите магазин",
}: {
  shops: Shop[];
  shopId: number | null;
  shopName: string | null;
  disabled?: boolean;
  onChange: (patch: { shop_id: number | null; shop_name: string | null }) => void;
  placeholder?: string;
}) {
  // «Свой вариант» — магазина нет в справочнике (или это не магазин).
  const custom = shopId == null && !!shopName;
  const without = shops.filter((s) => !s.has_promoter);
  const withProm = shops.filter((s) => s.has_promoter);

  return (
    <div className="flex flex-col gap-1">
      <select
        value={custom ? "custom" : shopId != null ? String(shopId) : ""}
        disabled={disabled}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "") onChange({ shop_id: null, shop_name: null });
          else if (v === "custom") onChange({ shop_id: null, shop_name: "" });
          else {
            const s = shops.find((x) => x.id === Number(v));
            onChange({ shop_id: s?.id ?? null, shop_name: s?.name ?? null });
          }
        }}
        className="inp"
      >
        <option value="">{placeholder}</option>
        {without.length > 0 && (
          <optgroup label="Без промоутера">
            {without.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {s.channel}
              </option>
            ))}
          </optgroup>
        )}
        {withProm.length > 0 && (
          <optgroup label="С промоутером">
            {withProm.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {s.channel}
              </option>
            ))}
          </optgroup>
        )}
        <option value="custom">— вписать вручную —</option>
      </select>
      {custom && (
        <input
          type="text"
          value={shopName ?? ""}
          disabled={disabled}
          onChange={(e) => onChange({ shop_id: null, shop_name: e.target.value })}
          placeholder="название магазина"
          className="inp"
        />
      )}
    </div>
  );
}

function VisitRowEditor({
  row,
  shops,
  readonly,
  onChange,
  onRemove,
}: {
  row: VisitRow;
  shops: Shop[];
  readonly: boolean;
  onChange: (patch: Partial<VisitRow>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/40 p-3">
      <div className="flex items-center gap-3 mb-2">
        <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={row.is_dayoff}
            disabled={readonly}
            onChange={(e) =>
              onChange({
                is_dayoff: e.target.checked,
                ...(e.target.checked
                  ? { shop_id: null, shop_name: null }
                  : {}),
              })
            }
            className="accent-indigo-500"
          />
          Выходной
        </label>
        <div className="flex-1" />
        {!readonly && (
          <button
            onClick={onRemove}
            className="p-1 rounded text-[var(--text-subtle)] hover:text-rose-300"
            title="Очистить / удалить строку"
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>

      {row.is_dayoff ? (
        <div className="text-sm text-[var(--text-subtle)]">Выходной</div>
      ) : (
        <div className="grid gap-2 md:grid-cols-12">
          <div className="md:col-span-4">
            <Field label="Магазин">
              <ShopSelect
                shops={shops}
                shopId={row.shop_id}
                shopName={row.shop_name}
                disabled={readonly}
                onChange={(p) => onChange(p)}
              />
            </Field>
          </div>
          <div className="md:col-span-3">
            <Field label="Цель визита">
              <input
                type="text"
                value={row.purpose ?? ""}
                disabled={readonly}
                onChange={(e) => onChange({ purpose: e.target.value || null })}
                placeholder="обучение продавцов, выкладка…"
                className="inp"
              />
            </Field>
          </div>
          <div className="md:col-span-2">
            <Field label="Продажи за неделю">
              <NumInput
                value={row.sales_week}
                disabled={readonly}
                wide
                onChange={(v) => onChange({ sales_week: v })}
              />
            </Field>
          </div>
          <div className="md:col-span-3">
            <Field label="Доля Nova">
              <NumInput
                value={row.nova_share}
                pct
                disabled={readonly}
                onChange={(v) => onChange({ nova_share: v })}
              />
            </Field>
          </div>
          <div className="md:col-span-4">
            <Field label="Контактное лицо">
              <input
                type="text"
                value={row.contact_person ?? ""}
                disabled={readonly}
                onChange={(e) =>
                  onChange({ contact_person: e.target.value || null })
                }
                placeholder="Продавцы: …, директор: …"
                className="inp"
              />
            </Field>
          </div>
          <div className="md:col-span-8">
            <Field label="Итог встречи & договорённости">
              <textarea
                value={row.outcome ?? ""}
                disabled={readonly}
                rows={2}
                onChange={(e) => onChange({ outcome: e.target.value || null })}
                placeholder="что сделали, о чём договорились"
                className="inp resize-y"
              />
            </Field>
          </div>
        </div>
      )}
    </div>
  );
}

function IssueBlock({
  title,
  kind,
  rows,
  shops,
  readonly,
  onAdd,
  onChange,
  onRemove,
  placeholder,
}: {
  title: string;
  kind: "stock" | "competitor";
  rows: IssueRow[];
  shops: Shop[];
  readonly: boolean;
  onAdd: () => void;
  onChange: (uid: string, patch: Partial<IssueRow>) => void;
  onRemove: (uid: string) => void;
  placeholder: string;
}) {
  return (
    <div className="rounded-lg border border-[var(--border)] p-3">
      <div className="flex items-center justify-between mb-2">
        <div className="text-sm font-medium text-[var(--text)]">{title}</div>
        {!readonly && (
          <button
            onClick={onAdd}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <Plus size={12} />
            добавить
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <div className="text-xs text-[var(--text-subtle)] py-2">
          Пока пусто{kind === "stock" ? " — проблем с остатками нет" : ""}
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.uid} className="flex items-start gap-2">
              <div className="flex-1 space-y-1">
                <ShopSelect
                  shops={shops}
                  shopId={r.shop_id}
                  shopName={r.shop_name}
                  disabled={readonly}
                  placeholder="магазин (необязательно)"
                  onChange={(p) => onChange(r.uid, p)}
                />
                <textarea
                  value={r.text}
                  disabled={readonly}
                  rows={2}
                  onChange={(e) => onChange(r.uid, { text: e.target.value })}
                  placeholder={placeholder}
                  className="inp resize-y"
                />
              </div>
              {!readonly && (
                <button
                  onClick={() => onRemove(r.uid)}
                  className="p-1 mt-1 rounded text-[var(--text-subtle)] hover:text-rose-300"
                  title="Удалить"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function BaPicker({
  listing,
  selected,
  selfId,
  onSelect,
}: {
  listing: ListOut;
  selected: number;
  selfId: number;
  onSelect: (id: number) => void;
}) {
  const all = [...listing.rows, ...listing.missing];
  const has = all.some((r) => r.user_id === selfId);
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
        Отчёты недели
      </div>
      <div className="flex flex-wrap gap-1.5">
        {!has && (
          <button
            onClick={() => onSelect(selfId)}
            className={`rounded-lg border px-2.5 py-1.5 text-xs transition ${
              selected === selfId
                ? "border-indigo-500 bg-indigo-500/10 text-indigo-200"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            Мой отчёт
          </button>
        )}
        {all.map((r) => {
          const active = r.user_id === selected;
          return (
            <button
              key={r.user_id}
              onClick={() => onSelect(r.user_id)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs text-left transition ${
                active
                  ? "border-indigo-500 bg-indigo-500/10 text-indigo-200"
                  : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    r.status === "submitted"
                      ? "bg-emerald-400"
                      : r.status === "draft"
                        ? "bg-amber-400"
                        : "bg-neutral-500"
                  }`}
                />
                {r.ba_name ?? r.user_email ?? `#${r.user_id}`}
              </div>
              <div className="text-[10px] text-[var(--text-subtle)]">
                {r.city ?? "—"} · {r.visits_count} визитов
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    draft: ["черновик", "border-amber-500/40 bg-amber-500/10 text-amber-300"],
    submitted: ["сдан", "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"],
  };
  const [label, cls] = map[status] ?? [
    status,
    "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)]",
  ];
  return (
    <span className={`rounded-full border px-2 py-0.5 text-[11px] ${cls}`}>
      {label}
    </span>
  );
}

// ── Форматтеры ─────────────────────────────────────────────────────────────

const MONTHS_GEN = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];

function monthLabel(ym: string): string {
  const m = Number(ym.slice(5, 7));
  return m >= 1 && m <= 12 ? `${MONTHS_GEN[m - 1]} ${ym.slice(0, 4)}` : ym;
}

function weekLabel(wk: number): string {
  return `${Math.floor(wk / 100)}-W${String(wk % 100).padStart(2, "0")}`;
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function fmtRange(start: string, end: string): string {
  const f = (iso: string) => {
    const d = new Date(iso);
    return `${String(d.getDate()).padStart(2, "0")}.${String(
      d.getMonth() + 1,
    ).padStart(2, "0")}.${String(d.getFullYear()).slice(2)}`;
  };
  return `${f(start)} — ${f(end)}`;
}

function fmtDayDate(weekStart: string, dayIdx: number): string {
  const d = new Date(weekStart);
  d.setDate(d.getDate() + dayIdx);
  return `${String(d.getDate()).padStart(2, "0")}.${String(
    d.getMonth() + 1,
  ).padStart(2, "0")}`;
}

