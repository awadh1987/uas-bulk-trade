import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, forbiddenError, jsonError } from "@/lib/apiHelpers";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import {
  ensurePeriodsForYear,
  listAccountingPeriods,
  runPeriodCloseChecklist,
  updateAccountingPeriodStatus,
  type AccountingPeriodStatus,
} from "@/lib/accounting/periodEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "reports" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const checklistId = searchParams.get("checklistId");
    if (checklistId) {
      const checklist = await runPeriodCloseChecklist(checklistId);
      return NextResponse.json(checklist);
    }

    const yearParam = searchParams.get("year");
    const fiscalYearId = searchParams.get("fiscalYearId") || undefined;
    const year = yearParam ? Number(yearParam) : new Date().getUTCFullYear();
    const periods = await listAccountingPeriods({ year, fiscalYearId });
    return NextResponse.json({ periods });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تحميل الفترات المحاسبية";
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, { moduleId: "coa", action: "post" });
      if (!auth.ok) return auth.response;

      const action = String(body.action || "SET_STATUS").toUpperCase();
      if (action === "GENERATE_YEAR") {
        const year = Number(body.year) || new Date().getUTCFullYear();
        const fiscalYearId = body.fiscalYearId ? String(body.fiscalYearId).trim() : null;
        const periods = await ensurePeriodsForYear(year, fiscalYearId);
        return NextResponse.json({ periods }, { status: 201 });
      }

      if (action === "CHECKLIST") {
        const periodId = String(body.periodId || "").trim();
        if (!periodId) return jsonError("معرف الفترة مطلوب", 400);
        const checklist = await runPeriodCloseChecklist(periodId);
        return NextResponse.json(checklist);
      }

      const periodId = String(body.periodId || "").trim();
      const nextStatus = String(body.status || "").toUpperCase() as AccountingPeriodStatus;
      if (!periodId || !["OPEN", "SOFT_CLOSED", "HARD_CLOSED"].includes(nextStatus)) {
        return jsonError("يرجى تحديد الفترة والحالة (OPEN | SOFT_CLOSED | HARD_CLOSED)", 400);
      }

      const existingPeriod = await prisma.accountingPeriod.findUnique({ where: { id: periodId } });
      if (!existingPeriod) return jsonError("ACCOUNTING_PERIOD_NOT_FOUND", 404);

      if (existingPeriod.status === "HARD_CLOSED" && nextStatus !== "HARD_CLOSED") {
        if (auth.actor.userRole !== "SUPER_ADMIN") {
          return forbiddenError("HARD_CLOSE_REOPEN_FORBIDDEN: إعادة فتح فترة مقفلة إقفالاً نهائياً تقتصر على مدير النظام الأعلى فقط.");
        }
        if (!body.notes || !String(body.notes).trim()) {
          return jsonError("REOPEN_REASON_REQUIRED: يرجى ذكر سبب موثق لإعادة فتح الفترة المقفلة نهائياً.", 400);
        }
      }

      if (nextStatus === "HARD_CLOSED" && Boolean(body.forceClose)) {
        if (auth.actor.userRole !== "SUPER_ADMIN") {
          return forbiddenError("FORCE_CLOSE_FORBIDDEN: الإقفال القسري للفترات المحاسبية مقتصر على مدير النظام الأعلى فقط.");
        }
        if (!body.notes || !String(body.notes).trim()) {
          return jsonError("FORCE_CLOSE_REASON_REQUIRED: يرجى توثيق سبب الإقفال القسري في حقل الملاحظات.", 400);
        }
      }

      if (nextStatus === "HARD_CLOSED" && !Boolean(body.forceClose)) {
        const checklist = await runPeriodCloseChecklist(periodId);
        const requireFull = Boolean(body.requireFullReconciliation);
        const failedCore =
          checklist.checks.pendingApprovals > 0 || !checklist.checks.trialBalanceBalanced;
        const failedFull =
          requireFull &&
          (checklist.checks.unpostedFixedAssetDepreciations > 0 ||
            !checklist.checks.isInventoryTiedToGl ||
            !checklist.checks.isArTiedToGl ||
            !checklist.checks.isApTiedToGl ||
            !checklist.checks.isTreasuryTiedToGl);
        if (failedCore || failedFull) {
          return NextResponse.json(
            {
              success: false,
              code: "PERIOD_CHECKLIST_FAILED",
              error:
                "PERIOD_CHECKLIST_FAILED: تعذر الإقفال النهائي قبل إكمال الاعتمادات المعلقة وتوازن ميزان المراجعة والمطابقات.",
              checklist,
            },
            { status: 409 }
          );
        }
      }

      const updated = await updateAccountingPeriodStatus({
        periodId,
        status: nextStatus,
        actorUserId: auth.actor.userId,
        actorRole: auth.actor.userRole,
        notes: body.notes !== undefined ? String(body.notes) : undefined,
      });
      return NextResponse.json({ period: updated });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر تحديث الفترة المحاسبية";
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : msg.includes("FORBIDDEN") ? 403 : 400);
    }
  });
});
