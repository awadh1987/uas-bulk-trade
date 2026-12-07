import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import dnsPromises from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import type { Prisma, TenantCustomDomain } from "@prisma/client";
import { normalizeHostname } from "@/lib/licensing/adminPortalHost";
import { getDynamicDataDirectory, getTenantMetadata, resolveTenantBySlugAsync } from "./tenantRegistry";
import { extractSubdomainSlugFromHost, validateTenantSlug } from "./tenantSlug";

export type CustomDomainStatus =
  | "PENDING_DNS"
  | "VERIFIED"
  | "ACTIVE"
  | "SUSPENDED"
  | "FAILED";

export type CustomDomainSslStatus =
  | "PENDING"
  | "ISSUED"
  | "RENEWAL_DUE"
  | "ERROR";

export interface CustomDomainDnsInstructions {
  cnameHost: string;
  cnameTarget: string;
  aRecordHost: string;
  aRecordIp: string;
  txtHost: string;
  txtValue: string;
  serverIp: string;
}

export interface CustomDomainDnsVerificationReport {
  verified: boolean;
  txtMatched: boolean;
  cnameMatched: boolean;
  aMatched: boolean;
  observedTxt: string[];
  observedCname: string[];
  observedA: string[];
  reasonAr: string;
  reasonEn: string;
}

export interface CustomDomainDnsResolver {
  resolveTxt(hostname: string): Promise<string[][]>;
  resolveCname(hostname: string): Promise<string[]>;
  resolve4(hostname: string): Promise<string[]>;
}

export interface CustomDomainProvisionerHooks {
  testNginxConfig(): Promise<void> | void;
  reloadNginx(): Promise<void> | void;
  certFilesExist?(domain: string): Promise<boolean> | boolean;
  runCertbot?(domain: string): Promise<void> | void;
}

export interface CachedCustomDomainEntry {
  domain: string;
  tenantSlug: string;
  status: string;
  sslStatus: string;
  isPrimary: boolean;
  updatedAt: string;
}

export const TXT_VERIFY_PREFIX = "_uas-verify";

const STRICT_FQDN_REGEX =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const RESERVED_PLATFORM_DOMAINS = new Set<string>([
  "trading-ye.online",
  "www.trading-ye.online",
  "adminportal.trading-ye.online",
  "tenants.trading-ye.online",
  "qat.world",
  "www.qat.world",
  "events-ye.services",
  "www.events-ye.services",
  "localhost",
  "example.com",
  "example.org",
  "example.net",
  "invalid",
  "local",
]);

const RESERVED_SUFFIXES = [
  ".trading-ye.online",
  ".qat.world",
  ".events-ye.services",
  ".localhost",
  ".local",
  ".internal",
  ".arpa",
  ".localdomain",
];

let customDnsResolverOverride: CustomDomainDnsResolver | null = null;
let customProvisionerOverride: CustomDomainProvisionerHooks | null = null;

const domainCache = new Map<string, CachedCustomDomainEntry>();
let domainCacheLoadedAtMs = 0;
let domainCacheFileLoaded = "";
let centralDomainsSyncedOnce = false;

export function getDefaultCnameTarget(): string {
  const configured = String(process.env.CUSTOM_DOMAIN_CNAME_TARGET || "").trim().toLowerCase();
  return configured || "tenants.trading-ye.online";
}

export function getDefaultServerIp(): string {
  const configured = String(process.env.CUSTOM_DOMAIN_SERVER_IP || "").trim();
  return configured || "199.247.0.53";
}

export function extractCleanHostname(rawHost?: string | null): string {
  const clean = normalizeHostname(rawHost).replace(/\.+$/, "");
  return clean;
}

function getConfiguredPlatformRootDomains(): string[] {
  const roots = new Set<string>(["trading-ye.online", "qat.world", "events-ye.services"]);
  for (const raw of [
    process.env.APP_DOMAIN,
    process.env.NEXT_PUBLIC_APP_DOMAIN,
    process.env.UAS_ROOT_DOMAIN,
  ]) {
    const clean = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0]
      ?.split(":")[0]
      ?.replace(/^www\./, "")
      ?.replace(/\.+$/, "");
    if (clean && clean !== "localhost" && clean.includes(".")) {
      roots.add(clean);
    }
  }
  return Array.from(roots);
}

/**
 * Normalizes and strictly validates a tenant-claimed external custom domain.
 * Rejects URL schemes, paths, ports, IP literals, Nginx-unsafe characters, localhost,
 * platform apex domains (`trading-ye.online`, `qat.world`), and any platform subdomains.
 */
