"use client";

import { useEffect, useMemo, useState } from "react";
import { Brain, Download, Search } from "lucide-react";
import { api } from "@/lib/api";
import { downloadXlsx, type ExportColumn } from "@/lib/exportXlsx";

type Summary = {
  days: number; questions: number; promoters: number; played: number; played_pct: number | null;
  avg_daily: number; avg_daily_pct: number | null; answered: number; correct: number;
  correct_pct: number | null; points: number; max_points: number;
};
type Day = { day: string; questions: number; players: number; players_pct: number | null; answered: number; correct_pct: number | null };
type Question = {
  id: number; day: string; position: number; question: string; options: string[]; correct: number;
  opened: number; answered: number; timeouts: number; choices: number[]; correct_pct: number | null;
};
type Region = { region: string; promoters: number; played: number; played_pct: number | null; avg_days: number; correct_pct: number | null };
type Prom = {
  user_id: number; name: string; channel: string | null; region: string | null; city: string | null;
  days_played: number; answered: number; correct: number; timeouts: number; points: number;
  last: string | null; correct_pct: number | null;
};
type Report = {
  start: string; end: string; seconds: number; summary: Summary; by_day: Day[];
  by_question: Question[]; by_region: Region[]; promoters: Prom[];
};

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fmtDay = (s: string) => { const [, m, d] = s.split("-"); return `${d}.${m}`; };
const pctTxt = (v: number | null | undefined) => (v == null ? "—" : `${v}%`);
const pctColor = (v: number | null | undefined) =>
  v == null ? "text-[var(--text-subtle)]" : v >= 70 ? "text-emerald-500" : v >= 40 ? "text-amber-500" : "text-red-400";

const PROM_XLSX: ExportColumn<Prom>[] = [
  { header: "Промоутер", value: (r) => r.name },
  { header: "Канал", value: (r) => r.channel },
  { header: "Регион", value: (r) => r.region },
  { header: "Город", value: (r) => r.city },
  { header: "Дней играл", value: (r) => r.days_played },
  { header: "Ответов", value: (r) => r.answered },
  { header: "Верно", value: (r) => r.correct },
  { header: "% верных", value: (r) => r.correct_pct },
  { header: "Время вышло", value: (r) => r.timeouts },
  { header: "Баллы", value: (r) => r.points },
  { header: "Последний раз", value: (r) => (r.last ? fmtDay(r.last) : null) },
];

