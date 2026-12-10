"use client";

import { PhoneCompare } from "@/components/PhoneCompare";
import { canManageContent, useAuth } from "@/lib/auth";

/** Сравнение смартфонов: ведущие обучение правят, остальные сотрудники смотрят. */
export default function ComparePage() {
  const { user } = useAuth();
  return <div className="max-w-6xl"><PhoneCompare manage={canManageContent(user)} /></div>;
}
