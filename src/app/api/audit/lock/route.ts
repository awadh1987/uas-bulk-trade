import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import { authorizeApiAction, forbiddenError, jsonError } from "@/lib/apiHelpers";
import { canLockPeriod } from "@/lib/permissions";
import {
  ensurePeriodsForYear,
  updateAccountingPeriodStatus,
  type AccountingPeriodStatus,
} from "@/lib/accounting/periodEngine";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "audit",
      action: "approve",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    if (!canLockPeriod(actor.user || actor.userRole)) {
      return forbiddenError("⛔ إغلاق وإعادة فتح الفترات المحاسبية محصور بالإدارة العليا ورئيس الحسابات");
    }

    // 1. Commercial AccountingPeriod lock/reopen by periodId or periodCode (YYYY-MM)
    const periodIdParam = String(body.periodId || "").trim();
    const periodCodeParam = String(body.periodCode || "").trim();
    if (periodIdParam || periodCodeParam) {
      let targetPeriodId = periodIdParam;
      if (!targetPeriodId && periodCodeParam) {
        const match = periodCodeParam.match(/^(\d{4})-(\d{2})$/);
        if (!match) {
          return jsonError("صيغة رمز الفترة غير صالحة (المطلوب YYYY-MM)", 400);
        }
        const yr = Number(match[1]);
        await ensurePeriodsForYear(yr);
        const found = await prisma.accountingPeriod.findUnique({ where: { code: periodCodeParam } });
        if (!found) return jsonError("الفترة المحاسبية غير موجودة", 404);
        targetPeriodId = found.id;
      }

      const rawStatus = String(body.status || "SOFT_CLOSED").trim().toUpperCase();
      if (!["OPEN", "SOFT_CLOSED", "HARD_CLOSED"].includes(rawStatus)) {
        return jsonError("حالة الفترة يجب أن تكون OPEN أو SOFT_CLOSED أو HARD_CLOSED", 400);
      }

      const updatedPeriod = await updateAccountingPeriodStatus({
        periodId: targetPeriodId,
        status: rawStatus as AccountingPeriodStatus,
        actorUserId: actor.userId,
        actorRole: actor.userRole,
        notes: body.notes !== undefined ? (body.notes ? String(body.notes) : null) : undefined,
      });

      const state = await getBootstrapState();
      return NextResponse.json({ period: updatedPeriod, state });
    }

    // 2. Commercial global periodLockDate toggle
    if ("periodLockDate" in body) {
      const nextLockDate =
        body.periodLockDate && String(body.periodLockDate).trim()
          ? String(body.periodLockDate).trim().slice(0, 10)
          : null;
      if (nextLockDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextLockDate)) {
        return jsonError("صيغة تاريخ القفل المحاسبي غير صالحة (YYYY-MM-DD)", 400);
      }

      const closedFy = await prisma.fiscalYear.findFirst({
        where: { status: "CLOSED" },
        orderBy: { endDate: "desc" },
        select: { code: true, endDate: true },
      });
      if (closedFy) {
        const closedEndYmd = closedFy.endDate.toISOString().slice(0, 10);
        if (!nextLockDate || nextLockDate < closedEndYmd) {
          return forbiddenError(
            `CLOSED_FISCAL_YEAR_LOCK_FORBIDDEN: لا يمكن إلغاء أو إرجاع تاريخ قفل الفترات لما قبل نهاية السنة المالية المقفلة (${closedFy.code}: ${closedEndYmd}).`
          );
        }
      }

      await prisma.$transaction(async (tx) => {
        await tx.systemSettings.upsert({
          where: { id: "default" },
          update: { periodLockDate: nextLockDate },
          create: { id: "default", periodLockDate: nextLockDate },
        });
        await appendAuditLogTx(tx, {
          ...actor,
          actionType: nextLockDate
            ? `تفعيل قفل الفترة التجارية حتى ${nextLockDate} 🔒`
            : "إلغاء قفل الفترة التجارية العام 🔓",
          entityReference: "SystemSettings:default",
          details: `periodLockDate=${nextLockDate ?? "null"}`,
        });
      });

      const state = await getBootstrapState();
      return NextResponse.json({ periodLockDate: nextLockDate, state });
    }

    // 3. Legacy HarvestCycle toggle fallback (when neither periodId, periodCode, nor periodLockDate passed)
    const key = String(body.key || "").trim();
    const cycleId = String(body.cycleId || "").trim();
    const [projectId, harvestName] = key.split("::");

    if (!cycleId && (!projectId || !harvestName)) {
      return jsonError("يرجى تحديد الفترة المحاسبية أو تاريخ القفل أو معرف الدورة", 400);
    }

    await prisma.$transaction(async (tx) => {
      const cycle = cycleId
        ? await tx.harvestCycle.findUnique({ where: { id: cycleId } })
        : await tx.harvestCycle.findFirst({ where: { projectId, name: harvestName } });
      if (!cycle) throw new Error("CYCLE_NOT_FOUND");

      const nextLocked = !cycle.isLocked;
      await tx.harvestCycle.update({
        where: { id: cycle.id },
        data: {
          isLocked: nextLocked,
          lockedByUserId: nextLocked ? actor.userId : null,
          lockedById: nextLocked ? actor.userId : null,
          lockedAt: nextLocked ? new Date() : null,
        },
      });

      if (actor.userId) {
        const actorUser = await tx.user.findUnique({ where: { id: actor.userId }, select: { id: true } });
        if (actorUser) {
          await tx.auditLog.create({
            data: {
              userId: actorUser.id,
              action: "LOCK",
              entity: "HarvestCycle",
              entityId: cycle.id,
              details: { projectId: cycle.projectId, name: cycle.name, isLocked: nextLocked },
            },
          });
        }
      }

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: nextLocked ? "إغلاق فترة الدورة 🔒" : "إعادة فتح فترة الدورة 🔓",
        entityReference: cycle.id,
        details: `المعرف: ${cycle.projectId}::${cycle.name}`,
      });
    });

    const state = await getBootstrapState();
    return NextResponse.json({ state });
  } catch (error) {
    if (error instanceof Error && error.message === "CYCLE_NOT_FOUND") {
      return jsonError("الدورة غير موجودة", 404);
    }
    if (error instanceof Error && error.message === "ACCOUNTING_PERIOD_NOT_FOUND") {
      return jsonError("الفترة المحاسبية غير موجودة", 404);
    }
    if (
      error instanceof Error &&
      (error.message.includes("FORBIDDEN") || error.message.includes("REOPEN_REASON_REQUIRED"))
    ) {
      return jsonError(error.message, error.message.includes("FORBIDDEN") ? 403 : 400);
    }
    console.error("POST /api/audit/lock error:", error);
    return jsonError("تعذر تغيير حالة القفل المحاسبي", 500);
  }
});
