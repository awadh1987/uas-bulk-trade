import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizeClientPhone } from "@/lib/clientPortal/clientAuth";
import { ensureCustomerWithAccountTx } from "@/lib/accounting/ledgerService";
import { staffProvisionPortalAccountForCustomer } from "@/lib/clientPortal/portalService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { round2Decimal } from "@/lib/decimalMath";

export const WALKIN_CASH_GUEST_CODE = "WALKIN-CASH-GUEST";
export const WALKIN_CASH_GUEST_ACCOUNT_NAME = "عميل حضوري نقدي (كاشير مباشر)";
export const WALKIN_CASH_GUEST_DEFAULT_LABEL = "عميل نقدي سريع";
export const KIOSK_PORTAL_ACCOUNT_REQUEST_KIND = "KIOSK_PORTAL_ACCOUNT_REQUEST_V1";

const GENERIC_WALKIN_PLACEHOLDER_NAMES = new Set([
  "",
  "عميل نقدي",
  "عميل نقدي سريع",
  "عميل حضوري نقدي",
  "عميل حضوري نقدي (كاشير مباشر)",
  "عميل بيع مباشر (مسودة)",
  "عميل نقدي مباشر",
  "بدون عميل محدد",
]);

export interface WalkInPolicyActor {
  userId?: string | null;
  userRole: string;
  userDisplay: string;
}

export interface PermanentCustomerMatchView {
  id: string;
  code: string;
  nameAr: string;
  phone: string;
  creditLimit: number;
  totalReceivable: number;
  accountCode: string | null;
  portalAccount: {
    id: string;
    status: string;
    email: string;
    phone: string;
  } | null;
}

export interface DirectSaleCustomerResolution {
  customer: {
    id: string;
    code: string;
    name: string;
    nameAr: string;
    phone: string;
    creditLimit: number;
    accountCode: string | null;
  };
  isWalkInCashGuest: boolean;
  walkInBuyerName: string;
  walkInBuyerPhone: string;
  wasAutoPromotedOnCredit: boolean;
  reusedExistingByPhone: boolean;
}

export interface KioskPortalAccountRequestMetadata {
  __kind: typeof KIOSK_PORTAL_ACCOUNT_REQUEST_KIND;
  requestStatus: "PENDING_STAFF_APPROVAL" | "APPROVED" | "REJECTED";
  customerName: string;
  customerPhone: string;
  normalizedPhone: string;
  customerEmail: string;
  deviceId: string;
  deviceLabel: string;
  sourceTicketId: string | null;
  sourceQueueToken: string | null;
  notes: string;
  reviewedByName: string | null;
  reviewedAt: string | null;
  rejectedReason: string | null;
  provisionedCustomerId: string | null;
  provisionedCustomerCode: string | null;
  provisionedAccountCode: string | null;
  provisionedPortalAccountId: string | null;
  activationExpiresAt: string | null;
}

export interface KioskPortalAccountRequestView {
  id: string;
  requestNumber: string;
  tenantSlug: string;
  requestStatus: "PENDING_STAFF_APPROVAL" | "APPROVED" | "REJECTED";
  customerName: string;
  customerPhone: string;
  normalizedPhone: string;
  customerEmail: string;
  deviceId: string;
  deviceLabel: string;
  sourceTicketId: string | null;
  sourceQueueToken: string | null;
  notes: string;
  reviewedByName: string | null;
  reviewedAt: string | null;
  rejectedReason: string | null;
  provisionedCustomerId: string | null;
  provisionedCustomerCode: string | null;
  provisionedAccountCode: string | null;
  provisionedPortalAccountId: string | null;
  activationExpiresAt: string | null;
  createdAt: string;
}

function advisoryLockPair(scopeKey: string): { hi: number; lo: number } {
  const digest = crypto.createHash("sha256").update(scopeKey, "utf8").digest();
  return {
    hi: digest.readInt32BE(0),
    lo: digest.readInt32BE(4),
  };
}

export function buildNormalizedPhoneVariants(rawPhone?: string | null): {
  raw: string;
  normalized: string;
  valid: boolean;
  variants: string[];
  last9: string;
} {
  const raw = String(rawPhone || "").trim();
  const digits = raw.replace(/\D/g, "");
  const check = normalizeClientPhone(raw);
  const normalized = check.normalized || digits;
  const set = new Set<string>();
  if (raw) set.add(raw);
  if (digits) set.add(digits);
  if (normalized) {
    set.add(normalized);
    if (normalized.startsWith("967") && normalized.length === 12) {
      set.add(normalized.slice(3));
      set.add(`0${normalized.slice(3)}`);
      set.add(`+${normalized}`);
    } else if (normalized.length === 9 && normalized.startsWith("7")) {
      set.add(`967${normalized}`);
      set.add(`+967${normalized}`);
      set.add(`0${normalized}`);
    } else if (normalized.length === 10 && normalized.startsWith("07")) {
      const bare9 = normalized.slice(1);
      set.add(bare9);
      set.add(`967${bare9}`);
      set.add(`+967${bare9}`);
    }
  }
  const last9 = normalized.length >= 8 ? normalized.slice(-9) : "";
  return {
    raw,
    normalized,
    valid: Boolean(check.valid),
    variants: Array.from(set).filter(Boolean),
    last9,
  };
}

/**
 * Ensures the single canonical tenant-scoped WALKIN-CASH-GUEST Customer + Gen-6 AR anchor exists.
 * Uses a PostgreSQL transaction-scoped advisory lock so concurrent cash sales never create duplicates.
 */
