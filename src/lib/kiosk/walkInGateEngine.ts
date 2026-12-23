import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizeClientPhone } from "@/lib/clientPortal/clientAuth";
import {
  ensureCustomerWithAccountTx,
  postCustomerReceipt,
  postSalesInvoice,
  type DirectSalesFulfillmentMode,
} from "@/lib/accounting/ledgerService";
import {
  computeTenderedCashSummary,
  convertDraftSalesInvoice,
  deleteDraftSalesInvoice,
  saveDraftSalesInvoice,
} from "@/lib/sales/directSalesDraftEngine";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import { dAdd, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import {
  normalizeLinePricingMode,
  resolveItemUnitDivisibility,
  resolveLineAmountPricing,
  type LinePricingMode,
} from "@/lib/sales/amountPricingEngine";
import {
  normalizeKioskScreenMode,
  type KioskScreenMode,
} from "@/lib/kiosk/kioskDeviceService";
import {
  isCustomerCreditEligibleTx,
  listTenantPublicPaymentMethods,
  resolveInternalTreasuryForPaymentMethod,
  type PublicPaymentChannelType,
} from "@/lib/payments/tenantPaymentMethodProjection";

export const WALKIN_GATE_META_KIND = "WALKIN_GATE_V1";
export const DEFAULT_GATE_TICKET_TTL_HOURS = 4;
export const DEFAULT_WALKIN_GUEST_NAME = "عميل حضوري نقدي";
export const WALKIN_CASH_GUEST_CODE = "WALKIN-CASH-GUEST";

export const WALKIN_GATE_STATES = [
  "PENDING_ENTRY_APPROVAL",
  "GATE_APPROVED",
  "SELF_REGISTERED",
  "STAFF_CONFIRMED",
  "PREPARING",
  "READY_FOR_PAYMENT",
  "PAID_COLLECTED",
  "EXITED",
  "CANCELLED",
] as const;

export type WalkInGateState = (typeof WALKIN_GATE_STATES)[number];
export type WalkInStagingHint = "COUNTER_PICKUP" | "WAREHOUSE_STAGING";

export function normalizeWalkInStagingHint(raw?: unknown): WalkInStagingHint {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "WAREHOUSE_STAGING" || s === "WAREHOUSE" || s === "QUEUE_OUTBOUND_PICK") {
    return "WAREHOUSE_STAGING";
  }
  return "COUNTER_PICKUP";
}

export function sanitizeVisitSessionId(raw?: unknown): string | null {
  const s = String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64);
  return s.length >= 4 ? s : null;
}

export interface WalkInGateLineItem {
  id?: string;
  itemId: string | null;
  sku: string;
  description: string;
  unitId: string | null;
  unitCode: string;
  unitLabel: string;
  customUnitLabel?: string;
  factorToBase: number;
  pricingMode?: LinePricingMode;
  requestedAmount?: number | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  isUnlistedCustom?: boolean;
  notes?: string | null;
}

export interface WalkInGateMetadata {
  __kind: typeof WALKIN_GATE_META_KIND;
  queueToken: string; // e.g. A-001
  queueDate: string; // YYYY-MM-DD
  visitSessionId: string;
  sessionSequence: number;
  stagingHint: WalkInStagingHint;
  gateState: WalkInGateState;
  deviceId: string;
  deviceLabel: string;
  screenMode: KioskScreenMode;
  assistedMode?: boolean;
  assistedByUserId?: string | null;
  assistedByName?: string | null;
  assistedByRole?: string | null;
  customerName: string;
  customerPhone: string;
  normalizedPhone: string;
  customerEmail: string;
  customerCardCode: string | null;
  isReturningCustomer: boolean;
  isWalkInGuest?: boolean;
  expiresAt: string;
  approvedAt: string | null;
  approvedByName: string | null;
  registeredAt: string | null;
  confirmedAt: string | null;
  confirmedByName: string | null;
  preparingAt: string | null;
  readyForPaymentAt: string | null;
  paidAt: string | null;
  exitedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  invoiceNumber: string | null;
  receiptVoucherNumber: string | null;
  outboundNumber: string | null;
  qrVerificationHash: string | null;
  tenderedCash: number | null;
  changeDue: number;
  paidAmount: number;
  balanceDue: number;
  currency: string;
  fulfillmentMode: DirectSalesFulfillmentMode;
  hasUnlistedCustomItems: boolean;
  preferredPaymentMethodId: string | null;
  preferredPaymentMethodLabelAr: string | null;
  preferredPaymentMethodChannelType: PublicPaymentChannelType | null;
  paymentReference: string | null;
}

export interface WalkInGateTicketView {
  id: string;
  requestNumber: string;
  tenantSlug: string;
  queueToken: string;
  queueDate: string;
  visitSessionId: string;
  sessionSequence: number;
  sessionTotalCount: number;
  stagingHint: WalkInStagingHint;
  gateState: WalkInGateState;
  expired: boolean;
  expiresAt: string;
  deviceId: string;
  deviceLabel: string;
  screenMode: KioskScreenMode;
  assistedMode: boolean;
  assistedByUserId: string | null;
  assistedByName: string | null;
  assistedByRole: string | null;
  customerId: string | null;
  customerAccountCode: string | null;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  isReturningCustomer: boolean;
  isWalkInGuest: boolean;
  currency: string;
  totalEstimated: number;
  totalConfirmed: number;
  paidAmount: number;
  balanceDue: number;
  tenderedCash: number | null;
  changeDue: number;
  linkedDraftId: string | null;
  linkedInvoiceId: string | null;
  linkedReceiptId: string | null;
  linkedSaleId: string | null;
  invoiceNumber: string | null;
  receiptVoucherNumber: string | null;
  outboundNumber: string | null;
  qrVerificationHash: string | null;
  fulfillmentMode: DirectSalesFulfillmentMode;
  hasUnlistedCustomItems: boolean;
  preferredPaymentMethodId: string | null;
  preferredPaymentMethodLabelAr: string | null;
  preferredPaymentMethodChannelType: PublicPaymentChannelType | null;
  paymentReference: string | null;
  notes: string;
  lines: WalkInGateLineItem[];
  approvedByName: string | null;
  approvedAt: string | null;
  registeredAt: string | null;
  confirmedAt: string | null;
  paidAt: string | null;
  exitedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WalkInActor {
  userId?: string | null;
  userRole: string;
  userDisplay: string;
}

const VALID_TRANSITIONS: Record<WalkInGateState, WalkInGateState[]> = {
  PENDING_ENTRY_APPROVAL: ["GATE_APPROVED", "CANCELLED"],
  GATE_APPROVED: ["SELF_REGISTERED", "STAFF_CONFIRMED", "CANCELLED"],
  SELF_REGISTERED: ["SELF_REGISTERED", "STAFF_CONFIRMED", "PREPARING", "READY_FOR_PAYMENT", "PAID_COLLECTED", "CANCELLED"],
  STAFF_CONFIRMED: ["PREPARING", "READY_FOR_PAYMENT", "PAID_COLLECTED", "CANCELLED"],
  PREPARING: ["READY_FOR_PAYMENT", "PAID_COLLECTED", "CANCELLED"],
  READY_FOR_PAYMENT: ["PAID_COLLECTED", "CANCELLED"],
  PAID_COLLECTED: ["EXITED"],
  EXITED: [],
  CANCELLED: [],
};

export function parseWalkInGateMeta(raw: string | null | undefined): WalkInGateMetadata | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WalkInGateMetadata>;
    if (!parsed || typeof parsed !== "object" || parsed.__kind !== WALKIN_GATE_META_KIND) {
      return null;
    }
    const gateState = (WALKIN_GATE_STATES as readonly string[]).includes(
      String(parsed.gateState || "")
    )
      ? (parsed.gateState as WalkInGateState)
      : "PENDING_ENTRY_APPROVAL";
    return {
      __kind: WALKIN_GATE_META_KIND,
      queueToken: String(parsed.queueToken || "A-001"),
      queueDate: String(parsed.queueDate || new Date().toISOString().slice(0, 10)),
      visitSessionId:
        sanitizeVisitSessionId(parsed.visitSessionId) ||
        `vs-legacy-${String(parsed.queueToken || "A001").replace(/[^a-zA-Z0-9]/g, "")}`,
      sessionSequence: Math.max(1, Math.floor(Number(parsed.sessionSequence) || 1)),
      stagingHint: normalizeWalkInStagingHint(parsed.stagingHint),
      gateState,
      deviceId: String(parsed.deviceId || ""),
      deviceLabel: String(parsed.deviceLabel || "شاشة العملاء"),
      screenMode: normalizeKioskScreenMode(parsed.screenMode),
      assistedMode: Boolean(parsed.assistedMode),
      assistedByUserId: parsed.assistedByUserId ? String(parsed.assistedByUserId) : null,
      assistedByName: parsed.assistedByName ? String(parsed.assistedByName) : null,
      assistedByRole: parsed.assistedByRole ? String(parsed.assistedByRole) : null,
      customerName: String(parsed.customerName || "عميل حضوري"),
      customerPhone: String(parsed.customerPhone || ""),
      normalizedPhone: String(parsed.normalizedPhone || ""),
      customerEmail: String(parsed.customerEmail || ""),
      customerCardCode: parsed.customerCardCode ? String(parsed.customerCardCode) : null,
      isReturningCustomer: Boolean(parsed.isReturningCustomer),
      isWalkInGuest: Boolean(parsed.isWalkInGuest),
      expiresAt: String(parsed.expiresAt || new Date(Date.now() + 4 * 3600_000).toISOString()),
      approvedAt: parsed.approvedAt ? String(parsed.approvedAt) : null,
      approvedByName: parsed.approvedByName ? String(parsed.approvedByName) : null,
      registeredAt: parsed.registeredAt ? String(parsed.registeredAt) : null,
      confirmedAt: parsed.confirmedAt ? String(parsed.confirmedAt) : null,
      confirmedByName: parsed.confirmedByName ? String(parsed.confirmedByName) : null,
      preparingAt: parsed.preparingAt ? String(parsed.preparingAt) : null,
      readyForPaymentAt: parsed.readyForPaymentAt ? String(parsed.readyForPaymentAt) : null,
      paidAt: parsed.paidAt ? String(parsed.paidAt) : null,
      exitedAt: parsed.exitedAt ? String(parsed.exitedAt) : null,
      cancelledAt: parsed.cancelledAt ? String(parsed.cancelledAt) : null,
      cancelReason: parsed.cancelReason ? String(parsed.cancelReason) : null,
      invoiceNumber: parsed.invoiceNumber ? String(parsed.invoiceNumber) : null,
      receiptVoucherNumber: parsed.receiptVoucherNumber ? String(parsed.receiptVoucherNumber) : null,
      outboundNumber: parsed.outboundNumber ? String(parsed.outboundNumber) : null,
      qrVerificationHash: parsed.qrVerificationHash ? String(parsed.qrVerificationHash) : null,
      tenderedCash:
        parsed.tenderedCash !== null && parsed.tenderedCash !== undefined && Number.isFinite(Number(parsed.tenderedCash))
          ? round2Decimal(Number(parsed.tenderedCash))
          : null,
      changeDue: Math.max(0, round2Decimal(Number(parsed.changeDue) || 0)),
      paidAmount: Math.max(0, round2Decimal(Number(parsed.paidAmount) || 0)),
      balanceDue: Math.max(0, round2Decimal(Number(parsed.balanceDue) || 0)),
      currency: String(parsed.currency || "YER").toUpperCase(),
      fulfillmentMode:
        parsed.fulfillmentMode === "QUEUE_OUTBOUND_PICK"
          ? "QUEUE_OUTBOUND_PICK"
          : "DIRECT_COUNTER_DISPATCH",
      hasUnlistedCustomItems: Boolean(parsed.hasUnlistedCustomItems),
      preferredPaymentMethodId: parsed.preferredPaymentMethodId
        ? String(parsed.preferredPaymentMethodId).trim()
        : null,
      preferredPaymentMethodLabelAr: parsed.preferredPaymentMethodLabelAr
        ? String(parsed.preferredPaymentMethodLabelAr).trim()
        : null,
      preferredPaymentMethodChannelType:
        parsed.preferredPaymentMethodChannelType === "CASH" ||
          parsed.preferredPaymentMethodChannelType === "BANK_TRANSFER" ||
          parsed.preferredPaymentMethodChannelType === "WALLET" ||
          parsed.preferredPaymentMethodChannelType === "QR" ||
          parsed.preferredPaymentMethodChannelType === "CREDIT_ELIGIBLE"
          ? parsed.preferredPaymentMethodChannelType
          : null,
      paymentReference: parsed.paymentReference
        ? String(parsed.paymentReference).trim().slice(0, 120)
        : null,
    };
  } catch {
    return null;
  }
}

function mapGateStateToRequestStatus(state: WalkInGateState): string {
  switch (state) {
    case "PENDING_ENTRY_APPROVAL":
    case "GATE_APPROVED":
    case "SELF_REGISTERED":
      return "PENDING_REVIEW";
    case "STAFF_CONFIRMED":
    case "PREPARING":
      return "CONFIRMED";
    case "READY_FOR_PAYMENT":
      return "READY_FOR_PICKUP";
    case "PAID_COLLECTED":
    case "EXITED":
      return "COMPLETED";
    case "CANCELLED":
      return "CANCELLED";
  }
}

function mapGateStateToLifecycle(state: WalkInGateState): string {
  switch (state) {
    case "PENDING_ENTRY_APPROVAL":
    case "GATE_APPROVED":
      return "draft";
    case "SELF_REGISTERED":
      return "submitted";
    case "STAFF_CONFIRMED":
      return "confirmed";
    case "PREPARING":
      return "outbound_picking";
    case "READY_FOR_PAYMENT":
      return "confirmed";
    case "PAID_COLLECTED":
    case "EXITED":
      return "delivered";
    case "CANCELLED":
      return "cancelled";
  }
}

/**
 * Hashes a string into two signed 32-bit integers for PostgreSQL `pg_advisory_xact_lock(int4, int4)`.
 */
function advisoryLockPair(scopeKey: string): { hi: number; lo: number } {
  const digest = crypto.createHash("sha256").update(scopeKey, "utf8").digest();
  return {
    hi: digest.readInt32BE(0),
    lo: digest.readInt32BE(4),
  };
}

/**
 * Ensures a single tenant-scoped walk-in bridge ClientPortalAccount exists to satisfy the
 * ClientGoodsRequest FK cleanly without creating duplicate/orphan portal accounts per visitor.
 */
