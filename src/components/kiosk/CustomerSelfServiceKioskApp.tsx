"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Ban,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Eye,
  FileEdit,
  Home,
  KeyRound,
  Lock,
  Monitor,
  MousePointer2,
  Package,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Search,
  Send,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Timer,
  Trash2,
  UserCheck,
  Video,
  VideoOff,
  Warehouse,
  X,
} from "lucide-react";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import {
  PortalCatalogViewThemeBar,
  usePortalCatalogPreferences,
} from "@/components/client-portal/PortalCatalogViewThemeBar";
import type {
  AfterSaleRequestType,
  KioskSafeInvoiceLookupView,
} from "@/lib/sales/afterSaleControlEngine";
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
import type { WalkInGateState, WalkInStagingHint } from "@/lib/kiosk/walkInGateEngine";
import type {
  KioskDeviceMirrorResponse,
  KioskQuickBannerView,
  KioskRemoteKeyEvent,
  KioskWebRtcIceCandidate,
  PublicKioskPointerView,
} from "@/lib/kiosk/kioskLiveSessionEngine";
import type { KioskAiCatalogSuggestion } from "@/lib/kiosk/kioskCustomerAiEngine";
import {
  drawLiveKioskViewportToCanvas,
  renderLiveKioskViewportFrame,
  startKioskSilentCanvasWebRtcSender,
  startKioskWebRtcScreenSender,
  type ActiveKioskWebRtcSender,
  type KioskCanvasSnapshotInput,
} from "@/lib/kiosk/kioskVisualMirrorClient";
import {
  resolveLineAmountPricing,
  type LinePricingMode,
} from "@/lib/sales/amountPricingEngine";
import type {
  PublicPaymentChannelType,
  TenantPublicPaymentMethod,
} from "@/lib/payments/tenantPaymentMethodProjection";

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
  maintenanceMode?: boolean;
  maintenanceReason?: string | null;
  allowVisualMirror?: boolean;
  allowStaffTakeover?: boolean;
  allowKioskAi?: boolean;
  warehouseId?: string | null;
  warehouseName?: string | null;
  reloadCommandSeq?: number;
}

