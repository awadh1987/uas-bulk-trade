import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { generateFinancialReports } from "@/lib/accounting/ledgerService";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "reports" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const fromDate = searchParams.get("fromDate") || undefined;
    const toDate = searchParams.get("toDate") || undefined;
    const costCenterId = searchParams.get("costCenterId") || undefined;
    const compareFromDate = searchParams.get("compareFromDate") || undefined;
    const compareToDate = searchParams.get("compareToDate") || undefined;

    const [reports, comparativeReports] = await Promise.all([
      generateFinancialReports({ fromDate, toDate, costCenterId }),
      compareFromDate || compareToDate
        ? generateFinancialReports({
            fromDate: compareFromDate,
            toDate: compareToDate,
            costCenterId,
          })
        : Promise.resolve(null),
    ]);
    return NextResponse.json({
      filters: reports.filters,
      ...reports.incomeStatement,
      ...(comparativeReports ? { comparative: comparativeReports.incomeStatement } : {}),
    });
  } catch (error) {
    console.error("GET /api/accounting/reports/income-statement error:", error);
    return jsonError("تعذر توليد قائمة الدخل", 500);
  }
});

