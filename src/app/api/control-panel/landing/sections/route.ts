import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import {
  CmsValidationError,
  enforceCmsRateLimit,
  getLandingSections,
  resetLandingSections,
  upsertLandingSection,
} from "@/lib/cms/cmsService";
import { PLATFORM_TENANT_SLUG } from "@/lib/cms/cmsTypes";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-landing-read", 60, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const sections = await getLandingSections(PLATFORM_TENANT_SLUG);
    return NextResponse.json({ success: true, sections }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to load landing sections");
  }
}

async function handleWrite(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-landing-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    if (body.action === "reset") {
      const sections = await resetLandingSections(auth.actor.email, PLATFORM_TENANT_SLUG);
      try {
        revalidatePath("/");
      } catch {
        // ignore outside Next request context
      }
      appendControlPanelAudit({
        actorEmail: auth.actor.email,
        actorRole: auth.actor.role,
        actionType: "RESET_LANDING_CMS",
        targetTenantSlug: null,
        targetEntityType: "PLATFORM",
        targetEntityId: "landing",
        details: "Reset platform landing CMS sections to defaults",
      });
      return NextResponse.json({ success: true, sections }, { headers: NO_STORE_HEADERS });
    }

    const section = await upsertLandingSection(body, auth.actor.email, PLATFORM_TENANT_SLUG);
    try {
      revalidatePath("/");
    } catch {
      // ignore outside Next request context
    }
    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPDATE_LANDING_SECTION",
      targetTenantSlug: null,
      targetEntityType: "PLATFORM",
      targetEntityId: `${section.sectionKey}:${section.locale}`,
      details: `Updated landing CMS section ${section.sectionKey} (${section.locale})`,
    });

    return NextResponse.json({ success: true, section }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to update landing section");
  }
}

export async function PUT(req: NextRequest) {
  return handleWrite(req);
}

export async function POST(req: NextRequest) {
  return handleWrite(req);
}
