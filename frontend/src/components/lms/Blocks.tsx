"use client";

/** Конструктор уроков: лонгрид из блоков (замена SCORM-пакетов).
 * BlocksEditor — для контент-менеджера, BlocksView — для промоутера. */

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle, ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ExternalLink, Heading, HelpCircle,
  Image as ImageIcon, Info, Lightbulb, Link2, FileText, GalleryHorizontal, Table2, Trash2, Type, Upload, Video,
} from "lucide-react";
import { api, apiForm } from "@/lib/api";

type Opt = { id: string; text: string };
type Card = { id: string; title: string; text: string; file_id: number | null };
/** строка таблицы: cells — тексты ячеек слева направо */
type Row = { id: string; cells: string[] };
export type Block = {
  id: string;
  type: "heading" | "text" | "image" | "video" | "pdf" | "cards" | "callout" | "quiz" | "link" | "table";
  text?: string;
  caption?: string;
  file_id?: number | null;
  name?: string;
  variant?: "tip" | "warn" | "info";
  cards?: Card[];
  rows?: Row[];
  /** первая строка таблицы — шапка */
  header?: boolean;
  question?: string;
  multi?: boolean;
  options?: Opt[];
  correct?: string[];
  explain?: string;
  href?: string;
  /** состояние вопроса у ученика — правильный ответ приходит только когда вопрос закрыт */
  state?: QuizState;
};
export type QuizState = { tries: number; right: boolean; done: boolean; attempts_left: number | null; correct?: string[]; explain?: string | null };

const rid = () => Math.random().toString(36).slice(2, 9);
const fileUrl = (id?: number | null) => (id ? `/api/lms/files/${id}` : "");
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm";

const TYPES: [Block["type"], string, typeof Type][] = [
  ["heading", "Заголовок", Heading],
  ["text", "Текст", Type],
  ["image", "Картинка", ImageIcon],
  ["video", "Видео", Video],
  ["cards", "Карточки", GalleryHorizontal],
  ["table", "Таблица", Table2],
  ["callout", "Плашка", Lightbulb],
  ["quiz", "Вопрос", HelpCircle],
  ["pdf", "PDF", FileText],
  ["link", "Ссылка", Link2],
];

function newBlock(type: Block["type"]): Block {
  const b: Block = { id: rid(), type };
  if (type === "cards") b.cards = [{ id: rid(), title: "", text: "", file_id: null }];
  if (type === "callout") b.variant = "tip";
  if (type === "table") {
    b.header = true;
    b.rows = [0, 1, 2].map(() => ({ id: rid(), cells: ["", "", ""] }));
  }
  if (type === "quiz") {
    b.options = [{ id: rid(), text: "" }, { id: rid(), text: "" }];
    b.correct = [];
  }
  return b;
}

async function uploadFile(f: File) {
  const fd = new FormData();
  fd.append("file", f);
  return apiForm<{ id: number; name: string }>("/api/lms/files", fd);
}

