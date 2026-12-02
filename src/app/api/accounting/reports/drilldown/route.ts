import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  getAccountDrilldownLines,
  getVoucherDrilldownDetail,
} from "@/lib/accounting/statutoryReportsEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "reports" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const journalEntryId = searchParams.get("journalEntryId") || undefined;
    if (journalEntryId) {
      const detail = await getVoucherDrilldownDetail(journalEntryId);
      if (!detail) {
        return jsonError("تعذر العثور على القيد المحاسبي المطلوب", 404);
      }
      return NextResponse.json({
        success: true,
        entry: detail.entry,
        sourceDocument: detail.sourceDocument,
        lines: detail.entry.lines,
      });
    }

    const accountId = searchParams.get("accountId") || undefined;
    const accountCode = searchParams.get("accountCode") || undefined;
    const fromDate = searchParams.get("fromDate") || undefined;
    const toDate = searchParams.get("toDate") || undefined;
    const projectId = searchParams.get("projectId") || undefined;
    const subProjectId = searchParams.get("subProjectId") || undefined;
    const costCenterId = searchParams.get("costCenterId") || undefined;

    if (!accountId && !accountCode) {
      return jsonError("يرجى تحديد رمز أو معرف الحساب أو رقم القيد", 400);
    }

    const lines = await getAccountDrilldownLines({
      accountId,
      accountCode,
      fromDate,
      toDate,
      projectId,
      subProjectId,
      costCenterId,
    });
    return NextResponse.json({ lines });
  } catch (error) {
    console.error("GET /api/accounting/reports/drilldown error:", error);
    return jsonError("تعذر تحميل تفاصيل حركات الحساب", 500);
  }
});
