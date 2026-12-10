"use client";

import { useEffect, useMemo, useState } from "react";

export type WeekItem = {
  week_key: number;
  label: string;
  week_start: string; // ISO date
  week_end: string;
};

const MONTH_NAMES = [
  "Янв", "Фев", "Мар", "Апр", "Май", "Июн",
  "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек",
];

// Месяц/год недели определяем по её ЧЕТВЕРГУ (середина недели, ISO-конвенция),
// а не по понедельнику: неделя 29.06–05.07 принадлежит июлю (её четверг — 2 июля),
// иначе она ошибочно попадала в июнь по дате начала.
function weekDate(w: WeekItem): Date {
  const d = new Date(w.week_start);
  d.setDate(d.getDate() + 3);
  return d;
}

function fmtRange(start: string, end: string): string {
  const s = new Date(start);
  const e = new Date(end);
  const fmt = (d: Date) =>
    `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(
      2,
      "0",
    )}`;
  return `${fmt(s)}–${fmt(e)}`;
}

/**
 * Универсальный селектор недели: год → месяц → конкретная неделя.
 * Год и месяц по умолчанию подбираются под выбранную неделю
 * (либо текущий месяц если выбора нет).
 */
export function WeekSelector({
  weeks,
  selectedWeek,
  onSelect,
}: {
  weeks: WeekItem[];
  selectedWeek: number | null;
  onSelect: (week_key: number) => void;
}) {
  // Найти неделю по ключу
  const selWeek = useMemo(
    () => weeks.find((w) => w.week_key === selectedWeek) ?? null,
    [weeks, selectedWeek],
  );

  // Доступные годы (по убыванию)
  const years = useMemo(() => {
    const set = new Set<number>();
    for (const w of weeks) set.add(weekDate(w).getFullYear());
    return Array.from(set).sort((a, b) => b - a);
  }, [weeks]);

  // Текущий выбор года: из выбранной недели, иначе самый свежий
  const [year, setYear] = useState<number | null>(null);
  useEffect(() => {
    if (year != null) return;
    if (selWeek) setYear(weekDate(selWeek).getFullYear());
    else if (years.length > 0) setYear(years[0]);
  }, [selWeek, years, year]);

  // Месяцы доступные в выбранном году
  const monthsInYear = useMemo(() => {
    if (year == null) return [];
    const set = new Set<number>();
    for (const w of weeks) {
      const d = weekDate(w);
      if (d.getFullYear() === year) set.add(d.getMonth()); // 0..11
    }
    return Array.from(set).sort((a, b) => b - a);
  }, [weeks, year]);

  // Месяц: из выбранной недели, иначе самый свежий месяц года
  const [month, setMonth] = useState<number | null>(null);
  useEffect(() => {
    if (year == null) return;
    if (month != null && monthsInYear.includes(month)) return;
    if (selWeek && weekDate(selWeek).getFullYear() === year) {
      setMonth(weekDate(selWeek).getMonth());
    } else if (monthsInYear.length > 0) {
      setMonth(monthsInYear[0]);
    }
  }, [year, monthsInYear, selWeek, month]);

  // Недели в выбранном году+месяце
  const weeksInMonth = useMemo(() => {
    if (year == null || month == null) return [];
    return weeks.filter((w) => {
      const d = weekDate(w);
      return d.getFullYear() === year && d.getMonth() === month;
    });
  }, [weeks, year, month]);

  if (weeks.length === 0) {
    return (
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <span className="text-sm text-[var(--text-subtle)] px-2 py-1">
          Загрузка недель…
        </span>
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
      {/* Год */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mr-1">
          год
        </span>
        {years.map((y) => {
          const active = y === year;
          return (
            <button
              key={y}
              onClick={() => setYear(y)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition border ${
                active
                  ? "border-indigo-500 bg-indigo-500/10 text-indigo-200"
                  : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              {y}
            </button>
          );
        })}
      </div>

      {/* Месяц */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mr-1">
          месяц
        </span>
        {monthsInYear.map((m) => {
          const active = m === month;
          return (
            <button
              key={m}
              onClick={() => setMonth(m)}
              className={`rounded-md px-2 py-1 text-[11px] font-medium transition border ${
                active
                  ? "border-indigo-500 bg-indigo-500/10 text-indigo-200"
                  : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              {MONTH_NAMES[m]}
            </button>
          );
        })}
      </div>

      {/* Недели */}
      <div className="flex flex-wrap gap-1.5 pt-1 border-t border-[var(--border)]">
        {weeksInMonth.length === 0 ? (
          <span className="text-xs text-[var(--text-subtle)] px-2 py-1">
            Нет недель в этом месяце
          </span>
        ) : (
          weeksInMonth.map((w) => {
            const active = w.week_key === selectedWeek;
            return (
              <button
                key={w.week_key}
                onClick={() => onSelect(w.week_key)}
                className={`rounded-lg px-2.5 md:px-3 py-1 md:py-1.5 text-sm transition border ${
                  active
                    ? "border-indigo-500 bg-indigo-500/10 text-indigo-200"
                    : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                <div className="text-[10px] md:text-[11px] uppercase tracking-wider text-[var(--text-subtle)]">
                  {w.label}
                </div>
                <div className="text-[11px] md:text-[12px]">
                  {fmtRange(w.week_start, w.week_end)}
                </div>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
