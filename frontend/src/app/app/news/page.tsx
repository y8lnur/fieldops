"use client";

import { FeedList } from "@/components/lms/FeedList";

/** Все новости для сотрудников — та же лента, что у промоутеров (без смены и плана промоутера). */
export default function NewsPage() {
  return (
    <div className="max-w-2xl mx-auto">
      <FeedList />
    </div>
  );
}
