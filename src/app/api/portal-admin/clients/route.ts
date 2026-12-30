import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, forbiddenError, jsonError } from "@/lib/apiHelpers";
import { canApprovePortalClients, canResetPortalClientPassword } from "@/lib/permissions";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { normalizeClientPhone, resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { portalErrorStatus, stripPolicyPrefix } from "@/lib/clientPortal/portalPolicy";
import {
  listUnifiedClientsDirectory,
  sanitizeClientAccount,
  staffBulkSetClientSectorMode,
  staffManageClientAccount,
  staffProvisionPortalAccountForCustomer,
  staffResetClientPassword,
  staffReviewClientRegistration,
  staffSyncAndLinkClientAccount,
} from "@/lib/clientPortal/portalService";
import { getActiveTenantId } from "@/lib/tenant/tenantContext";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { resolveTenantCloudUrl } from "@/lib/serverConnection";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "customers" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const scope = resolveRequestTenantScope(req);
    const status = (searchParams.get("status") || "ALL").trim().toUpperCase();
    const search = (searchParams.get("search") || searchParams.get("q") || "").trim();
    const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
    const pageSize = Math.min(200, Math.max(1, Number.parseInt(searchParams.get("pageSize") || searchParams.get("limit") || "50", 10) || 50));

    const whereClause: Record<string, unknown> = {
      ...(scope.tenantSlug && scope.tenantSlug !== "default" ? { tenantSlug: scope.tenantSlug } : {}),
      ...(status && status !== "ALL" ? { status } : {}),
      ...(status === "ALL" && searchParams.get("includeArchived") !== "1" ? { status: { not: "ARCHIVED" } } : {}),
      ...(search
        ? {
          OR: [
            { fullName: { contains: search } },
            { tradeName: { contains: search } },
            { phone: { contains: search } },
            { normalizedPhone: { contains: search } },
            { email: { contains: search } },
          ],
        }
        : {}),
    };

    const tenantCustomerWhere = {
      isActive: true,
      ...(scope.tenantSlug && scope.tenantSlug !== "default" ? { tenantSlug: scope.tenantSlug } : {}),
    };
    const tenantPortalWhere = {
      ...(scope.tenantSlug && scope.tenantSlug !== "default" ? { tenantSlug: scope.tenantSlug } : {}),
    };

    const [total, accounts, allLinkedPortalRefs, customers, unifiedClients] = await Promise.all([
      prisma.clientPortalAccount.count({ where: whereClause }),
      prisma.clientPortalAccount.findMany({
        where: whereClause,
        orderBy: [{ createdAt: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.clientPortalAccount.findMany({
        where: tenantPortalWhere,
        select: { id: true, customerId: true, status: true },
      }),
      prisma.customer.findMany({
        where: tenantCustomerWhere,
        select: {
          id: true,
          code: true,
          nameAr: true,
          phone: true,
          creditLimit: true,
          pricingTier: true,
          account: { select: { code: true } },
        },
        orderBy: { code: "asc" },
      }),
      listUnifiedClientsDirectory(scope.tenantSlug),
    ]);

    const custMap = new Map(customers.map((c) => [c.id, c]));
    const portalByCustomerId = new Map<string, { id: string; status: string }>();
    for (const ref of allLinkedPortalRefs) {
      if (ref.customerId && !portalByCustomerId.has(ref.customerId)) {
        portalByCustomerId.set(ref.customerId, { id: ref.id, status: ref.status });
      }
    }
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const availableCustomers = customers.map((c) => {
      const linkedPortal = portalByCustomerId.get(c.id) || null;
      return {
        id: c.id,
        code: c.code,
        nameAr: c.nameAr,
        phone: c.phone,
        creditLimit: Number(c.creditLimit || 0),
        pricingTier: c.pricingTier || "WHOLESALE",
        accountCode: c.account?.code || null,
        hasPortalAccount: Boolean(linkedPortal),
        portalAccountId: linkedPortal?.id || null,
        portalStatus: linkedPortal?.status || null,
      };
    });
    const unlinkedCustomers = availableCustomers.filter((c) => !c.hasPortalAccount);

    return NextResponse.json({
      success: true,
      pagination: {
        page,
        pageSize,
        total,
        totalPages,
        hasMore: page < totalPages,
      },
      clients: accounts.map((acc) => {
        const linkedCust = acc.customerId ? custMap.get(acc.customerId) : undefined;
        return {
          ...sanitizeClientAccount(acc, Number(linkedCust?.creditLimit || 0)),
          linkedCustomerCode: linkedCust?.code || null,
          linkedAccountCode: linkedCust?.account?.code || null,
        };
      }),
      availableCustomers,
      unlinkedCustomers,
      unifiedClients,
    });
  } catch (err) {
    console.error("GET /api/portal-admin/clients error:", err);
    return jsonError("تعذر تحميل قائمة حسابات بوابة العملاء", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "customers",
      action: "edit",
    });
    if (!auth.ok) return auth.response;

    const rawAction = String(body.action || "").trim().toUpperCase();
    if (rawAction === "SYNC_CUSTOMER_LINK") {
      if (!canApprovePortalClients(auth.actor.user || auth.actor.userRole)) {
        return forbiddenError("⛔ ليس لديك صلاحية ربط أو مزامنة حسابات العملاء");
      }
      const scope = resolveRequestTenantScope(req);
      const portalUrl = `${resolveTenantCloudUrl(scope.tenantSlug)}/portal`;
      const synced = await staffSyncAndLinkClientAccount({
        customerId: body.customerId ? String(body.customerId).trim() : undefined,
        clientAccountId: body.clientAccountId ? String(body.clientAccountId).trim() : undefined,
        tenantSlug: scope.tenantSlug,
        tenantId: getActiveTenantId(),
        email: body.email ? String(body.email) : undefined,
        phone: body.phone ? String(body.phone) : undefined,
        temporaryPassword: body.temporaryPassword ? String(body.temporaryPassword) : undefined,
        portalUrl,
        actor: {
          userId: auth.actor.userId,
          userDisplay: auth.actor.userDisplay || "مسؤول النظام",
          userRole: auth.actor.userRole,
        },
      });
      return NextResponse.json({
        success: true,
        ...synced,
        message: synced.alreadyLinked
          ? "✅ تمت مزامنة حساب العميل الموحد والتحقق من ربط الطلبات وحساب الأستاذ"
          : synced.linkedExisting
            ? "✅ تم ربط ومزامنة حساب العميل الموحد بنفس حساب الأستاذ العام (COA) دون تكرار"
            : "✅ تم تفعيل وربط حساب العميل الموحد وتسجيل ذلك في سجل التدقيق",
      });
    }

    if (rawAction === "UPDATE_CLIENT_PROFILE") {
      if (!canApprovePortalClients(auth.actor.user || auth.actor.userRole)) {
        return forbiddenError("⛔ ليس لديك صلاحية تعديل بيانات حسابات بوابة العملاء");
      }
      const scope = resolveRequestTenantScope(req);
      const clientId = String(body.clientId || body.id || "").trim();
      const fullName = String(body.fullName || "").trim();
      const tradeName = body.tradeName !== undefined ? String(body.tradeName || "").trim() : undefined;
      const rawPhone = String(body.phone || "").trim();
      if (!clientId || !fullName || !rawPhone) {
        return jsonError("معرف العميل والاسم الكامل ورقم الجوال مطلوبة", 400);
      }
      const normalizedPhone = normalizeClientPhone(rawPhone);
      if (!normalizedPhone || normalizedPhone.length < 7) {
        return jsonError("رقم الجوال غير صالح", 400);
      }

      const tenantFilter =
        scope.tenantSlug && scope.tenantSlug !== "default" ? { tenantSlug: scope.tenantSlug } : {};
      const existing = await prisma.clientPortalAccount.findFirst({
        where: { id: clientId, ...tenantFilter },
      });
      if (!existing) {
        return jsonError("حساب العميل غير موجود", 404);
      }

      const phoneConflict = await prisma.clientPortalAccount.findFirst({
        where: {
          ...tenantFilter,
          id: { not: clientId },
          OR: [{ normalizedPhone }, { phone: rawPhone }],
        },
        select: { id: true, fullName: true },
      });
      if (phoneConflict) {
        return jsonError(`رقم الجوال مستخدم بالفعل لحساب عميل آخر (${phoneConflict.fullName})`, 409);
      }

      const updated = await prisma.$transaction(async (tx) => {
        const nextAcc = await tx.clientPortalAccount.update({
          where: { id: clientId },
          data: {
            fullName,
            ...(tradeName !== undefined ? { tradeName: tradeName || null } : {}),
            phone: rawPhone,
            normalizedPhone,
          },
        });

        if (existing.customerId) {
          const cust = await tx.customer.findUnique({
            where: { id: existing.customerId },
            select: { id: true, accountId: true },
          });
          if (cust) {
            await tx.customer.update({
              where: { id: cust.id },
              data: {
                nameAr: fullName,
                phone: rawPhone,
              },
            });
            if (cust.accountId) {
              await tx.account.update({
                where: { id: cust.accountId },
                data: { nameAr: fullName },
              });
            }
          }
        }

        await appendAuditLogTx(tx, {
          actorId: auth.actor.userId,
          actorRole: auth.actor.userRole,
          actorDisplay: auth.actor.userDisplay || "مسؤول النظام",
          action: "PORTAL_CLIENT_PROFILE_UPDATED",
          entityType: "ClientPortalAccount",
          entityId: clientId,
          summaryAr: `تعديل الاسم والجوال لحساب العميل: ${fullName} (${rawPhone})`,
          beforeJson: JSON.stringify({
            fullName: existing.fullName,
            tradeName: existing.tradeName,
            phone: existing.phone,
          }),
          afterJson: JSON.stringify({
            fullName: nextAcc.fullName,
            tradeName: nextAcc.tradeName,
            phone: nextAcc.phone,
          }),
        });

        return nextAcc;
      });

      return NextResponse.json({
        success: true,
        client: sanitizeClientAccount(updated),
        message: "✅ تم تحديث اسم العميل ورقم الجوال ومزامنتهما مع دليل الحسابات",
      });
    }

    if (rawAction === "PROVISION_FROM_CUSTOMER") {
      if (!canApprovePortalClients(auth.actor.user || auth.actor.userRole)) {
        return forbiddenError("⛔ ليس لديك صلاحية تفعيل أو ربط حسابات بوابة العملاء");
      }
      const scope = resolveRequestTenantScope(req);
      const portalUrl = `${resolveTenantCloudUrl(scope.tenantSlug)}/portal`;
      const provisioned = await staffProvisionPortalAccountForCustomer({
        customerId: String(body.customerId || "").trim(),
        tenantSlug: scope.tenantSlug,
        tenantId: getActiveTenantId(),
        email: body.email ? String(body.email) : undefined,
        phone: body.phone ? String(body.phone) : undefined,
        temporaryPassword: body.temporaryPassword ? String(body.temporaryPassword) : undefined,
        preferredPickup: body.preferredPickup ? String(body.preferredPickup) : undefined,
        clientType: body.clientType ? String(body.clientType) : undefined,
        portalUrl,
        actor: {
          userId: auth.actor.userId,
          userDisplay: auth.actor.userDisplay || "مسؤول النظام",
          userRole: auth.actor.userRole,
        },
      });
      return NextResponse.json({
        success: true,
        ...provisioned,
        message: provisioned.alreadyLinked
          ? "✅ حساب بوابة العملاء مفعل ومربوط مسبقاً بهذه البطاقة"
          : provisioned.linkedExisting
            ? "✅ تم ربط وتفعيل حساب بوابة العملاء القائم ببطاقة العميل دون تكرار حساب الأستاذ"
            : "✅ تم تفعيل حساب بوابة العملاء وربطه مباشرة بنفس حساب الأستاذ العام (COA)",
      });
    }

    const MANAGE_ACTIONS = [
      "SUSPEND",
      "ARCHIVE",
      "REACTIVATE",
      "REVOKE_SESSIONS",
      "SET_SECTORS",
      "SET_CREDIT_LIMIT",
      "BULK_SET_SECTORS",
    ];
    if (MANAGE_ACTIONS.includes(rawAction)) {
      if (!canApprovePortalClients(auth.actor.user || auth.actor.userRole)) {
        return forbiddenError("⛔ ليس لديك صلاحية إدارة حسابات عملاء البوابة");
      }
      const actor = {
        userId: auth.actor.userId,
        userDisplay: auth.actor.userDisplay || "مسؤول النظام",
        userRole: auth.actor.userRole,
      };
      try {
        if (rawAction === "BULK_SET_SECTORS") {
          const bulk = await staffBulkSetClientSectorMode({
            clientAccountIds: Array.isArray(body.clientAccountIds)
              ? body.clientAccountIds.map((x) => String(x))
              : [],
            sectorMode: String(body.sectorMode || ""),
            tenantSlug: resolveRequestTenantScope(req).tenantSlug,
            actor,
          });
          return NextResponse.json({ success: true, ...bulk, message: `✅ تم تحديث القطاعات لـ ${bulk.updatedCount} عميل` });
        }
        const client = await staffManageClientAccount({
          clientAccountId: String(body.clientAccountId || "").trim(),
          action: rawAction as "SUSPEND",
          sectorMode: body.sectorMode !== undefined ? String(body.sectorMode) : undefined,
          creditLimit: body.creditLimit !== undefined && body.creditLimit !== "" ? Number(body.creditLimit) : undefined,
          reason: body.reason ? String(body.reason) : undefined,
          actor,
        });
        return NextResponse.json({ success: true, client, message: "✅ تم تنفيذ الإجراء على حساب العميل" });
      } catch (e: unknown) {
        const m = e instanceof Error ? e.message : "تعذر تنفيذ الإجراء";
        return jsonError(stripPolicyPrefix(m), portalErrorStatus(e));
      }
    }

    const clientAccountId = String(body.clientAccountId || "").trim();
    const actionRaw = String(body.action || "").trim().toUpperCase();
    const action =
      actionRaw === "APPROVE" ||
        actionRaw === "REJECT" ||
        actionRaw === "SUSPEND" ||
        actionRaw === "RESET_PASSWORD"
        ? actionRaw
        : null;

    if (!clientAccountId || !action) {
      return jsonError(
        "clientAccountId و action (APPROVE / REJECT / SUSPEND / RESET_PASSWORD) مطلوبان",
        400
      );
    }

    const scope = resolveRequestTenantScope(req);
    const portalUrl = `${resolveTenantCloudUrl(scope.tenantSlug)}/portal`;

    if (action === "RESET_PASSWORD") {
      if (!canResetPortalClientPassword(auth.actor.user || auth.actor.userRole)) {
        return forbiddenError("⛔ ليس لديك صلاحية إعادة تعيين كلمات مرور عملاء البوابة");
      }
      const resetResult = await staffResetClientPassword({
        clientAccountId,
        customTemporaryPassword: body.temporaryPassword
          ? String(body.temporaryPassword)
          : undefined,
        portalUrl,
        tenantSlug: scope.tenantSlug,
        actor: {
          userId: auth.actor.userId,
          userDisplay: auth.actor.userDisplay || "مسؤول النظام",
          userRole: auth.actor.userRole,
        },
      });

      return NextResponse.json({
        success: true,
        client: resetResult.client,
        temporaryPassword: resetResult.temporaryPassword,
        resetCode: resetResult.resetCode,
        expiresAt: resetResult.expiresAt,
        message: "✅ تم إنشاء كلمة مرور مؤقتة للعميل وإدراج إشعار للمراجعة والإرسال",
      });
    }

    if (!canApprovePortalClients(auth.actor.user || auth.actor.userRole)) {
      return forbiddenError("⛔ ليس لديك صلاحية اعتماد أو تعليق حسابات عملاء البوابة");
    }

    const updated = await staffReviewClientRegistration({
      clientAccountId,
      action,
      creditLimit:
        body.creditLimit !== undefined && body.creditLimit !== ""
          ? Number(body.creditLimit)
          : undefined,
      linkCustomerId: body.linkCustomerId ? String(body.linkCustomerId) : undefined,
      rejectedReason: body.rejectedReason ? String(body.rejectedReason) : undefined,
      notes: body.notes !== undefined ? String(body.notes) : undefined,
      portalUrl,
      actor: {
        userId: auth.actor.userId,
        userDisplay: auth.actor.userDisplay || "مسؤول النظام",
        userRole: auth.actor.userRole,
      },
    });

    return NextResponse.json({
      success: true,
      client: updated,
      message:
        action === "APPROVE"
          ? "✅ تم اعتماد حساب العميل وربطه بشجرة الحسابات وإعداد إشعار للعميل"
          : "✅ تم تحديث حالة حساب العميل",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر تنفيذ العملية على حساب العميل";
    return jsonError(msg, 400);
  }
});
