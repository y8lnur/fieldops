"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { ChevronDown, ChevronRight, Loader2, Map as MapIcon } from "lucide-react";
import type { MapPoint } from "@/components/CityMap";

const CityMap = dynamic(
  () => import("@/components/CityMap").then((m) => m.CityMap),
  {
    ssr: false,
    loading: () => (
      <div className="h-[460px] rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center text-sm text-[var(--text-subtle)]">
        <Loader2 size={16} className="animate-spin mr-2" />
        Загрузка карты...
      </div>
    ),
  },
);

export function CityMapSection({
  title,
  subtitle,
  points,
  colorFor,
  metricName,
  legend,
  defaultOpen = false,
}: {
  title: string;
  subtitle?: string;
  points: MapPoint[];
  colorFor: (v: number | null) => string;
  metricName: string;
  legend?: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-4 lg:px-5 py-3 lg:py-4 text-left hover:bg-[#1d2128] transition rounded-xl"
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? (
            <ChevronDown size={16} className="text-[var(--text-subtle)] shrink-0" />
          ) : (
            <ChevronRight size={16} className="text-[var(--text-subtle)] shrink-0" />
          )}
          <MapIcon size={14} className="text-indigo-400 shrink-0" />
          <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
          {subtitle && (
            <div className="text-xs text-[var(--text-subtle)] truncate">· {subtitle}</div>
          )}
        </div>
        {open && legend}
      </button>
      {open && (
        <div className="px-1 pb-1">
          <CityMap points={points} colorFor={colorFor} metricName={metricName} />
        </div>
      )}
    </section>
  );
}

export function MapLegendBar({
  from,
  to,
  colorFn,
  maxValue,
}: {
  from: string;
  to: string;
  colorFn: (v: number) => string;
  maxValue: number;
}) {
  const steps = Array.from({ length: 10 }, (_, i) =>
    colorFn(((i + 0.5) / 10) * maxValue),
  );
  return (
    <div
      className="hidden sm:flex items-center gap-2 text-[10px] text-[var(--text-subtle)] shrink-0"
      onClick={(e) => e.stopPropagation()}
    >
      <span>{from}</span>
      <div className="flex h-2 w-24 rounded overflow-hidden">
        {steps.map((c, i) => (
          <div key={i} className="flex-1" style={{ backgroundColor: c }} />
        ))}
      </div>
      <span>{to}</span>
    </div>
  );
}
