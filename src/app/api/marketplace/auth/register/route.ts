import { NextRequest, NextResponse } from "next/server";
import { jsonError } from "@/lib/apiHelpers";
import {
  attachMarketplaceSessionCookie,
  registerMarketplaceBuyer,
} from "@/lib/marketplace/marketplaceClientService";
import { consumeSlidingRateLimit, extractTrustedClientIp } from "@/lib/security/clientIp";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const clientIp = extractTrustedClientIp(req, "unknown");
    const rate = consumeSlidingRateLimit(`mkt-register:${clientIp}`, 15, 15 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, code: "RATE_LIMITED", error: "تم تجاوز الحد المسموح لمحاولات التسجيل" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      );
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await registerMarketplaceBuyer({
      fullName: String(body.fullName || ""),
      tradeName: body.tradeName ? String(body.tradeName) : null,
      phone: String(body.phone || ""),
      email: String(body.email || ""),
      password: String(body.password || ""),
    });
    const res = NextResponse.json(
      {
        success: true,
        buyer: result.buyer,
        token: result.token,
      },
      { status: 201 }
    );
    return attachMarketplaceSessionCookie(res, result.token, req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "تعذر إنشاء حساب السوق";
    const status = msg.includes("مسجل مسبقاً") ? 409 : 400;
    return jsonError(msg, status);
  }
}
