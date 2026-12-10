// Empty default = same-origin (Next.js rewrites proxy to backend).
// Set NEXT_PUBLIC_API_URL only when you specifically need cross-origin (rare).
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "";

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

type FetchOptions = Omit<RequestInit, "body"> & { body?: unknown };

/** detail ошибки → текст. 422 от FastAPI — список [{loc, msg}], а не строка
 *  (иначе на экране «[object Object]»). */
function detailText(d: unknown): string {
  if (typeof d === "string") return d;
  if (Array.isArray(d)) {
    return d.map((e) => {
      if (e && typeof e === "object" && "msg" in e) {
        const loc = Array.isArray((e as { loc?: unknown[] }).loc) ? (e as { loc: unknown[] }).loc : [];
        const field = loc.filter((x) => x !== "body").join(".");
        const msg = String((e as { msg: unknown }).msg).replace(/^Value error, /, "");
        return field ? `${field}: ${msg}` : msg;
      }
      return String(e);
    }).join("; ");
  }
  return d && typeof d === "object" ? JSON.stringify(d) : String(d);
}

export async function api<T = unknown>(
  path: string,
  opts: FetchOptions = {},
): Promise<T> {
  const { body, headers, ...rest } = opts;
  const init: RequestInit = {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(headers ?? {}),
    },
    ...rest,
  };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const res = await fetch(`${API_URL}${path}`, init);
  const ct = res.headers.get("content-type") ?? "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) {
    const msg =
      typeof data === "object" && data !== null && "detail" in data
        ? detailText((data as { detail: unknown }).detail)
        : `HTTP ${res.status}`;
    throw new ApiError(res.status, data, msg);
  }
  return data as T;
}

/**
 * Multipart-загрузка (для фото чекинов и т.п.). НЕ выставляем Content-Type —
 * браузер сам проставит boundary для FormData. Кука access_token уходит через
 * credentials: "include".
 */
export async function apiForm<T = unknown>(
  path: string,
  form: FormData,
  opts: { method?: string } = {},
): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: opts.method ?? "POST",
    credentials: "include",
    body: form,
  });
  const ct = res.headers.get("content-type") ?? "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) {
    const msg =
      typeof data === "object" && data !== null && "detail" in data
        ? detailText((data as { detail: unknown }).detail)
        : `HTTP ${res.status}`;
    throw new ApiError(res.status, data, msg);
  }
  return data as T;
}
