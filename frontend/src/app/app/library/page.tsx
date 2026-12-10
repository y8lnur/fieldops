"use client";

import { DocsBrowser } from "@/components/lms/DocsBrowser";

/** Документы для RM/BA/тренеров — только чтение (редакторы правят в /app/docs). */
export default function LibraryPage() {
  return <DocsBrowser folderId={null} base="/app/library" />;
}
