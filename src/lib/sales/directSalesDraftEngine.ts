import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  postCustomerReceipt,
  postSalesInvoice,
  type DirectSalesFulfillmentMode,
} from "@/lib/accounting/ledgerService";
import {
  ensureCanonicalWalkInCashGuestCustomerTx,
  resolveDirectSaleCustomerPolicyTx,
  WALKIN_CASH_GUEST_CODE,
  WALKIN_CASH_GUEST_DEFAULT_LABEL,
} from "@/lib/sales/walkInCustomerPolicy";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  releaseReservationBucketTx,
  reserveStockBucketTx,
  type StockBucketActor,
} from "@/lib/inventory/stockBucketEngine";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import { dAdd, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import {
  normalizeLinePricingMode,
  resolveItemUnitDivisibility,
  resolveLineAmountPricing,
  type LinePricingMode,
} from "@/lib/sales/amountPricingEngine";

export interface DraftSoftHoldLine {
  itemId: string;
  warehouseId: string;
  qtyBase: number;
}

export interface DraftSoftHoldMeta {
  enabled: boolean;
  ttlMinutes: number;
  expiresAt: string | null;
  releasedAt: string | null;
  lines: DraftSoftHoldLine[];
}

export interface DirectSalesDraftLineInput {
  key?: string;
  itemId?: string | null;
  sku?: string;
  description: string;
  unitId?: string | null;
  unitCode?: string | null;
  unitLabel?: string | null;
  customUnitLabel?: string | null;
  baseUnitLabel?: string | null;
  factorToBase?: number;
  pricingMode?: LinePricingMode | string | null;
  requestedAmount?: number | null;
  quantity: number;
  unitPrice: number;
  listUnitPrice?: number | null;
  priceOverridden?: boolean;
  priceOverrideReason?: string | null;
  warehouseId?: string | null;
}

export interface DirectSalesDraftMetadata {
  __kind: "DIRECT_SALES_DRAFT_V1";
  ticketId: string;
  ticketLabel: string;
  visitSessionId?: string | null;
  sessionSequence?: number | null;
  customerWasAutoPlaceholder: boolean;
  buyerMode?: "WALKIN_CASH" | "PERMANENT";
  walkInBuyerName?: string;
  walkInBuyerPhone?: string;
  warehouseId: string | null;
  fulfillmentMode: DirectSalesFulfillmentMode;
  settlementMode: "CASH" | "CREDIT" | "SPLIT";
  splitPaidInput: string;
  tenderedCash: number | null;
  treasuryAccountId: string;
  preferredPaymentMethodId?: string | null;
  preferredPaymentMethodLabelAr?: string | null;
  preferredPaymentMethodChannelType?: string | null;
  paymentReference?: string | null;
  saleDate: string;
  overrideCreditLimit: boolean;
  creditOverrideReason: string | null;
  lines: Array<{
    key: string;
    itemId: string | null;
    sku: string;
    description: string;
    unitId: string | null;
    unitCode: string;
    unitLabel: string;
    customUnitLabel?: string;
    baseUnitLabel?: string;
    factorToBase: number;
    pricingMode?: LinePricingMode;
    requestedAmount?: number | null;
    quantity: number;
    unitPrice: number;
    listUnitPrice: number | null;
    priceOverridden: boolean;
    priceOverrideReason: string | null;
    warehouseId: string | null;
  }>;
  softHold: DraftSoftHoldMeta;
}

export interface DirectSalesDraftSummary {
  id: string;
  invoiceNumber: string;
  tenantSlug: string;
  status: string;
  documentStatus: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerAccountCode: string | null;
  customerWasAutoPlaceholder: boolean;
  buyerMode: "WALKIN_CASH" | "PERMANENT";
  walkInBuyerName: string;
  walkInBuyerPhone: string;
  ticketId: string;
  ticketLabel: string;
  visitSessionId: string | null;
  sessionSequence: number | null;
  date: string;
  currency: string;
  totalAmount: number;
  notes: string;
  warehouseId: string | null;
  fulfillmentMode: DirectSalesFulfillmentMode;
  settlementMode: "CASH" | "CREDIT" | "SPLIT";
  splitPaidInput: string;
  tenderedCash: number | null;
  treasuryAccountId: string;
  preferredPaymentMethodId: string | null;
  preferredPaymentMethodLabelAr: string | null;
  preferredPaymentMethodChannelType: string | null;
  paymentReference: string | null;
  overrideCreditLimit: boolean;
  creditOverrideReason: string | null;
  softHold: DraftSoftHoldMeta;
  lines: DirectSalesDraftMetadata["lines"];
  createdAt: string;
}

export interface PriceOverrideAuditItem {
  itemId: string | null;
  sku: string;
  description: string;
  unitCode: string;
  listPrice: number;
  overriddenPrice: number;
  delta: number;
  reason: string | null;
}

const DEFAULT_SOFT_HOLD_TTL_MINUTES = 30;

export function parseDirectSalesDraftMeta(raw: string | null | undefined): DirectSalesDraftMetadata | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DirectSalesDraftMetadata>;
    if (!parsed || typeof parsed !== "object" || parsed.__kind !== "DIRECT_SALES_DRAFT_V1") {
      return null;
    }
    const softHold: DraftSoftHoldMeta = {
      enabled: Boolean(parsed.softHold?.enabled),
      ttlMinutes: Math.max(1, Number(parsed.softHold?.ttlMinutes) || DEFAULT_SOFT_HOLD_TTL_MINUTES),
      expiresAt: parsed.softHold?.expiresAt ? String(parsed.softHold.expiresAt) : null,
      releasedAt: parsed.softHold?.releasedAt ? String(parsed.softHold.releasedAt) : null,
      lines: Array.isArray(parsed.softHold?.lines)
        ? parsed.softHold.lines
          .filter((l) => l && l.itemId && l.warehouseId && Number(l.qtyBase) > 0)
          .map((l) => ({
            itemId: String(l.itemId),
            warehouseId: String(l.warehouseId),
            qtyBase: round4Decimal(Number(l.qtyBase)),
          }))
        : [],
    };
    return {
      __kind: "DIRECT_SALES_DRAFT_V1",
      ticketId: String(parsed.ticketId || "ticket-1"),
      ticketLabel: String(parsed.ticketLabel || "تذكرة #1"),
      visitSessionId: parsed.visitSessionId ? String(parsed.visitSessionId) : null,
      sessionSequence:
        parsed.sessionSequence !== undefined &&
          parsed.sessionSequence !== null &&
          Number.isFinite(Number(parsed.sessionSequence))
          ? Math.max(1, Math.floor(Number(parsed.sessionSequence)))
          : null,
      customerWasAutoPlaceholder: Boolean(parsed.customerWasAutoPlaceholder),
      buyerMode:
        parsed.buyerMode === "PERMANENT"
          ? "PERMANENT"
          : parsed.buyerMode === "WALKIN_CASH"
            ? "WALKIN_CASH"
            : parsed.customerWasAutoPlaceholder
              ? "WALKIN_CASH"
              : "PERMANENT",
      walkInBuyerName: parsed.walkInBuyerName ? String(parsed.walkInBuyerName).trim() : "",
      walkInBuyerPhone: parsed.walkInBuyerPhone ? String(parsed.walkInBuyerPhone).trim() : "",
      warehouseId: parsed.warehouseId ? String(parsed.warehouseId) : null,
      fulfillmentMode:
        parsed.fulfillmentMode === "QUEUE_OUTBOUND_PICK"
          ? "QUEUE_OUTBOUND_PICK"
          : "DIRECT_COUNTER_DISPATCH",
      settlementMode:
        parsed.settlementMode === "CREDIT" || parsed.settlementMode === "SPLIT"
          ? parsed.settlementMode
          : "CASH",
      splitPaidInput: parsed.splitPaidInput ? String(parsed.splitPaidInput) : "",
      tenderedCash:
        parsed.tenderedCash !== null && parsed.tenderedCash !== undefined && Number.isFinite(Number(parsed.tenderedCash))
          ? round2Decimal(Number(parsed.tenderedCash))
          : null,
      treasuryAccountId: parsed.treasuryAccountId ? String(parsed.treasuryAccountId) : "t1",
      preferredPaymentMethodId: parsed.preferredPaymentMethodId
        ? String(parsed.preferredPaymentMethodId).trim()
        : null,
      preferredPaymentMethodLabelAr: parsed.preferredPaymentMethodLabelAr
        ? String(parsed.preferredPaymentMethodLabelAr).trim()
        : null,
      preferredPaymentMethodChannelType: parsed.preferredPaymentMethodChannelType
        ? String(parsed.preferredPaymentMethodChannelType).trim().toUpperCase()
        : null,
      paymentReference: parsed.paymentReference ? String(parsed.paymentReference).trim() : null,
      saleDate: parsed.saleDate ? String(parsed.saleDate).slice(0, 10) : new Date().toISOString().slice(0, 10),
      overrideCreditLimit: Boolean(parsed.overrideCreditLimit),
      creditOverrideReason: parsed.creditOverrideReason ? String(parsed.creditOverrideReason) : null,
      lines: Array.isArray(parsed.lines)
        ? parsed.lines.map((l, idx) => ({
          key: String(l.key || `dl-${idx + 1}`),
          itemId: l.itemId ? String(l.itemId) : null,
          sku: String(l.sku || ""),
          description: String(l.description || ""),
          unitId: l.unitId ? String(l.unitId) : null,
          unitCode: String(l.unitCode || "PIECE").toUpperCase(),
          unitLabel: String(l.unitLabel || l.customUnitLabel || "حبة"),
          customUnitLabel: l.customUnitLabel ? String(l.customUnitLabel) : "",
          baseUnitLabel: l.baseUnitLabel ? String(l.baseUnitLabel) : "",
          factorToBase: Math.max(0.0001, Number(l.factorToBase) || 1),
          pricingMode: normalizeLinePricingMode(l.pricingMode),
          requestedAmount:
            l.requestedAmount !== null && l.requestedAmount !== undefined && Number.isFinite(Number(l.requestedAmount))
              ? round2Decimal(Number(l.requestedAmount))
              : null,
          quantity: Math.max(0, Number(l.quantity) || 0),
          unitPrice: Math.max(0, Number(l.unitPrice) || 0),
          listUnitPrice:
            l.listUnitPrice !== null && l.listUnitPrice !== undefined && Number.isFinite(Number(l.listUnitPrice))
              ? Number(l.listUnitPrice)
              : null,
          priceOverridden: Boolean(l.priceOverridden),
          priceOverrideReason: l.priceOverrideReason ? String(l.priceOverrideReason) : null,
          warehouseId: l.warehouseId ? String(l.warehouseId) : null,
        }))
        : [],
      softHold,
    };
  } catch {
    return null;
  }
}

