"use client";

import { useId, useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  Layers,
  MessageSquare,
  Minus,
  PackagePlus,
  Paperclip,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  ShoppingCart,
  Sparkles,
  Truck,
  X,
} from "lucide-react";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import { ItemThumbnailPreview } from "@/components/client-portal/ItemThumbnailPreview";
import { ItemMediaControl } from "@/components/ItemMediaControl";
import type { ItemMediaEntry } from "@/lib/itemMediaTypes";
import {
  PortalCatalogViewThemeBar,
  usePortalCatalogPreferences,
} from "@/components/client-portal/PortalCatalogViewThemeBar";
import type {
  CatalogCategoryFacet,
  CatalogPaginationMeta,
  CatalogTemplateFacet,
} from "@/lib/clientPortal/catalogFacets";
import type { ThemeName } from "@/types/uas";
import ThreadAttachmentsPanel, {
  MAX_CLIENT_ATTACHMENT_BYTES,
  type PortalAttachmentRef,
  type ThreadAttachmentSummaryItem,
  type ThreadMessageMetaView,
  type ThreadMessageView as SharedThreadMessageView,
  type ThreadOrderContextView,
} from "@/components/client-portal/ThreadAttachmentsPanel";
import { fmtNum } from "@/lib/formulas";
import { formatRefreshTimestamp } from "@/lib/uiFormatters";
import { printUasDocument, type CompanyLetterheadMeta } from "@/lib/print/uasDocumentPrinter";
import { exportOrShareBinaryFile } from "@/lib/nativeBridge";

// ---------------------------------------------------------------------------
// Client-safe view types (mirror /api/portal/* responses — never contain cost/margin fields)
// ---------------------------------------------------------------------------

interface UnitTierView {
  unitCode: string;
  unitName: string;
  multiplierToBase: number;
  allowBulk: boolean;
  allowPartial: boolean;
  bulkUnitPrice: number;
  partialUnitPrice: number;
  minOrderQty: number;
  stepQty: number;
  isBaseUnit: boolean;
}

interface CatalogItemView {
  id: string;
  sku: string;
  nameAr: string;
  brand: string | null;
  categoryName: string | null;
  statusLabelAr: string;
  baseUnit: { code: string; nameAr: string };
  units: UnitTierView[];
  optionGroups: Array<{ id: string; nameAr: string; values: Array<{ id: string; labelAr: string; priceDelta: number }> }>;
  variants: Array<{ id: string; titleAr: string; availabilityLabelAr: string }>;
  offers: Array<{ id: string; badgeLabelAr: string; endsAtDmy: string | null }>;
  hasActiveOffer: boolean;
  availabilityStatus: "AVAILABLE" | "LIMITED" | "UNAVAILABLE";
  availabilityLabelAr: string;
  availableBreakdown: string;
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[];
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
}

interface CartLine {
  key: string;
  item: CatalogItemView;
  variantId: string;
  unitCode: string;
  saleMode: "BULK" | "PARTIAL";
  qty: number;
  optionValueIds: Record<string, string>;
}

interface QuoteLine {
  index: number;
  unitPrice: number;
  lineTotal: number;
  discountTotal: number;
  breakdown: string;
  bonusQty: number;
  appliedBadgeAr: string | null;
  stockWarning: string | null;
}

interface QuoteResult {
  lines: QuoteLine[];
  errors: Array<{ index: number; error: string }>;
  totals: { grossTotal: number; discountTotal: number; netTotal: number; currency: string };
  clientTier?: string;
  creditStatus?: {
    creditLimit: number;
    openReceivable: number;
    overdueBalance: number;
    overdueInvoiceCount: number;
    projectedReceivable: number;
    exceedsCreditLimit: boolean;
    hasOverdueBalance: boolean;
    warnings: string[];
  };
}

interface TimelineStep {
  state: string;
  stageKey?: string;
  labelAr: string;
  labelEn?: string;
  reached: boolean;
  isCurrent: boolean;
  atDisplay: string | null;
}

interface SubmissionLineView {
  id: string;
  itemId?: string | null;
  itemTitle: string;
  requestedQty: number;
  confirmedQty: number | null;
  deliveredQty: number | null;
  displayUnitLabel: string;
  unitPrice: number;
  lineTotal: number;
  saleMode: string;
  baseQty: number;
  multiplierToBase: number;
  discountTotal: number;
  bonusQty: number;
  referenceImageUrl?: string | null;
  optionValues: Record<string, string>;
}

interface SubmissionView {
  id: string;
  requestNumber: string;
  submissionType: string;
  lifecycleStatus: string;
  lifecycleLabelAr: string;
  timeline: TimelineStep[];
  fulfillmentLabelAr: string;
  requestedDeliveryDateDmy: string | null;
  deliveryAddress: string | null;
  pickupLocation: string;
  totalEstimated: number;
  totalConfirmed: number;
  currency: string;
  createdAtDisplay: string;
  canSubmitDraft: boolean;
  canCancel: boolean;
  canConfirmPod: boolean;
  canRequestReturn: boolean;
  unreadMessages: number;
  returnsCount: number;
  podOutcome: string | null;
  lines: SubmissionLineView[];
}

type ThreadMessageView = SharedThreadMessageView;

interface ReturnView {
  id: string;
  returnNumber: string;
  requestId: string;
  requestKindLabelAr: string;
  statusLabelAr: string;
  settlementLabelAr: string;
  reasonLabelAr: string;
  totalRequested: number;
  currency: string;
  createdAtDisplay: string;
  canCancel: boolean;
  attachments?: PortalAttachmentRef[];
  lines: Array<{ itemTitle: string; breakdown: string; amount: number }>;
}

interface RegistrationLine {
  key: string;
  itemTitle: string;
  requestedQty: string;
  unitLabel: string;
  proposedUnitPrice: string;
  referenceImageUrl: string;
  uploadingImage?: boolean;
}

export interface ClientTradeCenterProps {
  resolveHeaders: (extra?: Record<string, string>) => Record<string, string>;
  apiUrl: (path: string) => string;
  onToast: (msg: string) => void;
  letterhead?: CompanyLetterheadMeta;
  clientName?: string;
  initialOrderId?: string | null;
  onConsumedInitialOrderId?: () => void;
  portalTheme?: ThemeName;
  onChangePortalTheme?: (next: ThemeName) => void;
}

type TradeTab = "catalog" | "registration" | "orders" | "threads" | "returns";

const REASONS: Array<{ code: string; labelAr: string }> = [
  { code: "DAMAGED_IN_TRANSIT", labelAr: "تالف أثناء النقل" },
  { code: "NOT_AS_SPECIFIED", labelAr: "مخالف للمواصفات" },
  { code: "NEAR_EXPIRY", labelAr: "انتهاء صلاحية قريب" },
  { code: "EXCESS_QUANTITY", labelAr: "زيادة في الكمية" },
  { code: "COMMERCIAL_AGREEMENT", labelAr: "اتفاق تجاري" },
  { code: "OTHER", labelAr: "أخرى" },
];

const SETTLEMENTS: Array<{ code: string; labelAr: string }> = [
  { code: "billing_deduction", labelAr: "خصم من الفاتورة / الرصيد" },
  { code: "cash_bank_refund", labelAr: "استرداد نقدي / تحويل بنكي" },
  { code: "replacement", labelAr: "استبدال الصنف" },
];

const LIFECYCLE_TONE: Record<string, string> = {
  draft: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  submitted: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300",
  under_review: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  confirmed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
  outbound_picking: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
  dispatched: "bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300",
  delivered: "bg-emerald-200 text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-200",
  partially_delivered: "bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300",
  cancelled: "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300",
};

function newKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function todayYmd(): string {
  return new Date().toISOString().slice(0, 10);
}

