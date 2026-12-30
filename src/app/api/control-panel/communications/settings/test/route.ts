import { NextRequest, NextResponse } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import { CmsValidationError, enforceCmsRateLimit } from "@/lib/cms/cmsService";
import { testCommunicationGateway } from "@/lib/cms/commsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  // Strict rate limit on connectivity probe endpoint (5/min/IP)
  const limited = enforceCmsRateLimit(req, "cp-comms-test", 5, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    const result = await testCommunicationGateway(id);

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "TEST_COMMS_GATEWAY",
      targetTenantSlug: null,
      targetEntityType: "COMMUNICATIONS",
      targetEntityId: id,
      details: `Probed gateway '${id}': ${result.status} (${result.latencyMs}ms)`,
    });

    return NextResponse.json({ success: true, result }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Gateway test failed");
  }
}
