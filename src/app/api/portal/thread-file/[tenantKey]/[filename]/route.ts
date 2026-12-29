import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { forbiddenError, resolveVerifiedActor, unauthorizedError } from "@/lib/apiHelpers";
import { resolveAuthenticatedClient } from "@/lib/clientPortal/clientAuth";
import { readThreadAttachmentFile } from "@/lib/clientPortal/threadAttachmentStorage";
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
  const { tenantKey, filename } = await context.params;
  const requestedTenant = normalizeTenantId(decodeKey(tenantKey));
  const activeTenantId = normalizeTenantId(getActiveTenantId());
  const activeSlug = normalizeTenantId(getActiveTenantSlug());

  const staff = await resolveVerifiedActor({}, req);
  if (staff.authenticated) {
    const isRootSuperAdmin =
      staff.userRole === "SUPER_ADMIN" &&
      staff.user &&
      activeTenantId === requestedTenant;
    const matchesPathTenant =
      requestedTenant === activeTenantId || requestedTenant === activeSlug;
    if (!matchesPathTenant && !isRootSuperAdmin) {
      return forbiddenError("⛔ لا يمكن الوصول إلى مرفقات منشأة أخرى");
    }
  } else {
    const clientAuth = await resolveAuthenticatedClient(req);
    if (!clientAuth.ok) {
      return unauthorizedError("يرجى تسجيل الدخول للوصول إلى مرفقات الطلبات");
    }
    const clientSlug = normalizeTenantId(clientAuth.scope.tenantSlug);
    const clientTid = normalizeTenantId(clientAuth.scope.tenantId);
    if (requestedTenant !== clientSlug && requestedTenant !== clientTid) {
      return forbiddenError("⛔ المرفق تابع لمساحة منشأة أخرى");
    }

    // Intra-tenant horizontal IDOR guard: only the owning client account may read this attachment
    const safeFile = String(filename || "").trim();
    if (!safeFile || safeFile.includes("/") || safeFile.includes("\\") || safeFile.includes("..")) {
      return new NextResponse("Not Found", { status: 404 });
    }
    const tenantCandidates = Array.from(new Set([clientSlug, clientTid, requestedTenant].filter(Boolean)));
    const [threadHit, requestHit] = await Promise.all([
      prisma.clientPortalThreadMessage.findFirst({
        where: {
          tenantSlug: { in: tenantCandidates },
          clientAccountId: clientAuth.account.id,
          attachmentsJson: { contains: safeFile },
        },
        select: { id: true },
      }),
      prisma.clientGoodsRequest.findFirst({
        where: {
          tenantSlug: { in: tenantCandidates },
          clientAccountId: clientAuth.account.id,
          customDataJson: { contains: safeFile },
        },
        select: { id: true },
      }),
    ]);
    if (!threadHit && !requestHit) {
      return forbiddenError("⛔ لا تملك صلاحية الوصول إلى هذا المرفق");
    }
  }

  const loaded = readThreadAttachmentFile(tenantKey, filename);
  if (!loaded) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const sp = new URL(req.url).searchParams;
  const forceDownload = sp.get("download") === "1" || loaded.kind === "spreadsheet";
  const rawDisplay = (sp.get("name") || filename).replace(/[\r\n\0/\\]+/g, "_").slice(0, 120);
  const asciiFallback = rawDisplay.replace(/[^\x20-\x7E]+/g, "_").replace(/"/g, "") || filename;
  const encodedName = encodeURIComponent(rawDisplay);

  return new NextResponse(new Uint8Array(loaded.buffer), {
    status: 200,
    headers: {
      "Content-Type": loaded.contentType,
      "Content-Length": String(loaded.buffer.length),
      "Content-Disposition": `${forceDownload ? "attachment" : "inline"}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      "Cache-Control": "private, max-age=3600",
    },
  });
});
