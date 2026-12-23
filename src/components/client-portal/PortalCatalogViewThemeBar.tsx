"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Contrast,
  Grid2x2,
  Grid3x3,
  Languages,
  LayoutGrid,
  List,
  Maximize2,
  Palette,
} from "lucide-react";
import {
  applyThemeToDocument,
  PORTAL_THEME_STORAGE_KEY,
  readStoredThemePreset,
} from "@/lib/themeEngine";
import type { ThemeName } from "@/types/uas";

export type PortalCatalogViewMode =
  | "list"
  | "card"
  | "small_icons"
  | "medium_icons"
  | "large_icons";

export type PortalCatalogThemeId = "dark" | "light" | "emerald" | "sand";

export const CATALOG_VIEW_STORAGE_KEY = "uas_portal_catalog_view_v1";
export const CATALOG_THEME_STORAGE_KEY = "uas_portal_catalog_theme_v1";
export const CATALOG_DIR_STORAGE_KEY = "uas_portal_catalog_dir_v1";
export const CATALOG_HC_STORAGE_KEY = "uas_portal_catalog_hc_v1";
const CATALOG_PREFS_EVENT = "uas:portal-catalog-prefs";

export const PORTAL_CATALOG_VIEWS: Array<{
  id: PortalCatalogViewMode;
  labelAr: string;
  labelEn: string;
  shortAr: string;
  shortEn: string;
}> = [
  {
    id: "list",
    labelAr: "عرض قائمة (صفوف مدمجة)",
    labelEn: "List View",
    shortAr: "قائمة",
    shortEn: "List",
  },
  {
    id: "card",
    labelAr: "عرض بطاقات قياسية",
    labelEn: "Card View",
    shortAr: "بطاقات",
    shortEn: "Cards",
  },
  {
    id: "small_icons",
    labelAr: "أيقونات صغيرة (شبكة مكثفة)",
    labelEn: "Small Icons View",
    shortAr: "صغيرة",
    shortEn: "Small",
  },
  {
    id: "medium_icons",
    labelAr: "أيقونات متوسطة",
    labelEn: "Medium Icons View",
    shortAr: "متوسطة",
    shortEn: "Medium",
  },
  {
    id: "large_icons",
    labelAr: "أيقونات كبيرة (عرض مصوّر)",
    labelEn: "Large Icons View",
    shortAr: "كبيرة",
    shortEn: "Large",
  },
];

export const PORTAL_CATALOG_THEMES: Array<{
  id: PortalCatalogThemeId;
  labelAr: string;
  labelEn: string;
  swatch: string;
  ringSwatch: string;
}> = [
  {
    id: "dark",
    labelAr: "داكن صخري",
    labelEn: "Slate Dark",
    swatch: "#0f172a",
    ringSwatch: "#38bdf8",
  },
  {
    id: "light",
    labelAr: "فاتح نقي",
    labelEn: "Light Crisp",
    swatch: "#f8fafc",
    ringSwatch: "#0284c7",
  },
  {
    id: "emerald",
    labelAr: "زمردي تجاري",
    labelEn: "Emerald / Trading Pro",
    swatch: "#059669",
    ringSwatch: "#10b981",
  },
  {
    id: "sand",
    labelAr: "رملي دافئ",
    labelEn: "Warm Sand",
    swatch: "#d97706",
    ringSwatch: "#b45309",
  },
];

function normalizeCatalogView(raw?: string | null): PortalCatalogViewMode {
  if (
    raw === "list" ||
    raw === "card" ||
    raw === "small_icons" ||
    raw === "medium_icons" ||
    raw === "large_icons"
  ) {
    return raw;
  }
  return "card";
}

export function normalizeCatalogTheme(raw?: string | null): PortalCatalogThemeId {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "dark" || s === "light" || s === "emerald" || s === "sand") {
    return s;
  }
  return "emerald";
}

export interface CatalogThemeSurfaceStyles {
  pageBg: string;
  boardShell: string;
  toolbarSurface: string;
  modalSurface: string;
  modalInput: string;
  secondaryBtn: string;
  dockSurface: string;
  cartRow: string;
  chipActive: string;
  chipIdle: string;
  unitTierBtn: string;
  availBadgeOk: string;
  availBadgeLimited: string;
  availBadgeOut: string;
  card: string;
  cardOut: string;
  heading: string;
  muted: string;
  priceText: string;
  secondaryPriceText: string;
  skuBadge: string;
  categoryBadge: string;
  packagingBadge: string;
  currencyBadge: string;
  ctaBtn: string;
  input: string;
  divider: string;
}

