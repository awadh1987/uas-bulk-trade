"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  BadgeCheck,
  Briefcase,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coffee,
  Cookie,
  Cpu,
  ExternalLink,
  Eye,
  Flame,
  Layers,
  MessageCircle,
  Minus,
  Package,
  Pause,
  Play,
  Plus,
  Search,
  Share2,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  Store,
  Tag,
  TrendingUp,
  Utensils,
  Warehouse,
  Wrench,
  X,
} from "lucide-react";
import type {
  MarketplaceCatalogItemDto,
  MarketplaceCategoryFacetDto,
  MarketplaceItemUnitDto,
  MarketplaceMerchantDto,
  TenantStorefrontBrandingDto,
} from "@/lib/marketplace/marketplaceService";
import { buildTenantMarketplaceUrl } from "@/lib/tenant/tenantSlug";
import {
  MARKETPLACE_CART_STORAGE_KEY,
  type MarketplaceCartItem,
} from "@/components/landing/OpenMarketplaceHub";
import { MarketplaceHubDrawer } from "@/components/marketplace/MarketplaceHubDrawer";
import { TenantStorefrontDrawer } from "@/components/marketplace/TenantStorefrontDrawer";

const SLIDE_INTERVAL_MS = 6000;
const MAX_PANORAMIC_SLIDES = 12;
const noopSubscribe = () => () => {};

export interface PanoramicMarketplaceShowcaseProps {
  isAr: boolean;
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
  externalCartOpenSignal?: number;
  onCartCountChange?: (count: number) => void;
}

function formatMoney(amount: number, currency: string): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${safe.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currency || "YER"}`;
}

function getCartStorageKey(lockedTenantSlug?: string | null): string {
  const clean = String(lockedTenantSlug || "").trim().toLowerCase();
  return clean ? `uas_storefront_cart_${clean}` : MARKETPLACE_CART_STORAGE_KEY;
}

function loadCartFromStorage(lockedTenantSlug?: string | null): MarketplaceCartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(getCartStorageKey(lockedTenantSlug));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cleanSlug = String(lockedTenantSlug || "").trim().toLowerCase();
    return parsed.filter(
      (entry): entry is MarketplaceCartItem =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof entry.key === "string" &&
        typeof entry.tenantSlug === "string" &&
        (!cleanSlug || entry.tenantSlug.toLowerCase() === cleanSlug) &&
        typeof entry.itemId === "string" &&
        typeof entry.qty === "number" &&
        entry.qty > 0
    );
  } catch {
    return [];
  }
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

interface CategoryVisual {
  Icon: React.FC<{ className?: string }>;
  gradient: string;
  ring: string;
  accent: string;
}

function getCategoryVisual(category: string): CategoryVisual {
  const s = category.toLowerCase();
  if (/حلو|بسكويت|شوكو|سناك|candy|biscuit|sweet/.test(s)) {
    return {
      Icon: Cookie,
      gradient: "from-amber-600 via-orange-600 to-rose-700",
      ring: "from-amber-400 via-orange-500 to-rose-500",
      accent: "#f59e0b",
    };
  }
  if (/مشروب|عصير|قهو|شاي|مياه|beverage|drink|juice|coffee/.test(s)) {
    return {
      Icon: Coffee,
      gradient: "from-sky-600 via-cyan-600 to-teal-700",
      ring: "from-sky-400 via-cyan-400 to-teal-500",
      accent: "#06b6d4",
    };
  }
  if (/غذائ|معلب|تموين|ألبان|أجبان|بيض|food|grocery|dairy/.test(s)) {
    return {
      Icon: Utensils,
      gradient: "from-emerald-600 via-teal-600 to-cyan-800",
      ring: "from-emerald-400 via-teal-400 to-cyan-500",
      accent: "#10b981",
    };
  }
  if (/إلكترون|هاتف|جوال|كهرب|electronic|tech|phone/.test(s)) {
    return {
      Icon: Cpu,
      gradient: "from-indigo-600 via-blue-700 to-slate-900",
      ring: "from-indigo-400 via-blue-500 to-cyan-400",
      accent: "#6366f1",
    };
  }
  if (/قطع|غيار|أدوات|بناء|معد|spare|part|hardware|tool/.test(s)) {
    return {
      Icon: Wrench,
      gradient: "from-slate-600 via-zinc-700 to-amber-800",
      ring: "from-amber-400 via-slate-400 to-zinc-500",
      accent: "#d97706",
    };
  }
  if (/منظف|عناية|ورق|استهلاك|clean|tissue|household/.test(s)) {
    return {
      Icon: Sparkles,
      gradient: "from-violet-600 via-purple-600 to-fuchsia-700",
      ring: "from-violet-400 via-purple-400 to-pink-500",
      accent: "#8b5cf6",
    };
  }
  return {
    Icon: Package,
    gradient: "from-emerald-700 via-slate-800 to-teal-900",
    ring: "from-emerald-400 via-amber-400 to-teal-500",
    accent: "#059669",
  };
}

function getCommercialBadge(
  item: MarketplaceCatalogItemDto,
  index: number,
  isAr: boolean
): { label: string; toneClass: string; Icon: React.FC<{ className?: string }> } {
  const hasMultiUom = item.units.length > 1;
  const hasBulkSaving =
    item.units.some(
      (u) => u.retailPrice > 0 && u.wholesalePrice > 0 && u.wholesalePrice < u.retailPrice
    );
  if (hasBulkSaving || hasMultiUom) {
    return {
      label: isAr ? "عرض الجملة" : "Wholesale Deal",
      toneClass: "bg-amber-500 text-slate-950",
      Icon: Flame,
    };
  }
  if (index % 3 === 0) {
    return {
      label: isAr ? "الأكثر طلباً" : "Most Requested",
      toneClass: "bg-emerald-500 text-white",
      Icon: TrendingUp,
    };
  }
  if (index % 3 === 1) {
    return {
      label: isAr ? "وصل حديثاً" : "New Arrival",
      toneClass: "bg-sky-500 text-white",
      Icon: Sparkles,
    };
  }
  return {
    label: isAr ? "متوفر في المخزون" : "In Stock",
    toneClass: "bg-teal-500 text-white",
    Icon: BadgeCheck,
  };
}

function useDailyCutoffCountdown(): string {
  const [label, setLabel] = useState("08:00:00");
  useEffect(() => {
    const compute = () => {
      const now = new Date();
      const target = new Date(now);
      target.setHours(21, 0, 0, 0);
      if (now.getTime() >= target.getTime()) {
        target.setDate(target.getDate() + 1);
      }
      const diffSec = Math.max(0, Math.floor((target.getTime() - now.getTime()) / 1000));
      const hh = String(Math.floor(diffSec / 3600)).padStart(2, "0");
      const mm = String(Math.floor((diffSec % 3600) / 60)).padStart(2, "0");
      const ss = String(diffSec % 60).padStart(2, "0");
      setLabel(`${hh}:${mm}:${ss}`);
    };
    compute();
    const id = window.setInterval(compute, 1000);
    return () => window.clearInterval(id);
  }, []);
  return label;
}

function buildDeepLinkUrl(
  item: MarketplaceCatalogItemDto,
  displayRootDomain: string,
  lockedTenantSlug?: string | null
): string {
  if (typeof window !== "undefined") {
    const url = new URL(window.location.href);
    url.pathname =
      url.hostname.startsWith("market.") || url.hostname.startsWith("market-")
        ? "/"
        : "/marketplace";
    url.searchParams.set("item", item.sku || item.itemId);
    if (lockedTenantSlug) {
      if (
        url.hostname.startsWith(`market-${lockedTenantSlug}.`) ||
        url.hostname.startsWith(`market.${lockedTenantSlug}.`)
      ) {
        url.searchParams.delete("tenant");
      } else {
        url.searchParams.set("tenant", lockedTenantSlug);
      }
    } else {
      url.searchParams.set("tenant", item.tenantSlug);
    }
    return url.toString();
  }
  const base = lockedTenantSlug
    ? buildTenantMarketplaceUrl(lockedTenantSlug, displayRootDomain)
    : `https://market.${displayRootDomain}`;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}item=${encodeURIComponent(item.sku || item.itemId)}${
    lockedTenantSlug ? "" : `&tenant=${encodeURIComponent(item.tenantSlug)}`
  }`;
}

function buildWhatsAppOrderUrl(params: {
  item: MarketplaceCatalogItemDto;
  unit: MarketplaceItemUnitDto | undefined;
  qty: number;
  deepLink: string;
  isAr: boolean;
  fallbackPhone?: string | null;
}): string {
  const { item, unit, qty, deepLink, isAr, fallbackPhone } = params;
  const itemName = isAr ? item.nameAr : item.nameEn || item.nameAr;
  const unitName = isAr
    ? unit?.labelAr || item.baseUnit
    : unit?.labelEn || item.baseUnit;
  const price = unit?.wholesalePrice || unit?.retailPrice || 0;
  const total = price * qty;
  const text = isAr
    ? `مرحباً ${item.tenantNameAr}، أرغب في طلب الصنف التالي عبر السوق التجاري:\n• الصنف: ${itemName}\n• الرمز: ${item.sku}\n• الوحدة: ${unitName}\n• الكمية: ${qty}\n• السعر التقديري: ${formatMoney(total, item.currency)}\n• رابط الإعلان: ${deepLink}`
    : `Hello ${item.tenantNameEn}, I would like to inquire/order from the Commercial Marketplace:\n• Item: ${itemName}\n• SKU: ${item.sku}\n• Unit: ${unitName}\n• Quantity: ${qty}\n• Estimated Total: ${formatMoney(total, item.currency)}\n• Listing: ${deepLink}`;
  const cleanPhone = (item.tenantWhatsAppPhone || fallbackPhone || "").replace(/[^\d]/g, "");
  const base = cleanPhone ? `https://wa.me/${cleanPhone}` : "https://wa.me/";
  return `${base}?text=${encodeURIComponent(text)}`;
}

