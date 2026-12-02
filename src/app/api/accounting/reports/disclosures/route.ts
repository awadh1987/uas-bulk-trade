import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { generateStatutoryDisclosureNotes } from "@/lib/accounting/statutoryReportsEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "reports" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const fromDate = searchParams.get("fromDate") || undefined;
    const toDate = searchParams.get("toDate") || undefined;
    const projectId = searchParams.get("projectId") || undefined;
    const costCenterId = searchParams.get("costCenterId") || undefined;

    const notes = await generateStatutoryDisclosureNotes({
      fromDate,
      toDate,
      projectId,
      costCenterId,
    });

    return NextResponse.json({
      success: true,
      generatedAt: new Date().toISOString(),
      notes,
    });
  } catch (error) {
    console.error("GET /api/accounting/reports/disclosures error:", error);
    return jsonError("تعذر توليد الإيضاحات المتممة للقوائم المالية", 500);
  }
});
