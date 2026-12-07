import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { saveTeamChatAttachment } from "@/lib/chat/teamChatService";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const contentType = (req.headers.get("content-type") || "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      const auth = await authorizeApiAction({}, req, {
        moduleId: "dashboard",
        action: "create",
      });
      if (!auth.ok) return auth.response;

      const form = await req.formData();
      const fileEntry = form.get("file");
      if (!(fileEntry instanceof File)) {
        return jsonError("ملف المرفق مطلوب في حقل file / Multipart 'file' field is required", 400);
      }
      const arrayBuf = await fileEntry.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      const channelIdRaw = form.get("channelId");
      const messageIdRaw = form.get("messageId");
      const sourceRaw = form.get("source");

      const res = await saveTeamChatAttachment({
        tenantSlug: getActiveTenantSlug(),
        channelId: typeof channelIdRaw === "string" ? channelIdRaw : null,
        messageId: typeof messageIdRaw === "string" ? messageIdRaw : null,
        uploadedById: auth.actor.userId || "",
        buffer,
        filename: fileEntry.name || "attachment",
        mimeType: fileEntry.type || null,
        source: typeof sourceRaw === "string" ? sourceRaw : null,
      });

      if (!res.ok) {
        return NextResponse.json(
          { success: false, code: res.code, error: res.error },
          { status: res.status }
        );
      }

      return NextResponse.json({ success: true, attachment: res.attachment }, { status: 201 });
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      return jsonError("صيغة الطلب يجب أن تكون multipart/form-data أو JSON / Invalid request payload", 400);
    }

    const auth = await authorizeApiAction(body, req, {
      moduleId: "dashboard",
      action: "create",
    });
    if (!auth.ok) return auth.response;

    const rawB64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
    if (!rawB64.trim()) {
      return jsonError("محتوى الملف مطلوب / Attachment data is required", 400);
    }
    const cleanB64 = rawB64.replace(/^data:[^;]+;base64,/i, "");
    const buffer = Buffer.from(cleanB64, "base64");

    const res = await saveTeamChatAttachment({
      tenantSlug: getActiveTenantSlug(),
      channelId: typeof body.channelId === "string" ? body.channelId : null,
      messageId: typeof body.messageId === "string" ? body.messageId : null,
      uploadedById: auth.actor.userId || "",
      buffer,
      filename: typeof body.fileName === "string" ? body.fileName : "camera-capture.jpg",
      mimeType: typeof body.mimeType === "string" ? body.mimeType : "image/jpeg",
      source: typeof body.source === "string" ? body.source : "camera",
    });

    if (!res.ok) {
      return NextResponse.json(
        { success: false, code: res.code, error: res.error },
        { status: res.status }
      );
    }

    return NextResponse.json({ success: true, attachment: res.attachment }, { status: 201 });
  } catch (err) {
    console.error("POST /api/chat/attachments error:", err);
    return jsonError("تعذر رفع المرفق / Failed to upload chat attachment", 500);
  }
});
