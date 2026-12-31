import { portalErrorStatus, stripPolicyPrefix } from "@/lib/clientPortal/portalPolicy";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import {
  bulkHideClientGoodsRequests,
  lifecycleClientGoodsRequest,
  listUnifiedClientsDirectory,
  serializeRequest,
  staffProcessGoodsRequest,
  type ClientOrStaffLifecycleAction,
} from "@/lib/clientPortal/portalService";
import { resolveTenantCloudUrl } from "@/lib/serverConnection";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "sales" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const status = (searchParams.get("status") || "ALL").trim().toUpperCase();
    const pickup = (searchParams.get("pickup") || "").trim();
    const search = (searchParams.get("search") || searchParams.get("q") || "").trim();
    const sectorType = (searchParams.get("sectorType") || "ALL").trim().toUpperCase();
    const includeHidden = searchParams.get("includeHidden") === "1";
    const includeArchived = searchParams.get("includeArchived") !== "0";
    const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
    const pageSize = Math.min(200, Math.max(1, Number.parseInt(searchParams.get("pageSize") || searchParams.get("limit") || "50", 10) || 50));

    const whereClause: Record<string, unknown> = {
      // Client-side drafts are private to the End User until submitted
      ...(status && status !== "ALL" ? { status } : { status: { not: "DRAFT" } }),
      ...(!includeHidden ? { isHiddenByStaff: false } : {}),
      ...(!includeArchived ? { isArchived: false } : {}),
      ...(sectorType && sectorType !== "ALL" ? { sectorType } : {}),
      ...(pickup ? { pickupLocation: { contains: pickup } } : {}),
      ...(search
        ? {
          OR: [
            { requestNumber: { contains: search } },
            { pickupLocation: { contains: search } },
            { clientAccount: { fullName: { contains: search } } },
            { clientAccount: { phone: { contains: search } } },
          ],
        }
        : {}),
    };

    const scope = resolveRequestTenantScope(req);
    const [total, rows, projects, treasuries, unifiedClients] = await Promise.all([
      prisma.clientGoodsRequest.count({ where: whereClause }),
      prisma.clientGoodsRequest.findMany({
        where: whereClause,
        include: {
          clientAccount: {
            select: {
              id: true,
              fullName: true,
              tradeName: true,
              phone: true,
              email: true,
              clientType: true,
              customerId: true,
            },
          },
          lines: { orderBy: { lineOrder: "asc" } },
        },
        orderBy: [{ createdAt: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.project.findMany({
        where: { isActive: true },
        select: { id: true, code: true, nameAr: true },
        orderBy: { createdAt: "asc" },
      }),
      prisma.treasuryAccount.findMany({
        where: { isActive: true },
        select: { id: true, code: true, nameAr: true, currency: true },
        orderBy: { code: "asc" },
      }),
      listUnifiedClientsDirectory(scope.tenantSlug),
    ]);

    const filtered = rows.map(serializeRequest);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    return NextResponse.json({
      success: true,
      pagination: {
        page,
        pageSize,
        total,
        totalPages,
        hasMore: page < totalPages,
      },
      requests: filtered,
      projects,
      treasuries,
      unifiedClients,
    });
  } catch (err) {
    console.error("GET /api/portal-admin/requests error:", err);
    return jsonError("تعذر تحميل طلبات العملاء الواردة", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
  try {
    await ensurePortalSchemaReady();
    const body = (await guardedReq.json().catch(() => ({}))) as Record<string, unknown>;
    const actionRaw = String(body.action || "").trim().toUpperCase();
    const scope = resolveRequestTenantScope(guardedReq);

    if (actionRaw === "BULK_WORKFLOW") {
      const workflowAction = String(body.workflowAction || "").trim().toUpperCase();
      const allowedWorkflow = new Set(["CONFIRM", "MARK_READY", "HANDOVER", "ARCHIVE", "UNARCHIVE"]);
      if (!allowedWorkflow.has(workflowAction)) {
        return jsonError("الإجراء الجماعي غير مدعوم", 400);
      }
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "sales",
        action: workflowAction === "HANDOVER" ? "create" : "edit",
      });
      if (!auth.ok) return auth.response;

      const requestIds = Array.isArray(body.requestIds)
        ? Array.from(new Set(body.requestIds.map((id) => String(id || "").trim()).filter(Boolean)))
        : [];
      if (requestIds.length === 0) {
        return jsonError("يرجى تحديد طلب واحد على الأقل", 400);
      }

      const portalOrigin = resolveTenantCloudUrl(scope.tenantSlug);
      const actor = {
        userId: auth.actor.userId,
        userDisplay: auth.actor.userDisplay || "موظف المبيعات",
        userRole: auth.actor.userRole,
      };
      let processedCount = 0;
      const errors: Array<{ requestId: string; error: string }> = [];

      for (const reqId of requestIds) {
        try {
          if (workflowAction === "ARCHIVE" || workflowAction === "UNARCHIVE") {
            await lifecycleClientGoodsRequest({
              requestId: reqId,
              actorScope: "STAFF",
              action: workflowAction,
              actorName: actor.userDisplay,
              actorUserId: actor.userId,
              actorRole: actor.userRole,
              tenantSlug: scope.tenantSlug,
            });
          } else {
            await staffProcessGoodsRequest({
              requestId: reqId,
              action: workflowAction as "CONFIRM" | "MARK_READY" | "HANDOVER",
              tenantSlug: scope.tenantSlug,
              portalUrl: `${portalOrigin}/portal`,
              projectId: body.projectId ? String(body.projectId) : undefined,
              treasuryId: body.treasuryId ? String(body.treasuryId) : null,
              actor,
            });
          }
          processedCount += 1;
        } catch (err) {
          errors.push({
            requestId: reqId,
            error: stripPolicyPrefix(err instanceof Error ? err.message : "تعذر المعالجة"),
          });
        }
      }

      return NextResponse.json({
        success: processedCount > 0 || errors.length === 0,
        processedCount,
        failedCount: errors.length,
        errors,
        message:
          errors.length === 0
            ? `✅ تم تنفيذ الإجراء الجماعي على ${processedCount} طلب بنجاح`
            : `تم تنفيذ الإجراء على ${processedCount} طلب وتعذر ${errors.length}: ${errors[0]?.error || ""}`,
      });
    }

    if (actionRaw === "BULK_HIDE" || actionRaw === "HIDE_COMPLETED") {
      const auth = await authorizeApiAction(body, guardedReq, { moduleId: "sales", action: "edit" });
      if (!auth.ok) return auth.response;

      const requestIds = Array.isArray(body.requestIds)
        ? body.requestIds.map((id) => String(id)).filter(Boolean)
        : undefined;
      const bulkRes = await bulkHideClientGoodsRequests({
        actorScope: "STAFF",
        requestIds,
        includeArchived: Boolean(body.includeArchived ?? true),
      });
      return NextResponse.json({
        success: true,
        updatedCount: bulkRes.updatedCount,
        ids: bulkRes.ids,
        message:
          bulkRes.updatedCount > 0
            ? `✅ تم إخفاء ${bulkRes.updatedCount} طلب مكتمل/ملغى من لوحة الإدارة بأمان`
            : "لا توجد طلبات مكتملة أو ملغاة أو مؤرشفة لإخفائها",
      });
    }

    if (
      actionRaw === "ARCHIVE" ||
      actionRaw === "UNARCHIVE" ||
      actionRaw === "HIDE" ||
      actionRaw === "UNHIDE" ||
      actionRaw === "DELETE"
    ) {
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "sales",
        action: actionRaw === "DELETE" ? "delete" : "edit",
      });
      if (!auth.ok) return auth.response;

      const requestId = String(body.requestId || "").trim();
      if (!requestId) return jsonError("requestId مطلوب", 400);

      const lifecycleRes = await lifecycleClientGoodsRequest({
        requestId,
        actorScope: "STAFF",
        action: actionRaw as ClientOrStaffLifecycleAction,
        actorName: auth.actor.userDisplay || "موظف المبيعات",
        actorUserId: auth.actor.userId,
        actorRole: auth.actor.userRole,
        tenantSlug: scope.tenantSlug,
      });

      return NextResponse.json({
        success: true,
        deleted: Boolean(lifecycleRes.deleted),
        deletedId: lifecycleRes.deletedId,
        request: lifecycleRes.request,
        message:
          actionRaw === "DELETE"
            ? "✅ تم حذف الطلب غير المرحّل بأمان"
            : actionRaw === "ARCHIVE"
              ? "✅ تمت أرشفة الطلب بنجاح"
              : actionRaw === "UNARCHIVE"
                ? "✅ تمت استعادة الطلب من الأرشيف"
                : actionRaw === "HIDE"
                  ? "✅ تم إخفاء الطلب من القائمة"
                  : "✅ تم إظهار الطلب في القائمة",
      });
    }

    const action =
      actionRaw === "CONFIRM" ||
        actionRaw === "MARK_READY" ||
        actionRaw === "HANDOVER" ||
        actionRaw === "AMEND" ||
        actionRaw === "RETURN_TO_CLIENT" ||
        actionRaw === "REJECT" ||
        actionRaw === "CANCEL"
        ? actionRaw
        : null;

    const auth = await authorizeApiAction(body, guardedReq, {
      moduleId: "sales",
      action: action === "HANDOVER" ? "create" : "edit",
    });
    if (!auth.ok) return auth.response;

    const requestId = String(body.requestId || "").trim();
    if (!requestId || !action) {
      return jsonError("requestId و action مطلوبان", 400);
    }

    const lines = Array.isArray(body.lines)
      ? (body.lines as Array<Record<string, unknown>>).map((l) => ({
        id: l.id ? String(l.id) : undefined,
        itemId: l.itemId !== undefined ? (l.itemId ? String(l.itemId) : null) : undefined,
        itemTitle: l.itemTitle !== undefined ? String(l.itemTitle) : undefined,
        confirmedQty: l.confirmedQty !== undefined ? Number(l.confirmedQty) : undefined,
        unitCode: l.unitCode !== undefined ? String(l.unitCode) : undefined,
        unitLabel: l.unitLabel !== undefined ? String(l.unitLabel) : undefined,
        customUnitLabel:
          l.customUnitLabel !== undefined
            ? l.customUnitLabel
              ? String(l.customUnitLabel)
              : null
            : undefined,
        unitPrice: l.unitPrice !== undefined ? Number(l.unitPrice) : undefined,
        notes: l.notes !== undefined ? (l.notes ? String(l.notes) : null) : undefined,
        remove: Boolean(l.remove),
      }))
      : undefined;

    const portalOrigin = resolveTenantCloudUrl(scope.tenantSlug);
    const result = await staffProcessGoodsRequest({
      requestId,
      action,
      tenantSlug: scope.tenantSlug,
      portalUrl: `${portalOrigin}/portal`,
      projectId: body.projectId ? String(body.projectId) : undefined,
      subProjectId: body.subProjectId ? String(body.subProjectId) : null,
      harvestName: body.harvestName ? String(body.harvestName) : undefined,
      treasuryId: body.treasuryId ? String(body.treasuryId) : null,
      immediatePaidAmount:
        body.immediatePaidAmount !== undefined ? Number(body.immediatePaidAmount) : undefined,
      reserveStock: body.reserveStock !== undefined ? Boolean(body.reserveStock) : undefined,
      overrideCreditLimit:
        Boolean(body.overrideCreditLimit) &&
        (auth.actor.userRole === "SUPER_ADMIN" || auth.actor.userRole === "CHIEF_ACCOUNTANT"),
      staffNotes: body.staffNotes !== undefined ? String(body.staffNotes) : undefined,
      reviewerRemarks:
        body.reviewerRemarks !== undefined ? String(body.reviewerRemarks) : undefined,
      returnEditPermissions: body.returnEditPermissions,
      pickupType: body.pickupType ? String(body.pickupType) : undefined,
      pickupLocation:
        body.pickupLocation !== undefined ? String(body.pickupLocation) : undefined,
      customPickupLocation:
        body.customPickupLocation !== undefined ? String(body.customPickupLocation) : undefined,
      pickupNotes:
        body.pickupNotes !== undefined ? (body.pickupNotes ? String(body.pickupNotes) : null) : undefined,
      lines,
      actor: {
        userId: auth.actor.userId,
        userDisplay: auth.actor.userDisplay || "موظف المبيعات",
        userRole: auth.actor.userRole,
      },
    });

    const replay = Boolean((result as { idempotentReplay?: boolean }).idempotentReplay);
    return NextResponse.json({
      success: true,
      idempotentReplay: replay,
      request: result,
      message:
        action === "HANDOVER"
          ? "✅ تم تسليم الطلب وترحيل الفاتورة والقيد المحاسبي وإعداد مسودة إشعار"
          : action === "RETURN_TO_CLIENT"
            ? "✅ تم حفظ التعديلات وإعادة الطلب للعميل للموافقة وإدراج مسودة إشعار"
            : action === "AMEND"
              ? "✅ تم حفظ تعديلات المراجع وتحديث الفروقات"
              : replay
                ? "ℹ️ هذا الطلب معتمد ومرتبط مسبقاً بسجل المبيعات (تم الحفاظ على عدم التكرار)"
                : "✅ تم اعتماد الطلب وفتح دورة البيع في المبيعات والعملاء بنجاح",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر معالجة طلب العميل";
    return jsonError(stripPolicyPrefix(msg), portalErrorStatus(err));
  }
  }, { failClosed: true });
});
