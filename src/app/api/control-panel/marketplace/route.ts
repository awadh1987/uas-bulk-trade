import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import {
  invalidateMarketplaceCache,
  listMarketplaceMerchantsSummary,
} from "@/lib/marketplace/marketplaceService";
import { resolveDefaultCloudDomain } from "@/lib/serverConnection";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/control-panel/marketplace — overview of public marketplace merchants & listings. */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const reqHost = req.headers.get("x-forwarded-host") || req.headers.get("host");
    const rootDomain = resolveDefaultCloudDomain(reqHost);
    const bypassCache = req.nextUrl.searchParams.get("refresh") === "1";
    const merchants = await listMarketplaceMerchantsSummary(rootDomain, bypassCache);

    return billingJson({
      success: true,
      rootDomain,
      merchants,
    });
  } catch (err) {
    return billingError(err, "Failed to load marketplace merchants summary");
  }
}

/** POST /api/control-panel/marketplace { action: "refresh_cache" } */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as { action?: string };
    const action = String(body.action || "refresh_cache").trim().toLowerCase();

    if (action !== "refresh_cache") {
      return billingJson({ success: false, error: "Unsupported marketplace action" }, 400);
    }

    invalidateMarketplaceCache();
    const reqHost = req.headers.get("x-forwarded-host") || req.headers.get("host");
    const rootDomain = resolveDefaultCloudDomain(reqHost);
    const merchants = await listMarketplaceMerchantsSummary(rootDomain, true);

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "MARKETPLACE_CACHE_REFRESHED",
      targetTenantSlug: null,
      targetEntityType: "PLATFORM",
      targetEntityId: "marketplace",
      details: `Refreshed public marketplace cache (${merchants.length} merchants)`,
    });

    return billingJson({ success: true, merchants });
  } catch (err) {
    return billingError(err, "Failed to refresh marketplace cache");
  }
}
