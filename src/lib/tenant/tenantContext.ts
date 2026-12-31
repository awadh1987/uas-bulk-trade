import { AsyncLocalStorage } from "node:async_hooks";
import type { PrismaClient } from "@prisma/client";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  extractSubdomainSlugFromHost,
  resolveMarketplaceHostInfo,
  validateTenantSlug,
} from "./tenantSlug";
import {
  isUnboundExternalCustomHost,
  resolveActiveCustomDomainSlugAsync,
  resolveActiveCustomDomainSlugSync,
} from "./customDomainService";
import { extractSessionTokenFromRequest } from "@/lib/authSession";

export interface TenantContext {
  tenantId: string;
  slug?: string;
  companyName?: string;
  prisma: PrismaClient;
}

export type TenantResolutionSource =
  | "custom_domain"
  | "subdomain"
  | "header"
  | "session"
  | "query"
  | "body"
  | "default";

export interface TenantResolutionResult {
  tenantId: string;
  slug: string | null;
  source: TenantResolutionSource;
}

const tenantStorage = new AsyncLocalStorage<TenantContext>();

/**
 * Normalizes a raw tenant identifier into a clean, safe slug.
 * Examples:
 * - "مؤسسة القات للتجارة" -> "al_qat" or sanitized hash
 * - "Company 123" -> "company_123"
 * - "ahmed.awadh@qat.world" -> "qat_world"
 * - "" / null / undefined -> "default"
 */
export function normalizeTenantId(raw?: string | null): string {
  if (!raw) return "default";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "default") return "default";

  // If email passed as tenant, extract domain part
  let candidate = trimmed;
  if (candidate.includes("@")) {
    candidate = candidate.split("@")[1] || candidate;
  }

  // Convert Arabic/Unicode or special chars into clean safe ASCII-alphanumeric + underscore
  const slug = candidate
    .replace(/[.\s\-/]+/g, "_")
    .replace(/[^a-z0-9_\u0600-\u06FF]/gi, "")
    .replace(/_+/g, "_")
    .slice(0, 48);

  return slug || "default";
}

/**
 * Deterministic tenant resolution following exact priority order:
 * 1. Subdomain `<slug>.qat.world` from `X-Forwarded-Host` / `Host` / URL
 * 2. Explicit `x-uas-tenant-id` (or alias) header
 * 3. Authenticated session/token tenant binding (`x-uas-session-tenant`, `uas_tenant_id` cookie)
 * 4. Query param / body fallback
 * 5. `"default"`
 */
