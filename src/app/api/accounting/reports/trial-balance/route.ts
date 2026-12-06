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
    const projectId = searchParams.get("projectId") || undefined;
    const subProjectId = searchParams.get("subProjectId") || undefined;
    const costCenterId = searchParams.get("costCenterId") || undefined;
    const levelParam = Number(searchParams.get("level") || 6);
    const maxLevel = Number.isFinite(levelParam) ? Math.min(6, Math.max(1, levelParam)) : 6;
    const includeClosingParam = searchParams.get("includeYearEndClosing");
    const includeYearEndClosing = includeClosingParam === "true" || includeClosingParam === "1";

    const reports = await generateFinancialReports({
      fromDate,
      toDate,
      projectId,
      costCenterId,
      subProjectId,
      maxLevel,
      includeYearEndClosing,
    });
    return NextResponse.json({
      filters: reports.filters,
      ...reports.trialBalance,
    });
  } catch (error) {
    console.error("GET /api/accounting/reports/trial-balance error:", error);
    return jsonError("تعذر توليد ميزان المراجعة", 500);
  }
});

