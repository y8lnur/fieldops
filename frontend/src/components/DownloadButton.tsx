"use client";

import { Download } from "lucide-react";

/** Маленькая кнопка «скачать Excel» для шапки таблиц-карточек. */
export function DownloadButton({
  onClick,
  title = "Скачать данные (Excel)",
  label = "Excel",
}: {
  onClick: () => void;
  title?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[#464c58] transition"
    >
      <Download size={12} />
      {label}
    </button>
  );
}
