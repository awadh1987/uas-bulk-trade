"use client";

import { useEffect, useSyncExternalStore } from "react";
import { Check, Eye, EyeOff, Layers, Palette, Sparkles } from "lucide-react";
import {
  ACCENT_PALETTES,
  DEFAULT_UI_APPEARANCE,
  applyUiAppearanceToDocument,
  readStoredUiAppearance,
  subscribeUiAppearance,
  updateUiAppearance,
  type AccentPaletteId,
  type GlassIntensity,
  type UiAppearancePrefs,
} from "@/lib/themeEngine";

const getServerAppearanceSnapshot = (): UiAppearancePrefs => DEFAULT_UI_APPEARANCE;

export function useUiAppearance(): {
  prefs: UiAppearancePrefs;
  setPrefs: (partial: Partial<UiAppearancePrefs>) => UiAppearancePrefs;
} {
  const prefs = useSyncExternalStore(
    subscribeUiAppearance,
    readStoredUiAppearance,
    getServerAppearanceSnapshot
  );

  useEffect(() => {
    applyUiAppearanceToDocument(prefs);
  }, [prefs]);

  return {
    prefs,
    setPrefs: updateUiAppearance,
  };
}

interface ThemeGlassCustomizerProps {
  lang: "ar" | "en";
  compact?: boolean;
  showLauncherToggle?: boolean;
}

const INTENSITY_OPTIONS: Array<{
  id: GlassIntensity;
  labelAr: string;
  labelEn: string;
}> = [
  { id: "subtle", labelAr: "خفيف", labelEn: "Subtle" },
  { id: "frosted", labelAr: "زجاجي", labelEn: "Frosted" },
  { id: "solid", labelAr: "صلب", labelEn: "Solid" },
];

export function ThemeGlassCustomizer({
  lang,
  compact = false,
  showLauncherToggle = true,
}: ThemeGlassCustomizerProps) {
  const isAr = lang === "ar";
  const { prefs, setPrefs } = useUiAppearance();

  const handlePalette = (palette: AccentPaletteId) => {
    setPrefs({ accentPalette: palette });
  };

  const handleGlassToggle = () => {
    const nextEnabled = !prefs.glassEnabled;
    setPrefs({
      glassEnabled: nextEnabled,
      glassIntensity: nextEnabled
        ? prefs.glassIntensity === "solid"
          ? "frosted"
          : prefs.glassIntensity
        : "solid",
    });
  };

  const handleIntensity = (intensity: GlassIntensity) => {
    setPrefs({
      glassEnabled: intensity !== "solid",
      glassIntensity: intensity,
    });
  };

  return (
    <div
      data-testid="theme-glass-customizer"
      dir={isAr ? "rtl" : "ltr"}
      className={
        compact
          ? "space-y-2.5 text-[11px]"
          : "p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-900/50 space-y-3 text-xs"
      }
    >
      {/* Header + Glass Toggle */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 font-extrabold text-slate-800 dark:text-slate-100">
          <Palette className="w-3.5 h-3.5 accent-text shrink-0" />
          <span>{isAr ? "ألوان الواجهة والزجاج الشفاف" : "Palette & Glass Theme"}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={prefs.glassEnabled}
          data-testid="glass-theme-toggle"
          onClick={handleGlassToggle}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-extrabold border transition-all ${
            prefs.glassEnabled
              ? "accent-bg border-transparent shadow-xs"
              : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600"
          }`}
        >
          <Sparkles className="w-3 h-3" />
          <span>
            {prefs.glassEnabled
              ? isAr
                ? "الزجاج: مفعّل"
                : "Glass: On"
              : isAr
                ? "الزجاج: مطفأ"
                : "Glass: Off"}
          </span>
        </button>
      </div>

      {/* 6 Color Palette Swatches */}
      <div className="space-y-1.5">
        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
          {isAr ? "لوحة الألوان المفضلة:" : "Accent Palette:"}
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
          {ACCENT_PALETTES.map((pal) => {
            const active = prefs.accentPalette === pal.id;
            return (
              <button
                key={pal.id}
                type="button"
                data-testid={`palette-swatch-${pal.id}`}
                aria-pressed={active}
                onClick={() => handlePalette(pal.id)}
                title={isAr ? pal.labelAr : pal.labelEn}
                className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-xl border text-[10px] font-bold transition-all ${
                  active
                    ? "border-slate-900 dark:border-white bg-white dark:bg-slate-800 shadow-sm ring-1 ring-slate-900/20 dark:ring-white/30"
                    : "border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-900/60 hover:border-slate-400"
                }`}
              >
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0 flex items-center justify-center shadow-inner ring-1 ring-black/10"
                  style={{
                    background: `linear-gradient(135deg, ${pal.swatch}, ${pal.swatchAlt})`,
                  }}
                >
                  {active && <Check className="w-2.5 h-2.5 text-white stroke-[3]" />}
                </span>
                <span className="truncate text-slate-800 dark:text-slate-100">
                  {isAr ? pal.labelAr : pal.labelEn}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Glass Intensity Segmented Control */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
          <Layers className="w-3 h-3" />
          <span>{isAr ? "كثافة التمويه الزجاجي:" : "Glass Intensity:"}</span>
        </div>
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
          {INTENSITY_OPTIONS.map((opt) => {
            const active =
              (prefs.glassEnabled ? prefs.glassIntensity : "solid") === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`glass-intensity-${opt.id}`}
                aria-pressed={active}
                onClick={() => handleIntensity(opt.id)}
                className={`py-1 px-2 rounded-lg text-[10.5px] font-extrabold transition-all ${
                  active
                    ? "bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                }`}
              >
                {isAr ? opt.labelAr : opt.labelEn}
              </button>
            );
          })}
        </div>
      </div>

      {/* Show / Hide Floating AI Launcher Toggle */}
      {showLauncherToggle && (
        <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/80 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="font-bold text-[11px] text-slate-800 dark:text-slate-100">
              {isAr ? "أيقونة المساعد الذكي العائمة" : "Floating AI Launcher"}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
              {isAr
                ? "إظهار أو إخفاء زر المساعد أسفل الشاشة (يمكن فتحه دائماً من الشريط العلوي)"
                : "Show or hide the floating bottom trigger (always reachable from top bar)"}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.showFloatingAiLauncher}
            data-testid="toggle-floating-ai-launcher"
            onClick={() =>
              setPrefs({ showFloatingAiLauncher: !prefs.showFloatingAiLauncher })
            }
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[10.5px] font-extrabold border shrink-0 transition-all ${
              prefs.showFloatingAiLauncher
                ? "accent-bg border-transparent shadow-xs"
                : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600"
            }`}
          >
            {prefs.showFloatingAiLauncher ? (
              <Eye className="w-3.5 h-3.5" />
            ) : (
              <EyeOff className="w-3.5 h-3.5" />
            )}
            <span>
              {prefs.showFloatingAiLauncher
                ? isAr
                  ? "ظاهر"
                  : "Shown"
                : isAr
                  ? "مخفي"
                  : "Hidden"}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
