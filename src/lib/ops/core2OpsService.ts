/**
 * Phase 4 — Core 2 Operations Service
 * ---------------------------------------------------------------------------
 * Tenant-scoped transactional workflows bridging Core 1 & Double-Entry GL:
 *   1. Submission Triage, Custom SKU Mapping / Promotion, Credit/ATP/Period Lock Guards & Stock Reservation
 *   2. Inbound Procurement (`Vendor` -> `PO` -> `GRN` -> `StockBalance` + `215101` Clearing -> `VendorBill` -> `PaymentVoucher`)
 *   3. Outbound Fulfillment (`pending_pick` -> `picking` -> Bulk-to-Partial Split & Short-Pick -> `packed_staged`)
 *   4. Dispatch (`trip_planned` + Manifest -> `in_transit` -> `delivered` / `partial_return` -> `SalesInvoice` + `COGS` + `ReceiptVoucher`)
 *   5. Client Returns & Billing Deductions QC (`restock` / `scrap` + Inventory/COGS Reversal + Credit Note / Cash Refund / Replacement)
 */
import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCommercialPeriodLockError } from "@/lib/apiHelpers";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { ensure6GenerationCoaHierarchy } from "@/lib/accountingCoreEngine";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import {
  createVendorWithAccountTx,
  ensureCustomerWithAccountTx,
  getExchangeRateToYER,
  postCustomerReceipt,
  postJournalEntry,
  postSalesInvoice,
  postVendorBill,
  postVendorPayment,
  syncTreasuryBalancesFromGlTx,
} from "@/lib/accounting/ledgerService";
import {
  computeAvailableBaseQty,
  computeCustomerCreditExposureTx,
  receiveStockBucketTx,
  releaseReservationBucketTx,
  reserveStockBucketTx,
  stageOutboundBucketTx,
  commitOutboundDispatchBucketTx,
  unstageUndeliveredBucketTx,
  type StockBucketActor,
} from "@/lib/inventory/stockBucketEngine";
import {
  resolveOrCreateCustomCategoryTx,
  resolveOrCreateCustomUomTx,
  resolveOrCreateCustomWarehouseTx,
} from "@/lib/catalog/intensiveCatalogEngine";
import {
  ensureItemDefaultStockBucketTx,
  syncInventoryItemToPortalBoardTx,
} from "@/lib/catalog/unifiedCatalogService";
import {
  advanceClientOrderLifecycleTx,
  deriveClientLifecycleStatus,
  serializePortalSubmission,
} from "@/lib/clientPortal/portalTradeService";
import {
  computeGrnVarianceSummary,
  formatCompoundStockBreakdown,
  formatStorageLocationPath,
  parseBatchCodesList,
  parseFlexibleDateToYmd,
  slugifyLookupCode,
  sortLotsForFefoPick,
} from "@/lib/multiUnitInventoryEngine";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { emitNotification } from "@/lib/notifications/notificationService";
import {
  createWhatsAppDraftTx,
  triggerAutoWhatsAppAfterCommit,
} from "@/lib/whatsapp/outboxService";
import { evaluateAndRouteApprovalTx } from "@/lib/approvalEngine";
import { computeDocumentTaxTx } from "@/lib/accounting/taxEngine";
import { dAdd, dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import { formatIsoToDmyTime } from "@/lib/uiFormatters";

type Tx = Prisma.TransactionClient;

export interface Core2Actor extends StockBucketActor {
  tenantSlug: string;
}

export class Core2OpsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: unknown
  ) {
    super(`${code}: ${message}`);
  }
}

export function mapCore2Error(err: unknown): { status: number; code: string; error: string; details?: unknown } {
  if (err instanceof Core2OpsError) {
    const clean = err.message.startsWith(`${err.code}: `)
      ? err.message.slice(err.code.length + 2)
      : err.message;
    return { status: err.status, code: err.code, error: clean, ...(err.details ? { details: err.details } : {}) };
  }
  const msg = err instanceof Error ? err.message : "تعذر تنفيذ عملية الإمداد والتشغيل";
  if (isCommercialPeriodLockError(msg)) {
    return { status: 423, code: "PERIOD_LOCKED", error: msg };
  }
  if (
    msg.includes("CREDIT_LIMIT_EXCEEDED") ||
    msg.includes("INSUFFICIENT_AVAILABLE_STOCK") ||
    msg.includes("INSUFFICIENT_RESERVED_STOCK") ||
    msg.includes("INSUFFICIENT_STAGED_STOCK") ||
    msg.includes("INSUFFICIENT_ON_HAND_STOCK") ||
    msg.includes("INVALID_LIFECYCLE_TRANSITION") ||
    msg.includes("INVALID_STATE_TRANSITION") ||
    msg.includes("ALREADY_SETTLED")
  ) {
    const colon = msg.indexOf(":");
    return {
      status: 409,
      code: colon > 0 ? msg.slice(0, colon).trim() : "CONFLICT",
      error: msg,
    };
  }
  if (msg.includes("TENANT_SCOPE_MISMATCH") || msg.startsWith("FORBIDDEN")) {
    return { status: 403, code: "FORBIDDEN", error: msg };
  }
  if (msg.startsWith("NOT_FOUND")) {
    return { status: 404, code: "NOT_FOUND", error: msg };
  }
  return { status: 400, code: "BAD_REQUEST", error: msg };
}

function suffix(): string {
  return crypto.randomBytes(2).toString("hex").toUpperCase();
}

function compactDate(): string {
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function parseJsonObj(raw: string | null | undefined): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function ensureDefaultCommercialProjectTx(tx: Tx): Promise<{ id: string; code: string; nameAr: string; costCenterId: string | null }> {
  const existing = await tx.project.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: "asc" },
    select: { id: true, code: true, nameAr: true, costCenterId: true },
  });
  if (existing) return existing;

  const byCode = await tx.project.findUnique({
    where: { code: "TRD-MAIN" },
    select: { id: true, code: true, nameAr: true, costCenterId: true },
  });
  if (byCode) return byCode;

  return tx.project.create({
    data: {
      code: "TRD-MAIN",
      name: "النشاط التجاري العام (جملة وتجزئة)",
      nameAr: "النشاط التجاري العام (جملة وتجزئة)",
      nameEn: "General Commercial Trade Line",
      type: "خط تجاري رئيسي",
      status: "ACTIVE",
      isActive: true,
    },
    select: { id: true, code: true, nameAr: true, costCenterId: true },
  });
}

export async function ensureDefaultWarehouseTx(tx: Tx, warehouseId?: string | null) {
  if (warehouseId) {
    const wh = await tx.warehouse.findFirst({ where: { id: warehouseId, isActive: true } });
    if (!wh) throw new Core2OpsError("NOT_FOUND", "المستودع المحدد غير موجود", 404);
    return wh;
  }
  const resolved = await resolveOrCreateCustomWarehouseTx(tx, {});
  return tx.warehouse.findUniqueOrThrow({ where: { id: resolved!.id } });
}

// ---------------------------------------------------------------------------
// Types for serialized Outbound & Dispatch
// ---------------------------------------------------------------------------

export interface OutboundPickLine {
  requestLineId: string;
  itemId: string;
  variantId: string | null;
  itemTitle: string;
  saleMode: "BULK" | "PARTIAL";
  unitCode: string;
  unitLabel: string;
  multiplierToBase: number;
  orderedQty: number;
  orderedBaseQty: number;
  reservedBaseQty: number;
  pickedBaseQty: number;
  shortBaseQty: number;
  variantVerified: boolean;
  splitPerformed: boolean;
  warehouseId: string;
  unitPrice: number;
  baseUnitLabel: string;
  breakdown: string;
  whZone?: string | null;
  zoneLocation?: string | null;
  zoneBin?: string | null;
  locationPath?: string | null;
  suggestedBatchCode?: string | null;
  suggestedExpiresAt?: string | null;
}

async function resolveOutboundPickHintTx(
  tx: Tx,
  params: {
    warehouseId: string;
    warehouseName?: string | null;
    itemId: string;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
  }
) {
  const [balance, rawLots] = await Promise.all([
    tx.stockBalance.findUnique({
      where: { itemId_warehouseId: { itemId: params.itemId, warehouseId: params.warehouseId } },
      select: { whZone: true, zoneLocation: true, zoneBin: true },
    }),
    tx.inventoryLot.findMany({
      where: { itemId: params.itemId, warehouseId: params.warehouseId, currentQuantity: { gt: 0 } },
      orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
      take: 20,
    }),
  ]);
  const fefoLots = sortLotsForFefoPick(rawLots);
  const topLot = fefoLots[0] ?? null;
  const whZone = topLot?.whZone || balance?.whZone || params.whZone || null;
  const zoneLocation = topLot?.zoneLocation || balance?.zoneLocation || params.zoneLocation || null;
  const zoneBin = topLot?.zoneBin || balance?.zoneBin || params.zoneBin || null;
  const locationPath = formatStorageLocationPath({
    warehouseName: params.warehouseName,
    whZone,
    zoneLocation,
    zoneBin,
  });
  return {
    whZone,
    zoneLocation,
    zoneBin,
    locationPath: locationPath || null,
    suggestedBatchCode: topLot?.batchCode || topLot?.lotNumber || null,
    suggestedExpiresAt: topLot?.expiresAt || null,
  };
}

interface ReservedSummaryItem {
  lineId: string;
  itemId: string;
  variantId: string | null;
  warehouseId: string;
  qtyBase: number;
}

const TRIAGE_INCLUDE = {
  clientAccount: {
    select: { id: true, fullName: true, tradeName: true, phone: true, email: true, clientType: true, customerId: true },
  },
  lines: { orderBy: { lineOrder: "asc" as const } },
} satisfies Prisma.ClientGoodsRequestInclude;

type TriageRequestRow = Prisma.ClientGoodsRequestGetPayload<{ include: typeof TRIAGE_INCLUDE }>;

function serializeTriageRow(row: TriageRequestRow, extras?: { outbound?: unknown; creditExposure?: unknown }) {
  return {
    ...serializePortalSubmission(row),
    customerId: row.customerId,
    linkedInvoiceId: row.linkedInvoiceId,
    linkedReceiptId: row.linkedReceiptId,
    reserveStock: row.reserveStock,
    staffNotes: row.staffNotes,
    reviewerRemarks: row.reviewerRemarks,
    clientAccount: row.clientAccount,
    ...(extras?.outbound !== undefined ? { outboundOrder: extras.outbound } : {}),
    ...(extras?.creditExposure !== undefined ? { creditExposure: extras.creditExposure } : {}),
  };
}

// ===========================================================================
// 1. SUBMISSION TRIAGE, SKU MAPPING / PROMOTION & ATOMIC RESERVATION
// ===========================================================================

export async function listTriageQueue(params: { tenantSlug: string; requestId?: string | null; status?: string | null }) {
  const rows = await prisma.clientGoodsRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      status: { not: "DRAFT" },
      ...(params.requestId ? { id: params.requestId } : {}),
      ...(params.status && params.status !== "ALL" ? { lifecycleStatus: params.status.toLowerCase() } : {}),
    },
    include: TRIAGE_INCLUDE,
    orderBy: { createdAt: "desc" },
    take: 250,
  });

  const ids = rows.map((r) => r.id);
  const outbounds = ids.length
    ? await prisma.commercialOutboundOrder.findMany({
      where: { tenantSlug: params.tenantSlug, requestId: { in: ids } },
    })
    : [];
  const outboundByReq = new Map(outbounds.map((o) => [o.requestId, serializeOutboundOrder(o)]));

  const itemIds = Array.from(
    new Set(rows.flatMap((r) => r.lines.map((l) => l.itemId).filter((id): id is string => Boolean(id))))
  );
  const stockRows = itemIds.length
    ? await prisma.stockBalance.findMany({
      where: { tenantSlug: params.tenantSlug, itemId: { in: itemIds } },
    })
    : [];
  const availByItem = new Map<string, number>();
  for (const b of stockRows) {
    const onHand = toDecimalNumber(b.onHandBaseQty, 0) || toDecimalNumber(b.qtyOnHandBase, 0);
    const av = computeAvailableBaseQty(
      onHand,
      toDecimalNumber(b.reservedBaseQty, 0),
      toDecimalNumber(b.outboundStagedBaseQty, 0)
    );
    availByItem.set(b.itemId, dAdd(availByItem.get(b.itemId) || 0, Math.max(0, av), 4));
  }

  return {
    requests: rows.map((r) => ({
      ...serializeTriageRow(r, { outbound: outboundByReq.get(r.id) || null }),
      lines: serializePortalSubmission(r).lines.map((l) => ({
        ...l,
        availableBaseQty: l.itemId ? availByItem.get(l.itemId) || 0 : 0,
      })),
    })),
  };
}

export async function startOrderReview(actor: Core2Actor, requestId: string) {
  return prisma.$transaction(async (tx) => {
    const updated = await advanceClientOrderLifecycleTx(tx, {
      tenantSlug: actor.tenantSlug,
      requestId,
      to: "under_review",
      actorName: actor.userDisplay,
      note: "بدأت مراجعة الطلب وتدقيق الأسعار والأرصدة",
    });
    const full = await tx.clientGoodsRequest.findUniqueOrThrow({ where: { id: updated.id }, include: TRIAGE_INCLUDE });
    return { submission: serializeTriageRow(full) };
  });
}

