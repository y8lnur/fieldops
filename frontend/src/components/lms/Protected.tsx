"use client";

import { useEffect, useState, type ReactNode } from "react";

/** Защита урока/теста от копирования (25.11.2026). Скриншот браузер запретить не
 *  может, поэтому: водяной знак «кто открыл» поверх всего, запрет выделения/копирования
 *  и меню, размытие, когда приложение уходит в фон (превью в «недавних» на Android). */
export function Protected({ watermark, children }: { watermark?: string; children: ReactNode }) {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const onVis = () => setHidden(document.visibilityState === "hidden");
    const block = (e: Event) => e.preventDefault();
    document.addEventListener("visibilitychange", onVis);
    document.addEventListener("copy", block);
    document.addEventListener("cut", block);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      document.removeEventListener("copy", block);
      document.removeEventListener("cut", block);
    };
  }, []);

  const tile = watermark
    ? `url("data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns='http://www.w3.org/2000/svg' width='260' height='150'>` +
          `<text x='10' y='90' transform='rotate(-25 130 75)' font-family='sans-serif' font-size='13' ` +
          `fill='rgba(128,128,128,0.22)'>${watermark.replace(/[<&>]/g, "")}</text></svg>`,
      )}")`
    : undefined;

  return (
    <div
      className="relative select-none [&_input]:select-text [&_textarea]:select-text"
      style={{ WebkitUserSelect: "none", WebkitTouchCallout: "none" }}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      <div className={hidden ? "blur-xl" : undefined}>{children}</div>
      {tile && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-40"
          style={{ backgroundImage: tile, backgroundRepeat: "repeat" }}
        />
      )}
    </div>
  );
}
