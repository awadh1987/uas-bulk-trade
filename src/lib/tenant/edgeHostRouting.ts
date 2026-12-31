/**
 * Edge-runtime pure host, tenant slug, marketplace subdomain, custom-domain syntax,
 * cookie-name, and in-memory custom-domain routing helpers.
 *
 * STRICT INVARIANT: ZERO `node:*` built-in imports, ZERO `Buffer`, ZERO filesystem calls,
 * and ZERO `@prisma/client` imports. Safe for Next.js Proxy, Edge Runtime, and browser bundles.
 */

export const DEFAULT_ROOT_DOMAIN = "trading-ye.online";

export const TENANT_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

export const SESSION_COOKIE_NAME = "uas_session";
export const AUTH_COOKIE_NAMES = ["uas_session", "uas_token", "uas_auth", "uas_user"] as const;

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

/** DNS / infrastructure hostnames that must never become tenants (cPanel, mail, NS, etc.). */
export const INFRA_DNS_HOST_SLUGS = new Set<string>([
  "webdisk",
  "webmail",
  "pop3",
  "autodiscover",
  "autoconfig",
  "lyncdiscover",
  "news",
  "www2",
  "www3",
  "blog",
  "forum",
  "mail2",
  "ns1",
  "ns2",
  "ns3",
  "ns4",
  "dns1",
  "dns2",
  "old",
  "new",
  "mysql",
  "server",
  "mx1",
  "mx2",
  "wap",
  "svn",
  "sites",
  "proxy",
  "ads",
  "host",
  "crm",
  "cms",
  "backup",
  "cpanel",
  "whm",
  "cpcalendars",
  "cpcontacts",
  "sms",
  "start",
  "live",
  "ipv4",
  "exchange",
  "office",
  "grafana",
  "git",
  "gitlab",
  "pay",
  "prometheus",
  "kibana",
  "panel",
  "accounts",
  "sso",
  "metrics",
  "monitor",
  "manage",
  "lists",
  "mobile",
  "beta",
  "shop",
  "secure",
  "calendar",
  "web",
  "wiki",
  "media",
  "email",
  "images",
  "img",
  "www1",
  "www4",
  "intranet",
  "sip",
  "video",
  "stats",
  "dns",
  "dns3",
  "dns4",
  "chat",
  "search",
  "mail1",
  "mail3",
  "mx3",
  "info",
  "apps",
  "download",
  "remote",
  "forums",
  "store",
  "relay",
  "files",
  "newsletter",
  "owa",
  "logs",
  "database",
  "gateway",
  "node",
  "build",
  "deploy",
  "registry",
  "docker",
  "ipv6",
  "github",
  "jenkins",
  "jira",
  "confluence",
  "bitbucket",
  "harbor",
  "nexus",
  "sonar",
  "sonarqube",
  "vault",
  "consul",
  "argocd",
  "rancher",
  "k8s",
  "kubernetes",
  "portainer",
  "traefik",
  "nginx",
  "apache",
  "haproxy",
  "redis",
  "postgres",
  "postgresql",
  "mongo",
  "mongodb",
  "mariadb",
  "elastic",
  "elasticsearch",
  "logstash",
  "sentry",
  "zabbix",
  "nagios",
  "netdata",
  "phpmyadmin",
  "pgadmin",
  "adminer",
  "roundcube",
  "postfix",
  "dovecot",
  "zimbra",
  "nextcloud",
  "owncloud",
  "keycloak",
  "oauth",
  "oidc",
  "idp",
  "ldap",
  "bastion",
  "ssh",
  "sftp",
  "ftps",
  "ntp",
  "snmp",
  "syslog",
  "rdp",
  "vnc",
  "openvpn",
  "wireguard",
  "minio",
  "storage",
  "mirror",
  "repo",
  "backups",
  "account",
  "manager",
  "console",
  "rabbitmq",
  "kafka",
  "webhook",
  "webhooks",
  "health",
  "healthz",
  "telemetry",
  "alertmanager",
  "loki",
  "plesk",
  "directadmin",
  "wpad",
  "isatap",
  "mta-sts",
]);

