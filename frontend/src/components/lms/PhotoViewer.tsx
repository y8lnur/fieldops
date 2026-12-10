"use client";

import { useEffect } from "react";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";

/** Фото на весь экран поверх страницы: листать ← →, закрыть — крестик, Esc или тап по фону.
 *  Вместо ссылки в новую вкладку — в установленном приложении (PWA) она часто не открывается. */
export function PhotoViewer({ ids, index, onIndex, onClose }: {
  ids: number[]; index: number; onIndex: (i: number) => void; onClose: () => void;
}) {
  const n = ids.length;
  const go = (d: number) => onIndex((index + d + n) % n);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && n > 1) onIndex((index - 1 + n) % n);
      else if (e.key === "ArrowRight" && n > 1) onIndex((index + 1) % n);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [index, n, onIndex, onClose]);

  const id = ids[index];
  return (
    <div className="fixed inset-0 z-[60] bg-black/95 flex items-center justify-center" onClick={onClose}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/api/lms/files/${id}`} alt="" className="max-h-full max-w-full object-contain select-none"
           onClick={(e) => e.stopPropagation()} />
      <div className="absolute top-0 inset-x-0 flex items-center gap-2 p-3 text-white"
           style={{ paddingTop: "calc(0.75rem + env(safe-area-inset-top))" }} onClick={(e) => e.stopPropagation()}>
        {n > 1 && <span className="text-sm tabular-nums opacity-80">{index + 1} / {n}</span>}
        <a href={`/api/lms/files/${id}?download=1`} className="ml-auto rounded-full bg-white/15 p-2" aria-label="Скачать">
          <Download size={20} />
        </a>
        <button onClick={onClose} className="rounded-full bg-white/15 p-2" aria-label="Закрыть"><X size={20} /></button>
      </div>
      {n > 1 && (
        <>
          <button onClick={(e) => { e.stopPropagation(); go(-1); }} aria-label="Назад"
                  className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/15 p-2 text-white"><ChevronLeft size={24} /></button>
          <button onClick={(e) => { e.stopPropagation(); go(1); }} aria-label="Дальше"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/15 p-2 text-white"><ChevronRight size={24} /></button>
        </>
      )}
    </div>
  );
}
