"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Boxes,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Layers,
  MapPin,
  PackageCheck,
  Plus,
  RefreshCw,
  RotateCcw,
  ShoppingCart,
  Sparkles,
  Tag,
} from "lucide-react";
import { computeSaleTotals, fmtNum } from "@/lib/formulas";
import type {
  ClientCatalogBoardItemView,
  ClientCatalogBoardStats,
} from "@/lib/clientPortal/portalTypes";
import {
  buildTemplateFacetsFromCategories,
  resolveTemplateKeyForCategory,
  type CatalogCategoryFacet,
  type CatalogPaginationMeta,
  type CatalogTemplateFacet,
} from "@/lib/clientPortal/catalogFacets";
import { formatMoney } from "@/lib/uiFormatters";
import { ItemMediaControl } from "@/components/ItemMediaControl";
import {
  PortalCatalogViewThemeBar,
  usePortalCatalogPreferences,
} from "@/components/client-portal/PortalCatalogViewThemeBar";
import type { ThemeName } from "@/types/uas";

interface DraftOrderSummaryLine {
  itemTitle: string;
  requestedQty: string;
  unitPrice: string;
}

export interface CatalogBoardQueryParams {
  templateKey: string;
  category: string;
  search: string;
  grade: string;
  unitCode: string;
  availability: string;
  currency: string;
  page: number;
  limit: number;
}

interface ClientCatalogPricingBoardProps {
  boardItems: ClientCatalogBoardItemView[];
  boardStats: ClientCatalogBoardStats | null;
  draftLines: DraftOrderSummaryLine[];
  loading: boolean;
  onRefresh: () => void;
  onAddToOrder: (item: ClientCatalogBoardItemView, qty: number) => void;
  onGoToOrder: () => void;
  portalTheme?: ThemeName;
  onChangePortalTheme?: (next: ThemeName) => void;
  onToast?: (msg: string) => void;
  /** Total published catalog items across all categories (e.g. 2,992). */
  totalCount?: number;
  categoryFacets?: CatalogCategoryFacet[];
  templateFacets?: CatalogTemplateFacet[];
  pagination?: CatalogPaginationMeta | null;
  /** When provided, category/template/search/page transitions fetch server-side windows. */
  onQueryChange?: (query: CatalogBoardQueryParams) => void;
}

const SALE_MODE_LABELS_AR: Record<string, string> = {
  BOTH: "جملة + تجزئة",
  BULK: "جملة",
  PARTIAL: "تجزئة",
};

const SALE_MODE_LABELS_EN: Record<string, string> = {
  BOTH: "Wholesale & Retail",
  BULK: "Wholesale",
  PARTIAL: "Retail / Partial",
};

const AVAILABILITY_LABELS_EN: Record<string, string> = {
  AVAILABLE: "In Stock",
  LIMITED: "Limited Stock",
  UNAVAILABLE: "Out of Stock",
};

function formatDateBadge(iso?: string | null): string {
  if (!iso) return "";
  return String(iso).replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3/$2/$1");
}

