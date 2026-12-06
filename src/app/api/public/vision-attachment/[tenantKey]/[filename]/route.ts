import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, forbiddenError } from "@/lib/apiHelpers";
import { readVisionAttachmentFile } from "@/lib/ai/visionAttachmentArchive";
import { getActiveTenantId, getActiveTenantSlug, normalizeTenantId } from "@/lib/tenant/tenantContext";

export const dynamic = "force-dynamic";

function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw).trim().toLowerCase();
  } catch {
    return String(raw || "").trim().toLowerCase();
  }
}

export const GET = withTenantRoute(async function GET(
  req: NextRequest,
  context: { params: Promise<{ tenantKey: string; filename: string }> }
) {
  const auth = await authorizeApiAction({}, req, {
    moduleId: "dashboard",
    action: "view",
  });
  if (!auth.ok) return auth.response;

  const { tenantKey, filename } = await context.params;
  const requestedTenant = normalizeTenantId(decodeKey(tenantKey));
  const activeTenantId = normalizeTenantId(getActiveTenantId());
  const activeSlug = normalizeTenantId(getActiveTenantSlug());

  if (requestedTenant !== activeTenantId && requestedTenant !== activeSlug) {
    return forbiddenError("⛔ لا يمكن الوصول إلى مرفقات منشأة أخرى");
  }

  const file = readVisionAttachmentFile(tenantKey, filename);
  if (!file) {
    return new NextResponse(null, { status: 404 });
  }

  return new NextResponse(new Uint8Array(file.buffer), {
    status: 200,
    headers: {
      "Content-Type": file.contentType,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
