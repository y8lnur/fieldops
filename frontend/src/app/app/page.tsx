"use client";
import { BannerCarousel } from "@/components/lms/BannerCarousel";

/** Главная сотрудника (/app): что важно сегодня — сверху, лента — сбоку.
 *  Телефон: действия → плитки → новости → план → дашборды.
 *  Компьютер: плитки во всю ширину, ниже две колонки (план/дашборды | новости). */

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight, ArrowUpRight, BarChart3, Camera, ClipboardCheck, ClipboardList, GraduationCap,
  LineChart, Map, MapPin, Minus, NotebookPen, Percent, ShieldCheck, UserCog, Users,
} from "lucide-react";
import { api } from "@/lib/api";
import { canReviewCheckins, isCheckinAdmin, useAuth } from "@/lib/auth";
import { CHANNEL_ORDER, channelColor } from "@/lib/channels";
import { splitName } from "@/lib/names";
import { ScopeKpi } from "@/components/ScopeKpi";
import { FeedList } from "@/components/lms/FeedList";

type HomeSummary = {
  week_key: number | null;
  week_label: string | null;
  sales: number;
  sales_wow_pct: number | null;
  on_shift_now: number;
  checkins_today: number;
  review_pending: number;
  expected_week: number;
  channels: { channel: string; sales_week: number | null; stock_week: number | null }[];
};

const wkLabel = (wk: number) => `W${String(wk % 100).padStart(2, "0")}`;
const fmt = (n: number) => new Intl.NumberFormat("ru-RU").format(n);

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return "Доброй ночи";
  if (h < 12) return "Доброе утро";
  if (h < 18) return "Добрый день";
  return "Добрый вечер";
}
const todayLabel = () => new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });

