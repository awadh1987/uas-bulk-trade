import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  executeMonthlyPayrollRun,
  grantEmployeeAdvance,
  listHrPayrollSummary,
  settleEmployeeTerminationEosb,
  upsertHrEmployee,
} from "@/lib/hr/payrollAndEosbEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "workers", action: "view" });
    if (!auth.ok) return auth.response;

    const data = await listHrPayrollSummary();
    return NextResponse.json(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "HR_PAYROLL_LOAD_FAILED";
    if (msg.startsWith("FEATURE_EXTENSION_DISABLED")) {
      return NextResponse.json({ error: msg, code: "FEATURE_EXTENSION_DISABLED" }, { status: 403 });
    }
    return jsonError(msg, 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json().catch(() => ({}))) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "accounting",
        action: "post",
      });
      if (!auth.ok) return auth.response;

      const action = String(body.action || "RUN_PAYROLL").trim().toUpperCase();
      if (action === "UPSERT_EMPLOYEE") {
        const employee = await upsertHrEmployee({
          employeeId: body.employeeId ? String(body.employeeId) : undefined,
          employeeCode: String(body.employeeCode || ""),
          fullNameAr: String(body.fullNameAr || ""),
          fullNameEn: body.fullNameEn ? String(body.fullNameEn) : undefined,
          jobTitle: body.jobTitle ? String(body.jobTitle) : undefined,
          department: body.department ? String(body.department) : undefined,
          hireDate: String(body.hireDate || new Date().toISOString().slice(0, 10)),
          basicSalaryBase: Number(body.basicSalaryBase),
          housingAllowance: body.housingAllowance !== undefined ? Number(body.housingAllowance) : 0,
          transportAllowance:
            body.transportAllowance !== undefined ? Number(body.transportAllowance) : 0,
          otherAllowances: body.otherAllowances !== undefined ? Number(body.otherAllowances) : 0,
          monthlyLeaveDays: body.monthlyLeaveDays !== undefined ? Number(body.monthlyLeaveDays) : 2.5,
          eosbMonthsPerYear: body.eosbMonthsPerYear !== undefined ? Number(body.eosbMonthsPerYear) : 1.0,
          costCenterId: body.costCenterId ? String(body.costCenterId) : null,
          salaryExpenseAccountCode: body.salaryExpenseAccountCode
            ? String(body.salaryExpenseAccountCode)
            : "535101",
          notes: body.notes ? String(body.notes) : null,
          tenantSlug: getActiveTenantSlug(),
        });
        return NextResponse.json({ employee }, { status: body.employeeId ? 200 : 201 });
      }

      if (action === "GRANT_ADVANCE") {
        const res = await grantEmployeeAdvance({
          employeeId: String(body.employeeId || ""),
          amountBase: Number(body.amountBase),
          treasuryId: String(body.treasuryId || ""),
          date: body.date ? String(body.date) : undefined,
          notes: body.notes ? String(body.notes) : null,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res, { status: 201 });
      }

      if (action === "TERMINATE_EOSB") {
        const res = await settleEmployeeTerminationEosb({
          employeeId: String(body.employeeId || ""),
          terminationDate: body.terminationDate ? String(body.terminationDate) : undefined,
          finalEosbSettlementBase:
            body.finalEosbSettlementBase !== undefined
              ? Number(body.finalEosbSettlementBase)
              : undefined,
          treasuryId: String(body.treasuryId || ""),
          notes: body.notes ? String(body.notes) : null,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res, { status: 201 });
      }

      const adjustments = Array.isArray(body.employeeAdjustments)
        ? (body.employeeAdjustments as Array<{
            employeeId: string;
            absenceDeduction?: number;
            advanceDeduction?: number;
            taxWithheldBase?: number;
          }>)
        : [];
      const res = await executeMonthlyPayrollRun({
        periodCode: String(body.periodCode || ""),
        payDate: body.payDate ? String(body.payDate) : undefined,
        employeeAdjustments: adjustments,
        payNowTreasuryId: body.payNowTreasuryId ? String(body.payNowTreasuryId) : null,
        notes: body.notes ? String(body.notes) : null,
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });
      return NextResponse.json(res, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "HR_PAYROLL_OPERATION_FAILED";
      if (msg.startsWith("FEATURE_EXTENSION_DISABLED")) {
        return NextResponse.json({ error: msg, code: "FEATURE_EXTENSION_DISABLED" }, { status: 403 });
      }
      const status = msg.includes("NOT_FOUND")
        ? 404
        : msg.includes("ALREADY_") || msg.includes("INSUFFICIENT_")
          ? 409
          : 400;
      return jsonError(msg, status);
    }
  });
});
