import type { ThemeName } from "@/types/uas";

export type ResolvedThemeMode = "light" | "dark";

export const THEME_STORAGE_KEY = "uas_theme_preset_v1";
export const PORTAL_THEME_STORAGE_KEY = "uas_portal_theme_preset_v1";
export const TENANT_BRAND_CACHE_KEY = "uas_tenant_brand_color_v1";
export const UI_APPEARANCE_STORAGE_KEY = "uas_ui_appearance_v1";
export const UI_APPEARANCE_EVENT = "uas:ui-appearance-change";

export type GlassIntensity = "subtle" | "frosted" | "solid";
export type AccentPaletteId = "emerald" | "ocean" | "royal" | "amber" | "rose" | "slate";

export interface UiAppearancePrefs {
  glassEnabled: boolean;
  glassIntensity: GlassIntensity;
  accentPalette: AccentPaletteId;
  showFloatingAiLauncher: boolean;
}

export interface AccentPaletteMeta {
  id: AccentPaletteId;
  labelAr: string;
  labelEn: string;
  swatch: string;
  swatchAlt: string;
}

export const ACCENT_PALETTES: AccentPaletteMeta[] = [
  { id: "emerald", labelAr: "زمردي", labelEn: "Emerald", swatch: "#10b981", swatchAlt: "#14b8a6" },
  { id: "ocean", labelAr: "محيطي", labelEn: "Ocean", swatch: "#0ea5e9", swatchAlt: "#06b6d4" },
  { id: "royal", labelAr: "ملكي", labelEn: "Royal", swatch: "#6366f1", swatchAlt: "#8b5cf6" },
  { id: "amber", labelAr: "كهرماني", labelEn: "Amber", swatch: "#f59e0b", swatchAlt: "#ea580c" },
  { id: "rose", labelAr: "وردي", labelEn: "Rose", swatch: "#f43f5e", swatchAlt: "#ec4899" },
  { id: "slate", labelAr: "صخري", labelEn: "Slate", swatch: "#64748b", swatchAlt: "#475569" },
];

export const DEFAULT_UI_APPEARANCE: UiAppearancePrefs = {
  glassEnabled: true,
  glassIntensity: "frosted",
  accentPalette: "emerald",
  showFloatingAiLauncher: true,
};

export function normalizeGlassIntensity(raw?: unknown): GlassIntensity {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "subtle" || s === "frosted" || s === "solid") return s;
  return "frosted";
}

export function normalizeAccentPalette(raw?: unknown): AccentPaletteId {
  const s = String(raw || "").trim().toLowerCase();
  if (
    s === "emerald" ||
    s === "ocean" ||
    s === "royal" ||
    s === "amber" ||
    s === "rose" ||
    s === "slate"
  ) {
    return s;
  }
  return "emerald";
}

export function normalizeUiAppearance(raw?: Partial<UiAppearancePrefs> | null): UiAppearancePrefs {
  const glassEnabled =
    typeof raw?.glassEnabled === "boolean" ? raw.glassEnabled : DEFAULT_UI_APPEARANCE.glassEnabled;
  const glassIntensity = normalizeGlassIntensity(raw?.glassIntensity);
  const accentPalette = normalizeAccentPalette(raw?.accentPalette);
  const showFloatingAiLauncher =
    typeof raw?.showFloatingAiLauncher === "boolean"
      ? raw.showFloatingAiLauncher
      : DEFAULT_UI_APPEARANCE.showFloatingAiLauncher;
  return {
    glassEnabled,
    glassIntensity: glassEnabled ? glassIntensity : "solid",
    accentPalette,
    showFloatingAiLauncher,
  };
}

let cachedAppearanceRaw: string | null = null;
let cachedAppearanceObj: UiAppearancePrefs = DEFAULT_UI_APPEARANCE;