export function extractTenantResolutionFromRequest(
  req?: NextRequest | Request,
  body?: Record<string, unknown>
): TenantResolutionResult {
  if (req) {
    const headers = req.headers;

    // 1. Active Custom Domain or Subdomain from X-Forwarded-Host / Host / request URL
    const forwardedHost = headers.get("x-forwarded-host");
    const hostHeader = headers.get("host");
    let urlHost = "";
    try {
      urlHost = new URL(req.url, "http://localhost").host;
    } catch {
      urlHost = "";
    }
    const effectiveHost = forwardedHost || hostHeader || urlHost;

    const customDomainSlug =
      resolveActiveCustomDomainSlugSync(forwardedHost) ||
      resolveActiveCustomDomainSlugSync(hostHeader) ||
      resolveActiveCustomDomainSlugSync(urlHost);
    if (customDomainSlug) {
      return {
        tenantId: normalizeTenantId(customDomainSlug),
        slug: customDomainSlug,
        source: "custom_domain",
      };
    }

    const subSlug =
      extractSubdomainSlugFromHost(forwardedHost) ||
      extractSubdomainSlugFromHost(hostHeader) ||
      extractSubdomainSlugFromHost(urlHost);
    if (subSlug) {
      return {
        tenantId: normalizeTenantId(subSlug),
        slug: subSlug,
        source: "subdomain",
      };
    }

    const marketTenantSlug =
      resolveMarketplaceHostInfo(forwardedHost).tenantSlug ||
      resolveMarketplaceHostInfo(hostHeader).tenantSlug ||
      resolveMarketplaceHostInfo(urlHost).tenantSlug;
    if (marketTenantSlug) {
      return {
        tenantId: normalizeTenantId(marketTenantSlug),
        slug: marketTenantSlug,
        source: "subdomain",
      };
    }

    if (isUnboundExternalCustomHost(effectiveHost)) {
      return { tenantId: "default", slug: null, source: "default" };
    }

    // 2. Explicit x-uas-tenant-id / alias header (Desktop / Mobile / API / LAN clients).
    // Note: if an unauthenticated request carries a stale "default" header alongside an explicit
    // ?slug= query parameter (e.g. root web deep link /portal?slug=aljabri), allow the query
    // parameter to resolve the tenant; whenever a verified session exists or no query override is
    // present, the explicit header always takes Priority 2 precedence so cross-tenant spoofing fails closed.
    const verifiedSession = extractSessionTokenFromRequest(req);
    const headerTenant =
      headers.get("x-uas-tenant-id") ||
      headers.get("x-tenant-id") ||
      headers.get("x-uas-company-id") ||
      headers.get("x-uas-company") ||
      headers.get("x-uas-resolved-tenant");
    if (headerTenant) {
      let hasExplicitQuerySlug = false;
      if (normalizeTenantId(headerTenant) === "default" && !verifiedSession.payload?.tid) {
        try {
          const u = new URL(req.url, "http://localhost");
          hasExplicitQuerySlug = Boolean(
            u.searchParams.get("slug") ||
            u.searchParams.get("tenantId") ||
            u.searchParams.get("tenant") ||
            u.searchParams.get("company")
          );
        } catch {
          hasExplicitQuerySlug = false;
        }
      }
      if (!hasExplicitQuerySlug) {
        const slugCheck = validateTenantSlug(headerTenant);
        return {
          tenantId: normalizeTenantId(headerTenant),
          slug: slugCheck.valid ? slugCheck.normalized : null,
          source: "header",
        };
      }
    }

    // 3. Authenticated session/token tenant binding
    if (verifiedSession.payload?.tid && verifiedSession.payload.tid !== "default") {
      const slugCheck = validateTenantSlug(verifiedSession.payload.tid);
      return {
        tenantId: normalizeTenantId(verifiedSession.payload.tid),
        slug: slugCheck.valid ? slugCheck.normalized : null,
        source: "session",
      };
    }

    const sessionHeader = headers.get("x-uas-session-tenant");
    if (sessionHeader && sessionHeader.trim()) {
      const slugCheck = validateTenantSlug(sessionHeader);
      return {
        tenantId: normalizeTenantId(sessionHeader),
        slug: slugCheck.valid ? slugCheck.normalized : null,
        source: "session",
      };
    }

    if ("cookies" in req && typeof req.cookies?.get === "function") {
      const cookieTenant = req.cookies.get("uas_tenant_id")?.value;
      if (cookieTenant) {
        const slugCheck = validateTenantSlug(cookieTenant);
        return {
          tenantId: normalizeTenantId(cookieTenant),
          slug: slugCheck.valid ? slugCheck.normalized : null,
          source: "session",
        };
      }
    }

    // 4a. Query parameter fallback
    try {
      const url = new URL(req.url, "http://localhost");
      const queryTenant =
        url.searchParams.get("slug") ||
        url.searchParams.get("tenantId") ||
        url.searchParams.get("tenant") ||
        url.searchParams.get("company");
      if (queryTenant) {
        const slugCheck = validateTenantSlug(queryTenant);
        return {
          tenantId: normalizeTenantId(queryTenant),
          slug: slugCheck.valid ? slugCheck.normalized : null,
          source: "query",
        };
      }
    } catch {
      // Ignore URL parse error
    }
  }

  // 4b. Body fallback
  if (body) {
    const bodyTenant =
      body.tenantId ||
      body.tenant ||
      body.companyId ||
      body.companyName;
    if (typeof bodyTenant === "string" && bodyTenant.trim()) {
      const slugCheck = validateTenantSlug(bodyTenant);
      return {
        tenantId: normalizeTenantId(bodyTenant),
        slug: slugCheck.valid ? slugCheck.normalized : null,
        source: "body",
      };
    }
  }

  return { tenantId: "default", slug: null, source: "default" };
}

/**
 * Extracts tenant identifier from NextRequest headers, query params, cookies or body.
 */
export function extractTenantIdFromRequest(
  req?: NextRequest | Request,
  body?: Record<string, unknown>
): string {
  return extractTenantResolutionFromRequest(req, body).tenantId;
}

/**
 * Retrieves the active tenant context from AsyncLocalStorage.
 */
export function getTenantContext(): TenantContext | undefined {
  return tenantStorage.getStore();
}

/**
 * Returns the currently active tenant ID (defaults to "default").
 */
export function getActiveTenantId(): string {
  return tenantStorage.getStore()?.tenantId || "default";
}

export function getActiveTenantSlug(): string {
  const ctx = tenantStorage.getStore();
  if (ctx?.slug) return ctx.slug.trim().toLowerCase();
  const tid = ctx?.tenantId || "default";
  if (tid === "default") return "default";
  return tid.replace(/_/g, "-");
}

