"use client";

import { useEffect, useState } from "react";
import { MonitorSmartphone, QrCode } from "lucide-react";
import { api } from "@/lib/api";

type MyShop = { id: number; name: string; channel: string; city: string | null; code: string; devices: number };

/**
 * Промоутер привязывает демо-телефоны своего магазина к «Витрине»: показывает
 * QR магазина со своего телефона, демо-телефон сканирует его в приложении.
 * Тексты — отдельными узлами (казахский перевод по точной строке, lib/kk.ts).
 */
export function ShowcaseShopQr() {
  const [shops, setShops] = useState<MyShop[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    api<MyShop[]>("/api/showcase/my-shops").then(setShops).catch(() => setShops([]));
  }, []);
  if (shops === null) return null;

  return (
    <div className="rounded-2xl border border-indigo-400/40 bg-indigo-500/5 p-4 space-y-3">
      <div className="flex items-center gap-2 text-[var(--text)] font-semibold">
        <MonitorSmartphone size={18} className="text-indigo-400" />
        <span>Витрина NOVA: привязать демо-телефон</span>
      </div>
      {shops.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">Вы не привязаны к магазину. Обратитесь к своему РМ.</p>
      ) : (
        <>
          <ol className="list-decimal pl-5 space-y-1 text-sm text-[var(--text-muted)]">
            <li>Скачайте на демо-телефон приложение «Витрина NOVA» — его QR в списке ниже.</li>
            <li>В приложении нажмите «Привязать» и наведите камеру на QR вашего магазина.</li>
            <li>Один QR подходит для всех демо-телефонов магазина.</li>
          </ol>
          {shops.map((s) => (
            <div key={s.id} className="rounded-xl bg-[var(--surface)] border border-[var(--border)] p-3 space-y-2">
              <div className="text-sm text-[var(--text)]">
                <span className="font-medium">{s.channel}</span> {s.name}
              </div>
              <div className="text-xs text-[var(--text-subtle)]">
                <span>Привязано телефонов:</span> <span>{s.devices}</span>
              </div>
              {open === s.id ? (
                <div className="flex flex-col items-center gap-2 pt-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/showcase/my-shops/${s.id}/qr.svg`} alt="QR" className="w-64 h-64 bg-white rounded-lg p-2" />
                  <div className="text-xs text-[var(--text-subtle)]">Если камера не читает — код вручную:</div>
                  <div className="font-mono text-sm text-[var(--text)] select-all break-all text-center">{s.code}</div>
                  <button onClick={() => setOpen(null)} className="text-sm text-[var(--text-muted)] py-1">Скрыть</button>
                </div>
              ) : (
                <button onClick={() => setOpen(s.id)}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-500 text-white py-2.5 text-sm font-medium">
                  <QrCode size={16} /> <span>Показать QR магазина</span>
                </button>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
