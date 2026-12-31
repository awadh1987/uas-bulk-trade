import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  ensureCustomerWithAccountTx,
  recordAuditDiffTx,
} from "@/lib/accounting/ledgerService";
import { authorizeApiAction, forbiddenError, jsonError } from "@/lib/apiHelpers";
import { canApprovePortalClients } from "@/lib/permissions";
import { getActiveTenantId, getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { resolveTenantCloudUrl } from "@/lib/serverConnection";
import { normalizeClientPhone } from "@/lib/clientPortal/clientAuth";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import {
  findExistingPermanentCustomersByPhoneTx,
  promoteWalkInToPermanentCustomer,
  provisionWalkInPortalAccountWithInvite,
  WALKIN_CASH_GUEST_CODE,
} from "@/lib/sales/walkInCustomerPolicy";
import {
  archiveMasterRecord,
  restoreMasterRecord,
  safeDeleteOrArchiveMasterRecord,
} from "@/lib/masterLifecycle";

export const dynamic = "force-dynamic";

function normalizePricingTier(raw: unknown): string {
  const val = String(raw || "WHOLESALE").trim().toUpperCase();
  if (
    val === "BULK_WHOLESALE" ||
    val === "PARTIAL_RETAIL" ||
    val === "VIP_DISTRIBUTOR" ||
    val === "WHOLESALE" ||
    val === "RETAIL" ||
    val === "DISTRIBUTOR" ||
    val === "DIRECT_CLIENT"
  ) {
    return val;
  }
  return "WHOLESALE";
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "customers", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const { searchParams } = new URL(req.url);
    const phoneLookup = (searchParams.get("phoneLookup") || "").trim();
    if (phoneLookup) {
      const matches = await prisma.$transaction((tx) =>
        findExistingPermanentCustomersByPhoneTx(tx, {
          tenantSlug,
          phone: phoneLookup,
          limit: 5,
        })
      );
      return NextResponse.json({
        success: true,
        phoneLookup,
        matches,
      });
    }
    const search = (searchParams.get("search") || searchParams.get("q") || "").trim();
    const hasPaging = searchParams.has("page") || searchParams.has("pageSize") || searchParams.has("limit") || Boolean(search);
    const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
    const pageSize = Math.min(200, Math.max(1, Number.parseInt(searchParams.get("pageSize") || searchParams.get("limit") || "50", 10) || 50));

    const whereClause = search
      ? {
        tenantSlug,
        OR: [
          { nameAr: { contains: search } },
          { name: { contains: search } },
          { code: { contains: search } },
          { phone: { contains: search } },
        ],
      }
      : { tenantSlug };

    const [total, customers] = await Promise.all([
      prisma.customer.count({ where: whereClause }),
      prisma.customer.findMany({
        where: whereClause,
        orderBy: { code: "asc" },
        ...(hasPaging ? { skip: (page - 1) * pageSize, take: pageSize } : {}),
        include: {
          account: { select: { id: true, code: true, nameAr: true, nameEn: true } },
          invoices: {
            select: { id: true, status: true, date: true, dueDate: true, totalAmount: true, paidAmount: true, balanceDue: true },
          },
          sales: { select: { id: true, totalAmount: true, creditPaid: true, debitReceivable: true } },
        },
      }),
    ]);

    const customerIds = customers.map((c) => c.id);
    const portalAccounts =
      customerIds.length > 0
        ? await prisma.clientPortalAccount
            .findMany({
              where: {
                customerId: { in: customerIds },
                ...(tenantSlug && tenantSlug !== "default" ? { tenantSlug } : {}),
              },
              select: {
                id: true,
                customerId: true,
                status: true,
                email: true,
                phone: true,
                fullName: true,
                mustChangePassword: true,
                lastLoginAt: true,
              },
              orderBy: { createdAt: "desc" },
            })
            .catch(() => [])
        : [];
    const portalByCustomerId = new Map<string, (typeof portalAccounts)[number]>();
    for (const acc of portalAccounts) {
      if (acc.customerId && !portalByCustomerId.has(acc.customerId)) {
        portalByCustomerId.set(acc.customerId, acc);
      }
    }

    const totalPages = hasPaging ? Math.max(1, Math.ceil(total / pageSize)) : 1;

    return NextResponse.json({
      pagination: {
        page,
        pageSize: hasPaging ? pageSize : total || 50,
        total,
        totalPages,
        hasMore: hasPaging ? page < totalPages : false,
      },
      customers: customers.map((c) => {
        const activeInvs = c.invoices.filter((i) => !["VOIDED", "DRAFT", "CANCELLED"].includes(i.status));
        const totalInvoiced = activeInvs.reduce((s, i) => s + Number(i.totalAmount), 0);
        const totalCollected = activeInvs.reduce((s, i) => s + Number(i.paidAmount), 0);
        const totalReceivable = activeInvs.reduce((s, i) => s + Number(i.balanceDue), 0);
        const nowMs = Date.now();
        const thirtyDaysAgoMs = nowMs - 30 * 24 * 60 * 60 * 1000;
        let overdueBalance = 0;
        let overdueInvoiceCount = 0;
        for (const inv of activeInvs) {
          const due = Number(inv.balanceDue || 0);
          if (due <= 0.005) continue;
          const isOverdue = inv.dueDate ? inv.dueDate.getTime() < nowMs : inv.date.getTime() < thirtyDaysAgoMs;
          if (isOverdue) {
            overdueBalance += due;
            overdueInvoiceCount += 1;
          }
        }
        const portal = portalByCustomerId.get(c.id) || null;
        return {
          id: c.id,
          code: c.code,
          name: c.name,
          nameAr: c.nameAr,
          nameEn: c.nameEn,
          phone: c.phone,
          address: c.address,
          creditLimit: Number(c.creditLimit) || 0,
          pricingTier: c.pricingTier || "WHOLESALE",
          overdueBalance: Math.round(overdueBalance * 100) / 100,
          overdueInvoiceCount,
          accountId: c.accountId,
          account: c.account,
          invoiceCount: c.invoices.length,
          saleCount: c.sales.length,
          totalInvoiced,
          totalCollected,
          totalReceivable,
          isActive: c.isActive ?? true,
          isWalkInCashGuest: c.code === WALKIN_CASH_GUEST_CODE,
          archivedAt: c.archivedAt ? c.archivedAt.toISOString() : null,
          portalAccount: portal
            ? {
                id: portal.id,
                status: portal.status,
                email: portal.email,
                phone: portal.phone,
                fullName: portal.fullName,
                mustChangePassword: Boolean(portal.mustChangePassword),
                lastLoginAt: portal.lastLoginAt ? portal.lastLoginAt.toISOString() : null,
              }
            : null,
        };
      }),
    });
  } catch (error) {
    console.error("GET /api/sales/customers error:", error);
    return jsonError("تعذر تحميل قائمة العملاء", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const body = (await r.json()) as Record<string, unknown>;
      const bodyAction = String(body.action || "").trim().toUpperCase();
      const auth = await authorizeApiAction(body, r, {
        moduleId: "customers",
        action: bodyAction === "PROVISION_WALKIN_PORTAL_ACCOUNT" ? "edit" : "create",
      });
      if (!auth.ok) return auth.response;

      const tenantSlug = getActiveTenantSlug();
      const policyActor = {
        userId: auth.actor.userId ?? null,
        userRole: auth.actor.userRole,
        userDisplay: auth.actor.userDisplay || "مسؤول المبيعات",
      };

      if (bodyAction === "PROMOTE_WALKIN_CUSTOMER") {
        const promoted = await promoteWalkInToPermanentCustomer({
          tenantSlug,
          name: String(body.nameAr || body.name || body.walkInBuyerName || "").trim(),
          phone: String(body.phone || body.walkInBuyerPhone || "").trim(),
          creditLimit:
            body.creditLimit !== undefined && body.creditLimit !== ""
              ? Number(body.creditLimit)
              : undefined,
          sourceInvoiceId: body.sourceInvoiceId ? String(body.sourceInvoiceId).trim() : null,
          sourceTicketId: body.sourceTicketId ? String(body.sourceTicketId).trim() : null,
          actor: policyActor,
        });
        return NextResponse.json(
          {
            success: true,
            customer: promoted.customer,
            alreadyExisted: promoted.alreadyExisted,
            message: promoted.alreadyExisted
              ? `✅ العميل الدائم موجود مسبقاً وتم ربطه (${promoted.customer.nameAr} · COA ${promoted.customer.accountCode || "112190xxx"})`
              : `✅ تمت إضافة العميل الدائم وحساب الأستاذ العام (${promoted.customer.nameAr} · COA ${promoted.customer.accountCode || "112190xxx"})`,
          },
          { status: promoted.alreadyExisted ? 200 : 201 }
        );
      }

      if (bodyAction === "PROVISION_WALKIN_PORTAL_ACCOUNT") {
        if (!canApprovePortalClients(auth.actor.user || auth.actor.userRole)) {
          return forbiddenError("⛔ ليس لديك صلاحية تفعيل أو إصدار دعوات حساب بوابة العملاء");
        }
        const portalUrl = `${resolveTenantCloudUrl(tenantSlug)}/portal`;
        const provisioned = await provisionWalkInPortalAccountWithInvite({
          tenantSlug,
          tenantId: getActiveTenantId(),
          customerId: body.customerId ? String(body.customerId).trim() : null,
          name: String(body.nameAr || body.name || body.walkInBuyerName || "").trim(),
          phone: String(body.phone || body.walkInBuyerPhone || "").trim(),
          email: body.email ? String(body.email).trim() : undefined,
          portalUrl,
          actor: policyActor,
        });
        return NextResponse.json(
          {
            success: true,
            ...provisioned,
            message: provisioned.alreadyLinked
              ? "✅ تم إصدار رمز تفعيل جديد لحساب بوابة العميل المرتبط بنفس حساب الأستاذ العام (COA)"
              : "✅ تم إنشاء وتفعيل حساب بوابة العملاء وإصدار رمز الدعوة لمرة واحدة بنجاح",
          },
          { status: 201 }
        );
      }

      const name = String(body.nameAr || body.name || "").trim();
      if (!name) return jsonError("يرجى إدخال اسم العميل", 400);

      const customer = await prisma.$transaction(async (tx) => {
        const created = await ensureCustomerWithAccountTx(tx, {
          name,
          nameEn: body.nameEn ? String(body.nameEn).trim() : undefined,
          phone: body.phone ? String(body.phone).trim() : undefined,
          address: body.address ? String(body.address).trim() : undefined,
          costCenterId: body.costCenterId ? String(body.costCenterId).trim() : undefined,
          tenantSlug: getActiveTenantSlug(),
        });

        if (body.creditLimit !== undefined || body.pricingTier !== undefined) {
          await tx.customer.update({
            where: { id: created.id },
            data: {
              ...(body.creditLimit !== undefined
                ? { creditLimit: Math.max(0, Number(body.creditLimit) || 0) }
                : {}),
              ...(body.pricingTier !== undefined
                ? { pricingTier: normalizePricingTier(body.pricingTier) }
                : {}),
            },
          });
        }

        await recordAuditDiffTx(tx, {
          userId: auth.actor.userId,
          action: "CREATE",
          entity: "Customer",
          entityId: created.id,
          before: null,
          after: { code: created.code, nameAr: created.nameAr, phone: created.phone },
        });

        // Auto-link any existing unlinked ClientPortalAccount matching normalized phone (prevents split origins)
        const phoneCheck = normalizeClientPhone(created.phone);
        if (phoneCheck.valid && phoneCheck.normalized) {
          const effectiveSlug = getActiveTenantSlug();
          const unlinkedPortal = await tx.clientPortalAccount.findFirst({
            where: {
              ...(effectiveSlug && effectiveSlug !== "default" ? { tenantSlug: effectiveSlug } : {}),
              customerId: null,
              OR: [
                { normalizedPhone: phoneCheck.normalized },
                { phone: phoneCheck.normalized },
                ...(created.phone ? [{ phone: created.phone }] : []),
              ],
            },
          });
          if (unlinkedPortal) {
            await tx.clientPortalAccount.update({
              where: { id: unlinkedPortal.id },
              data: { customerId: created.id },
            });
            await tx.clientGoodsRequest.updateMany({
              where: { clientAccountId: unlinkedPortal.id, customerId: null },
              data: { customerId: created.id },
            });
            await appendAuditLogTx(tx, {
              userId: auth.actor.userId,
              userDisplay: auth.actor.userDisplay || "مسؤول المبيعات",
              userRole: auth.actor.userRole,
              actionType: "CLIENT_AUTO_LINKED_ON_CUSTOMER_CREATE",
              entityReference: created.id,
              details: `[tenant:${effectiveSlug}] ربط تلقائي لبطاقة العميل ${created.nameAr} (${created.code}) بحساب البوابة القائم (${unlinkedPortal.id}) بناءً على تطابق رقم الجوال الموحد`,
            });
          }
        }

        return tx.customer.findUnique({
          where: { id: created.id },
          include: { account: { select: { id: true, code: true, nameAr: true, nameEn: true } } },
        });
      });

      return NextResponse.json({ customer }, { status: 201 });
    } catch (error) {
      console.error("POST /api/sales/customers error:", error);
      return jsonError("تعذر إنشاء ملف العميل", 500);
    }
  });
});

