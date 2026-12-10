"use client";

import { initials } from "@/components/AvatarEdit";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Brain, CalendarClock,
  Camera,
  ClipboardList,
  FolderOpen,
  Gift,
  Megaphone,
  QrCode,
  Smartphone,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  Moon,
  MoreHorizontal,
  Star,
  Sun,
  Target,
  X,
} from "lucide-react";
import { api, apiForm } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useScrollLock } from "@/lib/useScrollLock";
import { KkTranslator, LangSwitch } from "@/lib/lang";
import { useTheme } from "@/lib/theme";

type Badges = { feed: number; tasks: number; courses: number };
type NavItem = { href: string; label: string; icon: typeof MapPin; badge?: keyof Badges };

// Меню-шторка по группам; badge — какой счётчик показывать у пункта.
const GROUPS: { title: string; items: NavItem[] }[] = [
  { title: "Работа", items: [
    { href: "/promoter/feed", label: "Главная", icon: LayoutDashboard, badge: "feed" },
    { href: "/promoter/checkin", label: "Чекин", icon: MapPin },
    { href: "/promoter/me", label: "Выполнение", icon: Target },
    { href: "/promoter/requests", label: "Мой график и заявки", icon: CalendarClock },
  ] },
  { title: "Обучение", items: [
    { href: "/promoter/learn", label: "Курсы", icon: GraduationCap, badge: "courses" },
    { href: "/promoter/tasks", label: "Задания", icon: ClipboardList, badge: "tasks" },
    { href: "/promoter/quiz", label: "Викторина дня", icon: Brain },
  ] },
  { title: "Материалы", items: [
    { href: "/promoter/docs", label: "Документы", icon: FolderOpen },
    { href: "/promoter/posm", label: "POSM", icon: Megaphone },
    { href: "/promoter/apk", label: "APK (Демо-ролики)", icon: QrCode },
    { href: "/promoter/compare", label: "Сравнение смартфонов", icon: Smartphone },
  ] },
  { title: "Награды", items: [
    { href: "/promoter/points", label: "Мои баллы", icon: Star },
    { href: "/promoter/gifts", label: "Подарки", icon: Gift },
  ] },
];
const NAV: NavItem[] = GROUPS.flatMap((g) => g.items);

