import { useCallback, useEffect, useRef } from "react";

/**
 * Синхронизация выбора месяца/квартала с мульти-пикером недель.
 *
 * При выборе месяца (или квартала) нужно, чтобы в пикере автоматически
 * отметились ВСЕ недели этого периода — и визуально, и в агрегации.
 * Список недель мы узнаём только после ответа бэкенда (он отдаёт
 * available_weeks, уже отфильтрованные по периоду), поэтому:
 *
 *   1. handleMonthChange / handleQuarterChange ставят флаг pending и
 *      очищают ручной выбор недель.
 *   2. effect ждёт свежий availableWeeks за период и проставляет их все.
 *
 * `availableWeeks` — тот же список, что питает пикер на странице
 * (meta.available_weeks либо data.filters.available_weeks), он должен быть
 * отфильтрован бэкендом по месяцу/кварталу.
 *
 * `setSelQuarter` опционален — на страницах без квартала (map) не передаётся.
 */
export function usePeriodWeeks(opts: {
  availableWeeks: { week_key: number }[] | undefined;
  setSelWeeks: (w: number[]) => void;
  setSelMonth: (m: number[]) => void; // мультивыбор месяцев
  setSelQuarter?: (q: number[]) => void; // мультивыбор кварталов
}) {
  const { availableWeeks, setSelWeeks, setSelMonth, setSelQuarter } = opts;
  const pending = useRef(false);

  const handleMonthChange = useCallback(
    (m: number[]) => {
      setSelMonth(m);
      if (m.length) setSelQuarter?.([]); // месяц и квартал взаимоисключаемы
      setSelWeeks([]);
      pending.current = m.length > 0;
    },
    [setSelMonth, setSelQuarter, setSelWeeks],
  );

  const handleQuarterChange = useCallback(
    (q: number[]) => {
      setSelQuarter?.(q);
      if (q.length) setSelMonth([]);
      setSelWeeks([]);
      pending.current = q.length > 0;
    },
    [setSelMonth, setSelQuarter, setSelWeeks],
  );

  useEffect(() => {
    if (!pending.current) return;
    if (!availableWeeks || availableWeeks.length === 0) return;
    pending.current = false;
    setSelWeeks(availableWeeks.map((w) => w.week_key));
  }, [availableWeeks, setSelWeeks]);

  // Вызывать из resetAll, чтобы сброс не «дозаполнил» недели задним числом.
  const resetPeriodPending = useCallback(() => {
    pending.current = false;
  }, []);

  return { handleMonthChange, handleQuarterChange, resetPeriodPending };
}
