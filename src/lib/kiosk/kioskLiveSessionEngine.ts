import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  listKioskDevices,
  setKioskDeviceMaintenanceMode,
  triggerKioskDeviceReload,
  type KioskDeviceHealthTelemetry,
  type KioskReloadCommandType,
  type PublicKioskDeviceView,
} from "@/lib/kiosk/kioskDeviceService";
import {
  submitStaffAssistedGoodsRegistration,
  type WalkInActor,
  type WalkInGateTicketView,
  type WalkInStagingHint,
  normalizeWalkInStagingHint,
} from "@/lib/kiosk/walkInGateEngine";
import {
  saveDraftSalesInvoice,
  type DirectSalesDraftSummary,
} from "@/lib/sales/directSalesDraftEngine";
import {
  normalizeLinePricingMode,
  resolveLineAmountPricing,
  type LinePricingMode,
} from "@/lib/sales/amountPricingEngine";
import { dAdd, dMul, round2Decimal, round4Decimal } from "@/lib/decimalMath";

export type KioskLiveStatus = "online" | "idle" | "stalled" | "in_takeover";
export type KioskLiveStep = "catalog" | "cart" | "checkout" | "receipt";
export type KioskVisualFeedMode = "OFF" | "CANVAS_SNAPSHOT" | "WEBRTC";

export const DEFAULT_TAKEOVER_LEASE_TTL_SEC = 60;
export const MIN_TAKEOVER_LEASE_TTL_SEC = 2;
export const MAX_TAKEOVER_LEASE_TTL_SEC = 180;
export const MAX_VISUAL_FRAME_DATA_URL_LEN = 260_000;
export const MAX_WEBRTC_SDP_LEN = 32_000;
const SHADOW_VIEWER_TTL_MS = 35_000;
const VISUAL_FRAME_TTL_MS = 20_000;
const POINTER_TTL_MS = 14_000;
const WEBRTC_SIGNAL_TTL_MS = 45_000;
const INTERCOM_SIGNAL_TTL_MS = 45_000;
const QUICK_BANNER_DEFAULT_TTL_MS = 45_000;
const MAX_REMOTE_KEY_QUEUE = 24;
const STALLED_THRESHOLD_SEC = 45;
const ONLINE_HEARTBEAT_WINDOW_SEC = 45;

export interface KioskQuickBannerView {
  id: string;
  text: string;
  tone: "info" | "success" | "warning";
  sentBy: string;
  sentAt: string;
  expiresAt: string;
}

interface StoredQuickBanner extends KioskQuickBannerView {
  expiresAtMs: number;
}

export interface KioskRemoteKeyEvent {
  seq: number;
  key: string;
  text?: string;
  target: "active" | "search" | "barcode";
  replace?: boolean;
  submit?: boolean;
  at: string;
}

export interface KioskIntercomSignalView {
  sessionId: string;
  active: boolean;
  staffOfferSdp: string | null;
  kioskAnswerSdp: string | null;
  staffIce: KioskWebRtcIceCandidate[];
  kioskIce: KioskWebRtcIceCandidate[];
  staffDisplay: string | null;
}

interface StoredIntercomState extends KioskIntercomSignalView {
  staffUserId: string;
  updatedAtMs: number;
}

export interface KioskClickRipple {
  seq: number;
  xRatio: number;
  yRatio: number;
  at: string;
}

export interface KioskPointerState {
  pointerSeq: number;
  xRatio: number;
  yRatio: number;
  scrollYRatio: number;
  scrollTopPx: number;
  viewportWidth: number;
  viewportHeight: number;
  visible: boolean;
  updatedAt: string;
  updatedAtMs: number;
  clickRipple: KioskClickRipple | null;
}

export interface PublicKioskPointerView {
  pointerSeq: number;
  xRatio: number;
  yRatio: number;
  scrollYRatio: number;
  scrollTopPx: number;
  viewportWidth: number;
  viewportHeight: number;
  visible: boolean;
  updatedAt: string;
  clickRipple: KioskClickRipple | null;
  staffDisplay?: string | null;
}

export interface KioskWebRtcIceCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

interface StoredVisualFeedState {
  optIn: boolean;
  mode: KioskVisualFeedMode;
  frameDataUrl: string | null;
  frameWidth: number;
  frameHeight: number;
  frameSeq: number;
  lastClientFrameSeq: number;
  capturedAt: string | null;
  capturedAtMs: number;
  piiMasked: boolean;
  bytesApprox: number;
  webrtc: {
    sessionId: string;
    viewerUserId: string;
    kioskOfferSdp: string | null;
    staffAnswerSdp: string | null;
    kioskIce: KioskWebRtcIceCandidate[];
    staffIce: KioskWebRtcIceCandidate[];
    updatedAtMs: number;
  } | null;
}

export interface PublicKioskVisualFeedView {
  optIn: boolean;
  mode: KioskVisualFeedMode;
  streamActive: boolean;
  frameDataUrl: string | null;
  frameWidth: number;
  frameHeight: number;
  frameSeq: number;
  capturedAt: string | null;
  piiMasked: boolean;
  piiRedactedBlocked: boolean;
  bytesApprox: number;
  webrtc: {
    sessionId: string;
    kioskOfferSdp: string | null;
    staffAnswerSdp: string | null;
    kioskIce: KioskWebRtcIceCandidate[];
    staffIce: KioskWebRtcIceCandidate[];
  } | null;
}

export interface KioskLiveCartLine {
  key: string;
  itemId: string | null;
  sku: string;
  description: string;
  unitId?: string | null;
  unitCode: string;
  unitLabel: string;
  customUnitLabel: string;
  factorToBase: number;
  pricingMode: LinePricingMode;
  requestedAmount: number | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  isUnlistedCustom: boolean;
  notes: string;
}

export interface KioskLivePaymentChoice {
  methodId: string | null;
  labelAr: string | null;
  channelType: string | null;
  reference: string | null;
}

export interface KioskTakeoverLease {
  sessionLeaseId: string;
  staffUserId: string;
  staffDisplay: string;
  staffRole: string;
  acquiredAt: string;
  expiresAt: string;
  expiresAtMs: number;
  hasStaffCartPatch: boolean;
}

interface ShadowViewerEntry {
  userId: string;
  userDisplay: string;
  expiresAtMs: number;
  visualRequested: boolean;
}

export interface KioskAiEscalationView {
  active: boolean;
  summary: string;
  customerQuestion: string;
  suggestedItems: string[];
  requestedAt: string;
}

interface StoredLiveKioskSession {
  serverSessionToken: string;
  tenantSlug: string;
  deviceId: string;
  deviceLabel: string;
  screenMode: "KIOSK_GATE" | "GOODS_REGISTRATION_SCREEN";
  branch: string;
  warehouseId: string | null;
  warehouse: string;
  maintenanceMode: boolean;
  maintenanceReason: string | null;
  allowVisualMirror: boolean;
  allowStaffTakeover: boolean;
  allowKioskAi: boolean;
  aiEscalation: KioskAiEscalationView | null;
  health: KioskDeviceHealthTelemetry | null;
  atmPhase: "ATTRACT" | "ACTIVE";
  activeStep: KioskLiveStep;
  searchQuery: string;
  selectedCategory: string;
  cartLines: KioskLiveCartLine[];
  cartTotal: number;
  currency: string;
  paymentChoice: KioskLivePaymentChoice;
  stagingHint: WalkInStagingHint;
  customerName: string;
  customerPhone: string;
  notes: string;
  activeTicketId: string | null;
  activeQueueToken: string | null;
  lastInteractionAt: string;
  lastInteractionMs: number;
  lastHeartbeatAt: string;
  lastHeartbeatMs: number;
  revision: number;
  leaseEpoch: number;
  remotePatchRevision: number;
  lastAcceptedClientSeq: number;
  remoteSubmittedTicket: {
    id: string;
    requestNumber: string;
    queueToken: string;
    revision: number;
  } | null;
  takeover: KioskTakeoverLease | null;
  lockCustomerInput: boolean;
  quickBanner: StoredQuickBanner | null;
  remoteKeySeq: number;
  remoteKeyQueue: KioskRemoteKeyEvent[];
  lastAckedKeySeq: number;
  intercom: StoredIntercomState | null;
  shadowViewers: Map<string, ShadowViewerEntry>;
  kioskPointer: KioskPointerState | null;
  staffPointer: (KioskPointerState & { staffUserId: string; staffDisplay: string }) | null;
  visualFeed: StoredVisualFeedState;
}

export interface PublicKioskLiveTileView {
  serverSessionToken: string;
  tenantSlug: string;
  deviceId: string;
  deviceLabel: string;
  screenMode: "KIOSK_GATE" | "GOODS_REGISTRATION_SCREEN";
  branch: string;
  warehouseId: string | null;
  warehouse: string;
  maintenanceMode: boolean;
  maintenanceReason: string | null;
  allowVisualMirror: boolean;
  allowStaffTakeover: boolean;
  allowKioskAi: boolean;
  aiEscalation: KioskAiEscalationView | null;
  health: KioskDeviceHealthTelemetry | null;
  status: KioskLiveStatus;
  atmPhase: "ATTRACT" | "ACTIVE";
  activeStep: KioskLiveStep;
  searchQuery: string;
  selectedCategory: string;
  cartLines: KioskLiveCartLine[];
  cartCount: number;
  cartTotal: number;
  currency: string;
  paymentChoice: KioskLivePaymentChoice;
  stagingHint: WalkInStagingHint;
  customerName: string;
  customerPhone: string;
  customerMasked: boolean;
  notes: string;
  activeTicketId: string | null;
  activeQueueToken: string | null;
  lastInteractionAt: string;
  lastHeartbeatAt: string;
  secondsSinceLastTouch: number;
  revision: number;
  leaseEpoch: number;
  clientStateSeq: number;
  shadowViewersCount: number;
  kioskPointer: PublicKioskPointerView | null;
  staffPointer: PublicKioskPointerView | null;
  visualFeed: PublicKioskVisualFeedView;
  lockCustomerInput: boolean;
  quickBanner: KioskQuickBannerView | null;
  intercom: KioskIntercomSignalView | null;
  remoteKeySeq: number;
  takeover: {
    active: boolean;
    staffDisplay: string;
    staffRole: string;
    acquiredAt: string;
    expiresAt: string;
    isMine: boolean;
    sessionLeaseId: string | null;
  } | null;
}

export interface KioskDeviceMirrorResponse {
  serverSessionToken: string;
  leaseEpoch: number;
  clientStateSeq: number;
  shadowViewing: boolean;
  shadowViewersCount: number;
  takeoverActive: boolean;
  takeoverStaffDisplay: string | null;
  visualStreamRequested: boolean;
  requirePiiMask: boolean;
  maintenanceMode: boolean;
  maintenanceReason: string | null;
  allowVisualMirror: boolean;
  allowStaffTakeover: boolean;
  allowKioskAi: boolean;
  warehouseId: string | null;
  warehouseName: string | null;
  remoteCommand: {
    reloadSeq: number;
    reloadType: KioskReloadCommandType | null;
    issuedAt: string | null;
  };
  revision: number;
  remotePatchRevision: number;
  staffPointer: PublicKioskPointerView | null;
  lockCustomerInput: boolean;
  quickBanner: KioskQuickBannerView | null;
  remoteKeyEvents: KioskRemoteKeyEvent[];
  intercomSignal: KioskIntercomSignalView | null;
  webrtcSignal: {
    sessionId: string;
    staffAnswerSdp: string | null;
    staffIce: KioskWebRtcIceCandidate[];
    viewerRequested: boolean;
  } | null;
  remoteState: {
    atmPhase: "ATTRACT" | "ACTIVE";
    searchQuery: string;
    selectedCategory: string;
    cartLines: KioskLiveCartLine[];
    paymentChoice: KioskLivePaymentChoice;
    stagingHint: WalkInStagingHint;
    customerName: string;
    customerPhone: string;
    notes: string;
  } | null;
  remoteSubmittedTicket: {
    id: string;
    requestNumber: string;
    queueToken: string;
    revision: number;
  } | null;
}

export class KioskLeaseConflictError extends Error {
  public readonly code = "LEASE_HELD";
  public readonly httpStatus = 409;
  constructor(
    message: string,
    public readonly heldBy?: string | null,
    public readonly expiresAt?: string | null
  ) {
    super(message);
    this.name = "KioskLeaseConflictError";
  }
}

type LiveSubscriber = (event: {
  type:
    | "snapshot_update"
    | "lease_changed"
    | "takeover_submitted"
    | "pointer_update"
    | "visual_frame"
    | "webrtc_signal"
    | "remote_key"
    | "quick_banner"
    | "intercom_signal";
  tenantSlug: string;
  deviceId: string;
  at: string;
}) => void;

interface GlobalKioskLiveStore {
  sessions: Map<string, StoredLiveKioskSession>;
  subscribersByTenant: Map<string, Set<LiveSubscriber>>;
  streamSeqByTenant: Map<string, number>;
}

const globalForKioskLive = globalThis as unknown as {
  __uasKioskLiveStore?: GlobalKioskLiveStore;
};

function getStore(): GlobalKioskLiveStore {
  if (!globalForKioskLive.__uasKioskLiveStore) {
    globalForKioskLive.__uasKioskLiveStore = {
      sessions: new Map(),
      subscribersByTenant: new Map(),
      streamSeqByTenant: new Map(),
    };
  }
  if (!globalForKioskLive.__uasKioskLiveStore.streamSeqByTenant) {
    globalForKioskLive.__uasKioskLiveStore.streamSeqByTenant = new Map();
  }
  return globalForKioskLive.__uasKioskLiveStore;
}

const MAX_KIOSK_SESSIONS = 500;
const STALE_KIOSK_SESSION_MS = 2 * 60 * 60 * 1000;

