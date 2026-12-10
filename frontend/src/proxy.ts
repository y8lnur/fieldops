import { NextRequest, NextResponse } from "next/server";

/**
 * Хост-роутинг для мини-платформы independent retail.
 *
 * Файл называется proxy.ts, а не middleware.ts: в Next 16 конвенция middleware
 * объявлена устаревшей и переименована в proxy.
 *
 * ir.example.com и app.example.com — одно и то же Next-приложение за одним
 * туннелем. Чтобы партнёр видел на корне ir.example.com форму заявки (а не
 * логин BI-платформы), переписываем пути этого хоста в /ir/*.
 *
 * Служебные префиксы не трогаем: /api и /auth уходят на бэкенд, /_next — это
 * чанки и статика самого Next.
 */
const IR_HOST_PREFIX = "ir.";
const PASSTHROUGH = ["/api", "/auth", "/health", "/_next", "/icons", "/favicon.ico", "/manifest.json"];

export function proxy(req: NextRequest) {
  const host = req.headers.get("host")?.split(":")[0]?.toLowerCase() ?? "";
  if (!host.startsWith(IR_HOST_PREFIX)) return NextResponse.next();

  const { pathname } = req.nextUrl;
  if (pathname === "/ir" || pathname.startsWith("/ir/")) return NextResponse.next();
  if (PASSTHROUGH.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next();
  }

  const url = req.nextUrl.clone();
  url.pathname = pathname === "/" ? "/ir" : `/ir${pathname}`;
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
