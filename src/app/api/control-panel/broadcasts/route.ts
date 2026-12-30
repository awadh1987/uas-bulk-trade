import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import {
  CmsValidationError,
  createBroadcast,
  deleteBroadcast,
  enforceCmsRateLimit,
  listAllBroadcasts,
  updateBroadcast,
} from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-broadcasts-read", 60, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const broadcasts = await listAllBroadcasts();
    return NextResponse.json({ success: true, broadcasts }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to load broadcasts");
  }
}

export async function POST(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-broadcasts-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const broadcast = await createBroadcast(body, auth.actor.email);

    try {
      revalidatePath("/");
    } catch {
      // ignore outside Next request context
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "CREATE_SYSTEM_BROADCAST",
      targetTenantSlug: null,
      targetEntityType: "BROADCAST",
      targetEntityId: broadcast.id,
      details: `Created broadcast '${broadcast.titleEn}' (${broadcast.severity})`,
    });

    return NextResponse.json({ success: true, broadcast }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to create broadcast");
  }
}

export async function PATCH(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-broadcasts-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    const broadcast = await updateBroadcast(id, body);

    try {
      revalidatePath("/");
    } catch {
      // ignore outside Next request context
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPDATE_SYSTEM_BROADCAST",
      targetTenantSlug: null,
      targetEntityType: "BROADCAST",
      targetEntityId: broadcast.id,
      details: `Updated broadcast '${broadcast.titleEn}' (active=${broadcast.isActive})`,
    });

    return NextResponse.json({ success: true, broadcast }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to update broadcast");
  }
}

export async function DELETE(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-broadcasts-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const id = (req.nextUrl.searchParams.get("id") || "").trim();
    const deleted = await deleteBroadcast(id);
    if (!deleted) {
      return NextResponse.json(
        { success: false, code: "BROADCAST_NOT_FOUND", error: "Broadcast not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    try {
      revalidatePath("/");
    } catch {
      // ignore outside Next request context
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "DELETE_SYSTEM_BROADCAST",
      targetTenantSlug: null,
      targetEntityType: "BROADCAST",
      targetEntityId: id,
      details: `Deleted broadcast '${id}'`,
    });

    return NextResponse.json({ success: true, id }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to delete broadcast");
  }
}
