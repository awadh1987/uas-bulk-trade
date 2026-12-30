import { NextRequest, NextResponse } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import { enforceCmsRateLimit } from "@/lib/cms/cmsService";
import { getEmailBranding, updateEmailBranding } from "@/lib/cms/commsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-email-branding-read", 60, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const branding = await getEmailBranding();
    return NextResponse.json({ success: true, branding }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to load email branding");
  }
}

export async function PUT(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-email-branding-write", 20, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const branding = await updateEmailBranding(body, auth.actor.email);

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPDATE_EMAIL_BRANDING",
      targetTenantSlug: null,
      targetEntityType: "COMMUNICATIONS",
      targetEntityId: "email-branding",
      details: "Updated platform email header/footer branding",
    });

    return NextResponse.json({ success: true, branding }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to update email branding");
  }
}
