export const DEFAULT_ROOT_DOMAIN = "trading-ye.online";

export const TENANT_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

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
  "market",
  "marketplace",
  "qat",
  "uas",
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
  // Strip Arabic harakat/diacritics, tatweel, and zero-width marks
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
 * Returns null for apex domains (trading-ye.online, qat.world), www.*, raw IP addresses, bare localhost, or reserved subdomains.
 */
export function extractSubdomainSlugFromHost(
  hostHeader?: string | null,
  rootDomain?: string
): string | null {
  if (!hostHeader) return null;
  // X-Forwarded-Host can be comma-separated; take first host
  const firstHost = hostHeader.split(",")[0]?.trim().toLowerCase() || "";
  if (!firstHost) return null;

  // Strip port (handles IPv4/host:port and ignores raw IPv6 bracketed hosts)
  const hostname = firstHost.startsWith("[")
    ? firstHost
    : firstHost.split(":")[0]?.trim() || "";
  if (!hostname) return null;

  // Ignore raw IP addresses and bare localhost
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

  // Only single-label subdomains (<slug>.trading-ye.online or <slug>.qat.world)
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