export function readStoredUiAppearance(): UiAppearancePrefs {
  if (typeof window === "undefined") return DEFAULT_UI_APPEARANCE;
  try {
    const raw = window.localStorage.getItem(UI_APPEARANCE_STORAGE_KEY);
    if (raw === cachedAppearanceRaw) return cachedAppearanceObj;
    cachedAppearanceRaw = raw;
    if (!raw) {
      cachedAppearanceObj = DEFAULT_UI_APPEARANCE;
      return cachedAppearanceObj;
    }
    const parsed = JSON.parse(raw) as Partial<UiAppearancePrefs>;
    cachedAppearanceObj = normalizeUiAppearance(parsed);
    return cachedAppearanceObj;
  } catch {
    return DEFAULT_UI_APPEARANCE;
  }
}

export function applyUiAppearanceToDocument(prefs: UiAppearancePrefs): void {
  if (typeof document === "undefined") return;
  const normalized = normalizeUiAppearance(prefs);
  const root = document.documentElement;
  root.setAttribute("data-glass-enabled", normalized.glassEnabled ? "true" : "false");
  root.setAttribute("data-glass-intensity", normalized.glassEnabled ? normalized.glassIntensity : "solid");
  root.setAttribute("data-accent-palette", normalized.accentPalette);
  root.setAttribute("data-ai-launcher-visible", normalized.showFloatingAiLauncher ? "true" : "false");
}

export function updateUiAppearance(partial: Partial<UiAppearancePrefs>): UiAppearancePrefs {
  const current = readStoredUiAppearance();
  const mergedInput: Partial<UiAppearancePrefs> = { ...current, ...partial };
  if (partial.glassIntensity === "solid" && partial.glassEnabled === undefined) {
    mergedInput.glassEnabled = false;
  } else if (
    (partial.glassIntensity === "subtle" || partial.glassIntensity === "frosted") &&
    partial.glassEnabled === undefined
  ) {
    mergedInput.glassEnabled = true;
  } else if (partial.glassEnabled === true && current.glassIntensity === "solid" && !partial.glassIntensity) {
    mergedInput.glassIntensity = "frosted";
  }
  const next = normalizeUiAppearance(mergedInput);
  if (typeof window !== "undefined") {
    try {
      const serialized = JSON.stringify(next);
      window.localStorage.setItem(UI_APPEARANCE_STORAGE_KEY, serialized);
      cachedAppearanceRaw = serialized;
      cachedAppearanceObj = next;
      window.localStorage.setItem("uas_copilot_minimized", next.showFloatingAiLauncher ? "false" : "true");
    } catch {
      // ignore storage restriction
    }
    applyUiAppearanceToDocument(next);
    window.dispatchEvent(new CustomEvent(UI_APPEARANCE_EVENT, { detail: next }));
  }
  return next;
}

