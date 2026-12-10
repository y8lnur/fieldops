"use client";

import { TaskList } from "@/components/lms/TaskList";

/** Задания для сотрудников (RM/BA…): фотоотчёты магазинов и т.п. */
export default function MyTasksPage() {
  return (
    <div className="space-y-2">
      <h1 className="text-xl font-semibold text-[var(--text)] max-w-2xl mx-auto px-4">Мои задания</h1>
      <TaskList base="/app/my-tasks" />
    </div>
  );
}