export function normalizeAndValidateCustomDomain(rawDomain?: string | null): {
  valid: boolean;
  domain: string;
  error?: string;
} {
  const trimmed = String(rawDomain || "").trim().toLowerCase().replace(/\.+$/, "");
  if (!trimmed) {
    return {
      valid: false,
      domain: "",
      error: "اسم النطاق مطلوب / Custom domain is required",
    };
  }

  if (
    /[\s/\\:?#@"'`{};$<>!\r\n\t]/.test(trimmed) ||
    trimmed.includes("..")
  ) {
    return {
      valid: false,
      domain: "",
      error:
        "يرجى إدخال اسم نطاق صالح بدون بروتوكول أو منفذ أو مسار (مثال: erp.company.com) / Enter a bare FQDN without scheme, port, path, or special characters",
    };
  }

  // Block raw IPv4 addresses or IPv6 literals
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(trimmed) || trimmed.startsWith("[")) {
    return {
      valid: false,
      domain: "",
      error: "لا يمكن ربط عنوان IP كنطاق مخصص / IP addresses cannot be claimed as custom domains",
    };
  }

  if (!STRICT_FQDN_REGEX.test(trimmed)) {
    return {
      valid: false,
      domain: "",
      error:
        "صيغة النطاق غير صالحة؛ يجب أن يكون نطاقاً كاملاً من أحرف إنجليزية صغيرة (مثل erp.example.com) / Invalid FQDN syntax",
    };
  }

  const dynamicRoots = getConfiguredPlatformRootDomains();
  if (
    RESERVED_PLATFORM_DOMAINS.has(trimmed) ||
    RESERVED_SUFFIXES.some((suf) => trimmed.endsWith(suf)) ||
    dynamicRoots.some((root) => trimmed === root || trimmed.endsWith(`.${root}`))
  ) {
    return {
      valid: false,
      domain: "",
      error:
        "لا يمكن حجز نطاقات المنصة أو النطاقات المحلية / Platform or reserved domains cannot be claimed",
    };
  }

  return { valid: true, domain: trimmed };
}

/**
 * Returns true when the incoming Host / X-Forwarded-Host is an external multi-label FQDN
 * (not localhost, not an IP, not single-label internal upstream, and not *.trading-ye.online / *.qat.world).
 */
export function isUnboundExternalCustomHost(rawHost?: string | null): boolean {
  const hostname = extractCleanHostname(rawHost);
  if (!hostname) return false;
  if (!hostname.includes(".")) return false;
  if (hostname.startsWith("[") || hostname.includes(":")) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return false;
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    return false;
  }
  const roots = getConfiguredPlatformRootDomains();
  for (const root of roots) {
    if (hostname === root || hostname.endsWith(`.${root}`)) {
      return false;
    }
  }
  return STRICT_FQDN_REGEX.test(hostname);
}

function getCustomDomainRegistryFilePath(): string {
  const dir = getDynamicDataDirectory();
  return path.resolve(/*turbopackIgnore: true*/ dir, "custom_domains_registry.json");
}

function getCacheTtlMs(): number {
  const raw = Number(process.env.UAS_CUSTOM_DOMAIN_CACHE_TTL_MS || 15_000);
  return Number.isFinite(raw) && raw >= 0 ? raw : 15_000;
}

function loadDomainCacheFromDiskIfNeeded(): void {
  const filePath = getCustomDomainRegistryFilePath();
  const ttl = getCacheTtlMs();
  const now = Date.now();
  if (
    domainCacheFileLoaded === filePath &&
    domainCacheLoadedAtMs > 0 &&
    (ttl === 0 ? false : now - domainCacheLoadedAtMs < ttl)
  ) {
    return;
  }

  domainCacheFileLoaded = filePath;
  domainCache.clear();
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
      const raw = fs.readFileSync(/*turbopackIgnore: true*/ filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (
            item &&
            typeof item === "object" &&
            typeof (item as CachedCustomDomainEntry).domain === "string" &&
            typeof (item as CachedCustomDomainEntry).tenantSlug === "string"
          ) {
            const entry = item as CachedCustomDomainEntry;
            domainCache.set(entry.domain.toLowerCase(), entry);
          }
        }
      }
    }
  } catch {
    // Non-fatal cache read fallback
  }
  domainCacheLoadedAtMs = now;
}

function saveDomainCacheToDisk(): void {
  const filePath = getCustomDomainRegistryFilePath();
  domainCacheFileLoaded = filePath;
  domainCacheLoadedAtMs = Date.now();
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
    }
    const entries = Array.from(domainCache.values());
    const serialized = JSON.stringify(entries, null, 2);
    fs.writeFileSync(/*turbopackIgnore: true*/ filePath, serialized, "utf8");
    const standaloneDir = path.join(/*turbopackIgnore: true*/ dir, ".next", "standalone");
    if (fs.existsSync(/*turbopackIgnore: true*/ standaloneDir)) {
      const mirrorPath = path.join(/*turbopackIgnore: true*/ standaloneDir, path.basename(filePath));
      if (path.resolve(mirrorPath) !== path.resolve(filePath)) {
        fs.writeFileSync(/*turbopackIgnore: true*/ mirrorPath, serialized, "utf8");
      }
    }
  } catch {
    // Non-fatal mirror write warning
  }
}

