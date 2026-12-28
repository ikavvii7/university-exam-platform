import { useEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export interface A11yPreferences {
  theme: ThemePreference;
  fontScale: number; // 0.85 to 1.5
  highContrast: boolean;
  reducedMotion: boolean;
  relaxedReading: boolean;
}

const STORAGE_KEY = "uep_a11y_v1";
const LEGACY_THEME_KEY = "uep_theme_v1";

const DEFAULTS: A11yPreferences = {
  theme: "system",
  fontScale: 1,
  highContrast: false,
  reducedMotion: false,
  relaxedReading: false,
};

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || !window.matchMedia) return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function clampScale(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.round(Math.min(1.5, Math.max(0.85, n)) * 100) / 100;
}

function readPreferences(): A11yPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<A11yPreferences>;
      return {
        theme: p.theme === "light" || p.theme === "dark" || p.theme === "system" ? p.theme : "system",
        fontScale: clampScale(typeof p.fontScale === "number" ? p.fontScale : 1),
        highContrast: Boolean(p.highContrast),
        reducedMotion: Boolean(p.reducedMotion),
        relaxedReading: Boolean(p.relaxedReading),
      };
    }
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy === "light" || legacy === "dark" || legacy === "system") {
      return { ...DEFAULTS, theme: legacy };
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULTS;
}

export function applyPreferences(prefs: A11yPreferences): ResolvedTheme {
  const resolved: ResolvedTheme = prefs.theme === "system" ? getSystemTheme() : prefs.theme;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.contrast = prefs.highContrast ? "high" : "normal";
  root.dataset.motion = prefs.reducedMotion ? "reduced" : "auto";
  root.dataset.reading = prefs.relaxedReading ? "relaxed" : "normal";
  root.style.setProperty("--font-scale", String(prefs.fontScale));
  root.style.fontSize = `${Math.round(13 * prefs.fontScale)}px`;
  return resolved;
}

export function usePreferences() {
  const [prefs, setPrefs] = useState<A11yPreferences>(readPreferences);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    prefs.theme === "system" ? getSystemTheme() : prefs.theme,
  );

  useEffect(() => {
    setResolvedTheme(applyPreferences(prefs));
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage errors
    }
  }, [prefs]);

  useEffect(() => {
    if (prefs.theme !== "system" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => setResolvedTheme(applyPreferences(prefs));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [prefs]);

  const setTheme = (theme: ThemePreference) => setPrefs((p) => ({ ...p, theme }));
  const cycleTheme = () =>
    setPrefs((p) => ({ ...p, theme: p.theme === "system" ? "light" : p.theme === "light" ? "dark" : "system" }));
  const stepFontScale = (delta: number) =>
    setPrefs((p) => ({ ...p, fontScale: clampScale(p.fontScale + delta) }));
  const resetFontScale = () => setPrefs((p) => ({ ...p, fontScale: 1 }));
  const toggleHighContrast = () => setPrefs((p) => ({ ...p, highContrast: !p.highContrast }));
  const toggleReducedMotion = () => setPrefs((p) => ({ ...p, reducedMotion: !p.reducedMotion }));
  const toggleRelaxedReading = () => setPrefs((p) => ({ ...p, relaxedReading: !p.relaxedReading }));
  const resetAll = () => setPrefs(DEFAULTS);

  return {
    prefs,
    resolvedTheme,
    setTheme,
    cycleTheme,
    stepFontScale,
    resetFontScale,
    toggleHighContrast,
    toggleReducedMotion,
    toggleRelaxedReading,
    resetAll,
  };
}
