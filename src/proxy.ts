import {
  isAdminPortalPathAllowed,
  isAdminPortalRequestHeaders,
} from "@/lib/licensing/adminPortalHost";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { extractSubdomainSlugFromHost, resolveMarketplaceHostInfo } from "@/lib/tenant/tenantSlug";
import {
  isUnboundExternalCustomHost,
  resolveActiveCustomDomainSlugSync,
} from "@/lib/tenant/customDomainService";
import { buildCorsHeaders } from "@/lib/cors";
import { AUTH_COOKIE_NAMES, SESSION_COOKIE_NAME } from "@/lib/authSession";

type StaticIconEntry = {
  body: Uint8Array;
  contentType: string;
  etag: string;
};

const STATIC_ROOT_ICON_SPECS: ReadonlyArray<{ route: string; file: string; contentType: string }> = [
  { route: "/favicon-32x32.png", file: "favicon-32x32.png", contentType: "image/png" },
  { route: "/favicon-16x16.png", file: "favicon-16x16.png", contentType: "image/png" },
  { route: "/favicon.ico", file: "favicon.ico", contentType: "image/x-icon" },
  { route: "/apple-touch-icon.png", file: "apple-touch-icon.png", contentType: "image/png" },
];

const staticIconCache = new Map<string, StaticIconEntry>();
const tenantIconCache = new Map<string, { entry: StaticIconEntry | null; cachedAt: number }>();
const TENANT_ICON_CACHE_MAX = 128;
const TENANT_ICON_CACHE_TTL_MS = 10 * 60 * 1000;

function setBoundedTenantIconCache(slug: string, entry: StaticIconEntry | null): void {
  const now = Date.now();
  if (tenantIconCache.size >= TENANT_ICON_CACHE_MAX) {
    for (const [k, v] of tenantIconCache.entries()) {
      if (now - v.cachedAt > TENANT_ICON_CACHE_TTL_MS) {
        tenantIconCache.delete(k);
      }
    }
    if (tenantIconCache.size >= TENANT_ICON_CACHE_MAX) {
      const oldestKey = tenantIconCache.keys().next().value;
      if (oldestKey) tenantIconCache.delete(oldestKey);
    }
  }
  tenantIconCache.set(slug, { entry, cachedAt: now });
}

function loadTenantStaticIcon(slug: string): StaticIconEntry | null {
  const safeSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
  if (!safeSlug || safeSlug === "default") return null;
  const cached = tenantIconCache.get(safeSlug);
  if (cached && Date.now() - cached.cachedAt <= TENANT_ICON_CACHE_TTL_MS) {
    return cached.entry;
  }

  const candidateDirs = [
    path.join(/*turbopackIgnore: true*/ process.cwd(), "public", "og", safeSlug),
    path.join(/*turbopackIgnore: true*/ process.cwd(), "..", "..", "public", "og", safeSlug),
  ];
  for (const dir of candidateDirs) {
    try {
      const fullPath = path.join(/*turbopackIgnore: true*/ dir, "icon-512.png");
      if (fs.existsSync(/*turbopackIgnore: true*/ fullPath)) {
        const buf = fs.readFileSync(/*turbopackIgnore: true*/ fullPath);
        if (buf.byteLength > 0) {
          const etag = `"${crypto.createHash("sha1").update(buf).digest("hex")}"`;
          const entry: StaticIconEntry = {
            body: new Uint8Array(buf),
            contentType: "image/png",
            etag,
          };
          setBoundedTenantIconCache(safeSlug, entry);
          return entry;
        }
      }
    } catch {
      // Try next candidate directory
    }
  }
  setBoundedTenantIconCache(safeSlug, null);
  return null;
}

function loadStaticRootIcon(route: string): StaticIconEntry | null {
  const cached = staticIconCache.get(route);
  if (cached) return cached;

  const spec = STATIC_ROOT_ICON_SPECS.find((item) => item.route === route);
  if (!spec) return null;

  const candidateDirs = [
    path.join(/*turbopackIgnore: true*/ process.cwd(), "public"),
    path.join(/*turbopackIgnore: true*/ process.cwd(), "..", "..", "public"),
  ];
  for (const dir of candidateDirs) {
    try {
      const fullPath = path.join(/*turbopackIgnore: true*/ dir, spec.file);
      if (fs.existsSync(/*turbopackIgnore: true*/ fullPath)) {
        const buf = fs.readFileSync(/*turbopackIgnore: true*/ fullPath);
        if (buf.byteLength > 0) {
          const etag = `"${crypto.createHash("sha1").update(buf).digest("hex")}"`;
          const entry: StaticIconEntry = {
            body: new Uint8Array(buf),
            contentType: spec.contentType,
            etag,
          };
          staticIconCache.set(route, entry);
          return entry;
        }
      }
    } catch {
      // Try next candidate directory
    }
  }
  return null;
}

for (const spec of STATIC_ROOT_ICON_SPECS) {
  loadStaticRootIcon(spec.route);
}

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
  if (request.method === "GET" || request.method === "HEAD") {
    const iconEntry = loadStaticRootIcon(pathname);
    if (iconEntry) {
      const forwardedHost = request.headers.get("x-forwarded-host");
      const hostHeader = request.headers.get("host");
      const iconSlug =
        resolveActiveCustomDomainSlugSync(forwardedHost) ||
        resolveActiveCustomDomainSlugSync(hostHeader) ||
        resolveMarketplaceHostInfo(forwardedHost).tenantSlug ||
        resolveMarketplaceHostInfo(hostHeader).tenantSlug ||
        extractSubdomainSlugFromHost(forwardedHost) ||
        extractSubdomainSlugFromHost(hostHeader);
      const tenantOverride =
        iconSlug && (pathname === "/apple-touch-icon.png" || pathname === "/favicon-32x32.png" || pathname === "/favicon-16x16.png")
          ? loadTenantStaticIcon(iconSlug)
          : null;
      const effectiveIcon = tenantOverride || iconEntry;
      const cacheHeaders = {
        ETag: effectiveIcon.etag,
        "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
        Vary: "Host, X-Forwarded-Host",
      };
      if (request.headers.get("if-none-match") === effectiveIcon.etag) {
        return new NextResponse(null, { status: 304, headers: cacheHeaders });
      }
      return new NextResponse(request.method === "HEAD" ? null : Buffer.from(effectiveIcon.body), {
        status: 200,
        headers: {
          "Content-Type": effectiveIcon.contentType,
          "Content-Length": String(effectiveIcon.body.byteLength),
          ...cacheHeaders,
        },
      });
    }
  }

  const isApiRoute = pathname.startsWith("/api/");

  // Isolated platform admin portal host: only admin/auth surfaces are served; tenant workspaces,
  // client portals and public tenant APIs are not reachable from this hostname.
  if (isAdminPortalRequestHeaders(request.headers)) {
    if (pathname === "/") {
      return NextResponse.redirect(new URL("/control-panel", request.url));
    }
    if (!isAdminPortalPathAllowed(pathname)) {
      return new NextResponse(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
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
    resolveActiveCustomDomainSlugSync(forwardedHost) ||
    resolveActiveCustomDomainSlugSync(hostHeader);
  const marketHostInfo = resolveMarketplaceHostInfo(effectiveHost);
  const subSlug = marketHostInfo.isMarketplaceHost
    ? null
    : extractSubdomainSlugFromHost(forwardedHost) ||
      extractSubdomainSlugFromHost(hostHeader);
  const resolvedSlug = customDomainSlug || subSlug;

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

  const requestHeaders = new Headers(request.headers);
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