export function getCatalogThemeStyles(
  theme: PortalCatalogThemeId,
  highContrast: boolean
): CatalogThemeSurfaceStyles {
  if (theme === "dark") {
    return {
      pageBg: "bg-slate-950 text-slate-100",
      boardShell: highContrast
        ? "bg-slate-950 text-white border-2 border-slate-400"
        : "bg-slate-900/95 text-slate-100 border border-slate-700/90",
      toolbarSurface: highContrast
        ? "bg-slate-900 border-2 border-slate-500 text-white"
        : "bg-slate-950/70 border border-slate-800 text-slate-200",
      modalSurface: highContrast
        ? "bg-slate-900 text-white border-2 border-slate-400 shadow-2xl"
        : "bg-slate-900 text-slate-100 border border-slate-700 shadow-2xl",
      modalInput: highContrast
        ? "bg-slate-950 text-white placeholder:text-slate-300 border-2 border-slate-400 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-400/35 outline-none"
        : "bg-slate-800/90 text-slate-100 placeholder:text-slate-400 border border-slate-600 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-400/30 outline-none",
      secondaryBtn:
        "bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-600 font-extrabold transition",
      dockSurface: highContrast
        ? "bg-slate-900 text-white border-2 border-emerald-400 shadow-2xl"
        : "bg-slate-900/95 text-slate-100 border border-slate-700 shadow-2xl backdrop-blur-md",
      cartRow: highContrast
        ? "bg-slate-950 text-white border-2 border-slate-500"
        : "bg-slate-800/70 text-slate-100 border border-slate-700/80",
      chipActive: "bg-emerald-500 text-slate-950 border-transparent font-black shadow-xs",
      chipIdle:
        "bg-slate-800/80 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold",
      unitTierBtn: highContrast
        ? "bg-emerald-500 hover:bg-emerald-400 text-slate-950 border-2 border-white font-black"
        : "bg-emerald-500/15 hover:bg-emerald-500 text-emerald-200 hover:text-slate-950 border border-emerald-500/45 font-extrabold",
      availBadgeOk: "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40",
      availBadgeLimited: "bg-amber-500/20 text-amber-300 border border-amber-500/40",
      availBadgeOut: "bg-slate-800 text-slate-300 border border-slate-600",
      card: highContrast
        ? "bg-slate-900 text-white border-2 border-slate-400 hover:border-emerald-400 shadow-md"
        : "bg-slate-900/90 text-slate-100 border border-slate-700/80 hover:border-emerald-400/80 hover:shadow-lg hover:shadow-emerald-950/30",
      cardOut: "bg-slate-950/70 text-slate-400 border border-slate-800 opacity-75",
      heading: "text-white",
      muted: highContrast ? "text-slate-200" : "text-slate-400",
      priceText: highContrast ? "text-emerald-300" : "text-emerald-400",
      secondaryPriceText: "text-sky-300",
      skuBadge: highContrast
        ? "bg-slate-800 text-white border border-slate-400"
        : "bg-slate-800/90 text-slate-200 border border-slate-700",
      categoryBadge: "bg-indigo-950/80 text-indigo-200 border border-indigo-700/60",
      packagingBadge: "bg-emerald-950/70 text-emerald-200 border border-emerald-700/60",
      currencyBadge: "bg-amber-950/70 text-amber-200 border border-amber-700/60",
      ctaBtn:
        "bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black shadow-sm",
      input: highContrast
        ? "bg-slate-950 text-white border-2 border-slate-400"
        : "bg-slate-950/80 text-slate-100 border border-slate-700",
      divider: "border-slate-800",
    };
  }

  if (theme === "sand") {
    return {
      pageBg: "bg-[#f6efe2] text-[#271e14]",
      boardShell: highContrast
        ? "bg-[#fdf8ee] text-[#1c130a] border-2 border-[#78532a]"
        : "bg-[#fbf6ec] text-[#271e14] border border-[#e3d2b7]",
      toolbarSurface: highContrast
        ? "bg-[#f5ebd8] border-2 border-[#78532a] text-[#1c130a]"
        : "bg-[#f4ead7]/85 border border-[#dec9a8] text-[#3a2c1d]",
      modalSurface: highContrast
        ? "bg-[#fffdf9] text-[#1c130a] border-2 border-[#78532a] shadow-2xl"
        : "bg-[#fffdf9] text-[#271e14] border border-[#dec9a8] shadow-2xl",
      modalInput: highContrast
        ? "bg-white text-[#1c130a] placeholder:text-[#6b563e] border-2 border-[#78532a] focus:border-[#b45309] focus:ring-2 focus:ring-amber-500/30 outline-none"
        : "bg-[#fbf6ec] text-[#271e14] placeholder:text-[#826a50] border border-[#d6c2a3] focus:border-[#b45309] focus:ring-2 focus:ring-amber-500/25 outline-none",
      secondaryBtn:
        "bg-[#f4ead7] hover:bg-[#ead9bc] text-[#271e14] border border-[#d6c2a3] font-extrabold transition",
      dockSurface: highContrast
        ? "bg-[#fffdf9] text-[#1c130a] border-2 border-[#78532a] shadow-2xl"
        : "bg-[#fffdf9]/95 text-[#271e14] border-2 border-[#d6c2a3] shadow-xl backdrop-blur-md",
      cartRow: highContrast
        ? "bg-[#f5ebd8] text-[#1c130a] border-2 border-[#78532a]"
        : "bg-[#f6efe2] text-[#271e14] border border-[#e3d2b7]",
      chipActive: "bg-[#b45309] text-white border-transparent font-black shadow-xs",
      chipIdle:
        "bg-[#fffdf9] hover:bg-[#f4ead7] text-[#4a3723] border border-[#dec9a8] font-bold",
      unitTierBtn: highContrast
        ? "bg-[#b45309] hover:bg-[#92400e] text-white border-2 border-[#78532a] font-black"
        : "bg-[#f5ebd8] hover:bg-[#b45309] text-[#78350f] hover:text-white border border-[#d6b384] font-extrabold",
      availBadgeOk: "bg-emerald-100 text-emerald-900 border border-emerald-300",
      availBadgeLimited: "bg-amber-100 text-amber-950 border border-amber-300",
      availBadgeOut: "bg-[#efe4d0] text-[#5e4933] border border-[#d6c2a3]",
      card: highContrast
        ? "bg-[#fffdf9] text-[#1c130a] border-2 border-[#78532a] hover:border-[#b45309] shadow-sm"
        : "bg-[#fffdf9] text-[#271e14] border border-[#e4d4bc] hover:border-[#d97706] hover:shadow-md hover:shadow-amber-900/10",
      cardOut: "bg-[#f5efe4] text-[#7c6a55] border border-[#e5d8c5] opacity-75",
      heading: "text-[#23190f]",
      muted: highContrast ? "text-[#3f2e1c]" : "text-[#6e5840]",
      priceText: highContrast ? "text-[#92400e]" : "text-[#b45309]",
      secondaryPriceText: "text-[#0f766e]",
      skuBadge: highContrast
        ? "bg-[#f2e6d0] text-[#1c130a] border border-[#78532a]"
        : "bg-[#f5ebd9] text-[#4a3723] border border-[#dfcca8]",
      categoryBadge: "bg-amber-100/90 text-amber-950 border border-amber-300/80",
      packagingBadge: "bg-teal-50 text-teal-900 border border-teal-200",
      currencyBadge: "bg-orange-100/90 text-orange-950 border border-orange-300/80",
      ctaBtn:
        "bg-[#b45309] hover:bg-[#92400e] text-white font-black shadow-sm",
      input: highContrast
        ? "bg-white text-[#1c130a] border-2 border-[#78532a]"
        : "bg-white text-[#271e14] border border-[#d6c2a3]",
      divider: "border-[#eadbc4]",
    };
  }

  if (theme === "light") {
    return {
      pageBg: "bg-slate-100 text-slate-900",
      boardShell: highContrast
        ? "bg-white text-slate-950 border-2 border-slate-900"
        : "bg-white text-slate-900 border border-slate-200/90",
      toolbarSurface: highContrast
        ? "bg-slate-100 border-2 border-slate-800 text-slate-950"
        : "bg-slate-50/90 border border-slate-200 text-slate-700",
      modalSurface: highContrast
        ? "bg-white text-slate-950 border-2 border-slate-900 shadow-2xl"
        : "bg-white text-slate-900 border border-slate-200 shadow-2xl",
      modalInput: highContrast
        ? "bg-white text-slate-950 placeholder:text-slate-600 border-2 border-slate-800 focus:border-sky-600 focus:ring-2 focus:ring-sky-500/30 outline-none"
        : "bg-slate-50 text-slate-900 placeholder:text-slate-500 border border-slate-300 focus:bg-white focus:border-sky-500 focus:ring-2 focus:ring-sky-500/25 outline-none",
      secondaryBtn:
        "bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 font-extrabold transition",
      dockSurface: highContrast
        ? "bg-white text-slate-950 border-2 border-slate-900 shadow-2xl"
        : "bg-white/95 text-slate-900 border-2 border-sky-200 shadow-xl backdrop-blur-md",
      cartRow: highContrast
        ? "bg-slate-100 text-slate-950 border-2 border-slate-800"
        : "bg-slate-50 text-slate-900 border border-slate-200",
      chipActive: "bg-sky-600 text-white border-transparent font-black shadow-xs",
      chipIdle:
        "bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold",
      unitTierBtn: highContrast
        ? "bg-sky-700 hover:bg-sky-800 text-white border-2 border-slate-900 font-black"
        : "bg-sky-50 hover:bg-sky-600 text-sky-900 hover:text-white border border-sky-300 font-extrabold",
      availBadgeOk: "bg-emerald-50 text-emerald-800 border border-emerald-200",
      availBadgeLimited: "bg-amber-50 text-amber-900 border border-amber-200",
      availBadgeOut: "bg-slate-100 text-slate-600 border border-slate-300",
      card: highContrast
        ? "bg-white text-slate-950 border-2 border-slate-800 hover:border-sky-700 shadow-sm"
        : "bg-white text-slate-900 border border-slate-200/90 hover:border-sky-500 hover:shadow-md hover:shadow-slate-200/70",
      cardOut: "bg-slate-50 text-slate-400 border border-slate-200 opacity-75",
      heading: "text-slate-950",
      muted: highContrast ? "text-slate-800" : "text-slate-500",
      priceText: highContrast ? "text-sky-900" : "text-sky-700",
      secondaryPriceText: "text-indigo-700",
      skuBadge: highContrast
        ? "bg-slate-100 text-slate-950 border border-slate-700"
        : "bg-slate-100 text-slate-700 border border-slate-200",
      categoryBadge: "bg-sky-50 text-sky-900 border border-sky-200",
      packagingBadge: "bg-slate-100 text-slate-800 border border-slate-200",
      currencyBadge: "bg-indigo-50 text-indigo-900 border border-indigo-200",
      ctaBtn: "bg-sky-600 hover:bg-sky-700 text-white font-black shadow-sm",
      input: highContrast
        ? "bg-white text-slate-950 border-2 border-slate-800"
        : "bg-white text-slate-900 border border-slate-300",
      divider: "border-slate-100",
    };
  }

  // Default: "emerald" (Emerald / Trading Pro)
  return {
    pageBg: "bg-[#eef7f4] text-slate-900",
    boardShell: highContrast
      ? "bg-white dark:bg-slate-950 text-slate-950 dark:text-white border-2 border-emerald-700 dark:border-emerald-400"
      : "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-emerald-200/80 dark:border-emerald-900/60",
    toolbarSurface: highContrast
      ? "bg-emerald-50 dark:bg-emerald-950/60 border-2 border-emerald-700 text-slate-950 dark:text-white"
      : "bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200/80 dark:border-emerald-900/60 text-slate-800 dark:text-slate-200",
    modalSurface: highContrast
      ? "bg-white text-slate-950 border-2 border-emerald-700 shadow-2xl"
      : "bg-white text-slate-900 border border-emerald-200 shadow-2xl",
    modalInput: highContrast
      ? "bg-white text-slate-950 placeholder:text-slate-600 border-2 border-emerald-700 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/30 outline-none"
      : "bg-emerald-50/40 text-slate-900 placeholder:text-slate-500 border border-emerald-300/80 focus:bg-white focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/25 outline-none",
    secondaryBtn:
      "bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-300 font-extrabold transition",
    dockSurface: highContrast
      ? "bg-white text-slate-950 border-2 border-emerald-800 shadow-2xl"
      : "bg-white/95 text-slate-900 border-2 border-emerald-300 shadow-xl backdrop-blur-md",
    cartRow: highContrast
      ? "bg-emerald-50 text-slate-950 border-2 border-emerald-700"
      : "bg-emerald-50/45 text-slate-900 border border-emerald-200/80",
    chipActive: "bg-emerald-600 text-white border-transparent font-black shadow-xs",
    chipIdle:
      "bg-white hover:bg-emerald-50 text-slate-700 border border-emerald-200 font-bold",
    unitTierBtn: highContrast
      ? "bg-emerald-700 hover:bg-emerald-800 text-white border-2 border-emerald-950 font-black"
      : "bg-emerald-50 hover:bg-emerald-600 text-emerald-900 hover:text-white border border-emerald-300 font-extrabold",
    availBadgeOk: "bg-emerald-100 text-emerald-900 border border-emerald-200",
    availBadgeLimited: "bg-amber-100 text-amber-900 border border-amber-200",
    availBadgeOut: "bg-slate-100 text-slate-600 border border-slate-300",
    card: highContrast
      ? "bg-white dark:bg-slate-900 text-slate-950 dark:text-white border-2 border-emerald-700 dark:border-emerald-400 hover:border-emerald-800 shadow-sm"
      : "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-emerald-200/75 dark:border-slate-700 hover:border-emerald-500 hover:shadow-md hover:shadow-emerald-900/10",
    cardOut:
      "bg-slate-50/80 dark:bg-slate-900/40 text-slate-400 border border-slate-200 dark:border-slate-800 opacity-75",
    heading: "text-slate-950 dark:text-white",
    muted: highContrast ? "text-slate-800 dark:text-slate-200" : "text-slate-500 dark:text-slate-400",
    priceText: "text-emerald-700 dark:text-emerald-300",
    secondaryPriceText: "text-indigo-700 dark:text-indigo-300",
    skuBadge: highContrast
      ? "bg-emerald-50 text-emerald-950 border border-emerald-700"
      : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700",
    categoryBadge:
      "bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border border-emerald-200/80 dark:border-emerald-800/60",
    packagingBadge:
      "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 border border-indigo-200/80 dark:border-indigo-800/60",
    currencyBadge:
      "bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-200/80 dark:border-amber-800/60",
    ctaBtn: "accent-bg font-extrabold shadow-sm",
    input: highContrast
      ? "bg-white dark:bg-slate-950 text-slate-950 dark:text-white border-2 border-emerald-700"
      : "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700",
    divider: "border-emerald-100/80 dark:border-slate-800",
  };
}

