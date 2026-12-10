"use client";

import { DocsBrowser } from "@/components/lms/DocsBrowser";
import { ShowcaseShopQr } from "@/components/ShowcaseShopQr";

export default function ApkRootPage() {
  return (
    <div className="space-y-4">
      <ShowcaseShopQr />
      <DocsBrowser folderId={null} base="/promoter/apk" space="apk" />
    </div>
  );
}
