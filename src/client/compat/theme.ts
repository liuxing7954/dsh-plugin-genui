import { useEffect, useState } from "react";

export interface PluginThemeColors {
  readonly surface0: string;
  readonly surface1: string;
  readonly surface2: string;
  readonly border: string;
  readonly foreground: string;
  readonly foregroundMuted: string;
  readonly accent: string;
  readonly accentForeground: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
  readonly statusDanger: string;
}

export interface PluginTheme {
  readonly mode: "light" | "dark";
  readonly colors: PluginThemeColors;
}

const DARK_DEFAULTS: PluginThemeColors = {
  surface0: "#111215",
  surface1: "#181a1f",
  surface2: "#22252c",
  border: "#2e323c",
  foreground: "#eef1f6",
  foregroundMuted: "#98a0ad",
  accent: "#3b82f6",
  accentForeground: "#ffffff",
  statusSuccess: "#22c55e",
  statusWarning: "#f59e0b",
  statusDanger: "#ef4444",
};

const LIGHT_DEFAULTS: PluginThemeColors = {
  surface0: "#ffffff",
  surface1: "#f7f8fa",
  surface2: "#eef0f4",
  border: "#dcdfe6",
  foreground: "#16181d",
  foregroundMuted: "#606774",
  accent: "#2563eb",
  accentForeground: "#ffffff",
  statusSuccess: "#16a34a",
  statusWarning: "#d97706",
  statusDanger: "#dc2626",
};

function parseCssColorRgb(value: string): [number, number, number] | null {
  const s = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(s);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3 || raw.length === 4) {
      return [
        parseInt(raw[0]! + raw[0]!, 16),
        parseInt(raw[1]! + raw[1]!, 16),
        parseInt(raw[2]! + raw[2]!, 16),
      ];
    }
    if (raw.length === 6 || raw.length === 8) {
      return [
        parseInt(raw.slice(0, 2), 16),
        parseInt(raw.slice(2, 4), 16),
        parseInt(raw.slice(4, 6), 16),
      ];
    }
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(s);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return null;
}

function isDarkColor(color: string): boolean | null {
  const rgb = parseCssColorRgb(color);
  if (!rgb) return null;
  const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return luminance < 0.5;
}

function contrastOn(accentColor: string, fallback: string): string {
  const dark = isDarkColor(accentColor);
  if (dark === null) return fallback;
  return dark ? "#ffffff" : "#111215";
}

function detectDarkMode(computedBg: string): boolean {
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const dataTheme = root.getAttribute("data-theme")?.toLowerCase() ?? "";
    const cls = root.className?.toLowerCase() ?? "";
    if (dataTheme.includes("dark") || cls.includes("dark")) return true;
    if (dataTheme.includes("light") || cls.includes("light")) return false;
  }
  const bgDark = isDarkColor(computedBg);
  if (bgDark !== null) return bgDark;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

function readToken(styles: CSSStyleDeclaration | null, names: readonly string[], fallback: string): string {
  if (!styles) return fallback;
  for (const name of names) {
    const val = styles.getPropertyValue(name).trim();
    if (val) return val;
  }
  return fallback;
}

export function resolveDshTheme(): PluginTheme {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return { mode: "light", colors: LIGHT_DEFAULTS };
  }
  const styles = getComputedStyle(document.documentElement);
  const bg = readToken(styles, ["--dsw-alias-bg-base", "--background"], "");
  const mode: "light" | "dark" = detectDarkMode(bg) ? "dark" : "light";
  const base = mode === "dark" ? DARK_DEFAULTS : LIGHT_DEFAULTS;

  const surface0 = bg || base.surface0;
  const surface1 = readToken(styles, ["--dsw-alias-bg-layer-1", "--card"], base.surface1);
  const surface2 = readToken(styles, ["--dsw-alias-bg-layer-2", "--muted"], base.surface2);
  const border = readToken(styles, ["--dsw-alias-border-l1", "--dsw-alias-border-l2", "--border"], base.border);
  const foreground = readToken(styles, ["--dsw-alias-label-primary", "--foreground"], base.foreground);
  const foregroundMuted = readToken(
    styles,
    ["--dsw-alias-label-secondary", "--dsw-alias-label-tertiary", "--muted-foreground"],
    base.foregroundMuted,
  );
  const accent = readToken(styles, ["--dsw-alias-brand-primary", "--primary"], base.accent);
  const accentForeground = contrastOn(accent, base.accentForeground);
  const statusSuccess = readToken(styles, ["--dsw-alias-state-success-primary"], base.statusSuccess);
  const statusWarning = readToken(styles, ["--dsw-alias-state-warn-primary"], base.statusWarning);
  const statusDanger = readToken(styles, ["--dsw-alias-state-error-primary"], base.statusDanger);

  return {
    mode,
    colors: {
      surface0,
      surface1,
      surface2,
      border,
      foreground,
      foregroundMuted,
      accent,
      accentForeground,
      statusSuccess,
      statusWarning,
      statusDanger,
    },
  };
}

export function useDshTheme(): PluginTheme {
  const [theme, setTheme] = useState<PluginTheme>(() => resolveDshTheme());

  useEffect(() => {
    if (typeof document === "undefined") return;
    const refresh = () => setTheme(resolveDshTheme());
    refresh();

    const observer = new MutationObserver(() => {
      refresh();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "style"],
    });
    if (document.body) {
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ["class", "data-theme", "style"],
      });
    }

    const mq = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
    mq?.addEventListener?.("change", refresh);

    return () => {
      observer.disconnect();
      mq?.removeEventListener?.("change", refresh);
    };
  }, []);

  return theme;
}
