"use client";

import { useParams } from "next/navigation";
import { DocsBrowser } from "@/components/lms/DocsBrowser";

export default function PromoterDocsFolderPage() {
  const { folderId } = useParams<{ folderId: string }>();
  return <DocsBrowser folderId={Number(folderId)} base="/promoter/docs" />;
}