export function ClientCatalogPricingBoard({
  boardItems,
  boardStats,
  draftLines,
  loading,
  onRefresh,
  onAddToOrder,
  onGoToOrder,
  portalTheme,
  onChangePortalTheme,
  onToast,
  totalCount,
  categoryFacets: serverCategoryFacets,
  templateFacets: serverTemplateFacets,
  pagination: serverPagination,
  onQueryChange,
}: ClientCatalogPricingBoardProps) {
  const formUid = useId();
  const [templateFilter, setTemplateFilter] = useState("ALL");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [gradeFilter, setGradeFilter] = useState("ALL");
  const [unitFilter, setUnitFilter] = useState("ALL");
  const [availFilter, setAvailFilter] = useState("ALL");
  const [currencyFilter, setCurrencyFilter] = useState("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(() => {
    if (typeof window !== "undefined" && window.innerWidth < 768) return 60;
    return 80;
  });
  const [qtyByItem, setQtyByItem] = useState<Record<string, string>>({});
  /** Lightweight cross-category selection map preserved across category/page switches. */
  const [selectedMap, setSelectedMap] = useState<
    Map<string, { qty: number; tier: string; titleAr: string }>
  >(() => new Map());
  const isFirstQueryRef = useRef(true);
  const onQueryChangeRef = useRef(onQueryChange);
  useEffect(() => {
    onQueryChangeRef.current = onQueryChange;
  }, [onQueryChange]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const isServerPaged = Boolean(onQueryChange);

  useEffect(() => {
    if (!onQueryChangeRef.current) return;
    if (isFirstQueryRef.current) {
      isFirstQueryRef.current = false;
      return;
    }
    onQueryChangeRef.current({
      templateKey: templateFilter,
      category: categoryFilter,
      search: debouncedSearch,
      grade: gradeFilter,
      unitCode: unitFilter,
      availability: availFilter,
      currency: currencyFilter,
      page,
      limit: pageSize,
    });
  }, [
    templateFilter,
    categoryFilter,
    debouncedSearch,
    gradeFilter,
    unitFilter,
    availFilter,
    currencyFilter,
    page,
    pageSize,
  ]);

  const {
    viewMode,
    setViewMode,
    catalogTheme,
    setCatalogTheme,
    dir,
    lang,
    toggleDir,
    highContrast,
    toggleHighContrast,
    styles,
  } = usePortalCatalogPreferences({
    externalTheme: portalTheme,
    onExternalThemeChange: onChangePortalTheme,
  });

  const isAr = lang === "ar";

  const grades = useMemo(
    () =>
      boardStats?.grades?.length
        ? boardStats.grades
        : Array.from(new Set(boardItems.map((i) => i.gradeLabel).filter(Boolean))),
    [boardItems, boardStats]
  );

  const units = useMemo(() => {
    if (boardStats?.units?.length) return boardStats.units;
    const map = new Map<string, string>();
    for (const i of boardItems) {
      if (!map.has(i.unitCode)) map.set(i.unitCode, i.displayUnitLabel);
    }
    return Array.from(map.entries()).map(([unitCode, displayUnitLabel]) => ({
      unitCode,
      displayUnitLabel,
    }));
  }, [boardItems, boardStats]);

  const currencies = useMemo(
    () =>
      Array.from(
        new Set(
          boardItems
            .map((i) => String(i.currency || "YER").trim().toUpperCase())
            .filter(Boolean)
        )
      ),
    [boardItems]
  );

  const derivedCategoryFacets = useMemo<CatalogCategoryFacet[]>(() => {
    if (serverCategoryFacets && serverCategoryFacets.length > 0) {
      return serverCategoryFacets;
    }
    const counts = new Map<string, CatalogCategoryFacet>();
    for (const it of boardItems) {
      const cat = String(it.categoryLabel || "").trim() || "أصناف عامة";
      const tpl = resolveTemplateKeyForCategory(cat, it.categoryGroup);
      const prev = counts.get(cat);
      if (prev) prev.count += 1;
      else counts.set(cat, { category: cat, templateKey: tpl, count: 1 });
    }
    return Array.from(counts.values()).sort(
      (a, b) => b.count - a.count || a.category.localeCompare(b.category, "ar")
    );
  }, [serverCategoryFacets, boardItems]);

  const derivedTemplateFacets = useMemo<CatalogTemplateFacet[]>(() => {
    if (serverTemplateFacets && serverTemplateFacets.length > 0) {
      return serverTemplateFacets;
    }
    return buildTemplateFacetsFromCategories(derivedCategoryFacets);
  }, [serverTemplateFacets, derivedCategoryFacets]);

  const visibleSubCategories = useMemo(() => {
    if (templateFilter === "ALL") return derivedCategoryFacets;
    return derivedCategoryFacets.filter((cf) => cf.templateKey === templateFilter);
  }, [derivedCategoryFacets, templateFilter]);

  const filteredItemsAll = useMemo(() => {
    if (isServerPaged) return boardItems;
    const q = debouncedSearch.toLowerCase();
    return boardItems.filter((it) => {
      const cat = String(it.categoryLabel || "").trim() || "أصناف عامة";
      const tpl = resolveTemplateKeyForCategory(cat, it.categoryGroup);
      if (templateFilter !== "ALL" && tpl !== templateFilter) return false;
      if (categoryFilter !== "ALL" && cat !== categoryFilter) return false;
      if (gradeFilter !== "ALL" && it.gradeLabel !== gradeFilter) return false;
      if (unitFilter !== "ALL" && it.unitCode !== unitFilter) return false;
      if (availFilter !== "ALL" && it.availabilityStatus !== availFilter) return false;
      if (
        currencyFilter !== "ALL" &&
        String(it.currency || "YER").toUpperCase() !== currencyFilter
      ) {
        return false;
      }
      if (q) {
        const hit =
          it.titleAr.toLowerCase().includes(q) ||
          (it.titleEn || "").toLowerCase().includes(q) ||
          (it.sku || "").toLowerCase().includes(q) ||
          it.gradeLabel.toLowerCase().includes(q) ||
          (it.categoryLabel || "").toLowerCase().includes(q) ||
          (it.producerCompany || "").toLowerCase().includes(q) ||
          (it.countryOfOrigin || "").toLowerCase().includes(q) ||
          (it.pickupLocation || "").toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [
    isServerPaged,
    boardItems,
    debouncedSearch,
    templateFilter,
    categoryFilter,
    gradeFilter,
    unitFilter,
    availFilter,
    currencyFilter,
  ]);

  const effectiveTotalCatalogCount =
    totalCount ?? boardStats?.totalPublished ?? boardItems.length;
  const effectiveFilteredCount = isServerPaged
    ? (serverPagination?.filteredTotalCount ?? boardItems.length)
    : filteredItemsAll.length;
  const effectiveTotalPages = isServerPaged
    ? Math.max(1, serverPagination?.totalPages ?? 1)
    : Math.max(1, Math.ceil(filteredItemsAll.length / pageSize));
  const effectivePage = Math.min(page, effectiveTotalPages);

  // Guaranteed mobile-safe DOM cap: never render more than `pageSize` cards at once
  const filteredItems = useMemo(() => {
    if (isServerPaged) return boardItems;
    const start = (effectivePage - 1) * pageSize;
    return filteredItemsAll.slice(start, start + pageSize);
  }, [isServerPaged, boardItems, filteredItemsAll, effectivePage, pageSize]);

  const rangeStart = effectiveFilteredCount === 0 ? 0 : (effectivePage - 1) * pageSize + 1;
  const rangeEnd = Math.min(effectiveFilteredCount, (effectivePage - 1) * pageSize + filteredItems.length);

  function handleSelectAddItem(item: ClientCatalogBoardItemView, qty: number) {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      const existing = next.get(item.id);
      next.set(item.id, {
        qty: (existing?.qty || 0) + qty,
        tier: item.saleMode || "BULK",
        titleAr: item.titleAr,
      });
      return next;
    });
    onAddToOrder(item, qty);
  }

  function renderPaginationBar(position: "top" | "bottom") {
    if (effectiveFilteredCount === 0) return null;
    return (
      <div
        data-testid={`portal-catalog-pagination-${position}`}
        className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border ${styles.toolbarSurface}`}
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
          <span>
            {isAr
              ? `عرض ${fmtNum(rangeStart)}–${fmtNum(rangeEnd)} من ${fmtNum(effectiveFilteredCount)} صنف`
              : `Showing ${fmtNum(rangeStart)}–${fmtNum(rangeEnd)} of ${fmtNum(effectiveFilteredCount)}`}
          </span>
          <span className={styles.muted}>
            • {isAr ? `صفحة ${effectivePage} من ${effectiveTotalPages}` : `Page ${effectivePage} of ${effectiveTotalPages}`}
          </span>
          {selectedMap.size > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-200 font-extrabold text-[10px] inline-flex items-center gap-1">
              <Check className="w-3 h-3" />
              <span>
                {isAr
                  ? `محدد عبر التصنيفات: ${selectedMap.size}`
                  : `Selected across categories: ${selectedMap.size}`}
              </span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select id="fld-clientcatalogpricingboard-1" name="fld_clientcatalogpricingboard_2"
            aria-label={isAr ? "عدد الأصناف في الصفحة" : "Items per page"}
            value={String(pageSize)}
            onChange={(e) => {
              const nextLimit = Number(e.target.value) || 60;
              setPageSize(nextLimit);
              setPage(1);
            }}
            className={`rounded-lg px-2 py-1 text-[11px] font-bold ${styles.input}`}
          >
            <option value="40">{isAr ? "40 / صفحة" : "40 / page"}</option>
            <option value="60">{isAr ? "60 / صفحة (موبايل)" : "60 / page (Mobile)"}</option>
            <option value="80">{isAr ? "80 / صفحة" : "80 / page"}</option>
            <option value="100">{isAr ? "100 / صفحة" : "100 / page"}</option>
          </select>

          <button
            type="button"
            disabled={loading || effectivePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className={`px-2.5 py-1 rounded-lg font-bold inline-flex items-center gap-1 disabled:opacity-40 ${styles.input}`}
          >
            <ChevronRight className="w-3.5 h-3.5" />
            <span>{isAr ? "السابق" : "Prev"}</span>
          </button>

          {effectiveTotalPages > 1 && (
            <select id="fld-clientcatalogpricingboard-3" name="fld_clientcatalogpricingboard_4"
              aria-label={isAr ? "انتقال إلى صفحة" : "Jump to page"}
              value={String(effectivePage)}
              onChange={(e) => setPage(Math.max(1, Number(e.target.value) || 1))}
              className={`rounded-lg px-2 py-1 text-[11px] font-mono font-bold ${styles.input}`}
            >
              {Array.from({ length: effectiveTotalPages }, (_, i) => i + 1).map((pNum) => (
                <option key={pNum} value={String(pNum)}>
                  {isAr ? `صفحة ${pNum}` : `Page ${pNum}`}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            disabled={loading || effectivePage >= effectiveTotalPages}
            onClick={() => setPage((p) => Math.min(effectiveTotalPages, p + 1))}
            className={`px-2.5 py-1 rounded-lg font-bold inline-flex items-center gap-1 disabled:opacity-40 ${styles.input}`}
          >
            <span>{isAr ? "التالي" : "Next"}</span>
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  const activeOrderLines = draftLines.filter((l) => l.itemTitle.trim() !== "");
  const primaryBoardCurrency = currencies[0] || "YER";
  const activeOrderEstimatedTotal = activeOrderLines.reduce((sum, l) => {
    const q = Math.max(0, Number(l.requestedQty) || 0);
    const p = Math.max(0, Number(l.unitPrice) || 0);
    return sum + computeSaleTotals(q, p, 0).totalAmount;
  }, 0);

  const availableCount =
    boardStats?.availableCount ??
    boardItems.filter((i) => i.availabilityStatus === "AVAILABLE").length;
  const limitedCount =
    boardStats?.limitedCount ??
    boardItems.filter((i) => i.availabilityStatus === "LIMITED").length;

  function renderAvailabilityBadge(it: ClientCatalogBoardItemView, compact = false) {
    const label = isAr
      ? it.availabilityLabelAr
      : AVAILABILITY_LABELS_EN[it.availabilityStatus] || it.availabilityStatus;
    const toneClass =
      it.availabilityStatus === "AVAILABLE"
        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-200 border border-emerald-300/70 dark:border-emerald-700/70"
        : it.availabilityStatus === "LIMITED"
          ? "bg-amber-100 text-amber-900 dark:bg-amber-950/80 dark:text-amber-200 border border-amber-300/70 dark:border-amber-700/70"
          : "bg-rose-100 text-rose-800 dark:bg-rose-950/80 dark:text-rose-200 border border-rose-300/70 dark:border-rose-700/70";

    return (
      <span
        className={`inline-flex items-center gap-1 rounded-full font-extrabold ${
          compact ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-0.5 text-[10px]"
        } ${toneClass}`}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full ${
            it.availabilityStatus === "AVAILABLE"
              ? "bg-emerald-500"
              : it.availabilityStatus === "LIMITED"
                ? "bg-amber-500"
                : "bg-rose-500"
          }`}
        />
        <span>{label}</span>
      </span>
    );
  }

  function renderStockPill(it: ClientCatalogBoardItemView) {
    if (it.remainingQty === null || it.remainingQty === undefined) return null;
    const low = it.remainingQty <= (it.lowStockThreshold || 5);
    const zero = it.remainingQty <= 0;
    return (
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-mono font-bold text-[10px] border ${
          zero
            ? "bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/70 dark:text-rose-200 dark:border-rose-800"
            : low
              ? "bg-amber-100 text-amber-900 border-amber-200 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800"
              : "bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/70 dark:text-sky-200 dark:border-sky-800"
        }`}
      >
        <span>{isAr ? "المتاح:" : "Stock:"}</span>
        <bdi dir="ltr">{fmtNum(it.remainingQty)}</bdi>
      </span>
    );
  }

  function formatItemPrice(it: ClientCatalogBoardItemView) {
    const cur = String(it.currency || "YER").trim().toUpperCase() || "YER";
    if (!(it.unitPrice > 0)) {
      return {
        primary: isAr ? "حسب المراجعة" : "On Request",
        currencyCode: cur,
        secondary: null as string | null,
      };
    }
    const primary = formatMoney(it.unitPrice, cur, { lang });
    const secondary =
      Number(it.partialUnitPrice || 0) > 0
        ? `${isAr ? `تجزئة (${it.partialUnitLabel || "مفرّق"}):` : `Retail (${it.partialUnitLabel || "Unit"}):`} ${formatMoney(
            Number(it.partialUnitPrice),
            cur,
            { lang }
          )}`
        : null;
    return { primary, currencyCode: cur, secondary };
  }

  function getItemPackagingSummary(it: ClientCatalogBoardItemView): string {
    const baseLabel = it.bulkUnitLabel || it.displayUnitLabel;
    const mult = Number(it.multiplierToBase || 1);
    if (mult > 1) {
      return `${baseLabel} (×${fmtNum(mult)})`;
    }
    return baseLabel;
  }

  function getDisplayTitle(it: ClientCatalogBoardItemView): string {
    if (!isAr && it.titleEn && it.titleEn.trim()) {
      return it.titleEn.trim();
    }
    return it.titleAr;
  }

  return (
    <div dir={dir} className="space-y-4 text-xs" data-testid="client-catalog-pricing-board">
      {/* Statistics KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className={`rounded-2xl p-4 transition-colors ${styles.boardShell}`}>
          <div className={`font-bold ${styles.muted}`}>
            {isAr ? "الأصناف المتوفرة اليوم" : "Available Items Today"}
          </div>
          <div className="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
            {availableCount}
            {limitedCount > 0 && (
              <span className="text-xs font-bold text-amber-600 dark:text-amber-400 ms-2">
                ({isAr ? `+ ${limitedCount} محدود` : `+ ${limitedCount} limited`})
              </span>
            )}
          </div>
        </div>
        <div className={`rounded-2xl p-4 transition-colors ${styles.boardShell}`}>
          <div className={`font-bold ${styles.muted}`}>
            {isAr ? "التصنيفات والدرجات المتوفرة" : "Categories & Grades"}
          </div>
          <div className="text-xl font-black text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums">
            {grades.length}
          </div>
        </div>
        <div className={`rounded-2xl p-4 transition-colors ${styles.boardShell}`}>
          <div className={`font-bold ${styles.muted}`}>
            {isAr ? "الأصناف المحددة لطلبك" : "Selected Order Lines"}
          </div>
          <div className={`text-xl font-black mt-1 tabular-nums ${styles.heading}`}>
            {activeOrderLines.length}
          </div>
        </div>
        <div className={`rounded-2xl p-4 transition-colors ${styles.boardShell}`}>
          <div className={`font-bold ${styles.muted}`}>
            {isAr ? "الإجمالي التقديري (= P × Q)" : "Estimated Total (= P × Q)"}
          </div>
          <div className={`text-lg font-black mt-1 tabular-nums ${styles.priceText}`}>
            {activeOrderEstimatedTotal > 0
              ? formatMoney(activeOrderEstimatedTotal, primaryBoardCurrency, { lang })
              : formatMoney(0, primaryBoardCurrency, { lang })}
          </div>
        </div>
      </div>

      {/* Main Catalog Container */}
      <div
        data-catalog-theme={catalogTheme}
        data-catalog-view={viewMode}
        className={`rounded-2xl p-4 sm:p-5 space-y-4 transition-colors ${styles.boardShell}`}
      >
        {/* Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className={`text-base font-black flex items-center gap-1.5 ${styles.heading}`}>
                <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {isAr ? "قائمة الأصناف والأسعار المنشورة" : "Published Wholesale & Retail Catalog"}
                </span>
              </h2>
              <span className={`px-2.5 py-0.5 rounded-full font-extrabold text-[11px] ${styles.categoryBadge}`}>
                {boardStats?.latestFreshnessLabel || (isAr ? "قائمة أسعار اليوم" : "Today's Price Board")}
              </span>
              {boardStats?.latestEffectiveDateDmy && (
                <span className={`px-2 py-0.5 rounded-lg font-mono text-[11px] inline-flex items-center gap-1 ${styles.skuBadge}`}>
                  <Calendar className="w-3 h-3 opacity-70" />
                  <bdi dir="ltr">{boardStats.latestEffectiveDateDmy}</bdi>
                </span>
              )}
            </div>
            {boardStats?.latestValidityNote && (
              <p className={`text-[11px] mt-1 ${styles.muted}`}>{boardStats.latestValidityNote}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 transition ${styles.input}`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>{isAr ? "تحديث القائمة" : "Refresh"}</span>
            </button>
            <button
              type="button"
              data-testid="portal-catalog-go-order-btn"
              onClick={onGoToOrder}
              className={`px-3.5 py-1.5 rounded-xl inline-flex items-center gap-1.5 transition ${styles.ctaBtn}`}
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>
                {isAr
                  ? `استكمال تسجيل طلب (${activeOrderLines.length})`
                  : `Proceed to Order (${activeOrderLines.length})`}
              </span>
              {isAr ? (
                <ArrowLeft className="w-3.5 h-3.5" />
              ) : (
                <ArrowRight className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Multi-View & Multi-Theme Toolbar */}
        <PortalCatalogViewThemeBar
          viewMode={viewMode}
          onChangeViewMode={setViewMode}
          catalogTheme={catalogTheme}
          onChangeCatalogTheme={setCatalogTheme}
          dir={dir}
          onToggleDir={toggleDir}
          highContrast={highContrast}
          onToggleHighContrast={toggleHighContrast}
          toolbarSurfaceClass={styles.toolbarSurface}
        />

        {/* Category-Paged Activity Template Tabs (prevents mounting 2,992 DOM cards on mobile) */}
        <div className="space-y-2" data-testid="portal-catalog-category-tabs">
          <div className="flex items-center justify-between gap-2 text-[11px] font-extrabold">
            <span className="inline-flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>
                {isAr
                  ? `تصفح حسب التصنيف والقالب التجاري (${fmtNum(effectiveTotalCatalogCount)} صنف مقسم إلى صفحات)`
                  : `Browse by Commercial Category (${fmtNum(effectiveTotalCatalogCount)} items paged)`}
              </span>
            </span>
            {(templateFilter !== "ALL" || categoryFilter !== "ALL") && (
              <button
                type="button"
                onClick={() => {
                  setTemplateFilter("ALL");
                  setCategoryFilter("ALL");
                  setPage(1);
                }}
                className="text-emerald-600 dark:text-emerald-400 hover:underline font-bold"
              >
                {isAr ? "عرض الكل (مقسم)" : "Show All (Paged)"}
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-4 gap-1.5">
            <button
              type="button"
              data-testid="portal-template-tab-ALL"
              onClick={() => {
                setTemplateFilter("ALL");
                setCategoryFilter("ALL");
                setPage(1);
              }}
              className={`px-2.5 py-2 rounded-xl border text-start transition flex items-center justify-between gap-1.5 ${
                templateFilter === "ALL" && categoryFilter === "ALL"
                  ? "accent-bg border-transparent shadow-sm"
                  : `${styles.input} hover:opacity-90`
              }`}
            >
              <span className="font-extrabold text-[11px] truncate">
                {isAr ? "الكل (مقسم)" : "All (Paged)"}
              </span>
              <span className="px-1.5 py-0.5 rounded-full bg-black/10 dark:bg-white/15 font-mono font-black text-[10px] tabular-nums shrink-0">
                {fmtNum(effectiveTotalCatalogCount)}
              </span>
            </button>

            {derivedTemplateFacets.map((tpl) => {
              const isSelected = templateFilter === tpl.templateKey;
              return (
                <button
                  key={tpl.templateKey}
                  type="button"
                  data-testid={`portal-template-tab-${tpl.templateKey}`}
                  onClick={() => {
                    setTemplateFilter(tpl.templateKey);
                    setCategoryFilter("ALL");
                    setPage(1);
                  }}
                  className={`px-2.5 py-2 rounded-xl border text-start transition flex items-center justify-between gap-1.5 ${
                    isSelected
                      ? "accent-bg border-transparent shadow-sm"
                      : tpl.count === 0
                        ? `${styles.input} opacity-55`
                        : `${styles.input} hover:opacity-90`
                  }`}
                >
                  <span className="font-extrabold text-[11px] truncate">
                    {isAr ? tpl.nameAr : tpl.nameEn}
                  </span>
                  <span className="px-1.5 py-0.5 rounded-full bg-black/10 dark:bg-white/15 font-mono font-black text-[10px] tabular-nums shrink-0">
                    {fmtNum(tpl.count)}
                  </span>
                </button>
              );
            })}
          </div>

          {visibleSubCategories.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className={`text-[10px] font-bold ${styles.muted}`}>
                {isAr ? "التصنيفات الفرعية:" : "Categories:"}
              </span>
              {visibleSubCategories.map((cf) => {
                const active = categoryFilter === cf.category;
                return (
                  <button
                    key={cf.category}
                    type="button"
                    data-testid={`portal-subcategory-chip-${cf.category}`}
                    onClick={() => {
                      setCategoryFilter((prev) => (prev === cf.category ? "ALL" : cf.category));
                      setPage(1);
                    }}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-bold border inline-flex items-center gap-1.5 transition ${
                      active
                        ? "accent-bg border-transparent shadow-sm"
                        : `${styles.input} hover:opacity-90`
                    }`}
                  >
                    <span>{cf.category}</span>
                    <span className="font-mono text-[10px] opacity-80 tabular-nums">
                      ({fmtNum(cf.count)})
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Search & Filters */}
        <div
          className={`grid grid-cols-1 ${
            currencies.length > 1 ? "sm:grid-cols-5" : "sm:grid-cols-4"
          } gap-2`}
        >
          <input
            id={`${formUid}-f2`}
            name="text_field_2"
            aria-label={isAr ? "بحث باسم الصنف أو SKU أو الدرجة" : "Search by item name, SKU, or grade"}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              isAr
                ? "بحث بالاسم أو SKU أو الدرجة أو بلد المنشأ..."
                : "Search item, SKU, category, origin..."
            }
            className={`rounded-xl px-3 py-2 ${styles.input}`}
          />
          <select
            id={`${formUid}-f3`}
            name="select_field_3"
            aria-label={isAr ? "التصنيف والدرجة" : "Category & Grade"}
            value={gradeFilter}
            onChange={(e) => {
              setGradeFilter(e.target.value);
              setPage(1);
            }}
            className={`rounded-xl px-3 py-2 font-bold ${styles.input}`}
          >
            <option value="ALL">
              {isAr
                ? `جميع الدرجات والتصنيفات (${grades.length})`
                : `All Categories & Grades (${grades.length})`}
            </option>
            {grades.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <select
            id={`${formUid}-f4`}
            name="select_field_4"
            aria-label={isAr ? "الوحدة" : "Unit"}
            value={unitFilter}
            onChange={(e) => {
              setUnitFilter(e.target.value);
              setPage(1);
            }}
            className={`rounded-xl px-3 py-2 font-bold ${styles.input}`}
          >
            <option value="ALL">{isAr ? "جميع الوحدات والتعبئة" : "All Units & Packaging"}</option>
            {units.map((u) => (
              <option key={u.unitCode} value={u.unitCode}>
                {u.displayUnitLabel}
              </option>
            ))}
          </select>
          <select
            id={`${formUid}-f5`}
            name="select_field_5"
            aria-label={isAr ? "حالة التوفر" : "Availability"}
            value={availFilter}
            onChange={(e) => {
              setAvailFilter(e.target.value);
              setPage(1);
            }}
            className={`rounded-xl px-3 py-2 font-bold ${styles.input}`}
          >
            <option value="ALL">{isAr ? "كل حالات التوفر" : "All Availability"}</option>
            <option value="AVAILABLE">{isAr ? "متوفر الآن" : "In Stock"}</option>
            <option value="LIMITED">{isAr ? "كمية محدودة" : "Limited Stock"}</option>
            <option value="UNAVAILABLE">{isAr ? "غير متوفر" : "Out of Stock"}</option>
          </select>
          {currencies.length > 1 && (
            <select
              id={`${formUid}-f6`}
              name="select_field_6"
              aria-label={isAr ? "العملة" : "Currency"}
              value={currencyFilter}
              onChange={(e) => {
                setCurrencyFilter(e.target.value);
                setPage(1);
              }}
              className={`rounded-xl px-3 py-2 font-bold font-mono ${styles.input}`}
            >
              <option value="ALL">{isAr ? "كل العملات" : "All Currencies"}</option>
              {currencies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
        </div>

        {renderPaginationBar("top")}

        {/* Empty State */}
        {filteredItems.length === 0 ? (
          <div className="p-8 rounded-2xl border border-dashed border-current/25 text-center space-y-3">
            <PackageCheck className="w-8 h-8 opacity-50 mx-auto" />
            <div className={`font-bold ${styles.muted}`}>
              {boardItems.length === 0
                ? isAr
                  ? "لم تقم المنشأة بنشر أصناف تسعيرة عامة حالياً."
                  : "No published catalog items are available right now."
                : isAr
                  ? "لا توجد أصناف مطابقة للفلاتر المحددة."
                  : "No items match the selected filters."}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {boardItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setTemplateFilter("ALL");
                    setCategoryFilter("ALL");
                    setSearchQuery("");
                    setGradeFilter("ALL");
                    setUnitFilter("ALL");
                    setAvailFilter("ALL");
                    setCurrencyFilter("ALL");
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1 ${styles.input}`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{isAr ? "إعادة ضبط الفلاتر" : "Reset Filters"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onGoToOrder}
                className={`px-4 py-1.5 rounded-xl ${styles.ctaBtn}`}
              >
                {isAr ? "تسجيل طلب حر مباشرة" : "Create Direct Custom Order"}
              </button>
            </div>
          </div>
        ) : viewMode === "list" ? (
          /* ================================================================
             1. LIST VIEW: Compact horizontal trading rows
             ================================================================ */
          <div
            key={`list-${page}-${templateFilter}-${categoryFilter}`}
            className="kiosk-panoramic-stage space-y-2"
            data-testid="portal-catalog-grid-list"
          >
            {filteredItems.map((it, idx) => {
              const qtyVal = Math.max(0.5, Number(qtyByItem[it.id] ?? "1") || 1);
              const { totalAmount: estTotal } = computeSaleTotals(qtyVal, it.unitPrice, 0);
              const isOut = it.availabilityStatus === "UNAVAILABLE";
              const priceInfo = formatItemPrice(it);
              const saleModeText = isAr
                ? SALE_MODE_LABELS_AR[it.saleMode || "BOTH"] || SALE_MODE_LABELS_AR.BOTH
                : SALE_MODE_LABELS_EN[it.saleMode || "BOTH"] || SALE_MODE_LABELS_EN.BOTH;

              return (
                <div
                  key={it.id}
                  data-testid={`portal-catalog-item-${it.id}`}
                  style={{ "--stagger-index": Math.min(idx, 12) } as React.CSSProperties}
                  className={`kiosk-card-stagger p-3 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-3 transition-all ${
                    isOut ? styles.cardOut : styles.card
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <ItemMediaControl
                      size="md"
                      imageUrl={it.imageUrl}
                      mediaGallery={it.mediaGallery}
                      shortVideoUrl={it.shortVideoUrl}
                      videoPosterUrl={it.videoPosterUrl}
                      videoDurationSec={it.videoDurationSec}
                      publicOnly
                      itemName={getDisplayTitle(it)}
                      sku={it.sku}
                      categoryLabel={it.gradeLabel}
                      unitLabel={getItemPackagingSummary(it)}
                      stockLabel={`${it.availabilityLabelAr}${it.remainingQty !== null && it.remainingQty !== undefined ? ` (${fmtNum(it.remainingQty)})` : ""}`}
                      priceLabel={`${priceInfo.primary} / ${it.displayUnitLabel}`}
                      secondaryPriceLabel={priceInfo.secondary || undefined}
                      canUpload={false}
                      lang={lang}
                      onToast={onToast}
                    />

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`font-black text-sm truncate ${styles.heading}`}>
                          {getDisplayTitle(it)}
                        </span>
                        {it.sku && (
                          <span className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] font-bold ${styles.skuBadge}`}>
                            <bdi dir="ltr">{it.sku}</bdi>
                          </span>
                        )}
                        {renderAvailabilityBadge(it, true)}
                        {renderStockPill(it)}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className={`px-2 py-0.5 rounded-full font-bold ${styles.categoryBadge}`}>
                          {it.gradeLabel}
                        </span>
                        {it.categoryLabel && it.categoryLabel !== it.gradeLabel && (
                          <span className={`px-2 py-0.5 rounded-full font-semibold ${styles.skuBadge}`}>
                            {it.categoryLabel}
                          </span>
                        )}
                        <span className={`px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1 ${styles.packagingBadge}`}>
                          <Boxes className="w-3 h-3" />
                          <span>{getItemPackagingSummary(it)}</span>
                          <span>• {saleModeText}</span>
                        </span>
                        {it.countryOfOrigin && (
                          <span className={styles.muted}>• {it.countryOfOrigin}</span>
                        )}
                        {it.pickupLocation && (
                          <span className={`inline-flex items-center gap-0.5 ${styles.muted}`}>
                            <MapPin className="w-3 h-3 text-emerald-600" />
                            <span>{it.pickupLocation}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right / End Price + Quick Add */}
                  <div className="flex flex-wrap sm:flex-nowrap items-center justify-between md:justify-end gap-3 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-current/10">
                    <div className="text-start md:text-end">
                      <div className="flex items-center gap-1.5 md:justify-end">
                        <span className={`text-sm font-black tabular-nums ${styles.priceText}`}>
                          {priceInfo.primary}
                        </span>
                        <span className={`px-1.5 py-0.2 rounded text-[9px] font-mono font-extrabold ${styles.currencyBadge}`}>
                          {priceInfo.currencyCode}
                        </span>
                      </div>
                      <div className={`text-[10px] ${styles.muted}`}>
                        {isAr ? `لكل ${it.displayUnitLabel}` : `per ${it.displayUnitLabel}`}
                      </div>
                      {priceInfo.secondary && (
                        <div className={`text-[10px] font-bold tabular-nums ${styles.secondaryPriceText}`}>
                          {priceInfo.secondary}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        id={`${formUid}-list-qty-${idx}`}
                        name={`list_qty_${idx}`}
                        aria-label={isAr ? "الكمية" : "Quantity"}
                        type="number"
                        step="any"
                        min="0.5"
                        disabled={isOut}
                        value={qtyByItem[it.id] ?? "1"}
                        onChange={(e) =>
                          setQtyByItem((prev) => ({ ...prev, [it.id]: e.target.value }))
                        }
                        className={`w-16 rounded-xl px-2 py-1.5 font-mono font-bold text-center ${styles.input}`}
                      />
                      <button
                        type="button"
                        disabled={isOut}
                        title={
                          it.unitPrice > 0
                            ? `${formatMoney(estTotal, priceInfo.currencyCode, { lang })}`
                            : undefined
                        }
                        data-testid={`portal-catalog-add-${it.id}`}
                        onClick={() => handleSelectAddItem(it, qtyVal)}
                        className={`px-3 py-1.5 rounded-xl inline-flex items-center gap-1 disabled:opacity-40 whitespace-nowrap ${styles.ctaBtn}`}
                      >
                        <ShoppingCart className="w-3.5 h-3.5" />
                        <span>
                          {isOut
                            ? isAr
                              ? "غير متوفر"
                              : "Out"
                            : isAr
                              ? "إضافة"
                              : "Add"}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : viewMode === "small_icons" ? (
          /* ================================================================
             3. SMALL ICONS VIEW: Dense high-velocity grid of small thumbnails
             ================================================================ */
          <div
            className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5"
            data-testid="portal-catalog-grid-small-icons"
          >
            {filteredItems.map((it) => {
              const qtyVal = Math.max(0.5, Number(qtyByItem[it.id] ?? "1") || 1);
              const isOut = it.availabilityStatus === "UNAVAILABLE";
              const priceInfo = formatItemPrice(it);

              return (
                <div
                  key={it.id}
                  data-testid={`portal-catalog-item-${it.id}`}
                  className={`p-2.5 rounded-2xl flex flex-col justify-between gap-2 transition-all ${
                    isOut ? styles.cardOut : styles.card
                  }`}
                >
                  <div className="space-y-2">
                    <div className="relative">
                      <ItemMediaControl
                        variant="tile"
                        sizeClass="w-full h-28 rounded-xl"
                        imageUrl={it.imageUrl}
                        mediaGallery={it.mediaGallery}
                        shortVideoUrl={it.shortVideoUrl}
                        videoPosterUrl={it.videoPosterUrl}
                        videoDurationSec={it.videoDurationSec}
                        publicOnly
                        itemName={getDisplayTitle(it)}
                        sku={it.sku}
                        categoryLabel={it.gradeLabel}
                        unitLabel={getItemPackagingSummary(it)}
                        stockLabel={it.availabilityLabelAr}
                        priceLabel={`${priceInfo.primary} / ${it.displayUnitLabel}`}
                        canUpload={false}
                        lang={lang}
                        onToast={onToast}
                      />
                      <div className="pointer-events-none absolute top-1.5 start-1.5">
                        {renderAvailabilityBadge(it, true)}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className={`font-extrabold text-xs line-clamp-2 leading-snug ${styles.heading}`}>
                        {getDisplayTitle(it)}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {it.sku && (
                          <span className={`px-1.5 py-0.2 rounded text-[9px] font-mono font-bold truncate max-w-full ${styles.skuBadge}`}>
                            <bdi dir="ltr">{it.sku}</bdi>
                          </span>
                        )}
                        <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold ${styles.packagingBadge}`}>
                          {it.displayUnitLabel}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className={`pt-1.5 border-t flex items-center justify-between gap-1 ${styles.divider}`}>
                    <div className="min-w-0">
                      <div className={`text-xs font-black tabular-nums truncate ${styles.priceText}`}>
                        {priceInfo.primary}
                      </div>
                      <div className="flex items-center gap-1 text-[9px]">
                        <span className={`px-1 rounded font-mono font-bold ${styles.currencyBadge}`}>
                          {priceInfo.currencyCode}
                        </span>
                        {it.remainingQty !== null && it.remainingQty !== undefined && (
                          <span className={`font-mono ${styles.muted}`}>
                            (<bdi dir="ltr">{fmtNum(it.remainingQty)}</bdi>)
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isOut}
                      data-testid={`portal-catalog-add-${it.id}`}
                      onClick={() => handleSelectAddItem(it, qtyVal)}
                      aria-label={isAr ? `إضافة ${it.titleAr}` : `Add ${getDisplayTitle(it)}`}
                      className={`p-2 rounded-xl shrink-0 inline-flex items-center justify-center disabled:opacity-40 ${styles.ctaBtn}`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : viewMode === "medium_icons" ? (
          /* ================================================================
             4. MEDIUM ICONS VIEW: Mid-sized visual tiles with hover preview
             ================================================================ */
          <div
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5"
            data-testid="portal-catalog-grid-medium-icons"
          >
            {filteredItems.map((it, idx) => {
              const qtyVal = Math.max(0.5, Number(qtyByItem[it.id] ?? "1") || 1);
              const isOut = it.availabilityStatus === "UNAVAILABLE";
              const priceInfo = formatItemPrice(it);
              const saleModeText = isAr
                ? SALE_MODE_LABELS_AR[it.saleMode || "BOTH"] || SALE_MODE_LABELS_AR.BOTH
                : SALE_MODE_LABELS_EN[it.saleMode || "BOTH"] || SALE_MODE_LABELS_EN.BOTH;

              return (
                <div
                  key={it.id}
                  data-testid={`portal-catalog-item-${it.id}`}
                  className={`p-3 rounded-2xl flex flex-col justify-between gap-2.5 transition-all ${
                    isOut ? styles.cardOut : styles.card
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="relative">
                      <ItemMediaControl
                        variant="tile"
                        sizeClass="w-full h-40 rounded-xl"
                        imageUrl={it.imageUrl}
                        mediaGallery={it.mediaGallery}
                        shortVideoUrl={it.shortVideoUrl}
                        videoPosterUrl={it.videoPosterUrl}
                        videoDurationSec={it.videoDurationSec}
                        publicOnly
                        itemName={getDisplayTitle(it)}
                        sku={it.sku}
                        categoryLabel={it.gradeLabel}
                        unitLabel={getItemPackagingSummary(it)}
                        stockLabel={`${it.availabilityLabelAr}${it.remainingQty !== null && it.remainingQty !== undefined ? ` (${fmtNum(it.remainingQty)})` : ""}`}
                        priceLabel={`${priceInfo.primary} / ${it.displayUnitLabel}`}
                        secondaryPriceLabel={priceInfo.secondary || undefined}
                        canUpload={false}
                        lang={lang}
                        onToast={onToast}
                      />
                      <div className="pointer-events-none absolute top-2 start-2 flex flex-wrap gap-1">
                        {renderAvailabilityBadge(it)}
                      </div>
                      <div className="pointer-events-none absolute top-2 end-2">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-extrabold shadow-xs ${styles.currencyBadge}`}>
                          {priceInfo.currencyCode}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className={`font-black text-sm leading-snug ${styles.heading}`}>
                          {getDisplayTitle(it)}
                        </h3>
                        {it.sku && (
                          <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-bold shrink-0 ${styles.skuBadge}`}>
                            <bdi dir="ltr">{it.sku}</bdi>
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${styles.categoryBadge}`}>
                          {it.gradeLabel}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${styles.packagingBadge}`}>
                          {getItemPackagingSummary(it)} • {saleModeText}
                        </span>
                        {renderStockPill(it)}
                      </div>

                      <div className="flex items-baseline justify-between gap-2 pt-0.5">
                        <div>
                          <span className={`text-base font-black tabular-nums ${styles.priceText}`}>
                            {priceInfo.primary}
                          </span>
                          <span className={`text-[10px] ms-1 ${styles.muted}`}>
                            / {it.displayUnitLabel}
                          </span>
                        </div>
                        {priceInfo.secondary && (
                          <span className={`text-[10px] font-bold tabular-nums ${styles.secondaryPriceText}`}>
                            {priceInfo.secondary}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className={`pt-2 border-t flex items-center justify-between gap-2 ${styles.divider}`}>
                    <input
                      id={`${formUid}-med-qty-${idx}`}
                      name={`med_qty_${idx}`}
                      aria-label={isAr ? "الكمية" : "Quantity"}
                      type="number"
                      step="any"
                      min="0.5"
                      disabled={isOut}
                      value={qtyByItem[it.id] ?? "1"}
                      onChange={(e) =>
                        setQtyByItem((prev) => ({ ...prev, [it.id]: e.target.value }))
                      }
                      className={`w-20 rounded-xl px-2.5 py-1.5 font-mono font-bold text-center ${styles.input}`}
                    />
                    <button
                      type="button"
                      disabled={isOut}
                      data-testid={`portal-catalog-add-${it.id}`}
                      onClick={() => handleSelectAddItem(it, qtyVal)}
                      className={`flex-1 py-1.5 px-3 rounded-xl inline-flex items-center justify-center gap-1.5 disabled:opacity-40 ${styles.ctaBtn}`}
                    >
                      <ShoppingCart className="w-3.5 h-3.5" />
                      <span>
                        {isOut
                          ? isAr
                            ? "غير متوفر"
                            : "Out of Stock"
                          : isAr
                            ? "إضافة إلى الطلب"
                            : "Add to Order"}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : viewMode === "large_icons" ? (
          /* ================================================================
             5. LARGE ICONS VIEW: Large showcase photography tiles
             ================================================================ */
          <div
            className="grid grid-cols-1 md:grid-cols-2 gap-4"
            data-testid="portal-catalog-grid-large-icons"
          >
            {filteredItems.map((it, idx) => {
              const qtyVal = Math.max(0.5, Number(qtyByItem[it.id] ?? "1") || 1);
              const { totalAmount: estTotal } = computeSaleTotals(qtyVal, it.unitPrice, 0);
              const isOut = it.availabilityStatus === "UNAVAILABLE";
              const priceInfo = formatItemPrice(it);
              const saleModeText = isAr
                ? SALE_MODE_LABELS_AR[it.saleMode || "BOTH"] || SALE_MODE_LABELS_AR.BOTH
                : SALE_MODE_LABELS_EN[it.saleMode || "BOTH"] || SALE_MODE_LABELS_EN.BOTH;

              return (
                <div
                  key={it.id}
                  data-testid={`portal-catalog-item-${it.id}`}
                  className={`p-4 rounded-2xl flex flex-col justify-between gap-3.5 transition-all ${
                    isOut ? styles.cardOut : styles.card
                  }`}
                >
                  <div className="space-y-3">
                    <div className="relative">
                      <ItemMediaControl
                        variant="tile"
                        sizeClass="w-full h-60 sm:h-64 rounded-2xl"
                        imageUrl={it.imageUrl}
                        mediaGallery={it.mediaGallery}
                        shortVideoUrl={it.shortVideoUrl}
                        videoPosterUrl={it.videoPosterUrl}
                        videoDurationSec={it.videoDurationSec}
                        publicOnly
                        itemName={getDisplayTitle(it)}
                        sku={it.sku}
                        categoryLabel={it.gradeLabel}
                        unitLabel={getItemPackagingSummary(it)}
                        stockLabel={`${it.availabilityLabelAr}${it.remainingQty !== null && it.remainingQty !== undefined ? ` (${fmtNum(it.remainingQty)})` : ""}`}
                        priceLabel={`${priceInfo.primary} / ${it.displayUnitLabel}`}
                        secondaryPriceLabel={priceInfo.secondary || undefined}
                        canUpload={false}
                        lang={lang}
                        onToast={onToast}
                      />
                      <div className="pointer-events-none absolute top-3 start-3 flex flex-wrap gap-1.5">
                        {renderAvailabilityBadge(it)}
                        <span className="px-2.5 py-0.5 rounded-full bg-slate-950/70 text-white font-bold text-[10px] backdrop-blur-xs">
                          {it.freshnessLabel}
                        </span>
                      </div>
                      <div className="pointer-events-none absolute top-3 end-3 flex items-center gap-1.5">
                        <span className={`px-2.5 py-0.5 rounded-full font-mono text-[10px] font-extrabold shadow-sm ${styles.currencyBadge}`}>
                          {priceInfo.currencyCode}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1.5 min-w-0">
                        <h3 className={`text-base font-black leading-snug ${styles.heading}`}>
                          {getDisplayTitle(it)}
                        </h3>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {it.sku && (
                            <span className={`px-2 py-0.5 rounded-md font-mono text-[10px] font-bold ${styles.skuBadge}`}>
                              SKU: <bdi dir="ltr">{it.sku}</bdi>
                            </span>
                          )}
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold inline-flex items-center gap-1 ${styles.categoryBadge}`}>
                            <Tag className="w-3 h-3" />
                            <span>{it.gradeLabel}</span>
                          </span>
                          {it.categoryLabel && it.categoryLabel !== it.gradeLabel && (
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${styles.skuBadge}`}>
                              {it.categoryLabel}
                            </span>
                          )}
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold inline-flex items-center gap-1 ${styles.packagingBadge}`}>
                            <Boxes className="w-3 h-3" />
                            <span>{getItemPackagingSummary(it)}</span>
                            <span>• {saleModeText}</span>
                          </span>
                          {renderStockPill(it)}
                        </div>
                      </div>

                      <div className="text-end shrink-0">
                        <div className={`text-lg font-black tabular-nums ${styles.priceText}`}>
                          {priceInfo.primary}
                        </div>
                        <div className={`text-[11px] ${styles.muted}`}>
                          {isAr ? `لكل ${it.displayUnitLabel}` : `per ${it.displayUnitLabel}`}
                        </div>
                        {priceInfo.secondary && (
                          <div className={`text-[11px] font-bold mt-0.5 tabular-nums ${styles.secondaryPriceText}`}>
                            {priceInfo.secondary}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Rich Wholesale / Provenance Metadata */}
                    <div className={`flex flex-wrap gap-x-3 gap-y-1 text-[11px] ${styles.muted}`}>
                      {it.producerCompany && (
                        <span>
                          {isAr ? "المنتج:" : "Producer:"}{" "}
                          <strong className={styles.heading}>{it.producerCompany}</strong>
                        </span>
                      )}
                      {it.countryOfOrigin && (
                        <span>
                          {isAr ? "المنشأ:" : "Origin:"}{" "}
                          <strong className={styles.heading}>{it.countryOfOrigin}</strong>
                        </span>
                      )}
                      {it.expiryDate && (
                        <span>
                          {isAr ? "الانتهاء:" : "Exp:"}{" "}
                          <bdi dir="ltr" className="font-mono text-rose-600 dark:text-rose-400 font-bold">
                            {formatDateBadge(it.expiryDate)}
                          </bdi>
                        </span>
                      )}
                      {Number(it.taxRate || 0) > 0 && (
                        <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${styles.skuBadge}`}>
                          {isAr ? `الضريبة: ${it.taxRate}%` : `Tax: ${it.taxRate}%`}
                        </span>
                      )}
                      {it.pickupLocation && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3 h-3 text-emerald-600" />
                          <span>
                            {isAr ? "استلام:" : "Pickup:"}{" "}
                            <strong className={styles.heading}>{it.pickupLocation}</strong>
                          </span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className={`flex flex-wrap items-center justify-between gap-2 pt-3 border-t ${styles.divider}`}>
                    <div className="flex items-center gap-2">
                      <label htmlFor={`${formUid}-lg-qty-${idx}`} className={`text-[11px] font-bold ${styles.muted}`}>
                        {isAr ? "الكمية:" : "Qty:"}
                      </label>
                      <input
                        id={`${formUid}-lg-qty-${idx}`}
                        name={`lg_qty_${idx}`}
                        type="number"
                        step="any"
                        min="0.5"
                        disabled={isOut}
                        value={qtyByItem[it.id] ?? "1"}
                        onChange={(e) =>
                          setQtyByItem((prev) => ({ ...prev, [it.id]: e.target.value }))
                        }
                        className={`w-20 rounded-xl px-2.5 py-1.5 font-mono font-bold text-center ${styles.input}`}
                      />
                      {it.unitPrice > 0 && (
                        <span className={`text-[11px] font-mono font-bold ${styles.priceText}`}>
                          = {formatMoney(estTotal, priceInfo.currencyCode, { lang })}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isOut}
                      data-testid={`portal-catalog-add-${it.id}`}
                      onClick={() => handleSelectAddItem(it, qtyVal)}
                      className={`px-4 py-2 rounded-xl inline-flex items-center gap-1.5 disabled:opacity-40 ${styles.ctaBtn}`}
                    >
                      <ShoppingCart className="w-4 h-4" />
                      <span>
                        {isOut
                          ? isAr
                            ? "غير متوفر"
                            : "Out of Stock"
                          : isAr
                            ? "إضافة إلى الطلب"
                            : "Add to Order"}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* ================================================================
             2. CARD VIEW (Default): Balanced standard wholesale catalog cards
             ================================================================ */
          <div
            className="grid grid-cols-1 md:grid-cols-2 gap-3"
            data-testid="portal-catalog-grid-card"
          >
            {filteredItems.map((it, __idx0) => {
              const qtyVal = Math.max(0.5, Number(qtyByItem[it.id] ?? "1") || 1);
              const { totalAmount: estTotal } = computeSaleTotals(qtyVal, it.unitPrice, 0);
              const isOut = it.availabilityStatus === "UNAVAILABLE";
              const priceInfo = formatItemPrice(it);
              const saleModeText = isAr
                ? SALE_MODE_LABELS_AR[it.saleMode || "BOTH"] || SALE_MODE_LABELS_AR.BOTH
                : SALE_MODE_LABELS_EN[it.saleMode || "BOTH"] || SALE_MODE_LABELS_EN.BOTH;

              return (
                <div
                  key={it.id}
                  data-testid={`portal-catalog-item-${it.id}`}
                  className={`p-4 rounded-2xl space-y-3 transition-all ${
                    isOut ? styles.cardOut : styles.card
                  }`}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-3 min-w-0">
                      <ItemMediaControl
                        size="lg"
                        imageUrl={it.imageUrl}
                        mediaGallery={it.mediaGallery}
                        shortVideoUrl={it.shortVideoUrl}
                        videoPosterUrl={it.videoPosterUrl}
                        videoDurationSec={it.videoDurationSec}
                        publicOnly
                        itemName={getDisplayTitle(it)}
                        sku={it.sku}
                        categoryLabel={it.gradeLabel}
                        unitLabel={getItemPackagingSummary(it)}
                        stockLabel={`${it.availabilityLabelAr}${it.remainingQty !== null && it.remainingQty !== undefined ? ` (${fmtNum(it.remainingQty)})` : ""}`}
                        priceLabel={`${priceInfo.primary} / ${it.displayUnitLabel}`}
                        secondaryPriceLabel={priceInfo.secondary || undefined}
                        canUpload={false}
                        lang={lang}
                        onToast={onToast}
                      />
                      <div className="space-y-1.5 min-w-0">
                        <div className={`font-black text-sm leading-snug ${styles.heading}`}>
                          {getDisplayTitle(it)}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {it.sku && (
                            <span className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] font-bold ${styles.skuBadge}`}>
                              <bdi dir="ltr">{it.sku}</bdi>
                            </span>
                          )}
                          <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${styles.categoryBadge}`}>
                            {it.gradeLabel}
                          </span>
                          {it.categoryLabel && it.categoryLabel !== it.gradeLabel && (
                            <span className={`px-2 py-0.5 rounded-full font-semibold text-[10px] ${styles.skuBadge}`}>
                              {it.categoryLabel}
                            </span>
                          )}
                          {renderAvailabilityBadge(it)}
                          <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] inline-flex items-center gap-1 ${styles.packagingBadge}`}>
                            <Boxes className="w-3 h-3" />
                            <span>{getItemPackagingSummary(it)}</span>
                            <span>• {saleModeText}</span>
                          </span>
                          {renderStockPill(it)}
                        </div>
                      </div>
                    </div>

                    <div className="text-end shrink-0">
                      <div className="flex items-center justify-end gap-1.5">
                        <span className={`text-base font-black tabular-nums ${styles.priceText}`}>
                          {priceInfo.primary}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded font-mono text-[9px] font-extrabold ${styles.currencyBadge}`}>
                          {priceInfo.currencyCode}
                        </span>
                      </div>
                      <div className={`text-[10px] ${styles.muted}`}>
                        {isAr ? `لكل ${it.displayUnitLabel}` : `per ${it.displayUnitLabel}`}
                      </div>
                      {priceInfo.secondary && (
                        <div className={`text-[10px] font-bold mt-0.5 tabular-nums ${styles.secondaryPriceText}`}>
                          {priceInfo.secondary}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className={`flex flex-wrap gap-x-3 gap-y-1 text-[11px] ${styles.muted}`}>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${styles.skuBadge}`}>
                      {it.freshnessLabel}
                    </span>
                    {it.producerCompany && (
                      <span>
                        {isAr ? "المنتج:" : "Producer:"}{" "}
                        <strong className={styles.heading}>{it.producerCompany}</strong>
                      </span>
                    )}
                    {it.countryOfOrigin && (
                      <span>
                        {isAr ? "بلد المنشأ:" : "Origin:"}{" "}
                        <strong className={styles.heading}>{it.countryOfOrigin}</strong>
                      </span>
                    )}
                    {it.productionDate && (
                      <span>
                        {isAr ? "إنتاج:" : "Prod:"}{" "}
                        <bdi dir="ltr" className="font-mono">
                          {formatDateBadge(it.productionDate)}
                        </bdi>
                      </span>
                    )}
                    {it.expiryDate && (
                      <span>
                        {isAr ? "انتهاء:" : "Exp:"}{" "}
                        <bdi dir="ltr" className="font-mono text-rose-600 dark:text-rose-400 font-bold">
                          {formatDateBadge(it.expiryDate)}
                        </bdi>
                      </span>
                    )}
                    {Number(it.taxRate || 0) > 0 && (
                      <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${styles.skuBadge}`}>
                        {isAr ? `الضريبة: ${it.taxRate}%` : `Tax: ${it.taxRate}%`}
                      </span>
                    )}
                    {it.effectiveDateDmy && (
                      <span>
                        {isAr ? "التاريخ:" : "Date:"}{" "}
                        <bdi dir="ltr" className="font-mono">
                          {it.effectiveDateDmy}
                        </bdi>
                      </span>
                    )}
                    {it.pickupLocation && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-emerald-600" />
                        <span>
                          {isAr ? "استلام من:" : "Pickup:"}{" "}
                          <strong className={styles.heading}>{it.pickupLocation}</strong>
                        </span>
                      </span>
                    )}
                    {it.validityNote && <span>• {it.validityNote}</span>}
                  </div>

                  <div className={`flex flex-wrap items-center justify-between gap-2 pt-2 border-t ${styles.divider}`}>
                    <div className="flex items-center gap-2">
                      <label htmlFor={`${formUid}-f1-${__idx0}`} className={`text-[11px] font-bold ${styles.muted}`}>
                        {isAr ? "الكمية:" : "Qty:"}
                      </label>
                      <input
                        id={`${formUid}-f1-${__idx0}`}
                        name={`number_field_1_${__idx0}`}
                        type="number"
                        step="any"
                        min="0.5"
                        disabled={isOut}
                        value={qtyByItem[it.id] ?? "1"}
                        onChange={(e) =>
                          setQtyByItem((prev) => ({ ...prev, [it.id]: e.target.value }))
                        }
                        className={`w-20 rounded-xl px-2.5 py-1.5 font-mono font-bold text-center ${styles.input}`}
                      />
                      <span className={`text-[11px] font-mono font-bold ${styles.priceText}`}>
                        {it.unitPrice > 0
                          ? `= ${formatMoney(estTotal, priceInfo.currencyCode, { lang })}`
                          : ""}
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={isOut}
                      data-testid={`portal-catalog-add-${it.id}`}
                      onClick={() => handleSelectAddItem(it, qtyVal)}
                      className={`px-3.5 py-1.5 rounded-xl inline-flex items-center gap-1 disabled:opacity-40 ${styles.ctaBtn}`}
                    >
                      <ShoppingCart className="w-3.5 h-3.5" />
                      <span>
                        {isOut
                          ? isAr
                            ? "غير متوفر"
                            : "Out of Stock"
                          : isAr
                            ? "إضافة إلى الطلب"
                            : "Add to Order"}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {renderPaginationBar("bottom")}
      </div>
    </div>
  );
}
