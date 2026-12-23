"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Ban,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  Package,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Search,
  ShoppingCart,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import {
  CameraBarcodeScanner,
  HidWedgeScanner,
  playScanFeedback,
} from "@/lib/barcode/scannerTransports";
import {
  PORTAL_CATEGORY_TEMPLATES,
  type CatalogCategoryFacet,
  type CatalogPaginationMeta,
  type CatalogTemplateFacet,
  type PortalCategoryTemplateSpec,
} from "@/lib/clientPortal/catalogFacets";
import { fmtNum } from "@/lib/formulas";
import { formatIsoToDmy, formatMoney } from "@/lib/uiFormatters";
import {
  printUasDocument,
  type PrintPaperFormat,
} from "@/lib/print/uasDocumentPrinter";
import type { TenantUnitOfMeasureOption } from "@/components/sales/directSalesTypes";
import type { WalkInGateState } from "@/lib/kiosk/walkInGateEngine";

interface KioskBranding {
  tenantSlug: string;
  tenantNameAr: string;
  tenantNameEn: string;
  primaryColor: string;
  accentColor: string;
  logoUrl: string | null;
  contactPhone: string;
  contactAddress: string;
}

interface KioskDeviceInfo {
  deviceId: string;
  slug: string;
  label: string;
  status: string;
  mode: "PAIRED_KIOSK" | "LOCKED_COUNTER_TAB";
  screenMode: "KIOSK_GATE" | "GOODS_REGISTRATION_SCREEN";
  idleTimeoutSec: number;
  hasExitPin: boolean;
}

interface KioskCatalogItem {
  id: string;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string;
  brand: string | null;
  categoryLabel: string;
  templateKey: string;
  inStock: boolean;
  availabilityStatus: string;
  baseUnitCode: string;
  baseUnitLabel: string;
  unitTiers: Array<{
    unitCode: string;
    unitLabel: string;
    multiplierToBase: number;
    unitPrice: number;
  }>;
}

interface KioskCartLine {
  key: string;
  itemId: string | null;
  sku: string;
  description: string;
  unitCode: string;
  unitLabel: string;
  customUnitLabel: string;
  factorToBase: number;
  quantity: number;
  unitPrice: number;
  isUnlistedCustom: boolean;
  notes: string;
  unitTiers: Array<{
    unitCode: string;
    unitLabel: string;
    multiplierToBase: number;
    unitPrice: number;
  }>;
}

interface CustomerTicketState {
  id: string;
  requestNumber: string;
  queueToken: string;
  queueDate: string;
  gateState: WalkInGateState;
  expired: boolean;
  expiresAt: string;
  customerName: string;
  customerPhone: string;
  isReturningCustomer: boolean;
  currency: string;
  totalEstimated: number;
  totalConfirmed: number;
  paidAmount: number;
  balanceDue: number;
  tenderedCash: number | null;
  changeDue: number;
  invoiceNumber: string | null;
  receiptVoucherNumber: string | null;
  qrVerificationHash: string | null;
  hasUnlistedCustomItems: boolean;
  lines: Array<{
    itemId: string | null;
    sku: string;
    description: string;
    unitCode: string;
    unitLabel: string;
    factorToBase: number;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    isUnlistedCustom: boolean;
    notes: string | null;
  }>;
  createdAt: string;
}

function getKioskCredStorageKey(): string {
  const host = typeof window !== "undefined" ? window.location.host.toLowerCase() : "default";
  return `uas-kiosk-device-cred-v1:${host}`;
}

interface StoredKioskCreds {
  deviceId: string;
  token: string;
  lockedTab?: boolean;
  screenMode?: "KIOSK_GATE" | "GOODS_REGISTRATION_SCREEN";
}

function loadStoredKioskCreds(): StoredKioskCreds | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(getKioskCredStorageKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredKioskCreds>;
    if (parsed?.deviceId && parsed?.token) {
      return {
        deviceId: String(parsed.deviceId),
        token: String(parsed.token),
        lockedTab: Boolean(parsed.lockedTab),
        screenMode:
          parsed.screenMode === "GOODS_REGISTRATION_SCREEN"
            ? "GOODS_REGISTRATION_SCREEN"
            : "KIOSK_GATE",
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveStoredKioskCreds(creds: StoredKioskCreds | null) {
  if (typeof window === "undefined") return;
  try {
    if (!creds) {
      window.localStorage.removeItem(getKioskCredStorageKey());
    } else {
      window.localStorage.setItem(getKioskCredStorageKey(), JSON.stringify(creds));
    }
  } catch {
    // ignore
  }
}

function parsePairingInput(raw: string): StoredKioskCreds | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Support pasting full pairing URL (/portal/kiosk?deviceId=...&token=...)
  if (trimmed.includes("deviceId=") && trimmed.includes("token=")) {
    try {
      const url = new URL(trimmed, "https://local.invalid");
      const deviceId = (url.searchParams.get("deviceId") || "").trim();
      const token = (url.searchParams.get("token") || "").trim();
      if (deviceId && token) {
        return {
          deviceId,
          token,
          lockedTab: url.searchParams.get("mode") === "locked_tab",
          screenMode:
            url.searchParams.get("screen") === "goods_registration"
              ? "GOODS_REGISTRATION_SCREEN"
              : "KIOSK_GATE",
        };
      }
    } catch {
      // fall through
    }
  }
  // Support pasting JSON QR payload
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as {
        deviceId?: string;
        token?: string;
        mode?: string;
        screenMode?: string;
      };
      if (obj.deviceId && obj.token) {
        return {
          deviceId: String(obj.deviceId).trim(),
          token: String(obj.token).trim(),
          lockedTab: obj.mode === "LOCKED_COUNTER_TAB",
          screenMode:
            obj.screenMode === "GOODS_REGISTRATION_SCREEN"
              ? "GOODS_REGISTRATION_SCREEN"
              : "KIOSK_GATE",
        };
      }
    } catch {
      // fall through
    }
  }
  return null;
}

const STATE_LABEL_AR: Record<WalkInGateState, string> = {
  PENDING_ENTRY_APPROVAL: "بانتظار موافقة الموظف للدخول",
  GATE_APPROVED: "تمت الموافقة — يمكنك تسجيل طلبك الآن",
  SELF_REGISTERED: "تم تسجيل الطلب — بانتظار اعتماد الموظف",
  STAFF_CONFIRMED: "تم اعتماد الطلب — جاري المراجعة",
  PREPARING: "جاري التجهيز في المستودع",
  READY_FOR_PAYMENT: "جاهز للدفع والاستلام عند الكاشير",
  PAID_COLLECTED: "تم الدفع والاستلام بنجاح",
  EXITED: "شكراً لزيارتكم — تم تأكيد الخروج",
  CANCELLED: "تم إلغاء الطلب",
};

