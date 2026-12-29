import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  getExchangeRateToYER,
  postCustomerReceipt,
  postJournalEntry,
  postSalesInvoice,
  syncTreasuryBalancesFromGlTx,
  type DirectSalesFulfillmentMode,
} from "@/lib/accounting/ledgerService";
import {
  parseAllocationsJson,
  voidOrReverseSubledgerJeTx,
  type InvoiceAllocationEntry,
} from "@/lib/accounting/subledgerReversalHelpers";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { reverseSalesInvoiceStockTx } from "@/lib/inventoryGlBridge";
import { releaseReservationBucketTx } from "@/lib/inventory/stockBucketEngine";
import {
  listDraftSalesInvoices,
  type DirectSalesDraftSummary,
} from "@/lib/sales/directSalesDraftEngine";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import { normalizeClientPhone } from "@/lib/clientPortal/clientAuth";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { dAdd, dMul, dSub, round2Decimal, round4Decimal } from "@/lib/decimalMath";

export const AFTER_SALE_META_KIND = "AFTER_SALE_REQUEST_V1";
export const INVOICE_AMENDMENT_META_KIND = "INVOICE_AMENDMENT_V1";

export type AfterSaleRequestType = "PARTIAL_RETURN" | "FULL_REFUND" | "EDIT_INVOICE";
export type AfterSaleRequestStatus = "PENDING_STAFF_APPROVAL" | "APPROVED_EXECUTED" | "REJECTED";

export interface AfterSaleRequestedLine {
  invoiceItemId?: string | null;
  itemId: string | null;
  description: string;
  unitId?: string | null;
  unitCode: string;
  unitLabel: string;
  factorToBase: number;
  quantity: number;
  unitPrice: number;
}

export interface AfterSaleRequestMetadata {
  __kind: typeof AFTER_SALE_META_KIND;
  requestType: AfterSaleRequestType;
  requestStatus: AfterSaleRequestStatus;
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
  customerPhone: string;
  currency: string;
  invoiceTotal: number;
  invoicePaid: number;
  reason: string;
  customerNote: string;
  sourceChannel: "KIOSK" | "CLIENT_PORTAL" | "STAFF";
  deviceId: string | null;
  deviceLabel: string | null;
  requestedLines: AfterSaleRequestedLine[];
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  executedDocumentNumber: string | null;
  executedRefundAmount: number;
}

export interface AfterSaleRequestView {
  id: string;
  requestNumber: string;
  tenantSlug: string;
  requestType: AfterSaleRequestType;
  requestStatus: AfterSaleRequestStatus;
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
  customerPhone: string;
  currency: string;
  invoiceTotal: number;
  invoicePaid: number;
  reason: string;
  customerNote: string;
  sourceChannel: "KIOSK" | "CLIENT_PORTAL" | "STAFF";
  deviceLabel: string | null;
  requestedLines: AfterSaleRequestedLine[];
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  executedDocumentNumber: string | null;
  executedRefundAmount: number;
  createdAt: string;
}

export interface KioskSafeInvoiceLookupView {
  invoiceId: string;
  invoiceNumber: string;
  date: string;
  currency: string;
  status: string;
  customerName: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  lines: Array<{
    id: string;
    itemId: string | null;
    description: string;
    unitId: string | null;
    unitCode: string;
    unitLabel: string;
    factorToBase: number;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
}

export interface StaffPostedInvoiceControlView {
  id: string;
  invoiceNumber: string;
  date: string;
  currency: string;
  status: string;
  documentStatus: string;
  invoiceType: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  qrVerificationHash: string | null;
  originalInvoiceId: string | null;
  amendmentSummary: string | null;
  notes: string;
  lines: Array<{
    id: string;
    itemId: string | null;
    warehouseId: string | null;
    description: string;
    unitId: string | null;
    unitCode: string;
    unitLabel: string;
    factorToBase: number;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
}

export interface AfterSaleActor {
  userId?: string | null;
  userRole: string;
  userDisplay: string;
}

export function normalizeAfterSaleRequestType(raw?: unknown): AfterSaleRequestType {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "FULL_REFUND" || s === "VOID" || s === "FULL_VOID") return "FULL_REFUND";
  if (s === "EDIT_INVOICE" || s === "EDIT" || s === "AMEND") return "EDIT_INVOICE";
  return "PARTIAL_RETURN";
}

function parseAfterSaleMeta(raw: string | null | undefined): AfterSaleRequestMetadata | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AfterSaleRequestMetadata>;
    if (!parsed || typeof parsed !== "object" || parsed.__kind !== AFTER_SALE_META_KIND) {
      return null;
    }
    return {
      __kind: AFTER_SALE_META_KIND,
      requestType: normalizeAfterSaleRequestType(parsed.requestType),
      requestStatus:
        parsed.requestStatus === "APPROVED_EXECUTED" || parsed.requestStatus === "REJECTED"
          ? parsed.requestStatus
          : "PENDING_STAFF_APPROVAL",
      invoiceId: String(parsed.invoiceId || ""),
      invoiceNumber: String(parsed.invoiceNumber || ""),
      customerName: String(parsed.customerName || "عميل حضوري"),
      customerPhone: String(parsed.customerPhone || ""),
      currency: String(parsed.currency || "YER").toUpperCase(),
      invoiceTotal: round2Decimal(Number(parsed.invoiceTotal) || 0),
      invoicePaid: round2Decimal(Number(parsed.invoicePaid) || 0),
      reason: String(parsed.reason || ""),
      customerNote: String(parsed.customerNote || ""),
      sourceChannel:
        parsed.sourceChannel === "CLIENT_PORTAL"
          ? "CLIENT_PORTAL"
          : parsed.sourceChannel === "STAFF"
            ? "STAFF"
            : "KIOSK",
      deviceId: parsed.deviceId ? String(parsed.deviceId) : null,
      deviceLabel: parsed.deviceLabel ? String(parsed.deviceLabel) : null,
      requestedLines: Array.isArray(parsed.requestedLines)
        ? parsed.requestedLines.map((l) => ({
            invoiceItemId: l.invoiceItemId ? String(l.invoiceItemId) : null,
            itemId: l.itemId ? String(l.itemId) : null,
            description: String(l.description || ""),
            unitId: l.unitId ? String(l.unitId) : null,
            unitCode: String(l.unitCode || "PIECE").toUpperCase(),
            unitLabel: String(l.unitLabel || "حبة"),
            factorToBase: Math.max(0.0001, Number(l.factorToBase) || 1),
            quantity: Math.max(0.01, Number(l.quantity) || 1),
            unitPrice: Math.max(0, Number(l.unitPrice) || 0),
          }))
        : [],
      reviewedByName: parsed.reviewedByName ? String(parsed.reviewedByName) : null,
      reviewedAt: parsed.reviewedAt ? String(parsed.reviewedAt) : null,
      reviewNotes: parsed.reviewNotes ? String(parsed.reviewNotes) : null,
      executedDocumentNumber: parsed.executedDocumentNumber
        ? String(parsed.executedDocumentNumber)
        : null,
      executedRefundAmount: round2Decimal(Number(parsed.executedRefundAmount) || 0),
    };
  } catch {
    return null;
  }
}

async function ensureAfterSaleBridgeAccountTx(
  tx: Prisma.TransactionClient,
  tenantSlug: string
): Promise<{ id: string }> {
  const normEmail = `kiosk-walkin@${tenantSlug}.local`;
  const existing = await tx.clientPortalAccount.findFirst({
    where: { tenantSlug, normalizedEmail: normEmail },
    select: { id: true },
  });
  if (existing) return existing;

  return tx.clientPortalAccount.create({
    data: {
      tenantSlug,
      fullName: "بوابة العملاء الحضورية (كشك)",
      phone: "000000000",
      normalizedPhone: "000000000",
      email: normEmail,
      normalizedEmail: normEmail,
      passwordHash: crypto.randomBytes(32).toString("hex"),
      clientType: "DIRECT_CLIENT",
      sectorMode: "COMMERCIAL_ONLY",
      status: "ACTIVE",
      notes: "حساب نظام داخلي لربط طلبات الكشك وما بعد البيع",
    },
    select: { id: true },
  });
}

function verifyCustomerInvoiceOwnership(params: {
  verifyInput: string;
  qrVerificationHash: string | null;
  customerPhone: string | null;
  receiptVoucherNumbers: string[];
}): boolean {
  const raw = String(params.verifyInput || "").trim();
  if (!raw) return false;
  const upper = raw.toUpperCase();

  // 1) QR verification hash (exact or >=6-char prefix)
  const qr = String(params.qrVerificationHash || "").trim().toUpperCase();
  if (qr && raw.length >= 6 && (qr === upper || qr.startsWith(upper))) {
    return true;
  }

  // 2) Matching receipt voucher number
  if (
    params.receiptVoucherNumbers.some(
      (rv) => rv && rv.trim().toUpperCase() === upper
    )
  ) {
    return true;
  }

  // 3) Matching normalized customer phone (last 8-9 digits)
  const inputDigits = (normalizeClientPhone(raw).normalized || raw.replace(/\D/g, "")).replace(
    /\D/g,
    ""
  );
  const custDigits = (
    normalizeClientPhone(params.customerPhone || "").normalized ||
    String(params.customerPhone || "").replace(/\D/g, "")
  ).replace(/\D/g, "");
  if (inputDigits.length >= 7 && custDigits.length >= 7) {
    const tail = Math.min(9, inputDigits.length, custDigits.length);
    if (inputDigits.slice(-tail) === custDigits.slice(-tail)) {
      return true;
    }
  }

  return false;
}

