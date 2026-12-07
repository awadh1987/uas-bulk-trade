import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveAuthenticatedClient } from "@/lib/clientPortal/clientAuth";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/client-portal/tenants
 * Strictly single-tenant endpoint: returns only the authenticated client's own
 * account / branch sub-accounts within the active tenant (`auth.scope.tenantSlug`).
 * Cross-tenant directories (`availableTenants`) and foreign tenant memberships are
 * never returned from the client portal.
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await resolveAuthenticatedClient(req);
    if (!auth.ok) return jsonError(auth.error, auth.status);

    await ensurePortalSchemaReady(auth.scope.tenantSlug);
    const activeSlug = auth.scope.tenantSlug.toLowerCase();

    const orClauses: Array<Record<string, unknown>> = [{ id: auth.account.id }];
    if (auth.account.globalClientId) {
      orClauses.push({ globalClientId: auth.account.globalClientId });
    }
    const cleanPhone = (auth.account.normalizedPhone || auth.account.phone || "").trim();
    if (cleanPhone) {
      orClauses.push({ normalizedPhone: cleanPhone });
    }
    const cleanEmail = (auth.account.normalizedEmail || auth.account.email || "").trim().toLowerCase();
    if (cleanEmail) {
      orClauses.push({ normalizedEmail: cleanEmail });
    }

    const sameTenantAccounts = await prisma.clientPortalAccount.findMany({
      where: {
        tenantSlug: activeSlug,
        archivedAt: null,
        status: { notIn: ["REJECTED"] },
        OR: orClauses,
      },
      orderBy: { createdAt: "asc" },
    });

    const accounts =
      sameTenantAccounts.length > 0
        ? sameTenantAccounts
        : [auth.account];

    const customerIds = Array.from(
      new Set(
        accounts
          .map((a) => a.customerId)
          .filter((cid): cid is string => typeof cid === "string" && cid.trim().length > 0)
      )
    );

    const [customers, unpaidSums] = customerIds.length
      ? await Promise.all([
          prisma.customer.findMany({
            where: { id: { in: customerIds } },
            select: { id: true, name: true, creditLimit: true },
          }),
          prisma.salesInvoice.groupBy({
            by: ["customerId"],
            where: {
              tenantSlug: activeSlug,
              customerId: { in: customerIds },
              status: { notIn: ["VOIDED", "DRAFT", "REJECTED"] },
            },
            _sum: { balanceDue: true },
          }),
        ])
      : [[], []];

    const customerMap = new Map(customers.map((c) => [c.id, c]));
    const balanceMap = new Map(
      unpaidSums.map((row) => [row.customerId, Number(row._sum.balanceDue || 0)])
    );

    const profile = await prisma.enterpriseProfile
      .findUnique({
        where: { id: "default" },
        select: { legalNameAr: true, brandDisplayNameAr: true, whiteLabelEnabled: true },
      })
      .catch(() => null);
    const tenantDisplayName =
      (profile?.whiteLabelEnabled ? profile.brandDisplayNameAr : null) ||
      profile?.legalNameAr ||
      activeSlug;

    const subAccounts = accounts.map((acc) => {
      const cust = acc.customerId ? customerMap.get(acc.customerId) : undefined;
      const creditLimit = Number(cust?.creditLimit || 0);
      const balance = acc.customerId ? balanceMap.get(acc.customerId) ?? 0 : 0;
      return {
        id: acc.id,
        tenantSlug: activeSlug,
        tenantName: tenantDisplayName,
        customerId: acc.customerId ?? null,
        customerName: cust?.name ?? null,
        fullName: acc.fullName,
        tradeName: acc.tradeName ?? null,
        clientType: acc.clientType,
        status: acc.status,
        creditLimit,
        balance,
        isCurrent: acc.id === auth.account.id,
      };
    });

    const memberships = subAccounts.map((sa) => ({
      id: sa.id,
      tenantSlug: activeSlug,
      tenantId: auth.scope.tenantId,
      tenantName: sa.tenantName,
      clientAccountId: sa.id,
      customerId: sa.customerId,
      status: sa.status,
      creditLimit: sa.creditLimit,
      balance: sa.balance,
      deviceLimit: auth.account.deviceLimit ?? 3,
      lastSyncedAt: new Date().toISOString(),
    }));

    return NextResponse.json({
      success: true,
      activeTenantSlug: activeSlug,
      globalClientId: auth.account.globalClientId ?? null,
      subAccounts,
      memberships,
      availableTenants: [],
    });
  } catch (err) {
    console.error("GET /api/client-portal/tenants error:", err);
    return jsonError("تعذر تحميل بيانات الحسابات الفرعية", 500);
  }
});
