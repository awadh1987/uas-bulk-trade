import { NextRequest } from "next/server";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  extractSubdomainSlugFromHost,
  extractTenantResolutionFromRequest,
  findTenantBySlug,
  getTenantMetadata,
  isInfraDnsHostSlug,
  isReservedOrInfraTenantSlug,
  isUnboundExternalCustomHost,
  resolveActiveCustomDomainSlugAsync,
  resolveMarketplaceHostInfo,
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

function isNonApexPlatformSubdomain(rawHost?: string | null): {
  isSubdomain: boolean;
  leadingLabel: string;
} {
  const clean = (rawHost || "").split(",")[0].trim().toLowerCase().split(":")[0];
  if (!clean) return { isSubdomain: false, leadingLabel: "" };
  for (const root of ["trading-ye.online", "qat.world"]) {
    if (clean === root || clean === `www.${root}`) {
      return { isSubdomain: false, leadingLabel: "" };
    }
    if (clean.endsWith(`.${root}`)) {
      const sub = clean.slice(0, -(root.length + 1));
      return { isSubdomain: true, leadingLabel: sub.split(".")[0] || sub };
    }
  }
  return { isSubdomain: false, leadingLabel: "" };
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
  const marketHostTenant =
    resolveMarketplaceHostInfo(req.headers.get("x-forwarded-host")).tenantSlug ||
    resolveMarketplaceHostInfo(req.headers.get("host")).tenantSlug ||
    resolveMarketplaceHostInfo(new URL(req.url, "http://localhost").host).tenantSlug;
  const hostSubSlug =
    extractSubdomainSlugFromHost(req.headers.get("x-forwarded-host")) ||
    extractSubdomainSlugFromHost(req.headers.get("host")) ||
    extractSubdomainSlugFromHost(new URL(req.url, "http://localhost").host) ||
    marketHostTenant;
  const customDomainSlug = hostSubSlug
    ? null
    : await resolveActiveCustomDomainSlugAsync(rawHost);

  const url = new URL(req.url, "http://localhost");
  const explicitQuerySlug = (url.searchParams.get("slug") || "").trim().toLowerCase();

  if (customDomainSlug) {
    const matched =
      (await resolveTenantBySlugAsync(customDomainSlug)) || findTenantBySlug(customDomainSlug);
    if (
      !matched ||
      matched.status !== "ACTIVE" ||
      isInfraDnsHostSlug(matched.slug) ||
      isReservedOrInfraTenantSlug(matched.slug)
    ) {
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

  if (hostSubSlug) {
    const matched =
      (await resolveTenantBySlugAsync(hostSubSlug)) || findTenantBySlug(hostSubSlug);
    if (
      !matched ||
      matched.status !== "ACTIVE" ||
      isInfraDnsHostSlug(matched.slug) ||
      isReservedOrInfraTenantSlug(matched.slug)
    ) {
      return {
        found: false,
        tenantId: "default",
        resolvedSlug: hostSubSlug,
        resolutionSource: "subdomain",
        explicitQuerySlug: hostSubSlug,
      };
    }
    return {
      found: true,
      tenantId: matched.tenantId,
      resolvedSlug: matched.slug || hostSubSlug,
      resolutionSource: "subdomain",
      explicitQuerySlug,
    };
  }

  const nonApexSub = isNonApexPlatformSubdomain(rawHost);
  if (nonApexSub.isSubdomain) {
    return {
      found: false,
      tenantId: "default",
      resolvedSlug: null,
      resolutionSource: "subdomain",
      explicitQuerySlug: nonApexSub.leadingLabel,
    };
  }

  if (!explicitQuerySlug && isApexCloudRootHost(req)) {
    return {
      found: true,
      tenantId: "default",
      resolvedSlug: null,
      resolutionSource: "default",
      explicitQuerySlug: "",
    };
  }

  if (explicitQuerySlug) {
    if (explicitQuerySlug === "default") {
      return {
        found: true,
        tenantId: "default",
        resolvedSlug: null,
        resolutionSource: "query",
        explicitQuerySlug,
      };
    }

    if (isInfraDnsHostSlug(explicitQuerySlug) || isReservedOrInfraTenantSlug(explicitQuerySlug)) {
      return {
        found: false,
        tenantId: "default",
        resolvedSlug: explicitQuerySlug,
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
  if (resolution.tenantId === "default") {
    return {
      found: true,
      tenantId: "default",
      resolvedSlug: null,
      resolutionSource: resolution.source,
      explicitQuerySlug,
    };
  }

  const meta =
    (resolution.slug ? await resolveTenantBySlugAsync(resolution.slug) : null) ||
    (await resolveTenantBySlugAsync(resolution.tenantId)) ||
    getTenantMetadata(resolution.tenantId);
  if (
    !meta ||
    meta.status !== "ACTIVE" ||
    isInfraDnsHostSlug(meta.slug) ||
    isReservedOrInfraTenantSlug(meta.slug)
  ) {
    return {
      found: false,
      tenantId: "default",
      resolvedSlug: resolution.slug,
      resolutionSource: resolution.source,
      explicitQuerySlug: explicitQuerySlug || resolution.slug || resolution.tenantId,
    };
  }
  return {
    found: true,
    tenantId: meta.tenantId,
    resolvedSlug:
      resolution.slug || (meta.slug && meta.slug !== "default" ? meta.slug : null),
    resolutionSource: resolution.source,
    explicitQuerySlug,
  };
}
