"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, Gift, Plus, Upload } from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { canManageContent, useAuth } from "@/lib/auth";
import { downloadXlsx } from "@/lib/exportXlsx";
import { AudienceEditor, AudienceRule } from "@/components/lms/AudienceEditor";

type GiftT = {
  id: number; title: string; description: string | null; image_url: string | null; image_file_id: number | null;
  price: number; stock: number | null; position: number; status: "draft" | "published" | "archived"; audience: AudienceRule[];
  group_id: number | null; variant: string | null;
};
type GroupT = {
  id: number; title: string; description: string | null; image_file_id: number | null; image_url: string | null;
  limit_qty: number | null; limit_months: number | null; position: number;
};
type Order = {
  id: number; gift: string; price: number; qty: number; source: string; status: string; comment: string | null; created_at: string;
  decided_at: string | null; decided_by: string | null; name: string; phone: string | null;
  channel: string | null; region: string | null; city: string | null; shop?: string | null; ba?: string | null; rm?: string | null;
};

const ST: Record<string, [string, string]> = {
  new: ["Новый", "bg-indigo-500/15 text-indigo-400"],
  approved: ["Одобрен", "bg-amber-500/15 text-amber-500"],
  issued: ["Выдан", "bg-emerald-500/15 text-emerald-500"],
  rejected: ["Отклонён", "bg-red-500/15 text-red-400"],
  cancelled: ["Отменён", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
  archived: ["Архив EKVIO", "bg-[var(--surface-3)] text-[var(--text-muted)]"],
};
const GS: Record<GiftT["status"], string> = { draft: "Черновик", published: "В каталоге", archived: "Архив" };
const input = "w-full rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-2 text-sm";

export default function GiftsAdminPage() {
  const { user } = useAuth();
  const editor = canManageContent(user);
  const [tab, setTab] = useState<"orders" | "catalog">("orders");
  return (
    <div className="p-6 space-y-4 max-w-6xl">
      <div className="flex items-center gap-3">
        <Gift className="text-amber-400" />
        <h1 className="text-xl font-semibold text-[var(--text)] flex-1">Подарки</h1>
      </div>
      <div className="flex gap-2">
        {([["orders", "Заказы"], ["catalog", "Каталог"]] as const).map(([k, n]) => (
          <button key={k} onClick={() => setTab(k)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${tab === k ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>{n}</button>
        ))}
      </div>
      {tab === "orders" ? <Orders /> : <Catalog editor={editor} />}
    </div>
  );
}

function Orders() {
  const [status, setStatus] = useState("new");
  const [rows, setRows] = useState<Order[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    api<Order[]>(`/api/lms/admin/gift-orders${status ? `?status=${status}` : ""}`).then(setRows).catch((e) => setErr(e.message));
  }, [status]);
  useEffect(load, [load]);

  async function decide(o: Order, s: "approved" | "issued" | "rejected") {
    let comment: string | null = null;
    if (s === "rejected") {
      comment = window.prompt("Причина отказа (увидит промоутер, баллы вернутся):");
      if (!comment) return;
    }
    try { await api(`/api/lms/admin/gift-orders/${o.id}`, { method: "POST", body: { status: s, comment } }); load(); }
    catch (e) { setErr((e as Error).message); }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        {[["new", "Новые"], ["approved", "Одобрены"], ["issued", "Выданы"], ["rejected", "Отклонены"], ["archived", "Архив EKVIO"], ["", "Все"]].map(([k, n]) => (
          <button key={k} onClick={() => setStatus(k)}
                  className={`rounded-lg px-3 py-1.5 text-sm ${status === k ? "bg-indigo-500 text-white" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>{n}</button>
        ))}
        {rows && (
          <button onClick={() => downloadXlsx("Заказы_подарков", "Заказы", [
            { header: "Дата", value: (x: Order) => new Date(x.created_at).toLocaleDateString("ru-RU") },
            { header: "Промоутер", value: (x) => x.name }, { header: "Телефон", value: (x) => x.phone },
            { header: "Регион", value: (x) => x.region }, { header: "Город", value: (x) => x.city },
            { header: "Магазин", value: (x) => x.shop ?? "" },
            { header: "BA", value: (x) => x.ba ?? "" }, { header: "RM", value: (x) => x.rm ?? "" },
            { header: "Подарок", value: (x) => x.gift }, { header: "Кол-во", value: (x) => x.qty }, { header: "Баллы", value: (x) => x.price },
            { header: "Источник", value: (x) => (x.source === "ekvio" ? "EKVIO" : "FieldOps") },
            { header: "Статус", value: (x) => ST[x.status]?.[0] ?? x.status }, { header: "Комментарий", value: (x) => x.comment },
          ], rows)} className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text-muted)]">
            <Download size={14} /> Excel
          </button>
        )}
      </div>
      {err && <div className="text-sm text-red-400">{err}</div>}
      {!rows ? <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div> : (
        <div className="space-y-2">
          {rows.length === 0 && <div className="py-10 text-center text-sm text-[var(--text-subtle)]">Заказов нет</div>}
          {rows.map((o) => (
            <div key={o.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-[200px] flex-1">
                <div className="text-sm font-medium text-[var(--text)]">
                  {o.gift}{o.qty > 1 ? ` × ${o.qty}` : ""}{" "}
                  <span className="text-amber-500">· {o.price ? o.price : "бесплатно"}</span>
                  {o.source === "ekvio" && <span className="ml-1.5 rounded bg-[var(--surface-3)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">из EKVIO</span>}
                </div>
                <div className="text-xs text-[var(--text-subtle)]">
                  {o.name} · {[o.region, o.city].filter(Boolean).join(" / ")} · {new Date(o.created_at).toLocaleDateString("ru-RU")}
                  {o.decided_by ? ` · ${o.decided_by}` : ""}
                </div>
                {o.shop && <div className="text-xs text-[var(--text-muted)] truncate">{`Магазин: ${o.shop}`}</div>}
                {(o.rm || o.ba) && (
                  <div className="text-xs text-[var(--text-subtle)] truncate">
                    {[o.rm && `RM: ${o.rm}`, o.ba && `BA: ${o.ba}`].filter(Boolean).join(" · ")}
                  </div>
                )}
                {o.comment && <div className="text-xs text-[var(--text-muted)]">{o.comment}</div>}
              </div>
              <span className={`rounded-full px-2 py-0.5 text-[11px] ${ST[o.status]?.[1]}`}>{ST[o.status]?.[0]}</span>
              <div className="flex gap-1.5">
                {o.status === "new" && <button onClick={() => void decide(o, "approved")} className="rounded-lg bg-amber-500/15 text-amber-500 px-2.5 py-1.5 text-xs">Одобрить</button>}
                {(o.status === "new" || o.status === "approved") && (
                  <>
                    <button onClick={() => void decide(o, "issued")} className="rounded-lg bg-emerald-600 text-white px-2.5 py-1.5 text-xs">Выдан</button>
                    <button onClick={() => void decide(o, "rejected")} className="rounded-lg bg-red-500/15 text-red-400 px-2.5 py-1.5 text-xs">Отклонить</button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Catalog({ editor }: { editor: boolean }) {
  const [gifts, setGifts] = useState<GiftT[] | null>(null);
  const [groups, setGroups] = useState<GroupT[]>([]);
  const [edit, setEdit] = useState<GiftT | null>(null);
  const [editGroup, setEditGroup] = useState<GroupT | null>(null);
  const load = useCallback(() => {
    api<GiftT[]>("/api/lms/admin/gifts").then(setGifts);
    api<GroupT[]>("/api/lms/admin/gift-groups").then(setGroups);
  }, []);
  useEffect(load, [load]);
  async function create() {
    const g = await api<GiftT>("/api/lms/admin/gifts", { method: "POST", body: { title: "Новый подарок", price: 100 } });
    load();
    setEdit({ ...g, audience: [{ kind: "all", value: "" }] });
  }
  if (!gifts) return <div className="text-sm text-[var(--text-subtle)]">Загрузка…</div>;
  return (
    <div className="space-y-3">
      {editor && (
        <button onClick={() => void create()} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 text-white px-3 py-2 text-sm">
          <Plus size={16} /> Новый подарок
        </button>
      )}
      {groups.length > 0 && (
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {groups.map((grp) => {
            const items = gifts.filter((g) => g.group_id === grp.id && g.status !== "archived");
            const stock = items.every((g) => g.stock === null) ? null : items.reduce((a, g) => a + (g.stock ?? 0), 0);
            return (
              <button key={grp.id} disabled={!editor} onClick={() => setEditGroup(grp)}
                      className="text-left rounded-xl overflow-hidden border border-indigo-500/40 bg-[var(--surface)] hover:border-indigo-500 disabled:hover:border-indigo-500/40">
                {grp.image_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={grp.image_url} alt="" className="w-full aspect-video object-contain bg-white" />
                ) : <div className="w-full aspect-video bg-[var(--surface-2)] flex items-center justify-center"><Gift className="opacity-40" /></div>}
                <div className="p-3">
                  <div className="text-sm font-medium text-[var(--text)]">{grp.title} · {items.length} размеров</div>
                  <div className="text-xs text-[var(--text-subtle)]">
                    {grp.limit_qty ? `лимит ${grp.limit_qty} шт / ${grp.limit_months} мес` : "без лимита"} · {stock === null ? "остаток не задан" : `на складе ${stock}`}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {gifts.filter((g) => g.group_id === null).map((g) => (
          <button key={g.id} disabled={!editor} onClick={() => setEdit(g)}
                  className="text-left rounded-xl overflow-hidden border border-[var(--border)] bg-[var(--surface)] hover:border-indigo-500/50 disabled:hover:border-[var(--border)]">
            {g.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={g.image_url} alt="" className="w-full aspect-video object-cover" />
            ) : <div className="w-full aspect-video bg-[var(--surface-2)] flex items-center justify-center"><Gift className="opacity-40" /></div>}
            <div className="p-3">
              <div className="text-sm font-medium text-[var(--text)]">{g.title}</div>
              <div className="text-xs text-[var(--text-subtle)]">{g.price ? `${g.price} баллов` : "бесплатно"} · {g.stock === null ? "без лимита" : `осталось ${g.stock}`} · {GS[g.status]}</div>
            </div>
          </button>
        ))}
      </div>
      {gifts.length === 0 && <div className="py-10 text-center text-sm text-[var(--text-subtle)]">Каталог пуст</div>}
      {edit && <GiftEditor g={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {editGroup && (
        <GroupEditor grp={editGroup} items={gifts.filter((g) => g.group_id === editGroup.id)}
                     onClose={() => setEditGroup(null)} onSaved={() => { setEditGroup(null); load(); }} />
      )}
    </div>
  );
}

function GiftEditor({ g, onClose, onSaved }: { g: GiftT; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(g);
  const [aud, setAud] = useState<AudienceRule[]>(g.audience ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [limited, setLimited] = useState(g.stock !== null);

  async function upload(f: File) {
    const fd = new FormData();
    fd.append("file", f);
    try {
      const r = await apiForm<{ id: number; url: string }>("/api/lms/files", fd);
      setV((x) => ({ ...x, image_file_id: r.id, image_url: r.url }));
    } catch (e) { setErr((e as Error).message); }
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      await api(`/api/lms/admin/gifts/${g.id}`, { method: "PUT", body: {
        title: v.title, description: v.description, image_file_id: v.image_file_id, price: v.price,
        stock: limited ? v.stock ?? 0 : null, position: v.position, status: v.status,
        group_id: v.group_id, variant: v.variant } });
      await api(`/api/lms/audience/gift/${g.id}`, { method: "PUT", body: aud });
      onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <input className={input} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="Название подарка" />
        <textarea className={input} rows={3} value={v.description ?? ""} onChange={(e) => setV({ ...v, description: e.target.value })} placeholder="Описание (размер, цвет, как получить)" />
        <div className="flex items-center gap-3">
          {v.image_url && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={v.image_url} alt="" className="h-16 w-16 rounded-lg object-cover" />
          )}
          <label className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm cursor-pointer">
            <Upload size={14} /> {v.image_url ? "Сменить фото" : "Фото"}
            <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
          </label>
        </div>
        <div className="grid sm:grid-cols-3 gap-3 text-xs text-[var(--text-muted)]">
          <label className="space-y-1 block"><span>Цена в баллах (0 — бесплатно)</span>
            <input type="number" min={0} className={input} value={v.price} onChange={(e) => setV({ ...v, price: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
          <label className="space-y-1 block"><span>Остаток</span>
            <div className="flex items-center gap-2">
              <input type="checkbox" checked={limited} onChange={(e) => setLimited(e.target.checked)} />
              {limited ? <input type="number" min={0} className={input} value={v.stock ?? 0} onChange={(e) => setV({ ...v, stock: Number(e.target.value) || 0 })} />
                       : <span className="text-sm">без лимита</span>}
            </div>
          </label>
          <label className="space-y-1 block"><span>Статус</span>
            <select className={input} value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as GiftT["status"] })}>
              {Object.entries(GS).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
            </select>
          </label>
        </div>
        <div className="text-sm font-medium text-[var(--text)] pt-1">Кому доступен</div>
        <AudienceEditor value={aud} onChange={setAud} />
        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="flex gap-2 pt-2">
          <button onClick={() => void save()} disabled={busy} className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">{busy ? "Сохраняем…" : "Сохранить"}</button>
          <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)]">Закрыть</button>
        </div>
      </div>
    </div>
  );
}

/** Группа (Поло / Кофта): общая картинка и лимит + размеры с остатками. */
function GroupEditor({ grp, items, onClose, onSaved }: {
  grp: GroupT; items: GiftT[]; onClose: () => void; onSaved: () => void;
}) {
  const [v, setV] = useState(grp);
  const [rows, setRows] = useState(items);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const setRow = (id: number, p: Partial<GiftT>) => setRows((r) => r.map((x) => (x.id === id ? { ...x, ...p } : x)));

  async function upload(f: File) {
    const fd = new FormData();
    fd.append("file", f);
    try {
      const r = await apiForm<{ id: number; url: string }>("/api/lms/files", fd);
      setV((x) => ({ ...x, image_file_id: r.id, image_url: r.url }));
    } catch (e) { setErr((e as Error).message); }
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      await api(`/api/lms/admin/gift-groups/${grp.id}`, { method: "PUT", body: {
        title: v.title, description: v.description, image_file_id: v.image_file_id,
        limit_qty: v.limit_qty || null, limit_months: v.limit_qty ? v.limit_months || 6 : null, position: v.position } });
      for (const g of rows) {
        const old = items.find((x) => x.id === g.id);
        if (old && old.stock === g.stock && old.status === g.status && old.variant === g.variant) continue;
        await api(`/api/lms/admin/gifts/${g.id}`, { method: "PUT", body: {
          title: g.title, description: g.description, image_file_id: g.image_file_id, price: g.price,
          stock: g.stock, position: g.position, status: g.status, group_id: g.group_id, variant: g.variant } });
      }
      onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-[var(--bg-elevated)] w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <input className={input} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="Название (Поло, Кофта)" />
        <textarea className={input} rows={2} value={v.description ?? ""} onChange={(e) => setV({ ...v, description: e.target.value })}
                  placeholder="Описание — увидят при выборе размера" />
        <div className="flex items-center gap-3">
          {v.image_url && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={v.image_url} alt="" className="h-16 w-16 rounded-lg object-contain bg-white" />
          )}
          <label className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm cursor-pointer">
            <Upload size={14} /> {v.image_url ? "Сменить фото" : "Фото"}
            <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--text)]">
          <span>Не больше</span>
          <input type="number" min={0} className="w-16 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1.5"
                 value={v.limit_qty ?? 0} onChange={(e) => setV({ ...v, limit_qty: Number(e.target.value) || null })} />
          <span>шт. на человека за</span>
          <input type="number" min={1} className="w-16 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1.5"
                 value={v.limit_months ?? 6} onChange={(e) => setV({ ...v, limit_months: Number(e.target.value) || 6 })} />
          <span>мес.</span>
          <span className="text-xs text-[var(--text-subtle)]">(0 — без лимита)</span>
        </div>
        <div className="rounded-xl border border-[var(--border)] overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface-2)] text-[var(--text-muted)] text-left">
              <tr><th className="px-3 py-2">Размер</th><th className="px-3 py-2">Остаток</th><th className="px-3 py-2">Статус</th></tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.id} className="border-t border-[var(--border)]">
                  <td className="px-3 py-1.5">
                    <input className="w-full bg-transparent" value={g.variant ?? ""} onChange={(e) => setRow(g.id, { variant: e.target.value })} />
                  </td>
                  <td className="px-3 py-1.5">
                    <input type="number" min={0} placeholder="не задан"
                           className="w-24 rounded bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1"
                           value={g.stock ?? ""} onChange={(e) => setRow(g.id, { stock: e.target.value === "" ? null : Math.max(0, Number(e.target.value)) })} />
                  </td>
                  <td className="px-3 py-1.5">
                    <select className="rounded bg-[var(--surface-2)] border border-[var(--border)] px-2 py-1"
                            value={g.status} onChange={(e) => setRow(g.id, { status: e.target.value as GiftT["status"] })}>
                      {Object.entries(GS).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="text-[11px] text-[var(--text-subtle)]">Пустой остаток — без ограничения. 0 — «нет в наличии», размер виден, но заказать нельзя.</div>
        {err && <div className="text-sm text-red-400">{err}</div>}
        <div className="flex gap-2 pt-2">
          <button onClick={() => void save()} disabled={busy} className="rounded-lg bg-indigo-500 text-white px-4 py-2 text-sm disabled:opacity-50">{busy ? "Сохраняем…" : "Сохранить"}</button>
          <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)]">Закрыть</button>
        </div>
      </div>
    </div>
  );
}