async function ensureTenantWalkInBridgeAccountTx(
  tx: Prisma.TransactionClient,
  tenantSlug: string
): Promise<{ id: string }> {
  const lock = advisoryLockPair(`walkin-bridge-acc:${tenantSlug}`);
  await tx
    .$executeRaw`SELECT pg_advisory_xact_lock(${lock.hi}::int4, ${lock.lo}::int4)`
    .catch(() => null);

  const normEmail = `kiosk-walkin@${tenantSlug}.local`;
  const normPhone = `000000000`;
  const existing = await tx.clientPortalAccount.findFirst({
    where: {
      tenantSlug,
      normalizedEmail: normEmail,
    },
    select: { id: true },
  });
  if (existing) return existing;

  return tx.clientPortalAccount.create({
    data: {
      tenantSlug,
      fullName: "بوابة العملاء الحضورية (كشك)",
      phone: normPhone,
      normalizedPhone: normPhone,
      email: normEmail,
      normalizedEmail: normEmail,
      passwordHash: crypto.randomBytes(32).toString("hex"),
      clientType: "DIRECT_CLIENT",
      sectorMode: "COMMERCIAL_ONLY",
      status: "ACTIVE",
      notes: "حساب نظام داخلي لربط تذاكر البوابة الحضورية",
    },
    select: { id: true },
  });
}

/**
 * Ensures a single canonical Walk-In Cash Guest Customer + Gen-6 AR 112190xxx account per tenant.
 * Used for anonymous direct-sale walk-in buyers so cash-counter guests never pollute the
 * Customer table or Chart of Accounts with duplicate permanent accounts.
 */
async function ensureCanonicalWalkInCashGuestCustomerTx(
  tx: Prisma.TransactionClient,
  tenantSlug: string
): Promise<{
  id: string;
  code: string;
  nameAr: string;
  phone: string;
  account?: { code: string } | null;
}> {
  const lock = advisoryLockPair(`walkin-cash-guest:${tenantSlug}`);
  await tx
    .$executeRaw`SELECT pg_advisory_xact_lock(${lock.hi}::int4, ${lock.lo}::int4)`
    .catch(() => null);

  const existing = await tx.customer.findFirst({
    where: {
      tenantSlug,
      OR: [
        { code: WALKIN_CASH_GUEST_CODE },
        { nameAr: "عميل حضوري نقدي (كاشير مباشر)" },
      ],
    },
    include: { account: { select: { code: true } } },
  });
  if (existing) {
    return {
      id: existing.id,
      code: existing.code,
      nameAr: existing.nameAr || existing.name,
      phone: existing.phone,
      account: existing.account,
    };
  }

  const created = await ensureCustomerWithAccountTx(tx, {
    name: "عميل حضوري نقدي (كاشير مباشر)",
    phone: "",
    tenantSlug,
  });
  const updated = await tx.customer
    .update({
      where: { id: created.id },
      data: { code: WALKIN_CASH_GUEST_CODE },
      include: { account: { select: { code: true } } },
    })
    .catch(async () =>
      tx.customer.findUniqueOrThrow({
        where: { id: created.id },
        include: { account: { select: { code: true } } },
      })
    );
  return {
    id: updated.id,
    code: updated.code,
    nameAr: updated.nameAr || updated.name,
    phone: updated.phone,
    account: updated.account,
  };
}

/**
 * Matches an existing tenant Customer by normalized phone, email (via ClientPortalAccount),
 * or customer code/card — preventing duplicate/orphaned Customer & Gen-6 AR 112190xxx records.
 */
export async function matchOrCreateWalkInCustomerTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    name: string;
    phone?: string | null;
    email?: string | null;
    customerCardCode?: string | null;
    isWalkInGuest?: boolean;
    createIfMissing?: boolean;
  }
): Promise<{
  customer: { id: string; code: string; nameAr: string; phone: string; account?: { code: string } | null } | null;
  portalAccountId: string | null;
  isReturning: boolean;
}> {
  const cleanName = String(params.name || "").trim();
  const rawPhone = String(params.phone || "").trim();
  const phoneCheck = normalizeClientPhone(rawPhone);
  const normPhone = phoneCheck.normalized || rawPhone.replace(/\D/g, "");
  const cleanEmail = String(params.email || "").trim().toLowerCase();
  const cardCode = String(params.customerCardCode || "").trim();

  // Build normalized phone variants (e.g. 770123456, 0770123456, 967770123456, +967770123456)
  const phoneVariants = new Set<string>();
  if (rawPhone) phoneVariants.add(rawPhone);
  if (normPhone) {
    phoneVariants.add(normPhone);
    if (normPhone.startsWith("967") && normPhone.length === 12) {
      phoneVariants.add(normPhone.slice(3));
      phoneVariants.add(`0${normPhone.slice(3)}`);
      phoneVariants.add(`+${normPhone}`);
    } else if (normPhone.length === 9 && normPhone.startsWith("7")) {
      phoneVariants.add(`967${normPhone}`);
      phoneVariants.add(`+967${normPhone}`);
      phoneVariants.add(`0${normPhone}`);
    }
  }
  const phoneList = Array.from(phoneVariants).filter(Boolean);

  // 1) Check ClientPortalAccount by normalizedPhone / normalizedEmail first
  let linkedPortalAcc: { id: string; customerId: string | null } | null = null;
  if (phoneList.length > 0 || cleanEmail) {
    linkedPortalAcc = await tx.clientPortalAccount.findFirst({
      where: {
        tenantSlug: params.tenantSlug,
        OR: [
          ...(phoneList.length > 0 ? [{ normalizedPhone: { in: phoneList } }, { phone: { in: phoneList } }] : []),
          ...(cleanEmail ? [{ normalizedEmail: cleanEmail }, { email: cleanEmail }] : []),
        ],
      },
      select: { id: true, customerId: true },
    });
  }

  // 2) Match Customer by card code, linkedPortalAcc.customerId, or phone variants
  let matchedCustomer =
    (cardCode
      ? await tx.customer.findFirst({
        where: {
          tenantSlug: params.tenantSlug,
          OR: [{ code: cardCode }, { id: cardCode }],
        },
        include: { account: { select: { code: true } } },
      })
      : null) ||
    (linkedPortalAcc?.customerId
      ? await tx.customer.findFirst({
        where: { id: linkedPortalAcc.customerId, tenantSlug: params.tenantSlug },
        include: { account: { select: { code: true } } },
      })
      : null);

  if (!matchedCustomer && phoneList.length > 0) {
    // Check direct phone match + normalized suffix match across tenant customers
    matchedCustomer = await tx.customer.findFirst({
      where: {
        tenantSlug: params.tenantSlug,
        phone: { in: phoneList },
      },
      include: { account: { select: { code: true } } },
    });
    if (!matchedCustomer && normPhone.length >= 8) {
      const last9 = normPhone.slice(-9);
      const candidates = await tx.customer.findMany({
        where: {
          tenantSlug: params.tenantSlug,
          phone: { contains: last9 },
        },
        include: { account: { select: { code: true } } },
        take: 10,
      });
      matchedCustomer =
        candidates.find((c) => {
          const cp = normalizeClientPhone(c.phone);
          return (cp.normalized || c.phone.replace(/\D/g, "")).endsWith(last9);
        }) || null;
    }
  }

  if (matchedCustomer) {
    return {
      customer: {
        id: matchedCustomer.id,
        code: matchedCustomer.code,
        nameAr: matchedCustomer.nameAr || matchedCustomer.name,
        phone: matchedCustomer.phone,
        account: matchedCustomer.account,
      },
      portalAccountId: linkedPortalAcc?.id ?? null,
      isReturning: true,
    };
  }

  if (!params.createIfMissing) {
    return {
      customer: null,
      portalAccountId: linkedPortalAcc?.id ?? null,
      isReturning: false,
    };
  }

  // Anonymous direct-sale cash guest: reuse single canonical cash-guest Customer (zero permanent account spam)
  const isAnonymousGuest =
    Boolean(params.isWalkInGuest) ||
    (!rawPhone &&
      !cleanEmail &&
      !cardCode &&
      (!cleanName || cleanName.startsWith(DEFAULT_WALKIN_GUEST_NAME)));
  if (isAnonymousGuest) {
    const guestCust = await ensureCanonicalWalkInCashGuestCustomerTx(tx, params.tenantSlug);
    return {
      customer: guestCust,
      portalAccountId: linkedPortalAcc?.id ?? null,
      isReturning: false,
    };
  }

  const created = await ensureCustomerWithAccountTx(tx, {
    name: cleanName || DEFAULT_WALKIN_GUEST_NAME,
    phone: normPhone || rawPhone,
    tenantSlug: params.tenantSlug,
  });
  const hydrated = await tx.customer.findUniqueOrThrow({
    where: { id: created.id },
    include: { account: { select: { code: true } } },
  });

  if (linkedPortalAcc && !linkedPortalAcc.customerId) {
    await tx.clientPortalAccount.update({
      where: { id: linkedPortalAcc.id },
      data: { customerId: hydrated.id },
    });
  }

  return {
    customer: {
      id: hydrated.id,
      code: hydrated.code,
      nameAr: hydrated.nameAr || hydrated.name,
      phone: hydrated.phone,
      account: hydrated.account,
    },
    portalAccountId: linkedPortalAcc?.id ?? null,
    isReturning: false,
  };
}

/**
 * Resolves or initializes a tenant-scoped `visitSessionId` + concurrency-safe `sessionSequence`
 * using a PostgreSQL transaction-scoped advisory lock so chained requests (#1, #2, #3...) never collide.
 */
async function resolveVisitSessionContextTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    dateYmd: string;
    providedVisitSessionId?: string | null;
  }
): Promise<{ visitSessionId: string; sessionSequence: number }> {
  const provided = sanitizeVisitSessionId(params.providedVisitSessionId);
  const dateCompact = params.dateYmd.replace(/-/g, "");
  const visitSessionId =
    provided || `vs-${dateCompact}-${crypto.randomBytes(4).toString("hex")}`;

  if (!provided) {
    return { visitSessionId, sessionSequence: 1 };
  }

  const lock = advisoryLockPair(`walkin-visit-sess:${params.tenantSlug}:${visitSessionId}`);
  await tx
    .$executeRaw`SELECT pg_advisory_xact_lock(${lock.hi}::int4, ${lock.lo}::int4)`
    .catch(() => null);

  const existing = await tx.clientGoodsRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      customDataJson: { contains: `"visitSessionId":"${visitSessionId}"` },
    },
    select: { customDataJson: true },
  });

  let maxSeq = 0;
  for (const r of existing) {
    const m = parseWalkInGateMeta(r.customDataJson);
    if (m && m.visitSessionId === visitSessionId && m.sessionSequence > maxSeq) {
      maxSeq = m.sessionSequence;
    }
  }
  return {
    visitSessionId,
    sessionSequence: Math.max(maxSeq, existing.length) + 1,
  };
}

/**
 * Generates a concurrency-safe daily sequential queue token per tenant (e.g. A-001, A-002, ...).
 * Acquires a PostgreSQL transaction-scoped advisory lock (`pg_advisory_xact_lock`) so concurrent
 * submissions from multiple kiosk/goods-registration screens never collide on queue tokens.
 */
async function nextDailyQueueTokenTx(
  tx: Prisma.TransactionClient,
  tenantSlug: string,
  dateYmd: string
): Promise<{ queueToken: string; requestNumber: string }> {
  const dateCompact = dateYmd.replace(/-/g, "");
  const prefix = `GATE-${dateCompact}-`;
  const lock = advisoryLockPair(`walkin-gate-seq:${tenantSlug}:${dateYmd}`);
  await tx
    .$executeRaw`SELECT pg_advisory_xact_lock(${lock.hi}::int4, ${lock.lo}::int4)`
    .catch(() => null);

  const existingRows = await tx.clientGoodsRequest.findMany({
    where: {
      tenantSlug,
      requestNumber: { startsWith: prefix },
    },
    select: { requestNumber: true },
  });

  let maxSeq = 0;
  for (const r of existingRows) {
    const m = /-A(\d+)$/i.exec(r.requestNumber);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }

  let seq = Math.max(maxSeq, existingRows.length) + 1;
  for (; ;) {
    const queueToken = `A-${String(seq).padStart(3, "0")}`;
    const requestNumber = `${prefix}${queueToken.replace("-", "")}`;
    const exists = await tx.clientGoodsRequest.findUnique({
      where: { requestNumber },
      select: { id: true },
    });
    if (!exists) {
      return { queueToken, requestNumber };
    }
    seq++;
  }
}