export async function mapOrPromoteSubmissionLine(
  actor: Core2Actor,
  input: {
    requestId: string;
    lineId: string;
    mode: "MAP_EXISTING" | "PROMOTE_NEW_SKU";
    itemId?: string;
    variantId?: string | null;
    unitCode?: string | null;
    saleMode?: string | null;
    unitPrice?: number;
    sku?: string;
    nameAr?: string;
    nameEn?: string;
    customCategoryName?: string;
    customBaseUnitName?: string;
    purchasePrice?: number;
    wholesalePrice?: number;
    retailPrice?: number;
    multiplierToBase?: number;
    unitLabel?: string;
  }
) {
  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    const req = await tx.clientGoodsRequest.findFirst({
      where: { id: input.requestId, tenantSlug: actor.tenantSlug },
      include: TRIAGE_INCLUDE,
    });
    if (!req) throw new Core2OpsError("NOT_FOUND", "الطلب غير موجود ضمن نطاق المنشأة", 404);
    const lc = deriveClientLifecycleStatus(req);
    if (!["submitted", "under_review"].includes(lc)) {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", "لا يمكن ربط أو ترقية الأصناف بعد تأكيد الطلب", 409);
    }

    const line = req.lines.find((l) => l.id === input.lineId);
    if (!line) throw new Core2OpsError("NOT_FOUND", "سطر الطلب غير موجود", 404);

    let resolvedItemId = "";
    let resolvedVariantId: string | null = null;
    let resolvedTitle = line.itemTitle;
    let resolvedUnitCode = line.unitCode;
    let resolvedUnitLabel = line.unitLabel;
    let resolvedMult = Math.max(0.0001, toDecimalNumber(line.multiplierToBase, 1));
    const resolvedSaleMode =
      String(input.saleMode || line.saleMode || "BULK").toUpperCase() === "PARTIAL" ? "PARTIAL" : "BULK";
    let resolvedUnitPrice = toDecimalNumber(line.unitPrice, 0);

    if (input.mode === "MAP_EXISTING") {
      const targetId = String(input.itemId || "").trim();
      if (!targetId) throw new Core2OpsError("MISSING_ITEM", "يرجى تحديد الصنف المطلوب ربطه", 400);
      const item = await tx.inventoryItem.findFirst({
        where: { id: targetId, tenantSlug: actor.tenantSlug },
        include: { baseUnit: true, conversions: { include: { unit: true } }, variants: true },
      });
      if (!item) throw new Core2OpsError("NOT_FOUND", "الصنف المستهدف غير موجود في كتالوج المنشأة", 404);

      resolvedItemId = item.id;
      resolvedTitle = item.nameAr;

      if (input.variantId) {
        const v = item.variants.find((x) => x.id === input.variantId);
        if (!v) throw new Core2OpsError("NOT_FOUND", "المتغير المحدد غير موجود لهذا الصنف", 404);
        resolvedVariantId = v.id;
        resolvedTitle = v.titleAr;
      }

      const wantedCode = String(input.unitCode || line.unitCode || item.baseUnit.code).toUpperCase();
      const conv = item.conversions.find(
        (c) => (c.unitCode || c.unit.code || "").toUpperCase() === wantedCode
      );
      if (conv) {
        resolvedUnitCode = (conv.unitCode || conv.unit.code || wantedCode).toUpperCase();
        resolvedUnitLabel = conv.unitName || conv.customUnitLabel || conv.unit.nameAr;
        resolvedMult = Math.max(0.0001, toDecimalNumber(conv.multiplierToBase ?? conv.factorToBase, 1));
        if (input.unitPrice !== undefined) {
          resolvedUnitPrice = round2Decimal(Number(input.unitPrice));
        } else {
          const tierPrice =
            resolvedSaleMode === "PARTIAL"
              ? toDecimalNumber(conv.partialUnitPrice, 0)
              : toDecimalNumber(conv.bulkUnitPrice ?? conv.sellPrice, 0);
          resolvedUnitPrice =
            tierPrice > 0
              ? tierPrice
              : dMul(
                toDecimalNumber(resolvedSaleMode === "PARTIAL" ? item.retailPrice : item.wholesalePrice, 0),
                resolvedMult,
                2
              );
        }
      } else {
        resolvedUnitCode = item.baseUnit.code;
        resolvedUnitLabel = item.baseUnit.nameAr;
        resolvedMult = 1;
        if (input.unitPrice !== undefined) {
          resolvedUnitPrice = round2Decimal(Number(input.unitPrice));
        } else {
          resolvedUnitPrice = toDecimalNumber(
            resolvedSaleMode === "PARTIAL" ? item.retailPrice : item.wholesalePrice,
            0
          );
        }
      }
    } else {
      // PROMOTE_NEW_SKU
      const nameAr = String(input.nameAr || line.itemTitle).trim();
      if (!nameAr) throw new Core2OpsError("MISSING_NAME", "اسم الصنف مطلوب للترقية للكتالوج", 400);
      const sku =
        String(input.sku || "").trim().toUpperCase() ||
        `PRM-${compactDate()}-${suffix()}`;
      const existingSku = await tx.inventoryItem.findUnique({ where: { sku } });
      if (existingSku) throw new Core2OpsError("DUPLICATE_SKU", `رمز الصنف ${sku} مستخدم مسبقاً`, 409);

      const baseUom = await resolveOrCreateCustomUomTx(tx, {
        customUnitLabel: input.customBaseUnitName || (toDecimalNumber(line.multiplierToBase, 1) > 1 ? "حبة" : line.unitLabel),
      });
      const cat = input.customCategoryName
        ? await resolveOrCreateCustomCategoryTx(tx, { customCategoryName: input.customCategoryName })
        : null;
      const wh = await ensureDefaultWarehouseTx(tx);

      const mult = Math.max(
        0.0001,
        round4Decimal(Number(input.multiplierToBase ?? line.multiplierToBase ?? 1))
      );
      const unitPrice = round2Decimal(
        Number(input.unitPrice ?? toDecimalNumber(line.unitPrice, 0))
      );
      const wholesale = round2Decimal(
        Number(input.wholesalePrice ?? (unitPrice > 0 ? dDiv(unitPrice, mult, 2) : 0))
      );
      const retail = round2Decimal(Number(input.retailPrice ?? wholesale));
      const purchase = round2Decimal(Number(input.purchasePrice ?? 0));

      const createdItem = await tx.inventoryItem.create({
        data: {
          tenantSlug: actor.tenantSlug,
          sku,
          nameAr,
          nameEn: input.nameEn?.trim() || nameAr,
          sectorType: "COMMERCIAL",
          itemType: "STOCKABLE",
          categoryId: cat?.id ?? null,
          baseUnitId: baseUom.id,
          defaultWarehouseId: wh.id,
          purchasePrice: purchase,
          wholesalePrice: wholesale,
          retailPrice: retail,
          minSellPrice: Math.min(wholesale, retail),
          allowBulk: true,
          allowPartial: true,
          status: "ACTIVE",
          isActive: true,
        },
      });

      if (mult > 1) {
        const packLabel = String(input.unitLabel || line.unitLabel || "كرتون").trim();
        const packUom = await resolveOrCreateCustomUomTx(tx, { customUnitLabel: packLabel });
        await tx.itemUnitConversion.create({
          data: {
            itemId: createdItem.id,
            unitId: packUom.id,
            unitCode: packUom.code,
            unitName: packLabel,
            factorToBase: mult,
            multiplierToBase: mult,
            allowBulk: true,
            allowPartial: false,
            bulkUnitPrice: unitPrice > 0 ? unitPrice : dMul(wholesale, mult, 2),
            sellPrice: unitPrice > 0 ? unitPrice : dMul(wholesale, mult, 2),
          },
        });
        resolvedUnitCode = packUom.code;
        resolvedUnitLabel = packLabel;
      } else {
        resolvedUnitCode = baseUom.code;
        resolvedUnitLabel = baseUom.nameAr;
      }

      resolvedItemId = createdItem.id;
      resolvedTitle = createdItem.nameAr;
      resolvedMult = mult;
      resolvedUnitPrice = unitPrice > 0 ? unitPrice : dMul(wholesale, mult, 2);

      await ensureItemDefaultStockBucketTx(tx, {
        tenantSlug: actor.tenantSlug,
        itemId: createdItem.id,
        defaultWarehouseId: wh.id,
        purchasePrice: purchase,
      });
      await syncInventoryItemToPortalBoardTx(tx, {
        itemId: createdItem.id,
        actor,
      });

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "ترقية صنف عميل إلى الكتالوج",
        entityReference: `Item:${createdItem.sku}`,
        details: `ترقية البند (${line.itemTitle}) من الطلب ${req.requestNumber} إلى ${createdItem.sku}`,
      });
    }

    const reqQty = toDecimalNumber(line.requestedQty, 0);
    const nextBaseQty = dMul(reqQty, resolvedMult, 4);
    const nextLineTotal = dMul(reqQty, resolvedUnitPrice, 2);

    await tx.clientGoodsRequestLine.update({
      where: { id: line.id },
      data: {
        itemId: resolvedItemId,
        variantId: resolvedVariantId,
        itemTitle: resolvedTitle,
        unitCode: resolvedUnitCode,
        unitLabel: resolvedUnitLabel,
        multiplierToBase: resolvedMult,
        baseQty: nextBaseQty,
        saleMode: resolvedSaleMode,
        unitPrice: resolvedUnitPrice,
        lineTotal: nextLineTotal,
      },
    });

    const freshLines = await tx.clientGoodsRequestLine.findMany({ where: { requestId: req.id } });
    const nextTotal = freshLines.reduce((s, l) => dAdd(s, toDecimalNumber(l.lineTotal, 0), 2), 0);
    await tx.clientGoodsRequest.update({
      where: { id: req.id },
      data: {
        totalEstimated: nextTotal,
        ...(lc === "submitted" ? { lifecycleStatus: "under_review", reviewedAt: new Date(), reviewedByName: actor.userDisplay } : {}),
      },
    });

    const full = await tx.clientGoodsRequest.findUniqueOrThrow({ where: { id: req.id }, include: TRIAGE_INCLUDE });
    return { submission: serializeTriageRow(full), mappedItemId: resolvedItemId };
  });
}

export async function confirmAndReserveOrder(
  actor: Core2Actor,
  input: {
    requestId: string;
    warehouseId?: string | null;
    staffNotes?: string;
    creditPaidPlanned?: number;
    overrideCreditLimit?: boolean;
    skipApprovalCheck?: boolean;
    tx?: Tx;
    lines?: Array<{
      lineId: string;
      confirmedQty?: number;
      unitPrice?: number;
      saleMode?: string;
      warehouseId?: string;
    }>;
  }
) {
  const runTx = <T>(fn: (t: Tx) => Promise<T>): Promise<T> =>
    input.tx ? fn(input.tx) : prisma.$transaction(fn);
  return runTx(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    await assertCommercialPostingDateOpenTx(tx, new Date());

    const req = await tx.clientGoodsRequest.findFirst({
      where: { id: input.requestId, tenantSlug: actor.tenantSlug },
      include: TRIAGE_INCLUDE,
    });
    if (!req) throw new Core2OpsError("NOT_FOUND", "الطلب غير موجود ضمن نطاق المنشأة", 404);

    const lc = deriveClientLifecycleStatus(req);
    if (lc === "submitted") {
      await advanceClientOrderLifecycleTx(tx, {
        tenantSlug: actor.tenantSlug,
        requestId: req.id,
        to: "under_review",
        actorName: actor.userDisplay,
      });
    } else if (lc !== "under_review") {
      throw new Core2OpsError(
        "INVALID_STATE_TRANSITION",
        `الطلب في حالة (${lc}) ولا يمكن تأكيده وحجزه مرة أخرى`,
        409
      );
    }

    const unmapped = req.lines.filter((l) => !l.itemId);
    if (unmapped.length > 0) {
      throw new Core2OpsError(
        "UNMAPPED_CUSTOM_LINE",
        `يرجى ربط أو ترقية جميع الأصناف غير المدرجة قبل التأكيد (${unmapped.map((u) => u.itemTitle).join("، ")})`,
        422
      );
    }

    // Ensure linked AR Customer exists for credit guard & billing
    let customerId = req.customerId || req.clientAccount.customerId || null;
    if (!customerId) {
      const cust = await ensureCustomerWithAccountTx(tx, {
        tenantSlug: actor.tenantSlug,
        name: req.clientAccount.tradeName || req.clientAccount.fullName,
        phone: req.clientAccount.phone,
      });
      customerId = cust.id;
      await tx.clientPortalAccount.update({
        where: { id: req.clientAccountId },
        data: { customerId },
      });
    }

    const whDefault = await ensureDefaultWarehouseTx(tx, input.warehouseId || null);
    const overrideMap = new Map((input.lines || []).map((l) => [l.lineId, l]));

    const reservedSummary: ReservedSummaryItem[] = [];
    const outboundLines: OutboundPickLine[] = [];
    let totalConfirmed = 0;

    for (const line of req.lines) {
      const ov = overrideMap.get(line.id);
      const qty =
        ov?.confirmedQty !== undefined
          ? round4Decimal(Number(ov.confirmedQty))
          : toDecimalNumber(line.confirmedQty ?? line.requestedQty, 0);
      if (!(qty > 0)) {
        throw new Core2OpsError("INVALID_QTY", `الكمية المعتمدة للسطر (${line.itemTitle}) يجب أن تكون > 0`, 400);
      }
      const unitPrice =
        ov?.unitPrice !== undefined
          ? round2Decimal(Number(ov.unitPrice))
          : toDecimalNumber(line.unitPrice, 0);
      if (!(unitPrice >= 0)) {
        throw new Core2OpsError("INVALID_PRICE", `سعر السطر (${line.itemTitle}) غير صالح`, 400);
      }
      const saleMode: "BULK" | "PARTIAL" =
        String(ov?.saleMode || line.saleMode || "BULK").toUpperCase() === "PARTIAL" ? "PARTIAL" : "BULK";
      const mult = Math.max(0.0001, toDecimalNumber(line.multiplierToBase, 1));
      const baseQty = dMul(qty, mult, 4);
      const lineTotal = dMul(qty, unitPrice, 2);
      totalConfirmed = dAdd(totalConfirmed, lineTotal, 2);

      const item = await tx.inventoryItem.findFirst({
        where: { id: line.itemId!, tenantSlug: actor.tenantSlug },
        include: { baseUnit: true, conversions: { include: { unit: true } } },
      });
      if (!item) {
        throw new Core2OpsError("NOT_FOUND", `الصنف المرتبط بالسطر (${line.itemTitle}) غير موجود`, 404);
      }

      const lineWhId = ov?.warehouseId
        ? (await ensureDefaultWarehouseTx(tx, ov.warehouseId)).id
        : item.defaultWarehouseId || whDefault.id;

      await tx.clientGoodsRequestLine.update({
        where: { id: line.id },
        data: {
          confirmedQty: qty,
          unitPrice,
          saleMode,
          baseQty,
          lineTotal,
        },
      });

      const breakdown = formatCompoundStockBreakdown(
        baseQty,
        item.baseUnit.nameAr,
        item.conversions
          .filter((c) => toDecimalNumber(c.multiplierToBase ?? c.factorToBase, 1) > 1)
          .map((c) => ({
            label: c.unitName || c.customUnitLabel || c.unit.nameAr,
            factorToBase: toDecimalNumber(c.multiplierToBase ?? c.factorToBase, 1),
          }))
      ).formatted;

      const pickHint = await resolveOutboundPickHintTx(tx, {
        warehouseId: lineWhId,
        warehouseName: lineWhId === whDefault.id ? whDefault.nameAr : null,
        itemId: item.id,
        whZone: item.whZone,
        zoneLocation: item.zoneLocation,
        zoneBin: item.zoneBin,
      });

      outboundLines.push({
        requestLineId: line.id,
        itemId: item.id,
        variantId: line.variantId ?? null,
        itemTitle: line.itemTitle,
        saleMode,
        unitCode: line.unitCode,
        unitLabel: line.unitLabel,
        multiplierToBase: mult,
        orderedQty: qty,
        orderedBaseQty: baseQty,
        reservedBaseQty: item.itemType === "SERVICE" ? 0 : baseQty,
        pickedBaseQty: item.itemType === "SERVICE" ? 0 : baseQty,
        shortBaseQty: 0,
        variantVerified: !line.variantId,
        splitPerformed: false,
        warehouseId: lineWhId,
        unitPrice,
        baseUnitLabel: item.baseUnit.nameAr,
        breakdown,
        ...pickHint,
      });

      if (item.itemType !== "SERVICE") {
        reservedSummary.push({
          lineId: line.id,
          itemId: item.id,
          variantId: line.variantId ?? null,
          warehouseId: lineWhId,
          qtyBase: baseQty,
        });
      }
    }

    const creditPaid = Math.min(totalConfirmed, Math.max(0, round2Decimal(Number(input.creditPaidPlanned || 0))));
    const debitPlanned = Math.max(0, dSub(totalConfirmed, creditPaid, 2));

    // Order-level customer credit limit enforcement before reserving inventory
    if (!input.overrideCreditLimit && debitPlanned > 0) {
      const exposure = await computeCustomerCreditExposureTx(tx, {
        tenantSlug: actor.tenantSlug,
        customerId,
      });
      if (exposure.creditLimit > 0) {
        const projected = dAdd(exposure.totalExposure, debitPlanned, 2);
        if (dSub(projected, exposure.creditLimit, 2) > 0.005) {
          throw new Core2OpsError(
            "CREDIT_LIMIT_EXCEEDED",
            `تجاوز الطلب حد الائتمان المسموح للعميل (${exposure.creditLimit}): الانكشاف بعد التأكيد = ${projected}`,
            409,
            exposure
          );
        }
      }
    }

    // Optional Approval Gate for high-value Price/Offer Overrides during order confirmation
    if (!input.skipApprovalCheck && input.lines && input.lines.length > 0) {
      let overrideDiscountTotal = 0;
      for (const line of req.lines) {
        const ov = overrideMap.get(line.id);
        if (ov?.unitPrice !== undefined) {
          const baseUnitP = toDecimalNumber(line.unitPrice, 0);
          const ovPrice = round2Decimal(Number(ov.unitPrice));
          const q = ov.confirmedQty !== undefined ? round4Decimal(Number(ov.confirmedQty)) : toDecimalNumber(line.confirmedQty ?? line.requestedQty, 0);
          if (baseUnitP > ovPrice) {
            overrideDiscountTotal = dAdd(overrideDiscountTotal, dMul(dSub(baseUnitP, ovPrice, 2), q, 2), 2);
          }
        }
      }
      if (overrideDiscountTotal > 0.005) {
        const { tx: _ignoredTx, ...serializableInput } = input;
        void _ignoredTx;
        const approval = await evaluateAndRouteApprovalTx(tx, {
          module: "SALES",
          actionType: "PRICE_OFFER_OVERRIDE",
          targetType: "ClientOrderPriceOverride",
          targetId: req.id,
          documentNumber: req.requestNumber,
          summaryAr: `اعتماد خصم/تعديل سعر على الطلب ${req.requestNumber} بقيمة ${overrideDiscountTotal}`,
          summaryEn: `Price override approval for order ${req.requestNumber}`,
          amountBase: overrideDiscountTotal,
          currencyCode: req.currency,
          afterSnapshot: { actor, input: serializableInput },
          requestedById: actor.userId,
          requestedByName: actor.userDisplay,
          onlyIfRuleMatches: true,
        });
        if (approval.requiresApproval) {
          const curReq = await tx.clientGoodsRequest.findUniqueOrThrow({ where: { id: req.id }, include: TRIAGE_INCLUDE });
          return {
            requiresApproval: true,
            approvalRequest: approval.request,
            submission: serializeTriageRow(curReq),
            outboundOrder: null,
          };
        }
      }
    }

    for (const r of reservedSummary) {
      await reserveStockBucketTx(tx, {
        tenantSlug: actor.tenantSlug,
        itemId: r.itemId,
        warehouseId: r.warehouseId,
        variantId: r.variantId,
        qtyBase: r.qtyBase,
        referenceId: req.requestNumber,
        actor,
      });
    }

    await tx.clientGoodsRequest.update({
      where: { id: req.id },
      data: {
        customerId,
        totalConfirmed,
        creditPaidPlanned: creditPaid,
        debitPlanned,
        reserveStock: true,
        reservedSummaryJson: JSON.stringify(reservedSummary),
        staffNotes: input.staffNotes !== undefined ? input.staffNotes : req.staffNotes,
      },
    });

    await advanceClientOrderLifecycleTx(tx, {
      tenantSlug: actor.tenantSlug,
      requestId: req.id,
      to: "confirmed",
      actorName: actor.userDisplay,
      note: `تم تأكيد الطلب بمبلغ ${totalConfirmed} وحجز الكميات المطلوبة في المستودع`,
    });

    const existingOutbound = await tx.commercialOutboundOrder.findFirst({
      where: { tenantSlug: actor.tenantSlug, requestId: req.id, status: { not: "cancelled" } },
    });
    const outbound =
      existingOutbound ||
      (await tx.commercialOutboundOrder.create({
        data: {
          tenantSlug: actor.tenantSlug,
          outboundNumber: `OUT-${compactDate()}-${suffix()}${suffix()}`,
          requestId: req.id,
          warehouseId: whDefault.id,
          status: "pending_pick",
          linesJson: JSON.stringify(outboundLines),
        },
      }));

    await appendAuditLogTx(tx, {
      ...actor,
      actionType: "اعتماد وحجز طلب عميل (Core 2)",
      entityReference: req.requestNumber,
      details: `تأكيد ${req.requestNumber} بمبلغ ${totalConfirmed} وإنشاء أمر تجهيز ${outbound.outboundNumber}`,
    });

    const full = await tx.clientGoodsRequest.findUniqueOrThrow({ where: { id: req.id }, include: TRIAGE_INCLUDE });
    return { submission: serializeTriageRow(full, { outbound: serializeOutboundOrder(outbound) }), outboundOrder: serializeOutboundOrder(outbound) };
  });
}