export function subscribeUiAppearance(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = () => listener();
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key === UI_APPEARANCE_STORAGE_KEY) {
      applyUiAppearanceToDocument(readStoredUiAppearance());
      listener();
    }
  };
  window.addEventListener(UI_APPEARANCE_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(UI_APPEARANCE_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

export interface ThemePresetMeta {
  id: ThemeName;
  labelAr: string;
  labelEn: string;
  mode: ResolvedThemeMode | "auto";
  swatch: string;
}

export const THEME_PRESETS: ThemePresetMeta[] = [
  { id: "light", labelAr: "فاتح نقي (Light Crisp)", labelEn: "Light Crisp", mode: "light", swatch: "#0ea5e9" },
  { id: "emerald", labelAr: "زمردي تجاري (Trading Pro)", labelEn: "Emerald / Trading Pro", mode: "light", swatch: "#059669" },
  { id: "sand", labelAr: "رملي دافئ (Warm Sand)", labelEn: "Warm Sand", mode: "light", swatch: "#b45309" },
  { id: "dark", labelAr: "داكن صخري (Slate Dark)", labelEn: "Slate Dark", mode: "dark", swatch: "#0f172a" },
  { id: "royal", labelAr: "ملكي (أزرق)", labelEn: "Royal Indigo", mode: "light", swatch: "#4f46e5" },
  { id: "system", labelAr: "تلقائي (حسب النظام)", labelEn: "System Auto", mode: "auto", swatch: "#64748b" },
];

export function normalizeThemePreset(raw?: string | null): ThemeName {
  const s = String(raw || "").trim().toLowerCase();
  if (
    s === "light" ||
    s === "dark" ||
    s === "sand" ||
    s === "royal" ||
    s === "emerald" ||
    s === "system"
  ) {
    return s;
  }
  return "emerald";
}

export function resolveThemeMode(
  preset: ThemeName,
  systemPrefersDark: boolean
): ResolvedThemeMode {
  if (preset === "dark") return "dark";
  if (preset === "system") return systemPrefersDark ? "dark" : "light";
  return "light";
}

export function parseHexColor(raw?: string | null): { r: number; g: number; b: number; hex: string } | null {
  const clean = String(raw || "").trim();
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(clean);
  if (m3) {
    const [r, g, b] = m3[1].split("").map((ch) => parseInt(ch + ch, 16));
    const hex = `#${m3[1]
      .split("")
      .map((ch) => ch + ch)
      .join("")
      .toLowerCase()}`;
    return { r, g, b, hex };
  }
  const m6 = /^#([0-9a-fA-F]{6})$/.exec(clean);
  if (!m6) return null;
  const val = m6[1].toLowerCase();
  return {
    r: parseInt(val.slice(0, 2), 16),
    g: parseInt(val.slice(2, 4), 16),
    b: parseInt(val.slice(4, 6), 16),
    hex: `#${val}`,
  };
}

function darkenRgb(r: number, g: number, b: number, factor = 0.84): string {
  const dr = Math.max(0, Math.min(255, Math.round(r * factor)));
  const dg = Math.max(0, Math.min(255, Math.round(g * factor)));
  const db = Math.max(0, Math.min(255, Math.round(b * factor)));
  return `#${dr.toString(16).padStart(2, "0")}${dg.toString(16).padStart(2, "0")}${db
    .toString(16)
    .padStart(2, "0")}`;
}

function computeContrastColor(r: number, g: number, b: number): string {
  // WCAG relative luminance check for accessible button contrast
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return lum > 0.45 ? "#0f172a" : "#ffffff";
}

export interface TenantAccentVars {
  "--tenant-accent"?: string;
  "--tenant-accent-hover"?: string;
  "--tenant-accent-soft"?: string;
  "--tenant-accent-ring"?: string;
  "--accent"?: string;
  "--accent-hover"?: string;
  "--accent-soft"?: string;
  "--accent-contrast"?: string;
  "--brand-primary"?: string;
  "--brand-accent"?: string;
}

/**
 * Generates semantic CSS custom properties for a tenant's custom primary/accent colors
 * without overriding base light/dark contrast or breaking financial figure legibility.
 */
export function buildTenantAccentVars(
  brandColor?: string | null,
  resolvedMode: ResolvedThemeMode = "light",
  accentColor?: string | null
): TenantAccentVars {
  const parsed = parseHexColor(brandColor);
  const parsedAccent = parseHexColor(accentColor) || parsed;
  if (!parsed && !parsedAccent) return {};
  const base = parsed || parsedAccent!;
  const softAlpha = resolvedMode === "dark" ? 0.2 : 0.12;
  const hoverHex = darkenRgb(base.r, base.g, base.b, resolvedMode === "dark" ? 1.08 : 0.85);
  const contrast = computeContrastColor(base.r, base.g, base.b);
  return {
    "--tenant-accent": base.hex,
    "--tenant-accent-hover": hoverHex,
    "--tenant-accent-soft": `rgba(${base.r}, ${base.g}, ${base.b}, ${softAlpha})`,
    "--tenant-accent-ring": `rgba(${base.r}, ${base.g}, ${base.b}, 0.28)`,
    "--accent": base.hex,
    "--accent-hover": hoverHex,
    "--accent-soft": `rgba(${base.r}, ${base.g}, ${base.b}, ${softAlpha})`,
    "--accent-contrast": contrast,
    "--brand-primary": base.hex,
    "--brand-accent": (parsedAccent || base).hex,
  };
}

export function readStoredThemePreset(
  storageKey: string = THEME_STORAGE_KEY,
  fallback?: ThemeName
): ThemeName {
  if (typeof window === "undefined") return normalizeThemePreset(fallback);
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved) return normalizeThemePreset(saved);
  } catch {
    // ignore storage restriction
  }
  return normalizeThemePreset(fallback);
}