async function resolveFactorToBaseTx(
  tx: Prisma.TransactionClient,
  line: DirectSalesDraftLineInput
): Promise<{
  factorToBase: number;
  unitId: string | null;
  unitCode: string;
  unitLabel: string;
  customUnitLabel: string;
  baseUnitLabel: string;
  listPrice: number | null;
  defaultWarehouseId: string | null;
  sku: string;
  allowPartial: boolean;
  stepQty: number;
  minOrderQty: number;
}> {
  const explicitFactor = Number(line.factorToBase);
  const codeUpper = String(line.unitCode || "").trim().toUpperCase();
  const isCustomOther = codeUpper === "OTHER";
  const explicitCustomLabel = String(line.customUnitLabel || (isCustomOther ? line.unitLabel : "") || "").trim();

  if (!line.itemId) {
    let resolvedUnitId = line.unitId || null;
    let resolvedCode = codeUpper || "CARTON";
    let resolvedLabel = String(line.unitLabel || "").trim();
    if (!isCustomOther && !resolvedUnitId && codeUpper) {
      const tenantUom = await tx.unitOfMeasure.findFirst({
        where: { code: codeUpper },
        select: { id: true, code: true, nameAr: true },
      });
      if (tenantUom) {
        resolvedUnitId = tenantUom.id;
        resolvedCode = tenantUom.code;
        resolvedLabel = resolvedLabel || tenantUom.nameAr;
      }
    }
    return {
      factorToBase: Number.isFinite(explicitFactor) && explicitFactor > 0 ? round4Decimal(explicitFactor) : 1,
      unitId: isCustomOther ? null : resolvedUnitId,
      unitCode: isCustomOther ? "OTHER" : resolvedCode,
      unitLabel: isCustomOther ? explicitCustomLabel || "وحدة مخصصة" : resolvedLabel || "كرتون",
      customUnitLabel: isCustomOther ? explicitCustomLabel : "",
      baseUnitLabel: String(line.baseUnitLabel || "وحدة").trim() || "وحدة",
      listPrice: line.listUnitPrice !== undefined && line.listUnitPrice !== null ? Number(line.listUnitPrice) : null,
      defaultWarehouseId: line.warehouseId || null,
      sku: String(line.sku || ""),
      allowPartial: true,
      stepQty: 1,
      minOrderQty: 1,
    };
  }

  const item = await tx.inventoryItem.findUnique({
    where: { id: line.itemId },
    include: {
      baseUnit: true,
      conversions: { include: { unit: true } },
    },
  });
  if (!item) {
    return {
      factorToBase: Number.isFinite(explicitFactor) && explicitFactor > 0 ? round4Decimal(explicitFactor) : 1,
      unitId: isCustomOther ? null : line.unitId || null,
      unitCode: isCustomOther ? "OTHER" : codeUpper || "PIECE",
      unitLabel: isCustomOther ? explicitCustomLabel || "وحدة مخصصة" : String(line.unitLabel || "حبة"),
      customUnitLabel: isCustomOther ? explicitCustomLabel : "",
      baseUnitLabel: String(line.baseUnitLabel || "حبة"),
      listPrice: line.listUnitPrice !== undefined && line.listUnitPrice !== null ? Number(line.listUnitPrice) : null,
      defaultWarehouseId: line.warehouseId || null,
      sku: String(line.sku || ""),
      allowPartial: true,
      stepQty: 1,
      minOrderQty: 1,
    };
  }

  const baseUnitLabel = item.baseUnit?.nameAr || "حبة";
  const baseListPrice = round2Decimal(toDecimalNumber(item.retailPrice || item.wholesalePrice, 0));
  const itemDiv = resolveItemUnitDivisibility({ item });

  if (isCustomOther) {
    const customFactor = Number.isFinite(explicitFactor) && explicitFactor > 0 ? round4Decimal(explicitFactor) : 1;
    return {
      factorToBase: Math.max(0.0001, customFactor),
      unitId: item.baseUnitId,
      unitCode: "OTHER",
      unitLabel: explicitCustomLabel || "وحدة مخصصة",
      customUnitLabel: explicitCustomLabel,
      baseUnitLabel,
      listPrice:
        line.listUnitPrice !== undefined && line.listUnitPrice !== null
          ? round2Decimal(Number(line.listUnitPrice))
          : round2Decimal(baseListPrice * customFactor),
      defaultWarehouseId: line.warehouseId || item.defaultWarehouseId || null,
      sku: line.sku || item.sku,
      ...itemDiv,
    };
  }

  const matchedConv =
    (line.unitId ? item.conversions.find((c) => c.unitId === line.unitId) : undefined) ||
    (codeUpper
      ? item.conversions.find(
        (c) =>
          String(c.unitCode || c.unit?.code || "").toUpperCase() === codeUpper
      )
      : undefined);

  if (matchedConv) {
    const f =
      toDecimalNumber(matchedConv.multiplierToBase, 0) > 0 && toDecimalNumber(matchedConv.multiplierToBase, 1) !== 1
        ? toDecimalNumber(matchedConv.multiplierToBase, 1)
        : toDecimalNumber(matchedConv.factorToBase, 1);
    const listPrice = round2Decimal(
      toDecimalNumber(
        matchedConv.bulkUnitPrice ?? matchedConv.sellPrice ?? item.wholesalePrice ?? item.retailPrice,
        0
      )
    );
    const convDiv = resolveItemUnitDivisibility({ item, conversion: matchedConv });
    return {
      factorToBase: Math.max(0.0001, round4Decimal(f)),
      unitId: matchedConv.unitId,
      unitCode: String(matchedConv.unitCode || matchedConv.unit?.code || "CARTON").toUpperCase(),
      unitLabel: matchedConv.unitName || matchedConv.customUnitLabel || matchedConv.unit?.nameAr || "كرتون",
      customUnitLabel: "",
      baseUnitLabel,
      listPrice,
      defaultWarehouseId: line.warehouseId || item.defaultWarehouseId || null,
      sku: line.sku || item.sku,
      ...convDiv,
    };
  }

  // If user chose another tenant UOM (e.g. BAG / KG / custom saved UOM) that is not the base unit
  if (codeUpper && codeUpper !== String(item.baseUnit?.code || "PIECE").toUpperCase()) {
    const tenantUom = await tx.unitOfMeasure.findFirst({
      where: { code: codeUpper },
      select: { id: true, code: true, nameAr: true },
    });
    const customFactor = Number.isFinite(explicitFactor) && explicitFactor > 0 ? round4Decimal(explicitFactor) : 1;
    return {
      factorToBase: Math.max(0.0001, customFactor),
      unitId: tenantUom?.id ?? line.unitId ?? item.baseUnitId,
      unitCode: tenantUom?.code || codeUpper,
      unitLabel: String(line.unitLabel || tenantUom?.nameAr || codeUpper),
      customUnitLabel: "",
      baseUnitLabel,
      listPrice:
        line.listUnitPrice !== undefined && line.listUnitPrice !== null
          ? round2Decimal(Number(line.listUnitPrice))
          : round2Decimal(baseListPrice * customFactor),
      defaultWarehouseId: line.warehouseId || item.defaultWarehouseId || null,
      sku: line.sku || item.sku,
      ...itemDiv,
    };
  }

  return {
    factorToBase: 1,
    unitId: item.baseUnitId,
    unitCode: String(item.baseUnit?.code || "PIECE").toUpperCase(),
    unitLabel: baseUnitLabel,
    customUnitLabel: "",
    baseUnitLabel,
    listPrice: baseListPrice,
    defaultWarehouseId: line.warehouseId || item.defaultWarehouseId || null,
    sku: line.sku || item.sku,
    ...itemDiv,
  };
}

