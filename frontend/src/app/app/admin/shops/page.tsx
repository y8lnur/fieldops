"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, ExternalLink, Loader2, MapPin, Pencil, Plus, RotateCcw, Search, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

type Shop = {
  id: number; name: string; display_name: string | null; channel: string | null;
  region: string | null; city: string | null; type: string | null;
  latitude: number | null; longitude: number | null; geofence_radius_m: number | null;
  promoters: number;
  checkin_visible: boolean; hidden_reason: string | null; archived?: boolean;
};
type Options = { channels: string[]; regions: string[]; cities: string[]; types: string[]; city_region: Record<string, string> };
type Parsed = {
  latitude: number; longitude: number; title: string | null; address: string | null;
  city_ru: string | null; city: string | null; region: string | null; suggested_name: string | null;
};
type Form = {
  name: string; display_name: string; channel: string; region: string; city: string; type: string;
  lat: string; lon: string; radius: string;
};

const EMPTY: Form = { name: "", display_name: "", channel: "", region: "", city: "", type: "Retail", lat: "", lon: "", radius: "" };
const mapUrl = (lat: number, lon: number) => `https://2gis.kz/geo/${lon},${lat}`;

/** Справочник магазинов: найти, поставить точку для отметок, завести новый. Только админ. */
export default function ShopsPage() {
  const { user } = useAuth();
  const [opts, setOpts] = useState<Options | null>(null);
  const [q, setQ] = useState("");
  const [channel, setChannel] = useState("");
  const [noCoords, setNoCoords] = useState(false);
  const [archived, setArchived] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [rows, setRows] = useState<Shop[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<Shop | "new" | null>(null);

  const load = useCallback(() => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim());
    if (channel) p.set("channel", channel);
    if (noCoords) p.set("no_coords", "true");
    if (archived) p.set("archived", "true");
    api<Shop[]>(`/api/admin/checkin-geo/catalog?${p}`).then(setRows).catch((e) => setErr(e.message));
  }, [q, channel, noCoords, archived]);

  async function remove(s: Shop) {
    const label = s.display_name || s.name;
    if (!confirm(`Удалить магазин «${label}»?

Если по нему есть продажи или отметки, история останется, а сам магазин пропадёт из отметок и списка. Вернуть можно в «удалённые».`)) return;
    setErr(null); setMsg(null);
    try {
      const r = await api<{ result: string; refs: Record<string, number> }>(`/api/admin/checkin-geo/catalog/${s.id}`, { method: "DELETE" });
      setRows((rs) => (rs ?? []).filter((x) => x.id !== s.id));
      setMsg(r.result === "deleted"
        ? `«${label}» удалён совсем — истории по нему не было.`
        : `«${label}» убран из отметок и списка. История осталась (${Object.entries(r.refs).map(([k, n]) => `${k}: ${n}`).join(", ")}) — вернуть можно в «удалённые».`);
    } catch (e) { setErr((e as Error).message); }
  }

  async function restore(s: Shop) {
    setErr(null); setMsg(null);
    try {
      await api<Shop>(`/api/admin/checkin-geo/catalog/${s.id}/restore`, { method: "POST" });
      setRows((rs) => (rs ?? []).filter((x) => x.id !== s.id));
      setMsg(`«${s.display_name || s.name}» возвращён.`);
    } catch (e) { setErr((e as Error).message); }
  }

  useEffect(() => { api<Options>("/api/admin/checkin-geo/catalog/options").then(setOpts).catch((e) => setErr(e.message)); }, []);
  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); }, [load]);

  if (user && user.role !== "admin") return <div className="p-6 text-sm text-[var(--text-muted)]">Только для администратора</div>;

  return (
    <div className="max-w-6xl mx-auto w-full px-4 py-6 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text)]">Магазины</h1>
          <p className="text-sm text-[var(--text-muted)]">Точка на карте нужна, чтобы отметка проверяла «в магазине / далеко»</p>
        </div>
        <button onClick={() => setEdit("new")}
                className="ml-auto flex items-center gap-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium px-4 py-2">
          <Plus size={16} /> Новый магазин
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск: «dns алматы», «кызылорда»…"
                 className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-9 pr-3 py-2 text-sm text-[var(--text)]" />
        </div>
        <select value={channel} onChange={(e) => setChannel(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]">
          <option value="">Все каналы</option>
          {opts?.channels.map((c) => <option key={c}>{c}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-sm text-[var(--text-muted)]">
          <input type="checkbox" checked={noCoords} onChange={(e) => setNoCoords(e.target.checked)} /> без точки
        </label>
        <label className="flex items-center gap-1.5 text-sm text-[var(--text-muted)]">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> удалённые
        </label>
      </div>

      {err && <div className="text-sm text-red-400">{err}</div>}
      {msg && <div className="text-sm text-emerald-500">{msg}</div>}
      {!rows ? <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div> : (
        <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface-2)] text-[var(--text-muted)] text-xs">
              <tr>
                <th className="text-left px-3 py-2">Магазин</th>
                <th className="text-left px-3 py-2">Канал</th>
                <th className="text-left px-3 py-2">Город / регион</th>
                <th className="text-left px-3 py-2">Точка</th>
                <th className="text-right px-3 py-2">Промоутеры</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="border-t border-[var(--border)]">
                  <td className="px-3 py-2 text-[var(--text)]">
                    {s.display_name || s.name}
                    {s.display_name && <div className="text-xs text-[var(--text-subtle)]">{s.name}</div>}
                    {s.hidden_reason && (
                      <div className="text-xs text-amber-500">Скрыт в отметках: {s.hidden_reason}</div>
                    )}
                    {s.checkin_visible && <div className="text-xs text-emerald-500">Показывается в отметках (включено вручную)</div>}
                  </td>
                  <td className="px-3 py-2 text-[var(--text-muted)]">{s.channel}</td>
                  <td className="px-3 py-2 text-[var(--text-muted)]">{s.city}{s.region ? ` · ${s.region}` : ""}</td>
                  <td className="px-3 py-2">
                    {s.latitude != null && s.longitude != null ? (
                      <a href={mapUrl(s.latitude, s.longitude)} target="_blank" rel="noreferrer"
                         className="inline-flex items-center gap-1 text-emerald-500 hover:underline">
                        <MapPin size={14} /> есть{s.geofence_radius_m ? ` · ${s.geofence_radius_m} м` : ""}
                      </a>
                    ) : <span className="text-amber-500">нет</span>}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">{s.promoters || ""}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {archived ? (
                      <button onClick={() => restore(s)} className="inline-flex items-center gap-1 p-1.5 rounded hover:bg-[var(--surface-2)] text-emerald-500 text-xs" title="Вернуть">
                        <RotateCcw size={15} /> Вернуть
                      </button>
                    ) : (<>
                      <button onClick={() => setEdit(s)} className="p-1.5 rounded hover:bg-[var(--surface-2)] text-[var(--text-muted)]" title="Изменить">
                        <Pencil size={15} />
                      </button>
                      <button onClick={() => remove(s)} className="p-1.5 rounded hover:bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-red-400" title="Удалить">
                        <Trash2 size={15} />
                      </button>
                    </>)}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={6} className="px-3 py-6 text-center text-[var(--text-subtle)]">Ничего не нашлось</td></tr>
              )}
            </tbody>
          </table>
          {!q && !channel && !noCoords && !archived && rows.length > 0 && (
            <div className="px-3 py-2 text-xs text-[var(--text-subtle)] border-t border-[var(--border)]">Сверху — последние заведённые</div>
          )}
        </div>
      )}

      {edit && opts && (
        <ShopDialog shop={edit === "new" ? null : edit} opts={opts}
                    onClose={() => setEdit(null)}
                    onSaved={(s) => { setEdit(null); setRows((r) => [s, ...(r ?? []).filter((x) => x.id !== s.id)]); }} />
      )}
    </div>
  );
}