/**
 * Customer-safe invoice lookup on `/portal/kiosk` for After-Sale requests.
 * Requires invoice number + QR verification ref / receipt number / matching phone.
 * Strictly returns ZERO internal cost, purchasePrice, costOfGoodsSold, or margin fields.
 */
export async function lookupKioskInvoiceForAfterSale(params: {
  tenantSlug: string;
  invoiceNumber: string;
  verify: string;
}): Promise<KioskSafeInvoiceLookupView | null> {
  const invNo = String(params.invoiceNumber || "").trim();
  const verifyStr = String(params.verify || "").trim();
  if (!invNo || !verifyStr) return null;

  const inv = await prisma.salesInvoice.findFirst({
    where: {
      tenantSlug: params.tenantSlug,
      invoiceNumber: { equals: invNo, mode: "insensitive" },
      invoiceType: "INVOICE",
      status: { notIn: ["DRAFT", "VOIDED"] },
      documentStatus: { notIn: ["DRAFT", "VOIDED"] },
    },
    select: {
      id: true,
      invoiceNumber: true,
      date: true,
      currency: true,
      status: true,
      totalAmount: true,
      paidAmount: true,
      balanceDue: true,
      qrVerificationHash: true,
      customer: { select: { nameAr: true, phone: true } },
      items: {
        select: {
          id: true,
          itemId: true,
          description: true,
          unitId: true,
          quantity: true,
          unitPrice: true,
          totalAmount: true,
        },
      },
    },
  });
  if (!inv) return null;

  const activeReceipts = await prisma.receiptVoucher.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      invoiceId: inv.id,
      documentStatus: { not: "VOIDED" },
    },
    select: { voucherNumber: true },
  });

  const verified = verifyCustomerInvoiceOwnership({
    verifyInput: verifyStr,
    qrVerificationHash: inv.qrVerificationHash,
    customerPhone: inv.customer?.phone ?? null,
    receiptVoucherNumbers: activeReceipts.map((r) => r.voucherNumber),
  });
  if (!verified) return null;

  const unitIds = Array.from(
    new Set(inv.items.map((l) => l.unitId).filter((u): u is string => Boolean(u)))
  );
  const itemIds = Array.from(
    new Set(inv.items.map((l) => l.itemId).filter((id): id is string => Boolean(id)))
  );
  const [uomRows, invItemRows] = await Promise.all([
    unitIds.length > 0
      ? prisma.unitOfMeasure.findMany({
          where: { id: { in: unitIds } },
          select: { id: true, code: true, nameAr: true },
        })
      : Promise.resolve([]),
    itemIds.length > 0
      ? prisma.inventoryItem.findMany({
          where: { id: { in: itemIds } },
          select: {
            id: true,
            baseUnit: { select: { code: true, nameAr: true } },
            conversions: {
              where: { isActive: true },
              select: {
                unitId: true,
                unitCode: true,
                unitName: true,
                factorToBase: true,
                multiplierToBase: true,
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);
  const uomById = new Map(uomRows.map((u) => [u.id, u]));
  const itemById = new Map(invItemRows.map((it) => [it.id, it]));

  return {
    invoiceId: inv.id,
    invoiceNumber: inv.invoiceNumber,
    date: inv.date.toISOString().slice(0, 10),
    currency: inv.currency || "YER",
    status: inv.status,
    customerName: inv.customer?.nameAr || "عميل حضوري",
    totalAmount: round2Decimal(Number(inv.totalAmount || 0)),
    paidAmount: round2Decimal(Number(inv.paidAmount || 0)),
    balanceDue: round2Decimal(Number(inv.balanceDue || 0)),
    lines: inv.items.map((l) => {
      const itMeta = l.itemId ? itemById.get(l.itemId) : undefined;
      const uomMeta = l.unitId ? uomById.get(l.unitId) : undefined;
      const conv = itMeta?.conversions.find((c) => l.unitId && c.unitId === l.unitId);
      const factor = conv
        ? Math.max(0.0001, Number(conv.multiplierToBase || conv.factorToBase || 1))
        : 1;
      const unitCode = String(
        conv?.unitCode || uomMeta?.code || itMeta?.baseUnit?.code || "PIECE"
      ).toUpperCase();
      const unitLabel =
        conv?.unitName || uomMeta?.nameAr || itMeta?.baseUnit?.nameAr || "حبة";
      return {
        id: l.id,
        itemId: l.itemId ?? null,
        description: l.description,
        unitId: l.unitId ?? null,
        unitCode,
        unitLabel,
        factorToBase: factor,
        quantity: round4Decimal(Number(l.quantity || 0)),
        unitPrice: round2Decimal(Number(l.unitPrice || 0)),
        lineTotal: round2Decimal(Number(l.totalAmount || 0)),
      };
    }),
  };
}

/**
 * Customer-facing Request-Only after-sale submission from `/portal/kiosk`.
 * NEVER mutates any SalesInvoice, JournalEntry, StockBalance, or TreasuryAccount directly.
 * Creates a PENDING_STAFF_APPROVAL request and writes an ImmutableAuditLog entry.
 */
export async function submitKioskAfterSaleRequest(params: {
  tenantSlug: string;
  deviceId: string;
  deviceLabel: string;
  invoiceNumber: string;
  verify: string;
  requestType: AfterSaleRequestType;
  reason: string;
  customerNote?: string;
  requestedLines?: Array<{
    invoiceItemId?: string | null;
    quantity: number;
  }>;
}): Promise<AfterSaleRequestView> {
  const cleanReason = String(params.reason || "").trim();
  if (!cleanReason || cleanReason.length < 3) {
    throw new Error("AFTER_SALE_REASON_REQUIRED: يرجى توضيح سبب طلب المرتجع أو التعديل.");
  }

  const lookup = await lookupKioskInvoiceForAfterSale({
    tenantSlug: params.tenantSlug,
    invoiceNumber: params.invoiceNumber,
    verify: params.verify,
  });
  if (!lookup) {
    throw new Error(
      "INVOICE_VERIFICATION_FAILED: لم يتم العثور على الفاتورة أو لم يتطابق رمز التحقق / الجوال."
    );
  }

  const reqType = normalizeAfterSaleRequestType(params.requestType);
  let selectedLines: AfterSaleRequestedLine[] = [];
  if (reqType === "PARTIAL_RETURN" || reqType === "EDIT_INVOICE") {
    const reqLineMap = new Map<string, number>();
    for (const rl of params.requestedLines || []) {
      const key = String(rl.invoiceItemId || "").trim();
      const qty = round4Decimal(Number(rl.quantity) || 0);
      if (key && qty > 0) reqLineMap.set(key, qty);
    }
    for (const line of lookup.lines) {
      const wantedQty = reqLineMap.get(line.id);
      if (wantedQty && wantedQty > 0) {
        selectedLines.push({
          invoiceItemId: line.id,
          itemId: line.itemId,
          description: line.description,
          unitId: line.unitId,
          unitCode: line.unitCode,
          unitLabel: line.unitLabel,
          factorToBase: line.factorToBase,
          quantity: Math.min(line.quantity, wantedQty),
          unitPrice: line.unitPrice,
        });
      }
    }
    if (reqType === "PARTIAL_RETURN" && selectedLines.length === 0) {
      throw new Error("RETURN_LINES_REQUIRED: يرجى تحديد صنف واحد على الأقل للمرتجع الجزئي.");
    }
  } else {
    selectedLines = lookup.lines.map((line) => ({
      invoiceItemId: line.id,
      itemId: line.itemId,
      description: line.description,
      unitId: line.unitId,
      unitCode: line.unitCode,
      unitLabel: line.unitLabel,
      factorToBase: line.factorToBase,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
    }));
  }

  return prisma.$transaction(async (tx) => {
    const bridgeAcc = await ensureAfterSaleBridgeAccountTx(tx, params.tenantSlug);
    const invRow = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: lookup.invoiceId },
      include: { customer: { select: { id: true, nameAr: true, phone: true } } },
    });

    const dateCompact = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const requestNumber = `ASR-${dateCompact}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const estimatedVal = round2Decimal(
      selectedLines.reduce((s, l) => dAdd(s, dMul(l.quantity, l.unitPrice, 4), 4), 0)
    );

    const meta: AfterSaleRequestMetadata = {
      __kind: AFTER_SALE_META_KIND,
      requestType: reqType,
      requestStatus: "PENDING_STAFF_APPROVAL",
      invoiceId: invRow.id,
      invoiceNumber: invRow.invoiceNumber,
      customerName: invRow.customer?.nameAr || lookup.customerName,
      customerPhone: invRow.customer?.phone || "",
      currency: lookup.currency,
      invoiceTotal: lookup.totalAmount,
      invoicePaid: lookup.paidAmount,
      reason: cleanReason,
      customerNote: String(params.customerNote || "").trim(),
      sourceChannel: "KIOSK",
      deviceId: params.deviceId,
      deviceLabel: params.deviceLabel,
      requestedLines: selectedLines,
      reviewedByName: null,
      reviewedAt: null,
      reviewNotes: null,
      executedDocumentNumber: null,
      executedRefundAmount: 0,
    };

    const created = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: params.tenantSlug,
        requestNumber,
        clientAccountId: bridgeAcc.id,
        customerId: invRow.customerId,
        linkedInvoiceId: invRow.id,
        status: "PENDING_REVIEW",
        pickupType: "BRANCH",
        pickupLocation: "طلب ما بعد البيع — بوابة العملاء الحضورية",
        pickupNotes: cleanReason,
        customDataJson: JSON.stringify(meta),
        sectorType: "COMMERCIAL",
        submissionType: "kiosk_after_sale_request",
        fulfillmentPreference: "branch_pickup",
        lifecycleStatus: "submitted",
        totalEstimated: estimatedVal,
        totalConfirmed: estimatedVal,
        submittedAt: new Date(),
        currency: lookup.currency,
      },
    });

    await appendAuditLogTx(tx, {
      userId: null,
      userRole: "KIOSK",
      userDisplay: `كشك: ${params.deviceLabel}`,
      actionType: "AFTER_SALE_REQUEST_SUBMITTED",
      entityReference: `${requestNumber} -> ${invRow.invoiceNumber}`,
      details: `[tenant:${params.tenantSlug}] [source:KIOSK] طلب ما بعد البيع (${reqType}) على الفاتورة ${invRow.invoiceNumber} من شاشة ${params.deviceLabel} — السبب: ${cleanReason} (بانتظار اعتماد الموظف، بدون أي تعديل مباشر)`,
    });

    return {
      id: created.id,
      requestNumber: created.requestNumber,
      tenantSlug: created.tenantSlug,
      ...meta,
      createdAt: created.createdAt.toISOString(),
    };
  });
}

/**
 * Authenticated Client Portal Request-Only after-sale submission.
 * Strictly enforces invoice ownership (`inv.customerId === params.customerId`) so clients can ONLY
 * request PARTIAL_RETURN / FULL_REFUND / EDIT_INVOICE on their own posted invoices.
 * NEVER mutates SalesInvoice, JournalEntry, StockBalance, or TreasuryAccount directly.
 */
export async function submitClientPortalAfterSaleRequest(params: {
  tenantSlug: string;
  clientAccountId: string;
  customerId: string | null;
  clientDisplayName: string;
  clientPhone?: string | null;
  invoiceId: string;
  requestType: AfterSaleRequestType;
  reason: string;
  customerNote?: string;
  requestedLines?: Array<{
    invoiceItemId?: string | null;
    quantity: number;
  }>;
}): Promise<AfterSaleRequestView> {
  const cleanReason = String(params.reason || "").trim();
  if (!cleanReason || cleanReason.length < 3) {
    throw new Error("AFTER_SALE_REASON_REQUIRED: يرجى توضيح سبب طلب المرتجع أو التعديل.");
  }
  if (!params.customerId) {
    throw new Error("CLIENT_CUSTOMER_NOT_LINKED: حساب البوابة غير مرتبط بسجل عميل بعد.");
  }

  const inv = await prisma.salesInvoice.findFirst({
    where: {
      id: params.invoiceId,
      tenantSlug: params.tenantSlug,
      customerId: params.customerId,
      invoiceType: "INVOICE",
      status: { notIn: ["DRAFT", "VOIDED"] },
      documentStatus: { notIn: ["DRAFT", "VOIDED"] },
    },
    include: {
      customer: { select: { id: true, nameAr: true, phone: true } },
      items: true,
    },
  });
  if (!inv) {
    throw new Error(
      "INVOICE_NOT_OWNED_BY_CLIENT: الفاتورة غير موجودة أو غير مصرح بتقديم طلب عليها."
    );
  }

  const unitIds = Array.from(
    new Set(inv.items.map((l) => l.unitId).filter((u): u is string => Boolean(u)))
  );
  const itemIds = Array.from(
    new Set(inv.items.map((l) => l.itemId).filter((id): id is string => Boolean(id)))
  );
  const [uomRows, itemMetaRows] = await Promise.all([
    unitIds.length > 0
      ? prisma.unitOfMeasure.findMany({
          where: { id: { in: unitIds } },
          select: { id: true, code: true, nameAr: true },
        })
      : Promise.resolve([]),
    itemIds.length > 0
      ? prisma.inventoryItem.findMany({
          where: { id: { in: itemIds } },
          select: {
            id: true,
            baseUnit: { select: { code: true, nameAr: true } },
            conversions: {
              where: { isActive: true },
              select: {
                unitId: true,
                unitCode: true,
                unitName: true,
                factorToBase: true,
                multiplierToBase: true,
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);
  const uomById = new Map(uomRows.map((u) => [u.id, u]));
  const itemById = new Map(itemMetaRows.map((it) => [it.id, it]));

  const resolvedInvLines = inv.items.map((l) => {
    const itMeta = l.itemId ? itemById.get(l.itemId) : undefined;
    const uomMeta = l.unitId ? uomById.get(l.unitId) : undefined;
    const conv = itMeta?.conversions.find((c) => l.unitId && c.unitId === l.unitId);
    const factor = conv
      ? Math.max(0.0001, Number(conv.multiplierToBase || conv.factorToBase || 1))
      : 1;
    return {
      id: l.id,
      itemId: l.itemId ?? null,
      description: l.description,
      unitId: l.unitId ?? null,
      unitCode: String(
        conv?.unitCode || uomMeta?.code || itMeta?.baseUnit?.code || "PIECE"
      ).toUpperCase(),
      unitLabel: conv?.unitName || uomMeta?.nameAr || itMeta?.baseUnit?.nameAr || "حبة",
      factorToBase: factor,
      quantity: round4Decimal(Number(l.quantity || 0)),
      unitPrice: round2Decimal(Number(l.unitPrice || 0)),
    };
  });

  const reqType = normalizeAfterSaleRequestType(params.requestType);
  let selectedLines: AfterSaleRequestedLine[] = [];
  if (reqType === "PARTIAL_RETURN" || reqType === "EDIT_INVOICE") {
    const reqLineMap = new Map<string, number>();
    for (const rl of params.requestedLines || []) {
      const key = String(rl.invoiceItemId || "").trim();
      const qty = round4Decimal(Number(rl.quantity) || 0);
      if (key && qty > 0) reqLineMap.set(key, qty);
    }
    for (const line of resolvedInvLines) {
      const wantedQty = reqLineMap.get(line.id);
      if (wantedQty && wantedQty > 0) {
        selectedLines.push({
          invoiceItemId: line.id,
          itemId: line.itemId,
          description: line.description,
          unitId: line.unitId,
          unitCode: line.unitCode,
          unitLabel: line.unitLabel,
          factorToBase: line.factorToBase,
          quantity: reqType === "PARTIAL_RETURN" ? Math.min(line.quantity, wantedQty) : wantedQty,
          unitPrice: line.unitPrice,
        });
      }
    }
    // If client portal UI sent PARTIAL_RETURN without explicit line selection, default to all lines capped to 1..qty or reject cleanly
    if (reqType === "PARTIAL_RETURN" && selectedLines.length === 0) {
      throw new Error("RETURN_LINES_REQUIRED: يرجى تحديد صنف واحد على الأقل للمرتجع الجزئي.");
    }
  } else {
    selectedLines = resolvedInvLines.map((line) => ({
      invoiceItemId: line.id,
      itemId: line.itemId,
      description: line.description,
      unitId: line.unitId,
      unitCode: line.unitCode,
      unitLabel: line.unitLabel,
      factorToBase: line.factorToBase,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
    }));
  }

  return prisma.$transaction(async (tx) => {
    const dateCompact = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const requestNumber = `ASR-${dateCompact}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const estimatedVal = round2Decimal(
      selectedLines.reduce((s, l) => dAdd(s, dMul(l.quantity, l.unitPrice, 4), 4), 0)
    );

    const meta: AfterSaleRequestMetadata = {
      __kind: AFTER_SALE_META_KIND,
      requestType: reqType,
      requestStatus: "PENDING_STAFF_APPROVAL",
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber,
      customerName: inv.customer?.nameAr || params.clientDisplayName,
      customerPhone: inv.customer?.phone || String(params.clientPhone || ""),
      currency: inv.currency || "YER",
      invoiceTotal: round2Decimal(Number(inv.totalAmount || 0)),
      invoicePaid: round2Decimal(Number(inv.paidAmount || 0)),
      reason: cleanReason,
      customerNote: String(params.customerNote || "").trim(),
      sourceChannel: "CLIENT_PORTAL",
      deviceId: null,
      deviceLabel: "بوابة العملاء الإلكترونية",
      requestedLines: selectedLines,
      reviewedByName: null,
      reviewedAt: null,
      reviewNotes: null,
      executedDocumentNumber: null,
      executedRefundAmount: 0,
    };

    const created = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: params.tenantSlug,
        requestNumber,
        clientAccountId: params.clientAccountId,
        customerId: inv.customerId,
        linkedInvoiceId: inv.id,
        status: "PENDING_REVIEW",
        pickupType: "BRANCH",
        pickupLocation: "طلب ما بعد البيع — بوابة العملاء الإلكترونية",
        pickupNotes: cleanReason,
        customDataJson: JSON.stringify(meta),
        sectorType: "COMMERCIAL",
        submissionType: "portal_after_sale_request",
        fulfillmentPreference: "branch_pickup",
        lifecycleStatus: "submitted",
        totalEstimated: estimatedVal,
        totalConfirmed: estimatedVal,
        submittedAt: new Date(),
        currency: inv.currency || "YER",
      },
    });

    await appendAuditLogTx(tx, {
      userId: null,
      userRole: "CLIENT_PORTAL",
      userDisplay: `عميل البوابة: ${params.clientDisplayName}`,
      actionType: "AFTER_SALE_REQUEST_SUBMITTED",
      entityReference: `${requestNumber} -> ${inv.invoiceNumber}`,
      details: `[tenant:${params.tenantSlug}] [source:CLIENT_PORTAL] طلب ما بعد البيع (${reqType}) على الفاتورة ${inv.invoiceNumber} من بوابة العملاء — السبب: ${cleanReason} (بانتظار اعتماد الموظف، بدون أي تعديل مباشر)`,
    });

    return {
      id: created.id,
      requestNumber: created.requestNumber,
      tenantSlug: created.tenantSlug,
      ...meta,
      createdAt: created.createdAt.toISOString(),
    };
  });
}