/**
 * Releases any active soft stock holds on a single draft inside a transaction.
 * Does NOT check `periodLockDate` so expired/discarded draft holds always release cleanly.
 */
async function releaseSingleDraftHoldTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    invoiceId: string;
    invoiceNumber: string;
    meta: DirectSalesDraftMetadata;
    actor: StockBucketActor;
    reasonActionType: string;
    updateRow?: boolean;
  }
): Promise<{ releasedLinesCount: number; updatedMeta: DirectSalesDraftMetadata }> {
  if (!params.meta.softHold.enabled || params.meta.softHold.releasedAt || params.meta.softHold.lines.length === 0) {
    return { releasedLinesCount: 0, updatedMeta: params.meta };
  }

  let releasedLinesCount = 0;
  for (const hl of params.meta.softHold.lines) {
    if (!hl.itemId || !hl.warehouseId || hl.qtyBase <= 0) continue;
    await releaseReservationBucketTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: hl.itemId,
      warehouseId: hl.warehouseId,
      qtyBase: hl.qtyBase,
      referenceId: params.invoiceNumber,
      skipPeriodLockCheck: true,
      actor: params.actor,
    });
    releasedLinesCount++;
  }

  const updatedMeta: DirectSalesDraftMetadata = {
    ...params.meta,
    softHold: {
      ...params.meta.softHold,
      enabled: false,
      releasedAt: new Date().toISOString(),
    },
  };

  if (params.updateRow !== false) {
    await tx.salesInvoice.update({
      where: { id: params.invoiceId },
      data: { allocationsJson: JSON.stringify(updatedMeta) },
    });
  }

  if (releasedLinesCount > 0) {
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: params.reasonActionType,
      entityReference: params.invoiceNumber,
      details: `[tenant:${params.tenantSlug}] فك حجز مبدئي (${releasedLinesCount} سطر) للمسودة ${params.invoiceNumber}`,
    });
  }

  return { releasedLinesCount, updatedMeta };
}

/**
 * Sweeps and releases all expired soft stock holds (`expiresAt <= now`) across tenant DRAFT invoices.
 * Safe to invoke on list/save/convert/delete and via explicit maintenance call.
 */
export async function releaseExpiredDraftSoftHoldsTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    actor?: StockBucketActor;
    now?: Date;
  }
): Promise<{ expiredDraftsCount: number; releasedLinesCount: number }> {
  const now = params.now || new Date();
  const actor: StockBucketActor = params.actor || {
    userId: null,
    userRole: "SYSTEM",
    userDisplay: "نظام انتهاء صلاحية الحجز المبدئي",
  };

  const drafts = await tx.salesInvoice.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      status: "DRAFT",
      documentStatus: "DRAFT",
      allocationsJson: { not: null },
    },
    select: {
      id: true,
      invoiceNumber: true,
      allocationsJson: true,
    },
  });

  let expiredDraftsCount = 0;
  let releasedLinesCount = 0;
  for (const d of drafts) {
    const meta = parseDirectSalesDraftMeta(d.allocationsJson);
    if (!meta || !meta.softHold.enabled || meta.softHold.releasedAt || !meta.softHold.expiresAt) {
      continue;
    }
    const expMs = new Date(meta.softHold.expiresAt).getTime();
    if (!Number.isFinite(expMs) || expMs > now.getTime()) continue;

    const res = await releaseSingleDraftHoldTx(tx, {
      tenantSlug: params.tenantSlug,
      invoiceId: d.id,
      invoiceNumber: d.invoiceNumber,
      meta,
      actor,
      reasonActionType: "RELEASE_EXPIRED_DRAFT_SOFT_HOLD",
      updateRow: true,
    });
    if (res.releasedLinesCount > 0) {
      expiredDraftsCount++;
      releasedLinesCount += res.releasedLinesCount;
    }
  }

  return { expiredDraftsCount, releasedLinesCount };
}