// Нижняя панель — самое частое; остальное — «Ещё» (шторка).
const TABS: NavItem[] = [
  { href: "/promoter/feed", label: "Главная", icon: LayoutDashboard, badge: "feed" },
  { href: "/promoter/checkin", label: "Чекин", icon: MapPin },
  { href: "/promoter/learn", label: "Курсы", icon: GraduationCap, badge: "courses" },
  { href: "/promoter/tasks", label: "Задания", icon: ClipboardList, badge: "tasks" },
];
// Страницы с собственной кнопкой внизу экрана — панель скрываем, чтобы не перекрывать.
const NO_TABBAR = [/^\/promoter\/learn\/lesson\//, /^\/promoter\/tasks\/\d+/];


/**
 * Layout роли `promoter`: слим-шапка (гамбургер + название) и выезжающая слева
 * меню-шторка (как в мобильных LMS): профиль сверху, пункты с иконками,
 * тема и «Выйти» внизу. Никаких ссылок на /app.
 */
export default function PromoterLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout, refresh } = useAuth();
  const [avatarBusy, setAvatarBusy] = useState(false);
  async function uploadAvatar(f: File) {
    setAvatarBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      await apiForm("/api/lms/avatar", fd);
      await refresh();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setAvatarBusy(false);
    }
  }
  const { theme, toggle: toggleTheme } = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  useScrollLock(menuOpen); // меню открыто — фон не прокручивается

  useEffect(() => {
    if (loading) return;
    if (!user) {
      const next = encodeURIComponent(pathname || "/promoter/feed");
      router.replace(`/login?next=${next}`);
      return;
    }
    // Только промоутеры пускаются — остальные едут в /app
    if (user.role !== "promoter") {
      router.replace("/app");
    }
  }, [user, loading, pathname, router]);

  // Счётчики дел: непрочитанные новости, несданные задания, непройденные курсы.
  // Обновляем при смене страницы и после отметки «прочитано».
  const [badges, setBadges] = useState<Badges>({ feed: 0, tasks: 0, courses: 0 });
  useEffect(() => {
    if (!user || user.role !== "promoter") return;
    const load = () =>
      api<Badges>("/api/lms/me/badges").then(setBadges).catch(() => {});
    load();
    window.addEventListener("lms-feed-read", load);
    return () => window.removeEventListener("lms-feed-read", load);
  }, [user, pathname]);
  const anyBadge = badges.feed + badges.tasks + badges.courses;

  // Закрывать шторку при смене страницы и по Escape.
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  if (loading || !user) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-[var(--text-subtle)]">
        Loading...
      </div>
    );
  }

  if (user.role !== "promoter") return null;

  const title =
    NAV.find((t) => pathname === t.href || pathname.startsWith(t.href + "/"))?.label ??
    "FieldOps";
  const showTabs = !NO_TABBAR.some((re) => re.test(pathname));

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <KkTranslator />
      <header className="sticky top-0 z-30 bg-[var(--bg-elevated)] border-b border-[var(--border)] backdrop-blur-md"
              style={{ paddingTop: "env(safe-area-inset-top)" }}>
        <div className="max-w-2xl mx-auto px-2 py-2 flex items-center gap-1">
          <button
            onClick={() => setMenuOpen(true)}
            className="relative p-2 rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-3)] hover:text-[var(--text)] transition"
            aria-label="Меню"
          >
            <Menu size={20} />
            {anyBadge > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-rose-500" />
            )}
          </button>
          <div className="flex-1 text-center text-sm font-semibold tracking-tight text-[var(--text)]">
            {title}
          </div>
          {/* симметрия с гамбургером, чтобы заголовок был по центру */}
          {user.avatar_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={user.avatar_url} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" />
          ) : (
            <div className="w-9 h-9 rounded-full bg-indigo-500/15 text-indigo-400 flex items-center justify-center text-xs font-bold shrink-0">
              {initials(user.full_name)}
            </div>
          )}
        </div>
      </header>

      {/* ── Меню-шторка ── */}
      {/* Оверлей */}
      <div
        onClick={() => setMenuOpen(false)}
        className={`fixed inset-x-0 top-0 h-[100lvh] z-40 bg-black/50 backdrop-blur-[2px] transition-opacity duration-200 ${
          menuOpen ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      />
      {/* Панель */}
      <aside
        className={`fixed top-0 h-[100lvh] left-0 z-50 w-[300px] max-w-[85vw] bg-[var(--surface)] border-r border-[var(--border)] flex flex-col transition-transform duration-200 ${
          menuOpen ? "translate-x-0" : "-translate-x-full"
        }`}
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 100lvh - 100dvh)" }}
      >
        {/* Профиль */}
        <div className="relative bg-[#101014] text-white px-5 pb-5" style={{ paddingTop: "calc(1.5rem + env(safe-area-inset-top))" }}>
          <button
            onClick={() => setMenuOpen(false)}
            className="absolute right-3 p-1.5 rounded-md text-white/60 hover:text-white hover:bg-white/10"
            style={{ top: "calc(0.75rem + env(safe-area-inset-top))" }}
            aria-label="Закрыть"
          >
            <X size={18} />
          </button>
          {/* Нажать на кружок — загрузить своё фото (оно же — в поздравлении с ДР) */}
          <label className="relative block w-14 h-14 mb-3 cursor-pointer" title="Сменить фото">
            {user.avatar_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={user.avatar_url} alt="" className="w-14 h-14 rounded-full object-cover" />
            ) : (
              <div className="w-14 h-14 rounded-full bg-indigo-500 flex items-center justify-center text-lg font-bold">
                {initials(user.full_name)}
              </div>
            )}
            <span className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-white text-black flex items-center justify-center">
              <Camera size={11} />
            </span>
            {avatarBusy && <span className="absolute inset-0 rounded-full bg-black/50" />}
            <input type="file" accept="image/*" className="hidden" disabled={avatarBusy}
                   onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadAvatar(f); }} />
          </label>
          {!user.avatar_url && <div className="text-[11px] text-white/50 -mt-1 mb-2">Нажмите на кружок, чтобы добавить фото</div>}
          <div className="text-base font-semibold leading-tight">
            {user.full_name ?? "Промоутер"}
          </div>
          <div className="text-xs text-white/60 mt-0.5">
            {user.phone ?? user.email ?? ""}
          </div>
        </div>

        {/* Пункты — по группам */}
        <nav className="flex-1 overflow-y-auto overscroll-contain py-1">
          {GROUPS.map((g) => (
            <div key={g.title} className="py-1">
              <div className="px-5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]">{g.title}</div>
              {g.items.map((t) => {
                const n = t.badge ? badges[t.badge] : 0;
                const active = pathname === t.href || pathname.startsWith(t.href + "/");
                const Icon = t.icon;
                return (
                  <Link
                    key={t.href}
                    href={t.href}
                    className={`flex items-center gap-3.5 px-5 py-2.5 text-[15px] transition relative ${
                      active
                        ? "bg-[var(--surface-2)] text-[var(--text)] font-medium"
                        : "text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
                    }`}
                  >
                    {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r bg-indigo-500" />}
                    <Icon size={19} className={active ? "text-indigo-400" : ""} />
                    <span className="flex-1">{t.label}</span>
                    {n > 0 && (
                      <span className="rounded-full bg-rose-500 text-white text-[11px] font-semibold px-2 py-0.5">
                        {n > 99 ? "99+" : n}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Низ: язык, тема, выйти */}
        <div className="border-t border-[var(--border)]">
          <div className="px-5 pt-3 pb-1">
            <LangSwitch />
          </div>
          <button
            onClick={toggleTheme}
            className="w-full flex items-center gap-3.5 px-5 py-3 text-[15px] text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] transition"
          >
            {theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
            {theme === "dark" ? "Светлая тема" : "Тёмная тема"}
          </button>
          <button
            onClick={() => {
              void logout().then(() => router.replace("/login"));
            }}
            className="w-full flex items-center gap-3.5 px-5 py-3 text-[15px] text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] transition"
          >
            <LogOut size={19} />
            <span className="flex-1 text-left">Выйти</span>
            <span className="text-[11px] text-[var(--text-subtle)]">FieldOps</span>
          </button>
        </div>
      </aside>

      <main className="flex-1 overflow-auto">
        <div className="max-w-2xl mx-auto px-4 py-5"
             style={showTabs ? { paddingBottom: "calc(6rem + env(safe-area-inset-bottom))" } : { paddingBottom: "calc(1.25rem + env(safe-area-inset-bottom))" }}>
          {children}
        </div>
      </main>

      {/* ── Нижняя панель: главное — под пальцем ── */}
      {showTabs && (
        <nav className="fixed inset-x-0 z-30 bg-[var(--bg-elevated)]/95 backdrop-blur-md border-t border-[var(--border)]"
             style={{ bottom: 0, paddingBottom: "max(6px, env(safe-area-inset-bottom))",
                      paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }}>
          <div className="max-w-2xl mx-auto grid grid-cols-5">
            {TABS.map((t) => {
              const active = pathname === t.href || pathname.startsWith(t.href + "/");
              const n = t.badge ? badges[t.badge] : 0;
              const Icon = t.icon;
              return (
                <Link key={t.href} href={t.href}
                      className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] ${active ? "text-indigo-400 font-medium" : "text-[var(--text-muted)]"}`}>
                  <span className="relative">
                    <Icon size={22} />
                    {n > 0 && (
                      <span className="absolute -top-1.5 -right-2.5 min-w-[18px] h-[18px] rounded-full bg-rose-500 text-white text-[10px] font-semibold flex items-center justify-center px-1">
                        {n > 9 ? "9+" : n}
                      </span>
                    )}
                  </span>
                  {t.label}
                </Link>
              );
            })}
            <button onClick={() => setMenuOpen(true)}
                    className="flex flex-col items-center gap-0.5 py-2 text-[11px] text-[var(--text-muted)]">
              <MoreHorizontal size={22} />
              Ещё
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}