export async function ensureCanonicalWalkInCashGuestCustomerTx(
  tx: Prisma.TransactionClient,
  tenantSlug: string
): Promise<{
  id: string;
  code: string;
  name: string;
  nameAr: string;
  phone: string;
  creditLimit: number;
  account: { code: string } | null;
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
        { nameAr: WALKIN_CASH_GUEST_ACCOUNT_NAME },
      ],
    },
    include: { account: { select: { code: true } } },
  });
  if (existing) {
    return {
      id: existing.id,
      code: existing.code,
      name: existing.name,
      nameAr: existing.nameAr || existing.name,
      phone: existing.phone,
      creditLimit: Number(existing.creditLimit || 0),
      account: existing.account,
    };
  }

  const created = await ensureCustomerWithAccountTx(tx, {
    name: WALKIN_CASH_GUEST_ACCOUNT_NAME,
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
    name: updated.name,
    nameAr: updated.nameAr || updated.name,
    phone: updated.phone,
    creditLimit: Number(updated.creditLimit || 0),
    account: updated.account,
  };
}

/**
 * Finds existing permanent tenant Customer records matching a normalized phone number
 * (strictly excluding WALKIN-CASH-GUEST so walk-in cash anchors are never treated as named AR accounts).
 */
export async function findExistingPermanentCustomersByPhoneTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    phone: string;
    limit?: number;
  }
): Promise<PermanentCustomerMatchView[]> {
  const pv = buildNormalizedPhoneVariants(params.phone);
  if (pv.variants.length === 0 && !pv.last9) return [];

  const maxResults = Math.min(10, Math.max(1, params.limit || 5));

  // 1) Direct Customer phone variant matches
  const directRows = await tx.customer.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      isActive: true,
      code: { not: WALKIN_CASH_GUEST_CODE },
      OR: [
        ...(pv.variants.length > 0 ? [{ phone: { in: pv.variants } }] : []),
        ...(pv.last9 ? [{ phone: { contains: pv.last9 } }] : []),
      ],
    },
    include: {
      account: { select: { code: true } },
      invoices: {
        where: { status: { notIn: ["VOIDED", "DRAFT", "CANCELLED"] } },
        select: { balanceDue: true },
      },
    },
    take: maxResults * 2,
  });

  // 2) Also check ClientPortalAccount normalizedPhone links
  const portalMatches = await tx.clientPortalAccount
    .findMany({
      where: {
        tenantSlug: params.tenantSlug,
        customerId: { not: null },
        OR: [
          ...(pv.variants.length > 0
            ? [{ normalizedPhone: { in: pv.variants } }, { phone: { in: pv.variants } }]
            : []),
          ...(pv.last9 ? [{ normalizedPhone: { contains: pv.last9 } }] : []),
        ],
      },
      select: { id: true, customerId: true, status: true, email: true, phone: true },
      take: maxResults,
    })
    .catch(() => []);

  const byId = new Map<string, (typeof directRows)[number]>();
  for (const row of directRows) {
    const rowPv = buildNormalizedPhoneVariants(row.phone);
    const exactMatch =
      pv.variants.includes(row.phone) ||
      (pv.normalized && rowPv.normalized === pv.normalized) ||
      (pv.last9 && rowPv.last9 === pv.last9);
    if (exactMatch) {
      byId.set(row.id, row);
    }
  }

  const missingPortalCustIds = portalMatches
    .map((p) => p.customerId)
    .filter((cid): cid is string => typeof cid === "string" && cid.length > 0 && !byId.has(cid));
  if (missingPortalCustIds.length > 0) {
    const extraCusts = await tx.customer.findMany({
      where: {
        id: { in: missingPortalCustIds },
        tenantSlug: params.tenantSlug,
        isActive: true,
        code: { not: WALKIN_CASH_GUEST_CODE },
      },
      include: {
        account: { select: { code: true } },
        invoices: {
          where: { status: { notIn: ["VOIDED", "DRAFT", "CANCELLED"] } },
          select: { balanceDue: true },
        },
      },
    });
    for (const c of extraCusts) byId.set(c.id, c);
  }

  const matchedCustomers = Array.from(byId.values()).slice(0, maxResults);
  if (matchedCustomers.length === 0) return [];

  const custIds = matchedCustomers.map((c) => c.id);
  const allPortals = await tx.clientPortalAccount
    .findMany({
      where: {
        tenantSlug: params.tenantSlug,
        customerId: { in: custIds },
      },
      select: { id: true, customerId: true, status: true, email: true, phone: true },
      orderBy: { createdAt: "desc" },
    })
    .catch(() => []);
  const portalByCustId = new Map<string, (typeof allPortals)[number]>();
  for (const p of allPortals) {
    if (p.customerId && !portalByCustId.has(p.customerId)) {
      portalByCustId.set(p.customerId, p);
    }
  }

  return matchedCustomers.map((c) => {
    const totalReceivable = round2Decimal(
      c.invoices.reduce((sum, inv) => sum + Number(inv.balanceDue || 0), 0)
    );
    const portal = portalByCustId.get(c.id) || null;
    return {
      id: c.id,
      code: c.code,
      nameAr: c.nameAr || c.name,
      phone: c.phone,
      creditLimit: Number(c.creditLimit || 0),
      totalReceivable,
      accountCode: c.account?.code || null,
      portalAccount: portal
        ? {
            id: portal.id,
            status: portal.status,
            email: portal.email,
            phone: portal.phone,
          }
        : null,
    };
  });
}

