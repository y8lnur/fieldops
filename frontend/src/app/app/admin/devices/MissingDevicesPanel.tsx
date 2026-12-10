"use client";

// Разметка новых девайсов прямо на странице: бэкенд подбирает Short / Product /
// Color по похожим названиям из справочника, админ подтверждает. Принятое
// сразу попадает в dim_devices и дописывается в device_map.xlsx — без
// скачивания файла и пересева.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  EyeOff,
  Loader2,
  PackageSearch,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";

type Confidence = "high" | "medium" | "none";

type Suggestion = {
  short: string | null;
  product: string | null;
  color: string;
  confidence: Confidence;
  reason: string;
  group_key: string;
  neighbors: { model: string; short: string; product: string | null; sim: number }[];
  series: string | null;
  price_band: string | null;
};

type SuggestedDevice = {
  device_name: string;
  channels: string[];
  total_qty: number;
  rows: number;
  first_week: number | null;
  last_week: number | null;
  suggestion: Suggestion;
};

type ShortOption = {
  short: string;
  product: string | null;
  series: string | null;
  price_band: string | null;
  models: number;
};

type SuggestionsOut = {
  total: number;
  ignored: number;
  items: SuggestedDevice[];
  options: {
    shorts: ShortOption[];
    products: string[];
    colors: string[];
    series: string[];
    price_bands: string[];
  };
};

type Draft = {
  short: string;
  product: string;
  color: string;
  series: string;
  price_band: string;
};

type MapOut = { mapped: number; new_shorts: string[] };
type Ignored = { device_name: string; created_at: string };

type Filter = "all" | Confidence;

const fmt = (n: number) => new Intl.NumberFormat("ru-RU").format(n);
const weekLabel = (wk: number | null) =>
  wk == null ? "—" : `${Math.floor(wk / 100)}-W${String(wk % 100).padStart(2, "0")}`;

const CONF_LABEL: Record<Confidence, string> = {
  high: "уверенно",
  medium: "проверить",
  none: "вручную",
};
const CONF_CLASS: Record<Confidence, string> = {
  high: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  medium: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  none: "bg-[var(--surface-2)] text-[var(--text-subtle)] border-[var(--border-strong)]",
};

const inputCls =
  "w-full rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] px-2 py-1 text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)]";

function draftOf(d: SuggestedDevice): Draft {
  return {
    short: d.suggestion.short ?? "",
    product: d.suggestion.product ?? "",
    color: d.suggestion.color || "-",
    series: d.suggestion.series ?? "",
    price_band: d.suggestion.price_band ?? "",
  };
}

