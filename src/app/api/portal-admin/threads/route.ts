import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import { listStaffThreadMessages, postStaffThreadMessage } from "@/lib/clientPortal/portalTradeService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/portal-admin/threads                     — tenant inbox grouped by order / return / client
 * GET /api/portal-admin/threads?requestId=|returnId=|clientAccountId= — full thread (marks client messages read)
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;
    const scope = resolveRequestTenantScope(req);
    const sp = new URL(req.url).searchParams;
    const result = await listStaffThreadMessages({
      tenantSlug: scope.tenantSlug,
      requestId: sp.get("requestId") || null,
      returnRequestId: sp.get("returnId") || sp.get("returnRequestId") || null,
      clientAccountId: sp.get("clientAccountId") || null,
    });
    return NextResponse.json({ success: true, tenantSlug: scope.tenantSlug, ...result });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحميل محادثات العملاء");
  }
});

/**
 * POST /api/portal-admin/threads { requestId? | returnRequestId? | clientAccountId?, body, offer? }
 * Merchant reviewer / dispatcher reply, optionally carrying a structured price/quantity offer card.
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "sales", action: "create" });
    if (!auth.ok) return auth.response;
    const scope = resolveRequestTenantScope(req);
    const offerRaw = body.offer && typeof body.offer === "object" ? (body.offer as Record<string, unknown>) : null;
    const result = await postStaffThreadMessage({
      tenantSlug: scope.tenantSlug,
      actor: { userId: auth.actor.userId, userDisplay: auth.actor.userDisplay || "فريق المبيعات" },
      requestId: body.requestId ? String(body.requestId) : null,
      returnRequestId: body.returnRequestId ? String(body.returnRequestId) : null,
      clientAccountId: body.clientAccountId ? String(body.clientAccountId) : null,
      body: body.body !== undefined ? String(body.body) : "",
      attachments: body.attachments,
      offer: offerRaw
        ? {
            note: offerRaw.note ? String(offerRaw.note) : undefined,
            lines: Array.isArray(offerRaw.lines)
              ? (offerRaw.lines as Array<Record<string, unknown>>).map((l) => ({
                  lineId: String(l.lineId || ""),
                  ...(l.proposedUnitPrice !== undefined ? { proposedUnitPrice: Number(l.proposedUnitPrice) } : {}),
                  ...(l.proposedQty !== undefined ? { proposedQty: Number(l.proposedQty) } : {}),
                }))
              : [],
          }
        : null,
    });
    return NextResponse.json({ success: true, ...result }, { status: 201 });
  } catch (err) {
    return portalErrorResponse(err, "تعذر إرسال الرد للعميل");
  }
});
