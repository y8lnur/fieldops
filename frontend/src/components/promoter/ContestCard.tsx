"use client";

import { useEffect, useState } from "react";
import { Trophy } from "lucide-react";
import { api } from "@/lib/api";
import { getLang } from "@/lib/lang";

/** Недельная мотивация (GET /api/promoter/contests): только свой магазин — план, группа,
 *  призы своей группы и свой результат, когда загружены продажи недели. Чужих магазинов
 *  и рейтинга промоутер не видит. Тексты РУС/ҚАЗ здесь же (data-no-translate). */
type Contest = {
  id: number; manual?: boolean; goal?: number | null; title: string; starts_on: string; ends_on: string; running: boolean;
  week_label: string; metric_label: string; target: number; group: string; pool_label: string;
  prizes: number[]; sales_loaded: boolean; fact: number | null; pct: number | null;
};

const T = {
  ru: {
    period: "Период", plan: (m: string, w: string) => `Ваш план по ${m} на неделю ${w}`, pcs: "шт",
    group: (g: string) => `Группа ${g}`, place: (n: number) => `${n} место`, cert: "сертификат на покупку",
    rule: (m: string, w: string) => `Победители — по % перевыполнения недельного плана (${w}) по серии ${m}.`,
    sold: "Продано", wait: "Результат появится, когда загрузятся продажи за неделю.",
    done: "Мотивация завершена",
    yourGroup: "Ваша группа", goal: "Цель по комбо-чекам",
    checks: (n: number) => (n % 10 === 1 && n % 100 !== 11 ? "чек"
      : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "чека" : "чеков"),
    goalNote: "Z9e Pro + продукт AIoT (часы, браслет, наушники, планшет, ноутбук) в одном чеке",
    rules: [
      "Попросите у покупателя разрешения и сфотографируйте чек — в нём должны быть вместе Z9e Pro и AIoT.",
      "Набрали цель — сразу напишите в общий чат «Магазин / Имя — норма выполнена».",
      "Все фото чеков отправьте своему РМ в личные сообщения для проверки.",
    ],
    order: "Места — по очереди выполнения цели и отметки в чате.",
  },
  kk: {
    period: "Кезең", plan: (m: string, w: string) => `${w} аптасына ${m} бойынша жоспарыңыз`, pcs: "дана",
    group: (g: string) => `${g}-топ`, place: (n: number) => `${n}-орын`, cert: "сатып алуға сертификат",
    rule: (m: string, w: string) => `Жеңімпаздар ${m} сериясы бойынша апталық жоспардың (${w}) асыра орындалу пайызымен анықталады.`,
    sold: "Сатылды", wait: "Нәтиже апталық сатылымдар жүктелгеннен кейін шығады.",
    done: "Мотивация аяқталды",
    yourGroup: "Сіздің тобыңыз", goal: "Комбо-чектер бойынша мақсат", checks: () => "чек",
    goalNote: "Бір чекте Z9e Pro + AIoT өнімі (сағат, білезік, құлаққап, планшет, ноутбук)",
    rules: [
      "Сатып алушыдан рұқсат сұрап, чекті суретке түсіріңіз — онда Z9e Pro мен AIoT бірге болуы керек.",
      "Мақсатқа жеткенде жалпы чатқа бірден жазыңыз: «Дүкен / Аты — норма орындалды».",
      "Чектердің барлық суретін тексеру үшін өз РМ-іңізге жеке хабарламамен жіберіңіз.",
    ],
    order: "Орындар мақсатты орындау және чатта белгілеу кезегімен беріледі.",
  },
};

const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const money = (n: number) => `${n.toLocaleString("ru-RU").replace(/,/g, " ")} ₸`;

export function ContestCards() {
  const [rows, setRows] = useState<Contest[]>([]);
  const lang = getLang() === "kk" ? "kk" : "ru";
  useEffect(() => {
    api<Contest[]>(`/api/promoter/contests?lang=${lang}`).then(setRows).catch(() => setRows([]));
  }, [lang]);
  const t = T[lang];
  return (
    <>
      {rows.map((c) => (
        <div key={c.id} data-no-translate
             className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
              <Trophy size={18} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-[var(--text)]">{c.title}</div>
              <div className="text-xs text-[var(--text-muted)]">
                {c.running ? `${t.period}: ${dm(c.starts_on)} – ${dm(c.ends_on)}` : t.done}
                {c.manual ? "" : ` · ${t.group(c.group)} · ${c.pool_label}`}
              </div>
            </div>
          </div>

          {c.manual ? (
            <>
              {/* Личный таргет (колонка Targets) не показываем — путает с целью по чекам (16.11.2026). */}
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-[var(--surface)] border border-[var(--border)] p-2 text-center">
                  <div className="text-[11px] text-[var(--text-muted)] leading-tight">{t.yourGroup}</div>
                  <div className="text-xl font-bold tabular-nums text-amber-500">{c.group}</div>
                </div>
                <div className="rounded-lg bg-[var(--surface)] border border-[var(--border)] p-2 text-center">
                  <div className="text-[11px] text-[var(--text-muted)] leading-tight">{t.goal}</div>
                  <div className="text-xl font-bold tabular-nums text-amber-500">{c.goal ?? "—"} <span className="text-xs font-medium">{t.checks(c.goal ?? 0)}</span></div>
                </div>
              </div>
              <div className="text-xs text-[var(--text-muted)]">{t.goalNote}</div>
              <ol className="list-decimal pl-4 space-y-1 text-xs text-[var(--text-muted)]">
                {t.rules.map((r) => <li key={r}>{r}</li>)}
              </ol>
            </>
          ) : (
          <div className="flex items-end justify-between gap-3">
            <div className="text-xs text-[var(--text-muted)]">{t.plan(c.metric_label, c.week_label)}</div>
            <div className="text-2xl font-bold tabular-nums text-amber-500 shrink-0">
              {Math.ceil(c.target)} <span className="text-sm font-medium">{t.pcs}</span>
            </div>
          </div>
          )}

          {c.manual ? null : c.sales_loaded && c.fact !== null ? (
            <div className="flex items-center justify-between text-sm">
              <span className="text-[var(--text-muted)]">{t.sold}: <b className="text-[var(--text)]">{c.fact}</b> {t.pcs}</span>
              <span className="font-bold tabular-nums text-[var(--text)]">{c.pct ?? 0}%</span>
            </div>
          ) : (
            <div className="text-xs text-[var(--text-subtle)]">{t.wait}</div>
          )}

          {/* Призы — только своей группы своего пула (у Технодома/Evrika 2 места). */}
          {c.prizes.length > 0 && <div className={`grid gap-2 ${c.prizes.length === 2 ? "grid-cols-2" : "grid-cols-3"}`}>
            {c.prizes.map((p, i) => (
              <div key={i} className="rounded-lg bg-[var(--surface)] border border-[var(--border)] p-2 text-center">
                <div className="text-[11px] text-[var(--text-muted)]">{["🥇", "🥈", "🥉"][i] ?? ""} {t.place(i + 1)}</div>
                <div className="text-sm font-bold tabular-nums text-[var(--text)]">{money(p)}</div>
              </div>
            ))}
          </div>}
          <div className="text-[11px] text-[var(--text-subtle)]">{t.cert} · {c.manual ? t.order : t.rule(c.metric_label.replace(/ series$/, ""), c.week_label)}</div>
        </div>
      ))}
    </>
  );
}
