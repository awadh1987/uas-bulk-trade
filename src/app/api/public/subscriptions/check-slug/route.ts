import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingJson, clientIp, rateLimited } from "@/lib/billing/routeSupport";
import { listSubscriptionOrders } from "@/lib/billing/subscriptionService";
import { resolveLicenseDataDirectory } from "@/lib/licensing/verifier";
import { findTenantBySlug } from "@/lib/tenant/tenantRegistry";
import { validateTenantSlug } from "@/lib/tenant/tenantSlug";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/public/subscriptions/check-slug?slug=<slug>
 * Read-only, rate-limited slug syntax, reserved-subdomain, and availability check.
 */
export async function GET(req: NextRequest) {
  if (rateLimited(`slug:${clientIp(req)}`, 60, 60 * 1000)) {
    return billingJson({ success: false, error: "Too many requests", code: "RATE_LIMITED" }, 429);
  }

  const raw = String(req.nextUrl.searchParams.get("slug") || "").trim().toLowerCase();
  if (!raw) {
    return billingJson({
      success: true,
      valid: false,
      available: false,
      reasonCode: "EMPTY",
      messageAr: "أدخل عنوان مساحة العمل للتحقق من التوفر",
      messageEn: "Enter a workspace address to check availability",
    });
  }

  if (raw.startsWith("market-")) {
    return billingJson({
      success: true,
      valid: false,
      available: false,
      normalized: raw,
      reasonCode: "RESERVED_PREFIX",
      messageAr: "البادئة market- محجوزة لروابط المتاجر الإلكترونية",
      messageEn: "The market- prefix is reserved for storefront URLs",
    });
  }

  const check = validateTenantSlug(raw);
  if (!check.valid) {
    const isReserved = /reserved/i.test(check.error || "");
    return billingJson({
      success: true,
      valid: false,
      available: false,
      normalized: check.normalized,
      reasonCode: isReserved ? "RESERVED" : "INVALID_FORMAT",
      messageAr: isReserved
        ? `العنوان "${check.normalized}" محجوز للنظام ولا يمكن استخدامه`
        : "استخدم 3 إلى 32 حرفاً إنجليزياً صغيراً أو أرقاماً أو شرطة (-)",
      messageEn: check.error || "Use 3–32 lowercase letters, numbers, or hyphens",
    });
  }

  const slug = check.normalized;
  const takenInRegistry = Boolean(findTenantBySlug(slug));
  const takenOnDisk = fs.existsSync(
    /*turbopackIgnore: true*/ path.join(resolveLicenseDataDirectory(), "licenses", slug)
  );
  const orders = await listSubscriptionOrders();
  const takenInOrders = orders.some(
    (o) => o.status !== "REJECTED" && o.slug.toLowerCase() === slug
  );

  if (takenInRegistry || takenOnDisk || takenInOrders) {
    return billingJson({
      success: true,
      valid: true,
      available: false,
      normalized: slug,
      reasonCode: "TAKEN",
      messageAr: `العنوان "${slug}.trading-ye.online" مستخدم بالفعل — اختر عنواناً آخر`,
      messageEn: `"${slug}.trading-ye.online" is already taken — choose another address`,
    });
  }

  return billingJson({
    success: true,
    valid: true,
    available: true,
    normalized: slug,
    reasonCode: "OK",
    messageAr: `متاح ✓  (${slug}.trading-ye.online)`,
    messageEn: `Available ✓  (${slug}.trading-ye.online)`,
  });
}
