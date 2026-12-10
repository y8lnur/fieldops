/**
 * Канонические цвета каналов — соответствуют PBI-палитре.
 * Используются везде где визуализируется канал: фильтр-пилюли, бэйджи,
 * стэкед-чарты, легенды, drilldown.
 */
export const CHANNEL_COLORS: Record<string, string> = {
  SU: "#ef4444",   // red
  TD: "#f97316",   // orange
  MM: "#ec4899",   // pink / magenta
  EV: "#14b8a6",   // teal
  KC: "#a855f7",   // purple / violet
  BEE: "#facc15",  // yellow / gold
  ALS: "#16a34a",  // green
  DNS: "#3b82f6",  // blue
  T2: "#64748b",   // slate — Tele2 (абонентские отделы, только отметки)
};

/** Возвращает цвет канала или нейтральный fallback. */
export function channelColor(channel: string): string {
  return CHANNEL_COLORS[channel] ?? "#9ca3af";
}

/**
 * Канонический порядок каналов в UI (для пилюль/легенд).
 * MM сверху т.к. крупнейший по продажам.
 */
export const CHANNEL_ORDER = ["MM", "TD", "SU", "EV", "DNS", "BEE", "KC", "ALS", "T2"];
