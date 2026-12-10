"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Camera, BarChart3,
  Banknote,
  Building2,
  ChevronRight,
  FolderOpen,
  ClipboardCheck,
  Brain,
  ClipboardList,
  LayoutDashboard,
  Coins,
  Inbox,
  LogOut,
  GraduationCap,
  KeyRound,
  Newspaper,
  Map,
  MapPin,
  MapPinned,
  Menu,
  Search,
  Smartphone,
  Moon,
  NotebookPen,
  Percent,
  Activity,
  PackageCheck,
  PackageSearch,
  UsersRound,
  Star,
  Store,
  Sun,
  Tag,
  Target,
  TrendingUp,
  Upload,
  UserCog,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { canManageContent, canManagePosm, isCheckinAdmin, isLmsStaff, useAuth } from "@/lib/auth";
import { useScrollLock } from "@/lib/useScrollLock";
import { KkTranslator, LangSwitch } from "@/lib/lang";
import { AvatarEdit } from "@/components/AvatarEdit";
import { useTheme } from "@/lib/theme";
import { splitName } from "@/lib/names";

/** also — другие адреса, на которых пункт подсвечен (вкладки одной страницы);
 *  tabs — вкладки раздела: один пункт меню, над страницей полоса вкладок
 *  (страницы и адреса остаются свои, layout рисует переключатель сам);
 *  more — редкий пункт: прячется под «Ещё» внутри группы. */
type Tab = { href: string; label: string };
type NavItem = { href: string; label: string; icon: LucideIcon; also?: string[]; tabs?: Tab[]; more?: boolean };

/** Пункт меню с вкладками: href — первая вкладка. */
function tabbed(label: string, icon: LucideIcon, tabs: Tab[]): NavItem {
  return { href: tabs[0].href, label, icon, tabs };
}
type Section = "bi" | "field" | "learn";
/** common — группа видна во всех разделах (внизу меню). */
type NavGroup = { key: string; label: string; section: Section | "common"; items: NavItem[] };

/** Три части приложения. Адреса страниц не меняются — переключатель только
 *  выбирает, какие группы меню показать; раздел страницы определяется по меню. */
const SECTIONS: { key: Section; label: string; home: NavItem }[] = [
  { key: "bi", label: "BI", home: { href: "/app", label: "Главная", icon: LayoutDashboard } },
  { key: "field", label: "Отметки", home: { href: "/app/admin/checkins", label: "Проверка отметок", icon: MapPin } },
  { key: "learn", label: "Академия", home: { href: "/app/learning", label: "Курсы", icon: GraduationCap } },
];

const NAV_STATE_KEY = "nova-nav-groups";
const SECTION_KEY = "nova-nav-section";

const ROLE_LABEL: Record<string, string> = {
  admin: "Администратор",
  manager: "Менеджер",
  promoter: "Промоутер",
};

/** Меню собирается под права юзера: пустые группы просто не рисуются.
 *  Табель (/app/timesheets) намеренно вне меню с 7 июля 2026 — жив по прямой
 *  ссылке, вернуть при постройке дашборда посещаемости. */
