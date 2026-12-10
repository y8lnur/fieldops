"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Вкладки «Моё обучение» сотрудника: один пункт меню вместо четырёх. */
export const MY_TABS = [
  { href: "/app/my-courses", label: "Курсы" },
  { href: "/app/my-points", label: "Баллы" },
  { href: "/app/my-gifts", label: "Подарки" },
];

export function MyTabs() {
  const pathname = usePathname() ?? "";
  return (
    <div className="max-w-2xl mx-auto px-4 space-y-3">
      <h1 className="text-xl font-semibold text-[var(--text)]">Моё обучение</h1>
      <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 text-sm">
        {MY_TABS.map((t) => {
          const on = pathname === t.href || pathname.startsWith(`${t.href}/`);
          return (
            <Link key={t.href} href={t.href}
                  className={`flex-1 text-center rounded-lg py-1.5 transition ${
                    on ? "bg-[var(--bg-elevated)] text-[var(--text)] font-medium shadow-sm" : "text-[var(--text-muted)] hover:text-[var(--text)]"}`}>
              {t.label}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
