import { NextRequest, NextResponse } from "next/server";
import { clearMarketplaceSessionCookie } from "@/lib/marketplace/marketplaceClientService";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const res = NextResponse.json({ success: true });
  return clearMarketplaceSessionCookie(res, req);
}