/**
 * Executes an async callback within an explicit TenantContext.
 */
export function runWithTenantContext<T>(
  context: TenantContext,
  fn: () => Promise<T>
): Promise<T> {
  return tenantStorage.run(context, fn);
}

/**
 * Executes an async callback with the resolved PrismaClient for a given tenant ID.
 */
export async function runWithTenant<T>(
  tenantId: string | null | undefined,
  fn: () => Promise<T>
): Promise<T> {
  const normTenant = normalizeTenantId(tenantId);
  const [{ getTenantPrisma }, { getTenantMetadata, findTenantBySlug, resolveTenantBySlugAsync }] = await Promise.all([
    import("./tenantDbManager"),
    import("./tenantRegistry"),
  ]);
  let meta = getTenantMetadata(normTenant) || findTenantBySlug(tenantId);
  if (!meta && normTenant !== "default") {
    meta = await resolveTenantBySlugAsync(String(tenantId || normTenant)).catch(() => null);
  }
  const tenantPrisma = await getTenantPrisma(normTenant);

  const context: TenantContext = {
    tenantId: normTenant,
    slug: meta?.slug || (normTenant === "default" ? "default" : normTenant.replace(/_/g, "-")),
    companyName: meta?.companyName,
    prisma: tenantPrisma,
  };

  return tenantStorage.run(context, fn);
}

function canProvisionOrActivateUnregisteredTenant(pathname: string): boolean {
  return (
    pathname.startsWith("/api/licensing/activate") ||
    pathname.startsWith("/api/licensing/verify-key") ||
    pathname.startsWith("/api/tenants/provision") ||
    pathname.startsWith("/api/control-panel/") ||
    pathname.startsWith("/api/superadmin/") ||
    pathname.startsWith("/api/public/payments/webhook")
  );
}

