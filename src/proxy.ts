import { NextRequest, NextResponse } from "next/server";
import {
  isAdminPortalEnforced,
  isAdminPortalPathAllowed,
  isAdminPortalRequestHeaders,
} from "@/lib/licensing/adminPortalHost";
import {
  AUTH_COOKIE_NAMES,
  SESSION_COOKIE_NAME,
  extractSubdomainSlugFromHost,
  getActiveCustomDomainSlugFromMemory,
  isApexCloudHost,
  isUnboundExternalCustomHost,
  readUnverifiedSessionTenantFromCookie,
  resolveMarketplaceHostInfo,
} from "@/lib/tenant/edgeHostRouting";
import { buildCorsHeaders } from "@/lib/cors";

const TENANT_FAVICON_ROUTES = new Set<string>([
  "/apple-touch-icon.png",
  "/favicon-32x32.png",
  "/favicon-16x16.png",
]);

const PROTECTED_ERP_PREFIXES = [
  "/dashboard",
  "/sales",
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
  "/commercial",
  "/inbound-outbound",
  "/payments",
  "/mobile",
] as const;

function matchesPathPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function isSensitiveAdminPath(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/control-panel" ||
    pathname.startsWith("/control-panel/") ||
    pathname === "/superadmin" ||
    pathname.startsWith("/superadmin/")
  );
}

