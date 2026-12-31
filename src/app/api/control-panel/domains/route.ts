import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { defaultPrisma } from "@/lib/prisma";
import {
  activateCustomDomainById,
  deleteCustomDomainById,
  serializeCustomDomainForApi,
  verifyCustomDomainById,
} from "@/lib/tenant/customDomainService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/control-panel/domains — global custom domains registry across all tenants. */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const slugFilter = (req.nextUrl.searchParams.get("tenant") || "").trim().toLowerCase();
    const rows = await defaultPrisma.tenantCustomDomain.findMany({
      where: slugFilter && slugFilter !== "all" ? { tenantSlug: slugFilter } : undefined,
      orderBy: [{ createdAt: "desc" }],
    });

    return billingJson({
      success: true,
      domains: rows.map(serializeCustomDomainForApi),
    });
  } catch (err) {
    return billingError(err, "Failed to load custom domains registry");
  }
}

/** POST /api/control-panel/domains { action: "verify" | "activate" | "suspend" | "delete", id, tenantSlug } */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      id?: string;
      tenantSlug?: string;
    };
    const action = String(body.action || "").trim().toLowerCase();
    const id = String(body.id || "").trim();
    const tenantSlug = String(body.tenantSlug || "").trim().toLowerCase();

    if (!id || !tenantSlug) {
      return billingJson({ success: false, error: "id and tenantSlug are required" }, 400);
    }

    if (action === "verify") {
      const res = await verifyCustomDomainById({ id, tenantSlug });
      if (!res.found) return billingJson({ success: false, error: "Domain not found" }, 404);
      appendControlPanelAudit({
        actorEmail: auth.actor.email,
        actorRole: auth.actor.role,
        actionType: "CUSTOM_DOMAIN_VERIFIED",
        targetTenantSlug: tenantSlug,
        targetEntityType: "TENANT",
        targetEntityId: res.domain.domain,
        details: `DNS verification for ${res.domain.domain}: verified=${res.report.verified}`,
      });
      return billingJson({
        success: true,
        domain: serializeCustomDomainForApi(res.domain),
        report: res.report,
      });
    }

    if (action === "activate") {
      const res = await activateCustomDomainById({ id, tenantSlug });
      if (!res.found) return billingJson({ success: false, error: "Domain not found" }, 404);
      if (!res.ok) {
        return billingJson({ success: false, error: res.error, code: res.code }, res.status);
      }
      appendControlPanelAudit({
        actorEmail: auth.actor.email,
        actorRole: auth.actor.role,
        actionType: "CUSTOM_DOMAIN_ACTIVATED",
        targetTenantSlug: tenantSlug,
        targetEntityType: "TENANT",
        targetEntityId: res.domain.domain,
        details: `Activated custom domain ${res.domain.domain} (${res.nginxConfigPath})`,
      });
      return billingJson({
        success: true,
        domain: serializeCustomDomainForApi(res.domain),
        certbotWarning: res.certbotWarning || null,
      });
    }

    if (action === "suspend") {
      const existing = await defaultPrisma.tenantCustomDomain.findUnique({ where: { id } });
      if (!existing || existing.tenantSlug !== tenantSlug) {
        return billingJson({ success: false, error: "Domain not found" }, 404);
      }
      const updated = await defaultPrisma.tenantCustomDomain.update({
        where: { id },
        data: { status: "SUSPENDED", lastCheckedAt: new Date(), lastError: "Suspended by platform owner" },
      });
      appendControlPanelAudit({
        actorEmail: auth.actor.email,
        actorRole: auth.actor.role,
        actionType: "CUSTOM_DOMAIN_SUSPENDED",
        targetTenantSlug: tenantSlug,
        targetEntityType: "TENANT",
        targetEntityId: updated.domain,
        details: `Suspended custom domain ${updated.domain}`,
      });
      return billingJson({ success: true, domain: serializeCustomDomainForApi(updated) });
    }

    if (action === "delete") {
      const res = await deleteCustomDomainById({ id, tenantSlug });
      if (!res.found) return billingJson({ success: false, error: "Domain not found" }, 404);
      appendControlPanelAudit({
        actorEmail: auth.actor.email,
        actorRole: auth.actor.role,
        actionType: "CUSTOM_DOMAIN_DELETED",
        targetTenantSlug: tenantSlug,
        targetEntityType: "TENANT",
        targetEntityId: res.deleted.domain,
        details: `Deleted custom domain ${res.deleted.domain}`,
      });
      return billingJson({ success: true, deletedId: id, nginxWarning: res.nginxWarning || null });
    }

    return billingJson({ success: false, error: "Unsupported action" }, 400);
  } catch (err) {
    return billingError(err, "Failed to manage custom domain");
  }
}