export function persistThemePreset(
  preset: ThemeName,
  storageKey: string = THEME_STORAGE_KEY
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, normalizeThemePreset(preset));
  } catch {
    // ignore storage restriction
  }
}

export function applyThemeToDocument(
  preset: ThemeName,
  brandColor?: string | null,
  storageKey?: string,
  accentColor?: string | null
): ResolvedThemeMode {
  const normalized = normalizeThemePreset(preset);
  if (storageKey) {
    persistThemePreset(normalized, storageKey);
  }
  if (typeof window === "undefined" || typeof document === "undefined") {
    return normalized === "dark" ? "dark" : "light";
  }

  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = resolveThemeMode(normalized, prefersDark);

  const root = document.documentElement;
  const body = document.body;
  const classes = ["theme-dark", "theme-light", "theme-royal", "theme-emerald", "theme-sand"];

  root.classList.remove(...classes);
  body?.classList.remove(...classes);

  const effectiveClass =
    resolved === "dark"
      ? "theme-dark"
      : normalized === "sand"
      ? "theme-sand"
      : normalized === "royal"
      ? "theme-royal"
      : normalized === "light"
      ? "theme-light"
      : "theme-emerald";

  root.classList.add(effectiveClass);
  body?.classList.add(effectiveClass);
  root.setAttribute("data-theme-preset", normalized);
  root.setAttribute("data-theme-mode", resolved);

  const accentVars = buildTenantAccentVars(brandColor, resolved, accentColor);
  const accentKeys: Array<keyof TenantAccentVars> = [
    "--tenant-accent",
    "--tenant-accent-hover",
    "--tenant-accent-soft",
    "--tenant-accent-ring",
    "--accent",
    "--accent-hover",
    "--accent-soft",
    "--accent-contrast",
    "--brand-primary",
    "--brand-accent",
  ];
  for (const key of accentKeys) {
    const val = accentVars[key];
    if (val) {
      root.style.setProperty(key, val);
    } else {
      root.style.removeProperty(key);
    }
  }
  if (brandColor && parseHexColor(brandColor)) {
    try {
      window.localStorage.setItem(TENANT_BRAND_CACHE_KEY, brandColor.trim());
    } catch {
      // ignore
    }
  }

  return resolved;
}

/**
 * Generates an inline pre-hydration script to prevent any light/dark flash on initial load
 * across qat.world, <slug>.qat.world, and /portal.
 */
export function buildThemeBootInlineScript(): string {
  return `(function(){try{var p=window.location.pathname||'';var k=(p.indexOf('/portal')===0||p.indexOf('/client/portal')===0)?'${PORTAL_THEME_STORAGE_KEY}':'${THEME_STORAGE_KEY}';var s=window.localStorage.getItem(k)||window.localStorage.getItem('${THEME_STORAGE_KEY}')||'emerald';var d=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;var m=(s==='dark'||(s==='system'&&d))?'dark':'light';var c=m==='dark'?'theme-dark':(s==='sand'?'theme-sand':(s==='royal'?'theme-royal':(s==='light'?'theme-light':'theme-emerald')));var r=document.documentElement;r.classList.remove('theme-dark','theme-light','theme-royal','theme-emerald','theme-sand');r.classList.add(c);r.setAttribute('data-theme-preset',s);r.setAttribute('data-theme-mode',m);var raw=window.localStorage.getItem('${UI_APPEARANCE_STORAGE_KEY}');var a=raw?JSON.parse(raw):null;var ge=a&&typeof a.glassEnabled==='boolean'?a.glassEnabled:true;var gi=ge?(a&&/^(subtle|frosted|solid)$/.test(String(a.glassIntensity||''))?a.glassIntensity:'frosted'):'solid';var ap=a&&/^(emerald|ocean|royal|amber|rose|slate)$/.test(String(a.accentPalette||''))?a.accentPalette:'emerald';var sv=a&&typeof a.showFloatingAiLauncher==='boolean'?a.showFloatingAiLauncher:true;r.setAttribute('data-glass-enabled',ge?'true':'false');r.setAttribute('data-glass-intensity',gi);r.setAttribute('data-accent-palette',ap);r.setAttribute('data-ai-launcher-visible',sv?'true':'false');}catch(e){}})();`;
}
