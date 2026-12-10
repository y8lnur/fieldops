"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Loader2,
  LogOut,
  MapPin,
  Search,
  Store,
} from "lucide-react";
import { api, apiForm, ApiError } from "@/lib/api";
import { withNetRetry } from "@/lib/netRetry";
import { Attempt, flushAttempts } from "@/lib/checkinLog";
import { isCheckinAdmin, useAuth } from "@/lib/auth";
import { CameraCapture } from "@/components/CameraCapture";

type Shop = { id: number; name: string; channel: string | null; city: string | null; has_coords: boolean; is_office: boolean; distance_m?: number | null };
type Session = {
  id: number;
  checkin_at: string | null;
  checkout_at: string | null;
  duration_hours: number | null;
};
type StaffCtx = {
  open_session: Session | null;
  open_shop_name: string | null;
  today: Session[];
  today_shops: (string | null)[];
  visits_today?: number;
  visits_norm?: number | null;
  norm_day?: boolean;
};

const fmtTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : "—";
const fmtDur = (h: number | null) => {
  if (h == null) return "—";
  const t = Math.round(h * 60);
  return t >= 60 ? `${Math.floor(t / 60)} ч ${t % 60} мин` : `${t} мин`;
};

function getPositionOnce(opts: PositionOptions): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, opts));
}

/** Сначала точная (GPS, 15 с); не вышло — свежая примерная по Wi-Fi/вышкам (15 с).
 *  В помещении и на телефонах без SIM GPS часто не успевает. Запомненную позицию
 *  (до 5 мин) берём только в крайнем случае: она бывает с дороги к магазину —
 *  ложное «далеко». Сколько ей секунд, уходит на сервер (geo_age_s). */
async function getPosition(): Promise<GeolocationPosition> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    throw new Error("Геолокация не поддерживается этим устройством");
  }
  const tries: PositionOptions[] = [
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 0 },
  ];
  for (const opts of tries) {
    try {
      return await getPositionOnce(opts);
    } catch (e) {
      if ((e as GeolocationPositionError).code === 1) throw e; // запрет — повтор не поможет
    }
  }
  return await getPositionOnce({ enableHighAccuracy: false, timeout: 5000, maximumAge: 300000 });
}

/** Возраст места в секундах (телефон мог отдать позицию из памяти). */
const geoAgeS = (p: GeolocationPosition) => Math.max(0, Math.round((Date.now() - p.timestamp) / 1000));

const fmtDist = (m: number | null) => (m == null ? "далеко" : m < 1000 ? `${Math.round(m)} м` : `${(m / 1000).toFixed(1)} км`);

