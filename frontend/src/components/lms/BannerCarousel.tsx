"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { getLang } from "@/lib/lang";

type Banner = { id: number; heading: string | null; subheading: string | null; image_url: string | null; link: string | null };

/** Карусель баннеров на главной: листается пальцем, сама — раз в 6 с. */
export function BannerCarousel() {
  const [rows, setRows] = useState<Banner[]>([]);
  const [i, setI] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { api<Banner[]>(`/api/lms/banners?lang=${getLang()}`).then(setRows).catch(() => setRows([])); }, []);

  // Автолистание; пользователь листнул сам — индекс обновится по scroll.
  useEffect(() => {
    if (rows.length < 2) return;
    const t = setInterval(() => {
      const el = ref.current;
      if (!el) return;
      const next = (Math.round(el.scrollLeft / el.clientWidth) + 1) % rows.length;
      el.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
    }, 6000);
    return () => clearInterval(t);
  }, [rows.length]);

  if (rows.length === 0) return null;
  return (
    <div className="space-y-2">
      <div ref={ref} onScroll={(e) => setI(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
           className="flex overflow-x-auto snap-x snap-mandatory rounded-2xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {rows.map((b) => {
          const body = (
            <div className="relative w-full">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={b.image_url ?? ""} alt={b.heading ?? ""} className="w-full h-auto block rounded-2xl" />
              {(b.heading || b.subheading) && (
                <div className="absolute inset-x-0 bottom-0 rounded-b-2xl bg-gradient-to-t from-black/70 to-transparent p-4 pt-10 text-white">
                  {b.heading && <div className="text-lg font-semibold leading-tight">{b.heading}</div>}
                  {b.subheading && <div className="text-sm opacity-90">{b.subheading}</div>}
                </div>
              )}
            </div>
          );
          const external = b.link && /^https?:\/\//.test(b.link);
          return (
            <div key={b.id} className="snap-center shrink-0 w-full">
              {b.link ? (
                <a href={b.link} target={external ? "_blank" : undefined} rel={external ? "noreferrer" : undefined}>{body}</a>
              ) : body}
            </div>
          );
        })}
      </div>
      {rows.length > 1 && (
        <div className="flex justify-center gap-1.5">
          {rows.map((b, k) => (
            <button key={b.id} aria-label={`Баннер ${k + 1}`}
                    onClick={() => ref.current?.scrollTo({ left: k * ref.current.clientWidth, behavior: "smooth" })}
                    className={`h-1.5 rounded-full transition-all ${k === i ? "w-5 bg-indigo-500" : "w-1.5 bg-[var(--border-strong)]"}`} />
          ))}
        </div>
      )}
    </div>
  );
}
