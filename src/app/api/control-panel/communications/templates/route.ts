import { NextRequest, NextResponse } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import { CmsValidationError, enforceCmsRateLimit } from "@/lib/cms/cmsService";
import {
  deleteEmailTemplate,
  listEmailTemplates,
  previewEmailTemplatePayload,
  upsertEmailTemplate,
} from "@/lib/cms/commsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-comms-templates-read", 60, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const templates = await listEmailTemplates({
      scope: req.nextUrl.searchParams.get("scope"),
      tenantId: req.nextUrl.searchParams.get("tenantId"),
    });
    return NextResponse.json({ success: true, templates }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return handleControlPanelError(err, "Failed to load email templates");
  }
}

export async function POST(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-comms-templates-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.action === "preview") {
      const preview = await previewEmailTemplatePayload(body);
      return NextResponse.json({ success: true, preview }, { headers: NO_STORE_HEADERS });
    }

    const template = await upsertEmailTemplate(body, auth.actor.email);
    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPSERT_EMAIL_TEMPLATE",
      targetTenantSlug: template.tenantId || null,
      targetEntityType: "COMMUNICATIONS",
      targetEntityId: `${template.scope}:${template.templateKey}`,
      details: `Saved email template '${template.templateKey}' (${template.scope})`,
    });

    return NextResponse.json({ success: true, template }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to save email template");
  }
}

export async function PATCH(req: NextRequest) {
  return POST(req);
}

export async function DELETE(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-comms-templates-write", 30, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const id = (req.nextUrl.searchParams.get("id") || "").trim();
    const deleted = await deleteEmailTemplate(id);
    if (!deleted) {
      return NextResponse.json(
        { success: false, code: "NOT_FOUND", error: "Email template not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "DELETE_EMAIL_TEMPLATE",
      targetTenantSlug: null,
      targetEntityType: "COMMUNICATIONS",
      targetEntityId: id,
      details: `Deleted email template '${id}'`,
    });

    return NextResponse.json({ success: true, id }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof CmsValidationError) {
      return NextResponse.json(
        { success: false, code: err.code, error: err.message },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    return handleControlPanelError(err, "Failed to delete email template");
  }
}
