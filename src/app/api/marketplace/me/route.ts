import { NextRequest, NextResponse } from "next/server";
import { jsonError } from "@/lib/apiHelpers";
import {
  getMarketplaceBuyerDashboard,
  resolveAuthenticatedMarketplaceBuyer,
} from "@/lib/marketplace/marketplaceClientService";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await resolveAuthenticatedMarketplaceBuyer(req);
    if (!auth.ok) {
      return jsonError(auth.error, auth.status);
    }
    const dashboard = await getMarketplaceBuyerDashboard(auth.identity);
    return NextResponse.json(
      {
        success: true,
        ...dashboard,
      },
      {
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    console.error("GET /api/marketplace/me error:", err);
    return jsonError("تعذر تحميل لوحة طلبات السوق", 500);
  }
}
