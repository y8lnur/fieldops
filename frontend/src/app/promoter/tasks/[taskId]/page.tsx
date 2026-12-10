"use client";

import { useParams } from "next/navigation";
import { TaskForm } from "@/components/lms/TaskForm";

export default function PromoterTaskPage() {
  const { taskId } = useParams<{ taskId: string }>();
  return <TaskForm taskId={taskId} base="/promoter/tasks" />;
}
