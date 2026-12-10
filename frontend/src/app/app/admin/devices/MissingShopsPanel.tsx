"use client";

// Разбор новых магазинов прямо на странице (как «Новые девайсы»): бэкенд
// подбирает регион / город / тип / RM по похожим магазинам справочника или
// находит «тот же магазин под другим названием». Принятое сразу попадает в
// dim_shops и shop_map.xlsx; объединение переименовывает строки фактов и
// пишется в журнал — его можно отменить.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, EyeOff, GitMerge, Loader2, RotateCcw, Sparkles, Store, Undo2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";

type Confidence = "high" | "medium" | "none";
type Action = "new" | "merge" | "ignore";

type Suggestion = {
  action: Action;
  confidence: Confidence;
  reason: string;
  target: string | null;
  candidates: { name: string; score: number; city: string | null }[];
  region: string | null;
  city: string | null;
  type: string | null;
  rm: string | null;
  cm: string | null;
};

type SuggestedShop = {
  shop_name: string;
  channel: string;
  total_qty: number;
  rows: number;
  first_week: number | null;
  last_week: number | null;
  suggestion: Suggestion;
};

type Out = {
  total: number;
  total_all: number;
  recent_weeks: number;
  ignored: number;
  merges: number;
  items: SuggestedShop[];
  options: {
    regions: string[];
    cities: { city: string; region: string | null; shops: number }[];
    types: string[];
    rms: string[];
    cms: string[];
  };
};

type Draft = {
  action: Action;
  region: string;
  city: string;
  type: string;
  rm: string;
  cm: string;
  target: string;
};

type Ignored = { channel: string; name: string; created_at: string };
type Merge = { id: number; channel: string; alias: string; canonical: string; rows: number; created_at: string };
type Filter = "all" | Confidence;

const fmt = (n: number) => new Intl.NumberFormat("ru-RU").format(n);
const weekLabel = (wk: number | null) =>
  wk == null ? "—" : `${Math.floor(wk / 100)}-W${String(wk % 100).padStart(2, "0")}`;
const keyOf = (s: { channel: string; shop_name: string }) => `${s.channel}__${s.shop_name}`;

const CONF_LABEL: Record<Confidence, string> = { high: "уверенно", medium: "проверить", none: "вручную" };
const CONF_CLASS: Record<Confidence, string> = {
  high: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  medium: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  none: "bg-[var(--surface-2)] text-[var(--text-subtle)] border-[var(--border-strong)]",
};
const ACTION_LABEL: Record<Action, string> = {
  new: "Новый магазин",
  merge: "Тот же, что…",
  ignore: "Не магазин",
};
const inputCls =
  "w-full rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-1 text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)]";

function draftOf(s: SuggestedShop): Draft {
  const g = s.suggestion;
  return {
    action: g.action,
    region: g.region ?? "",
    city: g.city ?? "",
    type: g.type ?? "Retail",
    rm: g.rm ?? "",
    cm: g.cm ?? "",
    target: g.target ?? g.candidates[0]?.name ?? "",
  };
}

