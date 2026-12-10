"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { ListPlus, Pencil, Plus, Smartphone, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { Modal } from "@/components/Modal";
import { PhoneDuel } from "@/components/PhoneDuel";
import { HintLabel, HintText, type SpecRow } from "@/components/SpecHint";
import { SpecRowsEditor } from "@/components/SpecRowsEditor";
import { addKk } from "@/lib/kk";

type Row = SpecRow;
type Phone = {
  id: number; segment: string; name: string; is_ours: boolean; position: number; active: boolean; featured: boolean;
  specs: Record<string, string>; prices: Record<string, string>;
};
type Data = { rows: Row[]; segments: string[]; weeks: string[]; phones: Phone[]; can_edit: boolean };
/** Выбранные модели по сегментам; нет сегмента — показываются все его модели. */
type Picks = Record<string, number[]>;

const PICK_KEY = "nova-compare-picks-v2"; // v2 — сброс 29.10: по умолчанию модель featured (Z9e Pro)
const SEG_KEY = "nova-compare-segment-v2";
const MODE_KEY = "nova-compare-mode-v2";
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)]";
const weekN = (w: string) => Number(w.slice(1)) || 0;

/** Номер текущей недели ISO — подсказка для новой недели цен. */
function isoWeek(d = new Date()): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return "W" + Math.ceil(((t.getTime() - y0.getTime()) / 86400000 + 1) / 7);
}

/**
 * Шпаргалка «наши смартфоны vs конкуренты»: сегменты (листы таблицы: N Pro, N, Z9, …, PAD),
 * в сегменте строки — характеристики и цены выбранной недели, столбцы — модели
 * (выбираются чипами; сегмент и выбор помнятся в браузере).
 * Ведущим обучение — правка моделей и характеристик.
 */