function evictStaleKioskSessions(store: GlobalKioskLiveStore): void {
  const now = Date.now();
  if (store.sessions.size < MAX_KIOSK_SESSIONS) return;
  for (const [k, v] of store.sessions.entries()) {
    const updatedMs = Date.parse((v as unknown as { updatedAt?: string }).updatedAt || "");
    if (!Number.isFinite(updatedMs) || now - updatedMs > STALE_KIOSK_SESSION_MS) {
      store.sessions.delete(k);
    }
  }
  if (store.sessions.size >= MAX_KIOSK_SESSIONS) {
    const overflow = store.sessions.size - Math.floor(MAX_KIOSK_SESSIONS * 0.8);
    let dropped = 0;
    for (const k of store.sessions.keys()) {
      store.sessions.delete(k);
      dropped += 1;
      if (dropped >= overflow) break;
    }
  }
}

export function getNextTenantStreamSeq(tenantSlug: string): number {
  const slug = tenantSlug.trim().toLowerCase() || "default";
  const store = getStore();
  evictStaleKioskSessions(store);
  const next = (store.streamSeqByTenant.get(slug) || 0) + 1;
  store.streamSeqByTenant.set(slug, next);
  return next;
}

function sessionKey(tenantSlug: string, deviceId: string): string {
  return `${tenantSlug.trim().toLowerCase()}::${deviceId.trim()}`;
}

function notifyTenantSubscribers(
  tenantSlug: string,
  deviceId: string,
  type:
    | "snapshot_update"
    | "lease_changed"
    | "takeover_submitted"
    | "pointer_update"
    | "visual_frame"
    | "webrtc_signal"
    | "remote_key"
    | "quick_banner"
    | "intercom_signal"
) {
  const subs = getStore().subscribersByTenant.get(tenantSlug.trim().toLowerCase());
  if (!subs || subs.size === 0) return;
  const payload = { type, tenantSlug, deviceId, at: new Date().toISOString() };
  for (const fn of subs) {
    try {
      fn(payload);
    } catch {
      // Ignore closed subscriber errors
    }
  }
}

export function subscribeTenantKioskLive(
  tenantSlug: string,
  listener: LiveSubscriber
): () => void {
  const slug = tenantSlug.trim().toLowerCase() || "default";
  const store = getStore();
  let set = store.subscribersByTenant.get(slug);
  if (!set) {
    set = new Set();
    store.subscribersByTenant.set(slug, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      store.subscribersByTenant.delete(slug);
    }
  };
}

/**
 * Masks customer names in read-only shadow views so bystanders/non-assisting staff
 * never see raw PII unless an audited takeover lease is held.
 */
export function maskCustomerNameForShadow(raw: string): string {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  const parts = clean.split(/\s+/).filter(Boolean);
  return parts
    .map((word) => {
      if (word.length <= 2) return `${word[0] || ""}*`;
      return `${word.slice(0, 2)}${"*".repeat(Math.min(4, word.length - 2))}`;
    })
    .join(" ");
}

/**
 * Masks phone numbers in read-only shadow views (e.g. `771234567` -> `771***567`).
 */
export function maskCustomerPhoneForShadow(raw: string): string {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  if (clean.length <= 4) return "*".repeat(clean.length);
  const head = clean.slice(0, 3);
  const tail = clean.slice(-2);
  return `${head}${"*".repeat(Math.max(3, clean.length - 5))}${tail}`;
}

function normalizeStep(raw: unknown): KioskLiveStep {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "cart" || v === "checkout" || v === "receipt") return v;
  return "catalog";
}

function sanitizeCartLines(rawLines: unknown): { lines: KioskLiveCartLine[]; total: number } {
  if (!Array.isArray(rawLines)) return { lines: [], total: 0 };
  const lines: KioskLiveCartLine[] = [];
  let total = 0;

  for (let i = 0; i < Math.min(100, rawLines.length); i++) {
    const raw = rawLines[i] as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") continue;
    const description = String(raw.description || "").trim().slice(0, 180);
    if (!description && !raw.itemId) continue;

    const unitPrice = Math.max(0, round2Decimal(Number(raw.unitPrice) || 0));
    const factorToBase = Math.max(0.0001, round4Decimal(Number(raw.factorToBase) || 1));
    const pricingMode = normalizeLinePricingMode(raw.pricingMode);
    let quantity = Math.max(0, round4Decimal(Number(raw.quantity) || 0));
    let requestedAmount: number | null =
      raw.requestedAmount !== undefined &&
      raw.requestedAmount !== null &&
      raw.requestedAmount !== "" &&
      Number.isFinite(Number(raw.requestedAmount))
        ? round2Decimal(Number(raw.requestedAmount))
        : null;
    let lineTotal = round2Decimal(dMul(quantity, unitPrice, 4));

    if (pricingMode === "AMOUNT" && requestedAmount && requestedAmount > 0 && unitPrice > 0) {
      const calc = resolveLineAmountPricing({
        pricingMode: "AMOUNT",
        unitPrice,
        requestedAmount,
        factorToBase,
        allowPartial: true,
      });
      if (calc.ok) {
        quantity = calc.derivedQty;
        requestedAmount = calc.requestedAmount;
        lineTotal = calc.effectiveLineTotal;
      }
    }

    total = dAdd(total, lineTotal, 2);
    const unitCode = String(raw.unitCode || "CARTON").trim().toUpperCase().slice(0, 32) || "CARTON";
    const customUnitLabel =
      unitCode === "OTHER"
        ? String(raw.customUnitLabel || raw.unitLabel || "").trim().slice(0, 60)
        : "";
    const unitLabel =
      String(raw.unitLabel || customUnitLabel || (unitCode === "CARTON" ? "كرتون" : "حبة"))
        .trim()
        .slice(0, 60);

    // Explicitly construct whitelisted customer/shadow-safe object (ZERO internal cost/margin fields)
    lines.push({
      key: String(raw.key || `kl-${i + 1}`).slice(0, 64),
      itemId: raw.itemId ? String(raw.itemId).trim() : null,
      sku: String(raw.sku || "").trim().slice(0, 64),
      description,
      unitId: raw.unitId ? String(raw.unitId).trim() : null,
      unitCode,
      unitLabel,
      customUnitLabel,
      factorToBase,
      pricingMode,
      requestedAmount: pricingMode === "AMOUNT" ? requestedAmount : null,
      quantity,
      unitPrice,
      lineTotal,
      isUnlistedCustom: Boolean(raw.isUnlistedCustom || !raw.itemId),
      notes: String(raw.notes || "").trim().slice(0, 200),
    });
  }

  return { lines, total };
}

function clampRatio(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, Math.round(n * 10000) / 10000));
}

function createEmptyVisualFeed(): StoredVisualFeedState {
  return {
    optIn: false,
    mode: "OFF",
    frameDataUrl: null,
    frameWidth: 0,
    frameHeight: 0,
    frameSeq: 0,
    lastClientFrameSeq: 0,
    capturedAt: null,
    capturedAtMs: 0,
    piiMasked: true,
    bytesApprox: 0,
    webrtc: null,
  };
}

function sanitizeIceCandidates(raw: unknown): KioskWebRtcIceCandidate[] {
  if (!Array.isArray(raw)) return [];
  const out: KioskWebRtcIceCandidate[] = [];
  for (let i = 0; i < Math.min(25, raw.length); i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object") continue;
    const candidate = String(item.candidate || "").trim().slice(0, 1200);
    if (!candidate) continue;
    out.push({
      candidate,
      sdpMid: item.sdpMid !== undefined && item.sdpMid !== null ? String(item.sdpMid).slice(0, 64) : null,
      sdpMLineIndex:
        item.sdpMLineIndex !== undefined &&
        item.sdpMLineIndex !== null &&
        Number.isFinite(Number(item.sdpMLineIndex))
          ? Math.max(0, Math.min(32, Math.floor(Number(item.sdpMLineIndex))))
          : null,
    });
  }
  return out;
}

function sanitizePointerInput(
  raw: unknown,
  now: Date,
  prev: KioskPointerState | null
): KioskPointerState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const nowMs = now.getTime();
  // Drop stale out-of-order pointer packets when client supplies monotonic pointerSeq
  const rawPointerSeq =
    obj.pointerSeq !== undefined && obj.pointerSeq !== null && Number.isFinite(Number(obj.pointerSeq))
      ? Math.max(0, Math.floor(Number(obj.pointerSeq)))
      : 0;
  if (rawPointerSeq > 0 && prev && rawPointerSeq < prev.pointerSeq) {
    return null;
  }
  const nextPointerSeq = Math.max(rawPointerSeq, (prev?.pointerSeq || 0) + 1);

  let clickRipple = prev?.clickRipple ?? null;
  if (obj.clickRipple && typeof obj.clickRipple === "object") {
    const cr = obj.clickRipple as Record<string, unknown>;
    const incomingRippleSeq = Math.max(
      1,
      Math.floor(Number(cr.seq) || (prev?.clickRipple?.seq || 0) + 1)
    );
    if (!prev?.clickRipple || incomingRippleSeq >= prev.clickRipple.seq) {
      clickRipple = {
        seq: incomingRippleSeq,
        xRatio: clampRatio(cr.xRatio, clampRatio(obj.xRatio, 0.5)),
        yRatio: clampRatio(cr.yRatio, clampRatio(obj.yRatio, 0.5)),
        at: now.toISOString(),
      };
    }
  }
  return {
    pointerSeq: nextPointerSeq,
    xRatio: clampRatio(obj.xRatio, prev?.xRatio ?? 0.5),
    yRatio: clampRatio(obj.yRatio, prev?.yRatio ?? 0.5),
    scrollYRatio: clampRatio(obj.scrollYRatio, prev?.scrollYRatio ?? 0),
    scrollTopPx: Math.max(0, Math.min(200_000, Math.floor(Number(obj.scrollTopPx) || 0))),
    viewportWidth: Math.max(100, Math.min(8192, Math.floor(Number(obj.viewportWidth) || 1024))),
    viewportHeight: Math.max(100, Math.min(8192, Math.floor(Number(obj.viewportHeight) || 640))),
    visible: obj.visible !== false,
    updatedAt: now.toISOString(),
    updatedAtMs: nowMs,
    clickRipple,
  };
}

function sanitizeVisualFrameDataUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_VISUAL_FRAME_DATA_URL_LEN) return null;
  if (!/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function serializePointerView(
  ptr: (KioskPointerState & { staffDisplay?: string }) | null,
  nowMs: number
): PublicKioskPointerView | null {
  if (!ptr || nowMs - ptr.updatedAtMs > POINTER_TTL_MS) return null;
  return {
    pointerSeq: ptr.pointerSeq,
    xRatio: ptr.xRatio,
    yRatio: ptr.yRatio,
    scrollYRatio: ptr.scrollYRatio,
    scrollTopPx: ptr.scrollTopPx,
    viewportWidth: ptr.viewportWidth,
    viewportHeight: ptr.viewportHeight,
    visible: ptr.visible,
    updatedAt: ptr.updatedAt,
    clickRipple: ptr.clickRipple,
    ...(ptr.staffDisplay ? { staffDisplay: ptr.staffDisplay } : {}),
  };
}

function hasAnyVisualSubscriber(rec: StoredLiveKioskSession): boolean {
  if (rec.takeover) return true;
  for (const v of rec.shadowViewers.values()) {
    if (v.visualRequested) return true;
  }
  return false;
}

function pruneExpiredState(rec: StoredLiveKioskSession, nowMs: number) {
  if (rec.takeover && rec.takeover.expiresAtMs <= nowMs) {
    rec.takeover = null;
    rec.lockCustomerInput = false;
    rec.staffPointer = null;
    rec.remoteKeyQueue = [];
    rec.intercom = null;
    rec.leaseEpoch += 1;
    rec.revision += 1;
  }
  if (rec.quickBanner && rec.quickBanner.expiresAtMs <= nowMs) {
    rec.quickBanner = null;
  }
  if (rec.intercom && nowMs - rec.intercom.updatedAtMs > INTERCOM_SIGNAL_TTL_MS) {
    rec.intercom = null;
  }
  for (const [uid, viewer] of rec.shadowViewers.entries()) {
    if (viewer.expiresAtMs <= nowMs) {
      rec.shadowViewers.delete(uid);
    }
  }
  if (rec.kioskPointer && nowMs - rec.kioskPointer.updatedAtMs > POINTER_TTL_MS) {
    rec.kioskPointer = null;
  }
  if (rec.staffPointer && nowMs - rec.staffPointer.updatedAtMs > POINTER_TTL_MS) {
    rec.staffPointer = null;
  }
  if (rec.visualFeed.frameDataUrl && nowMs - rec.visualFeed.capturedAtMs > VISUAL_FRAME_TTL_MS) {
    rec.visualFeed.frameDataUrl = null;
    rec.visualFeed.bytesApprox = 0;
  }
  if (rec.visualFeed.webrtc && nowMs - rec.visualFeed.webrtc.updatedAtMs > WEBRTC_SIGNAL_TTL_MS) {
    rec.visualFeed.webrtc = null;
  }
  // Privacy auto-pause: wipe buffered visual frame & WebRTC signaling immediately when no authorized staff viewer remains
  if (rec.shadowViewers.size === 0 && !rec.takeover) {
    rec.visualFeed.frameDataUrl = null;
    rec.visualFeed.bytesApprox = 0;
    rec.visualFeed.webrtc = null;
    rec.intercom = null;
    rec.lockCustomerInput = false;
    rec.remoteKeyQueue = [];
    rec.staffPointer = null;
  }
}

function computeLiveStatus(rec: StoredLiveKioskSession, nowMs: number): KioskLiveStatus {
  pruneExpiredState(rec, nowMs);
  if (rec.takeover) return "in_takeover";
  const secSinceHeartbeat = Math.max(0, Math.floor((nowMs - rec.lastHeartbeatMs) / 1000));
  const secSinceTouch = Math.max(0, Math.floor((nowMs - rec.lastInteractionMs) / 1000));
  if (secSinceHeartbeat > ONLINE_HEARTBEAT_WINDOW_SEC) {
    return "idle";
  }
  if (
    rec.atmPhase === "ACTIVE" &&
    (rec.cartLines.length > 0 || rec.activeStep !== "catalog") &&
    secSinceTouch >= STALLED_THRESHOLD_SEC
  ) {
    return "stalled";
  }
  if (rec.atmPhase === "ATTRACT") {
    return "idle";
  }
  return "online";
}

function sanitizeDeviceHealthInput(
  raw: unknown,
  now: Date
): KioskDeviceHealthTelemetry | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const connRaw = String(obj.connectionType || "").trim().toLowerCase();
  const connectionType: KioskDeviceHealthTelemetry["connectionType"] =
    connRaw === "ethernet" || connRaw === "wifi" || connRaw === "cellular"
      ? connRaw
      : "unknown";
  const effectiveType = obj.effectiveType
    ? String(obj.effectiveType).trim().slice(0, 16)
    : null;
  const batteryPct =
    obj.batteryPct !== undefined &&
    obj.batteryPct !== null &&
    Number.isFinite(Number(obj.batteryPct))
      ? Math.max(0, Math.min(100, Math.round(Number(obj.batteryPct))))
      : null;
  const batteryCharging =
    typeof obj.batteryCharging === "boolean" ? obj.batteryCharging : null;
  const viewportWidth =
    obj.viewportWidth !== undefined &&
    obj.viewportWidth !== null &&
    Number.isFinite(Number(obj.viewportWidth))
      ? Math.max(100, Math.min(8192, Math.floor(Number(obj.viewportWidth))))
      : null;
  const viewportHeight =
    obj.viewportHeight !== undefined &&
    obj.viewportHeight !== null &&
    Number.isFinite(Number(obj.viewportHeight))
      ? Math.max(100, Math.min(8192, Math.floor(Number(obj.viewportHeight))))
      : null;
  const browserLabel = obj.browserLabel
    ? String(obj.browserLabel).trim().slice(0, 40)
    : null;

  return {
    connectionType,
    effectiveType,
    batteryPct,
    batteryCharging,
    viewportWidth,
    viewportHeight,
    browserLabel,
    lastPingAt: now.toISOString(),
  };
}