/**
 * Resolves the canonical customer accounting target for a Direct Sale:
 * - Permanent customer selected -> uses that Customer + Gen-6 AR 112190xxx directly.
 * - Full CASH walk-in (`balanceDue <= 0.005`) -> anchors to canonical WALKIN-CASH-GUEST while preserving
 *   `walkInBuyerName` & `walkInBuyerPhone` (never pollutes Customer / COA tables).
 * - CREDIT (`آجل`) or SPLIT-deferred (`balanceDue > 0.005`) without a permanent customer ->
 *   automatically matches existing Customer by normalized phone first, or promotes to a new permanent
 *   Customer + Gen-6 AR `112190xxx` (logging `WALKIN_CREDIT_AUTO_PROMOTED` to `ImmutableAuditLog`).
 */
export async function resolveDirectSaleCustomerPolicyTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    explicitCustomerId?: string | null;
    buyerMode?: "WALKIN_CASH" | "PERMANENT" | null;
    walkInBuyerName?: string | null;
    walkInBuyerPhone?: string | null;
    totalAmount: number;
    creditPaid: number;
    costCenterId?: string | null;
    sourceReference?: string;
    actor: WalkInPolicyActor;
  }
): Promise<DirectSaleCustomerResolution> {
  const cleanName = String(params.walkInBuyerName || "").trim();
  const cleanPhoneRaw = String(params.walkInBuyerPhone || "").trim();
  const phoneInfo = buildNormalizedPhoneVariants(cleanPhoneRaw);
  const cleanPhone = phoneInfo.normalized || cleanPhoneRaw;

  const balanceDue = Math.max(0, round2Decimal(params.totalAmount - params.creditPaid));
  const requiresCreditReceivable = balanceDue > 0.005;

  // 1) Explicit permanent Customer selected
  if (params.explicitCustomerId && params.buyerMode !== "WALKIN_CASH") {
    const found = await tx.customer.findFirst({
      where: { id: params.explicitCustomerId, tenantSlug: params.tenantSlug },
      include: { account: { select: { code: true } } },
    });
    if (found && found.code !== WALKIN_CASH_GUEST_CODE) {
      return {
        customer: {
          id: found.id,
          code: found.code,
          name: found.name,
          nameAr: found.nameAr || found.name,
          phone: found.phone,
          creditLimit: Number(found.creditLimit || 0),
          accountCode: found.account?.code || null,
        },
        isWalkInCashGuest: false,
        walkInBuyerName: cleanName || found.nameAr || found.name,
        walkInBuyerPhone: cleanPhone || found.phone,
        wasAutoPromotedOnCredit: false,
        reusedExistingByPhone: false,
      };
    }
  }

  // 2) Full CASH walk-in sale -> use canonical WALKIN-CASH-GUEST anchor (zero permanent Customer/COA bloat)
  if (!requiresCreditReceivable) {
    const guest = await ensureCanonicalWalkInCashGuestCustomerTx(tx, params.tenantSlug);
    return {
      customer: {
        id: guest.id,
        code: guest.code,
        name: guest.name,
        nameAr: guest.nameAr,
        phone: guest.phone,
        creditLimit: guest.creditLimit,
        accountCode: guest.account?.code || null,
      },
      isWalkInCashGuest: true,
      walkInBuyerName: cleanName || WALKIN_CASH_GUEST_DEFAULT_LABEL,
      walkInBuyerPhone: cleanPhone,
      wasAutoPromotedOnCredit: false,
      reusedExistingByPhone: false,
    };
  }

  // 3) CREDIT (آجل) or SPLIT-DEFERRED (balanceDue > 0): MUST resolve or auto-promote a permanent Customer (112190xxx)
  if (cleanPhoneRaw) {
    const phoneMatches = await findExistingPermanentCustomersByPhoneTx(tx, {
      tenantSlug: params.tenantSlug,
      phone: cleanPhoneRaw,
      limit: 1,
    });
    if (phoneMatches.length > 0) {
      const matched = phoneMatches[0];
      const existingRow = await tx.customer.findUniqueOrThrow({
        where: { id: matched.id },
        include: { account: { select: { code: true } } },
      });
      await appendAuditLogTx(tx, {
        ...params.actor,
        actionType: "WALKIN_CREDIT_MATCHED_EXISTING_CUSTOMER",
        entityReference: params.sourceReference || existingRow.id,
        details: `[tenant:${params.tenantSlug}] ربط تلقائي للبيع الآجل/المقسم بالعميل الدائم القائم ${existingRow.nameAr} (${existingRow.code} / COA ${existingRow.account?.code || "112190xxx"}) عبر تطابق الجوال (${cleanPhone}) دون إنشاء حساب مكرر`,
      });
      return {
        customer: {
          id: existingRow.id,
          code: existingRow.code,
          name: existingRow.name,
          nameAr: existingRow.nameAr || existingRow.name,
          phone: existingRow.phone,
          creditLimit: Number(existingRow.creditLimit || 0),
          accountCode: existingRow.account?.code || null,
        },
        isWalkInCashGuest: false,
        walkInBuyerName: existingRow.nameAr || existingRow.name,
        walkInBuyerPhone: existingRow.phone || cleanPhone,
        wasAutoPromotedOnCredit: false,
        reusedExistingByPhone: true,
      };
    }
  }

  if (GENERIC_WALKIN_PLACEHOLDER_NAMES.has(cleanName)) {
    throw new Error(
      "CREDIT_REQUIRES_PERMANENT_CUSTOMER: البيع الآجل أو المقسم يتطلب اختيار عميل دائم أو إدخال اسم ورقم جوال العميل للترقية التلقائية إلى حساب ذمم (112190xxx)."
    );
  }

  // Lock on tenant + normalized phone/name to prevent race duplicates during concurrent credit auto-promotion
  const promoLock = advisoryLockPair(
    `walkin-promote:${params.tenantSlug}:${phoneInfo.last9 || cleanName.toLowerCase()}`
  );
  await tx
    .$executeRaw`SELECT pg_advisory_xact_lock(${promoLock.hi}::int4, ${promoLock.lo}::int4)`
    .catch(() => null);

  // Re-check phone after acquiring advisory lock
  if (cleanPhoneRaw) {
    const postLockMatches = await findExistingPermanentCustomersByPhoneTx(tx, {
      tenantSlug: params.tenantSlug,
      phone: cleanPhoneRaw,
      limit: 1,
    });
    if (postLockMatches.length > 0) {
      const row = await tx.customer.findUniqueOrThrow({
        where: { id: postLockMatches[0].id },
        include: { account: { select: { code: true } } },
      });
      return {
        customer: {
          id: row.id,
          code: row.code,
          name: row.name,
          nameAr: row.nameAr || row.name,
          phone: row.phone,
          creditLimit: Number(row.creditLimit || 0),
          accountCode: row.account?.code || null,
        },
        isWalkInCashGuest: false,
        walkInBuyerName: row.nameAr || row.name,
        walkInBuyerPhone: row.phone || cleanPhone,
        wasAutoPromotedOnCredit: false,
        reusedExistingByPhone: true,
      };
    }
  }

  const created = await ensureCustomerWithAccountTx(tx, {
    name: cleanName,
    phone: cleanPhone,
    costCenterId: params.costCenterId || undefined,
    tenantSlug: params.tenantSlug,
  });
  const hydrated = await tx.customer.findUniqueOrThrow({
    where: { id: created.id },
    include: { account: { select: { code: true } } },
  });

  // Auto-link any unlinked ClientPortalAccount matching normalized phone
  if (phoneInfo.valid && phoneInfo.normalized) {
    const unlinkedPortal = await tx.clientPortalAccount
      .findFirst({
        where: {
          tenantSlug: params.tenantSlug,
          customerId: null,
          OR: [{ normalizedPhone: phoneInfo.normalized }, { phone: phoneInfo.normalized }],
        },
        select: { id: true },
      })
      .catch(() => null);
    if (unlinkedPortal) {
      await tx.clientPortalAccount.update({
        where: { id: unlinkedPortal.id },
        data: { customerId: hydrated.id },
      });
    }
  }

  await appendAuditLogTx(tx, {
    ...params.actor,
    actionType: "WALKIN_CREDIT_AUTO_PROMOTED",
    entityReference: params.sourceReference || hydrated.id,
    details: `[tenant:${params.tenantSlug}] ترقية تلقائية لعميل البيع الآجل/المقسم (${hydrated.nameAr} — ${cleanPhone || "بدون جوال"}) إلى عميل دائم (${hydrated.code} / COA ${hydrated.account?.code || "112190xxx"}) برصيد آجل ${balanceDue}`,
  });

  return {
    customer: {
      id: hydrated.id,
      code: hydrated.code,
      name: hydrated.name,
      nameAr: hydrated.nameAr || hydrated.name,
      phone: hydrated.phone,
      creditLimit: Number(hydrated.creditLimit || 0),
      accountCode: hydrated.account?.code || null,
    },
    isWalkInCashGuest: false,
    walkInBuyerName: hydrated.nameAr || hydrated.name,
    walkInBuyerPhone: hydrated.phone || cleanPhone,
    wasAutoPromotedOnCredit: true,
    reusedExistingByPhone: false,
  };
}

