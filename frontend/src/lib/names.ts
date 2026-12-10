// В users.full_name порядок слов смешанный: «Айгерим Садыкова» и «Ахметова Дана»
// живут рядом. Имя угадываем по типичным окончаниям фамилий (рус./каз.).
const SURNAME_RE =
  /(ов|ова|ев|ева|ёв|ёва|ин|ина|ын|ына|ский|ская|цкий|цкая|бай|баев|баева|ұлы|қызы|uly|kyzy|ov|ova|ev|eva|in|ina|ko|enko|chenko|ali)$/i;

// Имена, которые по окончанию похожи на фамилию.
const FIRST_NAMES = new Set(["константин", "валентин", "вениамин", "роман"]);
const isSurname = (w: string) => !FIRST_NAMES.has(w.toLowerCase()) && SURNAME_RE.test(w);

export type SplitName = { first: string; last: string | null };

/** Разбирает «Имя Фамилия» / «Фамилия Имя». Если угадать нельзя — first = как есть. */
export function splitName(fullName: string | null | undefined): SplitName | null {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return { first: parts[0], last: null };
  const [a, b] = parts;
  const aSur = isSurname(a);
  const bSur = isSurname(b);
  if (aSur && !bSur) return { first: b, last: a };
  // По умолчанию — «Имя Фамилия» (так заводят новых пользователей).
  return { first: a, last: b };
}