function applySensitiveAdminHeaders(res: NextResponse): NextResponse {
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  return res;
}

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  if (!pathname.startsWith("/api/") && (request.headers.has("next-action") || request.method === "POST")) {
    return NextResponse.json(
      {
        ok: false,
        code: "STALE_SERVER_ACTION",
        error: "جلسة الصفحة قديمة، يرجى تحديث الصفحة / Page bundle updated; please reload.",
      },
      {
        status: 400,
        headers: { "Cache-Control": "no-store, must-revalidate" },
      }
    );
  }

  // Tenant-specific favicons rewrite cleanly to /api/public/tenant/favicon (zero node:fs / node:crypto in proxy).
  // Root platform icons (/favicon-32x32.png, /favicon-16x16.png, /favicon.ico, /apple-touch-icon.png) pass through
  // directly to Next.js static public/ serving.
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    TENANT_FAVICON_ROUTES.has(pathname)
  ) {
    const forwardedHost = request.headers.get("x-forwarded-host");
    const hostHeader = request.headers.get("host");
    const iconSlug =
      getActiveCustomDomainSlugFromMemory(forwardedHost) ||
      getActiveCustomDomainSlugFromMemory(hostHeader) ||
      resolveMarketplaceHostInfo(forwardedHost).tenantSlug ||
      resolveMarketplaceHostInfo(hostHeader).tenantSlug ||
      extractSubdomainSlugFromHost(forwardedHost) ||
      extractSubdomainSlugFromHost(hostHeader);

    if (iconSlug && iconSlug !== "default") {
      const favUrl = request.nextUrl.clone();
      favUrl.protocol = "http:";
      favUrl.pathname = "/api/public/tenant/favicon";
      favUrl.searchParams.set("slug", iconSlug);
      const res = NextResponse.rewrite(favUrl);
      res.headers.set("Vary", "Host, X-Forwarded-Host");
      return res;
    }
    return NextResponse.next();
  }

  const isApiRoute = pathname.startsWith("/api/");
  const sensitiveAdminRoute = isSensitiveAdminPath(pathname);

  // Isolated platform admin portal host: only admin/auth surfaces are served; tenant workspaces,
  // client portals and public tenant APIs are not reachable from this hostname.
  const onAdminPortalHost = isAdminPortalRequestHeaders(request.headers);
  if (onAdminPortalHost) {
    if (pathname === "/") {
      return applySensitiveAdminHeaders(NextResponse.redirect(new URL("/control-panel", request.url)));
    }
    if (!isAdminPortalPathAllowed(pathname)) {
      return applySensitiveAdminHeaders(
        new NextResponse(JSON.stringify({ error: "Not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        })
      );
    }
  }

  // Redirect legacy agricultural routes to strictly commercial trading routes on trading-ye
  const cleanPathname = pathname.toLowerCase().replace(/\/+$/, "") || "/";
  if (cleanPathname === "/harvest") {
    const dest = new URL(`/dashboard${request.nextUrl.search}`, request.url);
    return NextResponse.redirect(dest, 307);
  }
  if (cleanPathname === "/client/portal/harvest" || cleanPathname === "/portal/harvest") {
    const dest = new URL(`/client/portal/commercial${request.nextUrl.search}`, request.url);
    return NextResponse.redirect(dest, 307);
  }

  const forwardedHost = request.headers.get("x-forwarded-host");
  const hostHeader = request.headers.get("host");
  const effectiveHost = forwardedHost || hostHeader;
  const corsHeaders = isApiRoute ? buildCorsHeaders(request.headers.get("origin"), effectiveHost) : {};
  const customDomainSlug =
    getActiveCustomDomainSlugFromMemory(forwardedHost) ||
    getActiveCustomDomainSlugFromMemory(hostHeader);
  const marketHostInfo = resolveMarketplaceHostInfo(effectiveHost);
  const subSlug = marketHostInfo.isMarketplaceHost
    ? null
    : extractSubdomainSlugFromHost(forwardedHost) ||
      extractSubdomainSlugFromHost(hostHeader);
  const resolvedSlug = customDomainSlug || subSlug;

  // Guard platform apex /portal and /portal/kiosk routes against tenant-context leakage
  if (
    !isApiRoute &&
    !onAdminPortalHost &&
    !resolvedSlug &&
    !marketHostInfo.isMarketplaceHost &&
    isApexCloudHost(effectiveHost)
  ) {
    if (cleanPathname === "/portal/kiosk" || cleanPathname.startsWith("/portal/kiosk/")) {
      return NextResponse.redirect(new URL("/", request.url), 307);
    }
    const hasExplicitTenantParam = Boolean(
      (request.nextUrl.searchParams.get("slug") || "").trim() ||
      (request.nextUrl.searchParams.get("tenant") || "").trim() ||
      (request.nextUrl.searchParams.get("tenantSlug") || "").trim()
    );
    if (
      !hasExplicitTenantParam &&
      (cleanPathname === "/portal" ||
        cleanPathname.startsWith("/portal/") ||
        cleanPathname === "/client/portal" ||
        cleanPathname.startsWith("/client/portal/"))
    ) {
      const rootDomain =
        (String(effectiveHost || "").split(",")[0] || "")
          .trim()
          .toLowerCase()
          .split(":")[0]
          .replace(/^www\./, "") || "trading-ye.online";
      return NextResponse.redirect(`https://market.${rootDomain}`, 307);
    }
  }

  if (isApiRoute && request.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
  }

  // CSRF defense-in-depth for browser cookie-authenticated mutating API requests
  if (
    isApiRoute &&
    ["POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase())
  ) {
    const hasAuthCookie = Boolean(
      request.cookies.get(SESSION_COOKIE_NAME)?.value ||
      request.cookies.get("uas_client_session")?.value
    );
    const hasNonCookieAuth = Boolean(
      request.headers.get("authorization") ||
      request.headers.get("x-uas-session-token") ||
      request.headers.get("x-uas-client-token") ||
      request.headers.get("x-trading-ye-gate-token") ||
      request.headers.get("x-platform-signature")
    );
    if (hasAuthCookie && !hasNonCookieAuth) {
      const origin = request.headers.get("origin");
      const referer = request.headers.get("referer");
      const secFetchSite = (request.headers.get("sec-fetch-site") || "").trim().toLowerCase();
      let crossSiteBlocked = false;
      if (secFetchSite === "cross-site") {
        crossSiteBlocked = true;
      } else {
        const expectedHost = String(effectiveHost || "").split(",")[0]?.trim().toLowerCase() || "";
        const sourceRaw = origin || referer;
        if (sourceRaw && expectedHost) {
          try {
            const sourceUrl = new URL(sourceRaw);
            const sourceHost = sourceUrl.host.toLowerCase();
            const isCapacitorOrLocal =
              sourceRaw === "capacitor://localhost" ||
              sourceRaw === "https://localhost" ||
              sourceRaw === "http://localhost";
            if (sourceHost !== expectedHost && !isCapacitorOrLocal) {
              crossSiteBlocked = true;
            }
          } catch {
            crossSiteBlocked = true;
          }
        }
      }
      if (crossSiteBlocked) {
        return new NextResponse(
          JSON.stringify({
            success: false,
            code: "CSRF_ORIGIN_MISMATCH",
            error: "تم رفض الطلب لحماية CSRF (مصدر غير مطابق) / Cross-site request blocked",
          }),
          {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            },
          }
        );
      }
    }
  }

  if (!resolvedSlug && isUnboundExternalCustomHost(effectiveHost)) {
    return new NextResponse(
      isApiRoute
        ? JSON.stringify({
          success: false,
          code: "CUSTOM_DOMAIN_NOT_ACTIVE",
          error: "Domain is not bound to an active tenant workspace",
        })
        : "Not Found",
      {
        status: 404,
        headers: {
          "Content-Type": isApiRoute ? "application/json" : "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          Vary: "Host, X-Forwarded-Host",
          ...corsHeaders,
        },
      }
    );
  }

  if (!isApiRoute && marketHostInfo.isMarketplaceHost && (pathname === "/admin" || pathname.startsWith("/admin/"))) {
    const destOrigin = marketHostInfo.tenantSlug
      ? `https://${marketHostInfo.tenantSlug}.${marketHostInfo.rootDomain}`
      : `https://${marketHostInfo.rootDomain}`;
    return applySensitiveAdminHeaders(NextResponse.redirect(`${destOrigin}/admin`, 307));
  }

  // M-10: Redirect market-<tenant>.trading-ye.online/portal* to <tenant>.<rootDomain>/portal* preserving query params
  if (
    !isApiRoute &&
    marketHostInfo.isMarketplaceHost &&
    marketHostInfo.tenantSlug &&
    (pathname === "/portal" || pathname.startsWith("/portal/") || pathname === "/client/portal" || pathname.startsWith("/client/portal/"))
  ) {
    const dest = `https://${marketHostInfo.tenantSlug}.${marketHostInfo.rootDomain}${pathname}${request.nextUrl.search}`;
    return NextResponse.redirect(dest, 307);
  }

  const isTenantPlatformAdminAttempt =
    !isApiRoute &&
    Boolean(resolvedSlug) &&
    (pathname === "/control-panel" ||
      pathname.startsWith("/control-panel/") ||
      pathname === "/superadmin" ||
      pathname.startsWith("/superadmin/"));
  if (isTenantPlatformAdminAttempt) {
    return applySensitiveAdminHeaders(
      new NextResponse("Not Found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", Vary: "Host, X-Forwarded-Host" },
      })
    );
  }

  const sessionCookieVal = request.cookies.get(SESSION_COOKIE_NAME)?.value || null;
  const sessionCookieTid = readUnverifiedSessionTenantFromCookie(sessionCookieVal);

  // Unauthenticated access to /control-panel or /superadmin on apex/adminportal -> redirect to /admin
  // M-8: When admin portal host isolation is enforced and hit on apex, redirect cleanly to adminportal.<rootDomain>.
  const isApexPlatformConsolePath =
    !isApiRoute &&
    !onAdminPortalHost &&
    !resolvedSlug &&
    !marketHostInfo.isMarketplaceHost &&
    isApexCloudHost(effectiveHost) &&
    (pathname === "/control-panel" ||
      pathname.startsWith("/control-panel/") ||
      pathname === "/superadmin" ||
      pathname.startsWith("/superadmin/"));
  if (isApexPlatformConsolePath && isAdminPortalEnforced()) {
    const rootDomain = marketHostInfo.rootDomain || "trading-ye.online";
    return applySensitiveAdminHeaders(
      NextResponse.redirect(`https://adminportal.${rootDomain}${pathname}${request.nextUrl.search}`, 307)
    );
  }

  const isPlatformConsolePath =
    !isApiRoute &&
    (onAdminPortalHost || (!resolvedSlug && !marketHostInfo.isMarketplaceHost && isApexCloudHost(effectiveHost))) &&
    (pathname === "/control-panel" ||
      pathname.startsWith("/control-panel/") ||
      pathname === "/superadmin" ||
      pathname.startsWith("/superadmin/"));
  if (isPlatformConsolePath) {
    const hasPlatformSession = Boolean(sessionCookieVal && (!sessionCookieTid || sessionCookieTid === "default"));
    if (!hasPlatformSession) {
      return applySensitiveAdminHeaders(NextResponse.redirect(new URL("/admin", request.url), 307));
    }
  }

  // Unauthenticated access to protected ERP workspace routes
  const isProtectedErpPath = !isApiRoute && matchesPathPrefix(pathname, PROTECTED_ERP_PREFIXES);
  if (isProtectedErpPath) {
    if (resolvedSlug) {
      const expectedSlug = resolvedSlug.toLowerCase();
      const matchesTenant = Boolean(
        sessionCookieVal &&
        sessionCookieTid &&
        sessionCookieTid !== "default" &&
        sessionCookieTid.replace(/_/g, "-") === expectedSlug
      );
      if (!matchesTenant) {
        return applySensitiveAdminHeaders(NextResponse.redirect(new URL("/admin", request.url), 307));
      }
    } else if (!marketHostInfo.isMarketplaceHost && isApexCloudHost(effectiveHost)) {
      return NextResponse.redirect(new URL("/", request.url), 307);
    }
  }

  const requestHeaders = new Headers(request.headers);
  // Always strip internal proxy-trusted routing headers from inbound requests before setting authoritative values.
  requestHeaders.delete("x-uas-resolved-tenant");
  requestHeaders.delete("x-uas-session-tenant");
  requestHeaders.delete("x-uas-market-host");
  requestHeaders.delete("x-uas-market-tenant");

  const explicitQuerySlug = (request.nextUrl.searchParams.get("slug") || "").trim().toLowerCase();
  const onApexWithoutSubdomain =
    !resolvedSlug && !marketHostInfo.isMarketplaceHost && isApexCloudHost(effectiveHost);
  const shouldEnforceApexDefault =
    onApexWithoutSubdomain && !isApiRoute && !explicitQuerySlug;

  if (marketHostInfo.isMarketplaceHost) {
    requestHeaders.set("x-uas-market-host", "1");
    if (marketHostInfo.tenantSlug) {
      requestHeaders.set("x-uas-market-tenant", marketHostInfo.tenantSlug);
    }
  }

  if (resolvedSlug) {
    // Authoritatively bind subdomain or active custom-domain slug from Host/X-Forwarded-Host
    // so spoofed client tenant headers cannot override it.
    requestHeaders.set("x-uas-resolved-tenant", resolvedSlug);
    requestHeaders.set("x-uas-tenant-id", resolvedSlug);
    requestHeaders.delete("x-tenant-id");
    requestHeaders.delete("x-uas-company-id");
    requestHeaders.delete("x-uas-company");
    requestHeaders.delete("x-uas-session-tenant");
  } else if (shouldEnforceApexDefault) {
    requestHeaders.set("x-uas-resolved-tenant", "default");
  }

  const isMarketStaticAsset =
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/og/") ||
    pathname.startsWith("/uploads/") ||
    pathname.startsWith("/downloads/") ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    pathname === "/uas-logo.png" ||
    /\.(?:png|jpg|jpeg|webp|svg|ico|css|js|woff2?|ttf|json|webmanifest|txt|xml)$/i.test(pathname);

  let response: NextResponse;
  if (
    marketHostInfo.isMarketplaceHost &&
    !isApiRoute &&
    !isMarketStaticAsset &&
    (pathname === "/" || pathname === "")
  ) {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.protocol = "http:";
    rewriteUrl.pathname = "/marketplace";
    if (
      marketHostInfo.tenantSlug &&
      !rewriteUrl.searchParams.get("tenant") &&
      !rewriteUrl.searchParams.get("tenantSlug")
    ) {
      rewriteUrl.searchParams.set("tenant", marketHostInfo.tenantSlug);
    }
    response = NextResponse.rewrite(rewriteUrl, {
      request: { headers: requestHeaders },
    });
  } else {
    response = NextResponse.next({
      request: { headers: requestHeaders },
    });
  }
  Object.entries(corsHeaders).forEach(([key, value]) => {
    response.headers.set(key, value);
  });
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "SAMEORIGIN");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Permissions-Policy",
    "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()"
  );
  if (
    request.nextUrl.pathname === "/api/public/tenant/logo" ||
    request.nextUrl.pathname === "/api/public/tenant/favicon" ||
    request.nextUrl.pathname === "/api/public/tenant/asset" ||
    request.nextUrl.pathname === "/api/public/tenant/og-image"
  ) {
    response.headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    response.headers.set("Cross-Origin-Resource-Policy", "same-site");
  } else if (!response.headers.get("Content-Security-Policy")) {
    response.headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss:; media-src 'self' blob: data:; frame-ancestors 'self'; base-uri 'self'; object-src 'none';"
    );
  }
  response.headers.append("Vary", "Host, X-Forwarded-Host");
  if (resolvedSlug) {
    response.headers.set("x-uas-tenant-slug", resolvedSlug);
  }
  if (
    sensitiveAdminRoute ||
    matchesPathPrefix(pathname, PROTECTED_ERP_PREFIXES) ||
    (isApiRoute && !pathname.startsWith("/api/public/"))
  ) {
    applySensitiveAdminHeaders(response);
  }

  const shouldClearCrossTenantNavCookies =
    shouldEnforceApexDefault || Boolean(resolvedSlug && !isApiRoute);

  if (shouldClearCrossTenantNavCookies) {
    const cookieTid = readUnverifiedSessionTenantFromCookie(
      request.cookies.get(SESSION_COOKIE_NAME)?.value
    );
    const tenantCookie = (request.cookies.get("uas_tenant_id")?.value || "")
      .trim()
      .toLowerCase();
    const expectedSlug = resolvedSlug || "default";
    const mismatchSession = Boolean(
      cookieTid && cookieTid !== "default" && cookieTid.replace(/_/g, "-") !== expectedSlug
    );
    const mismatchTenantCookie = Boolean(
      tenantCookie &&
      tenantCookie !== "default" &&
      tenantCookie.replace(/_/g, "-") !== expectedSlug
    );
    if (
      (shouldEnforceApexDefault && (mismatchSession || mismatchTenantCookie)) ||
      (resolvedSlug && !isApiRoute && (mismatchSession || mismatchTenantCookie))
    ) {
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
    "/favicon-32x32.png",
    "/favicon-16x16.png",
    "/favicon.ico",
    "/apple-touch-icon.png",
    "/api/:path*",
    "/control-panel",
    "/superadmin/:path*",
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
    "/((?!api|_next/static|_next/image|favicon.ico).*)",
  ],
};