/**
 * Explicit opt-in promotion: promotes a walk-in buyer into a permanent Customer (COA 112190xxx).
 * Strictly idempotent & duplicate-phone guarded.
 */
export async function promoteWalkInToPermanentCustomer(params: {
  tenantSlug: string;
  name: string;
  phone?: string | null;
  creditLimit?: number;
  sourceInvoiceId?: string | null;
  sourceTicketId?: string | null;
  actor: WalkInPolicyActor;
}): Promise<{
  customer: PermanentCustomerMatchView;
  alreadyExisted: boolean;
}> {
  const cleanName = String(params.name || "").trim();
  const cleanPhoneRaw = String(params.phone || "").trim();
  const phoneInfo = buildNormalizedPhoneVariants(cleanPhoneRaw);
  if (GENERIC_WALKIN_PLACEHOLDER_NAMES.has(cleanName) && !cleanPhoneRaw) {
    throw new Error("يرجى إدخال اسم العميل أو رقم الجوال قبل إضافته كعميل دائم.");
  }

  return prisma.$transaction(async (tx) => {
    const lock = advisoryLockPair(
      `walkin-optin-promote:${params.tenantSlug}:${phoneInfo.last9 || cleanName.toLowerCase()}`
    );
    await tx
      .$executeRaw`SELECT pg_advisory_xact_lock(${lock.hi}::int4, ${lock.lo}::int4)`
      .catch(() => null);

    if (cleanPhoneRaw) {
      const existingMatches = await findExistingPermanentCustomersByPhoneTx(tx, {
        tenantSlug: params.tenantSlug,
        phone: cleanPhoneRaw,
        limit: 1,
      });
      if (existingMatches.length > 0) {
        return { customer: existingMatches[0], alreadyExisted: true };
      }
    }

    if (GENERIC_WALKIN_PLACEHOLDER_NAMES.has(cleanName)) {
      throw new Error("يرجى إدخال اسم العميل الدائم.");
    }

    const created = await ensureCustomerWithAccountTx(tx, {
      name: cleanName,
      phone: phoneInfo.normalized || cleanPhoneRaw,
      tenantSlug: params.tenantSlug,
    });

    if (params.creditLimit !== undefined && Number(params.creditLimit) >= 0) {
      await tx.customer.update({
        where: { id: created.id },
        data: { creditLimit: round2Decimal(Number(params.creditLimit)) },
      });
    }

    // Auto-link any existing unlinked ClientPortalAccount matching normalized phone
    if (phoneInfo.valid && phoneInfo.normalized) {
      const unlinkedPortal = await tx.clientPortalAccount
        .findFirst({
          where: {
            tenantSlug: params.tenantSlug,
            customerId: null,
            OR: [{ normalizedPhone: phoneInfo.normalized }, { phone: phoneInfo.normalized }],
          },
          select: { id: true },
        })
        .catch(() => null);
      if (unlinkedPortal) {
        await tx.clientPortalAccount.update({
          where: { id: unlinkedPortal.id },
          data: { customerId: created.id },
        });
      }
    }

    const hydrated = await tx.customer.findUniqueOrThrow({
      where: { id: created.id },
      include: {
        account: { select: { code: true } },
        invoices: {
          where: { status: { notIn: ["VOIDED", "DRAFT", "CANCELLED"] } },
          select: { balanceDue: true },
        },
      },
    });
    const portal = await tx.clientPortalAccount
      .findFirst({
        where: { tenantSlug: params.tenantSlug, customerId: hydrated.id },
        select: { id: true, status: true, email: true, phone: true },
      })
      .catch(() => null);

    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "WALKIN_PROMOTED_TO_PERMANENT_CUSTOMER",
      entityReference: hydrated.id,
      details: `[tenant:${params.tenantSlug}] إضافة العميل السريع ${hydrated.nameAr} (${hydrated.phone || "—"}) كعميل دائم (${hydrated.code} / COA ${hydrated.account?.code || "112190xxx"})${params.sourceInvoiceId ? ` من الفاتورة ${params.sourceInvoiceId}` : ""}${params.sourceTicketId ? ` من التذكرة ${params.sourceTicketId}` : ""}`,
    });

    return {
      alreadyExisted: false,
      customer: {
        id: hydrated.id,
        code: hydrated.code,
        nameAr: hydrated.nameAr || hydrated.name,
        phone: hydrated.phone,
        creditLimit: Number(hydrated.creditLimit || 0),
        totalReceivable: round2Decimal(
          hydrated.invoices.reduce((s, inv) => s + Number(inv.balanceDue || 0), 0)
        ),
        accountCode: hydrated.account?.code || null,
        portalAccount: portal
          ? { id: portal.id, status: portal.status, email: portal.email, phone: portal.phone }
          : null,
      },
    };
  });
}

