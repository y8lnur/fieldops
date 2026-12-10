"use client";

/**
 * Pivot-таблица: rows × недели + столбец Всего + строка Всего.
 * Каждая ячейка проходит через `format` и (опционально) `badgeColor`.
 *
 * Используется на IHS и Productivity страницах.
 */

type WeekOpt = { week_key: number; label: string };

export type PivotRow = {
  key: string;
  values: (number | null)[];
  total: number | null;
};

type Props = {
  title?: string;
  subtitle?: string;
  rowHeader: string;          // "City" / "Region"
  weeks: WeekOpt[];
  rows: PivotRow[];
  totals: (number | null)[];  // length === weeks.length
  grandTotal: number | null;
  format: (v: number | null) => string;
  badgeColor?: (v: number | null) => { fg: string; bg: string } | null;
  /** Высота скролл-контейнера. null = без вертикального скролла (все строки
   *  видны сразу, скроллится только страница). */
  maxHeight?: number | null;
};

export function WeeklyPivot({
  title,
  subtitle,
  rowHeader,
  weeks,
  rows,
  totals,
  grandTotal,
  format,
  badgeColor,
  maxHeight = 480,
}: Props) {
  if (weeks.length === 0 || rows.length === 0) {
    return (
      <div className="text-sm text-[var(--text-subtle)] py-6 text-center">
        Нет данных за выбранный период
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      {(title || subtitle) && (
        <div className="flex items-baseline justify-between mb-3 lg:mb-4">
          {title && (
            <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
          )}
          {subtitle && (
            <div className="text-xs text-[var(--text-subtle)]">{subtitle}</div>
          )}
        </div>
      )}
      <div
        className={maxHeight === null ? "-mx-5 overflow-x-auto" : "-mx-5 overflow-auto"}
        style={maxHeight === null ? undefined : { maxHeight }}
      >
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
            <tr>
              <th className="text-left px-5 py-3 font-medium sticky left-0 bg-[var(--surface-2)] z-20">
                {rowHeader}
              </th>
              {weeks.map((w) => (
                <th
                  key={w.week_key}
                  className="text-right px-3 py-3 font-medium tabular-nums"
                >
                  {w.label}
                </th>
              ))}
              <th className="text-right px-4 py-3 font-medium border-l border-[var(--border)] bg-[#1e2229]">
                Всего
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {rows.map((r) => (
              <tr key={r.key} className="hover:bg-[var(--surface-2)]">
                <td className="px-5 py-2 text-[var(--text)] sticky left-0 bg-[var(--surface)] hover:bg-[var(--surface-2)]">
                  {r.key}
                </td>
                {r.values.map((v, i) => (
                  <td key={i} className="px-3 py-2 text-right">
                    <PivotCell value={v} format={format} badgeColor={badgeColor} />
                  </td>
                ))}
                <td className="px-4 py-2 text-right border-l border-[var(--border)] font-semibold text-[var(--text)]">
                  <PivotCell
                    value={r.total}
                    format={format}
                    badgeColor={badgeColor}
                  />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="sticky bottom-0 z-10 bg-[var(--surface-2)] border-t-2 border-[var(--border-strong)]">
            <tr>
              <td className="px-5 py-2.5 font-semibold text-[var(--text)] sticky left-0 bg-[var(--surface-2)]">
                Всего
              </td>
              {totals.map((v, i) => (
                <td
                  key={i}
                  className="px-3 py-2.5 text-right font-semibold tabular-nums text-[var(--text)]"
                >
                  {format(v)}
                </td>
              ))}
              <td className="px-4 py-2.5 text-right font-bold text-[var(--text)] border-l border-[var(--border)] tabular-nums">
                {format(grandTotal)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function PivotCell({
  value,
  format,
  badgeColor,
}: {
  value: number | null;
  format: (v: number | null) => string;
  badgeColor?: (v: number | null) => { fg: string; bg: string } | null;
}) {
  const text = format(value);
  if (value == null || !badgeColor) {
    return (
      <span className="tabular-nums text-[var(--text-muted)]">{text}</span>
    );
  }
  const c = badgeColor(value);
  if (!c) {
    return <span className="tabular-nums text-[var(--text-muted)]">{text}</span>;
  }
  return (
    <span
      className="inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums"
      style={{ color: c.fg, backgroundColor: c.bg }}
    >
      {text}
    </span>
  );
}