function serializeDraftInvoiceRow(row: {
  id: string;
  invoiceNumber: string;
  tenantSlug: string;
  status: string;
  documentStatus: string;
  customerId: string;
  date: Date;
  currency: string;
  totalAmount: Prisma.Decimal | number;
  notes: string | null;
  allocationsJson: string | null;
  treasuryAccountId: string | null;
  createdAt: Date;
  customer: { id: string; code?: string; nameAr: string; phone: string; account?: { code: string } | null };
  items: Array<{
    id: string;
    itemId: string | null;
    warehouseId: string | null;
    description: string;
    unitId: string | null;
    quantity: Prisma.Decimal | number;
    unitPrice: Prisma.Decimal | number;
  }>;
}): DirectSalesDraftSummary {
  const meta = parseDirectSalesDraftMeta(row.allocationsJson);
  const lines =
    meta?.lines && meta.lines.length > 0
      ? meta.lines
      : row.items.map((it, idx) => ({
        key: it.id || `dl-${idx + 1}`,
        itemId: it.itemId ?? null,
        sku: "",
        description: it.description,
        unitId: it.unitId ?? null,
        unitCode: "PIECE",
        unitLabel: "حبة",
        factorToBase: 1,
        quantity: Number(it.quantity),
        unitPrice: Number(it.unitPrice),
        listUnitPrice: null,
        priceOverridden: false,
        priceOverrideReason: null,
        warehouseId: it.warehouseId ?? null,
      }));

  const isWalkInGuestRow =
    Boolean(meta?.customerWasAutoPlaceholder) ||
    meta?.buyerMode === "WALKIN_CASH" ||
    row.customer.code === WALKIN_CASH_GUEST_CODE;
  const walkInBuyerName = meta?.walkInBuyerName || (isWalkInGuestRow ? "" : row.customer.nameAr);
  const walkInBuyerPhone = meta?.walkInBuyerPhone || (isWalkInGuestRow ? "" : row.customer.phone);

  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    tenantSlug: row.tenantSlug,
    status: row.status,
    documentStatus: row.documentStatus,
    customerId: row.customerId,
    customerName: isWalkInGuestRow
      ? walkInBuyerName || WALKIN_CASH_GUEST_DEFAULT_LABEL
      : row.customer.nameAr,
    customerPhone: isWalkInGuestRow ? walkInBuyerPhone : row.customer.phone,
    customerAccountCode: isWalkInGuestRow ? null : row.customer.account?.code || null,
    customerWasAutoPlaceholder: Boolean(meta?.customerWasAutoPlaceholder || isWalkInGuestRow),
    buyerMode: isWalkInGuestRow ? "WALKIN_CASH" : "PERMANENT",
    walkInBuyerName,
    walkInBuyerPhone,
    ticketId: meta?.ticketId || row.id,
    ticketLabel: meta?.ticketLabel || row.invoiceNumber,
    visitSessionId: meta?.visitSessionId ?? null,
    sessionSequence: meta?.sessionSequence ?? null,
    date: meta?.saleDate || row.date.toISOString().slice(0, 10),
    currency: row.currency || "YER",
    totalAmount: round2Decimal(Number(row.totalAmount || 0)),
    notes: row.notes || "",
    warehouseId: meta?.warehouseId ?? row.items[0]?.warehouseId ?? null,
    fulfillmentMode: meta?.fulfillmentMode || "DIRECT_COUNTER_DISPATCH",
    settlementMode: meta?.settlementMode || "CASH",
    splitPaidInput: meta?.splitPaidInput || "",
    tenderedCash: meta?.tenderedCash ?? null,
    treasuryAccountId: meta?.treasuryAccountId || row.treasuryAccountId || "t1",
    preferredPaymentMethodId: meta?.preferredPaymentMethodId ?? null,
    preferredPaymentMethodLabelAr: meta?.preferredPaymentMethodLabelAr ?? null,
    preferredPaymentMethodChannelType: meta?.preferredPaymentMethodChannelType ?? null,
    paymentReference: meta?.paymentReference ?? null,
    overrideCreditLimit: Boolean(meta?.overrideCreditLimit),
    creditOverrideReason: meta?.creditOverrideReason ?? null,
    softHold: meta?.softHold || {
      enabled: false,
      ttlMinutes: DEFAULT_SOFT_HOLD_TTL_MINUTES,
      expiresAt: null,
      releasedAt: null,
      lines: [],
    },
    lines,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Saves or updates a tenant-scoped DRAFT sales invoice with optional TTL soft stock holds.
 * NEVER posts JournalEntry rows and NEVER blocks on periodLockDate.
 */
export async function saveDraftSalesInvoice(params: {
  tenantSlug: string;
  draftId?: string | null;
  ticketId?: string;
  ticketLabel?: string;
  visitSessionId?: string | null;
  sessionSequence?: number | null;
  customerId?: string | null;
  buyerMode?: "WALKIN_CASH" | "PERMANENT";
  walkInBuyerName?: string | null;
  walkInBuyerPhone?: string | null;
  warehouseId?: string | null;
  fulfillmentMode?: DirectSalesFulfillmentMode;
  settlementMode?: "CASH" | "CREDIT" | "SPLIT";
  splitPaidInput?: string;
  tenderedCash?: number | null;
  treasuryAccountId?: string | null;
  preferredPaymentMethodId?: string | null;
  preferredPaymentMethodLabelAr?: string | null;
  preferredPaymentMethodChannelType?: string | null;
  paymentReference?: string | null;
  currency?: string;
  date?: string;
  notes?: string;
  overrideCreditLimit?: boolean;
  creditOverrideReason?: string | null;
  softHoldEnabled?: boolean;
  softHoldTtlMinutes?: number;
  softHoldExpiresAt?: string | null;
  items: DirectSalesDraftLineInput[];
  actor: StockBucketActor;
}): Promise<DirectSalesDraftSummary> {
  return prisma.$transaction(async (tx) => {
    await releaseExpiredDraftSoftHoldsTx(tx, {
      tenantSlug: params.tenantSlug,
      actor: params.actor,
    });

    const existing = params.draftId
      ? await tx.salesInvoice.findFirst({
        where: {
          id: params.draftId,
          tenantSlug: params.tenantSlug,
          status: "DRAFT",
          documentStatus: "DRAFT",
        },
      })
      : null;

    if (params.draftId && !existing) {
      throw new Error("DRAFT_NOT_FOUND: مسودة الفاتورة غير موجودة ضمن نطاق المنشأة.");
    }

    // Release any previous soft hold before updating line quantities
    if (existing) {
      const prevMeta = parseDirectSalesDraftMeta(existing.allocationsJson);
      if (prevMeta) {
        await releaseSingleDraftHoldTx(tx, {
          tenantSlug: params.tenantSlug,
          invoiceId: existing.id,
          invoiceNumber: existing.invoiceNumber,
          meta: prevMeta,
          actor: params.actor,
          reasonActionType: "DRAFT_SOFT_HOLD_REFRESH_RELEASE",
          updateRow: false,
        });
      }
    }

    let customerWasAutoPlaceholder = false;
    let resolvedCustomerId = params.customerId ? String(params.customerId).trim() : "";
    let resolvedBuyerMode: "WALKIN_CASH" | "PERMANENT" =
      params.buyerMode === "PERMANENT"
        ? "PERMANENT"
        : params.buyerMode === "WALKIN_CASH"
          ? "WALKIN_CASH"
          : resolvedCustomerId
            ? "PERMANENT"
            : "WALKIN_CASH";
    if (resolvedCustomerId && resolvedBuyerMode !== "WALKIN_CASH") {
      const cust = await tx.customer.findFirst({
        where: { id: resolvedCustomerId, tenantSlug: params.tenantSlug },
        select: { id: true, code: true },
      });
      if (!cust) {
        resolvedCustomerId = "";
        resolvedBuyerMode = "WALKIN_CASH";
      } else if (cust.code === WALKIN_CASH_GUEST_CODE) {
        resolvedBuyerMode = "WALKIN_CASH";
        customerWasAutoPlaceholder = true;
      }
    } else if (resolvedBuyerMode === "WALKIN_CASH") {
      resolvedCustomerId = "";
    }
    if (!resolvedCustomerId) {
      customerWasAutoPlaceholder = true;
      resolvedBuyerMode = "WALKIN_CASH";
      const walkIn = await ensureCanonicalWalkInCashGuestCustomerTx(tx, params.tenantSlug);
      resolvedCustomerId = walkIn.id;
    }
    const cleanWalkInBuyerName = String(params.walkInBuyerName || "").trim();
    const cleanWalkInBuyerPhone = String(params.walkInBuyerPhone || "").trim();

    const fallbackWh =
      params.warehouseId ||
      (await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" }, select: { id: true } }))?.id ||
      null;

    const normalizedLines: DirectSalesDraftMetadata["lines"] = [];
    let totalAmount = 0;

    for (let idx = 0; idx < (params.items || []).length; idx++) {
      const rawLine = params.items[idx];
      if (!rawLine.description?.trim() && !rawLine.itemId) continue;

      const resolved = await resolveFactorToBaseTx(tx, rawLine);
      const pricingMode = normalizeLinePricingMode(rawLine.pricingMode);
      const catalogUnitPrice =
        rawLine.unitPrice !== undefined && Number(rawLine.unitPrice) > 0
          ? round2Decimal(Number(rawLine.unitPrice))
          : resolved.listPrice !== null && resolved.listPrice > 0
            ? resolved.listPrice
            : 0;

      let qty = Math.max(0, round4Decimal(Number(rawLine.quantity) || 0));
      const price = catalogUnitPrice;
      let requestedAmount: number | null = null;
      let lineTotal = round2Decimal(dMul(qty, price, 4));

      if (pricingMode === "AMOUNT") {
        const calc = resolveLineAmountPricing({
          pricingMode: "AMOUNT",
          unitPrice: price,
          requestedAmount: rawLine.requestedAmount,
          factorToBase: resolved.factorToBase,
          allowPartial: resolved.allowPartial,
          stepQty: resolved.stepQty,
          minOrderQty: resolved.minOrderQty,
        });
        if (!calc.ok) {
          throw new Error(calc.error);
        }
        qty = calc.derivedQty;
        requestedAmount = calc.requestedAmount;
        lineTotal = calc.effectiveLineTotal;
      }

      totalAmount = dAdd(totalAmount, lineTotal, 2);

      const listPrice =
        rawLine.listUnitPrice !== undefined && rawLine.listUnitPrice !== null
          ? round2Decimal(Number(rawLine.listUnitPrice))
          : resolved.listPrice;
      const isPriceOverridden =
        Boolean(rawLine.priceOverridden) ||
        (listPrice !== null && listPrice > 0 && Math.abs(price - listPrice) > 0.005);

      normalizedLines.push({
        key: rawLine.key || `dl-${idx + 1}-${crypto.randomBytes(2).toString("hex")}`,
        itemId: rawLine.itemId || null,
        sku: resolved.sku,
        description: rawLine.description?.trim() || "صنف مسودة",
        unitId: resolved.unitId,
        unitCode: resolved.unitCode,
        unitLabel: resolved.unitLabel,
        customUnitLabel: resolved.customUnitLabel,
        baseUnitLabel: resolved.baseUnitLabel,
        factorToBase: resolved.factorToBase,
        pricingMode,
        requestedAmount,
        quantity: qty,
        unitPrice: price,
        listUnitPrice: listPrice,
        priceOverridden: isPriceOverridden,
        priceOverrideReason: rawLine.priceOverrideReason?.trim() || null,
        warehouseId: rawLine.warehouseId || resolved.defaultWarehouseId || fallbackWh,
      });
    }

    const invoiceNumber =
      existing?.invoiceNumber ||
      `DRF-INV-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    const softHoldEnabled = Boolean(params.softHoldEnabled);
    const ttlMinutes = Math.min(24 * 60, Math.max(1, Number(params.softHoldTtlMinutes) || DEFAULT_SOFT_HOLD_TTL_MINUTES));
    const heldLines: DraftSoftHoldLine[] = [];

    if (softHoldEnabled) {
      // Aggregate base qty per (itemId, warehouseId) so multiple rows for same item reserve cleanly
      const aggMap = new Map<string, DraftSoftHoldLine>();
      for (const l of normalizedLines) {
        if (!l.itemId || l.quantity <= 0) continue;
        const whId = l.warehouseId || fallbackWh;
        if (!whId) continue;
        const qtyBase = round4Decimal(dMul(l.quantity, l.factorToBase, 4));
        if (qtyBase <= 0) continue;
        const k = `${l.itemId}::${whId}`;
        const prev = aggMap.get(k);
        if (prev) prev.qtyBase = round4Decimal(dAdd(prev.qtyBase, qtyBase, 4));
        else aggMap.set(k, { itemId: l.itemId, warehouseId: whId, qtyBase });
      }

      for (const hl of aggMap.values()) {
        await reserveStockBucketTx(tx, {
          tenantSlug: params.tenantSlug,
          itemId: hl.itemId,
          warehouseId: hl.warehouseId,
          qtyBase: hl.qtyBase,
          referenceId: invoiceNumber,
          skipPeriodLockCheck: true,
          actor: params.actor,
        });
        heldLines.push(hl);
      }
    }

    const computedExpiresAt =
      softHoldEnabled && heldLines.length > 0
        ? params.softHoldExpiresAt
          ? new Date(params.softHoldExpiresAt).toISOString()
          : new Date(Date.now() + ttlMinutes * 60_000).toISOString()
        : null;

    const saleDateStr = (params.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const currency = String(params.currency || "YER").trim().toUpperCase() || "YER";
    const meta: DirectSalesDraftMetadata = {
      __kind: "DIRECT_SALES_DRAFT_V1",
      ticketId: params.ticketId || existing?.id || `ticket-${Date.now()}`,
      ticketLabel: params.ticketLabel || "تذكرة #1",
      visitSessionId: params.visitSessionId ? String(params.visitSessionId).trim() : null,
      sessionSequence:
        params.sessionSequence !== undefined &&
          params.sessionSequence !== null &&
          Number.isFinite(Number(params.sessionSequence))
          ? Math.max(1, Math.floor(Number(params.sessionSequence)))
          : null,
      customerWasAutoPlaceholder,
      buyerMode: resolvedBuyerMode,
      walkInBuyerName: cleanWalkInBuyerName,
      walkInBuyerPhone: cleanWalkInBuyerPhone,
      warehouseId: params.warehouseId || fallbackWh,
      fulfillmentMode:
        params.fulfillmentMode === "QUEUE_OUTBOUND_PICK"
          ? "QUEUE_OUTBOUND_PICK"
          : "DIRECT_COUNTER_DISPATCH",
      settlementMode:
        params.settlementMode === "CREDIT" || params.settlementMode === "SPLIT"
          ? params.settlementMode
          : "CASH",
      splitPaidInput: params.splitPaidInput ? String(params.splitPaidInput) : "",
      tenderedCash:
        params.tenderedCash !== undefined && params.tenderedCash !== null && Number.isFinite(Number(params.tenderedCash))
          ? round2Decimal(Number(params.tenderedCash))
          : null,
      treasuryAccountId: params.treasuryAccountId || "t1",
      preferredPaymentMethodId: params.preferredPaymentMethodId
        ? String(params.preferredPaymentMethodId).trim()
        : null,
      preferredPaymentMethodLabelAr: params.preferredPaymentMethodLabelAr
        ? String(params.preferredPaymentMethodLabelAr).trim()
        : null,
      preferredPaymentMethodChannelType: params.preferredPaymentMethodChannelType
        ? String(params.preferredPaymentMethodChannelType).trim().toUpperCase()
        : null,
      paymentReference: params.paymentReference ? String(params.paymentReference).trim().slice(0, 120) : null,
      saleDate: saleDateStr,
      overrideCreditLimit: Boolean(params.overrideCreditLimit),
      creditOverrideReason: params.creditOverrideReason?.trim() || null,
      lines: normalizedLines,
      softHold: {
        enabled: softHoldEnabled && heldLines.length > 0,
        ttlMinutes,
        expiresAt: computedExpiresAt,
        releasedAt: null,
        lines: heldLines,
      },
    };

    const validTreasury = params.treasuryAccountId
      ? await tx.treasuryAccount.findUnique({ where: { id: params.treasuryAccountId }, select: { id: true } })
      : null;

    let savedId: string;
    if (existing) {
      await tx.salesInvoiceItem.deleteMany({ where: { invoiceId: existing.id } });
      await tx.salesInvoice.update({
        where: { id: existing.id },
        data: {
          customerId: resolvedCustomerId,
          date: new Date(`${saleDateStr}T10:00:00Z`),
          subTotal: totalAmount,
          totalAmount,
          paidAmount: 0,
          balanceDue: 0, // DRAFT never creates open AR
          currency,
          currencyCode: currency,
          treasuryAccountId: validTreasury?.id ?? null,
          notes: params.notes?.trim() || null,
          allocationsJson: JSON.stringify(meta),
          salesOfficerId: params.actor.userId ?? null,
          salesOfficerTitle: params.actor.userDisplay,
          items: {
            create: normalizedLines.map((l) => {
              const lt = round2Decimal(dMul(l.quantity, l.unitPrice, 4));
              return {
                itemId: l.itemId,
                warehouseId: l.warehouseId,
                description: l.description,
                unitId: l.unitId,
                quantity: l.quantity,
                unitPrice: l.unitPrice,
                netAmount: lt,
                totalAmount: lt,
              };
            }),
          },
        },
      });
      savedId = existing.id;
    } else {
      const created = await tx.salesInvoice.create({
        data: {
          tenantSlug: params.tenantSlug,
          invoiceNumber,
          invoiceType: "INVOICE",
          customerId: resolvedCustomerId,
          date: new Date(`${saleDateStr}T10:00:00Z`),
          subTotal: totalAmount,
          taxAmount: 0,
          whtAmount: 0,
          totalAmount,
          paidAmount: 0,
          balanceDue: 0, // DRAFT never creates open AR
          status: "DRAFT",
          documentStatus: "DRAFT",
          currency,
          currencyCode: currency,
          treasuryAccountId: validTreasury?.id ?? null,
          notes: params.notes?.trim() || null,
          allocationsJson: JSON.stringify(meta),
          salesOfficerId: params.actor.userId ?? null,
          salesOfficerTitle: params.actor.userDisplay,
          journalEntryId: null,
          cogsJournalEntryId: null,
          items: {
            create: normalizedLines.map((l) => {
              const lt = round2Decimal(dMul(l.quantity, l.unitPrice, 4));
              return {
                itemId: l.itemId,
                warehouseId: l.warehouseId,
                description: l.description,
                unitId: l.unitId,
                quantity: l.quantity,
                unitPrice: l.unitPrice,
                netAmount: lt,
                totalAmount: lt,
              };
            }),
          },
        },
      });
      savedId = created.id;
    }

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: existing ? "UPDATE_SALES_INVOICE_DRAFT" : "SAVE_SALES_INVOICE_DRAFT",
      entityReference: invoiceNumber,
      details: `[tenant:${params.tenantSlug}] ${meta.ticketLabel} (${normalizedLines.length} أصناف، إجمالي ${totalAmount} ${currency}${meta.softHold.enabled ? `، حجز مبدئي حتى ${meta.softHold.expiresAt}` : ""})`,
    });

    const full = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: savedId },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true, account: { select: { code: true } } } },
        items: true,
      },
    });
    return serializeDraftInvoiceRow(full);
  });
}

export async function listDraftSalesInvoices(params: {
  tenantSlug: string;
  actor?: StockBucketActor;
}): Promise<{ drafts: DirectSalesDraftSummary[]; expiredReleasedCount: number }> {
  return prisma.$transaction(async (tx) => {
    const swept = await releaseExpiredDraftSoftHoldsTx(tx, {
      tenantSlug: params.tenantSlug,
      actor: params.actor,
    });
    const rows = await tx.salesInvoice.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        status: "DRAFT",
        documentStatus: "DRAFT",
      },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true, account: { select: { code: true } } } },
        items: true,
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return {
      drafts: rows.map(serializeDraftInvoiceRow),
      expiredReleasedCount: swept.expiredDraftsCount,
    };
  });
}

export async function getDraftSalesInvoice(params: {
  tenantSlug: string;
  draftId: string;
  actor?: StockBucketActor;
}): Promise<DirectSalesDraftSummary | null> {
  return prisma.$transaction(async (tx) => {
    await releaseExpiredDraftSoftHoldsTx(tx, {
      tenantSlug: params.tenantSlug,
      actor: params.actor,
    });
    const row = await tx.salesInvoice.findFirst({
      where: {
        id: params.draftId,
        tenantSlug: params.tenantSlug,
        status: "DRAFT",
        documentStatus: "DRAFT",
      },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true, account: { select: { code: true } } } },
        items: true,
      },
    });
    return row ? serializeDraftInvoiceRow(row) : null;
  });
}

export async function releaseDraftSoftHold(params: {
  tenantSlug: string;
  draftId: string;
  actor: StockBucketActor;
}): Promise<{ draft: DirectSalesDraftSummary; releasedLinesCount: number }> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.salesInvoice.findFirst({
      where: {
        id: params.draftId,
        tenantSlug: params.tenantSlug,
        status: "DRAFT",
        documentStatus: "DRAFT",
      },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true, account: { select: { code: true } } } },
        items: true,
      },
    });
    if (!row) throw new Error("DRAFT_NOT_FOUND: المسودة غير موجودة.");

    const meta = parseDirectSalesDraftMeta(row.allocationsJson);
    let releasedLinesCount = 0;
    if (meta) {
      const res = await releaseSingleDraftHoldTx(tx, {
        tenantSlug: params.tenantSlug,
        invoiceId: row.id,
        invoiceNumber: row.invoiceNumber,
        meta,
        actor: params.actor,
        reasonActionType: "MANUAL_RELEASE_DRAFT_SOFT_HOLD",
        updateRow: true,
      });
      releasedLinesCount = res.releasedLinesCount;
    }

    const refreshed = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: row.id },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true, account: { select: { code: true } } } },
        items: true,
      },
    });
    return { draft: serializeDraftInvoiceRow(refreshed), releasedLinesCount };
  });
}

export async function deleteDraftSalesInvoice(params: {
  tenantSlug: string;
  draftId: string;
  actor: StockBucketActor;
}): Promise<{ deletedId: string; invoiceNumber: string; releasedLinesCount: number }> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.salesInvoice.findFirst({
      where: {
        id: params.draftId,
        tenantSlug: params.tenantSlug,
        status: "DRAFT",
        documentStatus: "DRAFT",
      },
    });
    if (!row) throw new Error("DRAFT_NOT_FOUND: مسودة الفاتورة غير موجودة.");
    if (row.journalEntryId || row.cogsJournalEntryId) {
      throw new Error("DRAFT_HAS_GL_ENTRY: لا يمكن حذف فاتورة مرتبطة بقيد محاسبي.");
    }

    const meta = parseDirectSalesDraftMeta(row.allocationsJson);
    let releasedLinesCount = 0;
    if (meta) {
      const res = await releaseSingleDraftHoldTx(tx, {
        tenantSlug: params.tenantSlug,
        invoiceId: row.id,
        invoiceNumber: row.invoiceNumber,
        meta,
        actor: params.actor,
        reasonActionType: "DELETE_DRAFT_RELEASE_SOFT_HOLD",
        updateRow: false,
      });
      releasedLinesCount = res.releasedLinesCount;
    }

    await tx.salesInvoice.delete({ where: { id: row.id } });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "DELETE_SALES_INVOICE_DRAFT",
      entityReference: row.invoiceNumber,
      details: `[tenant:${params.tenantSlug}] حذف مسودة فاتورة ${row.invoiceNumber}${releasedLinesCount > 0 ? ` مع فك حجز ${releasedLinesCount} سطر` : ""}`,
    });

    return {
      deletedId: row.id,
      invoiceNumber: row.invoiceNumber,
      releasedLinesCount,
    };
  });
}

/**
 * Releases a draft's active soft hold and deletes the draft inside an existing transaction
 * (used when POST /api/sales posts directly from a parked draft).
 */
export async function consumeDraftHoldInsideTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    draftId: string;
    actor: StockBucketActor;
  }
): Promise<{ draftNumber: string; releasedLinesCount: number } | null> {
  const row = await tx.salesInvoice.findFirst({
    where: {
      id: params.draftId,
      tenantSlug: params.tenantSlug,
      status: "DRAFT",
      documentStatus: "DRAFT",
    },
  });
  if (!row) return null;

  const meta = parseDirectSalesDraftMeta(row.allocationsJson);
  let releasedLinesCount = 0;
  if (meta) {
    const res = await releaseSingleDraftHoldTx(tx, {
      tenantSlug: params.tenantSlug,
      invoiceId: row.id,
      invoiceNumber: row.invoiceNumber,
      meta,
      actor: params.actor,
      reasonActionType: "CONVERT_DRAFT_RELEASE_SOFT_HOLD",
      updateRow: false,
    });
    releasedLinesCount = res.releasedLinesCount;
  }
  await tx.salesInvoice.delete({ where: { id: row.id } });
  return { draftNumber: row.invoiceNumber, releasedLinesCount };
}

/**
 * Computes tendered cash & change due cleanly.
 */
export function computeTenderedCashSummary(params: {
  paidAmount: number;
  tenderedCash?: number | null;
}): { paidAmount: number; tenderedCash: number | null; changeDue: number } {
  const paid = Math.max(0, round2Decimal(Number(params.paidAmount) || 0));
  if (
    params.tenderedCash === undefined ||
    params.tenderedCash === null ||
    !Number.isFinite(Number(params.tenderedCash))
  ) {
    return { paidAmount: paid, tenderedCash: null, changeDue: 0 };
  }
  const tendered = Math.max(0, round2Decimal(Number(params.tenderedCash)));
  const changeDue = Math.max(0, round2Decimal(dSub(tendered, paid, 2)));
  return { paidAmount: paid, tenderedCash: tendered, changeDue };
}

/**
 * Detects catalog price overrides on direct sales lines and writes tamper-evident ImmutableAuditLog rows.
 */
export async function auditDirectSaleOverridesTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    entityReference: string;
    invoiceNumber: string;
    customerName: string;
    currency: string;
    items?: Array<{
      itemId?: string | null;
      description: string;
      unitId?: string | null;
      unitCode?: string | null;
      unitPrice: number;
      listUnitPrice?: number | null;
      priceOverrideReason?: string | null;
    }>;
    explicitPriceOverrides?: PriceOverrideAuditItem[];
    creditLimitOverridden?: boolean;
    creditLimit?: number;
    projectedReceivable?: number;
    creditOverrideReason?: string | null;
    tenderedCash?: number | null;
    changeDue?: number;
    actor: StockBucketActor;
  }
): Promise<{ priceOverrides: PriceOverrideAuditItem[]; creditOverrideLogged: boolean }> {
  const detected: PriceOverrideAuditItem[] = [];

  if (params.explicitPriceOverrides && params.explicitPriceOverrides.length > 0) {
    for (const ov of params.explicitPriceOverrides) {
      if (Math.abs(ov.overriddenPrice - ov.listPrice) > 0.005) {
        detected.push(ov);
      }
    }
  } else if (params.items && params.items.length > 0) {
    for (const it of params.items) {
      if (!it.itemId) continue;
      let catalogListPrice: number | null =
        it.listUnitPrice !== undefined && it.listUnitPrice !== null && Number.isFinite(Number(it.listUnitPrice))
          ? round2Decimal(Number(it.listUnitPrice))
          : null;
      let sku = "";
      if (catalogListPrice === null) {
        const resolved = await resolveFactorToBaseTx(tx, {
          itemId: it.itemId,
          description: it.description,
          unitId: it.unitId,
          unitCode: it.unitCode,
          quantity: 1,
          unitPrice: it.unitPrice,
        });
        catalogListPrice = resolved.listPrice;
        sku = resolved.sku;
      }
      const actualPrice = round2Decimal(Number(it.unitPrice) || 0);
      if (catalogListPrice !== null && catalogListPrice > 0 && Math.abs(actualPrice - catalogListPrice) > 0.005) {
        detected.push({
          itemId: it.itemId,
          sku,
          description: it.description,
          unitCode: String(it.unitCode || "PIECE").toUpperCase(),
          listPrice: catalogListPrice,
          overriddenPrice: actualPrice,
          delta: round2Decimal(actualPrice - catalogListPrice),
          reason: it.priceOverrideReason?.trim() || null,
        });
      }
    }
  }

  if (detected.length > 0) {
    const summaryText = detected
      .map(
        (d) =>
          `${d.description}${d.sku ? ` (${d.sku})` : ""} [${d.unitCode}]: ${d.listPrice} -> ${d.overriddenPrice} ${params.currency}${d.reason ? ` (${d.reason})` : ""}`
      )
      .join(" | ");
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "DIRECT_SALE_PRICE_OVERRIDE",
      entityReference: params.entityReference,
      details: `[tenant:${params.tenantSlug}] تعديل سعر يدوي على الفاتورة ${params.invoiceNumber} (${params.customerName}): ${summaryText}`,
    });
  }

  let creditOverrideLogged = false;
  if (params.creditLimitOverridden) {
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "DIRECT_SALE_CREDIT_LIMIT_OVERRIDE",
      entityReference: params.entityReference,
      details: `[tenant:${params.tenantSlug}] تجاوز حد الائتمان المعتمد على الفاتورة ${params.invoiceNumber} للعميل ${params.customerName} (الحد: ${params.creditLimit ?? 0} ${params.currency}${params.projectedReceivable !== undefined ? `، المتوقع: ${params.projectedReceivable}` : ""}${params.creditOverrideReason ? `، السبب: ${params.creditOverrideReason}` : ""})`,
    });
    creditOverrideLogged = true;
  }

  if (params.tenderedCash !== null && params.tenderedCash !== undefined && params.tenderedCash > 0) {
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "DIRECT_SALE_CASH_TENDER",
      entityReference: params.entityReference,
      details: `[tenant:${params.tenantSlug}] تحصيل نقدي مباشر ${params.invoiceNumber}: المستلم ${params.tenderedCash} ${params.currency}، الباقي للعميل ${params.changeDue ?? 0} ${params.currency}`,
    });
  }

  return { priceOverrides: detected, creditOverrideLogged };
}

/**
 * Converts a tenant-scoped DRAFT SalesInvoice into a live posted SalesInvoice (+ GL JournalEntry,
 * COGS or QUEUE_OUTBOUND_PICK, optional single canonical ReceiptVoucher, and SaleTransaction).
 * Strictly enforces periodLockDate at conversion time!
 */
export async function convertDraftSalesInvoice(params: {
  tenantSlug: string;
  draftId: string;
  customerId?: string | null;
  buyerMode?: "WALKIN_CASH" | "PERMANENT";
  walkInBuyerName?: string | null;
  walkInBuyerPhone?: string | null;
  warehouseId?: string | null;
  fulfillmentMode?: DirectSalesFulfillmentMode;
  creditPaid?: number;
  tenderedCash?: number | null;
  treasuryAccountId?: string | null;
  preferredPaymentMethodId?: string | null;
  preferredPaymentMethodLabelAr?: string | null;
  preferredPaymentMethodChannelType?: string | null;
  paymentReference?: string | null;
  currency?: string;
  date?: string;
  notes?: string;
  overrideCreditLimit?: boolean;
  creditOverrideReason?: string | null;
  skipApprovalCheck?: boolean;
  actor: StockBucketActor;
}) {
  return prisma.$transaction(async (tx) => {
    await releaseExpiredDraftSoftHoldsTx(tx, {
      tenantSlug: params.tenantSlug,
      actor: params.actor,
    });

    const draft = await tx.salesInvoice.findFirst({
      where: {
        id: params.draftId,
        tenantSlug: params.tenantSlug,
        status: "DRAFT",
        documentStatus: "DRAFT",
      },
      include: {
        customer: true,
        items: true,
      },
    });
    if (!draft) {
      throw new Error("DRAFT_NOT_FOUND: مسودة الفاتورة غير موجودة أو تم تحويلها مسبقاً.");
    }

    const meta = parseDirectSalesDraftMeta(draft.allocationsJson);
    const saleDate = (params.date || meta?.saleDate || draft.date.toISOString().slice(0, 10)).slice(0, 10);

    // Period lock check is enforced strictly on conversion (never during draft save/resume/delete)
    await assertCommercialPostingDateOpenTx(tx, saleDate);

    // Release active soft hold inside the same TX so stock becomes available for immediate posting
    let releasedLinesCount = 0;
    if (meta) {
      const rel = await releaseSingleDraftHoldTx(tx, {
        tenantSlug: params.tenantSlug,
        invoiceId: draft.id,
        invoiceNumber: draft.invoiceNumber,
        meta,
        actor: params.actor,
        reasonActionType: "CONVERT_DRAFT_RELEASE_SOFT_HOLD",
        updateRow: false,
      });
      releasedLinesCount = rel.releasedLinesCount;
    }

    const lines: DirectSalesDraftMetadata["lines"] =
      meta?.lines && meta.lines.length > 0
        ? meta.lines
        : draft.items.map((it, idx) => ({
          key: `dl-${idx + 1}`,
          itemId: it.itemId ?? null,
          sku: "",
          description: it.description,
          unitId: it.unitId ?? null,
          unitCode: "PIECE",
          unitLabel: "حبة",
          customUnitLabel: "",
          baseUnitLabel: "حبة",
          factorToBase: 1,
          quantity: Number(it.quantity),
          unitPrice: Number(it.unitPrice),
          listUnitPrice: null,
          priceOverridden: false,
          priceOverrideReason: null,
          warehouseId: it.warehouseId ?? null,
        }));

    const validLines = lines.filter((l) => l.description.trim() && l.quantity > 0 && l.unitPrice >= 0);
    if (validLines.length === 0) {
      throw new Error("DRAFT_EMPTY_LINES: لا توجد أصناف صالحة للترحيل في المسودة.");
    }

    const totalAmount = round2Decimal(
      validLines.reduce((sum, l) => dAdd(sum, dMul(l.quantity, l.unitPrice, 4), 4), 0)
    );
    if (totalAmount <= 0) {
      throw new Error("INVALID_INVOICE_AMOUNT: إجمالي الفاتورة يجب أن يكون أكبر من الصفر.");
    }

    const currency = String(params.currency || draft.currency || "YER").toUpperCase();
    const fulfillmentMode: DirectSalesFulfillmentMode =
      params.fulfillmentMode || meta?.fulfillmentMode || "DIRECT_COUNTER_DISPATCH";
    const warehouseId = params.warehouseId ?? meta?.warehouseId ?? null;
    const treasuryAccountId = params.treasuryAccountId || meta?.treasuryAccountId || "t1";

    let creditPaid = params.creditPaid;
    if (creditPaid === undefined) {
      if (meta?.settlementMode === "CASH") creditPaid = totalAmount;
      else if (meta?.settlementMode === "CREDIT") creditPaid = 0;
      else creditPaid = Math.min(totalAmount, Math.max(0, Number(meta?.splitPaidInput) || 0));
    }
    creditPaid = Math.max(0, round2Decimal(creditPaid));
    if (creditPaid > totalAmount + 0.01) {
      throw new Error("PAID_EXCEEDS_TOTAL: المبلغ المحصل نقداً لا يمكن أن يتجاوز إجمالي الفاتورة.");
    }

    const explicitCustomerId =
      params.customerId?.trim() ||
      (!meta?.customerWasAutoPlaceholder && draft.customer?.code !== WALKIN_CASH_GUEST_CODE
        ? draft.customerId
        : null);
    const effectiveBuyerMode =
      params.buyerMode ??
      meta?.buyerMode ??
      (explicitCustomerId ? "PERMANENT" : "WALKIN_CASH");
    const effectiveWalkInName =
      params.walkInBuyerName !== undefined
        ? String(params.walkInBuyerName || "").trim()
        : String(meta?.walkInBuyerName || "").trim();
    const effectiveWalkInPhone =
      params.walkInBuyerPhone !== undefined
        ? String(params.walkInBuyerPhone || "").trim()
        : String(meta?.walkInBuyerPhone || "").trim();

    const customerResolution = await resolveDirectSaleCustomerPolicyTx(tx, {
      tenantSlug: params.tenantSlug,
      explicitCustomerId,
      buyerMode: effectiveBuyerMode,
      walkInBuyerName: effectiveWalkInName,
      walkInBuyerPhone: effectiveWalkInPhone,
      totalAmount,
      creditPaid,
      sourceReference: draft.invoiceNumber,
      actor: params.actor,
    });
    const customer = customerResolution.customer;
    const displayBuyerName = customerResolution.isWalkInCashGuest
      ? customerResolution.walkInBuyerName || WALKIN_CASH_GUEST_DEFAULT_LABEL
      : customer.nameAr || customer.name;
    const displayBuyerPhone = customerResolution.isWalkInCashGuest
      ? customerResolution.walkInBuyerPhone
      : customer.phone || customerResolution.walkInBuyerPhone;

    const canOverrideCredit =
      params.actor.userRole === "SUPER_ADMIN" || params.actor.userRole === "CHIEF_ACCOUNTANT";
    const overrideCreditLimit =
      Boolean(params.overrideCreditLimit ?? meta?.overrideCreditLimit) && canOverrideCredit;

    const year = new Date(saleDate).getFullYear() || new Date().getUTCFullYear();
    const prefix = `SO-${year}-`;
    const countThisYear = await tx.saleTransaction.count({
      where: { sequenceNumber: { startsWith: prefix } },
    });
    let seqNum = countThisYear + 1;
    let sequenceNumber = `${prefix}${String(seqNum).padStart(4, "0")}`;
    while (await tx.saleTransaction.findFirst({ where: { sequenceNumber } })) {
      seqNum++;
      sequenceNumber = `${prefix}${String(seqNum).padStart(4, "0")}`;
    }

    const invRes = await postSalesInvoice({
      tx,
      customerId: customer.id,
      fulfillmentMode,
      items: validLines.map((l) => ({
        itemId: l.itemId,
        description: l.description,
        pricingMode: l.pricingMode,
        requestedAmount: l.requestedAmount ?? null,
        quantity: l.quantity,
        unitId: l.unitId,
        unitCode: l.unitCode,
        unitLabel: l.customUnitLabel?.trim() || l.unitLabel,
        factorToBase: l.factorToBase,
        unitPrice: l.unitPrice,
        warehouseId: l.warehouseId || warehouseId,
      })),
      amount: totalAmount,
      currency,
      date: new Date(`${saleDate}T10:00:00Z`),
      overrideCreditLimit,
      creditPaidImmediate: creditPaid,
      notes: params.notes ?? draft.notes ?? `تحويل من مسودة ${draft.invoiceNumber}`,
      sequenceNumber,
      dailyBatchLabel: `فاتورة مبيعات #${seqNum}`,
      salesOfficerId: params.actor.userId ?? null,
      salesOfficerTitle: params.actor.userDisplay,
      treasuryAccountId,
      createdById: params.actor.userId ?? undefined,
      skipApprovalCheck: params.skipApprovalCheck,
      tenantSlug: params.tenantSlug,
      walkInBuyer: customerResolution.isWalkInCashGuest
        ? {
          name: displayBuyerName,
          phone: displayBuyerPhone,
          isWalkInCashGuest: true,
        }
        : null,
    });

    let postedReceipt: { id: string; voucherNumber: string; amount: number } | null = null;
    if (creditPaid > 0) {
      const refNo = `RV-DRF-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const rcpRes = await postCustomerReceipt({
        tx,
        customerId: customer.id,
        invoiceId: invRes.invoice.id,
        treasuryId: treasuryAccountId,
        amount: creditPaid,
        currency,
        date: new Date(`${saleDate}T10:05:00Z`),
        referenceNumber: refNo,
        notes: `تحصيل عند تحويل المسودة ${draft.invoiceNumber} (${refNo})`,
        createdById: params.actor.userId ?? undefined,
        skipApprovalCheck: params.skipApprovalCheck,
        tenantSlug: params.tenantSlug,
      });
      postedReceipt = {
        id: rcpRes.receipt.id,
        voucherNumber: rcpRes.receipt.voucherNumber,
        amount: Number(rcpRes.receipt.amount),
      };
    }

    const totalQty = validLines.reduce((s, l) => s + l.quantity, 0);
    const sale = await tx.saleTransaction.create({
      data: {
        sequenceNumber,
        dailyBatchLabel: `فاتورة مبيعات #${seqNum}`,
        salesOfficerId: params.actor.userId ?? null,
        salesOfficerTitle: params.actor.userDisplay,
        revenueAccountCode: invRes.invoice.revenueAccountCode || "411101",
        treasuryAccountId,
        harvestName: "مبيعات تجارية مباشرة",
        saleBatchLabel: `فاتورة مبيعات #${seqNum}`,
        customerId: customer.id,
        customerName: displayBuyerName,
        customerPhone: displayBuyerPhone,
        productGrade:
          validLines.length === 1
            ? validLines[0].description
            : `فاتورة متعددة (${validLines.length} أصناف)`,
        bundlesCount: Math.max(1, Math.round(totalQty)),
        unitPrice: totalQty > 0 ? round4Decimal(totalAmount / totalQty) : totalAmount,
        totalAmount,
        creditPaid,
        debitReceivable: Math.max(0, round2Decimal(dSub(totalAmount, creditPaid, 2))),
        saleDate,
        receiptVoucherNo: postedReceipt?.voucherNumber || "",
        notes: params.notes ?? draft.notes ?? "",
        journalEntryId: invRes.journalEntry.id,
      },
    });

    const cashSummary = computeTenderedCashSummary({
      paidAmount: creditPaid,
      tenderedCash: params.tenderedCash ?? meta?.tenderedCash ?? null,
    });

    const auditSummary = await auditDirectSaleOverridesTx(tx, {
      tenantSlug: params.tenantSlug,
      entityReference: invRes.invoice.id,
      invoiceNumber: invRes.invoice.invoiceNumber,
      customerName: customer.nameAr || customer.name,
      currency,
      items: validLines,
      creditLimitOverridden: overrideCreditLimit,
      creditLimit: Number(customer.creditLimit || 0),
      creditOverrideReason: params.creditOverrideReason ?? meta?.creditOverrideReason ?? null,
      tenderedCash: cashSummary.tenderedCash,
      changeDue: cashSummary.changeDue,
      actor: params.actor,
    });

    // Delete the temporary unposted DRAFT row cleanly now that the canonical posted invoice exists
    await tx.salesInvoice.delete({ where: { id: draft.id } });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "CONVERT_SALES_INVOICE_DRAFT",
      entityReference: invRes.invoice.id,
      details: `[tenant:${params.tenantSlug}] تحويل المسودة ${draft.invoiceNumber} إلى فاتورة معتمدة ${invRes.invoice.invoiceNumber} (${totalAmount} ${currency}، مسدد ${creditPaid})`,
    });

    await syncPublishedCatalogStockTx(tx).catch(() => null);

    return {
      convertedFromDraftId: draft.id,
      convertedFromDraftNumber: draft.invoiceNumber,
      releasedSoftHoldLines: releasedLinesCount,
      createdId: sale.id,
      invoice: {
        id: invRes.invoice.id,
        invoiceNumber: invRes.invoice.invoiceNumber,
        totalAmount: Number(invRes.invoice.totalAmount),
        paidAmount: Math.min(Number(invRes.invoice.totalAmount), creditPaid),
        balanceDue: Math.max(0, round2Decimal(Number(invRes.invoice.totalAmount) - creditPaid)),
        currency: invRes.invoice.currency,
        cogsJournalEntryId: invRes.cogsJournalEntryId,
      },
      receipt: postedReceipt,
      outboundOrder: invRes.outboundOrder ?? null,
      tenderedCash: cashSummary.tenderedCash,
      changeDue: cashSummary.changeDue,
      priceOverridesCount: auditSummary.priceOverrides.length,
      creditOverrideLogged: auditSummary.creditOverrideLogged,
      isWalkInCashGuest: customerResolution.isWalkInCashGuest,
      walkInBuyerName: displayBuyerName,
      walkInBuyerPhone: displayBuyerPhone,
      customerAccountCode: customer.accountCode,
      promotedCustomer:
        customerResolution.wasAutoPromotedOnCredit || customerResolution.reusedExistingByPhone
          ? {
            id: customer.id,
            code: customer.code,
            nameAr: customer.nameAr,
            phone: customer.phone,
            accountCode: customer.accountCode,
            wasAutoPromotedOnCredit: customerResolution.wasAutoPromotedOnCredit,
            reusedExistingByPhone: customerResolution.reusedExistingByPhone,
          }
          : null,
      lines: validLines.map((l) => ({
        itemId: l.itemId,
        sku: l.sku,
        description: l.description,
        unitId: l.unitId,
        unitCode: l.unitCode,
        unitLabel: l.customUnitLabel?.trim() || l.unitLabel,
        factorToBase: l.factorToBase,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        lineTotal: round2Decimal(dMul(l.quantity, l.unitPrice, 4)),
      })),
    };
  });
}
