/** Журнал попыток отметки (19.11.2026).
 *
 * Каждое нажатие «Отметиться/Завершить» = попытка. Пишем, на каком шаге она
 * закончилась (код → камера → геолокация → отправка), была ли сеть, сколько раз
 * пропадала, модель телефона. Попытки копятся в localStorage и уходят на сервер,
 * когда есть связь (POST /api/promoter/checkin/attempts, повтор не задваивает).
 * Если приложение закрыли посреди попытки — при следующем открытии она уйдёт
 * как «брошена» (abandon). Журнал никогда не мешает самой отметке. */
import { api } from "@/lib/api";

export type AttemptStage = "start" | "challenge" | "camera" | "geo" | "upload" | "done";
type Result = "ok" | "fail" | "cancel" | "abandon";

type Item = {
  client_id: string;
  action: "checkin" | "checkout";
  result: Result;
  stage: AttemptStage;
  error?: string | null;
  started_at_ms: number;
  duration_ms?: number;
  shop_id?: number | null;
  net_online?: boolean;
  net_type?: string | null;
  net_kind?: string | null;
  net_drops?: number;
  retries?: number;
  geo_ms?: number | null;
  geo_accuracy?: number | null;
  device?: string | null;
  ua?: string | null;
};

const QKEY = "checkin_attempts_q";
const CUR = "checkin_attempt_cur";
const ABANDON_MS = 10 * 60 * 1000;

const read = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : d;
  } catch {
    return d;
  }
};
const write = (k: string, v: unknown) => {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* приватный режим — журнал не важнее отметки */
  }
};

type NetInfo = { effectiveType?: string; type?: string };
const conn = (): NetInfo | undefined =>
  (navigator as Navigator & { connection?: NetInfo }).connection;

let deviceModel: string | null = null;
async function detectDevice() {
  if (deviceModel !== null) return;
  deviceModel = "";
  try {
    const uad = (navigator as Navigator & {
      userAgentData?: { getHighEntropyValues: (h: string[]) => Promise<{ model?: string; platformVersion?: string }> };
    }).userAgentData;
    if (uad) {
      const v = await uad.getHighEntropyValues(["model", "platformVersion"]);
      deviceModel = [v.model, v.platformVersion ? `Android ${v.platformVersion.split(".")[0]}` : ""]
        .filter(Boolean).join(" · ");
    }
  } catch {
    /* нет Client Hints (iOS/Firefox) — останется UA */
  }
}

function enqueue(it: Item) {
  const q = read<Item[]>(QKEY, []).filter((x) => x.client_id !== it.client_id);
  q.push(it);
  write(QKEY, q.slice(-100));
}

let flushing = false;
/** Отправить накопленное. Тихо: ошибки — значит в следующий раз. */
export async function flushAttempts() {
  if (flushing || typeof window === "undefined" || !navigator.onLine) return;
  // незавершённая попытка старше 10 мин — приложение закрыли посреди отметки
  const cur = read<Item | null>(CUR, null);
  if (cur && Date.now() - cur.started_at_ms > ABANDON_MS) {
    enqueue({ ...cur, result: "abandon" });
    write(CUR, null);
  }
  const q = read<Item[]>(QKEY, []);
  if (!q.length) return;
  flushing = true;
  try {
    const batch = q.slice(0, 50);
    await api("/api/promoter/checkin/attempts", { method: "POST", body: JSON.stringify({ items: batch }) });
    const sent = new Set(batch.map((x) => x.client_id));
    write(QKEY, read<Item[]>(QKEY, []).filter((x) => !sent.has(x.client_id)));
  } catch {
    /* позже */
  } finally {
    flushing = false;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => setTimeout(() => void flushAttempts(), 1500));
}

export class Attempt {
  private it: Item;
  private done = false;
  private onOff = () => { this.it.net_drops = (this.it.net_drops ?? 0) + 1; this.save(); };

  constructor(action: "checkin" | "checkout", shopId?: number | null) {
    const c = conn();
    this.it = {
      client_id: (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).slice(0, 40),
      action,
      result: "abandon",
      stage: "start",
      started_at_ms: Date.now(),
      shop_id: shopId ?? null,
      net_online: navigator.onLine,
      net_type: c?.effectiveType ?? null,
      net_kind: c?.type ?? null,
      net_drops: 0,
      retries: 0,
      ua: navigator.userAgent,
    };
    void detectDevice().then(() => { this.it.device = deviceModel || null; this.save(); });
    window.addEventListener("offline", this.onOff);
    this.save();
  }

  private save() {
    if (!this.done) write(CUR, this.it);
  }

  stage(s: AttemptStage) {
    this.it.stage = s;
    this.save();
  }
  shop(id: number | null | undefined) {
    this.it.shop_id = id ?? null;
    this.save();
  }
  geo(ms: number, accuracy: number | null | undefined) {
    this.it.geo_ms = Math.round(ms);
    this.it.geo_accuracy = accuracy == null ? null : Math.round(accuracy);
    this.save();
  }
  retry() {
    this.it.retries = (this.it.retries ?? 0) + 1;
    this.save();
  }

  private finish(result: Result, error?: string | null) {
    if (this.done) return;
    this.done = true;
    window.removeEventListener("offline", this.onOff);
    const c = conn();
    this.it = {
      ...this.it,
      result,
      stage: result === "ok" ? "done" : this.it.stage,
      error: error ? String(error).slice(0, 500) : null,
      duration_ms: Date.now() - this.it.started_at_ms,
      net_online: navigator.onLine, // сеть в момент, когда попытка закончилась
      net_type: c?.effectiveType ?? this.it.net_type,
      net_kind: c?.type ?? this.it.net_kind,
      device: deviceModel || this.it.device || null,
    };
    enqueue(this.it);
    write(CUR, null);
    void flushAttempts();
  }
  ok() { this.finish("ok"); }
  fail(error: string) { this.finish("fail", error); }
  cancel(reason?: string) { this.finish("cancel", reason ?? null); }
}