export default function MissingDevicesPanel({
  onChanged,
}: {
  onChanged?: () => void;
}) {
  const [data, setData] = useState<SuggestionsOut | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ignored, setIgnored] = useState<Ignored[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<SuggestionsOut>("/api/admin/devices/suggestions");
      setData(res);
      // Подсказки пересчитываются после каждого сохранения (принятое становится
      // соседом для остальных), поэтому черновики собираем заново
      setDrafts(Object.fromEntries(res.items.map((d) => [d.device_name, draftOf(d)])));
      setSelected(new Set());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shortsByLower = useMemo(() => {
    const m = new Map<string, ShortOption>();
    for (const o of data?.options.shorts ?? []) m.set(o.short.toLowerCase(), o);
    return m;
  }, [data]);

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.items ?? []).filter(
      (d) =>
        (filter === "all" || d.suggestion.confidence === filter) &&
        (!q || d.device_name.toLowerCase().includes(q)),
    );
  }, [data, filter, search]);

  const counts = useMemo(() => {
    const c: Record<Confidence, number> = { high: 0, medium: 0, none: 0 };
    for (const d of data?.items ?? []) c[d.suggestion.confidence] += 1;
    return c;
  }, [data]);

  const setDraft = (name: string, patch: Partial<Draft>) =>
    setDrafts((prev) => {
      const next = { ...prev[name], ...patch };
      // Выбрали известный Short — Product подставляем от него
      if (patch.short !== undefined) {
        const known = shortsByLower.get(patch.short.trim().toLowerCase());
        if (known?.product) next.product = known.product;
      }
      return { ...prev, [name]: next };
    });

  const toggle = (name: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const selectGroup = (groupKey: string) =>
    setSelected(
      new Set(
        (data?.items ?? [])
          .filter((d) => d.suggestion.group_key === groupKey)
          .map((d) => d.device_name),
      ),
    );

  const save = useCallback(
    async (names: string[]) => {
      const bad = names.filter((n) => !drafts[n]?.short.trim() || !drafts[n]?.product.trim());
      if (bad.length) {
        setError(
          `Не заполнены Short или Product: ${bad.slice(0, 3).join("; ")}` +
            (bad.length > 3 ? ` и ещё ${bad.length - 3}` : ""),
        );
        return;
      }
      setSaving(true);
      setError(null);
      setNotice(null);
      try {
        const res = await api<MapOut>("/api/admin/devices/map", {
          method: "POST",
          body: {
            items: names.map((n) => ({
              device_name: n,
              short: drafts[n].short.trim(),
              product: drafts[n].product.trim(),
              color: drafts[n].color.trim() || "-",
              series: drafts[n].series.trim() || null,
              price_band: drafts[n].price_band.trim() || null,
            })),
          },
        });
        setNotice(
          `Добавлено в справочник: ${res.mapped}` +
            (res.new_shorts.length ? `. Новые Short: ${res.new_shorts.join(", ")}` : ""),
        );
        await load();
        onChanged?.();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setSaving(false);
      }
    },
    [drafts, load, onChanged],
  );

  const setIgnore = useCallback(
    async (names: string[], ignore: boolean) => {
      setSaving(true);
      setError(null);
      try {
        await api("/api/admin/devices/ignore", { method: "POST", body: { names, ignore } });
        if (!ignore || ignored) {
          setIgnored(await api<Ignored[]>("/api/admin/devices/ignored"));
        }
        await load();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      } finally {
        setSaving(false);
      }
    },
    [ignored, load],
  );

  const toggleIgnored = useCallback(async () => {
    if (ignored) {
      setIgnored(null);
      return;
    }
    try {
      setIgnored(await api<Ignored[]>("/api/admin/devices/ignored"));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }, [ignored]);

  const highNames = (data?.items ?? [])
    .filter((d) => d.suggestion.confidence === "high")
    .map((d) => d.device_name);
  const selectedNames = [...selected];
  const allShown = items.length > 0 && items.every((d) => selected.has(d.device_name));

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
      <datalist id="dev-shorts">
        {(data?.options.shorts ?? []).map((o) => (
          <option key={o.short} value={o.short}>
            {o.product ?? ""}
          </option>
        ))}
      </datalist>
      <datalist id="dev-colors">
        {(data?.options.colors ?? []).map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <datalist id="dev-series">
        {(data?.options.series ?? []).map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <datalist id="dev-bands">
        {(data?.options.price_bands ?? []).map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>

      <div className="flex items-start justify-between mb-3 gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2">
            <PackageSearch size={16} className="text-amber-400" />
            <div className="text-sm font-semibold text-[var(--text)]">
              Новые девайсы (нет в device_map)
            </div>
            <div className="text-xs text-[var(--text-subtle)]">
              {data ? `${fmt(data.total)} назв.` : ""}
            </div>
            {loading && <Loader2 size={13} className="animate-spin text-[var(--text-subtle)]" />}
          </div>
          <div className="text-xs text-[var(--text-subtle)] mt-1 max-w-2xl">
            Short, Product и цвет подобраны по похожим названиям из справочника.
            «Уверенно» — та же модель и тот же объём памяти уже есть. Проверьте и
            примите: строки сразу попадут в отчёты и в device_map.xlsx.
          </div>
        </div>
        <button
          onClick={() => void save(highNames)}
          disabled={saving || highNames.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-3 py-1.5 disabled:opacity-40"
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
          Принять все уверенные ({highNames.length})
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
            {f === "all"
              ? `Все ${data?.items.length ?? 0}`
              : `${CONF_LABEL[f]} ${counts[f]}`}
          </button>
        ))}
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="поиск по названию"
          className="rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-3 py-1 text-[var(--text)] w-56"
        />
        <button
          onClick={() => void toggleIgnored()}
          className="ml-auto inline-flex items-center gap-1 text-xs text-[var(--text-subtle)] hover:text-[var(--text)]"
        >
          <EyeOff size={12} />
          Скрытые: {data?.ignored ?? 0}
        </button>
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

      {ignored && (
        <div className="mb-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5">
          <div className="text-xs text-[var(--text-muted)] mb-1.5">
            Скрыто как «не девайс» — в списке не показывается:
          </div>
          {ignored.length === 0 ? (
            <div className="text-xs text-[var(--text-subtle)]">пусто</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {ignored.map((i) => (
                <span
                  key={i.device_name}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                >
                  {i.device_name}
                  <button
                    onClick={() => void setIgnore([i.device_name], false)}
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
            onClick={() => void save(selectedNames)}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-white disabled:opacity-50"
          >
            <Check size={12} /> Принять выбранные
          </button>
          <button
            onClick={() => void setIgnore(selectedNames, true)}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] px-2 py-1 text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
          >
            <EyeOff size={12} /> Не девайс
          </button>
          <span className="text-indigo-200/70">Проставить выбранным Short:</span>
          <input
            list="dev-shorts"
            placeholder="Short"
            className={`${inputCls} w-36`}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const v = (e.target as HTMLInputElement).value;
              selectedNames.forEach((n) => setDraft(n, { short: v }));
            }}
          />
          <span className="text-indigo-200/50">Enter — применить</span>
          <button
            onClick={() => setSelected(new Set())}
            className="ml-auto text-indigo-200/70 hover:text-indigo-100"
          >
            снять выбор
          </button>
        </div>
      )}

      {data && data.items.length === 0 ? (
        <div className="py-6 text-center text-sm text-emerald-300">
          Все девайсы в фактах уже есть в device_map ✓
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
                    onChange={() =>
                      setSelected(allShown ? new Set() : new Set(items.map((d) => d.device_name)))
                    }
                  />
                </th>
                <th className="text-left px-2 py-2 font-medium">Название из отчёта</th>
                <th className="text-left px-2 py-2 font-medium w-32">Подбор</th>
                <th className="text-left px-2 py-2 font-medium w-40">Short</th>
                <th className="text-left px-2 py-2 font-medium w-28">Product</th>
                <th className="text-left px-2 py-2 font-medium w-24">Color</th>
                <th className="pr-4 lg:pr-5 py-2 w-16" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]/40">
              {items.map((d) => {
                const dr = drafts[d.device_name] ?? draftOf(d);
                const s = d.suggestion;
                const isNewShort =
                  dr.short.trim() !== "" && !shortsByLower.has(dr.short.trim().toLowerCase());
                const hint = s.neighbors
                  .map((n) => `${n.short} ← ${n.model} (${Math.round(n.sim * 100)}%)`)
                  .join("\n");
                return (
                  <tr key={d.device_name} className="hover:bg-[var(--surface-2)]/60 align-top">
                    <td className="pl-4 lg:pl-5 pr-1 py-2">
                      <input
                        type="checkbox"
                        checked={selected.has(d.device_name)}
                        onChange={() => toggle(d.device_name)}
                      />
                    </td>
                    <td className="px-2 py-2 max-w-[440px]">
                      <div className="text-[var(--text)] break-words">{d.device_name}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 flex-wrap text-[10px] text-[var(--text-subtle)]">
                        {d.channels.map((c) => (
                          <span
                            key={c}
                            className="rounded px-1 py-px font-mono bg-[var(--surface-2)] text-[var(--text-muted)]"
                          >
                            {c}
                          </span>
                        ))}
                        <span>{fmt(Math.round(d.total_qty))} шт</span>
                        <span>· посл. {weekLabel(d.last_week)}</span>
                        <button
                          onClick={() => selectGroup(s.group_key)}
                          className="underline decoration-dotted hover:text-[var(--text)]"
                          title="Выделить все названия этой же модели"
                        >
                          выделить похожие
                        </button>
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <span
                        title={hint || undefined}
                        className={`inline-block rounded border px-1.5 py-0.5 text-[10px] ${CONF_CLASS[s.confidence]}`}
                      >
                        {CONF_LABEL[s.confidence]}
                      </span>
                      <div className="mt-1 text-[10px] leading-tight text-[var(--text-subtle)]">
                        {s.reason}
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <input
                        list="dev-shorts"
                        value={dr.short}
                        onChange={(e) => setDraft(d.device_name, { short: e.target.value })}
                        placeholder="Short"
                        className={inputCls}
                      />
                      {isNewShort && (
                        <div className="mt-1 space-y-1">
                          <div className="text-[10px] text-amber-300">
                            новый Short — укажите серию и прайс
                          </div>
                          <input
                            list="dev-series"
                            value={dr.series}
                            onChange={(e) => setDraft(d.device_name, { series: e.target.value })}
                            placeholder="Series"
                            className={inputCls}
                          />
                          <input
                            list="dev-bands"
                            value={dr.price_band}
                            onChange={(e) =>
                              setDraft(d.device_name, { price_band: e.target.value })
                            }
                            placeholder="Price band"
                            className={inputCls}
                          />
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2">
                      <select
                        value={dr.product}
                        onChange={(e) => setDraft(d.device_name, { product: e.target.value })}
                        className={inputCls}
                      >
                        <option value="">—</option>
                        {(data?.options.products ?? []).map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2">
                      <input
                        list="dev-colors"
                        value={dr.color}
                        onChange={(e) => setDraft(d.device_name, { color: e.target.value })}
                        className={inputCls}
                      />
                    </td>
                    <td className="pr-4 lg:pr-5 py-2">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => void save([d.device_name])}
                          disabled={saving}
                          title="Принять"
                          className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-1 text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                        >
                          <Check size={13} />
                        </button>
                        <button
                          onClick={() => void setIgnore([d.device_name], true)}
                          disabled={saving}
                          title="Не девайс (итоговая строка, чужая техника) — скрыть"
                          className="rounded-md border border-[var(--border-strong)] p-1 text-[var(--text-subtle)] hover:text-[var(--text)] disabled:opacity-40"
                        >
                          <EyeOff size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-3 text-[10px] text-[var(--text-subtle)]">
        Наведите на значок подбора — видно, по каким названиям из справочника он
        сделан. После сохранения подсказки пересчитываются: заведите один новый
        Short — остальные написания той же модели подтянутся сами.
      </div>
    </section>
  );
}
