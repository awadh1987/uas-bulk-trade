import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requirePortalClient, portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import { getClientPortalFinancialSnapshot } from "@/lib/clientPortal/portalService";
import {
  getClientUnreadSummary,
  listClientReturnRequests,
  listPortalSubmissions,
  type SerializedReturnRequest,
} from "@/lib/clientPortal/portalTradeService";
import { dAdd } from "@/lib/decimalMath";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/portal/statement
 * Authenticated client's own account statement (bills, receipts, running balance) + order lifecycle
 * counters + pending returns/deductions exposure — strictly `tenantSlug + clientId`, zero cost leakage.
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    const fromDate = (sp.get("fromDate") || "").trim() || undefined;
    const toDate = (sp.get("toDate") || "").trim() || undefined;

    const [snapshot, orders, returns, unread] = await Promise.all([
      getClientPortalFinancialSnapshot({ customerId: auth.ctx.account.customerId, fromDate, toDate }),
      listPortalSubmissions(auth.ctx, { pageSize: 1 }),
      listClientReturnRequests(auth.ctx),
      getClientUnreadSummary(auth.ctx),
    ]);

    const pendingReturns = returns.returns.filter(
      (r: SerializedReturnRequest) => r.status === "SUBMITTED" || r.status === "UNDER_REVIEW"
    );
    return NextResponse.json({
      success: true,
      tenantSlug: auth.ctx.tenantSlug,
      clientName: auth.ctx.account.tradeName || auth.ctx.account.fullName,
      phone: auth.ctx.account.phone,
      summary: snapshot.summary,
      bills: snapshot.bills,
      receipts: snapshot.receipts,
      statementRows: snapshot.statementRows,
      ordersLifecycleCounts: orders.lifecycleCounts,
      returnsSummary: {
        total: returns.returns.length,
        pending: pendingReturns.length,
        pendingAmount: pendingReturns.reduce((s: number, r: SerializedReturnRequest) => dAdd(s, r.totalRequested, 2), 0),
      },
      unreadMessages: unread.unreadTotal,
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحميل كشف الحساب");
  }
});
