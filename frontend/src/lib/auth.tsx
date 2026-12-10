"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { api, ApiError } from "@/lib/api";

export type User = {
  id: number;
  email: string | null;
  phone: string | null;
  full_name: string | null;
  role: "admin" | "manager" | "promoter";
  is_active: boolean;
  channels: string[];
  regions: string[];
  cities: string[];
  can_edit_promoter_status: boolean;
  can_edit_ihs: boolean;
  can_manage_promoters: boolean;
  can_fill_ba_report: boolean;
  can_edit_ir_outlets: boolean;
  can_view_kpi_achievement?: boolean;
  can_manage_content?: boolean;
  can_manage_posm?: boolean;
  can_manage_docs?: boolean;
  limited_access?: boolean;
  can_review_checkins?: boolean;
  position?: string | null; // RM | BA | TRAINER | KAM
  checkin_regions?: string | null;
  ba_city: string | null;
  avatar_url?: string | null;
};

// Управленческая часть чекинов (список отметок + «Мой чекин») — всем admin и
// manager (с 14 окт 2026; данные режет скоуп на бэкенде). Синхронно с
// backend app/auth/deps.py is_checkin_admin.
export function isCheckinAdmin(user: { role: string; position?: string | null } | null): boolean {
  if (user?.role === "admin") return true;
  return user?.role === "manager" && user.position !== "KAM"; // у КАМ отметок нет
}

/** Ведёт обучение (создаёт и правит курсы, задания, документы, баллы). */
export function canManageContent(user: { role: string; can_manage_content?: boolean } | null): boolean {
  return user?.role === "admin" || (user?.role === "manager" && !!user.can_manage_content);
}

/** Ведёт раздел «POSM»: ведущие обучение или manager с правом «Ведёт POSM». */
export function canManagePosm(user: { role: string; can_manage_content?: boolean; can_manage_posm?: boolean } | null): boolean {
  return canManageContent(user) || (user?.role === "manager" && !!user.can_manage_posm);
}

/** Видит «Тренинги»: ведущие обучение + RM/BA/тренеры (свои промоутеры). Синхронно с
 *  backend services/lms_core.is_lms_staff. */
export function isLmsStaff(user: { role: string; position?: string | null; can_manage_content?: boolean } | null): boolean {
  return canManageContent(user) || (user?.role === "manager" && user.position !== "KAM");
}

/** Проверка отметок («Фрод / Ок»): admin всегда, manager — с правом. */
export function canReviewCheckins(user: { role: string; can_review_checkins?: boolean; position?: string | null } | null): boolean {
  return user?.role === "admin" || (user?.role === "manager" && !!user.can_review_checkins && user.position !== "KAM");
}

type AuthContext = {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};

const Ctx = createContext<AuthContext | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const u = await api<User>("/auth/me");
      setUser(u);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setUser(null);
      } else {
        throw e;
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string): Promise<User> => {
      const u = await api<User>("/auth/login", {
        method: "POST",
        body: { email, password },
      });
      setUser(u);
      return u;
    },
    [],
  );

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" });
    setUser(null);
  }, []);

  return (
    <Ctx.Provider value={{ user, loading, login, logout, refresh }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth(): AuthContext {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth must be used inside <AuthProvider>");
  return v;
}
