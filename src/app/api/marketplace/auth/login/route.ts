import { NextRequest, NextResponse } from "next/server";
import { jsonError } from "@/lib/apiHelpers";
import {
  attachMarketplaceSessionCookie,
  authenticateMarketplaceBuyer,
} from "@/lib/marketplace/marketplaceClientService";
import { consumeSlidingRateLimit, extractTrustedClientIp } from "@/lib/security/clientIp";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const clientIp = extractTrustedClientIp(req, "unknown");
    const rate = consumeSlidingRateLimit(`mkt-login:${clientIp}`, 25, 15 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, code: "RATE_LIMITED", error: "تم تجاوز الحد المسموح لمحاولات تسجيل الدخول" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      );
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const identifier = String(body.identifier || body.phone || body.email || "");
    const password = String(body.password || "");
    const result = await authenticateMarketplaceBuyer({ identifier, password });
    const res = NextResponse.json({
      success: true,
      buyer: result.buyer,
      token: result.token,
    });
    return attachMarketplaceSessionCookie(res, result.token, req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "تعذر تسجيل الدخول";
    const status = msg.includes("غير صحيحة") ? 401 : 400;
    return jsonError(msg, status);
  }
}