/**
 * Lists ONLY the authenticated portal client's own after-sale requests (zero cost/margin leakage).
 */
export async function listClientPortalAfterSaleRequests(params: {
  tenantSlug: string;
  clientAccountId: string;
  customerId: string | null;
}): Promise<AfterSaleRequestView[]> {
  const rows = await prisma.clientGoodsRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      customDataJson: { contains: AFTER_SALE_META_KIND },
      OR: [
        { clientAccountId: params.clientAccountId },
        ...(params.customerId ? [{ customerId: params.customerId }] : []),
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  const out: AfterSaleRequestView[] = [];
  for (const r of rows) {
    const meta = parseAfterSaleMeta(r.customDataJson);
    if (!meta) continue;
    out.push({
      id: r.id,
      requestNumber: r.requestNumber,
      tenantSlug: r.tenantSlug,
      ...meta,
      createdAt: r.createdAt.toISOString(),
    });
  }
  return out;
}

/**
 * Loads safe line items for a portal client's own invoice (zero internal cost/COGS/margin leakage).
 */
export async function getClientPortalInvoiceLines(params: {
  tenantSlug: string;
  customerId: string | null;
  invoiceId: string;
}): Promise<KioskSafeInvoiceLookupView | null> {
  if (!params.customerId || !params.invoiceId) return null;
  const inv = await prisma.salesInvoice.findFirst({
    where: {
      id: params.invoiceId,
      tenantSlug: params.tenantSlug,
      customerId: params.customerId,
      invoiceType: "INVOICE",
      status: { notIn: ["DRAFT", "VOIDED"] },
      documentStatus: { notIn: ["DRAFT", "VOIDED"] },
    },
    select: {
      id: true,
      invoiceNumber: true,
      date: true,
      currency: true,
      status: true,
      totalAmount: true,
      paidAmount: true,
      balanceDue: true,
      customer: { select: { nameAr: true } },
      items: {
        select: {
          id: true,
          itemId: true,
          description: true,
          unitId: true,
          quantity: true,
          unitPrice: true,
          totalAmount: true,
        },
      },
    },
  });
  if (!inv) return null;
  const unitIds = Array.from(
    new Set(inv.items.map((l) => l.unitId).filter((u): u is string => Boolean(u)))
  );
  const uomRows =
    unitIds.length > 0
      ? await prisma.unitOfMeasure.findMany({
          where: { id: { in: unitIds } },
          select: { id: true, code: true, nameAr: true },
        })
      : [];
  const uomById = new Map(uomRows.map((u) => [u.id, u]));

  return {
    invoiceId: inv.id,
    invoiceNumber: inv.invoiceNumber,
    date: inv.date.toISOString().slice(0, 10),
    currency: inv.currency || "YER",
    status: inv.status,
    customerName: inv.customer?.nameAr || "عميل",
    totalAmount: round2Decimal(Number(inv.totalAmount || 0)),
    paidAmount: round2Decimal(Number(inv.paidAmount || 0)),
    balanceDue: round2Decimal(Number(inv.balanceDue || 0)),
    lines: inv.items.map((l) => {
      const uom = l.unitId ? uomById.get(l.unitId) : undefined;
      return {
        id: l.id,
        itemId: l.itemId ?? null,
        description: l.description,
        unitId: l.unitId ?? null,
        unitCode: String(uom?.code || "PIECE").toUpperCase(),
        unitLabel: uom?.nameAr || "حبة",
        factorToBase: 1,
        quantity: round4Decimal(Number(l.quantity || 0)),
        unitPrice: round2Decimal(Number(l.unitPrice || 0)),
        lineTotal: round2Decimal(Number(l.totalAmount || 0)),
      };
    }),
  };
}

/**
 * Staff After-Sale Control Plane data snapshot:
 * - Pending/reviewed customer after-sale requests
 * - Active tenant DRAFT invoices (for direct edit / hard delete releasing soft holds)
 * - Recent posted/paid/partially-paid invoices ready for controlled partial return, full void, or edit (reverse + re-issue)
 */
export async function listAfterSaleControlData(params: {
  tenantSlug: string;
}): Promise<{
  requests: AfterSaleRequestView[];
  drafts: DirectSalesDraftSummary[];
  postedInvoices: StaffPostedInvoiceControlView[];
}> {
  const [reqRows, draftsRes, invRows] = await Promise.all([
    prisma.clientGoodsRequest.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        customDataJson: { contains: AFTER_SALE_META_KIND },
      },
      orderBy: { createdAt: "desc" },
      take: 80,
    }),
    listDraftSalesInvoices({ tenantSlug: params.tenantSlug }),
    prisma.salesInvoice.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        invoiceType: "INVOICE",
        status: { notIn: ["DRAFT"] },
        documentStatus: { notIn: ["DRAFT"] },
      },
      include: {
        customer: { select: { id: true, nameAr: true, phone: true } },
        items: true,
      },
      orderBy: { createdAt: "desc" },
      take: 60,
    }),
  ]);

  const allUnitIds = Array.from(
    new Set(
      invRows
        .flatMap((i) => i.items.map((l) => l.unitId))
        .filter((u): u is string => Boolean(u))
    )
  );
  const allItemIds = Array.from(
    new Set(
      invRows
        .flatMap((i) => i.items.map((l) => l.itemId))
        .filter((id): id is string => Boolean(id))
    )
  );
  const [uomRows, itemMetaRows] = await Promise.all([
    allUnitIds.length > 0
      ? prisma.unitOfMeasure.findMany({
          where: { id: { in: allUnitIds } },
          select: { id: true, code: true, nameAr: true },
        })
      : Promise.resolve([]),
    allItemIds.length > 0
      ? prisma.inventoryItem.findMany({
          where: { id: { in: allItemIds } },
          select: {
            id: true,
            baseUnit: { select: { code: true, nameAr: true } },
            conversions: {
              where: { isActive: true },
              select: {
                unitId: true,
                unitCode: true,
                unitName: true,
                factorToBase: true,
                multiplierToBase: true,
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);
  const uomById = new Map(uomRows.map((u) => [u.id, u]));
  const itemById = new Map(itemMetaRows.map((it) => [it.id, it]));

  const requests: AfterSaleRequestView[] = [];
  for (const r of reqRows) {
    const meta = parseAfterSaleMeta(r.customDataJson);
    if (!meta) continue;
    requests.push({
      id: r.id,
      requestNumber: r.requestNumber,
      tenantSlug: r.tenantSlug,
      ...meta,
      createdAt: r.createdAt.toISOString(),
    });
  }

  const postedInvoices: StaffPostedInvoiceControlView[] = invRows.map((inv) => {
    let amendmentSummary: string | null = null;
    if (inv.allocationsJson) {
      try {
        const parsed = JSON.parse(inv.allocationsJson) as {
          __kind?: string;
          amendedFromInvoiceNumber?: string;
        };
        if (parsed?.__kind === INVOICE_AMENDMENT_META_KIND && parsed.amendedFromInvoiceNumber) {
          amendmentSummary = `تعديل للفاتورة ${parsed.amendedFromInvoiceNumber}`;
        }
      } catch {
        // ignore non-amendment allocationsJson
      }
    }
    return {
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      date: inv.date.toISOString().slice(0, 10),
      currency: inv.currency || "YER",
      status: inv.status,
      documentStatus: inv.documentStatus,
      invoiceType: inv.invoiceType,
      customerId: inv.customerId,
      customerName: inv.customer?.nameAr || "عميل",
      customerPhone: inv.customer?.phone || "",
      totalAmount: round2Decimal(Number(inv.totalAmount || 0)),
      paidAmount: round2Decimal(Number(inv.paidAmount || 0)),
      balanceDue: round2Decimal(Number(inv.balanceDue || 0)),
      qrVerificationHash: inv.qrVerificationHash ?? null,
      originalInvoiceId: inv.originalInvoiceId ?? null,
      amendmentSummary,
      notes: inv.notes || "",
      lines: inv.items.map((l) => {
        const itMeta = l.itemId ? itemById.get(l.itemId) : undefined;
        const uomMeta = l.unitId ? uomById.get(l.unitId) : undefined;
        const conv = itMeta?.conversions.find((c) => l.unitId && c.unitId === l.unitId);
        const factor = conv
          ? Math.max(0.0001, Number(conv.multiplierToBase || conv.factorToBase || 1))
          : 1;
        return {
          id: l.id,
          itemId: l.itemId ?? null,
          warehouseId: l.warehouseId ?? null,
          description: l.description,
          unitId: l.unitId ?? null,
          unitCode: String(
            conv?.unitCode || uomMeta?.code || itMeta?.baseUnit?.code || "PIECE"
          ).toUpperCase(),
          unitLabel: conv?.unitName || uomMeta?.nameAr || itMeta?.baseUnit?.nameAr || "حبة",
          factorToBase: factor,
          quantity: round4Decimal(Number(l.quantity || 0)),
          unitPrice: round2Decimal(Number(l.unitPrice || 0)),
          lineTotal: round2Decimal(Number(l.totalAmount || 0)),
        };
      }),
    };
  });

  return { requests, drafts: draftsRes.drafts, postedInvoices };
}

/**
 * Staff rejects a customer After-Sale request (zero GL/stock/treasury mutation; logged in ImmutableAuditLog).
 */
export async function rejectAfterSaleRequest(params: {
  tenantSlug: string;
  requestId: string;
  reason?: string;
  actor: AfterSaleActor;
}): Promise<AfterSaleRequestView> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.clientGoodsRequest.findFirst({
      where: { id: params.requestId, tenantSlug: params.tenantSlug },
    });
    if (!row) throw new Error("AFTER_SALE_REQUEST_NOT_FOUND: طلب ما بعد البيع غير موجود.");
    const meta = parseAfterSaleMeta(row.customDataJson);
    if (!meta) throw new Error("AFTER_SALE_REQUEST_NOT_FOUND");
    if (meta.requestStatus !== "PENDING_STAFF_APPROVAL") {
      throw new Error(`AFTER_SALE_ALREADY_PROCESSED: تمت معالجة الطلب مسبقاً (${meta.requestStatus}).`);
    }

    const now = new Date();
    const reviewNotes = String(params.reason || "تم رفض الطلب من قبل الموظف المختص").trim();
    const nextMeta: AfterSaleRequestMetadata = {
      ...meta,
      requestStatus: "REJECTED",
      reviewedByName: params.actor.userDisplay,
      reviewedAt: now.toISOString(),
      reviewNotes,
    };

    const updated = await tx.clientGoodsRequest.update({
      where: { id: row.id },
      data: {
        status: "CANCELLED",
        lifecycleStatus: "cancelled",
        staffNotes: reviewNotes,
        reviewedById: params.actor.userId ?? null,
        reviewedByName: params.actor.userDisplay,
        reviewedAt: now,
        customDataJson: JSON.stringify(nextMeta),
      },
    });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "AFTER_SALE_REQUEST_REJECTED",
      entityReference: `${row.requestNumber} -> ${meta.invoiceNumber}`,
      details: `[tenant:${params.tenantSlug}] رفض طلب ما بعد البيع (${meta.requestType}) على الفاتورة ${meta.invoiceNumber} — السبب: ${reviewNotes}`,
    });

    return {
      id: updated.id,
      requestNumber: updated.requestNumber,
      tenantSlug: updated.tenantSlug,
      ...nextMeta,
      createdAt: updated.createdAt.toISOString(),
    };
  });
}

async function markAfterSaleRequestExecutedTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    requestId?: string | null;
    actor: AfterSaleActor;
    executedDocumentNumber: string;
    executedRefundAmount: number;
    reviewNotes: string;
  }
) {
  if (!params.requestId) return;
  const row = await tx.clientGoodsRequest.findFirst({
    where: { id: params.requestId, tenantSlug: params.tenantSlug },
  });
  if (!row) return;
  const meta = parseAfterSaleMeta(row.customDataJson);
  if (!meta) return;
  const now = new Date();
  const nextMeta: AfterSaleRequestMetadata = {
    ...meta,
    requestStatus: "APPROVED_EXECUTED",
    reviewedByName: params.actor.userDisplay,
    reviewedAt: now.toISOString(),
    reviewNotes: params.reviewNotes,
    executedDocumentNumber: params.executedDocumentNumber,
    executedRefundAmount: round2Decimal(params.executedRefundAmount),
  };
  const claimed = await tx.clientGoodsRequest.updateMany({
    where: {
      id: row.id,
      tenantSlug: params.tenantSlug,
      status: { notIn: ["COMPLETED", "CANCELLED"] },
    },
    data: {
      status: "COMPLETED",
      lifecycleStatus: "delivered",
      staffNotes: params.reviewNotes,
      reviewedById: params.actor.userId ?? null,
      reviewedByName: params.actor.userDisplay,
      reviewedAt: now,
      customDataJson: JSON.stringify(nextMeta),
    },
  });
  if (claimed.count === 0) {
    throw new Error("AFTER_SALE_ALREADY_PROCESSED: تمت معالجة الطلب مسبقاً.");
  }
}