/**
 * Staff-triggered opt-in portal provisioning linked to a permanent Customer (COA 112190xxx).
 * Reuses `staffProvisionPortalAccountForCustomer` and issues a one-time hashed activation/invite token
 * (stored in `ClientPasswordResetToken` with 24h TTL) WITHOUT logging any raw password or raw token.
 */
export async function provisionWalkInPortalAccountWithInvite(params: {
  tenantSlug: string;
  tenantId?: string;
  customerId?: string | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  portalUrl: string;
  actor: WalkInPolicyActor;
}): Promise<{
  customer: PermanentCustomerMatchView;
  client: Awaited<ReturnType<typeof staffProvisionPortalAccountForCustomer>>["client"];
  activationToken: string;
  activationExpiresAt: string;
  activationUrl: string;
  alreadyLinked: boolean;
  linkedExisting: boolean;
}> {
  let customerView: PermanentCustomerMatchView | null = null;
  if (params.customerId) {
    const existingCust = await prisma.customer.findFirst({
      where: {
        id: params.customerId,
        tenantSlug: params.tenantSlug,
        code: { not: WALKIN_CASH_GUEST_CODE },
      },
      include: {
        account: { select: { code: true } },
        invoices: {
          where: { status: { notIn: ["VOIDED", "DRAFT", "CANCELLED"] } },
          select: { balanceDue: true },
        },
      },
    });
    if (existingCust) {
      customerView = {
        id: existingCust.id,
        code: existingCust.code,
        nameAr: existingCust.nameAr || existingCust.name,
        phone: existingCust.phone,
        creditLimit: Number(existingCust.creditLimit || 0),
        totalReceivable: round2Decimal(
          existingCust.invoices.reduce((s, inv) => s + Number(inv.balanceDue || 0), 0)
        ),
        accountCode: existingCust.account?.code || null,
        portalAccount: null,
      };
    }
  }

  if (!customerView) {
    const promoted = await promoteWalkInToPermanentCustomer({
      tenantSlug: params.tenantSlug,
      name: String(params.name || "").trim(),
      phone: params.phone ? String(params.phone).trim() : "",
      actor: params.actor,
    });
    customerView = promoted.customer;
  }

  const provisioned = await staffProvisionPortalAccountForCustomer({
    customerId: customerView.id,
    tenantSlug: params.tenantSlug,
    tenantId: params.tenantId || params.tenantSlug,
    phone: params.phone || customerView.phone || undefined,
    email: params.email || undefined,
    portalUrl: params.portalUrl,
    actor: params.actor,
  });

  // Issue one-time hashed activation/invite token (stored hashed in ClientPasswordResetToken, never logged raw!)
  const activationToken = `ACT-${crypto.randomBytes(12).toString("hex").toUpperCase()}`;
  const tokenHash = crypto
    .createHash("sha256")
    .update(`${provisioned.client.id}:${activationToken}`, "utf8")
    .digest("hex");
  const expiresAt = new Date(Date.now() + 24 * 3600_000);

  await prisma.$transaction(async (tx) => {
    await tx.clientPortalAccount.update({
      where: { id: provisioned.client.id },
      data: { mustChangePassword: true },
    });
    await tx.clientPasswordResetToken.create({
      data: {
        clientAccountId: provisioned.client.id,
        codeHash: tokenHash,
        initiatedBy: "STAFF",
        staffUserId: params.actor.userId ?? null,
        staffUserName: params.actor.userDisplay,
        expiresAt,
      },
    });
    // Strictly NEVER log raw passwords or raw activation tokens in ImmutableAuditLog!
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "STAFF_PROVISIONED_PORTAL_INVITE",
      entityReference: provisioned.client.id,
      details: `[tenant:${params.tenantSlug}] إصدار دعوة تفعيل لمرة واحدة لحساب بوابة العميل ${customerView!.nameAr} (${customerView!.code} / COA ${customerView!.accountCode || "—"}) صالح حتى ${expiresAt.toISOString()}`,
    });
  });

  const sep = params.portalUrl.includes("?") ? "&" : "?";
  const activationUrl = `${params.portalUrl}${sep}invite=${encodeURIComponent(activationToken)}`;

  return {
    customer: {
      ...customerView,
      portalAccount: {
        id: provisioned.client.id,
        status: provisioned.client.status,
        email: provisioned.client.email,
        phone: provisioned.client.phone,
      },
    },
    client: provisioned.client,
    activationToken,
    activationExpiresAt: expiresAt.toISOString(),
    activationUrl,
    alreadyLinked: provisioned.alreadyLinked,
    linkedExisting: provisioned.linkedExisting,
  };
}

