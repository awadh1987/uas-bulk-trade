/**
 * Phase 3 — Core 1 Client Portal Trade Service
 * -------------------------------------------------------------------------
 * Strictly `tenantSlug + clientId` scoped services for:
 *   1. Intensive commercial catalogue browsing (whitelist serializer + sanitizeCatalogItemForPortal)
 *   2. Server-side bulk/partial/variant/offer pricing quotes with base-unit breakdowns
 *   3. `catalog_order` & `client_goods_registration` submissions (draft -> submitted -> ... lifecycle)
 *   4. End-to-end order/return threads (client <-> merchant) incl. structured offer cards
 *   5. POD confirmation & client-initiated returns / billing-deduction requests
 * Zero internal cost / margin / cross-client leakage.
 */
import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  clientTierMatchesOfferTier,
  resolveDefaultSaleModeForClientTier,
  resolveEffectiveCatalogPrice,
  sanitizeCatalogItemForPortal,
  validateUnitTierOrderRules,
  isOfferCurrentlyValid,
  parseTagsJson,
  type SpecialOfferInput,
} from "@/lib/catalog/intensiveCatalogEngine";
import { formatCompoundStockBreakdown } from "@/lib/multiUnitInventoryEngine";
import {
  buildTemplateFacetsFromCategories,
  normalizeTemplateKey,
  resolveTemplateKeyForCategory,
  type CatalogCategoryFacet,
  type CatalogPaginationMeta,
  type CatalogTemplateFacet,
} from "@/lib/clientPortal/catalogFacets";
import { isValidSafeItemImageUrl } from "@/lib/itemImageAssets";
import { filterPublicItemMedia } from "@/lib/itemMediaTypes";
import { dAdd, dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import {
  normalizeLinePricingMode,
  resolveLineAmountPricing,
  type LinePricingMode,
} from "@/lib/sales/amountPricingEngine";
import {
  assertSectorAllowed,
  resolveEffectiveSectorMode,
} from "@/lib/clientPortal/portalPolicy";
import { getTenantFormConfig } from "@/lib/clientPortal/portalConfig";
import { serializeRequest } from "@/lib/clientPortal/portalService";
import {
  createWhatsAppDraftTx,
  triggerAutoWhatsAppAfterCommit,
} from "@/lib/whatsapp/outboxService";
import { emitNotification } from "@/lib/notifications/notificationService";
import { formatIsoToDmy, formatIsoToDmyTime } from "@/lib/uiFormatters";
import { parseBulkOrderFileBuffer, type CatalogItemMatchSource } from "@/lib/clientPortal/bulkRequestParser";
import {
  inferThreadAttachmentKind,
  MAX_THREAD_ATTACHMENT_BYTES,
  readTenantThreadAttachmentByUrl,
  type ThreadAttachmentKind,
} from "@/lib/clientPortal/threadAttachmentStorage";

type Tx = Prisma.TransactionClient;

// ---------------------------------------------------------------------------
// Errors (mapped to HTTP status by portalTradeErrorStatus)
// ---------------------------------------------------------------------------

export class PortalTradeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: unknown
  ) {
    super(`${code}: ${message}`);
  }
}

export function portalTradeErrorStatus(err: unknown): number {
  if (err instanceof PortalTradeError) return err.status;
  const msg = err instanceof Error ? err.message : String(err || "");
  if (msg.startsWith("[FORBIDDEN]") || msg.startsWith("FORBIDDEN")) return 403;
  if (msg.startsWith("NOT_FOUND")) return 404;
  return 400;
}

// ---------------------------------------------------------------------------
// Client lifecycle state machine
// ---------------------------------------------------------------------------

export const CLIENT_LIFECYCLE_STATES = [
  "draft",
  "submitted",
  "under_review",
  "confirmed",
  "outbound_picking",
  "dispatched",
  "delivered",
  "partially_delivered",
  "cancelled",
] as const;

export type ClientLifecycleState = (typeof CLIENT_LIFECYCLE_STATES)[number];

export const CLIENT_LIFECYCLE_LABELS_AR: Record<ClientLifecycleState, string> = {
  draft: "مسودة",
  submitted: "مُرسل",
  under_review: "قيد المراجعة",
  confirmed: "مؤكد",
  outbound_picking: "قيد التجهيز والتعبئة",
  dispatched: "تم الشحن / في الطريق",
  delivered: "تم التسليم / التسوية",
  partially_delivered: "تسليم جزئي",
  cancelled: "ملغى",
};

export const CLIENT_LIFECYCLE_TRANSITIONS: Record<ClientLifecycleState, ClientLifecycleState[]> = {
  draft: ["submitted", "cancelled"],
  submitted: ["under_review", "confirmed", "cancelled"],
  under_review: ["submitted", "confirmed", "cancelled"],
  confirmed: ["outbound_picking", "cancelled"],
  outbound_picking: ["dispatched", "cancelled"],
  dispatched: ["delivered", "partially_delivered"],
  delivered: [],
  partially_delivered: ["delivered"],
  cancelled: [],
};

const ADVANCED_LIFECYCLE: ClientLifecycleState[] = [
  "outbound_picking",
  "dispatched",
  "delivered",
  "partially_delivered",
];

function normalizeLifecycle(raw: unknown): ClientLifecycleState | null {
  const v = String(raw ?? "").trim().toLowerCase();
  return (CLIENT_LIFECYCLE_STATES as readonly string[]).includes(v) ? (v as ClientLifecycleState) : null;
}

/**
 * Derives the client-facing lifecycle from the persisted `lifecycleStatus` + legacy staff `status`,
 * so legacy staff flows (PENDING_REVIEW / CONFIRMED / READY_FOR_PICKUP / COMPLETED) stay consistent.
 */
export function deriveClientLifecycleStatus(req: {
  status: string;
  lifecycleStatus?: string | null;
  reviewedAt?: Date | null;
}): ClientLifecycleState {
  const ls = normalizeLifecycle(req.lifecycleStatus);
  const status = String(req.status || "").toUpperCase();
  if (status === "DRAFT" || ls === "draft") return "draft";
  if (status === "CANCELLED" || status === "REJECTED" || ls === "cancelled") return "cancelled";
  if (ls && ADVANCED_LIFECYCLE.includes(ls)) return ls;
  if (status === "COMPLETED") return "delivered";
  if (status === "READY_FOR_PICKUP") return "outbound_picking";
  if (status === "CONFIRMED" || ls === "confirmed") return "confirmed";
  if (status === "RETURNED_TO_CLIENT") return "under_review";
  if (ls === "under_review" || req.reviewedAt) return "under_review";
  return "submitted";
}

export function canTransitionLifecycle(from: ClientLifecycleState, to: ClientLifecycleState): boolean {
  return CLIENT_LIFECYCLE_TRANSITIONS[from].includes(to);
}

const LIFECYCLE_LABELS_EN: Record<ClientLifecycleState, string> = {
  draft: "Draft",
  submitted: "Submitted",
  under_review: "Priced / Review",
  confirmed: "Reserved / Confirmed",
  outbound_picking: "Reserved & Picking",
  dispatched: "Dispatched",
  delivered: "Delivered / Settled",
  partially_delivered: "Partially Delivered",
  cancelled: "Cancelled",
};

const LIFECYCLE_MILESTONE_KEYS: Record<ClientLifecycleState, string> = {
  draft: "Submitted",
  submitted: "Submitted",
  under_review: "Priced",
  confirmed: "Reserved",
  outbound_picking: "Reserved",
  dispatched: "Dispatched",
  delivered: "Delivered / Settled",
  partially_delivered: "Delivered / Settled",
  cancelled: "Cancelled",
};

