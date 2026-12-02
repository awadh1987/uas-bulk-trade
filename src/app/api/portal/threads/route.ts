import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requirePortalClient, portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import {
  getClientUnreadSummary,
  listClientThreadMessages,
  postClientThreadMessage,
  respondToThreadOffer,
} from "@/lib/clientPortal/portalTradeService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/portal/threads?requestId=&returnId=  — own order/return/general thread (marks merchant messages read)
 * GET /api/portal/threads?summary=1             — unread counter for the client badge
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    if (sp.get("summary") === "1") {
      return NextResponse.json({ success: true, ...(await getClientUnreadSummary(auth.ctx)) });
    }
    const result = await listClientThreadMessages(auth.ctx, {
      requestId: sp.get("requestId") || null,
      returnRequestId: sp.get("returnId") || sp.get("returnRequestId") || null,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحميل المحادثة");
  }
});

/**
 * POST /api/portal/threads  { requestId?, returnRequestId?, body, attachments? }
 * POST /api/portal/threads  { action: "RESPOND_OFFER", messageId, decision: "ACCEPT" | "REJECT", note? }
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "SEND").trim().toUpperCase();
    if (action === "RESPOND_OFFER") {
      const result = await respondToThreadOffer(auth.ctx, {
        messageId: String(body.messageId || ""),
        decision: String(body.decision || ""),
        note: body.note ? String(body.note) : undefined,
      });
      return NextResponse.json({ success: true, ...result });
    }
    const result = await postClientThreadMessage(auth.ctx, {
      requestId: body.requestId ? String(body.requestId) : null,
      returnRequestId: body.returnRequestId ? String(body.returnRequestId) : null,
      body: body.body !== undefined ? String(body.body) : "",
      attachments: body.attachments,
    });
    return NextResponse.json({ success: true, ...result }, { status: 201 });
  } catch (err) {
    return portalErrorResponse(err, "تعذر إرسال الرسالة");
  }
});