export function computePartialReturnRefundSettlement(input: {
  totalAmount: number;
  refreshedPaidAmount: number;
  creditNoteUnappliedAmount: number;
  actualRefund: number;
}): {
  unappliedSettledByRefund: number;
  nextCreditNoteUnapplied: number;
  refundReducingOrigPaid: number;
  nextPaid: number;
  nextDue: number;
  nextStatus: "PAID" | "PARTIALLY_PAID" | "POSTED";
} {
  const cnUnapplied = Math.max(0, round2Decimal(Number(input.creditNoteUnappliedAmount || 0)));
  const refund = Math.max(0, round2Decimal(Number(input.actualRefund || 0)));
  const unappliedSettledByRefund = round2Decimal(Math.min(refund, cnUnapplied));
  const nextCreditNoteUnapplied = Math.max(
    0,
    round2Decimal(dSub(cnUnapplied, unappliedSettledByRefund, 2))
  );
  const refundReducingOrigPaid = Math.max(
    0,
    round2Decimal(dSub(refund, unappliedSettledByRefund, 2))
  );
  const nextPaid = Math.max(
    0,
    round2Decimal(dSub(Number(input.refreshedPaidAmount || 0), refundReducingOrigPaid, 2))
  );
  const nextDue = Math.max(
    0,
    round2Decimal(dSub(Number(input.totalAmount || 0), nextPaid, 2))
  );
  const nextStatus: "PAID" | "PARTIALLY_PAID" | "POSTED" =
    nextDue <= 0.005 ? "PAID" : nextPaid > 0.005 ? "PARTIALLY_PAID" : "POSTED";
  return {
    unappliedSettledByRefund,
    nextCreditNoteUnapplied,
    refundReducingOrigPaid,
    nextPaid,
    nextDue,
    nextStatus,
  };
}

/**
 * Staff Action 1: Partial Return & Optional Cash Refund on a Posted Invoice.
 * - Issues a canonical `CREDIT_NOTE` via `postSalesInvoice` (restores stock via `RETURN_IN` + posts balanced `DR Inventory / CR COGS` + `DR Revenue / CR AR`).
 * - If `refundCashAmount > 0` (against an already-paid invoice), posts a balanced cash refund `JournalEntry` (`DR Customer AR / CR Treasury GL`) and reconciles `TreasuryAccount.balance` via `syncTreasuryBalancesFromGlTx`.
 * - Logs `AFTER_SALE_PARTIAL_RETURN_EXECUTED` to `ImmutableAuditLog`.
 */