export function isInfraDnsHostSlug(raw?: string | null): boolean {
  return INFRA_DNS_HOST_SLUGS.has(String(raw || "").trim().toLowerCase());
}

export function isReservedOrInfraTenantSlug(raw?: string | null): boolean {
  const clean = String(raw || "").trim().toLowerCase();
  if (!clean || clean === "default") return false;
  return INFRA_DNS_HOST_SLUGS.has(clean) || RESERVED_TENANT_SLUGS.has(clean);
}

export const RESERVED_TENANT_SLUGS = new Set<string>([
  ...INFRA_DNS_HOST_SLUGS,
  "www",
  "api",
  "app",
  "admin",
  "root",
  "auth",
  "login",
  "logout",
  "register",
  "signup",
  "mail",
  "smtp",
  "imap",
  "pop",
  "ftp",
  "cdn",
  "static",
  "assets",
  "downloads",
  "docs",
  "help",
  "support",
  "status",
  "billing",
  "portal",
  "dashboard",
  "system",
  "platform",
  "superadmin",
  "adminportal",
  "tenants",
  "market",
  "marketplace",
  "qat",
  "uas",
  "trading-ye",
  "tradingye",
  "default",
  "public",
  "localhost",
  "staging",
  "dev",
  "test",
  "demo",
  "ns1",
  "ns2",
  "mx",
  "webmail",
  "cpanel",
  "whm",
  "db",
  "sql",
  "sync",
  "ws",
  "wss",
  "vpn",
]);

const ARABIC_CHAR_MAP: Record<string, string> = {
  أ: "a",
  إ: "i",
  آ: "a",
  ا: "a",
  ى: "a",
  ب: "b",
  ت: "t",
  ث: "th",
  ج: "j",
  ح: "h",
  خ: "kh",
  د: "d",
  ذ: "dh",
  ر: "r",
  ز: "z",
  س: "s",
  ش: "sh",
  ص: "s",
  ض: "d",
  ط: "t",
  ظ: "z",
  ع: "a",
  غ: "gh",
  ف: "f",
  ق: "q",
  ك: "k",
  ل: "l",
  م: "m",
  ن: "n",
  ه: "h",
  ة: "h",
  و: "w",
  ؤ: "w",
  ي: "y",
  ئ: "y",
  ء: "",
  لا: "la",
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
  "۰": "0",
  "۱": "1",
  "۲": "2",
  "۳": "3",
  "۴": "4",
  "۵": "5",
  "۶": "6",
  "۷": "7",
  "۸": "8",
  "۹": "9",
};

/**
 * Transliterates Arabic and mixed Unicode text into clean ASCII lowercase characters.
 */
export function transliterateArabicToAscii(input: string): string {
  if (!input) return "";
  const stripped = input
    .replace(/[\u064B-\u065F\u0670\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/لا/g, "la")
    .trim();

  let out = "";
  for (const ch of stripped) {
    if (ARABIC_CHAR_MAP[ch] !== undefined) {
      out += ARABIC_CHAR_MAP[ch];
    } else {
      out += ch;
    }
  }
  return out.toLowerCase();
}

function deterministicShortTag(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 4).padStart(4, "0");
}

/**
 * Validates an explicit tenant subdomain slug (3–32 chars, `[a-z0-9-]`, no `--`, not reserved).
 */