function upsertCacheEntry(row: {
  domain: string;
  tenantSlug: string;
  status: string;
  sslStatus: string;
  isPrimary: boolean;
  updatedAt?: Date | string;
}): void {
  loadDomainCacheFromDiskIfNeeded();
  const cleanDomain = row.domain.trim().toLowerCase();
  if (row.status === "ACTIVE") {
    domainCache.set(cleanDomain, {
      domain: cleanDomain,
      tenantSlug: row.tenantSlug.trim().toLowerCase(),
      status: row.status,
      sslStatus: row.sslStatus,
      isPrimary: Boolean(row.isPrimary),
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt.toISOString()
          : String(row.updatedAt || new Date().toISOString()),
    });
  } else {
    domainCache.delete(cleanDomain);
  }
  saveDomainCacheToDisk();
}

function removeCacheEntry(domain: string): void {
  loadDomainCacheFromDiskIfNeeded();
  domainCache.delete(domain.trim().toLowerCase());
  saveDomainCacheToDisk();
}

export function resetCustomDomainCacheForTests(): void {
  domainCache.clear();
  domainCacheLoadedAtMs = 0;
  domainCacheFileLoaded = "";
  centralDomainsSyncedOnce = false;
  customDnsResolverOverride = null;
  customProvisionerOverride = null;
}

/**
 * Synchronous active custom-domain resolution backed by the in-memory + disk-mirrored
 * custom domain cache (used in `proxy.ts` and `extractTenantResolutionFromRequest`).
 */
export function resolveActiveCustomDomainSlugSync(rawHost?: string | null): string | null {
  if (!isUnboundExternalCustomHost(rawHost)) return null;
  if (extractSubdomainSlugFromHost(rawHost)) return null;
  const hostname = extractCleanHostname(rawHost);
  if (!hostname) return null;

  loadDomainCacheFromDiskIfNeeded();
  const hit = domainCache.get(hostname);
  if (!hit || hit.status !== "ACTIVE" || !hit.tenantSlug) {
    return null;
  }

  const slugCheck = validateTenantSlug(hit.tenantSlug);
  if (!slugCheck.valid) return null;

  const meta = getTenantMetadata(slugCheck.normalized);
  if (meta && meta.status !== "ACTIVE") {
    return null;
  }
  return slugCheck.normalized;
}

/**
 * Syncs all ACTIVE custom domains from central DB (`defaultPrisma.tenantCustomDomain`)
 * into memory and disk cache so `proxy.ts` and sync helpers resolve immediately on cold boot.
 */
export async function syncCustomDomainsWithDb(force = false): Promise<void> {
  loadDomainCacheFromDiskIfNeeded();
  const ttl = getCacheTtlMs();
  if (!force && centralDomainsSyncedOnce && Date.now() - domainCacheLoadedAtMs < ttl) {
    return;
  }
  try {
    const { defaultPrisma } = await import("@/lib/prisma");
    const { ensureCentralPostgresRegistryReady } = await import("@/lib/clientPortal/ensurePortalSchema");
    const { ensureSqliteDatabaseReady, isSqliteRuntime } = await import("@/lib/sqliteBootstrap");
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    } else {
      await ensureCentralPostgresRegistryReady();
    }
    const rows = await defaultPrisma.tenantCustomDomain.findMany({
      where: { status: "ACTIVE" },
    });
    domainCache.clear();
    for (const r of rows) {
      domainCache.set(r.domain.trim().toLowerCase(), {
        domain: r.domain.trim().toLowerCase(),
        tenantSlug: r.tenantSlug.trim().toLowerCase(),
        status: r.status,
        sslStatus: r.sslStatus,
        isPrimary: Boolean(r.isPrimary),
        updatedAt: r.updatedAt.toISOString(),
      });
    }
    centralDomainsSyncedOnce = true;
    saveDomainCacheToDisk();
  } catch {
    // Non-fatal fallback to disk/in-memory cache
  }
}

/**
 * Async custom-domain resolver querying `defaultPrisma.tenantCustomDomain` on cache miss
 * and verifying both the domain (`ACTIVE`) and target tenant (`ACTIVE`) before resolving.
 */