/**
 * Returns the latest non-PII device health telemetry for a paired kiosk screen.
 */
export function getLiveKioskDeviceHealth(
  tenantSlug: string,
  deviceId: string
): KioskDeviceHealthTelemetry | null {
  const rec = getStore().sessions.get(sessionKey(tenantSlug, deviceId));
  return rec?.health ?? null;
}

/**
 * Syncs updated device policy / maintenance / warehouse / reload command into live memory
 * and immediately notifies tenant SSE subscribers.
 */
export function notifyKioskDeviceControlUpdate(
  tenantSlug: string,
  device: PublicKioskDeviceView
) {
  const key = sessionKey(tenantSlug, device.deviceId);
  const rec = getStore().sessions.get(key);
  if (rec) {
    rec.deviceLabel = device.label;
    rec.screenMode = device.screenMode;
    rec.maintenanceMode = device.maintenanceMode;
    rec.maintenanceReason = device.maintenanceReason;
    rec.allowVisualMirror = device.allowVisualMirror;
    rec.allowStaffTakeover = device.allowStaffTakeover;
    rec.allowKioskAi = device.allowKioskAi;
    rec.warehouseId = device.warehouseId;
    if (device.warehouseName) rec.warehouse = device.warehouseName;
    if (device.branchName) rec.branch = device.branchName;
    if (!device.allowVisualMirror) {
      rec.visualFeed.frameDataUrl = null;
      rec.visualFeed.bytesApprox = 0;
      rec.visualFeed.webrtc = null;
    }
    if (!device.allowStaffTakeover && rec.takeover) {
      rec.takeover = null;
      rec.staffPointer = null;
      rec.leaseEpoch += 1;
    }
    rec.revision += 1;
  }
  notifyTenantSubscribers(tenantSlug, device.deviceId, "snapshot_update");
}

function ensureSessionRecord(params: {
  tenantSlug: string;
  deviceId: string;
  deviceLabel?: string;
  screenMode?: "KIOSK_GATE" | "GOODS_REGISTRATION_SCREEN";
  branch?: string;
  warehouseId?: string | null;
  warehouse?: string;
  maintenanceMode?: boolean;
  maintenanceReason?: string | null;
  allowVisualMirror?: boolean;
  allowStaffTakeover?: boolean;
  allowKioskAi?: boolean;
}): StoredLiveKioskSession {
  const slug = params.tenantSlug.trim().toLowerCase() || "default";
  const key = sessionKey(slug, params.deviceId);
  const store = getStore();
  let rec = store.sessions.get(key);
  const now = new Date();
  if (!rec) {
    rec = {
      serverSessionToken: `kst_${crypto.randomBytes(8).toString("hex")}`,
      tenantSlug: slug,
      deviceId: params.deviceId,
      deviceLabel: params.deviceLabel || params.deviceId,
      screenMode:
        params.screenMode === "GOODS_REGISTRATION_SCREEN"
          ? "GOODS_REGISTRATION_SCREEN"
          : "KIOSK_GATE",
      branch: params.branch || "الفرع الرئيسي",
      warehouseId: params.warehouseId ?? null,
      warehouse: params.warehouse || "المستودع الرئيسي",
      maintenanceMode: Boolean(params.maintenanceMode),
      maintenanceReason: params.maintenanceReason ?? null,
      allowVisualMirror: params.allowVisualMirror !== false,
      allowStaffTakeover: params.allowStaffTakeover !== false,
      allowKioskAi: params.allowKioskAi !== false,
      aiEscalation: null,
      health: null,
      atmPhase: "ATTRACT",
      activeStep: "catalog",
      searchQuery: "",
      selectedCategory: "ALL",
      cartLines: [],
      cartTotal: 0,
      currency: "YER",
      paymentChoice: { methodId: null, labelAr: null, channelType: null, reference: null },
      stagingHint: "COUNTER_PICKUP",
      customerName: "",
      customerPhone: "",
      notes: "",
      activeTicketId: null,
      activeQueueToken: null,
      lastInteractionAt: now.toISOString(),
      lastInteractionMs: now.getTime(),
      lastHeartbeatAt: now.toISOString(),
      lastHeartbeatMs: now.getTime(),
      revision: 1,
      leaseEpoch: 0,
      remotePatchRevision: 0,
      lastAcceptedClientSeq: 0,
      remoteSubmittedTicket: null,
      takeover: null,
      lockCustomerInput: false,
      quickBanner: null,
      remoteKeySeq: 0,
      remoteKeyQueue: [],
      lastAckedKeySeq: 0,
      intercom: null,
      shadowViewers: new Map(),
      kioskPointer: null,
      staffPointer: null,
      visualFeed: createEmptyVisualFeed(),
    };
    store.sessions.set(key, rec);
  } else {
    if (params.deviceLabel) rec.deviceLabel = params.deviceLabel;
    if (params.screenMode) rec.screenMode = params.screenMode;
    if (params.branch) rec.branch = params.branch;
    if (params.warehouseId !== undefined) rec.warehouseId = params.warehouseId;
    if (params.warehouse) rec.warehouse = params.warehouse;
    if (params.maintenanceMode !== undefined) rec.maintenanceMode = params.maintenanceMode;
    if (params.maintenanceReason !== undefined) rec.maintenanceReason = params.maintenanceReason;
    if (params.allowVisualMirror !== undefined) rec.allowVisualMirror = params.allowVisualMirror;
    if (params.allowStaffTakeover !== undefined) rec.allowStaffTakeover = params.allowStaffTakeover;
    if (params.allowKioskAi !== undefined) rec.allowKioskAi = params.allowKioskAi;
  }
  return rec;
}

/**
 * Records a customer-initiated AI escalation handoff summary into the live kiosk session
 * (visible immediately in `LiveKioskShadowWall`) and appends `KIOSK_AI_ESCALATE` to `ImmutableAuditLog`.
 * Strictly zero invoice or GL auto-posting.
 */
export async function recordKioskAiEscalation(params: {
  tenantSlug: string;
  device: PublicKioskDeviceView;
  customerQuestion: string;
  summary: string;
  suggestedItems?: string[];
}): Promise<KioskAiEscalationView> {
  const now = new Date();
  const cleanSummary = String(params.summary || "").trim().slice(0, 400);
  const cleanQuestion = String(params.customerQuestion || "").trim().slice(0, 240);
  const cleanItems = Array.isArray(params.suggestedItems)
    ? params.suggestedItems.map((s) => String(s || "").trim().slice(0, 80)).filter(Boolean).slice(0, 6)
    : [];

  const escalation: KioskAiEscalationView = {
    active: true,
    summary:
      cleanSummary ||
      cleanQuestion ||
      "طلب العميل مساعدة موظف من شاشة الكشك لإكمال اختيار الأصناف.",
    customerQuestion: cleanQuestion,
    suggestedItems: cleanItems,
    requestedAt: now.toISOString(),
  };

  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: params.device.deviceId,
    deviceLabel: params.device.label,
    screenMode: params.device.screenMode,
    branch: params.device.branchName ?? undefined,
    warehouseId: params.device.warehouseId,
    warehouse: params.device.warehouseName ?? undefined,
    maintenanceMode: params.device.maintenanceMode,
    maintenanceReason: params.device.maintenanceReason,
    allowVisualMirror: params.device.allowVisualMirror,
    allowStaffTakeover: params.device.allowStaffTakeover,
    allowKioskAi: params.device.allowKioskAi,
  });
  rec.aiEscalation = escalation;
  rec.atmPhase = "ACTIVE";
  rec.lastInteractionAt = now.toISOString();
  rec.lastInteractionMs = now.getTime();
  rec.revision += 1;

  await prisma.$transaction((tx) =>
    appendAuditLogTx(tx, {
      userId: null,
      userRole: "KIOSK",
      userDisplay: `كشك: ${params.device.label}`,
      actionType: "KIOSK_AI_ESCALATE",
      entityReference: `TenantDevice:${params.device.deviceId}`,
      details: `[tenant:${rec.tenantSlug}] [device:${params.device.deviceId}] تصعيد طلب مساعدة من مساعد الكشك الذكي إلى الموظفين: ${escalation.summary}${cleanItems.length > 0 ? ` | أصناف مقترحة: ${cleanItems.join("، ")}` : ""}`,
    })
  );

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "snapshot_update");
  return escalation;
}

function serializeLiveTileForStaff(
  rec: StoredLiveKioskSession,
  viewerUserId: string | null
): PublicKioskLiveTileView {
  const nowMs = Date.now();
  const status = computeLiveStatus(rec, nowMs);
  const isTakeoverOwner = Boolean(
    rec.takeover && viewerUserId && rec.takeover.staffUserId === viewerUserId
  );
  const secondsSinceLastTouch = Math.max(0, Math.floor((nowMs - rec.lastInteractionMs) / 1000));

  const isViewingSession = Boolean(
    isTakeoverOwner || (viewerUserId && rec.shadowViewers.has(viewerUserId))
  );
  // Expose live zero-taint viewport frames immediately to authorized staff with Shadow or Takeover open
  // (never stall on piiRedactedBlocked); mask customer phone/ID fields only for read-only observers.
  const canSeeVisualFrame = isViewingSession && rec.allowVisualMirror;
  const piiRedactedBlocked = false;
  const exposedFrameDataUrl = canSeeVisualFrame ? rec.visualFeed.frameDataUrl : null;
  const exposedWebrtc =
    canSeeVisualFrame &&
    rec.visualFeed.webrtc &&
    (!viewerUserId || rec.visualFeed.webrtc.viewerUserId === viewerUserId)
      ? {
          sessionId: rec.visualFeed.webrtc.sessionId,
          kioskOfferSdp: rec.visualFeed.webrtc.kioskOfferSdp,
          staffAnswerSdp: rec.visualFeed.webrtc.staffAnswerSdp,
          kioskIce: rec.visualFeed.webrtc.kioskIce,
          staffIce: rec.visualFeed.webrtc.staffIce,
        }
      : null;

  return {
    serverSessionToken: rec.serverSessionToken,
    tenantSlug: rec.tenantSlug,
    deviceId: rec.deviceId,
    deviceLabel: rec.deviceLabel,
    screenMode: rec.screenMode,
    branch: rec.branch,
    warehouseId: rec.warehouseId,
    warehouse: rec.warehouse,
    maintenanceMode: rec.maintenanceMode,
    maintenanceReason: rec.maintenanceReason,
    allowVisualMirror: rec.allowVisualMirror,
    allowStaffTakeover: rec.allowStaffTakeover,
    allowKioskAi: rec.allowKioskAi,
    aiEscalation: rec.aiEscalation,
    health: rec.health,
    status,
    atmPhase: rec.atmPhase,
    activeStep: rec.activeStep,
    searchQuery: rec.searchQuery,
    selectedCategory: rec.selectedCategory,
    cartLines: rec.cartLines,
    cartCount: rec.cartLines.length,
    cartTotal: rec.cartTotal,
    currency: rec.currency,
    paymentChoice: rec.paymentChoice,
    stagingHint: rec.stagingHint,
    customerName: isTakeoverOwner
      ? rec.customerName
      : maskCustomerNameForShadow(rec.customerName),
    customerPhone: isTakeoverOwner
      ? rec.customerPhone
      : maskCustomerPhoneForShadow(rec.customerPhone),
    customerMasked: !isTakeoverOwner && Boolean(rec.customerName || rec.customerPhone),
    notes: rec.notes,
    activeTicketId: rec.activeTicketId,
    activeQueueToken: rec.activeQueueToken,
    lastInteractionAt: rec.lastInteractionAt,
    lastHeartbeatAt: rec.lastHeartbeatAt,
    secondsSinceLastTouch,
    revision: rec.revision,
    leaseEpoch: rec.leaseEpoch,
    clientStateSeq: rec.lastAcceptedClientSeq,
    shadowViewersCount: rec.shadowViewers.size,
    kioskPointer: serializePointerView(rec.kioskPointer, nowMs),
    staffPointer: serializePointerView(rec.staffPointer, nowMs),
    lockCustomerInput: Boolean(rec.takeover && rec.lockCustomerInput),
    quickBanner: rec.quickBanner
      ? {
          id: rec.quickBanner.id,
          text: rec.quickBanner.text,
          tone: rec.quickBanner.tone,
          sentBy: rec.quickBanner.sentBy,
          sentAt: rec.quickBanner.sentAt,
          expiresAt: rec.quickBanner.expiresAt,
        }
      : null,
    intercom: rec.intercom
      ? {
          sessionId: rec.intercom.sessionId,
          active: rec.intercom.active,
          staffOfferSdp: rec.intercom.staffOfferSdp,
          kioskAnswerSdp: rec.intercom.kioskAnswerSdp,
          staffIce: rec.intercom.staffIce,
          kioskIce: rec.intercom.kioskIce,
          staffDisplay: rec.intercom.staffDisplay,
        }
      : null,
    remoteKeySeq: rec.remoteKeySeq,
    visualFeed: {
      optIn: rec.visualFeed.optIn || Boolean(canSeeVisualFrame && rec.allowVisualMirror),
      mode: rec.visualFeed.optIn || (canSeeVisualFrame && rec.allowVisualMirror) ? rec.visualFeed.mode : "OFF",
      streamActive: Boolean(
        canSeeVisualFrame &&
          hasAnyVisualSubscriber(rec) &&
          (Boolean(exposedFrameDataUrl) || Boolean(rec.visualFeed.webrtc?.kioskOfferSdp))
      ),
      frameDataUrl: exposedFrameDataUrl,
      frameWidth: rec.visualFeed.frameWidth,
      frameHeight: rec.visualFeed.frameHeight,
      frameSeq: rec.visualFeed.frameSeq,
      capturedAt: rec.visualFeed.capturedAt,
      piiMasked: rec.visualFeed.piiMasked,
      piiRedactedBlocked,
      bytesApprox: exposedFrameDataUrl ? rec.visualFeed.bytesApprox : 0,
      webrtc: exposedWebrtc,
    },
    takeover: rec.takeover
      ? {
          active: true,
          staffDisplay: rec.takeover.staffDisplay,
          staffRole: rec.takeover.staffRole,
          acquiredAt: rec.takeover.acquiredAt,
          expiresAt: rec.takeover.expiresAt,
          isMine: isTakeoverOwner,
          sessionLeaseId: isTakeoverOwner ? rec.takeover.sessionLeaseId : null,
        }
      : null,
  };
}