// ---------------------------------------------------------------------------
// Kiosk Request-Only Portal Account Requests (PENDING_STAFF_APPROVAL)
// ---------------------------------------------------------------------------

export function parseKioskPortalAccountRequestMeta(
  raw: string | null | undefined
): KioskPortalAccountRequestMetadata | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<KioskPortalAccountRequestMetadata>;
    if (!parsed || typeof parsed !== "object" || parsed.__kind !== KIOSK_PORTAL_ACCOUNT_REQUEST_KIND) {
      return null;
    }
    const status =
      parsed.requestStatus === "APPROVED" || parsed.requestStatus === "REJECTED"
        ? parsed.requestStatus
        : "PENDING_STAFF_APPROVAL";
    return {
      __kind: KIOSK_PORTAL_ACCOUNT_REQUEST_KIND,
      requestStatus: status,
      customerName: String(parsed.customerName || ""),
      customerPhone: String(parsed.customerPhone || ""),
      normalizedPhone: String(parsed.normalizedPhone || ""),
      customerEmail: String(parsed.customerEmail || ""),
      deviceId: String(parsed.deviceId || ""),
      deviceLabel: String(parsed.deviceLabel || "شاشة العملاء"),
      sourceTicketId: parsed.sourceTicketId ? String(parsed.sourceTicketId) : null,
      sourceQueueToken: parsed.sourceQueueToken ? String(parsed.sourceQueueToken) : null,
      notes: String(parsed.notes || ""),
      reviewedByName: parsed.reviewedByName ? String(parsed.reviewedByName) : null,
      reviewedAt: parsed.reviewedAt ? String(parsed.reviewedAt) : null,
      rejectedReason: parsed.rejectedReason ? String(parsed.rejectedReason) : null,
      provisionedCustomerId: parsed.provisionedCustomerId ? String(parsed.provisionedCustomerId) : null,
      provisionedCustomerCode: parsed.provisionedCustomerCode ? String(parsed.provisionedCustomerCode) : null,
      provisionedAccountCode: parsed.provisionedAccountCode ? String(parsed.provisionedAccountCode) : null,
      provisionedPortalAccountId: parsed.provisionedPortalAccountId
        ? String(parsed.provisionedPortalAccountId)
        : null,
      activationExpiresAt: parsed.activationExpiresAt ? String(parsed.activationExpiresAt) : null,
    };
  } catch {
    return null;
  }
}

async function ensureKioskPortalRequestBridgeAccountTx(
  tx: Prisma.TransactionClient,
  tenantSlug: string
): Promise<{ id: string }> {
  const lock = advisoryLockPair(`walkin-bridge-acc:${tenantSlug}`);
  await tx
    .$executeRaw`SELECT pg_advisory_xact_lock(${lock.hi}::int4, ${lock.lo}::int4)`
    .catch(() => null);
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
      notes: "حساب نظام داخلي لربط تذاكر البوابة الحضورية",
    },
    select: { id: true },
  });
}