async function hydrateWalkInTicketTx(
  tx: Prisma.TransactionClient,
  row: {
    id: string;
    requestNumber: string;
    tenantSlug: string;
    customerId: string | null;
    currency: string;
    totalEstimated: Prisma.Decimal | number;
    totalConfirmed: Prisma.Decimal | number;
    linkedDraftId: string | null;
    linkedInvoiceId: string | null;
    linkedReceiptId: string | null;
    linkedSaleId: string | null;
    pickupNotes: string | null;
    staffNotes: string | null;
    customDataJson: string;
    createdAt: Date;
    updatedAt: Date;
    lines: Array<{
      id: string;
      itemId: string | null;
      itemTitle: string;
      requestedQty: Prisma.Decimal | number;
      confirmedQty: Prisma.Decimal | number | null;
      unitCode: string;
      unitLabel: string;
      customUnitLabel: string | null;
      unitPrice: Prisma.Decimal | number;
      lineTotal: Prisma.Decimal | number;
      multiplierToBase: Prisma.Decimal | number;
      notes: string | null;
      optionValuesJson: string;
    }>;
  }
): Promise<WalkInGateTicketView | null> {
  const meta = parseWalkInGateMeta(row.customDataJson);
  if (!meta) return null;

  const customer = row.customerId
    ? await tx.customer.findUnique({
      where: { id: row.customerId },
      include: { account: { select: { code: true } } },
    })
    : null;

  const isTerminal = meta.gateState === "PAID_COLLECTED" || meta.gateState === "EXITED" || meta.gateState === "CANCELLED";
  const expired = !isTerminal && new Date(meta.expiresAt).getTime() <= Date.now();

  const lines: WalkInGateLineItem[] = row.lines.map((l) => {
    let extra: {
      sku?: string;
      unitId?: string | null;
      isUnlistedCustom?: boolean;
      pricingMode?: LinePricingMode;
      requestedAmount?: number | null;
    } = {};
    try {
      extra = JSON.parse(l.optionValuesJson || "{}") as typeof extra;
    } catch {
      extra = {};
    }
    return {
      id: l.id,
      itemId: l.itemId ?? null,
      sku: String(extra.sku || ""),
      description: l.itemTitle,
      unitId: extra.unitId ?? null,
      unitCode: l.unitCode || "CARTON",
      unitLabel: l.customUnitLabel?.trim() || l.unitLabel || "كرتون",
      customUnitLabel: l.customUnitLabel ?? "",
      factorToBase: Math.max(0.0001, Number(l.multiplierToBase) || 1),
      pricingMode: normalizeLinePricingMode(extra.pricingMode),
      requestedAmount:
        extra.requestedAmount !== null && extra.requestedAmount !== undefined && Number.isFinite(Number(extra.requestedAmount))
          ? round2Decimal(Number(extra.requestedAmount))
          : null,
      quantity: Number(l.confirmedQty ?? l.requestedQty ?? 0),
      unitPrice: Number(l.unitPrice || 0),
      lineTotal: Number(l.lineTotal || 0),
      isUnlistedCustom: Boolean(extra.isUnlistedCustom || !l.itemId),
      notes: l.notes ?? null,
    };
  });

  return {
    id: row.id,
    requestNumber: row.requestNumber,
    tenantSlug: row.tenantSlug,
    queueToken: meta.queueToken,
    queueDate: meta.queueDate,
    visitSessionId: meta.visitSessionId,
    sessionSequence: meta.sessionSequence,
    sessionTotalCount: 1,
    stagingHint: meta.stagingHint,
    gateState: meta.gateState,
    expired,
    expiresAt: meta.expiresAt,
    deviceId: meta.deviceId,
    deviceLabel: meta.deviceLabel,
    screenMode: meta.screenMode,
    assistedMode: Boolean(meta.assistedMode),
    assistedByUserId: meta.assistedByUserId ?? null,
    assistedByName: meta.assistedByName ?? null,
    assistedByRole: meta.assistedByRole ?? null,
    customerId: row.customerId,
    customerAccountCode: customer?.account?.code || null,
    customerName:
      meta.isWalkInGuest || customer?.code === WALKIN_CASH_GUEST_CODE
        ? meta.customerName
        : customer?.nameAr || meta.customerName,
    customerPhone:
      meta.isWalkInGuest || customer?.code === WALKIN_CASH_GUEST_CODE
        ? meta.customerPhone
        : customer?.phone || meta.customerPhone,
    customerEmail: meta.customerEmail,
    isReturningCustomer: meta.isReturningCustomer,
    isWalkInGuest: Boolean(meta.isWalkInGuest),
    currency: row.currency || meta.currency || "YER",
    totalEstimated: round2Decimal(Number(row.totalEstimated || 0)),
    totalConfirmed: round2Decimal(Number(row.totalConfirmed || 0)),
    paidAmount: meta.paidAmount,
    balanceDue: meta.balanceDue,
    tenderedCash: meta.tenderedCash,
    changeDue: meta.changeDue,
    linkedDraftId: row.linkedDraftId ?? null,
    linkedInvoiceId: row.linkedInvoiceId ?? null,
    linkedReceiptId: row.linkedReceiptId ?? null,
    linkedSaleId: row.linkedSaleId ?? null,
    invoiceNumber: meta.invoiceNumber,
    receiptVoucherNumber: meta.receiptVoucherNumber,
    outboundNumber: meta.outboundNumber,
    qrVerificationHash: meta.qrVerificationHash,
    fulfillmentMode: meta.fulfillmentMode,
    hasUnlistedCustomItems: meta.hasUnlistedCustomItems,
    preferredPaymentMethodId: meta.preferredPaymentMethodId,
    preferredPaymentMethodLabelAr: meta.preferredPaymentMethodLabelAr,
    preferredPaymentMethodChannelType: meta.preferredPaymentMethodChannelType,
    paymentReference: meta.paymentReference,
    notes: row.staffNotes || row.pickupNotes || "",
    lines,
    approvedByName: meta.approvedByName,
    approvedAt: meta.approvedAt,
    registeredAt: meta.registeredAt,
    confirmedAt: meta.confirmedAt,
    paidAt: meta.paidAt,
    exitedAt: meta.exitedAt,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Validates a kiosk customer's preferred settlement method against the tenant's kiosk-enabled
 * payment methods and strictly blocks `CREDIT_ELIGIBLE` (`آجل`) for anonymous `WALKIN-CASH-GUEST`
 * sessions or customers without active approved credit terms.
 */
async function validateKioskPaymentPreferenceTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    preferredPaymentMethodId?: string | null;
    paymentReference?: string | null;
    matchedCustomerId: string | null;
    isWalkInGuest: boolean;
  }
): Promise<{
  preferredPaymentMethodId: string | null;
  preferredPaymentMethodLabelAr: string | null;
  preferredPaymentMethodChannelType: PublicPaymentChannelType | null;
  paymentReference: string | null;
}> {
  const rawMethodId = String(params.preferredPaymentMethodId || "").trim();
  const cleanRef = String(params.paymentReference || "").trim().slice(0, 120) || null;
  if (!rawMethodId) {
    return {
      preferredPaymentMethodId: null,
      preferredPaymentMethodLabelAr: null,
      preferredPaymentMethodChannelType: null,
      paymentReference: cleanRef,
    };
  }

  const kioskMethods = await listTenantPublicPaymentMethods({
    tenantSlug: params.tenantSlug,
    surface: "KIOSK",
    customerCreditEligible: true,
  });
  const matched = kioskMethods.find((m) => m.id === rawMethodId);
  if (!matched) {
    throw new Error(
      "INVALID_PAYMENT_METHOD: وسيلة الدفع المختارة غير متاحة على شاشة الكشك لهذه المنشأة."
    );
  }

  if (matched.channelType === "CREDIT_ELIGIBLE") {
    if (params.isWalkInGuest || !params.matchedCustomerId) {
      throw new Error(
        "CREDIT_NOT_ALLOWED_FOR_WALKIN_GUEST: خيار السداد الآجل (آجل) محجوب عن العميل النقدي السريع (WALKIN-CASH-GUEST) ويتطلب عميلاً دائماً معتمداً بحد ائتماني نشط."
      );
    }
    const creditCheck = await isCustomerCreditEligibleTx(tx, {
      tenantSlug: params.tenantSlug,
      customerId: params.matchedCustomerId,
    });
    if (!creditCheck.eligible) {
      throw new Error(
        "CREDIT_NOT_ALLOWED_FOR_WALKIN_GUEST: لا يمتلك هذا العميل حداً ائتمانياً نشطاً للسداد الآجل — يرجى اختيار وسيلة دفع نقدية أو إلكترونية."
      );
    }
  }

  return {
    preferredPaymentMethodId: matched.id,
    preferredPaymentMethodLabelAr: matched.labelAr,
    preferredPaymentMethodChannelType: matched.channelType,
    paymentReference: cleanRef,
  };
}

/**
 * Step 1 (Kiosk Customer): Requests entry to the in-person self-service gate.
 * Issues daily sequential queue token (A-001, A-002, ...) in PENDING_ENTRY_APPROVAL state.
 */
export async function requestWalkInGateEntry(params: {
  tenantSlug: string;
  deviceId: string;
  deviceLabel: string;
  customerName?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  customerCardCode?: string | null;
  visitSessionId?: string | null;
  stagingHint?: WalkInStagingHint | string | null;
  preferredPaymentMethodId?: string | null;
  paymentReference?: string | null;
  ttlHours?: number;
}): Promise<WalkInGateTicketView> {
  const cleanName = String(params.customerName || "").trim();
  const rawPhone = String(params.customerPhone || "").trim();
  const cardCode = String(params.customerCardCode || "").trim();
  const stagingHint = normalizeWalkInStagingHint(params.stagingHint);

  return prisma.$transaction(async (tx) => {
    const match = await matchOrCreateWalkInCustomerTx(tx, {
      tenantSlug: params.tenantSlug,
      name: cleanName,
      phone: rawPhone,
      email: params.customerEmail,
      customerCardCode: cardCode || null,
      createIfMissing: false, // Don't create Customer until staff approves entry
    });

    const bridgeAcc = match.portalAccountId
      ? { id: match.portalAccountId }
      : await ensureTenantWalkInBridgeAccountTx(tx, params.tenantSlug);

    const todayYmd = new Date().toISOString().slice(0, 10);
    const { queueToken, requestNumber } = await nextDailyQueueTokenTx(
      tx,
      params.tenantSlug,
      todayYmd
    );
    const sessionCtx = await resolveVisitSessionContextTx(tx, {
      tenantSlug: params.tenantSlug,
      dateYmd: todayYmd,
      providedVisitSessionId: params.visitSessionId,
    });

    const phoneCheck = normalizeClientPhone(rawPhone);
    const isWalkInGuest = !match.customer && !cleanName && !cardCode;
    const paymentPref = await validateKioskPaymentPreferenceTx(tx, {
      tenantSlug: params.tenantSlug,
      preferredPaymentMethodId: params.preferredPaymentMethodId,
      paymentReference: params.paymentReference,
      matchedCustomerId: match.customer?.id ?? null,
      isWalkInGuest: isWalkInGuest || !match.customer || match.customer.code === WALKIN_CASH_GUEST_CODE,
    });
    const resolvedName =
      match.customer?.nameAr || cleanName || `${DEFAULT_WALKIN_GUEST_NAME} — ${queueToken}`;
    const resolvedPhone = match.customer?.phone || phoneCheck.normalized || rawPhone;
    const ttlMs = Math.max(1, Math.min(24, Number(params.ttlHours) || DEFAULT_GATE_TICKET_TTL_HOURS)) * 3600_000;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    const meta: WalkInGateMetadata = {
      __kind: WALKIN_GATE_META_KIND,
      queueToken,
      queueDate: todayYmd,
      visitSessionId: sessionCtx.visitSessionId,
      sessionSequence: sessionCtx.sessionSequence,
      stagingHint,
      gateState: "PENDING_ENTRY_APPROVAL",
      deviceId: params.deviceId,
      deviceLabel: params.deviceLabel,
      screenMode: "KIOSK_GATE",
      customerName: resolvedName,
      customerPhone: resolvedPhone,
      normalizedPhone: phoneCheck.normalized || resolvedPhone.replace(/\D/g, ""),
      customerEmail: String(params.customerEmail || "").trim().toLowerCase(),
      customerCardCode: cardCode || null,
      isReturningCustomer: match.isReturning,
      isWalkInGuest,
      expiresAt,
      approvedAt: null,
      approvedByName: null,
      registeredAt: null,
      confirmedAt: null,
      confirmedByName: null,
      preparingAt: null,
      readyForPaymentAt: null,
      paidAt: null,
      exitedAt: null,
      cancelledAt: null,
      cancelReason: null,
      invoiceNumber: null,
      receiptVoucherNumber: null,
      outboundNumber: null,
      qrVerificationHash: null,
      tenderedCash: null,
      changeDue: 0,
      paidAmount: 0,
      balanceDue: 0,
      currency: "YER",
      fulfillmentMode:
        stagingHint === "WAREHOUSE_STAGING" ? "QUEUE_OUTBOUND_PICK" : "DIRECT_COUNTER_DISPATCH",
      hasUnlistedCustomItems: false,
      preferredPaymentMethodId: paymentPref.preferredPaymentMethodId,
      preferredPaymentMethodLabelAr: paymentPref.preferredPaymentMethodLabelAr,
      preferredPaymentMethodChannelType: paymentPref.preferredPaymentMethodChannelType,
      paymentReference: paymentPref.paymentReference,
    };

    const created = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: params.tenantSlug,
        requestNumber,
        clientAccountId: bridgeAcc.id,
        customerId: match.customer?.id ?? null,
        status: mapGateStateToRequestStatus("PENDING_ENTRY_APPROVAL"),
        pickupType: "BRANCH",
        pickupLocation: "بوابة العملاء الحضورية",
        customDataJson: JSON.stringify(meta),
        sectorType: "COMMERCIAL",
        submissionType: "in_person_kiosk_gate",
        fulfillmentPreference: "branch_pickup",
        lifecycleStatus: mapGateStateToLifecycle("PENDING_ENTRY_APPROVAL"),
        currency: "YER",
      },
      include: { lines: true },
    });

    await appendAuditLogTx(tx, {
      userId: null,
      userRole: "KIOSK",
      userDisplay: `كشك: ${params.deviceLabel}`,
      actionType: "KIOSK_ENTRY_REQUESTED",
      entityReference: requestNumber,
      details: `[tenant:${params.tenantSlug}] [session:${sessionCtx.visitSessionId}#${sessionCtx.sessionSequence}] طلب دخول حضوري (${queueToken}) للعميل ${resolvedName} (${resolvedPhone || "بدون جوال"})${match.isReturning ? " — عميل مسجل سابقاً" : ""}`,
    });

    return (await hydrateWalkInTicketTx(tx, created))!;
  });
}

/**
 * Step 2 (Staff): Approves walk-in entry (PENDING_ENTRY_APPROVAL -> GATE_APPROVED).
 * Matches or creates a single canonical Customer + Gen-6 AR 112190xxx account (zero duplicates).
 */
