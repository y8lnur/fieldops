"use client";

import Learn from "@/app/promoter/learn/page";
import { MyTabs } from "@/components/lms/MyTabs";

/** «Мои курсы» сотрудника — курсы «только для сотрудников» его должности. */
export default function MyCoursesPage() {
  return (
    <div className="space-y-2">
      <MyTabs />
      <div className="max-w-2xl mx-auto"><Learn /></div>
    </div>
  );
}
