import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import { getPlatformBillingOverview } from "@/lib/controlPanel/platformOverview";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/control-panel/overview — billing KPIs (revenue by currency, pending approvals). */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;
    return billingJson({ success: true, billing: await getPlatformBillingOverview() });
  } catch (err) {
    return billingError(err, "Failed to load platform overview");
  }
}