export async function cancelAndReleaseOrder(actor: Core2Actor, requestId: string, reason?: string) {
  return prisma.$transaction(async (tx) => {
    await assertCommercialPostingDateOpenTx(tx, new Date());
    const req = await tx.clientGoodsRequest.findFirst({
      where: { id: requestId, tenantSlug: actor.tenantSlug },
      include: TRIAGE_INCLUDE,
    });
    if (!req) throw new Core2OpsError("NOT_FOUND", "الطلب غير موجود ضمن نطاق المنشأة", 404);
    const lc = deriveClientLifecycleStatus(req);
    if (!["submitted", "under_review", "confirmed"].includes(lc)) {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", `لا يمكن إلغاء الطلب في مرحلة (${lc})`, 409);
    }

    if (req.reserveStock) {
      const reserved = parseJsonArray<ReservedSummaryItem>(req.reservedSummaryJson);
      for (const r of reserved) {
        if (r.qtyBase > 0) {
          await releaseReservationBucketTx(tx, {
            tenantSlug: actor.tenantSlug,
            itemId: r.itemId,
            warehouseId: r.warehouseId,
            variantId: r.variantId,
            qtyBase: r.qtyBase,
            referenceId: req.requestNumber,
            actor,
          });
        }
      }
      await tx.clientGoodsRequest.update({
        where: { id: req.id },
        data: { reserveStock: false, reservedSummaryJson: "[]" },
      });
    }

    await tx.commercialOutboundOrder.updateMany({
      where: { tenantSlug: actor.tenantSlug, requestId: req.id, status: "pending_pick" },
      data: { status: "cancelled" },
    });

    await advanceClientOrderLifecycleTx(tx, {
      tenantSlug: actor.tenantSlug,
      requestId: req.id,
      to: "cancelled",
      actorName: actor.userDisplay,
      note: reason || "إلغاء إداري وفك الحجز المخزني",
    });

    const full = await tx.clientGoodsRequest.findUniqueOrThrow({ where: { id: req.id }, include: TRIAGE_INCLUDE });
    return { submission: serializeTriageRow(full) };
  });
}

// ===========================================================================
// 2. INBOUND ENGINE (Vendor -> PO -> GRN -> Stock & 215101 -> VendorBill)
// ===========================================================================

export async function listInboundWorkspace(params: { tenantSlug: string; poId?: string | null }) {
  const [vendors, pos] = await Promise.all([
    prisma.vendor.findMany({
      where: { tenantSlug: params.tenantSlug, isActive: true },
      orderBy: { nameAr: "asc" },
      take: 250,
    }),
    prisma.purchaseOrder.findMany({
      where: { tenantSlug: params.tenantSlug, ...(params.poId ? { id: params.poId } : {}) },
      include: {
        vendor: { select: { id: true, code: true, nameAr: true, phone: true } },
        items: true,
        goodsReceipts: { orderBy: { createdAt: "desc" } },
        bills: { select: { id: true, billNumber: true, totalAmount: true, paidAmount: true, balanceDue: true, status: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  ]);

  return {
    vendors: vendors.map((v) => ({ id: v.id, code: v.code, nameAr: v.nameAr, phone: v.phone })),
    purchaseOrders: pos.map((po) => ({
      id: po.id,
      poNumber: po.poNumber,
      vendorId: po.vendorId,
      vendor: po.vendor,
      projectId: po.projectId,
      warehouseId: po.warehouseId,
      workflowStatus: po.workflowStatus,
      status: po.status,
      expectedDate: po.expectedDate,
      sentAt: po.sentAt ? po.sentAt.toISOString() : null,
      subTotal: toDecimalNumber(po.subTotal, 0),
      taxTotal: toDecimalNumber(po.taxTotal, 0),
      grandTotal: toDecimalNumber(po.grandTotal, 0),
      currency: po.currency,
      notes: po.notes,
      createdAt: po.createdAt.toISOString(),
      createdAtDisplay: formatIsoToDmyTime(po.createdAt),
      items: po.items.map((it) => ({
        id: it.id,
        itemId: it.itemId,
        variantId: it.variantId,
        description: it.description,
        unit: it.unit,
        unitCode: it.unitCode,
        multiplierToBase: toDecimalNumber(it.multiplierToBase, 1),
        orderedBaseQty: toDecimalNumber(it.orderedBaseQty, 0),
        receivedBaseQty: toDecimalNumber(it.receivedBaseQty, 0),
        quantity: toDecimalNumber(it.quantity, 0),
        unitPrice: toDecimalNumber(it.unitPrice, 0),
        totalPrice: toDecimalNumber(it.totalPrice, 0),
      })),
      goodsReceipts: po.goodsReceipts.map((g) => ({
        id: g.id,
        grnNumber: g.grnNumber,
        warehouseId: g.warehouseId,
        journalEntryId: g.journalEntryId,
        status: g.status,
        qualityStatus: g.qualityStatus,
        receivedDate: g.receivedDate.toISOString(),
        receivedDateDisplay: formatIsoToDmyTime(g.receivedDate),
        postedAt: g.postedAt ? g.postedAt.toISOString() : null,
        receivedTotal: toDecimalNumber(g.receivedTotal, 0),
        orderedTotalQty: g.orderedTotalQty !== null ? toDecimalNumber(g.orderedTotalQty, 0) : null,
        receivedTotalQty: g.receivedTotalQty !== null ? toDecimalNumber(g.receivedTotalQty, 0) : null,
        invoicedTotalQty: g.invoicedTotalQty !== null ? toDecimalNumber(g.invoicedTotalQty, 0) : null,
        qtyVariance: g.qtyVariance !== null ? toDecimalNumber(g.qtyVariance, 0) : null,
        hasVariance: g.hasVariance,
        deliveryNoteRef: g.deliveryNoteRef,
        shipmentRef: g.shipmentRef,
        grossWeightKg: g.grossWeightKg !== null ? toDecimalNumber(g.grossWeightKg, 0) : null,
        volumeCbm: g.volumeCbm !== null ? toDecimalNumber(g.volumeCbm, 0) : null,
        palletCount: g.palletCount,
        cartonCount: g.cartonCount,
        whZone: g.whZone,
        zoneLocation: g.zoneLocation,
        zoneBin: g.zoneBin,
        warehouseNotes: g.warehouseNotes,
      })),
      bills: po.bills.map((b) => ({
        id: b.id,
        billNumber: b.billNumber,
        totalAmount: toDecimalNumber(b.totalAmount, 0),
        paidAmount: toDecimalNumber(b.paidAmount, 0),
        balanceDue: toDecimalNumber(b.balanceDue, 0),
        status: b.status,
      })),
    })),
  };
}

export async function createCommercialVendor(
  actor: Core2Actor,
  input: { nameAr: string; nameEn?: string; phone?: string; email?: string; address?: string }
) {
  if (!input.nameAr?.trim()) throw new Core2OpsError("MISSING_VENDOR_NAME", "اسم المورد مطلوب", 400);
  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    const created = await createVendorWithAccountTx(tx, {
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn?.trim(),
      phone: input.phone?.trim() || "770000000",
      email: input.email?.trim(),
      address: input.address?.trim(),
    });
    const vendor = await tx.vendor.update({
      where: { id: created.id },
      data: { tenantSlug: actor.tenantSlug },
    });
    return { vendor };
  });
}

export async function createInboundPurchaseOrder(
  actor: Core2Actor,
  input: {
    vendorId: string;
    warehouseId?: string | null;
    expectedDate?: string | null;
    currency?: string;
    notes?: string;
    sendImmediately?: boolean;
    items: Array<{
      itemId?: string | null;
      variantId?: string | null;
      description?: string;
      unit?: string;
      unitCode?: string | null;
      multiplierToBase?: number;
      quantity: number;
      unitPrice: number;
    }>;
  }
) {
  if (!input.vendorId) throw new Core2OpsError("MISSING_VENDOR", "يرجى اختيار المورد", 400);
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Core2OpsError("EMPTY_PO", "يرجى إضافة صنف واحد على الأقل لأمر الشراء", 400);
  }

  return prisma.$transaction(async (tx) => {
    const vendor = await tx.vendor.findFirst({ where: { id: input.vendorId, tenantSlug: actor.tenantSlug } });
    if (!vendor) throw new Core2OpsError("NOT_FOUND", "المورد غير موجود ضمن نطاق المنشأة", 404);
    const project = await ensureDefaultCommercialProjectTx(tx);
    const warehouse = await ensureDefaultWarehouseTx(tx, input.warehouseId || null);

    const preparedItems: Array<{
      itemId: string | null;
      variantId: string | null;
      description: string;
      unit: string;
      unitCode: string | null;
      multiplierToBase: number;
      orderedBaseQty: number;
      receivedBaseQty: number;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
    }> = [];
    let subTotal = 0;

    for (const raw of input.items) {
      const qty = round4Decimal(Number(raw.quantity));
      const price = round2Decimal(Number(raw.unitPrice));
      if (!(qty > 0)) throw new Core2OpsError("INVALID_QTY", "الكمية يجب أن تكون أكبر من صفر", 400);
      if (!(price >= 0)) throw new Core2OpsError("INVALID_PRICE", "سعر الشراء يجب أن يكون >= 0", 400);
      let desc = String(raw.description || "").trim();
      let unitLabel = String(raw.unit || "وحدة").trim();
      let unitCode = raw.unitCode ? String(raw.unitCode).toUpperCase() : null;
      let mult = Math.max(0.0001, round4Decimal(Number(raw.multiplierToBase || 1)));

      if (raw.itemId) {
        const item = await tx.inventoryItem.findFirst({
          where: { id: raw.itemId, tenantSlug: actor.tenantSlug },
          include: { baseUnit: true, conversions: { include: { unit: true } } },
        });
        if (!item) throw new Core2OpsError("NOT_FOUND", "الصنف غير موجود ضمن نطاق المنشأة", 404);
        if (!desc) desc = item.nameAr;
        if (unitCode) {
          const conv = item.conversions.find((c) => (c.unitCode || c.unit.code || "").toUpperCase() === unitCode);
          if (conv) {
            unitLabel = conv.unitName || conv.customUnitLabel || conv.unit.nameAr;
            mult = Math.max(0.0001, toDecimalNumber(conv.multiplierToBase ?? conv.factorToBase, 1));
          } else {
            unitLabel = item.baseUnit.nameAr;
            unitCode = item.baseUnit.code;
          }
        } else {
          unitLabel = item.baseUnit.nameAr;
          unitCode = item.baseUnit.code;
        }
      }

      const lineTotal = dMul(qty, price, 2);
      subTotal = dAdd(subTotal, lineTotal, 2);
      preparedItems.push({
        itemId: raw.itemId ?? null,
        variantId: raw.variantId ?? null,
        description: desc || "صنف مشتريات",
        unit: unitLabel,
        unitCode,
        multiplierToBase: mult,
        orderedBaseQty: dMul(qty, mult, 4),
        receivedBaseQty: 0,
        quantity: qty,
        unitPrice: price,
        totalPrice: lineTotal,
      });
    }

    const sendNow = Boolean(input.sendImmediately);
    const po = await tx.purchaseOrder.create({
      data: {
        tenantSlug: actor.tenantSlug,
        poNumber: `PO-${compactDate()}-${suffix()}${suffix()}`,
        vendorId: vendor.id,
        projectId: project.id,
        warehouseId: warehouse.id,
        expectedDate: input.expectedDate || null,
        status: sendNow ? "PENDING_APPROVAL" : "DRAFT",
        workflowStatus: sendNow ? "po_sent" : "po_draft",
        sentAt: sendNow ? new Date() : null,
        subTotal,
        taxTotal: 0,
        grandTotal: subTotal,
        currency: (input.currency || "YER").toUpperCase(),
        notes: input.notes || null,
        items: { create: preparedItems },
      },
      include: { vendor: true, items: true, goodsReceipts: true, bills: true },
    });

    await appendAuditLogTx(tx, {
      ...actor,
      actionType: "إنشاء أمر شراء (Core 2)",
      entityReference: po.poNumber,
      details: `أمر شراء للمورد ${vendor.nameAr} بإجمالي ${subTotal} (${po.workflowStatus})`,
    });

    return { purchaseOrder: po };
  });
}

export async function transitionPoWorkflow(
  actor: Core2Actor,
  input: {
    purchaseOrderId: string;
    action: "SEND_PO" | "START_GRN_RECEIVING";
    warehouseId?: string | null;
    warehouseNotes?: string;
  }
) {
  return prisma.$transaction(async (tx) => {
    const po = await tx.purchaseOrder.findFirst({
      where: { id: input.purchaseOrderId, tenantSlug: actor.tenantSlug },
      include: { items: true, vendor: true },
    });
    if (!po) throw new Core2OpsError("NOT_FOUND", "أمر الشراء غير موجود ضمن نطاق المنشأة", 404);

    if (input.action === "SEND_PO") {
      if (po.workflowStatus !== "po_draft") {
        throw new Core2OpsError("INVALID_STATE_TRANSITION", `لا يمكن إرسال أمر الشراء في حالة (${po.workflowStatus})`, 409);
      }
      const updated = await tx.purchaseOrder.update({
        where: { id: po.id },
        data: { workflowStatus: "po_sent", status: "PENDING_APPROVAL", sentAt: new Date() },
        include: { items: true, vendor: true, goodsReceipts: true, bills: true },
      });
      return { purchaseOrder: updated };
    }

    // START_GRN_RECEIVING
    if (po.workflowStatus !== "po_sent" && po.workflowStatus !== "grn_receiving") {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", `أمر الشراء يجب أن يكون مُرسلاً قبل الاستلام (${po.workflowStatus})`, 409);
    }
    const warehouse = await ensureDefaultWarehouseTx(tx, input.warehouseId || po.warehouseId);
    const grn = await tx.goodsReceipt.create({
      data: {
        tenantSlug: actor.tenantSlug,
        grnNumber: `GRN-${compactDate()}-${suffix()}${suffix()}`,
        purchaseOrderId: po.id,
        warehouseId: warehouse.id,
        status: "grn_receiving",
        qualityStatus: "PASSED",
        receivedById: actor.userId ?? null,
        receivedByName: actor.userDisplay,
        receivedTotal: 0,
        hasVariance: false,
        itemsJson: JSON.stringify(
          po.items.map((it) => ({
            poItemId: it.id,
            itemId: it.itemId,
            variantId: it.variantId,
            description: it.description,
            unitCode: it.unitCode,
            multiplierToBase: toDecimalNumber(it.multiplierToBase, 1),
            quantity: toDecimalNumber(it.quantity, 0),
            unitCost: toDecimalNumber(it.unitPrice, 0),
          }))
        ),
        warehouseNotes: input.warehouseNotes || "قيد الفحص والاستلام المخزني",
      },
    });
    const updatedPo = await tx.purchaseOrder.update({
      where: { id: po.id },
      data: { workflowStatus: "grn_receiving", warehouseId: warehouse.id },
      include: { items: true, vendor: true, goodsReceipts: true, bills: true },
    });
    return { purchaseOrder: updatedPo, goodsReceipt: grn };
  });
}

export async function postGoodsReceipt(
  actor: Core2Actor,
  input: {
    purchaseOrderId: string;
    grnId?: string | null;
    warehouseId?: string | null;
    qualityStatus?: string;
    warehouseNotes?: string;
    postingDate?: string;
    autoPostBill?: boolean;
    deliveryNoteRef?: string | null;
    shipmentRef?: string | null;
    grossWeightKg?: number | null;
    volumeCbm?: number | null;
    palletCount?: number | null;
    cartonCount?: number | null;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
    items?: Array<{
      poItemId?: string;
      itemId?: string | null;
      variantId?: string | null;
      quantity?: number;
      unitCost?: number;
      multiplierToBase?: number;
      batchCode?: string | null;
      supplierBatchCode?: string | null;
      manufacturedAt?: string | null;
      expiresAt?: string | null;
      whZone?: string | null;
      zoneLocation?: string | null;
      zoneBin?: string | null;
    }>;
  }
) {
  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    const postDate = input.postingDate ? new Date(input.postingDate) : new Date();
    await assertCommercialPostingDateOpenTx(tx, postDate);

    const po = await tx.purchaseOrder.findFirst({
      where: { id: input.purchaseOrderId, tenantSlug: actor.tenantSlug },
      include: { items: true, vendor: true, project: true },
    });
    if (!po) throw new Core2OpsError("NOT_FOUND", "أمر الشراء غير موجود ضمن نطاق المنشأة", 404);
    if (!["po_sent", "grn_receiving"].includes(po.workflowStatus)) {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", `لا يمكن ترحيل الاستلام في حالة (${po.workflowStatus})`, 409);
    }

    const warehouse = await ensureDefaultWarehouseTx(tx, input.warehouseId || po.warehouseId);
    const existingGrn = input.grnId
      ? await tx.goodsReceipt.findFirst({ where: { id: input.grnId, purchaseOrderId: po.id, tenantSlug: actor.tenantSlug } })
      : await tx.goodsReceipt.findFirst({
        where: { purchaseOrderId: po.id, tenantSlug: actor.tenantSlug, status: "grn_receiving" },
        orderBy: { createdAt: "desc" },
      });
    if (existingGrn && existingGrn.status === "grn_posted") {
      throw new Core2OpsError("ALREADY_SETTLED", "سند الاستلام مرحل بالفعل", 409);
    }

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
    const grnClearingCode = controlAccounts.grnClearingAccount || "215101";

    const linesToReceive: Array<{
      poItemId?: string;
      itemId?: string | null;
      variantId?: string | null;
      quantity?: number;
      unitCost?: number;
      multiplierToBase?: number;
      batchCode?: string | null;
      supplierBatchCode?: string | null;
      manufacturedAt?: string | null;
      expiresAt?: string | null;
      whZone?: string | null;
      zoneLocation?: string | null;
      zoneBin?: string | null;
    }> =
      Array.isArray(input.items) && input.items.length > 0
        ? input.items
        : po.items
            .map((it) => {
              const mult = Math.max(0.0001, toDecimalNumber(it.multiplierToBase, 1));
              const orderedQty = toDecimalNumber(it.quantity, 0);
              const alreadyRecQty = dDiv(toDecimalNumber(it.receivedBaseQty, 0), mult, 4);
              const remainingQty = Math.max(0, round4Decimal(dSub(orderedQty, alreadyRecQty, 4)));
              return {
                poItemId: it.id,
                itemId: it.itemId,
                variantId: it.variantId,
                quantity: remainingQty,
                unitCost: toDecimalNumber(it.unitPrice, 0),
                multiplierToBase: mult,
              };
            })
            .filter((x) => x.quantity > 0);

    const cumulativeReceivedByPoItem = new Map<string, number>(
      po.items.map((it) => [it.id, toDecimalNumber(it.receivedBaseQty, 0)])
    );
    const allowOverReceipt = Boolean((input as { allowOverReceipt?: boolean }).allowOverReceipt);

    let receivedTotal = 0;
    let receivedTotalBase = 0;
    let receivedTotalQty = 0;
    const poCurrency = (po.currency || "YER").toUpperCase();
    const poRate = poCurrency === "YER" ? 1 : await getExchangeRateToYER(tx, poCurrency, postDate);
    const orderedTotalQty = po.items.reduce((s, it) => dAdd(s, toDecimalNumber(it.quantity, 0), 4), 0);
    const glLines: Array<{ accountId?: string; accountCode?: string; debit?: number; credit?: number; currency?: string; exchangeRate?: number; memo: string; projectId: string; costCenterId: string | null }> = [];
    const lotMeta: Array<Record<string, unknown>> = [];
    const grnNumber = existingGrn?.grnNumber || `GRN-${compactDate()}-${suffix()}${suffix()}`;

    for (const line of linesToReceive) {
      const poItem = line.poItemId ? po.items.find((x) => x.id === line.poItemId) : undefined;
      const itemId = line.itemId || poItem?.itemId || null;
      const variantId = line.variantId ?? poItem?.variantId ?? null;
      const qty = round4Decimal(Number(line.quantity ?? poItem?.quantity ?? 0));
      const unitCost = round2Decimal(Number(line.unitCost ?? poItem?.unitPrice ?? 0));
      const mult = Math.max(0.0001, round4Decimal(Number(line.multiplierToBase ?? poItem?.multiplierToBase ?? 1)));
      if (!(qty > 0)) continue;

      if (poItem && !allowOverReceipt) {
        const poItemMult = Math.max(0.0001, toDecimalNumber(poItem.multiplierToBase, mult));
        const orderedBase = dMul(toDecimalNumber(poItem.quantity, 0), poItemMult, 4);
        const alreadyReceivedBase = cumulativeReceivedByPoItem.get(poItem.id) ?? 0;
        const incomingBase = dMul(qty, mult, 4);
        if (orderedBase > 0 && dAdd(alreadyReceivedBase, incomingBase, 4) > orderedBase + 0.0001) {
          throw new Core2OpsError(
            "GRN_OVER_RECEIPT",
            `الكمية المستلمة التراكمية (${dAdd(alreadyReceivedBase, incomingBase, 4)}) تتجاوز الكمية المطلوبة في أمر الشراء (${orderedBase})`,
            422
          );
        }
      }

      receivedTotalQty = dAdd(receivedTotalQty, qty, 4);
      const lineOrderedQty = poItem ? toDecimalNumber(poItem.quantity, 0) : null;
      const lineQtyVariance = lineOrderedQty !== null ? round4Decimal(qty - lineOrderedQty) : null;
      const lineVal = dMul(qty, unitCost, 2);
      const lineValBase = round2Decimal(dMul(lineVal, poRate, 4));
      receivedTotal = dAdd(receivedTotal, lineVal, 2);
      receivedTotalBase = dAdd(receivedTotalBase, lineValBase, 2);

      if (itemId) {
        const itemRec = await tx.inventoryItem.findFirst({
          where: { id: itemId, tenantSlug: actor.tenantSlug },
        });
        if (!itemRec) throw new Core2OpsError("NOT_FOUND", `الصنف (${itemId}) غير موجود في المنشأة`, 404);
        const qtyBase = dMul(qty, mult, 4);
        const unitCostBase = dMul(dDiv(unitCost, mult, 4), poRate, 4);
        const resolvedZone = line.whZone?.trim() || input.whZone?.trim() || itemRec.whZone || null;
        const resolvedLocation = line.zoneLocation?.trim() || input.zoneLocation?.trim() || itemRec.zoneLocation || null;
        const resolvedBin = line.zoneBin?.trim() || input.zoneBin?.trim() || itemRec.zoneBin || null;
        const batchList = parseBatchCodesList(line.batchCode);
        const primaryBatchCode = batchList[0] || null;
        const resolvedMfgAt = parseFlexibleDateToYmd(line.manufacturedAt) || itemRec.productionDate || null;
        const resolvedExpAt =
          parseFlexibleDateToYmd(line.expiresAt, { endOfMonthForMonthOnly: true }) || itemRec.expiryDate || null;

        const bucketState = await receiveStockBucketTx(tx, {
          tenantSlug: actor.tenantSlug,
          itemId: itemRec.id,
          warehouseId: warehouse.id,
          variantId,
          qtyBase,
          unitCostBase,
          movementType: "PURCHASE_IN",
          referenceType: "GRN",
          referenceId: grnNumber,
          notes: `استلام مخزني ${grnNumber} (${po.poNumber})`,
          postingDate: postDate,
          whZone: resolvedZone,
          zoneLocation: resolvedLocation,
          zoneBin: resolvedBin,
          batchCode: primaryBatchCode,
          expiresAt: resolvedExpAt,
          shipmentRef: input.shipmentRef?.trim() || null,
          deliveryNoteRef: input.deliveryNoteRef?.trim() || null,
          orderedQty: lineOrderedQty,
          receivedQty: qty,
          qtyVariance: lineQtyVariance,
          skipLotCreation: true,
          actor,
        });

        const lotCodesToCreate = batchList.length > 0 ? batchList : [null];
        let remainingLotQty = qtyBase;
        for (let idx = 0; idx < lotCodesToCreate.length; idx++) {
          const code = lotCodesToCreate[idx];
          const isLast = idx === lotCodesToCreate.length - 1;
          const lotQty = isLast
            ? round4Decimal(remainingLotQty)
            : round4Decimal(dDiv(qtyBase, lotCodesToCreate.length, 4));
          remainingLotQty = dSub(remainingLotQty, lotQty, 4);
          if (!(lotQty > 0)) continue;
          await tx.inventoryLot.create({
            data: {
              lotNumber: `LOT-${postDate.getUTCFullYear()}-${suffix()}${suffix()}`,
              projectId: po.projectId,
              itemId: itemRec.id,
              warehouseId: warehouse.id,
              grade: itemRec.grade || itemRec.nameAr,
              initialQuantity: lotQty,
              currentQuantity: lotQty,
              unitCost: unitCostBase,
              batchCode: code,
              supplierBatchCode: line.supplierBatchCode?.trim() || null,
              manufacturedAt: resolvedMfgAt,
              expiresAt: resolvedExpAt,
              whZone: resolvedZone,
              zoneLocation: resolvedLocation,
              zoneBin: resolvedBin,
              shipmentRef: input.shipmentRef?.trim() || null,
              receivedDate: postDate,
            },
          });
        }

        if (poItem) {
          const nextPoItemReceivedBase = dAdd(cumulativeReceivedByPoItem.get(poItem.id) ?? toDecimalNumber(poItem.receivedBaseQty, 0), qtyBase, 4);
          cumulativeReceivedByPoItem.set(poItem.id, nextPoItemReceivedBase);
          await tx.purchaseOrderItem.update({
            where: { id: poItem.id },
            data: { receivedBaseQty: nextPoItemReceivedBase },
          });
        }

        if (lineValBase > 0.005) {
          glLines.push({
            ...(itemRec.inventoryAccountId
              ? { accountId: itemRec.inventoryAccountId }
              : {
                accountCode:
                  itemRec.itemType === "CONSUMABLE"
                    ? controlAccounts.inventoryInputsAccount || "113201"
                    : controlAccounts.inventoryAssetAccount || "113101",
              }),
            debit: lineValBase,
            currency: "YER",
            exchangeRate: 1,
            memo: `وارد مخزون ${itemRec.nameAr} (${grnNumber})${poCurrency !== "YER" ? ` [${lineVal} ${poCurrency} @ ${poRate}]` : ""}`,
            projectId: po.projectId,
            costCenterId: po.project.costCenterId ?? po.vendor.costCenterId ?? null,
          });
        }

        lotMeta.push({
          itemId: itemRec.id,
          sku: itemRec.sku,
          orderedQty: lineOrderedQty,
          qty,
          qtyVariance: lineQtyVariance,
          multiplierToBase: mult,
          qtyBase,
          unitCostBase,
          batchCodes: batchList,
          expiresAt: resolvedExpAt,
          whZone: resolvedZone,
          zoneLocation: resolvedLocation,
          zoneBin: resolvedBin,
          onHandAfter: bucketState.onHandBaseQty,
          availableAfter: bucketState.availableBaseQty,
        });
      }
    }

    let journalEntry: { id: string; entryNumber: string } | null = null;
    if (receivedTotalBase > 0.005 && glLines.length > 0) {
      const totalDebits = glLines.reduce((s, l) => dAdd(s, l.debit || 0, 2), 0);
      glLines.push({
        accountCode: grnClearingCode,
        credit: totalDebits,
        currency: "YER",
        exchangeRate: 1,
        memo: `وسيط استلام بضائع غير مفوترة (${grnNumber} / ${po.poNumber})`,
        projectId: po.projectId,
        costCenterId: po.project.costCenterId ?? po.vendor.costCenterId ?? null,
      });
      const je = await postJournalEntry({
        tx,
        date: postDate,
        reference: grnNumber,
        narrationAr: `إثبات استلام مخزني ${grnNumber} — أمر شراء ${po.poNumber} (${po.vendor.nameAr})`,
        narrationEn: `Inventory GRN ${grnNumber} (${po.poNumber})`,
        sourceType: "INVENTORY_MOVEMENT",
        sourceId: po.id,
        projectId: po.projectId,
        costCenterId: po.project.costCenterId ?? null,
        createdById: actor.userId ?? undefined,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: glLines,
      });
      journalEntry = { id: je.id, entryNumber: je.entryNumber };
    }

    const invoicedTotalQty = input.autoPostBill ? receivedTotalQty : null;
    const grnVariance = computeGrnVarianceSummary({
      orderedTotalQty,
      receivedTotalQty,
      invoicedTotalQty: invoicedTotalQty ?? undefined,
    });
    const hasVariance =
      Math.abs(dSub(receivedTotal, toDecimalNumber(po.grandTotal, 0), 2)) > 0.01 || grnVariance.hasVariance;
    const manifestFields = {
      orderedTotalQty: orderedTotalQty > 0 ? orderedTotalQty : null,
      receivedTotalQty,
      invoicedTotalQty,
      qtyVariance: orderedTotalQty > 0 ? grnVariance.qtyVariance : null,
      deliveryNoteRef: input.deliveryNoteRef?.trim() || null,
      shipmentRef: input.shipmentRef?.trim() || null,
      grossWeightKg:
        input.grossWeightKg !== undefined && input.grossWeightKg !== null && Number.isFinite(Number(input.grossWeightKg))
          ? Number(input.grossWeightKg)
          : null,
      volumeCbm:
        input.volumeCbm !== undefined && input.volumeCbm !== null && Number.isFinite(Number(input.volumeCbm))
          ? Number(input.volumeCbm)
          : null,
      palletCount:
        input.palletCount !== undefined && input.palletCount !== null && Number.isFinite(Number(input.palletCount))
          ? Math.trunc(Number(input.palletCount))
          : null,
      cartonCount:
        input.cartonCount !== undefined && input.cartonCount !== null && Number.isFinite(Number(input.cartonCount))
          ? Math.trunc(Number(input.cartonCount))
          : null,
      whZone: input.whZone?.trim() || null,
      zoneLocation: input.zoneLocation?.trim() || null,
      zoneBin: input.zoneBin?.trim() || null,
    };
    const savedGrn = existingGrn
      ? await tx.goodsReceipt.update({
        where: { id: existingGrn.id },
        data: {
          warehouseId: warehouse.id,
          status: "grn_posted",
          qualityStatus: String(input.qualityStatus || "PASSED").toUpperCase(),
          receivedById: actor.userId ?? null,
          receivedByName: actor.userDisplay,
          postedAt: new Date(),
          receivedTotal,
          hasVariance,
          ...manifestFields,
          journalEntryId: journalEntry?.id ?? null,
          itemsJson: JSON.stringify(lotMeta),
          warehouseNotes: input.warehouseNotes || existingGrn.warehouseNotes,
        },
      })
      : await tx.goodsReceipt.create({
        data: {
          tenantSlug: actor.tenantSlug,
          grnNumber,
          purchaseOrderId: po.id,
          warehouseId: warehouse.id,
          status: "grn_posted",
          qualityStatus: String(input.qualityStatus || "PASSED").toUpperCase(),
          receivedById: actor.userId ?? null,
          receivedByName: actor.userDisplay,
          receivedDate: postDate,
          postedAt: new Date(),
          receivedTotal,
          hasVariance,
          ...manifestFields,
          journalEntryId: journalEntry?.id ?? null,
          itemsJson: JSON.stringify(lotMeta),
          warehouseNotes: input.warehouseNotes || "تم الاستلام المخزني وترحيل الرصيد",
        },
      });

    const allPoItemsReceived =
      po.items.length === 0 ||
      po.items.every((it) => {
        const orderedBase = dMul(
          toDecimalNumber(it.quantity, 0),
          Math.max(0.0001, toDecimalNumber(it.multiplierToBase, 1)),
          4
        );
        if (orderedBase <= 0) return true;
        const recBase = cumulativeReceivedByPoItem.get(it.id) ?? toDecimalNumber(it.receivedBaseQty, 0);
        return recBase >= orderedBase - 0.0001;
      });

    await tx.purchaseOrder.update({
      where: { id: po.id },
      data: {
        workflowStatus: allPoItemsReceived ? "grn_posted" : "grn_receiving",
        status: "APPROVED",
        warehouseId: warehouse.id,
      },
    });

    let billResult: Awaited<ReturnType<typeof postVendorBill>> | null = null;
    if (input.autoPostBill && receivedTotal > 0.005) {
      billResult = await postVendorBill({
        vendorId: po.vendorId,
        projectId: po.projectId,
        purchaseOrderId: po.id,
        totalAmount: receivedTotal,
        currency: po.currency,
        date: postDate,
        isInventory: true,
        notes: `فاتورة مورد لأمر الشراء ${po.poNumber} وسند الاستلام ${grnNumber}`,
        createdById: actor.userId ?? undefined,
        skipApprovalCheck: true,
        tenantSlug: actor.tenantSlug,
        tx,
      });
    }

    await appendAuditLogTx(tx, {
      ...actor,
      actionType: "ترحيل سند استلام بضاعة (GRN)",
      entityReference: grnNumber,
      details: `استلام ${receivedTotal} لأمر الشراء ${po.poNumber} في مستودع ${warehouse.nameAr}`,
    });

    return {
      goodsReceipt: savedGrn,
      journalEntry,
      bill: billResult?.bill ?? null,
    };
  });
}