async function handleUpdateCustomer(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "customers",
      action: "edit",
    });
    if (!auth.ok) return auth.response;

    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف العميل مطلوب للتحديث", 400);

    const tenantSlug = getActiveTenantSlug();
    const existing = await prisma.customer.findFirst({ where: { id, tenantSlug } });
    if (!existing) return jsonError("العميل غير موجود", 404);

    const nextNameAr =
      body.nameAr !== undefined
        ? String(body.nameAr).trim()
        : body.name !== undefined
          ? String(body.name).trim()
          : existing.nameAr;
    const nextNameEn =
      body.nameEn !== undefined ? String(body.nameEn || nextNameAr).trim() : existing.nameEn;

    const customer = await prisma.$transaction(async (tx) => {
      const updated = await tx.customer.update({
        where: { id },
        data: {
          name: nextNameAr,
          nameAr: nextNameAr,
          nameEn: nextNameEn,
          ...(body.phone !== undefined ? { phone: String(body.phone).trim() } : {}),
          ...(body.creditLimit !== undefined
            ? { creditLimit: Math.max(0, Number(body.creditLimit) || 0) }
            : {}),
          ...(body.pricingTier !== undefined
            ? { pricingTier: normalizePricingTier(body.pricingTier) }
            : {}),
          ...(body.address !== undefined
            ? { address: body.address ? String(body.address).trim() : null }
            : {}),
          ...(body.costCenterId !== undefined
            ? { costCenterId: body.costCenterId ? String(body.costCenterId).trim() : null }
            : {}),
        },
        include: { account: { select: { id: true, code: true, nameAr: true, nameEn: true } } },
      });

      if (body.nameAr !== undefined || body.name !== undefined || body.nameEn !== undefined) {
        await tx.account.update({
          where: { id: existing.accountId },
          data: {
            nameAr: nextNameAr,
            nameEn: nextNameEn || nextNameAr,
          },
        });
      }

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "Customer",
        entityId: id,
        before: { nameAr: existing.nameAr, phone: existing.phone, address: existing.address },
        after: { nameAr: updated.nameAr, phone: updated.phone, address: updated.address },
      });

      return updated;
    });

    return NextResponse.json({ success: true, customer });
  } catch (error) {
    console.error("PATCH /api/sales/customers error:", error);
    return jsonError("تعذر تحديث بيانات العميل", 500);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handleUpdateCustomer(req);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handleUpdateCustomer(req);
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const auth = await authorizeApiAction(body, req, {
      moduleId: "customers",
      action: "delete",
    });
    if (!auth.ok) return auth.response;

    const id = searchParams.get("id") || String(body.id || "");
    const action = String(body.action || searchParams.get("action") || "SAFE_DELETE").toUpperCase();
    if (!id) return jsonError("معرف العميل مطلوب للحذف", 400);

    const tenantSlug = getActiveTenantSlug();
    const scopedCustomer = await prisma.customer.findFirst({ where: { id, tenantSlug }, select: { id: true } });
    if (!scopedCustomer) return jsonError("العميل غير موجود", 404);

    const actor = {
      userId: auth.actor.userId,
      userRole: auth.actor.userRole,
      userDisplay: auth.actor.userDisplay,
    };

    let result;
    if (action === "ARCHIVE") {
      result = await archiveMasterRecord("Customer", id, actor);
    } else if (action === "RESTORE") {
      result = await restoreMasterRecord("Customer", id, actor);
    } else {
      result = await safeDeleteOrArchiveMasterRecord("Customer", id, actor);
    }

    return NextResponse.json({ ...result, success: result.ok }, { status: result.status });
  } catch (error) {
    console.error("DELETE /api/sales/customers error:", error);
    return jsonError("تعذر حذف أو أرشفة العميل", 500);
  }
});
