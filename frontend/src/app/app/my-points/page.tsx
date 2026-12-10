"use client";

import PromoterPointsPage from "@/app/promoter/points/page";
import { MyTabs } from "@/components/lms/MyTabs";

/** «Мои баллы» для сотрудников — тот же экран, что у промоутера. */
export default function MyPointsPage() {
  return (
    <div className="space-y-2">
      <MyTabs />
      <PromoterPointsPage />
    </div>
  );
}