export async function createInboundVendorBillOrPayment(
  actor: Core2Actor,
  body: {
    mode: "BILL" | "PAYMENT";
    vendorId: string;
    purchaseOrderId?: string | null;
    billId?: string | null;
    treasuryId?: string | null;
    amount?: number;
    notes?: string;
    date?: string;
  }
) {
  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    const vendor = await tx.vendor.findFirst({ where: { id: body.vendorId, tenantSlug: actor.tenantSlug } });
    if (!vendor) throw new Core2OpsError("NOT_FOUND", "المورد غير موجود ضمن نطاق المنشأة", 404);

    if (body.mode === "BILL") {
      const po = body.purchaseOrderId
        ? await tx.purchaseOrder.findFirst({
          where: { id: body.purchaseOrderId, tenantSlug: actor.tenantSlug, vendorId: vendor.id },
        })
        : null;
      const project = await ensureDefaultCommercialProjectTx(tx);
      const amount = round2Decimal(Number(body.amount ?? toDecimalNumber(po?.grandTotal, 0)));
      const res = await postVendorBill({
        vendorId: vendor.id,
        projectId: po?.projectId || project.id,
        purchaseOrderId: po?.id ?? null,
        totalAmount: amount,
        currency: po?.currency || "YER",
        date: body.date ? new Date(body.date) : new Date(),
        isInventory: true,
        notes: body.notes || (po ? `فاتورة شراء مطابقة لأمر الشراء ${po.poNumber}` : "فاتورة مشتريات تجارية"),
        createdById: actor.userId ?? undefined,
        skipApprovalCheck: true,
        tenantSlug: actor.tenantSlug,
        tx,
      });
      return { bill: res.bill, journalEntry: res.journalEntry };
    }

    if (!body.treasuryId) throw new Core2OpsError("MISSING_TREASURY", "يرجى تحديد حساب الخزينة / البنك للدفع", 400);
    const payRes = await postVendorPayment({
      vendorId: vendor.id,
      billId: body.billId ?? null,
      treasuryId: body.treasuryId,
      amount: Number(body.amount || 0),
      date: body.date ? new Date(body.date) : new Date(),
      notes: body.notes || "سداد مستحقات مورد (Core 2)",
      createdById: actor.userId ?? undefined,
      skipApprovalCheck: true,
      tenantSlug: actor.tenantSlug,
      tx,
    });
    return { voucher: payRes.voucher, payment: payRes.voucher, journalEntry: payRes.journalEntry };
  });
}

// ===========================================================================
// 3. OUTBOUND ENGINE (pending_pick -> picking -> split/short-pick -> packed_staged)
// ===========================================================================

type OutboundRow = Prisma.CommercialOutboundOrderGetPayload<Record<string, never>>;

function serializeOutboundOrder(o: OutboundRow) {
  return {
    id: o.id,
    outboundNumber: o.outboundNumber,
    requestId: o.requestId,
    warehouseId: o.warehouseId,
    status: o.status,
    hasUnitSplit: o.hasUnitSplit,
    hasShortPick: o.hasShortPick,
    shortPickReason: o.shortPickReason,
    splitNotes: parseJsonArray<Record<string, unknown>>(o.splitNotesJson),
    lines: parseJsonArray<OutboundPickLine>(o.linesJson),
    dispatchTripId: o.dispatchTripId,
    pickedByName: o.pickedByName,
    pickedAt: o.pickedAt ? o.pickedAt.toISOString() : null,
    packedByName: o.packedByName,
    stagedAt: o.stagedAt ? o.stagedAt.toISOString() : null,
    notes: o.notes,
    createdAt: o.createdAt.toISOString(),
    createdAtDisplay: formatIsoToDmyTime(o.createdAt),
  };
}

