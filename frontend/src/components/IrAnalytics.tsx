"use client";

// Сводка волны по независимой рознице. Формы выбраны по задаче данных: доля и
// счёт — это величина, поэтому везде ранжированные горизонтальные полосы и
// числовые плитки, без пирогов и без второй оси. Легенда не нужна: в каждом
// блоке одна серия, значение подписано прямо у полосы.
//
// Доли считаются от числа ответивших визитов (знаменатель подписан), иначе
// незаполненный необязательный вопрос тихо занижает метрику.

import { useCallback, useEffect, useState } from "react";
import { BarChart3, ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import { api } from "@/lib/api";

type Counts = Record<string, number>;

export type IrAnalyticsData = {
  coverage: {
    outlets_total: number;
    pilot: number;
    pilot_visited: number;
    visited: number;
    visits: number;
  };
  nova_present: Counts;
  recommend: Counts;
  reaction: Counts;
  supply: Counts;
  potential: Counts;
  shelf_level: Counts;
  trained: Counts;
  warranty: Counts;
  best_place: Counts;
  shelf_share_avg: number | null;
  models_avg: number | null;
  purchases: number;
  purchase_switch: Counts;
  purchase_price_gap: number | null;
  by_day: { date: string; visits: number }[];
  by_user: { name: string; visits: number }[];
  by_district: { district: string; outlets: number; visited: number }[];
};

const NOVA_PRESENT: Record<string, string> = {
  yes: "Есть в наличии",
  order_only: "Только под заказ",
  was_before: "Был раньше",
  never: "Не было никогда",
};
const SUPPLY: Record<string, string> = {
  official: "Официальный дистрибьютор",
  market_grey: "Оптовый рынок (серый)",
  parallel: "Параллельный импорт",
  refused: "Не говорит",
  unknown: "Не знает",
};
const REACTION: Record<string, string> = {
  positive: "Хвалит, готов продать",
  neutral: "Нейтрально",
  negative: "Отговаривает",
  unknown: "Не знает бренд",
  service: "Жалуется на сервис",
};
const POTENTIAL: Record<string, string> = {
  high: "Высокий",
  medium: "Средний",
  low: "Низкий",
  not_our_format: "Не наш формат",
};
const SHELF: Record<string, string> = {
  eye: "На уровне глаз",
  above: "Выше уровня глаз",
  below: "Ниже уровня глаз",
  glass: "Под стеклом",
  hidden: "Не выставлен",
};
const SWITCH: Record<string, string> = {
  no_switch: "Продал NOVA",
  soft_switch: "Мягко предлагал другое",
  hard_switch: "Активно отговаривал",
  refused_nova: "Отказался продавать",
};

function sum(c: Counts): number {
  return Object.values(c).reduce((a, b) => a + b, 0);
}

function pct(part: number, whole: number): string {
  return whole ? `${Math.round((part / whole) * 100)}%` : "—";
}

/** Ранжированные полосы: одна серия, значение подписано у каждой полосы.
    accent — ключи, которые несут смысл сами по себе (NOVA, серый товар): им
    даём статусный цвет, остальные полосы нейтральные. */
function Bars({
  title,
  data,
  labels,
  accent,
  accentTone = "good",
  note,
}: {
  title: string;
  data: Counts;
  labels?: Record<string, string>;
  accent?: string[];
  accentTone?: "good" | "bad";
  note?: string;
}) {
  const total = sum(data);
  const rows = Object.entries(data).sort((a, b) => b[1] - a[1]);
  const max = rows.length ? rows[0][1] : 0;
  const tone = accentTone === "good" ? "bg-emerald-500/70" : "bg-rose-500/70";

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)]">
        {title}
      </div>
      <div className="text-[10px] text-[var(--text-subtle)] mb-2">
        {total ? `ответили: ${total}` : "нет данных"}
        {note ? ` · ${note}` : ""}
      </div>
      {rows.length === 0 ? (
        <div className="text-sm text-[var(--text-subtle)] py-2">—</div>
      ) : (
        <div className="space-y-1.5">
          {rows.map(([k, n]) => (
            <div key={k} className="flex items-center gap-2 text-xs">
              <span className="w-[46%] shrink-0 truncate text-[var(--text-muted)]">
                {labels?.[k] ?? k}
              </span>
              <span className="flex-1 h-2 rounded-sm bg-[var(--surface-2)] overflow-hidden">
                <span
                  className={`block h-full rounded-sm ${
                    accent?.includes(k) ? tone : "bg-[var(--text-subtle)]/50"
                  }`}
                  style={{ width: max ? `${Math.max((n / max) * 100, 3)}%` : "0%" }}
                />
              </span>
              <span className="w-16 shrink-0 text-right tabular-nums text-[var(--text)]">
                {n} · {pct(n, total)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Tile({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "good" | "bad";
}) {
  const color =
    tone === "good" ? "text-emerald-300" : tone === "bad" ? "text-rose-300" : "";
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
        {label}
      </div>
      <div className={`text-xl font-semibold tabular-nums ${color}`}>{value}</div>
      {sub ? <div className="text-[11px] text-[var(--text-subtle)]">{sub}</div> : null}
    </div>
  );
}

export function IrAnalytics() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<IrAnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<IrAnalyticsData>("/api/ir-outlets/analytics"));
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  // Грузим только когда панель раскрыли: на закрытой это лишний запрос.
  useEffect(() => {
    if (open && !data && !loading) void load();
  }, [open, data, loading, load]);

  const c = data?.coverage;
  const presentTotal = data ? sum(data.nova_present) : 0;
  const presentYes = data?.nova_present.yes ?? 0;
  const recTotal = data ? sum(data.recommend) : 0;
  const recNova = data?.recommend.NOVA ?? 0;
  const supplyTotal = data ? sum(data.supply) : 0;
  const grey = (data?.supply.market_grey ?? 0) + (data?.supply.parallel ?? 0);

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-4 py-2.5 text-sm text-[var(--text-muted)] hover:text-[var(--text)] transition"
      >
        <BarChart3 className="h-4 w-4" />
        <span className="font-medium">Аналитика волны</span>
        {c ? (
          <span className="text-[11px] text-[var(--text-subtle)]">
            визитов {c.visits} · точек {c.visited}
          </span>
        ) : null}
        <span className="ml-auto">
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : open ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </span>
      </button>

      {open && data && c ? (
        <div className="border-t border-[var(--border)] p-3 space-y-3">
          <div className="grid gap-2 grid-cols-2 lg:grid-cols-4">
            <Tile
              label="Пилот пройден"
              value={pct(c.pilot_visited, c.pilot)}
              sub={`${c.pilot_visited} из ${c.pilot} точек`}
            />
            <Tile
              label="NOVA в наличии"
              value={pct(presentYes, presentTotal)}
              sub={`${presentYes} из ${presentTotal} визитов`}
              tone={
                presentTotal
                  ? presentYes * 2 >= presentTotal
                    ? "good"
                    : "bad"
                  : undefined
              }
            />
            <Tile
              label="Рекомендуют NOVA первым"
              value={pct(recNova, recTotal)}
              sub={`${recNova} из ${recTotal} продавцов`}
              tone={
                recTotal ? (recNova * 3 >= recTotal ? "good" : "bad") : undefined
              }
            />
            <Tile
              label="Серый товар"
              value={pct(grey, supplyTotal)}
              sub={`${grey} из ${supplyTotal} точек`}
              tone={supplyTotal && grey ? "bad" : undefined}
            />
          </div>

          <div className="grid gap-2 lg:grid-cols-2">
            <Bars
              title="Первая рекомендация продавца"
              data={data.recommend}
              accent={["NOVA"]}
              note="главная метрика волны"
            />
            <Bars
              title="NOVA на точке"
              data={data.nova_present}
              labels={NOVA_PRESENT}
              accent={["yes"]}
            />
            <Bars
              title="Реакция на вопрос про NOVA"
              data={data.reaction}
              labels={REACTION}
              accent={["negative", "service"]}
              accentTone="bad"
            />
            <Bars
              title="Источник товара"
              data={data.supply}
              labels={SUPPLY}
              accent={["market_grey", "parallel"]}
              accentTone="bad"
            />
            <Bars
              title="Уровень полки NOVA"
              data={data.shelf_level}
              labels={SHELF}
              accent={["eye"]}
              note={
                data.shelf_share_avg != null
                  ? `доля полки в среднем ${data.shelf_share_avg.toFixed(0)}%`
                  : undefined
              }
            />
            <Bars
              title="Потенциал точки"
              data={data.potential}
              labels={POTENTIAL}
              accent={["high"]}
            />
          </div>

          {data.purchases > 0 ? (
            <div className="grid gap-2 lg:grid-cols-2">
              <Bars
                title={`Контрольные закупки (${data.purchases})`}
                data={data.purchase_switch}
                labels={SWITCH}
                accent={["hard_switch", "refused_nova"]}
                accentTone="bad"
                note={
                  data.purchase_price_gap != null
                    ? `цена к RRP: ${
                        data.purchase_price_gap >= 0 ? "+" : ""
                      }${Math.round(data.purchase_price_gap).toLocaleString("ru-RU")} ₸`
                    : undefined
                }
              />
              <Bars
                title="Лучшее место на витрине"
                data={data.best_place}
                accent={["NOVA"]}
              />
            </div>
          ) : null}

          <div className="grid gap-2 lg:grid-cols-2">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
                Покрытие пилота по районам
              </div>
              <div className="space-y-1.5">
                {data.by_district.map((d) => (
                  <div key={d.district} className="flex items-center gap-2 text-xs">
                    <span className="w-[46%] shrink-0 truncate text-[var(--text-muted)]">
                      {d.district}
                    </span>
                    <span className="flex-1 h-2 rounded-sm bg-[var(--surface-2)] overflow-hidden">
                      <span
                        className="block h-full rounded-sm bg-emerald-500/70"
                        style={{
                          width: d.outlets
                            ? `${(d.visited / d.outlets) * 100}%`
                            : "0%",
                        }}
                      />
                    </span>
                    <span className="w-16 shrink-0 text-right tabular-nums text-[var(--text)]">
                      {d.visited}/{d.outlets}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] mb-2">
                Кто ходил
              </div>
              <div className="space-y-1.5">
                {data.by_user.map((u) => (
                  <div key={u.name} className="flex items-center gap-2 text-xs">
                    <span className="flex-1 truncate text-[var(--text-muted)]">
                      {u.name}
                    </span>
                    <span className="tabular-nums text-[var(--text)]">{u.visits}</span>
                  </div>
                ))}
                {data.by_user.length === 0 ? (
                  <div className="text-sm text-[var(--text-subtle)]">
                    Визитов ещё не было.
                  </div>
                ) : null}
              </div>
              <div className="text-[11px] text-[var(--text-subtle)] mt-3">
                Последний выезд:{" "}
                {data.by_day.length
                  ? new Date(
                      data.by_day[data.by_day.length - 1].date,
                    ).toLocaleDateString("ru-RU")
                  : "—"}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
