"use client";

import { fmtMonth } from "@/lib/format";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CHANNEL_COLORS } from "@/lib/channels";

type Cell = {
  date: string;
  status: string;
  hours: number | null;
  is_override: boolean;
  note: string | null;
};

type Row = {
  promoter_id: number;
  full_name: string;
  channel: string;
  promoter_type: "SMKT" | "JMKT";
  city: string | null;
  shop_name: string | null;
  cells: Cell[];
  days_worked: number;
  days_dayoff: number;
  days_sick: number;
  days_vacation: number;
  days_unpaid: number;
  days_maternity: number;
  days_absent: number;
};

type Resp = { year_month: string; days: string[]; rows: Row[] };

const STATUS_LABEL: Record<string, string> = {
  work: "Работа",
  dayoff: "Выходной",
  sick: "Больничный",
  vacation: "Отпуск",
  unpaid_leave: "Отпуск без содерж.",
  maternity: "Декрет",
  absent: "Не отмечено",
  not_employed: "Не работает",
  fired: "Уволен",
};

const STATUS_STYLE: Record<string, { bg: string; fg: string; short: string }> = {
  work: { bg: "bg-emerald-500/20", fg: "text-emerald-200", short: "✓" },
  dayoff: { bg: "bg-neutral-600/30", fg: "text-[var(--text-muted)]", short: "В" },
  sick: { bg: "bg-amber-500/25", fg: "text-amber-200", short: "Б" },
  vacation: { bg: "bg-sky-500/25", fg: "text-sky-200", short: "О" },
  unpaid_leave: { bg: "bg-violet-500/25", fg: "text-violet-200", short: "ДО" },
  maternity: { bg: "bg-pink-500/25", fg: "text-pink-200", short: "Д" },
  absent: { bg: "bg-rose-500/20", fg: "text-rose-300", short: "?" },
  not_employed: { bg: "bg-neutral-800", fg: "text-[var(--text-subtle)]", short: "—" },
  fired: { bg: "bg-neutral-800", fg: "text-[var(--text-subtle)]", short: "✗" },
};

const DOW_RU = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];


