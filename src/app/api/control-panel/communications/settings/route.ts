import { NextRequest, NextResponse } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import { CmsValidationError, enforceCmsRateLimit } from "@/lib/cms/cmsService";
import {
  createGatewaySetting,
  deleteGatewaySetting,
  listGatewaySettings,
  updateGatewaySetting,
} from "@/lib/cms/commsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-comms-settings-read", 60, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const settings = await listGatewaySettings({
      scope: req.nextUrl.searchParams.get("scope"),
      channel: req.nextUrl.searchParams.get("channel"),
      tenantId: req.nextUrl.searchParams.get("tenantId"),
    });
    return NextResponse.json({ success: true, settings }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to load communication settings");
  }
}

export async function POST(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-comms-settings-write", 20, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const setting = await createGatewaySetting(body, auth.actor.email);

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "CREATE_COMMS_GATEWAY",
      targetTenantSlug: setting.tenantId || null,
      targetEntityType: "COMMUNICATIONS",
      targetEntityId: setting.id,
      details: `Created ${setting.scope} ${setting.channel} (${setting.provider}) gateway`,
    });

    return NextResponse.json({ success: true, setting }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to create communication setting");
  }
}

export async function PATCH(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-comms-settings-write", 20, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const setting = await updateGatewaySetting(body, auth.actor.email);

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPDATE_COMMS_GATEWAY",
      targetTenantSlug: setting.tenantId || null,
      targetEntityType: "COMMUNICATIONS",
      targetEntityId: setting.id,
      details: `Updated ${setting.scope} ${setting.channel} (${setting.provider}) gateway`,
    });

    return NextResponse.json({ success: true, setting }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to update communication setting");
  }
}

export async function DELETE(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-comms-settings-write", 20, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const id = (req.nextUrl.searchParams.get("id") || "").trim();
    const deleted = await deleteGatewaySetting(id);
    if (!deleted) {
      return NextResponse.json(
        { success: false, code: "NOT_FOUND", error: "Gateway setting not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "DELETE_COMMS_GATEWAY",
      targetTenantSlug: null,
      targetEntityType: "COMMUNICATIONS",
      targetEntityId: id,
      details: `Deleted communication gateway setting '${id}'`,
    });

    return NextResponse.json({ success: true, id }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to delete communication setting");
  }
}
