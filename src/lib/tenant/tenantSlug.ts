/**
 * Backward-compatible re-export of Edge-safe host, slug, and marketplace routing helpers.
 * All pure implementations live in `./edgeHostRouting`.
 */
export {
  AUTH_COOKIE_NAMES,
  DEFAULT_ROOT_DOMAIN,
  INFRA_DNS_HOST_SLUGS,
  RESERVED_TENANT_SLUGS,
  SESSION_COOKIE_NAME,
  TENANT_SLUG_REGEX,
  buildMarketplaceHubUrl,
  buildTenantMarketplaceUrl,
  buildTenantWorkspaceUrl,
  extractCleanHostname,
  extractSubdomainSlugFromHost,
  generateTenantSlug,
  getActiveCustomDomainSlugFromMemory,
  getConfiguredPlatformRootDomains,
  isApexCloudHost,
  isInfraDnsHostSlug,
  isReservedOrInfraTenantSlug,
  isUnboundExternalCustomHost,
  normalizeAndValidateCustomDomain,
  readUnverifiedSessionTenantFromCookie,
  resolveMarketplaceHostInfo,
  transliterateArabicToAscii,
  validateTenantSlug,
} from "./edgeHostRouting";
