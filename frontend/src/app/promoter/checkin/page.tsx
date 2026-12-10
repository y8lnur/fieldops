"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Loader2,
  LogIn,
  LogOut,
  MapPin,
  Store,
  WifiOff,
  XCircle,
} from "lucide-react";
import { api, apiForm, ApiError } from "@/lib/api";
import { withNetRetry } from "@/lib/netRetry";
import { Attempt, flushAttempts } from "@/lib/checkinLog";
import { CameraCapture } from "@/components/CameraCapture";
import { PhoneCheck } from "@/components/PhoneCheck";
import { geoHelp } from "@/lib/deviceHelp";

type ShopCtx = {
  id: number;
  name: string;
  channel: string | null;
  region: string | null;
  city: string | null;
  has_coords: boolean;
};

type SessionOut = {
  id: number;
  checkin_at: string | null;
  checkout_at: string | null;
  duration_hours: number | null;
  distance_m: number | null;
  fraud_flags: string | null;
  has_checkin_photo: boolean;
  has_checkout_photo: boolean;
};

type ContextOut = {
  promoter_id: number;
  full_name: string;
  shop: ShopCtx | null;
  has_assignment: boolean;
  open_session: SessionOut | null;
  today: SessionOut[];
  photo_required: boolean;
  geofence_radius_m: number;
};

type Action = "checkin" | "checkout";

const FLAG_LABEL: Record<string, string> = {
  far: "далеко от магазина",
  checkout_far: "далеко при закрытии",
  lowacc: "слабый GPS-сигнал",
  longdur: "слишком длинная смена",
  shortdur: "слишком короткая смена",
  nocheckout: "смена не закрыта (без чекаута)",
  offhours: "вне рабочего времени",
  shop_nogeo: "у магазина нет координат",
  noface: "на фото не видно лица",
};
// Внутренние пометки антифрода — промоутеру не показываем (только админу).
const PROMOTER_HIDDEN_FLAGS = new Set(["staticgps", "screenphoto", "nonce_fail", "nonce_none", "wrongface", "slowcode", "slowcode_out", "samephoto", "samephoto_out", "geo_old", "geo_old_out"]);

const fmtTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : "—";