function ShopDialog({ shop, opts, onClose, onSaved }: {
  shop: Shop | null; opts: Options; onClose: () => void; onSaved: (s: Shop) => void;
}) {
  const [f, setF] = useState<Form>(() => shop ? {
    name: shop.name, display_name: shop.display_name ?? "", channel: shop.channel ?? "",
    region: shop.region ?? "", city: shop.city ?? "", type: shop.type ?? "",
    lat: shop.latitude?.toString() ?? "", lon: shop.longitude?.toString() ?? "",
    radius: shop.geofence_radius_m?.toString() ?? "",
  } : EMPTY);
  const [link, setLink] = useState("");
  const [visible, setVisible] = useState(shop?.checkin_visible ?? false);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof Form, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function parse() {
    if (!link.trim()) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<Parsed>("/api/admin/checkin-geo/catalog/parse-link", { method: "POST", body: { text: link } });
      setParsed(r);
      setF((p) => ({
        ...p,
        lat: String(r.latitude), lon: String(r.longitude),
        // остальное подставляем только в новый магазин и только в пустые поля
        ...(!shop ? {
          name: p.name || r.suggested_name || "",
          channel: p.channel || (r.title && opts.channels.includes(r.title.toUpperCase()) ? r.title.toUpperCase() : ""),
          city: p.city || r.city || "",
          region: p.region || r.region || "",
        } : {}),
      }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true); setErr(null);
    const lat = f.lat.trim() ? Number(f.lat.replace(",", ".")) : null;
    const lon = f.lon.trim() ? Number(f.lon.replace(",", ".")) : null;
    const radius = f.radius.trim() ? Number(f.radius) : null;
    const body = {
      display_name: f.display_name, region: f.region, city: f.city, type: f.type,
      latitude: lat, longitude: lon, geofence_radius_m: radius,
      ...(shop ? { clear_coords: lat == null && lon == null && shop.latitude != null, checkin_visible: visible }
               : { name: f.name, channel: f.channel }),
    };
    try {
      const s = shop
        ? await api<Shop>(`/api/admin/checkin-geo/catalog/${shop.id}`, { method: "PATCH", body })
        : await api<Shop>("/api/admin/checkin-geo/catalog", { method: "POST", body });
      onSaved(s);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const input = "w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)] disabled:opacity-60";
  const label = "text-xs text-[var(--text-muted)] mb-1 block";
  const lat = Number(f.lat.replace(",", ".")), lon = Number(f.lon.replace(",", "."));
  const hasPoint = f.lat.trim() && f.lon.trim() && !isNaN(lat) && !isNaN(lon);
  const canSave = shop ? true : f.name.trim().length >= 2 && f.channel.trim();

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-4"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center">
          <h2 className="text-lg font-semibold text-[var(--text)]">{shop ? "Магазин" : "Новый магазин"}</h2>
          <button onClick={onClose} className="ml-auto p-1 text-[var(--text-muted)]"><X size={18} /></button>
        </div>

        <div>
          <span className={label}>Ссылка 2ГИС / Google Maps или координаты</span>
          <div className="flex gap-2">
            <input value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => e.key === "Enter" && parse()}
                   placeholder="https://2gis.kz/almaty/geo/…" className={input} />
            <button onClick={parse} disabled={busy || !link.trim()}
                    className="shrink-0 rounded-lg border border-[var(--border)] px-3 text-sm text-[var(--text)] disabled:opacity-50">
              {busy ? <Loader2 size={16} className="animate-spin" /> : "Взять"}
            </button>
          </div>
          {parsed?.address && (
            <div className="mt-1.5 text-xs text-[var(--text-muted)]">
              {parsed.title ? `${parsed.title} · ` : ""}{parsed.city_ru ? `${parsed.city_ru}, ` : ""}{parsed.address}
            </div>
          )}
        </div>

        <div>
          <span className={label}>Название (как в файлах партнёра){shop ? " — не меняется" : ""}</span>
          <input value={f.name} onChange={(e) => set("name", e.target.value)} disabled={!!shop}
                 placeholder="Алматы ТЦ Mega" className={input} />
          {!shop && <div className="mt-1 text-xs text-[var(--text-subtle)]">По нему подтянутся продажи и сток, если партнёр назовёт магазин так же; иначе свяжите на «Названия магазинов».</div>}
        </div>
        <div>
          <span className={label}>Имя на экранах (необязательно)</span>
          <input value={f.display_name} onChange={(e) => set("display_name", e.target.value)} className={input} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <span className={label}>Канал</span>
            <input list="sh-ch" value={f.channel} onChange={(e) => set("channel", e.target.value.toUpperCase())} disabled={!!shop} className={input} />
            <datalist id="sh-ch">{opts.channels.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
          <div>
            <span className={label}>Тип</span>
            <input list="sh-tp" value={f.type} onChange={(e) => set("type", e.target.value)} className={input} />
            <datalist id="sh-tp">{opts.types.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
          <div>
            <span className={label}>Город</span>
            <input list="sh-ct" value={f.city}
                   onChange={(e) => { const v = e.target.value; setF((p) => ({ ...p, city: v, region: p.region || opts.city_region[v] || "" })); }}
                   className={input} />
            <datalist id="sh-ct">{opts.cities.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
          <div>
            <span className={label}>Регион</span>
            <select value={f.region} onChange={(e) => set("region", e.target.value)} className={input}>
              <option value="">—</option>
              {opts.regions.map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <span className={label}>Широта</span>
            <input value={f.lat} onChange={(e) => set("lat", e.target.value)} inputMode="decimal" className={input} />
          </div>
          <div>
            <span className={label}>Долгота</span>
            <input value={f.lon} onChange={(e) => set("lon", e.target.value)} inputMode="decimal" className={input} />
          </div>
          <div>
            <span className={label}>Радиус, м</span>
            <input value={f.radius} onChange={(e) => set("radius", e.target.value)} inputMode="numeric" placeholder="по умолч." className={input} />
          </div>
        </div>
        {hasPoint && (
          <a href={mapUrl(lat, lon)} target="_blank" rel="noreferrer"
             className="inline-flex items-center gap-1 text-sm text-indigo-400 hover:underline">
            <ExternalLink size={14} /> Проверить точку на карте
          </a>
        )}

        {shop && (shop.hidden_reason || shop.checkin_visible) && (
          <label className="flex items-start gap-2 rounded-lg border border-[var(--border)] p-3 text-sm text-[var(--text)]">
            <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} className="mt-0.5" />
            <span>
              Показывать в отметках
              <span className="block text-xs text-[var(--text-muted)]">
                {shop.hidden_reason
                  ? `Сейчас скрыт: ${shop.hidden_reason}. Онлайн-точки, ПВЗ и склады в отметках не показываются — включите, если здесь реально работают люди.`
                  : "Включено вручную: точка видна в отметках, хотя по типу или названию это онлайн, ПВЗ или склад."}
              </span>
            </span>
          </label>
        )}

        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--text)]">Отмена</button>
          <button onClick={save} disabled={busy || !canSave}
                  className="flex items-center gap-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium px-4 py-2 disabled:opacity-50">
            <Check size={16} /> {shop ? "Сохранить" : "Добавить"}
          </button>
        </div>
      </div>
    </div>
  );
}
