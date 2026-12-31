"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, Globe2, ShoppingBag, ShoppingCart, Store } from "lucide-react";
import { ThemeSwitcherControl } from "@/components/ThemeSwitcherControl";
import { MotionModeToggle } from "@/components/SlideMotion";
import {
  applyThemeToDocument,
  readStoredThemePreset,
  THEME_STORAGE_KEY,
} from "@/lib/themeEngine";
import type { LanguageCode, ThemeName } from "@/types/uas";
import type {
  MarketplaceCatalogItemDto,
  MarketplaceCategoryFacetDto,
  MarketplaceMerchantDto,
} from "@/lib/marketplace/marketplaceService";
import { PanoramicMarketplaceShowcase } from "@/components/marketplace/PanoramicMarketplaceShowcase";

export interface MarketplacePageClientProps {
  displayRootDomain: string;
  initialMerchants: MarketplaceMerchantDto[];
  initialCategories: MarketplaceCategoryFacetDto[];
  initialItems: MarketplaceCatalogItemDto[];
  initialPagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  initialTenantSlug?: string;
  initialCategory?: string;
  initialQuery?: string;
  initialItemKey?: string;
  initialFeaturedItem?: MarketplaceCatalogItemDto | null;
  initialB2bMode?: boolean;
}

const noopSubscribe = () => () => {};

export function MarketplacePageClient({
  displayRootDomain,
  initialMerchants,
  initialCategories,
  initialItems,
  initialPagination,
  initialTenantSlug = "",
  initialCategory = "",
  initialQuery = "",
  initialItemKey = "",
  initialFeaturedItem = null,
  initialB2bMode = false,
}: MarketplacePageClientProps) {
  const [lang, setLang] = useState<LanguageCode>("ar");
  const [theme, setTheme] = useState<ThemeName>("emerald");
  const [cartCount, setCartCount] = useState(0);
  const [openCartSignal, setOpenCartSignal] = useState(0);
  const isHydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const isAr = lang === "ar";

  useEffect(() => {
    Promise.resolve().then(() => {
      const storedTheme = readStoredThemePreset(THEME_STORAGE_KEY, "emerald");
      setTheme(storedTheme);
      applyThemeToDocument(storedTheme, null, THEME_STORAGE_KEY);
      try {
        const storedLang = window.localStorage.getItem("uas_lang");
        if (storedLang === "en" || storedLang === "ar") {
          setLang(storedLang);
          document.documentElement.lang = storedLang;
          document.documentElement.dir = storedLang === "ar" ? "rtl" : "ltr";
        }
      } catch {
        // Ignore storage errors
      }
    });
  }, []);

  const handleChangeTheme = (next: ThemeName) => {
    setTheme(next);
    applyThemeToDocument(next, null, THEME_STORAGE_KEY);
  };

  const handleToggleLang = () => {
    const next: LanguageCode = isAr ? "en" : "ar";
    setLang(next);
    if (typeof document !== "undefined") {
      document.documentElement.lang = next;
      document.documentElement.dir = next === "ar" ? "rtl" : "ltr";
    }
    try {
      window.localStorage.setItem("uas_lang", next);
    } catch {
      // Ignore storage errors
    }
  };

  const homeUrl =
    isHydrated &&
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(window.location.hostname))
      ? "/"
      : `https://${displayRootDomain}`;

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      className="min-h-screen flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)] overflow-x-clip"
    >
      {/* Top Marketplace Navigation Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-color)] bg-[var(--glass-nav)] backdrop-blur-xl shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <a
              href={homeUrl}
              className="w-10 h-10 rounded-2xl accent-bg flex items-center justify-center shadow-md shrink-0"
              aria-label={isAr ? "الصفحة الرئيسية" : "Platform Home"}
            >
              <ShoppingBag className="w-5 h-5" />
            </a>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-black text-sm sm:text-base truncate">
                  {isAr ? "السوق التجاري المباشر" : "Live Commercial Marketplace"}
                </h1>
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black font-mono" dir="ltr">
                  market.{displayRootDomain}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] truncate">
                {isAr
                  ? "تسوق الجملة والتجزئة مباشرة من التجار المعتمدين • طلب سريع وواتساب"
                  : "Direct wholesale & retail from verified merchants • Fast checkout & WhatsApp"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <ThemeSwitcherControl
              theme={theme}
              lang={lang}
              compact
              testId="marketplace-theme-switcher"
              onChangeTheme={handleChangeTheme}
            />

            <MotionModeToggle lang={lang} />

            <button
              type="button"
              onClick={handleToggleLang}
              className="px-2.5 sm:px-3 py-1.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] text-[11px] font-bold flex items-center gap-1.5 hover:border-[var(--accent)] transition"
            >
              <Globe2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{isAr ? "English" : "العربية"}</span>
            </button>

            <button
              type="button"
              onClick={() => setOpenCartSignal((s) => s + 1)}
              className="relative px-3 py-1.5 rounded-xl accent-bg text-[11px] font-black flex items-center gap-1.5 shadow-sm hover:opacity-95 transition"
              data-testid="marketplace-header-cart-btn"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{isAr ? "السلة" : "Cart"}</span>
              {cartCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-black/25 text-[10px] font-black">
                  {cartCount}
                </span>
              )}
            </button>

            <a
              href={homeUrl}
              className="hidden md:inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] text-[11px] font-extrabold hover:border-[var(--accent)] transition"
            >
              <Store className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{isAr ? "منصة التجارة" : "Trading ERP"}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </header>

      {/* Main Panoramic Showcase & Catalog */}
      <main className="flex-1">
        <PanoramicMarketplaceShowcase
          isAr={isAr}
          displayRootDomain={displayRootDomain}
          initialMerchants={initialMerchants}
          initialCategories={initialCategories}
          initialItems={initialItems}
          initialPagination={initialPagination}
          initialTenantSlug={initialTenantSlug}
          initialCategory={initialCategory}
          initialQuery={initialQuery}
          initialItemKey={initialItemKey}
          initialFeaturedItem={initialFeaturedItem}
          initialB2bMode={initialB2bMode}
          externalCartOpenSignal={openCartSignal}
          onCartCountChange={setCartCount}
        />
      </main>

      {/* Clean Footer */}
      <footer className="border-t border-[var(--border-color)] bg-[var(--bg-card)]/70 py-5 px-4 sm:px-6 text-center text-[11px] text-[var(--text-secondary)]">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold">
            {isAr
              ? `السوق التجاري المباشر — ${displayRootDomain}`
              : `Live Commercial Marketplace — ${displayRootDomain}`}
          </span>
          <div className="flex items-center gap-4 font-bold">
            <a href={homeUrl} className="hover:text-[var(--accent)] transition">
              {isAr ? "الرئيسية" : "Home"}
            </a>
            <a href={`${homeUrl}/privacy`} className="hover:text-[var(--accent)] transition">
              {isAr ? "الخصوصية" : "Privacy"}
            </a>
            <a href={`${homeUrl}/terms`} className="hover:text-[var(--accent)] transition">
              {isAr ? "الشروط" : "Terms"}
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