export async function executePartialReturnAndRefund(params: {
  tenantSlug: string;
  invoiceId: string;
  requestId?: string | null;
  reason: string;
  date?: string;
  treasuryAccountId?: string | null;
  refundCashAmount?: number;
  items: Array<{
    invoiceItemId?: string | null;
    itemId?: string | null;
    description: string;
    unitId?: string | null;
    unitCode?: string | null;
    unitLabel?: string | null;
    factorToBase?: number;
    quantity: number;
    unitPrice: number;
    warehouseId?: string | null;
  }>;
  actor: AfterSaleActor;
}) {
  const cleanReason = String(params.reason || "مرتجع جزئي معتمد").trim();
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new Error("RETURN_LINES_REQUIRED: يجب تحديد صنف واحد على الأقل للمرتجع الجزئي.");
  }

  return prisma.$transaction(async (tx) => {
    if (!isSqliteRuntime() && typeof tx.$queryRawUnsafe === "function") {
      await tx.$queryRawUnsafe(
        'SELECT "id" FROM "SalesInvoice" WHERE "id" = $1 FOR UPDATE',
        params.invoiceId
      );
      if (params.requestId) {
        await tx.$queryRawUnsafe(
          'SELECT "id" FROM "ClientGoodsRequest" WHERE "id" = $1 FOR UPDATE',
          params.requestId
        );
      }
    }

    if (params.requestId) {
      const reqRow = await tx.clientGoodsRequest.findFirst({
        where: { id: params.requestId, tenantSlug: params.tenantSlug },
      });
      if (!reqRow) {
        throw new Error("AFTER_SALE_REQUEST_NOT_FOUND: طلب ما بعد البيع غير موجود.");
      }
      const reqMeta = parseAfterSaleMeta(reqRow.customDataJson);
      if (!reqMeta) {
        throw new Error("AFTER_SALE_REQUEST_NOT_FOUND: طلب ما بعد البيع غير موجود.");
      }
      if (
        reqRow.status === "COMPLETED" ||
        reqRow.status === "CANCELLED" ||
        reqMeta.requestStatus !== "PENDING_STAFF_APPROVAL"
      ) {
        throw new Error(
          `AFTER_SALE_ALREADY_PROCESSED: تمت معالجة الطلب مسبقاً (${reqMeta.requestStatus}).`
        );
      }
      if (reqMeta.invoiceId && reqMeta.invoiceId !== params.invoiceId) {
        throw new Error("AFTER_SALE_INVOICE_MISMATCH: الطلب لا يطابق الفاتورة المحددة.");
      }
    }

    const orig = await tx.salesInvoice.findFirst({
      where: { id: params.invoiceId, tenantSlug: params.tenantSlug },
      include: {
        customer: { select: { id: true, nameAr: true, accountId: true } },
        items: true,
      },
    });
    if (!orig) throw new Error("INVOICE_NOT_FOUND: الفاتورة غير موجودة.");
    if (orig.status === "DRAFT" || orig.documentStatus === "DRAFT") {
      throw new Error("INVOICE_IS_DRAFT: هذه مسودة ويمكن تعديلها أو حذفها مباشرة.");
    }
    if (orig.status === "VOIDED" || orig.documentStatus === "VOIDED") {
      throw new Error("INVOICE_ALREADY_VOIDED: الفاتورة ملغاة مسبقاً.");
    }
    if (orig.invoiceType === "CREDIT_NOTE") {
      throw new Error("INVALID_TARGET_CREDIT_NOTE: لا يمكن إصدار مرتجع على إشعار دائن.");
    }

    const opDateStr = (params.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const opDate = new Date(`${opDateStr}T10:00:00Z`);
    await assertCommercialPostingDateOpenTx(tx, opDate);

    // Prepare return items anchored to original invoice lines where possible
    const origItemById = new Map(orig.items.map((l) => [l.id, l]));
    const returnItems = params.items
      .map((l) => {
        const origLine = l.invoiceItemId ? origItemById.get(l.invoiceItemId) : undefined;
        const qty = round4Decimal(Number(l.quantity) || 0);
        if (origLine && qty > round4Decimal(Number(origLine.quantity || 0)) + 0.0001) {
          throw new Error(
            "RETURN_EXCEEDS_INVOICE: كمية المرتجع تتجاوز الكمية الأصلية للصنف."
          );
        }
        const unitPrice = round2Decimal(
          l.unitPrice !== undefined ? Number(l.unitPrice) : Number(origLine?.unitPrice || 0)
        );
        return {
          itemId: l.itemId ?? origLine?.itemId ?? null,
          description: String(l.description || origLine?.description || "صنف مرتجع").trim(),
          quantity: qty,
          unitId: l.unitId ?? origLine?.unitId ?? null,
          unitCode: l.unitCode ?? undefined,
          unitLabel: l.unitLabel ?? undefined,
          factorToBase: l.factorToBase && l.factorToBase > 0 ? l.factorToBase : undefined,
          unitPrice,
          warehouseId: l.warehouseId ?? origLine?.warehouseId ?? null,
        };
      })
      .filter((l) => l.quantity > 0);

    if (returnItems.length === 0) {
      throw new Error("RETURN_LINES_REQUIRED: كمية المرتجع يجب أن تكون أكبر من صفر.");
    }

    const returnTotal = round2Decimal(
      returnItems.reduce((s, l) => dAdd(s, dMul(l.quantity, l.unitPrice, 4), 4), 0)
    );
    const origTotal = round2Decimal(Number(orig.totalAmount || 0));
    const priorCreditNotes = await tx.salesInvoice.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        originalInvoiceId: orig.id,
        invoiceType: "CREDIT_NOTE",
        status: { not: "VOIDED" },
        documentStatus: { not: "VOIDED" },
      },
      select: { totalAmount: true, unappliedAmount: true },
    });
    const priorReturnedTotal = round2Decimal(
      priorCreditNotes.reduce((s, cn) => dAdd(s, Number(cn.totalAmount || 0), 2), 0)
    );
    if (dAdd(priorReturnedTotal, returnTotal, 2) > origTotal + 0.01) {
      throw new Error(
        `RETURN_EXCEEDS_INVOICE: إجمالي المرتجعات (${dAdd(priorReturnedTotal, returnTotal, 2)}) يتجاوز إجمالي الفاتورة (${origTotal}).`
      );
    }

    const priorSettledByCreditNotes = round2Decimal(
      priorCreditNotes.reduce(
        (s, cn) =>
          dAdd(
            s,
            Math.max(0, dSub(Number(cn.totalAmount || 0), Number(cn.unappliedAmount || 0), 2)),
            2
          ),
        0
      )
    );
    const origPaidBeforeReturn = round2Decimal(Number(orig.paidAmount || 0));
    const netCashRefundable = Math.max(
      0,
      round2Decimal(dSub(origPaidBeforeReturn, priorSettledByCreditNotes, 2))
    );

    // 1) Post canonical Sales CREDIT_NOTE -> restores stock via RETURN_IN + DR Inventory / CR COGS + DR Revenue / CR AR
    const cnRes = await postSalesInvoice({
      tx,
      customerId: orig.customerId,
      invoiceType: "CREDIT_NOTE",
      originalInvoiceId: orig.id,
      items: returnItems,
      amount: returnTotal,
      currency: orig.currency || "YER",
      date: opDate,
      notes: `إشعار دائن ومرتجع جزئي للفاتورة ${orig.invoiceNumber} — ${cleanReason}`,
      createdById: params.actor.userId ?? undefined,
      skipApprovalCheck: true,
      tenantSlug: params.tenantSlug,
    });

    // 2) Optional cash refund from TreasuryAccount for paid portion (balanced DR Customer AR / CR Treasury GL)
    const wantedRefund =
      params.refundCashAmount !== undefined
        ? Math.max(0, round2Decimal(Number(params.refundCashAmount) || 0))
        : Math.min(returnTotal, netCashRefundable);
    const actualRefund = round2Decimal(Math.min(wantedRefund, returnTotal, netCashRefundable));
    let refundJournalEntryId: string | null = null;

    if (actualRefund > 0.005) {
      const treasury =
        (params.treasuryAccountId
          ? await tx.treasuryAccount.findUnique({ where: { id: params.treasuryAccountId } })
          : null) || (await tx.treasuryAccount.findFirst({ orderBy: { code: "asc" } }));
      if (!treasury?.accountId) {
        throw new Error("TREASURY_GL_MISSING: لم يتم العثور على حساب خزينة صالح لرد المبلغ النقدي.");
      }

      const curr = (orig.currency || "YER").toUpperCase();
      const rate = curr === "YER" ? 1 : await getExchangeRateToYER(tx, curr, opDate);
      const refundJe = await postJournalEntry({
        tx,
        date: opDate,
        reference: `REFUND-${cnRes.invoice.invoiceNumber}`,
        narrationAr: `رد مبلغ نقدي للعميل (${orig.customer.nameAr}) عن مرتجع جزئي ${cnRes.invoice.invoiceNumber} / ${orig.invoiceNumber}`,
        narrationEn: `Cash Refund for Sales Credit Note ${cnRes.invoice.invoiceNumber}`,
        sourceType: "CUSTOMER_RECEIPT",
        sourceId: cnRes.invoice.id,
        skipApprovalCheck: true,
        createdById: params.actor.userId ?? undefined,
        lines: [
          {
            accountId: orig.customer.accountId,
            debit: actualRefund,
            currency: curr,
            exchangeRate: rate,
            memo: `تسوية رصيد العميل عند رد النقد (${cnRes.invoice.invoiceNumber})`,
          },
          {
            accountId: treasury.accountId,
            credit: actualRefund,
            currency: curr,
            exchangeRate: rate,
            memo: `صرف نقدي مسترد للعميل عن فاتورة ${orig.invoiceNumber}`,
          },
        ],
      });
      refundJournalEntryId = refundJe.id;

      // Update original invoice paid/balance cleanly after cash refund (single-counted against CREDIT_NOTE)
      const refreshedOrig = await tx.salesInvoice.findUniqueOrThrow({ where: { id: orig.id } });
      const settlement = computePartialReturnRefundSettlement({
        totalAmount: Number(refreshedOrig.totalAmount || 0),
        refreshedPaidAmount: Number(refreshedOrig.paidAmount || 0),
        creditNoteUnappliedAmount: Number(cnRes.invoice.unappliedAmount || 0),
        actualRefund,
      });

      if (settlement.unappliedSettledByRefund > 0.005) {
        await tx.salesInvoice.update({
          where: { id: cnRes.invoice.id },
          data: { unappliedAmount: settlement.nextCreditNoteUnapplied },
        });
      }

      await tx.salesInvoice.update({
        where: { id: orig.id },
        data: {
          paidAmount: settlement.nextPaid,
          balanceDue: settlement.nextDue,
          status: settlement.nextStatus,
        },
      });

      await syncTreasuryBalancesFromGlTx(tx);
    }

    await syncPublishedCatalogStockTx(tx).catch(() => null);

    await markAfterSaleRequestExecutedTx(tx, {
      tenantSlug: params.tenantSlug,
      requestId: params.requestId,
      actor: params.actor,
      executedDocumentNumber: cnRes.invoice.invoiceNumber,
      executedRefundAmount: actualRefund,
      reviewNotes: `تم اعتماد وتنفيذ المرتجع الجزئي (${cnRes.invoice.invoiceNumber}) — استرداد نقدي: ${actualRefund}`,
    });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "AFTER_SALE_PARTIAL_RETURN_EXECUTED",
      entityReference: `${cnRes.invoice.invoiceNumber} -> ${orig.invoiceNumber}`,
      details: `[tenant:${params.tenantSlug}] تنفيذ مرتجع جزئي (${cnRes.invoice.invoiceNumber}) على الفاتورة ${orig.invoiceNumber} بقيمة ${returnTotal} ${orig.currency} (رد نقدي: ${actualRefund}) — السبب: ${cleanReason}`,
    });

    return {
      creditNote: {
        id: cnRes.invoice.id,
        invoiceNumber: cnRes.invoice.invoiceNumber,
        totalAmount: returnTotal,
        hasCogsReversal: Boolean(cnRes.cogsJournalEntryId || cnRes.journalEntry?.id),
      },
      refundCashAmount: actualRefund,
      refundJournalEntryId,
    };
  });
}

