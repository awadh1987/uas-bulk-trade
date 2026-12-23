import {
  isAdminPortalPathAllowed,
  isAdminPortalRequestHeaders,
} from "@/lib/licensing/adminPortalHost";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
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
const tenantIconCache = new Map<string, StaticIconEntry | null>();

function loadTenantStaticIcon(slug: string): StaticIconEntry | null {
  const safeSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
  if (!safeSlug || safeSlug === "default") return null;
  if (tenantIconCache.has(safeSlug)) return tenantIconCache.get(safeSlug) ?? null;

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
          tenantIconCache.set(safeSlug, entry);
          return entry;
        }
      }
    } catch {
      // Try next candidate directory
    }
  }
  tenantIconCache.set(safeSlug, null);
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

  const corsHeaders = isApiRoute ? buildCorsHeaders(request.headers.get("origin")) : {};
  const forwardedHost = request.headers.get("x-forwarded-host");
  const hostHeader = request.headers.get("host");
  const effectiveHost = forwardedHost || hostHeader;
  const customDomainSlug =
    resolveActiveCustomDomainSlugSync(forwardedHost) ||
    resolveActiveCustomDomainSlugSync(hostHeader);
  const subSlug =
    extractSubdomainSlugFromHost(forwardedHost) ||
    extractSubdomainSlugFromHost(hostHeader);
  const resolvedSlug = customDomainSlug || subSlug;

  if (isApiRoute && request.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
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
    !resolvedSlug && isApexCloudHost(effectiveHost);
  const shouldEnforceApexDefault =
    onApexWithoutSubdomain && !isApiRoute && !explicitQuerySlug;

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
