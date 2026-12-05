import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  applyResolvedTheme,
  getStoredThemePreference,
  getSystemTheme,
  resolveTheme,
  ThemePreferenceContext,
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
} from "./themePreference";

export function ThemeProvider({ children }) {
  const [preference, setPreference] = useState(getStoredThemePreference);
  const [systemTheme, setSystemTheme] = useState(getSystemTheme);
  const resolvedTheme = resolveTheme(preference, systemTheme);

  useLayoutEffect(() => {
    applyResolvedTheme(resolvedTheme);
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  }, [preference, resolvedTheme]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleSystemChange = (event) => setSystemTheme(event.matches ? "dark" : "light");
    const handleStorageChange = (event) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      const nextPreference = THEME_PREFERENCES.includes(event.newValue) ? event.newValue : "system";
      setPreference(nextPreference);
    };

    mediaQuery.addEventListener("change", handleSystemChange);
    window.addEventListener("storage", handleStorageChange);
    return () => {
      mediaQuery.removeEventListener("change", handleSystemChange);
      window.removeEventListener("storage", handleStorageChange);
    };
  }, []);

  const updatePreference = useCallback((nextPreference) => {
    if (!THEME_PREFERENCES.includes(nextPreference)) {
      throw new TypeError(`Unsupported theme preference: ${nextPreference}`);
    }
    setPreference(nextPreference);
  }, []);

  const value = useMemo(() => ({
    preference,
    resolvedTheme,
    setPreference: updatePreference,
  }), [preference, resolvedTheme, updatePreference]);

  return (
    <ThemePreferenceContext.Provider value={value}>
      {children}
    </ThemePreferenceContext.Provider>
  );
}