export default function MissingShopsPanel() {
  const [weeks, setWeeks] = useState(8);
  const [data, setData] = useState<Out | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ignored, setIgnored] = useState<Ignored[] | null>(null);
  const [merges, setMerges] = useState<Merge[] | null>(null);

  const load = useCallback(async (w: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<Out>(`/api/admin/devices/shop-suggestions?recent_weeks=${w}`);
      setData(res);
      setDrafts(Object.fromEntries(res.items.map((s) => [keyOf(s), draftOf(s)])));
      setSelected(new Set());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(weeks);
  }, [load, weeks]);

  const regionOfCity = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of data?.options.cities ?? []) if (c.region) m.set(c.city.toLowerCase(), c.region);
    return m;
  }, [data]);

  const byKey = useMemo(() => new Map((data?.items ?? []).map((s) => [keyOf(s), s])), [data]);

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.items ?? []).filter(
      (s) =>
        (filter === "all" || s.suggestion.confidence === filter) &&
        (!q || s.shop_name.toLowerCase().includes(q) || s.channel.toLowerCase().includes(q)),
    );
  }, [data, filter, search]);

  const counts = useMemo(() => {
    const c: Record<Confidence, number> = { high: 0, medium: 0, none: 0 };
    for (const s of data?.items ?? []) c[s.suggestion.confidence] += 1;
    return c;
  }, [data]);

  const setDraft = (k: string, patch: Partial<Draft>) =>
    setDrafts((prev) => {
      const next = { ...prev[k], ...patch };
      // Выбрали город — регион подставляем от него
      if (patch.city !== undefined) {
        const r = regionOfCity.get(patch.city.trim().toLowerCase());
        if (r) next.region = r;
      }
      // Онлайн/склад — без RM/CM, как в shop_map
      if (patch.type !== undefined && patch.type !== "Retail") {
        next.rm = "Online";
        next.cm = "Online";
      } else if (patch.type === "Retail") {
        if (next.rm === "Online") next.rm = "";
        if (next.cm === "Online") next.cm = "";
      }
      return { ...prev, [k]: next };
    });

  const toggle = (k: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const run = useCallback(
    async (keys: string[]) => {
      const rows = keys.map((k) => ({ k, s: byKey.get(k), d: drafts[k] })).filter((r) => r.s && r.d);
      const hide = rows.filter((r) => r.d.action === "ignore");
      const take = rows.filter((r) => r.d.action !== "ignore");
      const bad = take.filter((r) =>
        r.d.action === "new"
          ? !r.d.region.trim() || !r.d.city.trim() || !r.d.type.trim()
          : !r.d.target.trim(),
      );
      if (bad.length) {
        setError(
          `Не заполнено (регион, город, тип или с чем объединить): ${bad
            .slice(0, 3)
            .map((r) => r.s!.shop_name)
            .join("; ")}` + (bad.length > 3 ? ` и ещё ${bad.length - 3}` : ""),
        );
        return;
      }
      const nMerge = take.filter((r) => r.d.action === "merge").length;
      if (
        nMerge > 0 &&
        !window.confirm(
          `Объединить ${nMerge} назв. с существующими магазинами?\n\nПродажи, сток и IHS под старым названием перейдут на выбранный магазин, а будущие файлы будут сразу записываться под ним. Это можно отменить в «Объединённые».`,
        )
      )
        return;
      setSaving(true);
      setError(null);
      setNotice(null);
      try {
        const parts: string[] = [];
        if (take.length) {
          const res = await api<{ added: number; merged: number; moved_rows: number }>(
            "/api/admin/devices/shops/accept",
            {
              method: "POST",
              body: {
                items: take.map(({ s, d }) => ({
                  channel: s!.channel,
                  name: s!.shop_name,
                  action: d.action,
                  region: d.region.trim() || null,
                  city: d.city.trim() || null,
                  type: d.type.trim() || null,
                  rm: d.rm.trim() || null,
                  cm: d.cm.trim() || null,
                  target: d.action === "merge" ? d.target.trim() : null,
                })),
              },
            },
          );
          if (res.added) parts.push(`добавлено в справочник: ${res.added}`);
          if (res.merged)
            parts.push(`объединено: ${res.merged} (перенесено строк: ${fmt(res.moved_rows)})`);
        }
        if (hide.length) {
          await api("/api/admin/devices/shops/ignore", {
            method: "POST",
            body: { items: hide.map(({ s }) => ({ channel: s!.channel, name: s!.shop_name })), ignore: true },
          });
          parts.push(`скрыто как «не магазин»: ${hide.length}`);
        }
        setNotice(parts.join(" · "));
        if (merges) setMerges(await api<Merge[]>("/api/admin/devices/shops/merges"));
        if (ignored) setIgnored(await api<Ignored[]>("/api/admin/devices/shops/ignored"));
        await load(weeks);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setSaving(false);
      }
    },
    [byKey, drafts, ignored, load, merges, weeks],
  );

  const unignore = useCallback(
    async (it: Ignored) => {
      setSaving(true);
      try {
        await api("/api/admin/devices/shops/ignore", {
          method: "POST",
          body: { items: [{ channel: it.channel, name: it.name }], ignore: false },
        });
        setIgnored(await api<Ignored[]>("/api/admin/devices/shops/ignored"));
        await load(weeks);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setSaving(false);
      }
    },
    [load, weeks],
  );

  const unmerge = useCallback(
    async (m: Merge) => {
      if (!window.confirm(`Отменить объединение «${m.alias}» → «${m.canonical}»? Строки вернутся под старое название.`))
        return;
      setSaving(true);
      setError(null);
      try {
        const res = await api<{ restored_rows: number }>(`/api/admin/devices/shops/unmerge/${m.id}`, {
          method: "POST",
        });
        setNotice(`Объединение отменено, возвращено строк: ${fmt(res.restored_rows)}`);
        setMerges(await api<Merge[]>("/api/admin/devices/shops/merges"));
        await load(weeks);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setSaving(false);
      }
    },
    [load, weeks],
  );

  const toggleList = async (which: "ignored" | "merges") => {
    try {
      if (which === "ignored")
        setIgnored(ignored ? null : await api<Ignored[]>("/api/admin/devices/shops/ignored"));
      else setMerges(merges ? null : await api<Merge[]>("/api/admin/devices/shops/merges"));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };

  const highKeys = (data?.items ?? []).filter((s) => s.suggestion.confidence === "high").map(keyOf);
  const selectedKeys = [...selected];
  const allShown = items.length > 0 && items.every((s) => selected.has(keyOf(s)));

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      <datalist id="shop-cities">
        {(data?.options.cities ?? []).map((c) => (
          <option key={c.city} value={c.city}>
            {c.region ?? ""}
          </option>
        ))}
      </datalist>
      <datalist id="shop-rms">
        {["Online", ...(data?.options.rms ?? [])].map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      <datalist id="shop-cms">
        {["Online", ...(data?.options.cms ?? [])].map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>

      <div className="flex items-start justify-between mb-3 gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2">
            <Store size={16} className="text-amber-400" />
            <div className="text-sm font-semibold text-[var(--text)]">Новые магазины (нет в shop_map)</div>
            <div className="text-xs text-[var(--text-subtle)]">
              {data
                ? `${fmt(data.total)} назв.` +
                  (data.recent_weeks > 0 && data.total_all > data.total
                    ? ` · ещё ${fmt(data.total_all - data.total)} без продаж за ${data.recent_weeks} нед.`
                    : "")
                : ""}
            </div>
            {loading && <Loader2 size={13} className="animate-spin text-[var(--text-subtle)]" />}
          </div>
          <div className="text-xs text-[var(--text-subtle)] mt-1 max-w-2xl">
            Для каждого названия подобрано решение. «Тот же, что…» — старый магазин под другим
            написанием: продажи перейдут на него. «Новый магазин» — город, регион, тип и RM взяты у
            похожих магазинов. Проверьте и примите: всё сразу попадёт в отчёты и в shop_map.xlsx.
          </div>
        </div>
        <button
          onClick={() => void run(highKeys)}
          disabled={saving || highKeys.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-3 py-1.5 disabled:opacity-40"
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
          Принять все уверенные ({highKeys.length})
        </button>
      </div>

      <div className="flex items-center gap-2 mb-3 flex-wrap">
        {(["all", "high", "medium", "none"] as Filter[]).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`rounded-md border px-2 py-1 text-xs ${
              filter === f
                ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200"
                : "border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            {f === "all" ? `Все ${data?.items.length ?? 0}` : `${CONF_LABEL[f]} ${counts[f]}`}
          </button>
        ))}
        <select
          value={weeks}
          onChange={(e) => setWeeks(Number(e.target.value))}
          className="rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-xs px-2 py-1 text-[var(--text)]"
          title="Показывать магазины с продажами или стоком за последние N недель"
        >
          <option value={4}>продажи за 4 нед.</option>
          <option value={8}>продажи за 8 нед.</option>
          <option value={13}>продажи за 13 нед.</option>
          <option value={26}>продажи за 26 нед.</option>
          <option value={0}>все, даже без продаж</option>
        </select>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="поиск по названию / каналу"
          className="rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1 text-[var(--text)] w-56"
        />
        <div className="ml-auto flex items-center gap-3">
          <button
            onClick={() => void toggleList("merges")}
            className="inline-flex items-center gap-1 text-xs text-[var(--text-subtle)] hover:text-[var(--text)]"
          >
            <GitMerge size={12} />
            Объединённые: {data?.merges ?? 0}
          </button>
          <button
            onClick={() => void toggleList("ignored")}
            className="inline-flex items-center gap-1 text-xs text-[var(--text-subtle)] hover:text-[var(--text)]"
          >
            <EyeOff size={12} />
            Скрытые: {data?.ignored ?? 0}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-3 text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-2.5">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-3 text-sm text-emerald-300 bg-emerald-950/30 border border-emerald-900/50 rounded-lg p-2.5">
          {notice}
        </div>
      )}

      {merges && (
        <div className="mb-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5">
          <div className="text-xs text-[var(--text-muted)] mb-1.5">
            Объединённые названия — продажи под ними идут в правильный магазин:
          </div>
          {merges.length === 0 ? (
            <div className="text-xs text-[var(--text-subtle)]">пока нет</div>
          ) : (
            <div className="space-y-1">
              {merges.map((m) => (
                <div key={m.id} className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                  <span className="rounded px-1 py-px font-mono bg-[var(--surface)]">{m.channel}</span>
                  <span className="text-[var(--text)]">{m.alias}</span>
                  <span>→</span>
                  <span className="text-[var(--text)]">{m.canonical}</span>
                  <span className="text-[var(--text-subtle)]">
                    · {fmt(m.rows)} строк · {new Date(m.created_at).toLocaleDateString("ru-RU")}
                  </span>
                  <button
                    onClick={() => void unmerge(m)}
                    disabled={saving}
                    className="inline-flex items-center gap-0.5 text-[var(--text-subtle)] hover:text-[var(--text)] disabled:opacity-40"
                  >
                    <Undo2 size={11} /> отменить
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {ignored && (
        <div className="mb-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5">
          <div className="text-xs text-[var(--text-muted)] mb-1.5">Скрыто как «не магазин»:</div>
          {ignored.length === 0 ? (
            <div className="text-xs text-[var(--text-subtle)]">пусто</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {ignored.map((i) => (
                <span
                  key={`${i.channel}__${i.name}`}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                >
                  <span className="font-mono text-[var(--text-subtle)]">{i.channel}</span>
                  {i.name}
                  <button
                    onClick={() => void unignore(i)}
                    title="Вернуть в список"
                    className="text-[var(--text-subtle)] hover:text-[var(--text)]"
                  >
                    <RotateCcw size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {selected.size > 0 && (
        <div className="mb-3 flex items-center gap-2 flex-wrap rounded-lg border border-indigo-500/40 bg-indigo-500/10 p-2 text-xs text-indigo-100">
          <span>Выбрано: {selected.size}</span>
          <button
            onClick={() => void run(selectedKeys)}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-white disabled:opacity-50"
          >
            <Check size={12} /> Принять выбранные
          </button>
          <span className="text-indigo-200/70">Проставить выбранным:</span>
          <select
            className={`${inputCls} w-36`}
            defaultValue=""
            onChange={(e) => {
              const v = e.target.value as Action | "";
              if (v) selectedKeys.forEach((k) => setDraft(k, { action: v }));
              e.target.value = "";
            }}
          >
            <option value="">решение…</option>
            {(Object.keys(ACTION_LABEL) as Action[]).map((a) => (
              <option key={a} value={a}>
                {ACTION_LABEL[a]}
              </option>
            ))}
          </select>
          <input
            list="shop-cities"
            placeholder="город (Enter)"
            className={`${inputCls} w-32`}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const v = (e.target as HTMLInputElement).value;
              selectedKeys.forEach((k) => setDraft(k, { city: v }));
            }}
          />
          <select
            className={`${inputCls} w-28`}
            defaultValue=""
            onChange={(e) => {
              const v = e.target.value;
              if (v) selectedKeys.forEach((k) => setDraft(k, { type: v }));
              e.target.value = "";
            }}
          >
            <option value="">тип…</option>
            {(data?.options.types ?? []).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <button onClick={() => setSelected(new Set())} className="ml-auto text-indigo-200/70 hover:text-indigo-100">
            снять выбор
          </button>
        </div>
      )}

      {data && data.items.length === 0 ? (
        <div className="py-6 text-center text-sm text-emerald-300">
          {data.total_all > 0
            ? `Активных новых магазинов нет (без продаж за выбранное окно: ${fmt(data.total_all)})`
            : "Все магазины из файлов уже есть в shop_map ✓"}
        </div>
      ) : (
        <div className="-mx-4 lg:-mx-5 max-h-[640px] overflow-auto">
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-subtle)] text-[10px] uppercase tracking-wider">
              <tr>
                <th className="pl-4 lg:pl-5 pr-1 py-2 w-6">
                  <input
                    type="checkbox"
                    checked={allShown}
                    onChange={() => setSelected(allShown ? new Set() : new Set(items.map(keyOf)))}
                  />
                </th>
                <th className="text-left px-2 py-2 font-medium">Название из отчёта</th>
                <th className="text-left px-2 py-2 font-medium w-40">Подбор</th>
                <th className="text-left px-2 py-2 font-medium w-36">Решение</th>
                <th className="text-left px-2 py-2 font-medium">Куда</th>
                <th className="pr-4 lg:pr-5 py-2 w-16" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]/40">
              {items.map((s) => {
                const k = keyOf(s);
                const d = drafts[k] ?? draftOf(s);
                const g = s.suggestion;
                return (
                  <tr key={k} className="hover:bg-[var(--surface-2)]/60 align-top">
                    <td className="pl-4 lg:pl-5 pr-1 py-2">
                      <input type="checkbox" checked={selected.has(k)} onChange={() => toggle(k)} />
                    </td>
                    <td className="px-2 py-2 max-w-[380px]">
                      <div className="text-[var(--text)] break-words">{s.shop_name}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 flex-wrap text-[10px] text-[var(--text-subtle)]">
                        <span className="rounded px-1 py-px font-mono bg-[var(--surface-2)] text-[var(--text-muted)]">
                          {s.channel}
                        </span>
                        <span>{fmt(Math.round(s.total_qty))} шт</span>
                        <span>
                          · {weekLabel(s.first_week)} — {weekLabel(s.last_week)}
                        </span>
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] ${CONF_CLASS[g.confidence]}`}>
                        {CONF_LABEL[g.confidence]}
                      </span>
                      <div className="mt-1 text-[10px] leading-tight text-[var(--text-subtle)]">{g.reason}</div>
                    </td>
                    <td className="px-2 py-2">
                      <select
                        value={d.action}
                        onChange={(e) => setDraft(k, { action: e.target.value as Action })}
                        className={inputCls}
                      >
                        {(Object.keys(ACTION_LABEL) as Action[]).map((a) => (
                          <option key={a} value={a}>
                            {ACTION_LABEL[a]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2 min-w-[320px]">
                      {d.action === "merge" && (
                        <div className="space-y-1">
                          <input
                            list={`cand-${k}`}
                            value={d.target}
                            onChange={(e) => setDraft(k, { target: e.target.value })}
                            placeholder="название магазина из справочника"
                            className={inputCls}
                          />
                          <datalist id={`cand-${k}`}>
                            {g.candidates.map((c) => (
                              <option key={c.name} value={c.name}>
                                {`${c.score}% · ${c.city ?? ""}`}
                              </option>
                            ))}
                          </datalist>
                          {g.candidates.length > 0 && (
                            <div className="text-[10px] text-[var(--text-subtle)] leading-tight">
                              похожие:{" "}
                              {g.candidates.map((c, i) => (
                                <button
                                  key={c.name}
                                  onClick={() => setDraft(k, { target: c.name })}
                                  className="underline decoration-dotted hover:text-[var(--text)]"
                                >
                                  {i > 0 ? "; " : ""}
                                  {c.name} ({Math.round(c.score)}%)
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {d.action === "new" && (
                        <div className="grid grid-cols-2 gap-1">
                          <input
                            list="shop-cities"
                            value={d.city}
                            onChange={(e) => setDraft(k, { city: e.target.value })}
                            placeholder="Город (Related)"
                            className={inputCls}
                          />
                          <select
                            value={d.region}
                            onChange={(e) => setDraft(k, { region: e.target.value })}
                            className={inputCls}
                          >
                            <option value="">регион…</option>
                            {(data?.options.regions ?? []).map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                          <select
                            value={d.type}
                            onChange={(e) => setDraft(k, { type: e.target.value })}
                            className={inputCls}
                          >
                            {(data?.options.types ?? []).map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          <div className="grid grid-cols-2 gap-1">
                            <input
                              list="shop-rms"
                              value={d.rm}
                              onChange={(e) => setDraft(k, { rm: e.target.value })}
                              placeholder="RM"
                              className={inputCls}
                            />
                            <input
                              list="shop-cms"
                              value={d.cm}
                              onChange={(e) => setDraft(k, { cm: e.target.value })}
                              placeholder="CM"
                              className={inputCls}
                            />
                          </div>
                        </div>
                      )}
                      {d.action === "ignore" && (
                        <div className="text-[11px] text-[var(--text-subtle)]">
                          скрыть из списка (служебная строка отчёта)
                        </div>
                      )}
                    </td>
                    <td className="pr-4 lg:pr-5 py-2">
                      <button
                        onClick={() => void run([k])}
                        disabled={saving}
                        title="Принять"
                        className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-1 text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                      >
                        <Check size={13} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-3 text-[10px] text-[var(--text-subtle)]">
        «Приемка», «Витрина», «Брак», «(Экспресс)» у Мечты и Билайна — отдельные складские точки, с
        магазином их не объединяем: они заводятся как новые с типом Online. Объединение можно
        отменить в «Объединённые».
      </div>
    </section>
  );
}
