"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useScrollLock } from "@/lib/useScrollLock";

/**
 * Окно поверх страницы: рисуется в <body> (не зависит от прокрутки и рамок раздела),
 * длинное содержимое прокручивается целиком, верх окна всегда достижим.
 * Клик по фону — onClose; детям нужно свой stopPropagation.
 */
export function Modal({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useScrollLock(true);
  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => { cancelAnimationFrame(id); window.removeEventListener("keydown", onKey); };
  }, [onClose]);
  if (!mounted) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] bg-black/50 overflow-y-auto overscroll-contain" onClick={onClose}>
      <div className="min-h-full flex items-start sm:items-center justify-center p-4"
           style={{ paddingTop: "calc(1rem + env(safe-area-inset-top))", paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