export async function listOutboundQueue(params: { tenantSlug: string; status?: string | null; outboundId?: string | null }) {
  const rows = await prisma.commercialOutboundOrder.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      ...(params.outboundId ? { id: params.outboundId } : {}),
      ...(params.status && params.status !== "ALL" ? { status: params.status } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 250,
  });
  const reqIds = Array.from(new Set(rows.map((r) => r.requestId)));
  const requests = reqIds.length
    ? await prisma.clientGoodsRequest.findMany({
      where: { id: { in: reqIds }, tenantSlug: params.tenantSlug },
      select: {
        id: true,
        requestNumber: true,
        fulfillmentPreference: true,
        deliveryAddress: true,
        requestedDeliveryDate: true,
        clientAccount: { select: { fullName: true, phone: true } },
      },
    })
    : [];
  const reqMap = new Map(requests.map((r) => [r.id, r]));

  return {
    outboundOrders: rows.map((o) => ({
      ...serializeOutboundOrder(o),
      order: reqMap.get(o.requestId) || null,
    })),
  };
}

export async function createOutboundOrderForRequest(actor: Core2Actor, requestId: string) {
  return prisma.$transaction(async (tx) => {
    const req = await tx.clientGoodsRequest.findFirst({
      where: { id: requestId, tenantSlug: actor.tenantSlug },
      include: TRIAGE_INCLUDE,
    });
    if (!req) throw new Core2OpsError("NOT_FOUND", "الطلب غير موجود", 404);
    if (deriveClientLifecycleStatus(req) !== "confirmed") {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", "يجب تأكيد الطلب أولاً قبل إنشاء أمر التجهيز", 409);
    }
    const existing = await tx.commercialOutboundOrder.findFirst({
      where: { tenantSlug: actor.tenantSlug, requestId: req.id, status: { not: "cancelled" } },
    });
    if (existing) return { outboundOrder: serializeOutboundOrder(existing) };

    const wh = await ensureDefaultWarehouseTx(tx);
    const lines: OutboundPickLine[] = [];
    for (const l of req.lines) {
      if (!l.itemId) continue;
      const q = toDecimalNumber(l.confirmedQty ?? l.requestedQty, 0);
      const m = Math.max(0.0001, toDecimalNumber(l.multiplierToBase, 1));
      const bq = dMul(q, m, 4);
      const pickHint = await resolveOutboundPickHintTx(tx, {
        warehouseId: wh.id,
        warehouseName: wh.nameAr,
        itemId: l.itemId,
      });
      lines.push({
        requestLineId: l.id,
        itemId: l.itemId,
        variantId: l.variantId ?? null,
        itemTitle: l.itemTitle,
        saleMode: String(l.saleMode || "BULK").toUpperCase() === "PARTIAL" ? "PARTIAL" : "BULK",
        unitCode: l.unitCode,
        unitLabel: l.unitLabel,
        multiplierToBase: m,
        orderedQty: q,
        orderedBaseQty: bq,
        reservedBaseQty: bq,
        pickedBaseQty: bq,
        shortBaseQty: 0,
        variantVerified: !l.variantId,
        splitPerformed: false,
        warehouseId: wh.id,
        unitPrice: toDecimalNumber(l.unitPrice, 0),
        baseUnitLabel: "وحدة",
        breakdown: `${q} ${l.unitLabel}`,
        ...pickHint,
      });
    }

    const created = await tx.commercialOutboundOrder.create({
      data: {
        tenantSlug: actor.tenantSlug,
        outboundNumber: `OUT-${compactDate()}-${suffix()}${suffix()}`,
        requestId: req.id,
        warehouseId: wh.id,
        status: "pending_pick",
        linesJson: JSON.stringify(lines),
      },
    });
    return { outboundOrder: serializeOutboundOrder(created) };
  });
}

export async function startOutboundPicking(actor: Core2Actor, outboundId: string) {
  return prisma.$transaction(async (tx) => {
    const out = await tx.commercialOutboundOrder.findFirst({
      where: { id: outboundId, tenantSlug: actor.tenantSlug },
    });
    if (!out) throw new Core2OpsError("NOT_FOUND", "أمر التجهيز غير موجود", 404);
    if (out.status !== "pending_pick") {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", `لا يمكن بدء الالتقاط من حالة (${out.status})`, 409);
    }
    const updated = await tx.commercialOutboundOrder.update({
      where: { id: out.id },
      data: { status: "picking", pickedByName: actor.userDisplay, pickedAt: new Date() },
    });
    await advanceClientOrderLifecycleTx(tx, {
      tenantSlug: actor.tenantSlug,
      requestId: out.requestId,
      to: "outbound_picking",
      actorName: actor.userDisplay,
      note: `بدأ سحب وتجهيز البضاعة في المستودع (${out.outboundNumber})`,
    });
    return { outboundOrder: serializeOutboundOrder(updated) };
  });
}

export async function splitBulkToPartialForOutbound(
  actor: Core2Actor,
  input: { outboundId: string; itemId: string; bulkQty: number; multiplierToBase: number; bulkUnitCode?: string; note?: string }
) {
  const bulkQty = round4Decimal(Number(input.bulkQty));
  const mult = round4Decimal(Number(input.multiplierToBase));
  if (!(bulkQty > 0) || !(mult > 1)) {
    throw new Core2OpsError("INVALID_SPLIT", "كمية الكرتون ومعامل التحويل (> 1) مطلوبان لتجزئة الوحدة", 400);
  }
  return prisma.$transaction(async (tx) => {
    const out = await tx.commercialOutboundOrder.findFirst({
      where: { id: input.outboundId, tenantSlug: actor.tenantSlug },
    });
    if (!out) throw new Core2OpsError("NOT_FOUND", "أمر التجهيز غير موجود", 404);
    if (!["pending_pick", "picking"].includes(out.status)) {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", "التجزئة متاحة أثناء التجهيز فقط", 409);
    }

    const item = await tx.inventoryItem.findFirst({ where: { id: input.itemId, tenantSlug: actor.tenantSlug } });
    if (!item) throw new Core2OpsError("NOT_FOUND", "الصنف غير موجود", 404);

    const bal = await tx.stockBalance.findUnique({
      where: { itemId_warehouseId: { itemId: item.id, warehouseId: out.warehouseId } },
    });
    const onHand = bal ? toDecimalNumber(bal.onHandBaseQty, 0) || toDecimalNumber(bal.qtyOnHandBase, 0) : 0;
    const neededBase = dMul(bulkQty, mult, 4);
    if (dSub(onHand, neededBase, 4) < -1e-6) {
      throw new Core2OpsError("INSUFFICIENT_ON_HAND_STOCK", `الرصيد الفعلي (${onHand}) لا يكفي لتجزئة ${neededBase} وحدة أساسية`, 409);
    }

    const notes = parseJsonArray<Record<string, unknown>>(out.splitNotesJson);
    notes.push({
      at: new Date().toISOString(),
      actor: actor.userDisplay,
      itemId: item.id,
      sku: item.sku,
      bulkUnitCode: (input.bulkUnitCode || "CARTON").toUpperCase(),
      bulkQty,
      multiplierToBase: mult,
      resultingBaseQty: neededBase,
      note: input.note || `تجزئة ${bulkQty} وحدة كبرى × ${mult} = ${neededBase} وحدة أساسية`,
    });

    const lines = parseJsonArray<OutboundPickLine>(out.linesJson).map((l) =>
      l.itemId === item.id ? { ...l, splitPerformed: true } : l
    );

    const updated = await tx.commercialOutboundOrder.update({
      where: { id: out.id },
      data: { hasUnitSplit: true, splitNotesJson: JSON.stringify(notes), linesJson: JSON.stringify(lines) },
    });
    await appendAuditLogTx(tx, {
      ...actor,
      actionType: "تجزئة وحدة جملة إلى تجزئة",
      entityReference: out.outboundNumber,
      details: `${item.sku}: تجزئة ${bulkQty} × ${mult} = ${neededBase} وحدة أساسية`,
    });
    return { outboundOrder: serializeOutboundOrder(updated) };
  });
}

export async function packAndStageOutbound(
  actor: Core2Actor,
  input: {
    outboundId: string;
    shortPickReason?: string;
    notes?: string;
    lines?: Array<{
      requestLineId: string;
      pickedBaseQty?: number;
      variantVerified?: boolean;
      splitPerformed?: boolean;
    }>;
  }
) {
  return prisma.$transaction(async (tx) => {
    await assertCommercialPostingDateOpenTx(tx, new Date());
    const out = await tx.commercialOutboundOrder.findFirst({
      where: { id: input.outboundId, tenantSlug: actor.tenantSlug },
    });
    if (!out) throw new Core2OpsError("NOT_FOUND", "أمر التجهيز غير موجود", 404);
    if (out.status !== "picking") {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", `يجب أن يكون الأمر في مرحلة الالتقاط قبل التغليف (${out.status})`, 409);
    }

    const lines = parseJsonArray<OutboundPickLine>(out.linesJson);
    const ovMap = new Map((input.lines || []).map((l) => [l.requestLineId, l]));
    let hasShortPick: boolean = false;
    let hasUnitSplit: boolean = out.hasUnitSplit;

    const updatedLines: OutboundPickLine[] = [];
    for (const l of lines) {
      const ov = ovMap.get(l.requestLineId);
      const picked =
        ov?.pickedBaseQty !== undefined ? round4Decimal(Number(ov.pickedBaseQty)) : l.reservedBaseQty;
      if (!Number.isFinite(picked) || picked < 0 || dSub(picked, l.reservedBaseQty, 4) > 1e-6) {
        throw new Core2OpsError(
          "INVALID_PICK_QTY",
          `الكمية الملتقطة لـ (${l.itemTitle}) يجب أن تكون بين 0 والمحجوز (${l.reservedBaseQty})`,
          400
        );
      }
      const verified = l.variantId
        ? ov?.variantVerified !== undefined
          ? Boolean(ov.variantVerified)
          : true
        : true;
      if (l.variantId && !verified) {
        throw new Core2OpsError("VARIANT_NOT_VERIFIED", `يرجى التحقق من مواصفات/متغير الصنف (${l.itemTitle})`, 422);
      }

      const shortQty = Math.max(0, dSub(l.reservedBaseQty, picked, 4));
      if (shortQty > 1e-6) hasShortPick = true;
      if (ov?.splitPerformed) hasUnitSplit = true;

      updatedLines.push({
        ...l,
        pickedBaseQty: picked,
        shortBaseQty: shortQty,
        variantVerified: verified,
        splitPerformed: Boolean(l.splitPerformed || ov?.splitPerformed),
      });
    }

    if (hasShortPick && !String(input.shortPickReason || out.shortPickReason || "").trim()) {
      throw new Core2OpsError("SHORT_PICK_REASON_REQUIRED", "يرجى إدخال سبب العجز عند وجود نقص في الكمية الملتقطة", 400);
    }

    for (const l of updatedLines) {
      if (l.pickedBaseQty > 0) {
        await stageOutboundBucketTx(tx, {
          tenantSlug: actor.tenantSlug,
          itemId: l.itemId,
          warehouseId: l.warehouseId || out.warehouseId,
          variantId: l.variantId,
          qtyBase: l.pickedBaseQty,
          referenceId: out.outboundNumber,
          actor,
        });
      }
      if (l.shortBaseQty > 0) {
        await releaseReservationBucketTx(tx, {
          tenantSlug: actor.tenantSlug,
          itemId: l.itemId,
          warehouseId: l.warehouseId || out.warehouseId,
          variantId: l.variantId,
          qtyBase: l.shortBaseQty,
          referenceId: `${out.outboundNumber}:SHORT_PICK`,
          actor,
        });
      }
    }

    const updated = await tx.commercialOutboundOrder.update({
      where: { id: out.id },
      data: {
        status: "packed_staged",
        hasShortPick: Boolean(hasShortPick),
        hasUnitSplit: Boolean(hasUnitSplit),
        shortPickReason: input.shortPickReason?.trim() || out.shortPickReason || null,
        notes: input.notes || out.notes,
        packedByName: actor.userDisplay,
        stagedAt: new Date(),
        linesJson: JSON.stringify(updatedLines),
      },
    });

    await appendAuditLogTx(tx, {
      ...actor,
      actionType: "تغليف وتجهيز شحنة للصرف",
      entityReference: out.outboundNumber,
      details: `ترحيل الكميات الملتقطة إلى التجهيز (عجز=${hasShortPick ? "نعم" : "لا"})`,
    });

    return { outboundOrder: serializeOutboundOrder(updated) };
  });
}

// ===========================================================================
// 4. DISPATCH ENGINE (trip_planned -> in_transit -> delivered/partial_return + AR/COGS)
// ===========================================================================

type TripRow = Prisma.CommercialDispatchTripGetPayload<Record<string, never>>;

function serializeDispatchTrip(t: TripRow) {
  return {
    id: t.id,
    tripNumber: t.tripNumber,
    manifestNumber: t.manifestNumber,
    warehouseId: t.warehouseId,
    status: t.status,
    driverName: t.driverName,
    driverPhone: t.driverPhone,
    vehicleInfo: t.vehicleInfo,
    plateNumber: t.plateNumber,
    routeNotes: t.routeNotes,
    outboundOrderIds: parseJsonArray<string>(t.outboundOrderIdsJson),
    manifest: parseJsonObj(t.manifestJson),
    podSummary: parseJsonObj(t.podSummaryJson),
    plannedAt: t.plannedAt.toISOString(),
    plannedAtDisplay: formatIsoToDmyTime(t.plannedAt),
    departedAt: t.departedAt ? t.departedAt.toISOString() : null,
    departedAtDisplay: t.departedAt ? formatIsoToDmyTime(t.departedAt) : null,
    completedAt: t.completedAt ? t.completedAt.toISOString() : null,
    completedAtDisplay: t.completedAt ? formatIsoToDmyTime(t.completedAt) : null,
    createdByName: t.createdByName,
  };
}

