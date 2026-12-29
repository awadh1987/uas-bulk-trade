import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { sniffAttachmentMime } from "@/lib/attachments/paymentAttachment";
import {
  AttachmentError,
  getAttachment,
  linkAttachments,
  listOwnerAttachments,
  saveAttachment,
  toPublicAttachment,
  type AttachmentScope,
} from "@/lib/attachments/paymentAttachmentStore";
import { extractAttachmentText } from "@/lib/attachments/paymentOcr";
import { attachmentResponse, readUpload, ATTACHMENT_NO_STORE } from "@/lib/attachments/uploadHelpers";

export const dynamic = "force-dynamic";

const ERP_SCOPES = ["PAYMENT_VOUCHER", "RECEIPT_VOUCHER", "JOURNAL_ENTRY"] as const;

function scopeOf(raw: string | null | undefined): AttachmentScope | null {
  const v = String(raw || "").toUpperCase();
  return (ERP_SCOPES as readonly string[]).includes(v) ? (v as AttachmentScope) : null;
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * ERP payment / receipt voucher attachments (tenant-scoped, authenticated staff only).
 *  POST multipart { file, scope, ownerId?, text? } → persist + OCR suggestions
 *  GET  ?id=att_…&scope=…            → download;  GET ?ownerId=…&scope=… → list
 *  PATCH { scope, ownerId, ids[] }   → link uploaded files to a saved voucher
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { action: "create" });
    if (!auth.ok) return auth.response;
    const { file, fields } = await readUpload(req);
    const scope = scopeOf(fields.scope);
    if (!scope) return jsonError("scope must be PAYMENT_VOUCHER, RECEIPT_VOUCHER or JOURNAL_ENTRY", 400);
    if (!file) return jsonError("file is required", 400);

    const meta = saveAttachment({
      scope,
      tenantKey: getActiveTenantSlug(),
      ownerId: fields.ownerId || null,
      fileName: file.name,
      declaredMime: file.type,
      buffer: file.buffer,
      uploadedBy: auth.actor?.userDisplay || auth.actor?.userId || "staff",
    });
    const ocr = await extractAttachmentText({
      buffer: file.buffer,
      mime: sniffAttachmentMime(file.buffer) || meta.mime,
      hintText: fields.text,
    });
    return NextResponse.json(
      { success: true, attachment: toPublicAttachment(meta), ocr: { ok: ocr.ok, engine: ocr.engine, text: ocr.text, fields: ocr.fields } },
      { headers: ATTACHMENT_NO_STORE }
    );
  } catch (err) {
    if (err instanceof AttachmentError) return jsonError(err.message, err.status);
    console.error("POST /api/payments/attachments failed");
    return jsonError("Failed to store attachment", 500);
  }
});

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { action: "create" });
    if (!auth.ok) return auth.response;
    const sp = req.nextUrl.searchParams;
    const scope = scopeOf(sp.get("scope"));
    if (!scope) return jsonError("scope must be PAYMENT_VOUCHER, RECEIPT_VOUCHER or JOURNAL_ENTRY", 400);
    const tenantKey = getActiveTenantSlug();
    const id = sp.get("id");
    if (id) {
      const found = getAttachment(id, scope, tenantKey);
      if (!found) return jsonError("Attachment not found", 404);
      return attachmentResponse(found.buffer, found.meta);
    }
    const ownerId = sp.get("ownerId") || "";
    return NextResponse.json(
      { success: true, attachments: listOwnerAttachments(scope, tenantKey, ownerId).map(toPublicAttachment) },
      { headers: ATTACHMENT_NO_STORE }
    );
  } catch {
    return jsonError("Failed to load attachments", 500);
  }
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { scope?: string; ownerId?: string; ids?: unknown };
    const auth = await authorizeApiAction(body as Record<string, unknown>, req, { action: "edit" });
    if (!auth.ok) return auth.response;
    const scope = scopeOf(body.scope);
    if (!scope || !body.ownerId || !Array.isArray(body.ids)) return jsonError("scope, ownerId and ids[] are required", 400);
    const linked = linkAttachments({
      scope,
      tenantKey: getActiveTenantSlug(),
      ownerId: String(body.ownerId),
      ids: body.ids.map(String),
    });
    return NextResponse.json({ success: true, attachments: linked.map(toPublicAttachment) }, { headers: ATTACHMENT_NO_STORE });
  } catch (err) {
    if (err instanceof AttachmentError) return jsonError(err.message, err.status);
    return jsonError("Failed to link attachments", 500);
  }
});
