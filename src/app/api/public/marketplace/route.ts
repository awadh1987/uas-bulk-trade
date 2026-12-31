import { NextRequest, NextResponse } from "next/server";
import { jsonError } from "@/lib/apiHelpers";
import { extractCloudRootDomainFromOriginOrHost } from "@/lib/serverConnection";
import {
  getPublicMarketplaceItemByKey,
  queryPublicMarketplace,
} from "@/lib/marketplace/marketplaceService";
import { consumeSlidingRateLimit, extractTrustedClientIp } from "@/lib/security/clientIp";

export const dynamic = "force-dynamic";

function resolveRootDomain(req: NextRequest): string {
  const hostRaw = (
    req.headers.get("x-forwarded-host") ||
    req.headers.get("host") ||
    ""
  )
    .split(",")[0]
    .trim()
    .toLowerCase()
    .split(":")[0];

  const fromHost = extractCloudRootDomainFromOriginOrHost(hostRaw);
  if (fromHost) return fromHost;

  const configured = (
    process.env.APP_DOMAIN ||
    process.env.NEXT_PUBLIC_APP_DOMAIN ||
    ""
  )
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");

  return configured || "trading-ye.online";
}

/**
 * GET /api/public/marketplace
 * Federated public commercial marketplace directory & cross-tenant sellable catalog.
 * Strictly commercial-first: zero purchasePrice, costPrice, avgUnitCostBase, minSellPrice,
 * margin, supplier, or internal warehouse bin exposure.
 */
export async function GET(req: NextRequest) {
  try {
    const clientIp = extractTrustedClientIp(req, "unknown");
    const rate = consumeSlidingRateLimit(`pub-marketplace:${clientIp}`, 120, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, code: "RATE_LIMITED", error: "تم تجاوز حد الطلبات المسموح مؤقتاً" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      );
    }

    const sp = req.nextUrl.searchParams;
    const rootDomain = resolveRootDomain(req);
    const q = (sp.get("q") || sp.get("search") || "").trim() || null;
    const headerMarketTenant = (req.headers.get("x-uas-market-tenant") || "").trim().toLowerCase() || null;
    const queryTenantSlug = (sp.get("tenantSlug") || sp.get("tenant") || sp.get("merchant") || "").trim().toLowerCase() || null;
    const isLocked = Boolean(headerMarketTenant) || sp.get("locked") === "1";
    const lockedTenantSlug = headerMarketTenant || (isLocked ? queryTenantSlug : null);
    const tenantSlug = lockedTenantSlug || queryTenantSlug;
    const category = (sp.get("category") || "").trim() || null;
    const itemKey = (sp.get("item") || "").trim() || null;
    const page = Number.parseInt(sp.get("page") || "1", 10) || 1;
    const pageSize = Number.parseInt(sp.get("pageSize") || sp.get("limit") || "24", 10) || 24;

    const [result, featuredItem] = await Promise.all([
      queryPublicMarketplace({
        rootDomain,
        q,
        tenantSlug,
        lockedTenantSlug,
        category,
        page,
        pageSize,
      }),
      itemKey
        ? getPublicMarketplaceItemByKey({
            rootDomain,
            itemKey,
            tenantSlug,
          })
        : Promise.resolve(null),
    ]);

    return NextResponse.json(
      {
        success: true,
        ...result,
        ...(itemKey ? { featuredItem } : {}),
      },
      {
        headers: {
          "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
          "X-Content-Type-Options": "nosniff",
        },
      }
    );
  } catch (err) {
    console.error("GET /api/public/marketplace error:", err);
    return jsonError("تعذر تحميل دليل السوق التجاري / Failed to load public marketplace", 500);
  }
}