export function usePortalCatalogPreferences(options?: {
  externalTheme?: ThemeName;
  onExternalThemeChange?: (next: ThemeName) => void;
}) {
  const [viewMode, setViewModeState] = useState<PortalCatalogViewMode>("card");
  const [catalogTheme, setCatalogThemeState] = useState<PortalCatalogThemeId>(() =>
    options?.externalTheme ? normalizeCatalogTheme(options.externalTheme) : "emerald"
  );
  const [dir, setDirState] = useState<"rtl" | "ltr">("rtl");
  const [highContrast, setHighContrastState] = useState(false);

  const externalThemeProp = options?.externalTheme;

  useEffect(() => {
    if (typeof window === "undefined") return;
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      try {
        const savedView = window.localStorage.getItem(CATALOG_VIEW_STORAGE_KEY);
        if (savedView) setViewModeState(normalizeCatalogView(savedView));

        const savedTheme =
          window.localStorage.getItem(CATALOG_THEME_STORAGE_KEY) ||
          readStoredThemePreset(PORTAL_THEME_STORAGE_KEY, "emerald");
        if (savedTheme) setCatalogThemeState(normalizeCatalogTheme(savedTheme));

        const savedDir = window.localStorage.getItem(CATALOG_DIR_STORAGE_KEY);
        if (savedDir === "ltr" || savedDir === "rtl") setDirState(savedDir);

        const savedHc = window.localStorage.getItem(CATALOG_HC_STORAGE_KEY);
        if (savedHc === "1") setHighContrastState(true);
      } catch {
        // ignore storage restriction
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!externalThemeProp) return;
    if (
      externalThemeProp === "dark" ||
      externalThemeProp === "light" ||
      externalThemeProp === "emerald" ||
      externalThemeProp === "sand"
    ) {
      let active = true;
      Promise.resolve().then(() => {
        if (active) setCatalogThemeState(externalThemeProp);
      });
      return () => {
        active = false;
      };
    }
    return undefined;
  }, [externalThemeProp]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onSync = () => {
      try {
        const v = window.localStorage.getItem(CATALOG_VIEW_STORAGE_KEY);
        if (v) setViewModeState(normalizeCatalogView(v));
        const t = window.localStorage.getItem(CATALOG_THEME_STORAGE_KEY);
        if (t) setCatalogThemeState(normalizeCatalogTheme(t));
        const d = window.localStorage.getItem(CATALOG_DIR_STORAGE_KEY);
        if (d === "ltr" || d === "rtl") setDirState(d);
        const hc = window.localStorage.getItem(CATALOG_HC_STORAGE_KEY);
        setHighContrastState(hc === "1");
      } catch {
        // ignore
      }
    };
    window.addEventListener(CATALOG_PREFS_EVENT, onSync);
    return () => window.removeEventListener(CATALOG_PREFS_EVENT, onSync);
  }, []);

  const broadcast = useCallback(() => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(CATALOG_PREFS_EVENT));
    }
  }, []);

  const setViewMode = useCallback(
    (next: PortalCatalogViewMode) => {
      setViewModeState(next);
      try {
        window.localStorage.setItem(CATALOG_VIEW_STORAGE_KEY, next);
      } catch {
        // ignore
      }
      broadcast();
    },
    [broadcast]
  );

  const setCatalogTheme = useCallback(
    (next: PortalCatalogThemeId) => {
      setCatalogThemeState(next);
      try {
        window.localStorage.setItem(CATALOG_THEME_STORAGE_KEY, next);
      } catch {
        // ignore
      }
      if (options?.onExternalThemeChange) {
        options.onExternalThemeChange(next);
      } else {
        applyThemeToDocument(next, undefined, PORTAL_THEME_STORAGE_KEY);
      }
      broadcast();
    },
    [options, broadcast]
  );

  const toggleDir = useCallback(() => {
    setDirState((prev) => {
      const next = prev === "rtl" ? "ltr" : "rtl";
      try {
        window.localStorage.setItem(CATALOG_DIR_STORAGE_KEY, next);
      } catch {
        // ignore
      }
      setTimeout(broadcast, 0);
      return next;
    });
  }, [broadcast]);

  const toggleHighContrast = useCallback(() => {
    setHighContrastState((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(CATALOG_HC_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      setTimeout(broadcast, 0);
      return next;
    });
  }, [broadcast]);

  return {
    viewMode,
    setViewMode,
    catalogTheme,
    setCatalogTheme,
    dir,
    lang: (dir === "rtl" ? "ar" : "en") as "ar" | "en",
    toggleDir,
    highContrast,
    toggleHighContrast,
    styles: getCatalogThemeStyles(catalogTheme, highContrast),
  };
}

