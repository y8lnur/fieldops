"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, Star, X } from "lucide-react";
import { api } from "@/lib/api";
import { canManageContent, useAuth } from "@/lib/auth";
import { downloadXlsx } from "@/lib/exportXlsx";

type Row = {
  user_id: number; name: string; channel: string | null; region: string | null; city: string | null;
  balance: number; earned_total: number; earned_month: number;
};
type Hist = { amount: number; label: string; comment: string | null; at: string };

const input = "rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm";

export default function PointsAdminPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [region, setRegion] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Row | null>(null);
  const load = () => api<Row[]>("/api/lms/admin/points").then(setRows).catch((e) => setErr(e.message));
  useEffect(() => { void load(); }, []);

  const regions = useMemo(() => [...new Set((rows ?? []).map((r) => r.region).filter(Boolean))].sort() as string[], [rows]);
  const list = (rows ?? []).filter((r) => (!region || r.region === region) && (!q || r.name.toLowerCase().includes(q.toLowerCase())));

  return (
    <div className="p-6 space-y-4 max-w-6xl">
      <div className="flex flex-wrap items-center gap-3">
        <Star className="text-amber-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">Баллы промоутеров</h1>
        <button onClick={() => downloadXlsx("Баллы_промоутеров", "Баллы", [
          { header: "Промоутер", value: (x: Row) => x.name }, { header: "Канал", value: (x) => x.channel },
          { header: "Регион", value: (x) => x.region }, { header: "Город", value: (x) => x.city },
          { header: "За месяц", value: (x) => x.earned_month }, { header: "Всего заработано", value: (x) => x.earned_total },
          { header: "Баланс", value: (x) => x.balance },
        ], list)} className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)]">
          <Download size={14} /> Excel
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <select className={input} value={region} onChange={(e) => setRegion(e.target.value)}>
          <option value="">Все регионы</option>
          {regions.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <input className={`${input} w-64`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по имени" />
      </div>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {!rows ? <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div> : (
        <div className="rounded-xl border border-[var(--border)] overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface-2)] text-[var(--text-muted)] text-left">
              <tr><th className="px-3 py-2 w-10">#</th><th className="px-3 py-2">Промоутер</th><th className="px-3 py-2">Регион / город</th>
                <th className="px-3 py-2 text-right">За месяц</th><th className="px-3 py-2 text-right">Всего</th><th className="px-3 py-2 text-right">Баланс</th></tr>
            </thead>
            <tbody>
              {list.map((r, i) => (
                <tr key={r.user_id} onClick={() => setOpen(r)} className="border-t border-[var(--border)] hover:bg-[var(--surface-2)] cursor-pointer">
                  <td className="px-3 py-2 text-[var(--text-subtle)] tabular-nums">{i + 1}</td>
                  <td className="px-3 py-2 text-[var(--text)]">{r.name} <span className="text-[11px] text-[var(--text-subtle)]">{r.channel}</span></td>
                  <td className="px-3 py-2 text-[var(--text-muted)]">{[r.region, r.city].filter(Boolean).join(" / ")}</td>
                  <td className="px-3 py-2 text-right tabular-nums font-medium">{r.earned_month || "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.earned_total || "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.balance}</td>
                </tr>
              ))}
              {list.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-[var(--text-subtle)]">Никого</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {open && <PersonModal row={open} onClose={() => setOpen(null)} onChanged={() => void load()} />}
    </div>
  );
}

function PersonModal({ row, onClose, onChanged }: { row: Row; onClose: () => void; onChanged: () => void }) {
  const { user } = useAuth();
  const editor = canManageContent(user);
  const [hist, setHist] = useState<Hist[] | null>(null);
  const [amount, setAmount] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<Hist[]>(`/api/lms/admin/points/${row.user_id}`).then(setHist);
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function add() {
    setBusy(true); setErr(null);
    try {
      await api("/api/lms/points/manual", { method: "POST", body: { user_id: row.user_id, amount: Number(amount), comment } });
      setAmount(""); setComment("");
      await load();
      onChanged();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start">
          <div className="flex-1">
            <div className="font-semibold text-[var(--text)]">{row.name}</div>
            <div className="text-xs text-[var(--text-subtle)]">{[row.region, row.city].filter(Boolean).join(" · ")}</div>
          </div>
          <button onClick={onClose} className="p-1 text-[var(--text-muted)]"><X size={18} /></button>
        </div>
        {editor && <div className="rounded-lg bg-[var(--surface)] border border-[var(--border)] p-3 space-y-2">
          <div className="text-sm font-medium text-[var(--text)]">Начислить или списать вручную</div>
          <div className="flex gap-2">
            <input type="number" className={`${input} w-28`} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="+10 / -5" />
            <input className={`${input} flex-1`} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="За что (видно промоутеру)" />
          </div>
          {err && <div className="text-sm text-red-400">{err}</div>}
          <button disabled={busy || !Number(amount) || !comment.trim()} onClick={() => void add()}
                  className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-40">Сохранить</button>
        </div>}
        <div className="space-y-1">
          {(hist ?? []).map((h, i) => (
            <div key={i} className="flex gap-3 py-1.5 border-b border-[var(--border)] text-sm">
              <span className="flex-1 text-[var(--text)]">{h.label}{h.comment ? ` · ${h.comment}` : ""}</span>
              <span className="text-xs text-[var(--text-subtle)]">{new Date(h.at).toLocaleDateString("ru-RU")}</span>
              <span className={`tabular-nums font-medium ${h.amount > 0 ? "text-emerald-500" : "text-red-400"}`}>{h.amount > 0 ? "+" : ""}{h.amount}</span>
            </div>
          ))}
          {hist && hist.length === 0 && <div className="text-sm text-[var(--text-subtle)]">Начислений нет</div>}
        </div>
      </div>
    </div>
  );
}
