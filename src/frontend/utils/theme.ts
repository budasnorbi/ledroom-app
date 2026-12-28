import { useEffect, useState } from "react";
import { useThemeStore } from "../store/theme.store";

/**
 * Keep <html> in sync with the theme store: `.dark` class + `color-scheme` (native
 * form controls, scrollbars), follow OS changes while the preference is "system",
 * and tell Electron (native dialogs, window background). Call once before rendering.
 */
export function initTheme(): void {
  const apply = () => {
    const { preference, resolved } = useThemeStore.getState();
    const root = document.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.style.colorScheme = resolved;
    window.electron?.setNativeTheme?.(preference);
  };
  apply();
  useThemeStore.subscribe(apply);
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", () => useThemeStore.getState().syncSystem());
}

/** Theme colors for things drawn outside CSS (canvas, wavesurfer, Konva). */
export interface ThemeColors {
  background: string;
  foreground: string;
  card: string;
  border: string;
  muted: string;
  mutedForeground: string;
  primary: string;
  warning: string;
  waveformTop: string;
  waveformBottom: string;
  waveformProgressTop: string;
  waveformProgressBottom: string;
  playhead: string;
  minimapOverlay: string;
  minimapOverlayBorder: string;
  gridBar: string;
  gridBeat: string;
  regionRing: string;
  stageBg: string;
  ledOff: string;
  stageMuted: string;
}

const TOKENS: Record<keyof ThemeColors, string> = {
  background: "--background",
  foreground: "--foreground",
  card: "--card",
  border: "--border",
  muted: "--muted",
  mutedForeground: "--muted-foreground",
  primary: "--primary",
  warning: "--warning",
  waveformTop: "--waveform-top",
  waveformBottom: "--waveform-bottom",
  waveformProgressTop: "--waveform-progress-top",
  waveformProgressBottom: "--waveform-progress-bottom",
  playhead: "--playhead",
  minimapOverlay: "--minimap-overlay",
  minimapOverlayBorder: "--minimap-overlay-border",
  gridBar: "--grid-bar",
  gridBeat: "--grid-beat",
  regionRing: "--region-ring",
  stageBg: "--stage-bg",
  ledOff: "--led-off",
  stageMuted: "--stage-muted"
};

/** Read the current theme tokens (style.css) from the document. */
export function readThemeColors(): ThemeColors {
  const style = getComputedStyle(document.documentElement);
  const out = {} as ThemeColors;
  for (const [key, token] of Object.entries(TOKENS) as [keyof ThemeColors, string][]) {
    out[key] = style.getPropertyValue(token).trim();
  }
  return out;
}

/** Theme colors that update when the theme changes. */
export function useThemeColors(): ThemeColors {
  const resolved = useThemeStore((s) => s.resolved);
  const [colors, setColors] = useState(readThemeColors);
  // the .dark class is toggled by initTheme's store subscription before this effect runs
  useEffect(() => setColors(readThemeColors()), [resolved]);
  return colors;
}

/** Replace the alpha of an rgba()/hex color (for opacity fades of theme colors). */
export function withAlpha(color: string, alpha: number): string {
  const m = color.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const [r, g, b] = m[1].split(",").map((v) => v.trim());
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const hex = color.replace("#", "");
  if (hex.length === 6) {
    const n = parseInt(hex, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  return color;
}

/** Alpha of an rgba() color, 1 for anything else. */
export function alphaOf(color: string): number {
  const m = color.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)/);
  return m ? Number(m[1]) : 1;
}
