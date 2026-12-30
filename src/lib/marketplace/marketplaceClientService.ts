import crypto from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { defaultPrisma, prisma, runWithTenant } from "@/lib/prisma";
import {
  normalizeClientEmail,
  normalizeClientPhone,
} from "@/lib/clientPortal/clientAuth";
import { ensureCentralPostgresRegistryReady, ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { syncGlobalClientMembershipStatus } from "@/lib/clientPortal/globalClientService";
import { createPortalSubmission, type PortalClientContext } from "@/lib/clientPortal/portalTradeService";
import { ensureCustomerWithAccountTx } from "@/lib/accounting/ledgerService";
import { hashPassword, verifyPassword } from "@/lib/serverBootstrap";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  buildTenantWorkspaceUrl,
  findTenantBySlug,
  resolveTenantBySlugAsync,
} from "@/lib/tenant";

export const MARKETPLACE_COOKIE_NAME = "uas_marketplace_session";
export const MARKETPLACE_TOKEN_HEADER = "x-uas-marketplace-token";
export const MARKETPLACE_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

export interface MarketplaceSessionPayload {
  kind: "marketplace_buyer";
  gcid: string;
  phone: string;
  email: string;
  disp: string;
  sv: number;
  iat: number;
  exp: number;
}

export interface MarketplaceBuyerDto {
  globalClientId: string;
  fullName: string;
  tradeName: string | null;
  phone: string;
  email: string;
  avatarColor: string;
}

export interface MarketplaceSplitCartLineInput {
  tenantSlug: string;
  itemId: string;
  boardItemId?: string | null;
  unitCode?: string | null;
  quantity: number;
  notes?: string | null;
}

export interface MarketplaceSplitCheckoutOrderReceipt {
  tenantSlug: string;
  tenantNameAr: string;
  tenantNameEn: string;
  tenantUrl: string;
  clientAccountId: string;
  customerId: string | null;
  requestId: string;
  referenceCode: string;
  status: string;
  lifecycleStatus: string;
  totalAmount: number;
  currency: string;
  lineCount: number;
}

function getMarketplaceSecret(): string {
  const configured =
    process.env.UAS_CLIENT_PORTAL_SECRET ||
    process.env.UAS_SESSION_SECRET ||
    process.env.UAS_VENDOR_ADMIN_TOKEN ||
    "";
  if (
    configured.trim().length < 16 &&
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    throw new Error(
      "SECURITY_CONFIG_ERROR: UAS_CLIENT_PORTAL_SECRET or UAS_SESSION_SECRET must be configured (>= 16 chars) in production."
    );
  }
  const base =
    configured.trim().length >= 16
      ? configured.trim()
      : "uas-enterprise-hmac-session-secret-2026";
  return crypto
    .createHash("sha256")
    .update(`MARKETPLACE_BUYER_KEY_V1|${base}`)
    .digest("hex");
}

function signMarketplacePayloadB64(payloadB64: string): string {
  return crypto
    .createHmac("sha256", getMarketplaceSecret())
    .update(payloadB64, "utf8")
    .digest("base64url");
}