export async function resolveActiveCustomDomainSlugAsync(
  rawHost?: string | null
): Promise<string | null> {
  if (!isUnboundExternalCustomHost(rawHost)) return null;
  const hostname = extractCleanHostname(rawHost);
  if (!hostname) return null;

  const syncHit = resolveActiveCustomDomainSlugSync(hostname);
  if (syncHit && centralDomainsSyncedOnce) {
    const tenantMeta = await resolveTenantBySlugAsync(syncHit).catch(() => null);
    if (!tenantMeta || tenantMeta.status === "ACTIVE") {
      return syncHit;
    }
    return null;
  }

  try {
    const { defaultPrisma } = await import("@/lib/prisma");
    const { ensureCentralPostgresRegistryReady } = await import("@/lib/clientPortal/ensurePortalSchema");
    const { ensureSqliteDatabaseReady, isSqliteRuntime } = await import("@/lib/sqliteBootstrap");
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    } else {
      await ensureCentralPostgresRegistryReady();
    }

    const row = await defaultPrisma.tenantCustomDomain.findUnique({
      where: { domain: hostname },
    });
    if (!row || row.status !== "ACTIVE") {
      removeCacheEntry(hostname);
      return null;
    }
    const slugCheck = validateTenantSlug(row.tenantSlug);
    if (!slugCheck.valid) return null;

    const tenantMeta = await resolveTenantBySlugAsync(slugCheck.normalized).catch(() => null);
    if (tenantMeta && tenantMeta.status !== "ACTIVE") {
      return null;
    }

    upsertCacheEntry(row);
    return slugCheck.normalized;
  } catch {
    return syncHit;
  }
}

export function buildDnsInstructions(
  domain: string,
  tenantSlug: string,
  verificationToken: string
): CustomDomainDnsInstructions {
  const serverIp = getDefaultServerIp();
  const cnameTarget = getDefaultCnameTarget();
  return {
    cnameHost: domain,
    cnameTarget,
    aRecordHost: domain,
    aRecordIp: serverIp,
    txtHost: `${TXT_VERIFY_PREFIX}.${domain}`,
    txtValue: `uas-domain-verify=${verificationToken}`,
    serverIp: tenantSlug ? serverIp : serverIp,
  };
}

export function setCustomDomainDnsResolverForTests(
  resolver: CustomDomainDnsResolver | null
): void {
  customDnsResolverOverride = resolver;
}