export async function approveWalkInGateEntry(params: {
  tenantSlug: string;
  ticketId: string;
  actor: WalkInActor;
}): Promise<WalkInGateTicketView> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.clientGoodsRequest.findFirst({
      where: { id: params.ticketId, tenantSlug: params.tenantSlug },
      include: { lines: true },
    });
    if (!row) throw new Error("GATE_TICKET_NOT_FOUND: تذكرة البوابة غير موجودة.");
    const meta = parseWalkInGateMeta(row.customDataJson);
    if (!meta) throw new Error("GATE_TICKET_NOT_FOUND: السجل ليس تذكرة بوابة حضورية.");

    if (meta.gateState !== "PENDING_ENTRY_APPROVAL") {
      throw new Error(`INVALID_STATE_TRANSITION: لا يمكن اعتماد الدخول في حالة (${meta.gateState}).`);
    }

    const resolved = await matchOrCreateWalkInCustomerTx(tx, {
      tenantSlug: params.tenantSlug,
      name: meta.customerName,
      phone: meta.customerPhone,
      email: meta.customerEmail,
      customerCardCode: meta.customerCardCode,
      isWalkInGuest: Boolean(meta.isWalkInGuest),
      createIfMissing: true,
    });

    const now = new Date();
    const isCashGuest = Boolean(meta.isWalkInGuest || resolved.customer?.code === WALKIN_CASH_GUEST_CODE);
    const nextMeta: WalkInGateMetadata = {
      ...meta,
      gateState: "GATE_APPROVED",
      customerName: isCashGuest ? meta.customerName : resolved.customer?.nameAr || meta.customerName,
      customerPhone: isCashGuest ? meta.customerPhone : resolved.customer?.phone || meta.customerPhone,
      isReturningCustomer: resolved.isReturning,
      isWalkInGuest: isCashGuest,
      approvedAt: now.toISOString(),
      approvedByName: params.actor.userDisplay,
    };

    const updated = await tx.clientGoodsRequest.update({
      where: { id: row.id },
      data: {
        customerId: resolved.customer?.id ?? row.customerId,
        status: mapGateStateToRequestStatus("GATE_APPROVED"),
        lifecycleStatus: mapGateStateToLifecycle("GATE_APPROVED"),
        approvedByUserId: params.actor.userId ?? null,
        approvedByName: params.actor.userDisplay,
        approvedAt: now,
        customDataJson: JSON.stringify(nextMeta),
      },
      include: { lines: true },
    });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_ENTRY_APPROVED",
      entityReference: row.requestNumber,
      details: `[tenant:${params.tenantSlug}] موافقة دخول العميل ${nextMeta.customerName} (${meta.queueToken}) — العميل: ${resolved.customer?.code || ""}${resolved.isReturning ? " (مطابق سجل قائم)" : " (حساب عميل جديد 112190xxx)"}`,
    });

    return (await hydrateWalkInTicketTx(tx, updated))!;
  });
}

export interface WalkInGoodsLineInput {
  itemId?: string | null;
  description: string;
  unitId?: string | null;
  unitCode?: string | null;
  unitLabel?: string | null;
  customUnitLabel?: string | null;
  factorToBase?: number;
  pricingMode?: LinePricingMode | string | null;
  requestedAmount?: number | null;
  quantity: number;
  unitPrice?: number;
  isUnlistedCustom?: boolean;
  notes?: string | null;
}

async function prepareWalkInGoodsLinesTx(
  tx: Prisma.TransactionClient,
  items: WalkInGoodsLineInput[]
) {
  const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } }).catch(() => null);
  const settings = parseAccountingSettings(settingsRow);
  const blockNegativeStock = settings.negativeStockPolicy === "BLOCK";

  let totalEstimated = 0;
  let hasUnlistedCustom = false;
  let amountModeLinesCount = 0;
  const preparedLines: Array<{
    lineOrder: number;
    itemId: string | null;
    itemTitle: string;
    requestedQty: number;
    unitCode: string;
    unitLabel: string;
    customUnitLabel: string | null;
    unitPrice: number;
    lineTotal: number;
    saleMode: string;
    multiplierToBase: number;
    baseQty: number;
    notes: string | null;
    optionValuesJson: string;
  }> = [];

  for (let idx = 0; idx < items.length; idx++) {
    const raw = items[idx];
    const pricingMode = normalizeLinePricingMode(raw.pricingMode);
    let qty = Math.max(0.01, round4Decimal(Number(raw.quantity) || 0));
    let itemId = raw.itemId ? String(raw.itemId).trim() : null;
    let description = String(raw.description || "").trim();
    let unitCode = String(raw.unitCode || "CARTON").trim().toUpperCase();
    let unitLabel = String(raw.unitLabel || "").trim();
    const customUnitLabel =
      unitCode === "OTHER"
        ? String(raw.customUnitLabel || raw.unitLabel || "وحدة مخصصة").trim()
        : null;
    let factorToBase = Math.max(0.0001, round4Decimal(Number(raw.factorToBase) || 1));
    let unitPrice = Math.max(0, round2Decimal(Number(raw.unitPrice) || 0));
    let sku = "";
    let unitId: string | null = raw.unitId ? String(raw.unitId).trim() : null;
    let isUnlistedCustom = Boolean(raw.isUnlistedCustom || !itemId);
    let allowPartial = true;
    let stepQty = 1;
    let minOrderQty = 1;
    let availableBaseQty: number | null = null;
    let isServiceItem = false;

    if (itemId) {
      const invItem = await tx.inventoryItem.findFirst({
        where: { id: itemId, isActive: true, status: { notIn: ["ARCHIVED", "PAUSED"] } },
        include: {
          baseUnit: true,
          conversions: { where: { isActive: true }, include: { unit: true } },
          balances: true,
        },
      });
      if (invItem) {
        isUnlistedCustom = false;
        isServiceItem = invItem.itemType === "SERVICE";
        sku = invItem.sku;
        description = invItem.nameAr;

        // Compute aggregate StockBucket availableBaseQty across tenant warehouses
        let totalAvail = 0;
        for (const b of invItem.balances) {
          const legacyOnHand = toDecimalNumber(b.qtyOnHandBase, 0);
          const phase2OnHand = toDecimalNumber(b.onHandBaseQty, 0);
          const onHand = phase2OnHand === 0 && legacyOnHand !== 0 ? legacyOnHand : phase2OnHand;
          const locked = dAdd(
            Math.max(0, toDecimalNumber(b.reservedBaseQty, 0)),
            Math.max(0, toDecimalNumber(b.outboundStagedBaseQty, 0)),
            4
          );
          totalAvail = dAdd(totalAvail, dSub(onHand, locked, 4), 4);
        }
        availableBaseQty = Math.max(0, round4Decimal(totalAvail));

        if (unitCode === "OTHER") {
          unitId = invItem.baseUnitId;
          unitLabel = customUnitLabel || "وحدة مخصصة";
          const baseP = round2Decimal(Number(invItem.retailPrice || invItem.wholesalePrice || 0));
          unitPrice = round2Decimal(baseP * factorToBase);
          const div = resolveItemUnitDivisibility({ item: invItem });
          allowPartial = div.allowPartial;
          stepQty = div.stepQty;
          minOrderQty = div.minOrderQty;
        } else {
          const matchedConv = invItem.conversions.find(
            (c) => String(c.unitCode || c.unit?.code || "").toUpperCase() === unitCode
          );
          if (matchedConv) {
            unitId = matchedConv.unitId;
            unitCode = String(matchedConv.unitCode || matchedConv.unit?.code || unitCode).toUpperCase();
            unitLabel =
              matchedConv.unitName ||
              matchedConv.customUnitLabel ||
              matchedConv.unit?.nameAr ||
              "كرتون";
            const m = Number(matchedConv.multiplierToBase || 0);
            const f = m > 0 && m !== 1 ? m : Number(matchedConv.factorToBase || 1);
            factorToBase = Math.max(0.0001, round4Decimal(f));
            const bulkP = Number(
              matchedConv.bulkUnitPrice ?? matchedConv.sellPrice ?? invItem.wholesalePrice ?? 0
            );
            const partP = Number(matchedConv.partialUnitPrice ?? invItem.retailPrice ?? 0);
            unitPrice = round2Decimal(factorToBase > 1 ? bulkP || partP * factorToBase : partP || bulkP);
            const div = resolveItemUnitDivisibility({ item: invItem, conversion: matchedConv });
            allowPartial = div.allowPartial;
            stepQty = div.stepQty;
            minOrderQty = div.minOrderQty;
          } else {
            unitId = invItem.baseUnitId;
            unitCode = String(invItem.baseUnit?.code || "PIECE").toUpperCase();
            unitLabel = invItem.baseUnit?.nameAr || "حبة";
            factorToBase = 1;
            unitPrice = round2Decimal(Number(invItem.retailPrice || invItem.wholesalePrice || 0));
            const div = resolveItemUnitDivisibility({ item: invItem });
            allowPartial = div.allowPartial;
            stepQty = div.stepQty;
            minOrderQty = div.minOrderQty;
          }
        }
      } else {
        itemId = null;
        isUnlistedCustom = true;
      }
    }

    if (isUnlistedCustom) {
      hasUnlistedCustom = true;
      if (!description) continue;
      if (!unitLabel) unitLabel = customUnitLabel || (unitCode === "CARTON" ? "كرتون" : "حبة");
    }

    let requestedAmount: number | null = null;
    let lineTotal = round2Decimal(dMul(qty, unitPrice, 4));
    let baseQty = round4Decimal(dMul(qty, factorToBase, 4));

    if (pricingMode === "AMOUNT") {
      amountModeLinesCount++;
      const calc = resolveLineAmountPricing({
        pricingMode: "AMOUNT",
        unitPrice,
        requestedAmount: raw.requestedAmount,
        factorToBase,
        allowPartial,
        stepQty,
        minOrderQty,
        availableBaseQty: !isServiceItem ? availableBaseQty : null,
      });
      if (!calc.ok) {
        throw new Error(calc.error);
      }
      qty = calc.derivedQty;
      requestedAmount = calc.requestedAmount;
      lineTotal = calc.effectiveLineTotal;
      baseQty = calc.derivedBaseQty;
      if (blockNegativeStock && !isServiceItem && calc.exceedsAvailableStock && availableBaseQty !== null) {
        throw new Error(
          `INSUFFICIENT_AVAILABLE_STOCK: المتاح في المخزون (${availableBaseQty}) أقل من الكمية المشتقة بالوحدة الأساسية (${baseQty}) للصنف ${description}.`
        );
      }
    } else if (!allowPartial && Math.abs(qty - Math.round(qty)) > 1e-4) {
      throw new Error(
        `ITEM_NOT_DIVISIBLE: الصنف (${description}) غير قابل للتجزئة — يرجى إدخال كمية صحيحة.`
      );
    }

    totalEstimated = dAdd(totalEstimated, lineTotal, 2);

    preparedLines.push({
      lineOrder: idx + 1,
      itemId,
      itemTitle: description || "صنف مخصص",
      requestedQty: qty,
      unitCode,
      unitLabel: customUnitLabel || unitLabel || "كرتون",
      customUnitLabel,
      unitPrice,
      lineTotal,
      saleMode: pricingMode === "AMOUNT" || factorToBase <= 1 ? "PARTIAL" : "BULK",
      multiplierToBase: factorToBase,
      baseQty,
      notes: raw.notes ? String(raw.notes).trim() : null,
      optionValuesJson: JSON.stringify({
        sku,
        unitId,
        isUnlistedCustom,
        pricingMode,
        ...(requestedAmount !== null ? { requestedAmount } : {}),
      }),
    });
  }

  return { preparedLines, totalEstimated, hasUnlistedCustom, amountModeLinesCount };
}

/**
 * Direct Goods Request Registration for extra paired `GOODS_REGISTRATION_SCREEN` terminals.
 * Boots directly into catalog + custom `client_goods_registration` item submission, issues a
 * daily sequential queue token (`A-001`, `A-002`, ...) directly in `SELF_REGISTERED` state,
 * and feeds straight into the staff Gate Queue -> DirectSalesInvoiceComposer draft handoff.
 * Zero internal cost/margin exposed; zero JournalEntry posted until staff settlement.
 */
