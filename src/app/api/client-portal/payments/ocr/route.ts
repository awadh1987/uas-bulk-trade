import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { resolveAuthenticatedClient } from "@/lib/clientPortal/clientAuth";
import { sniffAttachmentMime, validatePaymentAttachment } from "@/lib/attachments/paymentAttachment";
import { extractAttachmentText } from "@/lib/attachments/paymentOcr";
import { ATTACHMENT_NO_STORE, readUpload } from "@/lib/attachments/uploadHelpers";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * POST multipart { file } — client-portal payment subform: OCR suggestions only (nothing is stored;
 * the file is persisted by the existing receipt submission). Advisory; never blocks submission.
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const auth = await resolveAuthenticatedClient(req);
    if (!auth.ok) return jsonError(auth.error, auth.status);
    const { file, fields } = await readUpload(req);
    if (!file) return jsonError("file is required", 400);
    const v = validatePaymentAttachment({ type: file.type, size: file.buffer.byteLength });
    if (!v.ok) return jsonError(`${v.messageAr} / ${v.messageEn}`, v.code === "TOO_LARGE" ? 413 : 400);
    const mime = sniffAttachmentMime(file.buffer);
    if (!mime) return jsonError("File content is not a valid PNG, JPEG, WebP or PDF", 400);
    const ocr = await extractAttachmentText({ buffer: file.buffer, mime, hintText: fields.text });
    return NextResponse.json(
      { success: true, ocr: { ok: ocr.ok, engine: ocr.engine, text: ocr.text, fields: ocr.fields } },
      { headers: ATTACHMENT_NO_STORE }
    );
  } catch {
    return jsonError("Failed to read the receipt", 500);
  }
});
