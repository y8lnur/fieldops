import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Independent Retail — подключение партнёров",
  description:
    "Заявка на подключение независимого ритейла: расчёт условий и план подключения.",
};

/**
 * Мини-платформа independent retail (ir.example.com).
 *
 * Живёт в том же Next-приложении, но это отдельный публичный контур: без
 * авторизации, без сайдбара и НАМЕРЕННО всегда светлый — тема из /app
 * (html.light / тёмная) сюда не применяется, потому что цвета заданы явными
 * классами, а не переменными --bg/--surface.
 */
export default function IrLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-slate-50 text-slate-900">{children}</div>;
}