export async function submitDirectGoodsRegistration(params: {
  tenantSlug: string;
  deviceId: string;
  deviceLabel: string;
  customerName?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  customerCardCode?: string | null;
  visitSessionId?: string | null;
  stagingHint?: WalkInStagingHint | string | null;
  preferredPaymentMethodId?: string | null;
  paymentReference?: string | null;
  notes?: string;
  ttlHours?: number;
  items: WalkInGoodsLineInput[];
}): Promise<WalkInGateTicketView> {
  const cleanName = String(params.customerName || "").trim();
  const rawPhone = String(params.customerPhone || "").trim();
  const cardCode = String(params.customerCardCode || "").trim();
  const stagingHint = normalizeWalkInStagingHint(params.stagingHint);
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new Error("EMPTY_KIOSK_CART: يرجى إضافة صنف واحد على الأقل قبل إرسال الطلب.");
  }

  return prisma.$transaction(async (tx) => {
    const match = await matchOrCreateWalkInCustomerTx(tx, {
      tenantSlug: params.tenantSlug,
      name: cleanName,
      phone: rawPhone,
      email: params.customerEmail,
      customerCardCode: cardCode || null,
      createIfMissing: false, // Reuses existing Customer immediately; new Customer created cleanly on staff confirm
    });

    const bridgeAcc = match.portalAccountId
      ? { id: match.portalAccountId }
      : await ensureTenantWalkInBridgeAccountTx(tx, params.tenantSlug);

    const todayYmd = new Date().toISOString().slice(0, 10);
    const { queueToken, requestNumber } = await nextDailyQueueTokenTx(
      tx,
      params.tenantSlug,
      todayYmd
    );
    const sessionCtx = await resolveVisitSessionContextTx(tx, {
      tenantSlug: params.tenantSlug,
      dateYmd: todayYmd,
      providedVisitSessionId: params.visitSessionId,
    });

    const { preparedLines, totalEstimated, hasUnlistedCustom } = await prepareWalkInGoodsLinesTx(
      tx,
      params.items
    );

    if (preparedLines.length === 0) {
      throw new Error("EMPTY_KIOSK_CART: لا توجد أصناف صالحة في السلة.");
    }

    const now = new Date();
    const phoneCheck = normalizeClientPhone(rawPhone);
    const isWalkInGuest = !match.customer && !cleanName && !cardCode;
    const paymentPref = await validateKioskPaymentPreferenceTx(tx, {
      tenantSlug: params.tenantSlug,
      preferredPaymentMethodId: params.preferredPaymentMethodId,
      paymentReference: params.paymentReference,
      matchedCustomerId: match.customer?.id ?? null,
      isWalkInGuest: isWalkInGuest || !match.customer || match.customer.code === WALKIN_CASH_GUEST_CODE,
    });
    const resolvedName =
      match.customer?.nameAr || cleanName || `${DEFAULT_WALKIN_GUEST_NAME} — ${queueToken}`;
    const resolvedPhone = match.customer?.phone || phoneCheck.normalized || rawPhone;
    const ttlMs =
      Math.max(1, Math.min(24, Number(params.ttlHours) || DEFAULT_GATE_TICKET_TTL_HOURS)) * 3600_000;
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

    const meta: WalkInGateMetadata = {
      __kind: WALKIN_GATE_META_KIND,
      queueToken,
      queueDate: todayYmd,
      visitSessionId: sessionCtx.visitSessionId,
      sessionSequence: sessionCtx.sessionSequence,
      stagingHint,
      gateState: "SELF_REGISTERED",
      deviceId: params.deviceId,
      deviceLabel: params.deviceLabel,
      screenMode: "GOODS_REGISTRATION_SCREEN",
      customerName: resolvedName,
      customerPhone: resolvedPhone,
      normalizedPhone: phoneCheck.normalized || resolvedPhone.replace(/\D/g, ""),
      customerEmail: String(params.customerEmail || "").trim().toLowerCase(),
      customerCardCode: cardCode || null,
      isReturningCustomer: match.isReturning,
      isWalkInGuest,
      expiresAt,
      approvedAt: now.toISOString(),
      approvedByName: `شاشة تسجيل بضاعة: ${params.deviceLabel}`,
      registeredAt: now.toISOString(),
      confirmedAt: null,
      confirmedByName: null,
      preparingAt: null,
      readyForPaymentAt: null,
      paidAt: null,
      exitedAt: null,
      cancelledAt: null,
      cancelReason: null,
      invoiceNumber: null,
      receiptVoucherNumber: null,
      outboundNumber: null,
      qrVerificationHash: null,
      tenderedCash: null,
      changeDue: 0,
      paidAmount: 0,
      balanceDue: totalEstimated,
      currency: "YER",
      fulfillmentMode:
        stagingHint === "WAREHOUSE_STAGING" ? "QUEUE_OUTBOUND_PICK" : "DIRECT_COUNTER_DISPATCH",
      hasUnlistedCustomItems: hasUnlistedCustom,
      preferredPaymentMethodId: paymentPref.preferredPaymentMethodId,
      preferredPaymentMethodLabelAr: paymentPref.preferredPaymentMethodLabelAr,
      preferredPaymentMethodChannelType: paymentPref.preferredPaymentMethodChannelType,
      paymentReference: paymentPref.paymentReference,
    };

    const created = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: params.tenantSlug,
        requestNumber,
        clientAccountId: bridgeAcc.id,
        customerId: match.customer?.id ?? null,
        status: mapGateStateToRequestStatus("SELF_REGISTERED"),
        pickupType: "BRANCH",
        pickupLocation:
          stagingHint === "WAREHOUSE_STAGING"
            ? "تجهيز مستودع — شاشة تسجيل البضاعة"
            : "شاشة تسجيل طلبات البضاعة",
        pickupNotes: params.notes ? String(params.notes).trim() : null,
        customDataJson: JSON.stringify(meta),
        sectorType: "COMMERCIAL",
        submissionType: hasUnlistedCustom ? "client_goods_registration" : "in_person_kiosk_gate",
        fulfillmentPreference:
          stagingHint === "WAREHOUSE_STAGING" ? "warehouse_staging" : "branch_pickup",
        lifecycleStatus: mapGateStateToLifecycle("SELF_REGISTERED"),
        totalEstimated,
        totalConfirmed: totalEstimated,
        submittedAt: now,
        currency: "YER",
        lines: { create: preparedLines },
      },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
    });

    await appendAuditLogTx(tx, {
      userId: null,
      userRole: "KIOSK",
      userDisplay: `شاشة تسجيل بضاعة: ${params.deviceLabel}`,
      actionType: "KIOSK_DIRECT_GOODS_REGISTERED",
      entityReference: requestNumber,
      details: `[tenant:${params.tenantSlug}] [session:${sessionCtx.visitSessionId}#${sessionCtx.sessionSequence}] تسجيل طلب بضاعة مباشر (${queueToken} — ${resolvedName}، ${preparedLines.length} أصناف، الإجمالي التقديري: ${totalEstimated} YER، التجهيز: ${stagingHint}${hasUnlistedCustom ? "، يتضمن أصنافاً مخصصة" : ""})`,
    });

    return (await hydrateWalkInTicketTx(tx, created))!;
  });
}

/**
 * Staff-Assisted Counter Mode Registration on External Kiosk Screens (`/portal/kiosk`).
 * Allows an authenticated tenant sales user to register goods requests and amount-based lines
 * on behalf of walk-in customers who cannot self-serve, recording `assistedByUserId` and a
 * tamper-evident `ImmutableAuditLog` entry with zero internal cost/margin leakage.
 */
export async function submitStaffAssistedGoodsRegistration(params: {
  tenantSlug: string;
  deviceId: string;
  deviceLabel: string;
  screenMode: KioskScreenMode;
  ticketId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  customerCardCode?: string | null;
  visitSessionId?: string | null;
  stagingHint?: WalkInStagingHint | string | null;
  preferredPaymentMethodId?: string | null;
  paymentReference?: string | null;
  notes?: string;
  ttlHours?: number;
  actor: WalkInActor;
  items: WalkInGoodsLineInput[];
}): Promise<WalkInGateTicketView> {
  if (!params.actor.userId) {
    throw new Error("STAFF_AUTH_REQUIRED: وضع مساعدة الموظف يتطلب مستخدماً مصادقاً عليه.");
  }
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new Error("EMPTY_KIOSK_CART: يرجى إضافة صنف واحد على الأقل قبل إرسال الطلب.");
  }

  const cleanName = String(params.customerName || "").trim();
  const rawPhone = String(params.customerPhone || "").trim();
  const cardCode = String(params.customerCardCode || "").trim();
  const stagingHint = normalizeWalkInStagingHint(params.stagingHint);

  return prisma.$transaction(async (tx) => {
    const { preparedLines, totalEstimated, hasUnlistedCustom, amountModeLinesCount } =
      await prepareWalkInGoodsLinesTx(tx, params.items);
    if (preparedLines.length === 0) {
      throw new Error("EMPTY_KIOSK_CART: لا توجد أصناف صالحة في السلة.");
    }

    const now = new Date();

    // Update an existing open ticket on the same device if ticketId was provided
    if (params.ticketId) {
      const existing = await tx.clientGoodsRequest.findFirst({
        where: { id: params.ticketId, tenantSlug: params.tenantSlug },
        include: { lines: true },
      });
      if (!existing) throw new Error("GATE_TICKET_NOT_FOUND: تذكرة البوابة غير موجودة.");
      const existingMeta = parseWalkInGateMeta(existing.customDataJson);
      if (!existingMeta) throw new Error("GATE_TICKET_NOT_FOUND: السجل ليس تذكرة بوابة حضورية.");
      if (existingMeta.deviceId && params.deviceId && existingMeta.deviceId !== params.deviceId) {
        throw new Error("KIOSK_DEVICE_MISMATCH: هذه التذكرة لا تخص جهاز الكشك الحالي.");
      }
      if (["PAID_COLLECTED", "EXITED", "CANCELLED"].includes(existingMeta.gateState)) {
        throw new Error(
          `INVALID_STATE_TRANSITION: لا يمكن تعديل التذكرة في حالة نهائية (${existingMeta.gateState}).`
        );
      }

      const paymentPref = await validateKioskPaymentPreferenceTx(tx, {
        tenantSlug: params.tenantSlug,
        preferredPaymentMethodId:
          params.preferredPaymentMethodId !== undefined
            ? params.preferredPaymentMethodId
            : existingMeta.preferredPaymentMethodId,
        paymentReference:
          params.paymentReference !== undefined
            ? params.paymentReference
            : existingMeta.paymentReference,
        matchedCustomerId: existing.customerId,
        isWalkInGuest: Boolean(existingMeta.isWalkInGuest) || !existing.customerId,
      });

      const nextMeta: WalkInGateMetadata = {
        ...existingMeta,
        gateState: "SELF_REGISTERED",
        assistedMode: true,
        assistedByUserId: params.actor.userId ?? null,
        assistedByName: params.actor.userDisplay,
        assistedByRole: params.actor.userRole,
        approvedAt: existingMeta.approvedAt || now.toISOString(),
        approvedByName: existingMeta.approvedByName || params.actor.userDisplay,
        registeredAt: now.toISOString(),
        hasUnlistedCustomItems: hasUnlistedCustom,
        balanceDue: totalEstimated,
        preferredPaymentMethodId: paymentPref.preferredPaymentMethodId,
        preferredPaymentMethodLabelAr: paymentPref.preferredPaymentMethodLabelAr,
        preferredPaymentMethodChannelType: paymentPref.preferredPaymentMethodChannelType,
        paymentReference: paymentPref.paymentReference,
      };

      await tx.clientGoodsRequestLine.deleteMany({ where: { requestId: existing.id } });
      const updated = await tx.clientGoodsRequest.update({
        where: { id: existing.id },
        data: {
          status: mapGateStateToRequestStatus("SELF_REGISTERED"),
          lifecycleStatus: mapGateStateToLifecycle("SELF_REGISTERED"),
          submissionType: hasUnlistedCustom ? "client_goods_registration" : "in_person_kiosk_gate",
          totalEstimated,
          totalConfirmed: totalEstimated,
          pickupNotes: params.notes ? String(params.notes).trim() : existing.pickupNotes,
          approvedByUserId: params.actor.userId ?? null,
          approvedByName: params.actor.userDisplay,
          approvedAt: existing.approvedAt || now,
          submittedAt: now,
          customDataJson: JSON.stringify(nextMeta),
          lines: { create: preparedLines },
        },
        include: { lines: { orderBy: { lineOrder: "asc" } } },
      });

      await appendAuditLogTx(tx, {
        ...params.actor,
        actionType: "KIOSK_STAFF_ASSISTED_REGISTER_GOODS",
        entityReference: existing.requestNumber,
        details: `[tenant:${params.tenantSlug}] [assistedByUserId:${params.actor.userId}] [device:${params.deviceId}] تسجيل بضاعة بمساعدة الموظف (${params.actor.userDisplay}) على التذكرة ${existingMeta.queueToken} (${preparedLines.length} أصناف، منها ${amountModeLinesCount} بالمبلغ، الإجمالي التقديري: ${totalEstimated} ${existingMeta.currency})`,
      });

      return (await hydrateWalkInTicketTx(tx, updated))!;
    }

    // Create a new assisted counter ticket directly in SELF_REGISTERED state (works on both KIOSK_GATE & GOODS_REGISTRATION_SCREEN)
    const match = await matchOrCreateWalkInCustomerTx(tx, {
      tenantSlug: params.tenantSlug,
      name: cleanName,
      phone: rawPhone,
      email: params.customerEmail,
      customerCardCode: cardCode || null,
      createIfMissing: false,
    });

    const bridgeAcc = match.portalAccountId
      ? { id: match.portalAccountId }
      : await ensureTenantWalkInBridgeAccountTx(tx, params.tenantSlug);

    const todayYmd = now.toISOString().slice(0, 10);
    const { queueToken, requestNumber } = await nextDailyQueueTokenTx(
      tx,
      params.tenantSlug,
      todayYmd
    );
    const sessionCtx = await resolveVisitSessionContextTx(tx, {
      tenantSlug: params.tenantSlug,
      dateYmd: todayYmd,
      providedVisitSessionId: params.visitSessionId,
    });

    const phoneCheck = normalizeClientPhone(rawPhone);
    const isWalkInGuest = !match.customer && !cleanName && !cardCode;
    const paymentPref = await validateKioskPaymentPreferenceTx(tx, {
      tenantSlug: params.tenantSlug,
      preferredPaymentMethodId: params.preferredPaymentMethodId,
      paymentReference: params.paymentReference,
      matchedCustomerId: match.customer?.id ?? null,
      isWalkInGuest:
        isWalkInGuest || !match.customer || match.customer.code === WALKIN_CASH_GUEST_CODE,
    });

    const resolvedName =
      match.customer?.nameAr || cleanName || `${DEFAULT_WALKIN_GUEST_NAME} — ${queueToken}`;
    const resolvedPhone = match.customer?.phone || phoneCheck.normalized || rawPhone;
    const ttlMs =
      Math.max(1, Math.min(24, Number(params.ttlHours) || DEFAULT_GATE_TICKET_TTL_HOURS)) * 3600_000;
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

    const meta: WalkInGateMetadata = {
      __kind: WALKIN_GATE_META_KIND,
      queueToken,
      queueDate: todayYmd,
      visitSessionId: sessionCtx.visitSessionId,
      sessionSequence: sessionCtx.sessionSequence,
      stagingHint,
      gateState: "SELF_REGISTERED",
      deviceId: params.deviceId,
      deviceLabel: params.deviceLabel,
      screenMode: normalizeKioskScreenMode(params.screenMode),
      assistedMode: true,
      assistedByUserId: params.actor.userId ?? null,
      assistedByName: params.actor.userDisplay,
      assistedByRole: params.actor.userRole,
      customerName: resolvedName,
      customerPhone: resolvedPhone,
      normalizedPhone: phoneCheck.normalized || resolvedPhone.replace(/\D/g, ""),
      customerEmail: String(params.customerEmail || "").trim().toLowerCase(),
      customerCardCode: cardCode || null,
      isReturningCustomer: match.isReturning,
      isWalkInGuest,
      expiresAt,
      approvedAt: now.toISOString(),
      approvedByName: params.actor.userDisplay,
      registeredAt: now.toISOString(),
      confirmedAt: null,
      confirmedByName: null,
      preparingAt: null,
      readyForPaymentAt: null,
      paidAt: null,
      exitedAt: null,
      cancelledAt: null,
      cancelReason: null,
      invoiceNumber: null,
      receiptVoucherNumber: null,
      outboundNumber: null,
      qrVerificationHash: null,
      tenderedCash: null,
      changeDue: 0,
      paidAmount: 0,
      balanceDue: totalEstimated,
      currency: "YER",
      fulfillmentMode:
        stagingHint === "WAREHOUSE_STAGING" ? "QUEUE_OUTBOUND_PICK" : "DIRECT_COUNTER_DISPATCH",
      hasUnlistedCustomItems: hasUnlistedCustom,
      preferredPaymentMethodId: paymentPref.preferredPaymentMethodId,
      preferredPaymentMethodLabelAr: paymentPref.preferredPaymentMethodLabelAr,
      preferredPaymentMethodChannelType: paymentPref.preferredPaymentMethodChannelType,
      paymentReference: paymentPref.paymentReference,
    };

    const created = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: params.tenantSlug,
        requestNumber,
        clientAccountId: bridgeAcc.id,
        customerId: match.customer?.id ?? null,
        status: mapGateStateToRequestStatus("SELF_REGISTERED"),
        pickupType: "BRANCH",
        pickupLocation:
          stagingHint === "WAREHOUSE_STAGING"
            ? "تجهيز مستودع — وضع مساعدة الموظف"
            : "كاونتر مساعدة العملاء",
        pickupNotes: params.notes ? String(params.notes).trim() : null,
        customDataJson: JSON.stringify(meta),
        sectorType: "COMMERCIAL",
        submissionType: hasUnlistedCustom ? "client_goods_registration" : "in_person_kiosk_gate",
        fulfillmentPreference:
          stagingHint === "WAREHOUSE_STAGING" ? "warehouse_staging" : "branch_pickup",
        lifecycleStatus: mapGateStateToLifecycle("SELF_REGISTERED"),
        totalEstimated,
        totalConfirmed: totalEstimated,
        approvedByUserId: params.actor.userId ?? null,
        approvedByName: params.actor.userDisplay,
        approvedAt: now,
        submittedAt: now,
        currency: "YER",
        lines: { create: preparedLines },
      },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
    });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_STAFF_ASSISTED_REGISTER_GOODS",
      entityReference: requestNumber,
      details: `[tenant:${params.tenantSlug}] [assistedByUserId:${params.actor.userId}] [device:${params.deviceId}] [session:${sessionCtx.visitSessionId}#${sessionCtx.sessionSequence}] تسجيل طلب بضاعة بمساعدة الموظف (${params.actor.userDisplay}) — دور ${queueToken} للعميل ${resolvedName} (${preparedLines.length} أصناف، منها ${amountModeLinesCount} بالمبلغ، الإجمالي التقديري: ${totalEstimated} YER)`,
    });

    return (await hydrateWalkInTicketTx(tx, created))!;
  });
}

