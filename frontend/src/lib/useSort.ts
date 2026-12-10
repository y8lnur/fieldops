"use client";

import { useMemo, useState } from "react";

export type SortDir = "asc" | "desc";

export type SortState<K extends string> = {
  key: K | null;
  dir: SortDir;
  toggle: (k: K) => void;
};

export function useSort<T extends object, K extends keyof T & string>(
  rows: T[],
  defaultKey?: K,
  defaultDir: SortDir = "desc",
): { rows: T[]; sort: SortState<K> } {
  const [key, setKey] = useState<K | null>(defaultKey ?? null);
  const [dir, setDir] = useState<SortDir>(defaultDir);

  const toggle = (k: K) => {
    if (k === key) {
      setDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setKey(k);
      setDir("desc");
    }
  };

  const sorted = useMemo(() => {
    if (!key) return rows;
    const arr = [...rows];
    arr.sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") {
        return dir === "asc" ? av - bv : bv - av;
      }
      const as = String(av);
      const bs = String(bv);
      const cmp = as.localeCompare(bs, "ru", { numeric: true, sensitivity: "base" });
      return dir === "asc" ? cmp : -cmp;
    });
    return arr;
  }, [rows, key, dir]);

  return { rows: sorted, sort: { key, dir, toggle } };
}
