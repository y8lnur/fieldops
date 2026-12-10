"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function PromoterIndexPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/promoter/feed");
  }, [router]);
  return null;
}