function buildGroups(user: {
  role: string;
  email: string | null;
  can_edit_promoter_status: boolean;
  can_edit_ihs: boolean;
  can_manage_promoters: boolean;
  can_fill_ba_report: boolean;
  can_edit_ir_outlets: boolean;
  can_view_kpi_achievement?: boolean;
  can_manage_content?: boolean;
  can_manage_docs?: boolean;
  limited_access?: boolean;
  can_review_checkins?: boolean;
  position?: string | null;
}): NavGroup[] {
  const admin = user.role === "admin";
  // Ограниченный доступ: только проверка отметок и документы (остальное закрыто и на сервере).
  if (user.limited_access && !admin) {
    const only: NavGroup[] = [
      { key: "checkins", label: "Отметки", section: "field",
        items: user.can_review_checkins ? [{ href: "/app/admin/checkins", label: "Проверка отметок", icon: MapPin }] : [] },
      { key: "learning", label: "Академия", section: "learn",
        items: user.can_manage_docs ? [{ href: "/app/docs", label: "Документы", icon: FolderOpen }] : [] },
    ];
    return only.filter((g) => g.items.length > 0);
  }
  // «Моё обучение» — свои курсы, баллы и подарки (вкладки); «Мои задания» —
  // отдельным пунктом (фотоотчёты магазинов — частая работа РМ/БА): admin и все с должностью
  const myTasks: NavItem[] = admin || user.position
    ? [{ href: "/app/my-tasks", label: "Мои задания", icon: Camera },
       { href: "/app/my-courses", label: "Моё обучение", icon: GraduationCap,
         also: ["/app/my-points", "/app/my-gifts"] }] : [];
  const groups: NavGroup[] = [
    // ── BI ──
    {
      key: "analytics",
      label: "Аналитика",
      section: "bi",
      items: [
        { href: "/app/regions", label: "Regions / PSI", icon: Map },
        { href: "/app/ihs", label: "In-house-share", icon: BarChart3 },
        { href: "/app/productivity", label: "Productivity", icon: TrendingUp },
        { href: "/app/coverage", label: "Coverage", icon: PackageCheck },
        { href: "/app/promoter-coverage", label: "Покрытие промоутерами", icon: UsersRound },
        // Выполнение KPI — админам и тем, кому выдан доступ в админке пользователей.
        ...(admin || user.can_view_kpi_achievement ||
          (user.role === "manager" && (!user.position || user.position === "RM" || user.position === "BA"))
          ? [{ href: "/app/kpi-achievement", label: "Выполнение KPI", icon: Target }]
          : []),
      ],
    },
    {
      key: "bi-input",
      label: "Ввод данных",
      section: "bi",
      items: [
        ...(admin || user.can_fill_ba_report
          ? [{ href: "/app/ba-report", label: "Отчёт BA", icon: NotebookPen }]
          : []),
        ...(admin || user.can_edit_ir_outlets
          ? [{ href: "/app/ir-outlets", label: "Независимая розница", icon: Store }]
          : []),
        ...(admin || user.can_edit_promoter_status
          ? [{ href: "/app/prom-editor", label: "Заполнить статусы", icon: ClipboardList }]
          : []),
        ...(admin || user.can_edit_ihs
          ? [{ href: "/app/ihs-editor", label: "IHS вручную", icon: Percent }]
          : []),
        // «Витринный» план для промоутеров — админ и RM/BA (свои магазины).
        ...(admin || (user.role === "manager" && (!user.position || user.position === "RM" || user.position === "BA"))
          ? [{ href: "/app/promoter-targets", label: "Таргеты для промоутеров", icon: Target }]
          : []),
      ],
    },
    {
      key: "bonus",
      label: "Бонусы",
      section: "bi",
      items: admin
        ? [
            { href: "/app/admin/bonus-grids", label: "Бонусные сетки", icon: Coins },
            { href: "/app/admin/promoter-bonuses", label: "Бонусы промоутеров", icon: Banknote },
          ]
        : [],
    },
    {
      key: "data",
      label: "Данные",
      section: "bi",
      items: admin
        ? [
            { href: "/app/admin/etl-uploads", label: "Загрузка данных", icon: Upload },
            tabbed("Справочники", PackageSearch, [
              { href: "/app/admin/devices", label: "Модели" },
              { href: "/app/admin/shop-aliases", label: "Названия магазинов" },
            ]),
            { href: "/app/admin/ir-leads", label: "Заявки IR", icon: Inbox },
            { href: "/app/admin/mechta", label: "Мечта", icon: Store, more: true },
          ]
        : [],
    },
    // ── Отметки ──
    {
      key: "checkins",
      label: "Отметки",
      section: "field",
      // Чекины — admin/manager кроме KAM (данные режет скоуп), проверка — по праву.
      items: isCheckinAdmin(user)
        ? [
            { href: "/app/admin/checkins", label: "Проверка отметок", icon: MapPin },
            { href: "/app/checkin", label: "Мой чекин", icon: MapPinned },
            ...(admin ? [{ href: "/app/admin/shops", label: "Магазины", icon: Store }] : []),
          ]
        : [],
    },
    {
      key: "team",
      label: "Команда",
      section: "field",
      items: [
        ...(admin || user.can_manage_promoters
          ? [{ href: "/app/promoter-mgmt", label: "Промоутеры", icon: UserCog }]
          : []),
        // Заявки: админы заводят и согласуют, РМ — согласуют заявки своих промоутеров.
        ...(admin || (user.role === "manager" && (!user.position || user.position === "RM"))
          ? [{ href: "/app/crm", label: "Заявки", icon: ClipboardCheck }]
          : []),
        // БА: свои отпуска / БС / больничные (согласуют РМ региона → руководство).
        ...(user.role === "manager" && user.position === "BA"
          ? [{ href: "/app/my-requests", label: "Мои заявки", icon: ClipboardCheck }]
          : []),
      ],
    },
    // ── Академия ── (курсы, задания, документы, баллы, лента)
    {
      key: "learning",
      label: "Академия",
      section: "learn",
      // Ведущие обучение — редакторы; RM/BA/тренеры — отчёты и проверка своих.
      items: canManageContent(user)
        ? [
            ...myTasks,
            { href: "/app/learning", label: "Курсы", icon: GraduationCap },
            { href: "/app/tasks", label: "Задания", icon: ClipboardList },
            tabbed("Викторина дня", Brain, [
              { href: "/app/quiz", label: "Вопросы" },
              { href: "/app/quiz-report", label: "Отчёт" },
            ]),
            tabbed("Материалы", FolderOpen, [
              { href: "/app/docs", label: "Документы" },
              { href: "/app/posm", label: "POSM" },
              { href: "/app/apk", label: "APK (Демо-ролики)" },
              { href: "/app/showcase", label: "Витрина" },
            ]),
            { href: "/app/compare", label: "Сравнение смартфонов", icon: Smartphone },
            tabbed("Баллы и подарки", Star, [
              { href: "/app/points", label: "Баллы" },
              { href: "/app/gifts", label: "Подарки" },
            ]),
            tabbed("Лента", Newspaper, [
              { href: "/app/feed", label: "Лента" },
              { href: "/app/banners", label: "Баннеры" },
            ]),
          ]
        : isLmsStaff(user)
          ? [
              // RM/BA: только своё обучение («Мои курсы/задания»); отчёты по промоутерам — у ведущих обучение
              ...myTasks,
              // Ответы на задания — свои и подопечных (RM: BA + промоутеры, BA: промоутеры)
              { href: "/app/tasks", label: "Задания команды", icon: ClipboardList },
              tabbed("Материалы", FolderOpen, [
                { href: user.can_manage_docs ? "/app/docs" : "/app/library", label: "Документы" },
                { href: canManagePosm(user) ? "/app/posm" : "/app/posm-lib", label: "POSM" },
                { href: "/app/apk-lib", label: "APK (Демо-ролики)" },
              ]),
              // тренеры — отчёт по викторине своих промоутеров (вопросы ведут только ведущие обучение)
              ...(user.position === "TRAINER" ? [{ href: "/app/quiz-report", label: "Викторина дня", icon: Brain }] : []),
              { href: "/app/compare", label: "Сравнение смартфонов", icon: Smartphone },
              // подарки — во вкладке «Моё обучение → Подарки», лента — на главной
            ]
          : [],
    },
    // ── Общее ──
    {
      key: "admin",
      label: "Админ",
      section: "common",
      items: admin
        ? [
            { href: "/app/admin/users", label: "Пользователи", icon: Users },
            { href: "/app/admin/access", label: "Доступы", icon: KeyRound },
            { href: "/app/admin/activity", label: "Активность", icon: Activity },
          ]
        : [],
    },
  ];
  return groups.filter((g) => g.items.length > 0);
}