function serializePortalRequestRow(row: {
  id: string;
  requestNumber: string;
  tenantSlug: string;
  customDataJson: string;
  createdAt: Date;
}): KioskPortalAccountRequestView | null {
  const meta = parseKioskPortalAccountRequestMeta(row.customDataJson);
  if (!meta) return null;
  return {
    id: row.id,
    requestNumber: row.requestNumber,
    tenantSlug: row.tenantSlug,
    requestStatus: meta.requestStatus,
    customerName: meta.customerName,
    customerPhone: meta.customerPhone,
    normalizedPhone: meta.normalizedPhone,
    customerEmail: meta.customerEmail,
    deviceId: meta.deviceId,
    deviceLabel: meta.deviceLabel,
    sourceTicketId: meta.sourceTicketId,
    sourceQueueToken: meta.sourceQueueToken,
    notes: meta.notes,
    reviewedByName: meta.reviewedByName,
    reviewedAt: meta.reviewedAt,
    rejectedReason: meta.rejectedReason,
    provisionedCustomerId: meta.provisionedCustomerId,
    provisionedCustomerCode: meta.provisionedCustomerCode,
    provisionedAccountCode: meta.provisionedAccountCode,
    provisionedPortalAccountId: meta.provisionedPortalAccountId,
    activationExpiresAt: meta.activationExpiresAt,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Kiosk request-only portal account opt-in: records a PENDING_STAFF_APPROVAL request
 * WITHOUT auto-creating any active ClientPortalAccount or Customer and WITHOUT exposing internal data.
 */
export async function submitKioskPortalAccountRequest(params: {
  tenantSlug: string;
  deviceId: string;
  deviceLabel: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string | null;
  sourceTicketId?: string | null;
  sourceQueueToken?: string | null;
  notes?: string | null;
}): Promise<{
  alreadyActive: boolean;
  deduplicated: boolean;
  request: KioskPortalAccountRequestView | null;
}> {
  const cleanName = String(params.customerName || "").trim();
  const phoneInfo = buildNormalizedPhoneVariants(params.customerPhone);
  if (!cleanName || GENERIC_WALKIN_PLACEHOLDER_NAMES.has(cleanName)) {
    throw new Error("PORTAL_REQUEST_NAME_REQUIRED: يرجى إدخال الاسم الكامل لطلب تفعيل حساب بوابة العملاء.");
  }
  if (!phoneInfo.valid || !phoneInfo.normalized) {
    throw new Error("PORTAL_REQUEST_PHONE_REQUIRED: يرجى إدخال رقم جوال صحيح لطلب تفعيل حساب بوابة العملاء.");
  }

  return prisma.$transaction(async (tx) => {
    const existingActive = await tx.clientPortalAccount.findFirst({
      where: {
        tenantSlug: params.tenantSlug,
        status: "ACTIVE",
        OR: [
          { normalizedPhone: phoneInfo.normalized },
          { phone: { in: phoneInfo.variants } },
        ],
      },
      select: { id: true },
    });
    if (existingActive) {
      return { alreadyActive: true, deduplicated: true, request: null };
    }

    const existingPendingRows = await tx.clientGoodsRequest.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        submissionType: "kiosk_portal_account_request",
        status: "PENDING_REVIEW",
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    for (const r of existingPendingRows) {
      const m = parseKioskPortalAccountRequestMeta(r.customDataJson);
      if (m && m.requestStatus === "PENDING_STAFF_APPROVAL" && m.normalizedPhone === phoneInfo.normalized) {
        return {
          alreadyActive: false,
          deduplicated: true,
          request: serializePortalRequestRow(r),
        };
      }
    }

    const bridge = await ensureKioskPortalRequestBridgeAccountTx(tx, params.tenantSlug);
    const reqNum = `PREQ-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto
      .randomBytes(3)
      .toString("hex")
      .toUpperCase()}`;

    const meta: KioskPortalAccountRequestMetadata = {
      __kind: KIOSK_PORTAL_ACCOUNT_REQUEST_KIND,
      requestStatus: "PENDING_STAFF_APPROVAL",
      customerName: cleanName,
      customerPhone: phoneInfo.raw || phoneInfo.normalized,
      normalizedPhone: phoneInfo.normalized,
      customerEmail: String(params.customerEmail || "").trim().toLowerCase(),
      deviceId: params.deviceId,
      deviceLabel: params.deviceLabel,
      sourceTicketId: params.sourceTicketId ? String(params.sourceTicketId).trim() : null,
      sourceQueueToken: params.sourceQueueToken ? String(params.sourceQueueToken).trim() : null,
      notes: String(params.notes || "").trim(),
      reviewedByName: null,
      reviewedAt: null,
      rejectedReason: null,
      provisionedCustomerId: null,
      provisionedCustomerCode: null,
      provisionedAccountCode: null,
      provisionedPortalAccountId: null,
      activationExpiresAt: null,
    };

    const created = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: params.tenantSlug,
        requestNumber: reqNum,
        clientAccountId: bridge.id,
        status: "PENDING_REVIEW",
        pickupType: "BRANCH",
        pickupLocation: "طلب تفعيل حساب بوابة العملاء من شاشة الكشك",
        pickupNotes: meta.notes || null,
        customDataJson: JSON.stringify(meta),
        sectorType: "COMMERCIAL",
        submissionType: "kiosk_portal_account_request",
        lifecycleStatus: "submitted",
        totalEstimated: 0,
        totalConfirmed: 0,
        submittedAt: new Date(),
        currency: "YER",
      },
    });

    await appendAuditLogTx(tx, {
      userId: null,
      userRole: "KIOSK",
      userDisplay: `كشك: ${params.deviceLabel}`,
      actionType: "KIOSK_PORTAL_ACCOUNT_REQUESTED",
      entityReference: reqNum,
      details: `[tenant:${params.tenantSlug}] طلب عميل من الكشك تفعيل حساب بوابة العملاء (${cleanName} — ${phoneInfo.normalized}${meta.sourceQueueToken ? `، تذكرة ${meta.sourceQueueToken}` : ""}) — بانتظار مراجعة واعتماد الموظف`,
    });

    return {
      alreadyActive: false,
      deduplicated: false,
      request: serializePortalRequestRow(created),
    };
  });
}