/**
 * Step 3 (Kiosk Customer): Registers goods & optional unlisted custom items (GATE_APPROVED -> SELF_REGISTERED).
 * Strictly resolves prices from tenant catalog (never exposes purchasePrice/internal cost).
 */
export async function registerWalkInGoods(params: {
  tenantSlug: string;
  ticketId: string;
  deviceId: string;
  preferredPaymentMethodId?: string | null;
  paymentReference?: string | null;
  notes?: string;
  items: WalkInGoodsLineInput[];
}): Promise<WalkInGateTicketView> {
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new Error("EMPTY_KIOSK_CART: يرجى إضافة صنف واحد على الأقل قبل تأكيد الطلب.");
  }

  return prisma.$transaction(async (tx) => {
    const row = await tx.clientGoodsRequest.findFirst({
      where: { id: params.ticketId, tenantSlug: params.tenantSlug },
      include: { lines: true },
    });
    if (!row) throw new Error("GATE_TICKET_NOT_FOUND: تذكرة البوابة غير موجودة.");
    const meta = parseWalkInGateMeta(row.customDataJson);
    if (!meta) throw new Error("GATE_TICKET_NOT_FOUND: السجل ليس تذكرة بوابة حضورية.");
    if (meta.deviceId && params.deviceId && meta.deviceId !== params.deviceId) {
      throw new Error("KIOSK_DEVICE_MISMATCH: هذه التذكرة لا تخص جهاز الكشك الحالي.");
    }
    if (meta.gateState !== "GATE_APPROVED" && meta.gateState !== "SELF_REGISTERED") {
      throw new Error(
        `GATE_ENTRY_NOT_APPROVED: يرجى انتظار موافقة الموظف على الدخول أولاً (الحالة الحالية: ${meta.gateState}).`
      );
    }

    const { preparedLines, totalEstimated, hasUnlistedCustom } = await prepareWalkInGoodsLinesTx(
      tx,
      params.items
    );

    if (preparedLines.length === 0) {
      throw new Error("EMPTY_KIOSK_CART: لا توجد أصناف صالحة في السلة.");
    }

    const now = new Date();
    const hasPaymentUpdate =
      params.preferredPaymentMethodId !== undefined || params.paymentReference !== undefined;
    const paymentPref = hasPaymentUpdate
      ? await validateKioskPaymentPreferenceTx(tx, {
        tenantSlug: params.tenantSlug,
        preferredPaymentMethodId:
          params.preferredPaymentMethodId !== undefined
            ? params.preferredPaymentMethodId
            : meta.preferredPaymentMethodId,
        paymentReference:
          params.paymentReference !== undefined ? params.paymentReference : meta.paymentReference,
        matchedCustomerId: row.customerId,
        isWalkInGuest: Boolean(meta.isWalkInGuest) || !row.customerId,
      })
      : {
        preferredPaymentMethodId: meta.preferredPaymentMethodId,
        preferredPaymentMethodLabelAr: meta.preferredPaymentMethodLabelAr,
        preferredPaymentMethodChannelType: meta.preferredPaymentMethodChannelType,
        paymentReference: meta.paymentReference,
      };
    const nextMeta: WalkInGateMetadata = {
      ...meta,
      gateState: "SELF_REGISTERED",
      registeredAt: now.toISOString(),
      hasUnlistedCustomItems: hasUnlistedCustom,
      balanceDue: totalEstimated,
      preferredPaymentMethodId: paymentPref.preferredPaymentMethodId,
      preferredPaymentMethodLabelAr: paymentPref.preferredPaymentMethodLabelAr,
      preferredPaymentMethodChannelType: paymentPref.preferredPaymentMethodChannelType,
      paymentReference: paymentPref.paymentReference,
    };

    await tx.clientGoodsRequestLine.deleteMany({ where: { requestId: row.id } });
    const updated = await tx.clientGoodsRequest.update({
      where: { id: row.id },
      data: {
        status: mapGateStateToRequestStatus("SELF_REGISTERED"),
        lifecycleStatus: mapGateStateToLifecycle("SELF_REGISTERED"),
        submissionType: hasUnlistedCustom ? "client_goods_registration" : "in_person_kiosk_gate",
        totalEstimated,
        totalConfirmed: totalEstimated,
        pickupNotes: params.notes ? String(params.notes).trim() : row.pickupNotes,
        submittedAt: now,
        customDataJson: JSON.stringify(nextMeta),
        lines: { create: preparedLines },
      },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
    });

    await appendAuditLogTx(tx, {
      userId: null,
      userRole: "KIOSK",
      userDisplay: `كشك: ${meta.deviceLabel}`,
      actionType: meta.gateState === "SELF_REGISTERED" ? "KIOSK_TICKET_EDITED" : "KIOSK_GOODS_REGISTERED",
      entityReference: row.requestNumber,
      details: `[tenant:${params.tenantSlug}] تسجيل ${preparedLines.length} أصناف (${meta.queueToken} — ${meta.customerName}، الإجمالي التقديري: ${totalEstimated} ${meta.currency}${hasUnlistedCustom ? "، يتضمن أصنافاً مخصصة" : ""})`,
    });

    return (await hydrateWalkInTicketTx(tx, updated))!;
  });
}

/**
 * Step 4 (Staff): Confirms kiosk registration and imports directly into DirectSalesInvoiceComposer
 * as a tenant-scoped DRAFT SalesInvoice (with optional TTL soft stock hold; ZERO JournalEntry posted!).
 */
export async function confirmWalkInTicketToDraft(params: {
  tenantSlug: string;
  ticketId: string;
  warehouseId?: string | null;
  fulfillmentMode?: DirectSalesFulfillmentMode;
  softHoldEnabled?: boolean;
  softHoldTtlMinutes?: number;
  actor: WalkInActor;
}): Promise<{ ticket: WalkInGateTicketView; draftId: string; draftNumber: string }> {
  const preRow = await prisma.clientGoodsRequest.findFirst({
    where: { id: params.ticketId, tenantSlug: params.tenantSlug },
    include: { lines: { orderBy: { lineOrder: "asc" } } },
  });
  if (!preRow) throw new Error("GATE_TICKET_NOT_FOUND: تذكرة البوابة غير موجودة.");
  const preMeta = parseWalkInGateMeta(preRow.customDataJson);
  if (!preMeta) throw new Error("GATE_TICKET_NOT_FOUND: السجل ليس تذكرة بوابة حضورية.");

  if (preMeta.gateState === "CANCELLED" || preMeta.gateState === "EXITED" || preMeta.gateState === "PAID_COLLECTED") {
    throw new Error(`INVALID_STATE_TRANSITION: التذكرة في حالة نهائية (${preMeta.gateState}).`);
  }

  // Ensure canonical customer exists (reusing existing Customer + Gen-6 AR 112190xxx, or shared cash-guest account)
  const resolvedCustomer = await prisma.$transaction((tx) =>
    matchOrCreateWalkInCustomerTx(tx, {
      tenantSlug: params.tenantSlug,
      name: preMeta.customerName,
      phone: preMeta.customerPhone,
      email: preMeta.customerEmail,
      customerCardCode: preMeta.customerCardCode,
      isWalkInGuest: Boolean(preMeta.isWalkInGuest),
      createIfMissing: true,
    })
  );

  const hydratedPre = await prisma.$transaction((tx) => hydrateWalkInTicketTx(tx, preRow));
  if (!hydratedPre) throw new Error("GATE_TICKET_NOT_FOUND");

  const isCashGuest = Boolean(
    preMeta.isWalkInGuest || resolvedCustomer.customer?.code === WALKIN_CASH_GUEST_CODE
  );
  const displayCustomerName = isCashGuest
    ? preMeta.customerName
    : resolvedCustomer.customer?.nameAr || preMeta.customerName;

  const preferredTreasuryId = await resolveInternalTreasuryForPaymentMethod({
    tenantSlug: params.tenantSlug,
    paymentMethodId: preMeta.preferredPaymentMethodId,
  });
  const creditEligibleForDraft =
    !isCashGuest &&
    preMeta.preferredPaymentMethodChannelType === "CREDIT_ELIGIBLE" &&
    (
      await isCustomerCreditEligibleTx(prisma, {
        tenantSlug: params.tenantSlug,
        customerId: resolvedCustomer.customer?.id ?? preRow.customerId,
      })
    ).eligible;
  const preferredPaymentNoteSuffix = preMeta.preferredPaymentMethodLabelAr
    ? ` | وسيلة الدفع المفضلة: ${preMeta.preferredPaymentMethodLabelAr}${preMeta.paymentReference ? ` (مرجع: ${preMeta.paymentReference})` : ""}`
    : "";

  const draft = await saveDraftSalesInvoice({
    tenantSlug: params.tenantSlug,
    draftId: preRow.linkedDraftId ?? null,
    ticketId: `gate-${preRow.id}`,
    ticketLabel: `بوابة ${preMeta.queueToken}${preMeta.sessionSequence > 1 ? ` (جلسة #${preMeta.sessionSequence})` : ""} — ${displayCustomerName}`,
    visitSessionId: preMeta.visitSessionId,
    sessionSequence: preMeta.sessionSequence,
    customerId: isCashGuest ? null : resolvedCustomer.customer?.id ?? preRow.customerId,
    buyerMode: isCashGuest ? "WALKIN_CASH" : "PERMANENT",
    walkInBuyerName: isCashGuest ? preMeta.customerName : displayCustomerName,
    walkInBuyerPhone: preMeta.customerPhone || resolvedCustomer.customer?.phone || "",
    warehouseId: params.warehouseId ?? null,
    fulfillmentMode:
      params.fulfillmentMode ||
      (preMeta.stagingHint === "WAREHOUSE_STAGING"
        ? "QUEUE_OUTBOUND_PICK"
        : preMeta.fulfillmentMode) ||
      "DIRECT_COUNTER_DISPATCH",
    settlementMode: creditEligibleForDraft ? "CREDIT" : "CASH",
    treasuryAccountId: preferredTreasuryId || undefined,
    preferredPaymentMethodId: preMeta.preferredPaymentMethodId,
    preferredPaymentMethodLabelAr: preMeta.preferredPaymentMethodLabelAr,
    preferredPaymentMethodChannelType: preMeta.preferredPaymentMethodChannelType,
    paymentReference: preMeta.paymentReference,
    currency: preMeta.currency || "YER",
    date: new Date().toISOString().slice(0, 10),
    notes: `مستورد من بوابة العملاء الحضورية (${preMeta.queueToken} / ${preRow.requestNumber})${preRow.pickupNotes ? ` — ${preRow.pickupNotes}` : ""}${preferredPaymentNoteSuffix}`,
    softHoldEnabled: Boolean(params.softHoldEnabled),
    softHoldTtlMinutes: params.softHoldTtlMinutes ?? 30,
    items: hydratedPre.lines.map((l) => ({
      itemId: l.itemId,
      sku: l.sku,
      description: l.description,
      unitId: l.unitId,
      unitCode: l.unitCode,
      unitLabel: l.unitLabel,
      customUnitLabel: l.unitCode === "OTHER" ? l.unitLabel : "",
      factorToBase: l.factorToBase,
      pricingMode: l.pricingMode,
      requestedAmount: l.requestedAmount ?? null,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      warehouseId: params.warehouseId ?? null,
    })),
    actor: params.actor,
  });

  const ticket = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const nextMeta: WalkInGateMetadata = {
      ...preMeta,
      gateState: "STAFF_CONFIRMED",
      customerName: displayCustomerName,
      customerPhone: isCashGuest
        ? preMeta.customerPhone
        : resolvedCustomer.customer?.phone || preMeta.customerPhone,
      isWalkInGuest: isCashGuest,
      confirmedAt: now.toISOString(),
      confirmedByName: params.actor.userDisplay,
      fulfillmentMode: params.fulfillmentMode || preMeta.fulfillmentMode || "DIRECT_COUNTER_DISPATCH",
    };

    const updated = await tx.clientGoodsRequest.update({
      where: { id: preRow.id },
      data: {
        customerId: resolvedCustomer.customer?.id ?? preRow.customerId,
        linkedDraftId: draft.id,
        status: mapGateStateToRequestStatus("STAFF_CONFIRMED"),
        lifecycleStatus: mapGateStateToLifecycle("STAFF_CONFIRMED"),
        totalConfirmed: draft.totalAmount,
        reviewedById: params.actor.userId ?? null,
        reviewedByName: params.actor.userDisplay,
        reviewedAt: now,
        customDataJson: JSON.stringify(nextMeta),
      },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
    });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_STAFF_CONFIRMED_DRAFT",
      entityReference: preRow.requestNumber,
      details: `[tenant:${params.tenantSlug}] [session:${preMeta.visitSessionId}#${preMeta.sessionSequence}] اعتماد طلب البوابة ${preMeta.queueToken} وتحويله إلى مسودة بيع مباشر ${draft.invoiceNumber} (بدون قيد محاسبي حتى الدفع)`,
    });

    return (await hydrateWalkInTicketTx(tx, updated))!;
  });

  return {
    ticket,
    draftId: draft.id,
    draftNumber: draft.invoiceNumber,
  };
}