const fmtDur = (h: number | null) => {
  if (h == null) return "—";
  const total = Math.round(h * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return hh > 0 ? `${hh} ч ${mm} мин` : `${mm} мин`;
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

// Отправка одной отметки (живой или из офлайн-очереди). Бросает ApiError при
// ответе сервера 4xx/5xx, либо сетевую ошибку (TypeError) при отсутствии связи.
async function sendItem(item: {
  action: "checkin" | "checkout";
  lat: number;
  lon: number;
  accuracy: number | null;
  geoAgeS: number;
  capturedAtMs: number;
  photo: Blob;
  challengeToken?: string | null;
}): Promise<void> {
  const form = new FormData();
  form.append("lat", String(item.lat));
  form.append("lon", String(item.lon));
  if (item.accuracy != null) form.append("accuracy", String(Math.round(item.accuracy)));
  form.append("geo_age_s", String(item.geoAgeS));
  form.append("captured_at_ms", String(item.capturedAtMs));
  if (item.challengeToken) form.append("challenge_token", item.challengeToken);
  form.append("photo", item.photo, "photo.jpg");
  const path =
    item.action === "checkin" ? "/api/promoter/checkin" : "/api/promoter/checkin/checkout";
  await apiForm(path, form);
}

export default function CheckinPage() {
  const [ctx, setCtx] = useState<ContextOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Большое подтверждение после отметки (как «готово ✅» в EKVIO) — чтобы не жали повторно.
  const [success, setSuccess] = useState<{ action: Action; at: Date; hours: number | null } | null>(null);
  // Отказ при отправке — на весь экран: строку ошибки промоутеры не замечали и
  // считали, что отметились (Нурбаева, 22.10).
  const [failed, setFailed] = useState<{ action: Action; reason: string; steps?: string[] } | null>(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const geoSteps = useRef<string[] | null>(null);
  const [online, setOnline] = useState(true);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [challenge, setChallenge] = useState<{ code: string; token: string; rear?: boolean } | null>(null);
  const actionRef = useRef<Action>("checkin");
  // Журнал попыток: каждое нажатие — попытка, видна РМ/админу на «Проверке отметок»
  const attemptRef = useRef<Attempt | null>(null);
  useEffect(() => { void flushAttempts(); }, []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ctx?.open_session) return;
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [ctx?.open_session]);

  const load = useCallback(async () => {
    try {
      const r = await withNetRetry(() => api<ContextOut>("/api/promoter/checkin/context"));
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

  // Индикатор сети: без сети отметиться нельзя (офлайн-режим убран — число-
  // челлендж обязателен, а его выдаёт сервер).
  useEffect(() => {
    setOnline(navigator.onLine);
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  // Кнопка → получить число-челлендж → открыть камеру. Без сети/числа камеру
  // не открываем: отметка всё равно будет отклонена сервером.
  const trigger = async (action: Action) => {
    setError(null);
    setDone(null);
    actionRef.current = action;
    setChallenge(null);
    attemptRef.current?.cancel("начата новая попытка");
    const att = new Attempt(action);
    attemptRef.current = att;
    if (!navigator.onLine) {
      setError("Нет сети — дождитесь появления связи и попробуйте снова");
      att.fail("нет сети при нажатии");
      return;
    }
    try {
      att.stage("challenge");
      const ch = await withNetRetry(() => api<{ code: string; token: string; expires_at: number; required?: boolean; rear_camera?: boolean }>(
        "/api/promoter/checkin/challenge",
      ), { maxWaitMs: 20000, onWait: () => { att.retry(); setStep("Нет интернета — ждём связь…"); } });
      setStep(null);
      // required=false — исключение: число в кадре не нужно, камеру показываем без него.
      setChallenge({ code: ch.required === false ? "" : ch.code, token: ch.token, rear: !!ch.rear_camera });
    } catch (e) {
      const msg = e instanceof ApiError
        ? e.message
        : "Не удалось получить код отметки — проверьте связь и попробуйте снова";
      setError(msg);
      setStep(null);
      att.fail(e instanceof ApiError ? msg : `${msg} (${String(e)})`);
      return;
    }
    att.stage("camera");
    setCameraOpen(true);
  };

  // Вызывается после съёмки кадра камерой. photoBlob — JPEG из canvas.
  const submit = async (action: Action, photoBlob: Blob) => {
    setBusy(true);
    setError(null);
    setDone(null);
    const att = attemptRef.current ?? new Attempt(action);
    attemptRef.current = att;
    try {
      setStep("Определяем геолокацию…");
      att.stage("geo");
      const geoT0 = Date.now();
      const pos = await getPosition().catch((err: GeolocationPositionError | Error) => {
        const code = "code" in err ? err.code : 0;
        geoSteps.current = geoHelp(code || 2);
        const msg =
          code === 1
            ? "Телефон запрещает сайту геолокацию — сделайте шаги ниже"
            : code === 2
              ? "Телефон не определил местоположение. Включите «Геолокацию» в шторке телефона и повторите"
              : "Не удалось определить геолокацию. Выйдите на открытое место и повторите";
        throw new Error(msg);
      });

      att.geo(Date.now() - geoT0, pos.coords.accuracy);
      att.stage("upload");
      setStep("Загружаем фото…");
      try {
        const item = {
          action,
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy ?? null,
          geoAgeS: geoAgeS(pos),
          capturedAtMs: Date.now(),
          photo: photoBlob,
          challengeToken: challenge?.token ?? null,
        };
        let waited = false;
        try {
          await withNetRetry(() => sendItem(item), {
            onWait: () => { waited = true; att.retry(); setStep("Нет интернета — ждём связь…"); },
          });
        } catch (e) {
          if (!(e instanceof ApiError) || !waited) throw e;
          const st = await api<ContextOut>("/api/promoter/checkin/context").catch(() => null);
          const ok = st && (action === "checkin" ? !!st.open_session : !st.open_session);
          if (!ok) throw e;
        }
        setDone(action === "checkin" ? "Чекин записан" : "Смена завершена");
        const openBefore = ctx?.open_session?.checkin_at;
        const hours = action === "checkout" && openBefore
          ? (Date.now() - new Date(openBefore).getTime()) / 3.6e6 : null;
        setSuccess({ action, at: new Date(), hours });
        att.ok();
        await load();
      } catch (e) {
        if (e instanceof ApiError) throw e; // ошибка сервера — показать текст
        throw new Error("Сеть прервалась во время отправки — попробуйте снова");
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
      att.fail(msg);
      setError(msg);
      setFailed({ action, reason: msg, steps: geoSteps.current ?? undefined });
      geoSteps.current = null;
    } finally {
      setBusy(false);
      setStep(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-[var(--text-subtle)]">
        <Loader2 size={16} className="animate-spin mr-2" />
        Загружаем…
      </div>
    );
  }

  const open = ctx?.open_session ?? null;

  const hm = (d: Date) => d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  // Сегодня смена уже закрыта (есть отметка с уходом и нет открытой) — второй чекин
  // только осознанно, через подтверждение.
  const closedToday = !ctx?.open_session && (ctx?.today ?? []).some((x) => x.checkout_at);
  const lastClosed = closedToday ? (ctx?.today ?? []).filter((x) => x.checkout_at).slice(-1)[0] : null;

  return (
    <div className="space-y-4">
      {success && (
        <div className="fixed inset-0 z-50 bg-[var(--bg)] flex flex-col items-center justify-center px-6 text-center gap-4">
          <CheckCircle2 size={88} className="text-emerald-500" />
          <div className="text-2xl font-bold text-[var(--text)]">
            {success.action === "checkin" ? "Вы отметились!" : "Смена завершена!"}
          </div>
          <div className="text-base text-[var(--text-muted)]">
            {success.action === "checkin" ? "Начало смены" : "Уход"} в <b className="text-[var(--text)]">{hm(success.at)}</b>
            {success.hours != null && (
              <> · отработано <b className="text-[var(--text)]">{fmtDur(success.hours)}</b></>
            )}
          </div>
          {ctx?.shop && <div className="text-sm text-[var(--text-subtle)]">{ctx.shop.name}</div>}
          <div className="text-sm text-emerald-500">Отметка сохранена. Повторно отмечаться не нужно.</div>
          <button onClick={() => setSuccess(null)}
                  className="mt-4 w-full max-w-xs rounded-xl bg-emerald-600 text-white py-4 text-base font-semibold">
            Готово
          </button>
        </div>
      )}
      {failed && (
        <div className="fixed inset-0 z-50 bg-[var(--bg)] flex flex-col items-center justify-center px-6 text-center gap-4">
          <XCircle size={88} className="text-red-500" />
          <div className="text-2xl font-bold text-red-500">
            {failed.action === "checkin" ? "Отметка НЕ принята" : "Уход НЕ отмечен"}
          </div>
          <div className="text-base text-[var(--text)] max-w-sm">{failed.reason}</div>
          {failed.steps && (
            <ol className="max-w-sm list-decimal pl-5 space-y-1 text-left text-sm text-[var(--text)]">
              {failed.steps.map((x) => <li key={x}>{x}</li>)}
            </ol>
          )}
          <div className="text-sm text-[var(--text-muted)]">
            {failed.action === "checkin" ? "Вы ещё не отметились — сделайте это заново." : "Смена ещё открыта — завершите её заново."}
          </div>
          <button onClick={() => setFailed(null)}
                  className="mt-4 w-full max-w-xs rounded-xl bg-red-600 text-white py-4 text-base font-semibold">
            Понятно, попробую снова
          </button>
        </div>
      )}
      {checkOpen && <PhoneCheck onClose={() => setCheckOpen(false)} />}
      {/* Камера в приложении — выбрать файл нельзя, только живой кадр */}
      {cameraOpen && (
        <CameraCapture
          code={challenge?.code ?? null}
          rear={!!challenge?.rear}
          onCapture={(blob) => {
            setCameraOpen(false);
            void submit(actionRef.current, blob);
          }}
          onCancel={(reason) => {
            setCameraOpen(false);
            setChallenge(null);
            attemptRef.current?.cancel(reason ?? "закрыл камеру");
            if (reason) setError(reason);
          }}
        />
      )}

      {!online && (
        <div className="flex items-center justify-center gap-1.5 rounded-xl bg-amber-500/15 text-amber-500 px-3 py-2 text-sm">
          <WifiOff size={14} /> Нет сети — отметиться получится, когда появится связь
        </div>
      )}

      {/* Shop card */}
      {ctx?.shop ? (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-indigo-500/15 text-indigo-400 flex items-center justify-center shrink-0">
              <Store size={17} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">Ваш магазин</div>
              <div className="text-sm font-semibold text-[var(--text)] truncate">{ctx.shop.name}</div>
              <div className="flex items-center gap-1 text-xs text-[var(--text-muted)] mt-0.5">
                <MapPin size={11} />
                {[ctx.shop.region, ctx.shop.city].filter(Boolean).join(" · ") || "—"}
              </div>
              {!ctx.shop.has_coords && (
                <div className="mt-1.5 text-[10px] text-amber-300/80">
                  Координаты магазина не заданы — проверка дистанции отключена
                </div>
              )}
            </div>
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-4 flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div className="flex-1 text-sm text-amber-200">
            У вас нет назначения на магазин — обратитесь к RM. Чекин будет доступен после назначения.
          </div>
        </section>
      )}

      {/* Current status + action */}
      {ctx?.shop && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          {open ? (
            <div className="mb-4 rounded-xl bg-emerald-500/10 p-4 text-center">
              <div className="flex items-center justify-center gap-2 text-sm text-emerald-500">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                На смене с {fmtTime(open.checkin_at)}
              </div>
              <div className="mt-1 text-3xl font-bold tabular-nums text-[var(--text)]">
                {open.checkin_at ? fmtDur(Math.max(0, (now - new Date(open.checkin_at).getTime()) / 3.6e6)) : "—"}
              </div>
              <div className="text-xs text-[var(--text-subtle)]">отработано сегодня</div>
            </div>
          ) : closedToday && lastClosed ? (
            <div className="mb-1 rounded-xl bg-emerald-500/10 p-4 text-center">
              <CheckCircle2 size={36} className="mx-auto text-emerald-500" />
              <div className="mt-2 font-semibold text-[var(--text)]">Смена сегодня завершена</div>
              <div className="text-sm text-[var(--text-muted)] tabular-nums">
                {fmtTime(lastClosed.checkin_at)} → {fmtTime(lastClosed.checkout_at)} · {fmtDur(lastClosed.duration_hours)}
              </div>
              <div className="mt-1 text-xs text-[var(--text-subtle)]">Всё сохранено, повторно отмечаться не нужно.</div>
            </div>
          ) : (
            <div className="mb-4 text-center">
              <div className="text-lg font-semibold text-[var(--text)]">Вы ещё не на смене</div>
              <div className="text-sm text-[var(--text-muted)]">Отметьтесь, когда придёте в магазин</div>
            </div>
          )}

          {closedToday ? (
            <button
              disabled={busy || !online}
              onClick={() => {
                if (window.confirm("Вы уже отработали смену сегодня. Начать ещё одну?")) void trigger("checkin");
              }}
              className="mt-3 w-full text-center text-xs text-[var(--text-subtle)] underline disabled:opacity-60"
            >
              {busy ? (step ?? "Обработка…") : "Начать ещё одну смену"}
            </button>
          ) : (
          <button
            disabled={busy || !online}
            onClick={() => void trigger(open ? "checkout" : "checkin")}
            className={`w-full inline-flex items-center justify-center gap-2 rounded-2xl px-4 py-5 text-lg font-semibold shadow-lg transition active:scale-[0.98] disabled:opacity-60 ${
              open
                ? "bg-rose-500 hover:bg-rose-600 text-white"
                : "bg-indigo-500 hover:bg-indigo-600 text-white"
            }`}
          >
            {busy ? (
              <>
                <Loader2 size={18} className="animate-spin" />
                {step ?? "Обработка…"}
              </>
            ) : open ? (
              <>
                <LogOut size={20} /> Завершить смену
              </>
            ) : (
              <>
                <LogIn size={20} /> Отметиться
              </>
            )}
          </button>
          )}

          {!closedToday && (
            <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px] text-[var(--text-subtle)]">
              <div className="flex flex-col items-center gap-1"><Camera size={16} className="text-indigo-400" />1. Фото с цифрой</div>
              <div className="flex flex-col items-center gap-1"><MapPin size={16} className="text-indigo-400" />2. Геолокация</div>
              <div className="flex flex-col items-center gap-1"><CheckCircle2 size={16} className="text-indigo-400" />3. Готово</div>
            </div>
          )}
          {!open && (
            <button onClick={() => setCheckOpen(true)}
                    className="mt-3 w-full rounded-xl border border-[var(--border)] py-2.5 text-sm text-[var(--text-muted)]">
              Проверить телефон (камера и геолокация)
            </button>
          )}

          {done && (
            <div className="mt-3 flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
              <CheckCircle2 size={15} /> {done}
            </div>
          )}
          {error && (
            <div className="mt-3 flex items-start gap-2 rounded-lg bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {error}
            </div>
          )}
        </section>
      )}

      {/* Today's sessions */}
      {ctx && ctx.today.length > 0 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-sm font-semibold text-[var(--text)] mb-3">Сегодня</div>
          <ul className="space-y-2">
            {ctx.today.map((s) => {
              const flags = (s.fraud_flags ?? "")
                .split(",")
                .filter(Boolean)
                .filter((f) => !PROMOTER_HIDDEN_FLAGS.has(f));
              return (
                <li
                  key={s.id}
                  className="flex items-center justify-between gap-3 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm"
                >
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="text-[var(--text)]">{fmtTime(s.checkin_at)}</span>
                    <span className="text-[var(--text-subtle)]">→</span>
                    <span className={s.checkout_at ? "text-[var(--text)]" : "text-emerald-300"}>
                      {s.checkout_at ? fmtTime(s.checkout_at) : "на смене"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {flags.length > 0 && (
                      <span
                        className="rounded bg-amber-500/15 text-amber-300 px-1.5 py-0.5 text-[10px]"
                        title={flags.map((f) => FLAG_LABEL[f] ?? f).join(", ")}
                      >
                        {flags.map((f) => FLAG_LABEL[f] ?? f).join(", ")}
                      </span>
                    )}
                    <span className="text-[var(--text-muted)] tabular-nums">{fmtDur(s.duration_hours)}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
