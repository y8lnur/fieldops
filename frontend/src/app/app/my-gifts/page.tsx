"use client";

import Link from "next/link";
import { ClipboardList } from "lucide-react";
import PromoterGiftsPage from "@/app/promoter/gifts/page";
import { MyTabs } from "@/components/lms/MyTabs";
import { isLmsStaff, useAuth } from "@/lib/auth";

/** Подарки сотрудника: свой заказ (как у промоутера) + вход в заказы промоутеров. */
export default function MyGiftsPage() {
  const { user } = useAuth();
  return (
    <div className="space-y-2">
      <MyTabs />
      {(user?.role === "admin" || isLmsStaff(user)) && (
        <div className="max-w-2xl mx-auto px-4">
          <Link href="/app/gifts"
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--text)] hover:bg-[var(--surface-2)]">
            <ClipboardList size={16} className="text-indigo-400" />
            Заказы промоутеров
            <span className="ml-auto text-[var(--text-subtle)]">→</span>
          </Link>
        </div>
      )}
      <PromoterGiftsPage />
    </div>
  );
}
