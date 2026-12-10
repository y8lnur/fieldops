"use client";

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { SortState } from "@/lib/useSort";

type Props<K extends string> = {
  field: K;
  sort: SortState<K>;
  align?: "left" | "right";
  className?: string;
  children: React.ReactNode;
};

export function SortableTh<K extends string>({
  field,
  sort,
  align = "left",
  className = "",
  children,
}: Props<K>) {
  const active = sort.key === field;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      className={`px-5 py-3 font-medium select-none ${
        align === "right" ? "text-right" : "text-left"
      } ${className}`}
    >
      <button
        type="button"
        onClick={() => sort.toggle(field)}
        className={`inline-flex items-center gap-1 ${
          align === "right" ? "flex-row-reverse" : ""
        } transition ${active ? "text-[var(--text)]" : "hover:text-[var(--text-muted)]"}`}
      >
        {children}
        <Icon
          size={11}
          className={active ? "text-indigo-400" : "text-[var(--text-subtle)]"}
        />
      </button>
    </th>
  );
}
