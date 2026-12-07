import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction } from "@/lib/apiHelpers";
import { getActiveTenantId, getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { readTeamChatAttachmentForUser } from "@/lib/chat/teamChatService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await ensureSqliteDatabaseReady();
  const auth = await authorizeApiAction({}, req, {
    moduleId: "dashboard",
    action: "view",
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const cleanId = decodeURIComponent(id).trim();
  const res = await readTeamChatAttachmentForUser({
    attachmentId: cleanId,
    activeTenantSlug: getActiveTenantSlug(),
    activeTenantId: getActiveTenantId(),
    userId: auth.actor.userId || "",
  });

  if (!res.ok) {
    return NextResponse.json(
      { success: false, code: res.code, error: res.error },
      { status: res.status }
    );
  }

  const sp = new URL(req.url).searchParams;
  const forceDownload =
    sp.get("download") === "1" ||
    res.attachment.attachmentKind === "CSV" ||
    res.attachment.attachmentKind === "SPREADSHEET";
  const rawName = res.attachment.fileName.replace(/[\r\n\0/\\]+/g, "_").slice(0, 120);
  const asciiFallback = rawName.replace(/[^\x20-\x7E]+/g, "_").replace(/"/g, "") || "attachment";
  const encodedName = encodeURIComponent(rawName);

  return new NextResponse(new Uint8Array(res.buffer), {
    status: 200,
    headers: {
      "Content-Type": res.attachment.mimeType,
      "Content-Length": String(res.buffer.length),
      "Content-Disposition": `${forceDownload ? "attachment" : "inline"}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
      "X-Content-Type-Options": "nosniff",
      "X-Attachment-Sha256": res.attachment.sha256,
      "Content-Security-Policy": "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; sandbox",
      "Cache-Control": "private, no-store",
    },
  });
});
