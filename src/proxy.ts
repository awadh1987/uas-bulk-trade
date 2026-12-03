import { NextRequest, NextResponse } from "next/server";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import { buildCorsHeaders } from "@/lib/cors";
import { AUTH_COOKIE_NAMES, SESSION_COOKIE_NAME } from "@/lib/authSession";

function isApexCloudHost(rawHost: string | null): boolean {
  const clean = (rawHost || "").split(",")[0].trim().toLowerCase().split(":")[0];
  return (
    clean === "trading-ye.online" ||
    clean === "www.trading-ye.online" ||
    clean === "qat.world" ||
    clean === "www.qat.world"
  );
}

function readUnverifiedSessionTenantFromCookie(cookieValue?: string | null): string | null {
  if (!cookieValue || typeof cookieValue !== "string") return null;
  const dotIdx = cookieValue.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = cookieValue.slice(0, dotIdx);
  if (!payloadB64) return null;
  try {
    const decoded = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as { tid?: unknown };
    return typeof decoded?.tid === "string" && decoded.tid.trim()
      ? decoded.tid.trim().toLowerCase()
      : null;
  } catch {
    return null;
  }
}

export function proxy(request: NextRequest) {
  const isApiRoute = request.nextUrl.pathname.startsWith("/api/");
  const corsHeaders = isApiRoute ? buildCorsHeaders(request.headers.get("origin")) : {};
  const forwardedHost = request.headers.get("x-forwarded-host");
  const hostHeader = request.headers.get("host");
  const resolvedSlug =
    extractSubdomainSlugFromHost(forwardedHost) ||
    extractSubdomainSlugFromHost(hostHeader);

  if (isApiRoute && request.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
  }

  const requestHeaders = new Headers(request.headers);
  const explicitQuerySlug = (request.nextUrl.searchParams.get("slug") || "").trim().toLowerCase();
  const onApexWithoutSubdomain =
    !resolvedSlug && isApexCloudHost(forwardedHost || hostHeader);
  const shouldEnforceApexDefault =
    onApexWithoutSubdomain && !isApiRoute && !explicitQuerySlug;

  if (resolvedSlug) {
    // Authoritatively bind subdomain slug from Host/X-Forwarded-Host so spoofed client headers cannot override it.
    requestHeaders.set("x-uas-resolved-tenant", resolvedSlug);
  } else if (shouldEnforceApexDefault) {
    requestHeaders.set("x-uas-resolved-tenant", "default");
  }

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  Object.entries(corsHeaders).forEach(([key, value]) => {
    response.headers.set(key, value);
  });
  response.headers.append("Vary", "Host, X-Forwarded-Host");
  if (resolvedSlug) {
    response.headers.set("x-uas-tenant-slug", resolvedSlug);
  }

  if (shouldEnforceApexDefault) {
    const cookieTid = readUnverifiedSessionTenantFromCookie(
      request.cookies.get(SESSION_COOKIE_NAME)?.value
    );
    const tenantCookie = (request.cookies.get("uas_tenant_id")?.value || "")
      .trim()
      .toLowerCase();
    const hasNonDefaultSession = Boolean(cookieTid && cookieTid !== "default");
    const hasNonDefaultTenantCookie = Boolean(tenantCookie && tenantCookie !== "default");
    if (hasNonDefaultSession || hasNonDefaultTenantCookie) {
      for (const name of AUTH_COOKIE_NAMES) {
        response.cookies.set(name, "", {
          maxAge: 0,
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
        });
      }
      response.cookies.set("uas_tenant_id", "", {
        maxAge: 0,
        path: "/",
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      });
    }
  }

  return response;
}

export const config = {
  matcher: [
    "/api/:path*",
    "/",
    "/portal",
    "/portal/:path*",
    "/client/portal",
    "/client/portal/:path*",
    "/harvest",
    "/commercial",
    "/inbound-outbound",
    "/payments",
    "/dashboard",
    "/sales",
    "/sales/:path*",
    "/inventory",
    "/customers",
    "/accounting",
    "/coa",
    "/ledger",
    "/procurement",
    "/reports",
    "/projects",
    "/expenses",
    "/workers",
    "/system",
    "/audit",
  ],
};