function Upl({ accept, label, onDone }: { accept: string; label: string; onDone: (id: number, name: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <label className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm cursor-pointer">
      <Upload size={14} /> {busy ? "Загрузка…" : label}
      {err && <span className="text-red-400 text-xs">{err}</span>}
      <input type="file" accept={accept} className="hidden" disabled={busy}
             onChange={async (e) => {
               const f = e.target.files?.[0];
               e.target.value = "";
               if (!f) return;
               setBusy(true); setErr(null);
               try { const r = await uploadFile(f); onDone(r.id, r.name); }
               catch (x) { setErr((x as Error).message); }
               finally { setBusy(false); }
             }} />
    </label>
  );
}

// ── Редактор ─────────────────────────────────────────────────────────────

export function BlocksEditor({ value, onChange }: { value: Block[]; onChange: (b: Block[]) => void }) {
  const set = (id: string, p: Partial<Block>) => onChange(value.map((b) => (b.id === id ? { ...b, ...p } : b)));
  const move = (i: number, d: number) => {
    const a = [...value];
    [a[i], a[i + d]] = [a[i + d], a[i]];
    onChange(a);
  };
  const [preview, setPreview] = useState(false);

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <button onClick={() => setPreview((p) => !p)} className="text-xs text-indigo-400">
          {preview ? "← к редактированию" : "Предпросмотр как у промоутера"}
        </button>
      </div>
      {preview ? (
        <div className="max-w-md mx-auto rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-4">
          <BlocksView blocks={value} quizUrl={() => ""} onAllAnswered={() => {}} />
        </div>
      ) : (
        <>
          {value.map((b, i) => {
            const [, tName, TIcon] = TYPES.find((t) => t[0] === b.type)!;
            return (
              <div key={b.id} className="rounded-lg bg-[var(--surface-2)] p-3 space-y-2">
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <TIcon size={14} /> <span className="flex-1">{tName}</span>
                  <button disabled={i === 0} onClick={() => move(i, -1)} className="p-1 disabled:opacity-30"><ArrowUp size={14} /></button>
                  <button disabled={i === value.length - 1} onClick={() => move(i, 1)} className="p-1 disabled:opacity-30"><ArrowDown size={14} /></button>
                  <button onClick={() => onChange(value.filter((x) => x.id !== b.id))} className="p-1 text-red-400"><Trash2 size={14} /></button>
                </div>
                <BlockFields b={b} set={(p) => set(b.id, p)} />
              </div>
            );
          })}
          <div className="flex flex-wrap gap-1.5 pt-1">
            {TYPES.map(([t, n, I]) => (
              <button key={t} onClick={() => onChange([...value, newBlock(t)])}
                      className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]">
                <I size={13} /> {n}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function BlockFields({ b, set }: { b: Block; set: (p: Partial<Block>) => void }) {
  switch (b.type) {
    case "heading":
      return <input className={`${input} font-semibold`} value={b.text ?? ""} onChange={(e) => set({ text: e.target.value })} placeholder="Заголовок раздела" />;
    case "text":
      return (
        <>
          <textarea className={input} rows={5} value={b.text ?? ""} onChange={(e) => set({ text: e.target.value })}
                    placeholder="Текст. **жирный**, строки с «- » станут списком" />
        </>
      );
    case "image":
    case "video":
    case "pdf":
      return (
        <div className="space-y-2">
          <div className="flex items-center gap-3 flex-wrap">
            {b.type === "image" && b.file_id && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={fileUrl(b.file_id)} alt="" className="h-16 rounded" />
            )}
            {b.type !== "image" && b.name && <span className="text-sm text-indigo-400 truncate">{b.name}</span>}
            <Upl accept={b.type === "image" ? "image/*" : b.type === "video" ? "video/*" : "application/pdf"}
                 label={b.file_id ? "Заменить" : "Загрузить"} onDone={(id, name) => set({ file_id: id, name })} />
          </div>
          <input className={input} value={b.caption ?? ""} onChange={(e) => set({ caption: e.target.value })} placeholder="Подпись (необязательно)" />
        </div>
      );
    case "callout":
      return (
        <div className="space-y-2">
          <div className="flex gap-1.5">
            {(["tip", "warn", "info"] as const).map((v) => (
              <button key={v} onClick={() => set({ variant: v })}
                      className={`rounded px-2 py-1 text-xs ${b.variant === v ? "bg-indigo-500 text-white" : "bg-[var(--surface)]"}`}>
                {{ tip: "Совет", warn: "Важно", info: "Факт" }[v]}
              </button>
            ))}
          </div>
          <textarea className={input} rows={2} value={b.text ?? ""} onChange={(e) => set({ text: e.target.value })} placeholder="Текст плашки" />
        </div>
      );
    case "link":
      return (
        <div className="grid sm:grid-cols-2 gap-2">
          <input className={input} value={b.text ?? ""} onChange={(e) => set({ text: e.target.value })} placeholder="Текст кнопки" />
          <input className={input} value={b.href ?? ""} onChange={(e) => set({ href: e.target.value })} placeholder="https://…" />
        </div>
      );
    case "table":
      return <TableFields b={b} set={set} />;
    case "cards": {
      const cards = b.cards ?? [];
      const setCard = (id: string, p: Partial<Card>) => set({ cards: cards.map((c) => (c.id === id ? { ...c, ...p } : c)) });
      return (
        <div className="space-y-2">
          {cards.map((c, k) => (
            <div key={c.id} className="rounded bg-[var(--surface)] p-2 space-y-1.5">
              <div className="flex gap-2 items-center">
                <span className="text-xs text-[var(--text-subtle)] w-4">{k + 1}</span>
                <input className={input} value={c.title} onChange={(e) => setCard(c.id, { title: e.target.value })} placeholder="Заголовок карточки" />
                <button onClick={() => set({ cards: cards.filter((x) => x.id !== c.id) })} className="p-1 text-[var(--text-subtle)]"><Trash2 size={14} /></button>
              </div>
              <textarea className={input} rows={2} value={c.text} onChange={(e) => setCard(c.id, { text: e.target.value })} placeholder="Текст" />
              <div className="flex items-center gap-2">
                {c.file_id && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={fileUrl(c.file_id)} alt="" className="h-10 rounded" />
                )}
                <Upl accept="image/*" label={c.file_id ? "Сменить картинку" : "Картинка"} onDone={(id) => setCard(c.id, { file_id: id })} />
              </div>
            </div>
          ))}
          <button onClick={() => set({ cards: [...cards, { id: rid(), title: "", text: "", file_id: null }] })} className="text-xs text-indigo-400">+ карточка</button>
        </div>
      );
    }
    case "quiz": {
      const opts = b.options ?? [];
      const correct = b.correct ?? [];
      return (
        <div className="space-y-2">
          <div className="flex gap-2">
            <input className={input} value={b.question ?? ""} onChange={(e) => set({ question: e.target.value })} placeholder="Вопрос на самопроверку" />
            <label className="flex items-center gap-1 text-xs whitespace-nowrap">
              <input type="checkbox" checked={!!b.multi} onChange={(e) => set({ multi: e.target.checked, correct: e.target.checked ? correct : correct.slice(0, 1) })} /> несколько
            </label>
          </div>
          {opts.map((o, k) => {
            const ok = correct.includes(o.id);
            return (
              <div key={o.id} className="flex items-center gap-2">
                <input type={b.multi ? "checkbox" : "radio"} checked={ok} title="Правильный"
                       onChange={() => set({ correct: !b.multi ? [o.id] : ok ? correct.filter((x) => x !== o.id) : [...correct, o.id] })} />
                <input className={input} value={o.text} placeholder={`Вариант ${k + 1}`}
                       onChange={(e) => set({ options: opts.map((x) => (x.id === o.id ? { ...x, text: e.target.value } : x)) })} />
                <button onClick={() => set({ options: opts.filter((x) => x.id !== o.id), correct: correct.filter((x) => x !== o.id) })}
                        className="p-1 text-[var(--text-subtle)]"><Trash2 size={14} /></button>
              </div>
            );
          })}
          <button onClick={() => set({ options: [...opts, { id: rid(), text: "" }] })} className="text-xs text-indigo-400">+ вариант</button>
          <input className={input} value={b.explain ?? ""} onChange={(e) => set({ explain: e.target.value })} placeholder="Пояснение после ответа (необязательно)" />
          {correct.length === 0 && <div className="text-[11px] text-amber-500">Отметьте правильный ответ</div>}
        </div>
      );
    }
  }
}

function TableFields({ b, set }: { b: Block; set: (p: Partial<Block>) => void }) {
  const rows = b.rows ?? [];
  const nCols = Math.max(1, ...rows.map((r) => r.cells.length));
  const put = (rs: Row[]) => set({ rows: rs });
  const cell = (ri: number, ci: number, v: string) =>
    put(rows.map((r, k) => (k !== ri ? r : { ...r, cells: Array.from({ length: nCols }, (_, j) => (j === ci ? v : r.cells[j] ?? "")) })));
  /** вставка из Excel / Google-таблицы: табы — столбцы, переносы — строки */
  const paste = (ri: number, ci: number, text: string) => {
    const grid = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
    const w = Math.max(nCols, ci + Math.max(...grid.map((g) => g.length)));
    const out: Row[] = rows.map((r) => ({ ...r, cells: Array.from({ length: w }, (_, j) => r.cells[j] ?? "") }));
    while (out.length < ri + grid.length) out.push({ id: rid(), cells: Array(w).fill("") });
    grid.forEach((g, i) => g.forEach((v, j) => { out[ri + i].cells[ci + j] = v.trim(); }));
    put(out);
  };
  const addCol = () => put(rows.map((r) => ({ ...r, cells: [...Array.from({ length: nCols }, (_, j) => r.cells[j] ?? ""), ""] })));
  const delCol = (ci: number) => put(rows.map((r) => ({ ...r, cells: r.cells.filter((_, j) => j !== ci) })));
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-1">
          <tbody>
            <tr>
              {Array.from({ length: nCols }, (_, ci) => (
                <td key={ci} className="text-center">
                  <button disabled={nCols <= 1} onClick={() => delCol(ci)} title="Удалить столбец"
                          className="p-0.5 text-[var(--text-subtle)] disabled:opacity-20"><Trash2 size={12} /></button>
                </td>
              ))}
              <td />
            </tr>
            {rows.map((r, ri) => (
              <tr key={r.id}>
                {Array.from({ length: nCols }, (_, ci) => (
                  <td key={ci}>
                    <input value={r.cells[ci] ?? ""} onChange={(e) => cell(ri, ci, e.target.value)}
                           onPaste={(e) => {
                             const t = e.clipboardData.getData("text/plain");
                             if (/[\t\n]/.test(t.replace(/\r?\n$/, ""))) { e.preventDefault(); paste(ri, ci, t); }
                           }}
                           className={`${input} min-w-[110px] ${b.header && ri === 0 ? "font-semibold" : ""}`}
                           placeholder={b.header && ri === 0 ? `Столбец ${ci + 1}` : ""} />
                  </td>
                ))}
                <td>
                  <button disabled={rows.length <= 1} onClick={() => put(rows.filter((x) => x.id !== r.id))} title="Удалить строку"
                          className="p-1 text-[var(--text-subtle)] disabled:opacity-20"><Trash2 size={14} /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <button onClick={() => put([...rows, { id: rid(), cells: Array(nCols).fill("") }])} className="text-indigo-400">+ строка</button>
        <button onClick={addCol} className="text-indigo-400">+ столбец</button>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={!!b.header} onChange={(e) => set({ header: e.target.checked })} /> первая строка — шапка
        </label>
        <span className="text-[var(--text-subtle)]">Можно скопировать ячейки из Excel и вставить в любую клетку</span>
      </div>
      <input className={input} value={b.caption ?? ""} onChange={(e) => set({ caption: e.target.value })} placeholder="Подпись (необязательно)" />
    </div>
  );
}

// ── Просмотр ─────────────────────────────────────────────────────────────

/** Простое форматирование: **жирный**, строки «- » → список. */
const bold = (s: string) =>
  s.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
    p.startsWith("**") && p.endsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : <span key={i}>{p}</span>);

function RichText({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) out.push(<ul key={out.length} className="list-disc pl-5 space-y-1">{list.map((l, i) => <li key={i}>{bold(l)}</li>)}</ul>);
    list = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*[-•]\s+/.test(line)) list.push(line.replace(/^\s*[-•]\s+/, ""));
    else {
      flush();
      if (line.trim()) out.push(<p key={out.length}>{bold(line)}</p>);
    }
  }
  flush();
  return <div className="space-y-2">{out}</div>;
}

/** quizUrl(blockId) — куда отправлять ответ на вопрос (проверяет сервер). */
export function BlocksView({ blocks, quizUrl, onAllAnswered }: {
  blocks: Block[]; quizUrl: (blockId: string) => string; onAllAnswered: (ok: boolean) => void;
}) {
  const quizIds = blocks.filter((b) => b.type === "quiz").map((b) => b.id);
  const done = useRef(new Set(blocks.filter((b) => b.type === "quiz" && b.state?.done).map((b) => b.id)));
  const mark = (id: string) => {
    done.current.add(id);
    onAllAnswered(quizIds.every((q) => done.current.has(q)));
  };
  useEffect(() => { onAllAnswered(quizIds.every((q) => done.current.has(q))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-5 text-[15px] leading-relaxed text-[var(--text)]">
      {blocks.map((b) => <BlockView key={b.id} b={b} quizUrl={quizUrl} onAnswered={() => mark(b.id)} />)}
    </div>
  );
}

function BlockView({ b, quizUrl, onAnswered }: { b: Block; quizUrl: (blockId: string) => string; onAnswered: () => void }) {
  const cap = b.caption ? <div className="text-xs text-[var(--text-subtle)] mt-1.5 text-center">{b.caption}</div> : null;
  switch (b.type) {
    case "heading":
      return <h2 className="text-lg font-semibold pt-2">{b.text}</h2>;
    case "text":
      return <RichText text={b.text ?? ""} />;
    case "image":
      return (
        <figure>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={fileUrl(b.file_id)} alt={b.caption ?? ""} className="w-full rounded-xl" loading="lazy" />
          {cap}
        </figure>
      );
    case "video":
      return (
        <figure>
          <video src={fileUrl(b.file_id)} controls playsInline preload="metadata" className="w-full rounded-xl bg-black" />
          {cap}
        </figure>
      );
    case "pdf":
      return (
        <a href={fileUrl(b.file_id)} target="_blank" rel="noreferrer"
           className="flex items-center gap-2 rounded-xl border border-[var(--border)] p-4 text-indigo-400">
          <FileText size={18} /> {b.caption || b.name || "Открыть PDF"}
        </a>
      );
    case "link":
      return (
        <a href={b.href} target="_blank" rel="noreferrer"
           className="flex items-center gap-2 rounded-xl border border-[var(--border)] p-4 text-indigo-400">
          <ExternalLink size={18} /> {b.text || b.href}
        </a>
      );
    case "callout": {
      const v = b.variant ?? "tip";
      const st = {
        tip: ["bg-emerald-500/10 border-emerald-500/30", Lightbulb, "text-emerald-500"],
        warn: ["bg-amber-500/10 border-amber-500/30", AlertTriangle, "text-amber-500"],
        info: ["bg-sky-500/10 border-sky-500/30", Info, "text-sky-400"],
      }[v] as [string, typeof Info, string];
      const I = st[1];
      return (
        <div className={`flex gap-3 rounded-xl border p-4 ${st[0]}`}>
          <I size={20} className={`shrink-0 ${st[2]}`} />
          <RichText text={b.text ?? ""} />
        </div>
      );
    }
    case "cards":
      return <CardsView cards={b.cards ?? []} />;
    case "table": {
      const rows = (b.rows ?? []).filter((r) => r.cells.some((c) => c.trim()));
      if (!rows.length) return null;
      const n = Math.max(...rows.map((r) => r.cells.length));
      const head = b.header ? rows[0] : null;
      const body = b.header ? rows.slice(1) : rows;
      const cells = (r: Row) => Array.from({ length: n }, (_, j) => r.cells[j] ?? "");
      return (
        <figure>
          <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
            <table className="w-full text-sm border-collapse">
              {head && (
                <thead className="bg-[var(--surface-2)]">
                  <tr>{cells(head).map((c, j) => <th key={j} className="px-3 py-2 text-left font-semibold whitespace-nowrap">{bold(c)}</th>)}</tr>
                </thead>
              )}
              <tbody>
                {body.map((r) => (
                  <tr key={r.id} className="border-t border-[var(--border)]">
                    {cells(r).map((c, j) => <td key={j} className={`px-3 py-2 align-top ${j === 0 ? "font-medium" : ""}`}>{bold(c)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cap}
        </figure>
      );
    }
    case "quiz":
      return <QuizView b={b} url={quizUrl(b.id)} onAnswered={onAnswered} />;
  }
}

function CardsView({ cards }: { cards: Card[] }) {
  const [i, setI] = useState(0);
  const touch = useRef<number | null>(null);
  if (!cards.length) return null;
  const c = cards[Math.min(i, cards.length - 1)];
  const go = (d: number) => setI((x) => Math.max(0, Math.min(cards.length - 1, x + d)));
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden select-none"
         onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
         onTouchEnd={(e) => {
           if (touch.current == null) return;
           const dx = e.changedTouches[0].clientX - touch.current;
           if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
           touch.current = null;
         }}>
      {c.file_id && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={fileUrl(c.file_id)} alt="" className="w-full aspect-video object-cover" />
      )}
      <div className="p-4 space-y-2 min-h-[120px]">
        {c.title && <div className="font-semibold">{c.title}</div>}
        {c.text && <RichText text={c.text} />}
      </div>
      <div className="flex items-center justify-between px-3 pb-3">
        <button onClick={() => go(-1)} disabled={i === 0} className="p-2 disabled:opacity-20"><ChevronLeft size={20} /></button>
        <div className="flex gap-1.5">
          {cards.map((x, k) => (
            <span key={x.id} className={`h-1.5 rounded-full transition-all ${k === i ? "w-5 bg-indigo-500" : "w-1.5 bg-[var(--border)]"}`} />
          ))}
        </div>
        <button onClick={() => go(1)} disabled={i === cards.length - 1} className="p-2 disabled:opacity-20"><ChevronRight size={20} /></button>
      </div>
    </div>
  );
}

function QuizView({ b, url, onAnswered }: { b: Block; url: string; onAnswered: () => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [st, setSt] = useState<QuizState | null>(b.state ?? null);
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const done = !!st?.done;
  const correct = st?.correct ?? [];
  async function check() {
    setBusy(true);
    setErr(null);
    try {
      // предпросмотр в редакторе (url пустой) — проверяем на месте, без сервера
      const right = [...sel].sort().join() === [...(b.correct ?? [])].sort().join();
      const r = url
        ? await api<QuizState>(url, { method: "POST", body: { answer: sel } })
        : { tries: 1, right, done: true, attempts_left: null, correct: b.correct, explain: b.explain };
      setSt(r);
      setWrong(!r.right);
      if (r.done) onAnswered();
      else setSel([]);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="rounded-2xl border border-indigo-500/30 bg-indigo-500/5 p-4 space-y-3">
      <div className="flex gap-2 font-medium"><HelpCircle size={18} className="text-indigo-400 shrink-0 mt-0.5" /> {b.question}</div>
      {(b.options ?? []).map((o) => {
        const on = sel.includes(o.id);
        const isC = correct.includes(o.id);
        const cls = !done
          ? on ? "border-indigo-500 bg-indigo-500/10" : "border-[var(--border)]"
          : isC ? "border-emerald-500 bg-emerald-500/10" : on ? "border-red-500 bg-red-500/10" : "border-[var(--border)] opacity-60";
        return (
          <button key={o.id} disabled={done || busy}
                  onClick={() => { setWrong(false); setSel((s) => (b.multi ? (on ? s.filter((x) => x !== o.id) : [...s, o.id]) : [o.id])); }}
                  className={`w-full text-left rounded-lg border px-3 py-2.5 text-sm ${cls}`}>
            {o.text}
          </button>
        );
      })}
      {!done && wrong && st?.attempts_left != null && (
        <div className="text-sm text-red-400">{`Неверно. Осталось попыток: ${st.attempts_left}`}</div>
      )}
      {!done && wrong && st?.attempts_left == null && <div className="text-sm text-red-400">Неверно, попробуйте ещё раз</div>}
      {err && <div className="text-sm text-red-400">{err}</div>}
      {!done ? (
        <button disabled={!sel.length || busy} onClick={check}
                className="w-full rounded-lg bg-indigo-500 text-white py-2.5 text-sm font-medium disabled:opacity-40">
          {busy ? "…" : "Проверить"}
        </button>
      ) : (
        <div className={`text-sm ${st?.right ? "text-emerald-500" : "text-red-400"}`}>
          {st?.right ? "Верно!" : "Неверно. Правильный ответ отмечен зелёным."} {st?.explain && <span className="text-[var(--text)]">{st.explain}</span>}
        </div>
      )}
    </div>
  );
}