export function ClientTradeCenter({
  resolveHeaders,
  apiUrl,
  onToast,
  letterhead,
  clientName,
  initialOrderId,
  onConsumedInitialOrderId,
  portalTheme,
  onChangePortalTheme,
}: ClientTradeCenterProps) {
  const formUid = useId();
  const {
    viewMode: tradeCatalogView,
    setViewMode: setTradeCatalogView,
    catalogTheme: tradeCatalogTheme,
    setCatalogTheme: setTradeCatalogTheme,
    dir: tradeCatalogDir,
    lang: tradeCatalogLang,
    toggleDir: toggleTradeCatalogDir,
    highContrast: tradeHighContrast,
    toggleHighContrast: toggleTradeHighContrast,
    styles: tradeStyles,
  } = usePortalCatalogPreferences({
    externalTheme: portalTheme,
    onExternalThemeChange: onChangePortalTheme,
  });
  const [tab, setTab] = useState<TradeTab>("catalog");
  const [loading, setLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");

  const [catalog, setCatalog] = useState<CatalogItemView[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [categoryFacets, setCategoryFacets] = useState<CatalogCategoryFacet[]>([]);
  const [templateFacets, setTemplateFacets] = useState<CatalogTemplateFacet[]>([]);
  const [catalogTotalCount, setCatalogTotalCount] = useState(0);
  const [catalogPagination, setCatalogPagination] = useState<CatalogPaginationMeta | null>(null);
  const [templateFilter, setTemplateFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogLimit, setCatalogLimit] = useState<number>(() => {
    if (typeof window !== "undefined" && window.innerWidth < 768) return 60;
    return 80;
  });

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setCatalogPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const [cart, setCart] = useState<CartLine[]>([]);
  const [quote, setQuote] = useState<QuoteResult | null>(null);
  const [quoting, setQuoting] = useState(false);

  const [fulfillment, setFulfillment] = useState<"delivery" | "branch_pickup">("branch_pickup");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [pickupLocation, setPickupLocation] = useState("");
  const [requestedDate, setRequestedDate] = useState("");
  const [clientNotes, setClientNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [regLines, setRegLines] = useState<RegistrationLine[]>([
    { key: newKey("reg"), itemTitle: "", requestedQty: "1", unitLabel: "كرتون", proposedUnitPrice: "", referenceImageUrl: "" },
  ]);

  const [submissions, setSubmissions] = useState<SubmissionView[]>([]);
  const [lifecycleFilter, setLifecycleFilter] = useState("");
  const [returns, setReturns] = useState<ReturnView[]>([]);

  const [detail, setDetail] = useState<SubmissionView | null>(null);
  const [messages, setMessages] = useState<ThreadMessageView[]>([]);
  const [attachmentsSummary, setAttachmentsSummary] = useState<ThreadAttachmentSummaryItem[]>([]);
  const [threadContext, setThreadContext] = useState<ThreadOrderContextView | null>(null);
  const [messageDraft, setMessageDraft] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<PortalAttachmentRef[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>("");
  const [hubMessages, setHubMessages] = useState<ThreadMessageView[]>([]);
  const [hubAttachmentsSummary, setHubAttachmentsSummary] = useState<ThreadAttachmentSummaryItem[]>([]);
  const [hubContext, setHubContext] = useState<ThreadOrderContextView | null>(null);
  const [hubLoading, setHubLoading] = useState(false);
  const [podNotes, setPodNotes] = useState("");
  const [returnAttachments, setReturnAttachments] = useState<PortalAttachmentRef[]>([]);
  const [uploadingReturnAttachment, setUploadingReturnAttachment] = useState(false);
  const [returnForm, setReturnForm] = useState<{
    open: boolean;
    kind: "RETURN" | "BILLING_DEDUCTION";
    reasonCode: string;
    reasonNote: string;
    settlement: string;
    amount: string;
    qtyByLine: Record<string, string>;
  }>({ open: false, kind: "RETURN", reasonCode: "DAMAGED_IN_TRANSIT", reasonNote: "", settlement: "billing_deduction", amount: "", qtyByLine: {} });

  const fetchJson = useCallback(
    async <T,>(path: string, init?: { method?: string; body?: unknown; idempotent?: boolean }): Promise<{ ok: boolean; status: number; data: T & { error?: string } }> => {
      const headers = resolveHeaders({
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(init?.idempotent ? { "X-Idempotency-Key": newKey("portal") } : {}),
      });
      const res = await fetch(apiUrl(path), {
        method: init?.method || "GET",
        headers,
        cache: "no-store",
        ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      return { ok: res.ok, status: res.status, data };
    },
    [apiUrl, resolveHeaders]
  );

  const loadAll = useCallback(
    async (manual = false) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({
          page: String(catalogPage),
          limit: String(catalogLimit),
        });
        if (debouncedSearch) qs.set("search", debouncedSearch);
        if (categoryFilter) qs.set("category", categoryFilter);
        if (templateFilter && templateFilter !== "ALL") qs.set("templateKey", templateFilter);
        const [cat, subs, rets] = await Promise.all([
          fetchJson<{
            items: CatalogItemView[];
            categories: string[];
            categoryFacets?: CatalogCategoryFacet[];
            templateFacets?: CatalogTemplateFacet[];
            totalCount?: number;
            pagination?: CatalogPaginationMeta;
          }>(`/api/portal/catalog?${qs.toString()}`),
          fetchJson<{ submissions: SubmissionView[] }>(
            `/api/portal/submissions?pageSize=200${lifecycleFilter ? `&lifecycle=${lifecycleFilter}` : ""}`
          ),
          fetchJson<{ returns: ReturnView[] }>("/api/portal/returns"),
        ]);
        if (cat.ok) {
          setCatalog(cat.data.items || []);
          setCategories(cat.data.categories || []);
          if (Array.isArray(cat.data.categoryFacets)) setCategoryFacets(cat.data.categoryFacets);
          if (Array.isArray(cat.data.templateFacets)) setTemplateFacets(cat.data.templateFacets);
          if (typeof cat.data.totalCount === "number") setCatalogTotalCount(cat.data.totalCount);
          if (cat.data.pagination) setCatalogPagination(cat.data.pagination);
        } else if (manual) {
          onToast(cat.data.error || "تعذر تحميل الكتالوج");
        }
        if (subs.ok) setSubmissions(subs.data.submissions || []);
        if (rets.ok) setReturns(rets.data.returns || []);
        setLastRefreshedAt(new Date().toISOString());
        if (manual) onToast("✅ تم تحديث مركز الطلبات والتواصل");
      } catch {
        if (manual) onToast("تعذر الاتصال بالخادم");
      } finally {
        setLoading(false);
      }
    },
    [
      fetchJson,
      debouncedSearch,
      categoryFilter,
      templateFilter,
      catalogPage,
      catalogLimit,
      lifecycleFilter,
      onToast,
    ]
  );

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadAll(false);
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  // Live server-side quote (debounced) whenever the cart changes
  useEffect(() => {
    if (cart.length === 0) {
      const t = setTimeout(() => setQuote(null), 0);
      return () => clearTimeout(t);
    }
    const t = setTimeout(async () => {
      setQuoting(true);
      try {
        const res = await fetchJson<QuoteResult>("/api/portal/catalog", {
          method: "POST",
          body: {
            action: "QUOTE",
            lines: cart.map((c) => ({
              inventoryItemId: c.item.id,
              variantId: c.variantId || null,
              unitCode: c.unitCode,
              saleMode: c.saleMode,
              qty: c.qty,
              optionValueIds: Object.values(c.optionValueIds).filter(Boolean),
            })),
          },
        });
        if (res.ok) setQuote(res.data);
      } finally {
        setQuoting(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [cart, fetchJson]);

  const quoteByIndex = useMemo(() => {
    const map = new Map<number, QuoteLine>();
    for (const l of quote?.lines || []) map.set(l.index, l);
    return map;
  }, [quote]);
  const errorByIndex = useMemo(() => {
    const map = new Map<number, string>();
    for (const e of quote?.errors || []) map.set(e.index, e.error);
    return map;
  }, [quote]);

  const addToCart = (item: CatalogItemView) => {
    const preferred = item.units.find((u) => !u.isBaseUnit && u.allowBulk) || item.units[0];
    setCart((prev) => [
      ...prev,
      {
        key: newKey("cart"),
        item,
        variantId: "",
        unitCode: preferred.unitCode,
        saleMode: preferred.allowBulk ? "BULK" : "PARTIAL",
        qty: Math.max(1, preferred.minOrderQty),
        optionValueIds: {},
      },
    ]);
    onToast(`🛒 أضيف (${item.nameAr}) إلى السلة`);
  };

  const updateCart = (key: string, patch: Partial<CartLine>) => {
    setCart((prev) => prev.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  };

  const buildFulfillmentPayload = () => ({
    fulfillmentPreference: fulfillment,
    deliveryAddress: fulfillment === "delivery" ? deliveryAddress : null,
    pickupLocation: fulfillment === "branch_pickup" ? pickupLocation || null : null,
    requestedDeliveryDate: requestedDate || null,
    clientNotes: clientNotes || null,
  });

  const submitCatalogOrder = async (mode: "DRAFT" | "SUBMIT") => {
    if (cart.length === 0) {
      onToast("السلة فارغة");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetchJson<{ message?: string; warnings?: string[] }>("/api/portal/submissions", {
        method: "POST",
        idempotent: true,
        body: {
          submissionType: "catalog_order",
          mode,
          sectorType: "COMMERCIAL",
          ...buildFulfillmentPayload(),
          lines: cart.map((c) => ({
            inventoryItemId: c.item.id,
            variantId: c.variantId || null,
            unitCode: c.unitCode,
            saleMode: c.saleMode,
            qty: c.qty,
            optionValueIds: Object.values(c.optionValueIds).filter(Boolean),
          })),
        },
      });
      if (!res.ok) {
        onToast(res.data.error || "تعذر إرسال الطلب");
        return;
      }
      onToast(res.data.message || "✅ تم حفظ الطلب");
      (res.data.warnings || []).slice(0, 2).forEach((w) => onToast(`⚠️ ${w}`));
      setCart([]);
      setTab("orders");
      await loadAll(false);
    } finally {
      setSubmitting(false);
    }
  };

  const uploadRegistrationPhoto = async (lineKey: string, file: File) => {
    setRegLines((p) => p.map((x) => (x.key === lineKey ? { ...x, uploadingImage: true } : x)));
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(apiUrl("/api/portal/item-image"), {
        method: "POST",
        headers: resolveHeaders(),
        body: fd,
      });
      const data = (await res.json()) as { success?: boolean; imageUrl?: string; error?: string };
      if (!res.ok || !data.success || !data.imageUrl) {
        onToast(data.error || "تعذر رفع الصورة المرجعية (PNG/JPG/WEBP <= 2MB)");
        return;
      }
      setRegLines((p) => p.map((x) => (x.key === lineKey ? { ...x, referenceImageUrl: data.imageUrl! } : x)));
      onToast("✅ تم إرفاق الصورة المرجعية بنجاح");
    } catch {
      onToast("خطأ أثناء رفع الصورة المرجعية");
    } finally {
      setRegLines((p) => p.map((x) => (x.key === lineKey ? { ...x, uploadingImage: false } : x)));
    }
  };

  const submitRegistration = async (mode: "DRAFT" | "SUBMIT") => {
    const lines = regLines
      .filter((l) => l.itemTitle.trim())
      .map((l) => ({
        itemTitle: l.itemTitle.trim(),
        requestedQty: Number(l.requestedQty || 0),
        unitLabel: l.unitLabel.trim(),
        proposedUnitPrice: l.proposedUnitPrice ? Number(l.proposedUnitPrice) : undefined,
        referenceImageUrl: l.referenceImageUrl.trim() || undefined,
      }));
    if (lines.length === 0) {
      onToast("يرجى إضافة صنف واحد على الأقل");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetchJson<{ message?: string }>("/api/portal/submissions", {
        method: "POST",
        idempotent: true,
        body: { submissionType: "client_goods_registration", mode, sectorType: "COMMERCIAL", ...buildFulfillmentPayload(), lines },
      });
      if (!res.ok) {
        onToast(res.data.error || "تعذر إرسال طلب التسجيل");
        return;
      }
      onToast(res.data.message || "✅ تم إرسال طلب تسجيل البضائع");
      setRegLines([{ key: newKey("reg"), itemTitle: "", requestedQty: "1", unitLabel: "كرتون", proposedUnitPrice: "", referenceImageUrl: "" }]);
      setTab("orders");
      await loadAll(false);
    } finally {
      setSubmitting(false);
    }
  };

  const openDetail = useCallback(
    async (id: string) => {
      const res = await fetchJson<{
        submission: SubmissionView;
        messages: ThreadMessageView[];
        attachmentsSummary?: ThreadAttachmentSummaryItem[];
        threadContext?: ThreadOrderContextView | null;
      }>(`/api/portal/orders/${encodeURIComponent(id)}`);
      if (!res.ok) {
        onToast(res.data.error || "تعذر فتح الطلب");
        return;
      }
      setDetail(res.data.submission);
      setMessages(res.data.messages || []);
      setAttachmentsSummary(res.data.attachmentsSummary || []);
      setThreadContext(res.data.threadContext ?? null);
      setPendingAttachments([]);
      setReturnForm((f) => ({ ...f, open: false, qtyByLine: {} }));
      setPodNotes("");
    },
    [fetchJson, onToast]
  );

  const loadHubThread = useCallback(
    async (threadKey: string) => {
      setHubLoading(true);
      try {
        const qs = new URLSearchParams();
        if (threadKey.startsWith("order:")) {
          qs.set("requestId", threadKey.slice("order:".length));
        } else if (threadKey.startsWith("return:")) {
          qs.set("returnId", threadKey.slice("return:".length));
        }
        const query = qs.toString();
        const res = await fetchJson<{
          messages: ThreadMessageView[];
          attachmentsSummary?: ThreadAttachmentSummaryItem[];
          threadContext?: ThreadOrderContextView | null;
        }>(`/api/portal/threads${query ? `?${query}` : ""}`);
        if (res.ok) {
          setHubMessages(res.data.messages || []);
          setHubAttachmentsSummary(res.data.attachmentsSummary || []);
          setHubContext(res.data.threadContext ?? null);
        }
      } finally {
        setHubLoading(false);
      }
    },
    [fetchJson]
  );

  useEffect(() => {
    if (!initialOrderId) return;
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      setTab("threads");
      setSelectedThreadKey(`order:${initialOrderId}`);
      void loadHubThread(`order:${initialOrderId}`);
      void openDetail(initialOrderId);
      onConsumedInitialOrderId?.();
    });
    return () => {
      active = false;
    };
  }, [initialOrderId, loadHubThread, onConsumedInitialOrderId, openDetail]);

  useEffect(() => {
    if (tab !== "threads") return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadHubThread(selectedThreadKey);
    });
    return () => {
      active = false;
    };
  }, [tab, selectedThreadKey, loadHubThread]);

  const orderAction = async (id: string, body: Record<string, unknown>) => {
    const res = await fetchJson<{ message?: string; submission?: SubmissionView }>(`/api/portal/orders/${encodeURIComponent(id)}`, {
      method: "PATCH",
      idempotent: true,
      body,
    });
    onToast(res.ok ? res.data.message || "✅ تم" : res.data.error || "تعذر تنفيذ الإجراء");
    if (res.ok) {
      await loadAll(false);
      if (detail?.id === id) await openDetail(id);
    }
  };

  const deleteDraft = async (id: string) => {
    const res = await fetchJson<{ message?: string }>(`/api/portal/orders/${encodeURIComponent(id)}`, { method: "DELETE" });
    onToast(res.ok ? res.data.message || "تم حذف المسودة" : res.data.error || "تعذر الحذف");
    if (res.ok) {
      setDetail(null);
      await loadAll(false);
    }
  };

  const uploadThreadFiles = async (files: FileList | File[], targetKey?: string) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    setUploadingAttachment(true);
    try {
      const uploaded: PortalAttachmentRef[] = [];
      for (const file of arr) {
        if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
          onToast(`الملف "${file.name}" يتجاوز الحد الأقصى المسموح به (10 MB).`);
          continue;
        }
        const formData = new FormData();
        formData.set("action", "UPLOAD");
        if (targetKey?.startsWith("order:")) {
          formData.set("requestId", targetKey.slice("order:".length));
        } else if (targetKey?.startsWith("return:")) {
          formData.set("returnId", targetKey.slice("return:".length));
        } else if (detail?.id) {
          formData.set("requestId", detail.id);
        }
        formData.set("file", file);

        const headers = resolveHeaders();
        const res = await fetch(apiUrl("/api/portal/threads"), {
          method: "POST",
          headers,
          body: formData,
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          attachment?: PortalAttachmentRef;
          attachments?: PortalAttachmentRef[];
        };
        const items = Array.isArray(data.attachments)
          ? data.attachments
          : data.attachment
            ? [data.attachment]
            : [];
        if (!res.ok || items.length === 0) {
          onToast(data.error || `تعذر رفع الملف ${file.name}`);
          continue;
        }
        uploaded.push(...items);
      }
      if (uploaded.length > 0) {
        setPendingAttachments((prev) => [...prev, ...uploaded]);
        onToast(`تم تجهيز ${uploaded.length} مرفق للإرسال`);
      }
    } finally {
      setUploadingAttachment(false);
    }
  };

  const sendMessage = async (meta?: ThreadMessageMetaView | null, targetKey?: string) => {
    const bodyText = messageDraft.trim();
    if (!bodyText && pendingAttachments.length === 0) return;
    const effectiveOrderId =
      targetKey?.startsWith("order:")
        ? targetKey.slice("order:".length)
        : !targetKey
          ? detail?.id
          : undefined;
    const effectiveReturnId = targetKey?.startsWith("return:") ? targetKey.slice("return:".length) : undefined;

    setSendingMessage(true);
    try {
      const res = await fetchJson<{ message: ThreadMessageView }>("/api/portal/threads", {
        method: "POST",
        body: {
          ...(effectiveOrderId ? { requestId: effectiveOrderId } : {}),
          ...(effectiveReturnId ? { returnRequestId: effectiveReturnId } : {}),
          body: bodyText,
          attachments: pendingAttachments,
          meta: meta || undefined,
        },
      });
      if (!res.ok) {
        onToast(res.data.error || "تعذر إرسال الرسالة");
        return;
      }
      setMessageDraft("");
      setPendingAttachments([]);
      if (effectiveOrderId && detail?.id === effectiveOrderId) {
        await openDetail(effectiveOrderId);
      }
      if (tab === "threads" || targetKey !== undefined) {
        await loadHubThread(targetKey ?? selectedThreadKey);
      }
    } finally {
      setSendingMessage(false);
    }
  };

  const respondOffer = async (messageId: string, decision: "ACCEPT" | "REJECT") => {
    const res = await fetchJson<{ submission?: SubmissionView }>("/api/portal/threads", {
      method: "POST",
      body: { action: "RESPOND_OFFER", messageId, decision },
    });
    onToast(res.ok ? (decision === "ACCEPT" ? "✅ تم قبول العرض وتحديث الطلب" : "تم رفض العرض") : res.data.error || "تعذر الرد على العرض");
    if (res.ok && detail) await openDetail(detail.id);
    if (res.ok && tab === "threads") await loadHubThread(selectedThreadKey);
  };

  const uploadReturnEvidenceFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !detail) return;
    setUploadingReturnAttachment(true);
    try {
      const uploaded: PortalAttachmentRef[] = [];
      for (const file of Array.from(files)) {
        if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
          onToast(`الملف "${file.name}" يتجاوز الحد الأقصى المسموح به (10 MB).`);
          continue;
        }
        const fd = new FormData();
        fd.set("action", "UPLOAD");
        fd.set("requestId", detail.id);
        fd.set("file", file);
        const res = await fetch(apiUrl("/api/portal/threads"), {
          method: "POST",
          headers: resolveHeaders(),
          body: fd,
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          attachment?: PortalAttachmentRef;
          attachments?: PortalAttachmentRef[];
        };
        const items = Array.isArray(data.attachments)
          ? data.attachments
          : data.attachment
            ? [data.attachment]
            : [];
        if (!res.ok || items.length === 0) {
          onToast(data.error || `تعذر رفع الملف ${file.name}`);
          continue;
        }
        uploaded.push(...items);
      }
      if (uploaded.length > 0) {
        setReturnAttachments((prev) => [...prev, ...uploaded]);
        onToast(`تم إرفاق ${uploaded.length} مستند/صورة لإثبات المرتجع`);
      }
    } finally {
      setUploadingReturnAttachment(false);
    }
  };

  const submitReturn = async () => {
    if (!detail) return;
    const lines = Object.entries(returnForm.qtyByLine)
      .filter(([, q]) => Number(q) > 0)
      .map(([lineId, q]) => ({ lineId, qty: Number(q) }));
    const res = await fetchJson<{ message?: string }>("/api/portal/returns", {
      method: "POST",
      idempotent: true,
      body: {
        requestId: detail.id,
        requestKind: returnForm.kind,
        reasonCode: returnForm.reasonCode,
        reasonNote: returnForm.reasonNote,
        settlementPreference: returnForm.settlement,
        requestedAmount: returnForm.kind === "BILLING_DEDUCTION" ? Number(returnForm.amount || 0) : undefined,
        lines: returnForm.kind === "RETURN" ? lines : [],
        attachments: returnAttachments,
      },
    });
    onToast(res.ok ? res.data.message || "✅ تم إرسال الطلب" : res.data.error || "تعذر إرسال طلب الإرجاع");
    if (res.ok) {
      setReturnAttachments([]);
      await loadAll(false);
      await openDetail(detail.id);
    }
  };

  const cancelReturn = async (returnId: string) => {
    const res = await fetchJson<{ message?: string }>("/api/portal/returns", { method: "PATCH", body: { action: "CANCEL", returnId } });
    onToast(res.ok ? res.data.message || "تم الإلغاء" : res.data.error || "تعذر الإلغاء");
    if (res.ok) await loadAll(false);
  };

  const exportOrdersExcel = async () => {
    const rows = submissions.map((s) => ({
      "رقم الطلب": s.requestNumber,
      "النوع": s.submissionType === "client_goods_registration" ? "تسجيل بضائع" : "طلب كتالوج",
      "الحالة": s.lifecycleLabelAr,
      "طريقة الاستلام": s.fulfillmentLabelAr,
      "تاريخ التسليم المطلوب": s.requestedDeliveryDateDmy || "",
      "الإجمالي التقديري": s.totalEstimated,
      "العملة": s.currency,
      "تاريخ الإنشاء": s.createdAtDisplay,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws["!views"] = [{ RTL: true }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, "الطلبات");
    const data = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    await exportOrShareBinaryFile({
      filename: `client-orders-${todayYmd()}.xlsx`,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      data,
      title: "سجل الطلبات",
    });
  };

  const printOrders = () => {
    void printUasDocument({
      titleAr: "سجل طلبات العميل ومتابعة الحالة",
      titleEn: "Client Orders & Lifecycle",
      documentNumber: `CLI-ORD-${todayYmd()}`,
      currency: "YER",
      status: "POSTED",
      format: "A4_LANDSCAPE",
      letterhead,
      printedBy: clientName || "بوابة العملاء",
      tables: [
        {
          headingAr: "الطلبات",
          columns: [
            { key: "num", labelAr: "رقم الطلب" },
            { key: "status", labelAr: "الحالة" },
            { key: "ful", labelAr: "الاستلام" },
            { key: "date", labelAr: "التسليم المطلوب" },
            { key: "total", labelAr: "الإجمالي", numeric: true },
            { key: "created", labelAr: "تاريخ الإنشاء" },
          ],
          rows: submissions.map((s) => ({
            num: s.requestNumber,
            status: s.lifecycleLabelAr,
            ful: s.fulfillmentLabelAr,
            date: s.requestedDeliveryDateDmy || "—",
            total: fmtNum(s.totalEstimated),
            created: s.createdAtDisplay,
          })),
        },
      ],
    });
  };

  const printOrder = (s: SubmissionView) => {
    void printUasDocument({
      titleAr: s.submissionType === "client_goods_registration" ? "طلب تسجيل بضائع" : "طلب شراء من الكتالوج",
      titleEn: "Client Order",
      documentNumber: s.requestNumber,
      currency: s.currency,
      status: s.lifecycleStatus === "draft" ? "DRAFT" : s.lifecycleStatus === "cancelled" ? "VOID" : "PENDING_APPROVAL",
      format: "A4_PORTRAIT",
      letterhead,
      printedBy: clientName || "بوابة العملاء",
      metadata: [
        { labelAr: "الحالة", value: s.lifecycleLabelAr },
        { labelAr: "الاستلام", value: s.fulfillmentLabelAr },
        { labelAr: "التسليم المطلوب", value: s.requestedDeliveryDateDmy || "—" },
        { labelAr: "تاريخ الإنشاء", value: s.createdAtDisplay },
      ],
      tables: [
        {
          headingAr: "الأصناف",
          columns: [
            { key: "item", labelAr: "الصنف" },
            { key: "qty", labelAr: "الكمية", numeric: true },
            { key: "unit", labelAr: "الوحدة" },
            { key: "base", labelAr: "بالوحدة الأساسية", numeric: true },
            { key: "price", labelAr: "سعر الوحدة", numeric: true },
            { key: "total", labelAr: "الإجمالي", numeric: true },
          ],
          rows: s.lines.map((l) => ({
            item: l.itemTitle,
            qty: fmtNum(l.requestedQty),
            unit: l.displayUnitLabel,
            base: fmtNum(l.baseQty),
            price: fmtNum(l.unitPrice),
            total: fmtNum(l.lineTotal),
          })),
          totalsRow: { item: "الإجمالي", total: fmtNum(s.totalEstimated) },
        },
      ],
    });
  };

  const tabs: Array<{ id: TradeTab; label: string; Icon: typeof ShoppingCart; badge?: number }> = [
    { id: "catalog", label: "الكتالوج والسلة", Icon: ShoppingCart, badge: cart.length },
    { id: "registration", label: "تسجيل بضائع مخصصة", Icon: PackagePlus },
    { id: "orders", label: "طلبات الشراء ومتابعتها", Icon: ClipboardList },
    { id: "threads", label: "المحادثات والمرفقات", Icon: MessageSquare, badge: submissions.reduce((s, x) => s + x.unreadMessages, 0) },
    { id: "returns", label: "الإرجاع والخصومات", Icon: RotateCcw, badge: returns.filter((r) => r.canCancel).length },
  ];

  const fulfillmentFields = (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
      <div className="flex gap-2">
        {(["branch_pickup", "delivery"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFulfillment(f)}
            className={`flex-1 px-3 py-2 rounded-xl font-bold border ${fulfillment === f ? "accent-bg border-transparent" : "border-slate-300 dark:border-slate-700"}`}
          >
            {f === "delivery" ? "🚚 توصيل" : "🏬 استلام من الفرع"}
          </button>
        ))}
      </div>
      {fulfillment === "delivery" ? (
        <input id={`${formUid}-f1`} name="input_field_1" aria-label="عنوان التوصيل بالتفصيل *"
          value={deliveryAddress}
          onChange={(e) => setDeliveryAddress(e.target.value)}
          placeholder="عنوان التوصيل بالتفصيل *"
          className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
        />
      ) : (
        <input id={`${formUid}-f2`} name="input_field_2" aria-label="الفرع المفضل للاستلام (اختياري)"
          value={pickupLocation}
          onChange={(e) => setPickupLocation(e.target.value)}
          placeholder="الفرع المفضل للاستلام (اختياري)"
          className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
        />
      )}
      <label className="flex items-center gap-2">
        <span className="font-bold whitespace-nowrap">تاريخ التسليم المطلوب</span>
        <input id={`${formUid}-f3`} name="date_field_3"
          type="date"
          min={todayYmd()}
          value={requestedDate}
          onChange={(e) => setRequestedDate(e.target.value)}
          className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
        />
      </label>
      <input id={`${formUid}-f4`} name="input_field_4" aria-label="ملاحظات للمنشأة (اختياري)"
        value={clientNotes}
        onChange={(e) => setClientNotes(e.target.value)}
        placeholder="ملاحظات للمنشأة (اختياري)"
        className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
      />
    </div>
  );

  return (
    <section dir="rtl" className="space-y-4 pb-24" data-testid="client-trade-center">
      <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-black flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-600" />
            <span>مركز الطلبات والتواصل المباشر (جملة وتجزئة)</span>
          </h3>
          <p className="text-[11px] text-slate-500">اطلب من الكتالوج بالوحدات والخيارات والعروض، تابع طلبك لحظياً، راسل المنشأة، وأكد الاستلام أو اطلب الإرجاع.</p>
        </div>
        <div className="flex items-center gap-2">
          {lastRefreshedAt && <span className="text-[10px] font-mono text-slate-400">آخر تحديث: {formatRefreshTimestamp(lastRefreshedAt)}</span>}
          <button
            type="button"
            onClick={() => void loadAll(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{loading ? "جاري التحديث..." : "تحديث"}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        {tabs.map(({ id, label, Icon, badge }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3.5 py-2 rounded-xl font-extrabold inline-flex items-center gap-1.5 ${tab === id ? "accent-bg shadow-sm" : "border border-slate-200 dark:border-slate-700"}`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
            {badge ? <span className="px-1.5 rounded-full bg-rose-600 text-white text-[10px]">{badge}</span> : null}
          </button>
        ))}
      </div>

      {tab === "catalog" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div
            dir={tradeCatalogDir}
            className={`lg:col-span-2 rounded-2xl p-3.5 space-y-3 transition-colors ${tradeStyles.boardShell}`}
          >
            <PortalCatalogViewThemeBar
              viewMode={tradeCatalogView}
              onChangeViewMode={setTradeCatalogView}
              catalogTheme={tradeCatalogTheme}
              onChangeCatalogTheme={setTradeCatalogTheme}
              dir={tradeCatalogDir}
              onToggleDir={toggleTradeCatalogDir}
              highContrast={tradeHighContrast}
              onToggleHighContrast={toggleTradeHighContrast}
              toolbarSurfaceClass={tradeStyles.toolbarSurface}
            />

            <div className="space-y-2">
              {templateFacets.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-extrabold">
                    <span className="inline-flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-emerald-600" />
                      <span>
                        {tradeCatalogLang === "ar"
                          ? `تصفح الكتالوج بالتصنيفات (${fmtNum(catalogTotalCount || catalog.length)} صنف مقسم)`
                          : `Browse by Category (${fmtNum(catalogTotalCount || catalog.length)} paged)`}
                      </span>
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setTemplateFilter("ALL");
                        setCategoryFilter("");
                        setCatalogPage(1);
                      }}
                      className={`px-2 py-1.5 rounded-xl border text-[11px] font-extrabold flex items-center justify-between gap-1 ${
                        templateFilter === "ALL" && !categoryFilter
                          ? "accent-bg border-transparent"
                          : tradeStyles.input
                      }`}
                    >
                      <span className="truncate">
                        {tradeCatalogLang === "ar" ? "الكل (مقسم)" : "All (Paged)"}
                      </span>
                      <span className="font-mono text-[10px]">
                        {fmtNum(catalogTotalCount || catalog.length)}
                      </span>
                    </button>
                    {templateFacets.map((tpl) => (
                      <button
                        key={tpl.templateKey}
                        type="button"
                        onClick={() => {
                          setTemplateFilter(tpl.templateKey);
                          setCategoryFilter("");
                          setCatalogPage(1);
                        }}
                        className={`px-2 py-1.5 rounded-xl border text-[11px] font-extrabold flex items-center justify-between gap-1 ${
                          templateFilter === tpl.templateKey
                            ? "accent-bg border-transparent"
                            : tpl.count === 0
                              ? `${tradeStyles.input} opacity-55`
                              : tradeStyles.input
                        }`}
                      >
                        <span className="truncate">
                          {tradeCatalogLang === "ar" ? tpl.shortAr : tpl.nameEn}
                        </span>
                        <span className="font-mono text-[10px]">{fmtNum(tpl.count)}</span>
                      </button>
                    ))}
                  </div>
                  {categoryFacets.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {(templateFilter === "ALL"
                        ? categoryFacets
                        : categoryFacets.filter((c) => c.templateKey === templateFilter)
                      ).map((cf) => (
                        <button
                          key={cf.category}
                          type="button"
                          onClick={() => {
                            setCategoryFilter((prev) => (prev === cf.category ? "" : cf.category));
                            setCatalogPage(1);
                          }}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            categoryFilter === cf.category
                              ? "accent-bg border-transparent"
                              : tradeStyles.input
                          }`}
                        >
                          {cf.category} ({fmtNum(cf.count)})
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-2 text-xs">
                <input
                  id={`${formUid}-f5`}
                  name="input_field_5"
                  aria-label="ابحث بالاسم أو الباركود أو العلامة التجارية"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    tradeCatalogLang === "ar"
                      ? "ابحث بالاسم أو الباركود أو العلامة التجارية..."
                      : "Search item, SKU, barcode, or brand..."
                  }
                  className={`flex-1 min-w-[180px] rounded-xl px-3 py-2 ${tradeStyles.input}`}
                />
                <select
                  id={`${formUid}-f6`}
                  name="select_field_6"
                  aria-label="اختيار قيمة"
                  value={categoryFilter}
                  onChange={(e) => {
                    setCategoryFilter(e.target.value);
                    setCatalogPage(1);
                  }}
                  className={`rounded-xl px-2 py-2 font-bold ${tradeStyles.input}`}
                >
                  <option value="">
                    {tradeCatalogLang === "ar" ? "كل التصنيفات" : "All Categories"}
                  </option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              {catalogPagination && catalogPagination.filteredTotalCount > 0 && (
                <div className={`flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-[11px] font-bold ${tradeStyles.toolbarSurface}`}>
                  <span>
                    {tradeCatalogLang === "ar"
                      ? `صفحة ${catalogPagination.page} من ${catalogPagination.totalPages} (${fmtNum(catalogPagination.filteredTotalCount)} صنف)`
                      : `Page ${catalogPagination.page} of ${catalogPagination.totalPages} (${fmtNum(catalogPagination.filteredTotalCount)} items)`}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select id="fld-clienttradecenter-1" name="fld_clienttradecenter_2"
                      aria-label="حجم الصفحة"
                      value={String(catalogLimit)}
                      onChange={(e) => {
                        setCatalogLimit(Number(e.target.value) || 60);
                        setCatalogPage(1);
                      }}
                      className={`rounded-lg px-2 py-1 text-[11px] font-bold ${tradeStyles.input}`}
                    >
                      <option value="40">40 / صفحة</option>
                      <option value="60">60 / صفحة</option>
                      <option value="100">100 / صفحة</option>
                    </select>
                    <button
                      type="button"
                      disabled={loading || catalogPage <= 1}
                      onClick={() => setCatalogPage((p) => Math.max(1, p - 1))}
                      className={`px-2 py-1 rounded-lg font-bold inline-flex items-center gap-0.5 disabled:opacity-40 ${tradeStyles.input}`}
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                      <span>السابق</span>
                    </button>
                    <button
                      type="button"
                      disabled={loading || catalogPage >= catalogPagination.totalPages}
                      onClick={() =>
                        setCatalogPage((p) => Math.min(catalogPagination.totalPages, p + 1))
                      }
                      className={`px-2 py-1 rounded-lg font-bold inline-flex items-center gap-0.5 disabled:opacity-40 ${tradeStyles.input}`}
                    >
                      <span>التالي</span>
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div
              className={
                tradeCatalogView === "list"
                  ? "space-y-2"
                  : tradeCatalogView === "small_icons"
                    ? "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5"
                    : tradeCatalogView === "medium_icons"
                      ? "grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3"
                      : tradeCatalogView === "large_icons"
                        ? "grid grid-cols-1 gap-4"
                        : "grid grid-cols-1 sm:grid-cols-2 gap-3"
              }
            >
              {catalog.map((item) => {
                const primaryUnit = item.units[0];
                const primaryPriceSummary = primaryUnit
                  ? primaryUnit.allowBulk
                    ? `جملة: ${fmtNum(primaryUnit.bulkUnitPrice)}`
                    : `تجزئة: ${fmtNum(primaryUnit.partialUnitPrice)}`
                  : "";
                const isTileMode =
                  tradeCatalogView === "small_icons" ||
                  tradeCatalogView === "medium_icons" ||
                  tradeCatalogView === "large_icons";
                const tileHeight =
                  tradeCatalogView === "small_icons"
                    ? "w-full h-24 rounded-xl"
                    : tradeCatalogView === "medium_icons"
                      ? "w-full h-36 rounded-xl"
                      : "w-full h-56 rounded-2xl";

                return (
                  <div
                    key={item.id}
                    className={`rounded-2xl p-3 text-xs transition-all ${
                      item.availabilityStatus === "UNAVAILABLE"
                        ? tradeStyles.cardOut
                        : tradeStyles.card
                    } ${
                      tradeCatalogView === "list"
                        ? "flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        : "space-y-2.5 flex flex-col justify-between"
                    }`}
                  >
                    <div
                      className={
                        tradeCatalogView === "list"
                          ? "flex items-center gap-3 min-w-0 flex-1"
                          : "space-y-2"
                      }
                    >
                      {isTileMode ? (
                        <ItemMediaControl
                          variant="tile"
                          sizeClass={tileHeight}
                          imageUrl={item.imageUrl}
                          mediaGallery={item.mediaGallery}
                          shortVideoUrl={item.shortVideoUrl}
                          videoPosterUrl={item.videoPosterUrl}
                          videoDurationSec={item.videoDurationSec}
                          publicOnly
                          itemName={item.nameAr}
                          sku={item.sku}
                          categoryLabel={item.categoryName || undefined}
                          unitLabel={primaryUnit?.unitName || item.baseUnit.nameAr}
                          stockLabel={item.availableBreakdown}
                          priceLabel={primaryPriceSummary}
                          canUpload={false}
                          lang={tradeCatalogLang}
                          onToast={onToast}
                        />
                      ) : null}

                      <div className="flex items-start justify-between gap-2 min-w-0 flex-1">
                        <div className="flex items-start gap-2.5 min-w-0">
                          {!isTileMode && (
                            <ItemMediaControl
                              size="md"
                              imageUrl={item.imageUrl}
                              mediaGallery={item.mediaGallery}
                              shortVideoUrl={item.shortVideoUrl}
                              videoPosterUrl={item.videoPosterUrl}
                              videoDurationSec={item.videoDurationSec}
                              publicOnly
                              itemName={item.nameAr}
                              sku={item.sku}
                              categoryLabel={item.categoryName || undefined}
                              unitLabel={primaryUnit?.unitName || item.baseUnit.nameAr}
                              stockLabel={item.availableBreakdown}
                              priceLabel={primaryPriceSummary}
                              canUpload={false}
                              lang={tradeCatalogLang}
                              onToast={onToast}
                            />
                          )}
                          <div className="min-w-0 space-y-1">
                            <div
                              className={`font-extrabold ${
                                tradeCatalogView === "small_icons"
                                  ? "text-xs line-clamp-2"
                                  : "text-sm"
                              } ${tradeStyles.heading}`}
                            >
                              {item.nameAr}
                            </div>
                            <div className="flex flex-wrap items-center gap-1 text-[10px]">
                              <span className={`px-1.5 py-0.2 rounded font-mono font-bold ${tradeStyles.skuBadge}`}>
                                <bdi dir="ltr">{item.sku}</bdi>
                              </span>
                              {item.brand && (
                                <span className={`px-1.5 py-0.2 rounded font-semibold ${tradeStyles.categoryBadge}`}>
                                  {item.brand}
                                </span>
                              )}
                              {item.categoryName && tradeCatalogView !== "small_icons" && (
                                <span className={`px-1.5 py-0.2 rounded font-semibold ${tradeStyles.packagingBadge}`}>
                                  {item.categoryName}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                            item.availabilityStatus === "AVAILABLE"
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-200"
                              : item.availabilityStatus === "LIMITED"
                                ? "bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-200"
                                : "bg-rose-100 text-rose-800 dark:bg-rose-950/80 dark:text-rose-200"
                          }`}
                        >
                          {item.availabilityLabelAr}
                        </span>
                      </div>

                      {item.offers.length > 0 && tradeCatalogView !== "small_icons" && (
                        <div className="flex flex-wrap gap-1">
                          {item.offers.map((o) => (
                            <span
                              key={o.id}
                              className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-bold"
                            >
                              🎁 {o.badgeLabelAr}
                              {o.endsAtDmy ? ` حتى ${o.endsAtDmy}` : ""}
                            </span>
                          ))}
                        </div>
                      )}

                      {tradeCatalogView !== "small_icons" && (
                        <div className="space-y-0.5">
                          {item.units.map((u) => (
                            <div
                              key={u.unitCode}
                              className="flex justify-between font-mono text-[11px]"
                            >
                              <span className={tradeStyles.muted}>
                                {u.unitName}
                                {u.isBaseUnit ? "" : ` (×${fmtNum(u.multiplierToBase)})`}
                              </span>
                              <span className={`font-bold ${tradeStyles.priceText}`}>
                                {u.allowBulk ? `جملة ${fmtNum(u.bulkUnitPrice)}` : ""}
                                {u.allowBulk && u.allowPartial ? " | " : ""}
                                {u.allowPartial ? `تجزئة ${fmtNum(u.partialUnitPrice)}` : ""}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {tradeCatalogView !== "small_icons" && (
                        <div className={`text-[10px] ${tradeStyles.muted}`}>
                          المتاح: {item.availableBreakdown}
                        </div>
                      )}
                    </div>

                    <div
                      className={
                        tradeCatalogView === "list"
                          ? "shrink-0 flex items-center gap-2"
                          : "pt-1"
                      }
                    >
                      {tradeCatalogView === "small_icons" && primaryUnit && (
                        <div className={`text-xs font-black font-mono mb-1.5 ${tradeStyles.priceText}`}>
                          {fmtNum(primaryUnit.bulkUnitPrice || primaryUnit.partialUnitPrice)}{" "}
                          <span className={`text-[9px] ${tradeStyles.muted}`}>
                            / {primaryUnit.unitName}
                          </span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => addToCart(item)}
                        className={`${
                          tradeCatalogView === "list" ? "px-3.5" : "w-full px-3"
                        } py-1.5 rounded-xl inline-flex items-center justify-center gap-1 ${tradeStyles.ctaBtn}`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>
                          {tradeCatalogLang === "ar" ? "إضافة للسلة" : "Add to Cart"}
                        </span>
                      </button>
                    </div>
                  </div>
                );
              })}
              {catalog.length === 0 && (
                <div className="col-span-full text-center opacity-60 p-8 text-xs">
                  {tradeCatalogLang === "ar"
                    ? "لا توجد أصناف منشورة مطابقة حالياً."
                    : "No matching published items right now."}
                </div>
              )}
            </div>
          </div>

          <div className="card-surface rounded-2xl p-3 border border-slate-200 dark:border-slate-700 space-y-3 text-xs h-fit lg:sticky lg:top-4">
            <div className="font-black flex items-center gap-1.5">
              <ShoppingCart className="w-4 h-4" />
              <span>سلة الطلب ({cart.length})</span>
              {quoting && <RefreshCw className="w-3 h-3 animate-spin text-slate-400" />}
            </div>
            {cart.map((c, idx) => {
              const unit = c.item.units.find((u) => u.unitCode === c.unitCode) || c.item.units[0];
              const q = quoteByIndex.get(idx);
              const err = errorByIndex.get(idx);
              return (
                <div key={c.key} className="rounded-xl border border-slate-200 dark:border-slate-700 p-2 space-y-1.5">
                  <div className="flex justify-between items-center gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <ItemThumbnailPreview imageUrl={c.item.imageUrl} alt={c.item.nameAr} sizeClass="w-8 h-8" />
                      <span className="font-bold truncate">{c.item.nameAr}</span>
                    </div>
                    <button type="button" aria-label="حذف" onClick={() => setCart((p) => p.filter((x) => x.key !== c.key))}>
                      <X className="w-3.5 h-3.5 text-rose-500" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <select id={`${formUid}-f7-${idx}`} name={`select_field_7_${idx}`} aria-label="اختيار قيمة"
                      value={c.unitCode}
                      onChange={(e) => {
                        const nu = c.item.units.find((u) => u.unitCode === e.target.value);
                        updateCart(c.key, {
                          unitCode: e.target.value,
                          saleMode: nu && !nu.allowBulk ? "PARTIAL" : nu && !nu.allowPartial ? "BULK" : c.saleMode,
                        });
                      }}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1"
                    >
                      {c.item.units.map((u) => (
                        <option key={u.unitCode} value={u.unitCode}>
                          {u.unitName}
                        </option>
                      ))}
                    </select>
                    <select id={`${formUid}-f8-${idx}`} name={`select_field_8_${idx}`} aria-label="اختيار قيمة"
                      value={c.saleMode}
                      onChange={(e) => updateCart(c.key, { saleMode: e.target.value === "PARTIAL" ? "PARTIAL" : "BULK" })}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1"
                    >
                      {unit.allowBulk && <option value="BULK">جملة</option>}
                      {unit.allowPartial && <option value="PARTIAL">تجزئة</option>}
                    </select>
                  </div>
                  {c.item.variants.length > 0 && (
                    <select id={`${formUid}-f9-${idx}`} name={`select_field_9_${idx}`} aria-label="اختيار قيمة"
                      value={c.variantId}
                      onChange={(e) => updateCart(c.key, { variantId: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1"
                    >
                      <option value="">الصنف الأساسي</option>
                      {c.item.variants.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.titleAr} ({v.availabilityLabelAr})
                        </option>
                      ))}
                    </select>
                  )}
                  {c.item.optionGroups.map((g, __idx1) => (
                    <select id={`${formUid}-f10-${idx}-${__idx1}`} name={`select_field_10_${idx}_${__idx1}`} aria-label="اختيار قيمة"
                      key={g.id}
                      value={c.optionValueIds[g.id] || ""}
                      onChange={(e) => updateCart(c.key, { optionValueIds: { ...c.optionValueIds, [g.id]: e.target.value } })}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1"
                    >
                      <option value="">{g.nameAr}: بدون تحديد</option>
                      {g.values.map((v) => (
                        <option key={v.id} value={v.id}>
                          {g.nameAr}: {v.labelAr}
                          {v.priceDelta ? ` (+${fmtNum(v.priceDelta)})` : ""}
                        </option>
                      ))}
                    </select>
                  ))}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="إنقاص"
                      onClick={() => updateCart(c.key, { qty: Math.max(unit.stepQty, c.qty - unit.stepQty) })}
                      className="p-1 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <input id={`${formUid}-f11-${idx}`} name={`number_field_11_${idx}`} aria-label="إدخال قيمة رقمية"
                      type="number"
                      min={unit.minOrderQty}
                      step={unit.stepQty}
                      value={c.qty}
                      onChange={(e) => updateCart(c.key, { qty: Number(e.target.value || 0) })}
                      className="w-20 text-center rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-1 py-1 font-mono"
                    />
                    <button
                      type="button"
                      aria-label="زيادة"
                      onClick={() => updateCart(c.key, { qty: c.qty + unit.stepQty })}
                      className="p-1 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <span className="text-[10px] text-slate-400">حد أدنى {fmtNum(unit.minOrderQty)}</span>
                  </div>
                  {err && <div className="text-[10px] text-rose-600 font-bold">{err}</div>}
                  {q && (
                    <div className="text-[10px] space-y-0.5">
                      <div className="flex justify-between font-mono">
                        <span>= {q.breakdown}</span>
                        <span className="font-bold">{fmtNum(q.lineTotal)}</span>
                      </div>
                      {q.appliedBadgeAr && <div className="text-amber-700">🎁 {q.appliedBadgeAr} (خصم {fmtNum(q.discountTotal)})</div>}
                      {q.bonusQty > 0 && <div className="text-emerald-700">بونص مجاني: {fmtNum(q.bonusQty)}</div>}
                      {q.stockWarning && <div className="text-orange-600">⚠️ {q.stockWarning}</div>}
                    </div>
                  )}
                </div>
              );
            })}
            {cart.length > 0 && (
              <>
                <div className="border-t border-slate-200 dark:border-slate-700 pt-2 space-y-0.5 font-mono">
                  <div className="flex justify-between">
                    <span>الإجمالي قبل الخصم</span>
                    <span>{fmtNum(quote?.totals.grossTotal || 0)}</span>
                  </div>
                  <div className="flex justify-between text-amber-700">
                    <span>خصومات العروض</span>
                    <span>-{fmtNum(quote?.totals.discountTotal || 0)}</span>
                  </div>
                  {(quote?.creditStatus?.warnings?.length ?? 0) > 0 && (
                    <div className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 text-[10px] font-sans font-bold space-y-0.5">
                      {quote?.creditStatus?.warnings.map((w, i) => (
                        <div key={i}>⚠️ {w}</div>
                      ))}
                    </div>
                  )}
                  <div className="flex justify-between font-black text-sm">
                    <span>الإجمالي التقديري</span>
                    <span>{fmtNum(quote?.totals.netTotal || 0)} ر.ي</span>
                  </div>
                </div>
                {fulfillmentFields}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void submitCatalogOrder("DRAFT")}
                    className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
                  >
                    حفظ كمسودة
                  </button>
                  <button
                    type="button"
                    disabled={submitting || (quote?.errors.length || 0) > 0}
                    onClick={() => void submitCatalogOrder("SUBMIT")}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl accent-bg font-extrabold"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>إرسال الطلب</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === "registration" && (
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-3 text-xs">
          <p className="text-slate-500">سجّل بضائع غير موجودة في الكتالوج وسيقوم فريق المبيعات بمراجعتها وتسعيرها والرد عليك عبر المحادثة.</p>
          {regLines.map((l, idx) => (
            <div key={l.key} className="rounded-xl border border-slate-200 dark:border-slate-700 p-2.5 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-center">
                <input id={`${formUid}-f12-${idx}`} name={`input_field_12_${idx}`} aria-label={`وصف البضاعة ${idx + 1} *`}
                  value={l.itemTitle}
                  onChange={(e) => setRegLines((p) => p.map((x) => (x.key === l.key ? { ...x, itemTitle: e.target.value } : x)))}
                  placeholder={`وصف البضاعة ${idx + 1} *`}
                  className="sm:col-span-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
                <input id={`${formUid}-f13-${idx}`} name={`number_field_13_${idx}`} aria-label="الكمية"
                  type="number"
                  min="0.01"
                  step="any"
                  value={l.requestedQty}
                  onChange={(e) => setRegLines((p) => p.map((x) => (x.key === l.key ? { ...x, requestedQty: e.target.value } : x)))}
                  placeholder="الكمية"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
                />
                <input id={`${formUid}-f14-${idx}`} name={`input_field_14_${idx}`} aria-label="الوحدة (كرتون / كيس / أخرى)"
                  value={l.unitLabel}
                  onChange={(e) => setRegLines((p) => p.map((x) => (x.key === l.key ? { ...x, unitLabel: e.target.value } : x)))}
                  placeholder="الوحدة (كرتون / كيس / أخرى)"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
                <div className="flex gap-1">
                  <input id={`${formUid}-f15-${idx}`} name={`number_field_15_${idx}`} aria-label="سعر مقترح"
                    type="number"
                    min="0"
                    step="any"
                    value={l.proposedUnitPrice}
                    onChange={(e) => setRegLines((p) => p.map((x) => (x.key === l.key ? { ...x, proposedUnitPrice: e.target.value } : x)))}
                    placeholder="سعر مقترح"
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
                  />
                  {regLines.length > 1 && (
                    <button type="button" aria-label="حذف السطر" onClick={() => setRegLines((p) => p.filter((x) => x.key !== l.key))}>
                      <X className="w-4 h-4 text-rose-500" />
                    </button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <ItemThumbnailPreview imageUrl={l.referenceImageUrl || null} alt={l.itemTitle || `صورة مرجعية ${idx + 1}`} sizeClass="w-9 h-9" />
                <label htmlFor={`${formUid}-reg-img-${idx}`} className="font-bold text-slate-600 dark:text-slate-300">
                  صورة مرجعية (اختياري):
                </label>
                <input
                  id={`${formUid}-reg-img-${idx}`}
                  name={`regReferenceImage_${idx}`}
                  aria-label={`صورة مرجعية للبضاعة ${idx + 1}`}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={l.uploadingImage}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadRegistrationPhoto(l.key, f);
                  }}
                  className="text-[10px] file:mr-2 file:py-0.5 file:px-2 file:rounded file:border-0 file:bg-emerald-100 file:text-emerald-700 dark:file:bg-emerald-950 dark:file:text-emerald-200 file:font-bold"
                />
                {l.uploadingImage && <span className="text-slate-400">جاري الرفع...</span>}
              </div>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setRegLines((p) => [...p, { key: newKey("reg"), itemTitle: "", requestedQty: "1", unitLabel: "كرتون", proposedUnitPrice: "", referenceImageUrl: "" }])}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-dashed border-slate-400 font-bold"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>إضافة صنف آخر</span>
          </button>
          {fulfillmentFields}
          <div className="flex gap-2 justify-end">
            <button type="button" disabled={submitting} onClick={() => void submitRegistration("DRAFT")} className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold">
              حفظ كمسودة
            </button>
            <button type="button" disabled={submitting} onClick={() => void submitRegistration("SUBMIT")} className="px-4 py-2 rounded-xl accent-bg font-extrabold">
              إرسال طلب التسجيل
            </button>
          </div>
        </div>
      )}

      {tab === "orders" && (
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select id={`${formUid}-f16`} name="select_field_16" aria-label="اختيار قيمة"
              value={lifecycleFilter}
              onChange={(e) => setLifecycleFilter(e.target.value)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-bold"
            >
              <option value="">كل الحالات</option>
              {Object.entries({
                draft: "مسودة",
                submitted: "مُرسل",
                under_review: "قيد المراجعة",
                confirmed: "مؤكد",
                outbound_picking: "قيد التجهيز",
                dispatched: "تم الشحن",
                delivered: "تم التسليم",
                partially_delivered: "تسليم جزئي",
                cancelled: "ملغى",
              }).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <button type="button" onClick={printOrders} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold">
                <Printer className="w-3.5 h-3.5" />
                <span>طباعة / PDF</span>
              </button>
              <button type="button" onClick={() => void exportOrdersExcel()} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold">
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel</span>
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b bg-slate-100 dark:bg-slate-800">
                  <th className="p-2">رقم الطلب</th>
                  <th className="p-2">الحالة</th>
                  <th className="p-2">الاستلام</th>
                  <th className="p-2">التسليم المطلوب</th>
                  <th className="p-2">الإجمالي</th>
                  <th className="p-2">التاريخ</th>
                  <th className="p-2">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {submissions.map((s) => (
                  <tr key={s.id}>
                    <td className="p-2">
                      <button type="button" onClick={() => void openDetail(s.id)} className="font-extrabold text-emerald-700 dark:text-emerald-300 hover:underline font-mono">
                        {s.requestNumber}
                      </button>
                      {s.unreadMessages > 0 && (
                        <span className="mr-1 inline-flex items-center gap-0.5 px-1.5 rounded-full bg-rose-600 text-white text-[10px]">
                          <MessageSquare className="w-2.5 h-2.5" />
                          {s.unreadMessages}
                        </span>
                      )}
                      <div className="text-[10px] text-slate-400">{s.submissionType === "client_goods_registration" ? "تسجيل بضائع" : "طلب كتالوج"}</div>
                    </td>
                    <td className="p-2 space-y-1">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${LIFECYCLE_TONE[s.lifecycleStatus] || ""}`}>{s.lifecycleLabelAr}</span>
                      {Array.isArray(s.timeline) && s.timeline.length > 0 && (
                        <div className="flex flex-wrap gap-0.5 text-[9px]">
                          {s.timeline.map((step) => (
                            <span
                              key={step.state}
                              title={`${step.labelAr} (${step.stageKey || step.labelEn || step.state})`}
                              className={`px-1 py-0.2 rounded border ${
                                step.isCurrent
                                  ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 font-bold"
                                  : step.reached
                                    ? "border-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300"
                                    : "border-slate-200 dark:border-slate-800 text-slate-400"
                              }`}
                            >
                              {step.stageKey || step.labelAr}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="p-2">{s.fulfillmentLabelAr}</td>
                    <td className="p-2 font-mono">{s.requestedDeliveryDateDmy || "—"}</td>
                    <td className="p-2 font-mono font-bold">{fmtNum(s.totalConfirmed || s.totalEstimated)}</td>
                    <td className="p-2 font-mono text-[10px]">{s.createdAtDisplay}</td>
                    <td className="p-2">
                      <ActionOverflowMenu
                        size="xs"
                        items={[
                          { id: "open", label: "التفاصيل والمحادثة", skipConfirm: true, onClick: () => void openDetail(s.id) },
                          { id: "print", label: "طباعة / PDF", skipConfirm: true, onClick: () => printOrder(s) },
                          {
                            id: "submit",
                            label: "إرسال المسودة",
                            hidden: !s.canSubmitDraft,
                            confirmTitle: "تأكيد إرسال الطلب",
                            confirmMessage: `سيتم إرسال الطلب ${s.requestNumber} للمراجعة. هل تريد المتابعة؟`,
                            onClick: () => orderAction(s.id, { action: "SUBMIT" }),
                          },
                          {
                            id: "cancel",
                            label: "إلغاء الطلب",
                            tone: "danger",
                            hidden: !s.canCancel || s.lifecycleStatus === "draft",
                            confirmTitle: "تأكيد إلغاء الطلب",
                            confirmMessage: `هل أنت متأكد من إلغاء الطلب ${s.requestNumber}؟`,
                            onClick: () => orderAction(s.id, { action: "CANCEL" }),
                          },
                          {
                            id: "delete",
                            label: "حذف المسودة",
                            tone: "danger",
                            hidden: s.lifecycleStatus !== "draft",
                            confirmTitle: "تأكيد حذف المسودة",
                            confirmMessage: `سيتم حذف المسودة ${s.requestNumber} نهائياً.`,
                            onClick: () => deleteDraft(s.id),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
                {submissions.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-6 text-center text-slate-400">
                      لا توجد طلبات بعد.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "threads" && (
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                المحادثات والمرفقات الموحدة (حتى 10 MB)
              </h3>
              <p className="text-xs text-slate-500">
                تواصل مباشرة حول طلبات الشراء والمرتجعات وأرفق الصور أو ملفات PDF أو جداول Excel/CSV.
              </p>
            </div>
            <div className="min-w-[240px]">
              <label htmlFor={`${formUid}-thread-target`} className="block text-[11px] font-semibold text-slate-600 mb-1">
                اختر سياق المحادثة
              </label>
              <select
                id={`${formUid}-thread-target`}
                name="threadTargetSelector"
                value={selectedThreadKey}
                onChange={(e) => {
                  setSelectedThreadKey(e.target.value);
                  setPendingAttachments([]);
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-semibold"
              >
                <option value="">المحادثة العامة مع المنشأة</option>
                {submissions.map((s) => (
                  <option key={s.id} value={`order:${s.id}`}>
                    طلب شراء • {s.requestNumber} ({s.lifecycleLabelAr}){s.unreadMessages > 0 ? ` — ${s.unreadMessages} غير مقروء` : ""}
                  </option>
                ))}
                {returns.map((r) => (
                  <option key={r.id} value={`return:${r.id}`}>
                    مرتجع • {r.returnNumber} ({r.statusLabelAr})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {hubLoading ? (
            <div className="text-xs text-slate-500 py-8 text-center">جاري تحميل المحادثة والمرفقات...</div>
          ) : (
            <ThreadAttachmentsPanel
              messages={hubMessages}
              attachmentsSummary={hubAttachmentsSummary}
              threadContext={hubContext}
              viewerRole="CLIENT"
              uploading={uploadingAttachment}
              sending={sendingMessage}
              messageDraft={messageDraft}
              onMessageDraftChange={setMessageDraft}
              pendingAttachments={pendingAttachments}
              onUploadFiles={(files) => uploadThreadFiles(files, selectedThreadKey)}
              onRemovePendingAttachment={(idx) =>
                setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))
              }
              onSendMessage={(meta) => sendMessage(meta, selectedThreadKey)}
              onAcceptOffer={(messageId) => respondOffer(messageId, "ACCEPT")}
              onRejectOffer={(messageId) => respondOffer(messageId, "REJECT")}
              onToast={onToast}
            />
          )}
        </div>
      )}

      {tab === "returns" && (
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
          <p className="text-slate-500">لطلب إرجاع أو خصم جديد: افتح الطلب المسلَّم من (طلباتي) ثم اختر «طلب إرجاع / خصم».</p>
          {returns.map((r) => (
            <div key={r.id} className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-extrabold font-mono">{r.returnNumber}</div>
                <div>
                  {r.requestKindLabelAr} • {r.reasonLabelAr} • {r.settlementLabelAr}
                </div>
                {r.lines.map((l, i) => (
                  <div key={i} className="text-[10px] text-slate-500">
                    {l.itemTitle}: {l.breakdown} ({fmtNum(l.amount)})
                  </div>
                ))}
                {(r.attachments?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {r.attachments?.map((att, aIdx) => (
                      <a
                        key={`${r.id}-att-${aIdx}`}
                        href={att.downloadUrl || att.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[10px] font-bold text-indigo-700 dark:text-indigo-300"
                      >
                        <FileText className="w-3 h-3" />
                        <span>{att.name}</span>
                      </a>
                    ))}
                  </div>
                )}
                <div className="text-[10px] text-slate-400 font-mono">{r.createdAtDisplay}</div>
              </div>
              <div className="text-left space-y-1">
                <div className="font-black font-mono">
                  {fmtNum(r.totalRequested)} {r.currency}
                </div>
                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] font-bold">{r.statusLabelAr}</span>
                {r.canCancel && (
                  <ActionOverflowMenu
                    size="xs"
                    items={[
                      {
                        id: "cancel-return",
                        label: "إلغاء طلب الإرجاع",
                        tone: "danger",
                        confirmTitle: "تأكيد الإلغاء",
                        confirmMessage: `هل تريد إلغاء ${r.returnNumber}؟`,
                        onClick: () => cancelReturn(r.id),
                      },
                    ]}
                  />
                )}
              </div>
            </div>
          ))}
          {returns.length === 0 && <div className="text-center text-slate-400 p-6">لا توجد طلبات إرجاع أو خصم.</div>}
        </div>
      )}

      <SlideOverDrawer
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail ? `الطلب ${detail.requestNumber}` : ""}
        subtitle={detail ? `${detail.lifecycleLabelAr} • ${detail.fulfillmentLabelAr}` : ""}
        size="xl"
      >
        {detail && (
          <div dir="rtl" className="space-y-4 text-xs pb-16">
            <ol className="grid grid-cols-2 sm:grid-cols-6 gap-1.5">
              {detail.timeline.map((t) => (
                <li
                  key={t.state}
                  className={`px-2 py-1.5 rounded-lg border text-[10px] text-center ${t.isCurrent ? "accent-bg border-transparent font-black" : t.reached ? "border-emerald-300 text-emerald-700 dark:text-emerald-300 font-bold" : "border-slate-200 text-slate-400 dark:border-slate-700"}`}
                >
                  <div>{t.labelAr}</div>
                  {t.stageKey ? <div className="text-[9px] opacity-80">{t.stageKey}</div> : null}
                  {t.atDisplay ? <span className="block font-mono text-[9px]">{t.atDisplay}</span> : null}
                </li>
              ))}
            </ol>

            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b bg-slate-100 dark:bg-slate-800">
                    <th className="p-1.5">الصنف</th>
                    <th className="p-1.5">الكمية</th>
                    <th className="p-1.5">بالوحدة الأساسية</th>
                    <th className="p-1.5">السعر</th>
                    <th className="p-1.5">الإجمالي</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.lines.map((l) => {
                    const lineImg =
                      l.referenceImageUrl ||
                      (l.itemId ? catalog.find((c) => c.id === l.itemId)?.imageUrl : null) ||
                      null;
                    return (
                    <tr key={l.id} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="p-1.5">
                        <div className="flex items-center gap-2">
                          <ItemThumbnailPreview imageUrl={lineImg} alt={l.itemTitle} sizeClass="w-8 h-8" />
                          <div>
                            <div className="font-bold">{l.itemTitle}</div>
                            <div className="text-[10px] text-slate-400">
                              {l.saleMode === "PARTIAL" ? "تجزئة" : "جملة"}
                              {Object.entries(l.optionValues).map(([g, v]) => ` • ${g}: ${v}`)}
                              {l.bonusQty > 0 ? ` • بونص ${fmtNum(l.bonusQty)}` : ""}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="p-1.5 font-mono">
                        {fmtNum(l.requestedQty)} {l.displayUnitLabel}
                        {l.deliveredQty !== null ? <div className="text-[10px] text-emerald-600">مستلم: {fmtNum(l.deliveredQty)}</div> : null}
                      </td>
                      <td className="p-1.5 font-mono">{fmtNum(l.baseQty)}</td>
                      <td className="p-1.5 font-mono">{fmtNum(l.unitPrice)}</td>
                      <td className="p-1.5 font-mono font-bold">{fmtNum(l.lineTotal)}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap gap-2">
              {detail.canSubmitDraft && (
                <button type="button" onClick={() => void orderAction(detail.id, { action: "SUBMIT" })} className="px-3 py-1.5 rounded-xl accent-bg font-extrabold">
                  إرسال المسودة للمراجعة
                </button>
              )}
              <button type="button" onClick={() => printOrder(detail)} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold">
                <Printer className="w-3.5 h-3.5" />
                <span>طباعة / PDF</span>
              </button>
              {detail.canRequestReturn && (
                <button
                  type="button"
                  onClick={() => setReturnForm((f) => ({ ...f, open: !f.open }))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-orange-300 text-orange-700 font-bold"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>طلب إرجاع / خصم</span>
                </button>
              )}
            </div>

            {detail.canConfirmPod && (
              <div className="rounded-xl border border-violet-200 dark:border-violet-900 p-3 space-y-2">
                <div className="font-black flex items-center gap-1.5">
                  <Truck className="w-4 h-4" />
                  <span>تأكيد الاستلام (POD)</span>
                </div>
                <input id={`${formUid}-f17`} name="input_field_17" aria-label="ملاحظات الاستلام (مطلوبة عند الاعتراض)"
                  value={podNotes}
                  onChange={(e) => setPodNotes(e.target.value)}
                  placeholder="ملاحظات الاستلام (مطلوبة عند الاعتراض)"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void orderAction(detail.id, { action: "CONFIRM_POD", outcome: "RECEIVED_IN_FULL", notes: podNotes })}
                    className="flex-1 px-3 py-2 rounded-xl accent-bg font-extrabold"
                  >
                    ✅ استلمت الطلب كاملاً
                  </button>
                  <button
                    type="button"
                    onClick={() => void orderAction(detail.id, { action: "CONFIRM_POD", outcome: "DISPUTED", notes: podNotes })}
                    className="flex-1 px-3 py-2 rounded-xl border border-rose-300 text-rose-700 font-bold"
                  >
                    ⚠️ تسجيل اعتراض
                  </button>
                </div>
              </div>
            )}

            {returnForm.open && (
              <div className="rounded-xl border border-orange-200 dark:border-orange-900 p-3 space-y-2">
                <div className="flex gap-2">
                  {(["RETURN", "BILLING_DEDUCTION"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setReturnForm((f) => ({ ...f, kind: k, settlement: k === "BILLING_DEDUCTION" && f.settlement === "replacement" ? "billing_deduction" : f.settlement }))}
                      className={`flex-1 px-3 py-1.5 rounded-xl font-bold border ${returnForm.kind === k ? "accent-bg border-transparent" : "border-slate-300 dark:border-slate-700"}`}
                    >
                      {k === "RETURN" ? "إرجاع بضاعة" : "خصم فوترة"}
                    </button>
                  ))}
                </div>
                {returnForm.kind === "RETURN" ? (
                  detail.lines.map((l, __idx0) => (
                    <label key={l.id} className="flex items-center justify-between gap-2">
                      <span>
                        {l.itemTitle} <span className="text-slate-400">(حتى {fmtNum(l.deliveredQty ?? l.confirmedQty ?? l.requestedQty)} {l.displayUnitLabel})</span>
                      </span>
                      <input id={`${formUid}-f18-${__idx0}`} name={`number_field_18_${__idx0}`}
                        type="number"
                        min="0"
                        step="any"
                        value={returnForm.qtyByLine[l.id] || ""}
                        onChange={(e) => setReturnForm((f) => ({ ...f, qtyByLine: { ...f.qtyByLine, [l.id]: e.target.value } }))}
                        placeholder="كمية الإرجاع"
                        className="w-28 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono"
                      />
                    </label>
                  ))
                ) : (
                  <input id={`${formUid}-f19`} name="number_field_19" aria-label="مبلغ الخصم المطلوب"
                    type="number"
                    min="0"
                    step="any"
                    value={returnForm.amount}
                    onChange={(e) => setReturnForm((f) => ({ ...f, amount: e.target.value }))}
                    placeholder="مبلغ الخصم المطلوب"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
                  />
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select id={`${formUid}-f20`} name="select_field_20" aria-label="اختيار قيمة"
                    value={returnForm.reasonCode}
                    onChange={(e) => setReturnForm((f) => ({ ...f, reasonCode: e.target.value }))}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-2 font-bold"
                  >
                    {REASONS.map((r) => (
                      <option key={r.code} value={r.code}>
                        {r.labelAr}
                      </option>
                    ))}
                  </select>
                  <select id={`${formUid}-f21`} name="select_field_21" aria-label="اختيار قيمة"
                    value={returnForm.settlement}
                    onChange={(e) => setReturnForm((f) => ({ ...f, settlement: e.target.value }))}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-2 font-bold"
                  >
                    {SETTLEMENTS.filter((s) => returnForm.kind === "RETURN" || s.code !== "replacement").map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.labelAr}
                      </option>
                    ))}
                  </select>
                </div>
                <input id={`${formUid}-f22`} name="input_field_22" aria-label="تفاصيل السبب (مطلوبة عند اختيار أخرى)"
                  value={returnForm.reasonNote}
                  onChange={(e) => setReturnForm((f) => ({ ...f, reasonNote: e.target.value }))}
                  placeholder="تفاصيل السبب (مطلوبة عند اختيار أخرى)"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
                <div className="space-y-2 rounded-xl border border-dashed border-orange-300 dark:border-orange-800 p-2.5 bg-orange-50/40 dark:bg-orange-950/20">
                  <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                    إرفاق صور البضاعة التالفة أو مستندات PDF (اختياري)
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label
                      htmlFor={`${formUid}-ret-file`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold text-[11px] cursor-pointer"
                    >
                      <Paperclip className="w-3.5 h-3.5 text-indigo-600" />
                      <span>{uploadingReturnAttachment ? "جاري الرفع..." : "اختيار صورة أو PDF"}</span>
                      <input
                        id={`${formUid}-ret-file`}
                        name="returnAttachmentFiles"
                        type="file"
                        multiple
                        accept=".jpg,.jpeg,.png,.webp,.pdf"
                        className="sr-only"
                        disabled={uploadingReturnAttachment}
                        onChange={(e) => {
                          void uploadReturnEvidenceFiles(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    <label
                      htmlFor={`${formUid}-ret-cam`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/60 bg-white dark:bg-slate-900 font-bold text-[11px] text-emerald-700 dark:text-emerald-300 cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>تصوير بالكاميرا</span>
                      <input
                        id={`${formUid}-ret-cam`}
                        name="returnAttachmentCamera"
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="sr-only"
                        disabled={uploadingReturnAttachment}
                        onChange={(e) => {
                          void uploadReturnEvidenceFiles(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                  {returnAttachments.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {returnAttachments.map((att, idx) => (
                        <span
                          key={`${att.url}-${idx}`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-900 border border-orange-200 dark:border-orange-800 text-[10px] font-bold"
                        >
                          <span>{att.name}</span>
                          <button
                            type="button"
                            aria-label={`إزالة ${att.name}`}
                            onClick={() =>
                              setReturnAttachments((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-rose-600"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <button type="button" onClick={() => void submitReturn()} className="w-full px-3 py-2 rounded-xl accent-bg font-extrabold">
                  إرسال الطلب للمراجعة
                </button>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
              <div className="font-black flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4" />
                <span>المحادثة المباشرة والمرفقات</span>
              </div>
              <ThreadAttachmentsPanel
                messages={messages}
                attachmentsSummary={attachmentsSummary}
                threadContext={threadContext}
                viewerRole="CLIENT"
                uploading={uploadingAttachment}
                sending={sendingMessage}
                messageDraft={messageDraft}
                onMessageDraftChange={setMessageDraft}
                pendingAttachments={pendingAttachments}
                onUploadFiles={(files) => uploadThreadFiles(files, `order:${detail.id}`)}
                onRemovePendingAttachment={(idx) =>
                  setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))
                }
                onSendMessage={(meta) => sendMessage(meta, `order:${detail.id}`)}
                onAcceptOffer={(messageId) => respondOffer(messageId, "ACCEPT")}
                onRejectOffer={(messageId) => respondOffer(messageId, "REJECT")}
                onToast={onToast}
              />
            </div>
          </div>
        )}
      </SlideOverDrawer>
    </section>
  );
}