function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default function TimesheetsPage() {
  const { user } = useAuth();
  const [ym, setYm] = useState(thisMonth());
  const [data, setData] = useState<Resp | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterCh, setFilterCh] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<"SMKT" | "JMKT" | null>(null);
  const [editing, setEditing] = useState<{ row: Row; cell: Cell } | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filterCh) qs.set("channel", filterCh);
      if (filterType) qs.set("promoter_type", filterType);
      const r = await api<Resp>(
        `/api/timesheets/${ym}${qs.toString() ? "?" + qs.toString() : ""}`
      );
      setData(r);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [ym, filterCh, filterType]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (!user) return null;

  return (
    <div className="space-y-5">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Admin</div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
            Табель
          </h1>
          <p className="text-sm text-[var(--text-subtle)] mt-1">
            Чекины автоматически = «Работа». Кликни на ячейку чтобы поставить Б/О/ДО/Д.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setYm((v) => shiftMonth(v, -1))}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-1.5 text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <ChevronLeft size={14} />
          </button>
          <div className="min-w-[140px] text-center text-sm font-medium text-[var(--text)]">
            {fmtMonth(ym)}
          </div>
          <button
            onClick={() => setYm((v) => shiftMonth(v, 1))}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-1.5 text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <ChevronRight size={14} />
          </button>
          {loading && <Loader2 size={14} className="animate-spin text-[var(--text-subtle)] ml-2" />}
        </div>
      </header>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      {/* Filters + legend */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-20">Channel</span>
          <button onClick={() => setFilterCh(null)} className={pill(filterCh === null)}>Все</button>
          {(["MM", "SU", "TD", "EV", "DNS"] as const).map((c) => (
            <button
              key={c}
              onClick={() => setFilterCh(c === filterCh ? null : c)}
              className={pill(filterCh === c)}
              style={filterCh === c ? { backgroundColor: CHANNEL_COLORS[c], color: "#0f172a" } : undefined}
            >
              {c}
            </button>
          ))}
          <span className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] w-16 ml-3">Type</span>
          <button onClick={() => setFilterType(null)} className={pill(filterType === null)}>Все</button>
          {(["SMKT", "JMKT"] as const).map((t) => (
            <button key={t} onClick={() => setFilterType(t === filterType ? null : t)} className={pill(filterType === t)}>
              {t}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--border)] text-[11px]">
          <span className="text-[var(--text-subtle)] uppercase tracking-wider">Легенда:</span>
          {(["work", "dayoff", "sick", "vacation", "unpaid_leave", "maternity", "absent", "not_employed"] as const).map((s) => {
            const st = STATUS_STYLE[s];
            return (
              <span key={s} className="inline-flex items-center gap-1.5">
                <span className={`w-4 h-4 rounded ${st.bg} ${st.fg} flex items-center justify-center text-[10px] font-bold`}>
                  {st.short}
                </span>
                <span className="text-[var(--text-muted)]">{STATUS_LABEL[s]}</span>
              </span>
            );
          })}
        </div>
      </section>

      {/* Grid */}
      {data && data.rows.length > 0 && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="text-[11px]">
              <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] uppercase tracking-wider sticky top-0 z-10">
                <tr>
                  <th className="text-left px-3 py-2 font-medium sticky left-0 bg-[var(--surface-2)] z-20 min-w-[14rem]">
                    Промоутер
                  </th>
                  <th className="text-left px-2 py-2 font-medium">Ch</th>
                  {data.days.map((d) => {
                    const dt = new Date(d);
                    const dow = dt.getDay() === 0 ? 6 : dt.getDay() - 1;
                    const isWeekend = dow >= 5;
                    return (
                      <th
                        key={d}
                        className={`text-center px-1 py-1 font-medium min-w-[24px] ${isWeekend ? "text-rose-400/60" : ""}`}
                      >
                        <div>{dt.getDate()}</div>
                        <div className="text-[9px] text-[var(--text-subtle)] normal-case font-normal">{DOW_RU[dow]}</div>
                      </th>
                    );
                  })}
                  <th className="text-center px-2 py-2 font-medium bg-[var(--surface-2)] border-l border-[var(--border)]">Р</th>
                  <th className="text-center px-2 py-2 font-medium bg-[var(--surface-2)]">Б</th>
                  <th className="text-center px-2 py-2 font-medium bg-[var(--surface-2)]">О</th>
                  <th className="text-center px-2 py-2 font-medium bg-[var(--surface-2)]">?</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.rows.map((r) => (
                  <tr key={r.promoter_id} className="hover:bg-[var(--surface-2)]">
                    <td className="px-3 py-1.5 sticky left-0 bg-[var(--surface)] z-10">
                      <div className="text-[var(--text)] font-medium truncate max-w-[14rem]">{r.full_name}</div>
                      <div className="text-[10px] text-[var(--text-subtle)] truncate max-w-[14rem]">
                        {r.shop_name ?? r.city ?? "—"}
                      </div>
                    </td>
                    <td className="px-2 py-1.5">
                      <span
                        className="rounded px-1 py-0.5 text-[9px] font-mono text-neutral-900"
                        style={{ backgroundColor: CHANNEL_COLORS[r.channel] ?? "#9aa3ad" }}
                      >
                        {r.channel}
                      </span>
                    </td>
                    {r.cells.map((c) => {
                      const st = STATUS_STYLE[c.status] ?? STATUS_STYLE.absent;
                      return (
                        <td key={c.date} className="px-0.5 py-0.5 text-center">
                          <button
                            onClick={() => setEditing({ row: r, cell: c })}
                            className={`w-6 h-6 rounded ${st.bg} ${st.fg} text-[9px] font-bold flex items-center justify-center hover:ring-2 hover:ring-indigo-500/50 transition ${c.is_override ? "ring-1 ring-indigo-400/60" : ""}`}
                            title={`${c.date}: ${STATUS_LABEL[c.status]}${c.note ? ` · ${c.note}` : ""}${c.is_override ? " (override)" : ""}`}
                          >
                            {st.short}
                          </button>
                        </td>
                      );
                    })}
                    <td className="px-2 py-1.5 text-center bg-[var(--surface-2)] tabular-nums text-[var(--text)] font-semibold border-l border-[var(--border)]">{r.days_worked}</td>
                    <td className="px-2 py-1.5 text-center bg-[var(--surface-2)] tabular-nums text-amber-300">{r.days_sick}</td>
                    <td className="px-2 py-1.5 text-center bg-[var(--surface-2)] tabular-nums text-sky-300">{r.days_vacation}</td>
                    <td className="px-2 py-1.5 text-center bg-[var(--surface-2)] tabular-nums text-rose-300">{r.days_absent}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && data.rows.length === 0 && (
        <div className="text-sm text-[var(--text-subtle)] py-12 text-center">
          Нет промоутеров для отображения
        </div>
      )}

      {editing && (
        <CellEditModal
          row={editing.row}
          cell={editing.cell}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function pill(active: boolean) {
  return `rounded-full px-2.5 py-1 text-xs font-medium border transition ${
    active ? "text-neutral-900 border-transparent bg-indigo-300" : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
  }`;
}

function CellEditModal({
  row, cell, onClose, onSaved,
}: {
  row: Row;
  cell: Cell;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [status, setStatus] = useState<string>(
    cell.is_override ? cell.status : "sick"
  );
  const [note, setNote] = useState(cell.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/timesheets/cell`, {
        method: "PUT",
        body: { promoter_id: row.promoter_id, date: cell.date, status, note: note || null },
      });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  }

  async function clearOverride() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/timesheets/cell?promoter_id=${row.promoter_id}&cell_date=${cell.date}`, {
        method: "DELETE",
      });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <div>
            <div className="text-sm font-semibold text-[var(--text)]">{row.full_name}</div>
            <div className="text-xs text-[var(--text-subtle)]">{cell.date}</div>
          </div>
          <button onClick={onClose} className="p-1 text-[var(--text-muted)] hover:text-[var(--text)]">
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="text-xs text-[var(--text-subtle)]">
            Сейчас:{" "}
            <span className="text-[var(--text)] font-medium">
              {STATUS_LABEL[cell.status]}
              {cell.is_override ? " (override)" : " (derived)"}
            </span>
          </div>

          <div>
            <div className="text-xs font-medium text-[var(--text-muted)] mb-2">Установить статус</div>
            <div className="grid grid-cols-2 gap-1.5">
              {(["work", "dayoff", "sick", "vacation", "unpaid_leave", "maternity", "fired"] as const).map((s) => {
                const st = STATUS_STYLE[s];
                const sel = status === s;
                return (
                  <button
                    key={s}
                    onClick={() => setStatus(s)}
                    className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                      sel
                        ? "border-indigo-500 bg-indigo-500/15 text-indigo-200"
                        : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:border-[#464c58]"
                    }`}
                  >
                    <span className={`w-5 h-5 rounded ${st.bg} ${st.fg} flex items-center justify-center text-[10px] font-bold`}>
                      {st.short}
                    </span>
                    {STATUS_LABEL[s]}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-[var(--text-muted)] mb-1.5">Заметка</div>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg px-3 py-1.5 text-sm text-[var(--text)] focus:border-indigo-500 outline-none"
              placeholder="Причина..."
            />
          </div>

          {error && (
            <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex justify-between pt-3 border-t border-[var(--border)]">
            {cell.is_override ? (
              <button
                onClick={clearOverride}
                disabled={busy}
                className="text-xs rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 px-3 py-2 disabled:opacity-60"
              >
                Снять override
              </button>
            ) : <span />}
            <div className="flex gap-2">
              <button onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--border)]">Отмена</button>
              <button
                onClick={save}
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
              >
                {busy ? <Loader2 size={14} className="animate-spin" /> : null}
                Сохранить
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
