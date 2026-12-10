"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";

type Props = {
  label: string;
  options: string[];
  selected: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  className?: string;
  // Красивые подписи опций (value → label). Если нет — показываем сам value.
  optionLabels?: Record<string, string>;
  // Скрыть поле поиска (для коротких списков вроде кварталов).
  hideSearch?: boolean;
  // Классы для панели дропдауна (напр. фикс. ширина шире поля, чтобы длинные
  // подписи были видны целиком). По умолчанию — по ширине поля.
  dropdownClassName?: string;
  // Только просмотр (напр. сданный отчёт) — выбор не открывается.
  disabled?: boolean;
};

/**
 * Дропдаун с мульти-выбором. Пустой `selected` трактуем как "все"
 * (надпись «Все», фильтр не применяется на бэке).
 */
export function MultiSelect({
  label,
  options,
  selected,
  onChange,
  placeholder = "Все",
  className = "",
  optionLabels,
  hideSearch = false,
  dropdownClassName = "w-full min-w-[200px]",
  disabled = false,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const lbl = (v: string) => optionLabels?.[v] ?? v;

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const filtered = search
    ? options.filter((o) => lbl(o).toLowerCase().includes(search.toLowerCase()))
    : options;

  const toggle = (v: string) => {
    onChange(selected.includes(v) ? selected.filter((s) => s !== v) : [...selected, v]);
  };

  const summary =
    selected.length === 0
      ? placeholder
      : selected.length === 1
        ? lbl(selected[0])
        : `${selected.length} выбрано`;

  return (
    <div ref={ref} className={`relative ${className}`}>
      <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mb-1">
        {label}
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border bg-[var(--surface-2)] px-3 py-1.5 text-sm transition disabled:opacity-60 ${
          open
            ? "border-indigo-500 text-[var(--text)]"
            : "border-[var(--border-strong)] text-[var(--text-muted)] hover:border-[#464c58]"
        }`}
      >
        <span className="truncate">{summary}</span>
        <ChevronDown
          size={14}
          className={`shrink-0 text-[var(--text-subtle)] transition ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className={`absolute z-30 mt-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl shadow-black/60 overflow-hidden ${dropdownClassName}`}>
          {!hideSearch && (
            <div className="flex items-center gap-2 border-b border-[var(--border)] px-2 py-1.5">
              <Search size={14} className="text-[var(--text-subtle)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Поиск..."
                // Без autoFocus — на мобиле это сразу выкидывало клавиатуру
                // и сжимало BottomSheet. Если нужно поискать — юзер тапнет сам.
                className="flex-1 bg-transparent text-sm text-[var(--text)] placeholder:text-[var(--text-subtle)] focus:outline-none"
              />
              {selected.length > 0 && (
                <button
                  onClick={() => onChange([])}
                  className="text-[11px] text-[var(--text-subtle)] hover:text-[var(--text-muted)]"
                >
                  сброс
                </button>
              )}
            </div>
          )}
          <div className="max-h-64 overflow-y-auto py-1">
            {filtered.length > 1 && (() => {
              // «Выбрать все» — отмечает все (или все найденные поиском) пункты,
              // чтобы потом снять лишние; повторное нажатие снимает их.
              const all = filtered.every((o) => selected.includes(o));
              return (
                <button
                  type="button"
                  onClick={() =>
                    onChange(all
                      ? selected.filter((s) => !filtered.includes(s))
                      : [...selected, ...filtered.filter((o) => !selected.includes(o))])
                  }
                  className="flex w-full items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 text-sm font-medium text-[var(--text)] transition hover:bg-[var(--surface-2)]"
                >
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      all ? "border-indigo-500 bg-indigo-500" : "border-[var(--border-strong)]"
                    }`}
                  >
                    {all && <Check size={11} className="text-white" />}
                  </span>
                  <span className="truncate">{search ? "Выбрать найденные" : "Выбрать все"}</span>
                </button>
              );
            })()}
            {filtered.length === 0 ? (
              <div className="px-3 py-2 text-xs text-[var(--text-subtle)]">Ничего не найдено</div>
            ) : (
              filtered.map((o) => {
                const active = selected.includes(o);
                return (
                  <button
                    key={o}
                    onClick={() => toggle(o)}
                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-sm transition ${
                      active
                        ? "bg-indigo-500/15 text-indigo-200"
                        : "text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
                    }`}
                  >
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        active
                          ? "border-indigo-500 bg-indigo-500"
                          : "border-[var(--border-strong)]"
                      }`}
                    >
                      {active && <Check size={11} className="text-white" />}
                    </span>
                    <span className="truncate">{lbl(o)}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