/**
 * Internal atomic full-reversal helper shared by Full Refund/Void AND Edit Posted Invoice (Reverse + Re-Issue).
 * NEVER hard-deletes posted JournalEntry rows — creates balanced reversing entries, voids linked ReceiptVouchers,
 * restores stock (`RETURN_IN`), releases outbound reservations, and reconciles `TreasuryAccount.balance`.
 */
async function reversePostedSalesInvoiceAtomicallyTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    invoiceId: string;
    reason: string;
    date: Date;
    actor: AfterSaleActor;
  }
) {
  const orig = await tx.salesInvoice.findFirst({
    where: { id: params.invoiceId, tenantSlug: params.tenantSlug },
    include: {
      customer: { select: { id: true, nameAr: true, phone: true, accountId: true } },
      items: true,
    },
  });
  if (!orig) throw new Error("INVOICE_NOT_FOUND: الفاتورة غير موجودة.");
  if (orig.status === "DRAFT" || orig.documentStatus === "DRAFT") {
    throw new Error("INVOICE_IS_DRAFT: هذه مسودة ويمكن حذفها مباشرة.");
  }
  if (orig.status === "VOIDED" || orig.documentStatus === "VOIDED") {
    throw new Error("INVOICE_ALREADY_VOIDED: الفاتورة ملغاة مسبقاً.");
  }
  if (orig.invoiceType === "CREDIT_NOTE") {
    throw new Error("INVALID_TARGET_CREDIT_NOTE: لا يمكن إلغاء إشعار دائن من مسار الفواتير.");
  }

  await assertCommercialPostingDateOpenTx(tx, orig.date);
  await assertCommercialPostingDateOpenTx(tx, params.date);

  // Prevent double stock restoration if active partial Credit Notes already exist on this invoice
  const activeCreditNotes = await tx.salesInvoice.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      originalInvoiceId: orig.id,
      invoiceType: "CREDIT_NOTE",
      status: { not: "VOIDED" },
      documentStatus: { not: "VOIDED" },
    },
    select: { invoiceNumber: true },
  });
  if (activeCreditNotes.length > 0) {
    throw new Error(
      `ACTIVE_CREDIT_NOTE_EXISTS: يوجد إشعار دائن نشط (${activeCreditNotes[0].invoiceNumber}) على هذه الفاتورة — يرجى استخدام مرتجع جزئي للكمية المتبقية بدلاً من الإلغاء الكامل.`
    );
  }

  // 1) Find and atomically reverse ALL active ReceiptVouchers linked to this invoice (Treasury + AR reversal)
  const activeReceipts = await tx.receiptVoucher.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      documentStatus: { not: "VOIDED" },
    },
  });
  const linkedReceipts = activeReceipts.filter(
    (rcp) =>
      rcp.invoiceId === orig.id ||
      parseAllocationsJson<InvoiceAllocationEntry>(rcp.allocationsJson).some(
        (a) => a.invoiceId === orig.id
      )
  );

  let reversedReceiptsTotal = 0;
  const reversedReceiptNumbers: string[] = [];
  for (const rcp of linkedReceipts) {
    await voidOrReverseSubledgerJeTx(tx, {
      journalEntryId: rcp.journalEntryId,
      targetType: "ReceiptVoucher",
      targetId: rcp.id,
      createdById: params.actor.userId,
      reason: `عكس سند القبض ${rcp.voucherNumber} عند إلغاء/استرداد الفاتورة ${orig.invoiceNumber} — ${params.reason}`,
    });
    await tx.receiptVoucher.update({
      where: { id: rcp.id },
      data: { documentStatus: "VOIDED" },
    });
    reversedReceiptsTotal = dAdd(reversedReceiptsTotal, Number(rcp.amount || 0), 2);
    reversedReceiptNumbers.push(rcp.voucherNumber);
  }

  // 2) Reverse SalesInvoice revenue JE + COGS JE (preserving every original posted JournalEntry row!)
  await voidOrReverseSubledgerJeTx(tx, {
    journalEntryId: orig.journalEntryId,
    targetType: "SalesInvoice",
    targetId: orig.id,
    createdById: params.actor.userId,
    reason: `عكس قيد الفاتورة ${orig.invoiceNumber} — ${params.reason}`,
  });

  if (orig.cogsJournalEntryId) {
    await voidOrReverseSubledgerJeTx(tx, {
      journalEntryId: orig.cogsJournalEntryId,
      targetType: "SalesInvoice",
      targetId: orig.id,
      createdById: params.actor.userId,
      reason: `عكس قيد تكلفة البضاعة المباعة للفاتورة ${orig.invoiceNumber} — ${params.reason}`,
    });
  }

  // 3) Restore stock layers (RETURN_IN) + release any queued outbound reservations
  const stockRestore = await reverseSalesInvoiceStockTx(tx, {
    invoiceNumber: orig.invoiceNumber,
    createdById: params.actor.userId ?? undefined,
    reason: `استرداد مخزون عند إلغاء الفاتورة ${orig.invoiceNumber} — ${params.reason}`,
  });

  const queuedOutbounds = await tx.commercialOutboundOrder.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      requestId: orig.id,
      status: { in: ["pending_pick", "picking"] },
    },
  });
  for (const out of queuedOutbounds) {
    let outLines: Array<{ itemId?: string; warehouseId?: string; requestedBaseQty?: number }> = [];
    try {
      outLines = JSON.parse(out.linesJson || "[]");
    } catch {
      outLines = [];
    }
    for (const ol of outLines) {
      if (ol.itemId && Number(ol.requestedBaseQty || 0) > 0) {
        await releaseReservationBucketTx(tx, {
          tenantSlug: params.tenantSlug,
          itemId: ol.itemId,
          warehouseId: ol.warehouseId || out.warehouseId,
          qtyBase: Number(ol.requestedBaseQty),
          referenceId: out.outboundNumber,
          actor: {
            userId: params.actor.userId ?? null,
            userRole: params.actor.userRole,
            userDisplay: params.actor.userDisplay,
          },
        }).catch(() => null);
      }
    }
    await tx.commercialOutboundOrder.update({
      where: { id: out.id },
      data: { status: "cancelled" },
    });
  }

  // 4) Mark SalesInvoice VOIDED (preserving row & historical FKs) and reconcile TreasuryAccount balances from GL
  await tx.salesInvoice.update({
    where: { id: orig.id },
    data: {
      status: "VOIDED",
      documentStatus: "VOIDED",
      paidAmount: 0,
      balanceDue: 0,
      notes: `${orig.notes ? `${orig.notes} | ` : ""}ملغاة/مستردة بالكامل: ${params.reason}`,
    },
  });

  await syncTreasuryBalancesFromGlTx(tx);
  await syncPublishedCatalogStockTx(tx).catch(() => null);

  return {
    orig,
    reversedReceiptsTotal: round2Decimal(reversedReceiptsTotal),
    reversedReceiptNumbers,
    restoredStockCount: stockRestore.restoredCount,
  };
}

/**
 * Staff Action 2: Full Refund / Void of a Posted Invoice.
 * Atomically reverses Revenue JE, COGS JE, linked ReceiptVouchers (Treasury), and restores stock (`RETURN_IN`),
 * with ZERO hard deletion of posted JournalEntry rows.
 */