export function validateTenantSlug(rawSlug?: string | null): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = String(rawSlug || "").trim().toLowerCase();
  if (!normalized) {
    return { valid: false, normalized: "", error: "Tenant slug is required (3-32 lowercase ASCII chars)." };
  }
  if (normalized.length < 3 || normalized.length > 32) {
    return {
      valid: false,
      normalized,
      error: `Tenant slug "${normalized}" must be between 3 and 32 characters.`,
    };
  }
  if (normalized.includes("--")) {
    return {
      valid: false,
      normalized,
      error: `Tenant slug "${normalized}" must not contain consecutive hyphens ("--").`,
    };
  }
  if (!TENANT_SLUG_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: `Tenant slug "${normalized}" must match ^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$ (lowercase letters, digits, hyphens).`,
    };
  }
  if (RESERVED_TENANT_SLUGS.has(normalized)) {
    return {
      valid: false,
      normalized,
      error: `Tenant slug "${normalized}" is a reserved system subdomain.`,
    };
  }
  return { valid: true, normalized };
}

/**
 * Derives a validated, collision-disambiguated ASCII lowercase slug (3–32 chars)
 * from an Arabic or English company name (or preferred slug).
 */
export function generateTenantSlug(
  companyName: string,
  opts?: {
    existingSlugs?: Iterable<string>;
    preferredSlug?: string;
    rootDomain?: string;
  }
): {
  slug: string;
  url: string;
  collisionAdjusted: boolean;
} {
  const rootDomain = (opts?.rootDomain || DEFAULT_ROOT_DOMAIN).trim().toLowerCase();
  const existingSet = new Set<string>();
  if (opts?.existingSlugs) {
    for (const s of opts.existingSlugs) {
      const clean = String(s || "").trim().toLowerCase();
      if (clean) existingSet.add(clean);
    }
  }

  let base = "";
  if (opts?.preferredSlug && opts.preferredSlug.trim()) {
    const check = validateTenantSlug(opts.preferredSlug);
    if (check.valid) {
      base = check.normalized;
    }
  }

  if (!base) {
    const rawCandidate = opts?.preferredSlug?.trim() || companyName || "";
    let ascii = transliterateArabicToAscii(rawCandidate)
      .replace(/[\s_./\\]+/g, "-")
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "");

    if (!ascii) {
      ascii = `org-${deterministicShortTag(companyName || "uas")}`;
    } else if (ascii.length < 3) {
      ascii = `${ascii}-co`.replace(/-+/g, "-");
      if (ascii.length < 3) {
        ascii = `${ascii}01`.slice(0, 4);
      }
    }

    if (ascii.length > 32) {
      ascii = ascii.slice(0, 32).replace(/-+$/g, "");
      if (ascii.length < 3) {
        ascii = `org-${deterministicShortTag(companyName)}`;
      }
    }

    if (RESERVED_TENANT_SLUGS.has(ascii)) {
      const suffix = "-org";
      ascii = `${ascii.slice(0, 32 - suffix.length).replace(/-+$/g, "")}${suffix}`;
    }

    base = ascii;
  }

  let candidate = base;
  let collisionAdjusted = false;
  let counter = 2;
  while (
    existingSet.has(candidate) ||
    RESERVED_TENANT_SLUGS.has(candidate) ||
    !TENANT_SLUG_REGEX.test(candidate)
  ) {
    collisionAdjusted = true;
    const suffix = `-${counter}`;
    const prefix = base.slice(0, Math.max(1, 32 - suffix.length)).replace(/-+$/g, "");
    candidate = `${prefix || "org"}${suffix}`;
    counter++;
  }

  return {
    slug: candidate,
    url: buildTenantWorkspaceUrl(candidate, rootDomain),
    collisionAdjusted,
  };
}

export function buildTenantWorkspaceUrl(
  slug: string,
  rootDomain: string = DEFAULT_ROOT_DOMAIN
): string {
  const cleanSlug = String(slug || "").trim().toLowerCase();
  const cleanRoot = String(rootDomain || DEFAULT_ROOT_DOMAIN).trim().toLowerCase();
  if (!cleanSlug || cleanSlug === "default") {
    return `https://${cleanRoot}`;
  }
  return `https://${cleanSlug}.${cleanRoot}`;
}