export async function listDispatchTrips(params: { tenantSlug: string; status?: string | null; tripId?: string | null }) {
  const [trips, readyOutbound] = await Promise.all([
    prisma.commercialDispatchTrip.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        ...(params.tripId ? { id: params.tripId } : {}),
        ...(params.status && params.status !== "ALL" ? { status: params.status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
    prisma.commercialOutboundOrder.findMany({
      where: { tenantSlug: params.tenantSlug, status: "packed_staged", dispatchTripId: null },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return {
    trips: trips.map(serializeDispatchTrip),
    readyOutboundOrders: readyOutbound.map(serializeOutboundOrder),
  };
}

export async function createDispatchTrip(
  actor: Core2Actor,
  input: {
    outboundOrderIds: string[];
    driverName: string;
    driverPhone?: string;
    vehicleInfo: string;
    plateNumber?: string;
    warehouseId?: string | null;
    routeNotes?: string;
  }
) {
  if (!Array.isArray(input.outboundOrderIds) || input.outboundOrderIds.length === 0) {
    throw new Core2OpsError("MISSING_OUTBOUND_ORDERS", "يرجى اختيار أمر تجهيز واحد على الأقل للرحلة", 400);
  }
  if (!input.driverName?.trim() || !input.vehicleInfo?.trim()) {
    throw new Core2OpsError("MISSING_DRIVER_VEHICLE", "اسم السائق وبيانات المركبة مطلوبان", 400);
  }

  return prisma.$transaction(async (tx) => {
    const outbounds = await tx.commercialOutboundOrder.findMany({
      where: { id: { in: input.outboundOrderIds }, tenantSlug: actor.tenantSlug },
    });
    if (outbounds.length !== input.outboundOrderIds.length) {
      throw new Core2OpsError("NOT_FOUND", "أحد أوامر التجهيز المحددة غير موجود", 404);
    }
    for (const o of outbounds) {
      if (o.status !== "packed_staged" || o.dispatchTripId) {
        throw new Core2OpsError(
          "INVALID_STATE_TRANSITION",
          `أمر التجهيز (${o.outboundNumber}) غير جاهز أو مضاف لرحلة أخرى (${o.status})`,
          409
        );
      }
    }

    const reqIds = outbounds.map((o) => o.requestId);
    const reqs = await tx.clientGoodsRequest.findMany({
      where: { id: { in: reqIds }, tenantSlug: actor.tenantSlug },
      include: TRIAGE_INCLUDE,
    });
    const reqMap = new Map(reqs.map((r) => [r.id, r]));

    const tripNumber = `TRIP-${compactDate()}-${suffix()}${suffix()}`;
    const manifestNumber = `MNF-${compactDate()}-${suffix()}${suffix()}`;
    const stops = outbounds.map((o, idx) => {
      const req = reqMap.get(o.requestId);
      const lines = parseJsonArray<OutboundPickLine>(o.linesJson);
      const expectedTotal = lines.reduce(
        (s, l) => dAdd(s, dMul(dDiv(l.pickedBaseQty, l.multiplierToBase, 4), l.unitPrice, 2), 2),
        0
      );
      return {
        stopNo: idx + 1,
        outboundOrderId: o.id,
        outboundNumber: o.outboundNumber,
        requestId: o.requestId,
        requestNumber: req?.requestNumber || "",
        clientName: req?.clientAccount.tradeName || req?.clientAccount.fullName || "",
        clientPhone: req?.clientAccount.phone || "",
        fulfillmentPreference: req?.fulfillmentPreference || "branch_pickup",
        address: req?.deliveryAddress || req?.pickupLocation || "",
        expectedTotal,
        lines: lines.map((l) => ({
          itemTitle: l.itemTitle,
          unitLabel: l.unitLabel,
          pickedQty: dDiv(l.pickedBaseQty, l.multiplierToBase, 4),
          pickedBaseQty: l.pickedBaseQty,
        })),
      };
    });

    const manifest = {
      tripNumber,
      manifestNumber,
      driverName: input.driverName.trim(),
      driverPhone: input.driverPhone?.trim() || null,
      vehicleInfo: input.vehicleInfo.trim(),
      plateNumber: input.plateNumber?.trim() || null,
      generatedAt: new Date().toISOString(),
      stops,
      totalStops: stops.length,
    };

    const trip = await tx.commercialDispatchTrip.create({
      data: {
        tenantSlug: actor.tenantSlug,
        tripNumber,
        manifestNumber,
        warehouseId: input.warehouseId || outbounds[0].warehouseId,
        status: "trip_planned",
        driverName: input.driverName.trim(),
        driverPhone: input.driverPhone?.trim() || null,
        vehicleInfo: input.vehicleInfo.trim(),
        plateNumber: input.plateNumber?.trim() || null,
        routeNotes: input.routeNotes?.trim() || null,
        outboundOrderIdsJson: JSON.stringify(outbounds.map((o) => o.id)),
        manifestJson: JSON.stringify(manifest),
        createdById: actor.userId ?? null,
        createdByName: actor.userDisplay,
      },
    });

    await tx.commercialOutboundOrder.updateMany({
      where: { id: { in: outbounds.map((o) => o.id) } },
      data: { dispatchTripId: trip.id },
    });

    await tx.commercialDispatchOrder.create({
      data: {
        dispatchNumber: tripNumber,
        requestId: outbounds[0].requestId,
        sectorType: "COMMERCIAL",
        warehouseId: trip.warehouseId,
        driverName: trip.driverName,
        vehicleInfo: trip.vehicleInfo,
        tripStatus: "PACKED_STAGED",
        itemsJson: JSON.stringify(stops),
        createdById: actor.userId ?? null,
        createdByName: actor.userDisplay,
      },
    });

    await appendAuditLogTx(tx, {
      ...actor,
      actionType: "تخطيط رحلة توزيع وبيان شحن",
      entityReference: tripNumber,
      details: `بيان شحن ${manifestNumber} بعدد ${stops.length} محطة — السائق: ${trip.driverName}`,
    });

    return { trip: serializeDispatchTrip(trip) };
  });
}

export async function startTripTransit(actor: Core2Actor, tripId: string) {
  const { result, queuedDraftIds } = await prisma.$transaction(async (tx) => {
    const trip = await tx.commercialDispatchTrip.findFirst({
      where: { id: tripId, tenantSlug: actor.tenantSlug },
    });
    if (!trip) throw new Core2OpsError("NOT_FOUND", "رحلة التوصيل غير موجودة", 404);
    if (trip.status !== "trip_planned") {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", `لا يمكن بدء الرحلة من حالة (${trip.status})`, 409);
    }

    const outboundIds = parseJsonArray<string>(trip.outboundOrderIdsJson);
    const outbounds = await tx.commercialOutboundOrder.findMany({
      where: { id: { in: outboundIds }, tenantSlug: actor.tenantSlug },
    });

    await tx.commercialOutboundOrder.updateMany({
      where: { id: { in: outboundIds } },
      data: { status: "dispatched" },
    });

    const queuedIds: string[] = [];
    for (const o of outbounds) {
      const updatedReq = await advanceClientOrderLifecycleTx(tx, {
        tenantSlug: actor.tenantSlug,
        requestId: o.requestId,
        to: "dispatched",
        actorName: actor.userDisplay,
        note: `غادرت الشحنة ضمن رحلة ${trip.tripNumber} (السائق: ${trip.driverName})`,
      });
      const clientAcc = await tx.clientPortalAccount.findFirst({
        where: { id: updatedReq.clientAccountId, tenantSlug: actor.tenantSlug },
        select: { id: true, fullName: true, tradeName: true, phone: true, customerId: true },
      });
      if (clientAcc?.phone) {
        const waDraft = await createWhatsAppDraftTx(tx, {
          tenantSlug: actor.tenantSlug,
          idempotencyKey: `wa:dispatch:${trip.id}:${o.requestId}`,
          eventType: "DISPATCH_OUT_FOR_DELIVERY",
          clientAccountId: clientAcc.id,
          customerId: clientAcc.customerId,
          requestId: o.requestId,
          recipientName: clientAcc.tradeName || clientAcc.fullName,
          recipientPhone: clientAcc.phone,
          variables: {
            requestNumber: updatedReq.requestNumber,
            tripNumber: trip.tripNumber,
            driverName: trip.driverName,
            vehicleInfo: trip.vehicleInfo,
          },
        }).catch(() => null);
        if (waDraft?.status === "QUEUED") queuedIds.push(waDraft.id);
      }
    }

    const updated = await tx.commercialDispatchTrip.update({
      where: { id: trip.id },
      data: { status: "in_transit", departedAt: new Date() },
    });

    await tx.commercialDispatchOrder.updateMany({
      where: { dispatchNumber: trip.tripNumber },
      data: { tripStatus: "IN_TRANSIT", dispatchedAt: new Date() },
    });

    await emitNotification(
      {
        eventType: "DISPATCH_UPDATED",
        channel: "operations",
        severity: "INFO",
        titleAr: `انطلاق رحلة توصيل (${trip.tripNumber})`,
        titleEn: `Dispatch Trip Departed (${trip.tripNumber})`,
        messageAr: `الرحلة ${trip.tripNumber} في الطريق حالياً — السائق: ${trip.driverName}`,
        messageEn: `Dispatch trip ${trip.tripNumber} is now in transit (Driver: ${trip.driverName})`,
        targetTab: "commercial",
        targetEntityType: "CommercialDispatchTrip",
        targetEntityId: trip.id,
        actorUserId: actor.userId ?? null,
        metadata: { tripNumber: trip.tripNumber, status: "in_transit" },
      },
      tx
    );

    return { result: { trip: serializeDispatchTrip(updated) }, queuedDraftIds: queuedIds };
  });

  for (const draftId of queuedDraftIds) {
    await triggerAutoWhatsAppAfterCommit(actor.tenantSlug, draftId);
  }
  return result;
}

export async function recordTripDeliveryAndPostAccounting(
  actor: Core2Actor,
  input: {
    tripId: string;
    postingDate?: string;
    deliveries?: Array<{
      outboundOrderId: string;
      deliveredLines?: Array<{ requestLineId: string; deliveredBaseQty: number }>;
      podNotes?: string;
      clientSignedPod?: boolean;
      settlementMode?: "CREDIT_AR" | "CASH_TREASURY";
      treasuryId?: string;
    }>;
  }
) {
  const { txResult, queuedWaIds } = await prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    const postDate = input.postingDate ? new Date(input.postingDate) : new Date();
    await assertCommercialPostingDateOpenTx(tx, postDate);

    const trip = await tx.commercialDispatchTrip.findFirst({
      where: { id: input.tripId, tenantSlug: actor.tenantSlug },
    });
    if (!trip) throw new Core2OpsError("NOT_FOUND", "رحلة التوصيل غير موجودة", 404);
    if (trip.status !== "in_transit") {
      throw new Core2OpsError("INVALID_STATE_TRANSITION", `لا يمكن تسجيل التسليم إلا لرحلة في الطريق (${trip.status})`, 409);
    }

    const outboundIds = parseJsonArray<string>(trip.outboundOrderIdsJson);
    const outbounds = await tx.commercialOutboundOrder.findMany({
      where: { id: { in: outboundIds }, tenantSlug: actor.tenantSlug },
    });
    const delivMap = new Map((input.deliveries || []).map((d) => [d.outboundOrderId, d]));
    const project = await ensureDefaultCommercialProjectTx(tx);
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
    const profileRow = await tx.enterpriseProfile.findUnique({ where: { id: "default" } }).catch(() => null);

    let anyPartial = false;
    const stopResults: Array<Record<string, unknown>> = [];
    const queuedIds: string[] = [];

    for (const out of outbounds) {
      const req = await tx.clientGoodsRequest.findFirst({
        where: { id: out.requestId, tenantSlug: actor.tenantSlug },
        include: TRIAGE_INCLUDE,
      });
      if (!req) throw new Core2OpsError("NOT_FOUND", `الطلب المرتبط بأمر التجهيز ${out.outboundNumber} غير موجود`, 404);

      const dSpec = delivMap.get(out.id);
      const lineOvMap = new Map((dSpec?.deliveredLines || []).map((dl) => [dl.requestLineId, dl.deliveredBaseQty]));
      const pickLines = parseJsonArray<OutboundPickLine>(out.linesJson);

      let orderPartial = out.hasShortPick;
      let orderDeliveredTotal = 0;
      let orderCogsTotal = 0;
      const invoiceItems: Array<{ description: string; quantity: number; unitPrice: number; itemId: null }> = [];
      const cogsGlLines: Array<{ accountId?: string; accountCode?: string; debit?: number; credit?: number; memo: string; projectId: string; costCenterId: string | null }> = [];

      for (const pl of pickLines) {
        const delivBase = lineOvMap.has(pl.requestLineId)
          ? round4Decimal(Number(lineOvMap.get(pl.requestLineId)))
          : pl.pickedBaseQty;
        if (!Number.isFinite(delivBase) || delivBase < 0 || dSub(delivBase, pl.pickedBaseQty, 4) > 1e-6) {
          throw new Core2OpsError(
            "INVALID_DELIVERED_QTY",
            `الكمية المسلمة لـ (${pl.itemTitle}) يجب أن تكون بين 0 و (${pl.pickedBaseQty})`,
            400
          );
        }

        const undeliveredBase = Math.max(0, dSub(pl.pickedBaseQty, delivBase, 4));
        if (undeliveredBase > 1e-6) orderPartial = true;

        const item = await tx.inventoryItem.findFirst({
          where: { id: pl.itemId, tenantSlug: actor.tenantSlug },
        });
        if (!item) throw new Core2OpsError("NOT_FOUND", `الصنف (${pl.itemId}) غير موجود`, 404);

        let lineCost = 0;
        if (delivBase > 0 && item.itemType !== "SERVICE") {
          const state = await commitOutboundDispatchBucketTx(tx, {
            tenantSlug: actor.tenantSlug,
            itemId: pl.itemId,
            warehouseId: pl.warehouseId || out.warehouseId,
            variantId: pl.variantId,
            qtyBase: delivBase,
            postingDate: postDate,
            referenceType: "DISPATCH",
            referenceId: trip.tripNumber,
            notes: `تسليم رحلة ${trip.tripNumber} للطلب ${req.requestNumber}`,
            actor,
          });
          lineCost = round2Decimal(state.totalCost ?? dMul(delivBase, state.unitCostOutBase ?? state.avgUnitCostBase, 4));
        }
        if (undeliveredBase > 0 && item.itemType !== "SERVICE") {
          await unstageUndeliveredBucketTx(tx, {
            tenantSlug: actor.tenantSlug,
            itemId: pl.itemId,
            warehouseId: pl.warehouseId || out.warehouseId,
            variantId: pl.variantId,
            qtyBase: undeliveredBase,
            postingDate: postDate,
            referenceId: trip.tripNumber,
            notes: `مرتجع سيارة غير مسلم من ${trip.tripNumber} -> إرجاع للمتاح`,
            actor,
          });
        }

        const deliveredDisplayQty = dDiv(delivBase, pl.multiplierToBase, 4);
        await tx.clientGoodsRequestLine.update({
          where: { id: pl.requestLineId },
          data: { deliveredQty: deliveredDisplayQty },
        });

        const lineRev = dMul(deliveredDisplayQty, pl.unitPrice, 2);
        if (lineRev > 0) {
          orderDeliveredTotal = dAdd(orderDeliveredTotal, lineRev, 2);
          invoiceItems.push({
            description: `${pl.itemTitle} (${pl.unitLabel})`,
            quantity: deliveredDisplayQty,
            unitPrice: pl.unitPrice,
            itemId: null, // Stock buckets already committed above via commitOutboundDispatchBucketTx
          });
        }

        if (lineCost > 0.005) {
          orderCogsTotal = dAdd(orderCogsTotal, lineCost, 2);
          cogsGlLines.push({
            ...(item.cogsAccountId
              ? { accountId: item.cogsAccountId }
              : { accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201" }),
            debit: lineCost,
            memo: `تكلفة مبيعات ${item.nameAr} (${trip.tripNumber})`,
            projectId: project.id,
            costCenterId: project.costCenterId ?? null,
          });
          cogsGlLines.push({
            ...(item.inventoryAccountId
              ? { accountId: item.inventoryAccountId }
              : {
                accountCode:
                  item.itemType === "CONSUMABLE"
                    ? controlAccounts.inventoryInputsAccount || "113201"
                    : controlAccounts.inventoryAssetAccount || "113101",
              }),
            credit: lineCost,
            memo: `منصرف مخزون ${item.nameAr} (${trip.tripNumber})`,
            projectId: project.id,
            costCenterId: project.costCenterId ?? null,
          });
        }
      }

      if (orderPartial) anyPartial = true;

      let invoiceId: string | null = req.linkedInvoiceId || null;
      let receiptId: string | null = req.linkedReceiptId || null;
      let cogsJeId: string | null = null;

      if (orderDeliveredTotal > 0 && !invoiceId) {
        let customerId = req.customerId || req.clientAccount.customerId || null;
        if (!customerId) {
          const cust = await ensureCustomerWithAccountTx(tx, {
            tenantSlug: actor.tenantSlug,
            name: req.clientAccount.tradeName || req.clientAccount.fullName,
            phone: req.clientAccount.phone,
          });
          customerId = cust.id;
        }
        const invRes = await postSalesInvoice({
          customerId,
          projectId: req.projectId || project.id,
          items: invoiceItems,
          amount: orderDeliveredTotal,
          currency: req.currency || "YER",
          date: postDate,
          overrideCreditLimit: true,
          notes: `فاتورة تسليم طلب ${req.requestNumber} (رحلة ${trip.tripNumber})`,
          sequenceNumber: req.requestNumber,
          createdById: actor.userId ?? undefined,
          skipApprovalCheck: true,
          tenantSlug: actor.tenantSlug,
          tx,
        });
        invoiceId = invRes.invoice.id;

        if (dSpec?.settlementMode === "CASH_TREASURY" && dSpec.treasuryId) {
          const recRes = await postCustomerReceipt({
            customerId,
            invoiceId,
            projectId: project.id,
            treasuryId: dSpec.treasuryId,
            amount: orderDeliveredTotal,
            currency: req.currency || "YER",
            date: postDate,
            notes: `تحصيل نقدي عند التسليم — ${req.requestNumber}`,
            createdById: actor.userId ?? undefined,
            skipApprovalCheck: true,
            tenantSlug: actor.tenantSlug,
            tx,
          });
          receiptId = recRes.receipt.id;
        }
      }

      if (cogsGlLines.length >= 2 && orderCogsTotal > 0.005) {
        const cogsJe = await postJournalEntry({
          tx,
          date: postDate,
          reference: `COGS-${trip.tripNumber}-${req.requestNumber}`,
          narrationAr: `تكلفة البضاعة المباعة للطلب ${req.requestNumber} (رحلة ${trip.tripNumber})`,
          narrationEn: `COGS ${req.requestNumber}`,
          sourceType: invoiceId ? "SALES_INVOICE" : "INVENTORY_MOVEMENT",
          sourceId: invoiceId ?? req.id,
          projectId: project.id,
          createdById: actor.userId ?? undefined,
          status: "POSTED",
          skipApprovalCheck: true,
          lines: cogsGlLines,
        });
        cogsJeId = cogsJe.id;
        if (invoiceId) {
          await tx.salesInvoice.update({
            where: { id: invoiceId },
            data: { cogsJournalEntryId: cogsJeId },
          });
        }
      }

      const nextLifecycle = orderPartial ? "partially_delivered" : "delivered";
      await tx.clientGoodsRequest.update({
        where: { id: req.id },
        data: {
          linkedInvoiceId: invoiceId,
          linkedReceiptId: receiptId,
          totalConfirmed: orderDeliveredTotal,
          handedOverAt: new Date(),
          handedOverById: actor.userId ?? null,
          handedOverByName: actor.userDisplay,
          ...(dSpec?.clientSignedPod
            ? {
              podConfirmedAt: new Date(),
              podConfirmedByName: actor.userDisplay,
              podOutcome: orderPartial ? "RECEIVED_PARTIAL" : "RECEIVED_IN_FULL",
              podNotes: dSpec.podNotes || null,
            }
            : {}),
        },
      });

      await advanceClientOrderLifecycleTx(tx, {
        tenantSlug: actor.tenantSlug,
        requestId: req.id,
        to: nextLifecycle,
        actorName: actor.userDisplay,
        note: dSpec?.podNotes || (orderPartial ? `تم التسليم الجزئي عبر رحلة ${trip.tripNumber}` : `تم التسليم الكامل عبر رحلة ${trip.tripNumber}`),
      });

      await tx.commercialOutboundOrder.update({
        where: { id: out.id },
        data: { status: orderPartial ? "partial_return" : "delivered" },
      });

      if (invoiceId && req.clientAccount.phone) {
        const invDoc = await tx.salesInvoice.findUnique({
          where: { id: invoiceId },
          select: { invoiceNumber: true },
        }).catch(() => null);
        const paidNow = dSpec?.settlementMode === "CASH_TREASURY" && receiptId ? orderDeliveredTotal : 0;
        const dueNow = Math.max(0, dSub(orderDeliveredTotal, paidNow, 2));
        const waDraft = await createWhatsAppDraftTx(tx, {
          tenantSlug: actor.tenantSlug,
          idempotencyKey: `wa:invoice:${invoiceId}`,
          eventType: "INVOICE_OR_RECEIPT_ISSUED",
          clientAccountId: req.clientAccountId,
          customerId: req.customerId || req.clientAccount.customerId || null,
          requestId: req.id,
          recipientName: req.clientAccount.tradeName || req.clientAccount.fullName,
          recipientPhone: req.clientAccount.phone,
          variables: {
            companyName: profileRow?.legalNameAr || "المنشأة",
            documentNumber: invDoc?.invoiceNumber || req.requestNumber,
            totalAmount: orderDeliveredTotal.toLocaleString("en-US"),
            paidAmount: paidNow.toLocaleString("en-US"),
            balanceDue: dueNow.toLocaleString("en-US"),
            currency: req.currency || "YER",
          },
        }).catch(() => null);
        if (waDraft?.status === "QUEUED") queuedIds.push(waDraft.id);
      }

      stopResults.push({
        outboundOrderId: out.id,
        requestId: req.id,
        requestNumber: req.requestNumber,
        lifecycleStatus: nextLifecycle,
        deliveredAmount: orderDeliveredTotal,
        cogsAmount: orderCogsTotal,
        invoiceId,
        cogsJournalEntryId: cogsJeId,
        receiptId,
      });
    }

    const tripStatus = anyPartial ? "partial_return" : "delivered";
    const updatedTrip = await tx.commercialDispatchTrip.update({
      where: { id: trip.id },
      data: {
        status: tripStatus,
        completedAt: new Date(),
        podSummaryJson: JSON.stringify({ completedAt: new Date().toISOString(), anyPartial, stops: stopResults }),
      },
    });

    await tx.commercialDispatchOrder.updateMany({
      where: { dispatchNumber: trip.tripNumber },
      data: {
        tripStatus: anyPartial ? "PARTIAL_RETURN" : "DELIVERED",
        deliveredAt: new Date(),
      },
    });

    await emitNotification(
      {
        eventType: "DISPATCH_UPDATED",
        channel: "operations",
        severity: anyPartial ? "WARNING" : "SUCCESS",
        titleAr: anyPartial
          ? `تسليم جزئي للرحلة (${trip.tripNumber})`
          : `اكتمل تسليم الرحلة (${trip.tripNumber})`,
        titleEn: anyPartial
          ? `Dispatch Partially Delivered (${trip.tripNumber})`
          : `Dispatch Delivered (${trip.tripNumber})`,
        messageAr: `رحلة ${trip.tripNumber}: تم إقفال التسليم والفوترة لـ ${stopResults.length} طلبات`,
        messageEn: `Trip ${trip.tripNumber}: ${tripStatus} — stops settled: ${stopResults.length}`,
        targetTab: "commercial",
        targetEntityType: "CommercialDispatchTrip",
        targetEntityId: trip.id,
        actorUserId: actor.userId ?? null,
        metadata: { tripNumber: trip.tripNumber, status: tripStatus, stopsCount: stopResults.length },
      },
      tx
    );

    await appendAuditLogTx(tx, {
      ...actor,
      actionType: "إثبات تسليم رحلة وإقفال الفوترة والـ COGS",
      entityReference: trip.tripNumber,
      details: `رحلة ${trip.tripNumber}: ${tripStatus} — محطات: ${stopResults.length}`,
    });

    return { txResult: { trip: serializeDispatchTrip(updatedTrip), stops: stopResults }, queuedWaIds: queuedIds };
  });

  for (const draftId of queuedWaIds) {
    await triggerAutoWhatsAppAfterCommit(actor.tenantSlug, draftId);
  }
  return txResult;
}

// ===========================================================================
// 5. RETURNS QC, RESTOCK / SCRAP, CREDIT NOTE / CASH REFUND / REPLACEMENT
// ===========================================================================

interface ReturnLineStored {
  requestLineId: string;
  itemTitle: string;
  unitLabel: string;
  multiplierToBase: number;
  returnBaseQty: number;
  unitPriceBase: number;
  amount: number;
  qcRestockBaseQty?: number;
  qcScrapBaseQty?: number;
}

type StaffReturnRow = Prisma.ClientReturnRequestGetPayload<Record<string, never>>;

function serializeOpsReturn(r: StaffReturnRow, extras?: { client?: unknown; orderNumber?: string | null }) {
  return {
    id: r.id,
    returnNumber: r.returnNumber,
    requestId: r.requestId,
    orderNumber: extras?.orderNumber ?? null,
    clientAccountId: r.clientAccountId,
    customerId: r.customerId,
    client: extras?.client ?? null,
    requestKind: r.requestKind,
    status: r.status,
    settlementPreference: r.settlementPreference,
    settlementStatus: r.settlementStatus,
    reasonCode: r.reasonCode,
    reasonNote: r.reasonNote,
    qcStatus: r.qcStatus,
    warehouseId: r.warehouseId,
    restockBaseQty: toDecimalNumber(r.restockBaseQty, 0),
    scrapBaseQty: toDecimalNumber(r.scrapBaseQty, 0),
    qcNotes: r.qcNotes,
    inspectedByName: r.inspectedByName,
    inspectedAt: r.inspectedAt ? r.inspectedAt.toISOString() : null,
    totalRequested: toDecimalNumber(r.totalRequested, 0),
    approvedAmount: toDecimalNumber(r.approvedAmount, 0),
    currency: r.currency,
    creditNoteInvoiceId: r.creditNoteInvoiceId,
    refundJournalEntryId: r.refundJournalEntryId,
    restockJournalEntryId: r.restockJournalEntryId,
    treasuryAccountId: r.treasuryAccountId,
    replacementRequestId: r.replacementRequestId,
    staffNotes: r.staffNotes,
    reviewedByName: r.reviewedByName,
    lines: parseJsonArray<ReturnLineStored>(r.linesJson),
    createdAt: r.createdAt.toISOString(),
    createdAtDisplay: formatIsoToDmyTime(r.createdAt),
  };
}

export async function listOpsReturns(params: {
  tenantSlug: string;
  status?: string | null;
  requestKind?: string | null;
  returnId?: string | null;
}) {
  const rows = await prisma.clientReturnRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      ...(params.returnId ? { id: params.returnId } : {}),
      ...(params.status && params.status !== "ALL" ? { status: params.status.toUpperCase() } : {}),
      ...(params.requestKind && params.requestKind !== "ALL" ? { requestKind: params.requestKind.toUpperCase() } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 250,
  });

  const accIds = Array.from(new Set(rows.map((r) => r.clientAccountId)));
  const reqIds = Array.from(new Set(rows.map((r) => r.requestId)));
  const [accs, reqs] = await Promise.all([
    accIds.length
      ? prisma.clientPortalAccount.findMany({
        where: { id: { in: accIds }, tenantSlug: params.tenantSlug },
        select: { id: true, fullName: true, tradeName: true, phone: true },
      })
      : Promise.resolve([]),
    reqIds.length
      ? prisma.clientGoodsRequest.findMany({
        where: { id: { in: reqIds }, tenantSlug: params.tenantSlug },
        select: { id: true, requestNumber: true },
      })
      : Promise.resolve([]),
  ]);
  const accMap = new Map(accs.map((a) => [a.id, a]));
  const reqMap = new Map(reqs.map((r) => [r.id, r.requestNumber]));

  return {
    returns: rows.map((r) =>
      serializeOpsReturn(r, {
        client: accMap.get(r.clientAccountId) || null,
        orderNumber: reqMap.get(r.requestId) || null,
      })
    ),
  };
}

export async function triageOrInspectReturnRequest(
  actor: Core2Actor,
  input: {
    returnId: string;
    action: "START_REVIEW" | "INSPECT_QC" | "REJECT";
    warehouseId?: string | null;
    qcNotes?: string;
    staffNotes?: string;
    qcLines?: Array<{ requestLineId: string; restockBaseQty: number; scrapBaseQty: number }>;
  }
) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.clientReturnRequest.findFirst({
      where: { id: input.returnId, tenantSlug: actor.tenantSlug },
    });
    if (!row) throw new Core2OpsError("NOT_FOUND", "طلب الإرجاع غير موجود", 404);
    if (!["SUBMITTED", "UNDER_REVIEW"].includes(row.status)) {
      throw new Core2OpsError("ALREADY_SETTLED", `لا يمكن تعديل طلب الإرجاع في حالة (${row.status})`, 409);
    }

    if (input.action === "START_REVIEW") {
      const updated = await tx.clientReturnRequest.update({
        where: { id: row.id },
        data: { status: "UNDER_REVIEW", reviewedByName: actor.userDisplay, reviewedAt: new Date() },
      });
      return { returnRequest: serializeOpsReturn(updated) };
    }

    if (input.action === "REJECT") {
      if (!String(input.staffNotes || "").trim()) {
        throw new Core2OpsError("REASON_REQUIRED", "يرجى ذكر سبب رفض طلب الإرجاع/الخصم", 400);
      }
      const updated = await tx.clientReturnRequest.update({
        where: { id: row.id },
        data: {
          status: "REJECTED",
          settlementStatus: "REJECTED",
          staffNotes: input.staffNotes!.trim(),
          reviewedByName: actor.userDisplay,
          reviewedAt: new Date(),
        },
      });
      await tx.clientPortalThreadMessage.create({
        data: {
          tenantSlug: actor.tenantSlug,
          clientAccountId: row.clientAccountId,
          requestId: row.requestId,
          returnRequestId: row.id,
          contextType: "RETURN",
          senderType: "SYSTEM",
          senderName: "النظام",
          messageType: "STATUS",
          body: `تم رفض طلب ${row.returnNumber}: ${input.staffNotes!.trim()}`,
        },
      });
      return { returnRequest: serializeOpsReturn(updated) };
    }

    // INSPECT_QC
    if (row.requestKind !== "RETURN") {
      throw new Core2OpsError("INVALID_QC", "فحص الجودة المخزني يطبق على طلبات إرجاع البضاعة فقط", 400);
    }
    const wh = await ensureDefaultWarehouseTx(tx, input.warehouseId || row.warehouseId);
    const returnLines = parseJsonArray<ReturnLineStored>(row.linesJson);
    const qcMap = new Map((input.qcLines || []).map((q) => [q.requestLineId, q]));
    let totalRestock = 0;
    let totalScrap = 0;

    const updatedLines: ReturnLineStored[] = [];
    for (const rl of returnLines) {
      const qc = qcMap.get(rl.requestLineId);
      const restock = qc ? round4Decimal(Number(qc.restockBaseQty)) : rl.returnBaseQty;
      const scrap = qc ? round4Decimal(Number(qc.scrapBaseQty)) : 0;
      if (restock < 0 || scrap < 0 || Math.abs(dSub(dAdd(restock, scrap, 4), rl.returnBaseQty, 4)) > 1e-4) {
        throw new Core2OpsError(
          "INVALID_QC_QUANTITIES",
          `كمية الإعادة للمخزن (${restock}) + التالف (${scrap}) لـ (${rl.itemTitle}) يجب أن تساوي المرتجع (${rl.returnBaseQty})`,
          422
        );
      }
      totalRestock = dAdd(totalRestock, restock, 4);
      totalScrap = dAdd(totalScrap, scrap, 4);
      updatedLines.push({
        ...rl,
        qcRestockBaseQty: restock,
        qcScrapBaseQty: scrap,
      });
    }

    const qcStatus = totalScrap === 0 ? "PASSED_RESTOCK" : totalRestock === 0 ? "DAMAGED_SCRAP" : "MIXED";
    const updated = await tx.clientReturnRequest.update({
      where: { id: row.id },
      data: {
        status: "UNDER_REVIEW",
        warehouseId: wh.id,
        qcStatus,
        restockBaseQty: totalRestock,
        scrapBaseQty: totalScrap,
        linesJson: JSON.stringify(updatedLines),
        qcNotes: input.qcNotes || null,
        inspectedByName: actor.userDisplay,
        inspectedAt: new Date(),
        ...(input.staffNotes ? { staffNotes: input.staffNotes } : {}),
      },
    });
    return { returnRequest: serializeOpsReturn(updated) };
  });
}

export async function approveAndSettleReturnRequest(
  actor: Core2Actor,
  input: {
    returnId: string;
    warehouseId?: string | null;
    settlementPreference?: string;
    approvedAmount?: number;
    treasuryId?: string | null;
    staffNotes?: string;
    qcNotes?: string;
    postingDate?: string;
    taxCodeId?: string | null;
    whtCodeId?: string | null;
    taxInclusive?: boolean;
    originalInvoiceId?: string | null;
    allocations?: Array<{ invoiceId: string; amount: number }>;
    skipApprovalCheck?: boolean;
    tx?: Tx;
    qcLines?: Array<{ requestLineId: string; restockBaseQty: number; scrapBaseQty: number }>;
  }
) {
  const runTx = <T>(fn: (t: Tx) => Promise<T>): Promise<T> =>
    input.tx ? fn(input.tx) : prisma.$transaction(fn);
  return runTx(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    const postDate = input.postingDate ? new Date(input.postingDate) : new Date();
    await assertCommercialPostingDateOpenTx(tx, postDate);

    const row = await tx.clientReturnRequest.findFirst({
      where: { id: input.returnId, tenantSlug: actor.tenantSlug },
    });
    if (!row) throw new Core2OpsError("NOT_FOUND", "طلب الإرجاع غير موجود", 404);
    const allowedStatuses = input.skipApprovalCheck
      ? ["SUBMITTED", "UNDER_REVIEW", "PENDING_APPROVAL"]
      : ["SUBMITTED", "UNDER_REVIEW"];
    if (!allowedStatuses.includes(row.status)) {
      throw new Core2OpsError("ALREADY_SETTLED", `تمت تسوية أو إغلاق الطلب (${row.returnNumber}) مسبقاً`, 409);
    }

    const order = await tx.clientGoodsRequest.findFirst({
      where: { id: row.requestId, tenantSlug: actor.tenantSlug },
      include: TRIAGE_INCLUDE,
    });
    if (!order) throw new Core2OpsError("NOT_FOUND", "الطلب الأصلي المرتبط غير موجود", 404);

    const settlement = String(input.settlementPreference || row.settlementPreference || "billing_deduction")
      .trim()
      .toLowerCase();
    if (!["billing_deduction", "cash_bank_refund", "replacement"].includes(settlement)) {
      throw new Core2OpsError("INVALID_SETTLEMENT", "طريقة التسوية غير صالحة", 400);
    }
    if (row.requestKind === "BILLING_DEDUCTION" && settlement === "replacement") {
      throw new Core2OpsError("INVALID_SETTLEMENT", "الاستبدال متاح لطلبات إرجاع البضاعة فقط", 400);
    }

    const approvedAmount =
      input.approvedAmount !== undefined
        ? round2Decimal(Number(input.approvedAmount))
        : round2Decimal(toDecimalNumber(row.totalRequested, 0));
    if (!Number.isFinite(approvedAmount) || approvedAmount <= 0) {
      throw new Core2OpsError("INVALID_AMOUNT", "المبلغ المعتمد للتسوية يجب أن يكون أكبر من الصفر", 400);
    }

    // CRIT-03: Cap approvedAmount against remaining refundable balance of the original order
    const orderTotalCap =
      toDecimalNumber(order.totalConfirmed, 0) > 0
        ? round2Decimal(toDecimalNumber(order.totalConfirmed, 0))
        : round2Decimal(toDecimalNumber(order.totalEstimated, 0));
    if (orderTotalCap > 0) {
      const priorReturns = await tx.clientReturnRequest.findMany({
        where: {
          tenantSlug: actor.tenantSlug,
          requestId: order.id,
          id: { not: row.id },
          status: { in: ["COMPLETED", "APPROVED", "SETTLING"] },
        },
        select: { approvedAmount: true },
      });
      const priorSettled = priorReturns.reduce(
        (sum, r) => dAdd(sum, toDecimalNumber(r.approvedAmount, 0), 4),
        0
      );
      const remainingRefundable = round2Decimal(Math.max(0, orderTotalCap - priorSettled));
      if (approvedAmount > remainingRefundable + 0.005) {
        throw new Core2OpsError(
          "EXCEEDS_REFUNDABLE_BALANCE",
          `المبلغ المعتمد (${approvedAmount}) يتجاوز الرصيد المتبقي القابل للاسترداد للطلب (${remainingRefundable}) / Approved amount exceeds remaining refundable balance`,
          400
        );
      }
    }

    if (!input.skipApprovalCheck) {
      const { tx: _ignoredTx, ...serializableInput } = input;
      void _ignoredTx;
      const approval = await evaluateAndRouteApprovalTx(tx, {
        module: "SALES",
        actionType: "RETURN_SETTLEMENT",
        targetType: "ClientReturnRequest",
        targetId: row.id,
        documentNumber: row.returnNumber,
        summaryAr: `اعتماد تسوية مرتجع/خصم (${row.returnNumber}) بمبلغ ${approvedAmount} ${row.currency}`,
        summaryEn: `Return Settlement Approval (${row.returnNumber})`,
        amountBase: approvedAmount,
        currencyCode: row.currency || "YER",
        afterSnapshot: { actor, input: serializableInput },
        requestedById: actor.userId,
        requestedByName: actor.userDisplay,
        onlyIfRuleMatches: true,
      });
      if (approval.requiresApproval) {
        const holdGuard = await tx.clientReturnRequest.updateMany({
          where: {
            id: row.id,
            tenantSlug: actor.tenantSlug,
            status: { in: allowedStatuses },
          },
          data: { status: "PENDING_APPROVAL", approvedAmount, staffNotes: input.staffNotes || row.staffNotes },
        });
        if (holdGuard.count !== 1) {
          throw new Core2OpsError("ALREADY_SETTLED", `تمت تسوية أو إغلاق الطلب (${row.returnNumber}) مسبقاً`, 409);
        }
        const held = await tx.clientReturnRequest.findUniqueOrThrow({ where: { id: row.id } });
        return {
          requiresApproval: true,
          approvalRequest: approval.request,
          returnRequest: serializeOpsReturn(held, {
            orderNumber: order.requestNumber,
            client: {
              id: order.clientAccount.id,
              fullName: order.clientAccount.fullName,
              tradeName: order.clientAccount.tradeName,
              phone: order.clientAccount.phone,
            },
          }),
        };
      }
    }

    // CRIT-03: Atomically claim return record BEFORE creating any refund GL entry, credit note, or stock restock
    const settlementClaim = await tx.clientReturnRequest.updateMany({
      where: {
        id: row.id,
        tenantSlug: actor.tenantSlug,
        status: { in: allowedStatuses },
      },
      data: {
        status: "SETTLING",
        approvedAmount,
        reviewedByName: actor.userDisplay,
        reviewedAt: new Date(),
      },
    });
    if (settlementClaim.count !== 1) {
      throw new Core2OpsError("ALREADY_SETTLED", `تمت تسوية أو إغلاق الطلب (${row.returnNumber}) مسبقاً`, 409);
    }

    const project = await ensureDefaultCommercialProjectTx(tx);
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
    const warehouse = await ensureDefaultWarehouseTx(tx, input.warehouseId || row.warehouseId);

    const storedLines = parseJsonArray<ReturnLineStored>(row.linesJson);
    let totalRestockBase = 0;
    let totalScrapBase = 0;
    let restockJournalEntryId: string | null = null;
    let qcStatus = row.qcStatus;

    const replacementLinesData: Array<{
      lineOrder: number;
      itemId: string;
      variantId: string | null;
      itemTitle: string;
      requestedQty: number;
      confirmedQty: number;
      unitCode: string;
      unitLabel: string;
      multiplierToBase: number;
      baseQty: number;
      unitPrice: number;
      lineTotal: number;
      saleMode: string;
    }> = [];
    const replacementOutboundLines: OutboundPickLine[] = [];

    if (row.requestKind === "RETURN") {
      const qcMap = new Map((input.qcLines || []).map((q) => [q.requestLineId, q]));
      const glLines: Array<{ accountId?: string; accountCode?: string; debit?: number; credit?: number; memo: string; projectId: string; costCenterId: string | null }> = [];
      let lineIdx = 1;

      for (const rl of storedLines) {
        const orderLine = order.lines.find((l) => l.id === rl.requestLineId);
        if (!orderLine?.itemId) {
          throw new Core2OpsError("NOT_FOUND", `الصنف المرتبط بسطر المرتجع (${rl.itemTitle}) غير معرف مخزنياً`, 404);
        }
        const item = await tx.inventoryItem.findFirst({
          where: { id: orderLine.itemId, tenantSlug: actor.tenantSlug },
        });
        if (!item) throw new Core2OpsError("NOT_FOUND", "صنف المرتجع غير موجود", 404);

        const qc = qcMap.get(rl.requestLineId);
        const hasPersistedLineQc =
          typeof rl.qcRestockBaseQty === "number" && typeof rl.qcScrapBaseQty === "number";
        const restockQty = qc
          ? round4Decimal(Number(qc.restockBaseQty))
          : input.qcLines
            ? rl.returnBaseQty
            : hasPersistedLineQc
              ? round4Decimal(Number(rl.qcRestockBaseQty))
              : row.qcStatus === "DAMAGED_SCRAP"
                ? 0
                : row.qcStatus === "MIXED" &&
                    storedLines.length === 1 &&
                    toDecimalNumber(row.restockBaseQty, 0) + toDecimalNumber(row.scrapBaseQty, 0) > 0
                  ? toDecimalNumber(row.restockBaseQty, 0)
                  : rl.returnBaseQty;
        const scrapQty = qc
          ? round4Decimal(Number(qc.scrapBaseQty))
          : input.qcLines
            ? 0
            : hasPersistedLineQc
              ? round4Decimal(Number(rl.qcScrapBaseQty))
              : row.qcStatus === "DAMAGED_SCRAP"
                ? rl.returnBaseQty
                : Math.max(0, dSub(rl.returnBaseQty, restockQty, 4));

        if (restockQty < 0 || scrapQty < 0 || Math.abs(dSub(dAdd(restockQty, scrapQty, 4), rl.returnBaseQty, 4)) > 1e-4) {
          throw new Core2OpsError(
            "INVALID_QC_QUANTITIES",
            `كمية الإعادة (${restockQty}) + التالف (${scrapQty}) لـ (${rl.itemTitle}) لا تطابق المرتجع (${rl.returnBaseQty})`,
            422
          );
        }

        totalRestockBase = dAdd(totalRestockBase, restockQty, 4);
        totalScrapBase = dAdd(totalScrapBase, scrapQty, 4);

        const bal = await tx.stockBalance.findUnique({
          where: { itemId_warehouseId: { itemId: item.id, warehouseId: warehouse.id } },
        });
        const unitCostBase =
          (bal ? toDecimalNumber(bal.avgUnitCostBase, 0) : 0) || toDecimalNumber(item.purchasePrice, 0);

        if (restockQty > 0 && item.itemType !== "SERVICE") {
          await receiveStockBucketTx(tx, {
            tenantSlug: actor.tenantSlug,
            itemId: item.id,
            warehouseId: warehouse.id,
            variantId: orderLine.variantId,
            qtyBase: restockQty,
            unitCostBase,
            movementType: "ADJUSTMENT_IN",
            referenceType: "CLIENT_RETURN",
            referenceId: row.returnNumber,
            notes: `إعادة مرتجع عميل للمخزن (${row.returnNumber})`,
            postingDate: postDate,
            actor,
          });
          const restockVal = round2Decimal(dMul(restockQty, unitCostBase, 4));
          if (restockVal > 0.005) {
            glLines.push({
              ...(item.inventoryAccountId
                ? { accountId: item.inventoryAccountId }
                : { accountCode: controlAccounts.inventoryAssetAccount || "113101" }),
              debit: restockVal,
              memo: `إعادة مخزون سليم ${item.nameAr} (${row.returnNumber})`,
              projectId: project.id,
              costCenterId: project.costCenterId ?? null,
            });
            glLines.push({
              ...(item.cogsAccountId
                ? { accountId: item.cogsAccountId }
                : { accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201" }),
              credit: restockVal,
              memo: `عكس تكلفة مبيعات ${item.nameAr} (${row.returnNumber})`,
              projectId: project.id,
              costCenterId: project.costCenterId ?? null,
            });
          }
        }

        if (scrapQty > 0 && item.itemType !== "SERVICE") {
          const scrapVal = round2Decimal(dMul(scrapQty, unitCostBase, 4));
          if (scrapVal > 0.005) {
            glLines.push({
              accountCode: controlAccounts.inventoryShrinkageAccount || "512301",
              debit: scrapVal,
              memo: `تالف مرتجع ${item.nameAr} (${row.returnNumber})`,
              projectId: project.id,
              costCenterId: project.costCenterId ?? null,
            });
            glLines.push({
              ...(item.cogsAccountId
                ? { accountId: item.cogsAccountId }
                : { accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201" }),
              credit: scrapVal,
              memo: `تسوية تكلفة مبيعات تالف ${item.nameAr} (${row.returnNumber})`,
              projectId: project.id,
              costCenterId: project.costCenterId ?? null,
            });
          }
        }

        if (settlement === "replacement") {
          const reqId = `rep-${lineIdx}`;
          const mult = Math.max(0.0001, toDecimalNumber(orderLine.multiplierToBase, 1));
          const repUnits = dDiv(rl.returnBaseQty, mult, 4);
          replacementLinesData.push({
            lineOrder: lineIdx++,
            itemId: item.id,
            variantId: orderLine.variantId ?? null,
            itemTitle: orderLine.itemTitle,
            requestedQty: repUnits,
            confirmedQty: repUnits,
            unitCode: orderLine.unitCode,
            unitLabel: orderLine.unitLabel,
            multiplierToBase: mult,
            baseQty: rl.returnBaseQty,
            unitPrice: 0,
            lineTotal: 0,
            saleMode: orderLine.saleMode,
          });
          replacementOutboundLines.push({
            requestLineId: reqId,
            itemId: item.id,
            variantId: orderLine.variantId ?? null,
            itemTitle: orderLine.itemTitle,
            saleMode: String(orderLine.saleMode || "BULK").toUpperCase() === "PARTIAL" ? "PARTIAL" : "BULK",
            unitCode: orderLine.unitCode,
            unitLabel: orderLine.unitLabel,
            multiplierToBase: mult,
            orderedQty: repUnits,
            orderedBaseQty: rl.returnBaseQty,
            reservedBaseQty: rl.returnBaseQty,
            pickedBaseQty: rl.returnBaseQty,
            shortBaseQty: 0,
            variantVerified: !orderLine.variantId,
            splitPerformed: false,
            warehouseId: warehouse.id,
            unitPrice: 0,
            baseUnitLabel: "وحدة",
            breakdown: `${repUnits} ${orderLine.unitLabel}`,
          });
        }
      }

      if (glLines.length >= 2) {
        const invJe = await postJournalEntry({
          tx,
          date: postDate,
          reference: `RET-INV-${row.returnNumber}`,
          narrationAr: `معالجة مخزنية لمرتجع العميل ${row.returnNumber}`,
          narrationEn: `Return Inventory QC ${row.returnNumber}`,
          sourceType: "INVENTORY_MOVEMENT",
          sourceId: row.id,
          projectId: project.id,
          createdById: actor.userId ?? undefined,
          status: "POSTED",
          skipApprovalCheck: true,
          lines: glLines,
        });
        restockJournalEntryId = invJe.id;
      }

      qcStatus = totalScrapBase === 0 ? "PASSED_RESTOCK" : totalRestockBase === 0 ? "DAMAGED_SCRAP" : "MIXED";
    }

    let creditNoteInvoiceId: string | null = null;
    let refundJournalEntryId: string | null = null;
    let treasuryAccountId: string | null = null;
    let replacementRequestId: string | null = null;

    if (settlement === "billing_deduction") {
      let customerId = row.customerId || order.customerId || order.clientAccount.customerId || null;
      if (!customerId) {
        const cust = await ensureCustomerWithAccountTx(tx, {
          tenantSlug: actor.tenantSlug,
          name: order.clientAccount.tradeName || order.clientAccount.fullName,
          phone: order.clientAccount.phone,
        });
        customerId = cust.id;
      }
      const cnRes = await postSalesInvoice({
        customerId,
        projectId: order.projectId || project.id,
        invoiceType: "CREDIT_NOTE",
        originalInvoiceId:
          input.originalInvoiceId !== undefined
            ? input.originalInvoiceId
            : order.linkedInvoiceId ?? null,
        allocations: input.allocations,
        amount: approvedAmount,
        taxCodeId: input.taxCodeId ?? null,
        whtCodeId: input.whtCodeId ?? null,
        taxInclusive: Boolean(input.taxInclusive),
        currency: row.currency || "YER",
        date: postDate,
        revenueAccountCode: controlAccounts.salesReturnsAccount || "411401",
        notes: `إشعار دائن / خصم لطلب ${order.requestNumber} (${row.returnNumber})`,
        createdById: actor.userId ?? undefined,
        skipApprovalCheck: true,
        tenantSlug: actor.tenantSlug,
        tx,
      });
      creditNoteInvoiceId = cnRes.invoice.id;
      refundJournalEntryId = cnRes.journalEntry.id;
    } else if (settlement === "cash_bank_refund") {
      const treasury = input.treasuryId
        ? await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } })
        : await tx.treasuryAccount.findFirst({ where: { isActive: true }, orderBy: { isDefaultPayments: "desc" } });
      if (!treasury || !treasury.isActive) {
        throw new Core2OpsError("TREASURY_REQUIRED", "يرجى تحديد خزينة / حساب بنكي نشط لصرف الاسترداد", 400);
      }
      treasuryAccountId = treasury.id;
      const refundTax =
        input.taxCodeId || input.whtCodeId
          ? await computeDocumentTaxTx(tx, {
            baseAmount: approvedAmount,
            taxCodeId: input.taxCodeId,
            whtCodeId: input.whtCodeId,
            taxInclusive: Boolean(input.taxInclusive),
            asOfDate: postDate,
          })
          : null;
      const refundNet = refundTax ? refundTax.netAmount : approvedAmount;
      const refundVat = refundTax ? refundTax.taxAmount : 0;
      const refundGross = refundTax ? refundTax.grossAmount : approvedAmount;
      const refundCur = (row.currency || "YER").toUpperCase();
      const refundRate = refundCur === "YER" ? 1 : await getExchangeRateToYER(tx, refundCur, postDate);
      const refundJe = await postJournalEntry({
        tx,
        date: postDate,
        reference: row.returnNumber,
        narrationAr: `استرداد نقدي/بنكي لمرتجع العميل ${row.returnNumber} (${order.clientAccount.fullName})`,
        narrationEn: `Client Refund ${row.returnNumber}`,
        sourceType: "CLIENT_REFUND",
        sourceId: row.id,
        projectId: project.id,
        costCenterId: project.costCenterId ?? null,
        createdById: actor.userId ?? undefined,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          {
            accountCode: controlAccounts.salesReturnsAccount || "411401",
            debit: refundNet,
            currency: refundCur,
            exchangeRate: refundRate,
            memo: `مردودات ومسموحات مبيعات - ${row.returnNumber}`,
            projectId: project.id,
          },
          ...(refundVat > 0.005
            ? [
              {
                accountCode: controlAccounts.taxPayableAccount || "214101",
                debit: refundVat,
                currency: refundCur,
                exchangeRate: refundRate,
                memo: `عكس ضريبة مخرجات استرداد - ${row.returnNumber}`,
                projectId: project.id,
              },
            ]
            : []),
          {
            accountId: treasury.accountId,
            credit: refundGross,
            currency: refundCur,
            exchangeRate: refundRate,
            memo: `صرف استرداد من ${treasury.nameAr} - ${row.returnNumber}`,
            projectId: project.id,
          },
        ],
      });
      refundJournalEntryId = refundJe.id;
      await tx.treasuryTransaction.create({
        data: {
          treasuryId: treasury.id,
          direction: "OUT",
          currencyCode: refundCur,
          exchangeRate: refundRate,
          foreignAmount: refundGross,
          baseAmount: dMul(refundGross, refundRate, 4),
          referenceType: "CLIENT_REFUND",
          referenceId: row.id,
          notes: `استرداد طلب ${row.returnNumber}`,
          date: postDate,
        },
      });
      await syncTreasuryBalancesFromGlTx(tx);
    } else if (settlement === "replacement") {
      const repOrder = await tx.clientGoodsRequest.create({
        data: {
          tenantSlug: actor.tenantSlug,
          requestNumber: `CREQ-REPL-${compactDate()}-${suffix()}`,
          clientAccountId: row.clientAccountId,
          customerId: row.customerId ?? order.customerId,
          sectorType: order.sectorType,
          submissionType: "catalog_order",
          status: "CONFIRMED",
          lifecycleStatus: "confirmed",
          pickupType: order.pickupType,
          pickupLocation: order.pickupLocation,
          fulfillmentPreference: order.fulfillmentPreference,
          deliveryAddress: order.deliveryAddress,
          reserveStock: true,
          totalEstimated: 0,
          totalConfirmed: 0,
          currency: order.currency,
          approvedByUserId: actor.userId ?? null,
          approvedByName: actor.userDisplay,
          approvedAt: new Date(),
          staffNotes: `طلب استبدال مجاني مرتبط بالمرتجع ${row.returnNumber}`,
          lines: { create: replacementLinesData },
        },
        include: { lines: true },
      });
      replacementRequestId = repOrder.id;

      const fixedOutboundLines: OutboundPickLine[] = repOrder.lines.map((createdLine, i) => {
        const base = replacementOutboundLines[i];
        return { ...base, requestLineId: createdLine.id };
      });
      for (const l of fixedOutboundLines) {
        await reserveStockBucketTx(tx, {
          tenantSlug: actor.tenantSlug,
          itemId: l.itemId,
          warehouseId: l.warehouseId,
          variantId: l.variantId,
          qtyBase: l.reservedBaseQty,
          referenceId: repOrder.requestNumber,
          actor,
        });
      }
      await tx.commercialOutboundOrder.create({
        data: {
          tenantSlug: actor.tenantSlug,
          outboundNumber: `OUT-${compactDate()}-${suffix()}${suffix()}`,
          requestId: repOrder.id,
          warehouseId: warehouse.id,
          status: "pending_pick",
          notes: `أمر تجهيز استبدال للمرتجع ${row.returnNumber}`,
          linesJson: JSON.stringify(fixedOutboundLines),
        },
      });
    }

    const updated = await tx.clientReturnRequest.update({
      where: { id: row.id },
      data: {
        status: "COMPLETED",
        qcStatus,
        warehouseId: warehouse.id,
        restockBaseQty: totalRestockBase,
        scrapBaseQty: totalScrapBase,
        qcNotes: input.qcNotes || row.qcNotes,
        inspectedByName: row.inspectedByName || actor.userDisplay,
        inspectedAt: row.inspectedAt || new Date(),
        settlementPreference: settlement,
        settlementStatus: settlement === "replacement" ? "REPLACED" : "SETTLED",
        approvedAmount,
        creditNoteInvoiceId,
        refundJournalEntryId,
        restockJournalEntryId,
        treasuryAccountId,
        replacementRequestId,
        staffNotes: input.staffNotes || row.staffNotes,
        reviewedByName: actor.userDisplay,
        reviewedAt: new Date(),
      },
    });

    await tx.clientPortalThreadMessage.create({
      data: {
        tenantSlug: actor.tenantSlug,
        clientAccountId: row.clientAccountId,
        requestId: row.requestId,
        returnRequestId: row.id,
        contextType: "RETURN",
        senderType: "SYSTEM",
        senderName: "النظام",
        messageType: "STATUS",
        body:
          settlement === "replacement"
            ? `✅ تم اعتماد طلب الاستبدال ${row.returnNumber} وإنشاء شحنة بديلة (${replacementRequestId}).`
            : `✅ تم اعتماد وتسوية طلب ${row.returnNumber} بمبلغ ${approvedAmount} ${row.currency}.`,
      },
    });

    await appendAuditLogTx(tx, {
      ...actor,
      actionType: "اعتماد وتسوية مرتجع/خصم عميل (Core 2)",
      entityReference: row.returnNumber,
      details: `${settlement}: ${approvedAmount} (restock=${totalRestockBase}, scrap=${totalScrapBase})`,
    });

    await emitNotification(
      {
        eventType: "SYSTEM_ALERT",
        severity: "SUCCESS",
        titleAr: `تسوية مرتجع ${row.returnNumber}`,
        titleEn: `Return settled ${row.returnNumber}`,
        messageAr: `تمت تسوية ${row.returnNumber} (${settlement}) بقيمة ${approvedAmount}`,
        messageEn: `Settled ${row.returnNumber}`,
        targetTab: "commercial",
        targetEntityType: "ClientReturnRequest",
        targetEntityId: row.id,
        actorUserId: actor.userId ?? undefined,
      },
      tx
    ).catch(() => null);

    return { returnRequest: serializeOpsReturn(updated) };
  });
}

export function normalizeSlug(raw: string): string {
  return slugifyLookupCode(raw, "TRD");
}
