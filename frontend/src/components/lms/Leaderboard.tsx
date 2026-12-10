"use client";

import { useEffect, useState } from "react";
import { Medal } from "lucide-react";
import { api } from "@/lib/api";
import { splitName } from "@/lib/names";
import { AvatarView } from "@/components/AvatarEdit";

type Row = { place: number; user_id: number; name: string | null; avatar_url: string | null;
             region: string | null; points: number; me: boolean };
type Board = { region: string | null; of: number; rows: Row[]; me: Row | null; is_participant: boolean };

const MEDAL = ["text-amber-400", "text-slate-400", "text-orange-500"];

/** «Имя Ф.» — рейтинг видят все промоутеры, полная фамилия не нужна. */
function shortName(n: string | null): string {
  const s = splitName(n);
  if (!s) return "—";
  return s.last ? `${s.first} ${s.last[0]}.` : s.first;
}

function Seg<T extends string>({ value, onChange, opts }: { value: T; onChange: (v: T) => void; opts: [T, string][] }) {
  return (
    <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 text-sm">
      {opts.map(([k, l]) => (
        <button key={k} onClick={() => onChange(k)}
                className={`flex-1 rounded-lg py-1.5 transition ${value === k
                  ? "bg-[var(--bg-elevated)] text-[var(--text)] font-medium shadow-sm" : "text-[var(--text-muted)]"}`}>{l}</button>
      ))}
    </div>
  );
}

function Line({ r }: { r: Row }) {
  return (
    <div className={`flex items-center gap-3 rounded-xl border p-2.5 ${r.me
      ? "border-indigo-500 bg-indigo-500/10" : "border-[var(--border)] bg-[var(--surface)]"}`}>
      <div className="w-7 text-center font-semibold tabular-nums text-[var(--text-muted)]">
        {r.place <= 3 ? <Medal size={18} className={`mx-auto ${MEDAL[r.place - 1]}`} /> : r.place}
      </div>
      <AvatarView url={r.avatar_url} name={r.name} size={32} />
      <div className="flex-1 min-w-0">
        <div className="text-sm text-[var(--text)] truncate">{r.me ? `${shortName(r.name)} · вы` : shortName(r.name)}</div>
        {r.region && <div className="text-[11px] text-[var(--text-subtle)] truncate">{r.region}</div>}
      </div>
      <div className="text-sm font-semibold tabular-nums text-amber-500">{r.points}</div>
    </div>
  );
}

export function Leaderboard() {
  const [scope, setScope] = useState<"all" | "region">("all");
  const [period, setPeriod] = useState<"month" | "total">("month");
  const [d, setD] = useState<Board | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setD(null);
    api<Board>(`/api/lms/leaderboard?period=${period}&region=${scope === "region"}`)
      .then(setD).catch((e) => setErr(e.message));
  }, [scope, period]);

  const top = d?.rows.slice(0, 20) ?? [];
  const meBelow = d?.me && !top.some((r) => r.me) ? d.me : null;
  return (
    <div className="space-y-2">
      <div className="text-sm font-semibold text-[var(--text)]">Рейтинг</div>
      <Seg value={scope} onChange={setScope} opts={[["all", "Вся страна"], ["region", "Мой регион"]]} />
      <Seg value={period} onChange={setPeriod} opts={[["month", "Этот месяц"], ["total", "Всё время"]]} />
      {err && <div className="text-sm text-red-400">{err}</div>}
      {!d && !err && <div className="py-6 text-center text-sm text-[var(--text-subtle)]">Загрузка…</div>}
      {d && (
        <>
          {scope === "region" && d.region && <div className="text-xs text-[var(--text-subtle)]">{`${d.region} · участников: ${d.of}`}</div>}
          {top.length === 0 && <div className="py-6 text-center text-sm text-[var(--text-subtle)]">Пока никто не заработал баллы</div>}
          {top.map((r) => <Line key={r.user_id} r={r} />)}
          {meBelow && (<><div className="text-center text-[var(--text-subtle)]">⋯</div><Line r={meBelow} /></>)}
          {d.is_participant && !d.me && (
            <div className="text-center text-xs text-[var(--text-subtle)]">Заработайте баллы, чтобы попасть в рейтинг</div>
          )}
        </>
      )}
    </div>
  );
}