/**
 * Ingests a throttled heartbeat or immediate interaction event from a paired `/portal/kiosk` device.
 * While an active staff takeover lease exists, the server remains authoritative for cart/payment/search
 * so conflicting kiosk writes do not clobber staff edits; instead the latest `remoteState` is mirrored back.
 */
export function ingestKioskTelemetryHeartbeat(params: {
  tenantSlug: string;
  device: Pick<
    PublicKioskDeviceView,
    "deviceId" | "label" | "screenMode"
  > &
    Partial<
      Pick<
        PublicKioskDeviceView,
        | "maintenanceMode"
        | "maintenanceReason"
        | "allowVisualMirror"
        | "allowStaffTakeover"
        | "allowKioskAi"
        | "warehouseId"
        | "warehouseName"
        | "branchName"
        | "reloadCommandSeq"
        | "reloadCommandType"
        | "reloadCommandAt"
      >
    >;
  branch?: string | null;
  warehouse?: string | null;
  atmPhase?: string | null;
  activeStep?: string | null;
  searchQuery?: string | null;
  selectedCategory?: string | null;
  cartLines?: unknown;
  currency?: string | null;
  paymentChoice?: {
    methodId?: string | null;
    labelAr?: string | null;
    channelType?: string | null;
    reference?: string | null;
  } | null;
  stagingHint?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  notes?: string | null;
  activeTicketId?: string | null;
  activeQueueToken?: string | null;
  lastInteractionAt?: string | null;
  clientAppliedPatchRevision?: number | null;
  clientAckedKeySeq?: number | null;
  serverSessionToken?: string | null;
  clientStateSeq?: number | null;
  kioskPointer?: unknown;
  deviceHealth?: unknown;
  intercomSignal?: {
    sessionId?: string | null;
    kioskAnswerSdp?: string | null;
    kioskIceCandidates?: unknown;
  } | null;
  visualMirror?: {
    optIn?: boolean;
    mode?: string | null;
    frameDataUrl?: string | null;
    frameWidth?: number | null;
    frameHeight?: number | null;
    clientFrameSeq?: number | null;
    piiMasked?: boolean;
    webrtcSessionId?: string | null;
    webrtcOfferSdp?: string | null;
    webrtcIceCandidates?: unknown;
  } | null;
}): KioskDeviceMirrorResponse {
  const now = new Date();
  const nowMs = now.getTime();
  const isNewSession = !getStore().sessions.has(sessionKey(params.tenantSlug, params.device.deviceId));
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: params.device.deviceId,
    deviceLabel: params.device.label,
    screenMode: params.device.screenMode,
    branch: params.device.branchName || params.branch?.trim() || undefined,
    warehouseId: params.device.warehouseId ?? undefined,
    warehouse: params.device.warehouseName || params.warehouse?.trim() || undefined,
    maintenanceMode: params.device.maintenanceMode ?? false,
    maintenanceReason: params.device.maintenanceReason ?? null,
    allowVisualMirror: params.device.allowVisualMirror !== false,
    allowStaffTakeover: params.device.allowStaffTakeover !== false,
    allowKioskAi: params.device.allowKioskAi !== false,
  });

  pruneExpiredState(rec, nowMs);
  rec.lastHeartbeatAt = now.toISOString();
  rec.lastHeartbeatMs = nowMs;

  if (params.deviceHealth) {
    const cleanHealth = sanitizeDeviceHealthInput(params.deviceHealth, now);
    if (cleanHealth) rec.health = cleanHealth;
  }

  if (params.lastInteractionAt) {
    const parsedMs = new Date(params.lastInteractionAt).getTime();
    if (
      Number.isFinite(parsedMs) &&
      parsedMs <= nowMs + 5000 &&
      (isNewSession || !rec.takeover)
    ) {
      rec.lastInteractionMs = parsedMs;
      rec.lastInteractionAt = new Date(parsedMs).toISOString();
    }
  }

  const rawClientAppliedRev = Math.max(0, Math.floor(Number(params.clientAppliedPatchRevision) || 0));
  const sameServerSession =
    !params.serverSessionToken || params.serverSessionToken === rec.serverSessionToken;
  // Guard against stale revisions across server restarts using serverSessionToken
  const effectiveClientAppliedRev = sameServerSession ? rawClientAppliedRev : 0;
  const incomingClientSeq = Math.max(0, Math.floor(Number(params.clientStateSeq) || 0));
  const hasPendingRemotePatch = rec.remotePatchRevision > effectiveClientAppliedRev;

  // Monotonic clientStateSeq guard: drop out-of-order delayed heartbeats from the same session
  // instead of letting a slow older request overwrite a newer live cart/total!
  const isStaleOutOfOrderClientSeq = Boolean(
    sameServerSession &&
      incomingClientSeq > 0 &&
      rec.lastAcceptedClientSeq > 0 &&
      incomingClientSeq < rec.lastAcceptedClientSeq
  );

  // Co-browsing & race-free cart sync:
  // Accept kiosk state when NO takeover is held (and seq is not stale), OR when the kiosk has already
  // applied all staff patches and either has a newer customer mutation (co-browsing) or hydrates a pre-takeover cart.
  const incomingSanitizedCart =
    params.cartLines !== undefined ? sanitizeCartLines(params.cartLines) : null;
  const shouldHydrateDuringTakeover = Boolean(
    rec.takeover &&
      !hasPendingRemotePatch &&
      !isStaleOutOfOrderClientSeq &&
      (incomingClientSeq > rec.lastAcceptedClientSeq ||
        (!rec.takeover.hasStaffCartPatch &&
          rec.cartLines.length === 0 &&
          incomingSanitizedCart !== null &&
          incomingSanitizedCart.lines.length > 0))
  );

  let stateMutated = false;

  if ((!rec.takeover && !isStaleOutOfOrderClientSeq) || shouldHydrateDuringTakeover) {
    if (incomingClientSeq > rec.lastAcceptedClientSeq) {
      rec.lastAcceptedClientSeq = incomingClientSeq;
    }
    if (params.atmPhase !== undefined) {
      rec.atmPhase = String(params.atmPhase || "").toUpperCase() === "ACTIVE" ? "ACTIVE" : "ATTRACT";
    }
    if (params.activeStep !== undefined) {
      rec.activeStep = normalizeStep(params.activeStep);
    }
    if (incomingSanitizedCart !== null) {
      rec.cartLines = incomingSanitizedCart.lines;
      rec.cartTotal = incomingSanitizedCart.total;
      if (rec.activeStep === "catalog" && rec.cartLines.length > 0) {
        rec.activeStep = rec.paymentChoice.methodId ? "checkout" : "cart";
      }
    }
    if (params.searchQuery !== undefined) {
      rec.searchQuery = String(params.searchQuery || "").trim().slice(0, 120);
    }
    if (params.selectedCategory !== undefined) {
      rec.selectedCategory = String(params.selectedCategory || "ALL").trim().slice(0, 80) || "ALL";
    }
    if (params.currency !== undefined) {
      rec.currency = String(params.currency || "YER").trim().toUpperCase().slice(0, 6) || "YER";
    }
    if (params.paymentChoice !== undefined) {
      rec.paymentChoice = {
        methodId: params.paymentChoice?.methodId ? String(params.paymentChoice.methodId).trim() : null,
        labelAr: params.paymentChoice?.labelAr ? String(params.paymentChoice.labelAr).trim().slice(0, 80) : null,
        channelType: params.paymentChoice?.channelType
          ? String(params.paymentChoice.channelType).trim().toUpperCase().slice(0, 32)
          : null,
        reference: params.paymentChoice?.reference
          ? String(params.paymentChoice.reference).trim().slice(0, 120)
          : null,
      };
    }
    if (params.stagingHint !== undefined) {
      rec.stagingHint = normalizeWalkInStagingHint(params.stagingHint);
    }
    if (params.customerName !== undefined) {
      rec.customerName = String(params.customerName || "").trim().slice(0, 120);
    }
    if (params.customerPhone !== undefined) {
      rec.customerPhone = String(params.customerPhone || "").trim().slice(0, 40);
    }
    if (params.notes !== undefined) {
      rec.notes = String(params.notes || "").trim().slice(0, 300);
    }
    if (params.activeTicketId !== undefined) {
      rec.activeTicketId = params.activeTicketId ? String(params.activeTicketId).trim() : null;
    }
    if (params.activeQueueToken !== undefined) {
      rec.activeQueueToken = params.activeQueueToken ? String(params.activeQueueToken).trim() : null;
    }
    rec.revision += 1;
    stateMutated = true;

    // Clear remoteSubmittedTicket once kiosk acknowledged it or reset to ATTRACT
    if (
      rec.remoteSubmittedTicket &&
      (effectiveClientAppliedRev >= rec.remoteSubmittedTicket.revision || rec.atmPhase === "ATTRACT")
    ) {
      rec.remoteSubmittedTicket = null;
    }
  }

  // Acknowledge delivered remote keyboard events
  const incomingAckKeySeq = Math.max(0, Math.floor(Number(params.clientAckedKeySeq) || 0));
  if (incomingAckKeySeq > rec.lastAckedKeySeq) {
    rec.lastAckedKeySeq = incomingAckKeySeq;
    rec.remoteKeyQueue = rec.remoteKeyQueue.filter((e) => e.seq > incomingAckKeySeq);
  }

  // Handle kiosk-side WebRTC 2-way intercom answer / ICE candidates
  if (params.intercomSignal && rec.intercom) {
    const ic = params.intercomSignal;
    const sessOk = !ic.sessionId || ic.sessionId === rec.intercom.sessionId;
    if (sessOk) {
      if (typeof ic.kioskAnswerSdp === "string" && ic.kioskAnswerSdp.trim()) {
        rec.intercom.kioskAnswerSdp = ic.kioskAnswerSdp.trim().slice(0, MAX_WEBRTC_SDP_LEN);
        rec.intercom.updatedAtMs = nowMs;
        notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "intercom_signal");
      }
      if (ic.kioskIceCandidates) {
        const added = sanitizeIceCandidates(ic.kioskIceCandidates);
        if (added.length > 0) {
          const existing = new Set(rec.intercom.kioskIce.map((c) => c.candidate));
          for (const c of added) {
            if (!existing.has(c.candidate) && rec.intercom.kioskIce.length < 30) {
              rec.intercom.kioskIce.push(c);
              existing.add(c.candidate);
            }
          }
          rec.intercom.updatedAtMs = nowMs;
          notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "intercom_signal");
        }
      }
    }
  }

  // Visual stream is requested IMMEDIATELY whenever authorized staff has Shadow or Takeover open (even in ATTRACT)
  const visualStreamRequested = rec.allowVisualMirror && hasAnyVisualSubscriber(rec);

  if (params.kioskPointer && (rec.shadowViewers.size > 0 || Boolean(rec.takeover))) {
    const nextPtr = sanitizePointerInput(params.kioskPointer, now, rec.kioskPointer);
    if (nextPtr) {
      rec.kioskPointer = nextPtr;
      if (!stateMutated) {
        notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "pointer_update");
      }
    }
  }

  // Zero-prompt live visual mirror ingest (strictly active ONLY while authorized staff has shadow/takeover open)
  let visualUpdated = false;
  if (params.visualMirror && typeof params.visualMirror === "object") {
    const vm = params.visualMirror;
    if (typeof vm.optIn === "boolean") {
      rec.visualFeed.optIn = vm.optIn;
      if (!vm.optIn) {
        rec.visualFeed.mode = "OFF";
        rec.visualFeed.frameDataUrl = null;
        rec.visualFeed.bytesApprox = 0;
        rec.visualFeed.webrtc = null;
      }
    } else if (visualStreamRequested && vm.frameDataUrl) {
      rec.visualFeed.optIn = true;
    }
    if ((rec.visualFeed.optIn || vm.optIn !== false) && visualStreamRequested) {
      const modeRaw = String(vm.mode || "").toUpperCase();
      if (modeRaw === "WEBRTC" || modeRaw === "CANVAS_SNAPSHOT" || modeRaw === "OFF") {
        rec.visualFeed.mode = modeRaw;
      }
      const cleanFrame = sanitizeVisualFrameDataUrl(vm.frameDataUrl);
      const incomingFrameSeq = Math.max(0, Math.floor(Number(vm.clientFrameSeq) || 0));
      const isStaleFrame = Boolean(
        sameServerSession &&
          incomingFrameSeq > 0 &&
          rec.visualFeed.lastClientFrameSeq > 0 &&
          incomingFrameSeq < rec.visualFeed.lastClientFrameSeq
      );
      if (cleanFrame && !isStaleFrame) {
        if (incomingFrameSeq > rec.visualFeed.lastClientFrameSeq) {
          rec.visualFeed.lastClientFrameSeq = incomingFrameSeq;
        }
        rec.visualFeed.frameDataUrl = cleanFrame;
        rec.visualFeed.frameWidth = Math.max(
          160,
          Math.min(1280, Math.floor(Number(vm.frameWidth) || 640))
        );
        rec.visualFeed.frameHeight = Math.max(
          120,
          Math.min(960, Math.floor(Number(vm.frameHeight) || 400))
        );
        rec.visualFeed.frameSeq += 1;
        rec.visualFeed.capturedAt = now.toISOString();
        rec.visualFeed.capturedAtMs = nowMs;
        rec.visualFeed.piiMasked = vm.piiMasked !== false;
        rec.visualFeed.bytesApprox = Math.round((cleanFrame.length * 3) / 4);
        if (rec.visualFeed.mode === "OFF") rec.visualFeed.mode = "CANVAS_SNAPSHOT";
        visualUpdated = true;
      }

      // Optional WebRTC SDP Offer + ICE candidates from kiosk
      if (vm.webrtcOfferSdp && typeof vm.webrtcOfferSdp === "string") {
        const cleanSdp = vm.webrtcOfferSdp.trim().slice(0, MAX_WEBRTC_SDP_LEN);
        const sessId =
          String(vm.webrtcSessionId || "").trim().slice(0, 64) ||
          rec.visualFeed.webrtc?.sessionId ||
          `wrtc_${crypto.randomBytes(8).toString("hex")}`;
        const primaryViewerId =
          rec.takeover?.staffUserId ||
          Array.from(rec.shadowViewers.values()).find((v) => v.visualRequested)?.userId ||
          "";
        if (primaryViewerId) {
          const sameSession = rec.visualFeed.webrtc?.sessionId === sessId;
          rec.visualFeed.webrtc = {
            sessionId: sessId,
            viewerUserId: primaryViewerId,
            kioskOfferSdp: cleanSdp,
            staffAnswerSdp: sameSession ? rec.visualFeed.webrtc?.staffAnswerSdp ?? null : null,
            kioskIce: sameSession ? rec.visualFeed.webrtc?.kioskIce ?? [] : [],
            staffIce: sameSession ? rec.visualFeed.webrtc?.staffIce ?? [] : [],
            updatedAtMs: nowMs,
          };
          rec.visualFeed.mode = "WEBRTC";
          visualUpdated = true;
        }
      }
      if (vm.webrtcIceCandidates && rec.visualFeed.webrtc) {
        const added = sanitizeIceCandidates(vm.webrtcIceCandidates);
        if (added.length > 0) {
          const existingSet = new Set(rec.visualFeed.webrtc.kioskIce.map((c) => c.candidate));
          for (const c of added) {
            if (!existingSet.has(c.candidate) && rec.visualFeed.webrtc.kioskIce.length < 30) {
              rec.visualFeed.webrtc.kioskIce.push(c);
              existingSet.add(c.candidate);
            }
          }
          rec.visualFeed.webrtc.updatedAtMs = nowMs;
          visualUpdated = true;
        }
      }
    } else if (!visualStreamRequested) {
      rec.visualFeed.frameDataUrl = null;
      rec.visualFeed.bytesApprox = 0;
      rec.visualFeed.webrtc = null;
    }
  }

  if (stateMutated) {
    notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "snapshot_update");
  } else if (visualUpdated) {
    notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "visual_frame");
  }

  const hasNewRemotePatch = rec.remotePatchRevision > effectiveClientAppliedRev;
  const hasUnseenSubmit = Boolean(
    rec.remoteSubmittedTicket && rec.remoteSubmittedTicket.revision > effectiveClientAppliedRev
  );
  // Require PII masking on visual frames whenever any read-only shadow viewer (non-takeover) is active
  const requirePiiMask = !rec.takeover || rec.shadowViewers.size > 1;

  return {
    serverSessionToken: rec.serverSessionToken,
    leaseEpoch: rec.leaseEpoch,
    clientStateSeq: rec.lastAcceptedClientSeq,
    shadowViewing: rec.shadowViewers.size > 0,
    shadowViewersCount: rec.shadowViewers.size,
    takeoverActive: Boolean(rec.takeover),
    takeoverStaffDisplay: rec.takeover?.staffDisplay ?? null,
    visualStreamRequested,
    requirePiiMask,
    maintenanceMode: rec.maintenanceMode,
    maintenanceReason: rec.maintenanceReason,
    allowVisualMirror: rec.allowVisualMirror,
    allowStaffTakeover: rec.allowStaffTakeover,
    allowKioskAi: rec.allowKioskAi,
    warehouseId: rec.warehouseId,
    warehouseName: rec.warehouse,
    remoteCommand: {
      reloadSeq: Math.max(0, Math.floor(Number(params.device.reloadCommandSeq) || 0)),
      reloadType: params.device.reloadCommandType ?? null,
      issuedAt: params.device.reloadCommandAt ?? null,
    },
    revision: rec.revision,
    remotePatchRevision: rec.remotePatchRevision,
    staffPointer: rec.takeover ? serializePointerView(rec.staffPointer, nowMs) : null,
    lockCustomerInput: Boolean(rec.takeover && rec.lockCustomerInput),
    quickBanner: rec.quickBanner
      ? {
          id: rec.quickBanner.id,
          text: rec.quickBanner.text,
          tone: rec.quickBanner.tone,
          sentBy: rec.quickBanner.sentBy,
          sentAt: rec.quickBanner.sentAt,
          expiresAt: rec.quickBanner.expiresAt,
        }
      : null,
    remoteKeyEvents: rec.takeover ? rec.remoteKeyQueue.filter((e) => e.seq > rec.lastAckedKeySeq) : [],
    intercomSignal: rec.intercom
      ? {
          sessionId: rec.intercom.sessionId,
          active: rec.intercom.active,
          staffOfferSdp: rec.intercom.staffOfferSdp,
          kioskAnswerSdp: rec.intercom.kioskAnswerSdp,
          staffIce: rec.intercom.staffIce,
          kioskIce: rec.intercom.kioskIce,
          staffDisplay: rec.intercom.staffDisplay,
        }
      : null,
    webrtcSignal:
      visualStreamRequested && rec.allowVisualMirror
        ? {
            sessionId: rec.visualFeed.webrtc?.sessionId || "",
            staffAnswerSdp: rec.visualFeed.webrtc?.staffAnswerSdp ?? null,
            staffIce: rec.visualFeed.webrtc?.staffIce ?? [],
            viewerRequested: true,
          }
        : null,
    remoteState: hasNewRemotePatch
      ? {
          atmPhase: rec.atmPhase,
          searchQuery: rec.searchQuery,
          selectedCategory: rec.selectedCategory,
          cartLines: rec.cartLines,
          paymentChoice: rec.paymentChoice,
          stagingHint: rec.stagingHint,
          customerName: rec.customerName,
          customerPhone: rec.customerPhone,
          notes: rec.notes,
        }
      : null,
    remoteSubmittedTicket: hasUnseenSubmit ? rec.remoteSubmittedTicket : null,
  };
}