export async function executeFullRefundAndVoid(params: {
  tenantSlug: string;
  invoiceId: string;
  requestId?: string | null;
  reason: string;
  date?: string;
  actor: AfterSaleActor;
}) {
  const cleanReason = String(params.reason || "استرداد وإلغاء كامل للفاتورة").trim();
  const opDateStr = (params.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const opDate = new Date(`${opDateStr}T10:00:00Z`);

  return prisma.$transaction(async (tx) => {
    const rev = await reversePostedSalesInvoiceAtomicallyTx(tx, {
      tenantSlug: params.tenantSlug,
      invoiceId: params.invoiceId,
      reason: cleanReason,
      date: opDate,
      actor: params.actor,
    });

    await markAfterSaleRequestExecutedTx(tx, {
      tenantSlug: params.tenantSlug,
      requestId: params.requestId,
      actor: params.actor,
      executedDocumentNumber: rev.orig.invoiceNumber,
      executedRefundAmount: rev.reversedReceiptsTotal,
      reviewNotes: `تم الإلغاء الكامل والاسترداد للفاتورة ${rev.orig.invoiceNumber} — عكس سندات قبض بقيمة ${rev.reversedReceiptsTotal}`,
    });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "AFTER_SALE_FULL_VOID_EXECUTED",
      entityReference: rev.orig.invoiceNumber,
      details: `[tenant:${params.tenantSlug}] إلغاء واسترداد كامل للفاتورة ${rev.orig.invoiceNumber} (قيمة ${Number(rev.orig.totalAmount)} ${rev.orig.currency}، عكس سندات قبض: ${rev.reversedReceiptNumbers.join(", ") || "لا يوجد"} بقيمة ${rev.reversedReceiptsTotal}، استرداد مخزون: ${rev.restoredStockCount} سطر) — السبب: ${cleanReason}`,
    });

    return {
      voidedInvoiceId: rev.orig.id,
      voidedInvoiceNumber: rev.orig.invoiceNumber,
      reversedReceiptsTotal: rev.reversedReceiptsTotal,
      reversedReceiptNumbers: rev.reversedReceiptNumbers,
      restoredStockCount: rev.restoredStockCount,
    };
  });
}

/**
 * Staff Action 3: Edit Posted Bill via Atomic Reverse + Re-Issue (linked via amendment metadata).
 * Preserves 100% immutable accounting auditability (zero silent mutation of posted JEs),
 * re-issues the amended invoice cleanly with `originalInvoiceId`, posts single canonical `ReceiptVoucher` if paid,
 * and logs `AFTER_SALE_EDIT_REISSUED` to `ImmutableAuditLog`.
 */
export async function executeEditPostedInvoice(params: {
  tenantSlug: string;
  invoiceId: string;
  requestId?: string | null;
  reason: string;
  date?: string;
  treasuryAccountId?: string | null;
  fulfillmentMode?: DirectSalesFulfillmentMode;
  creditPaid?: number;
  items: Array<{
    itemId?: string | null;
    description: string;
    unitId?: string | null;
    unitCode?: string | null;
    unitLabel?: string | null;
    factorToBase?: number;
    quantity: number;
    unitPrice: number;
    warehouseId?: string | null;
  }>;
  actor: AfterSaleActor;
}) {
  const cleanReason = String(params.reason || "تعديل فاتورة مرحلة (عكس وإعادة إصدار)").trim();
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new Error("AMENDMENT_LINES_REQUIRED: يجب إدخال صنف واحد على الأقل للفاتورة المعدّلة.");
  }

  const opDateStr = (params.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const opDate = new Date(`${opDateStr}T10:00:00Z`);

  return prisma.$transaction(async (tx) => {
    // 1) Reverse original invoice, COGS, stock, and linked receipts atomically
    const rev = await reversePostedSalesInvoiceAtomicallyTx(tx, {
      tenantSlug: params.tenantSlug,
      invoiceId: params.invoiceId,
      reason: `تعديل وإعادة إصدار: ${cleanReason}`,
      date: opDate,
      actor: params.actor,
    });

    // 2) Re-issue the amended SalesInvoice cleanly linked to originalInvoiceId
    const newItems = params.items
      .map((l) => ({
        itemId: l.itemId ?? null,
        description: String(l.description || "صنف").trim(),
        quantity: Math.max(0.01, round4Decimal(Number(l.quantity) || 0)),
        unitId: l.unitId ?? null,
        unitCode: l.unitCode ?? undefined,
        unitLabel: l.unitLabel ?? undefined,
        factorToBase: l.factorToBase && l.factorToBase > 0 ? l.factorToBase : undefined,
        unitPrice: Math.max(0, round2Decimal(Number(l.unitPrice) || 0)),
        warehouseId: l.warehouseId ?? null,
      }))
      .filter((l) => l.quantity > 0);

    const newTotal = round2Decimal(
      newItems.reduce((s, l) => dAdd(s, dMul(l.quantity, l.unitPrice, 4), 4), 0)
    );
    const desiredPaid =
      params.creditPaid !== undefined
        ? Math.max(0, Math.min(newTotal, round2Decimal(Number(params.creditPaid) || 0)))
        : Math.min(newTotal, rev.reversedReceiptsTotal);
    const treasuryId = params.treasuryAccountId || rev.orig.treasuryAccountId || "t1";

    const reissued = await postSalesInvoice({
      tx,
      customerId: rev.orig.customerId,
      originalInvoiceId: rev.orig.id,
      fulfillmentMode: params.fulfillmentMode || "DIRECT_COUNTER_DISPATCH",
      items: newItems,
      amount: newTotal,
      currency: rev.orig.currency || "YER",
      date: opDate,
      creditPaidImmediate: desiredPaid,
      notes: `إعادة إصدار معدّلة للفاتورة ${rev.orig.invoiceNumber} — ${cleanReason}`,
      treasuryAccountId: treasuryId,
      salesOfficerId: params.actor.userId ?? null,
      salesOfficerTitle: params.actor.userDisplay,
      createdById: params.actor.userId ?? undefined,
      skipApprovalCheck: true,
      tenantSlug: params.tenantSlug,
    });

    // Store structured amendment linkage metadata on the re-issued invoice
    const amendmentMeta = {
      __kind: INVOICE_AMENDMENT_META_KIND,
      amendedFromInvoiceId: rev.orig.id,
      amendedFromInvoiceNumber: rev.orig.invoiceNumber,
      reason: cleanReason,
      requestId: params.requestId ?? null,
      amendedAt: new Date().toISOString(),
      amendedBy: params.actor.userDisplay,
      previousTotal: round2Decimal(Number(rev.orig.totalAmount || 0)),
      newTotal,
    };
    await tx.salesInvoice.update({
      where: { id: reissued.invoice.id },
      data: { allocationsJson: JSON.stringify(amendmentMeta) },
    });
    await tx.salesInvoice.update({
      where: { id: rev.orig.id },
      data: {
        notes: `${rev.orig.notes ? `${rev.orig.notes} | ` : ""}تم تعديلها وإعادة إصدارها برقم ${reissued.invoice.invoiceNumber}`,
      },
    });

    // 3) Post single canonical ReceiptVoucher for the paid portion (zero duplicate InstallmentVoucher)
    let newReceipt: { id: string; voucherNumber: string } | null = null;
    if (desiredPaid > 0.005) {
      const refNo = `RV-AMD-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const rcpRes = await postCustomerReceipt({
        tx,
        customerId: rev.orig.customerId,
        invoiceId: reissued.invoice.id,
        treasuryId,
        amount: desiredPaid,
        currency: rev.orig.currency || "YER",
        date: opDate,
        referenceNumber: refNo,
        notes: `سند قبض للفاتورة المعدّلة ${reissued.invoice.invoiceNumber} (بديلة ${rev.orig.invoiceNumber})`,
        createdById: params.actor.userId ?? undefined,
        skipApprovalCheck: true,
        tenantSlug: params.tenantSlug,
      });
      newReceipt = { id: rcpRes.receipt.id, voucherNumber: rcpRes.receipt.voucherNumber };
    }

    await syncTreasuryBalancesFromGlTx(tx);
    await syncPublishedCatalogStockTx(tx).catch(() => null);

    await markAfterSaleRequestExecutedTx(tx, {
      tenantSlug: params.tenantSlug,
      requestId: params.requestId,
      actor: params.actor,
      executedDocumentNumber: reissued.invoice.invoiceNumber,
      executedRefundAmount: Math.max(0, round2Decimal(dSub(rev.reversedReceiptsTotal, desiredPaid, 2))),
      reviewNotes: `تم عكس الفاتورة ${rev.orig.invoiceNumber} وإعادة إصدارها برقم ${reissued.invoice.invoiceNumber}`,
    });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "AFTER_SALE_EDIT_REISSUED",
      entityReference: `${rev.orig.invoiceNumber} -> ${reissued.invoice.invoiceNumber}`,
      details: `[tenant:${params.tenantSlug}] تعديل فاتورة مرحلة (عكس ${rev.orig.invoiceNumber} وإعادة إصدار ${reissued.invoice.invoiceNumber} بقيمة ${newTotal} ${rev.orig.currency}، مدفوع ${desiredPaid}) — السبب: ${cleanReason}`,
    });

    return {
      voidedInvoiceId: rev.orig.id,
      voidedInvoiceNumber: rev.orig.invoiceNumber,
      reissuedInvoice: {
        id: reissued.invoice.id,
        invoiceNumber: reissued.invoice.invoiceNumber,
        totalAmount: newTotal,
        paidAmount: desiredPaid,
        balanceDue: Math.max(0, round2Decimal(dSub(newTotal, desiredPaid, 2))),
        originalInvoiceId: rev.orig.id,
      },
      receipt: newReceipt,
      netCashRefund: Math.max(0, round2Decimal(dSub(rev.reversedReceiptsTotal, desiredPaid, 2))),
    };
  });
}