/**
 * Staff batch handoff for a chained `visitSessionId`:
 * - `mode: "SEPARATE"` confirms each open ticket in the session into its own DirectSalesInvoiceComposer draft tab.
 * - `mode: "MERGED"` combines all open tickets in the session into ONE canonical DRAFT SalesInvoice (zero JournalEntry until payment).
 */
export async function confirmVisitSessionToDrafts(params: {
  tenantSlug: string;
  visitSessionId: string;
  mode: "SEPARATE" | "MERGED";
  warehouseId?: string | null;
  fulfillmentMode?: DirectSalesFulfillmentMode;
  softHoldEnabled?: boolean;
  softHoldTtlMinutes?: number;
  actor: WalkInActor;
}): Promise<{
  mode: "SEPARATE" | "MERGED";
  visitSessionId: string;
  draftIds: string[];
  draftNumbers: string[];
  tickets: WalkInGateTicketView[];
}> {
  const cleanSessionId = sanitizeVisitSessionId(params.visitSessionId);
  if (!cleanSessionId) {
    throw new Error("VISIT_SESSION_REQUIRED: معرف جلسة الزيارة غير صالح.");
  }

  const rows = await prisma.clientGoodsRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      customDataJson: { contains: `"visitSessionId":"${cleanSessionId}"` },
    },
    include: { lines: { orderBy: { lineOrder: "asc" } } },
    orderBy: { createdAt: "asc" },
  });

  const hydratedAll = await prisma.$transaction(async (tx) => {
    const out: Array<{
      row: (typeof rows)[number];
      meta: WalkInGateMetadata;
      view: WalkInGateTicketView;
    }> = [];
    for (const row of rows) {
      const meta = parseWalkInGateMeta(row.customDataJson);
      if (!meta || meta.visitSessionId !== cleanSessionId) continue;
      if (["CANCELLED", "EXITED", "PAID_COLLECTED"].includes(meta.gateState)) continue;
      const view = await hydrateWalkInTicketTx(tx, row);
      if (view && view.lines.length > 0) {
        out.push({ row, meta, view });
      }
    }
    return out.sort((a, b) => a.meta.sessionSequence - b.meta.sessionSequence);
  });

  if (hydratedAll.length === 0) {
    throw new Error("GATE_SESSION_EMPTY: لا توجد تذاكر مفتوحة بأصناف ضمن هذه الجلسة.");
  }

  if (params.mode === "SEPARATE") {
    const draftIds: string[] = [];
    const draftNumbers: string[] = [];
    const tickets: WalkInGateTicketView[] = [];
    for (const entry of hydratedAll) {
      const res = await confirmWalkInTicketToDraft({
        tenantSlug: params.tenantSlug,
        ticketId: entry.row.id,
        warehouseId: params.warehouseId ?? null,
        fulfillmentMode: params.fulfillmentMode,
        softHoldEnabled: params.softHoldEnabled,
        softHoldTtlMinutes: params.softHoldTtlMinutes,
        actor: params.actor,
      });
      draftIds.push(res.draftId);
      draftNumbers.push(res.draftNumber);
      tickets.push(res.ticket);
    }
    return {
      mode: "SEPARATE",
      visitSessionId: cleanSessionId,
      draftIds,
      draftNumbers,
      tickets,
    };
  }

  // MERGED mode: release any prior separate drafts on these tickets first, then create ONE merged draft
  const priorDraftIds = Array.from(
    new Set(
      hydratedAll
        .map((e) => e.row.linkedDraftId)
        .filter((id): id is string => Boolean(id))
    )
  );
  for (const oldDraftId of priorDraftIds) {
    await deleteDraftSalesInvoice({
      tenantSlug: params.tenantSlug,
      draftId: oldDraftId,
      actor: params.actor,
    }).catch(() => null);
  }

  const primary = hydratedAll[0];
  const resolvedCustomer = await prisma.$transaction((tx) =>
    matchOrCreateWalkInCustomerTx(tx, {
      tenantSlug: params.tenantSlug,
      name: primary.meta.customerName,
      phone: primary.meta.customerPhone,
      email: primary.meta.customerEmail,
      customerCardCode: primary.meta.customerCardCode,
      isWalkInGuest: Boolean(primary.meta.isWalkInGuest),
      createIfMissing: true,
    })
  );

  const tokensLabel = hydratedAll.map((e) => e.meta.queueToken).join(" + ");
  const hasWarehouseHint = hydratedAll.some((e) => e.meta.stagingHint === "WAREHOUSE_STAGING");
  const effectiveFulfillment: DirectSalesFulfillmentMode =
    params.fulfillmentMode ||
    (hasWarehouseHint ? "QUEUE_OUTBOUND_PICK" : "DIRECT_COUNTER_DISPATCH");

  const mergedItems = hydratedAll.flatMap((entry) =>
    entry.view.lines.map((l) => ({
      itemId: l.itemId,
      sku: l.sku,
      description: l.description,
      unitId: l.unitId,
      unitCode: l.unitCode,
      unitLabel: l.unitLabel,
      customUnitLabel: l.unitCode === "OTHER" ? l.unitLabel : "",
      factorToBase: l.factorToBase,
      pricingMode: l.pricingMode,
      requestedAmount: l.requestedAmount ?? null,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      warehouseId: params.warehouseId ?? null,
    }))
  );

  const mergedPreferred =
    hydratedAll.find((e) => Boolean(e.meta.preferredPaymentMethodId))?.meta || primary.meta;
  const mergedTreasuryId = await resolveInternalTreasuryForPaymentMethod({
    tenantSlug: params.tenantSlug,
    paymentMethodId: mergedPreferred.preferredPaymentMethodId,
  });

  const mergedDraft = await saveDraftSalesInvoice({
    tenantSlug: params.tenantSlug,
    draftId: null,
    ticketId: `gate-session-${cleanSessionId}`,
    ticketLabel: `جلسة مدمجة (${tokensLabel})`,
    visitSessionId: cleanSessionId,
    sessionSequence: hydratedAll.length,
    customerId: resolvedCustomer.customer?.id ?? primary.row.customerId,
    warehouseId: params.warehouseId ?? null,
    fulfillmentMode: effectiveFulfillment,
    settlementMode: "CASH",
    treasuryAccountId: mergedTreasuryId || undefined,
    preferredPaymentMethodId: mergedPreferred.preferredPaymentMethodId,
    preferredPaymentMethodLabelAr: mergedPreferred.preferredPaymentMethodLabelAr,
    preferredPaymentMethodChannelType: mergedPreferred.preferredPaymentMethodChannelType,
    paymentReference: mergedPreferred.paymentReference,
    currency: primary.meta.currency || "YER",
    date: new Date().toISOString().slice(0, 10),
    notes: `دمج ${hydratedAll.length} طلبات من جلسة الزيارة (${cleanSessionId}: ${tokensLabel})${mergedPreferred.preferredPaymentMethodLabelAr ? ` | وسيلة الدفع المفضلة: ${mergedPreferred.preferredPaymentMethodLabelAr}${mergedPreferred.paymentReference ? ` (مرجع: ${mergedPreferred.paymentReference})` : ""}` : ""}`,
    softHoldEnabled: Boolean(params.softHoldEnabled),
    softHoldTtlMinutes: params.softHoldTtlMinutes ?? 30,
    items: mergedItems,
    actor: params.actor,
  });

  const updatedTickets = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const out: WalkInGateTicketView[] = [];
    for (const entry of hydratedAll) {
      const nextMeta: WalkInGateMetadata = {
        ...entry.meta,
        gateState: "STAFF_CONFIRMED",
        confirmedAt: now.toISOString(),
        confirmedByName: params.actor.userDisplay,
        fulfillmentMode: effectiveFulfillment,
      };
      const upd = await tx.clientGoodsRequest.update({
        where: { id: entry.row.id },
        data: {
          customerId: resolvedCustomer.customer?.id ?? entry.row.customerId,
          linkedDraftId: mergedDraft.id,
          status: mapGateStateToRequestStatus("STAFF_CONFIRMED"),
          lifecycleStatus: mapGateStateToLifecycle("STAFF_CONFIRMED"),
          reviewedById: params.actor.userId ?? null,
          reviewedByName: params.actor.userDisplay,
          reviewedAt: now,
          customDataJson: JSON.stringify(nextMeta),
        },
        include: { lines: { orderBy: { lineOrder: "asc" } } },
      });
      const h = await hydrateWalkInTicketTx(tx, upd);
      if (h) out.push(h);
    }

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_SESSION_MERGED_DRAFT",
      entityReference: mergedDraft.invoiceNumber,
      details: `[tenant:${params.tenantSlug}] [session:${cleanSessionId}] دمج ${hydratedAll.length} طلبات (${tokensLabel}) في مسودة بيع مباشر واحدة ${mergedDraft.invoiceNumber} (بدون قيد محاسبي حتى الدفع)`,
    });
    return out;
  });

  return {
    mode: "MERGED",
    visitSessionId: cleanSessionId,
    draftIds: [mergedDraft.id],
    draftNumbers: [mergedDraft.invoiceNumber],
    tickets: updatedTickets,
  };
}

/**
 * Transitions walk-in gate status (PREPARING, READY_FOR_PAYMENT, EXITED, CANCELLED).
 * Cancelling releases any linked DRAFT soft stock holds cleanly.
 */
export async function transitionWalkInGateStatus(params: {
  tenantSlug: string;
  ticketId: string;
  nextState: "PREPARING" | "READY_FOR_PAYMENT" | "EXITED" | "CANCELLED";
  reason?: string;
  actor: WalkInActor;
}): Promise<WalkInGateTicketView> {
  const preRow = await prisma.clientGoodsRequest.findFirst({
    where: { id: params.ticketId, tenantSlug: params.tenantSlug },
    include: { lines: { orderBy: { lineOrder: "asc" } } },
  });
  if (!preRow) throw new Error("GATE_TICKET_NOT_FOUND: تذكرة البوابة غير موجودة.");
  const preMeta = parseWalkInGateMeta(preRow.customDataJson);
  if (!preMeta) throw new Error("GATE_TICKET_NOT_FOUND");

  const allowed = VALID_TRANSITIONS[preMeta.gateState] || [];
  if (!allowed.includes(params.nextState)) {
    throw new Error(
      `INVALID_STATE_TRANSITION: لا يمكن الانتقال من (${preMeta.gateState}) إلى (${params.nextState}).`
    );
  }

  // If cancelling a ticket with a linked DRAFT invoice, release soft stock holds & delete draft first
  if (params.nextState === "CANCELLED" && preRow.linkedDraftId) {
    await deleteDraftSalesInvoice({
      tenantSlug: params.tenantSlug,
      draftId: preRow.linkedDraftId,
      actor: params.actor,
    }).catch(() => null);
  }

  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const nextMeta: WalkInGateMetadata = {
      ...preMeta,
      gateState: params.nextState,
      ...(params.nextState === "PREPARING" ? { preparingAt: now.toISOString() } : {}),
      ...(params.nextState === "READY_FOR_PAYMENT" ? { readyForPaymentAt: now.toISOString() } : {}),
      ...(params.nextState === "EXITED" ? { exitedAt: now.toISOString() } : {}),
      ...(params.nextState === "CANCELLED"
        ? { cancelledAt: now.toISOString(), cancelReason: params.reason?.trim() || null }
        : {}),
    };

    const updated = await tx.clientGoodsRequest.update({
      where: { id: preRow.id },
      data: {
        status: mapGateStateToRequestStatus(params.nextState),
        lifecycleStatus: mapGateStateToLifecycle(params.nextState),
        ...(params.nextState === "READY_FOR_PAYMENT" ? { readyAt: now } : {}),
        ...(params.nextState === "EXITED"
          ? { handedOverById: params.actor.userId ?? null, handedOverByName: params.actor.userDisplay, handedOverAt: now }
          : {}),
        ...(params.nextState === "CANCELLED" ? { linkedDraftId: null } : {}),
        ...(params.reason ? { staffNotes: params.reason.trim() } : {}),
        customDataJson: JSON.stringify(nextMeta),
      },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
    });

    const auditActionMap = {
      PREPARING: "KIOSK_STATUS_PREPARING",
      READY_FOR_PAYMENT: "KIOSK_READY_FOR_PAYMENT",
      EXITED: "KIOSK_EXITED",
      CANCELLED: "KIOSK_CANCELLED",
    } as const;

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: auditActionMap[params.nextState],
      entityReference: preRow.requestNumber,
      details: `[tenant:${params.tenantSlug}] تحديث حالة تذكرة البوابة ${preMeta.queueToken} (${preMeta.customerName}) -> ${params.nextState}${params.reason ? ` (${params.reason.trim()})` : ""}`,
    });

    return (await hydrateWalkInTicketTx(tx, updated))!;
  });
}

/**
 * Step 5 (Staff): Atomic cash/split payment & collection (PAID_COLLECTED).
 * Settles through canonical convertDraftSalesInvoice OR postSalesInvoice + single canonical ReceiptVoucher
 * + DR COGS / CR Inventory (or QUEUE_OUTBOUND_PICK). Never creates duplicate InstallmentVoucher.
 */
