"use client";

import type { CSSProperties } from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Globe2,
  MessageCircle,
  ShoppingBag,
  ShoppingCart,
  Store,
} from "lucide-react";
import { ThemeSwitcherControl } from "@/components/ThemeSwitcherControl";
import { MotionModeToggle } from "@/components/SlideMotion";
import {
  applyThemeToDocument,
  normalizeThemePreset,
  readStoredThemePreset,
  THEME_STORAGE_KEY,
} from "@/lib/themeEngine";
import type { LanguageCode, ThemeName } from "@/types/uas";
import type {
  MarketplaceCatalogItemDto,
  MarketplaceCategoryFacetDto,
  MarketplaceMerchantDto,
  TenantStorefrontBrandingDto,
} from "@/lib/marketplace/marketplaceService";
import { PanoramicMarketplaceShowcase } from "@/components/marketplace/PanoramicMarketplaceShowcase";

export interface MarketplacePageClientProps {
  displayRootDomain: string;
  hubUrl?: string;
  lockedTenantSlug?: string | null;
  storefrontBranding?: TenantStorefrontBrandingDto | null;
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

function darkenHex(hex: string, factor = 0.85): string {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return "#047857";
  const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

function hexToRgba(hex: string, alpha = 0.14): string {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return `rgba(5, 150, 105, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function MarketplacePageClient({
  displayRootDomain,
  hubUrl,
  lockedTenantSlug = null,
  storefrontBranding = null,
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
  const isLockedStore = Boolean(lockedTenantSlug);
  const showHubSwitcher = isLockedStore && !storefrontBranding?.whiteLabelEnabled;
  const themeStorageKey = lockedTenantSlug
    ? `${THEME_STORAGE_KEY}_store_${lockedTenantSlug}`
    : THEME_STORAGE_KEY;

  const defaultLangFromStore: LanguageCode = storefrontBranding?.defaultLang || "ar";
  const defaultThemeFromStore: ThemeName = normalizeThemePreset(
    storefrontBranding?.defaultTheme || "emerald"
  );

  const [lang, setLang] = useState<LanguageCode>(defaultLangFromStore);
  const [theme, setTheme] = useState<ThemeName>(defaultThemeFromStore);
  const [cartCount, setCartCount] = useState(0);
  const [openCartSignal, setOpenCartSignal] = useState(0);
  const isHydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const isAr = lang === "ar";

  useEffect(() => {
    Promise.resolve().then(() => {
      const storedTheme = readStoredThemePreset(themeStorageKey, defaultThemeFromStore);
      setTheme(storedTheme);
      applyThemeToDocument(storedTheme, null, themeStorageKey);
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
      if (storefrontBranding?.effectiveFaviconUrl) {
        for (const rel of ["icon", "shortcut icon", "apple-touch-icon"]) {
          let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
          if (!link) {
            link = document.createElement("link");
            link.rel = rel;
            document.head.appendChild(link);
          }
          link.href = storefrontBranding.effectiveFaviconUrl;
        }
      }
    });
  }, [defaultThemeFromStore, storefrontBranding?.effectiveFaviconUrl, themeStorageKey]);

  const handleChangeTheme = (next: ThemeName) => {
    setTheme(next);
    applyThemeToDocument(next, null, themeStorageKey);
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

  const isLocalBrowser =
    isHydrated &&
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(window.location.hostname));

  const homeUrl = isLocalBrowser
    ? "/"
    : storefrontBranding?.tenantUrl || `https://${displayRootDomain}`;

  const effectiveHubUrl = isLocalBrowser
    ? "/marketplace"
    : hubUrl || `https://market.${displayRootDomain}`;

  const storeBrandColor = storefrontBranding?.brandColor || "#059669";
  const storeAccentColor = storefrontBranding?.accentColor || darkenHex(storeBrandColor, 0.85);
  const storeAccentStyle: CSSProperties | undefined = storefrontBranding
    ? ({
        "--store-primary": storeBrandColor,
        "--store-accent": storeAccentColor,
        "--store-surface": hexToRgba(storeBrandColor, 0.08),
        "--tenant-accent": storeBrandColor,
        "--tenant-accent-hover": darkenHex(storeBrandColor, 0.85),
        "--tenant-accent-soft": hexToRgba(storeBrandColor, 0.14),
      } as CSSProperties)
    : undefined;

  const storeTitle = storefrontBranding
    ? isAr
      ? `متجر ${storefrontBranding.nameAr}`
      : `${storefrontBranding.nameEn} Store`
    : isAr
      ? "السوق التجاري المباشر"
      : "Live Commercial Marketplace";

  const storeSubtitle = storefrontBranding
    ? isAr
      ? storefrontBranding.taglineAr || "متجر جملة وتجزئة معتمد • طلب سريع وواتساب"
      : storefrontBranding.taglineEn || "Verified wholesale & retail storefront • Fast cart & WhatsApp"
    : isAr
      ? "تسوق الجملة والتجزئة مباشرة من التجار المعتمدين • طلب سريع وواتساب"
      : "Direct wholesale & retail from verified merchants • Fast checkout & WhatsApp";

  const storeHostLabel = storefrontBranding
    ? `market-${storefrontBranding.tenantSlug}.${displayRootDomain}`
    : `market.${displayRootDomain}`;

  const storeWhatsAppHref = storefrontBranding?.whatsappPhone
    ? `https://wa.me/${storefrontBranding.whatsappPhone}?text=${encodeURIComponent(
        isAr
          ? `مرحباً ${storefrontBranding.nameAr}، أتواصل معكم عبر متجركم الإلكتروني.`
          : `Hello ${storefrontBranding.nameEn}, contacting you from your online storefront.`
      )}`
    : null;

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      style={storeAccentStyle}
      data-testid={isLockedStore ? "branded-tenant-storefront" : "central-marketplace-hub"}
      className="min-h-screen flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)] overflow-x-clip pb-20 sm:pb-0"
    >
      {/* Subtle Top Switcher back to Central Hub (hidden when whiteLabelEnabled) */}
      {showHubSwitcher && (
        <div className="bg-slate-900 text-white/90 text-[11px] px-4 py-1.5 border-b border-white/10">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-2">
            <a
              href={effectiveHubUrl}
              data-testid="back-to-central-hub-link"
              className="inline-flex items-center gap-1.5 font-bold hover:text-emerald-300 transition"
            >
              <ArrowRight className={`w-3.5 h-3.5 ${isAr ? "" : "rotate-180"}`} />
              <span>
                {isAr
                  ? `العودة للسوق الجامع (market.${displayRootDomain})`
                  : `Back to Central Hub (market.${displayRootDomain})`}
              </span>
            </a>
            {storefrontBranding && (
              <span className="hidden sm:inline-flex items-center gap-1 text-emerald-300 font-bold">
                <BadgeCheck className="w-3.5 h-3.5" />
                <span>{isAr ? "متجر تاجر معتمد" : "Verified Merchant Store"}</span>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Top Marketplace / Branded Store Navigation Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-color)] bg-[var(--glass-nav)] backdrop-blur-xl shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <a
              href={storefrontBranding ? (isLocalBrowser ? `/marketplace?tenant=${encodeURIComponent(storefrontBranding.tenantSlug)}` : storefrontBranding.marketplaceUrl) : homeUrl}
              className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl flex items-center justify-center shadow-md shrink-0 overflow-hidden border border-white/20"
              style={
                storefrontBranding
                  ? { backgroundColor: storefrontBranding.logoUrl ? "#ffffff" : storeBrandColor }
                  : undefined
              }
              aria-label={storeTitle}
            >
              {storefrontBranding?.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={storefrontBranding.logoUrl}
                  alt={storefrontBranding.nameAr}
                  className="w-full h-full object-contain p-0.5 bg-white"
                />
              ) : storefrontBranding ? (
                <span className="text-white font-black text-sm">
                  {storefrontBranding.brandShortMark || storefrontBranding.nameAr.slice(0, 1)}
                </span>
              ) : (
                <span className="w-full h-full accent-bg flex items-center justify-center">
                  <ShoppingBag className="w-5 h-5" />
                </span>
              )}
            </a>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-black text-sm sm:text-base truncate" data-testid="marketplace-store-title">
                  {storeTitle}
                </h1>
                {storefrontBranding && (
                  <BadgeCheck
                    className="w-4 h-4 shrink-0"
                    style={{ color: storeBrandColor }}
                  />
                )}
                <span
                  className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black font-mono"
                  style={
                    storefrontBranding
                      ? {
                          backgroundColor: hexToRgba(storeBrandColor, 0.14),
                          color: storeBrandColor,
                        }
                      : undefined
                  }
                  dir="ltr"
                >
                  {storefrontBranding ? (
                    storeHostLabel
                  ) : (
                    <span className="px-2 py-0.5 -mx-2 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                      {storeHostLabel}
                    </span>
                  )}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] truncate">
                {storeSubtitle}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0 max-w-full">
            {storeWhatsAppHref && (
              <a
                href={storeWhatsAppHref}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="storefront-header-whatsapp-btn"
                className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-[#25D366] hover:bg-[#1fb858] text-slate-950 text-[11px] font-black flex items-center gap-1.5 shadow-sm transition whitespace-nowrap"
              >
                <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">{isAr ? "واتساب" : "WhatsApp"}</span>
              </a>
            )}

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
              className="px-2.5 sm:px-3 py-1.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] text-[11px] font-bold flex items-center gap-1.5 hover:border-[var(--accent)] transition whitespace-nowrap"
            >
              <Globe2 className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{isAr ? "English" : "العربية"}</span>
            </button>

            <button
              type="button"
              onClick={() => setOpenCartSignal((s) => s + 1)}
              className="relative px-3 py-1.5 rounded-xl text-white text-[11px] font-black flex items-center gap-1.5 shadow-sm hover:opacity-95 transition accent-bg whitespace-nowrap"
              style={storefrontBranding ? { backgroundColor: storeBrandColor } : undefined}
              data-testid="marketplace-header-cart-btn"
            >
              <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{isAr ? "السلة" : "Cart"}</span>
              {cartCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-black/25 text-[10px] font-black">
                  {cartCount}
                </span>
              )}
            </button>

            {!storefrontBranding?.whiteLabelEnabled && (
              <a
                href={homeUrl}
                className="hidden md:inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] text-[11px] font-extrabold hover:border-[var(--accent)] transition whitespace-nowrap"
              >
                <Store className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>
                  {storefrontBranding
                    ? isAr
                      ? "الرئيسية"
                      : "Home"
                    : isAr
                      ? "منصة التجارة"
                      : "Trading ERP"}
                </span>
                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
              </a>
            )}
          </div>
        </div>
      </header>

      {/* Dedicated Per-Tenant Branded Hero Banner (only on market-<tenant>) */}
      {storefrontBranding && (
        <section
          data-testid="storefront-branded-hero"
          className="border-b border-[var(--border-color)]"
          style={{
            background: `linear-gradient(135deg, ${hexToRgba(storeBrandColor, 0.14)} 0%, ${hexToRgba(storeAccentColor, 0.06)} 55%, transparent 100%)`,
          }}
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-5">
            <div className="flex items-start sm:items-center gap-4 min-w-0">
              <div
                className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl shadow-lg border-2 border-white/70 dark:border-slate-700 overflow-hidden shrink-0 flex items-center justify-center"
                style={{ backgroundColor: storefrontBranding.logoUrl ? "#ffffff" : storeBrandColor }}
              >
                {storefrontBranding.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={storefrontBranding.logoUrl}
                    alt={storefrontBranding.nameAr}
                    className="w-full h-full object-contain p-1 bg-white"
                  />
                ) : (
                  <span className="text-white font-black text-2xl">
                    {storefrontBranding.brandShortMark || storefrontBranding.nameAr.slice(0, 1)}
                  </span>
                )}
              </div>
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg sm:text-2xl font-black text-[var(--text-primary)] truncate">
                    {isAr ? storefrontBranding.nameAr : storefrontBranding.nameEn}
                  </h2>
                  <span
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black text-white shadow-xs"
                    style={{ backgroundColor: storeBrandColor }}
                  >
                    <BadgeCheck className="w-3 h-3" />
                    <span>{isAr ? "تاجر معتمد" : "Verified Merchant"}</span>
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] max-w-2xl leading-relaxed">
                  {isAr
                    ? storefrontBranding.descriptionAr || storefrontBranding.taglineAr
                    : storefrontBranding.descriptionEn || storefrontBranding.taglineEn}
                </p>
                {storefrontBranding.contactAddress && (
                  <p className="text-[11px] font-bold text-[var(--text-secondary)]">
                    📍 {storefrontBranding.contactAddress}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {storeWhatsAppHref && (
                <a
                  href={storeWhatsAppHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="storefront-hero-whatsapp-btn"
                  className="px-4 py-2.5 rounded-xl bg-[#25D366] hover:bg-[#1fb858] text-slate-950 text-xs font-black inline-flex items-center gap-2 shadow-sm transition"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>{isAr ? "تواصل مباشر عبر واتساب" : "Direct WhatsApp"}</span>
                </a>
              )}
              <a
                href={
                  isLocalBrowser
                    ? `/portal?slug=${encodeURIComponent(storefrontBranding.tenantSlug)}&tier=wholesale`
                    : `${storefrontBranding.tenantUrl}/portal?tier=wholesale`
                }
                data-testid="storefront-hero-b2b-btn"
                className="px-4 py-2.5 rounded-xl text-white text-xs font-black inline-flex items-center gap-2 shadow-sm hover:opacity-95 transition"
                style={{ backgroundColor: storeBrandColor }}
              >
                <Store className="w-4 h-4" />
                <span>{isAr ? "بوابة العملاء والجملة (B2B)" : "Client & B2B Portal"}</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </section>
      )}

      {/* Main Panoramic Showcase & Catalog */}
      <main className="flex-1">
        <PanoramicMarketplaceShowcase
          isAr={isAr}
          displayRootDomain={displayRootDomain}
          hubUrl={effectiveHubUrl}
          lockedTenantSlug={lockedTenantSlug}
          storefrontBranding={storefrontBranding}
          initialMerchants={initialMerchants}
          initialCategories={initialCategories}
          initialItems={initialItems}
          initialPagination={initialPagination}
          initialTenantSlug={lockedTenantSlug || initialTenantSlug}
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
            {storefrontBranding
              ? isAr
                ? `متجر ${storefrontBranding.nameAr}${storefrontBranding.contactAddress ? ` • ${storefrontBranding.contactAddress}` : ""}`
                : `${storefrontBranding.nameEn} Store${storefrontBranding.contactAddress ? ` • ${storefrontBranding.contactAddress}` : ""}`
              : isAr
                ? `السوق التجاري المباشر — ${displayRootDomain}`
                : `Live Commercial Marketplace — ${displayRootDomain}`}
          </span>
          <div className="flex items-center gap-4 font-bold">
            {storeWhatsAppHref && (
              <a
                href={storeWhatsAppHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-emerald-600 dark:text-emerald-400 hover:underline transition"
              >
                {isAr ? "تواصل عبر واتساب" : "WhatsApp"}
              </a>
            )}
            {showHubSwitcher && (
              <a href={effectiveHubUrl} className="hover:text-[var(--accent)] transition">
                {isAr ? "السوق الجامع" : "Central Hub"}
              </a>
            )}
            {!storefrontBranding?.whiteLabelEnabled && (
              <>
                <a href={homeUrl} className="hover:text-[var(--accent)] transition">
                  {isAr ? "الرئيسية" : "Home"}
                </a>
                <a href={`${homeUrl}/privacy`} className="hover:text-[var(--accent)] transition">
                  {isAr ? "الخصوصية" : "Privacy"}
                </a>
                <a href={`${homeUrl}/terms`} className="hover:text-[var(--accent)] transition">
                  {isAr ? "الشروط" : "Terms"}
                </a>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
