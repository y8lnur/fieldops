"use client";

import { cameraHelp } from "@/lib/deviceHelp";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Loader2, RotateCcw, X } from "lucide-react";

/**
 * Встроенная камера (getUserMedia) — снимок только с живого потока, файл выбрать
 * нельзя (антифрод). Фронтальная камера (селфи); кадр в canvas НЕ зеркалим, чтобы
 * число-челлендж на фото читалось OCR. Общий компонент: чекины промоутера и
 * выездные чекины сотрудников. `code` — число-челлендж, показывается поверх видео.
 *
 * Антифрод (14 окт 2026): на съёмку и отправку — `timeLimitSec` (5 мин) с момента
 * открытия камеры; по истечении камера закрывается (onCancel с причиной). Если
 * свернуть приложение / переключиться на другую вкладку — сделанный снимок
 * сбрасывается и камера перезапускается (нельзя подменить кадр «на стороне»).
 */
export function CameraCapture({
  onCapture,
  onCancel,
  code,
  timeLimitSec = 300,
  rear = false,
}: {
  onCapture: (blob: Blob) => void;
  onCancel: (reason?: string) => void;
  code?: string | null;
  timeLimitSec?: number;
  /** Задняя камера (исключение для промоутера с неработающей фронтальной). */
  rear?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const blobRef = useRef<Blob | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const [phase, setPhase] = useState<"loading" | "live" | "shot" | "error" | "stuck">("loading");
  const [errMsg, setErrMsg] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const deadlineRef = useRef<number>(Date.now() + timeLimitSec * 1000);
  const [left, setLeft] = useState(timeLimitSec);
  const [notice, setNotice] = useState<string | null>(null);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const startingRef = useRef(false);
  const start = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setPhase("loading");
    setErrMsg("");
    try {
      // iPhone после возврата из фона отдаёт «живой» поток с чёрной картинкой
      // (значок камеры горит, кадров нет). Поэтому: гасим старый поток, ждём,
      // включаем заново и проверяем, что пошли кадры; не пошли — ещё попытка.
      for (let attempt = 0; attempt < 3; attempt++) {
        stop();
        if (videoRef.current) videoRef.current.srcObject = null;
        if (attempt > 0) await new Promise((r) => setTimeout(r, 700));
        // getUserMedia на iPhone иногда не отвечает вовсе (камеру держит другое
        // приложение / браузер «завис») — ждём не дольше 8 с.
        const stream = await Promise.race([
          navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: rear ? "environment" : "user" },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          }),
          new Promise<never>((_, rej) => setTimeout(() => rej(new DOMException("timeout", "TimeoutError")), 8000)),
        ]);
        streamRef.current = stream;
        stream.getVideoTracks().forEach((t) => {
          t.onended = () => { if (document.visibilityState === "visible") setPhase((ph) => (ph === "live" ? "stuck" : ph)); };
        });
        const v = videoRef.current;
        if (!v) break;
        v.srcObject = stream;
        await v.play().catch(() => {});
        const t0 = Date.now();
        while (!v.videoWidth && Date.now() - t0 < 2500) await new Promise((r) => setTimeout(r, 150));
        if (v.videoWidth) {
          setPhase("live");
          return;
        }
      }
      setPhase("stuck");
    } catch (e) {
      const name = (e as DOMException)?.name;
      if (name === "TimeoutError" || name === "NotReadableError" || name === "AbortError") {
        setPhase("stuck");
        return;
      }
      setErrMsg(
        name === "NotAllowedError"
          ? "Доступ к камере запрещён. Разрешите камеру в настройках браузера."
          : name === "NotFoundError"
            ? "Камера на устройстве не найдена."
            : "Не удалось включить камеру.",
      );
      setPhase("error");
    } finally {
      startingRef.current = false;
    }
  }, []);

  useEffect(() => {
    void start();
    return () => {
      stop();
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, [start, stop]);

  // Таймер 5 минут: истёк — закрываем камеру, снимок не отправляется.
  useEffect(() => {
    const t = setInterval(() => {
      const sec = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
      setLeft(sec);
      if (sec === 0) {
        clearInterval(t);
        stop();
        onCancel("Время на фото вышло (5 минут) — начните отметку заново");
      }
    }, 500);
    return () => clearInterval(t);
  }, [onCancel, stop]);

  // Свернули приложение / ушли на другую вкладку → снимок сбрасывается.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "hidden") {
        blobRef.current = null;
        setPreview(null);
        stop();
        setPhase("loading");
      } else {
        setNotice("Приложение сворачивалось — фото сброшено, сделайте снимок заново");
        setTimeout(() => void start(), 500); // iPhone не сразу отдаёт камеру после возврата
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [start, stop]);

  const setShot = (blob: Blob) => {
    blobRef.current = blob;
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    const url = URL.createObjectURL(blob);
    previewUrlRef.current = url;
    setPreview(url);
  };

  const snap = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) {
      setPhase("stuck");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    const cctx = canvas.getContext("2d");
    if (!cctx) return;
    cctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (b) => {
        if (!b) return;
        setShot(b);
        stop();
        setPhase("shot");
      },
      "image/jpeg",
      0.9,
    );
  };

  const retake = () => {
    setNotice(null);
    blobRef.current = null;
    setPreview(null);
    void start();
  };

  const cancel = () => {
    stop();
    onCancel();
  };

  return (
    <div className="fixed inset-0 z-[60] bg-black flex flex-col"
         style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <div className="flex items-center justify-between px-4 py-3 text-white/90">
        <span className="text-sm font-medium">
          {phase === "shot" ? "Проверьте фото" : "Сделайте фото"}
        </span>
        <span
          className={`text-sm tabular-nums font-semibold ${left <= 30 ? "text-rose-400" : "text-white/80"}`}
          title="Время на фото и отправку"
        >
          {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
        </span>
        <button onClick={cancel} className="p-1.5 rounded-md hover:bg-white/10" aria-label="Закрыть">
          <X size={20} />
        </button>
      </div>

      <div className="flex-1 relative overflow-hidden flex items-center justify-center">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          // Как обычная селфи-камера: на экране зеркально и без обрезки (object-contain —
          // видно ровно то, что попадёт в кадр). На сервер уходит НЕзеркальный кадр
          // (canvas рисует поток как есть) — число на втором телефоне читается.
          className={`absolute inset-0 w-full h-full object-contain ${rear ? "" : "-scale-x-100"} ${
            phase === "live" || phase === "loading" ? "" : "hidden"
          }`}
        />
        {phase === "live" && code && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1 rounded-xl bg-black/70 px-4 py-2 text-center">
            <span className="text-[11px] text-white/80">В кадре: ваше лицо + это число на другом телефоне</span>
            <span className="text-4xl font-bold tracking-widest text-white tabular-nums">{code}</span>
          </div>
        )}
        {notice && phase !== "error" && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 max-w-xs rounded-xl bg-amber-500/90 px-4 py-2 text-center text-xs text-black">
            {notice}
          </div>
        )}
        {phase === "loading" && (
          <div className="relative z-10 text-white/80 text-sm flex items-center gap-2">
            <Loader2 size={18} className="animate-spin" /> Включаем камеру…
          </div>
        )}
        {phase === "stuck" && (
          <div className="relative z-10 max-w-xs text-center text-white/90 px-6">
            <AlertTriangle size={28} className="mx-auto mb-3 text-amber-400" />
            {code && (
              <div className="mb-4">
                <div className="text-[11px] text-white/70">Число для фото (покажите его на другом телефоне):</div>
                <div className="text-4xl font-bold tracking-widest tabular-nums">{code}</div>
              </div>
            )}
            <div className="text-sm">Камера не включается.</div>
            <button onClick={() => { setNotice(null); void start(); }}
                    className="mt-4 w-full rounded-xl bg-white text-black px-5 py-3 text-sm font-semibold">
              Включить камеру заново
            </button>
            {/* Запасной путь: системная камера телефона (работает, когда браузер камеру не получает) */}
            <label className="mt-2 block w-full rounded-xl bg-white/15 text-white px-5 py-3 text-sm font-semibold cursor-pointer">
              Открыть камеру телефона
              <input type="file" accept="image/*" capture={rear ? "environment" : "user"} className="hidden"
                     onChange={(e) => {
                       const f = e.target.files?.[0];
                       e.target.value = "";
                       if (f) { setShot(f); setPhase("shot"); }
                     }} />
            </label>
            <div className="mt-4 text-left text-xs text-white/70 space-y-1">
              <div>Если не помогает:</div>
              {cameraHelp(true).map((x, i) => <div key={x}>{`${i + 1}. ${x}`}</div>)}
            </div>
          </div>
        )}
        {phase === "error" && (
          <div className="relative z-10 max-w-xs text-center text-white/90 px-6">
            <AlertTriangle size={28} className="mx-auto mb-3 text-amber-400" />
            <div className="text-sm">{errMsg}</div>
            <button onClick={() => void start()} className="mt-4 rounded-lg bg-white/15 px-3 py-1.5 text-sm">
              Повторить
            </button>
          </div>
        )}
        {phase === "shot" && preview && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="Снимок" className={`absolute inset-0 w-full h-full object-contain ${rear ? "" : "-scale-x-100"}`} />
        )}
      </div>

      <div className="relative px-6 py-6 flex items-center justify-center gap-8 min-h-[96px]">
        {phase === "live" && (
          <button onClick={() => { setNotice(null); void start(); }}
                  className="absolute left-4 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] text-white/80">
            Чёрный экран?<br />Перезапустить
          </button>
        )}
        {phase === "live" && (
          <button
            onClick={snap}
            aria-label="Снять"
            className="w-16 h-16 rounded-full bg-white ring-4 ring-white/30 active:scale-95 transition"
          />
        )}
        {phase === "shot" && (
          <>
            <button
              onClick={retake}
              className="inline-flex items-center gap-2 rounded-xl bg-white/15 text-white px-4 py-3 text-sm"
            >
              <RotateCcw size={18} /> Переснять
            </button>
            <button
              onClick={() => blobRef.current && onCapture(blobRef.current)}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white px-5 py-3 text-sm font-semibold"
            >
              <Check size={18} /> Использовать
            </button>
          </>
        )}
      </div>
    </div>
  );
}