export async function listKioskPortalAccountRequests(params: {
  tenantSlug: string;
  includeResolved?: boolean;
}): Promise<KioskPortalAccountRequestView[]> {
  const rows = await prisma.clientGoodsRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      submissionType: "kiosk_portal_account_request",
      ...(params.includeResolved ? {} : { status: "PENDING_REVIEW" }),
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return rows
    .map(serializePortalRequestRow)
    .filter((r): r is KioskPortalAccountRequestView => Boolean(r));
}

export async function reviewKioskPortalAccountRequest(params: {
  tenantSlug: string;
  tenantId?: string;
  requestId: string;
  decision: "APPROVE" | "REJECT";
  reason?: string | null;
  portalUrl: string;
  actor: WalkInPolicyActor;
}): Promise<{
  request: KioskPortalAccountRequestView;
  activationToken?: string;
  activationExpiresAt?: string;
  activationUrl?: string;
  customer?: PermanentCustomerMatchView;
}> {
  const row = await prisma.clientGoodsRequest.findFirst({
    where: {
      id: params.requestId,
      tenantSlug: params.tenantSlug,
      submissionType: "kiosk_portal_account_request",
    },
  });
  if (!row) throw new Error("PORTAL_REQUEST_NOT_FOUND: طلب تفعيل حساب البوابة غير موجود.");
  const meta = parseKioskPortalAccountRequestMeta(row.customDataJson);
  if (!meta) throw new Error("PORTAL_REQUEST_NOT_FOUND: بيانات الطلب غير صالحة.");
  if (meta.requestStatus !== "PENDING_STAFF_APPROVAL") {
    throw new Error(`PORTAL_REQUEST_ALREADY_REVIEWED: تم البت في الطلب مسبقاً (${meta.requestStatus}).`);
  }

  const now = new Date();
  if (params.decision === "REJECT") {
    const nextMeta: KioskPortalAccountRequestMetadata = {
      ...meta,
      requestStatus: "REJECTED",
      reviewedByName: params.actor.userDisplay,
      reviewedAt: now.toISOString(),
      rejectedReason: String(params.reason || "تم الرفض من قبل الموظف").trim(),
    };
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.clientGoodsRequest.update({
        where: { id: row.id },
        data: {
          status: "REJECTED",
          lifecycleStatus: "cancelled",
          reviewedById: params.actor.userId ?? null,
          reviewedByName: params.actor.userDisplay,
          reviewedAt: now,
          customDataJson: JSON.stringify(nextMeta),
        },
      });
      await appendAuditLogTx(tx, {
        ...params.actor,
        actionType: "STAFF_REJECTED_KIOSK_PORTAL_REQUEST",
        entityReference: row.requestNumber,
        details: `[tenant:${params.tenantSlug}] رفض طلب تفعيل حساب البوابة للعميل ${meta.customerName} (${meta.normalizedPhone}) — السبب: ${nextMeta.rejectedReason}`,
      });
      return u;
    });
    return { request: serializePortalRequestRow(updated)! };
  }

  // APPROVE: promote/reuse Customer (COA 112190xxx) + provision portal account + one-time activation token
  const provisioned = await provisionWalkInPortalAccountWithInvite({
    tenantSlug: params.tenantSlug,
    tenantId: params.tenantId || params.tenantSlug,
    name: meta.customerName,
    phone: meta.customerPhone,
    email: meta.customerEmail || undefined,
    portalUrl: params.portalUrl,
    actor: params.actor,
  });

  const nextMeta: KioskPortalAccountRequestMetadata = {
    ...meta,
    requestStatus: "APPROVED",
    reviewedByName: params.actor.userDisplay,
    reviewedAt: now.toISOString(),
    rejectedReason: null,
    provisionedCustomerId: provisioned.customer.id,
    provisionedCustomerCode: provisioned.customer.code,
    provisionedAccountCode: provisioned.customer.accountCode,
    provisionedPortalAccountId: provisioned.client.id,
    activationExpiresAt: provisioned.activationExpiresAt,
  };

  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.clientGoodsRequest.update({
      where: { id: row.id },
      data: {
        customerId: provisioned.customer.id,
        status: "COMPLETED",
        lifecycleStatus: "delivered",
        reviewedById: params.actor.userId ?? null,
        reviewedByName: params.actor.userDisplay,
        reviewedAt: now,
        customDataJson: JSON.stringify(nextMeta),
      },
    });
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "STAFF_APPROVED_KIOSK_PORTAL_REQUEST",
      entityReference: row.requestNumber,
      details: `[tenant:${params.tenantSlug}] اعتماد وتفعيل طلب حساب البوابة للعميل ${provisioned.customer.nameAr} (${provisioned.customer.code} / COA ${provisioned.customer.accountCode || "—"})`,
    });
    return u;
  });

  return {
    request: serializePortalRequestRow(updated)!,
    activationToken: provisioned.activationToken,
    activationExpiresAt: provisioned.activationExpiresAt,
    activationUrl: provisioned.activationUrl,
    customer: provisioned.customer,
  };
}
