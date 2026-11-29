import { create } from "zustand";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "ledroom-theme";

const readPreference = (): ThemePreference => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // storage blocked: fall back to the OS setting
  }
  return "system";
};

const systemTheme = (): ResolvedTheme =>
  window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

interface ThemeState {
  /** What the user picked in Settings. */
  preference: ThemePreference;
  /** The theme actually shown (preference, or the OS setting for "system"). */
  resolved: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
  /** Re-resolve after the OS setting changed. */
  syncSystem: () => void;
}

export const useThemeStore = create<ThemeState>((set, get) => {
  const preference = readPreference();
  return {
    preference,
    resolved: preference === "system" ? systemTheme() : preference,
    setPreference: (next) => {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // not persisted, still applied for this session
      }
      set({ preference: next, resolved: next === "system" ? systemTheme() : next });
    },
    syncSystem: () => {
      if (get().preference === "system") set({ resolved: systemTheme() });
    }
  };
});
