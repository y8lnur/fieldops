import { usePathname } from "next/navigation";

/** Курс проходит промоутер (/promoter/learn) или сотрудник (/app/my-courses). */
export function useLearnBase(): string {
  return usePathname()?.startsWith("/app/") ? "/app/my-courses" : "/promoter/learn";
}
