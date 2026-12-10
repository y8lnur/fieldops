"use client";

import { useParams } from "next/navigation";
import { DocView } from "@/components/lms/DocsBrowser";

export default function PosmDocPage() {
  const { docId } = useParams<{ docId: string }>();
  return <DocView docId={Number(docId)} base="/promoter/posm" />;
}
