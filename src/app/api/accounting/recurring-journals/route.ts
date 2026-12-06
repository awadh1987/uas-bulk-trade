import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, isCommercialPeriodLockError, jsonError, periodLockedError } from "@/lib/apiHelpers";
import {
  createOrUpdateRecurringSchedule,
  executeDueAutoReversingJournals,
  listRecurringAndAutoReverseStatus,
  runDueRecurringJournals,
  setRecurringScheduleStatus,
} from "@/lib/accounting/recurringAndAutoReverseEngine";
import type { JournalLineInput } from "@/lib/accounting/ledgerService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "ledger", action: "view" });
    if (!auth.ok) return auth.response;

    const status = await listRecurringAndAutoReverseStatus();
    return NextResponse.json(status);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "FAILED_TO_LOAD_RECURRING_SCHEDULES", 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "ledger",
        action: "post",
      });
      if (!auth.ok) return auth.response;

      const action = String(body.action || "CREATE_OR_UPDATE").trim().toUpperCase();

      if (action === "RUN_DUE") {
        const res = await runDueRecurringJournals({
          asOfDate: body.asOfDate ? String(body.asOfDate) : undefined,
          scheduleId: body.scheduleId ? String(body.scheduleId) : undefined,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res);
      }

      if (action === "RUN_AUTO_REVERSALS") {
        const res = await executeDueAutoReversingJournals({
          asOfDate: body.asOfDate ? String(body.asOfDate) : undefined,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res);
      }

      if (action === "SET_STATUS") {
        const scheduleId = String(body.scheduleId || "").trim();
        const status = String(body.status || "").trim().toUpperCase();
        if (!scheduleId || (status !== "ACTIVE" && status !== "PAUSED" && status !== "COMPLETED")) {
          return jsonError("SCHEDULE_ID_AND_VALID_STATUS_REQUIRED", 400);
        }
        const schedule = await setRecurringScheduleStatus({
          scheduleId,
          status: status as "ACTIVE" | "PAUSED" | "COMPLETED",
        });
        return NextResponse.json({ schedule });
      }

      const freq = String(body.frequency || "MONTHLY").trim().toUpperCase();
      if (!["DAILY", "WEEKLY", "MONTHLY", "QUARTERLY", "ANNUAL"].includes(freq)) {
        return jsonError("INVALID_RECURRING_FREQUENCY", 400);
      }

      const schedule = await createOrUpdateRecurringSchedule({
        scheduleId: body.scheduleId ? String(body.scheduleId) : undefined,
        nameAr: String(body.nameAr || ""),
        nameEn: body.nameEn ? String(body.nameEn) : undefined,
        frequency: freq as "DAILY" | "WEEKLY" | "MONTHLY" | "QUARTERLY" | "ANNUAL",
        startDate: String(body.startDate || new Date().toISOString().slice(0, 10)),
        endDate: body.endDate ? String(body.endDate) : null,
        autoPost: body.autoPost !== undefined ? Boolean(body.autoPost) : true,
        autoReverseNext: Boolean(body.autoReverseNext),
        lines: Array.isArray(body.lines) ? (body.lines as JournalLineInput[]) : [],
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json({ schedule }, { status: body.scheduleId ? 200 : 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "RECURRING_SCHEDULE_ERROR";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : msg.includes("FORBIDDEN") ? 403 : 400);
    }
  });
});
