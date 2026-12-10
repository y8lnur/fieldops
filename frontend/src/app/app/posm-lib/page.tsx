"use client";

import { DocsBrowser } from "@/components/lms/DocsBrowser";

export default function PosmRootPage() {
  return <DocsBrowser folderId={null} base="/app/posm-lib" space="posm" />;
}
