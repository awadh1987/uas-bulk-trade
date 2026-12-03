import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { requirePortalClient } from "@/lib/clientPortal/portalRouteHelpers";
import {
  decodeItemImageDataUrl,
  saveItemImageFile,
  validateItemImageUpload,
} from "@/lib/itemImageAssets";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;

    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let buffer: Buffer;
    let ext: string;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json(
          { success: false, error: "يرجى إرفاق ملف الصورة / Image file is required." },
          { status: 400 }
        );
      }
      buffer = Buffer.from(await file.arrayBuffer());
      const checked = validateItemImageUpload({ buffer, mimeType: file.type });
      if (!checked.ok) {
        return NextResponse.json({ success: false, error: checked.error }, { status: 400 });
      }
      ext = checked.ext;
    } else {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const decoded = decodeItemImageDataUrl(typeof body.dataUrl === "string" ? body.dataUrl : "");
      if (!decoded) {
        return NextResponse.json(
          {
            success: false,
            error: "بيانات الصورة غير صالحة (PNG/JPG/WEBP بحد أقصى 2MB) / Invalid image payload.",
          },
          { status: 400 }
        );
      }
      buffer = decoded.buffer;
      ext = decoded.ext;
    }

    const saved = saveItemImageFile({
      tenantKey: auth.ctx.tenantSlug,
      scopeKey: `portal_${auth.ctx.account.id}`,
      buffer,
      ext,
    });

    return NextResponse.json({
      success: true,
      imageUrl: saved.imageUrl,
    });
  } catch (error) {
    console.error("POST /api/portal/item-image error:", error);
    return NextResponse.json(
      { success: false, error: "تعذر رفع الصورة المرجعية / Failed to upload reference image" },
      { status: 500 }
    );
  }
});