export function buildMarketplaceHubUrl(
  rootDomain: string = DEFAULT_ROOT_DOMAIN,
  options?: { isLocalHost?: boolean; extraQuery?: string }
): string {
  const cleanRoot = String(rootDomain || DEFAULT_ROOT_DOMAIN)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  const cleanQuery = options?.extraQuery ? options.extraQuery.replace(/^\?/, "") : "";
  const suffix = cleanQuery ? `?${cleanQuery}` : "";
  if (options?.isLocalHost || cleanRoot === "localhost" || cleanRoot === "127.0.0.1") {
    return `/marketplace${suffix}`;
  }
  return `https://market.${cleanRoot}${suffix}`;
}

export function buildTenantMarketplaceUrl(
  slug: string,
  rootDomain: string = DEFAULT_ROOT_DOMAIN,
  options?: { isLocalHost?: boolean; extraQuery?: string }
): string {
  const cleanSlug = String(slug || "").trim().toLowerCase();
  const cleanRoot = String(rootDomain || DEFAULT_ROOT_DOMAIN)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  if (!cleanSlug || cleanSlug === "default") {
    return buildMarketplaceHubUrl(cleanRoot, options);
  }
  if (options?.isLocalHost || cleanRoot === "localhost" || cleanRoot === "127.0.0.1") {
    const q = new URLSearchParams(options?.extraQuery ? options.extraQuery.replace(/^\?/, "") : "");
    q.set("tenant", cleanSlug);
    return `/marketplace?${q.toString()}`;
  }
  const cleanQuery = options?.extraQuery ? options.extraQuery.replace(/^\?/, "") : "";
  const suffix = cleanQuery ? `?${cleanQuery}` : "";
  return `https://market-${cleanSlug}.${cleanRoot}${suffix}`;
}

function resolveSupportedRootDomains(explicitRootDomain?: string): string[] {
  const roots = new Set<string>();
  const addRoot = (raw?: string | null) => {
    const clean = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0]
      ?.split(":")[0]
      ?.replace(/^www\./, "");
    if (clean && clean !== "localhost") {
      roots.add(clean);
    }
  };

  addRoot(explicitRootDomain);
  addRoot(process.env.APP_DOMAIN);
  addRoot(process.env.NEXT_PUBLIC_APP_DOMAIN);
  addRoot("trading-ye.online");
  addRoot(DEFAULT_ROOT_DOMAIN);
  addRoot("qat.world");
  return Array.from(roots);
}

/**
 * Extracts a validated tenant subdomain slug from a Host or X-Forwarded-Host header.
 * Returns null for apex domains (trading-ye.online, qat.world), www.*, raw IP addresses, bare localhost,
 * adminportal, market-<tenant> storefronts, or reserved subdomains.
 */
export function extractSubdomainSlugFromHost(
  hostHeader?: string | null,
  rootDomain?: string
): string | null {
  if (!hostHeader) return null;
  const firstHost = hostHeader.split(",")[0]?.trim().toLowerCase() || "";
  if (!firstHost) return null;

  const hostname = firstHost.startsWith("[")
    ? firstHost
    : firstHost.split(":")[0]?.trim() || "";
  if (!hostname) return null;

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) {
    return null;
  }

  if (hostname === "localhost") {
    return null;
  }

  const supportedRoots = resolveSupportedRootDomains(rootDomain);
  for (const cleanRoot of supportedRoots) {
    if (hostname === cleanRoot || hostname === `www.${cleanRoot}`) {
      return null;
    }
  }

  let candidate = "";
  for (const cleanRoot of supportedRoots) {
    if (hostname.endsWith(`.${cleanRoot}`)) {
      candidate = hostname.slice(0, -(cleanRoot.length + 1));
      break;
    }
  }
  if (!candidate && hostname.endsWith(".localhost")) {
    candidate = hostname.slice(0, -".localhost".length);
  }
  if (!candidate) {
    return null;
  }

  if (candidate.includes(".")) {
    return null;
  }

  // The isolated platform admin portal host and single-level market-<tenant> storefront hosts
  // are never regular tenant ERP workspaces.
  if (candidate === "adminportal" || candidate.startsWith("market-")) {
    return null;
  }

  const validation = validateTenantSlug(candidate);
  return validation.valid ? validation.normalized : null;
}

