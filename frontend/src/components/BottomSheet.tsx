"use client";

import { useEffect } from "react";
import { X } from "lucide-react";

type Props = {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  /** Высота относительно viewport. Default 85dvh — реагирует на клавиатуру
   * (dynamic viewport height сжимается когда iOS/Android показывает кейборд). */
  maxHeight?: string;
};

export function BottomSheet({
  open,
  onClose,
  title,
  children,
  maxHeight = "85dvh",
}: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    // блокируем фоновый скролл пока открыто
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-in fade-in"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative w-full rounded-t-2xl border-t border-x border-[var(--border-strong)] bg-[#13161c] shadow-2xl shadow-black/80 flex flex-col"
        style={{ maxHeight }}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--border)] shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-1 rounded-full bg-[var(--border-strong)]" aria-hidden />
          </div>
        </div>
        <div className="flex items-center justify-between px-5 py-2 border-b border-[var(--border)] shrink-0">
          <h2 className="text-base font-semibold text-[var(--text)]">{title}</h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
          >
            <X size={18} />
          </button>
        </div>
        <div className="overflow-y-auto overscroll-contain p-5 flex-1">
          {children}
        </div>
      </div>
    </div>
  );
}