export function issueMarketplaceSessionToken(input: {
  globalClientId: string;
  phone: string;
  email: string;
  displayName: string;
  sessionVersion?: number;
  ttlMs?: number;
}): string {
  const now = Date.now();
  const ttl =
    Number.isFinite(input.ttlMs) && (input.ttlMs ?? 0) > 0
      ? Number(input.ttlMs)
      : MARKETPLACE_SESSION_TTL_MS;
  const payload: MarketplaceSessionPayload = {
    kind: "marketplace_buyer",
    gcid: input.globalClientId,
    phone: input.phone,
    email: input.email,
    disp: input.displayName,
    sv: Number.isFinite(input.sessionVersion) && Number(input.sessionVersion) > 0 ? Number(input.sessionVersion) : 1,
    iat: now,
    exp: now + ttl,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${signMarketplacePayloadB64(encoded)}`;
}

export function verifyMarketplaceSessionToken(
  token: string | null | undefined
): MarketplaceSessionPayload | null {
  if (!token || typeof token !== "string") return null;
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = trimmed.slice(0, dotIdx);
  const sig = trimmed.slice(dotIdx + 1);
  if (!payloadB64 || !sig) return null;

  const expectedSig = signMarketplacePayloadB64(payloadB64);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as Partial<MarketplaceSessionPayload>;
    if (
      parsed.kind !== "marketplace_buyer" ||
      typeof parsed.gcid !== "string" ||
      !parsed.gcid.trim() ||
      typeof parsed.exp !== "number" ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return {
      kind: "marketplace_buyer",
      gcid: parsed.gcid.trim(),
      phone: String(parsed.phone || "").trim(),
      email: String(parsed.email || "").trim(),
      disp: String(parsed.disp || "").trim(),
      sv: typeof parsed.sv === "number" && parsed.sv > 0 ? parsed.sv : 1,
      iat: Number(parsed.iat) || Date.now(),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function attachMarketplaceSessionCookie(
  res: NextResponse,
  token: string,
  req?: Request | NextRequest
): NextResponse {
  const host = req?.headers.get("host") || "";
  const isHttps =
    (req?.headers.get("x-forwarded-proto") || "").includes("https") ||
    process.env.NODE_ENV === "production";
  res.cookies.set(MARKETPLACE_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(MARKETPLACE_SESSION_TTL_MS / 1000),
    secure: isHttps && !host.startsWith("localhost") && !host.startsWith("127.0.0.1"),
  });
  return res;
}

export function clearMarketplaceSessionCookie(
  res: NextResponse,
  req?: Request | NextRequest
): NextResponse {
  const host = req?.headers.get("host") || "";
  const isHttps =
    (req?.headers.get("x-forwarded-proto") || "").includes("https") ||
    process.env.NODE_ENV === "production";
  res.cookies.set(MARKETPLACE_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    secure: isHttps && !host.startsWith("localhost") && !host.startsWith("127.0.0.1"),
  });
  return res;
}

function extractMarketplaceTokenFromRequest(req?: Request | NextRequest): string | null {
  if (!req) return null;
  const headerToken = req.headers.get(MARKETPLACE_TOKEN_HEADER)?.trim();
  if (headerToken) return headerToken;
  const cookieHeader = req.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === MARKETPLACE_COOKIE_NAME) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

async function ensureCentralTablesReady(): Promise<void> {
  if (isSqliteRuntime()) {
    await ensureSqliteDatabaseReady();
  } else {
    await ensureCentralPostgresRegistryReady();
  }
}

export async function registerMarketplaceBuyer(input: {
  fullName: string;
  tradeName?: string | null;
  phone: string;
  email: string;
  password: string;
}): Promise<{ buyer: MarketplaceBuyerDto; token: string }> {
  await ensureCentralTablesReady();
  const fullName = String(input.fullName || "").trim();
  if (fullName.length < 2) {
    throw new Error("يرجى إدخال الاسم الكامل (حرفين على الأقل)");
  }
  const phoneCheck = normalizeClientPhone(input.phone);
  if (!phoneCheck.valid) {
    throw new Error(phoneCheck.error || "رقم الجوال غير صحيح");
  }
  const emailCheck = normalizeClientEmail(input.email);
  if (!emailCheck.valid) {
    throw new Error(emailCheck.error || "البريد الإلكتروني غير صحيح");
  }
  const password = String(input.password || "");
  if (password.length < 6) {
    throw new Error("كلمة المرور يجب أن تكون 6 أحرف على الأقل");
  }

  const existingByPhone = await defaultPrisma.globalClientIdentity.findUnique({
    where: { normalizedPhone: phoneCheck.normalized },
  });
  const existingByEmail = await defaultPrisma.globalClientIdentity.findUnique({
    where: { normalizedEmail: emailCheck.normalized },
  });
  if (existingByPhone || existingByEmail) {
    throw new Error("رقم الجوال أو البريد الإلكتروني مسجل مسبقاً — يرجى تسجيل الدخول");
  }

  const created = await defaultPrisma.globalClientIdentity.create({
    data: {
      normalizedPhone: phoneCheck.normalized,
      normalizedEmail: emailCheck.normalized,
      fullName,
      tradeName: input.tradeName ? String(input.tradeName).trim() || null : null,
      passwordHash: hashPassword(password),
      avatarColor: "#059669",
      lastLoginAt: new Date(),
    },
  });

  const token = issueMarketplaceSessionToken({
    globalClientId: created.id,
    phone: created.normalizedPhone,
    email: created.normalizedEmail,
    displayName: created.fullName,
    sessionVersion: created.sessionVersion,
  });

  return {
    buyer: {
      globalClientId: created.id,
      fullName: created.fullName,
      tradeName: created.tradeName,
      phone: created.normalizedPhone,
      email: created.normalizedEmail,
      avatarColor: created.avatarColor,
    },
    token,
  };
}

export async function authenticateMarketplaceBuyer(input: {
  identifier: string;
  password: string;
}): Promise<{ buyer: MarketplaceBuyerDto; token: string }> {
  await ensureCentralTablesReady();
  const identifier = String(input.identifier || "").trim();
  const password = String(input.password || "");
  if (!identifier || !password) {
    throw new Error("يرجى إدخال رقم الجوال أو البريد الإلكتروني وكلمة المرور");
  }

  const isEmail = identifier.includes("@");
  const identity = isEmail
    ? await defaultPrisma.globalClientIdentity.findUnique({
        where: { normalizedEmail: identifier.toLowerCase() },
      })
    : await (() => {
        const p = normalizeClientPhone(identifier);
        const target = p.valid ? p.normalized : identifier.replace(/\D/g, "");
        return defaultPrisma.globalClientIdentity.findUnique({
          where: { normalizedPhone: target },
        });
      })();

  if (!identity || !verifyPassword(password, identity.passwordHash)) {
    throw new Error("بيانات الدخول غير صحيحة");
  }

  await defaultPrisma.globalClientIdentity.update({
    where: { id: identity.id },
    data: { lastLoginAt: new Date() },
  });

  const token = issueMarketplaceSessionToken({
    globalClientId: identity.id,
    phone: identity.normalizedPhone,
    email: identity.normalizedEmail,
    displayName: identity.fullName,
    sessionVersion: identity.sessionVersion,
  });

  return {
    buyer: {
      globalClientId: identity.id,
      fullName: identity.fullName,
      tradeName: identity.tradeName,
      phone: identity.normalizedPhone,
      email: identity.normalizedEmail,
      avatarColor: identity.avatarColor,
    },
    token,
  };
}

export async function resolveAuthenticatedMarketplaceBuyer(req?: Request | NextRequest) {
  const token = extractMarketplaceTokenFromRequest(req);
  if (!token) {
    return { ok: false as const, status: 401, error: "يرجى تسجيل الدخول إلى حساب السوق أولاً" };
  }
  const payload = verifyMarketplaceSessionToken(token);
  if (!payload) {
    return { ok: false as const, status: 401, error: "انتهت صلاحية الجلسة أو أنها غير صالحة" };
  }
  await ensureCentralTablesReady();
  const identity = await defaultPrisma.globalClientIdentity.findUnique({
    where: { id: payload.gcid },
  });
  if (!identity) {
    return { ok: false as const, status: 401, error: "حساب السوق غير موجود" };
  }
  if ((identity.sessionVersion ?? 1) !== (payload.sv ?? 1)) {
    return { ok: false as const, status: 401, error: "تم إنهاء الجلسة بعد تحديث كلمة المرور" };
  }
  return {
    ok: true as const,
    identity,
    buyer: {
      globalClientId: identity.id,
      fullName: identity.fullName,
      tradeName: identity.tradeName,
      phone: identity.normalizedPhone,
      email: identity.normalizedEmail,
      avatarColor: identity.avatarColor,
    } as MarketplaceBuyerDto,
  };
}

/**
 * Ensures the authenticated GlobalClientIdentity has a linked ClientPortalAccount + ERP Customer
 * inside `targetTenantSlug`'s isolated DB, and mirrors membership into `trading_ye_prod`.
 */
export async function ensureTenantClientAccountForGlobalIdentity(
  identity: {
    id: string;
    fullName: string;
    tradeName: string | null;
    normalizedPhone: string;
    normalizedEmail: string;
    passwordHash: string;
    avatarColor: string;
  },
  rawTargetTenantSlug: string
): Promise<{
  tenantSlug: string;
  tenantId: string;
  tenantNameAr: string;
  tenantNameEn: string;
  tenantUrl: string;
  account: PortalClientContext["account"];
}> {
  const targetSlug = String(rawTargetTenantSlug || "").trim().toLowerCase();
  if (!targetSlug) {
    throw new Error("معرف التاجر مطلوب");
  }
  const meta =
    findTenantBySlug(targetSlug) ||
    (await resolveTenantBySlugAsync(targetSlug).catch(() => null));
  if (!meta && targetSlug !== "default") {
    throw new Error(`المنشأة "${targetSlug}" غير مسجلة أو غير متاحة`);
  }
  if (meta && meta.status !== "ACTIVE") {
    throw new Error(`المنشأة "${targetSlug}" غير نشطة حالياً`);
  }
  const tenantId = meta?.tenantId || targetSlug;
  const canonicalSlug = (meta?.slug || targetSlug).trim().toLowerCase();

  const ensured = await runWithTenant(canonicalSlug, async () => {
    await ensurePortalSchemaReady(canonicalSlug);
    const profile = await prisma.enterpriseProfile
      .findUnique({
        where: { id: "default" },
        select: { legalNameAr: true, legalNameEn: true, brandDisplayNameAr: true, brandDisplayNameEn: true, whiteLabelEnabled: true },
      })
      .catch(() => null);

    let existing = await prisma.clientPortalAccount.findFirst({
      where: {
        tenantSlug: canonicalSlug,
        archivedAt: null,
        OR: [
          { globalClientId: identity.id },
          { normalizedPhone: identity.normalizedPhone },
          { normalizedEmail: identity.normalizedEmail },
        ],
      },
    });

    if (existing && (existing.status === "REJECTED" || existing.status === "SUSPENDED")) {
      throw new Error(`الحساب غير مفعل لدى المنشأة "${canonicalSlug}" (${existing.status})`);
    }

    const customer = await prisma.$transaction(async (tx) => {
      if (existing?.customerId) {
        const foundCust = await tx.customer.findUnique({ where: { id: existing.customerId } });
        if (foundCust) return foundCust;
      }
      return ensureCustomerWithAccountTx(tx, {
        name: identity.tradeName?.trim() || identity.fullName,
        nameEn: identity.tradeName?.trim() || identity.fullName,
        phone: identity.normalizedPhone,
        tenantSlug: canonicalSlug,
      });
    });

    if (!existing) {
      existing = await prisma.clientPortalAccount.create({
        data: {
          tenantSlug: canonicalSlug,
          globalClientId: identity.id,
          customerId: customer.id,
          fullName: identity.fullName,
          tradeName: identity.tradeName,
          phone: identity.normalizedPhone,
          normalizedPhone: identity.normalizedPhone,
          email: identity.normalizedEmail,
          normalizedEmail: identity.normalizedEmail,
          passwordHash: identity.passwordHash,
          avatarColor: identity.avatarColor || "#059669",
          clientType: "DIRECT_CLIENT",
          sectorMode: "COMMERCIAL_ONLY",
          status: "ACTIVE",
          approvedAt: new Date(),
          approvedByName: "Marketplace Auto-Link",
        },
      });
    } else if (
      existing.globalClientId !== identity.id ||
      existing.customerId !== customer.id ||
      existing.status === "PENDING_APPROVAL"
    ) {
      existing = await prisma.clientPortalAccount.update({
        where: { id: existing.id },
        data: {
          globalClientId: identity.id,
          customerId: customer.id,
          ...(existing.status === "PENDING_APPROVAL"
            ? { status: "ACTIVE", approvedAt: new Date(), approvedByName: "Marketplace Auto-Link" }
            : {}),
        },
      });
    }

    const tenantNameAr =
      (profile?.whiteLabelEnabled ? profile.brandDisplayNameAr : null) ||
      meta?.nameAr ||
      profile?.legalNameAr ||
      meta?.companyName ||
      canonicalSlug;
    const tenantNameEn =
      (profile?.whiteLabelEnabled ? profile.brandDisplayNameEn : null) ||
      meta?.nameEn ||
      profile?.legalNameEn ||
      meta?.companyName ||
      canonicalSlug;

    return {
      tenantNameAr,
      tenantNameEn,
      account: {
        id: existing.id,
        customerId: existing.customerId,
        fullName: existing.fullName,
        tradeName: existing.tradeName,
        phone: existing.phone,
        status: existing.status,
        clientType: existing.clientType,
        mustChangePassword: existing.mustChangePassword,
        sectorMode: existing.sectorMode,
        preferredPickup: existing.preferredPickup,
      },
      deviceLimit: existing.deviceLimit ?? 3,
      creditLimit: Number(customer.creditLimit || 0),
    };
  });

  await syncGlobalClientMembershipStatus({
    globalClientId: identity.id,
    tenantSlug: canonicalSlug,
    tenantId,
    tenantName: ensured.tenantNameAr,
    clientAccountId: ensured.account.id,
    customerId: ensured.account.customerId,
    normalizedPhone: identity.normalizedPhone,
    normalizedEmail: identity.normalizedEmail,
    fullName: identity.fullName,
    status: ensured.account.status,
    creditLimit: ensured.creditLimit,
    deviceLimit: ensured.deviceLimit,
  });

  const tenantUrl =
    canonicalSlug === "default"
      ? "https://trading-ye.online"
      : meta?.tenantUrl || buildTenantWorkspaceUrl(canonicalSlug, "trading-ye.online");

  return {
    tenantSlug: canonicalSlug,
    tenantId,
    tenantNameAr: ensured.tenantNameAr,
    tenantNameEn: ensured.tenantNameEn,
    tenantUrl,
    account: ensured.account,
  };
}

/**
 * Splits a unified multi-tenant marketplace cart by `tenantSlug`, ensures the buyer's
 * ClientPortalAccount + Customer inside each target tenant DB, and creates an independent
 * canonical `ClientGoodsRequest` per tenant via `portalTradeService.ts`.
 */
export async function executeMarketplaceSplitCheckout(params: {
  identity: {
    id: string;
    fullName: string;
    tradeName: string | null;
    normalizedPhone: string;
    normalizedEmail: string;
    passwordHash: string;
    avatarColor: string;
  };
  lines: MarketplaceSplitCartLineInput[];
  fulfillmentPreference?: "delivery" | "branch_pickup";
  deliveryAddress?: string | null;
  pickupLocation?: string | null;
  clientNotes?: string | null;
}): Promise<{
  orderCount: number;
  orders: MarketplaceSplitCheckoutOrderReceipt[];
  grandTotal: number;
}> {
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new Error("السلة فارغة — يرجى إضافة صنف واحد على الأقل");
  }
  if (params.lines.length > 100) {
    throw new Error("الحد الأقصى 100 سطر في عملية الشراء الواحدة");
  }

  const grouped = new Map<string, MarketplaceSplitCartLineInput[]>();
  for (const raw of params.lines) {
    const slug = String(raw.tenantSlug || "").trim().toLowerCase();
    const qty = Number(raw.quantity);
    if (!slug) throw new Error("معرف التاجر مفقود في أحد سطور السلة");
    if (!Number.isFinite(qty) || qty <= 0) throw new Error("الكمية يجب أن تكون أكبر من صفر");
    if (!raw.itemId && !raw.boardItemId) throw new Error("معرف الصنف مفقود في أحد سطور السلة");
    const bucket = grouped.get(slug) || [];
    bucket.push({ ...raw, tenantSlug: slug, quantity: qty });
    grouped.set(slug, bucket);
  }

  const sortedSlugs = Array.from(grouped.keys()).sort();
  const orders: MarketplaceSplitCheckoutOrderReceipt[] = [];

  for (const slug of sortedSlugs) {
    const tenantLines = grouped.get(slug)!;
    const linked = await ensureTenantClientAccountForGlobalIdentity(params.identity, slug);

    const createdOrder = await runWithTenant(linked.tenantSlug, async () => {
      const ctx: PortalClientContext = {
        tenantSlug: linked.tenantSlug,
        account: linked.account,
      };
      const submissionLines: Array<Record<string, unknown>> = [];
      for (const l of tenantLines) {
        if (l.boardItemId) {
          submissionLines.push({
            catalogBoardItemId: l.boardItemId,
            qty: l.quantity,
            saleMode: "BULK",
            notes: l.notes || undefined,
          });
        } else {
          submissionLines.push({
            inventoryItemId: l.itemId,
            unitCode: l.unitCode || undefined,
            qty: l.quantity,
            saleMode: "BULK",
            notes: l.notes || undefined,
          });
        }
      }

      return createPortalSubmission(ctx, {
        submissionType: "catalog_order",
        mode: "SUBMIT",
        sectorType: "COMMERCIAL",
        fulfillmentPreference: params.fulfillmentPreference || "branch_pickup",
        deliveryAddress: params.deliveryAddress || null,
        pickupLocation: params.pickupLocation || "الفرع الرئيسي",
        clientNotes: params.clientNotes || null,
        lines: submissionLines,
      });
    });

    const sub = createdOrder.submission;
    orders.push({
      tenantSlug: linked.tenantSlug,
      tenantNameAr: linked.tenantNameAr,
      tenantNameEn: linked.tenantNameEn,
      tenantUrl: linked.tenantUrl,
      clientAccountId: linked.account.id,
      customerId: linked.account.customerId,
      requestId: sub.id,
      referenceCode: sub.requestNumber,
      status: sub.status,
      lifecycleStatus: sub.lifecycleStatus,
      totalAmount: Number(sub.totalEstimated || 0),
      currency: sub.currency || "YER",
      lineCount: sub.lines.length,
    });
  }

  const grandTotal = Math.round(orders.reduce((s, o) => s + o.totalAmount, 0) * 100) / 100;
  return {
    orderCount: orders.length,
    orders,
    grandTotal,
  };
}

/**
 * Aggregates the authenticated buyer's memberships, balances, and per-tenant ClientGoodsRequest
 * timelines across every merchant where they hold a membership.
 */
export async function getMarketplaceBuyerDashboard(identity: {
  id: string;
  fullName: string;
  tradeName: string | null;
  normalizedPhone: string;
  normalizedEmail: string;
  avatarColor: string;
}) {
  await ensureCentralTablesReady();
  const memberships = await defaultPrisma.globalClientMembership.findMany({
    where: { globalClientId: identity.id },
    orderBy: [{ updatedAt: "desc" }],
  });

  const ordersByTenant: Array<{
    tenantSlug: string;
    tenantNameAr: string;
    tenantNameEn: string;
    tenantBrandColor: string;
    tenantUrl: string;
    portalUrl: string;
    membershipStatus: string;
    balanceDue: number;
    creditLimit: number;
    requests: Array<{
      id: string;
      requestNumber: string;
      status: string;
      lifecycleStatus: string;
      totalEstimated: number;
      totalConfirmed: number;
      currency: string;
      fulfillmentPreference: string;
      deliveryAddress: string | null;
      createdAt: string;
      lineCount: number;
      lines: Array<{
        id: string;
        itemTitle: string;
        requestedQty: number;
        unitLabel: string;
        unitPrice: number;
        lineTotal: number;
      }>;
    }>;
  }> = [];

  for (const m of memberships) {
    const slug = m.tenantSlug.trim().toLowerCase();
    const meta = findTenantBySlug(slug);
    if (meta && meta.status !== "ACTIVE") continue;

    try {
      const tenantSlice = await runWithTenant(slug, async () => {
        const [profile, reqs, unpaidAgg] = await Promise.all([
          prisma.enterpriseProfile
            .findUnique({
              where: { id: "default" },
              select: {
                legalNameAr: true,
                legalNameEn: true,
                brandDisplayNameAr: true,
                brandDisplayNameEn: true,
                whiteLabelEnabled: true,
                primaryColor: true,
                brandColor: true,
              },
            })
            .catch(() => null),
          prisma.clientGoodsRequest.findMany({
            where: {
              tenantSlug: slug,
              clientAccountId: m.clientAccountId,
            },
            include: { lines: { orderBy: { lineOrder: "asc" } } },
            orderBy: { createdAt: "desc" },
            take: 25,
          }),
          m.customerId
            ? prisma.salesInvoice
                .aggregate({
                  where: {
                    tenantSlug: slug,
                    customerId: m.customerId,
                    status: { notIn: ["VOIDED", "DRAFT", "REJECTED"] },
                  },
                  _sum: { balanceDue: true },
                })
                .catch(() => null)
            : Promise.resolve(null),
        ]);

        const tenantNameAr =
          (profile?.whiteLabelEnabled ? profile.brandDisplayNameAr : null) ||
          meta?.nameAr ||
          profile?.legalNameAr ||
          m.tenantName ||
          slug;
        const tenantNameEn =
          (profile?.whiteLabelEnabled ? profile.brandDisplayNameEn : null) ||
          meta?.nameEn ||
          profile?.legalNameEn ||
          m.tenantName ||
          slug;
        const tenantBrandColor =
          meta?.brandColor || profile?.primaryColor || profile?.brandColor || "#059669";
        const tenantUrl =
          slug === "default"
            ? "https://trading-ye.online"
            : meta?.tenantUrl || buildTenantWorkspaceUrl(slug, "trading-ye.online");

        return {
          tenantSlug: slug,
          tenantNameAr,
          tenantNameEn,
          tenantBrandColor,
          tenantUrl,
          portalUrl: `${tenantUrl}/client/portal`,
          membershipStatus: m.status,
          balanceDue: Number(unpaidAgg?._sum?.balanceDue ?? m.balance ?? 0),
          creditLimit: Number(m.creditLimit ?? 0),
          requests: reqs.map((r) => ({
            id: r.id,
            requestNumber: r.requestNumber,
            status: r.status,
            lifecycleStatus: r.lifecycleStatus,
            totalEstimated: Number(r.totalEstimated || 0),
            totalConfirmed: Number(r.totalConfirmed || 0),
            currency: r.currency || "YER",
            fulfillmentPreference: r.fulfillmentPreference,
            deliveryAddress: r.deliveryAddress,
            createdAt: r.createdAt.toISOString(),
            lineCount: r.lines.length,
            lines: r.lines.map((l) => ({
              id: l.id,
              itemTitle: l.itemTitle,
              requestedQty: Number(l.requestedQty || 0),
              unitLabel: l.unitLabel,
              unitPrice: Number(l.unitPrice || 0),
              lineTotal: Number(l.lineTotal || 0),
            })),
          })),
        };
      });

      ordersByTenant.push(tenantSlice);
    } catch {
      // Skip temporarily unreachable tenant DB without breaking the buyer's other tenants
    }
  }

  return {
    buyer: {
      globalClientId: identity.id,
      fullName: identity.fullName,
      tradeName: identity.tradeName,
      phone: identity.normalizedPhone,
      email: identity.normalizedEmail,
      avatarColor: identity.avatarColor,
    },
    memberships: memberships.map((m) => ({
      id: m.id,
      tenantSlug: m.tenantSlug,
      tenantName: m.tenantName || m.tenantSlug,
      clientAccountId: m.clientAccountId,
      customerId: m.customerId,
      status: m.status,
      creditLimit: Number(m.creditLimit || 0),
      balance: Number(m.balance || 0),
    })),
    ordersByTenant,
  };
}