export function setCustomDomainProvisionerForTests(
  hooks: CustomDomainProvisionerHooks | null
): void {
  customProvisionerOverride = hooks;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getDnsResolver(): CustomDomainDnsResolver {
  if (customDnsResolverOverride) return customDnsResolverOverride;
  return {
    resolveTxt: (hostname: string) =>
      withTimeout(dnsPromises.resolveTxt(hostname).catch(() => []), 5000, []),
    resolveCname: (hostname: string) =>
      withTimeout(dnsPromises.resolveCname(hostname).catch(() => []), 5000, []),
    resolve4: (hostname: string) =>
      withTimeout(dnsPromises.resolve4(hostname).catch(() => []), 5000, []),
  };
}

export async function verifyCustomDomainDns(params: {
  domain: string;
  tenantSlug: string;
  verificationToken: string;
}): Promise<CustomDomainDnsVerificationReport> {
  const resolver = getDnsResolver();
  const cleanDomain = params.domain.trim().toLowerCase().replace(/\.+$/, "");
  const txtHost = `${TXT_VERIFY_PREFIX}.${cleanDomain}`;
  const expectedToken = params.verificationToken.trim();
  const expectedTxtFull = `uas-domain-verify=${expectedToken}`;

  const [rawTxt, rawCname, rawA] = await Promise.all([
    resolver.resolveTxt(txtHost).catch(() => []),
    resolver.resolveCname(cleanDomain).catch(() => []),
    resolver.resolve4(cleanDomain).catch(() => []),
  ]);

  const observedTxt = rawTxt.map((chunks) =>
    Array.isArray(chunks) ? chunks.join("").trim() : String(chunks).trim()
  );
  const observedCname = rawCname.map((c) => String(c || "").trim().toLowerCase().replace(/\.+$/, ""));
  const observedA = rawA.map((ip) => String(ip || "").trim());

  const txtMatched = observedTxt.some(
    (entry) => entry === expectedTxtFull || entry === expectedToken || entry.includes(expectedToken)
  );

  const allowedCnameTargets = new Set<string>([
    getDefaultCnameTarget(),
    "tenants.trading-ye.online",
    "trading-ye.online",
    `${params.tenantSlug.trim().toLowerCase()}.trading-ye.online`,
  ]);
  const cnameMatched = observedCname.some((target) => allowedCnameTargets.has(target));
  const aMatched = observedA.includes(getDefaultServerIp());

  const verified = txtMatched && (cnameMatched || aMatched);

  const missingPartsAr: string[] = [];
  const missingPartsEn: string[] = [];
  if (!txtMatched) {
    missingPartsAr.push(`سجل TXT على ${txtHost} غير متطابق`);
    missingPartsEn.push(`TXT record on ${txtHost} does not match expected token`);
  }
  if (!cnameMatched && !aMatched) {
    missingPartsAr.push(
      `سجل CNAME إلى ${getDefaultCnameTarget()} أو سجل A إلى ${getDefaultServerIp()} غير موجّه بعد`
    );
    missingPartsEn.push(
      `Neither CNAME (${getDefaultCnameTarget()}) nor A record (${getDefaultServerIp()}) points to this platform`
    );
  }

  return {
    verified,
    txtMatched,
    cnameMatched,
    aMatched,
    observedTxt,
    observedCname,
    observedA,
    reasonAr: verified
      ? `تم التحقق من DNS للنطاق ${cleanDomain} بنجاح.`
      : `تعذر التحقق من DNS: ${missingPartsAr.join("؛ ")}.`,
    reasonEn: verified
      ? `DNS verified successfully for ${cleanDomain}.`
      : `DNS verification failed: ${missingPartsEn.join("; ")}.`,
  };
}

export function generateDomainVerificationToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

function getNginxDirectories(): {
  availableDir: string;
  enabledDir: string;
  stagedDir: string;
} {
  const envAvail = (process.env.CUSTOM_DOMAIN_NGINX_AVAILABLE_DIR || "").trim();
  const envEnabled = (process.env.CUSTOM_DOMAIN_NGINX_ENABLED_DIR || "").trim();
  const stagedDir = path.resolve(/*turbopackIgnore: true*/ getDynamicDataDirectory(), "nginx-domains");

  if (envAvail && envEnabled) {
    return {
      availableDir: path.resolve(/*turbopackIgnore: true*/ envAvail),
      enabledDir: path.resolve(/*turbopackIgnore: true*/ envEnabled),
      stagedDir,
    };
  }

  if (process.env.NODE_ENV === "test") {
    const testBase = path.resolve(/*turbopackIgnore: true*/ getDynamicDataDirectory(), "test-nginx");
    return {
      availableDir: envAvail || path.join(/*turbopackIgnore: true*/ testBase, "sites-available"),
      enabledDir: envEnabled || path.join(/*turbopackIgnore: true*/ testBase, "sites-enabled"),
      stagedDir,
    };
  }

  return {
    availableDir: envAvail || "/etc/nginx/sites-available",
    enabledDir: envEnabled || "/etc/nginx/sites-enabled",
    stagedDir,
  };
}

export function getNginxSiteFilenameForTenant(tenantSlug: string): string {
  const check = validateTenantSlug(tenantSlug);
  if (!check.valid) {
    throw new Error(check.error || "INVALID_TENANT_SLUG");
  }
  return `trading-ye-domain-${check.normalized}.conf`;
}

export function resolveLetsEncryptCertPaths(primaryDomain: string): {
  fullchainPath: string;
  privkeyPath: string;
} {
  const check = normalizeAndValidateCustomDomain(primaryDomain);
  if (!check.valid) {
    throw new Error(check.error || "INVALID_DOMAIN");
  }
  const certBase = (process.env.CUSTOM_DOMAIN_CERT_BASE_DIR || "/etc/letsencrypt/live").trim();
  return {
    fullchainPath: path.join(/*turbopackIgnore: true*/ certBase, check.domain, "fullchain.pem"),
    privkeyPath: path.join(/*turbopackIgnore: true*/ certBase, check.domain, "privkey.pem"),
  };
}

export function buildCustomDomainNginxConfig(params: {
  tenantSlug: string;
  domains: string[];
  sslEnabled?: boolean;
  sslCertPath?: string;
  sslKeyPath?: string;
}): string {
  const slugCheck = validateTenantSlug(params.tenantSlug);
  if (!slugCheck.valid) {
    throw new Error(slugCheck.error || "INVALID_TENANT_SLUG");
  }

  const validDomains: string[] = [];
  for (const rawDomain of params.domains) {
    const dCheck = normalizeAndValidateCustomDomain(rawDomain);
    if (!dCheck.valid) {
      throw new Error(dCheck.error || `Invalid domain: ${rawDomain}`);
    }
    if (!validDomains.includes(dCheck.domain)) {
      validDomains.push(dCheck.domain);
    }
  }
  if (validDomains.length === 0) {
    throw new Error("At least one valid domain is required for Nginx config generation.");
  }

  const serverNames = validDomains.join(" ");
  const proxyLocation = `    location ^~ /api/internal/ {
        deny all;
    }

    location / {
        proxy_pass http://trading_ye_upstream;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Port $server_port;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_connect_timeout 60s;
        proxy_send_timeout 120s;
        proxy_read_timeout 120s;
    }`;

  if (params.sslEnabled && params.sslCertPath && params.sslKeyPath) {
    return `# Isolated custom domain server block for tenant "${slugCheck.normalized}" (trading-ye).
# Managed automatically by trading-ye Phase B customDomainService. Do not duplicate upstream.
server {
    listen 80;
    listen [::]:80;
    server_name ${serverNames};

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
        try_files $uri =404;
    }

    location ^~ /api/internal/ {
        deny all;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen [::]:443 ssl http2;
    listen 443 ssl http2;
    server_name ${serverNames};

    ssl_certificate ${params.sslCertPath};
    ssl_certificate_key ${params.sslKeyPath};
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

    client_max_body_size 50m;

    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Strict-Transport-Security "max-age=31536000" always;

${proxyLocation}
}
`;
  }

  return `# Isolated custom domain server block (HTTP pre-TLS) for tenant "${slugCheck.normalized}" (trading-ye).
# Managed automatically by trading-ye Phase B customDomainService. Do not duplicate upstream.
server {
    listen 80;
    listen [::]:80;
    server_name ${serverNames};

    client_max_body_size 50m;

    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
        try_files $uri =404;
    }

${proxyLocation}
}
`;
}

function getProvisionerHooks(): CustomDomainProvisionerHooks {
  if (customProvisionerOverride) return customProvisionerOverride;
  return {
    testNginxConfig: () => {
      execFileSync("nginx", ["-t"], { stdio: "pipe", timeout: 15_000 });
    },
    reloadNginx: () => {
      execFileSync("systemctl", ["reload", "nginx"], { stdio: "pipe", timeout: 15_000 });
    },
    certFilesExist: (domain: string) => {
      const { fullchainPath, privkeyPath } = resolveLetsEncryptCertPaths(domain);
      return fs.existsSync(/*turbopackIgnore: true*/ fullchainPath) &&
        fs.existsSync(/*turbopackIgnore: true*/ privkeyPath);
    },
    runCertbot: (domain: string) => {
      const check = normalizeAndValidateCustomDomain(domain);
      if (!check.valid) throw new Error(check.error || "INVALID_DOMAIN");
      const email = (process.env.CERTBOT_EMAIL || "").trim();
      const args = [
        "--nginx",
        "-d",
        check.domain,
        "--non-interactive",
        "--agree-tos",
        ...(email ? ["-m", email] : ["--register-unsafely-without-email"]),
        "--redirect",
      ];
      execFileSync("certbot", args, { stdio: "pipe", timeout: 120_000 });
    },
  };
}

async function applyTenantNginxStateWithRollback(params: {
  tenantSlug: string;
  activeDomains: string[];
  primaryDomain: string;
}): Promise<{
  ok: boolean;
  stagedPath: string;
  availablePath: string;
  enabledPath: string;
  sslEnabled: boolean;
  error?: string;
  code?: string;
}> {
  const filename = getNginxSiteFilenameForTenant(params.tenantSlug);
  const dirs = getNginxDirectories();
  const stagedPath = path.join(/*turbopackIgnore: true*/ dirs.stagedDir, filename);
  const availablePath = path.join(/*turbopackIgnore: true*/ dirs.availableDir, filename);
  const enabledPath = path.join(/*turbopackIgnore: true*/ dirs.enabledDir, filename);
  const hooks = getProvisionerHooks();

  if (!fs.existsSync(/*turbopackIgnore: true*/ dirs.stagedDir)) {
    fs.mkdirSync(/*turbopackIgnore: true*/ dirs.stagedDir, { recursive: true });
  }

  let sslEnabled = false;
  let sslCertPath: string | undefined;
  let sslKeyPath: string | undefined;
  if (params.activeDomains.length > 0 && params.primaryDomain) {
    const hasCert = hooks.certFilesExist ? await hooks.certFilesExist(params.primaryDomain) : false;
    if (hasCert) {
      const paths = resolveLetsEncryptCertPaths(params.primaryDomain);
      sslEnabled = true;
      sslCertPath = paths.fullchainPath;
      sslKeyPath = paths.privkeyPath;
    }
  }

  const nextContent =
    params.activeDomains.length > 0
      ? buildCustomDomainNginxConfig({
          tenantSlug: params.tenantSlug,
          domains: params.activeDomains,
          sslEnabled,
          sslCertPath,
          sslKeyPath,
        })
      : null;

  if (nextContent) {
    fs.writeFileSync(/*turbopackIgnore: true*/ stagedPath, nextContent, "utf8");
  } else if (fs.existsSync(/*turbopackIgnore: true*/ stagedPath)) {
    fs.rmSync(/*turbopackIgnore: true*/ stagedPath, { force: true });
  }

  const prevAvailExists = fs.existsSync(/*turbopackIgnore: true*/ availablePath);
  const prevAvailContent = prevAvailExists
    ? fs.readFileSync(/*turbopackIgnore: true*/ availablePath, "utf8")
    : null;
  let prevEnabledTarget: string | null = null;
  let prevEnabledExisted = false;
  try {
    const stat = fs.lstatSync(/*turbopackIgnore: true*/ enabledPath);
    prevEnabledExisted = true;
    prevEnabledTarget = stat.isSymbolicLink()
      ? fs.readlinkSync(/*turbopackIgnore: true*/ enabledPath)
      : null;
  } catch {
    prevEnabledExisted = false;
  }

  const restorePrevious = () => {
    try {
      if (prevAvailExists && prevAvailContent !== null) {
        fs.writeFileSync(/*turbopackIgnore: true*/ availablePath, prevAvailContent, "utf8");
      } else if (fs.existsSync(/*turbopackIgnore: true*/ availablePath)) {
        fs.rmSync(/*turbopackIgnore: true*/ availablePath, { force: true });
      }
      if (prevEnabledExisted && prevEnabledTarget) {
        try {
          fs.rmSync(/*turbopackIgnore: true*/ enabledPath, { force: true });
        } catch {
          // ignore
        }
        fs.symlinkSync(/*turbopackIgnore: true*/ prevEnabledTarget, /*turbopackIgnore: true*/ enabledPath);
      } else if (!prevEnabledExisted) {
        try {
          fs.rmSync(/*turbopackIgnore: true*/ enabledPath, { force: true });
        } catch {
          // ignore
        }
      }
    } catch {
      // Best-effort rollback
    }
  };

  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ dirs.availableDir)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ dirs.availableDir, { recursive: true });
    }
    if (!fs.existsSync(/*turbopackIgnore: true*/ dirs.enabledDir)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ dirs.enabledDir, { recursive: true });
    }

    if (nextContent) {
      fs.writeFileSync(/*turbopackIgnore: true*/ availablePath, nextContent, "utf8");
      if (!prevEnabledExisted) {
        fs.symlinkSync(/*turbopackIgnore: true*/ availablePath, /*turbopackIgnore: true*/ enabledPath);
      }
    } else {
      if (fs.existsSync(/*turbopackIgnore: true*/ enabledPath)) {
        fs.rmSync(/*turbopackIgnore: true*/ enabledPath, { force: true });
      }
      if (fs.existsSync(/*turbopackIgnore: true*/ availablePath)) {
        fs.rmSync(/*turbopackIgnore: true*/ availablePath, { force: true });
      }
    }

    await hooks.testNginxConfig();
    await hooks.reloadNginx();
    return { ok: true, stagedPath, availablePath, enabledPath, sslEnabled };
  } catch (err: unknown) {
    restorePrevious();
    const message = err instanceof Error ? err.message : String(err);
    const code = /EACCES|EPERM|EROFS/i.test(message)
      ? "NGINX_PERMISSION_DENIED"
      : "NGINX_VALIDATION_OR_RELOAD_FAILED";
    return {
      ok: false,
      stagedPath,
      availablePath,
      enabledPath,
      sslEnabled: false,
      code,
      error: message,
    };
  }
}

