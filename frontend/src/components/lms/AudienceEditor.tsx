"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { MultiSelect } from "@/components/MultiSelect";

export type AudienceRule = { kind: string; value: string };
type Options = {
  can_all: boolean;
  channels: string[];
  regions: string[];
  cities: string[];
  promoters: { user_id: number; name: string; channel: string; region: string | null }[];
};

/**
 * Кому виден объект LMS (курс, пост, задание, документ…). Общий для всех модулей.
 * Семантика (см. backend lms_core): «Все» — всем; каналы/регионы/города —
 * фильтры (внутри ИЛИ, между И); конкретные люди — видят всегда.
 */
export function AudienceEditor({
  value,
  onChange,
}: {
  value: AudienceRule[];
  onChange: (v: AudienceRule[]) => void;
}) {
  const [opt, setOpt] = useState<Options | null>(null);
  useEffect(() => {
    api<Options>("/api/lms/audience-options").then(setOpt).catch(() => setOpt(null));
  }, []);

  const pick = (kind: string) => value.filter((r) => r.kind === kind).map((r) => r.value);
  const setKind = (kind: string, vals: string[]) =>
    onChange([...value.filter((r) => r.kind !== kind && r.kind !== "all"), ...vals.map((v) => ({ kind, value: v }))]);
  const all = value.some((r) => r.kind === "all");

  if (!opt) return <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  const promLabels = Object.fromEntries(
    opt.promoters.map((p) => [String(p.user_id), `${p.name} · ${p.channel}${p.region ? " · " + p.region : ""}`]),
  );

  return (
    <div className="space-y-3">
      {opt.can_all && (
        <label className="flex items-center gap-2 text-sm text-[var(--text)]">
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => onChange(e.target.checked ? [{ kind: "all", value: "" }] : [])}
          />
          Все промоутеры
        </label>
      )}
      {!all && (
        <div className="grid gap-3 sm:grid-cols-3">
          <MultiSelect label="Каналы" options={opt.channels} selected={pick("channel")} onChange={(v) => setKind("channel", v)} placeholder="любые" />
          <MultiSelect label="Регионы" options={opt.regions} selected={pick("region")} onChange={(v) => setKind("region", v)} placeholder="любые" />
          <MultiSelect label="Города" options={opt.cities} selected={pick("city")} onChange={(v) => setKind("city", v)} placeholder="любые" />
        </div>
      )}
      {!all && (
        <MultiSelect
          label="+ Конкретные люди"
          options={opt.promoters.map((p) => String(p.user_id))}
          optionLabels={promLabels}
          selected={pick("user")}
          onChange={(v) => setKind("user", v)}
          placeholder="никто"
        />
      )}
      <p className="text-[11px] text-[var(--text-subtle)]">
        {value.length === 0
          ? "Никому не назначено — промоутеры не увидят."
          : all
            ? "Видят все промоутеры."
            : "Каналы, регионы и города сужают круг вместе; выбранные люди видят в любом случае."}
      </p>
    </div>
  );
}