interface PortalCatalogViewThemeBarProps {
  viewMode: PortalCatalogViewMode;
  onChangeViewMode: (next: PortalCatalogViewMode) => void;
  catalogTheme: PortalCatalogThemeId;
  onChangeCatalogTheme: (next: PortalCatalogThemeId) => void;
  dir: "rtl" | "ltr";
  onToggleDir: () => void;
  highContrast: boolean;
  onToggleHighContrast: () => void;
  toolbarSurfaceClass: string;
}

function renderViewIcon(id: PortalCatalogViewMode) {
  switch (id) {
    case "list":
      return <List className="w-3.5 h-3.5 shrink-0" />;
    case "card":
      return <LayoutGrid className="w-3.5 h-3.5 shrink-0" />;
    case "small_icons":
      return <Grid3x3 className="w-3.5 h-3.5 shrink-0" />;
    case "medium_icons":
      return <Grid2x2 className="w-3.5 h-3.5 shrink-0" />;
    case "large_icons":
      return <Maximize2 className="w-3.5 h-3.5 shrink-0" />;
  }
}

export function PortalCatalogViewThemeBar({
  viewMode,
  onChangeViewMode,
  catalogTheme,
  onChangeCatalogTheme,
  dir,
  onToggleDir,
  highContrast,
  onToggleHighContrast,
  toolbarSurfaceClass,
}: PortalCatalogViewThemeBarProps) {
  const isAr = dir === "rtl";

  return (
    <div
      dir={dir}
      data-testid="portal-catalog-view-theme-bar"
      className={`rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2.5 text-[11px] transition-colors ${toolbarSurfaceClass}`}
    >
      {/* 5-Mode View Switcher */}
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label={isAr ? "نمط عرض الأصناف" : "Catalog view mode"}>
        <span className="px-1.5 font-extrabold opacity-75 hidden sm:inline">
          {isAr ? "العرض:" : "View:"}
        </span>
        {PORTAL_CATALOG_VIEWS.map((v) => {
          const active = viewMode === v.id;
          return (
            <button
              key={v.id}
              type="button"
              aria-pressed={active}
              title={isAr ? v.labelAr : v.labelEn}
              data-testid={`portal-catalog-view-${v.id}`}
              onClick={() => onChangeViewMode(v.id)}
              className={`px-2.5 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                active
                  ? "accent-bg shadow-xs"
                  : "hover:bg-black/5 dark:hover:bg-white/10 opacity-85 hover:opacity-100"
              }`}
            >
              {renderViewIcon(v.id)}
              <span>{isAr ? v.shortAr : v.shortEn}</span>
            </button>
          );
        })}
      </div>

      {/* 4-Preset Theme Switcher + RTL/LTR + High Contrast */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={isAr ? "سمة بطاقات الكتالوج" : "Catalog card theme"}
        >
          <Palette className="w-3.5 h-3.5 opacity-70 hidden sm:inline ms-1" />
          {PORTAL_CATALOG_THEMES.map((t) => {
            const active = catalogTheme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={active}
                title={isAr ? `${t.labelAr} (${t.labelEn})` : t.labelEn}
                data-testid={`portal-catalog-theme-${t.id}`}
                onClick={() => onChangeCatalogTheme(t.id)}
                className={`px-2 py-1 rounded-xl font-bold inline-flex items-center gap-1.5 border transition cursor-pointer ${
                  active
                    ? "border-current ring-2 ring-emerald-500/30 bg-black/5 dark:bg-white/10 font-black"
                    : "border-transparent hover:border-slate-300 dark:hover:border-slate-600 opacity-85 hover:opacity-100"
                }`}
              >
                <span
                  aria-hidden="true"
                  style={{
                    backgroundColor: t.swatch,
                    boxShadow: `inset 0 0 0 1.5px ${t.ringSwatch}`,
                  }}
                  className="w-3 h-3 rounded-full shrink-0"
                />
                <span className="hidden md:inline">{isAr ? t.labelAr : t.labelEn}</span>
              </button>
            );
          })}
        </div>

        <span className="h-4 w-px bg-current opacity-20 hidden sm:inline" />

        <button
          type="button"
          onClick={onToggleDir}
          data-testid="portal-catalog-dir-toggle"
          title={isAr ? "التبديل بين العربية (RTL) والإنجليزية (LTR)" : "Switch RTL / LTR direction"}
          className="px-2 py-1 rounded-xl border border-current/20 hover:border-current/40 font-bold inline-flex items-center gap-1 transition cursor-pointer"
        >
          <Languages className="w-3.5 h-3.5" />
          <span>{dir === "rtl" ? "RTL" : "LTR"}</span>
        </button>

        <button
          type="button"
          aria-pressed={highContrast}
          onClick={onToggleHighContrast}
          data-testid="portal-catalog-hc-toggle"
          title={isAr ? "تفعيل وضع التباين العالي للوضوح الفائق" : "Toggle High Contrast mode"}
          className={`px-2 py-1 rounded-xl border font-bold inline-flex items-center gap-1 transition cursor-pointer ${
            highContrast
              ? "accent-bg border-transparent"
              : "border-current/20 hover:border-current/40 opacity-85"
          }`}
        >
          <Contrast className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{isAr ? "تباين عالٍ" : "High Contrast"}</span>
        </button>
      </div>
    </div>
  );
}