export async function listTenantCustomDomains(tenantSlug: string): Promise<TenantCustomDomain[]> {
  const { defaultPrisma } = await import("@/lib/prisma");
  return defaultPrisma.tenantCustomDomain.findMany({
    where: { tenantSlug: tenantSlug.trim().toLowerCase() },
    orderBy: [{ isPrimary: "desc" }, { createdAt: "desc" }],
  });
}

export async function verifyCustomDomainById(params: {
  id: string;
  tenantSlug: string;
}): Promise<
  | { found: false }
  | { found: true; domain: TenantCustomDomain; report: CustomDomainDnsVerificationReport }
> {
  const { defaultPrisma } = await import("@/lib/prisma");
  const existing = await defaultPrisma.tenantCustomDomain.findUnique({
    where: { id: params.id },
  });
  if (!existing || existing.tenantSlug !== params.tenantSlug.trim().toLowerCase()) {
    return { found: false };
  }

  const report = await verifyCustomDomainDns({
    domain: existing.domain,
    tenantSlug: existing.tenantSlug,
    verificationToken: existing.verificationToken,
  });

  const now = new Date();
  const nextStatus = report.verified
    ? existing.status === "ACTIVE"
      ? "ACTIVE"
      : "VERIFIED"
    : existing.status === "ACTIVE"
      ? "ACTIVE"
      : "PENDING_DNS";

  const updated = await defaultPrisma.tenantCustomDomain.update({
    where: { id: existing.id },
    data: {
      status: nextStatus,
      lastCheckedAt: now,
      verifiedAt: report.verified ? existing.verifiedAt || now : existing.verifiedAt,
      lastError: report.verified ? null : report.reasonEn,
    },
  });

  upsertCacheEntry(updated);
  return { found: true, domain: updated, report };
}