export function PhoneCompare({ manage = false }: { manage?: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picks, setPicks] = useState<Picks>({});
  const [seg, setSeg] = useState("");
  const [hint, setHint] = useState<string | null>(null); // открытое пояснение строки
  const toggleHint = (k: string) => setHint((h) => (h === k ? null : k));
  // «1 на 1» — две модели с оценкой «лучше/хуже»; «Таблица» — сегмент целиком
  const [mode, setMode] = useState<"duel" | "table">(() => {
    try { return localStorage.getItem(MODE_KEY) === "table" ? "table" : "duel"; } catch { return "duel"; }
  });
  function chooseMode(m: "duel" | "table") {
    setMode(m);
    try { localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ }
  }
  const [week, setWeek] = useState<string>("");
  const [edit, setEdit] = useState<Phone | "new" | null>(null);
  const [rowsEdit, setRowsEdit] = useState(false);

  const load = useCallback(() => {
    api<Data>(`/api/compare${manage ? "?all=true" : ""}`)
      .then((d) => {
        setData(d);
        // казахские подписи и пояснения строк, заданные в редакторе, — в словарь переводчика
        addKk(Object.fromEntries(d.rows.flatMap((r) => [
          ...(r.label_kk ? [[r.label, r.label_kk]] : []), ...(r.hint && r.hint_kk ? [[r.hint.replace(/\s+/g, " ").trim(), r.hint_kk]] : []),
        ])));
        let savedSeg: string | null = null;
        try { // сегмент и выбор моделей помнятся в браузере
          const saved = localStorage.getItem(PICK_KEY);
          if (saved) setPicks(JSON.parse(saved));
          savedSeg = localStorage.getItem(SEG_KEY);
        } catch { /* нет хранилища — первый сегмент, все модели */ }
        const featuredSeg = d.phones.find((p) => p.featured)?.segment;
        setSeg((cur) => [cur, savedSeg, featuredSeg].find((x) => x && d.segments.includes(x)) ?? d.segments[0] ?? "");
      })
      .catch((e) => setErr(e.message));
  }, [manage]);
  useEffect(load, [load]);

  const pick: number[] | null = picks[seg] ?? null; // null — все модели сегмента
  function savePicks(next: Picks) {
    setPicks(next);
    try { localStorage.setItem(PICK_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }
  function toggle(id: number) {
    // из «Все» нажатие выбирает одну модель, дальше — добавляем/убираем по одной
    const cur = pick === null ? [id] : pick.includes(id) ? pick.filter((x) => x !== id) : [...pick, id];
    savePicks({ ...picks, [seg]: cur });
  }
  function pickAll() {
    const next = { ...picks };
    delete next[seg];
    savePicks(next);
  }
  function chooseSeg(s: string) {
    setSeg(s);
    try { localStorage.setItem(SEG_KEY, s); } catch { /* ignore */ }
  }

  const segPhones = useMemo(() => (data?.phones ?? []).filter((p) => p.segment === seg), [data, seg]);
  const shown = useMemo(
    () => segPhones.filter((p) => (pick === null || pick.includes(p.id)) && (p.active || manage)),
    [segPhones, pick, manage],
  );
  // Недели с ценами в этом сегменте; по умолчанию — последняя
  const weeks = useMemo(
    () => [...new Set(segPhones.flatMap((p) => Object.keys(p.prices)))].sort((a, b) => weekN(a) - weekN(b)),
    [segPhones],
  );
  const wk = weeks.includes(week) ? week : weeks[weeks.length - 1] ?? "";
  // Строки, где хоть у одной показанной модели что-то есть
  const rows = useMemo(
    () => (data?.rows ?? []).filter((r) => r.active !== false && shown.some((p) => p.specs[r.key])),
    [data, shown],
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <Smartphone className="text-indigo-400" size={20} />
        <h1 className="text-lg font-semibold text-[var(--text)] flex-1">Сравнение смартфонов</h1>
        {data?.can_edit && manage && (
          <>
            <button onClick={() => setRowsEdit(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text-muted)] hover:text-[var(--text)]">
              <ListPlus size={15} /> Характеристики
            </button>
            <button onClick={() => setEdit("new")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-1.5 text-sm">
              <Plus size={15} /> Модель
            </button>
          </>
        )}
      </div>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {data === null && !err && <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>}
      {data?.phones.length === 0 && <div className="py-10 text-center text-sm text-[var(--text-subtle)]">Моделей пока нет</div>}

      {data && data.phones.length > 0 && (
        <div className="inline-flex rounded-lg bg-[var(--surface-2)] p-0.5 text-sm">
          {([["duel", "1 на 1"], ["table", "Таблица"]] as const).map(([m, label]) => (
            <button key={m} onClick={() => chooseMode(m)}
                    className={`rounded-md px-4 py-1.5 font-medium ${mode === m ? "bg-[var(--surface)] text-[var(--text)] shadow-sm" : "text-[var(--text-muted)]"}`}>
              {label}
            </button>
          ))}
        </div>
      )}
      {data && data.phones.length > 0 && mode === "duel" && (
        <PhoneDuel phones={data.phones.filter((p) => p.active)} rows={data.rows.filter((r) => r.active !== false)} />
      )}

      {data && data.phones.length > 0 && mode === "table" && (
        <>
          {/* Сегменты — листы таблицы */}
          <div className="flex gap-1 overflow-x-auto -mx-1 px-1 pb-1">
            {data.segments.map((s) => (
              <button key={s} onClick={() => chooseSeg(s)}
                      className={`shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition ${s === seg
                        ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"}`}>
                {s}
              </button>
            ))}
          </div>

          {/* Выбор моделей */}
          <div className="flex flex-wrap gap-1.5">
            <button onClick={pickAll}
                    className={`rounded-full px-3 py-1 text-xs border ${pick === null ? "bg-indigo-500 text-white border-indigo-500" : "border-[var(--border)] text-[var(--text-muted)]"}`}>
              Все
            </button>
            {segPhones.map((p) => {
              const on = pick?.includes(p.id) ?? false;
              return (
                <button key={p.id} onClick={() => toggle(p.id)}
                        className={`rounded-full px-3 py-1 text-xs border transition ${on
                          ? p.is_ours ? "bg-indigo-500/15 border-indigo-400/60 text-indigo-400" : "bg-[var(--surface-3)] border-[var(--border)] text-[var(--text)]"
                          : p.is_ours ? "border-indigo-400/40 text-indigo-400" : "border-[var(--border)] text-[var(--text-muted)]"} ${p.active ? "" : "opacity-60"}`}>
                  {p.name}
                </button>
              );
            })}
          </div>

          {weeks.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
              Цены за неделю
              <select value={wk} onChange={(e) => setWeek(e.target.value)}
                      className="rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1 text-sm text-[var(--text)]">
                {[...weeks].reverse().map((w) => <option key={w} value={w}>{w}</option>)}
              </select>
            </label>
          )}

          {shown.length === 0 ? (
            <div className="py-6 text-center text-sm text-[var(--text-subtle)]">Выберите модели выше</div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
              <table className="text-[13px] border-collapse">
                <thead>
                  <tr>
                    <th className="sticky left-0 z-10 bg-[var(--surface)] border-b border-r border-[var(--border)] px-2 py-2 min-w-[84px]" />
                    {shown.map((p) => (
                      <th key={p.id}
                          className={`border-b border-[var(--border)] px-2 py-2 text-left align-top min-w-[124px] sm:min-w-[150px] max-w-[220px] font-semibold ${p.is_ours ? "bg-indigo-500/10 text-indigo-400" : "text-[var(--text)]"}`}>
                        <div className="flex items-start gap-1">
                          <span className="flex-1">{p.name}{!p.active && <span className="ml-1 text-[10px] font-normal text-[var(--text-subtle)]">(скрыта)</span>}</span>
                          {manage && data.can_edit && (
                            <button onClick={() => setEdit(p)} className="p-0.5 text-[var(--text-subtle)] hover:text-[var(--text)]" aria-label="Править">
                              <Pencil size={13} />
                            </button>
                          )}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <Fragment key={r.key}>
                    <tr>
                      <th className="sticky left-0 z-10 bg-[var(--surface)] border-b border-r border-[var(--border)] px-2 py-1.5 text-left align-top font-medium text-[var(--text-muted)]">
                        <HintLabel k={r.key} label={r.label} hint={r.hint} open={hint === r.key} onToggle={() => toggleHint(r.key)} />
                      </th>
                      {shown.map((p) => (
                        <td key={p.id} className={`border-b border-[var(--border)] px-2 py-1.5 align-top whitespace-pre-line text-[var(--text)] ${p.is_ours ? "bg-indigo-500/5" : ""}`}>
                          {p.specs[r.key] || <span className="text-[var(--text-subtle)]">—</span>}
                        </td>
                      ))}
                    </tr>
                    {hint === r.key && <HintRow k={r.key} hint={r.hint} span={shown.length + 1} />}
                    </Fragment>
                  ))}
                  {wk && (
                    <tr>
                      <th className="sticky left-0 z-10 bg-[var(--surface)] border-r border-[var(--border)] px-2 py-1.5 text-left align-top font-medium text-[var(--text-muted)]">
                        <HintLabel k="prices" label={`Цены ${wk}`} open={hint === "prices"} onToggle={() => toggleHint("prices")} />
                      </th>
                      {shown.map((p) => (
                        <td key={p.id} className={`px-2 py-1.5 align-top whitespace-pre-line text-[12px] text-[var(--text)] ${p.is_ours ? "bg-indigo-500/5" : ""}`}>
                          {p.prices[wk]?.replace(/ \/ /g, "\n") || <span className="text-[var(--text-subtle)]">—</span>}
                        </td>
                      ))}
                    </tr>
                  )}
                  {wk && hint === "prices" && <HintRow k="prices" span={shown.length + 1} />}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {rowsEdit && data && (
        <SpecRowsEditor rows={data.rows} onClose={() => setRowsEdit(false)} onSaved={() => { setRowsEdit(false); load(); }} />
      )}
      {edit && data && (
        <PhoneEditor phone={edit === "new" ? null : edit} rows={data.rows.filter((r) => r.active !== false)} weeks={weeks}
                     segment={seg} segments={data.segments}
                     onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />
      )}
    </div>
  );
}

/** Пояснение строки на всю ширину таблицы; «прилипает» слева, чтобы читалось при прокрутке. */
function HintRow({ k, hint, span }: { k: string; hint?: string | null; span: number }) {
  return (
    <tr>
      <td colSpan={span} className="px-0 pt-1.5 pb-0">
        <div className="sticky left-0 w-[min(100%,calc(100vw-3rem))] max-w-xl px-2"><HintText k={k} hint={hint} /></div>
      </td>
    </tr>
  );
}

function PhoneEditor({ phone, rows, weeks, segment, segments, onClose, onSaved }: {
  phone: Phone | null; rows: Row[]; weeks: string[]; segment: string; segments: string[];
  onClose: () => void; onSaved: () => void;
}) {
  const [seg, setSeg] = useState(phone?.segment ?? segment);
  const [name, setName] = useState(phone?.name ?? "");
  const [ours, setOurs] = useState(phone?.is_ours ?? false);
  const [active, setActive] = useState(phone?.active ?? true);
  const [featured, setFeatured] = useState(phone?.featured ?? false);
  const [position, setPosition] = useState(phone?.position ?? 0);
  const [specs, setSpecs] = useState<Record<string, string>>(phone?.specs ?? {});
  const [prices, setPrices] = useState<Record<string, string>>(phone?.prices ?? {});
  const allWeeks = useMemo(() => {
    const s = new Set([...weeks, ...Object.keys(prices), isoWeek()]);
    return [...s].sort((a, b) => weekN(b) - weekN(a));
  }, [weeks, prices]);
  const [week, setWeek] = useState(isoWeek());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    if (!name.trim() || !seg.trim()) { setErr("Укажите сегмент и название модели"); return; }
    setBusy(true);
    setErr(null);
    try {
      const body = { segment: seg.trim(), name: name.trim(), is_ours: ours, active, featured, position, specs, prices };
      if (phone) await api(`/api/compare/phones/${phone.id}`, { method: "PUT", body });
      else await api("/api/compare/phones", { method: "POST", body });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // Удаление — после подтверждения; «скрыть» — галочка «Показывать промоутерам»
  const [sure, setSure] = useState(false);
  async function remove() {
    if (!phone) return;
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/compare/phones/${phone.id}`, { method: "DELETE" });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose}>
      <div className="w-full max-w-lg rounded-xl bg-[var(--surface)] border border-[var(--border)] p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-base font-semibold text-[var(--text)]">{phone ? phone.name : "Новая модель"}</h2>
          <button onClick={onClose} className="p-1 text-[var(--text-subtle)] hover:text-[var(--text)]" aria-label="Закрыть"><X size={18} /></button>
        </div>
        <div className="flex gap-2">
          <input value={seg} onChange={(e) => setSeg(e.target.value)} list="compare-segments" placeholder="Сегмент"
                 title="Сегмент (лист таблицы): N Pro, N, Z9…" className={`${input} !w-28 shrink-0`} />
          <datalist id="compare-segments">{segments.map((s) => <option key={s} value={s} />)}</datalist>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название, напр. NOVA 600" className={input} />
        </div>
        <div className="flex flex-wrap gap-4 text-sm text-[var(--text-muted)]">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={ours} onChange={(e) => setOurs(e.target.checked)} /> Наша модель (NOVA)</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Показывать промоутерам</label>
          <label className="flex items-center gap-1.5" title="С этой моделью открывается «1 на 1» (может быть только одна)">
            <input type="checkbox" checked={featured} onChange={(e) => setFeatured(e.target.checked)} /> По умолчанию на странице
          </label>
          <label className="flex items-center gap-1.5">Порядок
            <input type="number" value={position} onChange={(e) => setPosition(Number(e.target.value) || 0)}
                   className="w-16 rounded bg-[var(--surface-2)] border border-[var(--border)] px-2 py-0.5 text-[var(--text)]" />
          </label>
        </div>
        <div className="space-y-2">
          {rows.map((r) => (
            <label key={r.key} className="block">
              <span className="text-xs text-[var(--text-subtle)]">{r.label}</span>
              <textarea rows={1} value={specs[r.key] ?? ""} onChange={(e) => setSpecs((s) => ({ ...s, [r.key]: e.target.value }))}
                        className={`${input} resize-y`} />
            </label>
          ))}
        </div>
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-[var(--text-subtle)]">
            Цены за неделю
            <select value={week} onChange={(e) => setWeek(e.target.value)}
                    className="rounded bg-[var(--surface-2)] border border-[var(--border)] px-2 py-0.5 text-sm text-[var(--text)]">
              {allWeeks.map((w) => <option key={w} value={w}>{w}{w === isoWeek() ? " (эта)" : ""}{prices[w] ? "" : " — пусто"}</option>)}
            </select>
          </div>
          <textarea rows={3} value={prices[week] ?? ""} onChange={(e) => setPrices((p) => ({ ...p, [week]: e.target.value }))}
                    placeholder={"8+256: Sulpak 169 990 / Mechta 179 990 / TD 179 990"} className={`${input} resize-y`} />
        </div>
        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="flex items-center justify-end gap-2">
          {phone && (sure ? (
            <span className="mr-auto flex items-center gap-2 text-sm">
              <span className="text-[var(--text-muted)]">Удалить насовсем?</span>
              <button onClick={() => void remove()} disabled={busy} className="rounded-lg bg-rose-500 text-white px-3 py-1.5 disabled:opacity-50">Да, удалить</button>
              <button onClick={() => setSure(false)} className="text-[var(--text-muted)]">Нет</button>
            </span>
          ) : (
            <button onClick={() => setSure(true)} className="mr-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-rose-500 hover:bg-rose-500/10">
              <Trash2 size={15} /> Удалить
            </button>
          ))}
          <button onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-[var(--text-muted)]">Отмена</button>
          <button onClick={() => void save()} disabled={busy} className="rounded-lg bg-indigo-500 text-white px-4 py-1.5 text-sm disabled:opacity-50">
            Сохранить
          </button>
        </div>
      </div>
    </Modal>
  );
}