/**
 * Detects whether the incoming Host / X-Forwarded-Host targets the dedicated
 * commercial marketplace subdomain:
 * - market.<rootDomain> (e.g. market.trading-ye.online)
 * - market.localhost[:port]
 * - market-<tenantSlug>.<rootDomain> (single-level wildcard TLS storefront)
 * - market.<tenantSlug>.<rootDomain> (two-level tenant-scoped storefront alias)
 */
export function resolveMarketplaceHostInfo(
  hostHeader?: string | null,
  rootDomain?: string
): { isMarketplaceHost: boolean; tenantSlug: string | null; rootDomain: string } {
  if (!hostHeader) {
    return { isMarketplaceHost: false, tenantSlug: null, rootDomain: DEFAULT_ROOT_DOMAIN };
  }
  const firstHost = hostHeader.split(",")[0]?.trim().toLowerCase() || "";
  if (!firstHost) {
    return { isMarketplaceHost: false, tenantSlug: null, rootDomain: DEFAULT_ROOT_DOMAIN };
  }
  const hostname = firstHost.startsWith("[")
    ? firstHost
    : firstHost.split(":")[0]?.trim() || "";
  if (!hostname || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) {
    return { isMarketplaceHost: false, tenantSlug: null, rootDomain: DEFAULT_ROOT_DOMAIN };
  }

  const supportedRoots = resolveSupportedRootDomains(rootDomain);
  for (const cleanRoot of supportedRoots) {
    if (hostname === `market.${cleanRoot}`) {
      return { isMarketplaceHost: true, tenantSlug: null, rootDomain: cleanRoot };
    }
    const suffix = `.${cleanRoot}`;
    if (hostname.startsWith("market-") && hostname.endsWith(suffix)) {
      const middle = hostname.slice("market-".length, -suffix.length);
      if (middle && !middle.includes(".")) {
        const check = validateTenantSlug(middle);
        if (check.valid) {
          return { isMarketplaceHost: true, tenantSlug: check.normalized, rootDomain: cleanRoot };
        }
      }
    }
    if (hostname.startsWith("market.") && hostname.endsWith(suffix)) {
      const middle = hostname.slice("market.".length, -suffix.length);
      if (middle && !middle.includes(".")) {
        const check = validateTenantSlug(middle);
        if (check.valid) {
          return { isMarketplaceHost: true, tenantSlug: check.normalized, rootDomain: cleanRoot };
        }
      }
    }
  }

  if (hostname === "market.localhost") {
    return { isMarketplaceHost: true, tenantSlug: null, rootDomain: "localhost" };
  }
  if (hostname.startsWith("market-") && hostname.endsWith(".localhost")) {
    const middle = hostname.slice("market-".length, -".localhost".length);
    if (middle && !middle.includes(".")) {
      const check = validateTenantSlug(middle);
      if (check.valid) {
        return { isMarketplaceHost: true, tenantSlug: check.normalized, rootDomain: "localhost" };
      }
    }
  }
  if (hostname.startsWith("market.") && hostname.endsWith(".localhost")) {
    const middle = hostname.slice("market.".length, -".localhost".length);
    if (middle && !middle.includes(".")) {
      const check = validateTenantSlug(middle);
      if (check.valid) {
        return { isMarketplaceHost: true, tenantSlug: check.normalized, rootDomain: "localhost" };
      }
    }
  }

  return { isMarketplaceHost: false, tenantSlug: null, rootDomain: DEFAULT_ROOT_DOMAIN };
}

export function extractCleanHostname(rawHost?: string | null): string {
  const first = String(rawHost || "").split(",")[0]?.trim().toLowerCase() || "";
  if (!first || first.startsWith("[")) return first.replace(/\.+$/, "");
  return (first.split(":")[0]?.trim() || "").replace(/\.+$/, "");
}

