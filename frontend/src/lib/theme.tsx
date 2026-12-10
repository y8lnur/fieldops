"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

type Theme = "dark" | "light";

type Ctx = {
  theme: Theme;
  setTheme: (t: Theme) => void;
  toggle: () => void;
};

const ThemeContext = createContext<Ctx | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Светлая тема — по умолчанию (стиль EKVIO); тёмная — по переключателю.
  const [theme, setThemeState] = useState<Theme>("light");

  // На клиенте: подхватываем сохранённую тему (но <html> уже имеет правильный
  // класс благодаря inline-скрипту в layout.tsx, см. ниже)
  useEffect(() => {
    const saved = typeof window !== "undefined"
      ? (localStorage.getItem("nova-theme") as Theme | null)
      : null;
    if (saved === "light" || saved === "dark") {
      setThemeState(saved);
      return;
    }
    // предпочтения нет → светлая
    document.documentElement.classList.add("light");
  }, []);

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    try {
      localStorage.setItem("nova-theme", t);
    } catch {
      /* ignore */
    }
    if (t === "light") {
      document.documentElement.classList.add("light");
    } else {
      document.documentElement.classList.remove("light");
    }
  }, []);

  const toggle = useCallback(() => {
    setTheme(theme === "dark" ? "light" : "dark");
  }, [theme, setTheme]);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): Ctx {
  const c = useContext(ThemeContext);
  if (!c) {
    throw new Error("useTheme must be used inside ThemeProvider");
  }
  return c;
}

/** Inline-скрипт для <head>: ставит class сразу при загрузке HTML,
 * чтобы избежать вспышки тёмной темы при светлой настройке. */
export const THEME_INIT_SCRIPT = `
(function() {
  try {
    var t = localStorage.getItem('nova-theme');
    if (t !== 'dark') {
      document.documentElement.classList.add('light');
    }
  } catch (e) {}
})();
`;