export function buildLifecycleTimeline(req: {
  createdAt: Date;
  submittedAt?: Date | null;
  reviewedAt?: Date | null;
  approvedAt?: Date | null;
  readyAt?: Date | null;
  dispatchedAt?: Date | null;
  deliveredAt?: Date | null;
  podConfirmedAt?: Date | null;
  current: ClientLifecycleState;
}) {
  const order: ClientLifecycleState[] = [
    "submitted",
    "under_review",
    "confirmed",
    "outbound_picking",
    "dispatched",
    req.current === "partially_delivered" ? "partially_delivered" : "delivered",
  ];
  const stamps: Partial<Record<ClientLifecycleState, Date | null | undefined>> = {
    submitted: req.submittedAt ?? (req.current !== "draft" ? req.createdAt : null),
    under_review: req.reviewedAt,
    confirmed: req.approvedAt,
    outbound_picking: req.readyAt,
    dispatched: req.dispatchedAt,
    delivered: req.deliveredAt ?? req.podConfirmedAt,
    partially_delivered: req.deliveredAt ?? req.podConfirmedAt,
  };
  const currentIdx = order.indexOf(req.current);
  return order.map((state, idx) => {
    const ts = stamps[state] ?? null;
    const reached =
      req.current !== "cancelled" && req.current !== "draft" && (currentIdx >= idx || Boolean(ts));
    return {
      state,
      stageKey: LIFECYCLE_MILESTONE_KEYS[state],
      labelAr: CLIENT_LIFECYCLE_LABELS_AR[state],
      labelEn: LIFECYCLE_LABELS_EN[state],
      reached,
      isCurrent: state === req.current,
      at: ts ? ts.toISOString() : null,
      atDisplay: ts ? formatIsoToDmyTime(ts) : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export interface PortalClientContext {
  tenantSlug: string;
  account: {
    id: string;
    customerId: string | null;
    fullName: string;
    tradeName?: string | null;
    phone: string;
    status: string;
    clientType: string;
    mustChangePassword?: boolean | null;
    sectorMode?: string | null;
    preferredPickup?: string | null;
  };
}

function cleanText(raw: unknown, max = 500): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanMultiline(raw: unknown, max = 2000): string {
  return String(raw ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
}

function isValidYmd(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const d = new Date(`${raw}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === raw;
}

function todayYmdUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function randomSuffix(): string {
  return crypto.randomBytes(2).toString("hex").toUpperCase();
}

function ymdCompact(): string {
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

export interface PortalAttachmentRef {
  id?: string;
  name: string;
  url: string;
  downloadUrl?: string;
  mimeType?: string;
  sizeBytes?: number;
  kind?: ThreadAttachmentKind | "file";
  uploadedAt?: string;
}

export interface ThreadMessageMetaInput {
  skuRef?: string | null;
  itemRef?: string | null;
  returnRef?: string | null;
  orderRef?: string | null;
  actionTag?: string | null;
}

function normalizeMessageMeta(raw?: ThreadMessageMetaInput | null): Record<string, string> | null {
  if (!raw || typeof raw !== "object") return null;
  const skuRef = cleanText(raw.skuRef, 80);
  const itemRef = cleanText(raw.itemRef, 160);
  const returnRef = cleanText(raw.returnRef, 80);
  const orderRef = cleanText(raw.orderRef, 80);
  const actionTag = cleanText(raw.actionTag, 80);
  const out: Record<string, string> = {};
  if (skuRef) out.skuRef = skuRef;
  if (itemRef) out.itemRef = itemRef;
  if (returnRef) out.returnRef = returnRef;
  if (orderRef) out.orderRef = orderRef;
  if (actionTag) out.actionTag = actionTag;
  return Object.keys(out).length > 0 ? out : null;
}

export function normalizeAttachments(raw: unknown): PortalAttachmentRef[] {
  if (!Array.isArray(raw)) return [];
  const out: PortalAttachmentRef[] = [];
  for (const a of raw.slice(0, 10)) {
    if (!a || typeof a !== "object") continue;
    const rec = a as Record<string, unknown>;
    const name = cleanText(rec.name, 140);
    const url = String(rec.url ?? "").trim();
    if (!name || !url) continue;
    const safe = url.startsWith("https://") || (url.startsWith("/") && !url.startsWith("//"));
    if (!safe || url.length > 1000) {
      throw new PortalTradeError("INVALID_ATTACHMENT", "رابط المرفق يجب أن يكون https أو مسار داخلي آمن", 400);
    }
    const rawSize = rec.sizeBytes !== undefined && rec.sizeBytes !== null ? Number(rec.sizeBytes) : undefined;
    if (rawSize !== undefined) {
      if (!Number.isFinite(rawSize) || rawSize < 0) {
        throw new PortalTradeError("INVALID_ATTACHMENT", "حجم المرفق غير صالح", 400);
      }
      if (rawSize > MAX_THREAD_ATTACHMENT_BYTES) {
        throw new PortalTradeError(
          "ATTACHMENT_TOO_LARGE",
          "حجم المرفق يتجاوز الحد الأقصى المسموح (10 ميجابايت) / Attachment exceeds 10 MB limit",
          413
        );
      }
    }
    const mimeType = typeof rec.mimeType === "string" && rec.mimeType.trim() ? rec.mimeType.trim().slice(0, 120) : undefined;
    const kind = inferThreadAttachmentKind(name, mimeType);
    const rawDl = typeof rec.downloadUrl === "string" ? rec.downloadUrl.trim() : "";
    const safeDl = rawDl && (rawDl.startsWith("https://") || (rawDl.startsWith("/") && !rawDl.startsWith("//")))
      ? rawDl.slice(0, 1000)
      : url.startsWith("/api/portal/thread-file/")
        ? `${url}${url.includes("?") ? "&" : "?"}download=1&name=${encodeURIComponent(name)}`
        : url;

    out.push({
      ...(typeof rec.id === "string" && rec.id.trim() ? { id: rec.id.trim().slice(0, 80) } : {}),
      name,
      url,
      downloadUrl: safeDl,
      ...(mimeType ? { mimeType } : {}),
      ...(rawSize !== undefined ? { sizeBytes: Math.round(rawSize) } : {}),
      kind,
      ...(typeof rec.uploadedAt === "string" && rec.uploadedAt.trim()
        ? { uploadedAt: rec.uploadedAt.trim().slice(0, 64) }
        : {}),
    });
  }
  return out;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function effectiveOnHand(b: { qtyOnHandBase?: unknown; onHandBaseQty?: unknown }): number {
  const legacy = toDecimalNumber(b.qtyOnHandBase as never, 0);
  const phase2 = toDecimalNumber(b.onHandBaseQty as never, 0);
  return phase2 === 0 && legacy !== 0 ? legacy : phase2;
}

function computeAvailable(balances: Array<{
  qtyOnHandBase?: unknown;
  onHandBaseQty?: unknown;
  reservedBaseQty?: unknown;
  outboundStagedBaseQty?: unknown;
}>): number {
  let avail = 0;
  for (const b of balances) {
    const onHand = effectiveOnHand(b);
    const locked = dAdd(
      Math.max(0, toDecimalNumber(b.reservedBaseQty as never, 0)),
      Math.max(0, toDecimalNumber(b.outboundStagedBaseQty as never, 0)),
      4
    );
    avail = dAdd(avail, dSub(onHand, locked, 4), 4);
  }
  return Math.max(0, round4Decimal(avail));
}

function availabilityFor(available: number, minStockAlert: number, status: string) {
  if (status === "OUT_OF_STOCK" || available <= 0) {
    return { availabilityStatus: "UNAVAILABLE" as const, availabilityLabelAr: "غير متوفر حالياً" };
  }
  if (minStockAlert > 0 && available <= minStockAlert) {
    return { availabilityStatus: "LIMITED" as const, availabilityLabelAr: "كمية محدودة" };
  }
  return { availabilityStatus: "AVAILABLE" as const, availabilityLabelAr: "متوفر" };
}

const ITEM_STATUS_LABELS_AR: Record<string, string> = {
  ACTIVE: "متاح",
  SEASONAL: "موسمي",
  OUT_OF_STOCK: "نفذت الكمية",
};

// ---------------------------------------------------------------------------
// 1. Intensive catalogue (client-safe whitelist)
// ---------------------------------------------------------------------------

const PORTAL_CATALOG_INCLUDE = {
  baseUnit: true,
  category: true,
  conversions: { where: { isActive: true }, orderBy: { sortOrder: "asc" as const }, include: { unit: true } },
  balances: true,
  optionGroups: {
    orderBy: { sortOrder: "asc" as const },
    include: { values: { orderBy: { sortOrder: "asc" as const } } },
  },
  variants: { where: { isActive: true }, orderBy: { createdAt: "asc" as const }, include: { stockBalances: true } },
  specialOffers: { where: { isActive: true } },
} satisfies Prisma.InventoryItemInclude;

type PortalCatalogItemRow = Prisma.InventoryItemGetPayload<{ include: typeof PORTAL_CATALOG_INCLUDE }>;

interface PortalUnitTier {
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

function buildUnitTiers(item: PortalCatalogItemRow): PortalUnitTier[] {
  const wholesale = round2Decimal(toDecimalNumber(item.wholesalePrice, 0));
  const retail = round2Decimal(toDecimalNumber(item.retailPrice, 0));
  const tiers: PortalUnitTier[] = [
    {
      unitCode: item.baseUnit.code,
      unitName: item.baseUnit.nameAr,
      multiplierToBase: 1,
      allowBulk: item.allowBulk,
      allowPartial: item.allowPartial,
      bulkUnitPrice: wholesale,
      partialUnitPrice: retail,
      minOrderQty: Math.max(0.0001, toDecimalNumber(item.minOrderQty, 1)),
      stepQty: Math.max(0.0001, toDecimalNumber(item.stepQty, 1)),
      isBaseUnit: true,
    },
  ];
  for (const c of item.conversions) {
    const mult = round4Decimal(toDecimalNumber(c.multiplierToBase ?? c.factorToBase, 1));
    if (!(mult > 0)) continue;
    const code = (c.unitCode || c.unit.code || "").toUpperCase();
    if (!code || code === item.baseUnit.code.toUpperCase()) continue;
    const bulk =
      c.bulkUnitPrice !== null && c.bulkUnitPrice !== undefined
        ? round2Decimal(toDecimalNumber(c.bulkUnitPrice, 0))
        : c.sellPrice !== null && c.sellPrice !== undefined
        ? round2Decimal(toDecimalNumber(c.sellPrice, 0))
        : dMul(wholesale, mult, 2);
    const partial =
      c.partialUnitPrice !== null && c.partialUnitPrice !== undefined
        ? round2Decimal(toDecimalNumber(c.partialUnitPrice, 0))
        : dMul(retail, mult, 2);
    tiers.push({
      unitCode: code,
      unitName: c.unitName || c.customUnitLabel || c.unit.nameAr,
      multiplierToBase: mult,
      allowBulk: item.allowBulk && c.allowBulk,
      allowPartial: item.allowPartial && c.allowPartial,
      bulkUnitPrice: bulk,
      partialUnitPrice: partial,
      minOrderQty: Math.max(0.0001, toDecimalNumber(c.minOrderQty, 1)),
      stepQty: Math.max(0.0001, toDecimalNumber(c.stepQty, 1)),
      isBaseUnit: false,
    });
  }
  return tiers;
}

function offersVisibleToClient(item: PortalCatalogItemRow, clientTier: string | null): SpecialOfferInput[] {
  return item.specialOffers
    .map((o) => ({
      id: o.id,
      offerType: o.offerType,
      saleModeTarget: o.saleModeTarget,
      clientTier: o.clientTier,
      variantId: o.variantId,
      discountPct: o.discountPct,
      discountAmount: o.discountAmount,
      specialUnitPrice: o.specialUnitPrice,
      minQty: o.minQty,
      unitCode: o.unitCode,
      buyQty: o.buyQty,
      bonusQty: o.bonusQty,
      bonusUnitCode: o.bonusUnitCode,
      slabRulesJson: o.slabRulesJson,
      startsAt: o.startsAt,
      endsAt: o.endsAt,
      badgeLabelAr: o.badgeLabelAr,
      titleAr: o.titleAr,
      isActive: o.isActive,
    }))
    .filter((o) => isOfferCurrentlyValid(o))
    .filter((o) => clientTierMatchesOfferTier(clientTier, o.clientTier));
}

export function serializePortalCatalogItem(item: PortalCatalogItemRow, clientTier: string | null) {
  const tiers = buildUnitTiers(item);
  const available = computeAvailable(item.balances);
  const minAlert = Math.max(0, toDecimalNumber(item.minStockAlert, 0));
  const avail = availabilityFor(available, minAlert, item.status);
  const breakdown = formatCompoundStockBreakdown(
    available,
    item.baseUnit.nameAr,
    tiers.filter((t) => !t.isBaseUnit).map((t) => ({ label: t.unitName, factorToBase: t.multiplierToBase }))
  );
  const offers = offersVisibleToClient(item, clientTier);
  const publicMedia = filterPublicItemMedia({
    imageUrl: item.imageUrl ?? null,
    mediaGalleryJson: item.mediaGalleryJson ?? "[]",
    shortVideoUrl: item.shortVideoUrl ?? null,
    videoPosterUrl: item.videoPosterUrl ?? null,
    videoDurationSec: item.videoDurationSec ?? null,
  });

  const view = {
    id: item.id,
    sku: item.sku,
    barcode: item.barcode,
    nameAr: item.nameAr,
    nameEn: item.nameEn,
    brand: item.brand,
    categoryName: item.category?.nameAr ?? null,
    subCategory: item.subCategory,
    tags: parseTagsJson(item.tagsJson),
    status: item.status,
    statusLabelAr: ITEM_STATUS_LABELS_AR[item.status] || item.status,
    trackExpiry: item.trackExpiry,
    expiryDate: item.expiryDate,
    expiryDateDmy: item.expiryDate ? formatIsoToDmy(item.expiryDate) : null,
    imageUrl: publicMedia.imageUrl,
    mediaGallery: publicMedia.mediaGallery,
    shortVideoUrl: publicMedia.shortVideoUrl,
    videoPosterUrl: publicMedia.videoPosterUrl,
    videoDurationSec: publicMedia.videoDurationSec,
    taxRate: toDecimalNumber(item.taxRate, 0),
    baseUnit: { code: item.baseUnit.code, nameAr: item.baseUnit.nameAr },
    allowBulk: item.allowBulk,
    allowPartial: item.allowPartial,
    units: tiers,
    optionGroups: item.optionGroups.map((g) => ({
      id: g.id,
      code: g.code,
      nameAr: g.nameAr,
      values: g.values.map((v) => ({
        id: v.id,
        valueCode: v.valueCode,
        labelAr: v.labelAr,
        priceDelta: round2Decimal(toDecimalNumber(v.priceDelta, 0)),
      })),
    })),
    variants: item.variants.map((v) => {
      const vAvail = computeAvailable(v.stockBalances);
      return {
        id: v.id,
        sku: v.sku,
        barcode: v.barcode,
        titleAr: v.titleAr,
        optionValues: parseJsonObject(v.optionValuesJson),
        unitCode: v.unitCode,
        multiplierToBase: round4Decimal(toDecimalNumber(v.multiplierToBase, 1)),
        allowBulk: v.allowBulk,
        allowPartial: v.allowPartial,
        bulkPrice:
          v.bulkPriceOverride !== null && v.bulkPriceOverride !== undefined
            ? round2Decimal(toDecimalNumber(v.bulkPriceOverride, 0))
            : null,
        partialPrice:
          v.partialPriceOverride !== null && v.partialPriceOverride !== undefined
            ? round2Decimal(toDecimalNumber(v.partialPriceOverride, 0))
            : null,
        minOrderQty: Math.max(0.0001, toDecimalNumber(v.minOrderQty, 1)),
        stepQty: Math.max(0.0001, toDecimalNumber(v.stepQty, 1)),
        availableBaseQty: vAvail,
        ...availabilityFor(vAvail, 0, "ACTIVE"),
      };
    }),
    offers: offers.map((o) => ({
      id: o.id,
      titleAr: o.titleAr,
      offerType: o.offerType,
      saleModeTarget: o.saleModeTarget,
      badgeLabelAr: o.badgeLabelAr || o.titleAr,
      discountPct: toDecimalNumber(o.discountPct as never, 0),
      minQty: toDecimalNumber(o.minQty as never, 1),
      unitCode: o.unitCode,
      buyQty: o.buyQty !== null && o.buyQty !== undefined ? toDecimalNumber(o.buyQty as never, 0) : null,
      bonusQty: o.bonusQty !== null && o.bonusQty !== undefined ? toDecimalNumber(o.bonusQty as never, 0) : null,
      bonusUnitCode: o.bonusUnitCode,
      slabRules: parseJsonArray<Record<string, unknown>>(o.slabRulesJson),
      endsAt: o.endsAt ? new Date(o.endsAt).toISOString() : null,
      endsAtDmy: o.endsAt ? formatIsoToDmy(new Date(o.endsAt)) : null,
    })),
    hasActiveOffer: offers.length > 0,
    availableBaseQty: available,
    availableBreakdown: breakdown.formatted,
    ...avail,
  };

  // Defense-in-depth: strip any internal cost / GL keys even though the whitelist never includes them.
  return sanitizeCatalogItemForPortal(view as unknown as Record<string, unknown>) as typeof view;
}

export async function listPortalIntensiveCatalog(params: {
  tenantSlug: string;
  clientTier?: string | null;
  search?: string;
  category?: string;
  templateKey?: string;
  page?: number;
  limit?: number;
  cursor?: string | null;
}): Promise<{
  items: ReturnType<typeof serializePortalCatalogItem>[];
  categories: string[];
  categoryFacets: CatalogCategoryFacet[];
  templateFacets: CatalogTemplateFacet[];
  totalCount: number;
  filteredTotalCount: number;
  pagination: CatalogPaginationMeta;
}> {
  const safeLimit = Math.min(200, Math.max(12, Math.floor(Number(params.limit) || 60)));
  const safePage = Math.max(1, Math.floor(Number(params.page) || 1));

  const baseWhere: Prisma.InventoryItemWhereInput = {
    tenantSlug: params.tenantSlug,
    sectorType: "COMMERCIAL",
    isActive: true,
    status: { in: ["ACTIVE", "SEASONAL", "OUT_OF_STOCK"] },
  };

  // Lightweight category facet scan across all active commercial items
  const facetRows = await prisma.inventoryItem.findMany({
    where: baseWhere,
    select: {
      categoryId: true,
      category: { select: { code: true, nameAr: true } },
    },
  });

  const catCounts = new Map<string, { category: string; templateKey: string; count: number }>();
  const categoriesByTemplate = new Map<string, Set<string>>();
  for (const fr of facetRows) {
    const catName = String(fr.category?.nameAr || "").trim() || "أصناف عامة";
    const tplKey = resolveTemplateKeyForCategory(catName, fr.category?.code || null);
    const prev = catCounts.get(catName);
    if (prev) prev.count += 1;
    else catCounts.set(catName, { category: catName, templateKey: tplKey, count: 1 });
    if (!categoriesByTemplate.has(tplKey)) categoriesByTemplate.set(tplKey, new Set());
    categoriesByTemplate.get(tplKey)!.add(catName);
  }

  const categoryFacets: CatalogCategoryFacet[] = Array.from(catCounts.values()).sort(
    (a, b) => b.count - a.count || a.category.localeCompare(b.category, "ar")
  );
  const templateFacets = buildTemplateFacetsFromCategories(categoryFacets);
  const categories = categoryFacets.map((c) => c.category);
  const totalCount = facetRows.length;

  const pageWhere: Prisma.InventoryItemWhereInput = { ...baseWhere };
  const andConds: Prisma.InventoryItemWhereInput[] = [];

  const exactCat = String(params.category || "").trim();
  const normTpl = normalizeTemplateKey(params.templateKey);
  if (exactCat && exactCat !== "ALL") {
    if (exactCat === "أصناف عامة") {
      andConds.push({
        OR: [{ categoryId: null }, { category: { nameAr: exactCat } }],
      });
    } else {
      andConds.push({
        category: { OR: [{ nameAr: exactCat }, { code: exactCat }] },
      });
    }
  } else if (normTpl) {
    const matchingCats = Array.from(categoriesByTemplate.get(normTpl) || []);
    if (matchingCats.length === 0) {
      return {
        items: [],
        categories,
        categoryFacets,
        templateFacets,
        totalCount,
        filteredTotalCount: 0,
        pagination: {
          page: 1,
          limit: safeLimit,
          totalCount,
          filteredTotalCount: 0,
          totalPages: 1,
          hasMore: false,
          nextCursor: null,
        },
      };
    }
    const includesUncat = matchingCats.includes("أصناف عامة");
    andConds.push(
      includesUncat
        ? { OR: [{ categoryId: null }, { category: { nameAr: { in: matchingCats } } }] }
        : { category: { nameAr: { in: matchingCats } } }
    );
  }

  const q = String(params.search || "").trim();
  if (q) {
    andConds.push({
      OR: [
        { nameAr: { contains: q, mode: "insensitive" } },
        { nameEn: { contains: q, mode: "insensitive" } },
        { sku: { contains: q, mode: "insensitive" } },
        { barcode: { contains: q, mode: "insensitive" } },
        { brand: { contains: q, mode: "insensitive" } },
        { tagsJson: { contains: q, mode: "insensitive" } },
      ],
    });
  }

  if (andConds.length > 0) pageWhere.AND = andConds;

  const cursorId = params.cursor ? String(params.cursor).trim() : null;
  const [filteredTotalCount, rows] = await Promise.all([
    prisma.inventoryItem.count({ where: pageWhere }),
    prisma.inventoryItem.findMany({
      where: pageWhere,
      include: PORTAL_CATALOG_INCLUDE,
      orderBy: [{ nameAr: "asc" }, { id: "asc" }],
      ...(cursorId
        ? { cursor: { id: cursorId }, skip: 1 }
        : { skip: (safePage - 1) * safeLimit }),
      take: safeLimit + 1,
    }),
  ]);

  const hasMore = rows.length > safeLimit;
  const sliced = hasMore ? rows.slice(0, safeLimit) : rows;
  const items = sliced.map((r) => serializePortalCatalogItem(r, params.clientTier ?? null));
  const nextCursor = hasMore && sliced.length > 0 ? sliced[sliced.length - 1].id : null;
  const totalPages = Math.max(1, Math.ceil(filteredTotalCount / safeLimit));

  return {
    items,
    categories,
    categoryFacets,
    templateFacets,
    totalCount,
    filteredTotalCount,
    pagination: {
      page: Math.min(safePage, totalPages),
      limit: safeLimit,
      totalCount,
      filteredTotalCount,
      totalPages,
      hasMore,
      nextCursor,
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Server-side pricing quotes
// ---------------------------------------------------------------------------

export interface PortalQuoteLineInput {
  inventoryItemId: string;
  variantId?: string | null;
  unitCode?: string | null;
  saleMode?: string | null;
  pricingMode?: LinePricingMode | string | null;
  requestedAmount?: number | null;
  qty: number;
  optionValueIds?: string[];
  /** Fallback when re-pricing persisted drafts: `{ [groupNameAr]: valueLabelAr }`. */
  optionLabels?: Record<string, string>;
  notes?: string | null;
}

export interface PricedPortalLine {
  ok: true;
  index: number;
  inventoryItemId: string;
  variantId: string | null;
  itemTitle: string;
  unitCode: string;
  unitLabel: string;
  saleMode: "BULK" | "PARTIAL";
  pricingMode?: LinePricingMode;
  requestedAmount?: number | null;
  qty: number;
  multiplierToBase: number;
  baseQty: number;
  baseUnitLabel: string;
  breakdown: string;
  optionValues: Record<string, string>;
  baseUnitPrice: number;
  optionPriceDelta: number;
  unitPrice: number;
  grossTotal: number;
  discountTotal: number;
  lineTotal: number;
  bonusQty: number;
  bonusUnitCode: string | null;
  appliedOfferId: string | null;
  appliedBadgeAr: string | null;
  availableBaseQty: number;
  stockWarning: string | null;
  notes: string | null;
}

export interface FailedPortalLine {
  ok: false;
  index: number;
  inventoryItemId: string;
  code: string;
  error: string;
}

async function priceSinglePortalLine(
  db: Tx | typeof prisma,
  tenantSlug: string,
  clientTier: string | null,
  input: PortalQuoteLineInput,
  index: number
): Promise<PricedPortalLine | FailedPortalLine> {
  const fail = (code: string, error: string): FailedPortalLine => ({
    ok: false,
    index,
    inventoryItemId: String(input.inventoryItemId || ""),
    code,
    error: `السطر ${index + 1}: ${error}`,
  });

  const itemId = String(input.inventoryItemId || "").trim();
  if (!itemId) return fail("MISSING_ITEM", "يرجى اختيار الصنف من الكتالوج");

  const item = await db.inventoryItem.findFirst({
    where: { id: itemId, tenantSlug, sectorType: "COMMERCIAL", isActive: true },
    include: PORTAL_CATALOG_INCLUDE,
  });
  if (!item || !["ACTIVE", "SEASONAL", "OUT_OF_STOCK"].includes(item.status)) {
    return fail("ITEM_NOT_AVAILABLE", "الصنف غير متاح للطلب في هذه المنشأة");
  }

  const tiers = buildUnitTiers(item);
  let variant: PortalCatalogItemRow["variants"][number] | null = null;
  if (input.variantId) {
    variant = item.variants.find((v) => v.id === String(input.variantId)) || null;
    if (!variant) return fail("VARIANT_NOT_FOUND", "الخيار/المتغير المحدد غير متاح");
  }

  const requestedUnit = String(input.unitCode || variant?.unitCode || item.baseUnit.code)
    .trim()
    .toUpperCase();
  const tier = tiers.find((t) => t.unitCode.toUpperCase() === requestedUnit);
  if (!tier && !(variant && variant.unitCode && variant.unitCode.toUpperCase() === requestedUnit)) {
    return fail("UNIT_NOT_AVAILABLE", "وحدة البيع المحددة غير معرفة لهذا الصنف");
  }

  const rawSaleMode = String(input.saleMode || "").trim().toUpperCase();
  const preferredMode =
    rawSaleMode === "PARTIAL" || rawSaleMode === "BULK"
      ? rawSaleMode
      : resolveDefaultSaleModeForClientTier(clientTier);
  const saleMode: "BULK" | "PARTIAL" =
    preferredMode === "PARTIAL" && (tier ? tier.allowPartial : true)
      ? "PARTIAL"
      : preferredMode === "BULK" && (tier ? tier.allowBulk : true)
      ? "BULK"
      : rawSaleMode === "PARTIAL"
      ? "PARTIAL"
      : "BULK";
  const pricingMode = normalizeLinePricingMode(input.pricingMode);

  // Effective tier rules & price (variant overrides take precedence when defined for the selected mode)
  let multiplierToBase = tier ? tier.multiplierToBase : 1;
  let unitLabel = tier ? tier.unitName : requestedUnit;
  let allowBulk = tier ? tier.allowBulk : true;
  let allowPartial = tier ? tier.allowPartial : true;
  let minOrderQty = tier ? tier.minOrderQty : 1;
  let stepQty = tier ? tier.stepQty : 1;
  let basePrice = tier ? (saleMode === "BULK" ? tier.bulkUnitPrice : tier.partialUnitPrice) : 0;

  if (variant) {
    const override = saleMode === "BULK" ? variant.bulkPriceOverride : variant.partialPriceOverride;
    const variantUnitMatches =
      !variant.unitCode || variant.unitCode.toUpperCase() === requestedUnit;
    if (variantUnitMatches) {
      if (!tier) {
        multiplierToBase = round4Decimal(toDecimalNumber(variant.multiplierToBase, 1));
        unitLabel = variant.unitCode || requestedUnit;
      }
      allowBulk = allowBulk && variant.allowBulk;
      allowPartial = allowPartial && variant.allowPartial;
      minOrderQty = Math.max(minOrderQty, toDecimalNumber(variant.minOrderQty, 1));
      stepQty = Math.max(0.0001, toDecimalNumber(variant.stepQty, stepQty));
      if (override !== null && override !== undefined) {
        basePrice = round2Decimal(toDecimalNumber(override, 0));
      }
    }
  }

  if (!(basePrice > 0)) return fail("PRICE_NOT_PUBLISHED", "لم يتم نشر سعر لهذه الوحدة ونمط البيع بعد");

  let qty = round4Decimal(Number(input.qty));
  let resolvedRequestedAmount: number | null = null;
  if (pricingMode === "AMOUNT") {
    const calc = resolveLineAmountPricing({
      pricingMode: "AMOUNT",
      unitPrice: basePrice,
      requestedAmount: input.requestedAmount,
      factorToBase: multiplierToBase,
      allowPartial,
      stepQty,
      minOrderQty,
    });
    if (!calc.ok) return fail(calc.code, calc.error);
    qty = calc.derivedQty;
    resolvedRequestedAmount = calc.requestedAmount;
  } else {
    if (!Number.isFinite(qty) || qty <= 0) return fail("INVALID_ORDER_QTY", "الكمية يجب أن تكون أكبر من صفر");
    const rule = validateUnitTierOrderRules({ qty, saleMode, allowBulk, allowPartial, minOrderQty, stepQty });
    if (!rule.ok) return fail(rule.code, rule.error);
  }

  // Selected option values -> priceDelta defined per base unit, scaled to the selected unit tier
  const optionValues: Record<string, string> = {};
  let optionDeltaPerBase = 0;
  const wantedIds = Array.isArray(input.optionValueIds) ? input.optionValueIds.map(String) : [];
  if (wantedIds.length === 0 && input.optionLabels && typeof input.optionLabels === "object") {
    for (const [groupName, label] of Object.entries(input.optionLabels)) {
      const g = item.optionGroups.find((x) => x.nameAr === groupName);
      const v = g?.values.find((x) => x.labelAr === label);
      if (!v) return fail("OPTION_NOT_FOUND", `الخيار (${groupName}: ${label}) لم يعد متاحاً لهذا الصنف`);
      wantedIds.push(v.id);
    }
  }
  for (const valId of wantedIds) {
    let matched = false;
    for (const g of item.optionGroups) {
      const v = g.values.find((x) => x.id === valId);
      if (v) {
        if (optionValues[g.nameAr]) {
          return fail("DUPLICATE_OPTION_GROUP", `تم اختيار أكثر من قيمة لمجموعة (${g.nameAr})`);
        }
        optionValues[g.nameAr] = v.labelAr;
        optionDeltaPerBase = dAdd(optionDeltaPerBase, toDecimalNumber(v.priceDelta, 0), 4);
        matched = true;
        break;
      }
    }
    if (!matched) return fail("OPTION_NOT_FOUND", "قيمة الخيار المحددة غير متاحة لهذا الصنف");
  }
  const optionPriceDelta = dMul(optionDeltaPerBase, multiplierToBase, 2);

  const offers = offersVisibleToClient(item, clientTier).filter(
    (o) => !o.variantId || o.variantId === (variant?.id ?? null)
  );
  const priced = resolveEffectiveCatalogPrice({
    basePrice,
    qty,
    saleMode,
    unitCode: requestedUnit,
    variantId: variant?.id ?? null,
    clientTier,
    optionPriceDelta,
    offers,
  });

  const baseQty = dMul(qty, multiplierToBase, 4);
  const available = variant ? computeAvailable(variant.stockBalances) : computeAvailable(item.balances);
  const breakdown = formatCompoundStockBreakdown(
    baseQty,
    item.baseUnit.nameAr,
    tiers.filter((t) => !t.isBaseUnit).map((t) => ({ label: t.unitName, factorToBase: t.multiplierToBase }))
  ).formatted;

  return {
    ok: true,
    index,
    inventoryItemId: item.id,
    variantId: variant?.id ?? null,
    itemTitle: variant ? variant.titleAr : item.nameAr,
    unitCode: requestedUnit,
    unitLabel,
    saleMode,
    pricingMode,
    requestedAmount: resolvedRequestedAmount,
    qty,
    multiplierToBase,
    baseQty,
    baseUnitLabel: item.baseUnit.nameAr,
    breakdown,
    optionValues,
    baseUnitPrice: priced.baseUnitPrice,
    optionPriceDelta: priced.optionPriceDelta,
    unitPrice: priced.effectiveUnitPrice,
    grossTotal: priced.grossTotal,
    discountTotal: priced.discountTotal,
    lineTotal: priced.lineTotal,
    bonusQty: priced.bonusQtyEarned,
    bonusUnitCode: priced.bonusUnitCode,
    appliedOfferId: priced.appliedOfferId,
    appliedBadgeAr: priced.appliedBadgeAr,
    availableBaseQty: available,
    stockWarning:
      baseQty > available
        ? `الكمية المطلوبة (${baseQty}) تتجاوز المتاح حالياً (${available}) — سيتم التأكيد بعد مراجعة المخزون`
        : null,
    notes: input.notes ? cleanText(input.notes, 300) : null,
  };
}

export interface CustomerCreditStatusSummary {
  customerId: string | null;
  pricingTier: string;
  creditLimit: number;
  openReceivable: number;
  overdueBalance: number;
  overdueInvoiceCount: number;
  projectedReceivable: number;
  exceedsCreditLimit: boolean;
  hasOverdueBalance: boolean;
  warnings: string[];
}

export async function evaluateCustomerCreditStatus(
  db: Tx | typeof prisma,
  params: {
    tenantSlug: string;
    customerId?: string | null;
    additionalAmount?: number;
    fallbackTier?: string | null;
  }
): Promise<CustomerCreditStatusSummary> {
  const defaultTier = String(params.fallbackTier || "WHOLESALE").trim().toUpperCase();
  if (!params.customerId) {
    return {
      customerId: null,
      pricingTier: defaultTier,
      creditLimit: 0,
      openReceivable: 0,
      overdueBalance: 0,
      overdueInvoiceCount: 0,
      projectedReceivable: Math.max(0, round2Decimal(params.additionalAmount || 0)),
      exceedsCreditLimit: false,
      hasOverdueBalance: false,
      warnings: [],
    };
  }
  const customer = await db.customer.findFirst({
    where: { id: params.customerId, tenantSlug: params.tenantSlug },
    select: {
      id: true,
      creditLimit: true,
      pricingTier: true,
      invoices: {
        where: {
          status: { notIn: ["VOIDED", "DRAFT", "CANCELLED"] },
          balanceDue: { gt: 0 },
        },
        select: {
          balanceDue: true,
          date: true,
          dueDate: true,
        },
      },
    },
  });
  if (!customer) {
    return {
      customerId: params.customerId,
      pricingTier: defaultTier,
      creditLimit: 0,
      openReceivable: 0,
      overdueBalance: 0,
      overdueInvoiceCount: 0,
      projectedReceivable: Math.max(0, round2Decimal(params.additionalAmount || 0)),
      exceedsCreditLimit: false,
      hasOverdueBalance: false,
      warnings: [],
    };
  }
  const now = new Date();
  const thirtyDaysAgoMs = now.getTime() - 30 * 24 * 60 * 60 * 1000;
  let openReceivable = 0;
  let overdueBalance = 0;
  let overdueInvoiceCount = 0;
  for (const inv of customer.invoices) {
    const bal = Math.max(0, round2Decimal(toDecimalNumber(inv.balanceDue, 0)));
    if (bal <= 0) continue;
    openReceivable = dAdd(openReceivable, bal, 2);
    const isOverdue = inv.dueDate
      ? inv.dueDate.getTime() < now.getTime()
      : inv.date.getTime() < thirtyDaysAgoMs;
    if (isOverdue) {
      overdueBalance = dAdd(overdueBalance, bal, 2);
      overdueInvoiceCount += 1;
    }
  }
  const creditLimit = Math.max(0, round2Decimal(toDecimalNumber(customer.creditLimit, 0)));
  const addAmt = Math.max(0, round2Decimal(params.additionalAmount || 0));
  const projectedReceivable = dAdd(openReceivable, addAmt, 2);
  const exceedsCreditLimit = creditLimit > 0 && dSub(projectedReceivable, creditLimit, 2) > 0.005;
  const hasOverdueBalance = overdueBalance > 0.005;
  const warnings: string[] = [];
  if (hasOverdueBalance) {
    warnings.push(
      `تنبيه رصيد متأخر السداد: يوجد على الحساب ${overdueInvoiceCount} فاتورة متأخرة بإجمالي ${overdueBalance.toLocaleString("en-US")} (Overdue balance warning).`
    );
  }
  if (exceedsCreditLimit) {
    warnings.push(
      `تنبيه تجاوز الحد الائتماني: الرصيد المتوقع (${projectedReceivable.toLocaleString("en-US")}) يتجاوز الحد الائتماني (${creditLimit.toLocaleString("en-US")}) — Credit limit exceeded.`
    );
  }
  return {
    customerId: customer.id,
    pricingTier: customer.pricingTier || defaultTier,
    creditLimit,
    openReceivable,
    overdueBalance,
    overdueInvoiceCount,
    projectedReceivable,
    exceedsCreditLimit,
    hasOverdueBalance,
    warnings,
  };
}

export async function quotePortalCatalogLines(params: {
  tenantSlug: string;
  clientTier: string | null;
  customerId?: string | null;
  lines: PortalQuoteLineInput[];
  db?: Tx | typeof prisma;
}) {
  const db = params.db || prisma;
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new PortalTradeError("EMPTY_ORDER", "يرجى إضافة صنف واحد على الأقل", 400);
  }
  if (params.lines.length > 100) {
    throw new PortalTradeError("TOO_MANY_LINES", "الحد الأقصى 100 سطر في الطلب الواحد", 400);
  }
  const results: Array<PricedPortalLine | FailedPortalLine> = [];
  for (let i = 0; i < params.lines.length; i++) {
    results.push(await priceSinglePortalLine(db, params.tenantSlug, params.clientTier, params.lines[i], i));
  }
  const okLines = results.filter((r): r is PricedPortalLine => r.ok);
  const errors = results.filter((r): r is FailedPortalLine => !r.ok);
  const totals = okLines.reduce(
    (acc, l) => ({
      grossTotal: dAdd(acc.grossTotal, l.grossTotal, 2),
      discountTotal: dAdd(acc.discountTotal, l.discountTotal, 2),
      netTotal: dAdd(acc.netTotal, l.lineTotal, 2),
    }),
    { grossTotal: 0, discountTotal: 0, netTotal: 0 }
  );
  const creditStatus = await evaluateCustomerCreditStatus(db, {
    tenantSlug: params.tenantSlug,
    customerId: params.customerId ?? null,
    additionalAmount: totals.netTotal,
    fallbackTier: params.clientTier,
  });
  return {
    lines: okLines,
    errors,
    totals: { ...totals, currency: "YER" },
    clientTier: params.clientTier || creditStatus.pricingTier,
    creditStatus,
  };
}

// ---------------------------------------------------------------------------
// 3. Submissions (catalog_order / client_goods_registration)
// ---------------------------------------------------------------------------

export interface PortalSubmissionInput {
  submissionType?: string;
  mode?: string; // DRAFT | SUBMIT
  sectorType?: string;
  fulfillmentPreference?: string; // delivery | branch_pickup
  requestedDeliveryDate?: string | null;
  deliveryAddress?: string | null;
  pickupLocation?: string | null;
  clientNotes?: string | null;
  lines?: Array<Record<string, unknown>>;
}

interface PreparedSubmissionLine {
  lineOrder: number;
  itemId: string | null;
  catalogBoardItemId: string | null;
  variantId: string | null;
  itemTitle: string;
  requestedQty: number;
  unitCode: string;
  unitLabel: string;
  customUnitLabel: string | null;
  unitPrice: number;
  lineTotal: number;
  saleMode: string;
  notes: string | null;
  optionValuesJson: string;
  multiplierToBase: number;
  baseQty: number;
  appliedOfferId: string | null;
  discountTotal: number;
  bonusQty: number;
  referenceImageUrl?: string | null;
}

async function assertClientCanTrade(ctx: PortalClientContext, sector: unknown) {
  if (ctx.account.status !== "ACTIVE") {
    throw new PortalTradeError("ACCOUNT_NOT_ACTIVE", "حسابك بانتظار اعتماد إدارة المنشأة", 403);
  }
  if (ctx.account.mustChangePassword) {
    throw new PortalTradeError("MUST_CHANGE_PASSWORD", "يرجى تحديث كلمة المرور المؤقتة أولاً", 403);
  }
  const cfg = await getTenantFormConfig();
  const mode = resolveEffectiveSectorMode(ctx.account.sectorMode, cfg.defaultSectorMode);
  return assertSectorAllowed(mode, sector || "COMMERCIAL");
}

async function prepareSubmissionLines(
  ctx: PortalClientContext,
  submissionType: "catalog_order" | "client_goods_registration",
  rawLines: Array<Record<string, unknown>>
): Promise<{ lines: PreparedSubmissionLine[]; warnings: string[] }> {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new PortalTradeError("EMPTY_ORDER", "يرجى إضافة صنف واحد على الأقل للطلب", 400);
  }
  if (rawLines.length > 100) {
    throw new PortalTradeError("TOO_MANY_LINES", "الحد الأقصى 100 سطر في الطلب الواحد", 400);
  }

  const prepared: PreparedSubmissionLine[] = [];
  const warnings: string[] = [];

  if (submissionType === "client_goods_registration") {
    rawLines.forEach((raw, i) => {
      const title = cleanText(raw.itemTitle, 200);
      const qty = round4Decimal(Number(raw.requestedQty ?? raw.qty));
      const unitLabel = cleanText(raw.unitLabel || raw.customUnitLabel, 60);
      const mult = round4Decimal(Number(raw.multiplierToBase ?? 1));
      const proposed = raw.proposedUnitPrice ?? raw.unitPrice;
      const proposedNum = proposed === undefined || proposed === null || proposed === "" ? 0 : Number(proposed);
      if (!title) throw new PortalTradeError("MISSING_ITEM_TITLE", `السطر ${i + 1}: يرجى كتابة اسم/وصف البضاعة المطلوبة`, 400);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new PortalTradeError("INVALID_ORDER_QTY", `السطر ${i + 1}: الكمية يجب أن تكون أكبر من صفر`, 400);
      }
      if (!unitLabel) throw new PortalTradeError("MISSING_UNIT", `السطر ${i + 1}: يرجى تحديد وحدة القياس`, 400);
      if (!Number.isFinite(mult) || mult <= 0) {
        throw new PortalTradeError("INVALID_MULTIPLIER", `السطر ${i + 1}: معامل التحويل يجب أن يكون أكبر من صفر`, 400);
      }
      if (!Number.isFinite(proposedNum) || proposedNum < 0) {
        throw new PortalTradeError("INVALID_PRICE", `السطر ${i + 1}: السعر المقترح يجب أن يكون صفراً أو أكبر`, 400);
      }
      const unitPrice = round2Decimal(proposedNum);
      prepared.push({
        lineOrder: i + 1,
        itemId: null,
        catalogBoardItemId: null,
        variantId: null,
        itemTitle: title,
        requestedQty: qty,
        unitCode: "OTHER",
        unitLabel,
        customUnitLabel: unitLabel,
        unitPrice,
        lineTotal: dMul(qty, unitPrice, 2),
        saleMode: String(raw.saleMode || "BULK").toUpperCase() === "PARTIAL" ? "PARTIAL" : "BULK",
        notes: raw.notes ? cleanText(raw.notes, 300) : null,
        optionValuesJson: "{}",
        multiplierToBase: mult,
        baseQty: dMul(qty, mult, 4),
        appliedOfferId: null,
        discountTotal: 0,
        bonusQty: 0,
        referenceImageUrl: isValidSafeItemImageUrl(raw.referenceImageUrl ?? raw.imageUrl),
      });
    });
    return { lines: prepared, warnings };
  }

  // catalog_order: intensive catalogue lines (server-priced) and/or legacy published board lines
  const intensiveInputs: Array<{ index: number; input: PortalQuoteLineInput }> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (raw.inventoryItemId) {
      intensiveInputs.push({
        index: i,
        input: {
          inventoryItemId: String(raw.inventoryItemId),
          variantId: raw.variantId ? String(raw.variantId) : null,
          unitCode: raw.unitCode ? String(raw.unitCode) : null,
          saleMode: raw.saleMode ? String(raw.saleMode) : "BULK",
          pricingMode: raw.pricingMode ? String(raw.pricingMode) : "QTY",
          requestedAmount:
            raw.requestedAmount !== undefined && raw.requestedAmount !== null && raw.requestedAmount !== ""
              ? Number(raw.requestedAmount)
              : null,
          qty: Number(raw.qty ?? raw.requestedQty),
          optionValueIds: Array.isArray(raw.optionValueIds) ? raw.optionValueIds.map(String) : [],
          optionLabels:
            raw.optionLabels && typeof raw.optionLabels === "object" && !Array.isArray(raw.optionLabels)
              ? (raw.optionLabels as Record<string, string>)
              : undefined,
          notes: raw.notes ? String(raw.notes) : null,
        },
      });
    } else if (raw.catalogBoardItemId) {
      const board = await prisma.portalCatalogBoardItem.findFirst({
        where: { id: String(raw.catalogBoardItemId), isPublished: true },
      });
      if (!board) {
        throw new PortalTradeError("ITEM_NOT_AVAILABLE", `السطر ${i + 1}: الصنف المنشور غير متاح`, 422);
      }
      const pricingMode = normalizeLinePricingMode(raw.pricingMode);
      const saleMode = String(raw.saleMode || "BULK").toUpperCase() === "PARTIAL" ? "PARTIAL" : "BULK";
      const price =
        saleMode === "PARTIAL" && toDecimalNumber(board.partialUnitPrice, 0) > 0
          ? round2Decimal(toDecimalNumber(board.partialUnitPrice, 0))
          : round2Decimal(toDecimalNumber(board.unitPrice, 0));
      const mult = saleMode === "PARTIAL" ? 1 : Math.max(0.0001, toDecimalNumber(board.multiplierToBase, 1));
      let qty = round4Decimal(Number(raw.qty ?? raw.requestedQty));
      let lineTotal = dMul(qty, price, 2);
      let optionValuesJson = "{}";
      if (pricingMode === "AMOUNT") {
        const calc = resolveLineAmountPricing({
          pricingMode: "AMOUNT",
          unitPrice: price,
          requestedAmount:
            raw.requestedAmount !== undefined && raw.requestedAmount !== null
              ? Number(raw.requestedAmount)
              : null,
          factorToBase: mult,
          allowPartial: true,
        });
        if (!calc.ok) {
          throw new PortalTradeError(calc.code, `السطر ${i + 1}: ${calc.error}`, 422);
        }
        qty = calc.derivedQty;
        lineTotal = calc.effectiveLineTotal;
        optionValuesJson = JSON.stringify({
          pricingMode: "AMOUNT",
          requestedAmount: calc.requestedAmount,
        });
      } else if (!Number.isFinite(qty) || qty <= 0) {
        throw new PortalTradeError("INVALID_ORDER_QTY", `السطر ${i + 1}: الكمية يجب أن تكون أكبر من صفر`, 422);
      }
      prepared.push({
        lineOrder: i + 1,
        itemId: board.inventoryItemId,
        catalogBoardItemId: board.id,
        variantId: null,
        itemTitle: board.titleAr,
        requestedQty: qty,
        unitCode: saleMode === "PARTIAL" ? "PARTIAL" : board.unitCode,
        unitLabel:
          saleMode === "PARTIAL"
            ? board.partialUnitLabel || "تجزئة"
            : board.customUnitLabel || board.bulkUnitLabel || board.unitLabel,
        customUnitLabel: board.customUnitLabel,
        unitPrice: price,
        lineTotal,
        saleMode,
        notes: raw.notes ? cleanText(raw.notes, 300) : null,
        optionValuesJson,
        multiplierToBase: mult,
        baseQty: dMul(qty, mult, 4),
        appliedOfferId: null,
        discountTotal: 0,
        bonusQty: 0,
        referenceImageUrl: isValidSafeItemImageUrl(raw.referenceImageUrl ?? raw.imageUrl),
      });
    } else {
      throw new PortalTradeError(
        "MISSING_ITEM",
        `السطر ${i + 1}: يرجى اختيار صنف من الكتالوج (أو استخدم تسجيل بضائع مخصصة)`,
        400
      );
    }
  }

  if (intensiveInputs.length > 0) {
    const quote = await quotePortalCatalogLines({
      tenantSlug: ctx.tenantSlug,
      clientTier: ctx.account.clientType || null,
      lines: intensiveInputs.map((x) => x.input),
    });
    if (quote.errors.length > 0) {
      throw new PortalTradeError(
        quote.errors[0].code,
        quote.errors.map((e) => e.error).join(" ؛ "),
        422,
        quote.errors
      );
    }
    quote.lines.forEach((l, qi) => {
      const originalIndex = intensiveInputs[qi].index;
      if (l.stockWarning) warnings.push(`السطر ${originalIndex + 1}: ${l.stockWarning}`);
      prepared.push({
        lineOrder: originalIndex + 1,
        itemId: l.inventoryItemId,
        catalogBoardItemId: null,
        variantId: l.variantId,
        itemTitle: l.itemTitle,
        requestedQty: l.qty,
        unitCode: l.unitCode,
        unitLabel: l.unitLabel,
        customUnitLabel: null,
        unitPrice: l.unitPrice,
        lineTotal: l.lineTotal,
        saleMode: l.saleMode,
        notes: l.notes,
        optionValuesJson: JSON.stringify(l.optionValues),
        multiplierToBase: l.multiplierToBase,
        baseQty: l.baseQty,
        appliedOfferId: l.appliedOfferId,
        discountTotal: l.discountTotal,
        bonusQty: l.bonusQty,
      });
    });
  }

  prepared.sort((a, b) => a.lineOrder - b.lineOrder);
  return { lines: prepared, warnings };
}

interface PreparedFulfillment {
  fulfillmentPreference: "delivery" | "branch_pickup";
  requestedDeliveryDate: string | null;
  deliveryAddress: string | null;
  pickupType: string;
  pickupLocation: string;
}

function prepareFulfillment(
  ctx: PortalClientContext,
  input: PortalSubmissionInput,
  strict: boolean
): PreparedFulfillment {
  const pref = String(input.fulfillmentPreference || "branch_pickup").trim().toLowerCase();
  if (pref !== "delivery" && pref !== "branch_pickup") {
    throw new PortalTradeError("INVALID_FULFILLMENT", "طريقة الاستلام يجب أن تكون توصيل أو استلام من الفرع", 400);
  }
  const date = input.requestedDeliveryDate ? String(input.requestedDeliveryDate).trim() : "";
  if (date) {
    if (!isValidYmd(date)) {
      throw new PortalTradeError("INVALID_DELIVERY_DATE", "صيغة تاريخ التسليم المطلوب غير صحيحة", 400);
    }
    if (strict && date < todayYmdUtc()) {
      throw new PortalTradeError("PAST_DELIVERY_DATE", "تاريخ التسليم المطلوب لا يمكن أن يكون في الماضي", 400);
    }
  }
  if (pref === "delivery") {
    const address = cleanText(input.deliveryAddress, 300);
    if (strict && !address) {
      throw new PortalTradeError("MISSING_DELIVERY_ADDRESS", "يرجى إدخال عنوان التوصيل", 400);
    }
    return {
      fulfillmentPreference: "delivery",
      requestedDeliveryDate: date || null,
      deliveryAddress: address || null,
      pickupType: "OTHER",
      pickupLocation: address ? `توصيل: ${address}` : "توصيل (العنوان قيد التحديد)",
    };
  }
  const branch = cleanText(input.pickupLocation, 200) || cleanText(ctx.account.preferredPickup, 200) || "الفرع الرئيسي";
  return {
    fulfillmentPreference: "branch_pickup",
    requestedDeliveryDate: date || null,
    deliveryAddress: null,
    pickupType: "BRANCH",
    pickupLocation: branch,
  };
}

async function postSystemThreadMessageTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    clientAccountId: string;
    requestId?: string | null;
    returnRequestId?: string | null;
    body: string;
    messageType?: "STATUS" | "POD" | "TEXT";
  }
) {
  return tx.clientPortalThreadMessage.create({
    data: {
      tenantSlug: params.tenantSlug,
      clientAccountId: params.clientAccountId,
      requestId: params.requestId ?? null,
      returnRequestId: params.returnRequestId ?? null,
      contextType: params.returnRequestId ? "RETURN" : params.requestId ? "ORDER" : "GENERAL",
      senderType: "SYSTEM",
      senderName: "النظام",
      messageType: params.messageType || "STATUS",
      body: params.body,
    },
  });
}

const SUBMISSION_INCLUDE = { lines: { orderBy: { lineOrder: "asc" as const } } } satisfies Prisma.ClientGoodsRequestInclude;
type SubmissionRow = Prisma.ClientGoodsRequestGetPayload<{ include: typeof SUBMISSION_INCLUDE }>;

export function serializePortalSubmission(
  row: SubmissionRow,
  extras?: { unreadMessages?: number; returnsCount?: number }
) {
  const base = serializeRequest(row);
  const lifecycle = deriveClientLifecycleStatus(row);
  const lineExtras = new Map(row.lines.map((l) => [l.id, l]));
  const {
    staffNotes: _staffNotes,
    approvedByUserId: _approvedByUserId,
    returnedByUserId: _returnedByUserId,
    linkedDraftId: _linkedDraftId,
    linkedSalesRecordId: _linkedSalesRecordId,
    reservedSummary: _reservedSummary,
    ...safe
  } = base;
  void _staffNotes;
  void _approvedByUserId;
  void _returnedByUserId;
  void _linkedDraftId;
  void _linkedSalesRecordId;
  void _reservedSummary;

  return {
    ...safe,
    lifecycleStatus: lifecycle,
    lifecycleLabelAr: CLIENT_LIFECYCLE_LABELS_AR[lifecycle],
    timeline: buildLifecycleTimeline({ ...row, current: lifecycle }),
    fulfillmentPreference: row.fulfillmentPreference,
    fulfillmentLabelAr: row.fulfillmentPreference === "delivery" ? "توصيل" : "استلام من الفرع",
    requestedDeliveryDate: row.requestedDeliveryDate,
    requestedDeliveryDateDmy: row.requestedDeliveryDate ? formatIsoToDmy(row.requestedDeliveryDate) : null,
    deliveryAddress: row.deliveryAddress,
    clientNotes: String(parseJsonObject(row.customDataJson).clientNotes || "") || null,
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    submittedAtDisplay: row.submittedAt ? formatIsoToDmyTime(row.submittedAt) : null,
    dispatchedAtDisplay: row.dispatchedAt ? formatIsoToDmyTime(row.dispatchedAt) : null,
    deliveredAtDisplay: row.deliveredAt ? formatIsoToDmyTime(row.deliveredAt) : null,
    podConfirmedAt: row.podConfirmedAt ? row.podConfirmedAt.toISOString() : null,
    podConfirmedAtDisplay: row.podConfirmedAt ? formatIsoToDmyTime(row.podConfirmedAt) : null,
    podOutcome: row.podOutcome,
    podNotes: row.podNotes,
    canEditDraft: lifecycle === "draft",
    canSubmitDraft: lifecycle === "draft",
    canCancel: lifecycle === "draft" || lifecycle === "submitted" || lifecycle === "under_review",
    canConfirmPod:
      !row.podConfirmedAt &&
      (lifecycle === "dispatched" || lifecycle === "delivered" || lifecycle === "partially_delivered"),
    canRequestReturn: lifecycle === "delivered" || lifecycle === "partially_delivered",
    unreadMessages: extras?.unreadMessages ?? 0,
    returnsCount: extras?.returnsCount ?? 0,
    lines: safe.lines.map((l) => {
      const raw = lineExtras.get(l.id);
      return {
        ...l,
        variantId: raw?.variantId ?? null,
        optionValues: parseJsonObject(raw?.optionValuesJson),
        multiplierToBase: toDecimalNumber(raw?.multiplierToBase, 1),
        baseQty: toDecimalNumber(raw?.baseQty, 0),
        appliedOfferId: raw?.appliedOfferId ?? null,
        discountTotal: toDecimalNumber(raw?.discountTotal, 0),
        bonusQty: toDecimalNumber(raw?.bonusQty, 0),
        referenceImageUrl: raw?.referenceImageUrl ?? null,
        deliveredQty:
          raw?.deliveredQty !== null && raw?.deliveredQty !== undefined
            ? toDecimalNumber(raw.deliveredQty, 0)
            : null,
      };
    }),
  };
}

async function findOwnedSubmission(db: Tx | typeof prisma, ctx: PortalClientContext, requestId: string) {
  const row = await db.clientGoodsRequest.findFirst({
    where: { id: requestId, clientAccountId: ctx.account.id, tenantSlug: ctx.tenantSlug },
    include: SUBMISSION_INCLUDE,
  });
  if (!row) {
    throw new PortalTradeError("NOT_FOUND", "الطلب غير موجود ضمن حسابك", 404);
  }
  return row;
}

export async function createPortalSubmission(ctx: PortalClientContext, input: PortalSubmissionInput) {
  const sector = await assertClientCanTrade(ctx, input.sectorType || "COMMERCIAL");
  const submissionType =
    String(input.submissionType || "catalog_order").trim() === "client_goods_registration"
      ? "client_goods_registration"
      : "catalog_order";
  const isDraft = String(input.mode || "SUBMIT").trim().toUpperCase() === "DRAFT";
  const fulfillment = prepareFulfillment(ctx, input, !isDraft);
  const { lines, warnings } = await prepareSubmissionLines(ctx, submissionType, input.lines || []);
  const totalEstimated = lines.reduce((s, l) => dAdd(s, l.lineTotal, 2), 0);

  const creditStatus = await evaluateCustomerCreditStatus(prisma, {
    tenantSlug: ctx.tenantSlug,
    customerId: ctx.account.customerId,
    additionalAmount: totalEstimated,
    fallbackTier: ctx.account.clientType,
  }).catch(() => null);

  if (!isDraft && creditStatus) {
    const portalCfg = await getTenantFormConfig().catch(() => null);
    if (portalCfg?.blockPortalOrdersOnOverdueInvoices && creditStatus.hasOverdueBalance) {
      throw new PortalTradeError(
        "PORTAL_OVERDUE_INVOICES_BLOCK",
        `⛔ لا يمكن إرسال الطلب لوجود ${creditStatus.overdueInvoiceCount} فاتورة متأخرة السداد بإجمالي ${creditStatus.overdueBalance.toLocaleString("en-US")} YER. يرجى تسوية المتأخرات أولاً.`,
        409
      );
    }
    if (portalCfg?.blockPortalOrdersOnCreditLimit && creditStatus.exceedsCreditLimit) {
      throw new PortalTradeError(
        "PORTAL_CREDIT_LIMIT_EXCEEDED",
        `⛔ تم إيقاف الطلب لتجاوز الحد الائتماني المسموح (${creditStatus.creditLimit.toLocaleString("en-US")} YER)؛ الرصيد المتوقع (${creditStatus.projectedReceivable.toLocaleString("en-US")} YER).`,
        409
      );
    }
  }

  const prefix = submissionType === "client_goods_registration" ? "CGR" : "CREQ";
  const requestNumber = `${prefix}-${ymdCompact()}-${randomSuffix()}${randomSuffix()}`;
  const now = new Date();

  const { created, waDraft } = await prisma.$transaction(async (tx) => {
    const row = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: ctx.tenantSlug,
        requestNumber,
        clientAccountId: ctx.account.id,
        customerId: ctx.account.customerId,
        sectorType: sector,
        submissionType,
        status: isDraft ? "DRAFT" : "PENDING_REVIEW",
        lifecycleStatus: isDraft ? "draft" : "submitted",
        submittedAt: isDraft ? null : now,
        pickupType: fulfillment.pickupType,
        pickupLocation: fulfillment.pickupLocation,
        pickupNotes: input.clientNotes ? cleanMultiline(input.clientNotes, 1000) : null,
        fulfillmentPreference: fulfillment.fulfillmentPreference,
        requestedDeliveryDate: fulfillment.requestedDeliveryDate,
        deliveryAddress: fulfillment.deliveryAddress,
        customDataJson: JSON.stringify({
          portalChannel: "portal_v3",
          clientNotes: input.clientNotes ? cleanMultiline(input.clientNotes, 1000) : "",
        }),
        totalEstimated,
        totalConfirmed: 0,
        currency: "YER",
        lines: { create: lines },
      },
      include: SUBMISSION_INCLUDE,
    });

    const draft = !isDraft ? await onSubmissionSubmittedTx(tx, ctx, row) : null;
    return { created: row, waDraft: draft };
  });

  const combinedWarnings = [
    ...warnings,
    ...(creditStatus?.warnings || []),
  ];

  if (!isDraft) {
    if (waDraft?.status === "QUEUED") {
      await triggerAutoWhatsAppAfterCommit(ctx.tenantSlug, waDraft);
    }
    await notifyStaffOfSubmission(ctx, created).catch(() => null);
  }
  return { submission: serializePortalSubmission(created), warnings: combinedWarnings, creditStatus };
}

async function onSubmissionSubmittedTx(tx: Tx, ctx: PortalClientContext, row: SubmissionRow) {
  await postSystemThreadMessageTx(tx, {
    tenantSlug: ctx.tenantSlug,
    clientAccountId: ctx.account.id,
    requestId: row.id,
    body: `تم استلام ${row.submissionType === "client_goods_registration" ? "طلب تسجيل البضائع" : "طلب الشراء"} رقم ${row.requestNumber} وهو الآن بانتظار المراجعة.`,
  });
  const profile = await tx.enterpriseProfile.findUnique({ where: { id: "default" } }).catch(() => null);
  return createWhatsAppDraftTx(tx, {
    tenantSlug: ctx.tenantSlug,
    idempotencyKey: `wa:received:${row.id}`,
    eventType: "REQUEST_RECEIVED",
    clientAccountId: ctx.account.id,
    customerId: ctx.account.customerId,
    requestId: row.id,
    recipientName: ctx.account.fullName,
    recipientPhone: ctx.account.phone,
    variables: {
      companyName: profile?.legalNameAr || "المنشأة",
      requestNumber: row.requestNumber,
      pickupLocation: row.pickupLocation,
      linesSummary: row.lines.map((l) => `- ${l.itemTitle}: ${toDecimalNumber(l.requestedQty, 0)} ${l.unitLabel}`).join("\n"),
      totalAmount: toDecimalNumber(row.totalEstimated, 0).toLocaleString("en-US"),
      currency: "YER",
    },
  }).catch(() => null);
}

async function notifyStaffOfSubmission(ctx: PortalClientContext, row: SubmissionRow) {
  await emitNotification({
    eventType: "SYSTEM_ALERT",
    severity: "INFO",
    titleAr: `طلب عميل جديد (${row.requestNumber})`,
    titleEn: `New client submission (${row.requestNumber})`,
    messageAr: `العميل ${ctx.account.fullName} أرسل ${row.submissionType === "client_goods_registration" ? "طلب تسجيل بضائع" : "طلب شراء"} بعدد ${row.lines.length} سطر (${row.fulfillmentPreference === "delivery" ? "توصيل" : "استلام من الفرع"}).`,
    messageEn: `Client ${ctx.account.fullName} submitted ${row.requestNumber}.`,
    targetTab: "customers",
    targetEntityType: "ClientGoodsRequest",
    targetEntityId: row.id,
  });
}

export async function listPortalSubmissions(
  ctx: PortalClientContext,
  params: { lifecycle?: string; submissionType?: string; search?: string; page?: number; pageSize?: number }
) {
  const where: Prisma.ClientGoodsRequestWhereInput = {
    tenantSlug: ctx.tenantSlug,
    clientAccountId: ctx.account.id,
    isHiddenByClient: false,
    ...(params.submissionType ? { submissionType: params.submissionType } : {}),
    ...(params.search
      ? {
          OR: [
            { requestNumber: { contains: params.search } },
            { lines: { some: { itemTitle: { contains: params.search } } } },
          ],
        }
      : {}),
  };
  const rows = await prisma.clientGoodsRequest.findMany({
    where,
    include: SUBMISSION_INCLUDE,
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  const ids = rows.map((r) => r.id);
  const [unreadRows, returnRows] = await Promise.all([
    ids.length
      ? prisma.clientPortalThreadMessage.groupBy({
          by: ["requestId"],
          where: {
            tenantSlug: ctx.tenantSlug,
            clientAccountId: ctx.account.id,
            requestId: { in: ids },
            senderType: { not: "CLIENT" },
            readByClientAt: null,
          },
          _count: { _all: true },
        })
      : Promise.resolve([] as Array<{ requestId: string | null; _count: { _all: number } }>),
    ids.length
      ? prisma.clientReturnRequest.groupBy({
          by: ["requestId"],
          where: { tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id, requestId: { in: ids } },
          _count: { _all: true },
        })
      : Promise.resolve([] as Array<{ requestId: string; _count: { _all: number } }>),
  ]);
  const unreadMap = new Map(unreadRows.map((r) => [r.requestId, r._count._all]));
  const returnsMap = new Map(returnRows.map((r) => [r.requestId, r._count._all]));

  const wantedLifecycle = normalizeLifecycle(params.lifecycle);
  const serialized = rows
    .map((r) =>
      serializePortalSubmission(r, {
        unreadMessages: unreadMap.get(r.id) || 0,
        returnsCount: returnsMap.get(r.id) || 0,
      })
    )
    .filter((s) => !wantedLifecycle || s.lifecycleStatus === wantedLifecycle);

  const pageSize = Math.min(200, Math.max(1, params.pageSize || 50));
  const page = Math.max(1, params.page || 1);
  const counts = CLIENT_LIFECYCLE_STATES.reduce<Record<string, number>>((acc, s) => {
    acc[s] = 0;
    return acc;
  }, {});
  for (const r of rows) counts[deriveClientLifecycleStatus(r)] += 1;

  return {
    submissions: serialized.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      pageSize,
      total: serialized.length,
      totalPages: Math.max(1, Math.ceil(serialized.length / pageSize)),
    },
    lifecycleCounts: counts,
  };
}

export async function getPortalSubmissionDetail(ctx: PortalClientContext, requestId: string) {
  const row = await findOwnedSubmission(prisma, ctx, requestId);
  const [messages, returns] = await Promise.all([
    listClientThreadMessages(ctx, { requestId: row.id }),
    prisma.clientReturnRequest.findMany({
      where: { tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id, requestId: row.id },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  return {
    submission: serializePortalSubmission(row, { returnsCount: returns.length }),
    messages: messages.messages,
    attachmentsSummary: messages.attachmentsSummary,
    threadContext: messages.threadContext,
    returns: returns.map(serializeReturnRequest),
  };
}

export async function updatePortalDraft(ctx: PortalClientContext, requestId: string, input: PortalSubmissionInput) {
  const existing = await findOwnedSubmission(prisma, ctx, requestId);
  if (deriveClientLifecycleStatus(existing) !== "draft") {
    throw new PortalTradeError("NOT_A_DRAFT", "لا يمكن تعديل الطلب بعد إرساله", 409);
  }
  await assertClientCanTrade(ctx, existing.sectorType);
  const submissionType = existing.submissionType === "client_goods_registration" ? "client_goods_registration" : "catalog_order";
  const fulfillment = prepareFulfillment(
    ctx,
    {
      fulfillmentPreference: input.fulfillmentPreference ?? existing.fulfillmentPreference,
      requestedDeliveryDate:
        input.requestedDeliveryDate !== undefined ? input.requestedDeliveryDate : existing.requestedDeliveryDate,
      deliveryAddress: input.deliveryAddress !== undefined ? input.deliveryAddress : existing.deliveryAddress,
      pickupLocation: input.pickupLocation ?? existing.pickupLocation,
    },
    false
  );
  const linePayload = Array.isArray(input.lines) && input.lines.length > 0 ? input.lines : null;
  const prepared = linePayload ? await prepareSubmissionLines(ctx, submissionType, linePayload) : null;
  const clientNotes =
    input.clientNotes !== undefined
      ? cleanMultiline(input.clientNotes, 1000)
      : String(parseJsonObject(existing.customDataJson).clientNotes || "");

  const updated = await prisma.$transaction(async (tx) => {
    if (prepared) {
      await tx.clientGoodsRequestLine.deleteMany({ where: { requestId: existing.id } });
      await tx.clientGoodsRequestLine.createMany({
        data: prepared.lines.map((l) => ({ ...l, requestId: existing.id })),
      });
    }
    const total = prepared
      ? prepared.lines.reduce((s, l) => dAdd(s, l.lineTotal, 2), 0)
      : toDecimalNumber(existing.totalEstimated, 0);
    return tx.clientGoodsRequest.update({
      where: { id: existing.id },
      data: {
        pickupType: fulfillment.pickupType,
        pickupLocation: fulfillment.pickupLocation,
        fulfillmentPreference: fulfillment.fulfillmentPreference,
        requestedDeliveryDate: fulfillment.requestedDeliveryDate,
        deliveryAddress: fulfillment.deliveryAddress,
        pickupNotes: clientNotes || null,
        customDataJson: JSON.stringify({ ...parseJsonObject(existing.customDataJson), clientNotes }),
        totalEstimated: total,
      },
      include: SUBMISSION_INCLUDE,
    });
  });
  return { submission: serializePortalSubmission(updated), warnings: prepared?.warnings || [] };
}

export async function submitPortalDraft(ctx: PortalClientContext, requestId: string) {
  const existing = await findOwnedSubmission(prisma, ctx, requestId);
  if (deriveClientLifecycleStatus(existing) !== "draft") {
    throw new PortalTradeError("NOT_A_DRAFT", "الطلب مُرسل بالفعل", 409);
  }
  await assertClientCanTrade(ctx, existing.sectorType);
  // Strict re-validation of fulfillment + server re-pricing before submission
  prepareFulfillment(
    ctx,
    {
      fulfillmentPreference: existing.fulfillmentPreference,
      requestedDeliveryDate: existing.requestedDeliveryDate,
      deliveryAddress: existing.deliveryAddress,
      pickupLocation: existing.pickupLocation,
    },
    true
  );
  const submissionType = existing.submissionType === "client_goods_registration" ? "client_goods_registration" : "catalog_order";
  const reprice = await prepareSubmissionLines(
    ctx,
    submissionType,
    existing.lines.map((l) => ({
      inventoryItemId: submissionType === "catalog_order" && !l.catalogBoardItemId ? l.itemId : undefined,
      catalogBoardItemId: l.catalogBoardItemId,
      variantId: l.variantId,
      unitCode: l.unitCode,
      saleMode: l.saleMode,
      qty: toDecimalNumber(l.requestedQty, 0),
      requestedQty: toDecimalNumber(l.requestedQty, 0),
      optionLabels: parseJsonObject(l.optionValuesJson),
      itemTitle: l.itemTitle,
      unitLabel: l.unitLabel,
      multiplierToBase: toDecimalNumber(l.multiplierToBase, 1),
      proposedUnitPrice: toDecimalNumber(l.unitPrice, 0),
      notes: l.notes,
    }))
  );

  const totalForSubmit =
    submissionType === "catalog_order"
      ? reprice.lines.reduce((s, l) => dAdd(s, l.lineTotal, 2), 0)
      : toDecimalNumber(existing.totalEstimated, 0);

  const creditStatus = await evaluateCustomerCreditStatus(prisma, {
    tenantSlug: ctx.tenantSlug,
    customerId: ctx.account.customerId,
    additionalAmount: totalForSubmit,
    fallbackTier: ctx.account.clientType,
  }).catch(() => null);

  if (creditStatus) {
    const portalCfg = await getTenantFormConfig().catch(() => null);
    if (portalCfg?.blockPortalOrdersOnOverdueInvoices && creditStatus.hasOverdueBalance) {
      throw new PortalTradeError(
        "PORTAL_OVERDUE_INVOICES_BLOCK",
        `⛔ لا يمكن إرسال الطلب لوجود ${creditStatus.overdueInvoiceCount} فاتورة متأخرة السداد بإجمالي ${creditStatus.overdueBalance.toLocaleString("en-US")} YER. يرجى تسوية المتأخرات أولاً.`,
        409
      );
    }
    if (portalCfg?.blockPortalOrdersOnCreditLimit && creditStatus.exceedsCreditLimit) {
      throw new PortalTradeError(
        "PORTAL_CREDIT_LIMIT_EXCEEDED",
        `⛔ تم إيقاف الطلب لتجاوز الحد الائتماني المسموح (${creditStatus.creditLimit.toLocaleString("en-US")} YER)؛ الرصيد المتوقع (${creditStatus.projectedReceivable.toLocaleString("en-US")} YER).`,
        409
      );
    }
  }

  const now = new Date();
  const { updated, waDraft } = await prisma.$transaction(async (tx) => {
    if (submissionType === "catalog_order") {
      await tx.clientGoodsRequestLine.deleteMany({ where: { requestId: existing.id } });
      await tx.clientGoodsRequestLine.createMany({
        data: reprice.lines.map((l) => ({ ...l, requestId: existing.id })),
      });
    }
    const row = await tx.clientGoodsRequest.update({
      where: { id: existing.id },
      data: {
        status: "PENDING_REVIEW",
        lifecycleStatus: "submitted",
        submittedAt: now,
        totalEstimated: totalForSubmit,
      },
      include: SUBMISSION_INCLUDE,
    });
    const draft = await onSubmissionSubmittedTx(tx, ctx, row);
    return { updated: row, waDraft: draft };
  });
  if (waDraft?.status === "QUEUED") {
    await triggerAutoWhatsAppAfterCommit(ctx.tenantSlug, waDraft);
  }
  await notifyStaffOfSubmission(ctx, updated).catch(() => null);
  return {
    submission: serializePortalSubmission(updated),
    warnings: [...reprice.warnings, ...(creditStatus?.warnings || [])],
    creditStatus,
  };
}

export async function cancelPortalSubmission(ctx: PortalClientContext, requestId: string, reason?: string) {
  const existing = await findOwnedSubmission(prisma, ctx, requestId);
  const current = deriveClientLifecycleStatus(existing);
  if (!canTransitionLifecycle(current, "cancelled") || !["draft", "submitted", "under_review"].includes(current)) {
    throw new PortalTradeError(
      "CANCEL_NOT_ALLOWED",
      `لا يمكن إلغاء الطلب في مرحلة (${CLIENT_LIFECYCLE_LABELS_AR[current]})، يرجى مراسلة المنشأة`,
      409
    );
  }
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.clientGoodsRequest.update({
      where: { id: existing.id },
      data: {
        status: "CANCELLED",
        lifecycleStatus: "cancelled",
        clientResponseNote: reason ? cleanText(reason, 500) : existing.clientResponseNote,
      },
      include: SUBMISSION_INCLUDE,
    });
    if (current !== "draft") {
      await postSystemThreadMessageTx(tx, {
        tenantSlug: ctx.tenantSlug,
        clientAccountId: ctx.account.id,
        requestId: row.id,
        body: `قام العميل بإلغاء الطلب ${row.requestNumber}${reason ? ` — السبب: ${cleanText(reason, 300)}` : ""}.`,
      });
    }
    return row;
  });
  return { submission: serializePortalSubmission(updated) };
}

export async function deletePortalDraft(ctx: PortalClientContext, requestId: string) {
  const existing = await findOwnedSubmission(prisma, ctx, requestId);
  if (deriveClientLifecycleStatus(existing) !== "draft") {
    throw new PortalTradeError("NOT_A_DRAFT", "يمكن حذف المسودات فقط", 409);
  }
  await prisma.$transaction(async (tx) => {
    await tx.clientPortalThreadMessage.deleteMany({ where: { tenantSlug: ctx.tenantSlug, requestId: existing.id } });
    await tx.clientGoodsRequest.delete({ where: { id: existing.id } });
  });
  return { deletedId: existing.id };
}

// ---------------------------------------------------------------------------
// 4. POD confirmation & lifecycle advance hook (consumed by Phase 4 ops engine)
// ---------------------------------------------------------------------------

export async function confirmPortalPod(
  ctx: PortalClientContext,
  requestId: string,
  input: { outcome?: string; notes?: string; deliveredLines?: Array<{ lineId: string; deliveredQty: number }> }
) {
  const existing = await findOwnedSubmission(prisma, ctx, requestId);
  const current = deriveClientLifecycleStatus(existing);
  if (existing.podConfirmedAt) {
    throw new PortalTradeError("POD_ALREADY_CONFIRMED", "تم تأكيد الاستلام مسبقاً", 409);
  }
  if (!["dispatched", "delivered", "partially_delivered"].includes(current)) {
    throw new PortalTradeError("POD_NOT_ELIGIBLE", "لا يمكن تأكيد الاستلام قبل شحن/تسليم الطلب", 409);
  }
  const outcome = String(input.outcome || "RECEIVED_IN_FULL").trim().toUpperCase();
  if (!["RECEIVED_IN_FULL", "RECEIVED_PARTIAL", "DISPUTED"].includes(outcome)) {
    throw new PortalTradeError("INVALID_POD_OUTCOME", "نتيجة الاستلام غير صحيحة", 400);
  }
  const notes = cleanText(input.notes, 1000);
  if (outcome !== "RECEIVED_IN_FULL" && !notes) {
    throw new PortalTradeError("POD_NOTES_REQUIRED", "يرجى توضيح ملاحظات الاستلام الجزئي أو الاعتراض", 400);
  }

  const lineMap = new Map(existing.lines.map((l) => [l.id, l]));
  const deliveredUpdates: Array<{ id: string; deliveredQty: number }> = [];
  if (outcome === "RECEIVED_PARTIAL") {
    const rows = Array.isArray(input.deliveredLines) ? input.deliveredLines : [];
    if (rows.length === 0) {
      throw new PortalTradeError("POD_LINES_REQUIRED", "يرجى تحديد الكميات المستلمة فعلياً لكل سطر", 400);
    }
    for (const r of rows) {
      const line = lineMap.get(String(r.lineId));
      if (!line) throw new PortalTradeError("INVALID_LINE", "سطر غير موجود في هذا الطلب", 400);
      const maxQty = toDecimalNumber(line.confirmedQty ?? line.requestedQty, 0);
      const dq = round4Decimal(Number(r.deliveredQty));
      if (!Number.isFinite(dq) || dq < 0 || dq > maxQty) {
        throw new PortalTradeError("INVALID_DELIVERED_QTY", `الكمية المستلمة لـ (${line.itemTitle}) يجب أن تكون بين 0 و ${maxQty}`, 400);
      }
      deliveredUpdates.push({ id: line.id, deliveredQty: dq });
    }
  }

  const now = new Date();
  const nextLifecycle: ClientLifecycleState =
    outcome === "RECEIVED_IN_FULL" ? "delivered" : outcome === "RECEIVED_PARTIAL" ? "partially_delivered" : current;

  const updated = await prisma.$transaction(async (tx) => {
    if (outcome === "RECEIVED_IN_FULL") {
      for (const l of existing.lines) {
        await tx.clientGoodsRequestLine.update({
          where: { id: l.id },
          data: { deliveredQty: l.confirmedQty ?? l.requestedQty },
        });
      }
    } else {
      for (const u of deliveredUpdates) {
        await tx.clientGoodsRequestLine.update({ where: { id: u.id }, data: { deliveredQty: u.deliveredQty } });
      }
    }
    const row = await tx.clientGoodsRequest.update({
      where: { id: existing.id },
      data: {
        lifecycleStatus: nextLifecycle,
        deliveredAt: nextLifecycle === "delivered" || nextLifecycle === "partially_delivered" ? existing.deliveredAt ?? now : existing.deliveredAt,
        podConfirmedAt: now,
        podConfirmedByName: ctx.account.fullName,
        podOutcome: outcome,
        podNotes: notes || null,
      },
      include: SUBMISSION_INCLUDE,
    });
    await postSystemThreadMessageTx(tx, {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      requestId: row.id,
      messageType: "POD",
      body:
        outcome === "RECEIVED_IN_FULL"
          ? `أكد العميل استلام الطلب ${row.requestNumber} كاملاً.`
          : outcome === "RECEIVED_PARTIAL"
          ? `أكد العميل استلاماً جزئياً للطلب ${row.requestNumber}: ${notes}`
          : `سجل العميل اعتراضاً على تسليم الطلب ${row.requestNumber}: ${notes}`,
    });
    return row;
  });
  return { submission: serializePortalSubmission(updated) };
}

/**
 * Staff / ops-side lifecycle advance hook with strict transition validation.
 * Phase 4 (outbound/dispatch engine) calls this to sync live status back to Core 1.
 */
export async function advanceClientOrderLifecycleTx(
  tx: Tx,
  params: { tenantSlug: string; requestId: string; to: ClientLifecycleState; actorName: string; note?: string }
) {
  const row = await tx.clientGoodsRequest.findFirst({
    where: { id: params.requestId, tenantSlug: params.tenantSlug },
  });
  if (!row) throw new PortalTradeError("NOT_FOUND", "الطلب غير موجود ضمن نطاق المنشأة", 404);
  const current = deriveClientLifecycleStatus(row);
  if (current === params.to) {
    // Idempotent replay when already in target lifecycle state (e.g. client confirmed POD before staff RECORD_DELIVERY)
    if ((params.to === "delivered" || params.to === "partially_delivered") && !row.deliveredAt) {
      return tx.clientGoodsRequest.update({
        where: { id: row.id },
        data: { deliveredAt: new Date() },
      });
    }
    return row;
  }
  const allowPreAccountingPodReconcile =
    !row.linkedInvoiceId &&
    Boolean(row.podConfirmedAt) &&
    current === "delivered" &&
    params.to === "partially_delivered";
  if (!canTransitionLifecycle(current, params.to) && !allowPreAccountingPodReconcile) {
    throw new PortalTradeError(
      "INVALID_LIFECYCLE_TRANSITION",
      `لا يمكن الانتقال من (${CLIENT_LIFECYCLE_LABELS_AR[current]}) إلى (${CLIENT_LIFECYCLE_LABELS_AR[params.to]})`,
      409
    );
  }
  const now = new Date();
  const legacyStatus =
    params.to === "cancelled"
      ? "CANCELLED"
      : params.to === "confirmed"
      ? "CONFIRMED"
      : params.to === "submitted" || params.to === "under_review"
      ? "PENDING_REVIEW"
      : row.status;
  const updated = await tx.clientGoodsRequest.update({
    where: { id: row.id },
    data: {
      lifecycleStatus: params.to,
      status: legacyStatus,
      ...(params.to === "under_review" ? { reviewedAt: row.reviewedAt ?? now, reviewedByName: params.actorName } : {}),
      ...(params.to === "confirmed" ? { approvedAt: row.approvedAt ?? now, approvedByName: params.actorName } : {}),
      ...(params.to === "outbound_picking" ? { readyAt: row.readyAt ?? now } : {}),
      ...(params.to === "dispatched" ? { dispatchedAt: now } : {}),
      ...(params.to === "delivered" || params.to === "partially_delivered" ? { deliveredAt: now } : {}),
    },
  });
  await postSystemThreadMessageTx(tx, {
    tenantSlug: params.tenantSlug,
    clientAccountId: row.clientAccountId,
    requestId: row.id,
    body: `تم تحديث حالة الطلب ${row.requestNumber} إلى: ${CLIENT_LIFECYCLE_LABELS_AR[params.to]}${params.note ? ` — ${cleanText(params.note, 300)}` : ""}`,
  });
  if (params.to === "confirmed") {
    const clientAcc = await tx.clientPortalAccount.findFirst({
      where: { id: row.clientAccountId, tenantSlug: params.tenantSlug },
      select: { fullName: true, tradeName: true, phone: true, customerId: true },
    });
    const profile = await tx.enterpriseProfile.findUnique({ where: { id: "default" } }).catch(() => null);
    if (clientAcc?.phone) {
      await createWhatsAppDraftTx(tx, {
        tenantSlug: params.tenantSlug,
        idempotencyKey: `wa:confirmed:${row.id}`,
        eventType: "REQUEST_CONFIRMED",
        clientAccountId: row.clientAccountId,
        customerId: clientAcc.customerId,
        requestId: row.id,
        recipientName: clientAcc.tradeName || clientAcc.fullName,
        recipientPhone: clientAcc.phone,
        variables: {
          companyName: profile?.legalNameAr || "المنشأة",
          requestNumber: row.requestNumber,
          pickupLocation: row.pickupLocation,
          totalAmount: toDecimalNumber(row.totalConfirmed || row.totalEstimated, 0).toLocaleString("en-US"),
          currency: row.currency || "YER",
        },
      }).catch(() => null);
    }
  }
  return updated;
}

// ---------------------------------------------------------------------------
// 5. End-to-end threads
// ---------------------------------------------------------------------------

type ThreadRow = Prisma.ClientPortalThreadMessageGetPayload<Record<string, never>>;

function serializeThreadMessage(m: ThreadRow, audience: "CLIENT" | "STAFF") {
  let offer: Record<string, unknown> | null = null;
  let meta: Record<string, unknown> | null = null;
  if (m.messageType === "OFFER_CARD" && m.offerJson) {
    offer = parseJsonObject(m.offerJson);
  } else if (m.offerJson) {
    const parsed = parseJsonObject(m.offerJson);
    if (parsed.meta && typeof parsed.meta === "object" && !Array.isArray(parsed.meta)) {
      meta = parsed.meta as Record<string, unknown>;
    }
  }
  const attachments = parseJsonArray<PortalAttachmentRef>(m.attachmentsJson).map((a) => {
    const kind = a.kind || inferThreadAttachmentKind(a.name, a.mimeType);
    const downloadUrl =
      a.downloadUrl ||
      (a.url.startsWith("/api/portal/thread-file/")
        ? `${a.url}${a.url.includes("?") ? "&" : "?"}download=1&name=${encodeURIComponent(a.name)}`
        : a.url);
    return {
      ...a,
      kind,
      downloadUrl,
    };
  });
  const isReadByPeer =
    m.senderType === "CLIENT"
      ? Boolean(m.readByStaffAt)
      : m.senderType === "STAFF"
        ? Boolean(m.readByClientAt)
        : true;

  return {
    id: m.id,
    requestId: m.requestId,
    returnRequestId: m.returnRequestId,
    contextType: m.contextType,
    senderType: m.senderType,
    senderName: m.senderName,
    ...(audience === "STAFF" ? { senderId: m.senderId, clientAccountId: m.clientAccountId } : {}),
    messageType: m.messageType,
    body: m.body,
    attachments,
    offer,
    meta,
    offerStatus: m.offerStatus,
    offerRespondedAt: m.offerRespondedAt ? m.offerRespondedAt.toISOString() : null,
    isMine: audience === m.senderType,
    isReadByPeer,
    readByClientAt: m.readByClientAt ? m.readByClientAt.toISOString() : null,
    readByStaffAt: m.readByStaffAt ? m.readByStaffAt.toISOString() : null,
    createdAt: m.createdAt.toISOString(),
    createdAtDisplay: formatIsoToDmyTime(m.createdAt),
  };
}

export interface ThreadAttachmentSummaryItem {
  id: string;
  messageId: string;
  senderType: string;
  senderName: string;
  name: string;
  url: string;
  downloadUrl: string;
  mimeType: string | null;
  sizeBytes: number | null;
  kind: ThreadAttachmentKind | "file";
  createdAt: string;
  createdAtDisplay: string;
}

export function collectThreadAttachments(
  messages: Array<ReturnType<typeof serializeThreadMessage>>
): ThreadAttachmentSummaryItem[] {
  const list: ThreadAttachmentSummaryItem[] = [];
  for (const m of messages) {
    for (let idx = 0; idx < m.attachments.length; idx++) {
      const a = m.attachments[idx];
      list.push({
        id: a.id || `${m.id}_${idx}`,
        messageId: m.id,
        senderType: m.senderType,
        senderName: m.senderName,
        name: a.name,
        url: a.url,
        downloadUrl: a.downloadUrl || a.url,
        mimeType: a.mimeType || null,
        sizeBytes: typeof a.sizeBytes === "number" ? a.sizeBytes : null,
        kind: a.kind || inferThreadAttachmentKind(a.name, a.mimeType),
        createdAt: a.uploadedAt || m.createdAt,
        createdAtDisplay: m.createdAtDisplay,
      });
    }
  }
  return list.reverse();
}

async function buildThreadContextSummary(params: {
  tenantSlug: string;
  requestId?: string | null;
  returnRequestId?: string | null;
  clientAccountId?: string | null;
}) {
  let effectiveRequestId = params.requestId || null;
  let effectiveClientId = params.clientAccountId || null;
  let returnSummary: ReturnType<typeof serializeReturnRequest> | null = null;

  if (params.returnRequestId) {
    const rr = await prisma.clientReturnRequest.findFirst({
      where: { id: params.returnRequestId, tenantSlug: params.tenantSlug },
    });
    if (rr) {
      returnSummary = serializeReturnRequest(rr);
      effectiveClientId = effectiveClientId || rr.clientAccountId;
      effectiveRequestId = effectiveRequestId || rr.requestId;
    }
  }

  let orderSummary: Record<string, unknown> | null = null;
  if (effectiveRequestId) {
    const ord = await prisma.clientGoodsRequest.findFirst({
      where: { id: effectiveRequestId, tenantSlug: params.tenantSlug },
      include: SUBMISSION_INCLUDE,
    });
    if (ord) {
      effectiveClientId = effectiveClientId || ord.clientAccountId;
      const serialized = serializePortalSubmission(ord);
      const itemIds = serialized.lines.map((l) => l.itemId).filter((x): x is string => Boolean(x));
      const skuByItemId = new Map<string, string>();
      if (itemIds.length > 0) {
        const items = await prisma.inventoryItem.findMany({
          where: { id: { in: itemIds }, tenantSlug: params.tenantSlug },
          select: { id: true, sku: true },
        });
        for (const it of items) skuByItemId.set(it.id, it.sku);
      }
      orderSummary = {
        id: serialized.id,
        requestNumber: serialized.requestNumber,
        orderTypeLabelAr:
          ord.submissionType === "client_goods_registration" ? "تسجيل بضائع" : "طلب شراء",
        lifecycleStatus: serialized.lifecycleStatus,
        lifecycleLabelAr: serialized.lifecycleLabelAr,
        timeline: serialized.timeline,
        totalEstimated: serialized.totalEstimated,
        totalConfirmed: serialized.totalConfirmed,
        currency: serialized.currency,
        lines: serialized.lines.map((l) => ({
          id: l.id,
          itemId: l.itemId,
          sku: l.itemId ? skuByItemId.get(l.itemId) || null : null,
          itemTitle: l.itemTitle,
          requestedQty: l.requestedQty,
          confirmedQty: l.confirmedQty,
          deliveredQty: l.deliveredQty,
          unitLabel: l.displayUnitLabel,
          unitPrice: l.unitPrice,
          lineTotal: l.lineTotal,
        })),
      };
    }
  }

  let clientSummary: Record<string, unknown> | null = null;
  if (effectiveClientId) {
    const acc = await prisma.clientPortalAccount.findFirst({
      where: { id: effectiveClientId, tenantSlug: params.tenantSlug },
      select: { id: true, fullName: true, tradeName: true, phone: true, clientType: true },
    });
    if (acc) clientSummary = acc;
  }

  let recentOrderRefs: Array<{ id: string; requestNumber: string; lifecycleLabelAr: string }> = [];
  let orderReturns: Array<{ id: string; returnNumber: string; reasonLabelAr: string; status: string }> = [];
  if (effectiveClientId) {
    const [recentOrders, recentReturns] = await Promise.all([
      prisma.clientGoodsRequest.findMany({
        where: { tenantSlug: params.tenantSlug, clientAccountId: effectiveClientId },
        orderBy: { createdAt: "desc" },
        take: 6,
        select: { id: true, requestNumber: true, status: true, lifecycleStatus: true, reviewedAt: true },
      }),
      prisma.clientReturnRequest.findMany({
        where: {
          tenantSlug: params.tenantSlug,
          clientAccountId: effectiveClientId,
          ...(effectiveRequestId ? { requestId: effectiveRequestId } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 6,
      }),
    ]);
    recentOrderRefs = recentOrders.map((ro) => ({
      id: ro.id,
      requestNumber: ro.requestNumber,
      lifecycleLabelAr: CLIENT_LIFECYCLE_LABELS_AR[deriveClientLifecycleStatus(ro)],
    }));
    orderReturns = recentReturns.map((rr) => ({
      id: rr.id,
      returnNumber: rr.returnNumber,
      reasonLabelAr: RETURN_REASON_LABELS_AR[rr.reasonCode] || rr.reasonCode,
      status: rr.status,
    }));
  }

  const orderLines = Array.isArray(orderSummary?.lines)
    ? (orderSummary.lines as Array<Record<string, unknown>>)
    : [];

  return {
    kind: returnSummary ? "RETURN" : orderSummary ? "ORDER" : "GENERAL",
    requestId: (orderSummary?.id as string | undefined) || null,
    returnRequestId: returnSummary?.id || null,
    requestNumber: (orderSummary?.requestNumber as string | undefined) || null,
    returnNumber: returnSummary?.returnNumber || null,
    referenceNumber:
      returnSummary?.returnNumber || (orderSummary?.requestNumber as string | undefined) || null,
    lifecycleStatus: (orderSummary?.lifecycleStatus as string | undefined) || null,
    lifecycleLabelAr: (orderSummary?.lifecycleLabelAr as string | undefined) || null,
    clientName:
      (clientSummary?.tradeName as string | undefined) ||
      (clientSummary?.fullName as string | undefined) ||
      null,
    itemRefs: orderLines.map((l) => ({
      id: String(l.id || ""),
      itemId: l.itemId ? String(l.itemId) : null,
      itemName: String(l.itemTitle || ""),
      sku: l.sku ? String(l.sku) : null,
      qty: typeof l.requestedQty === "number" ? l.requestedQty : undefined,
      unitName: l.unitLabel ? String(l.unitLabel) : null,
    })),
    returnRefs: orderReturns,
    orderRefs: recentOrderRefs,
    order: orderSummary,
    returnRequest: returnSummary,
    client: clientSummary,
  };
}

async function assertThreadContextOwnedByClient(
  ctx: PortalClientContext,
  refs: { requestId?: string | null; returnRequestId?: string | null }
) {
  if (refs.requestId) {
    const r = await prisma.clientGoodsRequest.findFirst({
      where: { id: refs.requestId, tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
      select: { id: true },
    });
    if (!r) throw new PortalTradeError("NOT_FOUND", "المحادثة غير موجودة ضمن حسابك", 404);
  }
  if (refs.returnRequestId) {
    const r = await prisma.clientReturnRequest.findFirst({
      where: { id: refs.returnRequestId, tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
      select: { id: true },
    });
    if (!r) throw new PortalTradeError("NOT_FOUND", "المحادثة غير موجودة ضمن حسابك", 404);
  }
}

export async function listClientThreadMessages(
  ctx: PortalClientContext,
  refs: { requestId?: string | null; returnRequestId?: string | null }
) {
  await assertThreadContextOwnedByClient(ctx, refs);
  const where: Prisma.ClientPortalThreadMessageWhereInput = {
    tenantSlug: ctx.tenantSlug,
    clientAccountId: ctx.account.id,
    ...(refs.requestId ? { requestId: refs.requestId } : {}),
    ...(refs.returnRequestId ? { returnRequestId: refs.returnRequestId } : {}),
    ...(!refs.requestId && !refs.returnRequestId ? { contextType: "GENERAL" } : {}),
  };
  const rows = await prisma.clientPortalThreadMessage.findMany({ where, orderBy: { createdAt: "asc" }, take: 500 });
  const unreadIds = rows.filter((m) => m.senderType !== "CLIENT" && !m.readByClientAt).map((m) => m.id);
  if (unreadIds.length) {
    await prisma.clientPortalThreadMessage.updateMany({
      where: { id: { in: unreadIds }, tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
      data: { readByClientAt: new Date() },
    });
  }
  const serialized = rows.map((m) => serializeThreadMessage(m, "CLIENT"));
  const threadContext = await buildThreadContextSummary({
    tenantSlug: ctx.tenantSlug,
    requestId: refs.requestId,
    returnRequestId: refs.returnRequestId,
    clientAccountId: ctx.account.id,
  });
  return {
    messages: serialized,
    attachmentsSummary: collectThreadAttachments(serialized),
    threadContext,
  };
}

export async function getClientUnreadSummary(ctx: PortalClientContext) {
  const total = await prisma.clientPortalThreadMessage.count({
    where: {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      senderType: { not: "CLIENT" },
      readByClientAt: null,
    },
  });
  return { unreadTotal: total };
}

export async function postClientThreadMessage(
  ctx: PortalClientContext,
  input: {
    requestId?: string | null;
    returnRequestId?: string | null;
    body?: string;
    attachments?: unknown;
    meta?: ThreadMessageMetaInput | null;
  }
) {
  if (ctx.account.status !== "ACTIVE") {
    throw new PortalTradeError("ACCOUNT_NOT_ACTIVE", "حسابك بانتظار اعتماد إدارة المنشأة", 403);
  }
  const body = cleanMultiline(input.body, 2000);
  const attachments = normalizeAttachments(input.attachments);
  const cleanMeta = normalizeMessageMeta(input.meta);
  if (!body && attachments.length === 0) {
    throw new PortalTradeError("EMPTY_MESSAGE", "يرجى كتابة نص الرسالة", 400);
  }
  const refs = { requestId: input.requestId || null, returnRequestId: input.returnRequestId || null };
  await assertThreadContextOwnedByClient(ctx, refs);
  const msg = await prisma.clientPortalThreadMessage.create({
    data: {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      requestId: refs.requestId,
      returnRequestId: refs.returnRequestId,
      contextType: refs.returnRequestId ? "RETURN" : refs.requestId ? "ORDER" : "GENERAL",
      senderType: "CLIENT",
      senderId: ctx.account.id,
      senderName: ctx.account.tradeName || ctx.account.fullName,
      messageType: "TEXT",
      body: body || "📎 مرفق",
      attachmentsJson: JSON.stringify(attachments),
      ...(cleanMeta ? { offerJson: JSON.stringify({ meta: cleanMeta }) } : {}),
    },
  });
  await emitNotification({
    eventType: "SYSTEM_ALERT",
    severity: "INFO",
    titleAr: `رسالة جديدة من العميل ${ctx.account.fullName}`,
    titleEn: `New client message (${ctx.account.fullName})`,
    messageAr: body.slice(0, 200) || "مرفق جديد",
    messageEn: "New portal message",
    targetTab: "customers",
    targetEntityType: refs.requestId ? "ClientGoodsRequest" : "ClientPortalAccount",
    targetEntityId: refs.requestId || ctx.account.id,
  }).catch(() => null);
  return { message: serializeThreadMessage(msg, "CLIENT") };
}

interface OfferCardLine {
  lineId: string;
  proposedUnitPrice?: number;
  proposedQty?: number;
}

export async function respondToThreadOffer(
  ctx: PortalClientContext,
  input: { messageId: string; decision: string; note?: string }
) {
  const decision = String(input.decision || "").trim().toUpperCase();
  if (decision !== "ACCEPT" && decision !== "REJECT") {
    throw new PortalTradeError("INVALID_DECISION", "القرار يجب أن يكون قبول أو رفض", 400);
  }
  const msg = await prisma.clientPortalThreadMessage.findFirst({
    where: { id: String(input.messageId || ""), tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
  });
  if (!msg || msg.messageType !== "OFFER_CARD") {
    throw new PortalTradeError("NOT_FOUND", "بطاقة العرض غير موجودة ضمن حسابك", 404);
  }
  if (msg.offerStatus !== "PENDING") {
    throw new PortalTradeError("OFFER_ALREADY_RESOLVED", "تم الرد على هذا العرض مسبقاً", 409);
  }
  const offer = parseJsonObject(msg.offerJson);
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    let updatedRequest: SubmissionRow | null = null;
    if (decision === "ACCEPT" && msg.requestId) {
      const req = await tx.clientGoodsRequest.findFirst({
        where: { id: msg.requestId, tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
        include: SUBMISSION_INCLUDE,
      });
      if (!req) throw new PortalTradeError("NOT_FOUND", "الطلب المرتبط غير موجود", 404);
      const lc = deriveClientLifecycleStatus(req);
      if (lc !== "submitted" && lc !== "under_review") {
        throw new PortalTradeError("OFFER_NO_LONGER_APPLICABLE", "لم يعد العرض قابلاً للتطبيق بعد تغير حالة الطلب", 409);
      }
      const lines = Array.isArray(offer.lines) ? (offer.lines as OfferCardLine[]) : [];
      for (const ol of lines) {
        const line = req.lines.find((l) => l.id === ol.lineId);
        if (!line) continue;
        const qty =
          ol.proposedQty !== undefined && Number(ol.proposedQty) > 0
            ? round4Decimal(Number(ol.proposedQty))
            : toDecimalNumber(line.requestedQty, 0);
        const price =
          ol.proposedUnitPrice !== undefined && Number(ol.proposedUnitPrice) >= 0
            ? round2Decimal(Number(ol.proposedUnitPrice))
            : toDecimalNumber(line.unitPrice, 0);
        const mult = toDecimalNumber(line.multiplierToBase, 1);
        await tx.clientGoodsRequestLine.update({
          where: { id: line.id },
          data: {
            requestedQty: qty,
            unitPrice: price,
            baseQty: dMul(qty, mult, 4),
            lineTotal: dMul(qty, price, 2),
            discountTotal: 0,
            appliedOfferId: null,
          },
        });
      }
      const fresh = await tx.clientGoodsRequestLine.findMany({ where: { requestId: req.id } });
      const total = fresh.reduce((s, l) => dAdd(s, toDecimalNumber(l.lineTotal, 0), 2), 0);
      updatedRequest = await tx.clientGoodsRequest.update({
        where: { id: req.id },
        data: { totalEstimated: total, lifecycleStatus: "under_review", clientResponseStatus: "CLIENT_APPROVED", clientRespondedAt: now },
        include: SUBMISSION_INCLUDE,
      });
    }
    const updatedMsg = await tx.clientPortalThreadMessage.update({
      where: { id: msg.id },
      data: { offerStatus: decision === "ACCEPT" ? "ACCEPTED" : "REJECTED", offerRespondedAt: now, readByClientAt: msg.readByClientAt ?? now },
    });
    await postSystemThreadMessageTx(tx, {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      requestId: msg.requestId,
      returnRequestId: msg.returnRequestId,
      body:
        decision === "ACCEPT"
          ? `✅ قبل العميل العرض المقترح${input.note ? ` — ${cleanText(input.note, 300)}` : ""}`
          : `❌ رفض العميل العرض المقترح${input.note ? ` — ${cleanText(input.note, 300)}` : ""}`,
    });
    return { updatedMsg, updatedRequest };
  });

  return {
    message: serializeThreadMessage(result.updatedMsg, "CLIENT"),
    submission: result.updatedRequest ? serializePortalSubmission(result.updatedRequest) : null,
  };
}

export async function listStaffThreadMessages(params: {
  tenantSlug: string;
  requestId?: string | null;
  returnRequestId?: string | null;
  clientAccountId?: string | null;
}) {
  if (!params.requestId && !params.returnRequestId && !params.clientAccountId) {
    // Inbox summary grouped by request/return/client
    const recent = await prisma.clientPortalThreadMessage.findMany({
      where: { tenantSlug: params.tenantSlug },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    const groups = new Map<
      string,
      {
        key: string;
        requestId: string | null;
        returnRequestId: string | null;
        clientAccountId: string;
        lastMessage: ReturnType<typeof serializeThreadMessage>;
        unreadFromClient: number;
        attachmentsCount: number;
      }
    >();
    for (const m of recent) {
      const key = m.requestId || m.returnRequestId || `client:${m.clientAccountId}`;
      const serialized = serializeThreadMessage(m, "STAFF");
      const g = groups.get(key);
      const unread = m.senderType === "CLIENT" && !m.readByStaffAt ? 1 : 0;
      const attCount = serialized.attachments.length;
      if (!g) {
        groups.set(key, {
          key,
          requestId: m.requestId,
          returnRequestId: m.returnRequestId,
          clientAccountId: m.clientAccountId,
          lastMessage: serialized,
          unreadFromClient: unread,
          attachmentsCount: attCount,
        });
      } else {
        g.unreadFromClient += unread;
        g.attachmentsCount += attCount;
      }
    }
    const list = Array.from(groups.values());
    const reqIds = list.map((x) => x.requestId).filter((x): x is string => Boolean(x));
    const retIds = list.map((x) => x.returnRequestId).filter((x): x is string => Boolean(x));
    const cliIds = Array.from(new Set(list.map((x) => x.clientAccountId).filter(Boolean)));
    const [reqRows, retRows, cliRows] = await Promise.all([
      reqIds.length
        ? prisma.clientGoodsRequest.findMany({
            where: { id: { in: reqIds }, tenantSlug: params.tenantSlug },
            select: { id: true, requestNumber: true, status: true, lifecycleStatus: true, reviewedAt: true },
          })
        : Promise.resolve([]),
      retIds.length
        ? prisma.clientReturnRequest.findMany({
            where: { id: { in: retIds }, tenantSlug: params.tenantSlug },
            select: { id: true, returnNumber: true, status: true },
          })
        : Promise.resolve([]),
      cliIds.length
        ? prisma.clientPortalAccount.findMany({
            where: { id: { in: cliIds }, tenantSlug: params.tenantSlug },
            select: { id: true, fullName: true, tradeName: true, phone: true },
          })
        : Promise.resolve([]),
    ]);
    const reqMap = new Map(reqRows.map((r) => [r.id, r]));
    const retMap = new Map(retRows.map((r) => [r.id, r]));
    const cliMap = new Map(cliRows.map((c) => [c.id, c]));

    return {
      threads: list.map((g) => {
        const rq = g.requestId ? reqMap.get(g.requestId) : null;
        const rt = g.returnRequestId ? retMap.get(g.returnRequestId) : null;
        const cl = cliMap.get(g.clientAccountId);
        const lc = rq ? deriveClientLifecycleStatus(rq) : null;
        return {
          ...g,
          requestNumber: rq?.requestNumber || null,
          returnNumber: rt?.returnNumber || null,
          lifecycleStatus: lc,
          lifecycleLabelAr: lc ? CLIENT_LIFECYCLE_LABELS_AR[lc] : null,
          clientName: cl?.tradeName || cl?.fullName || null,
          clientPhone: cl?.phone || null,
        };
      }),
      messages: [],
      attachmentsSummary: [],
      threadContext: null,
    };
  }
  const rows = await prisma.clientPortalThreadMessage.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      ...(params.requestId ? { requestId: params.requestId } : {}),
      ...(params.returnRequestId ? { returnRequestId: params.returnRequestId } : {}),
      ...(params.clientAccountId && !params.requestId && !params.returnRequestId
        ? { clientAccountId: params.clientAccountId }
        : {}),
    },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const unreadIds = rows.filter((m) => m.senderType === "CLIENT" && !m.readByStaffAt).map((m) => m.id);
  if (unreadIds.length) {
    await prisma.clientPortalThreadMessage.updateMany({
      where: { id: { in: unreadIds }, tenantSlug: params.tenantSlug },
      data: { readByStaffAt: new Date() },
    });
  }
  const serialized = rows.map((m) => serializeThreadMessage(m, "STAFF"));
  const threadContext = await buildThreadContextSummary({
    tenantSlug: params.tenantSlug,
    requestId: params.requestId || rows[0]?.requestId || null,
    returnRequestId: params.returnRequestId || rows[0]?.returnRequestId || null,
    clientAccountId: params.clientAccountId || rows[0]?.clientAccountId || null,
  });
  return {
    threads: [],
    messages: serialized,
    attachmentsSummary: collectThreadAttachments(serialized),
    threadContext,
  };
}

export async function postStaffThreadMessage(params: {
  tenantSlug: string;
  actor: { userId?: string | null; userDisplay: string };
  requestId?: string | null;
  returnRequestId?: string | null;
  clientAccountId?: string | null;
  body?: string;
  attachments?: unknown;
  meta?: ThreadMessageMetaInput | null;
  offer?: { lines?: OfferCardLine[]; note?: string } | null;
}) {
  const body = cleanMultiline(params.body, 2000);
  const attachments = normalizeAttachments(params.attachments);
  const cleanMeta = normalizeMessageMeta(params.meta);
  let clientAccountId = params.clientAccountId || null;
  let requestId: string | null = null;
  let returnRequestId: string | null = null;
  let requestLineIds = new Set<string>();

  if (params.requestId) {
    const req = await prisma.clientGoodsRequest.findFirst({
      where: { id: params.requestId, tenantSlug: params.tenantSlug },
      include: { lines: { select: { id: true } } },
    });
    if (!req) throw new PortalTradeError("NOT_FOUND", "الطلب غير موجود ضمن نطاق المنشأة", 404);
    clientAccountId = req.clientAccountId;
    requestId = req.id;
    requestLineIds = new Set(req.lines.map((l) => l.id));
  } else if (params.returnRequestId) {
    const rr = await prisma.clientReturnRequest.findFirst({
      where: { id: params.returnRequestId, tenantSlug: params.tenantSlug },
    });
    if (!rr) throw new PortalTradeError("NOT_FOUND", "طلب الإرجاع غير موجود ضمن نطاق المنشأة", 404);
    clientAccountId = rr.clientAccountId;
    returnRequestId = rr.id;
  } else if (clientAccountId) {
    const acc = await prisma.clientPortalAccount.findFirst({
      where: { id: clientAccountId, tenantSlug: params.tenantSlug },
      select: { id: true },
    });
    if (!acc) throw new PortalTradeError("NOT_FOUND", "العميل غير موجود ضمن نطاق المنشأة", 404);
  } else {
    throw new PortalTradeError("MISSING_CONTEXT", "يرجى تحديد الطلب أو العميل للمراسلة", 400);
  }

  let offerJson: string | null = null;
  if (params.offer) {
    if (!requestId) throw new PortalTradeError("OFFER_REQUIRES_ORDER", "بطاقة العرض يجب أن ترتبط بطلب", 400);
    const lines = (Array.isArray(params.offer.lines) ? params.offer.lines : []).filter((l) =>
      requestLineIds.has(String(l.lineId))
    );
    if (lines.length === 0) throw new PortalTradeError("OFFER_LINES_REQUIRED", "يرجى تحديد سطر واحد على الأقل في العرض", 400);
    for (const l of lines) {
      if (l.proposedUnitPrice !== undefined && !(Number(l.proposedUnitPrice) >= 0)) {
        throw new PortalTradeError("INVALID_PRICE", "السعر المقترح غير صالح", 400);
      }
      if (l.proposedQty !== undefined && !(Number(l.proposedQty) > 0)) {
        throw new PortalTradeError("INVALID_ORDER_QTY", "الكمية المقترحة غير صالحة", 400);
      }
    }
    offerJson = JSON.stringify({ lines, note: cleanText(params.offer.note, 500) });
  }
  if (!body && !offerJson && attachments.length === 0) {
    throw new PortalTradeError("EMPTY_MESSAGE", "يرجى كتابة نص الرسالة", 400);
  }

  const msg = await prisma.clientPortalThreadMessage.create({
    data: {
      tenantSlug: params.tenantSlug,
      clientAccountId: clientAccountId!,
      requestId,
      returnRequestId,
      contextType: returnRequestId ? "RETURN" : requestId ? "ORDER" : "GENERAL",
      senderType: "STAFF",
      senderId: params.actor.userId ?? null,
      senderName: params.actor.userDisplay || "فريق المنشأة",
      messageType: offerJson ? "OFFER_CARD" : "TEXT",
      body: body || (offerJson ? "عرض سعر / كمية مقترح للمراجعة" : "📎 مرفق"),
      attachmentsJson: JSON.stringify(attachments),
      offerJson: offerJson || (cleanMeta ? JSON.stringify({ meta: cleanMeta }) : null),
      offerStatus: offerJson ? "PENDING" : null,
      readByStaffAt: new Date(),
    },
  });
  return { message: serializeThreadMessage(msg, "STAFF") };
}

// ---------------------------------------------------------------------------
// 5B. Direct Spreadsheet Import from Thread Attachments (.xlsx / .csv)
// ---------------------------------------------------------------------------

export type ThreadSpreadsheetImportTarget = "ORDER" | "RETURN" | "BILLING_DEDUCTION";

async function loadThreadAttachmentForSpreadsheetImport(params: {
  tenantSlug: string;
  messageId: string;
  attachmentUrl: string;
  importTarget: ThreadSpreadsheetImportTarget;
  requestId?: string | null;
}) {
  const msg = await prisma.clientPortalThreadMessage.findFirst({
    where: { id: String(params.messageId || "").trim(), tenantSlug: params.tenantSlug },
  });
  if (!msg) {
    throw new PortalTradeError("NOT_FOUND", "الرسالة المرجعية غير موجودة ضمن نطاق المنشأة", 404);
  }
  const msgAttachments = parseJsonArray<PortalAttachmentRef>(msg.attachmentsJson);
  const cleanTargetUrl = String(params.attachmentUrl || "").trim().split("?")[0];
  const att = msgAttachments.find((a) => a.url.split("?")[0] === cleanTargetUrl);
  if (!att) {
    throw new PortalTradeError("ATTACHMENT_NOT_FOUND", "المرفق غير مرتبط بهذه الرسالة", 404);
  }
  if (inferThreadAttachmentKind(att.name, att.mimeType) !== "spreadsheet") {
    throw new PortalTradeError(
      "INVALID_SPREADSHEET",
      "الاستيراد المباشر يدعم ملفات Excel (.xlsx) و CSV فقط",
      400
    );
  }

  const loaded = readTenantThreadAttachmentByUrl(params.tenantSlug, att.url);
  if (!loaded) {
    throw new PortalTradeError(
      "ATTACHMENT_NOT_FOUND",
      "تعذر العثور على ملف الجدول في مساحة تخزين المنشأة",
      404
    );
  }

  // Strictly read sell prices & public units only (zero cost/margin/GL columns selected)
  const commercialItems = await prisma.inventoryItem.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      sectorType: "COMMERCIAL",
      isActive: true,
    },
    select: {
      id: true,
      sku: true,
      nameAr: true,
      nameEn: true,
      wholesalePrice: true,
      retailPrice: true,
      baseUnit: { select: { code: true, nameAr: true } },
      conversions: {
        where: { isActive: true },
        select: {
          unitCode: true,
          sellPrice: true,
          bulkUnitPrice: true,
          partialUnitPrice: true,
        },
      },
    },
    take: 500,
  });

  const catalogSources: CatalogItemMatchSource[] = commercialItems.map((it) => {
    const unitPrices: Record<string, number> = {};
    const baseSell = toDecimalNumber(it.wholesalePrice, 0) || toDecimalNumber(it.retailPrice, 0);
    if (it.baseUnit?.code && baseSell > 0) {
      unitPrices[it.baseUnit.code.toUpperCase()] = baseSell;
    }
    for (const conv of it.conversions) {
      const convPrice =
        toDecimalNumber(conv.bulkUnitPrice, 0) ||
        toDecimalNumber(conv.sellPrice, 0) ||
        toDecimalNumber(conv.partialUnitPrice, 0);
      if (conv.unitCode && convPrice > 0) {
        unitPrices[conv.unitCode.toUpperCase()] = convPrice;
      }
    }
    return {
      id: it.id,
      sku: it.sku,
      nameAr: it.nameAr,
      nameEn: it.nameEn,
      unitPrice: baseSell,
      unitPrices,
    };
  });

  const parsed = parseBulkOrderFileBuffer(loaded.buffer, att.name, { catalogItems: catalogSources });
  const skuById = new Map(commercialItems.map((c) => [c.id, c.sku]));
  const effectiveRequestId = String(params.requestId || msg.requestId || "").trim() || null;

  return {
    msg,
    att,
    parsed,
    skuById,
    effectiveRequestId,
  };
}

export async function previewThreadSpreadsheetImport(params: {
  tenantSlug: string;
  messageId: string;
  attachmentUrl: string;
  importTarget?: string;
  requestId?: string | null;
}) {
  const rawTarget = String(params.importTarget || "ORDER").trim().toUpperCase();
  const importTarget: ThreadSpreadsheetImportTarget =
    rawTarget === "RETURN" || rawTarget === "BILLING_DEDUCTION" ? rawTarget : "ORDER";

  const { msg, att, parsed, skuById, effectiveRequestId } =
    await loadThreadAttachmentForSpreadsheetImport({
      tenantSlug: params.tenantSlug,
      messageId: params.messageId,
      attachmentUrl: params.attachmentUrl,
      importTarget,
      requestId: params.requestId,
    });

  return {
    fileName: att.name,
    importTarget,
    clientAccountId: msg.clientAccountId,
    requestId: effectiveRequestId,
    validRowsCount: parsed.validRowsCount,
    warningRowsCount: parsed.warningRowsCount,
    errorRowsCount: parsed.errorRowsCount,
    estimatedTotal: parsed.estimatedOrderTotal,
    rows: parsed.rows.map((r) => ({
      rowIndex: r.rowIndex,
      sku: r.itemId ? skuById.get(r.itemId) || null : null,
      itemId: r.itemId || null,
      itemTitle: r.itemTitle,
      requestedQty: r.requestedQty,
      unitCode: r.unitCode,
      unitLabel: r.displayUnitLabel,
      unitPrice: r.unitPrice,
      lineTotal: r.lineTotal,
      notes: r.notes,
      matchedFromCatalog: r.matchedFromCatalog,
      needsPriceConfirmation: r.needsPriceConfirmation,
      rowError: r.rowError,
    })),
  };
}

export async function commitThreadSpreadsheetImport(params: {
  tenantSlug: string;
  actor: { userId?: string | null; userDisplay: string };
  messageId: string;
  attachmentUrl: string;
  importTarget?: string;
  orderMode?: string;
  requestId?: string | null;
  reasonCode?: string;
  settlementPreference?: string;
  reasonNote?: string;
  fulfillmentPreference?: string;
  pickupLocation?: string;
  deliveryAddress?: string;
}) {
  const rawTarget = String(params.importTarget || "ORDER").trim().toUpperCase();
  const importTarget: ThreadSpreadsheetImportTarget =
    rawTarget === "RETURN" || rawTarget === "BILLING_DEDUCTION" ? rawTarget : "ORDER";

  const { msg, att, parsed, effectiveRequestId } =
    await loadThreadAttachmentForSpreadsheetImport({
      tenantSlug: params.tenantSlug,
      messageId: params.messageId,
      attachmentUrl: params.attachmentUrl,
      importTarget,
      requestId: params.requestId,
    });

  const validRows = parsed.rows.filter((r) => !r.rowError && r.requestedQty > 0);
  if (validRows.length === 0) {
    throw new PortalTradeError("EMPTY_SPREADSHEET", "لم يتم العثور على صفوف صالحة للاستيراد في الملف", 400);
  }

  const acc = await prisma.clientPortalAccount.findFirst({
    where: { id: msg.clientAccountId, tenantSlug: params.tenantSlug },
  });
  if (!acc) {
    throw new PortalTradeError("NOT_FOUND", "حساب العميل غير موجود ضمن نطاق المنشأة", 404);
  }

  const ctx: PortalClientContext = {
    tenantSlug: params.tenantSlug,
    account: {
      id: acc.id,
      customerId: acc.customerId,
      fullName: acc.fullName,
      tradeName: acc.tradeName,
      phone: acc.phone,
      status: acc.status,
      clientType: acc.clientType,
      mustChangePassword: acc.mustChangePassword,
      sectorMode: acc.sectorMode,
      preferredPickup: acc.preferredPickup,
    },
  };

  if (importTarget === "ORDER") {
    const isDraft = String(params.orderMode || "UNDER_REVIEW").trim().toUpperCase() === "DRAFT";
    const pref = String(params.fulfillmentPreference || "branch_pickup").trim() === "delivery" ? "delivery" : "branch_pickup";
    const addr = pref === "delivery" ? cleanText(params.deliveryAddress, 300) || "توصيل حسب الاتفاق" : null;
    const pickup = pref === "branch_pickup" ? cleanText(params.pickupLocation, 200) || acc.preferredPickup || "الفرع الرئيسي" : `توصيل: ${addr}`;
    const requestNumber = `CREQ-${ymdCompact()}-${randomSuffix()}${randomSuffix()}`;
    const now = new Date();
    const totalEstimated = validRows.reduce((s, r) => dAdd(s, r.lineTotal, 2), 0);

    const created = await prisma.$transaction(async (tx) => {
      const row = await tx.clientGoodsRequest.create({
        data: {
          tenantSlug: params.tenantSlug,
          requestNumber,
          clientAccountId: acc.id,
          customerId: acc.customerId,
          sectorType: "COMMERCIAL",
          submissionType: "catalog_order",
          status: isDraft ? "DRAFT" : "PENDING_REVIEW",
          lifecycleStatus: isDraft ? "draft" : "under_review",
          submittedAt: isDraft ? null : now,
          reviewedAt: isDraft ? null : now,
          reviewedByName: isDraft ? null : params.actor.userDisplay,
          pickupType: pref === "delivery" ? "OTHER" : "BRANCH",
          pickupLocation: pickup,
          pickupNotes: `مستورد من جدول المحادثة: ${att.name}`,
          fulfillmentPreference: pref,
          deliveryAddress: addr,
          customDataJson: JSON.stringify({
            portalChannel: "thread_spreadsheet_import",
            sourceMessageId: msg.id,
            sourceFileName: att.name,
          }),
          totalEstimated,
          totalConfirmed: 0,
          currency: "YER",
          lines: {
            create: validRows.map((r, idx) => ({
              lineOrder: idx + 1,
              itemId: r.itemId || null,
              itemTitle: r.itemTitle,
              requestedQty: r.requestedQty,
              unitCode: r.unitCode || "CARTON",
              unitLabel: r.unitLabel || r.displayUnitLabel,
              customUnitLabel: r.customUnitLabel || null,
              unitPrice: r.unitPrice,
              lineTotal: r.lineTotal,
              saleMode: "BULK",
              notes: r.notes || null,
              multiplierToBase: 1,
              baseQty: r.requestedQty,
            })),
          },
        },
        include: SUBMISSION_INCLUDE,
      });

      await postSystemThreadMessageTx(tx, {
        tenantSlug: params.tenantSlug,
        clientAccountId: acc.id,
        requestId: row.id,
        body: `تم استيراد كشف الأصناف (${att.name}) بواسطة ${params.actor.userDisplay} وإنشاء طلب شراء رقم ${row.requestNumber} (${validRows.length} صنف).`,
      });

      if (msg.requestId && msg.requestId !== row.id) {
        await postSystemThreadMessageTx(tx, {
          tenantSlug: params.tenantSlug,
          clientAccountId: acc.id,
          requestId: msg.requestId,
          body: `تم تحويل الملف المرفق (${att.name}) إلى طلب شراء رقم ${row.requestNumber} (${validRows.length} صنف).`,
        });
      }

      return row;
    });

    return {
      importTarget,
      order: serializePortalSubmission(created),
    };
  }

  // RETURN or BILLING_DEDUCTION targeting a delivered order
  let targetRequestId = effectiveRequestId;
  if (!targetRequestId) {
    const latestDelivered = await prisma.clientGoodsRequest.findFirst({
      where: {
        tenantSlug: params.tenantSlug,
        clientAccountId: acc.id,
        lifecycleStatus: { in: ["delivered", "partially_delivered"] },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    targetRequestId = latestDelivered?.id || null;
  }
  if (!targetRequestId) {
    throw new PortalTradeError(
      "RETURN_ORDER_REQUIRED",
      "يرجى تحديد طلب شراء مسلّم لربط المرتجع/الخصم به",
      400
    );
  }

  const order = await findOwnedSubmission(prisma, ctx, targetRequestId);
  if (importTarget === "BILLING_DEDUCTION") {
    const totalAmount = validRows.reduce(
      (s, r) => dAdd(s, r.lineTotal > 0 ? r.lineTotal : dMul(r.requestedQty, r.unitPrice, 2), 2),
      0
    );
    const createdRet = await createClientReturnRequest(ctx, {
      requestId: order.id,
      requestKind: "BILLING_DEDUCTION",
      reasonCode: params.reasonCode || "COMMERCIAL_AGREEMENT",
      settlementPreference: params.settlementPreference || "billing_deduction",
      reasonNote: cleanText(params.reasonNote || `خصم مستورد من ${att.name}`, 500),
      requestedAmount: totalAmount,
      attachments: [{ name: att.name, url: att.url, downloadUrl: att.downloadUrl, sizeBytes: att.sizeBytes, mimeType: att.mimeType }],
    });
    return {
      importTarget,
      returnRequest: createdRet.returnRequest,
    };
  }

  const mappedLines: Array<{ lineId: string; qty: number }> = [];
  for (const r of validRows) {
    const matchedOrderLine =
      order.lines.find((l) => r.itemId && l.itemId === r.itemId) ||
      order.lines.find((l) => l.itemTitle.trim().toLowerCase() === r.itemTitle.trim().toLowerCase()) ||
      (order.lines.length === 1 ? order.lines[0] : null);
    if (!matchedOrderLine) {
      throw new PortalTradeError(
        "RETURN_LINE_NOT_MATCHED",
        `تعذر مطابقة الصنف (${r.itemTitle}) مع سطور الطلب ${order.requestNumber}`,
        400
      );
    }
    mappedLines.push({ lineId: matchedOrderLine.id, qty: r.requestedQty });
  }

  const createdRet = await createClientReturnRequest(ctx, {
    requestId: order.id,
    requestKind: "RETURN",
    reasonCode: params.reasonCode || "COMMERCIAL_AGREEMENT",
    settlementPreference: params.settlementPreference || "billing_deduction",
    reasonNote: cleanText(params.reasonNote || `مرتجع مستورد من ${att.name}`, 500),
    lines: mappedLines,
    attachments: [{ name: att.name, url: att.url, downloadUrl: att.downloadUrl, sizeBytes: att.sizeBytes, mimeType: att.mimeType }],
  });

  return {
    importTarget,
    returnRequest: createdRet.returnRequest,
  };
}

// ---------------------------------------------------------------------------
// 6. Returns / billing-deduction requests
// ---------------------------------------------------------------------------

export const RETURN_REASON_LABELS_AR: Record<string, string> = {
  DAMAGED_IN_TRANSIT: "تالف أثناء النقل",
  NOT_AS_SPECIFIED: "مخالف للمواصفات",
  NEAR_EXPIRY: "انتهاء صلاحية قريب",
  EXCESS_QUANTITY: "زيادة في الكمية",
  COMMERCIAL_AGREEMENT: "اتفاق تجاري",
  OTHER: "أخرى",
};

export const SETTLEMENT_LABELS_AR: Record<string, string> = {
  billing_deduction: "خصم من الفاتورة / الرصيد",
  cash_bank_refund: "استرداد نقدي / تحويل بنكي",
  replacement: "استبدال الصنف",
};

export const RETURN_STATUS_LABELS_AR: Record<string, string> = {
  SUBMITTED: "مُرسل",
  UNDER_REVIEW: "قيد المراجعة",
  APPROVED: "معتمد",
  REJECTED: "مرفوض",
  COMPLETED: "مكتمل",
  CANCELLED: "ملغى",
};

interface StoredReturnLine {
  requestLineId: string;
  itemTitle: string;
  unitLabel: string;
  multiplierToBase: number;
  returnBaseQty: number;
  breakdown: string;
  unitPriceBase: number;
  amount: number;
}

type ReturnRow = Prisma.ClientReturnRequestGetPayload<Record<string, never>>;

export function serializeReturnRequest(r: ReturnRow) {
  return {
    id: r.id,
    returnNumber: r.returnNumber,
    requestId: r.requestId,
    requestKind: r.requestKind,
    requestKindLabelAr: r.requestKind === "BILLING_DEDUCTION" ? "طلب خصم فوترة" : "طلب إرجاع بضاعة",
    status: r.status,
    statusLabelAr: RETURN_STATUS_LABELS_AR[r.status] || r.status,
    settlementPreference: r.settlementPreference,
    settlementLabelAr: SETTLEMENT_LABELS_AR[r.settlementPreference] || r.settlementPreference,
    reasonCode: r.reasonCode,
    reasonLabelAr: RETURN_REASON_LABELS_AR[r.reasonCode] || r.reasonCode,
    reasonNote: r.reasonNote,
    lines: parseJsonArray<StoredReturnLine>(r.linesJson),
    totalRequested: toDecimalNumber(r.totalRequested, 0),
    currency: r.currency,
    attachments: parseJsonArray<PortalAttachmentRef>(r.attachmentsJson),
    reviewedByName: r.reviewedByName,
    reviewedAtDisplay: r.reviewedAt ? formatIsoToDmyTime(r.reviewedAt) : null,
    canCancel: r.status === "SUBMITTED",
    createdAt: r.createdAt.toISOString(),
    createdAtDisplay: formatIsoToDmyTime(r.createdAt),
    createdAtDmy: formatIsoToDmy(r.createdAt),
  };
}

export type SerializedReturnRequest = ReturnType<typeof serializeReturnRequest>;

const ACTIVE_RETURN_STATUSES = ["SUBMITTED", "UNDER_REVIEW", "APPROVED", "COMPLETED"];

export async function createClientReturnRequest(
  ctx: PortalClientContext,
  input: {
    requestId?: string;
    requestKind?: string;
    settlementPreference?: string;
    reasonCode?: string;
    reasonNote?: string;
    requestedAmount?: number;
    attachments?: unknown;
    lines?: Array<{ lineId?: string; qty?: number; components?: Array<{ qty?: number; multiplierToBase?: number; label?: string }> }>;
  }
) {
  if (ctx.account.status !== "ACTIVE") {
    throw new PortalTradeError("ACCOUNT_NOT_ACTIVE", "حسابك بانتظار اعتماد إدارة المنشأة", 403);
  }
  const order = await findOwnedSubmission(prisma, ctx, String(input.requestId || ""));
  const lifecycle = deriveClientLifecycleStatus(order);
  if (lifecycle !== "delivered" && lifecycle !== "partially_delivered") {
    throw new PortalTradeError("RETURN_NOT_ELIGIBLE", "يمكن طلب الإرجاع أو الخصم فقط للطلبات المسلّمة", 409);
  }

  const requestKind = String(input.requestKind || "RETURN").trim().toUpperCase() === "BILLING_DEDUCTION" ? "BILLING_DEDUCTION" : "RETURN";
  const settlement = String(input.settlementPreference || "billing_deduction").trim().toLowerCase();
  if (!SETTLEMENT_LABELS_AR[settlement]) {
    throw new PortalTradeError("INVALID_SETTLEMENT", "طريقة التسوية غير صحيحة", 400);
  }
  if (requestKind === "BILLING_DEDUCTION" && settlement === "replacement") {
    throw new PortalTradeError("INVALID_SETTLEMENT", "الاستبدال متاح لطلبات إرجاع البضاعة فقط", 400);
  }
  const reasonCode = String(input.reasonCode || "OTHER").trim().toUpperCase();
  if (!RETURN_REASON_LABELS_AR[reasonCode]) {
    throw new PortalTradeError("INVALID_REASON", "سبب الإرجاع غير صحيح", 400);
  }
  const reasonNote = cleanText(input.reasonNote, 1000);
  if (reasonCode === "OTHER" && !reasonNote) {
    throw new PortalTradeError("REASON_NOTE_REQUIRED", "يرجى توضيح سبب الطلب عند اختيار (أخرى)", 400);
  }
  const attachments = normalizeAttachments(input.attachments);

  const priorReturns = await prisma.clientReturnRequest.findMany({
    where: { tenantSlug: ctx.tenantSlug, requestId: order.id, status: { in: ACTIVE_RETURN_STATUSES } },
  });

  const storedLines: StoredReturnLine[] = [];
  let totalRequested = 0;

  if (requestKind === "RETURN") {
    const rawLines = Array.isArray(input.lines) ? input.lines : [];
    if (rawLines.length === 0) {
      throw new PortalTradeError("RETURN_LINES_REQUIRED", "يرجى تحديد الأصناف والكميات المراد إرجاعها", 400);
    }
    const priorBaseByLine = new Map<string, number>();
    for (const pr of priorReturns.filter((p) => p.requestKind === "RETURN")) {
      for (const pl of parseJsonArray<StoredReturnLine>(pr.linesJson)) {
        priorBaseByLine.set(pl.requestLineId, dAdd(priorBaseByLine.get(pl.requestLineId) || 0, pl.returnBaseQty, 4));
      }
    }
    const seen = new Set<string>();
    for (const rl of rawLines) {
      const line = order.lines.find((l) => l.id === String(rl.lineId || ""));
      if (!line) throw new PortalTradeError("INVALID_LINE", "سطر غير موجود في هذا الطلب", 400);
      if (seen.has(line.id)) throw new PortalTradeError("DUPLICATE_LINE", `تكرار السطر (${line.itemTitle}) في نفس الطلب`, 400);
      seen.add(line.id);
      const mult = Math.max(0.0001, toDecimalNumber(line.multiplierToBase, 1));
      let returnBaseQty = 0;
      const comps = Array.isArray(rl.components) ? rl.components : [];
      if (comps.length > 0) {
        for (const c of comps) {
          const cq = round4Decimal(Number(c.qty));
          const cm = round4Decimal(Number(c.multiplierToBase ?? 1));
          if (!Number.isFinite(cq) || cq < 0 || !Number.isFinite(cm) || cm <= 0) {
            throw new PortalTradeError("INVALID_RETURN_QTY", `كمية الإرجاع لـ (${line.itemTitle}) غير صالحة`, 400);
          }
          returnBaseQty = dAdd(returnBaseQty, dMul(cq, cm, 4), 4);
        }
      } else {
        const q = round4Decimal(Number(rl.qty));
        if (!Number.isFinite(q) || q <= 0) {
          throw new PortalTradeError("INVALID_RETURN_QTY", `كمية الإرجاع لـ (${line.itemTitle}) غير صالحة`, 400);
        }
        returnBaseQty = dMul(q, mult, 4);
      }
      if (!(returnBaseQty > 0)) {
        throw new PortalTradeError("INVALID_RETURN_QTY", `كمية الإرجاع لـ (${line.itemTitle}) يجب أن تكون أكبر من صفر`, 400);
      }
      const deliveredUnits = toDecimalNumber(line.deliveredQty ?? line.confirmedQty ?? line.requestedQty, 0);
      const maxBase = dSub(dMul(deliveredUnits, mult, 4), priorBaseByLine.get(line.id) || 0, 4);
      if (dSub(returnBaseQty, maxBase, 4) > 1e-6) {
        throw new PortalTradeError(
          "RETURN_QTY_EXCEEDS_DELIVERED",
          `كمية الإرجاع لـ (${line.itemTitle}) تتجاوز الكمية المسلّمة المتاحة للإرجاع (${Math.max(0, maxBase)} وحدة أساسية)`,
          422
        );
      }
      const unitPriceBase = dDiv(toDecimalNumber(line.unitPrice, 0), mult, 6);
      const amount = round2Decimal(dMul(returnBaseQty, unitPriceBase, 4));
      const baseLabel = comps.find((c) => Number(c.multiplierToBase ?? 1) === 1)?.label || "وحدة أساسية";
      const breakdown = formatCompoundStockBreakdown(
        returnBaseQty,
        cleanText(baseLabel, 40) || "وحدة أساسية",
        mult > 1 ? [{ label: line.unitLabel, factorToBase: mult }] : []
      ).formatted;
      storedLines.push({
        requestLineId: line.id,
        itemTitle: line.itemTitle,
        unitLabel: line.unitLabel,
        multiplierToBase: mult,
        returnBaseQty,
        breakdown,
        unitPriceBase: round4Decimal(unitPriceBase),
        amount,
      });
      totalRequested = dAdd(totalRequested, amount, 2);
    }
  } else {
    const amount = round2Decimal(Number(input.requestedAmount));
    const orderTotal = toDecimalNumber(
      toDecimalNumber(order.totalConfirmed, 0) > 0 ? order.totalConfirmed : order.totalEstimated,
      0
    );
    const priorAmount = priorReturns.reduce((s, p) => dAdd(s, toDecimalNumber(p.totalRequested, 0), 2), 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new PortalTradeError("INVALID_AMOUNT", "مبلغ الخصم المطلوب يجب أن يكون أكبر من صفر", 400);
    }
    if (dSub(amount, dSub(orderTotal, priorAmount, 2), 2) > 0.005) {
      throw new PortalTradeError(
        "DEDUCTION_EXCEEDS_ORDER_TOTAL",
        `مبلغ الخصم يتجاوز المتبقي من قيمة الطلب (${Math.max(0, dSub(orderTotal, priorAmount, 2))})`,
        422
      );
    }
    totalRequested = amount;
  }

  const returnNumber = `RMA-${ymdCompact()}-${randomSuffix()}${randomSuffix()}`;
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.clientReturnRequest.create({
      data: {
        tenantSlug: ctx.tenantSlug,
        returnNumber,
        clientAccountId: ctx.account.id,
        customerId: ctx.account.customerId,
        requestId: order.id,
        requestKind,
        status: "SUBMITTED",
        settlementPreference: settlement,
        reasonCode,
        reasonNote: reasonNote || null,
        linesJson: JSON.stringify(storedLines),
        totalRequested,
        currency: order.currency || "YER",
        attachmentsJson: JSON.stringify(attachments),
      },
    });
    await postSystemThreadMessageTx(tx, {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      requestId: order.id,
      body: `قدّم العميل ${requestKind === "BILLING_DEDUCTION" ? "طلب خصم فوترة" : "طلب إرجاع"} رقم ${returnNumber} (${RETURN_REASON_LABELS_AR[reasonCode]}) بقيمة ${totalRequested} ${order.currency || "YER"} — التسوية المفضلة: ${SETTLEMENT_LABELS_AR[settlement]}.`,
    });
    return row;
  });

  await emitNotification({
    eventType: "SYSTEM_ALERT",
    severity: "WARNING",
    titleAr: `طلب ${requestKind === "BILLING_DEDUCTION" ? "خصم" : "إرجاع"} جديد (${returnNumber})`,
    titleEn: `New client ${requestKind === "BILLING_DEDUCTION" ? "deduction" : "return"} request (${returnNumber})`,
    messageAr: `العميل ${ctx.account.fullName} على الطلب ${order.requestNumber} بقيمة ${totalRequested}.`,
    messageEn: `Client ${ctx.account.fullName} on ${order.requestNumber}.`,
    targetTab: "customers",
    targetEntityType: "ClientReturnRequest",
    targetEntityId: created.id,
  }).catch(() => null);

  return { returnRequest: serializeReturnRequest(created) };
}

export async function listClientReturnRequests(
  ctx: PortalClientContext,
  params?: { requestId?: string | null }
): Promise<{ returns: SerializedReturnRequest[] }> {
  const rows = await prisma.clientReturnRequest.findMany({
    where: {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      ...(params?.requestId ? { requestId: params.requestId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
  return { returns: rows.map(serializeReturnRequest) };
}

export async function cancelClientReturnRequest(ctx: PortalClientContext, returnId: string) {
  const row = await prisma.clientReturnRequest.findFirst({
    where: { id: returnId, tenantSlug: ctx.tenantSlug, clientAccountId: ctx.account.id },
  });
  if (!row) throw new PortalTradeError("NOT_FOUND", "طلب الإرجاع غير موجود ضمن حسابك", 404);
  if (row.status !== "SUBMITTED") {
    throw new PortalTradeError("RETURN_CANCEL_NOT_ALLOWED", "لا يمكن إلغاء طلب الإرجاع بعد بدء مراجعته", 409);
  }
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.clientReturnRequest.update({ where: { id: row.id }, data: { status: "CANCELLED" } });
    await postSystemThreadMessageTx(tx, {
      tenantSlug: ctx.tenantSlug,
      clientAccountId: ctx.account.id,
      requestId: row.requestId,
      body: `ألغى العميل طلب الإرجاع/الخصم ${row.returnNumber}.`,
    });
    return u;
  });
  return { returnRequest: serializeReturnRequest(updated) };
}

export async function listStaffReturnRequests(params: { tenantSlug: string; status?: string | null }) {
  const rows = await prisma.clientReturnRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      ...(params.status && params.status !== "ALL" ? { status: params.status } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
  const accountIds: string[] = Array.from(new Set<string>(rows.map((r: ReturnRow) => r.clientAccountId)));
  const accounts = accountIds.length
    ? await prisma.clientPortalAccount.findMany({
        where: { id: { in: accountIds }, tenantSlug: params.tenantSlug },
        select: { id: true, fullName: true, tradeName: true, phone: true },
      })
    : [];
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  return {
    returns: rows.map((r: ReturnRow) => ({
      ...serializeReturnRequest(r),
      clientAccountId: r.clientAccountId,
      client: accMap.get(r.clientAccountId) || null,
      staffNotes: r.staffNotes,
    })),
  };
}
