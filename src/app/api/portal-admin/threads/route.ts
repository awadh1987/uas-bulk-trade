import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import {
  commitThreadSpreadsheetImport,
  listStaffThreadMessages,
  PortalTradeError,
  postStaffThreadMessage,
  previewThreadSpreadsheetImport,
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
 * POST /api/portal-admin/threads
 * Supports:
 * - multipart/form-data (`action="UPLOAD"` or `"SEND"`) with <= 10MB attachments
 * - JSON `{ action: "PREVIEW_SPREADSHEET_IMPORT", messageId, attachmentUrl, importTarget, requestId? }`
 * - JSON `{ action: "COMMIT_SPREADSHEET_IMPORT", messageId, attachmentUrl, importTarget, orderMode?, requestId?, ... }`
 * - JSON `{ requestId? | returnRequestId? | clientAccountId?, body, attachments?, meta?, offer? }`
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const contentType = (req.headers.get("content-type") || "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "create" });
      if (!auth.ok) return auth.response;
      const scope = resolveRequestTenantScope(req);

      const formData = await req.formData();
      const uploaded: StoredThreadAttachment[] = [];
      const entries = [...formData.getAll("files"), ...formData.getAll("file")];
      for (const entry of entries.slice(0, 10)) {
        if (!(entry instanceof File) || (entry.size === 0 && !entry.name)) continue;
        const buf = Buffer.from(await entry.arrayBuffer());
        const saved = saveThreadAttachmentFile({
          tenantKey: scope.tenantSlug,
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
      const result = await postStaffThreadMessage({
        tenantSlug: scope.tenantSlug,
        actor: { userId: auth.actor.userId, userDisplay: auth.actor.userDisplay || "فريق المبيعات" },
        requestId: formData.get("requestId") ? String(formData.get("requestId")) : null,
        returnRequestId: formData.get("returnRequestId") ? String(formData.get("returnRequestId")) : null,
        clientAccountId: formData.get("clientAccountId") ? String(formData.get("clientAccountId")) : null,
        body: formData.get("body") !== null ? String(formData.get("body")) : "",
        attachments: uploaded,
        meta,
      });
      return NextResponse.json({ success: true, ...result }, { status: 201 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "sales", action: "create" });
    if (!auth.ok) return auth.response;
    const scope = resolveRequestTenantScope(req);

    const action = String(body.action || "SEND").trim().toUpperCase();
    if (action === "PREVIEW_SPREADSHEET_IMPORT") {
      const preview = await previewThreadSpreadsheetImport({
        tenantSlug: scope.tenantSlug,
        messageId: String(body.messageId || ""),
        attachmentUrl: String(body.attachmentUrl || ""),
        importTarget: body.importTarget ? String(body.importTarget) : "ORDER",
        requestId: body.requestId ? String(body.requestId) : null,
      });
      return NextResponse.json({ success: true, preview });
    }

    if (action === "COMMIT_SPREADSHEET_IMPORT") {
      const committed = await commitThreadSpreadsheetImport({
        tenantSlug: scope.tenantSlug,
        actor: { userId: auth.actor.userId, userDisplay: auth.actor.userDisplay || "فريق المبيعات" },
        messageId: String(body.messageId || ""),
        attachmentUrl: String(body.attachmentUrl || ""),
        importTarget: body.importTarget ? String(body.importTarget) : "ORDER",
        orderMode: body.orderMode ? String(body.orderMode) : "UNDER_REVIEW",
        requestId: body.requestId ? String(body.requestId) : null,
        reasonCode: body.reasonCode ? String(body.reasonCode) : undefined,
        settlementPreference: body.settlementPreference ? String(body.settlementPreference) : undefined,
        reasonNote: body.reasonNote ? String(body.reasonNote) : undefined,
        fulfillmentPreference: body.fulfillmentPreference ? String(body.fulfillmentPreference) : undefined,
        pickupLocation: body.pickupLocation ? String(body.pickupLocation) : undefined,
        deliveryAddress: body.deliveryAddress ? String(body.deliveryAddress) : undefined,
      });
      return NextResponse.json({ success: true, ...committed }, { status: 201 });
    }

    const offerRaw = body.offer && typeof body.offer === "object" ? (body.offer as Record<string, unknown>) : null;
    const metaRaw = body.meta && typeof body.meta === "object" ? (body.meta as ThreadMessageMetaInput) : null;
    const result = await postStaffThreadMessage({
      tenantSlug: scope.tenantSlug,
      actor: { userId: auth.actor.userId, userDisplay: auth.actor.userDisplay || "فريق المبيعات" },
      requestId: body.requestId ? String(body.requestId) : null,
      returnRequestId: body.returnRequestId ? String(body.returnRequestId) : null,
      clientAccountId: body.clientAccountId ? String(body.clientAccountId) : null,
      body: body.body !== undefined ? String(body.body) : "",
      attachments: body.attachments,
      meta: metaRaw,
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
