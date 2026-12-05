import { createContext, useContext } from "react";

export const THEME_STORAGE_KEY = "zerowastenet_theme_preference";
export const THEME_PREFERENCES = ["light", "dark", "system"];
export const ThemePreferenceContext = createContext(null);

export function getSystemTheme() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function getStoredThemePreference() {
  const preference = window.localStorage.getItem(THEME_STORAGE_KEY);
  return THEME_PREFERENCES.includes(preference) ? preference : "system";
}

export function resolveTheme(preference, systemTheme = getSystemTheme()) {
  return preference === "system" ? systemTheme : preference;
}

export function applyResolvedTheme(theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}

export function useThemePreference() {
  const context = useContext(ThemePreferenceContext);
  if (!context) {
    throw new Error("useThemePreference must be used within a ThemeProvider.");
  }
  return context;
}