/** Точное совпадение или вложенный путь. Проверка по границе сегмента, иначе
 *  /app/ihs подсвечивался бы и на /app/ihs-editor. */
function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function itemActive(pathname: string, item: NavItem): boolean {
  return [item.href, ...(item.also ?? []), ...(item.tabs ?? []).map((t) => t.href)].some((h) => isActive(pathname, h));
}

/** Полоса вкладок над страницей, если открыт пункт меню с вкладками. */
function SectionTabs({ item, pathname }: { item: NavItem; pathname: string }) {
  const tabs = item.tabs ?? [];
  return (
    <div className="mb-5 flex">
      <div className="flex gap-1 rounded-xl bg-[var(--surface-2)] p-1 text-sm overflow-x-auto max-w-full">
        {tabs.map((t) => {
          const on = isActive(pathname, t.href);
          return (
            <Link key={t.href} href={t.href}
                  className={`whitespace-nowrap rounded-lg px-3 py-1.5 transition ${
                    on ? "bg-[var(--bg-elevated)] text-[var(--text)] font-medium shadow-sm" : "text-[var(--text-muted)] hover:text-[var(--text)]"}`}>
              {t.label}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout, refresh } = useAuth();
  const { theme, toggle: toggleTheme } = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);
  useScrollLock(navOpen); // меню открыто — фон не прокручивается
  const [query, setQuery] = useState("");
  // Свёрнутость групп меню. Ключа нет = решает страница (открыта та группа, в
  // которой мы сейчас); как только юзер сам свернул/развернул — помним выбор.
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    if (typeof window === "undefined") return {};
    try {
      return JSON.parse(window.localStorage.getItem(NAV_STATE_KEY) ?? "{}");
    } catch {
      return {};
    }
  });

  const toggleGroup = (key: string, open: boolean) => {
    setOpenGroups((prev) => {
      const next = { ...prev, [key]: open };
      try {
        window.localStorage.setItem(NAV_STATE_KEY, JSON.stringify(next));
      } catch {
        /* приватный режим или переполнение — не критично, забудем после сессии */
      }
      return next;
    });
  };

  useEffect(() => {
    if (loading) return;
    if (!user) {
      const next = encodeURIComponent(pathname || "/app");
      router.replace(`/login?next=${next}`);
      return;
    }
    // Промоутерам недоступны admin/manager страницы — отправляем их в свой layout.
    if (user.role === "promoter") {
      router.replace("/promoter/feed");
    }
  }, [user, loading, pathname, router]);

  // Закрываем мобильный drawer и сбрасываем поиск при смене страницы
  useEffect(() => {
    setNavOpen(false);
    setQuery("");
    setPeek(null);
  }, [pathname]);

  // Esc закрывает drawer
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setNavOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);

  const groups = useMemo(() => (user ? buildGroups(user) : []), [user]);
  // Открыт пункт меню с несколькими вкладками — рисуем над страницей переключатель.
  const tabItem = useMemo(
    () => groups.flatMap((g) => g.items).find((i) => (i.tabs?.length ?? 0) > 1 && itemActive(pathname, i)),
    [groups, pathname],
  );
  // Ограниченный доступ: со страницы вне разрешённых (в т.ч. главной) — в свой раздел.
  useEffect(() => {
    if (!user?.limited_access || user.role === "admin") return;
    const items = groups.flatMap((g) => g.items);
    if (items.length && !items.some((i) => itemActive(pathname, i))) router.replace(items[0].href);
  }, [user, groups, pathname, router]);
  // Разделы, в которых у юзера есть хоть один пункт (BI — всегда: там главная).
  const sections = useMemo(
    () => SECTIONS.filter((s) => (s.key === "bi" && !user?.limited_access) || groups.some((g) => g.section === s.key)),
    [groups],
  );
  // Раздел текущей страницы — по меню; страницы вне меню наследуют выбранный.
  const pathSection = useMemo<Section | null>(() => {
    if (pathname === "/app") return "bi";
    const g = groups.find((g) => g.section !== "common" && g.items.some((i) => itemActive(pathname, i)));
    return g ? (g.section as Section) : null;
  }, [groups, pathname]);
  const [chosen, setChosen] = useState<Section | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      return (window.localStorage.getItem(SECTION_KEY) as Section | null) ?? null;
    } catch {
      return null;
    }
  });
  // Переключатель только показывает меню другого раздела (peek), страница не
  // меняется, пока юзер не выберет пункт; смена страницы сбрасывает peek.
  const [peek, setPeek] = useState<Section | null>(null);
  const section: Section =
    peek ?? pathSection ?? (chosen && sections.some((s) => s.key === chosen) ? chosen : "bi");
  const remember = (key: Section) => {
    setChosen(key);
    try {
      window.localStorage.setItem(SECTION_KEY, key);
    } catch {
      /* приватный режим — не критично */
    }
  };
  // Раздел открытой страницы запоминаем — для страниц вне меню и следующего входа.
  useEffect(() => {
    // /app не пишем: иначе первый вход тренера/BA не успел бы уйти в свой раздел.
    if (!pathSection || pathname === "/app") return;
    try {
      window.localStorage.setItem(SECTION_KEY, pathSection);
    } catch {
      /* не критично */
    }
  }, [pathSection, pathname]);
  // Самый первый вход (раздел ещё не запоминался): раздел по должности.
  useEffect(() => {
    if (!user || pathname !== "/app") return;
    try {
      if (window.localStorage.getItem(SECTION_KEY)) return;
    } catch {
      return;
    }
    const want: Section | null =
      user.position === "TRAINER" ? "learn" : user.position === "BA" ? "field" : null;
    const sec = want && sections.find((s) => s.key === want);
    if (sec) router.replace(sec.home.href);
  }, [user, pathname, sections, router]);
  const switchSection = (key: Section) => {
    remember(key);
    setPeek(key === pathSection ? null : key);
  };

  const q = query.trim().toLowerCase();
  const visibleGroups = useMemo(
    () =>
      q
        ? groups
            .map((g) => ({
              ...g,
              items: g.items.filter((i) => i.label.toLowerCase().includes(q)),
            }))
            .filter((g) => g.items.length > 0)
        : groups.filter((g) => g.section === section || g.section === "common"),
    [groups, q, section],
  );

  if (loading || !user) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-[var(--text-subtle)]">
        Loading...
      </div>
    );
  }

  // email у аккаунта может отсутствовать (вход по телефону) — иначе тут падало.
  const name = splitName(user.full_name);
  const displayName = name
    ? [name.first, name.last].filter(Boolean).join(" ")
    : (user.email ?? user.phone ?? "—");

  return (
    <div className="flex flex-1 min-h-0 relative">
      <KkTranslator />
      {/* Mobile top bar */}
      <div className="lg:hidden fixed top-0 inset-x-0 z-30 bg-[var(--bg-elevated)] border-b border-[var(--border)] flex items-center px-4 gap-3 backdrop-blur-md"
           style={{ paddingTop: "env(safe-area-inset-top)", height: "calc(3.5rem + env(safe-area-inset-top))" }}>
        <button
          onClick={() => setNavOpen(true)}
          className="p-1.5 -ml-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-3)]"
          aria-label="Открыть меню"
        >
          <Menu size={20} />
        </button>
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-indigo-500 text-white flex items-center justify-center text-[13px] font-bold">
            F
          </div>
          <span className="text-sm font-semibold tracking-tight">
            NOVA · {SECTIONS.find((s) => s.key === section)!.label}
          </span>
        </div>
      </div>

      {/* Backdrop for mobile drawer */}
      {navOpen && (
        <div
          className="lg:hidden fixed inset-x-0 top-0 h-[100lvh] bg-black/70 backdrop-blur-sm z-40"
          onClick={() => setNavOpen(false)}
          aria-hidden
        />
      )}

      {/* Sidebar - static on lg, drawer on smaller */}
      <aside
        className={`
          fixed lg:sticky top-0 h-[100lvh] lg:h-screen lg:self-start left-0 z-50 w-64 lg:w-60 shrink-0
          pt-[env(safe-area-inset-top)] pb-[calc(env(safe-area-inset-bottom)+100lvh-100dvh)] lg:pt-0 lg:pb-0
          border-r border-[var(--border)] bg-[var(--bg-elevated)] flex flex-col
          transform transition-transform duration-200 ease-out
          ${navOpen ? "translate-x-0" : "-translate-x-full"}
          lg:translate-x-0
        `}
      >
        <div className="px-5 py-5 border-b border-[var(--border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-indigo-500 text-white flex items-center justify-center text-[13px] font-bold">
              F
            </div>
            <div>
              <div className="text-[14px] font-semibold tracking-tight">FieldOps</div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-subtle)] mt-0.5">
                Продажи · Отметки · Академия
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={toggleTheme}
              className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-3)] hover:text-[var(--text)] transition"
              aria-label={theme === "dark" ? "Светлая тема" : "Тёмная тема"}
              title={theme === "dark" ? "Светлая тема" : "Тёмная тема"}
            >
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button
              onClick={() => setNavOpen(false)}
              className="lg:hidden p-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-3)]"
              aria-label="Закрыть меню"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {sections.length > 1 && (
          <div className="px-3 pt-3">
            <div
              className="grid rounded-lg bg-[var(--surface-2)] p-0.5 text-[13px]"
              style={{ gridTemplateColumns: `repeat(${sections.length}, 1fr)` }}
            >
              {sections.map((s) => (
                <button
                  key={s.key}
                  onClick={() => switchSection(s.key)}
                  className={`rounded-md py-1.5 font-medium transition ${
                    section === s.key
                      ? "bg-[var(--bg-elevated)] text-[var(--text)] shadow-sm"
                      : "text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="px-3 pt-3">
          <label className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm focus-within:border-indigo-400/60 transition">
            <Search size={14} className="text-[var(--text-subtle)] shrink-0" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Найти раздел…"
              className="w-full bg-transparent outline-none placeholder:text-[var(--text-subtle)] text-[var(--text)]"
            />
            {query && (
              <button onClick={() => setQuery("")} aria-label="Очистить" className="text-[var(--text-subtle)] hover:text-[var(--text)]">
                <X size={13} />
              </button>
            )}
          </label>
        </div>

        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto overscroll-contain">
          {/* Главная раздела — если её нет среди пунктов групп (у BI это /app). */}
          {!q && section === "bi" && <NavLink item={SECTIONS[0].home} pathname={pathname} />}
          {q && visibleGroups.length === 0 && (
            <div className="px-3 py-6 text-center text-sm text-[var(--text-subtle)]">
              Ничего не найдено
            </div>
          )}

          {visibleGroups.map((g) => {
            // Группа с текущей страницей раскрыта сама; ручное решение
            // пользователя (если он его принял) — важнее.
            const hasActive = g.items.some((i) => itemActive(pathname, i));
            const open = q ? true : (openGroups[g.key] ?? (hasActive || peek !== null));
            return (
              <div
                key={g.key}
                className="mt-4 first:mt-2"
              >
                <button
                  onClick={() => toggleGroup(g.key, !open)}
                  className="w-full flex items-center gap-1.5 px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-subtle)] hover:text-[var(--text)] transition"
                  aria-expanded={open}
                >
                  {g.label}
                  <ChevronRight
                    size={13}
                    className={`transition-transform ${open ? "rotate-90" : ""} ${open ? "ml-auto" : ""}`}
                  />
                  {!open && (
                    <span className="ml-auto tabular-nums rounded bg-[var(--surface-2)] px-1.5 text-[10px] font-medium">{g.items.length}</span>
                  )}
                  {!open && hasActive && (
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                  )}
                </button>
                {open && (() => {
                  // редкие пункты — под «Ещё» (раскрыто, если там текущая страница или идёт поиск)
                  const main = g.items.filter((i) => !i.more);
                  const rare = g.items.filter((i) => i.more);
                  const moreKey = `${g.key}:more`;
                  const moreOpen = q ? true : (openGroups[moreKey] ?? rare.some((i) => itemActive(pathname, i)));
                  return (
                    <div className="space-y-0.5">
                      {main.map((item) => (
                        <NavLink key={item.href} item={item} pathname={pathname} />
                      ))}
                      {rare.length > 0 && !q && (
                        <button onClick={() => toggleGroup(moreKey, !moreOpen)}
                                className="w-full flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs text-[var(--text-subtle)] hover:text-[var(--text)] transition">
                          <ChevronRight size={13} className={`transition-transform ${moreOpen ? "rotate-90" : ""}`} />
                          {moreOpen ? "Скрыть" : `Ещё ${rare.length}`}
                        </button>
                      )}
                      {moreOpen && rare.map((item) => (
                        <NavLink key={item.href} item={item} pathname={pathname} />
                      ))}
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--border)] space-y-2">
          <LangSwitch withEn={user.role === "admin"} />
          <div className="flex items-center gap-2.5 rounded-lg bg-[var(--surface)] border border-[var(--border)] px-2.5 py-2">
            {/* Нажать — загрузить своё фото (оно же в комментариях и поздравлениях) */}
            <AvatarEdit url={user.avatar_url} name={displayName} uploadUrl="/api/lms/avatar" onChanged={() => void refresh()} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-[var(--text)] truncate">
                {displayName}
              </div>
              <div className="text-[11px] text-[var(--text-subtle)]">
                {ROLE_LABEL[user.role] ?? user.role}
              </div>
            </div>
          </div>
          <button
            onClick={() => {
              void logout().then(() => router.replace("/login"));
            }}
            className="w-full flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] transition"
          >
            <LogOut size={16} className="text-[var(--text-subtle)]" />
            Выйти
          </button>
        </div>
      </aside>

      <main className="flex-1 overflow-auto pt-[calc(3.5rem+env(safe-area-inset-top))] lg:pt-0"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-5 lg:py-8">
          {tabItem && <SectionTabs item={tabItem} pathname={pathname} />}
          {children}
        </div>
      </main>
    </div>
  );
}

function NavLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const active = itemActive(pathname, item);
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={`group relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition ${
        active
          ? "bg-indigo-500/10 text-[var(--text)] font-medium before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-full before:bg-indigo-400"
          : "text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
      }`}
    >
      <Icon
        size={16}
        className={
          active
            ? "text-indigo-400"
            : "text-[var(--text-subtle)] group-hover:text-[var(--text-muted)]"
        }
      />
      <span className="truncate">{item.label}</span>
    </Link>
  );
}