/** Отчёт по «Викторине дня»: кто играет, как отвечают, какие вопросы сложные. */
export default function QuizReportPage() {
  const now = new Date();
  const [start, setStart] = useState(iso(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [end, setEnd] = useState(iso(now));
  const [d, setD] = useState<Report | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"people" | "questions" | "days">("people");
  const [q, setQ] = useState("");
  const [region, setRegion] = useState("");
  const [onlyIdle, setOnlyIdle] = useState(false);

  useEffect(() => {
    setErr(null);
    api<Report>(`/api/lms/quiz/report?start=${start}&end=${end}`).then(setD).catch((e) => setErr(e.message));
  }, [start, end]);

  const people = useMemo(() => (d?.promoters ?? []).filter((r) =>
    (!region || r.region === region) && (!onlyIdle || r.days_played === 0) &&
    (!q.trim() || `${r.name} ${r.city ?? ""} ${r.channel ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()))),
  [d, q, region, onlyIdle]);

  if (err) return <div className="p-6 text-sm text-red-400">{err}</div>;
  const s = d?.summary;

  return (
    <div className="max-w-6xl mx-auto w-full px-4 py-6 space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text)] flex items-center gap-2"><Brain size={20} /> Отчёт по викторине</h1>
          <p className="text-sm text-[var(--text-muted)]">Только промоутеры{d ? ` · ${d.seconds} с на ответ, одна попытка` : ""}</p>
        </div>
        <div className="ml-auto flex items-end gap-2 text-sm">
          <label className="text-xs text-[var(--text-muted)]">с
            <input type="date" value={start} max={end} onChange={(e) => setStart(e.target.value)}
                   className="block rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]" />
          </label>
          <label className="text-xs text-[var(--text-muted)]">по
            <input type="date" value={end} min={start} max={iso(now)} onChange={(e) => setEnd(e.target.value)}
                   className="block rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]" />
          </label>
        </div>
      </div>

      {!d || !s ? <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div> : s.questions === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-sm text-[var(--text-muted)]">За этот период вопросов не было</div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Tile label="Играли хоть раз" value={`${s.played} из ${s.promoters}`} sub={pctTxt(s.played_pct)} tone={s.played_pct} />
            <Tile label="В среднем за день" value={`${s.avg_daily} чел.`} sub={`${pctTxt(s.avg_daily_pct)} промоутеров`} tone={s.avg_daily_pct} />
            <Tile label="Верных ответов" value={pctTxt(s.correct_pct)} sub={`${s.correct} из ${s.answered}`} tone={s.correct_pct} />
            <Tile label="Баллов выдано" value={`+${s.points}`} sub={`${s.days} дн. · ${s.questions} вопр.`} />
          </div>

          {d.by_region.length > 1 && (
            <div className="rounded-xl border border-[var(--border)] overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-[var(--surface-2)] text-xs text-[var(--text-muted)]">
                  <tr><th className="text-left px-3 py-2">Регион</th><th className="text-right px-3 py-2">Промоутеров</th>
                    <th className="text-right px-3 py-2">Играли</th><th className="text-right px-3 py-2">Дней в среднем</th>
                    <th className="text-right px-3 py-2">% верных</th></tr>
                </thead>
                <tbody>
                  {d.by_region.map((g) => (
                    <tr key={g.region} className="border-t border-[var(--border)] cursor-pointer hover:bg-[var(--surface-2)]"
                        onClick={() => { setRegion(region === g.region ? "" : g.region); setTab("people"); }}>
                      <td className={`px-3 py-2 ${region === g.region ? "font-semibold text-indigo-400" : "text-[var(--text)]"}`}>{g.region}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">{g.promoters}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${pctColor(g.played_pct)}`}>{g.played} · {pctTxt(g.played_pct)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">{g.avg_days} из {s.days}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${pctColor(g.correct_pct)}`}>{pctTxt(g.correct_pct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex flex-wrap gap-1 border-b border-[var(--border)]">
            {([["people", "Промоутеры"], ["questions", "Вопросы"], ["days", "По дням"]] as const).map(([k, l]) => (
              <button key={k} onClick={() => setTab(k)}
                      className={`px-3 py-2 text-sm -mb-px border-b-2 ${tab === k ? "border-indigo-500 text-[var(--text)] font-medium" : "border-transparent text-[var(--text-muted)]"}`}>
                {l}
              </button>
            ))}
          </div>

          {tab === "people" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Имя, город, канал"
                         className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-9 pr-3 py-2 text-sm text-[var(--text)]" />
                </div>
                <select value={region} onChange={(e) => setRegion(e.target.value)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]">
                  <option value="">Все регионы</option>
                  {d.by_region.map((g) => <option key={g.region}>{g.region}</option>)}
                </select>
                <label className="flex items-center gap-1.5 text-sm text-[var(--text-muted)]">
                  <input type="checkbox" checked={onlyIdle} onChange={(e) => setOnlyIdle(e.target.checked)} /> не играли
                </label>
                <button onClick={() => downloadXlsx("quiz_report", "Викторина", PROM_XLSX, people)}
                        className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]">
                  <Download size={15} /> Excel
                </button>
              </div>
              <div className="rounded-xl border border-[var(--border)] overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-[var(--surface-2)] text-xs text-[var(--text-muted)]">
                    <tr><th className="text-left px-3 py-2">#</th><th className="text-left px-3 py-2">Промоутер</th>
                      <th className="text-left px-3 py-2">Город</th><th className="text-right px-3 py-2">Дней</th>
                      <th className="text-right px-3 py-2">Верно</th><th className="text-right px-3 py-2">Время вышло</th>
                      <th className="text-right px-3 py-2">Баллы</th><th className="text-right px-3 py-2">Последний раз</th></tr>
                  </thead>
                  <tbody>
                    {people.map((r, i) => (
                      <tr key={r.user_id} className="border-t border-[var(--border)]">
                        <td className="px-3 py-2 text-[var(--text-subtle)] tabular-nums">{r.days_played ? i + 1 : ""}</td>
                        <td className="px-3 py-2 text-[var(--text)]">{r.name}<span className="text-xs text-[var(--text-subtle)]"> · {r.channel}</span></td>
                        <td className="px-3 py-2 text-[var(--text-muted)]">{r.city}</td>
                        <td className={`px-3 py-2 text-right tabular-nums ${r.days_played ? "text-[var(--text)]" : "text-red-400"}`}>
                          {r.days_played} из {s.days}
                        </td>
                        <td className={`px-3 py-2 text-right tabular-nums ${pctColor(r.correct_pct)}`}>
                          {r.answered ? `${r.correct} из ${r.answered}` : "—"}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">{r.timeouts || ""}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-[var(--text)]">{r.points ? `+${r.points}` : ""}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">{r.last ? fmtDay(r.last) : "—"}</td>
                      </tr>
                    ))}
                    {people.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-[var(--text-subtle)]">Никого</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === "questions" && (
            <div className="space-y-3">
              <p className="text-xs text-[var(--text-subtle)]">Сверху — самые трудные: меньше всего верных ответов</p>
              {[...d.by_question].sort((a, b) => (a.correct_pct ?? 101) - (b.correct_pct ?? 101)).map((x) => (
                <div key={x.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
                  <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                    <span>{fmtDay(x.day)} · вопрос {x.position}</span>
                    <span className={`ml-auto font-semibold ${pctColor(x.correct_pct)}`}>
                      {x.opened ? `верно ${x.correct} из ${x.opened} · ${pctTxt(x.correct_pct)}` : "никто не открыл"}
                    </span>
                  </div>
                  <div className="text-sm font-medium text-[var(--text)]">{x.question}</div>
                  <div className="space-y-1">
                    {x.options.map((o, i) => {
                      const n = x.choices[i] ?? 0, w = x.opened ? Math.round((n * 100) / x.opened) : 0;
                      return (
                        <div key={i} className="relative rounded-md border border-[var(--border)] overflow-hidden text-sm">
                          <div className={`absolute inset-y-0 left-0 ${i === x.correct ? "bg-emerald-500/20" : "bg-[var(--surface-2)]"}`} style={{ width: `${w}%` }} />
                          <div className="relative flex px-3 py-1.5">
                            <span className={`flex-1 ${i === x.correct ? "text-emerald-500 font-medium" : "text-[var(--text)]"}`}>{o}</span>
                            <span className="tabular-nums text-[var(--text-muted)]">{n}</span>
                          </div>
                        </div>
                      );
                    })}
                    {x.timeouts > 0 && <div className="text-xs text-[var(--text-subtle)] px-1">Время вышло: {x.timeouts}</div>}
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === "days" && (
            <div className="rounded-xl border border-[var(--border)] overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-[var(--surface-2)] text-xs text-[var(--text-muted)]">
                  <tr><th className="text-left px-3 py-2">День</th><th className="text-right px-3 py-2">Вопросов</th>
                    <th className="text-right px-3 py-2">Играли</th><th className="text-right px-3 py-2">Ответов</th>
                    <th className="text-right px-3 py-2">% верных</th></tr>
                </thead>
                <tbody>
                  {[...d.by_day].reverse().map((x) => (
                    <tr key={x.day} className="border-t border-[var(--border)]">
                      <td className="px-3 py-2 text-[var(--text)]">{fmtDay(x.day)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">{x.questions}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${pctColor(x.players_pct)}`}>{x.players} · {pctTxt(x.players_pct)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">{x.answered}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${pctColor(x.correct_pct)}`}>{pctTxt(x.correct_pct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: number | null }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="text-xs text-[var(--text-muted)]">{label}</div>
      <div className={`text-2xl font-semibold tabular-nums mt-1 ${tone === undefined ? "text-[var(--text)]" : pctColor(tone)}`}>{value}</div>
      {sub && <div className="text-xs text-[var(--text-subtle)] mt-0.5">{sub}</div>}
    </div>
  );
}
