"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, X, XCircle, AlertTriangle } from "lucide-react";
import { cameraHelp, geoHelp } from "@/lib/deviceHelp";

type Res = { state: "wait" | "ok" | "warn" | "fail"; text: string; steps?: string[] };

/** «Проверить телефон»: камера и геолокация заранее, до смены — с понятными шагами,
 *  что исправить. Ничего не отправляет на сервер. */
export function PhoneCheck({ onClose }: { onClose: () => void }) {
  const [cam, setCam] = useState<Res>({ state: "wait", text: "Проверяем камеру…" });
  const [geo, setGeo] = useState<Res>({ state: "wait", text: "Проверяем геолокацию…" });
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let alive = true;
    (async () => {
      try {
        stream = await Promise.race([
          navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false }),
          new Promise<never>((_, rej) => setTimeout(() => rej(new DOMException("timeout", "TimeoutError")), 8000)),
        ]);
        const v = videoRef.current;
        if (v) {
          v.srcObject = stream;
          await v.play().catch(() => {});
          const t0 = Date.now();
          while (!v.videoWidth && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 150));
        }
        if (!alive) return;
        setCam(v?.videoWidth
          ? { state: "ok", text: "Камера работает" }
          : { state: "fail", text: "Камера включилась, но не передаёт изображение", steps: cameraHelp(false) });
      } catch (e) {
        if (!alive) return;
        const denied = (e as DOMException)?.name === "NotAllowedError";
        setCam({ state: "fail", text: denied ? "Доступ к камере запрещён" : "Камера не включается", steps: cameraHelp(denied) });
      } finally {
        setTimeout(() => stream?.getTracks().forEach((t) => t.stop()), 1500);
      }
    })();
    if (!navigator.geolocation) {
      setGeo({ state: "fail", text: "Телефон не поддерживает геолокацию", steps: geoHelp(2) });
    } else {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!alive) return;
          const acc = Math.round(pos.coords.accuracy);
          setGeo(acc <= 150
            ? { state: "ok", text: `Геолокация работает, точность ${acc} м` }
            : { state: "warn", text: `Геолокация работает, но неточно: ±${acc} м — отметка может получить флаг «далеко»`, steps: geoHelp(2) });
        },
        (err) => {
          if (!alive) return;
          setGeo({ state: "fail", text: err.code === 1 ? "Телефон запрещает сайту геолокацию" : "Местоположение не определилось", steps: geoHelp(err.code) });
        },
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
      );
    }
    return () => { alive = false; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  const allOk = cam.state === "ok" && geo.state === "ok";
  const done = cam.state !== "wait" && geo.state !== "wait";

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-md max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-4"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center">
          <div className="flex-1 text-lg font-semibold text-[var(--text)]">Проверка телефона</div>
          <button onClick={onClose} className="p-1 text-[var(--text-muted)]" aria-label="Закрыть"><X size={18} /></button>
        </div>
        <video ref={videoRef} playsInline muted className="w-24 h-24 rounded-xl object-cover bg-black -scale-x-100 mx-auto" />
        <Item title="Камера" r={cam} />
        <Item title="Геолокация" r={geo} />
        {done && (
          <div className={`rounded-xl p-3 text-sm text-center ${allOk ? "bg-emerald-500/10 text-emerald-500" : "bg-amber-500/10 text-amber-500"}`}>
            {allOk ? "Всё готово — отметка пройдёт" : "Исправьте пункты выше, закройте окно и откройте проверку ещё раз"}
          </div>
        )}
        <button onClick={onClose} className="w-full rounded-xl bg-indigo-500 text-white py-3 font-medium">Готово</button>
      </div>
    </div>
  );
}

function Item({ title, r }: { title: string; r: Res }) {
  const icon = r.state === "wait" ? <Loader2 size={20} className="animate-spin text-[var(--text-subtle)]" />
    : r.state === "ok" ? <CheckCircle2 size={20} className="text-emerald-500" />
    : r.state === "warn" ? <AlertTriangle size={20} className="text-amber-500" />
    : <XCircle size={20} className="text-red-500" />;
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
      <div className="flex items-start gap-2">
        {icon}
        <div className="flex-1">
          <div className="text-sm font-medium text-[var(--text)]">{title}</div>
          <div className="text-sm text-[var(--text-muted)]">{r.text}</div>
        </div>
      </div>
      {r.steps && (
        <ol className="list-decimal pl-5 space-y-1 text-xs text-[var(--text)]">
          {r.steps.map((s) => <li key={s}>{s}</li>)}
        </ol>
      )}
    </div>
  );
}