export async function collectAndPayWalkInTicket(params: {
  tenantSlug: string;
  ticketId: string;
  warehouseId?: string | null;
  treasuryAccountId?: string | null;
  fulfillmentMode?: DirectSalesFulfillmentMode;
  creditPaid?: number;
  tenderedCash?: number | null;
  currency?: string;
  date?: string;
  notes?: string;
  overrideCreditLimit?: boolean;
  skipApprovalCheck?: boolean;
  actor: WalkInActor;
}) {
  const preRow = await prisma.clientGoodsRequest.findFirst({
    where: { id: params.ticketId, tenantSlug: params.tenantSlug },
    include: { lines: { orderBy: { lineOrder: "asc" } } },
  });
  if (!preRow) throw new Error("GATE_TICKET_NOT_FOUND: تذكرة البوابة غير موجودة.");
  const preMeta = parseWalkInGateMeta(preRow.customDataJson);
  if (!preMeta) throw new Error("GATE_TICKET_NOT_FOUND");
  if (preMeta.gateState === "PAID_COLLECTED" || preMeta.gateState === "EXITED") {
    throw new Error("GATE_TICKET_ALREADY_PAID: تم تحصيل هذه التذكرة مسبقاً.");
  }
  if (preMeta.gateState === "CANCELLED") {
    throw new Error("GATE_TICKET_CANCELLED: لا يمكن تحصيل تذكرة ملغاة.");
  }

  const hydratedPre = await prisma.$transaction((tx) => hydrateWalkInTicketTx(tx, preRow));
  if (!hydratedPre || hydratedPre.lines.length === 0) {
    throw new Error("GATE_TICKET_EMPTY_LINES: لا توجد أصناف مسجلة للتحصيل في التذكرة.");
  }

  const resolvedCustomer = await prisma.$transaction((tx) =>
    matchOrCreateWalkInCustomerTx(tx, {
      tenantSlug: params.tenantSlug,
      name: preMeta.customerName,
      phone: preMeta.customerPhone,
      email: preMeta.customerEmail,
      customerCardCode: preMeta.customerCardCode,
      isWalkInGuest: Boolean(preMeta.isWalkInGuest),
      createIfMissing: true,
    })
  );
  if (!resolvedCustomer.customer) {
    throw new Error("CUSTOMER_NOT_FOUND: تعذر ربط العميل لإصدار الفاتورة.");
  }

  const totalAmount = round2Decimal(
    hydratedPre.lines.reduce((s, l) => dAdd(s, dMul(l.quantity, l.unitPrice, 4), 4), 0)
  );
  const creditPaid =
    params.creditPaid !== undefined ? Math.max(0, round2Decimal(params.creditPaid)) : totalAmount;
  const fulfillmentMode: DirectSalesFulfillmentMode =
    params.fulfillmentMode || preMeta.fulfillmentMode || "DIRECT_COUNTER_DISPATCH";
  const treasuryAccountId = params.treasuryAccountId || "t1";
  const currency = String(params.currency || preMeta.currency || "YER").toUpperCase();
  const saleDate = (params.date || new Date().toISOString().slice(0, 10)).slice(0, 10);

  let invoiceId = "";
  let invoiceNumber = "";
  let paidAmount = 0;
  let balanceDue = 0;
  let receiptId: string | null = null;
  let receiptVoucherNumber: string | null = null;
  let saleId = "";
  let outboundNumber: string | null = null;
  let hasCogsJournal = false;
  let tenderedCash: number | null = null;
  let changeDue = 0;

  // Path A: Convert existing linked DRAFT SalesInvoice atomically
  const existingDraft = preRow.linkedDraftId
    ? await prisma.salesInvoice.findFirst({
      where: {
        id: preRow.linkedDraftId,
        tenantSlug: params.tenantSlug,
        status: "DRAFT",
      },
      select: { id: true },
    })
    : null;

  if (existingDraft) {
    const conv = await convertDraftSalesInvoice({
      tenantSlug: params.tenantSlug,
      draftId: existingDraft.id,
      customerId: resolvedCustomer.customer.id,
      warehouseId: params.warehouseId ?? null,
      fulfillmentMode,
      creditPaid,
      tenderedCash: params.tenderedCash ?? null,
      treasuryAccountId,
      currency,
      date: saleDate,
      notes: params.notes || `تحصيل بوابة العملاء الحضورية (${preMeta.queueToken})`,
      overrideCreditLimit: params.overrideCreditLimit,
      skipApprovalCheck: params.skipApprovalCheck,
      actor: params.actor,
    });
    invoiceId = conv.invoice.id;
    invoiceNumber = conv.invoice.invoiceNumber;
    paidAmount = conv.invoice.paidAmount;
    balanceDue = conv.invoice.balanceDue;
    receiptId = conv.receipt?.id ?? null;
    receiptVoucherNumber = conv.receipt?.voucherNumber ?? null;
    saleId = conv.createdId;
    outboundNumber = conv.outboundOrder?.outboundNumber ?? null;
    hasCogsJournal = Boolean(conv.invoice.cogsJournalEntryId);
    tenderedCash = conv.tenderedCash;
    changeDue = conv.changeDue;
  } else {
    // Path B: Direct atomic posting via postSalesInvoice + single canonical ReceiptVoucher
    const posted = await prisma.$transaction(async (tx) => {
      const invRes = await postSalesInvoice({
        tx,
        customerId: resolvedCustomer.customer!.id,
        fulfillmentMode,
        items: hydratedPre.lines.map((l) => ({
          itemId: l.itemId,
          description: l.description,
          pricingMode: l.pricingMode,
          requestedAmount: l.requestedAmount ?? null,
          quantity: l.quantity,
          unitId: l.unitId,
          unitCode: l.unitCode,
          unitLabel: l.unitLabel,
          factorToBase: l.factorToBase,
          unitPrice: l.unitPrice,
          warehouseId: params.warehouseId ?? null,
        })),
        amount: totalAmount,
        currency,
        date: new Date(`${saleDate}T10:00:00Z`),
        overrideCreditLimit: params.overrideCreditLimit,
        creditPaidImmediate: creditPaid,
        notes: params.notes || `تحصيل بوابة العملاء الحضورية (${preMeta.queueToken})`,
        treasuryAccountId,
        salesOfficerId: params.actor.userId ?? null,
        salesOfficerTitle: params.actor.userDisplay,
        createdById: params.actor.userId ?? undefined,
        skipApprovalCheck: params.skipApprovalCheck,
        tenantSlug: params.tenantSlug,
      });

      let rcp: { id: string; voucherNumber: string } | null = null;
      if (creditPaid > 0) {
        const refNo = `RV-GATE-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
        const rcpRes = await postCustomerReceipt({
          tx,
          customerId: resolvedCustomer.customer!.id,
          invoiceId: invRes.invoice.id,
          treasuryId: treasuryAccountId,
          amount: creditPaid,
          currency,
          date: new Date(`${saleDate}T10:05:00Z`),
          referenceNumber: refNo,
          notes: `تحصيل نقدي عبر بوابة العملاء الحضورية (${preMeta.queueToken})`,
          createdById: params.actor.userId ?? undefined,
          skipApprovalCheck: params.skipApprovalCheck,
          tenantSlug: params.tenantSlug,
        });
        rcp = { id: rcpRes.receipt.id, voucherNumber: rcpRes.receipt.voucherNumber };
      }

      const year = new Date(saleDate).getFullYear() || new Date().getUTCFullYear();
      const seqNum = (await tx.saleTransaction.count({ where: { sequenceNumber: { startsWith: `SO-${year}-` } } })) + 1;
      const sequenceNumber = `SO-${year}-${String(seqNum).padStart(4, "0")}-${crypto.randomBytes(1).toString("hex").toUpperCase()}`;
      const totalQty = hydratedPre.lines.reduce((s, l) => s + l.quantity, 0);
      const sale = await tx.saleTransaction.create({
        data: {
          sequenceNumber,
          dailyBatchLabel: `بوابة حضورية ${preMeta.queueToken}`,
          salesOfficerId: params.actor.userId ?? null,
          salesOfficerTitle: params.actor.userDisplay,
          revenueAccountCode: invRes.invoice.revenueAccountCode || "411101",
          treasuryAccountId,
          harvestName: "مبيعات تجارية مباشرة",
          saleBatchLabel: `بوابة حضورية ${preMeta.queueToken}`,
          customerId: resolvedCustomer.customer!.id,
          customerName: resolvedCustomer.customer!.nameAr,
          customerPhone: resolvedCustomer.customer!.phone,
          productGrade:
            hydratedPre.lines.length === 1
              ? hydratedPre.lines[0].description
              : `فاتورة بوابة (${hydratedPre.lines.length} أصناف)`,
          bundlesCount: Math.max(1, Math.round(totalQty)),
          unitPrice: totalQty > 0 ? round4Decimal(totalAmount / totalQty) : totalAmount,
          totalAmount,
          creditPaid,
          debitReceivable: Math.max(0, round2Decimal(dSub(totalAmount, creditPaid, 2))),
          saleDate,
          receiptVoucherNo: rcp?.voucherNumber || "",
          notes: params.notes || "",
          journalEntryId: invRes.journalEntry.id,
        },
      });
      await syncPublishedCatalogStockTx(tx).catch(() => null);
      return { invRes, rcp, sale };
    });

    const cashSummary = computeTenderedCashSummary({
      paidAmount: creditPaid,
      tenderedCash: params.tenderedCash ?? null,
    });
    invoiceId = posted.invRes.invoice.id;
    invoiceNumber = posted.invRes.invoice.invoiceNumber;
    paidAmount = Math.min(Number(posted.invRes.invoice.totalAmount), creditPaid);
    balanceDue = Math.max(0, round2Decimal(Number(posted.invRes.invoice.totalAmount) - paidAmount));
    receiptId = posted.rcp?.id ?? null;
    receiptVoucherNumber = posted.rcp?.voucherNumber ?? null;
    saleId = posted.sale.id;
    outboundNumber = posted.invRes.outboundOrder?.outboundNumber ?? null;
    hasCogsJournal = Boolean(posted.invRes.cogsJournalEntryId);
    tenderedCash = cashSummary.tenderedCash;
    changeDue = cashSummary.changeDue;
  }

  // Update ticket state to PAID_COLLECTED + fetch QR verification hash
  const ticket = await prisma.$transaction(async (tx) => {
    const invRow = await tx.salesInvoice.findUnique({
      where: { id: invoiceId },
      select: { qrVerificationHash: true },
    });
    const now = new Date();
    const isCashGuestPay = Boolean(
      preMeta.isWalkInGuest || resolvedCustomer.customer!.code === WALKIN_CASH_GUEST_CODE
    );
    const nextMeta: WalkInGateMetadata = {
      ...preMeta,
      gateState: "PAID_COLLECTED",
      customerName: isCashGuestPay ? preMeta.customerName : resolvedCustomer.customer!.nameAr,
      customerPhone: isCashGuestPay ? preMeta.customerPhone : resolvedCustomer.customer!.phone,
      isWalkInGuest: isCashGuestPay,
      paidAt: now.toISOString(),
      invoiceNumber,
      receiptVoucherNumber,
      outboundNumber,
      qrVerificationHash: invRow?.qrVerificationHash ?? null,
      tenderedCash,
      changeDue,
      paidAmount,
      balanceDue,
      currency,
      fulfillmentMode,
    };

    const updated = await tx.clientGoodsRequest.update({
      where: { id: preRow.id },
      data: {
        customerId: resolvedCustomer.customer!.id,
        linkedDraftId: null,
        linkedInvoiceId: invoiceId,
        linkedReceiptId: receiptId,
        linkedSaleId: saleId,
        status: mapGateStateToRequestStatus("PAID_COLLECTED"),
        lifecycleStatus: mapGateStateToLifecycle("PAID_COLLECTED"),
        totalConfirmed: totalAmount,
        customDataJson: JSON.stringify(nextMeta),
      },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
    });

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "KIOSK_PAID_COLLECTED",
      entityReference: preRow.requestNumber,
      details: `[tenant:${params.tenantSlug}] [session:${preMeta.visitSessionId}#${preMeta.sessionSequence}] تحصيل وتقفيل تذكرة البوابة ${preMeta.queueToken} -> فاتورة ${invoiceNumber}${receiptVoucherNumber ? ` / سند قبض ${receiptVoucherNumber}` : ""} (${totalAmount} ${currency}، مدفوع ${paidAmount}${tenderedCash !== null ? `، مستلم ${tenderedCash} / باقي ${changeDue}` : ""})`,
    });

    return (await hydrateWalkInTicketTx(tx, updated))!;
  });

  return {
    ticket,
    invoice: {
      id: invoiceId,
      invoiceNumber,
      totalAmount,
      paidAmount,
      balanceDue,
      currency,
      hasCogsJournal,
      qrVerificationHash: ticket.qrVerificationHash,
    },
    receipt: receiptId
      ? { id: receiptId, voucherNumber: receiptVoucherNumber!, amount: paidAmount }
      : null,
    outboundNumber,
    tenderedCash,
    changeDue,
  };
}

/**
 * Lists tenant-scoped walk-in gate tickets for the staff Gate Queue UI.
 */
export async function listWalkInGateTickets(params: {
  tenantSlug: string;
  dateYmd?: string | null;
  includeCompleted?: boolean;
}): Promise<{
  tickets: WalkInGateTicketView[];
  counts: Record<string, number>;
}> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.clientGoodsRequest.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        customDataJson: { contains: WALKIN_GATE_META_KIND },
      },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
      orderBy: { createdAt: "desc" },
      take: 150,
    });

    const tickets: WalkInGateTicketView[] = [];
    const counts: Record<string, number> = {
      PENDING_ENTRY_APPROVAL: 0,
      GATE_APPROVED: 0,
      SELF_REGISTERED: 0,
      STAFF_CONFIRMED: 0,
      PREPARING: 0,
      READY_FOR_PAYMENT: 0,
      PAID_COLLECTED: 0,
      EXITED: 0,
      CANCELLED: 0,
    };

    for (const r of rows) {
      const t = await hydrateWalkInTicketTx(tx, r);
      if (!t) continue;
      if (params.dateYmd && t.queueDate !== params.dateYmd) continue;
      counts[t.gateState] = (counts[t.gateState] || 0) + 1;
      if (
        !params.includeCompleted &&
        (t.gateState === "CANCELLED" || t.gateState === "EXITED")
      ) {
        // Still include today's EXITED so staff sees "تم الاستلام والخروج" bucket cleanly
        if (t.gateState === "CANCELLED") continue;
      }
      tickets.push(t);
    }

    // Populate sessionTotalCount across chained tickets sharing the same visitSessionId
    const sessionCounts = new Map<string, number>();
    for (const t of tickets) {
      sessionCounts.set(t.visitSessionId, (sessionCounts.get(t.visitSessionId) || 0) + 1);
    }
    for (const t of tickets) {
      t.sessionTotalCount = sessionCounts.get(t.visitSessionId) || 1;
    }

    return { tickets, counts };
  });
}

/**
 * Fetches a single walk-in gate ticket safely for either the paired kiosk device or staff.
 */
export async function getWalkInGateTicketById(params: {
  tenantSlug: string;
  ticketId: string;
  deviceId?: string | null;
}): Promise<WalkInGateTicketView | null> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.clientGoodsRequest.findFirst({
      where: { id: params.ticketId, tenantSlug: params.tenantSlug },
      include: { lines: { orderBy: { lineOrder: "asc" } } },
    });
    if (!row) return null;
    const ticket = await hydrateWalkInTicketTx(tx, row);
    if (!ticket) return null;
    if (params.deviceId && ticket.deviceId && ticket.deviceId !== params.deviceId) {
      return null;
    }
    return ticket;
  });
}