export default function HomePage() {
  const { user } = useAuth();
  const [s, setS] = useState<HomeSummary | null>(null);
  useEffect(() => {
    api<HomeSummary>("/api/home/summary").then(setS).catch(() => setS(null));
  }, []);
  if (!user) return null;

  const admin = user.role === "admin";
  const name = splitName(user.full_name);
  const firstName = name?.first ?? user.email ?? user.phone ?? "";
  const seesPlan = admin || (user.role === "manager" && ["RM", "BA", null, undefined].includes(user.position));
  const checkins = isCheckinAdmin(user);
  const scope = user.channels.length === 0 && user.regions.length === 0
    ? "доступ: всё"
    : `доступ: ${[...user.channels, ...user.regions].join(" · ")}`;

  // Быстрые действия — только то, что человеку доступно.
  const actions = [
    user.position && { href: "/app/checkin", icon: MapPin, label: "Отметиться" },
    user.position && { href: "/app/my-tasks", icon: Camera, label: "Мои задания" },
    user.position && { href: "/app/my-courses", icon: GraduationCap, label: "Мои курсы" },
    (admin || user.can_manage_promoters) && { href: "/app/promoter-mgmt", icon: UserCog, label: "Промоутеры" },
    (admin || (user.role === "manager" && (!user.position || user.position === "RM"))) && { href: "/app/crm", icon: ClipboardCheck, label: "Заявки" },
    (admin || user.can_edit_promoter_status) && { href: "/app/prom-editor", icon: ClipboardList, label: "Статусы" },
    (admin || user.can_fill_ba_report) && { href: "/app/ba-report", icon: NotebookPen, label: "Отчёт BA" },
    (admin || user.can_edit_ihs) && { href: "/app/ihs-editor", icon: Percent, label: "IHS вручную" },
  ].filter(Boolean) as { href: string; icon: typeof Map; label: string }[];

  return (
    <div className="space-y-5">
      {/* ── Приветствие ── */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1 capitalize">{todayLabel()}</div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">{greeting()}, {firstName}</h1>
          <div className="mt-0.5 text-xs text-[var(--text-subtle)]">{scope}</div>
        </div>
      </div>

      {/* ── Быстрые действия ── */}
      {actions.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
          {actions.map((a) => (
            <Link key={a.href} href={a.href}
                  className="inline-flex items-center gap-2 shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm text-[var(--text)] hover:border-indigo-500/50 hover:bg-[var(--surface-2)] transition">
              <a.icon size={15} className="text-indigo-400" /> {a.label}
            </Link>
          ))}
        </div>
      )}

      {/* ── Главные цифры ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatTile title={s?.week_label ? `Продажи · ${s.week_label}` : "Продажи за неделю"}
                  value={s ? fmt(s.sales) : "…"} delta={s?.sales_wow_pct ?? null}
                  icon={LineChart} tone="indigo" href="/app/regions" />
        {checkins && (
          <>
            <StatTile title="На смене сейчас" value={s ? fmt(s.on_shift_now) : "…"} icon={Users} tone="emerald"
                      href="/app/admin/checkins" live={!!s?.on_shift_now} />
            <StatTile title="Отметок сегодня" value={s ? fmt(s.checkins_today) : "…"} icon={MapPin} tone="sky"
                      href="/app/admin/checkins" />
            {canReviewCheckins(user) && (
              <StatTile title="Ждут проверки" value={s ? fmt(s.review_pending) : "…"} icon={ShieldCheck}
                        tone={s?.review_pending ? "amber" : "neutral"} href="/app/admin/checkins"
                        subtitle={s?.review_pending ? "отметки с флагами" : "всё проверено"} />
            )}
          </>
        )}
      </div>

      {/* ── Две колонки на компьютере ── */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px] items-start">
        {/* Новости: на телефоне — сразу после цифр, на компьютере — справа */}
        <aside className="lg:col-start-2 lg:row-start-1 lg:sticky lg:top-4 space-y-4">
          <BannerCarousel />
          <FeedList limit={3} moreHref="/app/news" />
        </aside>

        <div className="lg:col-start-1 lg:row-start-1 space-y-5 min-w-0">
          {seesPlan && <ScopeKpi fullReport />}

          <div>
            <div className="text-sm font-semibold text-[var(--text)] mb-3">Дашборды</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <DashboardLink href="/app/regions" icon={Map} title="Regions / PSI"
                             description="Sales-in, Stock, WOS по регионам и магазинам" />
              <DashboardLink href="/app/ihs" icon={BarChart3} title="IHS"
                             description="In-Hands Share по магазинам и городам" />
            </div>
          </div>

          {/* Свежесть загрузок по каналам — служебное, только админу */}
          {admin && s && s.channels.length > 0 && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-baseline justify-between mb-3">
                <div className="text-sm font-semibold text-[var(--text)]">Загрузка данных · {wkLabel(s.expected_week)}</div>
                <div className="text-xs text-[var(--text-subtle)]">продажи · сток</div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2">
                {[...s.channels]
                  .sort((a, b) => {
                    const ia = CHANNEL_ORDER.indexOf(a.channel), ib = CHANNEL_ORDER.indexOf(b.channel);
                    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
                  })
                  .map((c) => (
                    <div key={c.channel} className="flex items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: channelColor(c.channel) }} />
                      <span className="font-mono text-sm text-[var(--text)] w-9">{c.channel}</span>
                      <div className="ml-auto flex gap-1">
                        <Fresh week={c.sales_week} expected={s.expected_week} title="Продажи" />
                        <Fresh week={c.stock_week} expected={s.expected_week} title="Сток" />
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const TONE: Record<string, string> = {
  indigo: "bg-indigo-500/10 text-indigo-400",
  emerald: "bg-emerald-500/10 text-emerald-400",
  sky: "bg-sky-500/10 text-sky-400",
  amber: "bg-amber-500/10 text-amber-400",
  neutral: "bg-[var(--surface-3)] text-[var(--text-subtle)]",
};

function StatTile({ title, value, delta, icon: Icon, tone, href, subtitle, live }: {
  title: string; value: string; delta?: number | null; icon: typeof Map; tone: keyof typeof TONE;
  href?: string; subtitle?: string; live?: boolean;
}) {
  const DeltaIcon = delta == null ? Minus : delta > 0 ? ArrowUpRight : delta < 0 ? ArrowDownRight : Minus;
  const deltaCls = delta == null ? "" : delta > 0 ? "text-emerald-400" : delta < 0 ? "text-rose-400" : "text-[var(--text-subtle)]";
  const inner = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] leading-tight">{title}</div>
        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${TONE[tone]}`}>
          <Icon size={15} />
        </div>
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="text-2xl lg:text-3xl font-semibold tabular-nums tracking-tight text-[var(--text)]">{value}</span>
        {live && (
          <span className="relative flex h-2 w-2 mb-1">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
          </span>
        )}
        {delta != null && (
          <span className={`inline-flex items-center text-xs ${deltaCls}`}>
            <DeltaIcon size={13} />
            {delta > 0 ? "+" : ""}{delta.toFixed(1)}%
          </span>
        )}
      </div>
      {subtitle && <div className="text-[11px] text-[var(--text-subtle)] mt-1">{subtitle}</div>}
    </>
  );
  const cls = "rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 transition";
  return href
    ? <Link href={href} className={`${cls} hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]`}>{inner}</Link>
    : <div className={cls}>{inner}</div>;
}

function DashboardLink({ href, icon: Icon, title, description }: {
  href: string; icon: typeof Map; title: string; description: string;
}) {
  return (
    <Link href={href}
          className="group flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 transition hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]">
      <div className="w-9 h-9 rounded-lg bg-indigo-500/10 text-indigo-400 flex items-center justify-center shrink-0">
        <Icon size={17} />
      </div>
      <div className="min-w-0">
        <div className="text-sm font-semibold text-[var(--text)] flex items-center gap-1">
          {title}
          <ArrowUpRight size={13} className="text-[var(--text-subtle)] group-hover:text-[var(--text)] transition" />
        </div>
        <div className="text-xs text-[var(--text-subtle)] mt-0.5">{description}</div>
      </div>
    </Link>
  );
}

/** Бейдж свежести: зелёный — неделя загружена, жёлтый — отстаёт, серый — источника нет. */
function Fresh({ week, expected, title }: { week: number | null; expected: number; title: string }) {
  if (week == null)
    return <span title={`${title}: нет в источнике`} className="rounded px-1.5 py-0.5 text-[11px] bg-[var(--surface-3)] text-[var(--text-subtle)]">—</span>;
  const ok = week >= expected;
  return (
    <span title={`${title}: последняя неделя ${wkLabel(week)}`}
          className={`rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${ok ? "bg-emerald-500/15 text-emerald-400" : "bg-amber-500/15 text-amber-400"}`}>
      {ok ? "✓" : wkLabel(week)}
    </span>
  );
}