export function CustomerSelfServiceKioskApp() {
  const uid = useId();

  // Kiosk Device Credentials (strictly isolated from staff cookies!)
  const [creds, setCreds] = useState<StoredKioskCreds | null>(null);
  const [credChecked, setCredChecked] = useState(false);
  const [manualDeviceId, setManualDeviceId] = useState("");
  const [manualToken, setManualToken] = useState("");
  const [quickPairingPaste, setQuickPairingPaste] = useState("");
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);

  // Branding & Device Config
  const [branding, setBranding] = useState<KioskBranding>({
    tenantSlug: "default",
    tenantNameAr: "بوابة العملاء الحضورية",
    tenantNameEn: "Customer Self-Service Gate",
    primaryColor: "#059669",
    accentColor: "#047857",
    logoUrl: null,
    contactPhone: "",
    contactAddress: "",
  });
  const [device, setDevice] = useState<KioskDeviceInfo | null>(null);
  const [unitOptions, setUnitOptions] = useState<TenantUnitOfMeasureOption[]>([]);
  const [templates, setTemplates] = useState<readonly PortalCategoryTemplateSpec[]>(
    PORTAL_CATEGORY_TEMPLATES
  );

  // Customer Session State (wiped completely on idle auto-reset)
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerCardCode, setCustomerCardCode] = useState("");
  const [activeTicket, setActiveTicket] = useState<CustomerTicketState | null>(null);
  const [cart, setCart] = useState<KioskCartLine[]>([]);
  const [cartNotes, setCartNotes] = useState("");

  // Catalog Search, 7-Template Tabs, Sub-Category Chips, Availability/Unit Filters & 60/Page Pagination
  const [selectedTemplate, setSelectedTemplate] = useState<string>("ALL");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [availabilityFilter, setAvailabilityFilter] = useState<string>("ALL");
  const [unitFilter, setUnitFilter] = useState<string>("ALL");
  const [catalogPage, setCatalogPage] = useState<number>(1);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogItems, setCatalogItems] = useState<KioskCatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [categoryFacets, setCategoryFacets] = useState<CatalogCategoryFacet[]>([]);
  const [templateFacets, setTemplateFacets] = useState<CatalogTemplateFacet[]>([]);
  const [availableUnits, setAvailableUnits] = useState<
    Array<{ unitCode: string; displayUnitLabel: string }>
  >([]);
  const [catalogPagination, setCatalogPagination] = useState<CatalogPaginationMeta>({
    page: 1,
    limit: 60,
    totalCount: 0,
    filteredTotalCount: 0,
    totalPages: 1,
    hasMore: false,
    nextCursor: null,
  });
  const [catalogMeta, setCatalogMeta] = useState({ totalCatalogCount: 0, totalMatches: 0 });
  const catalogAbortRef = useRef<AbortController | null>(null);

  // Unlisted Custom Item Request (client_goods_registration)
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customItemName, setCustomItemName] = useState("");
  const [customItemQty, setCustomItemQty] = useState("1");
  const [customItemUnitCode, setCustomItemUnitCode] = useState("CARTON");
  const [customItemUnitCustom, setCustomItemUnitCustom] = useState("");
  const [customItemNotes, setCustomItemNotes] = useState("");

  // Camera Barcode Scanner
  const [cameraOpen, setCameraOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraRef = useRef<CameraBarcodeScanner | null>(null);

  // Exit PIN Modal (Locked Counter Tab mode)
  const [exitPinModalOpen, setExitPinModalOpen] = useState(false);
  const [exitPinInput, setExitPinInput] = useState("");
  const [exitPinError, setExitPinError] = useState<string | null>(null);
  const [unlockedTab, setUnlockedTab] = useState(false);

  // Idle Auto-Reset Timer
  const lastActivityRef = useRef<number>(0);
  const [idleRemainingSec, setIdleRemainingSec] = useState<number | null>(null);

  // Toast / Status
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 4000);
  }, []);

  // Wipe ONLY customer session state (keeping kiosk device pairing intact)
  const resetCustomerSession = useCallback(
    (toastMsg?: string) => {
      setCustomerName("");
      setCustomerPhone("");
      setCustomerCardCode("");
      setActiveTicket(null);
      setCart([]);
      setCartNotes("");
      setCatalogSearch("");
      setSelectedTemplate("ALL");
      setSelectedCategory("ALL");
      setAvailabilityFilter("ALL");
      setUnitFilter("ALL");
      setCatalogPage(1);
      setShowCustomForm(false);
      setCustomItemName("");
      setCustomItemQty("1");
      setCustomItemNotes("");
      setIdleRemainingSec(null);
      cameraRef.current?.stop();
      setCameraOpen(false);
      if (toastMsg) showToast(toastMsg);
    },
    [showToast]
  );

  // Hydrate credentials from URL (?deviceId=&token=) or localStorage on mount
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active || typeof window === "undefined") return;
      const sp = new URLSearchParams(window.location.search);
      const urlDeviceId = (sp.get("deviceId") || "").trim();
      const urlToken = (sp.get("token") || "").trim();
      const urlLocked = sp.get("mode") === "locked_tab";
      const urlScreen: "KIOSK_GATE" | "GOODS_REGISTRATION_SCREEN" =
        sp.get("screen") === "goods_registration"
          ? "GOODS_REGISTRATION_SCREEN"
          : "KIOSK_GATE";
      if (urlDeviceId && urlToken) {
        const nextCreds: StoredKioskCreds = {
          deviceId: urlDeviceId,
          token: urlToken,
          lockedTab: urlLocked,
          screenMode: urlScreen,
        };
        saveStoredKioskCreds(nextCreds);
        setCreds(nextCreds);
        // Strip token from browser URL cleanly so it never lingers in address bar/history
        window.history.replaceState({}, "", "/portal/kiosk");
      } else {
        const stored = loadStoredKioskCreds();
        if (stored) setCreds(stored);
      }
      setCredChecked(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Fetch public branding when unpaired
  useEffect(() => {
    if (!credChecked || creds) return;
    fetch("/api/portal/kiosk?action=branding", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { branding?: KioskBranding } | null) => {
        if (d?.branding) setBranding(d.branding);
      })
      .catch(() => null);
  }, [credChecked, creds]);

  // Authenticated Kiosk Fetch Helper (strictly sends ONLY X-Kiosk-* headers, handles 403 DEVICE_REVOKED immediately)
  const kioskFetch = useCallback(
    async (url: string, init?: RequestInit): Promise<Response | null> => {
      if (!creds) return null;
      const headers = new Headers(init?.headers || {});
      headers.set("X-Kiosk-Device-Id", creds.deviceId);
      headers.set("X-Kiosk-Token", creds.token);
      if (init?.body && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      const res = await fetch(url, {
        ...init,
        headers,
        credentials: "omit", // Zero cross-contamination with staff session cookies!
        cache: "no-store",
      });
      if (res.status === 403) {
        const body = (await res.clone().json().catch(() => ({}))) as {
          code?: string;
          error?: string;
          clearCredentials?: boolean;
        };
        if (body.code === "DEVICE_REVOKED" || body.clearCredentials) {
          saveStoredKioskCreds(null);
          setCreds(null);
          setDevice(null);
          resetCustomerSession();
          setRevokedNotice(
            body.error || "تم إلغاء صلاحية جهاز الكشك من إدارة المنشأة (403 DEVICE_REVOKED)."
          );
          return null;
        }
        if (body.code === "DEVICE_SUSPENDED") {
          setRevokedNotice(body.error || "تم إيقاف هذا الجهاز مؤقتاً من قبل الإدارة.");
          return null;
        }
      }
      return res;
    },
    [creds, resetCustomerSession]
  );

  const activeTicketId = activeTicket?.id || "";

  // Sync Kiosk Device Config + Active Ticket Status (initial + 3.5s polling while ticket is active)
  const refreshStatus = useCallback(async () => {
    if (!creds) return;
    const qs = new URLSearchParams({ action: "status" });
    if (activeTicketId) qs.set("ticketId", activeTicketId);
    const res = await kioskFetch(`/api/portal/kiosk?${qs.toString()}`);
    if (!res?.ok) return;
    const data = (await res.json()) as {
      branding?: KioskBranding;
      device?: KioskDeviceInfo;
      unitOptions?: TenantUnitOfMeasureOption[];
      templates?: PortalCategoryTemplateSpec[];
      ticket?: CustomerTicketState | null;
    };
    setRevokedNotice(null);
    if (data.branding) setBranding(data.branding);
    if (data.device) setDevice(data.device);
    if (Array.isArray(data.unitOptions)) setUnitOptions(data.unitOptions);
    if (Array.isArray(data.templates) && data.templates.length > 0) setTemplates(data.templates);
    if (data.ticket) {
      setActiveTicket(data.ticket);
    }
  }, [creds, activeTicketId, kioskFetch]);

  useEffect(() => {
    if (!creds) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void refreshStatus();
    });
    return () => {
      active = false;
    };
  }, [creds, refreshStatus]);

  // Poll status automatically when waiting for entry approval or fulfillment updates
  useEffect(() => {
    if (!creds || !activeTicket) return;
    if (activeTicket.gateState === "EXITED" || activeTicket.gateState === "CANCELLED") return;
    const id = window.setInterval(() => {
      void refreshStatus();
    }, 3500);
    return () => window.clearInterval(id);
  }, [creds, activeTicket, refreshStatus]);

  const isDirectGoodsRegScreen = Boolean(
    device?.screenMode === "GOODS_REGISTRATION_SCREEN" ||
      (!device && creds?.screenMode === "GOODS_REGISTRATION_SCREEN")
  );
  const isCatalogInteractive = Boolean(
    activeTicket?.gateState === "GATE_APPROVED" || (!activeTicket && isDirectGoodsRegScreen)
  );

  // Load customer-safe, category-faceted, 60/page catalog when in GATE_APPROVED state OR directly on GOODS_REGISTRATION_SCREEN
  useEffect(() => {
    if (!creds || !isCatalogInteractive) return;
    const timer = window.setTimeout(() => {
      catalogAbortRef.current?.abort();
      const controller = new AbortController();
      catalogAbortRef.current = controller;
      setCatalogLoading(true);
      const qs = new URLSearchParams({
        action: "catalog",
        page: String(catalogPage),
        limit: "60",
      });
      if (catalogSearch.trim()) qs.set("q", catalogSearch.trim());
      if (selectedTemplate !== "ALL") qs.set("templateKey", selectedTemplate);
      if (selectedCategory !== "ALL") qs.set("category", selectedCategory);
      if (availabilityFilter !== "ALL") qs.set("availability", availabilityFilter);
      if (unitFilter !== "ALL") qs.set("unitCode", unitFilter);

      kioskFetch(`/api/portal/kiosk?${qs.toString()}`, { signal: controller.signal })
        .then((r) => (r && r.ok ? r.json() : null))
        .then(
          (
            d: {
              items?: KioskCatalogItem[];
              totalCatalogCount?: number;
              totalMatches?: number;
              pagination?: CatalogPaginationMeta;
              categoryFacets?: CatalogCategoryFacet[];
              templateFacets?: CatalogTemplateFacet[];
              availableUnits?: Array<{ unitCode: string; displayUnitLabel: string }>;
            } | null
          ) => {
            if (!d || controller.signal.aborted) return;
            setCatalogItems(Array.isArray(d.items) ? d.items : []);
            setCatalogMeta({
              totalCatalogCount: Number(d.totalCatalogCount || 0),
              totalMatches: Number(d.totalMatches || 0),
            });
            if (d.pagination) setCatalogPagination(d.pagination);
            if (Array.isArray(d.categoryFacets)) setCategoryFacets(d.categoryFacets);
            if (Array.isArray(d.templateFacets)) setTemplateFacets(d.templateFacets);
            if (Array.isArray(d.availableUnits)) setAvailableUnits(d.availableUnits);
          }
        )
        .catch(() => null)
        .finally(() => {
          if (!controller.signal.aborted) setCatalogLoading(false);
        });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [
    creds,
    isCatalogInteractive,
    catalogPage,
    catalogSearch,
    selectedTemplate,
    selectedCategory,
    availabilityFilter,
    unitFilter,
    kioskFetch,
  ]);

  // Idle Auto-Reset (60-120s) wiping customer data cleanly before next buyer approaches
  useEffect(() => {
    const hasCustomerData = Boolean(
      activeTicket || cart.length > 0 || customerName.trim() || customerPhone.trim()
    );
    if (!device || !hasCustomerData) return;

    const timeoutSec = Math.max(30, device.idleTimeoutSec || 90);
    lastActivityRef.current = Date.now();
    const markActive = () => {
      lastActivityRef.current = Date.now();
    };
    const events = ["pointerdown", "keydown", "touchstart", "click"] as const;
    for (const ev of events) window.addEventListener(ev, markActive, { passive: true });

    const interval = window.setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - lastActivityRef.current) / 1000);
      const rem = timeoutSec - elapsedSec;
      if (rem <= 0) {
        resetCustomerSession("تم إعادة ضبط الشاشة تلقائياً للعميل التالي");
      } else if (rem <= 15) {
        setIdleRemainingSec(rem);
      } else {
        setIdleRemainingSec(null);
      }
    }, 1000);

    return () => {
      for (const ev of events) window.removeEventListener(ev, markActive);
      window.clearInterval(interval);
    };
  }, [device, activeTicket, cart.length, customerName, customerPhone, resetCustomerSession]);

  // Add catalog item to kiosk cart
  const addCatalogItemToCart = useCallback(
    (item: KioskCatalogItem, preferredUnitCode?: string) => {
      const tier =
        (preferredUnitCode
          ? item.unitTiers.find(
              (t) => t.unitCode.toUpperCase() === preferredUnitCode.toUpperCase()
            )
          : undefined) ||
        item.unitTiers[0] || {
          unitCode: item.baseUnitCode || "PIECE",
          unitLabel: item.baseUnitLabel || "حبة",
          multiplierToBase: 1,
          unitPrice: 0,
        };

      setCart((prev) => {
        const idx = prev.findIndex(
          (l) => l.itemId === item.id && l.unitCode.toUpperCase() === tier.unitCode.toUpperCase()
        );
        if (idx >= 0) {
          return prev.map((l, i) => (i === idx ? { ...l, quantity: l.quantity + 1 } : l));
        }
        return [
          ...prev,
          {
            key: `kc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            itemId: item.id,
            sku: item.sku,
            description: item.nameAr,
            unitCode: tier.unitCode,
            unitLabel: tier.unitLabel,
            customUnitLabel: "",
            factorToBase: tier.multiplierToBase || 1,
            quantity: 1,
            unitPrice: tier.unitPrice,
            isUnlistedCustom: false,
            notes: "",
            unitTiers: item.unitTiers,
          },
        ];
      });
      showToast(`✅ تمت الإضافة: ${item.nameAr} (${tier.unitLabel})`);
    },
    [showToast]
  );

  // Barcode scan lookup (HID + Camera -> /api/portal/kiosk?action=barcode)
  const handleKioskBarcodeScan = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code || !isCatalogInteractive) return;
      const res = await kioskFetch(
        `/api/portal/kiosk?action=barcode&code=${encodeURIComponent(code)}`
      );
      if (!res?.ok) return;
      const data = (await res.json()) as {
        found?: boolean;
        match?: {
          itemId: string;
          sku: string;
          nameAr: string;
          unitCode: string;
          unitLabel: string;
          multiplierToBase: number;
          unitPrice: number;
          inStock: boolean;
        } | null;
      };
      if (!data.found || !data.match) {
        playScanFeedback("error");
        showToast(`⚠️ الباركود (${code}) غير مسجل — يمكنك إضافته كصنف مخصص`);
        return;
      }
      playScanFeedback("success");
      const m = data.match;
      setCart((prev) => {
        const idx = prev.findIndex(
          (l) => l.itemId === m.itemId && l.unitCode.toUpperCase() === m.unitCode.toUpperCase()
        );
        if (idx >= 0) {
          return prev.map((l, i) => (i === idx ? { ...l, quantity: l.quantity + 1 } : l));
        }
        return [
          ...prev,
          {
            key: `kc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            itemId: m.itemId,
            sku: m.sku,
            description: m.nameAr,
            unitCode: m.unitCode,
            unitLabel: m.unitLabel,
            customUnitLabel: "",
            factorToBase: m.multiplierToBase || 1,
            quantity: 1,
            unitPrice: m.unitPrice,
            isUnlistedCustom: false,
            notes: "",
            unitTiers: [
              {
                unitCode: m.unitCode,
                unitLabel: m.unitLabel,
                multiplierToBase: m.multiplierToBase || 1,
                unitPrice: m.unitPrice,
              },
            ],
          },
        ];
      });
      showToast(`✅ تم مسح: ${m.nameAr} (${m.unitLabel})`);
    },
    [isCatalogInteractive, kioskFetch, showToast]
  );

  // HID wedge listener active during Goods Registration
  useEffect(() => {
    if (!creds || !isCatalogInteractive) return;
    const hid = new HidWedgeScanner({
      onScan: (evt) => void handleKioskBarcodeScan(evt.code),
    });
    hid.start();
    return () => hid.stop();
  }, [creds, isCatalogInteractive, handleKioskBarcodeScan]);

  useEffect(() => {
    return () => {
      cameraRef.current?.stop();
    };
  }, []);

  async function toggleCameraScanner() {
    if (cameraOpen) {
      cameraRef.current?.stop();
      setCameraOpen(false);
      return;
    }
    setCameraOpen(true);
    setTimeout(async () => {
      if (!videoRef.current) return;
      if (!cameraRef.current) cameraRef.current = new CameraBarcodeScanner();
      const ok = await cameraRef.current.start({
        videoEl: videoRef.current,
        facingMode: "environment",
        onScan: (evt) => void handleKioskBarcodeScan(evt.code),
        onError: (msg) => {
          setCameraOpen(false);
          showToast(msg);
        },
      });
      if (!ok) setCameraOpen(false);
    }, 60);
  }

  // Step 1: Request Gate Entry (customer name/phone are optional for direct cash walk-ins)
  async function handleRequestEntry(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const res = await kioskFetch("/api/portal/kiosk", {
        method: "POST",
        headers: {
          "X-Idempotency-Key": `kiosk-entry-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        },
        body: JSON.stringify({
          action: "REQUEST_ENTRY",
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          customerCardCode: customerCardCode.trim() || null,
        }),
      });
      if (!res) return;
      const data = (await res.json()) as { error?: string; ticket?: CustomerTicketState };
      if (!res.ok || !data.ticket) {
        showToast(data.error || "تعذر تسجيل طلب الدخول");
        return;
      }
      setActiveTicket(data.ticket);
      showToast(`✅ تم إصدار رقم الدور ${data.ticket.queueToken} — بانتظار موافقة الموظف`);
    } finally {
      setBusy(false);
    }
  }

  // Step 2: Add Custom / Unlisted Item to Cart
  function handleAddCustomItem(e: React.FormEvent) {
    e.preventDefault();
    if (!customItemName.trim()) return;
    const qty = Math.max(0.01, Number(customItemQty) || 1);
    const matchedUom = unitOptions.find((u) => u.code === customItemUnitCode);
    const label =
      customItemUnitCode === "OTHER"
        ? customItemUnitCustom.trim() || "وحدة مخصصة"
        : matchedUom?.nameAr || "كرتون";
    setCart((prev) => [
      ...prev,
      {
        key: `kc-custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        itemId: null,
        sku: "",
        description: customItemName.trim(),
        unitCode: customItemUnitCode,
        unitLabel: label,
        customUnitLabel: customItemUnitCode === "OTHER" ? label : "",
        factorToBase: 1,
        quantity: qty,
        unitPrice: 0,
        isUnlistedCustom: true,
        notes: customItemNotes.trim(),
        unitTiers: [],
      },
    ]);
    setCustomItemName("");
    setCustomItemQty("1");
    setCustomItemUnitCustom("");
    setCustomItemNotes("");
    setShowCustomForm(false);
    showToast("✅ تم إضافة الصنف المخصص إلى طلبك");
  }

  // Step 3: Submit Registered Goods -> SELF_REGISTERED (supports both GATE_APPROVED and direct GOODS_REGISTRATION_SCREEN, with optional customer details)
  async function handleSubmitGoods() {
    if (busy || cart.length === 0) return;
    const isDirect = !activeTicket && isDirectGoodsRegScreen;
    if (!isDirect && !activeTicket) return;
    setBusy(true);
    try {
      const itemsPayload = cart.map((l) => ({
        itemId: l.itemId,
        description: l.description,
        unitCode: l.unitCode,
        unitLabel: l.unitCode === "OTHER" ? l.customUnitLabel || l.unitLabel : l.unitLabel,
        customUnitLabel: l.unitCode === "OTHER" ? l.customUnitLabel || l.unitLabel : null,
        factorToBase: l.factorToBase,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        isUnlistedCustom: l.isUnlistedCustom,
        notes: l.notes || null,
      }));

      const res = await kioskFetch("/api/portal/kiosk", {
        method: "POST",
        headers: {
          "X-Idempotency-Key": isDirect
            ? `kiosk-direct-goods-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
            : `kiosk-goods-${activeTicket!.id}-${Date.now()}`,
        },
        body: JSON.stringify(
          isDirect
            ? {
                action: "DIRECT_REGISTER_GOODS",
                customerName: customerName.trim(),
                customerPhone: customerPhone.trim(),
                customerCardCode: customerCardCode.trim() || null,
                notes: cartNotes.trim(),
                items: itemsPayload,
              }
            : {
                action: "REGISTER_GOODS",
                ticketId: activeTicket!.id,
                notes: cartNotes.trim(),
                items: itemsPayload,
              }
        ),
      });
      if (!res) return;
      const data = (await res.json()) as { error?: string; ticket?: CustomerTicketState };
      if (!res.ok || !data.ticket) {
        showToast(data.error || "تعذر إرسال الطلب");
        return;
      }
      setActiveTicket(data.ticket);
      cameraRef.current?.stop();
      setCameraOpen(false);
      showToast(`✅ تم إرسال طلبك (${data.ticket.queueToken}) إلى الكاشير بنجاح`);
    } finally {
      setBusy(false);
    }
  }

  function printProformaSlip(ticket: CustomerTicketState, format: PrintPaperFormat) {
    void printUasDocument({
      titleAr:
        format === "THERMAL_80MM"
          ? `تذكرة الدور وطلب عميل — ${ticket.queueToken}`
          : `ملخص طلب مبدئي (بوابة العملاء) — ${ticket.queueToken}`,
      titleEn: `Customer Gate Queue Token ${ticket.queueToken}`,
      documentNumber: ticket.invoiceNumber || ticket.requestNumber,
      documentDate: formatIsoToDmy(ticket.queueDate),
      currency: ticket.currency,
      status: ticket.gateState === "PAID_COLLECTED" || ticket.gateState === "EXITED" ? "POSTED" : "DRAFT",
      format,
      letterhead: {
        companyNameAr: branding.tenantNameAr,
        companyNameEn: branding.tenantNameEn,
        logoUrl: branding.logoUrl,
        phone: branding.contactPhone || undefined,
        address: branding.contactAddress || undefined,
        primaryColor: branding.primaryColor,
        accentColor: branding.accentColor,
        tenantSlug: branding.tenantSlug,
      },
      metadata: [
        { labelAr: "رقم الدور", value: ticket.queueToken },
        { labelAr: "العميل", value: ticket.customerName },
        ...(ticket.customerPhone ? [{ labelAr: "الجوال", value: ticket.customerPhone }] : []),
        { labelAr: "الحالة", value: STATE_LABEL_AR[ticket.gateState] },
        ...(ticket.receiptVoucherNumber
          ? [{ labelAr: "سند القبض", value: ticket.receiptVoucherNumber }]
          : []),
      ],
      summaryCards: [
        {
          labelAr: "الإجمالي التقديري",
          value: formatMoney(ticket.totalConfirmed || ticket.totalEstimated, ticket.currency),
        },
        ...(ticket.paidAmount > 0
          ? [
              {
                labelAr: "المدفوع",
                value: formatMoney(ticket.paidAmount, ticket.currency),
                tone: "emerald" as const,
              },
            ]
          : []),
      ],
      tables: [
        {
          headingAr: "الأصناف المسجلة",
          columns: [
            { key: "desc", labelAr: "الصنف" },
            { key: "unit", labelAr: "الوحدة" },
            { key: "qty", labelAr: "الكمية", numeric: true },
            { key: "total", labelAr: "الإجمالي", numeric: true },
          ],
          rows: ticket.lines.map((l) => ({
            desc: l.isUnlistedCustom ? `${l.description} (طلب خاص)` : l.description,
            unit: l.unitLabel,
            qty: fmtNum(l.quantity),
            total: l.lineTotal > 0 ? fmtNum(l.lineTotal) : "يُحدد عند الكاشير",
          })),
        },
      ],
      qrHash: ticket.qrVerificationHash || undefined,
    });
  }

  async function handleVerifyExitPin(e: React.FormEvent) {
    e.preventDefault();
    setExitPinError(null);
    const res = await kioskFetch("/api/portal/kiosk", {
      method: "POST",
      body: JSON.stringify({ action: "VERIFY_EXIT_PIN", pin: exitPinInput.trim() }),
    });
    if (!res) return;
    const data = (await res.json()) as { valid?: boolean; error?: string };
    if (!data.valid) {
      setExitPinError(data.error || "رمز الخروج غير صحيح");
      return;
    }
    setUnlockedTab(true);
    setExitPinModalOpen(false);
    setExitPinInput("");
  }

  const cartTotal = useMemo(
    () =>
      Math.round(
        cart.reduce(
          (s, l) => s + Math.max(0, l.quantity) * Math.max(0, l.unitPrice),
          0
        ) * 100
      ) / 100,
    [cart]
  );

  const visibleSubCategories = useMemo(() => {
    const base =
      selectedTemplate === "ALL"
        ? categoryFacets
        : categoryFacets.filter((c) => c.templateKey === selectedTemplate);
    return base.slice(0, 24);
  }, [categoryFacets, selectedTemplate]);

  const templateCountMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const tf of templateFacets) m.set(tf.templateKey, tf.count);
    return m;
  }, [templateFacets]);

  const hasActiveCatalogFilters = Boolean(
    selectedTemplate !== "ALL" ||
      selectedCategory !== "ALL" ||
      availabilityFilter !== "ALL" ||
      unitFilter !== "ALL" ||
      catalogSearch.trim()
  );

  const isLockedTabMode = Boolean(device?.mode === "LOCKED_COUNTER_TAB" || creds?.lockedTab);

  // --- Screen A: Revoked or Unpaired Device ---
  if (!creds) {
    return (
      <div
        dir="rtl"
        data-testid="kiosk-pairing-screen"
        className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center p-4"
      >
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 shadow-xl p-6 space-y-5">
          <div className="text-center space-y-2">
            {branding.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={branding.logoUrl}
                alt={branding.tenantNameAr}
                className="w-16 h-16 mx-auto rounded-2xl object-contain border border-slate-200 p-1"
              />
            )}
            <h1 className="text-xl font-black">{branding.tenantNameAr}</h1>
            <p className="text-xs text-slate-500 font-bold">
              بوابة العملاء الحضورية — الخدمة الذاتية (الكشك / التبويب المقفل)
            </p>
          </div>

          {revokedNotice && (
            <div
              data-testid="kiosk-revoked-banner"
              className="p-3.5 rounded-2xl bg-rose-50 border border-rose-300 text-rose-800 text-xs font-bold flex items-start gap-2"
            >
              <Ban className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{revokedNotice}</span>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsedQuick = parsePairingInput(quickPairingPaste);
              if (parsedQuick) {
                saveStoredKioskCreds(parsedQuick);
                setCreds(parsedQuick);
                setRevokedNotice(null);
                return;
              }
              if (!manualDeviceId.trim() || !manualToken.trim()) return;
              const next: StoredKioskCreds = {
                deviceId: manualDeviceId.trim(),
                token: manualToken.trim(),
              };
              saveStoredKioskCreds(next);
              setCreds(next);
              setRevokedNotice(null);
            }}
            className="space-y-3 text-xs"
          >
            <div>
              <label htmlFor={`${uid}-quick`} className="block font-bold mb-1">
                لصق رابط الإقران أو بيانات QR (إقران بضغطة واحدة)
              </label>
              <input
                id={`${uid}-quick`}
                dir="ltr"
                value={quickPairingPaste}
                onChange={(e) => setQuickPairingPaste(e.target.value)}
                placeholder="https://.../portal/kiosk?deviceId=...&token=..."
                className="w-full rounded-xl border border-emerald-400 px-3 py-2 font-mono text-[11px]"
              />
            </div>
            <div className="text-center text-[10px] font-bold text-slate-400">— أو الإدخال اليدوي —</div>
            <div>
              <label htmlFor={`${uid}-dev`} className="block font-bold mb-1">
                معرف جهاز الكشك (Device ID)
              </label>
              <input
                id={`${uid}-dev`}
                dir="ltr"
                value={manualDeviceId}
                onChange={(e) => setManualDeviceId(e.target.value)}
                placeholder="kiosk-... / gregs-..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 font-mono font-bold"
              />
            </div>
            <div>
              <label htmlFor={`${uid}-tok`} className="block font-bold mb-1">
                رمز الإقران (Pairing Token)
              </label>
              <input
                id={`${uid}-tok`}
                type="password"
                dir="ltr"
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
                placeholder="uksk_..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 font-mono font-bold"
              />
            </div>
            <button
              type="submit"
              style={{ backgroundColor: branding.primaryColor }}
              className="w-full py-3 rounded-2xl text-white font-black text-sm shadow-md"
            >
              تفعيل وإقران شاشة العملاء
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div
      dir="rtl"
      data-testid="kiosk-active-app"
      className="min-h-screen bg-slate-50 text-slate-900 flex flex-col"
    >
      {/* Clean Branded Kiosk Header (ZERO admin/staff navigation links!) */}
      <header
        style={{ borderBottomColor: branding.primaryColor }}
        className="bg-white border-b-4 px-4 py-3 shadow-xs sticky top-0 z-20"
      >
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {branding.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={branding.logoUrl}
                alt={branding.tenantNameAr}
                className="w-11 h-11 rounded-xl object-contain border border-slate-200 p-1 bg-white"
              />
            )}
            <div>
              <h1 className="text-base sm:text-lg font-black leading-tight">
                {branding.tenantNameAr}
              </h1>
              <div className="text-[11px] font-bold text-slate-500 flex flex-wrap items-center gap-1.5">
                <span>
                  {isDirectGoodsRegScreen
                    ? "شاشة تسجيل طلبات البضاعة"
                    : "بوابة الخدمة الذاتية للعملاء"}{" "}
                  • {device?.label || creds.deviceId}
                </span>
                <span
                  data-testid="kiosk-screen-mode-badge"
                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                    isDirectGoodsRegScreen
                      ? "bg-indigo-100 text-indigo-800"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  {isDirectGoodsRegScreen ? "تسجيل بضاعة مباشر" : "بوابة دخول"}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {idleRemainingSec !== null && (
              <span
                data-testid="kiosk-idle-countdown"
                className="px-3 py-1 rounded-full bg-amber-100 text-amber-900 text-xs font-black animate-pulse"
              >
                إعادة ضبط خلال {idleRemainingSec} ث
              </span>
            )}
            {activeTicket && (
              <span
                style={{ backgroundColor: branding.primaryColor }}
                className="px-3 py-1.5 rounded-xl text-white font-mono font-black text-sm shadow-xs"
              >
                دور: {activeTicket.queueToken}
              </span>
            )}
            {isLockedTabMode && !unlockedTab && (
              <button
                type="button"
                data-testid="kiosk-locked-tab-pin-btn"
                onClick={() => setExitPinModalOpen(true)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-300 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>تبويب مقفل</span>
              </button>
            )}
            {unlockedTab && (
              <button
                type="button"
                onClick={() => {
                  saveStoredKioskCreds(null);
                  setCreds(null);
                  setUnlockedTab(false);
                }}
                className="px-2.5 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-extrabold"
              >
                فصل الشاشة
              </button>
            )}
          </div>
        </div>
      </header>

      {notice && (
        <div className="max-w-5xl w-full mx-auto px-4 pt-3">
          <div className="p-3 rounded-2xl bg-emerald-600 text-white text-xs font-extrabold shadow-sm">
            {notice}
          </div>
        </div>
      )}

      {/* Exit PIN Modal for Locked Counter Tab */}
      {exitPinModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="font-black text-sm flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-600" />
                <span>إلغاء قفل التبويب (للموظف فقط)</span>
              </div>
              <button
                type="button"
                onClick={() => setExitPinModalOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleVerifyExitPin} className="space-y-3 text-xs">
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={exitPinInput}
                onChange={(e) => setExitPinInput(e.target.value)}
                placeholder="أدخل رمز الخروج (4 أرقام)"
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-center font-mono text-lg tracking-widest font-black"
              />
              {exitPinError && <div className="text-rose-600 font-bold">{exitPinError}</div>}
              <button
                type="submit"
                style={{ backgroundColor: branding.primaryColor }}
                className="w-full py-2.5 rounded-xl text-white font-black"
              >
                تحقق وإلغاء القفل
              </button>
            </form>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-5xl w-full mx-auto p-4 space-y-4">
        {/* STEP 1: Customer Entry Registration (KIOSK_GATE mode only) */}
        {!activeTicket && !isDirectGoodsRegScreen && (
          <div
            data-testid="kiosk-entry-step"
            className="max-w-xl mx-auto mt-4 bg-white rounded-3xl border border-slate-200 shadow-lg p-6 space-y-5"
          >
            <div className="text-center space-y-1">
              <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-700 mb-1">
                <UserCheck className="w-7 h-7" />
              </div>
              <h2 className="text-xl font-black">أهلاً بك — ابدأ طلبك المباشر</h2>
              <p className="text-xs text-slate-500 font-bold">
                يمكنك البدء مباشرة كعميل نقدي حضوري، أو إدخال اسمك/جوالك لمطابقة حسابك السابق (جميع الحقول اختيارية)
              </p>
            </div>

            <form onSubmit={handleRequestEntry} className="space-y-3.5 text-sm">
              <div>
                <label htmlFor={`${uid}-cname`} className="block text-xs font-extrabold mb-1">
                  اسم العميل أو المحل (اختياري)
                </label>
                <input
                  id={`${uid}-cname`}
                  data-testid="kiosk-customer-name-input"
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="اختياري — اتركه فارغاً للبيع النقدي المباشر"
                  className="w-full rounded-2xl border border-slate-300 px-4 py-3 font-bold"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-cphone`} className="block text-xs font-extrabold mb-1">
                  رقم الجوال (اختياري — لمطابقة حسابك السابق تلقائياً)
                </label>
                <input
                  id={`${uid}-cphone`}
                  data-testid="kiosk-customer-phone-input"
                  type="tel"
                  dir="ltr"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="77xxxxxxx (اختياري)"
                  className="w-full rounded-2xl border border-slate-300 px-4 py-3 font-mono font-bold text-right"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-ccard`} className="block text-xs font-extrabold mb-1">
                  أو رمز بطاقة العميل / QR (اختياري)
                </label>
                <div className="relative">
                  <QrCode className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id={`${uid}-ccard`}
                    type="text"
                    dir="ltr"
                    value={customerCardCode}
                    onChange={(e) => setCustomerCardCode(e.target.value)}
                    placeholder="CUST-0001"
                    className="w-full rounded-2xl border border-slate-300 pr-10 pl-4 py-2.5 font-mono text-xs"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                data-testid="kiosk-request-entry-btn"
                style={{ backgroundColor: branding.primaryColor }}
                className="w-full py-3.5 rounded-2xl text-white font-black text-base shadow-md disabled:opacity-45"
              >
                {busy ? "جاري إصدار رقم الدور..." : "طلب الدخول وإصدار رقم الدور"}
              </button>
            </form>
          </div>
        )}

        {/* STEP 1B: Waiting for Staff Entry Approval */}
        {activeTicket && activeTicket.gateState === "PENDING_ENTRY_APPROVAL" && (
          <div
            data-testid="kiosk-waiting-approval-step"
            className="max-w-lg mx-auto mt-6 bg-white rounded-3xl border-2 border-amber-300 shadow-xl p-8 text-center space-y-4"
          >
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-amber-100 text-amber-700 animate-pulse">
              <Clock className="w-8 h-8" />
            </div>
            <div className="text-xs font-bold text-slate-500">رقم دورك الحالي</div>
            <div
              style={{ color: branding.primaryColor }}
              className="text-5xl font-mono font-black tracking-wider"
            >
              {activeTicket.queueToken}
            </div>
            <h2 className="text-lg font-black text-amber-900">
              بانتظار موافقة الموظف للدخول
            </h2>
            <p className="text-xs text-slate-600 font-bold">
              مرحباً <strong>{activeTicket.customerName}</strong>
              {activeTicket.isReturningCustomer ? " (تم التعرف على حسابك السابق)" : ""}.
              ستُفتح شاشة تسجيل الأصناف تلقائياً فور موافقة الموظف.
            </p>
            <div className="flex justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => void refreshStatus()}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>تحديث الحالة</span>
              </button>
              <button
                type="button"
                onClick={() => resetCustomerSession()}
                className="px-4 py-2 rounded-xl border border-rose-300 text-rose-700 text-xs font-bold"
              >
                إلغاء والبدء من جديد
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: Goods Registration (Catalog Search + 7 Templates + Barcode + Multi-Unit + Unlisted Request)
            Shown either after staff approves entry (KIOSK_GATE) OR immediately on GOODS_REGISTRATION_SCREEN */}
        {isCatalogInteractive && (
          <div className="space-y-3" data-testid="kiosk-goods-registration-step">
            {isDirectGoodsRegScreen && !activeTicket && (
              <div
                data-testid="kiosk-direct-goods-customer-bar"
                className="bg-white rounded-3xl border-2 border-indigo-200 p-4 shadow-xs space-y-2"
              >
                <div className="font-black text-sm text-indigo-900 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <UserCheck className="w-4 h-4 text-indigo-600" />
                    <span>تسجيل طلب بضاعة مباشر — اختر الأصناف وأرسل طلبك فوراً</span>
                  </span>
                  <span className="text-[11px] font-bold text-slate-500">
                    بيانات العميل اختيارية للبيع النقدي المباشر
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  <input
                    type="text"
                    data-testid="kiosk-direct-customer-name"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="اسم العميل أو المحل (اختياري)"
                    className="rounded-xl border border-slate-300 px-3 py-2 font-bold"
                  />
                  <input
                    type="tel"
                    dir="ltr"
                    data-testid="kiosk-direct-customer-phone"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="رقم الجوال — اختياري (77xxxxxxx)"
                    className="rounded-xl border border-slate-300 px-3 py-2 font-mono font-bold text-right"
                  />
                  <input
                    type="text"
                    dir="ltr"
                    value={customerCardCode}
                    onChange={(e) => setCustomerCardCode(e.target.value)}
                    placeholder="أو بطاقة العميل / QR (اختياري)"
                    className="rounded-xl border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
            )}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Catalog Browser (7 cols) */}
            <div className="lg:col-span-7 bg-white rounded-3xl border border-slate-200 p-4 space-y-3 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-black text-sm flex items-center gap-1.5">
                  <Package className="w-4 h-4 text-emerald-600" />
                  <span>اختر الأصناف ({fmtNum(catalogMeta.totalCatalogCount)} صنف)</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void toggleCameraScanner()}
                    className={`px-3 py-1.5 rounded-xl border text-xs font-extrabold inline-flex items-center gap-1 ${
                      cameraOpen
                        ? "border-sky-500 bg-sky-50 text-sky-800"
                        : "border-slate-300"
                    }`}
                  >
                    {cameraOpen ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
                    <span>{cameraOpen ? "إغلاق الكاميرا" : "مسح باركود"}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="kiosk-toggle-custom-item-btn"
                    onClick={() => setShowCustomForm((v) => !v)}
                    className="px-3 py-1.5 rounded-xl border border-emerald-400 bg-emerald-50 text-emerald-800 text-xs font-extrabold inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>صنف غير مدرج</span>
                  </button>
                </div>
              </div>

              {cameraOpen && (
                <div className="rounded-2xl overflow-hidden bg-slate-950 relative max-w-md mx-auto">
                  <video ref={videoRef} className="w-full h-44 object-cover" muted playsInline />
                  <div className="absolute inset-x-6 top-1/2 h-0.5 bg-emerald-400" />
                </div>
              )}

              {/* Unlisted Custom Item Form (client_goods_registration) */}
              {showCustomForm && (
                <form
                  onSubmit={handleAddCustomItem}
                  className="p-3 rounded-2xl bg-amber-50 border border-amber-300 space-y-2 text-xs"
                >
                  <div className="font-black text-amber-900">إضافة صنف خاص / غير مدرج في القائمة</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      required
                      value={customItemName}
                      onChange={(e) => setCustomItemName(e.target.value)}
                      placeholder="اسم الصنف المطلوب..."
                      className="sm:col-span-2 rounded-xl border border-amber-300 bg-white px-3 py-2 font-bold"
                    />
                    <input
                      type="number"
                      min="0.01"
                      step="any"
                      value={customItemQty}
                      onChange={(e) => setCustomItemQty(e.target.value)}
                      placeholder="الكمية"
                      className="rounded-xl border border-amber-300 bg-white px-3 py-2 font-mono font-bold text-center"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      aria-label="وحدة الصنف الخاص"
                      value={customItemUnitCode}
                      onChange={(e) => setCustomItemUnitCode(e.target.value)}
                      className="rounded-xl border border-amber-300 bg-white px-3 py-2 font-bold"
                    >
                      {unitOptions.map((u) => (
                        <option key={u.code} value={u.code}>
                          {u.nameAr}
                        </option>
                      ))}
                    </select>
                    {customItemUnitCode === "OTHER" ? (
                      <input
                        type="text"
                        required
                        value={customItemUnitCustom}
                        onChange={(e) => setCustomItemUnitCustom(e.target.value)}
                        placeholder="اكتب اسم الوحدة..."
                        className="rounded-xl border border-emerald-400 bg-white px-3 py-2 font-bold"
                      />
                    ) : (
                      <input
                        type="text"
                        value={customItemNotes}
                        onChange={(e) => setCustomItemNotes(e.target.value)}
                        placeholder="ملاحظة / مواصفات إضافية..."
                        className="rounded-xl border border-amber-300 bg-white px-3 py-2"
                      />
                    )}
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCustomForm(false)}
                      className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white font-bold"
                    >
                      إلغاء
                    </button>
                    <button
                      type="submit"
                      style={{ backgroundColor: branding.primaryColor }}
                      className="px-4 py-1.5 rounded-xl text-white font-black"
                    >
                      إضافة للطلب
                    </button>
                  </div>
                </form>
              )}

              {/* 1-Letter Normalized Search Box */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  data-testid="kiosk-catalog-search-input"
                  value={catalogSearch}
                  onChange={(e) => {
                    setCatalogSearch(e.target.value);
                    setCatalogPage(1);
                  }}
                  placeholder="ابحث بحرف واحد أو أكثر (اسم الصنف، علامة، SKU، أو امسح الباركود)..."
                  className="w-full rounded-2xl border border-emerald-400 pr-10 pl-9 py-2.5 text-xs font-bold"
                />
                {catalogLoading ? (
                  <RefreshCw className="w-4 h-4 animate-spin text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2" />
                ) : (
                  <ScanBarcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                )}
              </div>

              {/* 7-Template Commercial Category Tabs with Live Counts */}
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="تصنيفات الكتالوج">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTemplate("ALL");
                    setSelectedCategory("ALL");
                    setCatalogPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold border transition inline-flex items-center gap-1 ${
                    selectedTemplate === "ALL"
                      ? "bg-emerald-600 text-white border-transparent"
                      : "bg-slate-50 border-slate-200 text-slate-700"
                  }`}
                >
                  <span>الكل</span>
                  {catalogMeta.totalCatalogCount > 0 && (
                    <span className="font-mono text-[10px] opacity-80">
                      ({fmtNum(catalogMeta.totalCatalogCount)})
                    </span>
                  )}
                </button>
                {templates.map((tpl) => {
                  const cnt = templateCountMap.get(tpl.templateKey) ?? 0;
                  return (
                    <button
                      key={tpl.templateKey}
                      type="button"
                      onClick={() => {
                        setSelectedTemplate(tpl.templateKey);
                        setSelectedCategory("ALL");
                        setCatalogPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold border transition inline-flex items-center gap-1 ${
                        selectedTemplate === tpl.templateKey
                          ? "bg-emerald-600 text-white border-transparent"
                          : "bg-slate-50 border-slate-200 text-slate-700"
                      }`}
                    >
                      <span>{tpl.shortAr}</span>
                      {cnt > 0 && (
                        <span className="font-mono text-[10px] opacity-80">({fmtNum(cnt)})</span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Sub-Category Chips + Availability & Unit Filters (Full Parity with /client/portal/commercial) */}
              {visibleSubCategories.length > 0 && (
                <div
                  data-testid="kiosk-subcategory-chips"
                  className="flex items-center gap-1.5 overflow-x-auto pb-1"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCategory("ALL");
                      setCatalogPage(1);
                    }}
                    className={`shrink-0 px-2.5 py-1 rounded-full text-[10px] font-extrabold border ${
                      selectedCategory === "ALL"
                        ? "bg-slate-900 text-white border-transparent"
                        : "bg-white border-slate-200 text-slate-600"
                    }`}
                  >
                    كل الأقسام الفرعية
                  </button>
                  {visibleSubCategories.map((cat) => (
                    <button
                      key={cat.category}
                      type="button"
                      onClick={() => {
                        setSelectedCategory(cat.category);
                        setCatalogPage(1);
                      }}
                      className={`shrink-0 px-2.5 py-1 rounded-full text-[10px] font-extrabold border inline-flex items-center gap-1 ${
                        selectedCategory === cat.category
                          ? "bg-indigo-600 text-white border-transparent"
                          : "bg-white border-slate-200 text-slate-700"
                      }`}
                    >
                      <span>{cat.category}</span>
                      <span className="font-mono opacity-75">({fmtNum(cat.count)})</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    aria-label="تصفية التوفر"
                    data-testid="kiosk-availability-filter"
                    value={availabilityFilter}
                    onChange={(e) => {
                      setAvailabilityFilter(e.target.value);
                      setCatalogPage(1);
                    }}
                    className="rounded-xl border border-slate-300 bg-white px-2.5 py-1 font-bold"
                  >
                    <option value="ALL">كل حالات التوفر</option>
                    <option value="AVAILABLE">متوفر الآن</option>
                    <option value="LIMITED">كمية محدودة</option>
                  </select>
                  {availableUnits.length > 0 && (
                    <select
                      aria-label="تصفية الوحدة"
                      data-testid="kiosk-unit-filter"
                      value={unitFilter}
                      onChange={(e) => {
                        setUnitFilter(e.target.value);
                        setCatalogPage(1);
                      }}
                      className="rounded-xl border border-slate-300 bg-white px-2.5 py-1 font-bold"
                    >
                      <option value="ALL">كل الوحدات</option>
                      {availableUnits.map((u) => (
                        <option key={u.unitCode} value={u.unitCode}>
                          {u.displayUnitLabel}
                        </option>
                      ))}
                    </select>
                  )}
                  {hasActiveCatalogFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTemplate("ALL");
                        setSelectedCategory("ALL");
                        setAvailabilityFilter("ALL");
                        setUnitFilter("ALL");
                        setCatalogSearch("");
                        setCatalogPage(1);
                      }}
                      className="px-2.5 py-1 rounded-xl border border-rose-300 text-rose-700 font-bold"
                    >
                      مسح الفلاتر
                    </button>
                  )}
                </div>
                <div className="font-bold text-slate-500">
                  المطابق: <span className="font-mono text-slate-900">{fmtNum(catalogMeta.totalMatches)}</span> صنف
                </div>
              </div>

              {/* Touch-Friendly Catalog Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[460px] overflow-y-auto pr-0.5">
                {catalogItems.length === 0 && !catalogLoading ? (
                  <div className="sm:col-span-2 p-8 text-center text-xs text-slate-500 border border-dashed rounded-2xl">
                    لا توجد أصناف مطابقة — جرّب كلمة أخرى أو اضغط &quot;صنف غير مدرج&quot;.
                  </div>
                ) : (
                  catalogItems.map((it) => (
                    <div
                      key={it.id}
                      className="p-3 rounded-2xl border border-slate-200 hover:border-emerald-400 transition space-y-2 bg-slate-50/40"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-black text-xs leading-snug">{it.nameAr}</div>
                          <div className="text-[10px] text-slate-500 font-mono">
                            {it.sku} {it.brand ? `· ${it.brand}` : ""} {it.categoryLabel ? `· ${it.categoryLabel}` : ""}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                            it.availabilityStatus === "LIMITED"
                              ? "bg-amber-100 text-amber-800"
                              : it.inStock
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-slate-200 text-slate-700"
                          }`}
                        >
                          {it.availabilityStatus === "LIMITED"
                            ? "محدود"
                            : it.inStock
                              ? "متوفر"
                              : "حسب الطلب"}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {it.unitTiers.slice(0, 3).map((tier) => (
                          <button
                            key={`${it.id}-${tier.unitCode}`}
                            type="button"
                            onClick={() => addCatalogItemToCart(it, tier.unitCode)}
                            style={{ borderColor: branding.primaryColor }}
                            className="px-2.5 py-1.5 rounded-xl border bg-white hover:bg-emerald-600 hover:text-white text-[11px] font-extrabold inline-flex items-center gap-1 transition"
                          >
                            <Plus className="w-3 h-3" />
                            <span>{tier.unitLabel}</span>
                            {tier.multiplierToBase > 1 && (
                              <span className="font-mono opacity-75">×{tier.multiplierToBase}</span>
                            )}
                            <span className="font-mono font-black">{fmtNum(tier.unitPrice)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* 60/Page Mobile-Safe Pagination Bar */}
              {catalogPagination.totalPages > 1 && (
                <div
                  data-testid="kiosk-catalog-pagination"
                  className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200 text-[11px]"
                >
                  <button
                    type="button"
                    disabled={catalogPage <= 1 || catalogLoading}
                    onClick={() => setCatalogPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded-xl border border-slate-300 font-bold disabled:opacity-40"
                  >
                    السابق
                  </button>
                  <span className="font-bold text-slate-600">
                    صفحة <span className="font-mono text-slate-900">{catalogPagination.page}</span> من{" "}
                    <span className="font-mono text-slate-900">{catalogPagination.totalPages}</span>{" "}
                    ({fmtNum(catalogItems.length)} / {fmtNum(catalogPagination.filteredTotalCount)})
                  </span>
                  <button
                    type="button"
                    disabled={!catalogPagination.hasMore || catalogLoading}
                    onClick={() => setCatalogPage((p) => p + 1)}
                    className="px-3 py-1.5 rounded-xl border border-slate-300 font-bold disabled:opacity-40"
                  >
                    التالي
                  </button>
                </div>
              )}
            </div>

            {/* Cart & Submit Panel (5 cols) */}
            <div className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 p-4 flex flex-col justify-between space-y-3 shadow-xs">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="font-black text-sm flex items-center gap-1.5">
                    <ShoppingCart className="w-4 h-4 text-emerald-600" />
                    <span>سلة طلبك ({cart.length})</span>
                  </div>
                  {cart.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCart([])}
                      className="text-[11px] text-rose-600 font-bold"
                    >
                      تفريغ السلة
                    </button>
                  )}
                </div>

                {cart.length === 0 ? (
                  <div className="p-8 rounded-2xl border border-dashed border-slate-300 text-center text-xs text-slate-500">
                    اختر الأصناف من القائمة أو امسح الباركود لإضافتها إلى طلبك.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[380px] overflow-y-auto">
                    {cart.map((line) => (
                      <div
                        key={line.key}
                        className="p-2.5 rounded-2xl border border-slate-200 bg-slate-50/60 space-y-2 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-black leading-snug">
                            {line.description}
                            {line.isUnlistedCustom && (
                              <span className="mr-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px]">
                                طلب خاص
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => setCart((prev) => prev.filter((l) => l.key !== line.key))}
                            className="text-rose-600 p-1"
                            aria-label="حذف الصنف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5 items-center">
                          <select
                            aria-label="الوحدة"
                            value={line.unitCode}
                            onChange={(e) => {
                              const nextCode = e.target.value;
                              const tier = line.unitTiers.find(
                                (t) => t.unitCode.toUpperCase() === nextCode.toUpperCase()
                              );
                              const uom = unitOptions.find((u) => u.code === nextCode);
                              setCart((prev) =>
                                prev.map((l) =>
                                  l.key === line.key
                                    ? {
                                        ...l,
                                        unitCode: nextCode,
                                        unitLabel:
                                          tier?.unitLabel ||
                                          (nextCode === "OTHER"
                                            ? l.customUnitLabel || "وحدة مخصصة"
                                            : uom?.nameAr || nextCode),
                                        factorToBase: tier?.multiplierToBase || 1,
                                        unitPrice: tier ? tier.unitPrice : l.unitPrice,
                                      }
                                    : l
                                )
                              );
                            }}
                            className="rounded-xl border border-slate-300 bg-white px-2 py-1.5 font-bold text-[11px]"
                          >
                            {line.unitTiers.map((t) => (
                              <option key={t.unitCode} value={t.unitCode}>
                                {t.unitLabel}
                                {t.multiplierToBase > 1 ? ` ×${t.multiplierToBase}` : ""}
                              </option>
                            ))}
                            {unitOptions
                              .filter(
                                (u) =>
                                  !line.unitTiers.some(
                                    (t) => t.unitCode.toUpperCase() === u.code.toUpperCase()
                                  )
                              )
                              .map((u) => (
                                <option key={u.code} value={u.code}>
                                  {u.nameAr}
                                </option>
                              ))}
                          </select>

                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) =>
                                  prev.map((l) =>
                                    l.key === line.key
                                      ? { ...l, quantity: Math.max(1, l.quantity - 1) }
                                      : l
                                  )
                                )
                              }
                              className="w-7 h-7 rounded-lg border border-slate-300 bg-white font-black"
                            >
                              -
                            </button>
                            <input
                              type="number"
                              min="0.01"
                              step="any"
                              value={line.quantity}
                              onChange={(e) =>
                                setCart((prev) =>
                                  prev.map((l) =>
                                    l.key === line.key
                                      ? { ...l, quantity: Math.max(0.01, Number(e.target.value) || 1) }
                                      : l
                                  )
                                )
                              }
                              className="w-12 rounded-lg border border-slate-300 bg-white py-1 text-center font-mono font-black"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) =>
                                  prev.map((l) =>
                                    l.key === line.key ? { ...l, quantity: l.quantity + 1 } : l
                                  )
                                )
                              }
                              className="w-7 h-7 rounded-lg border border-slate-300 bg-white font-black"
                            >
                              +
                            </button>
                          </div>

                          <div className="text-left font-mono font-black text-emerald-700">
                            {line.unitPrice > 0
                              ? fmtNum(line.quantity * line.unitPrice)
                              : "عند الكاشير"}
                          </div>
                        </div>

                        {line.unitCode === "OTHER" && (
                          <input
                            type="text"
                            value={line.customUnitLabel}
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((l) =>
                                  l.key === line.key
                                    ? {
                                        ...l,
                                        customUnitLabel: e.target.value,
                                        unitLabel: e.target.value.trim() || "وحدة مخصصة",
                                      }
                                    : l
                                )
                              )
                            }
                            placeholder="اكتب اسم الوحدة المخصصة..."
                            className="w-full rounded-xl border border-emerald-400 bg-white px-2.5 py-1.5 text-[11px] font-bold"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2.5 pt-2 border-t border-slate-200">
                <input
                  type="text"
                  value={cartNotes}
                  onChange={(e) => setCartNotes(e.target.value)}
                  placeholder="ملاحظات إضافية للبائع (اختياري)..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
                <div className="flex justify-between items-center text-sm font-black px-1">
                  <span>الإجمالي التقديري:</span>
                  <span className="font-mono text-lg text-emerald-700">
                    {formatMoney(cartTotal, activeTicket?.currency || "YER")}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy || cart.length === 0}
                  data-testid="kiosk-submit-goods-btn"
                  onClick={() => void handleSubmitGoods()}
                  style={{ backgroundColor: branding.primaryColor }}
                  className="w-full py-3.5 rounded-2xl text-white font-black text-sm shadow-md disabled:opacity-45"
                >
                  {busy
                    ? "جاري إرسال الطلب..."
                    : isDirectGoodsRegScreen && !activeTicket
                      ? "تسجيل طلب البضاعة وإصدار رقم الدور"
                      : "تأكيد وإرسال الطلب إلى الكاشير"}
                </button>
              </div>
            </div>
          </div>
          </div>
        )}

        {/* STEP 3: Proforma Order Slip & Live Waiting Status */}
        {activeTicket &&
          !["PENDING_ENTRY_APPROVAL", "GATE_APPROVED"].includes(activeTicket.gateState) && (
            <div
              data-testid="kiosk-waiting-payment-step"
              className="max-w-xl mx-auto mt-4 bg-white rounded-3xl border border-slate-200 shadow-xl p-6 space-y-5 text-center"
            >
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-emerald-100 text-emerald-700">
                <CheckCircle2 className="w-9 h-9" />
              </div>
              <div>
                <div className="text-xs font-bold text-slate-500">رقم الدور</div>
                <div
                  style={{ color: branding.primaryColor }}
                  className="text-5xl font-mono font-black tracking-wider mt-1"
                >
                  {activeTicket.queueToken}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 font-black text-emerald-900 text-sm">
                {STATE_LABEL_AR[activeTicket.gateState]}
              </div>

              {/* Live Progress Stepper */}
              <div className="grid grid-cols-4 gap-1.5 text-[10px] font-extrabold">
                {[
                  { key: "SELF_REGISTERED", label: "مسجّل" },
                  { key: "PREPARING", label: "جاري التجهيز" },
                  { key: "READY_FOR_PAYMENT", label: "جاهز للدفع" },
                  { key: "PAID_COLLECTED", label: "تم الاستلام" },
                ].map((st, idx) => {
                  const order: Record<string, number> = {
                    SELF_REGISTERED: 0,
                    STAFF_CONFIRMED: 0,
                    PREPARING: 1,
                    READY_FOR_PAYMENT: 2,
                    PAID_COLLECTED: 3,
                    EXITED: 3,
                  };
                  const currentIdx = order[activeTicket.gateState] ?? 0;
                  const reached = currentIdx >= idx;
                  return (
                    <div
                      key={st.key}
                      className={`py-2 px-1 rounded-xl border ${
                        reached
                          ? "bg-emerald-600 text-white border-transparent"
                          : "bg-slate-50 text-slate-400 border-slate-200"
                      }`}
                    >
                      {st.label}
                    </div>
                  );
                })}
              </div>

              <div className="text-right rounded-2xl border border-slate-200 p-3 space-y-1.5 text-xs">
                <div className="flex justify-between font-bold">
                  <span>العميل: {activeTicket.customerName}</span>
                  <span>الأصناف: {activeTicket.lines.length}</span>
                </div>
                <div className="flex justify-between font-black text-emerald-700">
                  <span>الإجمالي:</span>
                  <span className="font-mono">
                    {formatMoney(
                      activeTicket.totalConfirmed || activeTicket.totalEstimated,
                      activeTicket.currency
                    )}
                  </span>
                </div>
                {activeTicket.invoiceNumber && (
                  <div className="font-mono text-[11px] text-slate-600">
                    فاتورة: {activeTicket.invoiceNumber}
                    {activeTicket.receiptVoucherNumber
                      ? ` • سند قبض: ${activeTicket.receiptVoucherNumber}`
                      : ""}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => printProformaSlip(activeTicket, "THERMAL_80MM")}
                  style={{ backgroundColor: branding.primaryColor }}
                  className="px-4 py-2.5 rounded-2xl text-white font-black text-xs inline-flex items-center gap-1.5"
                >
                  <Receipt className="w-4 h-4" />
                  <span>طباعة تذكرة الدور (80mm)</span>
                </button>
                <button
                  type="button"
                  onClick={() => printProformaSlip(activeTicket, "A4_PORTRAIT")}
                  className="px-4 py-2.5 rounded-2xl border border-slate-300 font-black text-xs inline-flex items-center gap-1.5"
                >
                  <Printer className="w-4 h-4" />
                  <span>طباعة ملخص الطلب (A4 PDF)</span>
                </button>
                <button
                  type="button"
                  data-testid="kiosk-next-customer-btn"
                  onClick={() => resetCustomerSession("الشاشة جاهزة للعميل التالي")}
                  className="px-4 py-2.5 rounded-2xl border border-emerald-400 text-emerald-800 font-black text-xs inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>عميل جديد</span>
                </button>
              </div>
            </div>
          )}
      </main>
    </div>
  );
}