function isUnregisteredReservedPlatformSubdomain(rawHost?: string | null): boolean {
  const clean = (rawHost || "").split(",")[0].trim().toLowerCase().split(":")[0];
  if (!clean) return false;
  for (const root of ["trading-ye.online", "qat.world"]) {
    if (
      clean === root ||
      clean === `www.${root}` ||
      clean === `adminportal.${root}`
    ) {
      return false;
    }
    if (clean.endsWith(`.${root}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Higher-order helper for Next.js App Router route handlers.
 * Automatically resolves tenant from request, sets TenantContext in AsyncLocalStorage,
 * enforces per-tenant device access governance (`403 DEVICE_REVOKED` / `DEVICE_LOCKED`),
 * and sets `x-uas-tenant-id` / `x-uas-tenant-slug` in response headers.
 */
export function withTenantRoute<Args extends unknown[]>(
  handler: (req: NextRequest, ...args: Args) => Promise<NextResponse>
): (req: NextRequest, ...args: Args) => Promise<NextResponse> {
  return async (req: NextRequest, ...args: Args): Promise<NextResponse> => {
    let pathname = "";
    try {
      pathname = req.nextUrl?.pathname || new URL(req.url, "http://localhost").pathname;
    } catch {
      pathname = "";
    }

    const effectiveHost =
      req.headers.get("x-forwarded-host") ||
      req.headers.get("host") ||
      (() => {
        try {
          return new URL(req.url, "http://localhost").host;
        } catch {
          return "";
        }
      })();
    const extractedSubSlug = extractSubdomainSlugFromHost(effectiveHost);
    if (!extractedSubSlug && isUnboundExternalCustomHost(effectiveHost)) {
      const asyncCustomSlug = await resolveActiveCustomDomainSlugAsync(effectiveHost);
      if (!asyncCustomSlug) {
        return NextResponse.json(
          {
            success: false,
            code: "CUSTOM_DOMAIN_NOT_ACTIVE",
            error: "Domain is not bound to an active tenant workspace",
          },
          {
            status: 404,
            headers: {
              "Cache-Control": "no-store",
              Vary: "Host, X-Forwarded-Host",
            },
          }
        );
      }
    }

    const marketSubSlug = resolveMarketplaceHostInfo(effectiveHost).tenantSlug;
    if (
      !extractedSubSlug &&
      !marketSubSlug &&
      isUnregisteredReservedPlatformSubdomain(effectiveHost) &&
      !canProvisionOrActivateUnregisteredTenant(pathname)
    ) {
      return NextResponse.json(
        {
          success: false,
          code: "TENANT_NOT_FOUND",
          error: "Registered tenant workspace not found",
        },
        {
          status: 404,
          headers: {
            "Cache-Control": "no-store",
            Vary: "Host, X-Forwarded-Host",
          },
        }
      );
    }

    const resolution = extractTenantResolutionFromRequest(req);
    const tenantId = resolution.tenantId;

    if (tenantId !== "default" && !canProvisionOrActivateUnregisteredTenant(pathname)) {
      const { findTenantBySlug, getTenantMetadata, resolveTenantBySlugAsync } = await import(
        "./tenantRegistry"
      );
      const registeredMeta =
        getTenantMetadata(tenantId) ||
        (resolution.slug ? findTenantBySlug(resolution.slug) : null) ||
        (await resolveTenantBySlugAsync(resolution.slug || tenantId).catch(() => null));
      if (!registeredMeta) {
        return NextResponse.json(
          {
            success: false,
            code: "TENANT_NOT_FOUND",
            error:
              "لم يتم العثور على مساحة منشأة مسجلة لهذا النطاق / Registered tenant workspace not found",
          },
          {
            status: 404,
            headers: {
              "Cache-Control": "no-store",
              Vary: "Host, X-Forwarded-Host",
            },
          }
        );
      }
    }

    return runWithTenant(resolution.slug || tenantId, async () => {
      const deviceId = (req.headers.get("x-uas-device-id") || "").trim();
      if (deviceId) {
        const isExempt =
          pathname.startsWith("/api/public/") ||
          pathname.startsWith("/api/auth/logout") ||
          pathname.startsWith("/api/devices") ||
          pathname.startsWith("/api/licensing/") ||
          pathname.startsWith("/api/control-panel/") ||
          pathname.startsWith("/api/superadmin/");
        if (!isExempt) {
          try {
            const ctx = getTenantContext();
            const device = await ctx?.prisma.tenantDevice.findUnique({
              where: { deviceId },
              select: { status: true },
            });
            if (device?.status === "REVOKED") {
              return NextResponse.json(
                {
                  error:
                    "تم إلغاء صلاحية هذا الجهاز من قبل مسؤول المنشأة / This device has been revoked by tenant administrator.",
                  code: "DEVICE_REVOKED",
                  clearCredentials: true,
                },
                {
                  status: 403,
                  headers: {
                    "x-uas-tenant-id": tenantId,
                    ...(resolution.slug ? { "x-uas-tenant-slug": resolution.slug } : {}),
                  },
                }
              );
            }
            if (device?.status === "SUSPENDED") {
              return NextResponse.json(
                {
                  error:
                    "تم إيقاف/قفل هذا الجهاز مؤقتاً من قبل مسؤول المنشأة / This device is suspended by tenant administrator.",
                  code: "DEVICE_LOCKED",
                },
                {
                  status: 403,
                  headers: {
                    "x-uas-tenant-id": tenantId,
                    ...(resolution.slug ? { "x-uas-tenant-slug": resolution.slug } : {}),
                  },
                }
              );
            }
          } catch {
            // Do not break requests if TenantDevice table is unavailable during early bootstrap
          }
        }
      }

      const isExemptForTenantStatus =
        pathname.startsWith("/api/public/") ||
        pathname.startsWith("/api/auth/logout") ||
        pathname.startsWith("/api/licensing/") ||
        pathname.startsWith("/api/control-panel/") ||
        pathname.startsWith("/api/superadmin/");

      if (tenantId !== "default" && !isExemptForTenantStatus) {
        try {
          const [{ getTenantMetadata }, { evaluateLicenseGovernance }] = await Promise.all([
            import("./tenantRegistry"),
            import("@/lib/controlPanel/governanceStore"),
          ]);
          const meta = getTenantMetadata(tenantId);
          const gov = evaluateLicenseGovernance({
            slug: meta?.slug || tenantId,
            licenseId: meta?.licenseId || null,
            registryStatus: meta?.status || null,
          });
          if (!gov.allowed && (gov.status === "SUSPENDED" || gov.status === "REVOKED")) {
            return NextResponse.json(
              {
                error: gov.error,
                code: gov.code || `TENANT_${gov.status}`,
                status: gov.status,
              },
              {
                status: 403,
                headers: {
                  "x-uas-tenant-id": tenantId,
                  ...(resolution.slug ? { "x-uas-tenant-slug": resolution.slug } : {}),
                },
              }
            );
          }
        } catch {
          // Non-fatal fallback
        }
      }

      const res = await handler(req, ...args);
      try {
        res.headers.set("x-uas-tenant-id", tenantId);
        if (resolution.slug) {
          res.headers.set("x-uas-tenant-slug", resolution.slug);
        }
      } catch {
        // Response may be immutable in some contexts
      }
      return res;
    });
  };
}