/**
 * Lists all ACTIVE paired kiosk devices for the active tenant merged with live session telemetry.
 * Strictly isolated by `tenantSlug` and returns masked PII for read-only views.
 */
export async function listTenantLiveKioskTiles(params: {
  tenantSlug: string;
  viewerUserId: string | null;
}): Promise<PublicKioskLiveTileView[]> {
  const slug = params.tenantSlug.trim().toLowerCase() || "default";
  const [devices, defaultWh] = await Promise.all([
    listKioskDevices(slug),
    prisma.warehouse.findFirst({ orderBy: { isDefault: "desc" }, select: { nameAr: true } }).catch(() => null),
  ]);
  const activeDevices = devices.filter((d) => d.status === "ACTIVE");
  const defaultWarehouseName = defaultWh?.nameAr || "المستودع الرئيسي";
  const store = getStore();

  return activeDevices.map((d) => {
    const key = sessionKey(slug, d.deviceId);
    let rec = store.sessions.get(key);
    if (!rec) {
      const seenMs = new Date(d.lastSeenAt).getTime();
      const safeSeenMs = Number.isFinite(seenMs) ? seenMs : 0;
      rec = {
        serverSessionToken: "idle",
        tenantSlug: slug,
        deviceId: d.deviceId,
        deviceLabel: d.label,
        screenMode: d.screenMode,
        branch: d.branchName || "الفرع الرئيسي",
        warehouseId: d.warehouseId ?? null,
        warehouse: d.warehouseName || defaultWarehouseName,
        maintenanceMode: d.maintenanceMode,
        maintenanceReason: d.maintenanceReason,
        allowVisualMirror: d.allowVisualMirror,
        allowStaffTakeover: d.allowStaffTakeover,
        allowKioskAi: d.allowKioskAi,
        aiEscalation: null,
        health: null,
        atmPhase: "ATTRACT",
        activeStep: "catalog",
        searchQuery: "",
        selectedCategory: "ALL",
        cartLines: [],
        cartTotal: 0,
        currency: "YER",
        paymentChoice: { methodId: null, labelAr: null, channelType: null, reference: null },
        stagingHint: "COUNTER_PICKUP",
        customerName: "",
        customerPhone: "",
        notes: "",
        activeTicketId: null,
        activeQueueToken: null,
        lastInteractionAt: d.lastSeenAt,
        lastInteractionMs: safeSeenMs,
        lastHeartbeatAt: d.lastSeenAt,
        lastHeartbeatMs: safeSeenMs,
        revision: 0,
        leaseEpoch: 0,
        remotePatchRevision: 0,
        lastAcceptedClientSeq: 0,
        remoteSubmittedTicket: null,
        takeover: null,
        lockCustomerInput: false,
        quickBanner: null,
        remoteKeySeq: 0,
        remoteKeyQueue: [],
        lastAckedKeySeq: 0,
        intercom: null,
        shadowViewers: new Map(),
        kioskPointer: null,
        staffPointer: null,
        visualFeed: createEmptyVisualFeed(),
      };
    } else {
      rec.deviceLabel = d.label;
      rec.screenMode = d.screenMode;
      rec.maintenanceMode = d.maintenanceMode;
      rec.maintenanceReason = d.maintenanceReason;
      rec.allowVisualMirror = d.allowVisualMirror;
      rec.allowStaffTakeover = d.allowStaffTakeover;
      rec.allowKioskAi = d.allowKioskAi;
      rec.warehouseId = d.warehouseId ?? null;
      rec.warehouse = d.warehouseName || rec.warehouse || defaultWarehouseName;
      if (d.branchName) rec.branch = d.branchName;
    }
    return serializeLiveTileForStaff(rec, params.viewerUserId);
  });
}

async function assertTenantActiveKioskDevice(tenantSlug: string, deviceId: string) {
  const slug = tenantSlug.trim().toLowerCase() || "default";
  const devices = await listKioskDevices(slug);
  const found = devices.find((d) => d.deviceId === deviceId && d.status === "ACTIVE");
  if (!found) {
    throw new Error("KIOSK_DEVICE_NOT_FOUND: جهاز الكشك غير موجود أو غير نشط ضمن نطاق هذه المنشأة.");
  }
  return found;
}

/**
 * Registers or refreshes read-only shadow viewer presence (`KIOSK_SHADOW_OPEN` audit on first open).
 */
