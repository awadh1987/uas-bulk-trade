"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Briefcase,
  Building2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  ExternalLink,
  Filter,
  Package,
  Search,
  ShoppingCart,
  Store,
  Warehouse,
  X,
} from "lucide-react";
import type {
  MarketplaceCatalogItemDto,
  MarketplaceCategoryFacetDto,
  MarketplaceMerchantDto,
} from "@/lib/marketplace/marketplaceService";
import { SlideIn, Tilt3DCard, type SlideDirection } from "@/components/SlideMotion";
import { buildTenantMarketplaceUrl } from "@/lib/tenant/tenantSlug";
import { MarketplaceHubDrawer } from "@/components/marketplace/MarketplaceHubDrawer";

export const MARKETPLACE_CART_STORAGE_KEY = "trading_ye_marketplace_cart_v1";

export interface MarketplaceCartItem {
  key: string;
  tenantSlug: string;
  tenantNameAr: string;
  tenantNameEn: string;
  tenantBrandColor: string;
  tenantUrl: string;
  itemId: string;
  boardItemId: string | null;
  sku: string;
  nameAr: string;
  nameEn: string | null;
  unitCode: string;
  unitLabel: string;
  factorToBase: number;
  unitPrice: number;
  currency: string;
  qty: number;
  imageUrl: string | null;
}

const SECTOR_LABELS: Record<string, { ar: string; en: string }> = {
  GENERAL_TRADING: { ar: "تجارة عامة وجملة", en: "General & Wholesale Trading" },
  FMCG: { ar: "مواد استهلاكية سريعة", en: "FMCG" },
  FOOD_GROCERY: { ar: "مواد غذائية وتموين", en: "Food & Groceries" },
  BEVERAGES: { ar: "مشروبات وعصائر", en: "Beverages" },
  CLEANING_HOUSEHOLD: { ar: "منظفات ومستلزمات", en: "Cleaning & Household" },
  HARDWARE: { ar: "مواد بناء وأدوات", en: "Hardware & Building" },
  PHARMA: { ar: "أدوية ومستلزمات طبية", en: "Medical & Pharma" },
};

function formatSectorLabel(sector: string | undefined, isAr: boolean): string {
  const key = String(sector || "GENERAL_TRADING").trim().toUpperCase();
  const mapped = SECTOR_LABELS[key];
  if (mapped) return isAr ? mapped.ar : mapped.en;
  return key.replace(/_/g, " ");
}