export default function StaffCheckinPage() {
  const { user } = useAuth();
  const [ctx, setCtx] = useState<StaffCtx | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [online, setOnline] = useState(true);

  // выбор магазина
  const [query, setQuery] = useState("");
  const [shops, setShops] = useState<Shop[]>([]);
  const [selected, setSelected] = useState<Shop | null>(null);
  const [searching, setSearching] = useState(false);

  // камера (число-челлендж для сотрудников не нужно — только промоутерам)
  const [cameraOpen, setCameraOpen] = useState(false);
  const actionRef = useRef<"checkin" | "checkout">("checkin");
  // Журнал попыток отметки (видно на «Проверке отметок» → «Попытки»)
  const attemptRef = useRef<Attempt | null>(null);
  useEffect(() => { void flushAttempts(); }, []);

  const load = useCallback(async () => {
    try {
      const r = await withNetRetry(() => api<StaffCtx>("/api/promoter/checkin/staff-context"));
      setCtx(r);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  // Где сейчас сотрудник — чтобы ближайшие магазины шли сверху. 19.11.2026: НЕ
  // спрашиваем при открытии — на NOVA 400 Pro запрос места при входе на страницу
  // ронял мобильный интернет на ~7 с («Failed to fetch»). Только по кнопке
  // «Ближайшие» или из проверки «вы рядом с другим магазином».
  const [here, setHere] = useState<{ lat: number; lon: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const findNearby = () => {
    if (!navigator.geolocation) return;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setHere({ lat: p.coords.latitude, lon: p.coords.longitude }); setLocating(false); },
      () => setLocating(false),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 120000 },
    );
  };

  // Фильтры «канал» / «город» (варианты — только доступные сотруднику магазины).
  const [filters, setFilters] = useState<{ channels: string[]; cities: string[] }>({ channels: [], cities: [] });
  const [fChannel, setFChannel] = useState("");
  const [fCity, setFCity] = useState("");
  useEffect(() => {
    api<{ channels: string[]; cities: string[] }>("/api/promoter/checkin/shops/filters")
      .then(setFilters)
      .catch(() => {});
  }, []);

  // поиск магазинов (debounce)
  useEffect(() => {
    if (ctx?.open_session) return; // при открытом визите выбор не нужен
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const p = new URLSearchParams();
        if (query.trim()) p.set("q", query.trim());
        if (fChannel) p.set("channel", fChannel);
        if (fCity) p.set("city", fCity);
        if (here) { p.set("lat", String(here.lat)); p.set("lon", String(here.lon)); }
        const qs = p.toString() ? `?${p}` : "";
        setShops(await withNetRetry(() => api<Shop[]>(`/api/promoter/checkin/shops${qs}`), { maxWaitMs: 20000 }));
      } catch {
        setShops([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [query, ctx?.open_session, here, fChannel, fCity]);

  // Подсказка «вы рядом с другим магазином» (19 окт 2026: BA отметилась в SU «Алия»,
  // стоя в SU Каргалы — выбрала не тот магазин в списке).
  const [suggest, setSuggest] = useState<{ near: Shop; picked: Shop; pickedDist: number | null } | null>(null);

  const trigger = async (action: "checkin" | "checkout", skipCheck = false) => {
    setError(null);
    setDone(null);
    actionRef.current = action;
    attemptRef.current?.cancel("начата новая попытка");
    const att = new Attempt(action, action === "checkin" ? selected?.id : null);
    attemptRef.current = att;
    if (!navigator.onLine) {
      setError("Нет сети — дождитесь появления связи и попробуйте снова");
      att.fail("нет сети при нажатии");
      return;
    }
    if (action === "checkin" && selected && !skipCheck) {
      try {
        setStep("Проверяем, где вы…");
        att.stage("geo");
        const geoT0 = Date.now();
        const pos = await getPosition();
        att.geo(Date.now() - geoT0, pos.coords.accuracy);
        setHere({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        const near = await withNetRetry(() => api<Shop[]>(
          `/api/promoter/checkin/shops?lat=${pos.coords.latitude}&lon=${pos.coords.longitude}`,
        ), { maxWaitMs: 15000, onWait: () => att.retry() });
        const nearest = near.find((x) => x.distance_m != null);
        const pickedDist = near.find((x) => x.id === selected.id)?.distance_m ?? null;
        if (nearest && nearest.id !== selected.id && (nearest.distance_m ?? 1e9) <= 250 &&
            (pickedDist == null || pickedDist > 1000)) {
          setSuggest({ near: nearest, picked: selected, pickedDist });
          att.cancel("подсказка: рядом другой магазин");
          return;
        }
      } catch {
        /* геолокация/сеть не ответили — не мешаем отметке, проверит сервер (флаг «далеко») */
      } finally {
        setStep(null);
      }
    }
    att.stage("camera");
    setCameraOpen(true);
  };

  const submit = async (action: "checkin" | "checkout", photo: Blob) => {
    setBusy(true);
    setError(null);
    setDone(null);
    const att = attemptRef.current ?? new Attempt(action, action === "checkin" ? selected?.id : null);
    attemptRef.current = att;
    try {
      setStep("Определяем геолокацию…");
      att.stage("geo");
      const geoT0 = Date.now();
      const pos = await getPosition().catch((err: GeolocationPositionError | Error) => {
        const code = "code" in err ? err.code : 0;
        throw new Error(
          code === 1
            ? "Доступ к геолокации запрещён — разрешите его в настройках браузера"
            : code === 2
              ? "Телефон не определил местоположение. Включите «Геолокацию» в шторке телефона и повторите"
              : "Не удалось определить геолокацию. Выйдите на открытое место и повторите",
        );
      });
      const form = new FormData();
      form.append("lat", String(pos.coords.latitude));
      form.append("lon", String(pos.coords.longitude));
      if (pos.coords.accuracy != null) form.append("accuracy", String(Math.round(pos.coords.accuracy)));
      form.append("geo_age_s", String(geoAgeS(pos)));
      form.append("captured_at_ms", String(Date.now()));
      if (action === "checkin" && selected) form.append("shop_id", String(selected.id));
      form.append("photo", photo, "photo.jpg");

      att.geo(Date.now() - geoT0, pos.coords.accuracy);
      att.stage("upload");
      setStep("Загружаем фото…");
      const path =
        action === "checkin" ? "/api/promoter/checkin" : "/api/promoter/checkin/checkout";
      let waited = false;
      let already = false;
      try {
        await withNetRetry(() => apiForm(path, form), {
          onWait: () => { waited = true; att.retry(); setStep("Нет интернета — ждём связь…"); },
        });
      } catch (e) {
        // 09.12.2026: визит уже закрыт (прошлое нажатие дошло, а экран не обновился) —
        // сервер отвечает 404 «Нет открытой сессии»; не пугаем ошибкой, обновляем экран
        if (action === "checkout" && e instanceof ApiError && e.status === 404) {
          already = true;
          waited = true;
        }
        if (!(e instanceof ApiError) || !waited) throw e;
        // первая попытка могла дойти до сервера — проверим, записалась ли отметка
        const now = await api<StaffCtx>("/api/promoter/checkin/staff-context").catch(() => null);
        const ok = now && (action === "checkin" ? !!now.open_session : !now.open_session);
        if (!ok) throw e;
      }
      att.ok();
      setDone(action === "checkin" ? "Визит начат" : already ? "Визит уже был завершён" : "Визит завершён");
      setSelected(null);
      setQuery("");
      await load();
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e);
      att.fail(msg);
      setError(msg);
    } finally {
      setBusy(false);
      setStep(null);
    }
  };

  if (!user) return null;
  if (!isCheckinAdmin(user)) {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200 flex items-start gap-3">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
        <div>Раздел недоступен.</div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-[var(--text-subtle)]">
        <Loader2 size={16} className="animate-spin mr-2" /> Загружаем…
      </div>
    );
  }

  const open = ctx?.open_session ?? null;

  const norm = ctx?.visits_norm ?? null;
  const visits = ctx?.visits_today ?? 0;

  return (
    <div className="space-y-4 max-w-2xl">
      {norm != null && (
        <div className={`rounded-xl border p-4 ${!ctx?.norm_day ? "border-[var(--border)] bg-[var(--surface)]"
          : visits >= norm ? "border-emerald-500/30 bg-emerald-500/10" : "border-[var(--border)] bg-[var(--surface)]"}`}>
          <div className="flex items-baseline gap-2">
            <MapPin size={16} className="self-center text-indigo-400" />
            <span className="text-sm text-[var(--text-muted)]">Сегодня:</span>
            <span className="text-xl font-bold tabular-nums text-[var(--text)]">{`${visits} из ${norm}`}</span>
            <span className="text-sm text-[var(--text-muted)]">магазинов</span>
          </div>
          <div className="mt-2 flex gap-1">
            {Array.from({ length: norm }, (_, i) => (
              <div key={i} className={`h-2 flex-1 rounded-full ${i < visits ? "bg-emerald-500" : "bg-[var(--surface-3)]"}`} />
            ))}
          </div>
          <div className="mt-2 text-xs text-[var(--text-subtle)]">
            {!ctx?.norm_day
              ? "Сегодня норма не действует"
              : visits >= norm
                ? "Норма на сегодня выполнена ✓"
                : `Осталось ${norm - visits} до нормы · считаются разные магазины, офисы — нет`}
          </div>
        </div>
      )}
      {suggest && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-[var(--bg-elevated)] w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2 font-semibold text-[var(--text)]">
              <AlertTriangle size={18} className="text-amber-400" /> Похоже, вы в другом магазине
            </div>
            <div className="text-sm text-[var(--text-muted)] leading-relaxed">
              Вы в <b className="text-[var(--text)]">{fmtDist(suggest.near.distance_m ?? null)}</b> от{" "}
              <b className="text-[var(--text)]">{suggest.near.name}</b>, а выбран{" "}
              <b className="text-[var(--text)]">{suggest.picked.name}</b> ({fmtDist(suggest.pickedDist)}).
            </div>
            <button onClick={() => { setSelected(suggest.near); setSuggest(null); setCameraOpen(true); }}
                    className="w-full rounded-xl bg-indigo-500 text-white py-3 text-sm font-medium">
              Отметиться в {suggest.near.name}
            </button>
            <button onClick={() => { setSuggest(null); void trigger("checkin", true); }}
                    className="w-full rounded-xl bg-[var(--surface-2)] text-[var(--text)] py-3 text-sm">
              Нет, я в {suggest.picked.name}
            </button>
          </div>
        </div>
      )}
      {cameraOpen && (
        <CameraCapture
          onCapture={(blob) => {
            setCameraOpen(false);
            void submit(actionRef.current, blob);
          }}
          onCancel={(reason) => {
            setCameraOpen(false);
            attemptRef.current?.cancel(reason ?? "закрыл камеру");
            if (reason) setError(reason);
          }}
        />
      )}

      <header className="flex items-end justify-between gap-2">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">Выездной чекин</div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">Отметка в магазине</h1>
          <p className="text-xs text-[var(--text-subtle)] mt-1">
            Выберите магазин, куда приехали, и отметьтесь селфи (число не нужно).
          </p>
        </div>
        {!online && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-300 px-2 py-1 text-[11px]">
            Нет сети
          </span>
        )}
      </header>

      {error && (
        <div className="rounded-lg border border-rose-900/50 bg-rose-950/30 p-3 text-sm text-rose-300 flex items-start gap-2">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
        </div>
      )}
      {done && (
        <div className="rounded-lg border border-emerald-900/50 bg-emerald-950/30 p-3 text-sm text-emerald-300 flex items-center gap-2">
          <CheckCircle2 size={16} /> {done}
        </div>
      )}

      {open ? (
        /* Открытый визит → чекаут */
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center gap-2 text-emerald-400 text-sm font-medium mb-1">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
            </span>
            Визит открыт
          </div>
          <div className="text-base font-semibold text-[var(--text)]">{ctx?.open_shop_name ?? "—"}</div>
          <div className="text-xs text-[var(--text-muted)] mt-0.5">начат в {fmtTime(open.checkin_at)}</div>
          <button
            onClick={() => void trigger("checkout")}
            disabled={busy || !online}
            className="mt-4 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-rose-500 hover:bg-rose-600 text-white py-3.5 text-sm font-semibold disabled:opacity-60"
          >
            {busy ? <Loader2 size={18} className="animate-spin" /> : <LogOut size={18} />}
            {busy ? step ?? "Обработка…" : "Завершить визит"}
          </button>
        </section>
      ) : (
        /* Нет визита → выбор магазина + чекин */
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <select
              value={fChannel}
              onChange={(e) => { setFChannel(e.target.value); setSelected(null); }}
              className="rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-2 py-2 text-[var(--text)]"
            >
              <option value="">Все каналы</option>
              {filters.channels.map((c) => <option key={c} value={c}>{c === "OFFICE" ? "Офисы" : c}</option>)}
            </select>
            <select
              value={fCity}
              onChange={(e) => { setFCity(e.target.value); setSelected(null); }}
              className="rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm px-2 py-2 text-[var(--text)]"
            >
              <option value="">Все города</option>
              {filters.cities.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-subtle)]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Поиск: название, город или сеть…"
                className="w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-sm pl-9 pr-3 py-2.5 text-[var(--text)] placeholder:text-[var(--text-subtle)]"
              />
            </div>
            <button
              type="button"
              onClick={findNearby}
              disabled={locating}
              className={`shrink-0 inline-flex items-center gap-1 rounded-lg border px-3 text-sm ${
                here ? "border-indigo-500/50 text-indigo-400" : "border-[var(--border-strong)] text-[var(--text-muted)]"
              } bg-[var(--surface-2)] disabled:opacity-60`}
            >
              {locating ? <Loader2 size={14} className="animate-spin" /> : <MapPin size={14} />}
              Ближайшие
            </button>
          </div>

          {selected ? (
            <div className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 p-3 flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-indigo-500/20 text-indigo-400 flex items-center justify-center shrink-0">
                <Store size={17} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-[var(--text)] truncate">{selected.name}</div>
                <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                  {selected.channel && <span className="rounded bg-[var(--surface-3)] px-1">{selected.channel}</span>}
                  {selected.city && <span className="flex items-center gap-0.5"><MapPin size={10} />{selected.city}</span>}
                  {!selected.has_coords && <span className="text-amber-400">нет координат</span>}
                </div>
              </div>
              <button onClick={() => setSelected(null)} className="text-xs text-[var(--text-subtle)] hover:text-[var(--text)]">
                сменить
              </button>
            </div>
          ) : (
            <div className="max-h-64 overflow-auto divide-y divide-[var(--border)]/40 -mx-1">
              {searching ? (
                <div className="py-6 text-center text-xs text-[var(--text-subtle)]">
                  <Loader2 size={14} className="animate-spin inline mr-1" /> Ищем…
                </div>
              ) : shops.length === 0 ? (
                <div className="py-6 text-center text-xs text-[var(--text-subtle)]">Ничего не найдено</div>
              ) : (
                (shops.length >= 100
                  ? [...shops, null]
                  : shops
                ).map((sh) => sh === null ? (
                  <div key="more" className="py-2 text-center text-[11px] text-[var(--text-subtle)]">
                    Показаны первые 100 — уточните поиск
                  </div>
                ) : (
                  <button
                    key={sh.id}
                    onClick={() => setSelected(sh)}
                    className="w-full text-left px-3 py-2.5 hover:bg-[var(--surface-2)] flex items-center gap-2"
                  >
                    {sh.is_office ? (
                      <Building2 size={15} className="text-indigo-400 shrink-0" />
                    ) : (
                      <Store size={15} className="text-[var(--text-subtle)] shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm text-[var(--text)] truncate flex items-center gap-1.5">
                        {sh.name}
                        {sh.is_office && (
                          <span className="rounded bg-indigo-500/15 text-indigo-300 px-1 text-[9px] uppercase tracking-wide">офис</span>
                        )}
                      </div>
                      <div className="text-[10px] text-[var(--text-subtle)]">
                        {[sh.channel, sh.city, sh.distance_m != null ? (sh.distance_m < 1000 ? `${Math.round(sh.distance_m)} м` : `${(sh.distance_m / 1000).toFixed(1)} км`) : null].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          )}

          <button
            onClick={() => void trigger("checkin")}
            disabled={!selected || busy || !online}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white py-3.5 text-sm font-semibold disabled:opacity-50"
          >
            {busy ? <Loader2 size={18} className="animate-spin" /> : <MapPin size={18} />}
            {busy ? step ?? "Обработка…" : "Отметиться в магазине"}
          </button>
        </section>
      )}

      {/* Сегодняшние визиты */}
      {ctx && ctx.today.length > 0 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-sm font-semibold text-[var(--text)] mb-2 flex items-center gap-1.5">
            <Clock size={14} /> Сегодня
          </div>
          <ul className="space-y-1.5">
            {ctx.today.map((s, i) => (
              <li key={s.id} className="flex items-center justify-between text-xs">
                <span className="text-[var(--text)] truncate">{ctx.today_shops[i] ?? "—"}</span>
                <span className="text-[var(--text-muted)] tabular-nums whitespace-nowrap ml-2">
                  {fmtTime(s.checkin_at)}
                  {s.checkout_at ? ` → ${fmtTime(s.checkout_at)} · ${fmtDur(s.duration_hours)}` : " · открыт"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