export async function openOrHeartbeatKioskShadow(params: {
  tenantSlug: string;
  deviceId: string;
  isInitialOpen: boolean;
  visualRequested?: boolean;
  actor: WalkInActor;
}): Promise<PublicKioskLiveTileView> {
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });
  const nowMs = Date.now();
  pruneExpiredState(rec, nowMs);

  const viewerKey = params.actor.userId || params.actor.userDisplay;
  const existingViewer = rec.shadowViewers.get(viewerKey);
  const wasAlreadyViewing = Boolean(existingViewer);
  const nextVisualRequested =
    params.visualRequested !== undefined
      ? Boolean(params.visualRequested)
      : existingViewer?.visualRequested ?? true;
  rec.shadowViewers.set(viewerKey, {
    userId: viewerKey,
    userDisplay: params.actor.userDisplay,
    expiresAtMs: nowMs + SHADOW_VIEWER_TTL_MS,
    visualRequested: nextVisualRequested,
  });

  if (params.isInitialOpen || !wasAlreadyViewing) {
    await prisma.$transaction((tx) =>
      appendAuditLogTx(tx, {
        ...params.actor,
        actionType: "KIOSK_SHADOW_OPEN",
        entityReference: `KioskDevice:${device.deviceId}`,
        details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] فتح عرض المراقبة المباشر (Shadow View) لشاشة الكشك (${device.label})`,
      })
    );
    notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "snapshot_update");
  }

  return serializeLiveTileForStaff(rec, params.actor.userId ?? null);
}

export async function closeKioskShadow(params: {
  tenantSlug: string;
  deviceId: string;
  actor: WalkInActor;
}) {
  const key = sessionKey(params.tenantSlug, params.deviceId);
  const rec = getStore().sessions.get(key);
  if (!rec) return;
  const viewerKey = params.actor.userId || params.actor.userDisplay;
  rec.shadowViewers.delete(viewerKey);
  if (rec.visualFeed.webrtc?.viewerUserId === viewerKey) {
    rec.visualFeed.webrtc = null;
  }
  pruneExpiredState(rec, Date.now());
  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "snapshot_update");
}

/**
 * Acquires a short-lived optimistic co-edit takeover lease (`sessionLeaseId`).
 * Throws `KioskLeaseConflictError` (`409 LEASE_HELD`) if another staff member holds a non-expired lease.
 */
export async function acquireKioskTakeoverLease(params: {
  tenantSlug: string;
  deviceId: string;
  ttlSec?: number;
  actor: WalkInActor;
}): Promise<{
  sessionLeaseId: string;
  leaseEpoch: number;
  expiresAt: string;
  tile: PublicKioskLiveTileView;
}> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED: يتطلب التحكم بجلسة الكشك مستخدماً مصادقاً عليه.");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  if (!device.allowStaffTakeover) {
    throw new Error(
      "KIOSK_TAKEOVER_DISABLED: التحكم ومساعدة العميل عن بُعد معطّلة بسياسة هذه الشاشة."
    );
  }
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
    warehouseId: device.warehouseId,
    warehouse: device.warehouseName ?? undefined,
    maintenanceMode: device.maintenanceMode,
    maintenanceReason: device.maintenanceReason,
    allowVisualMirror: device.allowVisualMirror,
    allowStaffTakeover: device.allowStaffTakeover,
  });

  const now = new Date();
  const nowMs = now.getTime();
  pruneExpiredState(rec, nowMs);

  const ttlSec = Math.min(
    MAX_TAKEOVER_LEASE_TTL_SEC,
    Math.max(MIN_TAKEOVER_LEASE_TTL_SEC, Math.floor(Number(params.ttlSec) || DEFAULT_TAKEOVER_LEASE_TTL_SEC))
  );
  const expiresAtMs = nowMs + ttlSec * 1000;
  const expiresAt = new Date(expiresAtMs).toISOString();

  if (rec.takeover && rec.takeover.staffUserId !== params.actor.userId) {
    throw new KioskLeaseConflictError(
      `LEASE_HELD: الجلسة قيد المساعدة حالياً من قبل الموظف (${rec.takeover.staffDisplay}) حتى ${rec.takeover.expiresAt}.`,
      rec.takeover.staffDisplay,
      rec.takeover.expiresAt
    );
  }

  const isRenewal = Boolean(rec.takeover && rec.takeover.staffUserId === params.actor.userId);
  const sessionLeaseId = isRenewal
    ? rec.takeover!.sessionLeaseId
    : `klease_${crypto.randomBytes(12).toString("hex")}`;
  if (!isRenewal) {
    rec.leaseEpoch += 1;
    rec.revision += 1;
  }

  rec.takeover = {
    sessionLeaseId,
    staffUserId: params.actor.userId,
    staffDisplay: params.actor.userDisplay,
    staffRole: params.actor.userRole,
    acquiredAt: isRenewal ? rec.takeover!.acquiredAt : now.toISOString(),
    expiresAt,
    expiresAtMs,
    hasStaffCartPatch: isRenewal ? rec.takeover!.hasStaffCartPatch : false,
  };
  // Ensure takeover owner is also registered as active shadow viewer so visual feed stays active
  rec.shadowViewers.set(params.actor.userId, {
    userId: params.actor.userId,
    userDisplay: params.actor.userDisplay,
    expiresAtMs: nowMs + SHADOW_VIEWER_TTL_MS,
    visualRequested: true,
  });
  rec.atmPhase = "ACTIVE";
  rec.aiEscalation = null;
  rec.lastInteractionAt = now.toISOString();
  rec.lastInteractionMs = nowMs;

  if (!isRenewal) {
    await prisma.$transaction((tx) =>
      appendAuditLogTx(tx, {
        ...params.actor,
        actionType: "KIOSK_TAKEOVER_START",
        entityReference: `KioskDevice:${device.deviceId}`,
        details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] [lease:${sessionLeaseId}] بدء التحكم ومساعدة العميل على شاشة الكشك (${device.label}) لمدة ${ttlSec} ثانية`,
      })
    );
  }

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "lease_changed");
  return {
    sessionLeaseId,
    leaseEpoch: rec.leaseEpoch,
    expiresAt,
    tile: serializeLiveTileForStaff(rec, params.actor.userId),
  };
}

function assertHeldLeaseOrThrow(
  rec: StoredLiveKioskSession,
  sessionLeaseId: string,
  staffUserId: string,
  expectedLeaseEpoch?: number | null
) {
  const nowMs = Date.now();
  pruneExpiredState(rec, nowMs);
  if (!rec.takeover) {
    throw new KioskLeaseConflictError(
      "LEASE_HELD: انتهت مهلة جلسة التحكم أو تم تحريرها — يرجى إعادة الاستحواذ على التحكم.",
      null,
      null
    );
  }
  if (
    rec.takeover.sessionLeaseId !== sessionLeaseId ||
    rec.takeover.staffUserId !== staffUserId ||
    (expectedLeaseEpoch !== undefined &&
      expectedLeaseEpoch !== null &&
      Number.isFinite(expectedLeaseEpoch) &&
      expectedLeaseEpoch > 0 &&
      rec.leaseEpoch !== expectedLeaseEpoch)
  ) {
    throw new KioskLeaseConflictError(
      `LEASE_HELD: التحكم بهذه الشاشة مملوك حالياً للموظف (${rec.takeover.staffDisplay}).`,
      rec.takeover.staffDisplay,
      rec.takeover.expiresAt
    );
  }
}

export async function heartbeatKioskTakeoverLease(params: {
  tenantSlug: string;
  deviceId: string;
  sessionLeaseId: string;
  expectedLeaseEpoch?: number | null;
  ttlSec?: number;
  actor: WalkInActor;
}): Promise<{
  sessionLeaseId: string;
  leaseEpoch: number;
  expiresAt: string;
  tile: PublicKioskLiveTileView;
}> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  // Jitter tolerance: allow a 3s grace window for the SAME lease holder renewing before expiry
  const nowMs = Date.now();
  if (
    rec.takeover &&
    rec.takeover.sessionLeaseId === params.sessionLeaseId &&
    rec.takeover.staffUserId === params.actor.userId &&
    rec.takeover.expiresAtMs <= nowMs &&
    nowMs - rec.takeover.expiresAtMs <= 3000
  ) {
    rec.takeover.expiresAtMs = nowMs + 5000;
  }

  assertHeldLeaseOrThrow(rec, params.sessionLeaseId, params.actor.userId, params.expectedLeaseEpoch);
  const ttlSec = Math.min(
    MAX_TAKEOVER_LEASE_TTL_SEC,
    Math.max(MIN_TAKEOVER_LEASE_TTL_SEC, Math.floor(Number(params.ttlSec) || DEFAULT_TAKEOVER_LEASE_TTL_SEC))
  );
  rec.takeover!.expiresAtMs = nowMs + ttlSec * 1000;
  rec.takeover!.expiresAt = new Date(rec.takeover!.expiresAtMs).toISOString();
  // Keep shadow viewer entry alive alongside takeover heartbeat
  const existingViewer = rec.shadowViewers.get(params.actor.userId);
  rec.shadowViewers.set(params.actor.userId, {
    userId: params.actor.userId,
    userDisplay: params.actor.userDisplay,
    expiresAtMs: nowMs + SHADOW_VIEWER_TTL_MS,
    visualRequested: existingViewer?.visualRequested ?? true,
  });

  return {
    sessionLeaseId: rec.takeover!.sessionLeaseId,
    leaseEpoch: rec.leaseEpoch,
    expiresAt: rec.takeover!.expiresAt,
    tile: serializeLiveTileForStaff(rec, params.actor.userId),
  };
}

/**
 * Applies a staff co-edit patch to the live kiosk session while verifying optimistic `sessionLeaseId`.
 * Preserves immutable catalog `unitPrice` and computes `AMOUNT`-derived quantities cleanly.
 */
export async function applyKioskTakeoverPatch(params: {
  tenantSlug: string;
  deviceId: string;
  sessionLeaseId: string;
  expectedLeaseEpoch?: number | null;
  searchQuery?: string;
  selectedCategory?: string;
  cartLines?: unknown;
  paymentChoice?: KioskLivePaymentChoice;
  stagingHint?: string;
  customerName?: string;
  customerPhone?: string;
  notes?: string;
  actor: WalkInActor;
}): Promise<PublicKioskLiveTileView> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  assertHeldLeaseOrThrow(rec, params.sessionLeaseId, params.actor.userId, params.expectedLeaseEpoch);

  const now = new Date();
  const nowMs = now.getTime();
  // Auto-extend lease and shadow presence on active edit
  rec.takeover!.expiresAtMs = Math.max(
    rec.takeover!.expiresAtMs,
    nowMs + DEFAULT_TAKEOVER_LEASE_TTL_SEC * 1000
  );
  rec.takeover!.expiresAt = new Date(rec.takeover!.expiresAtMs).toISOString();
  const existingViewer = rec.shadowViewers.get(params.actor.userId);
  rec.shadowViewers.set(params.actor.userId, {
    userId: params.actor.userId,
    userDisplay: params.actor.userDisplay,
    expiresAtMs: nowMs + SHADOW_VIEWER_TTL_MS,
    visualRequested: existingViewer?.visualRequested ?? true,
  });

  if (params.searchQuery !== undefined) {
    rec.searchQuery = String(params.searchQuery || "").trim().slice(0, 120);
  }
  if (params.selectedCategory !== undefined) {
    rec.selectedCategory = String(params.selectedCategory || "ALL").trim().slice(0, 80) || "ALL";
  }
  if (params.cartLines !== undefined) {
    const { lines, total } = sanitizeCartLines(params.cartLines);
    // Commercial safeguard: verify catalog minSellPrice and stock availability on remote edits
    const catalogIds = Array.from(
      new Set(lines.map((l) => l.itemId).filter((id): id is string => Boolean(id)))
    );
    if (catalogIds.length > 0) {
      const [settings, dbItems, buckets] = await Promise.all([
        prisma.systemSettings.findUnique({ where: { id: "default" }, select: { negativeStockPolicy: true } }).catch(() => null),
        prisma.inventoryItem.findMany({
          where: { id: { in: catalogIds } },
          select: { id: true, itemType: true, minSellPrice: true, nameAr: true },
        }),
        prisma.stockBalance.findMany({
          where: {
            itemId: { in: catalogIds },
            ...(device.warehouseId ? { warehouseId: device.warehouseId } : {}),
          },
          select: { itemId: true, availableBaseQty: true },
        }),
      ]);
      const dbById = new Map(dbItems.map((it) => [it.id, it]));
      const availById = new Map<string, number>();
      for (const b of buckets) {
        availById.set(b.itemId, (availById.get(b.itemId) || 0) + Number(b.availableBaseQty || 0));
      }
      const reqBaseById = new Map<string, number>();
      for (const line of lines) {
        if (!line.itemId) continue;
        const dbItem = dbById.get(line.itemId);
        if (!dbItem) continue;
        const minP = Number(dbItem.minSellPrice || 0);
        if (minP > 0 && line.unitPrice > 0) {
          const unitPriceBase = line.unitPrice / Math.max(0.0001, line.factorToBase || 1);
          if (unitPriceBase + 0.01 < minP) {
            throw new Error(
              `BELOW_MIN_SELL_PRICE: سعر الصنف (${dbItem.nameAr}) أقل من الحد الأدنى المسموح للبيع.`
            );
          }
        }
        if (dbItem.itemType === "STOCKABLE") {
          reqBaseById.set(
            line.itemId,
            (reqBaseById.get(line.itemId) || 0) + line.quantity * Math.max(0.0001, line.factorToBase || 1)
          );
        }
      }
      if (settings?.negativeStockPolicy === "BLOCK") {
        for (const [itemId, reqBase] of reqBaseById.entries()) {
          const avail = availById.get(itemId);
          if (avail !== undefined && reqBase > avail + 0.0001) {
            const dbItem = dbById.get(itemId);
            throw new Error(
              `INSUFFICIENT_AVAILABLE_STOCK: الرصيد المتاح للصنف (${dbItem?.nameAr || itemId}) لا يكفي للكمية المطلوبة.`
            );
          }
        }
      }
    }
    rec.cartLines = lines;
    rec.cartTotal = total;
    rec.activeStep = lines.length > 0 ? (rec.paymentChoice.methodId ? "checkout" : "cart") : "catalog";
    rec.takeover!.hasStaffCartPatch = true;
  }
  if (params.paymentChoice !== undefined) {
    rec.paymentChoice = {
      methodId: params.paymentChoice.methodId ? String(params.paymentChoice.methodId).trim() : null,
      labelAr: params.paymentChoice.labelAr ? String(params.paymentChoice.labelAr).trim().slice(0, 80) : null,
      channelType: params.paymentChoice.channelType
        ? String(params.paymentChoice.channelType).trim().toUpperCase().slice(0, 32)
        : null,
      reference: params.paymentChoice.reference
        ? String(params.paymentChoice.reference).trim().slice(0, 120)
        : null,
    };
    if (rec.cartLines.length > 0 && rec.paymentChoice.methodId) {
      rec.activeStep = "checkout";
    }
  }
  if (params.stagingHint !== undefined) {
    rec.stagingHint = normalizeWalkInStagingHint(params.stagingHint);
  }
  if (params.customerName !== undefined) {
    rec.customerName = String(params.customerName || "").trim().slice(0, 120);
  }
  if (params.customerPhone !== undefined) {
    rec.customerPhone = String(params.customerPhone || "").trim().slice(0, 40);
  }
  if (params.notes !== undefined) {
    rec.notes = String(params.notes || "").trim().slice(0, 300);
  }

  rec.atmPhase = "ACTIVE";
  rec.aiEscalation = null;
  rec.lastInteractionAt = now.toISOString();
  rec.lastInteractionMs = nowMs;
  rec.revision += 1;
  rec.remotePatchRevision = rec.revision;

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "snapshot_update");
  return serializeLiveTileForStaff(rec, params.actor.userId);
}