function formatMoney(amount: number, currency: string): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${safe.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currency || "YER"}`;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function loadCartFromStorage(): MarketplaceCartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(MARKETPLACE_CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is MarketplaceCartItem =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof entry.key === "string" &&
        typeof entry.tenantSlug === "string" &&
        typeof entry.itemId === "string" &&
        typeof entry.qty === "number" &&
        entry.qty > 0
    );
  } catch {
    return [];
  }
}

export interface OpenMarketplaceHubProps {
  isAr: boolean;
  displayRootDomain: string;
  fallbackTenants?: Array<{
    slug: string;
    nameAr: string;
    nameEn: string;
    tenantUrl: string;
    logoUrl?: string | null;
    brandColor?: string;
    sector?: string;
    taglineAr?: string;
    taglineEn?: string;
    publishedItemCount?: number;
  }>;
}

function hasErpSessionHint(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  try {
    if (document.cookie.includes("uas_session=") || document.cookie.includes("uas_tenant_id=")) {
      return true;
    }
    return Boolean(
      window.localStorage.getItem("uas_session_token") ||
      window.localStorage.getItem("uas_auth_token") ||
      window.localStorage.getItem("uas_active_user")
    );
  } catch {
    return false;
  }
}

export function OpenMarketplaceHub({
  isAr,
  displayRootDomain,
  fallbackTenants = [],
}: OpenMarketplaceHubProps) {
  const catalogSectionRef = useRef<HTMLDivElement | null>(null);

  const [merchants, setMerchants] = useState<MarketplaceMerchantDto[]>([]);
  const [categories, setCategories] = useState<MarketplaceCategoryFacetDto[]>([]);
  const [items, setItems] = useState<MarketplaceCatalogItemDto[]>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 24,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
  const [loading, setLoading] = useState(true);
  const [merchantSearch, setMerchantSearch] = useState("");
  const [selectedMerchant, setSelectedMerchant] = useState<string>("");
  const [selectedCategory, setSelectedCategory] = useState<string>("");
  const [catalogSearchInput, setCatalogSearchInput] = useState<string>("");
  const [catalogQuery, setCatalogQuery] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [selectedUnitByItemKey, setSelectedUnitByItemKey] = useState<Record<string, string>>({});

  const [cart, setCart] = useState<MarketplaceCartItem[]>([]);
  const [cartHydrated, setCartHydrated] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"cart" | "orders" | "b2b">("cart");
  const [b2bMode, setB2bMode] = useState(false);
  const [b2bBuyerSlug, setB2bBuyerSlug] = useState<string | null>(null);

  // Hydrate persistent marketplace cart once on client mount (async microtask avoids sync setState-in-effect)
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      setCart(loadCartFromStorage());
      setCartHydrated(true);
      if (typeof window !== "undefined") {
        const sp = new URLSearchParams(window.location.search);
        if (sp.get("mode") === "b2b") {
          setB2bMode(true);
        }
      }
    });
    if (hasErpSessionHint()) {
      fetch("/api/marketplace/b2b/orders", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { buyerTenantSlug?: string } | null) => {
        if (!active || !d?.buyerTenantSlug) return;
        setB2bBuyerSlug(d.buyerTenantSlug);
      })
      .catch(() => null);
    }
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!cartHydrated || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(MARKETPLACE_CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // Ignore storage quota errors
    }
  }, [cart, cartHydrated]);

  // Debounce catalog search input
  useEffect(() => {
    const t = window.setTimeout(() => {
      setCatalogQuery(catalogSearchInput.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [catalogSearchInput]);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams();
    if (catalogQuery) qs.set("q", catalogQuery);
    if (selectedMerchant) qs.set("tenantSlug", selectedMerchant);
    if (selectedCategory) qs.set("category", selectedCategory);
    qs.set("page", String(page));
    qs.set("pageSize", "24");

    fetch(`/api/public/marketplace?${qs.toString()}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            merchants?: MarketplaceMerchantDto[];
            categories?: MarketplaceCategoryFacetDto[];
            items?: MarketplaceCatalogItemDto[];
            pagination?: {
              page: number;
              pageSize: number;
              total: number;
              totalPages: number;
              hasMore: boolean;
            };
          } | null
        ) => {
          if (!active || !data) return;
          if (Array.isArray(data.merchants)) setMerchants(data.merchants);
          if (Array.isArray(data.categories)) setCategories(data.categories);
          if (Array.isArray(data.items)) setItems(data.items);
          if (data.pagination) setPagination(data.pagination);
        }
      )
      .catch(() => null)
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [catalogQuery, selectedMerchant, selectedCategory, page]);

  const effectiveMerchants = useMemo<MarketplaceMerchantDto[]>(() => {
    if (merchants.length > 0) return merchants;
    return fallbackTenants.map((t) => ({
      slug: t.slug,
      nameAr: t.nameAr,
      nameEn: t.nameEn,
      tenantUrl: t.tenantUrl,
      marketplaceUrl: buildTenantMarketplaceUrl(t.slug, displayRootDomain),
      logoUrl: t.logoUrl ?? null,
      brandColor: t.brandColor || "#059669",
      sector: t.sector || "GENERAL_TRADING",
      taglineAr: t.taglineAr || "",
      taglineEn: t.taglineEn || "",
      publishedItemCount: t.publishedItemCount ?? 0,
      warehouseCount: 0,
    }));
  }, [merchants, fallbackTenants, displayRootDomain]);

  const merchantUrlMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of effectiveMerchants) {
      map.set(m.slug, m.tenantUrl);
    }
    return map;
  }, [effectiveMerchants]);

  const filteredMerchants = useMemo(() => {
    const q = merchantSearch.trim().toLowerCase();
    if (!q) return effectiveMerchants;
    return effectiveMerchants.filter(
      (m) =>
        m.slug.toLowerCase().includes(q) ||
        m.nameAr.toLowerCase().includes(q) ||
        m.nameEn.toLowerCase().includes(q) ||
        m.sector.toLowerCase().includes(q)
    );
  }, [effectiveMerchants, merchantSearch]);

  const addToCart = (item: MarketplaceCatalogItemDto) => {
    const itemKey = `${item.tenantSlug}:${item.itemId}`;
    const chosenCode = selectedUnitByItemKey[itemKey] || item.units[0]?.unitCode || item.baseUnit;
    const unitObj = item.units.find((u) => u.unitCode === chosenCode) || item.units[0];
    const unitCode = unitObj?.unitCode || item.baseUnit || "PIECE";
    const unitLabel = isAr
      ? unitObj?.labelAr || unitCode
      : unitObj?.labelEn || unitObj?.labelAr || unitCode;
    const unitPrice = unitObj?.wholesalePrice || unitObj?.retailPrice || 0;
    const factorToBase = unitObj?.factorToBase || 1;
    const lineKey = `${item.tenantSlug}:${item.itemId}:${unitCode}`;
    const tenantUrl =
      merchantUrlMap.get(item.tenantSlug) ||
      (item.tenantSlug === "default"
        ? `https://${displayRootDomain}`
        : `https://${item.tenantSlug}.${displayRootDomain}`);

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.key === lineKey);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [
        ...prev,
        {
          key: lineKey,
          tenantSlug: item.tenantSlug,
          tenantNameAr: item.tenantNameAr,
          tenantNameEn: item.tenantNameEn,
          tenantBrandColor: item.tenantBrandColor,
          tenantUrl,
          itemId: item.itemId,
          boardItemId: item.boardItemId,
          sku: item.sku,
          nameAr: item.nameAr,
          nameEn: item.nameEn,
          unitCode,
          unitLabel,
          factorToBase,
          unitPrice,
          currency: item.currency || "YER",
          qty: 1,
          imageUrl: item.imageUrl,
        },
      ];
    });
  };

  const updateCartQty = (lineKey: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((line) => (line.key === lineKey ? { ...line, qty: line.qty + delta } : line))
        .filter((line) => line.qty > 0)
    );
  };

  const removeCartLine = (lineKey: string) => {
    setCart((prev) => prev.filter((line) => line.key !== lineKey));
  };

  const cartGroupedByMerchant = useMemo(() => {
    const groups = new Map<
      string,
      {
        tenantSlug: string;
        tenantNameAr: string;
        tenantNameEn: string;
        tenantBrandColor: string;
        tenantUrl: string;
        currency: string;
        lines: MarketplaceCartItem[];
        subtotal: number;
      }
    >();
    for (const line of cart) {
      const existing = groups.get(line.tenantSlug);
      const lineTotal = line.unitPrice * line.qty;
      if (existing) {
        existing.lines.push(line);
        existing.subtotal += lineTotal;
      } else {
        groups.set(line.tenantSlug, {
          tenantSlug: line.tenantSlug,
          tenantNameAr: line.tenantNameAr,
          tenantNameEn: line.tenantNameEn,
          tenantBrandColor: line.tenantBrandColor,
          tenantUrl: line.tenantUrl,
          currency: line.currency || "YER",
          lines: [line],
          subtotal: lineTotal,
        });
      }
    }
    return Array.from(groups.values());
  }, [cart]);

  const totalCartUnits = useMemo(() => cart.reduce((s, l) => s + l.qty, 0), [cart]);
  const totalCartAmount = useMemo(() => cart.reduce((s, l) => s + l.unitPrice * l.qty, 0), [cart]);

  const handleFilterByMerchant = (slug: string) => {
    setSelectedMerchant((prev) => (prev === slug ? "" : slug));
    setSelectedCategory("");
    setPage(1);
    catalogSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const tenantDirs: SlideDirection[] = [
    "from-bottom-left",
    "zoom-in",
    "from-bottom-right",
    "flip-3d-y",
    "swivel-3d",
    "flip-3d-x",
  ];

  return (
    <div className="space-y-10 pb-20 sm:pb-12">
      {/* 1. Registered Merchants Directory */}
      {effectiveMerchants.length > 0 && (
        <section
          data-testid="root-active-tenants-section"
          className="max-w-7xl mx-auto px-4 sm:px-8 space-y-5"
        >
          <SlideIn direction="curtain-side" durationMs={600}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1">
                  <Store className="w-3.5 h-3.5" />
                  <span>{isAr ? "السوق التجاري المفتوح" : "Open Commercial Marketplace"}</span>
                </div>
                <h3 dir="auto" className="text-xl sm:text-2xl font-black">
                  {isAr ? "دليل التجار والمنشآت المسجلة" : "Registered Merchants & Storefronts"}
                </h3>
                <p dir="auto" className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isAr
                    ? "تصفح المنشآت النشطة، قارن الأصناف عبر جميع التجار، أو ادخل مباشرة إلى بوابة كل منشأة"
                    : "Browse active merchants, filter live products across storefronts, or open any tenant workspace directly"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <span className="px-3 py-1 rounded-full accent-badge text-[11px] font-black">
                  {effectiveMerchants.length} {isAr ? "تاجر نشط" : "Active Merchants"}
                </span>
                {b2bBuyerSlug && (
                  <button
                    type="button"
                    onClick={() => {
                      setB2bMode((v) => !v);
                    }}
                    data-testid="marketplace-b2b-toggle-btn"
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-black transition ${
                      b2bMode
                        ? "bg-indigo-600 text-white shadow-sm"
                        : "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800"
                    }`}
                  >
                    <Briefcase className="w-3.5 h-3.5" />
                    <span>{isAr ? "وضع المشتري (B2B)" : "B2B Buyer Mode"}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDrawerTab("orders");
                    setCartOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-black transition"
                >
                  <ClipboardList className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{isAr ? "طلباتي لدى التجار" : "My Orders"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDrawerTab("cart");
                    setCartOpen(true);
                  }}
                  data-testid="marketplace-open-cart-btn"
                  className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition"
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  <span>{isAr ? "سلة السوق" : "Marketplace Cart"}</span>
                  <span className="px-1.5 py-0.5 rounded-full bg-white/20 text-[10px]">
                    {totalCartUnits}
                  </span>
                </button>
              </div>
            </div>
          </SlideIn>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3">
            <input
              type="search"
              dir="auto"
              value={merchantSearch}
              onChange={(e) => setMerchantSearch(e.target.value)}
              placeholder={
                isAr
                  ? "ابحث باسم التاجر أو القطاع أو النطاق..."
                  : "Filter merchants by name, sector, or subdomain..."
              }
              aria-label={isAr ? "بحث عن تاجر" : "Filter merchants"}
              className="w-full sm:w-80 px-3.5 py-2 rounded-xl text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-emerald-500"
            />
            <button
              type="button"
              data-testid="shuffle-tenants-btn"
              onClick={() => setMerchants((prev) => shuffleArray(prev))}
              className="shrink-0 whitespace-nowrap self-start sm:self-auto px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-500 transition"
            >
              {isAr ? "عشوائي / إعادة ترتيب" : "Shuffle"}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 min-w-0">
            {filteredMerchants.map((merchant, idx) => {
              const isSelected = selectedMerchant === merchant.slug;
              return (
                <SlideIn
                  key={merchant.slug}
                  direction={tenantDirs[idx % tenantDirs.length]}
                  delayMs={Math.min(320, (idx % 6) * 55)}
                  className="h-full min-w-0"
                >
                  <Tilt3DCard maxTiltDeg={4} className="h-full min-w-0">
                    <div
                      data-testid={`root-tenant-card-${merchant.slug}`}
                      className={`card-surface rounded-2xl p-5 border transition flex flex-col justify-between gap-4 uas-light-card h-full min-w-0 ${
                        isSelected
                          ? "border-emerald-500 ring-2 ring-emerald-500/25 shadow-lg"
                          : "border-slate-200 dark:border-slate-800 hover:border-emerald-500/60 hover:shadow-md"
                      }`}
                    >
                      <div className="space-y-3 min-w-0">
                        <div className="flex items-start justify-between gap-2.5 min-w-0">
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div
                              className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 overflow-hidden border border-slate-200/80 dark:border-slate-700/80 bg-white dark:bg-slate-900"
                              style={{ boxShadow: `inset 0 0 0 2px ${merchant.brandColor}22` }}
                            >
                              {merchant.logoUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={merchant.logoUrl}
                                  alt={isAr ? merchant.nameAr : merchant.nameEn}
                                  className="w-full h-full object-contain p-1"
                                />
                              ) : (
                                <Building2 className="w-5 h-5" style={{ color: merchant.brandColor }} />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <h4 dir="auto" className="font-black text-sm truncate">
                                {isAr ? merchant.nameAr : merchant.nameEn}
                              </h4>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold"
                                  style={{
                                    backgroundColor: `${merchant.brandColor}18`,
                                    color: merchant.brandColor,
                                  }}
                                >
                                  <span
                                    className="w-1.5 h-1.5 rounded-full"
                                    style={{ backgroundColor: merchant.brandColor }}
                                  />
                                  {formatSectorLabel(merchant.sector, isAr)}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>

                        {(isAr ? merchant.taglineAr : merchant.taglineEn) && (
                          <p dir="auto" className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                            {isAr ? merchant.taglineAr : merchant.taglineEn}
                          </p>
                        )}

                        <div className="flex items-center gap-3 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
                            <Package className="w-3.5 h-3.5 text-emerald-600" />
                            <span>
                              {merchant.publishedItemCount.toLocaleString("en-US")}{" "}
                              {isAr ? "صنف منشور" : "Items"}
                            </span>
                          </span>
                          {merchant.warehouseCount > 0 && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
                              <Warehouse className="w-3.5 h-3.5 text-sky-600" />
                              <span>
                                {merchant.warehouseCount} {isAr ? "مستودع" : "WH"}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs min-w-0">
                        <button
                          type="button"
                          onClick={() => handleFilterByMerchant(merchant.slug)}
                          className={`px-3 py-1.5 rounded-xl font-black inline-flex items-center gap-1.5 transition ${
                            isSelected
                              ? "bg-emerald-600 text-white"
                              : "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                          }`}
                        >
                          <Filter className="w-3.5 h-3.5" />
                          <span>
                            {isSelected
                              ? isAr
                                ? "إلغاء التصفية"
                                : "Clear Filter"
                              : isAr
                                ? "عرض أصناف التاجر"
                                : "View Items"}
                          </span>
                        </button>
                        <a
                          href={merchant.tenantUrl}
                          className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl accent-bg font-black inline-flex items-center gap-1.5 hover:opacity-95 transition"
                        >
                          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                          <span>{isAr ? "بوابة المنشأة" : "Storefront"}</span>
                        </a>
                      </div>
                    </div>
                  </Tilt3DCard>
                </SlideIn>
              );
            })}
          </div>
        </section>
      )}

      {/* 2. Live Cross-Tenant Product Catalog */}
      <section
        ref={catalogSectionRef}
        data-testid="marketplace-catalog-section"
        className="max-w-7xl mx-auto px-4 sm:px-8 space-y-5"
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 dir="auto" className="text-xl sm:text-2xl font-black">
              {isAr ? "كتالوج الأصناف الموحد عبر التجار" : "Live Cross-Merchant Product Catalog"}
            </h3>
            <p dir="auto" className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isAr
                ? "ابحث بالاسم أو الكود أو الباركود وأضف الأصناف من تاجر واحد أو عدة تجار إلى سلة واحدة"
                : "Search by name, SKU, or barcode and add items from one or multiple merchants into a unified cart"}
            </p>
          </div>
          <div className="text-xs font-bold text-slate-500 dark:text-slate-400">
            {pagination.total.toLocaleString("en-US")} {isAr ? "صنف متاح" : "items found"}
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-5 relative">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
              <input
                type="search"
                dir="auto"
                value={catalogSearchInput}
                onChange={(e) => setCatalogSearchInput(e.target.value)}
                placeholder={
                  isAr
                    ? "ابحث باسم الصنف، الرمز (SKU)، أو الباركود..."
                    : "Search item name, SKU, or barcode..."
                }
                aria-label={isAr ? "بحث في أصناف السوق" : "Search marketplace catalog"}
                className="w-full ps-10 pe-3.5 py-2.5 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="md:col-span-4">
              <select
                value={selectedMerchant}
                onChange={(e) => {
                  setSelectedMerchant(e.target.value);
                  setSelectedCategory("");
                  setPage(1);
                }}
                aria-label={isAr ? "تصفية حسب التاجر" : "Filter by merchant"}
                className="w-full px-3.5 py-2.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-emerald-500"
              >
                <option value="">
                  {isAr ? "جميع التجار المسجلين" : "All Registered Merchants"}
                </option>
                {effectiveMerchants.map((m) => (
                  <option key={m.slug} value={m.slug}>
                    {isAr ? m.nameAr : m.nameEn} ({m.publishedItemCount})
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <select
                value={selectedCategory}
                onChange={(e) => {
                  setSelectedCategory(e.target.value);
                  setPage(1);
                }}
                aria-label={isAr ? "تصفية حسب التصنيف" : "Filter by category"}
                className="w-full px-3.5 py-2.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-emerald-500"
              >
                <option value="">
                  {isAr ? "جميع التصنيفات" : "All Categories"}
                </option>
                {categories.map((cat) => (
                  <option key={cat.name} value={cat.name}>
                    {cat.name} ({cat.count})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {(selectedMerchant || selectedCategory || catalogQuery) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {selectedMerchant && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMerchant("");
                    setPage(1);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold"
                >
                  <span>{selectedMerchant}</span>
                  <X className="w-3 h-3" />
                </button>
              )}
              {selectedCategory && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategory("");
                    setPage(1);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300 text-[11px] font-bold"
                >
                  <span>{selectedCategory}</span>
                  <X className="w-3 h-3" />
                </button>
              )}
              {catalogQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setCatalogSearchInput("");
                    setCatalogQuery("");
                    setPage(1);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-bold"
                >
                  <span>&ldquo;{catalogQuery}&rdquo;</span>
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Product Grid */}
        {loading && items.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-72 rounded-2xl bg-slate-100 dark:bg-slate-900/70 animate-pulse border border-slate-200 dark:border-slate-800"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="card-surface rounded-2xl p-10 text-center border border-slate-200 dark:border-slate-800 space-y-2">
            <Package className="w-10 h-10 text-slate-400 mx-auto" />
            <p className="font-bold text-sm">
              {isAr ? "لا توجد أصناف مطابقة لخيارات البحث الحالية" : "No products match your current filters"}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {items.map((item) => {
              const itemKey = `${item.tenantSlug}:${item.itemId}`;
              const activeUnitCode = selectedUnitByItemKey[itemKey] || item.units[0]?.unitCode || item.baseUnit;
              const activeUnit = item.units.find((u) => u.unitCode === activeUnitCode) || item.units[0];
              const displayPrice = activeUnit?.wholesalePrice || activeUnit?.retailPrice || 0;
              const lineKey = `${item.tenantSlug}:${item.itemId}:${activeUnit?.unitCode || item.baseUnit}`;
              const inCartQty = cart.find((c) => c.key === lineKey)?.qty || 0;

              return (
                <div
                  key={itemKey}
                  data-testid={`marketplace-item-${item.tenantSlug}-${item.sku}`}
                  className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-emerald-500/60 hover:shadow-md transition flex flex-col justify-between overflow-hidden"
                >
                  <div>
                    {/* Product Thumbnail */}
                    <div className="relative h-36 bg-slate-100 dark:bg-slate-900/80 flex items-center justify-center overflow-hidden">
                      {item.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.imageUrl}
                          alt={isAr ? item.nameAr : item.nameEn || item.nameAr}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Package className="w-10 h-10 text-slate-300 dark:text-slate-700" />
                      )}
                      <span
                        className="absolute top-2 start-2 px-2 py-0.5 rounded-full text-[10px] font-black text-white shadow-sm max-w-[75%] truncate"
                        style={{ backgroundColor: item.tenantBrandColor || "#059669" }}
                        title={isAr ? item.tenantNameAr : item.tenantNameEn}
                      >
                        {isAr ? item.tenantNameAr : item.tenantNameEn}
                      </span>
                      <span
                        className={`absolute top-2 end-2 px-2 py-0.5 rounded-full text-[10px] font-black ${
                          item.availabilityStatus === "AVAILABLE"
                            ? "bg-emerald-500/90 text-white"
                            : item.availabilityStatus === "LIMITED"
                              ? "bg-amber-500/90 text-white"
                              : "bg-slate-600/90 text-white"
                        }`}
                      >
                        {item.availabilityStatus === "AVAILABLE"
                          ? isAr
                            ? "متوفر"
                            : "In Stock"
                          : item.availabilityStatus === "LIMITED"
                            ? isAr
                              ? "كمية محدودة"
                              : "Limited"
                            : isAr
                              ? "غير متوفر"
                              : "Out"}
                      </span>
                    </div>

                    {/* Product Metadata */}
                    <div className="p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-400">
                        <span className="truncate">{item.category}</span>
                        <span className="font-mono shrink-0">
                          <bdi dir="ltr">{item.sku}</bdi>
                        </span>
                      </div>
                      <h4 dir="auto" className="font-black text-xs sm:text-sm line-clamp-2 min-h-[2.5rem]">
                        {isAr ? item.nameAr : item.nameEn || item.nameAr}
                      </h4>

                      {/* Unit Selector */}
                      {item.units.length > 1 ? (
                        <select
                          value={activeUnitCode}
                          onChange={(e) =>
                            setSelectedUnitByItemKey((prev) => ({ ...prev, [itemKey]: e.target.value }))
                          }
                          aria-label={isAr ? "اختر الوحدة" : "Select unit"}
                          className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                        >
                          {item.units.map((u) => (
                            <option key={u.unitCode} value={u.unitCode}>
                              {isAr ? u.labelAr : u.labelEn} — {formatMoney(u.wholesalePrice || u.retailPrice, item.currency)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                          {isAr ? "الوحدة:" : "Unit:"}{" "}
                          {isAr ? activeUnit?.labelAr || item.baseUnit : activeUnit?.labelEn || item.baseUnit}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Price & Add-to-Cart Footer */}
                  <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-black text-emerald-600 dark:text-emerald-400 truncate">
                        {formatMoney(displayPrice, item.currency)}
                      </div>
                      {activeUnit &&
                        activeUnit.retailPrice > 0 &&
                        Math.abs(activeUnit.retailPrice - displayPrice) > 0.01 && (
                          <div className="text-[10px] text-slate-400 truncate">
                            {isAr ? "تجزئة:" : "Retail:"} {formatMoney(activeUnit.retailPrice, item.currency)}
                          </div>
                        )}
                    </div>

                    <button
                      type="button"
                      disabled={!item.inStock}
                      onClick={() => addToCart(item)}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-[11px] font-black transition"
                    >
                      <ShoppingCart className="w-3.5 h-3.5" />
                      <span>
                        {inCartQty > 0
                          ? `${isAr ? "بالسلة" : "In Cart"} (${inCartQty})`
                          : isAr
                            ? "أضف للسلة"
                            : "Add"}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 disabled:opacity-40"
            >
              {isAr ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
              <span>{isAr ? "السابق" : "Prev"}</span>
            </button>
            <span className="text-xs font-bold text-slate-500">
              {isAr
                ? `صفحة ${pagination.page} من ${pagination.totalPages}`
                : `Page ${pagination.page} of ${pagination.totalPages}`}
            </span>
            <button
              type="button"
              disabled={!pagination.hasMore}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 disabled:opacity-40"
            >
              <span>{isAr ? "التالي" : "Next"}</span>
              {isAr ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </button>
          </div>
        )}
      </section>

      {/* 3. Persistent Floating Cart Trigger */}
      {totalCartUnits > 0 && !cartOpen && (
        <div className="fixed bottom-5 inset-x-4 sm:inset-x-auto sm:end-6 z-40 flex justify-center sm:justify-end pointer-events-none">
          <button
            type="button"
            onClick={() => setCartOpen(true)}
            data-testid="marketplace-floating-cart-bar"
            className="pointer-events-auto inline-flex items-center gap-3 px-5 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-xl shadow-emerald-900/25 font-black text-xs transition"
          >
            <ShoppingCart className="w-4 h-4" />
            <span>
              {isAr
                ? `سلة السوق (${totalCartUnits} صنف • ${cartGroupedByMerchant.length} تاجر)`
                : `Marketplace Cart (${totalCartUnits} items • ${cartGroupedByMerchant.length} merchants)`}
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-white/20">
              {formatMoney(totalCartAmount, "YER")}
            </span>
          </button>
        </div>
      )}

      {/* 4. Phase M2 Unified Marketplace Hub Drawer (Split Checkout, My Orders Per Tenant & B2B Buyer Mode) */}
      <MarketplaceHubDrawer
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        isAr={isAr}
        initialTab={drawerTab}
        b2bMode={b2bMode}
        onToggleB2bMode={setB2bMode}
        b2bBuyerSlug={b2bBuyerSlug}
        onB2bBuyerDetected={setB2bBuyerSlug}
        cart={cart}
        onUpdateCartQty={updateCartQty}
        onRemoveCartLine={removeCartLine}
        onClearCart={() => setCart([])}
      />
    </div>
  );
}
