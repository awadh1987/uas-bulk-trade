import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import {
  CmsValidationError,
  deletePolicyPage,
  enforceCmsRateLimit,
  listPolicyPages,
  upsertPolicyPage,
} from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-policies-read", 60, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const policies = await listPolicyPages(false);
    return NextResponse.json({ success: true, policies }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to load policy pages");
  }
}

async function handleSave(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-policies-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const policy = await upsertPolicyPage(body, auth.actor.email);

    try {
      revalidatePath("/");
      revalidatePath("/privacy");
      revalidatePath("/terms");
      revalidatePath("/policies/[slug]", "page");
      revalidatePath(`/policies/${policy.slug}`);
    } catch {
      // ignore outside Next request context
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPSERT_POLICY_PAGE",
      targetTenantSlug: null,
      targetEntityType: "POLICY",
      targetEntityId: policy.slug,
      details: `Saved policy page '${policy.slug}' v${policy.version} (published=${policy.isPublished})`,
    });

    return NextResponse.json({ success: true, policy }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to save policy page");
  }
}

export async function POST(req: NextRequest) {
  return handleSave(req);
}

export async function PUT(req: NextRequest) {
  return handleSave(req);
}

export async function DELETE(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-policies-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const slug = (req.nextUrl.searchParams.get("slug") || "").trim().toLowerCase();
    const deleted = await deletePolicyPage(slug);
    if (!deleted) {
      return NextResponse.json(
        { success: false, code: "POLICY_NOT_FOUND", error: "Policy page not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    try {
      revalidatePath("/");
      revalidatePath("/privacy");
      revalidatePath("/terms");
      revalidatePath("/policies/[slug]", "page");
      revalidatePath(`/policies/${slug}`);
    } catch {
      // ignore outside Next request context
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "DELETE_POLICY_PAGE",
      targetTenantSlug: null,
      targetEntityType: "POLICY",
      targetEntityId: slug,
      details: `Deleted policy page '${slug}'`,
    });

    return NextResponse.json({ success: true, slug }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to delete policy page");
  }
}
