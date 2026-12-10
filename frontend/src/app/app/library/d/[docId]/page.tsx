"use client";

import { useParams } from "next/navigation";
import { DocView } from "@/components/lms/DocsBrowser";

export default function LibraryDocPage() {
  const { docId } = useParams<{ docId: string }>();
  return <DocView docId={Number(docId)} base="/app/library" />;
}
