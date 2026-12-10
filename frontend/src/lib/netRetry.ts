/** Повтор запроса, пока не вернётся связь.
 *
 * 19.11.2026: на NOVA 400 Pro / Z9e Pro мобильный интернет пропадает на ~7 с
 * в момент, когда страница отметки просит у телефона местоположение (видео RM West):
 * fetch падает с «TypeError: Failed to fetch», хотя через несколько секунд 5G
 * возвращается сам. Поэтому сетевые ошибки (не ответы сервера) повторяем до
 * maxWaitMs, а не показываем сразу. Ответ сервера 4xx/5xx (ApiError) — не повторяем. */
import { ApiError } from "@/lib/api";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Ждать события online (или просто паузу), но не дольше ms. */
function waitOnline(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener("online", done);
      clearTimeout(t);
      // после online сеть ещё пару сотен мс «поднимается»
      setTimeout(resolve, 500);
    };
    const t = setTimeout(done, ms);
    window.addEventListener("online", done);
  });
}

export async function withNetRetry<T>(
  fn: () => Promise<T>,
  opts: { maxWaitMs?: number; onWait?: () => void } = {},
): Promise<T> {
  const deadline = Date.now() + (opts.maxWaitMs ?? 45000);
  let delay = 1500;
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ApiError) throw e; // сервер ответил — повтор не поможет
      if (Date.now() + delay > deadline) throw e;
      opts.onWait?.();
      if (typeof navigator !== "undefined" && !navigator.onLine) await waitOnline(delay * 2);
      else await sleep(delay);
      delay = Math.min(delay * 1.5, 5000);
    }
  }
}