export function getConfiguredPlatformRootDomains(): string[] {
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

export function isApexCloudHost(rawHost: string | null): boolean {
  const clean = extractCleanHostname(rawHost);
  return (
    clean === "trading-ye.online" ||
    clean === "www.trading-ye.online" ||
    clean === "qat.world" ||
    clean === "www.qat.world"
  );
}

/**
 * Edge-safe base64url decoder for reading the unverified tenant claim from a session cookie.
 * Uses pure Web `atob` + `TextDecoder` (zero Node.js `Buffer` or `node:crypto`).
 */
export function readUnverifiedSessionTenantFromCookie(cookieValue?: string | null): string | null {
  if (!cookieValue || typeof cookieValue !== "string") return null;
  const dotIdx = cookieValue.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64Url = cookieValue.slice(0, dotIdx);
  if (!payloadB64Url) return null;
  try {
    const padded = payloadB64Url
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(payloadB64Url.length / 4) * 4, "=");
    const binary = globalThis.atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = new TextDecoder("utf-8").decode(bytes);
    const decoded = JSON.parse(json) as { tid?: unknown };
    return typeof decoded?.tid === "string" && decoded.tid.trim()
      ? decoded.tid.trim().toLowerCase()
      : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Pure in-memory globalThis bridge for active custom domains (populated by
// Node.js customDomainService at startup / mutation time, read cleanly by
// Edge-pure proxy.ts and cors.ts with ZERO fs/path/prisma imports).
// ---------------------------------------------------------------------------

const GLOBAL_CUSTOM_DOMAINS_KEY = "__uasActiveCustomDomainsV1";

function getGlobalCustomDomainsMap(): Map<string, string> {
  const g = globalThis as Record<string, unknown>;
  let map = g[GLOBAL_CUSTOM_DOMAINS_KEY] as Map<string, string> | undefined;
  if (!(map instanceof Map)) {
    map = new Map<string, string>();
    g[GLOBAL_CUSTOM_DOMAINS_KEY] = map;
  }
  return map;
}

export function setActiveCustomDomainMemoryEntry(domain: string, tenantSlug: string): void {
  const cleanDomain = domain.trim().toLowerCase();
  const check = validateTenantSlug(tenantSlug);
  if (!cleanDomain || !check.valid) return;
  getGlobalCustomDomainsMap().set(cleanDomain, check.normalized);
}

export function removeActiveCustomDomainMemoryEntry(domain: string): void {
  getGlobalCustomDomainsMap().delete(domain.trim().toLowerCase());
}

export function replaceActiveCustomDomainMemoryCache(
  entries: ReadonlyArray<{ domain: string; tenantSlug: string; status?: string; tenantStatus?: string }>
): void {
  const map = getGlobalCustomDomainsMap();
  map.clear();
  for (const entry of entries) {
    if (entry.status && entry.status !== "ACTIVE") continue;
    if (entry.tenantStatus && entry.tenantStatus !== "ACTIVE") continue;
    const cleanDomain = String(entry.domain || "").trim().toLowerCase();
    const check = validateTenantSlug(entry.tenantSlug);
    if (cleanDomain && check.valid) {
      map.set(cleanDomain, check.normalized);
    }
  }
}

export function clearActiveCustomDomainMemoryCache(): void {
  getGlobalCustomDomainsMap().clear();
}

export function getActiveCustomDomainSlugFromMemory(rawHost?: string | null): string | null {
  if (!isUnboundExternalCustomHost(rawHost)) return null;
  if (extractSubdomainSlugFromHost(rawHost)) return null;
  const hostname = extractCleanHostname(rawHost);
  if (!hostname) return null;
  const slug = getGlobalCustomDomainsMap().get(hostname);
  if (!slug) return null;
  const check = validateTenantSlug(slug);
  return check.valid ? check.normalized : null;
}