export function PanoramicMarketplaceShowcase({
  isAr,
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
  externalCartOpenSignal = 0,
  onCartCountChange,
}: PanoramicMarketplaceShowcaseProps) {
  const isLockedStore = Boolean(lockedTenantSlug);
  const isHydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const isLocalBrowser =
    isHydrated &&
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(window.location.hostname));

  const getMerchantStorefrontHref = useCallback(
    (slug: string) =>
      buildTenantMarketplaceUrl(slug, displayRootDomain, {
        isLocalHost: isLocalBrowser,
      }),
    [displayRootDomain, isLocalBrowser]
  );

  const effectiveHubUrl = isLocalBrowser
    ? "/marketplace"
    : hubUrl || `https://market.${displayRootDomain}`;

  const catalogSectionRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const swipeStartX = useRef<number | null>(null);

  const [merchants, setMerchants] = useState<MarketplaceMerchantDto[]>(initialMerchants);
  const [categories, setCategories] = useState<MarketplaceCategoryFacetDto[]>(initialCategories);
  const [items, setItems] = useState<MarketplaceCatalogItemDto[]>(initialItems);
  const [pagination, setPagination] = useState(initialPagination);
  const [loading, setLoading] = useState(false);

  const [selectedMerchant, setSelectedMerchant] = useState(lockedTenantSlug || initialTenantSlug);
  const [selectedCategory, setSelectedCategory] = useState(initialCategory);
  const [catalogSearchInput, setCatalogSearchInput] = useState(initialQuery);
  const [catalogQuery, setCatalogQuery] = useState(initialQuery);
  const [page, setPage] = useState(initialPagination.page || 1);
  const [pinnedFeaturedItem, setPinnedFeaturedItem] =
    useState<MarketplaceCatalogItemDto | null>(initialFeaturedItem);

  const [selectedUnitByItemKey, setSelectedUnitByItemKey] = useState<Record<string, string>>({});
  const [qtyByItemKey, setQtyByItemKey] = useState<Record<string, number>>({});

  // Panoramic slider state
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [userPaused, setUserPaused] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isTouching, setIsTouching] = useState(false);
  const [isDocHidden, setIsDocHidden] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [slideTick, setSlideTick] = useState(0);

  // Cart & drawer state
  const [cart, setCart] = useState<MarketplaceCartItem[]>([]);
  const [cartHydrated, setCartHydrated] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"cart" | "orders" | "b2b">("cart");
  const [b2bMode, setB2bMode] = useState(initialB2bMode);
  const [b2bBuyerSlug, setB2bBuyerSlug] = useState<string | null>(null);

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const cutoffCountdown = useDailyCutoffCountdown();

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  // Build slides list: deep-linked/pinned item first, then items with images, then rest
  const slides = useMemo<MarketplaceCatalogItemDto[]>(() => {
    const seen = new Set<string>();
    const list: MarketplaceCatalogItemDto[] = [];
    const pushUnique = (it: MarketplaceCatalogItemDto | null | undefined) => {
      if (!it) return;
      const k = `${it.tenantSlug}:${it.itemId}`;
      if (seen.has(k)) return;
      seen.add(k);
      list.push(it);
    };

    if (pinnedFeaturedItem) pushUnique(pinnedFeaturedItem);
    const withImg = items.filter((it) => Boolean(it.imageUrl));
    const withoutImg = items.filter((it) => !it.imageUrl);
    for (const it of withImg) {
      if (list.length >= MAX_PANORAMIC_SLIDES) break;
      pushUnique(it);
    }
    for (const it of withoutImg) {
      if (list.length >= MAX_PANORAMIC_SLIDES) break;
      pushUnique(it);
    }
    return list;
  }, [items, pinnedFeaturedItem]);

  const safeSlideIdx = slides.length > 0 ? activeSlideIdx % slides.length : 0;
  const activeSlide = slides[safeSlideIdx] || null;

  // Hydrate cart, motion preference & visibility
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      setCart(loadCartFromStorage(lockedTenantSlug));
      setCartHydrated(true);
      if (typeof window !== "undefined") {
        const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
        setPrefersReducedMotion(mq.matches);
        const onMq = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
        mq.addEventListener?.("change", onMq);
        const sp = new URLSearchParams(window.location.search);
        if (sp.get("mode") === "b2b") setB2bMode(true);
      }
    });

    const onVis = () => setIsDocHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);

    if (!isLockedStore && hasErpSessionHint()) {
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
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [isLockedStore, lockedTenantSlug]);

  // External cart trigger from header
  useEffect(() => {
    if (externalCartOpenSignal > 0) {
      Promise.resolve().then(() => {
        setDrawerTab("cart");
        setCartOpen(true);
      });
    }
  }, [externalCartOpenSignal]);

  // Persist cart & notify header count
  useEffect(() => {
    if (!cartHydrated || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(getCartStorageKey(lockedTenantSlug), JSON.stringify(cart));
    } catch {
      // Ignore storage quota errors
    }
    const units = cart.reduce((sum, c) => sum + c.qty, 0);
    onCartCountChange?.(units);
  }, [cart, cartHydrated, lockedTenantSlug, onCartCountChange]);

  // Debounce search input
  const firstSearchMount = useRef(true);
  useEffect(() => {
    if (firstSearchMount.current) {
      firstSearchMount.current = false;
      return;
    }
    const t = window.setTimeout(() => {
      setCatalogQuery(catalogSearchInput.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [catalogSearchInput]);

  // Fetch catalog updates on filter/page change (skip exact initial SSR hydration pass)
  const firstFetchMount = useRef(true);
  useEffect(() => {
    if (firstFetchMount.current) {
      firstFetchMount.current = false;
      return;
    }
    let active = true;
    const effectiveTenantFilter = lockedTenantSlug || selectedMerchant;
    const qs = new URLSearchParams();
    if (catalogQuery) qs.set("q", catalogQuery);
    if (effectiveTenantFilter) qs.set("tenantSlug", effectiveTenantFilter);
    if (lockedTenantSlug) qs.set("locked", "1");
    if (selectedCategory) qs.set("category", selectedCategory);
    if (initialItemKey && !pinnedFeaturedItem) qs.set("item", initialItemKey);
    qs.set("page", String(page));
    qs.set("pageSize", "24");

    Promise.resolve().then(() => {
      if (active) setLoading(true);
    });
    fetch(`/api/public/marketplace?${qs.toString()}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            merchants?: MarketplaceMerchantDto[];
            categories?: MarketplaceCategoryFacetDto[];
            items?: MarketplaceCatalogItemDto[];
            featuredItem?: MarketplaceCatalogItemDto | null;
            pagination?: typeof initialPagination;
          } | null
        ) => {
          if (!active || !data) return;
          if (Array.isArray(data.merchants)) setMerchants(data.merchants);
          if (Array.isArray(data.categories)) setCategories(data.categories);
          if (Array.isArray(data.items)) {
            setItems(data.items);
            setActiveSlideIdx(0);
            setSlideTick((t) => t + 1);
          }
          if (data.featuredItem) setPinnedFeaturedItem(data.featuredItem);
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
  }, [catalogQuery, lockedTenantSlug, selectedMerchant, selectedCategory, page, initialItemKey, pinnedFeaturedItem]);

  // Auto-advance panoramic stage
  const isAutoPaused =
    userPaused ||
    isHovered ||
    isTouching ||
    cartOpen ||
    isDocHidden ||
    prefersReducedMotion ||
    slides.length <= 1;

  useEffect(() => {
    if (isAutoPaused) return;
    const id = window.setInterval(() => {
      setActiveSlideIdx((prev) => (prev + 1) % Math.max(1, slides.length));
      setSlideTick((t) => t + 1);
    }, SLIDE_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [isAutoPaused, slides.length]);

  const goToSlide = useCallback(
    (idx: number) => {
      if (slides.length === 0) return;
      const next = ((idx % slides.length) + slides.length) % slides.length;
      setActiveSlideIdx(next);
      setSlideTick((t) => t + 1);
    },
    [slides.length]
  );

  const spotlightItem = useCallback(
    (item: MarketplaceCatalogItemDto) => {
      setPinnedFeaturedItem(item);
      setActiveSlideIdx(0);
      setSlideTick((t) => t + 1);
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.set("item", item.sku || item.itemId);
        url.searchParams.set("tenant", item.tenantSlug);
        window.history.replaceState({}, "", url.toString());
      }
      stageRef.current?.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
    },
    [prefersReducedMotion]
  );

  const handleKeyDownStage = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      goToSlide(isAr ? safeSlideIdx - 1 : safeSlideIdx + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      goToSlide(isAr ? safeSlideIdx + 1 : safeSlideIdx - 1);
    } else if (e.key === " " && e.target === e.currentTarget) {
      e.preventDefault();
      setUserPaused((p) => !p);
    }
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    swipeStartX.current = e.clientX;
    setIsTouching(true);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const startX = swipeStartX.current;
    swipeStartX.current = null;
    setIsTouching(false);
    if (startX === null) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) < 48) return;
    if (dx < 0) {
      goToSlide(isAr ? safeSlideIdx - 1 : safeSlideIdx + 1);
    } else {
      goToSlide(isAr ? safeSlideIdx + 1 : safeSlideIdx - 1);
    }
  };

  const getActiveUnit = useCallback(
    (item: MarketplaceCatalogItemDto): MarketplaceItemUnitDto | undefined => {
      const itemKey = `${item.tenantSlug}:${item.itemId}`;
      const chosen = selectedUnitByItemKey[itemKey] || item.units[0]?.unitCode || item.baseUnit;
      return item.units.find((u) => u.unitCode === chosen) || item.units[0];
    },
    [selectedUnitByItemKey]
  );

  const getItemQty = useCallback(
    (item: MarketplaceCatalogItemDto): number => {
      const itemKey = `${item.tenantSlug}:${item.itemId}`;
      return Math.max(1, qtyByItemKey[itemKey] || 1);
    },
    [qtyByItemKey]
  );

  const adjustItemQty = (item: MarketplaceCatalogItemDto, delta: number) => {
    const itemKey = `${item.tenantSlug}:${item.itemId}`;
    setQtyByItemKey((prev) => ({
      ...prev,
      [itemKey]: Math.max(1, (prev[itemKey] || 1) + delta),
    }));
  };

  const addToCart = useCallback(
    (item: MarketplaceCatalogItemDto, qtyOverride?: number) => {
      const activeUnit = getActiveUnit(item);
      const qtyToAdd = Math.max(1, qtyOverride ?? getItemQty(item));
      const unitCode = activeUnit?.unitCode || item.baseUnit;
      const unitLabel = isAr
        ? activeUnit?.labelAr || item.baseUnit
        : activeUnit?.labelEn || item.baseUnit;
      const unitPrice = activeUnit?.wholesalePrice || activeUnit?.retailPrice || 0;
      const factorToBase = activeUnit?.factorToBase || 1;
      const lineKey = `${item.tenantSlug}:${item.itemId}:${unitCode}`;
      const merchantObj = merchants.find((m) => m.slug === item.tenantSlug);
      const tenantUrl = merchantObj?.tenantUrl || `https://${item.tenantSlug}.${displayRootDomain}`;

      setCart((prev) => {
        const existing = prev.find((c) => c.key === lineKey);
        if (existing) {
          return prev.map((c) => (c.key === lineKey ? { ...c, qty: c.qty + qtyToAdd } : c));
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
            currency: item.currency,
            qty: qtyToAdd,
            imageUrl: item.imageUrl,
          },
        ];
      });
      showToast(
        isAr
          ? `تمت إضافة (${qtyToAdd}) من ${item.nameAr} إلى السلة`
          : `Added ${qtyToAdd} × ${item.nameEn || item.nameAr} to cart`
      );
    },
    [displayRootDomain, getActiveUnit, getItemQty, isAr, merchants, showToast]
  );

  const updateCartQty = (lineKey: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.key === lineKey ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0)
    );
  };

  const removeCartLine = (lineKey: string) => {
    setCart((prev) => prev.filter((c) => c.key !== lineKey));
  };

  const handleShareItem = async (item: MarketplaceCatalogItemDto) => {
    const shareUrl = buildDeepLinkUrl(item, displayRootDomain, lockedTenantSlug);
    const activeUnit = getActiveUnit(item);
    const price = activeUnit?.wholesalePrice || activeUnit?.retailPrice || 0;
    const title = isAr ? item.nameAr : item.nameEn || item.nameAr;
    const text = isAr
      ? `${title} — ${formatMoney(price, item.currency)} لدى ${item.tenantNameAr}`
      : `${title} — ${formatMoney(price, item.currency)} by ${item.tenantNameEn}`;

    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ title, text, url: shareUrl });
        return;
      }
    } catch {
      // User dismissed share or share unavailable -> fallback to clipboard
    }

    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(shareUrl);
        showToast(
          isAr ? "تم نسخ رابط الإعلان بنجاح!" : "Ad deep-link copied to clipboard!"
        );
        return;
      }
    } catch {
      // Fallback below
    }
    showToast(shareUrl);
  };

  const totalCartUnits = useMemo(() => cart.reduce((sum, c) => sum + c.qty, 0), [cart]);
  const totalCartAmount = useMemo(
    () => cart.reduce((sum, c) => sum + c.qty * c.unitPrice, 0),
    [cart]
  );
  const merchantGroupCount = useMemo(
    () => new Set(cart.map((c) => c.tenantSlug)).size,
    [cart]
  );

  const kbVariant =
    safeSlideIdx % 3 === 0
      ? "mkt-ken-burns-a"
      : safeSlideIdx % 3 === 1
        ? "mkt-ken-burns-b"
        : "mkt-ken-burns-c";

  const activeCategoryVisual = activeSlide
    ? getCategoryVisual(activeSlide.category)
    : getCategoryVisual("");

  return (
    <div className="space-y-6 sm:space-y-8 pb-20">
      {/* Toast notification */}
      {toastMsg && (
        <div
          role="status"
          className="fixed top-20 inset-x-4 sm:inset-x-auto sm:end-6 z-50 px-4 py-2.5 rounded-2xl bg-slate-900/95 text-white border border-emerald-500/40 shadow-2xl text-xs font-extrabold flex items-center gap-2 max-w-md ms-auto"
        >
          <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="truncate">{toastMsg}</span>
        </div>
      )}

      {/* 1. Category Story Rings (hidden if locked store has zero categories & zero items) */}
      {(categories.length > 0 || items.length > 0 || !isLockedStore) && (
      <section aria-label={isAr ? "فئات السوق" : "Marketplace Categories"} className="max-w-7xl mx-auto px-4 sm:px-6 pt-5">
        <div className="flex items-start gap-3 sm:gap-4 overflow-x-auto mkt-no-scrollbar pt-2 pb-3 px-1">
          {/* "All" Ring */}
          <button
            type="button"
            onClick={() => {
              setSelectedCategory("");
              setPinnedFeaturedItem(null);
              setPage(1);
            }}
            data-testid="market-ring-all"
            className="flex flex-col items-center gap-1.5 shrink-0 w-[74px] sm:w-[82px] group focus:outline-none"
          >
            <div
              className={`w-14 h-14 sm:w-16 sm:h-16 rounded-full p-[3px] transition-transform group-hover:scale-105 ${
                selectedCategory === ""
                  ? "bg-gradient-to-tr from-emerald-500 via-amber-400 to-teal-400 shadow-md"
                  : "bg-[var(--border-color)]"
              }`}
            >
              <div className="w-full h-full rounded-full bg-[var(--bg-card)] flex items-center justify-center relative">
                <Layers className="w-6 h-6 text-[var(--accent)]" />
                <span className="absolute -bottom-1 px-1.5 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-[9px] font-black shadow-xs">
                  {pagination.total}
                </span>
              </div>
            </div>
            <span
              className={`text-[10px] sm:text-[11px] font-extrabold text-center line-clamp-2 leading-tight ${
                selectedCategory === "" ? "text-[var(--accent)]" : "text-[var(--text-secondary)]"
              }`}
            >
              {isAr ? "الكل" : "All"}
            </span>
          </button>

          {/* Dynamic live categories */}
          {categories.map((cat) => {
            const visual = getCategoryVisual(cat.name);
            const active = selectedCategory === cat.name;
            return (
              <button
                key={cat.name}
                type="button"
                onClick={() => {
                  setSelectedCategory(active ? "" : cat.name);
                  setPinnedFeaturedItem(null);
                  setPage(1);
                }}
                data-testid={`market-ring-${cat.name}`}
                className="flex flex-col items-center gap-1.5 shrink-0 w-[74px] sm:w-[84px] group focus:outline-none"
              >
                <div
                  className={`w-14 h-14 sm:w-16 sm:h-16 rounded-full p-[3px] transition-transform group-hover:scale-105 ${
                    active
                      ? `bg-gradient-to-tr ${visual.ring} shadow-md scale-105`
                      : `bg-gradient-to-tr ${visual.ring} opacity-65 group-hover:opacity-100`
                  }`}
                >
                  <div className="w-full h-full rounded-full bg-[var(--bg-card)] flex items-center justify-center relative">
                    <visual.Icon className="w-5 h-5 sm:w-6 sm:h-6 text-[var(--text-primary)]" />
                    <span className="absolute -bottom-1 px-1.5 py-0.5 rounded-full bg-slate-900/90 text-white dark:bg-white dark:text-slate-900 text-[9px] font-black shadow-xs">
                      {cat.count}
                    </span>
                  </div>
                </div>
                <span
                  className={`text-[10px] sm:text-[11px] font-bold text-center line-clamp-2 leading-tight ${
                    active ? "text-[var(--accent)] font-black" : "text-[var(--text-secondary)]"
                  }`}
                >
                  {cat.name}
                </span>
              </button>
            );
          })}
        </div>
      </section>
      )}

      {/* 1b. Central Hub Verified Trader Storefronts Bar (hidden when inside a locked trader store) */}
      {!isLockedStore && merchants.length > 0 && (
        <section
          aria-label={isAr ? "المتاجر المعتمدة" : "Verified Trader Storefronts"}
          data-testid="verified-storefronts-bar"
          className="max-w-7xl mx-auto px-4 sm:px-6"
        >
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <h2 className="text-sm sm:text-base font-black text-[var(--text-primary)] flex items-center gap-2">
              <Store className="w-4 h-4 text-[var(--accent)]" />
              <span>{isAr ? "المتاجر المعتمدة" : "Verified Trader Storefronts"}</span>
            </h2>
            <span className="text-[11px] font-bold text-[var(--text-secondary)]">
              {isAr
                ? `${merchants.length} متاجر مباشرة`
                : `${merchants.length} live storefronts`}
            </span>
          </div>
          <div className="flex items-stretch gap-3 overflow-x-auto mkt-no-scrollbar pb-1">
            {merchants.map((m) => (
              <a
                key={`hub-store-${m.slug}`}
                href={getMerchantStorefrontHref(m.slug)}
                data-testid={`hub-storefront-link-${m.slug}`}
                className="shrink-0 w-64 sm:w-72 rounded-2xl border border-[var(--border-color)] bg-[var(--bg-card)] hover:border-[var(--accent)] hover:shadow-md p-3 flex items-center gap-3 transition group"
              >
                {m.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={m.logoUrl}
                    alt={isAr ? m.nameAr : m.nameEn}
                    className="w-11 h-11 rounded-2xl object-contain p-0.5 border border-[var(--border-color)] bg-white shrink-0"
                  />
                ) : (
                  <div
                    className="w-11 h-11 rounded-2xl text-white font-black flex items-center justify-center shrink-0"
                    style={{ backgroundColor: m.brandColor || "#059669" }}
                  >
                    {(isAr ? m.nameAr : m.nameEn).slice(0, 1)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 font-black text-xs text-[var(--text-primary)]">
                    <span className="truncate group-hover:text-[var(--accent)] transition">
                      {isAr ? m.nameAr : m.nameEn}
                    </span>
                    <BadgeCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  </div>
                  <div className="text-[10px] font-bold text-[var(--text-secondary)] flex items-center gap-2 mt-0.5">
                    <span>
                      {m.publishedItemCount} {isAr ? "صنف" : "items"}
                    </span>
                    <span>•</span>
                    <span className="font-mono truncate" dir="ltr">
                      market-{m.slug}
                    </span>
                  </div>
                </div>
                <ExternalLink className="w-4 h-4 text-[var(--text-secondary)] group-hover:text-[var(--accent)] shrink-0 transition" />
              </a>
            ))}
          </div>
        </section>
      )}

      {/* 2. Panoramic Ad Stage (16:9 / 21:9 Cinema Viewport) */}
      {activeSlide && (() => {
        const slideItemKey = `${activeSlide.tenantSlug}:${activeSlide.itemId}`;
        const activeUnit = getActiveUnit(activeSlide);
        const slideQty = getItemQty(activeSlide);
        const displayPrice = activeUnit?.wholesalePrice || activeUnit?.retailPrice || 0;
        const lineKey = `${activeSlide.tenantSlug}:${activeSlide.itemId}:${
          activeUnit?.unitCode || activeSlide.baseUnit
        }`;
        const inCartQty = cart.find((c) => c.key === lineKey)?.qty || 0;
        const badge = getCommercialBadge(activeSlide, safeSlideIdx, isAr);
        const deepLink = buildDeepLinkUrl(activeSlide, displayRootDomain, lockedTenantSlug);
        const whatsappUrl = buildWhatsAppOrderUrl({
          item: activeSlide,
          unit: activeUnit,
          qty: slideQty,
          deepLink,
          isAr,
          fallbackPhone: storefrontBranding?.whatsappPhone,
        });
        const unitSavings =
          activeUnit && activeUnit.retailPrice > displayPrice && displayPrice > 0
            ? Math.round(((activeUnit.retailPrice - displayPrice) / activeUnit.retailPrice) * 100)
            : 0;
        const StageIcon = activeCategoryVisual.Icon;
        const brandColor = activeSlide.tenantBrandColor || "#059669";

        return (
          <section
            ref={stageRef}
            className="max-w-7xl mx-auto px-4 sm:px-6 space-y-3 scroll-mt-20"
            data-testid="panoramic-marketplace-stage"
          >
            {/* Main Cinema Viewport */}
            <div
              tabIndex={0}
              onKeyDown={handleKeyDownStage}
              onMouseEnter={() => setIsHovered(true)}
              onMouseLeave={() => setIsHovered(false)}
              onPointerDown={handlePointerDown}
              onPointerUp={handlePointerUp}
              onPointerCancel={() => {
                swipeStartX.current = null;
                setIsTouching(false);
              }}
              aria-roledescription="carousel"
              aria-label={isAr ? "منصة العرض البانورامي للأصناف" : "Panoramic item showcase"}
              className="relative flex flex-col justify-between overflow-hidden rounded-3xl border border-emerald-500/25 shadow-2xl bg-slate-950 text-white select-none focus:outline-none focus:ring-2 focus:ring-[var(--accent)] min-h-[440px] sm:min-h-[460px] lg:min-h-[490px]"
            >
              {/* Per-slide ambient color-blurred backdrop */}
              <div
                key={`bg-${slideTick}-${slideItemKey}`}
                aria-hidden="true"
                className="absolute inset-0 overflow-hidden"
              >
                {activeSlide.imageUrl ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={activeSlide.imageUrl}
                      alt=""
                      className="w-full h-full object-cover scale-125 blur-3xl opacity-55 mkt-ambient-drift"
                    />
                    {/* Foreground crisp panoramic Ken Burns image */}
                    <div className="absolute inset-0 flex items-center justify-end lg:justify-end">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={activeSlide.imageUrl}
                        alt={isAr ? activeSlide.nameAr : activeSlide.nameEn || activeSlide.nameAr}
                        className={`w-full h-full object-contain sm:object-cover lg:w-[68%] opacity-90 ${kbVariant} ${
                          isAutoPaused ? "mkt-paused" : ""
                        }`}
                      />
                    </div>
                  </>
                ) : (
                  <div
                    className={`w-full h-full bg-gradient-to-br ${activeCategoryVisual.gradient} relative`}
                  >
                    <div
                      className={`absolute inset-0 ${kbVariant} ${isAutoPaused ? "mkt-paused" : ""}`}
                    >
                      <div
                        className="absolute -top-24 -end-16 w-[460px] h-[460px] rounded-full blur-3xl opacity-45"
                        style={{ backgroundColor: brandColor }}
                      />
                      <div className="absolute -bottom-28 start-10 w-[400px] h-[400px] rounded-full bg-amber-400/20 blur-3xl" />
                      {/* Studio floating product monogram frame on the visual side */}
                      <div className="hidden lg:flex absolute top-1/2 end-[7%] -translate-y-1/2 w-[310px] h-[260px] rounded-3xl border border-white/20 bg-white/10 backdrop-blur-xl shadow-2xl flex-col items-center justify-center gap-3 p-6">
                        <div className="w-24 h-24 rounded-3xl bg-white/15 border border-white/25 flex items-center justify-center shadow-inner">
                          <StageIcon className="w-12 h-12 text-white drop-shadow-lg" />
                        </div>
                        <span className="font-mono text-xs tracking-widest uppercase text-white/85 px-3 py-1 rounded-full bg-black/25 border border-white/15">
                          <bdi dir="ltr">{activeSlide.sku}</bdi>
                        </span>
                        <span className="text-[11px] font-bold text-white/75 text-center line-clamp-1">
                          {activeSlide.category}
                        </span>
                      </div>
                    </div>
                    {/* Subtle diagonal studio light beams */}
                    <div
                      className="absolute inset-0 opacity-20"
                      style={{
                        backgroundImage:
                          "linear-gradient(125deg, transparent 20%, rgba(255,255,255,0.22) 38%, transparent 52%)",
                      }}
                    />
                  </div>
                )}

                {/* Cinematic dark vignette gradient guaranteeing high contrast across all 4 themes */}
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-slate-950/40" />
                <div
                  className={`absolute inset-0 ${
                    isAr
                      ? "bg-gradient-to-l from-slate-950/90 via-slate-950/55 to-transparent"
                      : "bg-gradient-to-r from-slate-950/90 via-slate-950/55 to-transparent"
                  }`}
                />
              </div>

              {/* Top Progress Bars + Controls */}
              <div className="relative z-20 px-4 sm:px-7 pt-4 space-y-3">
                <div className="flex items-center gap-1.5">
                  {slides.map((s, idx) => (
                    <button
                      key={`${s.tenantSlug}:${s.itemId}`}
                      type="button"
                      aria-label={`${isAr ? "انتقل للشريحة" : "Go to slide"} ${idx + 1}`}
                      onClick={() => goToSlide(idx)}
                      className="h-1.5 flex-1 rounded-full bg-white/25 overflow-hidden hover:bg-white/40 transition"
                    >
                      {idx < safeSlideIdx ? (
                        <div className="h-full w-full bg-emerald-400" />
                      ) : idx === safeSlideIdx ? (
                        <div
                          key={`prog-${slideTick}`}
                          className={`h-full w-full bg-emerald-400 ${
                            !prefersReducedMotion ? "mkt-progress-fill" : ""
                          } ${isAutoPaused ? "mkt-paused" : ""}`}
                        />
                      ) : null}
                    </button>
                  ))}
                </div>

                {/* Top Meta Row: Commercial badge, Daily cutoff timer, Pause/Play */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-black shadow-md ${badge.toneClass}`}
                    >
                      <badge.Icon className="w-3.5 h-3.5" />
                      <span>{badge.label}</span>
                    </span>

                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/45 backdrop-blur-md border border-white/15 text-[11px] font-bold text-white/95">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          activeSlide.availabilityStatus === "AVAILABLE"
                            ? "bg-emerald-400"
                            : activeSlide.availabilityStatus === "LIMITED"
                              ? "bg-amber-400"
                              : "bg-slate-400"
                        }`}
                      />
                      <span>
                        {activeSlide.availabilityStatus === "AVAILABLE"
                          ? isAr
                            ? "متوفر في المخزون"
                            : "In Stock"
                          : activeSlide.availabilityStatus === "LIMITED"
                            ? isAr
                              ? "كمية محدودة"
                              : "Limited Stock"
                            : isAr
                              ? "غير متوفر"
                              : "Unavailable"}
                      </span>
                    </span>

                    <span
                      className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-500/25 border border-rose-300/35 text-[11px] font-bold text-rose-100"
                      title={
                        isAr
                          ? "الوقت المتبقي لنافذة تجهيز طلبات اليوم"
                          : "Time left in today's order fulfillment window"
                      }
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>{isAr ? "نافذة اليوم:" : "Daily window:"}</span>
                      <span className="font-mono" dir="ltr">
                        {cutoffCountdown}
                      </span>
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleShareItem(activeSlide)}
                      data-testid="panoramic-share-btn"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/45 hover:bg-black/65 backdrop-blur-md border border-white/20 text-[11px] font-bold transition"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">
                        {isAr ? "مشاركة الإعلان" : "Share Ad"}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUserPaused((p) => !p)}
                      aria-label={userPaused ? (isAr ? "تشغيل العرض" : "Play") : isAr ? "إيقاف العرض مؤقتاً" : "Pause"}
                      className="w-8 h-8 rounded-xl bg-black/45 hover:bg-black/65 backdrop-blur-md border border-white/20 flex items-center justify-center transition"
                    >
                      {userPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              {/* Ad Story Overlay Content */}
              <div className="relative z-20 px-5 sm:px-8 pb-6 sm:pb-7 pt-6 lg:pt-8 flex flex-col justify-end flex-1">
                <div className="max-w-2xl space-y-3.5">
                  {/* Verified Merchant Badge -> Direct Storefront Link */}
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={getMerchantStorefrontHref(activeSlide.tenantSlug)}
                      data-testid="panoramic-merchant-storefront-link"
                      className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 hover:bg-white/25 backdrop-blur-md border border-white/20 text-xs font-extrabold transition"
                    >
                      {activeSlide.tenantLogoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={activeSlide.tenantLogoUrl}
                          alt=""
                          className="w-5 h-5 rounded-full object-contain bg-white p-0.5"
                        />
                      ) : (
                        <span
                          className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black text-white"
                          style={{ backgroundColor: brandColor }}
                        >
                          {activeSlide.tenantNameAr.slice(0, 1)}
                        </span>
                      )}
                      <span>{isAr ? activeSlide.tenantNameAr : activeSlide.tenantNameEn}</span>
                      <BadgeCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    </a>
                    <span className="text-[11px] font-bold text-white/75 px-2.5 py-1 rounded-full bg-black/30">
                      {activeSlide.category}
                    </span>
                    <span className="font-mono text-[11px] text-white/70">
                      <bdi dir="ltr">SKU: {activeSlide.sku}</bdi>
                    </span>
                  </div>

                  {/* Headline Product Title */}
                  <h2
                    dir="auto"
                    className="text-2xl sm:text-3xl lg:text-4xl font-black leading-tight drop-shadow-md"
                  >
                    {isAr ? activeSlide.nameAr : activeSlide.nameEn || activeSlide.nameAr}
                  </h2>

                  {/* Price + Bulk-Tier Hint + Live Multi-UOM Selector */}
                  <div className="flex flex-wrap items-end gap-4">
                    <div>
                      <div className="text-[11px] font-bold text-white/75">
                        {isAr ? "سعر الوحدة المحددة" : "Selected Unit Price"}
                      </div>
                      <div className="text-2xl sm:text-3xl font-black text-emerald-300 tracking-tight">
                        {formatMoney(displayPrice, activeSlide.currency)}
                      </div>
                    </div>

                    {unitSavings > 0 && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-400/25 border border-amber-300/40 text-amber-200 text-[11px] font-black mb-1">
                        <Tag className="w-3.5 h-3.5" />
                        {isAr ? `وفر ${unitSavings}% بالجملة` : `Save ${unitSavings}% wholesale`}
                      </span>
                    )}

                    {activeUnit && activeUnit.factorToBase > 1 && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/15 border border-white/20 text-white/90 text-[11px] font-bold mb-1">
                        {isAr
                          ? `العبوة: ${activeUnit.factorToBase} وحدة أساسية`
                          : `Pack: ${activeUnit.factorToBase} base units`}
                      </span>
                    )}
                  </div>

                  {/* Live Multi-UOM Pills */}
                  {activeSlide.units.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {activeSlide.units.map((u) => {
                        const isSelected = u.unitCode === activeUnit?.unitCode;
                        return (
                          <button
                            key={u.unitCode}
                            type="button"
                            onClick={() =>
                              setSelectedUnitByItemKey((prev) => ({
                                ...prev,
                                [slideItemKey]: u.unitCode,
                              }))
                            }
                            className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold border transition ${
                              isSelected
                                ? "bg-emerald-500 border-emerald-400 text-white shadow-md"
                                : "bg-black/40 border-white/20 text-white/85 hover:bg-white/15"
                            }`}
                          >
                            {isAr ? u.labelAr : u.labelEn}
                            <span className="opacity-80 ms-1.5">
                              {formatMoney(u.wholesalePrice || u.retailPrice, activeSlide.currency)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Action Row: Qty Stepper + Add to Cart + WhatsApp Direct Order */}
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <div className="inline-flex items-center rounded-2xl bg-black/45 backdrop-blur-md border border-white/20 p-1">
                      <button
                        type="button"
                        onClick={() => adjustItemQty(activeSlide, -1)}
                        aria-label={isAr ? "إنقاص الكمية" : "Decrease quantity"}
                        className="w-8 h-8 rounded-xl hover:bg-white/15 flex items-center justify-center transition"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-9 text-center font-black text-sm">{slideQty}</span>
                      <button
                        type="button"
                        onClick={() => adjustItemQty(activeSlide, 1)}
                        aria-label={isAr ? "زيادة الكمية" : "Increase quantity"}
                        className="w-8 h-8 rounded-xl hover:bg-white/15 flex items-center justify-center transition"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={!activeSlide.inStock}
                      onClick={() => addToCart(activeSlide, slideQty)}
                      data-testid="panoramic-add-to-cart-btn"
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 text-xs sm:text-sm font-black shadow-lg transition"
                    >
                      <ShoppingCart className="w-4 h-4" />
                      <span>
                        {inCartQty > 0
                          ? isAr
                            ? `أضف للسلة (${inCartQty})`
                            : `Add More (${inCartQty})`
                          : isAr
                            ? "أضف للسلة"
                            : "Add to Cart"}
                      </span>
                    </button>

                    <a
                      href={whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="panoramic-whatsapp-btn"
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[#25D366] hover:bg-[#1fb858] text-slate-950 text-xs sm:text-sm font-black shadow-lg transition"
                    >
                      <MessageCircle className="w-4 h-4" />
                      <span>{isAr ? "اطلب عبر واتساب" : "Order via WhatsApp"}</span>
                    </a>
                  </div>
                </div>
              </div>

              {/* Left/Right Navigation Arrows */}
              {slides.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label={isAr ? "الشريحة السابقة" : "Previous slide"}
                    onClick={() => goToSlide(safeSlideIdx - 1)}
                    className="hidden sm:flex absolute top-1/2 -translate-y-1/2 start-3 z-20 w-10 h-10 rounded-full bg-black/45 hover:bg-black/75 border border-white/20 items-center justify-center backdrop-blur-md transition"
                  >
                    {isAr ? <ChevronRight className="w-5 h-5" /> : <ChevronLeft className="w-5 h-5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={isAr ? "الشريحة التالية" : "Next slide"}
                    onClick={() => goToSlide(safeSlideIdx + 1)}
                    className="hidden sm:flex absolute top-1/2 -translate-y-1/2 end-3 z-20 w-10 h-10 rounded-full bg-black/45 hover:bg-black/75 border border-white/20 items-center justify-center backdrop-blur-md transition"
                  >
                    {isAr ? <ChevronLeft className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
                  </button>
                </>
              )}
            </div>

            {/* Panoramic Thumbnail Filmstrip */}
            {slides.length > 1 && (
              <div
                className="flex items-center gap-2.5 overflow-x-auto mkt-no-scrollbar pb-1"
                aria-label={isAr ? "شريط معاينة الإعلانات" : "Panoramic thumbnail filmstrip"}
              >
                {slides.map((s, idx) => {
                  const isCurrent = idx === safeSlideIdx;
                  const vis = getCategoryVisual(s.category);
                  const sPrice = s.units[0]?.wholesalePrice || s.units[0]?.retailPrice || 0;
                  return (
                    <button
                      key={`thumb-${s.tenantSlug}:${s.itemId}`}
                      type="button"
                      onClick={() => goToSlide(idx)}
                      className={`shrink-0 w-44 sm:w-48 rounded-2xl border p-2 text-start transition flex items-center gap-2.5 ${
                        isCurrent
                          ? "border-[var(--accent)] bg-[var(--bg-card)] shadow-md ring-2 ring-[var(--accent)]/25"
                          : "border-[var(--border-color)] bg-[var(--bg-card)]/75 hover:border-[var(--accent)]/60 opacity-80 hover:opacity-100"
                      }`}
                    >
                      <div
                        className={`w-12 h-10 rounded-xl shrink-0 overflow-hidden flex items-center justify-center bg-gradient-to-br ${vis.gradient}`}
                      >
                        {s.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={s.imageUrl} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <vis.Icon className="w-4 h-4 text-white/90" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-extrabold text-[var(--text-primary)] truncate">
                          {isAr ? s.nameAr : s.nameEn || s.nameAr}
                        </div>
                        <div className="text-[10px] font-black text-[var(--accent)] truncate">
                          {formatMoney(sPrice, s.currency)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        );
      })()}

      {/* 3. Filter Toolbar: Search + Merchant Chips + B2B Mode Toggle */}
      <section
        ref={catalogSectionRef}
        className="max-w-7xl mx-auto px-4 sm:px-6 space-y-5"
        data-testid="marketplace-catalog-section"
      >
        <div className="card-surface rounded-3xl border border-[var(--border-color)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-4 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-center gap-3">
            {/* Search Input */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[var(--text-secondary)] absolute top-1/2 -translate-y-1/2 start-3.5" />
              <input
                type="search"
                value={catalogSearchInput}
                onChange={(e) => setCatalogSearchInput(e.target.value)}
                aria-label={isAr ? "بحث في أصناف السوق" : "Search marketplace catalog"}
                placeholder={
                  isAr
                    ? "ابحث باسم الصنف، الرمز SKU، الباركود، أو اسم التاجر..."
                    : "Search item name, SKU, barcode, or merchant..."
                }
                className="w-full ps-10 pe-10 py-2.5 rounded-2xl text-xs sm:text-sm font-bold bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-color)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
              />
              {catalogSearchInput && (
                <button
                  type="button"
                  onClick={() => {
                    setCatalogSearchInput("");
                    setCatalogQuery("");
                    setPage(1);
                  }}
                  aria-label={isAr ? "مسح البحث" : "Clear search"}
                  className="absolute top-1/2 -translate-y-1/2 end-3 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Mode & Cart Action Pills */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {isLockedStore && lockedTenantSlug ? (
                <a
                  href={
                    isLocalBrowser
                      ? `/portal?tier=wholesale&slug=${encodeURIComponent(lockedTenantSlug)}`
                      : `https://${lockedTenantSlug}.${displayRootDomain}/portal?tier=wholesale`
                  }
                  data-testid="storefront-b2b-wholesale-link"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-2xl text-xs font-black border border-indigo-400/60 bg-indigo-50/85 dark:bg-indigo-950/45 text-indigo-800 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 transition"
                >
                  <Briefcase className="w-3.5 h-3.5" />
                  <span>{isAr ? "بوابة الجملة والتوريد B2B" : "B2B Wholesale Portal"}</span>
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const next = !b2bMode;
                    setB2bMode(next);
                    if (next) {
                      setDrawerTab("b2b");
                      setCartOpen(true);
                    }
                  }}
                  data-testid="marketplace-b2b-toggle-btn"
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-2xl text-xs font-black border transition ${
                    b2bMode
                      ? "bg-indigo-600 border-indigo-500 text-white shadow-sm"
                      : "border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-indigo-500/60"
                  }`}
                >
                  <Briefcase className="w-3.5 h-3.5" />
                  <span>{isAr ? "وضع مشتريات B2B" : "B2B Buyer Mode"}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setDrawerTab("cart");
                  setCartOpen(true);
                }}
                data-testid="marketplace-open-cart-btn"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl accent-bg text-xs font-black shadow-sm hover:opacity-95 transition"
              >
                <ShoppingCart className="w-4 h-4" />
                <span>
                  {isAr ? `السلة (${totalCartUnits})` : `Cart (${totalCartUnits})`}
                </span>
              </button>
            </div>
          </div>

          {/* Merchant Filter Chips (hidden inside a locked trader storefront) */}
          {!isLockedStore && merchants.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto mkt-no-scrollbar pt-1">
              <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[var(--text-secondary)] shrink-0">
                <Store className="w-3.5 h-3.5" />
                {isAr ? "التجار:" : "Merchants:"}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedMerchant("");
                  setPage(1);
                }}
                className={`shrink-0 px-3 py-1.5 rounded-full text-[11px] font-extrabold border transition ${
                  selectedMerchant === ""
                    ? "accent-bg border-transparent shadow-xs"
                    : "border-[var(--border-color)] bg-[var(--bg-primary)] text-[var(--text-primary)] hover:border-[var(--accent)]"
                }`}
              >
                {isAr ? "جميع التجار" : "All Merchants"}
              </button>
              {merchants.map((m) => {
                const active = selectedMerchant === m.slug;
                return (
                  <button
                    key={m.slug}
                    type="button"
                    onClick={() => {
                      setSelectedMerchant(active ? "" : m.slug);
                      setPage(1);
                    }}
                    className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold border transition ${
                      active
                        ? "border-transparent text-white shadow-xs"
                        : "border-[var(--border-color)] bg-[var(--bg-primary)] text-[var(--text-primary)] hover:border-[var(--accent)]"
                    }`}
                    style={active ? { backgroundColor: m.brandColor || "#059669" } : undefined}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: active ? "#ffffff" : m.brandColor || "#059669" }}
                    />
                    <span>{isAr ? m.nameAr : m.nameEn}</span>
                    <span className="opacity-75">({m.publishedItemCount})</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Active Filters Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span className="font-bold">
              {loading
                ? isAr
                  ? "جارٍ تحديث النتائج..."
                  : "Refreshing catalog..."
                : isAr
                  ? `عرض ${items.length} من أصل ${pagination.total.toLocaleString("en-US")} صنف`
                  : `Showing ${items.length} of ${pagination.total.toLocaleString("en-US")} items`}
            </span>
            {((!isLockedStore && selectedMerchant) || selectedCategory || catalogQuery) && (
              <button
                type="button"
                onClick={() => {
                  if (!isLockedStore) setSelectedMerchant("");
                  setSelectedCategory("");
                  setCatalogSearchInput("");
                  setCatalogQuery("");
                  setPinnedFeaturedItem(null);
                  setPage(1);
                }}
                className="inline-flex items-center gap-1 font-extrabold text-[var(--accent)] hover:underline"
              >
                <X className="w-3.5 h-3.5" />
                <span>{isAr ? "إعادة ضبط الفلاتر" : "Reset Filters"}</span>
              </button>
            )}
          </div>
        </div>

        {/* 4. Catalog Grid */}
        {loading && items.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-80 rounded-2xl bg-[var(--bg-elevated)] animate-pulse border border-[var(--border-color)]"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          isLockedStore && !catalogQuery && !selectedCategory ? (
            <div
              data-testid="empty-branded-store-state"
              className="rounded-3xl p-10 sm:p-14 text-center border border-[var(--border-color)] bg-[var(--bg-card)] shadow-sm space-y-4 max-w-2xl mx-auto"
            >
              <div
                className="w-16 h-16 rounded-3xl mx-auto flex items-center justify-center shadow-lg overflow-hidden border border-white/20"
                style={{
                  backgroundColor: storefrontBranding?.logoUrl
                    ? "#ffffff"
                    : storefrontBranding?.brandColor || "#059669",
                }}
              >
                {storefrontBranding?.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={storefrontBranding.logoUrl}
                    alt={storefrontBranding.nameAr}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Store className="w-8 h-8 text-white" />
                )}
              </div>
              <div className="space-y-1.5">
                <h3 className="text-lg sm:text-xl font-black text-[var(--text-primary)]">
                  {storefrontBranding
                    ? isAr
                      ? `متجر ${storefrontBranding.nameAr} — قريباً بأحدث العروض`
                      : `${storefrontBranding.nameEn} Store — Coming Soon`
                    : isAr
                      ? "هذا المتجر غير متاح أو لا توجد به أصناف منشورة"
                      : "This storefront is unavailable or has no published products"}
                </h3>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] font-semibold max-w-md mx-auto">
                  {storefrontBranding
                    ? isAr
                      ? "لم يتم نشر أصناف للبيع عبر المتجر الإلكتروني حتى الآن. يمكنك التواصل مباشرة عبر واتساب للاستفسار عن التوفر والأسعار."
                      : "No products are currently published on this storefront. Contact the store directly via WhatsApp for availability and pricing."
                    : isAr
                      ? "تأكد من رابط المتجر أو عد لتصفح بقية المتاجر المعتمدة في السوق الجامع."
                      : "Please verify the storefront URL or return to browse verified stores on the central hub."}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                {storefrontBranding?.whatsappPhone && (
                  <a
                    href={`https://wa.me/${storefrontBranding.whatsappPhone}?text=${encodeURIComponent(
                      isAr
                        ? `مرحباً ${storefrontBranding.nameAr}، أرغب في الاستفسار عن الأصناف والأسعار المتوفرة لديكم.`
                        : `Hello ${storefrontBranding.nameEn}, I would like to inquire about your available products and prices.`
                    )}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-[#25D366] hover:bg-[#1fb858] text-slate-950 text-xs font-black shadow-md transition"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>{isAr ? "تواصل عبر واتساب" : "Contact via WhatsApp"}</span>
                  </a>
                )}
                {!storefrontBranding?.whiteLabelEnabled && (
                  <a
                    href={effectiveHubUrl}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl border border-[var(--border-color)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-xs font-extrabold transition"
                  >
                    <ArrowRight className={`w-4 h-4 ${isAr ? "" : "rotate-180"}`} />
                    <span>
                      {isAr
                        ? `العودة للسوق الجامع (market.${displayRootDomain})`
                        : `Back to Central Hub (market.${displayRootDomain})`}
                    </span>
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-3xl p-12 text-center border border-[var(--border-color)] bg-[var(--bg-card)] space-y-2">
              <ShoppingBag className="w-10 h-10 text-[var(--text-secondary)] mx-auto opacity-60" />
              <p className="font-extrabold text-sm text-[var(--text-primary)]">
                {isAr
                  ? "لا توجد أصناف مطابقة لخيارات البحث الحالية"
                  : "No products match your current filters"}
              </p>
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {items.map((item, idx) => {
              const itemKey = `${item.tenantSlug}:${item.itemId}`;
              const activeUnit = getActiveUnit(item);
              const displayPrice = activeUnit?.wholesalePrice || activeUnit?.retailPrice || 0;
              const lineKey = `${item.tenantSlug}:${item.itemId}:${
                activeUnit?.unitCode || item.baseUnit
              }`;
              const inCartQty = cart.find((c) => c.key === lineKey)?.qty || 0;
              const vis = getCategoryVisual(item.category);
              const deepLink = buildDeepLinkUrl(item, displayRootDomain, lockedTenantSlug);
              const waUrl = buildWhatsAppOrderUrl({
                item,
                unit: activeUnit,
                qty: 1,
                deepLink,
                isAr,
                fallbackPhone: storefrontBranding?.whatsappPhone,
              });

              return (
                <article
                  key={itemKey}
                  data-testid={`marketplace-item-${item.tenantSlug}-${item.sku}`}
                  className="group rounded-2xl border border-[var(--border-color)] bg-[var(--bg-card)] hover:border-[var(--accent)] hover:shadow-xl transition flex flex-col justify-between overflow-hidden"
                >
                  <div>
                    {/* Visual Stage Thumbnail */}
                    <div
                      className={`relative h-40 overflow-hidden flex items-center justify-center bg-gradient-to-br ${vis.gradient}`}
                    >
                      {item.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.imageUrl}
                          alt={isAr ? item.nameAr : item.nameEn || item.nameAr}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center gap-2 text-white/90">
                          <div className="w-14 h-14 rounded-2xl bg-white/15 border border-white/25 backdrop-blur-sm flex items-center justify-center group-hover:scale-110 transition-transform duration-500">
                            <vis.Icon className="w-7 h-7" />
                          </div>
                          <span className="font-mono text-[10px] tracking-wider bg-black/25 px-2 py-0.5 rounded-full">
                            <bdi dir="ltr">{item.sku}</bdi>
                          </span>
                        </div>
                      )}

                      {/* Top Badges */}
                      <a
                        href={getMerchantStorefrontHref(item.tenantSlug)}
                        data-testid={`card-merchant-link-${item.tenantSlug}`}
                        title={
                          isAr
                            ? `زيارة متجر ${item.tenantNameAr}`
                            : `Visit ${item.tenantNameEn} storefront`
                        }
                        className="absolute top-2 start-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black text-white shadow-sm max-w-[70%] truncate hover:opacity-90 transition"
                        style={{ backgroundColor: item.tenantBrandColor || "#059669" }}
                      >
                        <span className="truncate">{isAr ? item.tenantNameAr : item.tenantNameEn}</span>
                        <BadgeCheck className="w-3 h-3 shrink-0 opacity-90" />
                      </a>

                      <button
                        type="button"
                        onClick={() => spotlightItem(item)}
                        title={isAr ? "عرض في المسرح البانورامي" : "Spotlight on panoramic stage"}
                        className="absolute bottom-2 start-2 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-black/55 hover:bg-black/80 text-white text-[10px] font-bold backdrop-blur-sm transition"
                      >
                        <Eye className="w-3 h-3" />
                        <span>{isAr ? "عرض إعلاني" : "Spotlight"}</span>
                      </button>

                      <div className="absolute bottom-2 end-2 flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleShareItem(item)}
                          aria-label={isAr ? "مشاركة الإعلان" : "Share ad"}
                          className="w-7 h-7 rounded-lg bg-black/55 hover:bg-black/80 text-white flex items-center justify-center backdrop-blur-sm transition"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                        </button>
                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={isAr ? "اطلب عبر واتساب" : "Order via WhatsApp"}
                          className="w-7 h-7 rounded-lg bg-[#25D366] hover:bg-[#1fb858] text-slate-950 flex items-center justify-center shadow-sm transition"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                        </a>
                      </div>

                      {idx < 2 && (
                        <span className="absolute top-2 end-2 px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black shadow-sm">
                          {isAr ? "مميز" : "Featured"}
                        </span>
                      )}
                    </div>

                    {/* Details */}
                    <div className="p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-[var(--text-secondary)]">
                        <span className="truncate">{item.category}</span>
                        <span
                          className={`shrink-0 ${
                            item.availabilityStatus === "AVAILABLE"
                              ? "text-emerald-600 dark:text-emerald-400"
                              : item.availabilityStatus === "LIMITED"
                                ? "text-amber-600 dark:text-amber-400"
                                : "text-slate-400"
                          }`}
                        >
                          {item.availabilityStatus === "AVAILABLE"
                            ? isAr
                              ? "متوفر"
                              : "In stock"
                            : item.availabilityStatus === "LIMITED"
                              ? isAr
                                ? "محدود"
                                : "Limited"
                              : isAr
                                ? "نفذ"
                                : "Out"}
                        </span>
                      </div>
                      <h4
                        dir="auto"
                        className="font-black text-xs sm:text-sm text-[var(--text-primary)] line-clamp-2 min-h-[2.5rem]"
                      >
                        {isAr ? item.nameAr : item.nameEn || item.nameAr}
                      </h4>

                      {item.units.length > 1 ? (
                        <select
                          value={activeUnit?.unitCode || item.baseUnit}
                          onChange={(e) =>
                            setSelectedUnitByItemKey((prev) => ({
                              ...prev,
                              [itemKey]: e.target.value,
                            }))
                          }
                          aria-label={isAr ? "اختر الوحدة" : "Select unit"}
                          className="w-full px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-color)]"
                        >
                          {item.units.map((u) => (
                            <option key={u.unitCode} value={u.unitCode}>
                              {isAr ? u.labelAr : u.labelEn} —{" "}
                              {formatMoney(u.wholesalePrice || u.retailPrice, item.currency)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="text-[11px] font-bold text-[var(--text-secondary)]">
                          {isAr ? "الوحدة:" : "Unit:"}{" "}
                          {isAr
                            ? activeUnit?.labelAr || item.baseUnit
                            : activeUnit?.labelEn || item.baseUnit}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Price & CTA Footer */}
                  <div className="px-3.5 pb-3.5 pt-2 border-t border-[var(--border-color)] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-black text-[var(--accent)] truncate">
                        {formatMoney(displayPrice, item.currency)}
                      </div>
                      {activeUnit &&
                        activeUnit.retailPrice > 0 &&
                        Math.abs(activeUnit.retailPrice - displayPrice) > 0.01 && (
                          <div className="text-[10px] text-[var(--text-secondary)] truncate">
                            {isAr ? "تجزئة:" : "Retail:"}{" "}
                            {formatMoney(activeUnit.retailPrice, item.currency)}
                          </div>
                        )}
                    </div>

                    <button
                      type="button"
                      disabled={!item.inStock}
                      onClick={() => addToCart(item, 1)}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl accent-bg disabled:opacity-45 text-[11px] font-black transition shadow-xs"
                    >
                      <ShoppingCart className="w-3.5 h-3.5" />
                      <span>
                        {inCartQty > 0
                          ? `${isAr ? "بالسلة" : "In Cart"} (${inCartQty})`
                          : isAr
                            ? "أضف"
                            : "Add"}
                      </span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-center gap-3 pt-3">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => {
                setPage((p) => Math.max(1, p - 1));
                catalogSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="inline-flex items-center gap-1 px-4 py-2 rounded-xl text-xs font-extrabold bg-[var(--bg-card)] text-[var(--text-primary)] border border-[var(--border-color)] disabled:opacity-40 hover:border-[var(--accent)] transition"
            >
              {isAr ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
              <span>{isAr ? "السابق" : "Prev"}</span>
            </button>
            <span className="text-xs font-bold text-[var(--text-secondary)]">
              {isAr
                ? `صفحة ${pagination.page} من ${pagination.totalPages}`
                : `Page ${pagination.page} of ${pagination.totalPages}`}
            </span>
            <button
              type="button"
              disabled={!pagination.hasMore}
              onClick={() => {
                setPage((p) => p + 1);
                catalogSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="inline-flex items-center gap-1 px-4 py-2 rounded-xl text-xs font-extrabold bg-[var(--bg-card)] text-[var(--text-primary)] border border-[var(--border-color)] disabled:opacity-40 hover:border-[var(--accent)] transition"
            >
              <span>{isAr ? "التالي" : "Next"}</span>
              {isAr ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </button>
          </div>
        )}

        {/* Verified Merchants Directory Strip (Central Hub only) */}
        {!isLockedStore && merchants.length > 0 && (
          <div className="pt-4 space-y-3" data-testid="verified-merchants-directory">
            <h3 className="text-base sm:text-lg font-black text-[var(--text-primary)] flex items-center gap-2">
              <Store className="w-5 h-5 text-[var(--accent)]" />
              <span>{isAr ? "المتاجر المعتمدة في السوق" : "Verified Trader Storefronts"}</span>
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {merchants.map((m) => (
                <div
                  key={`dir-${m.slug}`}
                  className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-card)] p-4 flex flex-col justify-between gap-3 shadow-xs hover:border-[var(--accent)]/60 transition"
                >
                  <div className="flex items-start gap-3">
                    {m.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={m.logoUrl}
                        alt={isAr ? m.nameAr : m.nameEn}
                        className="w-11 h-11 rounded-2xl object-contain p-0.5 border border-[var(--border-color)] bg-white shrink-0"
                      />
                    ) : (
                      <div
                        className="w-11 h-11 rounded-2xl text-white font-black flex items-center justify-center shrink-0"
                        style={{ backgroundColor: m.brandColor || "#059669" }}
                      >
                        {(isAr ? m.nameAr : m.nameEn).slice(0, 1)}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-black text-sm text-[var(--text-primary)]">
                        <span className="truncate">{isAr ? m.nameAr : m.nameEn}</span>
                        <BadgeCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                      </div>
                      <div className="text-[11px] font-bold text-[var(--text-secondary)] flex items-center gap-3 mt-1">
                        <span className="inline-flex items-center gap-1">
                          <Package className="w-3 h-3" />
                          {m.publishedItemCount} {isAr ? "صنف" : "items"}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Warehouse className="w-3 h-3" />
                          {m.warehouseCount} {isAr ? "مستودع" : "WH"}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-1 border-t border-[var(--border-color)]">
                    <a
                      href={getMerchantStorefrontHref(m.slug)}
                      className="flex-1 py-1.5 rounded-xl accent-bg text-[11px] font-black text-center inline-flex items-center justify-center gap-1 transition hover:opacity-95"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>{isAr ? "دخول المتجر الإلكتروني" : "Visit Storefront"}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMerchant(m.slug);
                        setPage(1);
                        catalogSectionRef.current?.scrollIntoView({ behavior: "smooth" });
                      }}
                      className="px-3 py-1.5 rounded-xl border border-[var(--border-color)] text-[11px] font-bold text-[var(--text-primary)] hover:border-[var(--accent)] transition"
                    >
                      {isAr ? "تصفية" : "Filter"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 5. Floating Persistent Cart Pill */}
      {totalCartUnits > 0 && !cartOpen && (
        <div className="fixed bottom-5 inset-x-4 sm:inset-x-auto sm:end-6 z-40 flex justify-center sm:justify-end pointer-events-none">
          <button
            type="button"
            onClick={() => {
              setDrawerTab("cart");
              setCartOpen(true);
            }}
            data-testid="marketplace-floating-cart-bar"
            className="pointer-events-auto inline-flex items-center gap-3 px-5 py-3 rounded-2xl accent-bg shadow-2xl font-black text-xs transition hover:opacity-95"
          >
            <ShoppingCart className="w-4 h-4" />
            <span>
              {isLockedStore
                ? isAr
                  ? `سلة المشتريات (${totalCartUnits})`
                  : `Shopping Cart (${totalCartUnits})`
                : isAr
                  ? `سلة السوق (${totalCartUnits} صنف • ${merchantGroupCount} تاجر)`
                  : `Marketplace Cart (${totalCartUnits} items • ${merchantGroupCount} merchants)`}
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-black/20">
              {formatMoney(totalCartAmount, "YER")}
            </span>
          </button>
        </div>
      )}

      {/* 6. Slide-Out Drawer: Dedicated Tenant Client Portal Drawer OR Central Hub Drawer */}
      {isLockedStore && lockedTenantSlug ? (
        <TenantStorefrontDrawer
          open={cartOpen}
          onClose={() => setCartOpen(false)}
          isAr={isAr}
          tenantSlug={lockedTenantSlug}
          displayRootDomain={displayRootDomain}
          storefrontBranding={storefrontBranding}
          cart={cart}
          onUpdateCartQty={updateCartQty}
          onRemoveCartLine={removeCartLine}
          onClearCart={() => setCart([])}
        />
      ) : (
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
      )}
    </div>
  );
}