export async function activateCustomDomainById(params: {
  id: string;
  tenantSlug: string;
}): Promise<
  | { found: false }
  | { found: true; ok: false; status: number; code: string; error: string; domain: TenantCustomDomain }
  | {
      found: true;
      ok: true;
      domain: TenantCustomDomain;
      nginxConfigPath: string;
      certbotAttempted: boolean;
      certbotWarning?: string;
    }
> {
  const { defaultPrisma } = await import("@/lib/prisma");
  const cleanSlug = params.tenantSlug.trim().toLowerCase();
  const existing = await defaultPrisma.tenantCustomDomain.findUnique({
    where: { id: params.id },
  });
  if (!existing || existing.tenantSlug !== cleanSlug) {
    return { found: false };
  }

  if (existing.status !== "VERIFIED" && existing.status !== "ACTIVE") {
    return {
      found: true,
      ok: false,
      status: 409,
      code: "DOMAIN_NOT_VERIFIED",
      error:
        "يجب التحقق من سجلات DNS للنطاق قبل التفعيل / DNS verification must succeed before activating the custom domain",
      domain: existing,
    };
  }

  const existingActive = await defaultPrisma.tenantCustomDomain.findMany({
    where: { tenantSlug: cleanSlug, status: "ACTIVE" },
  });
  const activeDomainNames = Array.from(
    new Set([...existingActive.map((d) => d.domain), existing.domain])
  );

  const nginxRes = await applyTenantNginxStateWithRollback({
    tenantSlug: cleanSlug,
    activeDomains: activeDomainNames,
    primaryDomain: existing.domain,
  });

  if (!nginxRes.ok) {
    const failed = await defaultPrisma.tenantCustomDomain.update({
      where: { id: existing.id },
      data: {
        status: existing.status === "ACTIVE" ? "ACTIVE" : "FAILED",
        lastCheckedAt: new Date(),
        lastError: nginxRes.error || "Nginx validation/reload failed",
      },
    });
    return {
      found: true,
      ok: false,
      status: nginxRes.code === "NGINX_PERMISSION_DENIED" ? 500 : 502,
      code: nginxRes.code || "NGINX_PROVISION_FAILED",
      error: nginxRes.error || "Failed to provision Nginx virtual host",
      domain: failed,
    };
  }

  let nextSslStatus: CustomDomainSslStatus = nginxRes.sslEnabled ? "ISSUED" : "PENDING";
  let certbotAttempted = false;
  let certbotWarning: string | undefined;

  if (!nginxRes.sslEnabled && process.env.ENABLE_AUTO_CERTBOT === "true") {
    certbotAttempted = true;
    const hooks = getProvisionerHooks();
    try {
      if (hooks.runCertbot) {
        await hooks.runCertbot(existing.domain);
        await hooks.testNginxConfig();
        await hooks.reloadNginx();
        nextSslStatus = "ISSUED";
      }
    } catch (certErr: unknown) {
      nextSslStatus = "ERROR";
      certbotWarning = certErr instanceof Error ? certErr.message : String(certErr);
    }
  }

  const updated = await defaultPrisma.tenantCustomDomain.update({
    where: { id: existing.id },
    data: {
      status: "ACTIVE",
      sslStatus: nextSslStatus,
      lastCheckedAt: new Date(),
      verifiedAt: existing.verifiedAt || new Date(),
      lastError: certbotWarning ? `SSL Certbot pending/error: ${certbotWarning}` : null,
    },
  });

  upsertCacheEntry(updated);
  return {
    found: true,
    ok: true,
    domain: updated,
    nginxConfigPath: nginxRes.availablePath,
    certbotAttempted,
    ...(certbotWarning ? { certbotWarning } : {}),
  };
}