/**
 * Releases an active takeover lease and writes `KIOSK_TAKEOVER_END` to `ImmutableAuditLog`.
 */
export async function releaseKioskTakeoverLease(params: {
  tenantSlug: string;
  deviceId: string;
  sessionLeaseId?: string | null;
  reason?: string;
  actor: WalkInActor;
}): Promise<{ released: boolean; tile: PublicKioskLiveTileView }> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  const nowMs = Date.now();
  pruneExpiredState(rec, nowMs);

  if (!rec.takeover) {
    return { released: false, tile: serializeLiveTileForStaff(rec, params.actor.userId) };
  }

  const isOwner = rec.takeover.staffUserId === params.actor.userId;
  const leaseMatches =
    !params.sessionLeaseId || rec.takeover.sessionLeaseId === params.sessionLeaseId;
  const isSuperAdminForce = params.actor.userRole === "SUPER_ADMIN" && !params.sessionLeaseId;

  if ((!isOwner || !leaseMatches) && !isSuperAdminForce) {
    throw new KioskLeaseConflictError(
      `LEASE_HELD: لا يمكن إنهاء تحكم الموظف (${rec.takeover.staffDisplay}).`,
      rec.takeover.staffDisplay,
      rec.takeover.expiresAt
    );
  }

  const endedLeaseId = rec.takeover.sessionLeaseId;
  rec.takeover = null;
  rec.lockCustomerInput = false;
  rec.remoteKeyQueue = [];
  rec.intercom = null;
  rec.staffPointer = null;
  rec.leaseEpoch += 1;
  rec.revision += 1;
  pruneExpiredState(rec, nowMs);

  await prisma.$transaction((tx) =>
    appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_TAKEOVER_END",
      entityReference: `KioskDevice:${device.deviceId}`,
      details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] [lease:${endedLeaseId}] إنهاء التحكم بجلسة الكشك (${device.label})${params.reason ? ` — ${params.reason}` : ""}`,
    })
  );

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "lease_changed");
  return { released: true, tile: serializeLiveTileForStaff(rec, params.actor.userId) };
}

/**
 * Streams normalized staff co-pilot cursor coordinates, scroll offset, and click ripples
 * to the live kiosk screen. Strictly requires holding the active optimistic takeover lease (`409 LEASE_HELD`).
 */
export async function updateKioskTakeoverPointer(params: {
  tenantSlug: string;
  deviceId: string;
  sessionLeaseId: string;
  expectedLeaseEpoch?: number | null;
  pointer: {
    pointerSeq?: number;
    xRatio: number;
    yRatio: number;
    scrollYRatio?: number;
    scrollTopPx?: number;
    viewportWidth?: number;
    viewportHeight?: number;
    visible?: boolean;
    clickRipple?: { seq?: number; xRatio?: number; yRatio?: number } | null;
  };
  actor: WalkInActor;
}): Promise<{ staffPointer: PublicKioskPointerView | null }> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  assertHeldLeaseOrThrow(rec, params.sessionLeaseId, params.actor.userId, params.expectedLeaseEpoch);

  const now = new Date();
  const nowMs = now.getTime();
  // Keep lease and viewer presence alive while actively guiding with pointer
  rec.takeover!.expiresAtMs = Math.max(
    rec.takeover!.expiresAtMs,
    nowMs + DEFAULT_TAKEOVER_LEASE_TTL_SEC * 1000
  );
  rec.takeover!.expiresAt = new Date(rec.takeover!.expiresAtMs).toISOString();
  const existingViewer = rec.shadowViewers.get(params.actor.userId);
  rec.shadowViewers.set(params.actor.userId, {
    userId: params.actor.userId,
    userDisplay: params.actor.userDisplay,
    expiresAtMs: nowMs + SHADOW_VIEWER_TTL_MS,
    visualRequested: existingViewer?.visualRequested ?? true,
  });

  const sanitized = sanitizePointerInput(params.pointer, now, rec.staffPointer);
  if (sanitized) {
    rec.staffPointer = {
      ...sanitized,
      staffUserId: params.actor.userId,
      staffDisplay: params.actor.userDisplay,
    };
    notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "pointer_update");
  }
  return { staffPointer: serializePointerView(rec.staffPointer, nowMs) };
}

/**
 * Relays staff-side visual mirror toggle & WebRTC SDP Answer / ICE candidates (tenant-isolated, RBAC-gated).
 * Writes tamper-evident `KIOSK_VISUAL_MIRROR_START` / `KIOSK_VISUAL_MIRROR_STOP` audit entries when toggled.
 */
export async function relayKioskVisualSignal(params: {
  tenantSlug: string;
  deviceId: string;
  visualRequested?: boolean;
  webrtcSessionId?: string | null;
  staffAnswerSdp?: string | null;
  staffIceCandidates?: unknown;
  resetWebrtc?: boolean;
  actor: WalkInActor;
}): Promise<PublicKioskLiveTileView> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  if (!device.allowVisualMirror && params.visualRequested !== false) {
    throw new Error(
      "KIOSK_VISUAL_MIRROR_DISABLED: البث المرئي المباشر معطّل بسياسة هذه الشاشة."
    );
  }
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
    allowVisualMirror: device.allowVisualMirror,
    allowStaffTakeover: device.allowStaffTakeover,
  });

  const nowMs = Date.now();
  pruneExpiredState(rec, nowMs);

  const viewerKey = params.actor.userId;
  const existingViewer = rec.shadowViewers.get(viewerKey);
  const prevRequested = existingViewer?.visualRequested ?? false;
  const nextRequested = !device.allowVisualMirror
    ? false
    : params.visualRequested !== undefined
      ? Boolean(params.visualRequested)
      : prevRequested || true;

  rec.shadowViewers.set(viewerKey, {
    userId: viewerKey,
    userDisplay: params.actor.userDisplay,
    expiresAtMs: nowMs + SHADOW_VIEWER_TTL_MS,
    visualRequested: nextRequested,
  });

  if (params.visualRequested !== undefined && params.visualRequested !== prevRequested) {
    await prisma.$transaction((tx) =>
      appendAuditLogTx(tx, {
        ...params.actor,
        actionType: nextRequested ? "KIOSK_VISUAL_MIRROR_START" : "KIOSK_VISUAL_MIRROR_STOP",
        entityReference: `KioskDevice:${device.deviceId}`,
        details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] ${
          nextRequested ? "تشغيل" : "إيقاف"
        } البث المرئي المباشر لشاشة الكشك (${device.label})`,
      })
    );
  }

  if (params.resetWebrtc) {
    rec.visualFeed.webrtc = null;
  } else if (rec.visualFeed.webrtc) {
    const sessMatches =
      !params.webrtcSessionId || rec.visualFeed.webrtc.sessionId === params.webrtcSessionId;
    if (sessMatches && rec.visualFeed.webrtc.viewerUserId === viewerKey) {
      if (params.staffAnswerSdp && typeof params.staffAnswerSdp === "string") {
        rec.visualFeed.webrtc.staffAnswerSdp = params.staffAnswerSdp
          .trim()
          .slice(0, MAX_WEBRTC_SDP_LEN);
        rec.visualFeed.webrtc.updatedAtMs = nowMs;
      }
      if (params.staffIceCandidates) {
        const added = sanitizeIceCandidates(params.staffIceCandidates);
        const existingSet = new Set(rec.visualFeed.webrtc.staffIce.map((c) => c.candidate));
        for (const c of added) {
          if (!existingSet.has(c.candidate) && rec.visualFeed.webrtc.staffIce.length < 30) {
            rec.visualFeed.webrtc.staffIce.push(c);
            existingSet.add(c.candidate);
          }
        }
        rec.visualFeed.webrtc.updatedAtMs = nowMs;
      }
    }
  }

  if (!hasAnyVisualSubscriber(rec)) {
    rec.visualFeed.frameDataUrl = null;
    rec.visualFeed.bytesApprox = 0;
    rec.visualFeed.webrtc = null;
  }

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "webrtc_signal");
  return serializeLiveTileForStaff(rec, viewerKey);
}

/**
 * Submits the mirrored kiosk cart on behalf of the customer while holding the takeover lease.
 * Reuses `submitStaffAssistedGoodsRegistration`, enforces catalog `unitPrice`, `AMOUNT` divisibility/step
 * guards, and `StockBucket.availableBaseQty`, and logs `KIOSK_TAKEOVER_SUBMIT` + `KIOSK_TAKEOVER_END`.
 */
export async function submitKioskTakeoverOrder(params: {
  tenantSlug: string;
  deviceId: string;
  sessionLeaseId: string;
  expectedLeaseEpoch?: number | null;
  actor: WalkInActor;
}): Promise<{ ticket: WalkInGateTicketView; tile: PublicKioskLiveTileView }> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  assertHeldLeaseOrThrow(rec, params.sessionLeaseId, params.actor.userId, params.expectedLeaseEpoch);
  if (rec.cartLines.length === 0) {
    throw new Error("EMPTY_KIOSK_CART: السلة فارغة — أضف صنفاً واحداً على الأقل قبل الإرسال.");
  }

  const ticket = await submitStaffAssistedGoodsRegistration({
    tenantSlug: rec.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
    ticketId: rec.activeTicketId,
    customerName: rec.customerName || null,
    customerPhone: rec.customerPhone || null,
    stagingHint: rec.stagingHint,
    preferredPaymentMethodId: rec.paymentChoice.methodId,
    paymentReference: rec.paymentChoice.reference,
    notes: rec.notes || undefined,
    actor: params.actor,
    items: rec.cartLines.map((l) => ({
      itemId: l.itemId,
      description: l.description,
      unitId: l.unitId ?? null,
      unitCode: l.unitCode,
      unitLabel: l.unitLabel,
      customUnitLabel: l.unitCode === "OTHER" ? l.customUnitLabel || l.unitLabel : null,
      factorToBase: l.factorToBase,
      pricingMode: l.pricingMode,
      requestedAmount: l.requestedAmount,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      isUnlistedCustom: l.isUnlistedCustom,
      notes: l.notes || null,
    })),
  });

  const endedLeaseId = rec.takeover!.sessionLeaseId;
  rec.revision += 1;
  rec.remotePatchRevision = rec.revision;
  rec.activeStep = "receipt";
  rec.activeTicketId = ticket.id;
  rec.activeQueueToken = ticket.queueToken;
  rec.remoteSubmittedTicket = {
    id: ticket.id,
    requestNumber: ticket.requestNumber,
    queueToken: ticket.queueToken,
    revision: rec.revision,
  };
  // Automatically terminate active stream, release takeover lease, clear touch-lock, and reset cart state
  rec.cartLines = [];
  rec.cartTotal = 0;
  rec.searchQuery = "";
  rec.customerName = "";
  rec.customerPhone = "";
  rec.notes = "";
  rec.takeover = null;
  rec.lockCustomerInput = false;
  rec.remoteKeyQueue = [];
  rec.intercom = null;
  rec.staffPointer = null;
  rec.visualFeed.frameDataUrl = null;
  rec.visualFeed.bytesApprox = 0;
  rec.visualFeed.webrtc = null;
  rec.leaseEpoch += 1;

  await prisma.$transaction(async (tx) => {
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_TAKEOVER_SUBMIT",
      entityReference: ticket.requestNumber,
      details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] [lease:${endedLeaseId}] إرسال طلب الكشك (${ticket.queueToken}) عبر التحكم عن بُعد (${ticket.lines.length} أصناف، الإجمالي التقديري: ${ticket.totalEstimated} ${ticket.currency})`,
    });
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_TAKEOVER_END",
      entityReference: `KioskDevice:${device.deviceId}`,
      details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] [lease:${endedLeaseId}] إنهاء التحكم تلقائياً بعد إرسال الطلب (${ticket.queueToken})`,
    });
  });

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "takeover_submitted");
  return {
    ticket,
    tile: serializeLiveTileForStaff(rec, params.actor.userId),
  };
}

/**
 * Clones a live kiosk session directly into a tenant-scoped Direct Sales DRAFT `SalesInvoice`
 * via `saveDraftSalesInvoice`, preserving immutable catalog `unitPrice` and `AMOUNT`-derived quantities.
 * Zero JournalEntry posted until the cashier settles the invoice in DirectSalesInvoiceComposer.
 */
