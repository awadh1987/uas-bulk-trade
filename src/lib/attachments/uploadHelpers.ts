import { NextResponse } from "next/server";
import type { StoredAttachmentMeta } from "./paymentAttachmentStore";

export const ATTACHMENT_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

/** Reads a multipart upload (file + optional text fields) without trusting the declared type. */
export async function readUpload(req: Request): Promise<{
  file: { buffer: Buffer; name: string; type: string } | null;
  fields: Record<string, string>;
}> {
  const form = await req.formData();
  const fields: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") fields[k] = v;
  const f = form.get("file");
  if (!f || typeof f === "string") return { file: null, fields };
  return { file: { buffer: Buffer.from(await f.arrayBuffer()), name: f.name, type: f.type }, fields };
}

export function attachmentResponse(buffer: Buffer, meta: StoredAttachmentMeta): NextResponse {
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      ...ATTACHMENT_NO_STORE,
      "Content-Type": meta.mime,
      "Content-Disposition": `inline; filename="${meta.fileName}"`,
      "Content-Length": String(buffer.byteLength),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    },
  });
}
