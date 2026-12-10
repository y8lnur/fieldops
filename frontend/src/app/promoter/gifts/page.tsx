"use client";

import { useCallback, useEffect, useState } from "react";
import { Gift, Shirt, Star } from "lucide-react";
import { api } from "@/lib/api";

type GiftT = { id: number; title: string; description: string | null; image_url: string | null; price: number; stock: number | null };
type Variant = { id: number; variant: string; price: number; stock: number | null };
type Limit = { limit_qty: number; limit_months: number; used: number; left: number; next_at: string | null };
type Group = {
  id: number; title: string; description: string | null; image_url: string | null;
  free: boolean; limit: Limit | null; variants: Variant[];
};
type Order = {
  id: number; title: string; image_url: string | null; price: number; qty: number; status: string;
  comment: string | null; created_at: string; source: string;
};
type Data = { balance: number; groups: Group[]; gifts: GiftT[]; orders: Order[] };
/** Что подтверждаем: обычный подарок или вариант группы (размер формы). */
type Pick = { id: number; title: string; price: number; description: string | null };

const STATUS: Record<string, [string, string]> = {
  new: ["Новый", "bg-indigo-500/15 text-indigo-400"],
  approved: ["Одобрен — ждите выдачи", "bg-amber-500/15 text-amber-500"],
  issued: ["Выдан", "bg-emerald-500/15 text-emerald-500"],
  rejected: ["Отклонён", "bg-red-500/15 text-red-400"],
  cancelled: ["Отменён", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
  archived: ["Архив EKVIO", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
};
const dmy = (s: string) => new Date(s).toLocaleDateString("ru-RU");

function Price({ price }: { price: number }) {
  return price === 0 ? <>Бесплатно</> : <><Star size={14} /> {price}</>;
}

export default function PromoterGiftsPage() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"shop" | "orders">("shop");
  const [confirm, setConfirm] = useState<Pick | null>(null);
  const [sizes, setSizes] = useState<Group | null>(null);
  // Карточка подарка — открывается всегда, даже если баллов не хватает.
  const [detail, setDetail] = useState<GiftT | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => api<Data>("/api/lms/gifts").then(setD).catch((e) => setErr(e.message)), []);
  useEffect(() => { void load(); }, [load]);

  async function order(p: Pick) {
    setBusy(true); setErr(null);
    try {
      await api(`/api/lms/gifts/${p.id}/order`, { method: "POST" });
      setConfirm(null); setSizes(null); setDetail(null);
      setMsg(`Заказ «${p.title}» оформлен. Тренер или RM подтвердит и выдаст.`);
      setTab("orders");
      await load();
    } catch (e) { setErr((e as Error).message); setConfirm(null); } finally { setBusy(false); }
  }
  async function cancel(o: Order) {
    if (!window.confirm(`Отменить заказ «${o.title}»?${o.price ? " Баллы вернутся." : ""}`)) return;
    try { await api(`/api/lms/gift-orders/${o.id}/cancel`, { method: "POST" }); await load(); }
    catch (e) { setErr((e as Error).message); }
  }

  if (!d) return <div className="p-6 text-sm text-[var(--text-subtle)]">{err ?? "Загрузка…"}</div>;
  const empty = d.groups.length === 0 && d.gifts.length === 0;

  return (
    <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4">
      <div className="rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 p-4 text-white flex items-center gap-3">
        <Star size={22} />
        <div className="flex-1 text-sm opacity-90">Мои баллы</div>
        <div className="text-3xl font-bold tabular-nums">{d.balance}</div>
      </div>
      <div className="flex gap-2">
        {([["shop", "Подарки"], ["orders", `Мои заказы · ${d.orders.length}`]] as const).map(([k, n]) => (
          <button key={k} onClick={() => setTab(k)}
                  className={`flex-1 rounded-lg py-2 text-sm font-medium ${tab === k ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>{n}</button>
        ))}
      </div>
      {msg && <div className="rounded-xl bg-emerald-500/10 text-emerald-500 p-3 text-sm">{msg}</div>}
      {err && <div className="rounded-xl bg-red-500/10 text-red-400 p-3 text-sm">{err}</div>}

      {tab === "shop" ? (
        empty ? (
          <div className="text-center py-16 text-sm text-[var(--text-subtle)]"><Gift className="mx-auto mb-2 opacity-50" size={36} />Подарков пока нет</div>
        ) : (
          <>
            {d.groups.length > 0 && (
              <div className="grid grid-cols-2 gap-3">
                {d.groups.map((g) => {
                  const lim = g.limit;
                  const blocked = !!lim && lim.left <= 0;
                  const none = g.variants.every((v) => v.stock !== null && v.stock <= 0);
                  return (
                    <div key={g.id} className="rounded-xl overflow-hidden border border-[var(--border)] bg-[var(--surface)] flex flex-col">
                      <button type="button" onClick={() => setSizes(g)} className="text-left">
                      {g.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={g.image_url} alt="" className="w-full aspect-square object-cover bg-white" />
                      ) : (
                        <div className="w-full aspect-square bg-gradient-to-br from-indigo-600 to-sky-500 flex items-center justify-center"><Shirt size={40} className="text-white/80" /></div>
                      )}
                      </button>
                      <div className="p-3 flex-1 flex flex-col gap-1">
                        <button type="button" onClick={() => setSizes(g)} className="text-left text-sm font-medium text-[var(--text)] leading-snug">{g.title}</button>
                        <button type="button" onClick={() => setSizes(g)} className="text-left text-[11px] text-indigo-400">Подробнее</button>
                        {lim && (
                          <div className={`text-[11px] ${blocked ? "text-amber-500" : "text-[var(--text-subtle)]"}`}>
                            {blocked
                              ? `Лимит исчерпан${lim.next_at ? ` · снова с ${dmy(lim.next_at)}` : ""}`
                              : `Можно ещё ${lim.left} из ${lim.limit_qty} за ${lim.limit_months} мес.`}
                          </div>
                        )}
                        <div className="mt-auto pt-2">
                          <button disabled={blocked || none} onClick={() => setSizes(g)}
                                  className="w-full rounded-lg bg-indigo-500 text-white py-2 text-sm font-semibold disabled:opacity-40">
                            {none ? "Нет в наличии" : "Выбрать размер"}
                          </button>
                          {g.free && <div className="text-[10px] text-center text-[var(--text-subtle)] mt-1">бесплатно</div>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {d.gifts.length > 0 && (
              <div className="grid grid-cols-2 gap-3">
                {d.gifts.map((g) => {
                  const out = g.stock !== null && g.stock <= 0;
                  const short = d.balance < g.price;
                  return (
                    <div key={g.id} className="rounded-xl overflow-hidden border border-[var(--border)] bg-[var(--surface)] flex flex-col">
                      <button type="button" onClick={() => setDetail(g)} className="text-left">
                      {g.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={g.image_url} alt="" className="w-full aspect-square object-cover" />
                      ) : (
                        <div className="w-full aspect-square bg-gradient-to-br from-indigo-600 to-fuchsia-600 flex items-center justify-center"><Gift size={40} className="text-white/80" /></div>
                      )}
                      </button>
                      <div className="p-3 flex-1 flex flex-col gap-1">
                        <button type="button" onClick={() => setDetail(g)} className="text-left text-sm font-medium text-[var(--text)] leading-snug">{g.title}</button>
                        <button type="button" onClick={() => setDetail(g)} className="text-left text-[11px] text-indigo-400">Подробнее</button>
                        {g.stock !== null && <div className="text-[11px] text-[var(--text-subtle)]">осталось: {g.stock}</div>}
                        <div className="mt-auto pt-2">
                          <button disabled={out || short} onClick={() => setConfirm({ id: g.id, title: g.title, price: g.price, description: g.description })}
                                  className="w-full rounded-lg bg-amber-500 text-black py-2 text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-1">
                            <Price price={g.price} />
                          </button>
                          {(out || short) && (
                            <div className="text-[10px] text-center text-[var(--text-subtle)] mt-1">{out ? "закончились" : `не хватает ${g.price - d.balance}`}</div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )
      ) : (
        <div className="space-y-2">
          {d.orders.length === 0 && <div className="text-center py-12 text-sm text-[var(--text-subtle)]">Заказов пока нет</div>}
          {d.orders.map((o) => (
            <div key={o.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-1.5">
              <div className="flex items-center gap-3">
                <div className="flex-1 text-sm font-medium text-[var(--text)]">{o.title}{o.qty > 1 ? ` × ${o.qty}` : ""}</div>
                {o.price > 0 && <div className="text-sm text-amber-500 tabular-nums">−{o.price}</div>}
              </div>
              <div className="flex items-center gap-2 text-[11px]">
                <span className={`rounded-full px-2 py-0.5 ${STATUS[o.status]?.[1]}`}>{STATUS[o.status]?.[0] ?? o.status}</span>
                <span className="text-[var(--text-subtle)]">{dmy(o.created_at)}</span>
                {o.source === "ekvio" && <span className="text-[var(--text-subtle)]">· из EKVIO</span>}
                {o.status === "new" && o.source === "app" && <button onClick={() => void cancel(o)} className="ml-auto text-[var(--text-muted)] underline">отменить</button>}
              </div>
              {o.comment && <div className="text-xs text-[var(--text-muted)]">{o.comment}</div>}
            </div>
          ))}
        </div>
      )}

      {sizes && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={() => setSizes(null)}>
          <div className="bg-[var(--bg-elevated)] w-full sm:max-w-sm max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            {sizes.image_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={sizes.image_url} alt="" className="w-full max-h-64 object-contain rounded-lg bg-white" />
            )}
            <div className="font-semibold text-[var(--text)]">{sizes.title}: выберите размер</div>
            {sizes.description && <div className="text-sm text-[var(--text-muted)] whitespace-pre-line max-h-48 overflow-y-auto">{sizes.description}</div>}
            {sizes.limit && sizes.limit.left <= 0 && (
              <div className="text-xs text-amber-500">
                {`Лимит исчерпан${sizes.limit.next_at ? ` · снова с ${dmy(sizes.limit.next_at)}` : ""}`}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              {sizes.variants.map((v) => {
                const out = v.stock !== null && v.stock <= 0;
                return (
                  <button key={v.id} disabled={out || busy || (!!sizes.limit && sizes.limit.left <= 0)}
                          onClick={() => setConfirm({ id: v.id, title: `${sizes.title} · ${v.variant}`, price: v.price, description: null })}
                          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] disabled:opacity-40">
                    {v.variant}
                    {out && <div className="text-[10px] text-[var(--text-subtle)]">нет</div>}
                  </button>
                );
              })}
            </div>
            <button onClick={() => setSizes(null)} className="w-full rounded-lg bg-[var(--surface-2)] py-2.5 text-sm">Закрыть</button>
          </div>
        </div>
      )}

      {detail && (() => {
        const out = detail.stock !== null && detail.stock <= 0;
        const short = d.balance < detail.price;
        return (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={() => setDetail(null)}>
            <div className="bg-[var(--bg-elevated)] w-full sm:max-w-sm max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
              {detail.image_url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={detail.image_url} alt="" className="w-full max-h-72 object-contain rounded-lg bg-white" />
              )}
              <div className="font-semibold text-[var(--text)]">{detail.title}</div>
              <div className="flex items-center gap-1 text-amber-500 font-semibold"><Price price={detail.price} /></div>
              {detail.description
                ? <div className="text-sm text-[var(--text-muted)] whitespace-pre-line">{detail.description}</div>
                : <div className="text-sm text-[var(--text-subtle)]">Описания нет</div>}
              {detail.stock !== null && <div className="text-xs text-[var(--text-subtle)]">осталось: {detail.stock}</div>}
              {(out || short) && (
                <div className="text-xs text-amber-500">{out ? "Закончились" : `Не хватает ${detail.price - d.balance} баллов`}</div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => setDetail(null)} className="rounded-lg bg-[var(--surface-2)] py-2.5 text-sm">Закрыть</button>
                <button disabled={out || short}
                        onClick={() => setConfirm({ id: detail.id, title: detail.title, price: detail.price, description: null })}
                        className="rounded-lg bg-amber-500 text-black py-2.5 text-sm font-semibold disabled:opacity-40">
                  Заказать
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {confirm && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-end sm:items-center justify-center" onClick={() => setConfirm(null)}>
          <div className="bg-[var(--bg-elevated)] w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-[var(--text)]">
              {confirm.price ? `Обменять ${confirm.price} баллов на «${confirm.title}»?` : `Заказать «${confirm.title}»?`}
            </div>
            {confirm.description && <div className="text-sm text-[var(--text-muted)] whitespace-pre-line">{confirm.description}</div>}
            <div className="text-xs text-[var(--text-subtle)]">
              {confirm.price ? `После заказа останется ${d.balance - confirm.price} баллов. ` : ""}Пока заказ новый, его можно отменить.
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setConfirm(null)} className="rounded-lg bg-[var(--surface-2)] py-2.5 text-sm">Нет</button>
              <button disabled={busy} onClick={() => void order(confirm)} className="rounded-lg bg-amber-500 text-black py-2.5 text-sm font-semibold disabled:opacity-50">
                {busy ? "…" : "Заказать"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