export async function cloneLiveKioskToDirectSalesDraft(params: {
  tenantSlug: string;
  deviceId: string;
  warehouseId?: string | null;
  softHoldEnabled?: boolean;
  actor: WalkInActor;
}): Promise<{ draft: DirectSalesDraftSummary; tile: PublicKioskLiveTileView }> {
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  if (rec.cartLines.length === 0) {
    throw new Error("EMPTY_KIOSK_CART: لا توجد أصناف في سلة شاشة الكشك لنسخها إلى البيع المباشر.");
  }

  const effectiveWarehouseId = params.warehouseId ?? device.warehouseId ?? null;
  const draft = await saveDraftSalesInvoice({
    tenantSlug: rec.tenantSlug,
    ticketId: `kiosk-clone-${device.deviceId}-${Date.now()}`,
    ticketLabel: `نسخ كشك: ${device.label}${rec.customerName ? ` — ${rec.customerName}` : ""}`,
    buyerMode: "WALKIN_CASH",
    walkInBuyerName: rec.customerName || "",
    walkInBuyerPhone: rec.customerPhone || "",
    warehouseId: effectiveWarehouseId,
    fulfillmentMode:
      rec.stagingHint === "WAREHOUSE_STAGING"
        ? "QUEUE_OUTBOUND_PICK"
        : "DIRECT_COUNTER_DISPATCH",
    settlementMode: "CASH",
    preferredPaymentMethodId: rec.paymentChoice.methodId,
    preferredPaymentMethodLabelAr: rec.paymentChoice.labelAr,
    preferredPaymentMethodChannelType: rec.paymentChoice.channelType,
    paymentReference: rec.paymentChoice.reference,
    currency: rec.currency || "YER",
    notes: `منسوخ مباشرة من شاشة الكشك (${device.label} / ${device.deviceId})${rec.notes ? ` — ${rec.notes}` : ""}`,
    softHoldEnabled: Boolean(params.softHoldEnabled),
    items: rec.cartLines.map((l) => ({
      itemId: l.itemId,
      sku: l.sku,
      description: l.description,
      unitId: l.unitId ?? null,
      unitCode: l.unitCode,
      unitLabel: l.unitLabel,
      customUnitLabel: l.unitCode === "OTHER" ? l.customUnitLabel || l.unitLabel : "",
      factorToBase: l.factorToBase,
      pricingMode: l.pricingMode,
      requestedAmount: l.requestedAmount,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      warehouseId: effectiveWarehouseId,
    })),
    actor: params.actor,
  });

  return {
    draft,
    tile: serializeLiveTileForStaff(rec, params.actor.userId ?? null),
  };
}

/**
 * Toggles exclusive customer touch-lock (`lockCustomerInput`) during an active staff takeover lease.
 * Writes `KIOSK_TOUCH_LOCK_TOGGLE` to `ImmutableAuditLog`.
 */
export async function setKioskCustomerTouchLock(params: {
  tenantSlug: string;
  deviceId: string;
  sessionLeaseId: string;
  expectedLeaseEpoch?: number | null;
  locked: boolean;
  actor: WalkInActor;
}): Promise<{ lockCustomerInput: boolean; tile: PublicKioskLiveTileView }> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  assertHeldLeaseOrThrow(rec, params.sessionLeaseId, params.actor.userId, params.expectedLeaseEpoch);
  rec.lockCustomerInput = Boolean(params.locked);
  rec.revision += 1;

  await prisma.$transaction((tx) =>
    appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_TOUCH_LOCK_TOGGLE",
      entityReference: `KioskDevice:${device.deviceId}`,
      details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] [lease:${params.sessionLeaseId}] ${
        rec.lockCustomerInput ? "تفعيل" : "إلغاء"
      } قفل لمس العميل مؤقتاً أثناء مساعدة الموظف`,
    })
  );

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "snapshot_update");
  return {
    lockCustomerInput: rec.lockCustomerInput,
    tile: serializeLiveTileForStaff(rec, params.actor.userId),
  };
}

/**
 * Enqueues a remote keyboard or barcode event for live injection on the paired kiosk terminal.
 */
export async function enqueueKioskRemoteKeyEvent(params: {
  tenantSlug: string;
  deviceId: string;
  sessionLeaseId: string;
  expectedLeaseEpoch?: number | null;
  key: string;
  text?: string;
  target?: "active" | "search" | "barcode";
  replace?: boolean;
  submit?: boolean;
  actor: WalkInActor;
}): Promise<{ event: KioskRemoteKeyEvent; remoteKeySeq: number }> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  assertHeldLeaseOrThrow(rec, params.sessionLeaseId, params.actor.userId, params.expectedLeaseEpoch);

  const cleanKey = String(params.key || "").slice(0, 32) || "Text";
  const cleanText =
    params.text !== undefined ? String(params.text).slice(0, 160) : undefined;
  const target: KioskRemoteKeyEvent["target"] =
    params.target === "search" || params.target === "barcode" ? params.target : "active";

  rec.remoteKeySeq += 1;
  const event: KioskRemoteKeyEvent = {
    seq: rec.remoteKeySeq,
    key: cleanKey,
    ...(cleanText !== undefined ? { text: cleanText } : {}),
    target,
    ...(params.replace ? { replace: true } : {}),
    ...(params.submit ? { submit: true } : {}),
    at: new Date().toISOString(),
  };
  rec.remoteKeyQueue.push(event);
  if (rec.remoteKeyQueue.length > MAX_REMOTE_KEY_QUEUE) {
    rec.remoteKeyQueue = rec.remoteKeyQueue.slice(-MAX_REMOTE_KEY_QUEUE);
  }

  // Mirror direct search/barcode replacements into server searchQuery immediately
  if ((target === "search" || target === "barcode") && params.replace && cleanText !== undefined) {
    rec.searchQuery = cleanText.trim().slice(0, 120);
    rec.atmPhase = "ACTIVE";
    rec.revision += 1;
  }

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "remote_key");
  return { event, remoteKeySeq: rec.remoteKeySeq };
}

/**
 * Displays a high-visibility Arabic quick-prompt banner on the customer's kiosk screen.
 * Logged to `ImmutableAuditLog` (`KIOSK_QUICK_BANNER`).
 */
export async function sendKioskQuickBanner(params: {
  tenantSlug: string;
  deviceId: string;
  text: string;
  tone?: "info" | "success" | "warning";
  ttlSec?: number;
  actor: WalkInActor;
}): Promise<{ quickBanner: KioskQuickBannerView; tile: PublicKioskLiveTileView }> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const cleanText = String(params.text || "").trim().slice(0, 220);
  if (!cleanText) {
    throw new Error("EMPTY_BANNER_TEXT: نص الرسالة السريعة مطلوب.");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  const now = new Date();
  const ttlMs = Math.min(
    180_000,
    Math.max(5_000, Math.floor((Number(params.ttlSec) || 45) * 1000) || QUICK_BANNER_DEFAULT_TTL_MS)
  );
  const tone: KioskQuickBannerView["tone"] =
    params.tone === "success" || params.tone === "warning" ? params.tone : "info";
  const banner: StoredQuickBanner = {
    id: `kbn_${crypto.randomBytes(6).toString("hex")}`,
    text: cleanText,
    tone,
    sentBy: params.actor.userDisplay,
    sentAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    expiresAtMs: now.getTime() + ttlMs,
  };
  rec.quickBanner = banner;
  rec.revision += 1;

  await prisma.$transaction((tx) =>
    appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_QUICK_BANNER",
      entityReference: `KioskDevice:${device.deviceId}`,
      details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] إرسال رسالة فورية لشاشة الكشك (${device.label}): ${cleanText}`,
    })
  );

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "quick_banner");
  return {
    quickBanner: {
      id: banner.id,
      text: banner.text,
      tone: banner.tone,
      sentBy: banner.sentBy,
      sentAt: banner.sentAt,
      expiresAt: banner.expiresAt,
    },
    tile: serializeLiveTileForStaff(rec, params.actor.userId),
  };
}

export async function clearKioskQuickBanner(params: {
  tenantSlug: string;
  deviceId: string;
  actor: WalkInActor;
}): Promise<{ tile: PublicKioskLiveTileView }> {
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });
  rec.quickBanner = null;
  rec.revision += 1;
  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "quick_banner");
  return { tile: serializeLiveTileForStaff(rec, params.actor.userId ?? null) };
}

/**
 * Remotely clears the kiosk cart & customer inputs and returns it to ATTRACT/clean state.
 */
export async function resetKioskCartRemotely(params: {
  tenantSlug: string;
  deviceId: string;
  returnToAttract?: boolean;
  actor: WalkInActor;
}): Promise<{ tile: PublicKioskLiveTileView }> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  if (rec.takeover && rec.takeover.staffUserId !== params.actor.userId) {
    throw new KioskLeaseConflictError(
      `LEASE_HELD: الشاشة قيد المساعدة حالياً من قِبل (${rec.takeover.staffDisplay}).`,
      rec.takeover.staffDisplay,
      rec.takeover.expiresAt
    );
  }

  rec.cartLines = [];
  rec.cartTotal = 0;
  rec.searchQuery = "";
  rec.selectedCategory = "ALL";
  rec.customerName = "";
  rec.customerPhone = "";
  rec.notes = "";
  rec.activeStep = "catalog";
  rec.aiEscalation = null;
  if (params.returnToAttract !== false) {
    rec.atmPhase = "ATTRACT";
  }
  rec.revision += 1;
  rec.remotePatchRevision = rec.revision;

  await prisma.$transaction((tx) =>
    appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_REMOTE_CART_RESET",
      entityReference: `KioskDevice:${device.deviceId}`,
      details: `[tenant:${rec.tenantSlug}] [device:${device.deviceId}] إعادة ضبط سلة شاشة الكشك عن بُعد (${device.label})`,
    })
  );

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "snapshot_update");
  return { tile: serializeLiveTileForStaff(rec, params.actor.userId) };
}

/**
 * Relays staff-side Push-to-Talk WebRTC audio intercom signaling (Offer + ICE or hangup).
 */
export async function relayKioskIntercomSignal(params: {
  tenantSlug: string;
  deviceId: string;
  sessionId?: string | null;
  active: boolean;
  staffOfferSdp?: string | null;
  staffIceCandidates?: unknown;
  actor: WalkInActor;
}): Promise<{ intercom: KioskIntercomSignalView | null; tile: PublicKioskLiveTileView }> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED");
  }
  const device = await assertTenantActiveKioskDevice(params.tenantSlug, params.deviceId);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: device.deviceId,
    deviceLabel: device.label,
    screenMode: device.screenMode,
  });

  const nowMs = Date.now();
  if (!params.active) {
    rec.intercom = null;
  } else {
    const sessId =
      String(params.sessionId || "").trim().slice(0, 64) ||
      rec.intercom?.sessionId ||
      `icm_${crypto.randomBytes(6).toString("hex")}`;
    const sameSess = rec.intercom?.sessionId === sessId;
    const prev: StoredIntercomState = sameSess && rec.intercom
      ? rec.intercom
      : {
          sessionId: sessId,
          active: true,
          staffUserId: params.actor.userId,
          staffDisplay: params.actor.userDisplay,
          staffOfferSdp: null,
          kioskAnswerSdp: null,
          staffIce: [],
          kioskIce: [],
          updatedAtMs: nowMs,
        };
    prev.active = true;
    prev.updatedAtMs = nowMs;
    if (typeof params.staffOfferSdp === "string" && params.staffOfferSdp.trim()) {
      prev.staffOfferSdp = params.staffOfferSdp.trim().slice(0, MAX_WEBRTC_SDP_LEN);
    }
    if (params.staffIceCandidates) {
      const added = sanitizeIceCandidates(params.staffIceCandidates);
      const existing = new Set(prev.staffIce.map((c) => c.candidate));
      for (const c of added) {
        if (!existing.has(c.candidate) && prev.staffIce.length < 30) {
          prev.staffIce.push(c);
          existing.add(c.candidate);
        }
      }
    }
    rec.intercom = prev;
  }

  notifyTenantSubscribers(rec.tenantSlug, rec.deviceId, "intercom_signal");
  return {
    intercom: rec.intercom
      ? {
          sessionId: rec.intercom.sessionId,
          active: rec.intercom.active,
          staffOfferSdp: rec.intercom.staffOfferSdp,
          kioskAnswerSdp: rec.intercom.kioskAnswerSdp,
          staffIce: rec.intercom.staffIce,
          kioskIce: rec.intercom.kioskIce,
          staffDisplay: rec.intercom.staffDisplay,
        }
      : null,
    tile: serializeLiveTileForStaff(rec, params.actor.userId),
  };
}

/**
 * Convenience wrapper for remote recovery buttons inside the Live Shadow Wall telemetry strip.
 * Reuses `triggerKioskDeviceReload` / `setKioskDeviceMaintenanceMode` from `kioskDeviceService.ts`.
 */
export async function triggerKioskRemoteRecovery(params: {
  tenantSlug: string;
  deviceId: string;
  kind: "RELOAD_CATALOG" | "RELOAD_PAGE" | "MAINTENANCE_ON" | "MAINTENANCE_OFF";
  reason?: string;
  actor: WalkInActor;
}): Promise<{ device: PublicKioskDeviceView; tile: PublicKioskLiveTileView }> {
  let updated: PublicKioskDeviceView;
  if (params.kind === "RELOAD_CATALOG" || params.kind === "RELOAD_PAGE") {
    updated = await triggerKioskDeviceReload({
      tenantSlug: params.tenantSlug,
      deviceId: params.deviceId,
      reloadType: params.kind === "RELOAD_PAGE" ? "PAGE" : "CATALOG",
      actor: params.actor,
    });
  } else {
    updated = await setKioskDeviceMaintenanceMode({
      tenantSlug: params.tenantSlug,
      deviceId: params.deviceId,
      maintenanceMode: params.kind === "MAINTENANCE_ON",
      reason:
        params.reason ||
        (params.kind === "MAINTENANCE_ON"
          ? "صيانة عن بُعد من شاشة المراقبة المباشرة"
          : undefined),
      actor: params.actor,
    });
  }
  notifyKioskDeviceControlUpdate(params.tenantSlug, updated);
  const rec = ensureSessionRecord({
    tenantSlug: params.tenantSlug,
    deviceId: updated.deviceId,
    deviceLabel: updated.label,
    screenMode: updated.screenMode,
  });
  return {
    device: updated,
    tile: serializeLiveTileForStaff(rec, params.actor.userId ?? null),
  };
}

/** Test-only helper to reset in-memory store cleanly between isolated tests. */
export function resetKioskLiveStoreForTests(tenantSlug?: string) {
  const store = getStore();
  if (!tenantSlug) {
    store.sessions.clear();
    store.subscribersByTenant.clear();
    return;
  }
  const prefix = `${tenantSlug.trim().toLowerCase()}::`;
  for (const k of Array.from(store.sessions.keys())) {
    if (k.startsWith(prefix)) store.sessions.delete(k);
  }
}
