import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson, clientIp, rateLimited } from "@/lib/billing/routeSupport";
import {
  addOrderAttachment,
  getSubscriptionOrder,
  verifyOrderAccessToken,
} from "@/lib/billing/subscriptionService";
import {
  PAYMENT_ATTACHMENT_MAX_BYTES,
  sniffAttachmentMime,
} from "@/lib/attachments/paymentAttachment";
import {
  AttachmentError,
  getAttachment,
  saveAttachment,
  toPublicAttachment,
} from "@/lib/attachments/paymentAttachmentStore";
import { extractAttachmentText } from "@/lib/attachments/paymentOcr";
import { attachmentResponse, readUpload } from "@/lib/attachments/uploadHelpers";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * POST multipart { token, file, text? } — stores a PDF/PNG/JPEG/WebP payment proof on the order and
 * returns OCR-suggested fields (advisory; empty OCR never blocks anything).
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ orderId: string }> }) {
  try {
    const { orderId } = await ctx.params;
    if (rateLimited(`att:${clientIp(req)}`, 30, 60 * 60 * 1000)) {
      return billingJson({ success: false, error: "Too many requests", code: "RATE_LIMITED" }, 429);
    }
    const maxMultipartBytes = PAYMENT_ATTACHMENT_MAX_BYTES + 256 * 1024;
    const rawContentLength = req.headers.get("content-length");
    if (rawContentLength !== null) {
      const parsedLength = Number(rawContentLength);
      if (Number.isFinite(parsedLength) && parsedLength > maxMultipartBytes) {
        return billingJson(
          { success: false, error: "Attachment exceeds maximum allowed size", code: "FILE_TOO_LARGE" },
          413
        );
      }
    }
    const preToken =
      req.headers.get("x-order-token")?.trim() ||
      req.nextUrl.searchParams.get("token")?.trim() ||
      "";
    if (!verifyOrderAccessToken(orderId, preToken)) {
      return billingJson({ success: false, error: "Invalid order token" }, 403);
    }
    const { file, fields } = await readUpload(req);
    if (!file) return billingJson({ success: false, error: "file is required", code: "FILE_REQUIRED" }, 400);
    if (file.buffer.byteLength > PAYMENT_ATTACHMENT_MAX_BYTES) {
      return billingJson(
        { success: false, error: "Attachment exceeds maximum allowed size", code: "FILE_TOO_LARGE" },
        413
      );
    }
    const order = await getSubscriptionOrder(orderId);
    if (!order) return billingJson({ success: false, error: "Order not found" }, 404);

    const meta = saveAttachment({
      scope: "SUBSCRIPTION_PROOF",
      tenantKey: "platform",
      ownerId: orderId,
      fileName: file.name,
      declaredMime: file.type,
      buffer: file.buffer,
      uploadedBy: order.contactEmail,
    });
    await addOrderAttachment(orderId, toPublicAttachment(meta));
    const ocr = await extractAttachmentText({
      buffer: file.buffer,
      mime: sniffAttachmentMime(file.buffer) || meta.mime,
      hintText: fields.text,
    });
    return billingJson({
      success: true,
      attachment: toPublicAttachment(meta),
      ocr: { ok: ocr.ok, engine: ocr.engine, text: ocr.text, fields: ocr.fields },
    });
  } catch (err) {
    if (err instanceof AttachmentError) {
      return billingJson({ success: false, error: err.message, code: err.code }, err.status);
    }
    return billingError(err, "Failed to store payment attachment");
  }
}

/** GET ?id=att_...&token=... — the order owner re-opens their own attachment. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await ctx.params;
  if (!verifyOrderAccessToken(orderId, req.nextUrl.searchParams.get("token"))) {
    return billingJson({ success: false, error: "Invalid order token" }, 403);
  }
  const order = await getSubscriptionOrder(orderId);
  const id = req.nextUrl.searchParams.get("id") || "";
  if (!order || !order.attachments?.some((a) => a.id === id)) {
    return billingJson({ success: false, error: "Attachment not found" }, 404);
  }
  const found = getAttachment(id, "SUBSCRIPTION_PROOF", "platform");
  if (!found) return billingJson({ success: false, error: "Attachment not found" }, 404);
  return attachmentResponse(found.buffer, found.meta);
}
