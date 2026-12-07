import { NextRequest } from "next/server";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  extractSubdomainSlugFromHost,
  extractTenantResolutionFromRequest,
  findTenantBySlug,
  getTenantMetadata,
  isUnboundExternalCustomHost,
  resolveActiveCustomDomainSlugAsync,
  resolveTenantBySlugAsync,
  syncTenantRegistryWithDb,
} from "@/lib/tenant";

export interface PublicTenantLookupResult {
  found: boolean;
  tenantId: string;
  resolvedSlug: string | null;
  resolutionSource: string;
  explicitQuerySlug: string;
}

export function isApexCloudRootHost(req: NextRequest | Request): boolean {
  const candidates = [
    req.headers.get("x-forwarded-host"),
    req.headers.get("host"),
  ];
  try {
    candidates.push(new URL(req.url, "http://localhost").host);
  } catch {
    // Ignore URL parse error
  }
  for (const raw of candidates) {
    const clean = (raw || "").split(",")[0].trim().toLowerCase().split(":")[0];
    if (
      clean === "trading-ye.online" ||
      clean === "www.trading-ye.online" ||
      clean === "qat.world" ||
      clean === "www.qat.world"
    ) {
      return true;
    }
  }
  return false;
}

export async function resolvePublicTenantFromRequest(
  req: NextRequest
): Promise<PublicTenantLookupResult> {
  if (isSqliteRuntime()) {
    await ensureSqliteDatabaseReady();
  } else {
    await syncTenantRegistryWithDb().catch(() => { });
  }

  const rawHost =
    req.headers.get("x-forwarded-host") ||
    req.headers.get("host") ||
    new URL(req.url, "http://localhost").host;
  const hostSubSlug =
    extractSubdomainSlugFromHost(req.headers.get("x-forwarded-host")) ||
    extractSubdomainSlugFromHost(req.headers.get("host")) ||
    extractSubdomainSlugFromHost(new URL(req.url, "http://localhost").host);
  const customDomainSlug = hostSubSlug
    ? null
    : await resolveActiveCustomDomainSlugAsync(rawHost);

  const url = new URL(req.url, "http://localhost");
  const explicitQuerySlug = (url.searchParams.get("slug") || "").trim().toLowerCase();

  if (customDomainSlug) {
    const matched =
      (await resolveTenantBySlugAsync(customDomainSlug)) || findTenantBySlug(customDomainSlug);
    if (!matched || matched.status !== "ACTIVE") {
      return {
        found: false,
        tenantId: "default",
        resolvedSlug: null,
        resolutionSource: "custom_domain",
        explicitQuerySlug,
      };
    }
    return {
      found: true,
      tenantId: matched.tenantId,
      resolvedSlug: matched.slug || customDomainSlug,
      resolutionSource: "custom_domain",
      explicitQuerySlug,
    };
  }

  if (!hostSubSlug && isUnboundExternalCustomHost(rawHost)) {
    return {
      found: false,
      tenantId: "default",
      resolvedSlug: null,
      resolutionSource: "custom_domain",
      explicitQuerySlug,
    };
  }

  if (!hostSubSlug && !explicitQuerySlug && isApexCloudRootHost(req)) {
    return {
      found: true,
      tenantId: "default",
      resolvedSlug: null,
      resolutionSource: "default",
      explicitQuerySlug: "",
    };
  }

  if (!hostSubSlug && explicitQuerySlug) {
    if (explicitQuerySlug === "default") {
      return {
        found: true,
        tenantId: "default",
        resolvedSlug: null,
        resolutionSource: "query",
        explicitQuerySlug,
      };
    }

    const matched = (await resolveTenantBySlugAsync(explicitQuerySlug)) || findTenantBySlug(explicitQuerySlug);
    if (!matched || matched.status !== "ACTIVE") {
      return {
        found: false,
        tenantId: "default",
        resolvedSlug: explicitQuerySlug,
        resolutionSource: "query",
        explicitQuerySlug,
      };
    }

    return {
      found: true,
      tenantId: matched.tenantId,
      resolvedSlug: matched.slug || explicitQuerySlug,
      resolutionSource: "query",
      explicitQuerySlug,
    };
  }

  const resolution = extractTenantResolutionFromRequest(req);
  const meta =
    (resolution.slug ? await resolveTenantBySlugAsync(resolution.slug) : null) ||
    getTenantMetadata(resolution.tenantId);
  return {
    found: true,
    tenantId: meta?.tenantId || resolution.tenantId,
    resolvedSlug:
      resolution.slug || (meta?.slug && meta.slug !== "default" ? meta.slug : null),
    resolutionSource: resolution.source,
    explicitQuerySlug,
  };
}