export async function deleteCustomDomainById(params: {
  id: string;
  tenantSlug: string;
}): Promise<
  | { found: false }
  | {
      found: true;
      deleted: TenantCustomDomain;
      nginxUpdated: boolean;
      nginxWarning?: string;
    }
> {
  const { defaultPrisma } = await import("@/lib/prisma");
  const cleanSlug = params.tenantSlug.trim().toLowerCase();
  const existing = await defaultPrisma.tenantCustomDomain.findUnique({
    where: { id: params.id },
  });
  if (!existing || existing.tenantSlug !== cleanSlug) {
    return { found: false };
  }

  await defaultPrisma.tenantCustomDomain.delete({
    where: { id: existing.id },
  });
  removeCacheEntry(existing.domain);

  let nginxUpdated = true;
  let nginxWarning: string | undefined;
  if (existing.status === "ACTIVE") {
    const remainingActive = await defaultPrisma.tenantCustomDomain.findMany({
      where: { tenantSlug: cleanSlug, status: "ACTIVE" },
    });
    const nginxRes = await applyTenantNginxStateWithRollback({
      tenantSlug: cleanSlug,
      activeDomains: remainingActive.map((d) => d.domain),
      primaryDomain: remainingActive[0]?.domain || "",
    });
    if (!nginxRes.ok) {
      nginxUpdated = false;
      nginxWarning = nginxRes.error;
    }
  }

  return {
    found: true,
    deleted: existing,
    nginxUpdated,
    ...(nginxWarning ? { nginxWarning } : {}),
  };
}

export function serializeCustomDomainForApi(row: TenantCustomDomain) {
  return {
    id: row.id,
    tenantSlug: row.tenantSlug,
    domain: row.domain,
    verificationToken: row.verificationToken,
    status: row.status,
    sslStatus: row.sslStatus,
    isPrimary: row.isPrimary,
    lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    lastError: row.lastError ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    dnsInstructions: buildDnsInstructions(row.domain, row.tenantSlug, row.verificationToken),
  };
}

export type AuditTxClient = Prisma.TransactionClient;
