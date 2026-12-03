import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requirePortalClient, portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import {
  getClientUnreadSummary,
  listClientThreadMessages,
  PortalTradeError,
  postClientThreadMessage,
  respondToThreadOffer,
  type ThreadMessageMetaInput,
} from "@/lib/clientPortal/portalTradeService";
import {
  saveThreadAttachmentFile,
  type StoredThreadAttachment,
} from "@/lib/clientPortal/threadAttachmentStorage";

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
 * POST /api/portal/threads  (JSON or multipart/form-data with up to 10MB attachments)
 * - JSON: { requestId?, returnRequestId?, body, attachments?, meta? }
 * - JSON: { action: "RESPOND_OFFER", messageId, decision: "ACCEPT" | "REJECT", note? }
 * - Multipart: formData with file/files + optional action="UPLOAD" | "SEND", requestId, returnRequestId, body, skuRef, itemRef, returnRef, actionTag
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;

    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const uploaded: StoredThreadAttachment[] = [];
      const entries = [...formData.getAll("files"), ...formData.getAll("file")];
      for (const entry of entries.slice(0, 10)) {
        if (!(entry instanceof File) || entry.size === 0 && !entry.name) continue;
        const buf = Buffer.from(await entry.arrayBuffer());
        const saved = saveThreadAttachmentFile({
          tenantKey: auth.ctx.tenantSlug,
          buffer: buf,
          filename: entry.name || "attachment",
          mimeType: entry.type || null,
        });
        if (!saved.ok) {
          throw new PortalTradeError(saved.code, saved.error, saved.status);
        }
        uploaded.push(saved.attachment);
      }

      if (uploaded.length === 0) {
        throw new PortalTradeError(
          "EMPTY_ATTACHMENT",
          "يرجى إرفاق ملف واحد على الأقل / At least one attachment file is required",
          400
        );
      }

      const mode = String(formData.get("action") || "SEND").trim().toUpperCase();
      if (mode === "UPLOAD") {
        return NextResponse.json({ success: true, attachments: uploaded }, { status: 201 });
      }

      const meta: ThreadMessageMetaInput = {
        skuRef: formData.get("skuRef") ? String(formData.get("skuRef")) : null,
        itemRef: formData.get("itemRef") ? String(formData.get("itemRef")) : null,
        returnRef: formData.get("returnRef") ? String(formData.get("returnRef")) : null,
        actionTag: formData.get("actionTag") ? String(formData.get("actionTag")) : null,
      };
      const result = await postClientThreadMessage(auth.ctx, {
        requestId: formData.get("requestId") ? String(formData.get("requestId")) : null,
        returnRequestId: formData.get("returnRequestId") ? String(formData.get("returnRequestId")) : null,
        body: formData.get("body") !== null ? String(formData.get("body")) : "",
        attachments: uploaded,
        meta,
      });
      return NextResponse.json({ success: true, ...result }, { status: 201 });
    }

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
    const metaRaw = body.meta && typeof body.meta === "object" ? (body.meta as ThreadMessageMetaInput) : null;
    const result = await postClientThreadMessage(auth.ctx, {
      requestId: body.requestId ? String(body.requestId) : null,
      returnRequestId: body.returnRequestId ? String(body.returnRequestId) : null,
      body: body.body !== undefined ? String(body.body) : "",
      attachments: body.attachments,
      meta: metaRaw,
    });
    return NextResponse.json({ success: true, ...result }, { status: 201 });
  } catch (err) {
    return portalErrorResponse(err, "تعذر إرسال الرسالة");
  }
});
