import { NextRequest, NextResponse } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import { enforceCmsRateLimit } from "@/lib/cms/cmsService";
import { getRecoveryChannels, updateRecoveryChannels } from "@/lib/cms/commsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-recovery-read", 60, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const channels = await getRecoveryChannels();
    return NextResponse.json({ success: true, channels }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to load recovery channels");
  }
}

export async function PUT(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-recovery-write", 20, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const channels = await updateRecoveryChannels(body, auth.actor.email);

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPDATE_RECOVERY_CHANNELS",
      targetTenantSlug: null,
      targetEntityType: "COMMUNICATIONS",
      targetEntityId: "recovery-channels",
      details: `Updated recovery channels (email=${channels.emailRecoveryEnabled}, sms=${channels.smsRecoveryEnabled})`,
    });

    return NextResponse.json({ success: true, channels }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to update recovery channels");
  }
}
