import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import {
  CmsValidationError,
  enforceCmsRateLimit,
  getOrSeedMasterSettings,
  updateMasterSettings,
} from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-master-settings-read", 60, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const settings = await getOrSeedMasterSettings();
    return NextResponse.json({ success: true, settings }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to load master settings");
  }
}

async function handleSave(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-master-settings-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const settings = await updateMasterSettings(body, auth.actor.email);

    try {
      revalidatePath("/");
      revalidatePath("/privacy");
      revalidatePath("/terms");
      revalidatePath("/policies/[slug]", "page");
    } catch {
      // ignore outside Next request context (unit tests)
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPDATE_MASTER_SETTINGS",
      targetTenantSlug: null,
      targetEntityType: "PLATFORM",
      targetEntityId: "default",
      details: `Updated platform master settings (${settings.platformNameEn})`,
    });

    return NextResponse.json({ success: true, settings }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to save master settings");
  }
}

export async function PUT(req: NextRequest) {
  return handleSave(req);
}

export async function PATCH(req: NextRequest) {
  return handleSave(req);
}