function detectShortBrowserLabel(): string {
  if (typeof navigator === "undefined") return "Browser";
  const ua = navigator.userAgent || "";
  if (/FullyKiosk|Fully\s*Kiosk/i.test(ua)) return "Fully Kiosk";
  if (/Edg\//i.test(ua)) return "Edge";
  if (/OPR\//i.test(ua)) return "Opera";
  if (/Firefox\//i.test(ua)) return "Firefox";
  if (/Chrome\//i.test(ua)) return "Chrome";
  if (/Safari\//i.test(ua)) return "Safari";
  return "Browser";
}

function readNetworkConnectionInfo(): {
  connectionType: "ethernet" | "wifi" | "cellular" | "unknown";
  effectiveType: string | null;
} {
  if (typeof navigator === "undefined") {
    return { connectionType: "unknown", effectiveType: null };
  }
  const conn = (
    navigator as unknown as {
      connection?: { type?: string; effectiveType?: string };
      mozConnection?: { type?: string; effectiveType?: string };
      webkitConnection?: { type?: string; effectiveType?: string };
    }
  ).connection;
  const rawType = String(conn?.type || "").toLowerCase();
  const effectiveType = conn?.effectiveType ? String(conn.effectiveType).slice(0, 16) : null;
  if (rawType === "ethernet") return { connectionType: "ethernet", effectiveType };
  if (rawType === "wifi") return { connectionType: "wifi", effectiveType };
  if (rawType === "cellular") return { connectionType: "cellular", effectiveType };
  if (effectiveType && /^(2g|3g|4g|slow-2g)$/.test(effectiveType)) {
    return { connectionType: "wifi", effectiveType };
  }
  return { connectionType: "unknown", effectiveType };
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
    allowPartial?: boolean;
    stepQty?: number;
    minOrderQty?: number;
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
  pricingMode?: LinePricingMode;
  requestedAmount?: number | null;
  allowPartial?: boolean;
  stepQty?: number;
  minOrderQty?: number;
  quantity: number;
  unitPrice: number;
  isUnlistedCustom: boolean;
  notes: string;
  unitTiers: Array<{
    unitCode: string;
    unitLabel: string;
    multiplierToBase: number;
    unitPrice: number;
    allowPartial?: boolean;
    stepQty?: number;
    minOrderQty?: number;
  }>;
}

interface CustomerTicketState {
  id: string;
  requestNumber: string;
  queueToken: string;
  queueDate: string;
  visitSessionId?: string;
  sessionSequence?: number;
  stagingHint?: WalkInStagingHint;
  gateState: WalkInGateState;
  assistedMode?: boolean;
  assistedByUserId?: string | null;
  assistedByName?: string | null;
  expired: boolean;
  expiresAt: string;
  customerName: string;
  customerPhone: string;
  isReturningCustomer: boolean;
  isWalkInGuest?: boolean;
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
  preferredPaymentMethodId?: string | null;
  preferredPaymentMethodLabelAr?: string | null;
  preferredPaymentMethodChannelType?: PublicPaymentChannelType | null;
  paymentReference?: string | null;
  lines: Array<{
    itemId: string | null;
    sku: string;
    description: string;
    unitCode: string;
    unitLabel: string;
    factorToBase: number;
    pricingMode?: LinePricingMode;
    requestedAmount?: number | null;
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
  const router = useRouter();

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
  const [warehouseName, setWarehouseName] = useState<string>("المستودع الرئيسي");
  const [unitOptions, setUnitOptions] = useState<TenantUnitOfMeasureOption[]>([]);
  const [templates, setTemplates] = useState<readonly PortalCategoryTemplateSpec[]>(
    PORTAL_CATEGORY_TEMPLATES
  );
  const [paymentMethods, setPaymentMethods] = useState<TenantPublicPaymentMethod[]>([]);
  const [preferredPaymentMethodId, setPreferredPaymentMethodId] = useState<string>("");
  const [paymentReference, setPaymentReference] = useState<string>("");

  // ATM-Style Session State Machine ("ATTRACT" landing -> "ACTIVE" request & receipt loop -> full wipe)
  const [atmPhase, setAtmPhase] = useState<"ATTRACT" | "ACTIVE">("ATTRACT");
  const [visitSessionId, setVisitSessionId] = useState<string | null>(null);
  const [sessionTickets, setSessionTickets] = useState<CustomerTicketState[]>([]);
  const [stagingHint, setStagingHint] = useState<WalkInStagingHint>("COUNTER_PICKUP");
  const [oledShiftIdx, setOledShiftIdx] = useState(0);

  // Customer Session State (wiped completely on finish or idle auto-reset)
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerCardCode, setCustomerCardCode] = useState("");
  const [requestPortalAccountOptIn, setRequestPortalAccountOptIn] = useState(false);
  const [portalReqOpen, setPortalReqOpen] = useState(false);
  const [portalReqName, setPortalReqName] = useState("");
  const [portalReqPhone, setPortalReqPhone] = useState("");
  const [portalReqEmail, setPortalReqEmail] = useState("");
  const [portalReqBusy, setPortalReqBusy] = useState(false);
  const [portalReqStatus, setPortalReqStatus] = useState<{
    requestNumber?: string;
    alreadyActive?: boolean;
    message: string;
  } | null>(null);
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
  const [catalogRefreshTick, setCatalogRefreshTick] = useState(0);
  const catalogAbortRef = useRef<AbortController | null>(null);
  const cartSectionRef = useRef<HTMLDivElement | null>(null);

  // Commercial Portal Visual & Density Preferences (100% parity with /client/portal/commercial)
  const {
    viewMode,
    setViewMode,
    catalogTheme,
    setCatalogTheme,
    dir,
    toggleDir,
    highContrast,
    toggleHighContrast,
    styles,
  } = usePortalCatalogPreferences({});

  // Request-Only After-Sale Modal State (lookup by invoice no. + QR/phone -> PENDING_STAFF_APPROVAL)
  const [afterSaleOpen, setAfterSaleOpen] = useState(false);
  const [afterSaleInvNo, setAfterSaleInvNo] = useState("");
  const [afterSaleVerify, setAfterSaleVerify] = useState("");
  const [afterSaleFound, setAfterSaleFound] = useState<KioskSafeInvoiceLookupView | null>(null);
  const [afterSaleType, setAfterSaleType] = useState<AfterSaleRequestType>("PARTIAL_RETURN");
  const [afterSaleReason, setAfterSaleReason] = useState("");
  const [afterSaleLineQty, setAfterSaleLineQty] = useState<Record<string, string>>({});
  const [afterSaleBusy, setAfterSaleBusy] = useState(false);
  const [afterSaleError, setAfterSaleError] = useState<string | null>(null);
  const [afterSaleSubmittedNo, setAfterSaleSubmittedNo] = useState<string | null>(null);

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

  // Idle Auto-Reset Timer with "+60s" Session Extension Support
  const idleDeadlineRef = useRef<number>(0);
  const idleMaxSecRef = useRef<number>(90);
  const [idleRemainingSec, setIdleRemainingSec] = useState<number | null>(null);
  const [idleMaxSec, setIdleMaxSec] = useState<number>(90);

  // Toast / Status
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Staff-Assisted Counter Mode (opt-in only; uses credentials: "same-origin" ONLY while explicitly enabled)
  const [assistedStaff, setAssistedStaff] = useState<{
    userId: string;
    userDisplay: string;
    userRole: string;
  } | null>(null);
  const [assistedChecking, setAssistedChecking] = useState(false);

  // Live Shadow View, Zero-Prompt Visual Mirror & Shared Cursor Co-Pilot State (strictly credentials: "omit")
  const [shadowMirror, setShadowMirror] = useState<{
    shadowViewing: boolean;
    takeoverActive: boolean;
    takeoverStaffDisplay: string | null;
    visualStreamRequested: boolean;
    requirePiiMask: boolean;
    staffPointer: PublicKioskPointerView | null;
    lockCustomerInput: boolean;
    quickBanner: KioskQuickBannerView | null;
    maintenanceMode: boolean;
    maintenanceReason: string | null;
    allowVisualMirror: boolean;
    allowKioskAi: boolean;
  }>({
    shadowViewing: false,
    takeoverActive: false,
    takeoverStaffDisplay: null,
    visualStreamRequested: false,
    requirePiiMask: true,
    staffPointer: null,
    lockCustomerInput: false,
    quickBanner: null,
    maintenanceMode: false,
    maintenanceReason: null,
    allowVisualMirror: true,
    allowKioskAi: true,
  });
  const [directHelpBusy, setDirectHelpBusy] = useState(false);
  const [directHelpSent, setDirectHelpSent] = useState(false);
  const [aiHelperOpen, setAiHelperOpen] = useState(false);
  const [aiQuery, setAiQuery] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiReply, setAiReply] = useState<string | null>(null);
  const [aiSource, setAiSource] = useState<"GEMINI" | "LOCAL_DETERMINISTIC" | null>(null);
  const [aiSuggestions, setAiSuggestions] = useState<KioskAiCatalogSuggestion[]>([]);
  const [aiHandoffSummary, setAiHandoffSummary] = useState<string>("");
  const [aiEscalated, setAiEscalated] = useState(false);
  const [aiEscalateBusy, setAiEscalateBusy] = useState(false);
  // Zero-prompt default: governed by tenant allowVisualMirror policy + ImmutableAuditLog
  const [visualMirrorOptIn, setVisualMirrorOptIn] = useState<boolean>(true);
  const [webrtcActive, setWebrtcActive] = useState<boolean>(false);
  const [activeClickRipple, setActiveClickRipple] = useState<{
    seq: number;
    xRatio: number;
    yRatio: number;
  } | null>(null);

  const batteryHealthRef = useRef<{ batteryPct: number | null; batteryCharging: boolean | null }>({
    batteryPct: null,
    batteryCharging: null,
  });
  const appliedReloadSeqRef = useRef<number>(-1);
  const lastInteractionIsoRef = useRef<string>(new Date().toISOString());
  const appliedRemotePatchRevRef = useRef<number>(0);
  const serverSessionTokenRef = useRef<string>("");
  const lastLeaseEpochRef = useRef<number>(0);
  const clientStateSeqRef = useRef<number>(0);
  const clientFrameSeqRef = useRef<number>(0);
  const kioskPointerSeqRef = useRef<number>(0);
  const lastStaffPointerSeqRef = useRef<number>(0);
  const suppressScrollEchoUntilMsRef = useRef<number>(0);
  const applyingRemotePatchRef = useRef<boolean>(false);
  const telemetryInFlightRef = useRef<boolean>(false);
  const lastFrameSentMsRef = useRef<number>(0);
  const lastExecutedRemoteClickSeqRef = useRef<number>(0);
  const [remoteClickPulse, setRemoteClickPulse] = useState<{ xPct: number; yPct: number; id: number } | null>(null);
  const lastStaffRippleSeqRef = useRef<number>(0);
  const lastStaffScrollRatioRef = useRef<number>(-1);
  const kioskPointerRef = useRef<{
    pointerSeq: number;
    xRatio: number;
    yRatio: number;
    scrollYRatio: number;
    scrollTopPx: number;
    viewportWidth: number;
    viewportHeight: number;
    visible: boolean;
    clickRipple: { seq: number; xRatio: number; yRatio: number } | null;
  }>({
    pointerSeq: 0,
    xRatio: 0.5,
    yRatio: 0.5,
    scrollYRatio: 0,
    scrollTopPx: 0,
    viewportWidth: 1024,
    viewportHeight: 640,
    visible: false,
    clickRipple: null,
  });
  const kioskClickSeqRef = useRef<number>(0);
  const webrtcSenderRef = useRef<ActiveKioskWebRtcSender | null>(null);
  const liveMirrorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const intercomAudioRef = useRef<HTMLAudioElement | null>(null);
  const intercomPcRef = useRef<{
    sessionId: string;
    pc: RTCPeerConnection;
    appliedStaffIce: Set<string>;
  } | null>(null);
  const pendingIntercomAnswerRef = useRef<{ sessionId: string; sdp: string } | null>(null);
  const pendingIntercomIceRef = useRef<KioskWebRtcIceCandidate[]>([]);
  const ackedKeySeqRef = useRef<number>(0);
  const silentWebRtcTriedRef = useRef<boolean>(false);
  const pendingWebrtcOfferRef = useRef<{ sessionId: string; sdp: string } | null>(null);
  const pendingWebrtcIceRef = useRef<KioskWebRtcIceCandidate[]>([]);
  const appliedStaffAnswerRef = useRef<string>("");
  const appliedStaffIceSetRef = useRef<Set<string>>(new Set());

  // Sync dynamic browser favicon to active tenant logo/favicon in Kiosk mode
  useEffect(() => {
    if (typeof document === "undefined") return;
    const fav = (branding.logoUrl || "").trim();
    if (!fav) return;
    for (const rel of ["icon", "shortcut icon", "apple-touch-icon"]) {
      let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
      if (!link) {
        link = document.createElement("link");
        link.rel = rel;
        document.head.appendChild(link);
      }
      if (link.getAttribute("href") !== fav) {
        link.setAttribute("href", fav);
      }
    }
  }, [branding.logoUrl]);

  // Hydrate persisted opt-in visual mirror preference per kiosk host + non-PII Battery Status API
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active || typeof window === "undefined") return;
      try {
        const key = `uas-kiosk-visual-mirror-optin-v1:${window.location.host.toLowerCase()}`;
        const saved = window.localStorage.getItem(key);
        if (saved === "0") {
          setVisualMirrorOptIn(false);
        } else {
          setVisualMirrorOptIn(true);
        }
      } catch {
        // ignore storage errors
      }
    });

    type BatteryLike = {
      level: number;
      charging: boolean;
      addEventListener?: (t: string, cb: () => void) => void;
      removeEventListener?: (t: string, cb: () => void) => void;
    };
    let battObj: BatteryLike | null = null;
    const syncBattery = () => {
      if (!battObj) return;
      batteryHealthRef.current = {
        batteryPct: Math.max(0, Math.min(100, Math.round((battObj.level || 0) * 100))),
        batteryCharging: Boolean(battObj.charging),
      };
    };
    const navWithBattery =
      typeof navigator !== "undefined"
        ? (navigator as unknown as { getBattery?: () => Promise<BatteryLike> })
        : null;
    if (navWithBattery && typeof navWithBattery.getBattery === "function") {
      navWithBattery
        .getBattery()
        .then((b) => {
          if (!active) return;
          battObj = b;
          syncBattery();
          b.addEventListener?.("levelchange", syncBattery);
          b.addEventListener?.("chargingchange", syncBattery);
        })
        .catch(() => null);
    }

    return () => {
      active = false;
      battObj?.removeEventListener?.("levelchange", syncBattery);
      battObj?.removeEventListener?.("chargingchange", syncBattery);
    };
  }, []);

  const toggleVisualMirrorOptIn = useCallback((nextVal?: boolean) => {
    setVisualMirrorOptIn((prev) => {
      const next = nextVal !== undefined ? nextVal : !prev;
      if (typeof window !== "undefined") {
        try {
          const key = `uas-kiosk-visual-mirror-optin-v1:${window.location.host.toLowerCase()}`;
          window.localStorage.setItem(key, next ? "1" : "0");
        } catch {
          // ignore
        }
      }
      if (!next && webrtcSenderRef.current) {
        webrtcSenderRef.current.stop();
        webrtcSenderRef.current = null;
        setWebrtcActive(false);
      }
      return next;
    });
  }, []);

  const handleToggleWebRtcScreenShare = useCallback(async () => {
    if (webrtcSenderRef.current) {
      webrtcSenderRef.current.stop();
      webrtcSenderRef.current = null;
      pendingWebrtcOfferRef.current = null;
      pendingWebrtcIceRef.current = [];
      appliedStaffAnswerRef.current = "";
      appliedStaffIceSetRef.current.clear();
      setWebrtcActive(false);
      return;
    }
    toggleVisualMirrorOptIn(true);
    const sender = await startKioskWebRtcScreenSender({
      onOfferReady: (sessionId, offerSdp) => {
        pendingWebrtcOfferRef.current = { sessionId, sdp: offerSdp };
      },
      onIceCandidate: (_sessionId, cand) => {
        pendingWebrtcIceRef.current.push(cand);
      },
      onEnded: () => {
        webrtcSenderRef.current = null;
        pendingWebrtcOfferRef.current = null;
        setWebrtcActive(false);
      },
    });
    if (!sender) {
      // Gracefully stays in masked low-FPS canvas fallback mode
      setWebrtcActive(false);
      return;
    }
    webrtcSenderRef.current = sender;
    appliedStaffAnswerRef.current = "";
    appliedStaffIceSetRef.current.clear();
    setWebrtcActive(true);
  }, [toggleVisualMirrorOptIn]);

  const showToast = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 4000);
  }, []);

  // Wipe ALL customer session state & visitSessionId cleanly back to ATM Attract / Home Landing
  const resetCustomerSession = useCallback(
    (toastMsg?: string) => {
      setAtmPhase("ATTRACT");
      setVisitSessionId(null);
      setSessionTickets([]);
      setStagingHint("COUNTER_PICKUP");
      setCustomerName("");
      setCustomerPhone("");
      setCustomerCardCode("");
      setRequestPortalAccountOptIn(false);
      setPortalReqOpen(false);
      setPortalReqName("");
      setPortalReqPhone("");
      setPortalReqEmail("");
      setPortalReqStatus(null);
      setActiveTicket(null);
      setCart([]);
      setCartNotes("");
      setPreferredPaymentMethodId("");
      setPaymentReference("");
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
      setAfterSaleOpen(false);
      setAfterSaleInvNo("");
      setAfterSaleVerify("");
      setAfterSaleFound(null);
      setAfterSaleReason("");
      setAfterSaleLineQty({});
      setAfterSaleError(null);
      setAfterSaleSubmittedNo(null);
      setIdleRemainingSec(null);
      setAssistedStaff(null);
      setAiHelperOpen(false);
      setAiQuery("");
      setAiReply(null);
      setAiSource(null);
      setAiSuggestions([]);
      setAiHandoffSummary("");
      setAiEscalated(false);
      cameraRef.current?.stop();
      setCameraOpen(false);
      if (toastMsg) showToast(toastMsg);
    },
    [showToast]
  );

  // Start a fresh ATM visit session (clean cart, fresh visitSessionId, fresh countdown)
  const startNewAtmSession = useCallback(() => {
    const newSessionId = `vs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const baseSec = Math.max(30, device?.idleTimeoutSec || 90);
    idleMaxSecRef.current = baseSec;
    idleDeadlineRef.current = Date.now() + baseSec * 1000;
    setIdleMaxSec(baseSec);
    setIdleRemainingSec(baseSec);
    setVisitSessionId(newSessionId);
    setSessionTickets([]);
    setStagingHint("COUNTER_PICKUP");
    setActiveTicket(null);
    setCart([]);
    setCartNotes("");
    setAtmPhase("ACTIVE");
    return newSessionId;
  }, [device?.idleTimeoutSec]);

  // Chain Request #2, #3, ... under the SAME visitSessionId, keeping optional buyer fields & clearing cart
  const chainAnotherRequestInSession = useCallback(() => {
    if (activeTicket) {
      setSessionTickets((prev) =>
        prev.some((t) => t.id === activeTicket.id) ? prev : [...prev, activeTicket]
      );
      if (!visitSessionId && activeTicket.visitSessionId) {
        setVisitSessionId(activeTicket.visitSessionId);
      }
    }
    const baseSec = Math.max(30, device?.idleTimeoutSec || 90);
    idleMaxSecRef.current = baseSec;
    idleDeadlineRef.current = Date.now() + baseSec * 1000;
    setIdleMaxSec(baseSec);
    setIdleRemainingSec(baseSec);
    setActiveTicket(null);
    setCart([]);
    setCartNotes("");
    setStagingHint("COUNTER_PICKUP");
    setShowCustomForm(false);
    setAtmPhase("ACTIVE");
    showToast("➕ جاهز لإضافة طلب أصناف آخر ضمن نفس الجلسة");
  }, [activeTicket, visitSessionId, device?.idleTimeoutSec, showToast]);

  // Extend active session inactivity countdown by +60s
  const extendSessionCountdown = useCallback(() => {
    const now = Date.now();
    const nextDeadline = Math.max(now, idleDeadlineRef.current) + 60_000;
    idleDeadlineRef.current = nextDeadline;
    const rem = Math.ceil((nextDeadline - now) / 1000);
    idleMaxSecRef.current = Math.max(idleMaxSecRef.current, rem);
    setIdleMaxSec(idleMaxSecRef.current);
    setIdleRemainingSec(rem);
    showToast("⏱️ تم تمديد الجلسة 60 ثانية إضافية");
  }, [showToast]);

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

  // Staff-Assisted Counter Fetch Helper (strictly opt-in; anonymous walk-ins NEVER call this and ALWAYS use kioskFetch with credentials: "omit")
  const assistedKioskFetch = useCallback(
    async (url: string, init?: RequestInit): Promise<Response | null> => {
      if (!creds) return null;
      const headers = new Headers(init?.headers || {});
      headers.set("X-Kiosk-Device-Id", creds.deviceId);
      headers.set("X-Kiosk-Token", creds.token);
      if (init?.body && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      return fetch(url, {
        ...init,
        headers,
        credentials: "same-origin",
        cache: "no-store",
      });
    },
    [creds]
  );

  const handleToggleAssistedMode = useCallback(async () => {
    if (assistedStaff) {
      setAssistedStaff(null);
      showToast("تم إنهاء وضع مساعدة الموظف والعودة لوضع الخدمة الذاتية للعملاء");
      return;
    }
    if (!creds || assistedChecking) return;
    setAssistedChecking(true);
    try {
      const res = await assistedKioskFetch("/api/portal/kiosk?action=assisted_session");
      if (!res) return;
      const data = (await res.json().catch(() => ({}))) as {
        assistedMode?: boolean;
        staff?: { userId: string; userDisplay: string; userRole: string };
        error?: string;
      };
      if (!res.ok || !data.assistedMode || !data.staff?.userId) {
        showToast(
          res.status === 401
            ? "يتطلب وضع مساعدة الموظف تسجيل دخول مستخدم مبيعات مخوّل على هذا المتصفح."
            : res.status === 403
              ? "حسابك الحالي لا يملك صلاحية تسجيل طلبات المبيعات في وضع المساعدة."
              : data.error || "تعذر تفعيل وضع مساعدة الموظف."
        );
        return;
      }
      setAssistedStaff(data.staff);
      if (atmPhase === "ATTRACT") {
        startNewAtmSession();
      }
      showToast(`✅ تم تفعيل وضع مساعدة الموظف: ${data.staff.userDisplay}`);
    } finally {
      setAssistedChecking(false);
    }
  }, [assistedStaff, creds, assistedChecking, assistedKioskFetch, atmPhase, startNewAtmSession, showToast]);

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
      warehouseName?: string;
      unitOptions?: TenantUnitOfMeasureOption[];
      templates?: PortalCategoryTemplateSpec[];
      paymentMethods?: TenantPublicPaymentMethod[];
      ticket?: CustomerTicketState | null;
    };
    setRevokedNotice(null);
    if (data.branding) setBranding(data.branding);
    if (data.device) {
      setDevice(data.device);
      if (typeof data.device.maintenanceMode === "boolean") {
        setShadowMirror((prev) => ({
          ...prev,
          maintenanceMode: Boolean(data.device!.maintenanceMode),
          maintenanceReason: data.device!.maintenanceReason ?? null,
          allowVisualMirror: data.device!.allowVisualMirror !== false,
          allowKioskAi: data.device!.allowKioskAi !== false,
        }));
      }
    }
    if (data.warehouseName) setWarehouseName(data.warehouseName);
    if (Array.isArray(data.unitOptions)) setUnitOptions(data.unitOptions);
    if (Array.isArray(data.templates) && data.templates.length > 0) setTemplates(data.templates);
    if (Array.isArray(data.paymentMethods)) {
      setPaymentMethods(data.paymentMethods);
      setPreferredPaymentMethodId((prev) => {
        if (prev && data.paymentMethods!.some((m) => m.id === prev)) return prev;
        const cashDefault = data.paymentMethods!.find((m) => m.channelType === "CASH");
        return cashDefault?.id || data.paymentMethods!.find((m) => m.channelType !== "CREDIT_ELIGIBLE")?.id || "";
      });
    }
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
  const isAssistedCounterMode = Boolean(assistedStaff);
  const isCatalogInteractive = Boolean(
    atmPhase === "ACTIVE" &&
    (isAssistedCounterMode ||
      shadowMirror.takeoverActive ||
      activeTicket?.gateState === "GATE_APPROVED" ||
      (!activeTicket && isDirectGoodsRegScreen))
  );
  const isReceiptLoopView = Boolean(
    atmPhase === "ACTIVE" &&
    activeTicket &&
    !["PENDING_ENTRY_APPROVAL", "GATE_APPROVED"].includes(activeTicket.gateState)
  );

  // Track last actual user interaction + normalized customer pointer/scroll for live co-browsing
  useEffect(() => {
    const touch = () => {
      lastInteractionIsoRef.current = new Date().toISOString();
    };
    const updateScroll = () => {
      // Suppress scroll echo while applying a remote staff scroll command to avoid feedback loops
      if (Date.now() < suppressScrollEchoUntilMsRef.current) return;
      const vw = Math.max(100, window.innerWidth || 1024);
      const vh = Math.max(100, window.innerHeight || 640);
      const docEl = document.documentElement;
      const maxScroll = Math.max(1, docEl.scrollHeight - vh);
      const st = Math.max(0, window.scrollY || docEl.scrollTop || 0);
      kioskPointerSeqRef.current += 1;
      kioskPointerRef.current.pointerSeq = kioskPointerSeqRef.current;
      kioskPointerRef.current.scrollTopPx = Math.round(st);
      kioskPointerRef.current.scrollYRatio = Math.max(0, Math.min(1, st / maxScroll));
      kioskPointerRef.current.viewportWidth = vw;
      kioskPointerRef.current.viewportHeight = vh;
    };
    const onPointerMove = (e: PointerEvent) => {
      const vw = Math.max(100, window.innerWidth || 1024);
      const vh = Math.max(100, window.innerHeight || 640);
      kioskPointerSeqRef.current += 1;
      kioskPointerRef.current.pointerSeq = kioskPointerSeqRef.current;
      kioskPointerRef.current.xRatio = Math.max(0, Math.min(1, e.clientX / vw));
      kioskPointerRef.current.yRatio = Math.max(0, Math.min(1, e.clientY / vh));
      kioskPointerRef.current.viewportWidth = vw;
      kioskPointerRef.current.viewportHeight = vh;
      kioskPointerRef.current.visible = true;
    };
    const onPointerDown = (e: PointerEvent) => {
      touch();
      onPointerMove(e);
      kioskClickSeqRef.current += 1;
      kioskPointerRef.current.clickRipple = {
        seq: kioskClickSeqRef.current,
        xRatio: kioskPointerRef.current.xRatio,
        yRatio: kioskPointerRef.current.yRatio,
      };
    };
    const evs = ["keydown", "touchstart", "click"] as const;
    for (const ev of evs) window.addEventListener(ev, touch, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("scroll", updateScroll, { passive: true });
    updateScroll();
    return () => {
      for (const ev of evs) window.removeEventListener(ev, touch);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", updateScroll);
    };
  }, []);

  // Helper to synthesize normalized pointer clicks/scrolls (works even through touch-lock shield)
  const executeRemotePointerSynthesis = useCallback(
    (sp: {
      xRatio: number;
      yRatio: number;
      scrollYRatio?: number;
      clickRipple?: { seq: number; xRatio: number; yRatio: number } | null;
    }) => {
      if (typeof window === "undefined") return;
      if (typeof sp.scrollYRatio === "number" && Number.isFinite(sp.scrollYRatio)) {
        const clampedRatio = Math.max(0, Math.min(1, sp.scrollYRatio));
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        if (maxScroll > 20) {
          const targetY = Math.round(clampedRatio * maxScroll);
          if (Math.abs(window.scrollY - targetY) > 18) {
            suppressScrollEchoUntilMsRef.current = Date.now() + 650;
            window.scrollTo({ top: targetY, behavior: "smooth" });
          }
        }
        document
          .querySelectorAll<HTMLElement>("[data-kiosk-scroll-container='1']")
          .forEach((box) => {
            const boxMax = Math.max(0, box.scrollHeight - box.clientHeight);
            if (boxMax > 10) {
              box.scrollTo({ top: Math.round(clampedRatio * boxMax), behavior: "smooth" });
            }
          });
      }

      const clickSeq = sp.clickRipple?.seq ?? 0;
      if (clickSeq > lastExecutedRemoteClickSeqRef.current) {
        lastExecutedRemoteClickSeqRef.current = clickSeq;
        const rx = sp.clickRipple?.xRatio ?? sp.xRatio;
        const ry = sp.clickRipple?.yRatio ?? sp.yRatio;
        const clientX = Math.round(Math.max(0, Math.min(1, rx)) * window.innerWidth);
        const clientY = Math.round(Math.max(0, Math.min(1, ry)) * window.innerHeight);

        setRemoteClickPulse({ xPct: rx * 100, yPct: ry * 100, id: clickSeq });
        window.setTimeout(() => {
          setRemoteClickPulse((prev) => (prev?.id === clickSeq ? null : prev));
        }, 700);

        // Briefly lower touch-lock shield so document.elementFromPoint hits the real underlying UI control
        const shield = document.querySelector<HTMLElement>("[data-kiosk-touch-lock-shield='1']");
        const prevShieldPtr = shield ? shield.style.pointerEvents : "";
        if (shield) shield.style.pointerEvents = "none";
        const target = document.elementFromPoint(clientX, clientY);
        if (shield) shield.style.pointerEvents = prevShieldPtr;

        if (target instanceof HTMLElement && !target.closest("[data-kiosk-pointer-overlay='1']")) {
          const clickable =
            (target.closest("button, a, input, select, textarea, label, [role='button']") as HTMLElement) ||
            target;
          try {
            clickable.focus?.();
            clickable.dispatchEvent(
              new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX, clientY })
            );
            clickable.dispatchEvent(
              new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX, clientY })
            );
            clickable.dispatchEvent(
              new PointerEvent("pointerup", { bubbles: true, cancelable: true, clientX, clientY })
            );
            clickable.dispatchEvent(
              new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX, clientY })
            );
            clickable.click();
          } catch {
            clickable.click?.();
          }
        }
      }
    },
    []
  );

  // Helper to inject remote keyboard or barcode text into active/search input on kiosk
  const executeRemoteKeyEvent = useCallback((evt: KioskRemoteKeyEvent) => {
    if (typeof document === "undefined") return;
    if (evt.seq <= ackedKeySeqRef.current) return;
    ackedKeySeqRef.current = evt.seq;

    const searchInput = document.querySelector<HTMLInputElement>(
      '[data-testid="kiosk-catalog-search-input"]'
    );
    const activeEl =
      document.activeElement instanceof HTMLInputElement ||
      document.activeElement instanceof HTMLTextAreaElement
        ? document.activeElement
        : null;
    const targetInput =
      evt.target === "search" || evt.target === "barcode"
        ? searchInput
        : activeEl || searchInput;

    if (evt.target === "search" || evt.target === "barcode") {
      setAtmPhase("ACTIVE");
    }

    const applyReactInputValue = (el: HTMLInputElement | HTMLTextAreaElement, nextVal: string) => {
      const proto =
        el instanceof HTMLTextAreaElement
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, nextVal);
      else el.value = nextVal;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };

    if (evt.replace && evt.text !== undefined) {
      if (evt.target === "search" || evt.target === "barcode") {
        setCatalogSearch(evt.text);
      }
      if (targetInput) {
        targetInput.focus?.();
        applyReactInputValue(targetInput, evt.text);
      }
      return;
    }

    if (!targetInput) {
      if (evt.key === "Backspace") {
        setCatalogSearch((prev) => prev.slice(0, -1));
      } else if (evt.key === "Escape") {
        setCatalogSearch("");
      } else if (evt.text) {
        setCatalogSearch((prev) => `${prev}${evt.text}`);
      }
      return;
    }

    targetInput.focus?.();
    if (evt.key === "Backspace") {
      applyReactInputValue(targetInput, targetInput.value.slice(0, -1));
    } else if (evt.key === "Escape") {
      applyReactInputValue(targetInput, "");
    } else if (evt.key === "Enter" || evt.submit) {
      targetInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      targetInput.form?.requestSubmit?.();
    } else if (evt.text) {
      applyReactInputValue(targetInput, `${targetInput.value}${evt.text}`);
    } else if (evt.key && evt.key.length === 1) {
      applyReactInputValue(targetInput, `${targetInput.value}${evt.key}`);
    }
  }, []);

  // Build & push lightweight kiosk telemetry snapshot (strictly via credentials: "omit" kioskFetch)
  const snapshotInputRef = useRef<KioskCanvasSnapshotInput | null>(null);
  const telemetryPayloadRef = useRef<() => Record<string, unknown>>(() => ({}));
  useEffect(() => {
    // Bump clientStateSeq ONLY on genuine local kiosk mutations (not when applying a remote staff patch)
    if (!applyingRemotePatchRef.current) {
      clientStateSeqRef.current += 1;
    }
    const activeStep: "catalog" | "cart" | "checkout" | "receipt" = isReceiptLoopView
      ? "receipt"
      : cart.length > 0 && Boolean(preferredPaymentMethodId)
        ? "checkout"
        : cart.length > 0
          ? "cart"
          : "catalog";
    const chosenPm = paymentMethods.find((m) => m.id === preferredPaymentMethodId) || null;
    const cartTotalComputed = cart.reduce(
      (sum, l) => sum + Math.round(l.quantity * l.unitPrice * 100) / 100,
      0
    );

    const buildCanvasInput = (): KioskCanvasSnapshotInput => ({
      tenantNameAr: branding.tenantNameAr,
      deviceLabel: device?.label || creds?.deviceId || "كشك",
      atmPhase,
      activeStep,
      theme: catalogTheme || "dark_slate",
      searchQuery: catalogSearch.trim(),
      selectedCategory: selectedCategory !== "ALL" ? selectedCategory : selectedTemplate,
      categoryChips: ["الكل", ...categoryFacets.slice(0, 3).map((c) => c.category)],
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      requirePiiMask: shadowMirror.requirePiiMask,
      currency: activeTicket?.currency || "YER",
      paymentLabelAr: chosenPm?.labelAr ?? null,
      queueToken: activeTicket?.queueToken ?? null,
      scrollYRatio: kioskPointerRef.current.scrollYRatio,
      visibleCatalog: catalogItems.slice(0, 6).map((it) => ({
        nameAr: it.nameAr,
        unitLabel: it.unitTiers[0]?.unitLabel || it.baseUnitLabel || "حبة",
        unitPrice: it.unitTiers[0]?.unitPrice || 0,
        inStock: it.inStock,
        categoryLabel: it.categoryLabel,
      })),
      cartLines: cart.map((l) => ({
        description: l.description,
        unitLabel: l.unitCode === "OTHER" ? l.customUnitLabel || l.unitLabel : l.unitLabel,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        pricingMode: l.pricingMode,
        requestedAmount: l.requestedAmount ?? null,
      })),
      cartTotal: cartTotalComputed,
      lockCustomerInput: shadowMirror.takeoverActive && shadowMirror.lockCustomerInput,
      quickBannerText: shadowMirror.quickBanner?.text ?? null,
      quickBannerTone: shadowMirror.quickBanner?.tone ?? "info",
      toastNotice: notice,
      aiDrawerOpen: aiHelperOpen,
      aiReplySnippet: aiReply,
      afterSaleOpen,
      maintenanceMode: shadowMirror.maintenanceMode,
      maintenanceReason: shadowMirror.maintenanceReason,
    });
    snapshotInputRef.current = buildCanvasInput();

    // Immediately repaint offscreen canvas when live WebRTC canvas stream is active
    if (liveMirrorCanvasRef.current && shadowMirror.visualStreamRequested) {
      drawLiveKioskViewportToCanvas(liveMirrorCanvasRef.current, snapshotInputRef.current);
    }

    telemetryPayloadRef.current = () => {
      const wantVisual =
        shadowMirror.visualStreamRequested &&
        shadowMirror.allowVisualMirror &&
        visualMirrorOptIn;
      const nowMs = Date.now();
      let visualMirrorPayload: Record<string, unknown> = {
        optIn: visualMirrorOptIn,
        mode: !visualMirrorOptIn ? "OFF" : webrtcActive ? "WEBRTC" : "CANVAS_SNAPSHOT",
      };

      if (wantVisual) {
        // Attempt silent zero-prompt canvas.captureStream(30) WebRTC once per active viewing session
        if (
          !webrtcSenderRef.current &&
          !silentWebRtcTriedRef.current &&
          liveMirrorCanvasRef.current &&
          snapshotInputRef.current
        ) {
          silentWebRtcTriedRef.current = true;
          drawLiveKioskViewportToCanvas(liveMirrorCanvasRef.current, snapshotInputRef.current);
          void startKioskSilentCanvasWebRtcSender(liveMirrorCanvasRef.current, {
            onOfferReady: (sessionId, offerSdp) => {
              pendingWebrtcOfferRef.current = { sessionId, sdp: offerSdp };
            },
            onIceCandidate: (_sessionId, cand) => {
              pendingWebrtcIceRef.current.push(cand);
            },
            onControlMessage: (msg) => {
              if (msg.type === "pointer") {
                executeRemotePointerSynthesis({
                  xRatio: Number(msg.xRatio ?? 0.5),
                  yRatio: Number(msg.yRatio ?? 0.5),
                  scrollYRatio:
                    msg.scrollYRatio !== undefined ? Number(msg.scrollYRatio) : undefined,
                  clickRipple:
                    msg.clickRipple && typeof msg.clickRipple === "object"
                      ? (msg.clickRipple as { seq: number; xRatio: number; yRatio: number })
                      : null,
                });
              } else if (msg.type === "key" && msg.event && typeof msg.event === "object") {
                executeRemoteKeyEvent(msg.event as KioskRemoteKeyEvent);
              }
            },
            onEnded: () => {
              webrtcSenderRef.current = null;
              pendingWebrtcOfferRef.current = null;
              setWebrtcActive(false);
            },
          }).then((sender) => {
            if (sender) {
              webrtcSenderRef.current = sender;
              appliedStaffAnswerRef.current = "";
              appliedStaffIceSetRef.current.clear();
              setWebrtcActive(true);
            }
          });
        }

        const minFrameGapMs = shadowMirror.takeoverActive || shadowMirror.shadowViewing ? 350 : 1500;
        const snap =
          nowMs - lastFrameSentMsRef.current >= minFrameGapMs
            ? renderLiveKioskViewportFrame(buildCanvasInput())
            : null;

        if (webrtcSenderRef.current && !webrtcSenderRef.current.isDisposed()) {
          const offer = pendingWebrtcOfferRef.current;
          const iceBatch = pendingWebrtcIceRef.current.splice(0, 15);
          visualMirrorPayload = {
            optIn: true,
            mode: "WEBRTC",
            webrtcSessionId: webrtcSenderRef.current.sessionId,
            ...(offer ? { webrtcOfferSdp: offer.sdp } : {}),
            ...(iceBatch.length > 0 ? { webrtcIceCandidates: iceBatch } : {}),
            // Include guaranteed zero-taint WebP frame alongside WebRTC negotiation so viewer NEVER stalls
            ...(snap
              ? {
                  frameDataUrl: snap.dataUrl,
                  frameWidth: snap.width,
                  frameHeight: snap.height,
                  clientFrameSeq: ++clientFrameSeqRef.current,
                  piiMasked: shadowMirror.requirePiiMask,
                }
              : {}),
          };
          if (snap) lastFrameSentMsRef.current = nowMs;
          pendingWebrtcOfferRef.current = null;
        } else if (snap) {
          lastFrameSentMsRef.current = nowMs;
          clientFrameSeqRef.current += 1;
          visualMirrorPayload = {
            optIn: true,
            mode: "CANVAS_SNAPSHOT",
            frameDataUrl: snap.dataUrl,
            frameWidth: snap.width,
            frameHeight: snap.height,
            clientFrameSeq: clientFrameSeqRef.current,
            piiMasked: shadowMirror.requirePiiMask,
          };
        }
      } else if (!shadowMirror.visualStreamRequested) {
        silentWebRtcTriedRef.current = false;
      }

      const netInfo = readNetworkConnectionInfo();
      const vw = typeof window !== "undefined" ? Math.round(window.innerWidth || 0) : null;
      const vh = typeof window !== "undefined" ? Math.round(window.innerHeight || 0) : null;
      const icAns = pendingIntercomAnswerRef.current;
      const icIce = pendingIntercomIceRef.current.splice(0, 15);
      pendingIntercomAnswerRef.current = null;

      return {
        action: "TELEMETRY_HEARTBEAT",
        branch: branding.tenantNameAr || "الفرع الرئيسي",
        warehouse: warehouseName,
        atmPhase,
        activeStep,
        searchQuery: catalogSearch.trim(),
        selectedCategory: selectedCategory !== "ALL" ? selectedCategory : selectedTemplate,
        currency: activeTicket?.currency || "YER",
        cartLines: cart.map((l) => ({
          key: l.key,
          itemId: l.itemId,
          sku: l.sku,
          description: l.description,
          unitCode: l.unitCode,
          unitLabel: l.unitCode === "OTHER" ? l.customUnitLabel || l.unitLabel : l.unitLabel,
          customUnitLabel: l.customUnitLabel,
          factorToBase: l.factorToBase,
          pricingMode: l.pricingMode === "AMOUNT" ? "AMOUNT" : "QTY",
          requestedAmount: l.pricingMode === "AMOUNT" ? (l.requestedAmount ?? null) : null,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          isUnlistedCustom: l.isUnlistedCustom,
          notes: l.notes,
        })),
        paymentChoice: {
          methodId: chosenPm?.id ?? (preferredPaymentMethodId || null),
          labelAr: chosenPm?.labelAr ?? null,
          channelType: chosenPm?.channelType ?? null,
          reference: paymentReference.trim() || null,
        },
        stagingHint,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        notes: cartNotes.trim(),
        activeTicketId: activeTicket?.id ?? null,
        activeQueueToken: activeTicket?.queueToken ?? null,
        lastInteractionAt: lastInteractionIsoRef.current,
        clientAppliedPatchRevision: appliedRemotePatchRevRef.current,
        clientAckedKeySeq: ackedKeySeqRef.current,
        serverSessionToken: serverSessionTokenRef.current || undefined,
        clientStateSeq: clientStateSeqRef.current,
        deviceHealth: {
          connectionType: netInfo.connectionType,
          effectiveType: netInfo.effectiveType,
          batteryPct: batteryHealthRef.current.batteryPct,
          batteryCharging: batteryHealthRef.current.batteryCharging,
          viewportWidth: vw,
          viewportHeight: vh,
          browserLabel: detectShortBrowserLabel(),
        },
        ...(shadowMirror.shadowViewing || shadowMirror.takeoverActive
          ? { kioskPointer: { ...kioskPointerRef.current } }
          : {}),
        ...(icAns || icIce.length > 0
          ? {
              intercomSignal: {
                sessionId: icAns?.sessionId || intercomPcRef.current?.sessionId || "",
                ...(icAns ? { kioskAnswerSdp: icAns.sdp } : {}),
                ...(icIce.length > 0 ? { kioskIceCandidates: icIce } : {}),
              },
            }
          : {}),
        visualMirror: visualMirrorPayload,
      };
    };
  }, [
    isReceiptLoopView,
    cart,
    preferredPaymentMethodId,
    paymentMethods,
    branding.tenantNameAr,
    warehouseName,
    atmPhase,
    catalogSearch,
    selectedCategory,
    selectedTemplate,
    categoryFacets,
    activeTicket,
    paymentReference,
    stagingHint,
    customerName,
    customerPhone,
    cartNotes,
    catalogTheme,
    catalogItems,
    device?.label,
    creds?.deviceId,
    notice,
    aiHelperOpen,
    aiReply,
    afterSaleOpen,
    visualMirrorOptIn,
    webrtcActive,
    shadowMirror.shadowViewing,
    shadowMirror.takeoverActive,
    shadowMirror.visualStreamRequested,
    shadowMirror.requirePiiMask,
    shadowMirror.allowVisualMirror,
    shadowMirror.lockCustomerInput,
    shadowMirror.quickBanner,
    shadowMirror.maintenanceMode,
    shadowMirror.maintenanceReason,
    executeRemotePointerSynthesis,
    executeRemoteKeyEvent,
  ]);

  const sendTelemetryHeartbeat = useCallback(async () => {
    if (!creds || telemetryInFlightRef.current) return;
    telemetryInFlightRef.current = true;
    try {
      const res = await kioskFetch("/api/portal/kiosk", {
        method: "POST",
        body: JSON.stringify(telemetryPayloadRef.current()),
      });
      if (!res?.ok) return;
      const data = (await res.json().catch(() => null)) as {
        mirror?: KioskDeviceMirrorResponse;
      } | null;
      const mirror = data?.mirror;
      if (!mirror) return;

      // Handle server restart cleanly by resetting monotonic watermarks when serverSessionToken changes
      if (mirror.serverSessionToken && mirror.serverSessionToken !== serverSessionTokenRef.current) {
        serverSessionTokenRef.current = mirror.serverSessionToken;
        appliedRemotePatchRevRef.current = 0;
        lastLeaseEpochRef.current = 0;
        lastStaffPointerSeqRef.current = 0;
        lastStaffRippleSeqRef.current = 0;
      }
      if (typeof mirror.leaseEpoch === "number" && mirror.leaseEpoch > lastLeaseEpochRef.current) {
        lastLeaseEpochRef.current = mirror.leaseEpoch;
        lastStaffPointerSeqRef.current = 0;
      }

      // Auto-pause & dispose WebRTC screen capture immediately on close, maintenance, policy disable, or failure
      if (
        (!mirror.visualStreamRequested ||
          mirror.maintenanceMode ||
          mirror.allowVisualMirror === false ||
          webrtcSenderRef.current?.isDisposed()) &&
        webrtcSenderRef.current
      ) {
        webrtcSenderRef.current.stop();
        webrtcSenderRef.current = null;
        pendingWebrtcOfferRef.current = null;
        pendingWebrtcIceRef.current = [];
        appliedStaffAnswerRef.current = "";
        appliedStaffIceSetRef.current.clear();
        setWebrtcActive(false);
      }

      // Apply incoming WebRTC Answer + ICE candidates from staff shadow panel
      if (mirror.webrtcSignal && webrtcSenderRef.current && !webrtcSenderRef.current.isDisposed()) {
        const pc = webrtcSenderRef.current.pc;
        if (
          mirror.webrtcSignal.staffAnswerSdp &&
          mirror.webrtcSignal.staffAnswerSdp !== appliedStaffAnswerRef.current &&
          pc.signalingState === "have-local-offer"
        ) {
          appliedStaffAnswerRef.current = mirror.webrtcSignal.staffAnswerSdp;
          void pc
            .setRemoteDescription({ type: "answer", sdp: mirror.webrtcSignal.staffAnswerSdp })
            .catch(() => null);
        }
        for (const cand of mirror.webrtcSignal.staffIce || []) {
          if (cand.candidate && !appliedStaffIceSetRef.current.has(cand.candidate)) {
            appliedStaffIceSetRef.current.add(cand.candidate);
            void pc.addIceCandidate(cand).catch(() => null);
          }
        }
      }

      // Handle staff click ripple + scroll cue monotonically without feedback loops
      if (mirror.takeoverActive && mirror.staffPointer) {
        const sp = mirror.staffPointer;
        if (sp.clickRipple && sp.clickRipple.seq > lastStaffRippleSeqRef.current) {
          lastStaffRippleSeqRef.current = sp.clickRipple.seq;
          setActiveClickRipple({
            seq: sp.clickRipple.seq,
            xRatio: sp.clickRipple.xRatio,
            yRatio: sp.clickRipple.yRatio,
          });
          window.setTimeout(() => {
            setActiveClickRipple((cur) => (cur?.seq === sp.clickRipple?.seq ? null : cur));
          }, 900);
        }
        const incomingPtrSeq = sp.pointerSeq || 0;
        if (
          incomingPtrSeq > lastStaffPointerSeqRef.current &&
          typeof sp.scrollYRatio === "number" &&
          Math.abs(sp.scrollYRatio - lastStaffScrollRatioRef.current) >= 0.03
        ) {
          lastStaffPointerSeqRef.current = incomingPtrSeq;
          lastStaffScrollRatioRef.current = sp.scrollYRatio;
          const docEl = document.documentElement;
          const maxScroll = Math.max(0, docEl.scrollHeight - window.innerHeight);
          if (maxScroll > 20) {
            suppressScrollEchoUntilMsRef.current = Date.now() + 650;
            window.scrollTo({ top: Math.round(sp.scrollYRatio * maxScroll), behavior: "smooth" });
          }
        } else if (incomingPtrSeq > lastStaffPointerSeqRef.current) {
          lastStaffPointerSeqRef.current = incomingPtrSeq;
        }
      } else {
        lastStaffScrollRatioRef.current = -1;
      }

      // Execute one-shot Remote Refresh / Reload command delivered via heartbeat
      if (mirror.remoteCommand && mirror.remoteCommand.reloadSeq > 0) {
        const reloadStorageKey = `uas-kiosk-reload-seq:${creds.deviceId}`;
        if (appliedReloadSeqRef.current < 0) {
          let storedSeq = 0;
          try {
            storedSeq = Number(window.sessionStorage.getItem(reloadStorageKey) || "0") || 0;
          } catch {
            storedSeq = 0;
          }
          // Hydrate watermark on first heartbeat so historical reload commands do not loop on fresh load
          appliedReloadSeqRef.current = Math.max(storedSeq, mirror.remoteCommand.reloadSeq);
          try {
            window.sessionStorage.setItem(reloadStorageKey, String(appliedReloadSeqRef.current));
          } catch {
            // ignore
          }
        } else if (mirror.remoteCommand.reloadSeq > appliedReloadSeqRef.current) {
          appliedReloadSeqRef.current = mirror.remoteCommand.reloadSeq;
          try {
            window.sessionStorage.setItem(reloadStorageKey, String(appliedReloadSeqRef.current));
          } catch {
            // ignore
          }
          if (mirror.remoteCommand.reloadType === "PAGE") {
            window.location.reload();
            return;
          }
          void refreshStatus();
          setCatalogRefreshTick((t) => t + 1);
          showToast("🔄 تم تحديث الكتالوج والأسعار عن بُعد من الإدارة");
        }
      }

      if (mirror.warehouseName && mirror.warehouseName !== warehouseName) {
        setWarehouseName(mirror.warehouseName);
      }

      setShadowMirror({
        shadowViewing: mirror.shadowViewing,
        takeoverActive: mirror.takeoverActive,
        takeoverStaffDisplay: mirror.takeoverStaffDisplay,
        visualStreamRequested: mirror.visualStreamRequested,
        requirePiiMask: mirror.requirePiiMask,
        staffPointer: mirror.takeoverActive ? mirror.staffPointer : null,
        lockCustomerInput: Boolean(mirror.takeoverActive && mirror.lockCustomerInput),
        quickBanner: mirror.quickBanner ?? null,
        maintenanceMode: Boolean(mirror.maintenanceMode),
        maintenanceReason: mirror.maintenanceReason ?? null,
        allowVisualMirror: mirror.allowVisualMirror !== false,
        allowKioskAi: mirror.allowKioskAi !== false,
      });

      // Handle 2-way Push-to-Talk WebRTC audio intercom offer from staff
      const icSig = mirror.intercomSignal;
      if (!icSig || !icSig.active || !icSig.staffOfferSdp) {
        if (intercomPcRef.current) {
          try {
            intercomPcRef.current.pc.close();
          } catch {
            // ignore
          }
          intercomPcRef.current = null;
          pendingIntercomAnswerRef.current = null;
          pendingIntercomIceRef.current = [];
        }
        if (intercomAudioRef.current) {
          intercomAudioRef.current.srcObject = null;
        }
      } else if (typeof window !== "undefined" && typeof RTCPeerConnection !== "undefined") {
        let holder = intercomPcRef.current;
        if (!holder || holder.sessionId !== icSig.sessionId) {
          if (holder) {
            try {
              holder.pc.close();
            } catch {
              // ignore
            }
          }
          const pc = new RTCPeerConnection({
            iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
          });
          holder = { sessionId: icSig.sessionId, pc, appliedStaffIce: new Set() };
          intercomPcRef.current = holder;
          pc.ontrack = (evt) => {
            if (intercomAudioRef.current && evt.streams[0]) {
              intercomAudioRef.current.srcObject = evt.streams[0];
              void intercomAudioRef.current.play().catch(() => null);
            }
          };
          pc.onicecandidate = (evt) => {
            if (evt.candidate?.candidate) {
              pendingIntercomIceRef.current.push({
                candidate: evt.candidate.candidate,
                sdpMid: evt.candidate.sdpMid ?? null,
                sdpMLineIndex: evt.candidate.sdpMLineIndex ?? null,
              });
            }
          };
          void (async () => {
            try {
              await pc.setRemoteDescription({ type: "offer", sdp: icSig.staffOfferSdp! });
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              if (answer.sdp) {
                pendingIntercomAnswerRef.current = {
                  sessionId: icSig.sessionId,
                  sdp: answer.sdp,
                };
              }
            } catch {
              // graceful ignore
            }
          })();
        }
        for (const c of icSig.staffIce || []) {
          if (c.candidate && !holder.appliedStaffIce.has(c.candidate)) {
            holder.appliedStaffIce.add(c.candidate);
            void holder.pc.addIceCandidate(c).catch(() => null);
          }
        }
      }

      if (mirror.takeoverActive && mirror.staffPointer) {
        executeRemotePointerSynthesis(mirror.staffPointer);
      }

      if (mirror.takeoverActive && Array.isArray(mirror.remoteKeyEvents) && mirror.remoteKeyEvents.length > 0) {
        for (const evt of mirror.remoteKeyEvents) {
          executeRemoteKeyEvent(evt);
        }
      }

      // Apply staff co-pilot remote edits smoothly when a newer remote patch revision arrives
      if (mirror.remoteState && mirror.remotePatchRevision > appliedRemotePatchRevRef.current) {
        applyingRemotePatchRef.current = true;
        appliedRemotePatchRevRef.current = mirror.remotePatchRevision;
        const rs = mirror.remoteState;
        if (rs.atmPhase === "ACTIVE") setAtmPhase("ACTIVE");
        setCatalogSearch(rs.searchQuery || "");
        setStagingHint(rs.stagingHint || "COUNTER_PICKUP");
        setCustomerName(rs.customerName || "");
        setCustomerPhone(rs.customerPhone || "");
        setCartNotes(rs.notes || "");
        if (rs.paymentChoice?.methodId) setPreferredPaymentMethodId(rs.paymentChoice.methodId);
        if (rs.paymentChoice?.reference !== undefined) {
          setPaymentReference(rs.paymentChoice.reference || "");
        }
        setCart(
          rs.cartLines.map((rl) => ({
            key: rl.key,
            itemId: rl.itemId,
            sku: rl.sku,
            description: rl.description,
            unitCode: rl.unitCode,
            unitLabel: rl.unitLabel,
            customUnitLabel: rl.customUnitLabel || "",
            factorToBase: rl.factorToBase || 1,
            pricingMode: rl.pricingMode === "AMOUNT" ? "AMOUNT" : "QTY",
            requestedAmount: rl.requestedAmount ?? null,
            allowPartial: true,
            stepQty: 1,
            minOrderQty: 1,
            quantity: rl.quantity,
            unitPrice: rl.unitPrice,
            isUnlistedCustom: rl.isUnlistedCustom,
            notes: rl.notes || "",
            unitTiers: [
              {
                unitCode: rl.unitCode,
                unitLabel: rl.unitLabel,
                multiplierToBase: rl.factorToBase || 1,
                unitPrice: rl.unitPrice,
                allowPartial: true,
                stepQty: 1,
                minOrderQty: 1,
              },
            ],
          }))
        );
        window.setTimeout(() => {
          applyingRemotePatchRef.current = false;
        }, 50);
      }

      // If staff submitted the request remotely via Co-Pilot Takeover, hydrate the created ticket immediately
      if (
        mirror.remoteSubmittedTicket &&
        mirror.remoteSubmittedTicket.revision >= appliedRemotePatchRevRef.current
      ) {
        appliedRemotePatchRevRef.current = Math.max(
          appliedRemotePatchRevRef.current,
          mirror.remoteSubmittedTicket.revision
        );
        const tRes = await kioskFetch(
          `/api/portal/kiosk?action=status&ticketId=${encodeURIComponent(mirror.remoteSubmittedTicket.id)}`
        );
        if (tRes?.ok) {
          const td = (await tRes.json().catch(() => null)) as {
            ticket?: CustomerTicketState | null;
          } | null;
          if (td?.ticket) {
            setAtmPhase("ACTIVE");
            setActiveTicket(td.ticket);
            showToast(`✅ أكمل الموظف تسجيل طلبك (${td.ticket.queueToken})`);
          }
        }
      }
    } finally {
      telemetryInFlightRef.current = false;
    }
  }, [creds, kioskFetch, refreshStatus, warehouseName, showToast, executeRemotePointerSynthesis, executeRemoteKeyEvent]);

  // Immediate debounced telemetry push on EVERY genuine local mutation (including co-browsing during takeover!)
  useEffect(() => {
    if (!creds || applyingRemotePatchRef.current) return;
    const t = window.setTimeout(() => {
      void sendTelemetryHeartbeat();
    }, 280);
    return () => window.clearTimeout(t);
  }, [
    creds,
    atmPhase,
    cart,
    catalogSearch,
    selectedCategory,
    selectedTemplate,
    preferredPaymentMethodId,
    paymentReference,
    stagingHint,
    customerName,
    customerPhone,
    cartNotes,
    activeTicket?.id,
    activeTicket?.gateState,
    visualMirrorOptIn,
    webrtcActive,
    sendTelemetryHeartbeat,
  ]);

  // Periodic lightweight heartbeat (~400ms during active Takeover, ~700ms Shadow, 1500ms idle when streaming, 3500ms idle)
  useEffect(() => {
    if (!creds) return;
    const intervalMs = shadowMirror.takeoverActive
      ? 400
      : shadowMirror.shadowViewing
        ? 700
        : shadowMirror.visualStreamRequested
          ? 1500
          : 3500;
    const id = window.setInterval(() => {
      void sendTelemetryHeartbeat();
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [
    creds,
    shadowMirror.takeoverActive,
    shadowMirror.shadowViewing,
    shadowMirror.visualStreamRequested,
    sendTelemetryHeartbeat,
  ]);

  // Stop WebRTC capture & intercom cleanly on unmount
  useEffect(() => {
    return () => {
      webrtcSenderRef.current?.stop();
      webrtcSenderRef.current = null;
      if (intercomPcRef.current) {
        try {
          intercomPcRef.current.pc.close();
        } catch {
          // ignore
        }
        intercomPcRef.current = null;
      }
    };
  }, []);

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
    catalogRefreshTick,
    kioskFetch,
  ]);

  // Subtle OLED / tablet anti-burn-in pixel shift while idle on ATM Attract landing
  useEffect(() => {
    if (!creds || atmPhase !== "ATTRACT") return;
    const id = window.setInterval(() => {
      setOledShiftIdx((i) => (i + 1) % 4);
    }, 45_000);
    return () => window.clearInterval(id);
  }, [creds, atmPhase]);

  const deviceIdleTimeoutSec = device?.idleTimeoutSec ?? 90;

  // ATM Inactivity Countdown Bar & Auto-Reset back to Attract Screen (strictly paused during active shadow OR takeover)
  useEffect(() => {
    if (!creds || atmPhase !== "ACTIVE") return;
    const timeoutSec = Math.max(30, deviceIdleTimeoutSec);
    if (shadowMirror.takeoverActive || shadowMirror.shadowViewing) {
      // Keep deadline pushed forward while staff is shadowing/assisting so closing never triggers immediate snap-reset
      idleDeadlineRef.current = Date.now() + timeoutSec * 1000;
      return;
    }

    if (idleDeadlineRef.current <= Date.now()) {
      idleMaxSecRef.current = timeoutSec;
      idleDeadlineRef.current = Date.now() + timeoutSec * 1000;
    }

    const markActive = () => {
      const candidate = Date.now() + timeoutSec * 1000;
      if (candidate > idleDeadlineRef.current) {
        idleDeadlineRef.current = candidate;
      }
    };
    const events = ["pointerdown", "keydown", "touchstart", "click"] as const;
    for (const ev of events) window.addEventListener(ev, markActive, { passive: true });

    const interval = window.setInterval(() => {
      const rem = Math.ceil((idleDeadlineRef.current - Date.now()) / 1000);
      if (rem <= 0) {
        resetCustomerSession("انتهت مهلة الجلسة — تمت العودة تلقائياً للشاشة الرئيسية للعميل التالي");
      } else {
        setIdleRemainingSec(rem);
      }
    }, 1000);

    return () => {
      for (const ev of events) window.removeEventListener(ev, markActive);
      window.clearInterval(interval);
    };
  }, [
    creds,
    atmPhase,
    deviceIdleTimeoutSec,
    shadowMirror.takeoverActive,
    shadowMirror.shadowViewing,
    resetCustomerSession,
  ]);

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
            pricingMode: "QTY",
            requestedAmount: null,
            allowPartial: tier.allowPartial !== false,
            stepQty: tier.stepQty ?? 1,
            minOrderQty: tier.minOrderQty ?? 1,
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
  // Also supports instant barcode entry from ATM Attract landing!
  const handleKioskBarcodeScan = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;
      const allowAttractQuickScan = atmPhase === "ATTRACT";
      if (!isCatalogInteractive && !allowAttractQuickScan) return;

      if (allowAttractQuickScan) {
        startNewAtmSession();
        if (!isDirectGoodsRegScreen) {
          // On KIOSK_GATE attract screen, treat scanned code as optional customer card/QR to prefill entry
          setCustomerCardCode(code);
          playScanFeedback("success");
          showToast(`✅ تم مسح البطاقة/الرمز (${code}) — اضغط متابعة لإصدار رقم الدور`);
          return;
        }
      }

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
    [
      atmPhase,
      isCatalogInteractive,
      isDirectGoodsRegScreen,
      kioskFetch,
      showToast,
      startNewAtmSession,
    ]
  );

  // HID wedge listener active on ATM Attract landing AND during Goods Registration
  useEffect(() => {
    if (!creds || (!isCatalogInteractive && atmPhase !== "ATTRACT")) return;
    const hid = new HidWedgeScanner({
      onScan: (evt) => void handleKioskBarcodeScan(evt.code),
    });
    hid.start();
    return () => hid.stop();
  }, [creds, atmPhase, isCatalogInteractive, handleKioskBarcodeScan]);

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
          visitSessionId,
          stagingHint,
          preferredPaymentMethodId: preferredPaymentMethodId || null,
          paymentReference: paymentReference.trim() || null,
          requestPortalAccount: requestPortalAccountOptIn,
        }),
      });
      if (!res) return;
      const data = (await res.json()) as {
        error?: string;
        ticket?: CustomerTicketState;
        portalAccountRequest?: {
          requestNumber?: string;
          alreadyActive?: boolean;
          requestStatus?: string;
        } | null;
      };
      if (!res.ok || !data.ticket) {
        showToast(data.error || "تعذر تسجيل طلب الدخول");
        return;
      }
      setActiveTicket(data.ticket);
      if (data.ticket.visitSessionId) setVisitSessionId(data.ticket.visitSessionId);
      if (data.portalAccountRequest) {
        setPortalReqStatus({
          requestNumber: data.portalAccountRequest.requestNumber,
          alreadyActive: Boolean(data.portalAccountRequest.alreadyActive),
          message: data.portalAccountRequest.alreadyActive
            ? "لديك حساب بوابة عملاء مفعّل مسبقاً بهذا الرقم."
            : `تم تسجيل طلب تفعيل حساب بوابة العملاء (${data.portalAccountRequest.requestNumber || ""}) بانتظار مراجعة الموظف.`,
        });
      }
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

  // Step 3: Submit Registered Goods -> SELF_REGISTERED (supports Staff-Assisted Counter Mode, GATE_APPROVED, and direct GOODS_REGISTRATION_SCREEN)
  async function handleSubmitGoods() {
    if (busy || cart.length === 0) return;
    const isAssisted = Boolean(assistedStaff);
    const isDirect = !activeTicket && isDirectGoodsRegScreen;
    if (!isAssisted && !isDirect && !activeTicket) return;

    for (const l of cart) {
      if (l.pricingMode === "AMOUNT") {
        const calc = resolveLineAmountPricing({
          pricingMode: "AMOUNT",
          unitPrice: l.unitPrice,
          requestedAmount: l.requestedAmount ?? null,
          factorToBase: l.factorToBase,
          allowPartial: l.allowPartial,
          stepQty: l.stepQty,
          minOrderQty: l.minOrderQty,
        });
        if (!calc.ok) {
          showToast(`${l.description}: ${calc.error}`);
          return;
        }
      }
    }

    setBusy(true);
    try {
      const itemsPayload = cart.map((l) => ({
        itemId: l.itemId,
        description: l.description,
        unitCode: l.unitCode,
        unitLabel: l.unitCode === "OTHER" ? l.customUnitLabel || l.unitLabel : l.unitLabel,
        customUnitLabel: l.unitCode === "OTHER" ? l.customUnitLabel || l.unitLabel : null,
        factorToBase: l.factorToBase,
        pricingMode: l.pricingMode === "AMOUNT" ? "AMOUNT" : "QTY",
        requestedAmount: l.pricingMode === "AMOUNT" ? (l.requestedAmount ?? null) : null,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        isUnlistedCustom: l.isUnlistedCustom,
        notes: l.notes || null,
      }));

      const res = isAssisted
        ? await assistedKioskFetch("/api/portal/kiosk", {
            method: "POST",
            headers: {
              "X-Idempotency-Key": `kiosk-assisted-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            },
            body: JSON.stringify({
              action: "ASSISTED_REGISTER_GOODS",
              ticketId: activeTicket?.id ?? null,
              customerName: customerName.trim(),
              customerPhone: customerPhone.trim(),
              customerCardCode: customerCardCode.trim() || null,
              visitSessionId,
              stagingHint,
              preferredPaymentMethodId: preferredPaymentMethodId || null,
              paymentReference: paymentReference.trim() || null,
              notes: cartNotes.trim(),
              items: itemsPayload,
            }),
          })
        : await kioskFetch("/api/portal/kiosk", {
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
                  visitSessionId,
                  stagingHint,
                  preferredPaymentMethodId: preferredPaymentMethodId || null,
                  paymentReference: paymentReference.trim() || null,
                  requestPortalAccount: requestPortalAccountOptIn,
                  notes: cartNotes.trim(),
                  items: itemsPayload,
                }
                : {
                  action: "REGISTER_GOODS",
                  ticketId: activeTicket!.id,
                  preferredPaymentMethodId: preferredPaymentMethodId || null,
                  paymentReference: paymentReference.trim() || null,
                  notes: cartNotes.trim(),
                  items: itemsPayload,
                }
            ),
          });
      if (!res) return;
      const data = (await res.json()) as {
        error?: string;
        ticket?: CustomerTicketState;
        portalAccountRequest?: {
          requestNumber?: string;
          alreadyActive?: boolean;
          requestStatus?: string;
        } | null;
      };
      if (!res.ok || !data.ticket) {
        showToast(data.error || "تعذر إرسال الطلب");
        return;
      }
      setActiveTicket(data.ticket);
      if (data.ticket.visitSessionId) setVisitSessionId(data.ticket.visitSessionId);
      if (data.portalAccountRequest) {
        setPortalReqStatus({
          requestNumber: data.portalAccountRequest.requestNumber,
          alreadyActive: Boolean(data.portalAccountRequest.alreadyActive),
          message: data.portalAccountRequest.alreadyActive
            ? "لديك حساب بوابة عملاء مفعّل مسبقاً بهذا الرقم."
            : `تم تسجيل طلب تفعيل حساب بوابة العملاء (${data.portalAccountRequest.requestNumber || ""}) بانتظار مراجعة الموظف.`,
        });
      }
      cameraRef.current?.stop();
      setCameraOpen(false);
      showToast(`✅ تم إرسال طلبك (${data.ticket.queueToken}) إلى الكاشير بنجاح`);
    } finally {
      setBusy(false);
    }
  }

  // Request-only Kiosk Portal Account Opt-In (PENDING_STAFF_APPROVAL — never auto-creates active accounts)
  async function handleSubmitKioskPortalRequest(e: React.FormEvent) {
    e.preventDefault();
    if (portalReqBusy) return;
    const reqName = (portalReqName || customerName || activeTicket?.customerName || "").trim();
    const reqPhone = (portalReqPhone || customerPhone || activeTicket?.customerPhone || "").trim();
    if (!reqName || !reqPhone) {
      showToast("يرجى إدخال الاسم ورقم الجوال الصحيح لطلب تفعيل حساب بوابة العملاء");
      return;
    }
    setPortalReqBusy(true);
    try {
      const res = await kioskFetch("/api/portal/kiosk", {
        method: "POST",
        headers: {
          "X-Idempotency-Key": `kiosk-preq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        },
        body: JSON.stringify({
          action: "REQUEST_PORTAL_ACCOUNT",
          customerName: reqName,
          customerPhone: reqPhone,
          customerEmail: portalReqEmail.trim() || null,
          ticketId: activeTicket?.id ?? null,
          queueToken: activeTicket?.queueToken ?? null,
        }),
      });
      if (!res) return;
      const data = (await res.json()) as {
        error?: string;
        alreadyActive?: boolean;
        request?: { requestNumber?: string; requestStatus?: string } | null;
      };
      if (!res.ok) {
        showToast(data.error || "تعذر إرسال طلب تفعيل حساب البوابة");
        return;
      }
      setPortalReqStatus({
        requestNumber: data.request?.requestNumber,
        alreadyActive: Boolean(data.alreadyActive),
        message: data.alreadyActive
          ? "لديك حساب بوابة عملاء مفعّل مسبقاً بهذا الرقم."
          : `✅ تم استلام طلب تفعيل حساب بوابة العملاء (${data.request?.requestNumber || ""}) — بانتظار مراجعة واعتماد الموظف.`,
      });
      setPortalReqOpen(false);
      showToast("✅ تم إرسال طلب تفعيل حساب بوابة العملاء للمراجعة");
    } finally {
      setPortalReqBusy(false);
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
        ...(ticket.preferredPaymentMethodLabelAr
          ? [
              {
                labelAr: "وسيلة الدفع المفضلة",
                value: ticket.paymentReference
                  ? `${ticket.preferredPaymentMethodLabelAr} (مرجع: ${ticket.paymentReference})`
                  : ticket.preferredPaymentMethodLabelAr,
              },
            ]
          : []),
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

  function shareProformaWhatsApp(ticket: CustomerTicketState) {
    const msg = [
      `*تذكرة طلب — ${branding.tenantNameAr}*`,
      `رقم الدور: ${ticket.queueToken}`,
      ticket.sessionSequence && ticket.sessionSequence > 1
        ? `طلب رقم #${ticket.sessionSequence} في الجلسة`
        : "",
      `العميل: ${ticket.customerName}`,
      `الأصناف: ${ticket.lines.length}`,
      `الإجمالي التقديري: ${formatMoney(ticket.totalConfirmed || ticket.totalEstimated, ticket.currency)}`,
      ticket.preferredPaymentMethodLabelAr
        ? `وسيلة الدفع المفضلة: ${ticket.preferredPaymentMethodLabelAr}${ticket.paymentReference ? ` (مرجع: ${ticket.paymentReference})` : ""}`
        : "",
      ticket.invoiceNumber ? `الفاتورة: ${ticket.invoiceNumber}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const digits = (ticket.customerPhone || "").replace(/[^0-9]/g, "");
    const intl = digits.length === 9 && digits.startsWith("7") ? `967${digits}` : digits;
    openExternalOrWhatsApp(
      intl
        ? `https://wa.me/${intl}?text=${encodeURIComponent(msg)}`
        : `https://wa.me/?text=${encodeURIComponent(msg)}`
    );
  }

  async function handleAfterSaleLookup(e: React.FormEvent) {
    e.preventDefault();
    if (afterSaleBusy || !afterSaleInvNo.trim() || !afterSaleVerify.trim()) return;
    setAfterSaleBusy(true);
    setAfterSaleError(null);
    setAfterSaleSubmittedNo(null);
    try {
      const qs = new URLSearchParams({
        action: "after_sale_lookup",
        invoiceNumber: afterSaleInvNo.trim(),
        verify: afterSaleVerify.trim(),
      });
      const res = await kioskFetch(`/api/portal/kiosk?${qs.toString()}`);
      if (!res) return;
      const d = (await res.json()) as {
        found?: boolean;
        invoice?: KioskSafeInvoiceLookupView;
        error?: string;
      };
      if (!res.ok || !d.found || !d.invoice) {
        setAfterSaleFound(null);
        setAfterSaleError(d.error || "لم يتم العثور على الفاتورة أو لم يتطابق رمز التحقق.");
        return;
      }
      setAfterSaleFound(d.invoice);
      const initQty: Record<string, string> = {};
      for (const l of d.invoice.lines) initQty[l.id] = String(l.quantity);
      setAfterSaleLineQty(initQty);
    } finally {
      setAfterSaleBusy(false);
    }
  }

  async function handleAfterSaleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (afterSaleBusy || !afterSaleFound || !afterSaleReason.trim()) return;
    setAfterSaleBusy(true);
    setAfterSaleError(null);
    try {
      const requestedLines = afterSaleFound.lines
        .map((l) => ({
          invoiceItemId: l.id,
          quantity: Math.max(0, Number(afterSaleLineQty[l.id] || 0)),
        }))
        .filter((l) => l.quantity > 0);
      const res = await kioskFetch("/api/portal/kiosk", {
        method: "POST",
        headers: {
          "X-Idempotency-Key": `kiosk-asr-${afterSaleFound.invoiceNumber}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: "SUBMIT_AFTER_SALE_REQUEST",
          invoiceNumber: afterSaleFound.invoiceNumber,
          verify: afterSaleVerify.trim(),
          requestType: afterSaleType,
          reason: afterSaleReason.trim(),
          requestedLines,
        }),
      });
      if (!res) return;
      const d = (await res.json()) as {
        error?: string;
        request?: { requestNumber: string };
      };
      if (!res.ok || !d.request) {
        setAfterSaleError(d.error || "تعذر إرسال طلب ما بعد البيع.");
        return;
      }
      setAfterSaleSubmittedNo(d.request.requestNumber);
      showToast(`✅ تم إرسال طلب ما بعد البيع (${d.request.requestNumber}) بانتظار موافقة الموظف`);
    } finally {
      setAfterSaleBusy(false);
    }
  }

  async function handleAskKioskAi(e?: React.FormEvent, presetQuestion?: string) {
    e?.preventDefault();
    const q = (presetQuestion ?? aiQuery).trim();
    if (!q || aiBusy) return;
    setAiBusy(true);
    setAiEscalated(false);
    try {
      const res = await kioskFetch("/api/portal/kiosk", {
        method: "POST",
        body: JSON.stringify({
          action: "AI_ASSIST",
          message: q,
          lang: dir === "ltr" ? "en" : "ar",
          currency: activeTicket?.currency || "YER",
        }),
      });
      if (!res) return;
      const d = (await res.json().catch(() => ({}))) as {
        reply?: string;
        source?: "GEMINI" | "LOCAL_DETERMINISTIC";
        suggestedItems?: KioskAiCatalogSuggestion[];
        handoffSummary?: string;
        error?: string;
      };
      if (!res.ok) {
        setAiReply(d.error || "تعذر تشغيل المساعد الذكي حالياً — يمكنك طلب مساعدة موظف.");
        return;
      }
      setAiReply(d.reply || null);
      setAiSource(d.source || "LOCAL_DETERMINISTIC");
      setAiSuggestions(Array.isArray(d.suggestedItems) ? d.suggestedItems : []);
      setAiHandoffSummary(d.handoffSummary || q);
    } finally {
      setAiBusy(false);
    }
  }

  async function handleDirectHelpRequest() {
    if (directHelpBusy) return;
    setDirectHelpBusy(true);
    try {
      const res = await kioskFetch("/api/portal/kiosk", {
        method: "POST",
        body: JSON.stringify({
          action: "HELP_REQUEST",
          customerQuestion: "طلب مساعدة موظف فورية من الشاشة",
          summary: `العميل طلب مساعدة موظف (${cart.length} صنف في السلة).`,
        }),
      });
      if (!res?.ok) {
        showToast("تعذر إرسال طلب المساعدة حالياً");
        return;
      }
      setDirectHelpSent(true);
      showToast("✅ تم إشعار الموظف فوراً — سيساعدك الآن على الشاشة");
      window.setTimeout(() => setDirectHelpSent(false), 15_000);
    } finally {
      setDirectHelpBusy(false);
    }
  }

  async function handleEscalateKioskAiToStaff() {
    if (aiEscalateBusy) return;
    setAiEscalateBusy(true);
    try {
      const res = await kioskFetch("/api/portal/kiosk", {
        method: "POST",
        body: JSON.stringify({
          action: "AI_ESCALATE",
          customerQuestion: aiQuery.trim() || "طلب مساعدة موظف من شاشة الكشك",
          summary:
            aiHandoffSummary ||
            aiQuery.trim() ||
            "العميل يطلب مساعدة موظف في البحث عن الأصناف أو إكمال السلة.",
          suggestedItems: aiSuggestions.slice(0, 4).map((s) => s.nameAr),
        }),
      });
      if (!res?.ok) {
        showToast("تعذر إرسال طلب المساعدة للموظف حالياً");
        return;
      }
      setAiEscalated(true);
      showToast("✅ تم إشعار الموظف بملخص طلبك — سيساعدك على الشاشة الآن");
    } finally {
      setAiEscalateBusy(false);
    }
  }

  function addAiSuggestionToKioskCart(sug: KioskAiCatalogSuggestion) {
    if (atmPhase === "ATTRACT") {
      startNewAtmSession();
    }
    const qty =
      sug.pricingMode === "AMOUNT" && sug.derivedQty && sug.derivedQty > 0
        ? sug.derivedQty
        : sug.minOrderQty || 1;
    setCart((prev) => [
      ...prev,
      {
        key: `kai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        itemId: sug.itemId,
        sku: sug.sku,
        description: sug.nameAr,
        unitCode: sug.unitCode,
        unitLabel: sug.unitLabel,
        customUnitLabel: "",
        factorToBase: sug.factorToBase || 1,
        pricingMode: sug.pricingMode,
        requestedAmount: sug.pricingMode === "AMOUNT" ? sug.requestedAmount : null,
        allowPartial: sug.allowPartial,
        stepQty: sug.stepQty,
        minOrderQty: sug.minOrderQty,
        quantity: qty,
        unitPrice: sug.unitPrice,
        isUnlistedCustom: false,
        notes: "",
        unitTiers: [
          {
            unitCode: sug.unitCode,
            unitLabel: sug.unitLabel,
            multiplierToBase: sug.factorToBase || 1,
            unitPrice: sug.unitPrice,
            allowPartial: sug.allowPartial,
            stepQty: sug.stepQty,
            minOrderQty: sug.minOrderQty,
          },
        ],
      },
    ]);
    showToast(
      sug.pricingMode === "AMOUNT" && sug.requestedAmount
        ? `✅ تمت إضافة ${sug.nameAr} بمبلغ ${fmtNum(sug.requestedAmount)} ${sug.currency} (≈ ${fmtNum(qty)} ${sug.unitLabel})`
        : `✅ تمت إضافة ${sug.nameAr} (${sug.unitLabel}) للسلة`
    );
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
              <input name="fld_customerselfservicekioskapp_1"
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
              <input name="fld_customerselfservicekioskapp_2"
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
              <input name="fld_customerselfservicekioskapp_3"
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
            <div className="pt-2 text-center">
              <Link
                href="/"
                data-testid="kiosk-unpaired-return-home-link"
                className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-600 hover:text-emerald-700"
              >
                <Home className="w-3.5 h-3.5" />
                <span>العودة لصفحة المنشأة</span>
              </Link>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const cartUnitsCount = cart.reduce((s, l) => s + Math.max(0, l.quantity), 0);
  const catalogGridClass =
    viewMode === "list"
      ? "grid grid-cols-1 gap-2"
      : viewMode === "small_icons"
        ? "grid grid-cols-2 sm:grid-cols-3 gap-2"
        : viewMode === "large_icons"
          ? "grid grid-cols-1 gap-3"
          : "grid grid-cols-1 sm:grid-cols-2 gap-2.5";

  return (
    <div
      dir={dir}
      data-kiosk-theme={catalogTheme}
      data-kiosk-hc={highContrast ? "1" : "0"}
      data-testid="kiosk-active-app"
      className={`min-h-screen flex flex-col transition-colors duration-300 ${styles.pageBg}`}
    >
      {/* Clean Branded Kiosk Header (ZERO admin/staff navigation links!) */}
      <header
        style={{ borderBottomColor: "var(--kiosk-accent)" }}
        className={`border-b-4 px-4 py-3 shadow-xs sticky top-0 z-20 backdrop-blur-md transition-colors ${styles.modalSurface}`}
      >
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {branding.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={branding.logoUrl}
                alt={branding.tenantNameAr}
                className="w-11 h-11 rounded-xl object-contain border p-1 bg-white shrink-0"
                style={{ borderColor: "var(--kiosk-border)" }}
              />
            )}
            <div className="min-w-0">
              <h1 className={`text-base sm:text-lg font-black leading-tight truncate ${styles.heading}`}>
                {branding.tenantNameAr}
              </h1>
              <div className={`text-[11px] font-bold flex flex-wrap items-center gap-1.5 ${styles.muted}`}>
                <span className="truncate">
                  {isDirectGoodsRegScreen
                    ? "شاشة تسجيل طلبات البضاعة"
                    : "بوابة الخدمة الذاتية للعملاء"}{" "}
                  • {device?.label || creds.deviceId}
                </span>
                <span
                  data-testid="kiosk-screen-mode-badge"
                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold shrink-0 ${styles.categoryBadge}`}
                >
                  {isDirectGoodsRegScreen ? "تسجيل بضاعة مباشر" : "بوابة دخول"}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {atmPhase === "ACTIVE" && sessionTickets.length > 0 && (
              <span
                data-testid="kiosk-session-chain-badge"
                className={`px-2.5 py-1 rounded-xl text-[11px] font-black ${styles.categoryBadge}`}
              >
                جلسة حالية • طلب #{sessionTickets.length + (activeTicket ? 0 : 1)}
              </span>
            )}
            {activeTicket && (
              <span
                className={`px-3 py-1.5 rounded-xl font-mono font-black text-sm shadow-xs ${styles.ctaBtn}`}
              >
                دور: {activeTicket.queueToken}
              </span>
            )}
            <button
              type="button"
              data-testid="kiosk-header-help-btn"
              disabled={directHelpBusy}
              onClick={() => void handleDirectHelpRequest()}
              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1 transition ${
                directHelpSent
                  ? "bg-amber-500 text-slate-950"
                  : "border border-amber-400/70 bg-amber-500/15 text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>
                {directHelpSent
                  ? "تم إشعار الموظف"
                  : directHelpBusy
                    ? "جاري الإرسال..."
                    : "طلب مساعدة موظف"}
              </span>
            </button>
            {shadowMirror.allowKioskAi && !shadowMirror.maintenanceMode && (
              <button
                type="button"
                data-testid="kiosk-ai-helper-toggle"
                onClick={() => setAiHelperOpen((v) => !v)}
                className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1 transition ${
                  aiHelperOpen ? styles.chipActive : styles.secondaryBtn
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>مساعد ذكي</span>
              </button>
            )}
            <button
              type="button"
              data-testid="kiosk-visual-mirror-optin-toggle"
              onClick={() => toggleVisualMirrorOptIn()}
              title="تفعيل أو إيقاف البث المرئي الاختياري للموظف أثناء المساعدة فقط"
              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1 transition ${
                visualMirrorOptIn ? styles.chipActive : styles.secondaryBtn
              }`}
            >
              {visualMirrorOptIn ? (
                <Video className="w-3.5 h-3.5" />
              ) : (
                <VideoOff className="w-3.5 h-3.5" />
              )}
              <span>{visualMirrorOptIn ? "بث مرئي مفعّل" : "مشاركة الشاشة"}</span>
            </button>
            <button
              type="button"
              data-testid="kiosk-assisted-mode-toggle"
              disabled={assistedChecking}
              onClick={() => void handleToggleAssistedMode()}
              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1 transition ${
                isAssistedCounterMode ? styles.chipActive : styles.secondaryBtn
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>
                {assistedChecking
                  ? "جاري التحقق..."
                  : isAssistedCounterMode
                    ? "وضع المساعدة نشط"
                    : "مساعدة موظف"}
              </span>
            </button>
            {atmPhase === "ACTIVE" && (
              <button
                type="button"
                data-testid="kiosk-header-finish-btn"
                onClick={() => resetCustomerSession("تم إنهاء الجلسة والعودة للشاشة الرئيسية")}
                className="px-2.5 py-1.5 rounded-xl border border-rose-400/60 bg-rose-500/10 text-rose-600 dark:text-rose-300 text-[11px] font-extrabold inline-flex items-center gap-1 transition hover:bg-rose-500/20"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>إنهاء</span>
              </button>
            )}
            {isLockedTabMode && !unlockedTab && (
              <button
                type="button"
                data-testid="kiosk-locked-tab-pin-btn"
                onClick={() => setExitPinModalOpen(true)}
                className={`px-2.5 py-1.5 rounded-xl text-[11px] inline-flex items-center gap-1 ${styles.secondaryBtn}`}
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

      {/* Visible ATM Inactivity Countdown Bar + "+60s" Extension */}
      {atmPhase === "ACTIVE" &&
        idleRemainingSec !== null &&
        (isReceiptLoopView || idleRemainingSec <= 35) && (
          <div
            data-testid="kiosk-idle-countdown-bar"
            className="bg-amber-50 border-b border-amber-200 px-4 py-2"
          >
            <div className="max-w-5xl mx-auto space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="font-black text-amber-900 flex items-center gap-1.5">
                  <Timer className="w-4 h-4 text-amber-700" />
                  <span data-testid="kiosk-idle-countdown">
                    العودة التلقائية للشاشة الرئيسية خلال {idleRemainingSec} ثانية
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="kiosk-stay-in-session-btn"
                    onClick={extendSessionCountdown}
                    className="px-3 py-1 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-[11px]"
                  >
                    البقاء في الجلسة (+60ث)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      resetCustomerSession("تم إنهاء الجلسة ومسح البيانات — الشاشة جاهزة للعميل التالي")
                    }
                    className="px-2.5 py-1 rounded-xl border border-amber-400 bg-white text-amber-900 font-bold text-[11px]"
                  >
                    إنهاء الآن
                  </button>
                </div>
              </div>
              <div className="w-full h-1.5 rounded-full bg-amber-200 overflow-hidden">
                <div
                  className="h-full bg-amber-600 transition-all duration-1000"
                  style={{
                    width: `${Math.min(100, Math.max(2, Math.round((idleRemainingSec / Math.max(1, idleMaxSec)) * 100)))}%`,
                  }}
                />
              </div>
            </div>
          </div>
        )}

      {isAssistedCounterMode && assistedStaff && (
        <div
          data-testid="kiosk-assisted-mode-banner"
          className={`border-b px-4 py-2 ${styles.toolbarSurface}`}
        >
          <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className={`font-black flex items-center gap-1.5 ${styles.heading}`}>
              <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: "var(--kiosk-accent)" }} />
              <span>
                وضع مساعدة الموظف (Assisted Counter Mode): {assistedStaff.userDisplay} — يتم تسجيل الطلب باسم الموظف المساعد في سجل التدقيق
              </span>
            </div>
            <button
              type="button"
              data-testid="kiosk-assisted-mode-exit-btn"
              onClick={() => void handleToggleAssistedMode()}
              className={`px-2.5 py-1 rounded-xl text-[11px] font-extrabold ${styles.secondaryBtn}`}
            >
              إنهاء وضع المساعدة
            </button>
          </div>
        </div>
      )}

      {/* High-Visibility Quick-Prompt Banner from Staff */}
      {shadowMirror.quickBanner && (
        <div
          data-testid="kiosk-quick-prompt-banner"
          dir={dir}
          className={`border-b px-4 py-2.5 text-center shadow-sm ${
            shadowMirror.quickBanner.tone === "success"
              ? "bg-emerald-600 text-white border-emerald-500"
              : shadowMirror.quickBanner.tone === "warning"
                ? "bg-amber-500 text-slate-950 border-amber-400"
                : "bg-sky-600 text-white border-sky-500"
          }`}
        >
          <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-center gap-2 text-xs sm:text-sm font-black">
            <span>{shadowMirror.quickBanner.text}</span>
            <span className="text-[10px] opacity-85 font-bold">
              — {shadowMirror.quickBanner.sentBy}
            </span>
          </div>
        </div>
      )}

      {/* Exclusive Customer Touch-Lock Banner & Transparent Shield (blocks accidental taps during staff edits) */}
      {shadowMirror.takeoverActive && shadowMirror.lockCustomerInput && (
        <>
          <div
            data-testid="kiosk-customer-touch-lock-banner"
            dir={dir}
            className="bg-indigo-600 text-white border-b border-indigo-500 px-4 py-2 text-center shadow-sm"
          >
            <div className="max-w-5xl mx-auto inline-flex items-center gap-2 text-xs sm:text-sm font-black">
              <Lock className="w-4 h-4 shrink-0" />
              <span>الموظف يقوم بمساعدتك الآن في إكمال طلبك...</span>
            </div>
          </div>
          <div
            data-kiosk-touch-lock-shield="1"
            data-testid="kiosk-customer-touch-lock-overlay"
            aria-label="الشاشة مؤقتاً تحت تحكم الموظف لمساعدتك"
            className="fixed inset-0 z-[55] bg-transparent cursor-wait"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          />
        </>
      )}

      {/* Offscreen zero-taint canvas for silent captureStream(30) WebRTC streaming */}
      <canvas ref={liveMirrorCanvasRef} className="hidden" aria-hidden="true" />
      {/* Hidden audio element for 2-way staff Push-to-Talk intercom */}
      <audio ref={intercomAudioRef} autoPlay playsInline className="hidden" />

      {/* Unobtrusive Live Shadow / Co-Pilot Takeover Presence Indicator (4-Theme Harmonized) */}
      {(shadowMirror.takeoverActive || shadowMirror.shadowViewing) && (
        <div
          data-testid={
            shadowMirror.takeoverActive
              ? "kiosk-remote-takeover-indicator"
              : "kiosk-shadow-viewing-indicator"
          }
          className={`border-b px-4 py-1.5 ${styles.toolbarSurface}`}
        >
          <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2 text-[11px] font-extrabold">
            <div className={`inline-flex items-center gap-2 ${styles.heading}`}>
              <span
                className={`w-2 h-2 rounded-full animate-pulse ${
                  shadowMirror.takeoverActive ? "bg-emerald-500" : "bg-sky-500"
                }`}
              />
              {shadowMirror.takeoverActive ? (
                <>
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--kiosk-accent)" }} />
                  <span>
                    الموظف يساعدك في إكمال الطلب
                    {shadowMirror.takeoverStaffDisplay ? ` (${shadowMirror.takeoverStaffDisplay})` : ""}
                  </span>
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5 shrink-0 text-sky-500" />
                  <span>الموظف يتابع الشاشة الآن</span>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="kiosk-visual-mirror-banner-btn"
                onClick={() => toggleVisualMirrorOptIn()}
                className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold inline-flex items-center gap-1 ${
                  visualMirrorOptIn ? styles.chipActive : styles.secondaryBtn
                }`}
              >
                {visualMirrorOptIn ? (
                  <Video className="w-3 h-3" />
                ) : (
                  <VideoOff className="w-3 h-3" />
                )}
                <span>
                  {visualMirrorOptIn ? "إيقاف البث المرئي" : "السماح بالبث المرئي للموظف"}
                </span>
              </button>
              {visualMirrorOptIn && (
                <button
                  type="button"
                  data-testid="kiosk-webrtc-share-btn"
                  onClick={() => void handleToggleWebRtcScreenShare()}
                  className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold inline-flex items-center gap-1 ${
                    webrtcActive ? "bg-rose-600 text-white" : styles.secondaryBtn
                  }`}
                >
                  <Monitor className="w-3 h-3" />
                  <span>{webrtcActive ? "إيقاف WebRTC" : "بث شاشة WebRTC"}</span>
                </button>
              )}
              <span className={`text-[10px] font-bold ${styles.muted}`}>
                {shadowMirror.takeoverActive ? "مساعدة فورية مباشرة" : "مراقبة للمساعدة عند الحاجة"}
              </span>
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div className="max-w-5xl w-full mx-auto px-4 pt-3">
          <div className="p-3 rounded-2xl bg-emerald-600 text-white text-xs font-extrabold shadow-sm">
            {notice}
          </div>
        </div>
      )}

      {/* Request-Only After-Sale Modal (4-Theme Synchronized, RTL-Aligned Inputs, Panoramic Modal Motion) */}
      {afterSaleOpen && (
        <div
          dir={dir}
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto"
        >
          <div
            data-testid="kiosk-after-sale-modal"
            className={`sm-modal-pop rounded-3xl max-w-lg w-full p-5 sm:p-6 space-y-4 ${styles.modalSurface}`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className={`font-black text-sm flex items-center gap-2 ${styles.heading}`}>
                <FileEdit className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>طلب ما بعد البيع (مرتجع / استرداد / تعديل فاتورة)</span>
              </div>
              <button
                type="button"
                onClick={() => setAfterSaleOpen(false)}
                className={`p-1.5 rounded-xl ${styles.secondaryBtn}`}
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className={`text-[11px] font-bold leading-relaxed ${styles.muted}`}>
              يتم إرسال طلبك للموظف المختص فقط للمراجعة والاعتماد — لا يتم أي تعديل أو استرداد مباشر من هذه الشاشة.
            </p>

            {afterSaleSubmittedNo ? (
              <div
                data-testid="kiosk-after-sale-submitted-box"
                className={`kiosk-panoramic-stage p-5 rounded-2xl text-center space-y-3 border ${styles.toolbarSurface}`}
              >
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <div className={`font-black text-sm ${styles.heading}`}>
                  تم استلام طلبك بنجاح ({afterSaleSubmittedNo})
                </div>
                <div className={`text-xs font-bold ${styles.muted}`}>
                  يرجى التوجه للكاشير أو الموظف المختص لمراجعة الطلب واعتماده.
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAfterSaleOpen(false);
                    setAfterSaleSubmittedNo(null);
                    setAfterSaleFound(null);
                    setAfterSaleReason("");
                  }}
                  className={`px-5 py-2.5 rounded-xl text-xs font-black ${styles.ctaBtn}`}
                >
                  إغلاق
                </button>
              </div>
            ) : (
              <>
                <form onSubmit={handleAfterSaleLookup} className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label htmlFor={`${uid}-asr-inv`} className={`block text-[11px] font-extrabold ${styles.heading}`}>
                        رقم الفاتورة
                      </label>
                      <input name="fld_customerselfservicekioskapp_4"
                        id={`${uid}-asr-inv`}
                        type="text"
                        dir={dir}
                        required
                        data-testid="kiosk-asr-invoice-input"
                        value={afterSaleInvNo}
                        onChange={(e) => setAfterSaleInvNo(e.target.value)}
                        placeholder="مثال: INV-2026-0001"
                        className={`w-full rounded-xl px-3.5 py-2.5 font-mono font-bold text-right ${styles.modalInput}`}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={`${uid}-asr-ver`} className={`block text-[11px] font-extrabold ${styles.heading}`}>
                        رمز التحقق QR أو رقم الجوال
                      </label>
                      <input name="fld_customerselfservicekioskapp_5"
                        id={`${uid}-asr-ver`}
                        type="text"
                        dir={dir}
                        required
                        data-testid="kiosk-asr-verify-input"
                        value={afterSaleVerify}
                        onChange={(e) => setAfterSaleVerify(e.target.value)}
                        placeholder="رمز QR أو رقم الجوال / سند القبض"
                        className={`w-full rounded-xl px-3.5 py-2.5 font-mono font-bold text-right ${styles.modalInput}`}
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={afterSaleBusy}
                    data-testid="kiosk-asr-lookup-btn"
                    className={`w-full py-2.5 rounded-xl font-black text-xs disabled:opacity-50 ${styles.ctaBtn}`}
                  >
                    {afterSaleBusy ? "جاري التحقق من الفاتورة..." : "التحقق من الفاتورة"}
                  </button>
                </form>

                {afterSaleError && (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-400/50 text-rose-600 dark:text-rose-300 text-xs font-bold">
                    {afterSaleError}
                  </div>
                )}

                {afterSaleFound && (
                  <form
                    onSubmit={handleAfterSaleSubmit}
                    className={`kiosk-panoramic-stage space-y-3 text-xs border-t pt-3.5 ${styles.divider}`}
                  >
                    <div className={`p-3 rounded-xl flex flex-wrap justify-between gap-2 font-bold ${styles.toolbarSurface}`}>
                      <span>
                        الفاتورة: <strong className="font-mono">{afterSaleFound.invoiceNumber}</strong>
                      </span>
                      <span>
                        الإجمالي:{" "}
                        <strong className={`font-mono ${styles.priceText}`}>
                          {formatMoney(afterSaleFound.totalAmount, afterSaleFound.currency)}
                        </strong>
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: "PARTIAL_RETURN", label: "مرتجع جزئي" },
                          { id: "FULL_REFUND", label: "استرداد كامل" },
                          { id: "EDIT_INVOICE", label: "تعديل فاتورة" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setAfterSaleType(opt.id)}
                          className={`py-2 px-2 rounded-xl font-extrabold text-[11px] transition ${afterSaleType === opt.id ? styles.ctaBtn : styles.secondaryBtn
                            }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {afterSaleType !== "FULL_REFUND" && (
                      <div className="space-y-1.5 max-h-40 overflow-y-auto">
                        <div className={`font-extrabold ${styles.muted}`}>
                          {afterSaleType === "PARTIAL_RETURN"
                            ? "حدد الكمية المطلوب إرجاعها لكل صنف (0 = بدون إرجاع):"
                            : "الكميات المقترحة للتعديل:"}
                        </div>
                        {afterSaleFound.lines.map((l) => (
                          <div
                            key={l.id}
                            className={`flex items-center justify-between gap-2 p-2.5 rounded-xl ${styles.card}`}
                          >
                            <div className="min-w-0">
                              <div className={`font-bold truncate ${styles.heading}`}>{l.description}</div>
                              <div className={`text-[10px] ${styles.muted}`}>
                                المفوتر: {fmtNum(l.quantity)} {l.unitLabel} × {fmtNum(l.unitPrice)}
                              </div>
                            </div>
                            <input id={String("fld-customerselfservicekioskapp-6")} name="fld_customerselfservicekioskapp_7" aria-label="قيمة رقمية / Number"
                              type="number"
                              min="0"
                              max={afterSaleType === "PARTIAL_RETURN" ? l.quantity : undefined}
                              step="any"
                              value={afterSaleLineQty[l.id] ?? "0"}
                              onChange={(e) =>
                                setAfterSaleLineQty((prev) => ({ ...prev, [l.id]: e.target.value }))
                              }
                              className={`w-20 rounded-xl px-2 py-1.5 text-center font-mono font-bold ${styles.modalInput}`}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    <textarea id="fld-customerselfservicekioskapp-8" name="fld_customerselfservicekioskapp_9" aria-label="اكتب سبب الطلب (مطلوب للمراجعة والاعتماد)..."
                      required
                      rows={2}
                      dir={dir}
                      data-testid="kiosk-asr-reason-input"
                      value={afterSaleReason}
                      onChange={(e) => setAfterSaleReason(e.target.value)}
                      placeholder="اكتب سبب الطلب (مطلوب للمراجعة والاعتماد)..."
                      className={`w-full rounded-xl px-3.5 py-2.5 font-bold text-right ${styles.modalInput}`}
                    />

                    <button
                      type="submit"
                      disabled={afterSaleBusy || !afterSaleReason.trim()}
                      data-testid="kiosk-asr-submit-btn"
                      className={`w-full py-2.5 rounded-xl font-black text-xs disabled:opacity-45 ${styles.ctaBtn}`}
                    >
                      {afterSaleBusy ? "جاري الإرسال..." : "إرسال الطلب للموظف المختص"}
                    </button>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Exit PIN Modal for Locked Counter Tab */}
      {exitPinModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-md flex items-center justify-center p-4">
          <div className={`sm-modal-pop rounded-3xl max-w-sm w-full p-5 space-y-4 ${styles.modalSurface}`}>
            <div className="flex items-center justify-between">
              <div className={`font-black text-sm flex items-center gap-2 ${styles.heading}`}>
                <KeyRound className="w-4 h-4 text-emerald-500" />
                <span>إلغاء قفل التبويب (للموظف فقط)</span>
              </div>
              <button
                type="button"
                onClick={() => setExitPinModalOpen(false)}
                className={`p-1.5 rounded-xl ${styles.secondaryBtn}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleVerifyExitPin} className="space-y-3 text-xs">
              <input id="fld-customerselfservicekioskapp-10" name="fld_customerselfservicekioskapp_11" aria-label="أدخل رمز الخروج (4 أرقام)"
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={exitPinInput}
                onChange={(e) => setExitPinInput(e.target.value)}
                placeholder="أدخل رمز الخروج (4 أرقام)"
                className={`w-full rounded-xl px-3 py-2.5 text-center font-mono text-lg tracking-widest font-black ${styles.modalInput}`}
              />
              {exitPinError && <div className="text-rose-500 font-bold">{exitPinError}</div>}
              <button
                type="submit"
                className={`w-full py-2.5 rounded-xl font-black ${styles.ctaBtn}`}
              >
                تحقق وإلغاء القفل
              </button>
            </form>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-5xl w-full mx-auto p-4 space-y-4">
        {/* STEP 0: ATM-Style Attract / Home Landing (Clean boot for BOTH KIOSK_GATE and GOODS_REGISTRATION_SCREEN) */}
        {atmPhase === "ATTRACT" && (
          <div
            key="stage-attract"
            data-testid="kiosk-atm-attract-screen"
            className="kiosk-panoramic-stage min-h-[72vh] flex items-center justify-center p-4"
          >
            <div
              style={{
                transform:
                  oledShiftIdx === 1
                    ? "translate(6px, -4px)"
                    : oledShiftIdx === 2
                      ? "translate(-6px, 4px)"
                      : oledShiftIdx === 3
                        ? "translate(4px, 6px)"
                        : "translate(0px, 0px)",
              }}
              className={`max-w-xl w-full rounded-[2rem] p-8 sm:p-10 text-center space-y-6 transition-transform duration-1000 ${styles.modalSurface}`}
            >
              {branding.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={branding.logoUrl}
                  alt={branding.tenantNameAr}
                  className="w-24 h-24 mx-auto rounded-3xl object-contain border border-slate-200 p-2 bg-white shadow-sm"
                />
              ) : (
                <div
                  style={{ backgroundColor: branding.primaryColor }}
                  className="w-20 h-20 mx-auto rounded-3xl text-white flex items-center justify-center shadow-lg"
                >
                  <Sparkles className="w-10 h-10" />
                </div>
              )}

              <div className="space-y-2">
                <h2 className={`text-2xl sm:text-3xl font-black ${styles.heading}`}>
                  أهلاً بك في {branding.tenantNameAr}
                </h2>
                <p className={`text-sm font-bold ${styles.muted}`}>
                  {isDirectGoodsRegScreen
                    ? "اختر أصنافك من الكتالوج أو امسح الباركود وأصدر تذكرة دورك خلال ثوانٍ"
                    : "بوابة الخدمة الذاتية للعملاء — سجّل طلبك واحصل على رقم دورك الفوري"}
                </p>
              </div>

              <button
                type="button"
                data-testid="kiosk-atm-start-btn"
                onClick={() => {
                  startNewAtmSession();
                }}
                style={{ backgroundColor: branding.primaryColor }}
                className="w-full py-5 px-6 rounded-3xl text-white font-black text-xl shadow-xl hover:opacity-95 active:scale-[0.99] transition flex items-center justify-center gap-3"
              >
                <ShoppingCart className="w-7 h-7" />
                <span>ابدأ طلب أصناف</span>
              </button>

              <div className="pt-2 flex flex-wrap items-center justify-center gap-3 text-xs font-bold">
                <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full ${styles.toolbarSurface}`}>
                  <ScanBarcode className="w-4 h-4 shrink-0" style={{ color: "var(--kiosk-accent)" }} />
                  <span>
                    {isDirectGoodsRegScreen
                      ? "أو امسح باركود أي صنف مباشرة للبدء الفوري"
                      : "أو امسح بطاقة العميل بالماسح للبدء السريع"}
                  </span>
                </span>
                {isDirectGoodsRegScreen && (
                  <button
                    type="button"
                    onClick={() => {
                      startNewAtmSession();
                      void toggleCameraScanner();
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full ${styles.secondaryBtn}`}
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>فتح كاميرا الباركود</span>
                  </button>
                )}
              </div>

              <div className={`pt-3 border-t flex flex-wrap items-center justify-center gap-2.5 text-xs ${styles.divider}`}>
                <button
                  type="button"
                  data-testid="kiosk-open-after-sale-btn"
                  onClick={() => setAfterSaleOpen(true)}
                  className={`px-3.5 py-2 rounded-xl inline-flex items-center gap-1.5 ${styles.secondaryBtn}`}
                >
                  <FileEdit className="w-3.5 h-3.5" />
                  <span>طلب مرتجع / تعديل فاتورة سابقة</span>
                </button>
                {(!isLockedTabMode || unlockedTab) && (
                  <button
                    type="button"
                    data-testid="kiosk-return-home-btn"
                    onClick={() => {
                      resetCustomerSession();
                      router.push("/");
                    }}
                    className={`px-3.5 py-2 rounded-xl inline-flex items-center gap-1.5 ${styles.secondaryBtn}`}
                  >
                    <Home className="w-3.5 h-3.5" />
                    <span>العودة لصفحة المنشأة</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* STEP 1: Customer Entry Registration (KIOSK_GATE mode only) */}
        {atmPhase === "ACTIVE" && !activeTicket && !isDirectGoodsRegScreen && (
          <div
            key="stage-entry"
            data-testid="kiosk-entry-step"
            className={`kiosk-panoramic-stage max-w-xl mx-auto mt-4 rounded-3xl p-6 space-y-5 ${styles.modalSurface}`}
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
                <label htmlFor={`${uid}-cname`} className={`block text-xs font-extrabold mb-1 ${styles.heading}`}>
                  اسم العميل أو المحل (اختياري)
                </label>
                <input name="fld_customerselfservicekioskapp_12"
                  id={`${uid}-cname`}
                  data-testid="kiosk-customer-name-input"
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="اختياري — اتركه فارغاً للبيع النقدي المباشر"
                  className={`w-full rounded-2xl px-4 py-3 font-bold kiosk-themed-input ${styles.modalInput}`}
                />
              </div>
              <div>
                <label htmlFor={`${uid}-cphone`} className={`block text-xs font-extrabold mb-1 ${styles.heading}`}>
                  رقم الجوال (اختياري — لمطابقة حسابك السابق تلقائياً)
                </label>
                <input name="fld_customerselfservicekioskapp_13"
                  id={`${uid}-cphone`}
                  data-testid="kiosk-customer-phone-input"
                  type="tel"
                  dir="ltr"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="77xxxxxxx (اختياري)"
                  className={`w-full rounded-2xl px-4 py-3 font-mono font-bold text-right kiosk-themed-input ${styles.modalInput}`}
                />
              </div>
              <div>
                <label htmlFor={`${uid}-ccard`} className={`block text-xs font-extrabold mb-1 ${styles.heading}`}>
                  أو رمز بطاقة العميل / QR (اختياري)
                </label>
                <div className="relative">
                  <QrCode className="w-4 h-4 opacity-50 absolute right-3.5 top-1/2 -translate-y-1/2" />
                  <input name="fld_customerselfservicekioskapp_14"
                    id={`${uid}-ccard`}
                    type="text"
                    dir="ltr"
                    value={customerCardCode}
                    onChange={(e) => setCustomerCardCode(e.target.value)}
                    placeholder="CUST-0001"
                    className={`w-full rounded-2xl pr-10 pl-4 py-2.5 font-mono text-xs text-right kiosk-themed-input ${styles.modalInput}`}
                  />
                </div>
              </div>
              <label
                className={`flex items-start gap-2 p-2.5 rounded-2xl text-xs font-bold cursor-pointer ${styles.toolbarSurface}`}
              >
                <input id="fld-customerselfservicekioskapp-15" name="fld_customerselfservicekioskapp_16"
                  type="checkbox"
                  data-testid="kiosk-entry-portal-optin-checkbox"
                  checked={requestPortalAccountOptIn}
                  onChange={(e) => setRequestPortalAccountOptIn(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  طلب تفعيل حساب بوابة العملاء (اختياري — يُرسل لمراجعة الموظف عند إدخال الاسم والجوال)
                </span>
              </label>
              <button
                type="submit"
                disabled={busy}
                data-testid="kiosk-request-entry-btn"
                className={`w-full py-3.5 rounded-2xl font-black text-base shadow-md disabled:opacity-45 ${styles.ctaBtn}`}
              >
                {busy ? "جاري إصدار رقم الدور..." : "طلب الدخول وإصدار رقم الدور"}
              </button>
            </form>
          </div>
        )}

        {/* STEP 1B: Waiting for Staff Entry Approval */}
        {atmPhase === "ACTIVE" &&
          activeTicket &&
          activeTicket.gateState === "PENDING_ENTRY_APPROVAL" && (
            <div
              data-testid="kiosk-waiting-approval-step"
              className={`kiosk-panoramic-stage max-w-lg mx-auto mt-6 rounded-3xl p-8 text-center space-y-4 ${styles.modalSurface}`}
            >
              <div className={`inline-flex items-center justify-center w-16 h-16 rounded-full animate-pulse ${styles.availBadgeLimited}`}>
                <Clock className="w-8 h-8" />
              </div>
              <div className={`text-xs font-bold ${styles.muted}`}>رقم دورك الحالي</div>
              <div className={`text-5xl font-mono font-black tracking-wider ${styles.priceText}`}>
                {activeTicket.queueToken}
              </div>
              <h2 className={`text-lg font-black ${styles.heading}`}>
                بانتظار موافقة الموظف للدخول
              </h2>
              <p className={`text-xs font-bold ${styles.muted}`}>
                مرحباً <strong>{activeTicket.customerName}</strong>
                {activeTicket.isReturningCustomer ? " (تم التعرف على حسابك السابق)" : ""}.
                ستُفتح شاشة تسجيل الأصناف تلقائياً فور موافقة الموظف.
              </p>
              <div className="flex justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void refreshStatus()}
                  className={`px-4 py-2 rounded-xl text-xs inline-flex items-center gap-1.5 ${styles.secondaryBtn}`}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>تحديث الحالة</span>
                </button>
                <button
                  type="button"
                  onClick={() => resetCustomerSession()}
                  className="px-4 py-2 rounded-xl border border-rose-400/60 bg-rose-500/10 text-rose-600 dark:text-rose-300 text-xs font-bold"
                >
                  إلغاء والبدء من جديد
                </button>
              </div>
            </div>
          )}

        {/* STEP 2: Goods Registration (Catalog Search + 7 Templates + Barcode + Multi-Unit + Unlisted Request)
            Shown either after staff approves entry (KIOSK_GATE) OR immediately on GOODS_REGISTRATION_SCREEN */}
        {isCatalogInteractive && (
          <div
            key="stage-catalog"
            className="kiosk-panoramic-stage space-y-3"
            data-testid="kiosk-goods-registration-step"
          >
            {/* 4 Live Summary KPI Chips (100% parity with /client/portal/commercial) */}
            <div
              data-testid="kiosk-commercial-kpi-strip"
              className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs"
            >
              <div className={`rounded-2xl p-3 shadow-xs ${styles.card}`}>
                <div className={`text-[11px] font-bold ${styles.muted}`}>الأصناف المتوفرة اليوم</div>
                <div className={`text-xl font-mono font-black mt-0.5 ${styles.priceText}`}>
                  {fmtNum(catalogMeta.totalCatalogCount)}
                </div>
              </div>
              <div className={`rounded-2xl p-3 shadow-xs ${styles.card}`}>
                <div className={`text-[11px] font-bold ${styles.muted}`}>التصنيفات والدرجات المتوفرة</div>
                <div className={`text-xl font-mono font-black mt-0.5 ${styles.heading}`}>
                  {fmtNum(categoryFacets.length || templateFacets.length)}
                </div>
              </div>
              <div className={`rounded-2xl p-3 shadow-xs ${styles.card}`}>
                <div className={`text-[11px] font-bold ${styles.muted}`}>الأصناف المحددة لطلبك</div>
                <div className={`text-xl font-mono font-black mt-0.5 ${styles.secondaryPriceText}`}>
                  {fmtNum(cart.length)}{" "}
                  <span className="text-[11px] font-sans font-bold opacity-80">
                    ({fmtNum(cartUnitsCount)} وحدة)
                  </span>
                </div>
              </div>
              <div className={`rounded-2xl p-3 shadow-xs ${styles.card}`}>
                <div className={`text-[11px] font-bold ${styles.muted}`}>الإجمالي التقديري</div>
                <div className={`text-xl font-mono font-black mt-0.5 ${styles.priceText}`}>
                  {formatMoney(cartTotal, activeTicket?.currency || "YER")}
                </div>
              </div>
            </div>

            {/* Commercial View Density, 4-Theme Preset, RTL/LTR & High-Contrast Toolbar */}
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

            {(isDirectGoodsRegScreen || isAssistedCounterMode) && !activeTicket && (
              <div
                data-testid="kiosk-direct-goods-customer-bar"
                className={`rounded-3xl p-4 shadow-xs space-y-2.5 transition-colors ${styles.boardShell}`}
              >
                <div className={`font-black text-sm flex flex-wrap items-center justify-between gap-2 ${styles.heading}`}>
                  <span className="flex items-center gap-1.5">
                    <UserCheck className="w-4 h-4 shrink-0" style={{ color: "var(--kiosk-accent)" }} />
                    <span>
                      {isAssistedCounterMode
                        ? "تسجيل طلب بضاعة بمساعدة الموظف — اختر الأصناف (بالكمية أو بالمبلغ)"
                        : "تسجيل طلب بضاعة مباشر — اختر الأصناف وأرسل طلبك فوراً"}
                    </span>
                  </span>
                  <span className={`text-[11px] font-bold ${styles.muted}`}>
                    بيانات العميل اختيارية للبيع النقدي المباشر
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  <input id="fld-customerselfservicekioskapp-17" name="fld_customerselfservicekioskapp_18" aria-label="اسم العميل أو المحل (اختياري)"
                    type="text"
                    data-testid="kiosk-direct-customer-name"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="اسم العميل أو المحل (اختياري)"
                    className={`rounded-xl px-3 py-2 font-bold kiosk-themed-input ${styles.modalInput}`}
                  />
                  <input id="fld-customerselfservicekioskapp-19" name="fld_customerselfservicekioskapp_20" aria-label="رقم الجوال — اختياري (77xxxxxxx)"
                    type="tel"
                    dir="ltr"
                    data-testid="kiosk-direct-customer-phone"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="رقم الجوال — اختياري (77xxxxxxx)"
                    className={`rounded-xl px-3 py-2 font-mono font-bold text-right kiosk-themed-input ${styles.modalInput}`}
                  />
                  <input id="fld-customerselfservicekioskapp-21" name="fld_customerselfservicekioskapp_22" aria-label="أو بطاقة العميل / QR (اختياري)"
                    type="text"
                    dir="ltr"
                    value={customerCardCode}
                    onChange={(e) => setCustomerCardCode(e.target.value)}
                    placeholder="أو بطاقة العميل / QR (اختياري)"
                    className={`rounded-xl px-3 py-2 font-mono text-right kiosk-themed-input ${styles.modalInput}`}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`font-extrabold ${styles.muted}`}>توجيه التجهيز لهذا الطلب:</span>
                    <button
                      type="button"
                      data-testid="kiosk-staging-counter-btn"
                      onClick={() => setStagingHint("COUNTER_PICKUP")}
                      className={`px-2.5 py-1 rounded-xl font-extrabold inline-flex items-center gap-1 transition ${stagingHint === "COUNTER_PICKUP" ? styles.chipActive : styles.chipIdle
                        }`}
                    >
                      <Receipt className="w-3.5 h-3.5" />
                      <span>استلام مباشر من الكاشير</span>
                    </button>
                    <button
                      type="button"
                      data-testid="kiosk-staging-warehouse-btn"
                      onClick={() => setStagingHint("WAREHOUSE_STAGING")}
                      className={`px-2.5 py-1 rounded-xl font-extrabold inline-flex items-center gap-1 transition ${stagingHint === "WAREHOUSE_STAGING" ? styles.chipActive : styles.chipIdle
                        }`}
                    >
                      <Warehouse className="w-3.5 h-3.5" />
                      <span>تجهيز عبر المستودع</span>
                    </button>
                  </div>
                  <label className="inline-flex items-center gap-1.5 font-bold cursor-pointer">
                    <input id="fld-customerselfservicekioskapp-23" name="fld_customerselfservicekioskapp_24"
                      type="checkbox"
                      data-testid="kiosk-direct-portal-optin-checkbox"
                      checked={requestPortalAccountOptIn}
                      onChange={(e) => setRequestPortalAccountOptIn(e.target.checked)}
                    />
                    <span className={styles.heading}>طلب تفعيل حساب بوابة العملاء (بموافقة الموظف)</span>
                  </label>
                  {sessionTickets.length > 0 && (
                    <div className={`font-bold ${styles.priceText}`}>
                      طلباتك السابقة في هذه الجلسة:{" "}
                      <span className="font-mono">
                        {sessionTickets.map((t) => t.queueToken).join(" ، ")}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Catalog Browser (7 cols) styled with Commercial Portal Theme & 5-Mode View Density */}
              <div className={`lg:col-span-7 min-w-0 rounded-3xl p-4 space-y-3 shadow-xs transition-colors ${styles.boardShell}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                  <div className={`font-black text-sm flex flex-wrap items-center gap-1.5 min-w-0 ${styles.heading}`}>
                    <Package className="w-4 h-4 shrink-0" style={{ color: "var(--kiosk-accent)" }} />
                    <span className="truncate">قائمة أسعار اليوم ({fmtNum(catalogMeta.totalCatalogCount)} صنف)</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      data-testid="kiosk-catalog-refresh-btn"
                      onClick={() => setCatalogRefreshTick((n) => n + 1)}
                      className={`px-2.5 py-1.5 rounded-xl text-xs inline-flex items-center gap-1 ${styles.secondaryBtn}`}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${catalogLoading ? "animate-spin" : ""}`} />
                      <span>تحديث</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleCameraScanner()}
                      className={`px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1 ${cameraOpen ? styles.chipActive : styles.secondaryBtn
                        }`}
                    >
                      {cameraOpen ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
                      <span>{cameraOpen ? "إغلاق الكاميرا" : "مسح باركود"}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="kiosk-toggle-custom-item-btn"
                      onClick={() => setShowCustomForm((v) => !v)}
                      className={`px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1 ${showCustomForm ? styles.chipActive : styles.secondaryBtn
                        }`}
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
                    className={`p-3 rounded-2xl space-y-2 text-xs ${styles.toolbarSurface}`}
                  >
                    <div className={`font-black ${styles.heading}`}>إضافة صنف خاص / غير مدرج في القائمة</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input id="fld-customerselfservicekioskapp-25" name="fld_customerselfservicekioskapp_26" aria-label="اسم الصنف المطلوب..."
                        type="text"
                        required
                        value={customItemName}
                        onChange={(e) => setCustomItemName(e.target.value)}
                        placeholder="اسم الصنف المطلوب..."
                        className={`sm:col-span-2 rounded-xl px-3 py-2 font-bold kiosk-themed-input ${styles.modalInput}`}
                      />
                      <input id="fld-customerselfservicekioskapp-27" name="fld_customerselfservicekioskapp_28" aria-label="الكمية"
                        type="number"
                        min="0.01"
                        step="any"
                        value={customItemQty}
                        onChange={(e) => setCustomItemQty(e.target.value)}
                        placeholder="الكمية"
                        className={`rounded-xl px-3 py-2 font-mono font-bold text-center kiosk-themed-input ${styles.modalInput}`}
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <select id="fld-customerselfservicekioskapp-29" name="fld_customerselfservicekioskapp_30"
                        aria-label="وحدة الصنف الخاص"
                        value={customItemUnitCode}
                        onChange={(e) => setCustomItemUnitCode(e.target.value)}
                        className={`rounded-xl px-3 py-2 font-bold kiosk-themed-input ${styles.modalInput}`}
                      >
                        {unitOptions.map((u) => (
                          <option key={u.code} value={u.code}>
                            {u.nameAr}
                          </option>
                        ))}
                      </select>
                      {customItemUnitCode === "OTHER" ? (
                        <input id="fld-customerselfservicekioskapp-31" name="fld_customerselfservicekioskapp_32" aria-label="اكتب اسم الوحدة..."
                          type="text"
                          required
                          value={customItemUnitCustom}
                          onChange={(e) => setCustomItemUnitCustom(e.target.value)}
                          placeholder="اكتب اسم الوحدة..."
                          className={`rounded-xl px-3 py-2 font-bold kiosk-themed-input ${styles.modalInput}`}
                        />
                      ) : (
                        <input id="fld-customerselfservicekioskapp-33" name="fld_customerselfservicekioskapp_34" aria-label="ملاحظة / مواصفات إضافية..."
                          type="text"
                          value={customItemNotes}
                          onChange={(e) => setCustomItemNotes(e.target.value)}
                          placeholder="ملاحظة / مواصفات إضافية..."
                          className={`rounded-xl px-3 py-2 kiosk-themed-input ${styles.modalInput}`}
                        />
                      )}
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowCustomForm(false)}
                        className={`px-3 py-1.5 rounded-xl ${styles.secondaryBtn}`}
                      >
                        إلغاء
                      </button>
                      <button
                        type="submit"
                        className={`px-4 py-1.5 rounded-xl font-black ${styles.ctaBtn}`}
                      >
                        إضافة للطلب
                      </button>
                    </div>
                  </form>
                )}

                {/* 1-Letter Normalized Search Box */}
                <div className="relative">
                  <Search className="w-4 h-4 opacity-50 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input id="fld-customerselfservicekioskapp-35" name="fld_customerselfservicekioskapp_36" aria-label="ابحث بحرف واحد أو أكثر (اسم الصنف، علامة، SKU، أو امسح البار"
                    type="text"
                    data-testid="kiosk-catalog-search-input"
                    value={catalogSearch}
                    onChange={(e) => {
                      setCatalogSearch(e.target.value);
                      setCatalogPage(1);
                    }}
                    placeholder="ابحث بحرف واحد أو أكثر (اسم الصنف، علامة، SKU، أو امسح الباركود)..."
                    className={`w-full rounded-2xl pr-10 pl-9 py-2.5 text-xs font-bold kiosk-themed-input ${styles.modalInput}`}
                  />
                  {catalogLoading ? (
                    <RefreshCw className="w-4 h-4 animate-spin absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--kiosk-accent)" }} />
                  ) : (
                    <ScanBarcode className="w-4 h-4 opacity-50 absolute left-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>

                {/* 7-Template Commercial Category Tabs with Live Counts */}
                <div className="flex flex-wrap gap-1.5 min-w-0" role="tablist" aria-label="تصنيفات الكتالوج">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTemplate("ALL");
                      setSelectedCategory("ALL");
                      setCatalogPage(1);
                    }}
                    className={`px-3 py-1.5 rounded-xl text-[11px] transition inline-flex items-center gap-1 shrink-0 ${selectedTemplate === "ALL" ? styles.chipActive : styles.chipIdle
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
                        className={`px-3 py-1.5 rounded-xl text-[11px] transition inline-flex items-center gap-1 shrink-0 ${selectedTemplate === tpl.templateKey ? styles.chipActive : styles.chipIdle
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

                {/* Sub-Category Chips Row (Isolated full-width scroller with min-w-0 & shrink-0 so chips never clip or collide) */}
                {visibleSubCategories.length > 0 && (
                  <div className="min-w-0 w-full overflow-hidden">
                    <div
                      data-testid="kiosk-subcategory-chips"
                      className="flex items-center gap-1.5 overflow-x-auto pb-1.5 min-w-0"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCategory("ALL");
                          setCatalogPage(1);
                        }}
                        className={`shrink-0 whitespace-nowrap px-2.5 py-1 rounded-full text-[10px] transition ${selectedCategory === "ALL" ? styles.chipActive : styles.chipIdle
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
                          className={`shrink-0 whitespace-nowrap px-2.5 py-1 rounded-full text-[10px] inline-flex items-center gap-1 transition ${selectedCategory === cat.category ? styles.chipActive : styles.chipIdle
                            }`}
                        >
                          <span>{cat.category}</span>
                          <span className="font-mono opacity-80">({fmtNum(cat.count)})</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Dedicated Filters & Match Counter Row (prevents overlap between sub-category chips & match counter) */}
                <div className={`pt-2 border-t flex flex-col gap-2 text-[11px] min-w-0 ${styles.divider}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <select id="fld-customerselfservicekioskapp-37" name="fld_customerselfservicekioskapp_38"
                        aria-label="تصفية التوفر"
                        data-testid="kiosk-availability-filter"
                        value={availabilityFilter}
                        onChange={(e) => {
                          setAvailabilityFilter(e.target.value);
                          setCatalogPage(1);
                        }}
                        className={`rounded-xl px-2.5 py-1.5 font-bold kiosk-themed-input ${styles.modalInput}`}
                      >
                        <option value="ALL">كل حالات التوفر</option>
                        <option value="AVAILABLE">متوفر الآن</option>
                        <option value="LIMITED">كمية محدودة</option>
                      </select>
                      {availableUnits.length > 0 && (
                        <select id="fld-customerselfservicekioskapp-39" name="fld_customerselfservicekioskapp_40"
                          aria-label="تصفية الوحدة"
                          data-testid="kiosk-unit-filter"
                          value={unitFilter}
                          onChange={(e) => {
                            setUnitFilter(e.target.value);
                            setCatalogPage(1);
                          }}
                          className={`rounded-xl px-2.5 py-1.5 font-bold kiosk-themed-input ${styles.modalInput}`}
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
                          className="px-2.5 py-1.5 rounded-xl border border-rose-400/60 bg-rose-500/10 text-rose-600 dark:text-rose-300 font-bold shrink-0"
                        >
                          مسح الفلاتر
                        </button>
                      )}
                    </div>
                    <div
                      data-testid="kiosk-match-counter"
                      className={`shrink-0 whitespace-nowrap px-2.5 py-1 rounded-xl font-bold ${styles.toolbarSurface}`}
                    >
                      المطابق:{" "}
                      <span className={`font-mono font-black ${styles.priceText}`}>
                        {fmtNum(catalogMeta.totalMatches)}
                      </span>{" "}
                      صنف
                    </div>
                  </div>
                </div>

                {/* Touch-Friendly Catalog Grid (5-Mode View Density + Harmonized Price/Unit Badges) */}
                <div className={`${catalogGridClass} max-h-[480px] overflow-y-auto pr-0.5`}>
                  {catalogItems.length === 0 && !catalogLoading ? (
                    <div className={`col-span-full p-8 text-center text-xs border border-dashed rounded-2xl ${styles.divider} ${styles.muted}`}>
                      لا توجد أصناف مطابقة — جرّب كلمة أخرى أو اضغط &quot;صنف غير مدرج&quot;.
                    </div>
                  ) : (
                    catalogItems.map((it, idx) => (
                      <div
                        key={it.id}
                        style={{ "--stagger-index": Math.min(idx, 12) } as React.CSSProperties}
                        className={`kiosk-card-stagger rounded-2xl transition ${viewMode === "list"
                          ? "p-2.5 flex flex-wrap items-center justify-between gap-2"
                          : viewMode === "small_icons"
                            ? "p-2 space-y-1.5"
                            : viewMode === "large_icons"
                              ? "p-4 space-y-2.5"
                              : "p-3 space-y-2"
                          } ${it.inStock ? styles.card : styles.cardOut}`}
                      >
                        <div className="flex items-start justify-between gap-2 min-w-0 flex-1">
                          <div className="min-w-0">
                            <div className={`font-black leading-snug ${viewMode === "large_icons" ? "text-sm" : "text-xs"} ${styles.heading}`}>
                              {it.nameAr}
                            </div>
                            <div className={`text-[10px] font-mono truncate ${styles.muted}`}>
                              {it.sku} {it.brand ? `· ${it.brand}` : ""} {it.categoryLabel ? `· ${it.categoryLabel}` : ""}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-extrabold ${it.availabilityStatus === "LIMITED"
                              ? styles.availBadgeLimited
                              : it.inStock
                                ? styles.availBadgeOk
                                : styles.availBadgeOut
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
                              className={`px-2.5 py-1.5 rounded-xl text-[11px] inline-flex items-center gap-1 transition ${styles.unitTierBtn}`}
                            >
                              <Plus className="w-3 h-3 shrink-0" />
                              <span>{tier.unitLabel}</span>
                              {tier.multiplierToBase > 1 && (
                                <span className="font-mono opacity-80">×{tier.multiplierToBase}</span>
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
                    className={`flex items-center justify-between gap-2 pt-2 border-t text-[11px] ${styles.divider}`}
                  >
                    <button
                      type="button"
                      disabled={catalogPage <= 1 || catalogLoading}
                      onClick={() => setCatalogPage((p) => Math.max(1, p - 1))}
                      className={`px-3 py-1.5 rounded-xl disabled:opacity-40 ${styles.secondaryBtn}`}
                    >
                      السابق
                    </button>
                    <span className={`font-bold ${styles.muted}`}>
                      صفحة <span className={`font-mono ${styles.heading}`}>{catalogPagination.page}</span> من{" "}
                      <span className={`font-mono ${styles.heading}`}>{catalogPagination.totalPages}</span>{" "}
                      ({fmtNum(catalogItems.length)} / {fmtNum(catalogPagination.filteredTotalCount)})
                    </span>
                    <button
                      type="button"
                      disabled={!catalogPagination.hasMore || catalogLoading}
                      onClick={() => setCatalogPage((p) => p + 1)}
                      className={`px-3 py-1.5 rounded-xl disabled:opacity-40 ${styles.secondaryBtn}`}
                    >
                      التالي
                    </button>
                  </div>
                )}
              </div>

              {/* Cart & Submit Panel (5 cols — 100% Theme-Aware Inputs & Surfaces) */}
              <div
                ref={cartSectionRef}
                className={`lg:col-span-5 min-w-0 rounded-3xl p-4 flex flex-col justify-between space-y-3 shadow-xs ${styles.boardShell}`}
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className={`font-black text-sm flex items-center gap-1.5 ${styles.heading}`}>
                      <ShoppingCart className="w-4 h-4 shrink-0" style={{ color: "var(--kiosk-accent)" }} />
                      <span>سلة طلبك ({cart.length})</span>
                    </div>
                    {cart.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setCart([])}
                        className="text-[11px] text-rose-500 hover:text-rose-600 font-extrabold"
                      >
                        تفريغ السلة
                      </button>
                    )}
                  </div>

                  {cart.length === 0 ? (
                    <div className={`p-8 rounded-2xl border border-dashed text-center text-xs ${styles.divider} ${styles.muted}`}>
                      اختر الأصناف من القائمة أو امسح الباركود لإضافتها إلى طلبك.
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[380px] overflow-y-auto">
                      {cart.map((line) => (
                        <div
                          key={line.key}
                          className={`p-2.5 rounded-2xl space-y-2 text-xs kiosk-themed-surface ${styles.cartRow}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className={`font-black leading-snug ${styles.heading}`}>
                              {line.description}
                              {line.isUnlistedCustom && (
                                <span className={`mr-1.5 px-1.5 py-0.5 rounded text-[10px] ${styles.availBadgeLimited}`}>
                                  طلب خاص
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => setCart((prev) => prev.filter((l) => l.key !== line.key))}
                              className="text-rose-500 hover:text-rose-600 p-1 shrink-0"
                              aria-label="حذف الصنف"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="grid grid-cols-3 gap-1.5 items-center">
                            <select id={String("fld-customerselfservicekioskapp-41")} name="fld_customerselfservicekioskapp_42"
                              aria-label="الوحدة"
                              value={line.unitCode}
                              onChange={(e) => {
                                const nextCode = e.target.value;
                                const tier = line.unitTiers.find(
                                  (t) => t.unitCode.toUpperCase() === nextCode.toUpperCase()
                                );
                                const uom = unitOptions.find((u) => u.code === nextCode);
                                setCart((prev) =>
                                  prev.map((l) => {
                                    if (l.key !== line.key) return l;
                                    const nextPrice = tier ? tier.unitPrice : l.unitPrice;
                                    const nextAllowPartial = tier ? tier.allowPartial !== false : true;
                                    const nextStep = tier?.stepQty ?? 1;
                                    const nextMin = tier?.minOrderQty ?? 1;
                                    let nextQty = l.quantity;
                                    let nextMode = l.pricingMode;
                                    let nextAmt = l.requestedAmount;
                                    if (nextMode === "AMOUNT" && !nextAllowPartial) {
                                      nextMode = "QTY";
                                      nextAmt = null;
                                    } else if (nextMode === "AMOUNT" && nextAmt && nextAmt > 0 && nextPrice > 0) {
                                      const calc = resolveLineAmountPricing({
                                        pricingMode: "AMOUNT",
                                        unitPrice: nextPrice,
                                        requestedAmount: nextAmt,
                                        factorToBase: tier?.multiplierToBase || 1,
                                        allowPartial: nextAllowPartial,
                                        stepQty: nextStep,
                                        minOrderQty: nextMin,
                                      });
                                      if (calc.ok) nextQty = calc.derivedQty;
                                    }
                                    return {
                                      ...l,
                                      unitCode: nextCode,
                                      unitLabel:
                                        tier?.unitLabel ||
                                        (nextCode === "OTHER"
                                          ? l.customUnitLabel || "وحدة مخصصة"
                                          : uom?.nameAr || nextCode),
                                      factorToBase: tier?.multiplierToBase || 1,
                                      unitPrice: nextPrice,
                                      allowPartial: nextAllowPartial,
                                      stepQty: nextStep,
                                      minOrderQty: nextMin,
                                      pricingMode: nextMode,
                                      requestedAmount: nextAmt,
                                      quantity: nextQty,
                                    };
                                  })
                                );
                              }}
                              className={`rounded-xl px-2 py-1.5 font-bold text-[11px] kiosk-themed-input ${styles.modalInput}`}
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

                            <div className="flex flex-col items-center gap-1">
                              {line.unitPrice > 0 && line.allowPartial !== false && (
                                <div className="inline-flex rounded-md border overflow-hidden text-[9px] font-extrabold" style={{ borderColor: "var(--kiosk-border)" }}>
                                  <button
                                    type="button"
                                    data-testid={`kiosk-line-mode-qty-${line.key}`}
                                    onClick={() =>
                                      setCart((prev) =>
                                        prev.map((l) =>
                                          l.key === line.key
                                            ? { ...l, pricingMode: "QTY", requestedAmount: null }
                                            : l
                                        )
                                      )
                                    }
                                    className={`px-1.5 py-0.5 ${line.pricingMode !== "AMOUNT" ? styles.chipActive : styles.chipIdle}`}
                                  >
                                    كمية
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`kiosk-line-mode-amount-${line.key}`}
                                    onClick={() => {
                                      const initAmt =
                                        line.requestedAmount && line.requestedAmount > 0
                                          ? line.requestedAmount
                                          : Math.round(line.quantity * line.unitPrice * 100) / 100;
                                      const calc = resolveLineAmountPricing({
                                        pricingMode: "AMOUNT",
                                        unitPrice: line.unitPrice,
                                        requestedAmount: initAmt,
                                        factorToBase: line.factorToBase,
                                        allowPartial: line.allowPartial,
                                        stepQty: line.stepQty,
                                        minOrderQty: line.minOrderQty,
                                      });
                                      setCart((prev) =>
                                        prev.map((l) =>
                                          l.key === line.key
                                            ? {
                                                ...l,
                                                pricingMode: "AMOUNT",
                                                requestedAmount: initAmt,
                                                quantity: calc.ok ? calc.derivedQty : l.quantity,
                                              }
                                            : l
                                        )
                                      );
                                    }}
                                    className={`px-1.5 py-0.5 ${line.pricingMode === "AMOUNT" ? styles.chipActive : styles.chipIdle}`}
                                  >
                                    بالمبلغ
                                  </button>
                                </div>
                              )}
                              {line.pricingMode === "AMOUNT" ? (
                                <div className="flex flex-col items-center gap-0.5 w-full">
                                  <input id={String("fld-customerselfservicekioskapp-43")} name="fld_customerselfservicekioskapp_44" aria-label="المبلغ"
                                    type="number"
                                    min="0.01"
                                    step="any"
                                    data-testid={`kiosk-line-amount-input-${line.key}`}
                                    value={line.requestedAmount ?? ""}
                                    onChange={(e) => {
                                      const rawAmt = e.target.value === "" ? null : Math.max(0, Number(e.target.value) || 0);
                                      const calc = resolveLineAmountPricing({
                                        pricingMode: "AMOUNT",
                                        unitPrice: line.unitPrice,
                                        requestedAmount: rawAmt,
                                        factorToBase: line.factorToBase,
                                        allowPartial: line.allowPartial,
                                        stepQty: line.stepQty,
                                        minOrderQty: line.minOrderQty,
                                      });
                                      setCart((prev) =>
                                        prev.map((l) =>
                                          l.key === line.key
                                            ? {
                                                ...l,
                                                pricingMode: "AMOUNT",
                                                requestedAmount: rawAmt,
                                                quantity: calc.ok ? calc.derivedQty : l.quantity,
                                              }
                                            : l
                                        )
                                      );
                                    }}
                                    placeholder="المبلغ"
                                    className={`w-20 rounded-lg py-1 text-center font-mono font-black kiosk-themed-input ${styles.modalInput}`}
                                  />
                                  <span className={`text-[9px] font-mono font-bold ${styles.muted}`}>
                                    ≈ {fmtNum(line.quantity)} {line.unitLabel}
                                  </span>
                                </div>
                              ) : (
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
                                    className={`w-7 h-7 rounded-lg font-black ${styles.secondaryBtn}`}
                                  >
                                    -
                                  </button>
                                  <input id={String("fld-customerselfservicekioskapp-45")} name="fld_customerselfservicekioskapp_46" aria-label="قيمة رقمية / Number"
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
                                    className={`w-12 rounded-lg py-1 text-center font-mono font-black kiosk-themed-input ${styles.modalInput}`}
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
                                    className={`w-7 h-7 rounded-lg font-black ${styles.secondaryBtn}`}
                                  >
                                    +
                                  </button>
                                </div>
                              )}
                            </div>

                            <div className={`text-left font-mono font-black ${styles.priceText}`}>
                              {line.unitPrice > 0
                                ? fmtNum(line.quantity * line.unitPrice)
                                : "عند الكاشير"}
                            </div>
                          </div>

                          {line.unitCode === "OTHER" && (
                            <input id={String("fld-customerselfservicekioskapp-47")} name="fld_customerselfservicekioskapp_48" aria-label="اكتب اسم الوحدة المخصصة..."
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
                              className={`w-full rounded-xl px-2.5 py-1.5 text-[11px] font-bold kiosk-themed-input ${styles.modalInput}`}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className={`space-y-2.5 pt-2.5 border-t ${styles.divider}`}>
                  {/* Preferred Settlement Method Selector (Preference-Only — Cashier posts canonical ReceiptVoucher) */}
                  {paymentMethods.length > 0 && (() => {
                    const isAnonymousWalkInSession =
                      !customerPhone.trim() &&
                      !customerCardCode.trim() &&
                      !activeTicket?.isReturningCustomer;
                    const selectedMethod =
                      paymentMethods.find((m) => m.id === preferredPaymentMethodId) || null;
                    return (
                      <div
                        data-testid="kiosk-payment-methods-box"
                        className={`rounded-2xl p-2.5 space-y-2 ${styles.toolbarSurface}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-[11px] font-black ${styles.heading}`}>
                            وسيلة الدفع المفضلة عند الكاشير
                          </span>
                          <span className={`text-[10px] font-bold ${styles.muted}`}>
                            للتفضيل فقط — الاعتماد لدى الكاشير
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {paymentMethods.map((m) => {
                            const creditBlocked =
                              m.channelType === "CREDIT_ELIGIBLE" && isAnonymousWalkInSession;
                            const isSelected = preferredPaymentMethodId === m.id && !creditBlocked;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                disabled={creditBlocked}
                                data-testid={`kiosk-pm-${m.id}`}
                                title={
                                  creditBlocked
                                    ? "خيار الآجل غير متاح للعميل النقدي السريع — يتطلب عميلاً مسجلاً بحد ائتماني نشط"
                                    : m.instructions || m.labelAr
                                }
                                onClick={() => {
                                  if (creditBlocked) {
                                    showToast(
                                      "الآجل غير متاح للعميل النقدي السريع (WALKIN-CASH-GUEST) — يتطلب عميلاً دائماً بحد ائتماني نشط"
                                    );
                                    return;
                                  }
                                  setPreferredPaymentMethodId(m.id);
                                }}
                                className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-extrabold transition ${
                                  creditBlocked
                                    ? "opacity-45 cursor-not-allowed border-dashed border-rose-300 text-rose-500"
                                    : isSelected
                                      ? styles.chipActive
                                      : styles.chipIdle
                                }`}
                              >
                                <span>{m.labelAr}</span>
                                {m.currencies.length > 0 && (
                                  <span className="mr-1 opacity-75 font-mono text-[9px]">
                                    ({m.currencies.join("/")})
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                        {selectedMethod?.instructions && (
                          <div className={`text-[10px] leading-relaxed ${styles.muted}`}>
                            {selectedMethod.instructions}
                          </div>
                        )}
                        {selectedMethod &&
                          (selectedMethod.requiresReference ||
                            selectedMethod.channelType === "BANK_TRANSFER" ||
                            selectedMethod.channelType === "WALLET" ||
                            selectedMethod.channelType === "QR") && (
                            <input id="fld-customerselfservicekioskapp-49" name="fld_customerselfservicekioskapp_50" aria-label="رقم الحوالة / المرجع (اختياري إن تم التحويل مسبقاً)..."
                              type="text"
                              dir="ltr"
                              data-testid="kiosk-payment-reference-input"
                              value={paymentReference}
                              onChange={(e) => setPaymentReference(e.target.value)}
                              placeholder="رقم الحوالة / المرجع (اختياري إن تم التحويل مسبقاً)..."
                              className={`w-full rounded-xl px-3 py-1.5 text-xs text-right font-mono font-bold kiosk-themed-input ${styles.modalInput}`}
                            />
                          )}
                      </div>
                    );
                  })()}

                  <input id="fld-customerselfservicekioskapp-51" name="fld_customerselfservicekioskapp_52" aria-label="ملاحظات إضافية للبائع (اختياري)..."
                    type="text"
                    data-testid="kiosk-cart-notes-input"
                    value={cartNotes}
                    onChange={(e) => setCartNotes(e.target.value)}
                    placeholder="ملاحظات إضافية للبائع (اختياري)..."
                    className={`w-full rounded-xl px-3 py-2 text-xs font-bold kiosk-themed-input ${styles.modalInput}`}
                  />
                  <div className={`flex justify-between items-center text-sm font-black px-1 ${styles.heading}`}>
                    <span>الإجمالي التقديري:</span>
                    <span className={`font-mono text-lg ${styles.priceText}`}>
                      {formatMoney(cartTotal, activeTicket?.currency || "YER")}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={busy || cart.length === 0}
                    data-testid="kiosk-submit-goods-btn"
                    onClick={() => void handleSubmitGoods()}
                    className={`w-full py-3.5 rounded-2xl font-black text-sm shadow-md disabled:opacity-45 ${styles.ctaBtn}`}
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

            {/* Sticky Theme-Aware Continue Order Dock (eliminates hardcoded dark slate-900 dock) */}
            {cart.length > 0 && (
              <div
                data-testid="kiosk-sticky-continue-bar"
                className={`sticky bottom-3 z-20 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 kiosk-themed-dock ${styles.dockSurface}`}
              >
                <div className="text-xs font-bold flex flex-wrap items-center gap-3 min-w-0">
                  <span className={`inline-flex items-center gap-1.5 font-black ${styles.heading}`}>
                    <ShoppingCart className="w-4 h-4 shrink-0" style={{ color: "var(--kiosk-accent)" }} />
                    <span>{fmtNum(cart.length)} أصناف محددة</span>
                  </span>
                  <span className={`font-mono font-black ${styles.priceText}`}>
                    {formatMoney(cartTotal, activeTicket?.currency || "YER")}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      cartSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
                    }
                    className={`px-3 py-1.5 rounded-xl text-xs ${styles.secondaryBtn}`}
                  >
                    مراجعة السلة
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSubmitGoods()}
                    className={`px-4 py-1.5 rounded-xl font-black text-xs shadow-sm ${styles.ctaBtn}`}
                  >
                    استكمال تسجيل طلب ({cart.length})
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 3: ATM Receipt & Loop Screen */}
        {isReceiptLoopView && activeTicket && (
          <div
            key={`stage-receipt-${activeTicket.id}`}
            data-testid="kiosk-waiting-payment-step"
            className={`kiosk-panoramic-stage max-w-xl mx-auto mt-4 rounded-3xl p-6 space-y-5 text-center ${styles.modalSurface}`}
          >
            <div className={`inline-flex items-center justify-center w-16 h-16 rounded-full ${styles.availBadgeOk}`}>
              <CheckCircle2 className="w-9 h-9" />
            </div>
            <div>
              <div className={`flex flex-wrap items-center justify-center gap-2 text-xs font-bold ${styles.muted}`}>
                <span>رقم الدور</span>
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${styles.categoryBadge}`}>
                  طلب #{activeTicket.sessionSequence || sessionTickets.length + 1} في هذه الجلسة
                </span>
                {activeTicket.stagingHint === "WAREHOUSE_STAGING" && (
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${styles.packagingBadge}`}>
                    تجهيز مستودع
                  </span>
                )}
                {activeTicket.assistedMode && (
                  <span
                    data-testid="kiosk-receipt-assisted-badge"
                    className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${styles.categoryBadge}`}
                  >
                    بمساعدة الموظف{activeTicket.assistedByName ? `: ${activeTicket.assistedByName}` : ""}
                  </span>
                )}
              </div>
              <div className={`text-5xl font-mono font-black tracking-wider mt-1 ${styles.priceText}`}>
                {activeTicket.queueToken}
              </div>
            </div>

            <div className={`p-3 rounded-2xl font-black text-sm ${styles.toolbarSurface}`}>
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
                    className={`py-2 px-1 rounded-xl border ${reached ? styles.chipActive : styles.chipIdle
                      }`}
                  >
                    {st.label}
                  </div>
                );
              })}
            </div>

            <div className={`text-right rounded-2xl p-3 space-y-1.5 text-xs ${styles.cartRow}`}>
              <div className={`flex justify-between font-bold ${styles.heading}`}>
                <span>العميل: {activeTicket.customerName}</span>
                <span>الأصناف: {activeTicket.lines.length}</span>
              </div>
              <div className={`flex justify-between font-black ${styles.priceText}`}>
                <span>الإجمالي:</span>
                <span className="font-mono">
                  {formatMoney(
                    activeTicket.totalConfirmed || activeTicket.totalEstimated,
                    activeTicket.currency
                  )}
                </span>
              </div>
              {activeTicket.preferredPaymentMethodLabelAr && (
                <div
                  data-testid="kiosk-receipt-preferred-payment"
                  className={`flex flex-wrap items-center justify-between gap-2 pt-1 border-t ${styles.divider} text-[11px] font-bold ${styles.heading}`}
                >
                  <span>وسيلة الدفع المفضلة: {activeTicket.preferredPaymentMethodLabelAr}</span>
                  {activeTicket.paymentReference && (
                    <span className="font-mono">
                      المرجع: <bdi dir="ltr">{activeTicket.paymentReference}</bdi>
                    </span>
                  )}
                </div>
              )}
              {sessionTickets.length > 0 && (
                <div className={`text-[11px] font-bold pt-1 border-t ${styles.divider} ${styles.priceText}`}>
                  كل تذاكر هذه الجلسة:{" "}
                  <span className="font-mono">
                    {[...sessionTickets.map((t) => t.queueToken), activeTicket.queueToken].join(" ، ")}
                  </span>
                </div>
              )}
              {activeTicket.invoiceNumber && (
                <div className={`font-mono text-[11px] ${styles.muted}`}>
                  فاتورة: {activeTicket.invoiceNumber}
                  {activeTicket.receiptVoucherNumber
                    ? ` • سند قبض: ${activeTicket.receiptVoucherNumber}`
                    : ""}
                </div>
              )}
            </div>

            {/* Primary ATM Loop Action: Chain Request #2, #3... under same visitSessionId */}
            <div className="space-y-2.5">
              <button
                type="button"
                data-testid="kiosk-atm-chain-another-btn"
                onClick={chainAnotherRequestInSession}
                className={`w-full py-3.5 px-4 rounded-2xl font-black text-sm shadow-md inline-flex items-center justify-center gap-2 ${styles.ctaBtn}`}
              >
                <Plus className="w-5 h-5" />
                <span>إضافة طلب أصناف آخر (ضمن نفس الجلسة)</span>
              </button>

              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => printProformaSlip(activeTicket, "THERMAL_80MM")}
                  className={`px-3.5 py-2.5 rounded-2xl text-xs inline-flex items-center gap-1.5 ${styles.secondaryBtn}`}
                >
                  <Receipt className="w-4 h-4" />
                  <span>طباعة 80mm</span>
                </button>
                <button
                  type="button"
                  onClick={() => printProformaSlip(activeTicket, "A4_PORTRAIT")}
                  className={`px-3.5 py-2.5 rounded-2xl text-xs inline-flex items-center gap-1.5 ${styles.secondaryBtn}`}
                >
                  <Printer className="w-4 h-4" />
                  <span>طباعة A4 PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => shareProformaWhatsApp(activeTicket)}
                  className={`px-3.5 py-2.5 rounded-2xl text-xs inline-flex items-center gap-1.5 ${styles.ctaBtn}`}
                >
                  <Send className="w-4 h-4" />
                  <span>مشاركة الإيصال</span>
                </button>
              </div>

              {/* Post-Receipt Opt-In Portal Account Request (Request-Only — PENDING_STAFF_APPROVAL) */}
              {portalReqStatus ? (
                <div
                  data-testid="kiosk-portal-req-confirmed"
                  className={`p-3 rounded-2xl text-xs font-bold ${styles.availBadgeOk}`}
                >
                  {portalReqStatus.message}
                </div>
              ) : portalReqOpen ? (
                <form
                  onSubmit={handleSubmitKioskPortalRequest}
                  data-testid="kiosk-portal-req-form"
                  className={`p-3.5 rounded-2xl text-right space-y-2.5 text-xs ${styles.toolbarSurface}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`font-black ${styles.heading}`}>
                      طلب تفعيل حساب بوابة العملاء (يخضع لمراجعة الموظف)
                    </span>
                    <button
                      type="button"
                      onClick={() => setPortalReqOpen(false)}
                      className={`p-1 rounded-lg ${styles.secondaryBtn}`}
                      aria-label="إغلاق"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input id="fld-customerselfservicekioskapp-53" name="fld_customerselfservicekioskapp_54" aria-label="الاسم الكامل / اسم المحل"
                      type="text"
                      required
                      data-testid="kiosk-portal-req-name"
                      value={portalReqName}
                      onChange={(e) => setPortalReqName(e.target.value)}
                      placeholder="الاسم الكامل / اسم المحل"
                      className={`rounded-xl px-3 py-2 font-bold kiosk-themed-input ${styles.modalInput}`}
                    />
                    <input id="fld-customerselfservicekioskapp-55" name="fld_customerselfservicekioskapp_56" aria-label="رقم الجوال (77xxxxxxx)"
                      type="tel"
                      dir="ltr"
                      required
                      data-testid="kiosk-portal-req-phone"
                      value={portalReqPhone}
                      onChange={(e) => setPortalReqPhone(e.target.value)}
                      placeholder="رقم الجوال (77xxxxxxx)"
                      className={`rounded-xl px-3 py-2 font-mono font-bold text-right kiosk-themed-input ${styles.modalInput}`}
                    />
                  </div>
                  <input id="fld-customerselfservicekioskapp-57" name="fld_customerselfservicekioskapp_58" aria-label="البريد الإلكتروني (اختياري)"
                    type="email"
                    dir="ltr"
                    value={portalReqEmail}
                    onChange={(e) => setPortalReqEmail(e.target.value)}
                    placeholder="البريد الإلكتروني (اختياري)"
                    className={`w-full rounded-xl px-3 py-2 font-mono text-right kiosk-themed-input ${styles.modalInput}`}
                  />
                  <button
                    type="submit"
                    disabled={portalReqBusy}
                    data-testid="kiosk-portal-req-submit-btn"
                    className={`w-full py-2.5 rounded-xl font-black disabled:opacity-45 ${styles.ctaBtn}`}
                  >
                    {portalReqBusy ? "جاري الإرسال..." : "إرسال طلب التفعيل للموظف"}
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  data-testid="kiosk-receipt-portal-req-cta"
                  onClick={() => {
                    setPortalReqName(
                      customerName.trim() ||
                      (activeTicket.isWalkInGuest ? "" : activeTicket.customerName)
                    );
                    setPortalReqPhone(customerPhone.trim() || activeTicket.customerPhone || "");
                    setPortalReqOpen(true);
                  }}
                  className={`w-full py-2.5 px-4 rounded-2xl font-extrabold text-xs inline-flex items-center justify-center gap-2 ${styles.secondaryBtn}`}
                >
                  <QrCode className="w-4 h-4" />
                  <span>طلب تفعيل حساب بوابة العملاء (لمتابعة فواتيرك وطلباتك)</span>
                </button>
              )}

              <button
                type="button"
                data-testid="kiosk-atm-finish-btn"
                onClick={() =>
                  resetCustomerSession("تم إنهاء الجلسة والعودة للشاشة الرئيسية للعميل التالي")
                }
                className={`w-full py-3 px-4 rounded-2xl font-black text-sm inline-flex items-center justify-center gap-2 ${styles.secondaryBtn}`}
              >
                <RotateCcw className="w-4 h-4" />
                <span>إنهاء والعودة للرئيسية</span>
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Customer-Facing Kiosk AI Helper Drawer (4-Theme Harmonized, credentials: "omit", zero cost leakage) */}
      {aiHelperOpen && shadowMirror.allowKioskAi && !shadowMirror.maintenanceMode && (
        <div
          data-testid="kiosk-ai-helper-drawer"
          dir={dir}
          className="fixed bottom-4 left-4 right-4 sm:right-auto sm:w-[400px] z-[60]"
        >
          <div
            className={`rounded-3xl p-4 shadow-2xl space-y-3 border ${styles.modalSurface}`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className={`font-black text-xs flex items-center gap-1.5 ${styles.heading}`}>
                <Sparkles className="w-4 h-4 text-emerald-500" />
                <span>مساعد الكشك الذكي — بحث الأصناف وحساب المبلغ</span>
              </div>
              <button
                type="button"
                aria-label="إغلاق المساعد الذكي"
                onClick={() => setAiHelperOpen(false)}
                className={`p-1 rounded-lg ${styles.secondaryBtn}`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { label: "شراء بمبلغ 1500", prompt: "أريد شراء بمبلغ 1500 ريال" },
                { label: "ابحث عن أرز", prompt: "ابحث عن أرز" },
                { label: "ابحث عن سكر", prompt: "بكم سكر بمبلغ 1000 ريال" },
              ].map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    setAiQuery(chip.prompt);
                    void handleAskKioskAi(undefined, chip.prompt);
                  }}
                  className={`px-2 py-1 rounded-xl text-[10px] font-bold ${styles.secondaryBtn}`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <form onSubmit={(e) => void handleAskKioskAi(e)} className="flex items-center gap-1.5">
              <input id="fld-customerselfservicekioskapp-59" name="fld_customerselfservicekioskapp_60" aria-label="مثال: أريد سكر بمبلغ 1500 ريال..."
                type="text"
                data-testid="kiosk-ai-helper-input"
                value={aiQuery}
                onChange={(e) => setAiQuery(e.target.value)}
                placeholder="مثال: أريد سكر بمبلغ 1500 ريال..."
                className={`flex-1 rounded-xl px-3 py-2 text-xs font-bold kiosk-themed-input ${styles.modalInput}`}
              />
              <button
                type="submit"
                data-testid="kiosk-ai-helper-submit"
                disabled={aiBusy || !aiQuery.trim()}
                className={`px-3 py-2 rounded-xl text-xs font-black disabled:opacity-45 ${styles.ctaBtn}`}
              >
                {aiBusy ? "..." : "اسأل"}
              </button>
            </form>

            {aiReply && (
              <div
                data-testid="kiosk-ai-helper-reply"
                className={`p-2.5 rounded-2xl text-xs whitespace-pre-line leading-relaxed border ${styles.toolbarSurface} ${styles.heading}`}
              >
                {aiReply}
                {aiSource === "LOCAL_DETERMINISTIC" && (
                  <div className={`mt-1 text-[9px] font-bold ${styles.muted}`}>
                    حساب مباشر من كتالوج المنشأة
                  </div>
                )}
              </div>
            )}

            {aiSuggestions.length > 0 && (
              <div className="max-h-40 overflow-y-auto space-y-1.5">
                {aiSuggestions.map((sug) => (
                  <div
                    key={`${sug.itemId}-${sug.unitCode}`}
                    className={`p-2 rounded-xl border flex items-center justify-between gap-2 text-[11px] ${styles.toolbarSurface}`}
                  >
                    <div className="min-w-0">
                      <div className={`font-black truncate ${styles.heading}`}>{sug.nameAr}</div>
                      <div className={`text-[10px] font-mono ${styles.muted}`}>
                        {fmtNum(sug.unitPrice)} {sug.currency} / {sug.unitLabel}
                        {sug.pricingMode === "AMOUNT" && sug.derivedQty !== null && sug.requestedAmount
                          ? ` • ${fmtNum(sug.requestedAmount)} ≈ ${fmtNum(sug.derivedQty)}`
                          : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => addAiSuggestionToKioskCart(sug)}
                      className={`shrink-0 px-2.5 py-1 rounded-xl text-[10px] font-black ${styles.ctaBtn}`}
                    >
                      + أضف للسلة
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-1 border-t flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="kiosk-ai-escalate-btn"
                disabled={aiEscalateBusy || aiEscalated}
                onClick={() => void handleEscalateKioskAiToStaff()}
                className="w-full py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>
                  {aiEscalated
                    ? "✅ تم إشعار الموظف بملخص طلبك"
                    : aiEscalateBusy
                      ? "جاري إرسال طلب المساعدة..."
                      : "طلب مساعدة موظف"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Remote Maintenance Mode Overlay (4-Theme Harmonized; pauses customer input while keeping staff telemetry live) */}
      {shadowMirror.maintenanceMode && (
        <div
          data-testid="kiosk-maintenance-overlay"
          dir={dir}
          className="fixed inset-0 z-[65] bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-6"
        >
          <div
            className={`max-w-md w-full rounded-3xl p-6 sm:p-8 text-center space-y-4 shadow-2xl ${styles.modalSurface}`}
          >
            <div className="w-16 h-16 rounded-2xl mx-auto flex items-center justify-center bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-400/40">
              <Lock className="w-8 h-8" />
            </div>
            <h2 className={`text-xl font-black leading-snug ${styles.heading}`}>
              الشاشة قيد الصيانة مؤقتاً — نرجو مراجعة الكاشير
            </h2>
            {shadowMirror.maintenanceReason && (
              <p className={`text-xs font-bold leading-relaxed ${styles.muted}`}>
                {shadowMirror.maintenanceReason}
              </p>
            )}
            <div className={`text-[11px] font-bold pt-2 border-t ${styles.muted}`}>
              {device?.label || creds.deviceId} • {warehouseName}
            </div>
          </div>
        </div>
      )}

      {/* Live Co-Pilot Shared Staff Cursor + Click Ripple Overlay (visible ONLY during active Take Over) */}
      {remoteClickPulse && (
        <div
          data-kiosk-pointer-overlay="1"
          style={{ left: `${remoteClickPulse.xPct}%`, top: `${remoteClickPulse.yPct}%` }}
          className="fixed z-[95] pointer-events-none -translate-x-1/2 -translate-y-1/2 w-10 h-10 rounded-full border-4 border-emerald-400 bg-emerald-400/20 animate-ping"
        />
      )}
      {shadowMirror.takeoverActive && shadowMirror.staffPointer?.visible && (
        <div
          aria-hidden="true"
          className="fixed inset-0 pointer-events-none z-[70] overflow-hidden"
        >
          <div
            data-testid="kiosk-staff-remote-cursor"
            className="absolute transition-all duration-150 ease-out"
            style={{
              left: `${Math.round(shadowMirror.staffPointer.xRatio * 1000) / 10}%`,
              top: `${Math.round(shadowMirror.staffPointer.yRatio * 1000) / 10}%`,
              transform: "translate(-4px, -4px)",
            }}
          >
            <div className="relative flex items-start gap-1">
              <MousePointer2
                className="w-6 h-6 text-emerald-500 drop-shadow-md fill-emerald-500/90"
                strokeWidth={2.2}
              />
              <span className="mt-3 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black shadow-md whitespace-nowrap">
                {shadowMirror.staffPointer.staffDisplay ||
                  shadowMirror.takeoverStaffDisplay ||
                  "الموظف"}
              </span>
            </div>
          </div>
          {activeClickRipple && (
            <div
              key={activeClickRipple.seq}
              data-testid="kiosk-staff-click-ripple"
              className="absolute w-12 h-12 rounded-full border-4 border-emerald-500 bg-emerald-400/25 animate-ping"
              style={{
                left: `${Math.round(activeClickRipple.xRatio * 1000) / 10}%`,
                top: `${Math.round(activeClickRipple.yRatio * 1000) / 10}%`,
                transform: "translate(-50%, -50%)",
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
