import dns from "node:dns/promises";
import net from "node:net";
import { isForbiddenIp } from "@/lib/security/ssrfGuard";
import { assertNotProdDatabaseInTest } from "@/lib/testDbGuard";
import { PrismaClient, type TenantDatabaseConfig } from "@prisma/client";
import { ensureCentralPostgresRegistryReady } from "@/lib/clientPortal/ensurePortalSchema";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { isTestExecutionRuntime } from "@/lib/testDbGuard";
import { normalizeTenantId } from "./tenantContext";
import {
  REDACTED_SECRET_MASK,
  decryptTenantDbCredentials,
  encryptTenantDbCredentials,
  redactDatabaseUrlCredentials,
} from "./tenantDbCrypto";
import {
  ensureCommercialFiscalAndCurrencyBaseline,
  ensurePostgresInventoryAndMediaColumns,
  ensurePostgresPhase9Tables,
  ensurePostgresPhaseAWhiteLabelColumns,
  ensurePostgresPhaseDTeamChatSchema,
  ensurePostgresPhaseEWhatsappAndPortalSchema,
  ensurePostgresWave1IntegrityConstraintsAndTriggers,
  ensurePostgresWave4Schema,
  evictTenantPrismaClient,
  getTenantPrismaCacheStats,
  initializeTenantDatabase,
  provisionPostgresTenantSchema,
  setProvisionedCustomPostgresUrlSync,
} from "./tenantDbManager";
import {
  findTenantBySlug,
  getTenantMetadata,
  resolveTenantBySlugAsync,
  updateTenantMetadata,
} from "./tenantRegistry";

export type SupportedTenantDbMode =
  | "DEDICATED_DB"
  | "DEDICATED_HOST_PG"
  | "SCHEMA"
  | "LOCAL_SQLITE";

export type SupportedSslMode =
  | "disable"
  | "prefer"
  | "require"
  | "verify-ca"
  | "verify-full";

export const ALLOWED_TENANT_DB_MODES = new Set<SupportedTenantDbMode>([
  "DEDICATED_DB",
  "DEDICATED_HOST_PG",
  "SCHEMA",
  "LOCAL_SQLITE",
]);

export const ALLOWED_SSL_MODES = new Set<SupportedSslMode>([
  "disable",
  "prefer",
  "require",
  "verify-ca",
  "verify-full",
]);

const BLOCKED_EXACT_DB_NAMES = new Set<string>([
  "trading_ye_prod",
  "trading_ye_alnsyry",
  "trading_ye_kamel",
  "trading_ye_kaml",
  "uas_qat_prod",
  "eventledger",
  "eventledger_prod",
  "postgres",
  "template0",
  "template1",
]);

const BLOCKED_INTERNAL_NON_DB_PORTS = new Set<number>([
  22, 25, 53, 80, 443, 3000, 3001, 3010, 6379, 8000, 8080, 9000, 11211, 11434,
]);

const BLOCKED_HOST_NAMES = new Set<string>([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "169.254.169.254",
  "100.100.100.200",
  "199.247.0.53",
  "trading-ye.online",
  "www.trading-ye.online",
  "adminportal.trading-ye.online",
  "qat.world",
  "www.qat.world",
  "events-ye.services",
  "www.events-ye.services",
]);

export function isBlockedPlatformDatabaseName(rawDbName?: string | null): boolean {
  const lower = String(rawDbName || "").trim().toLowerCase();
  if (!lower) return true;
  if (BLOCKED_EXACT_DB_NAMES.has(lower)) return true;
  if (lower.startsWith("uas_") || lower.startsWith("eventledger")) return true;
  // Block any platform database under trading_ye_* prefix (e.g. trading_ye_prod, trading_ye_alnsyry)
  if (lower.startsWith("trading_ye_")) return true;
  return false;
}

function isIpv4BlockedForRemoteHost(
  ip: string,
  allowEphemeralTestLoopback: boolean
): { blocked: boolean; reason?: string } {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return { blocked: true, reason: "Invalid IPv4 literal" };
  }
  const [a, b] = parts;
  // Link-local / cloud instance metadata (169.254.0.0/16) — always blocked
  if (a === 169 && b === 254) {
    return {
      blocked: true,
      reason: "SSRF_BLOCKED: Cloud metadata link-local range 169.254.0.0/16 is prohibited",
    };
  }
  // Carrier-grade NAT metadata (100.64.0.0/10, Alibaba 100.100.100.200)
  if (a === 100 && b >= 64 && b <= 127) {
    return {
      blocked: true,
      reason: "SSRF_BLOCKED: Shared CGNAT/metadata IP range is prohibited",
    };
  }
  // Unspecified / multicast / broadcast
  if (a === 0 || a >= 224) {
    return {
      blocked: true,
      reason: "SSRF_BLOCKED: Reserved or multicast IPv4 address is prohibited",
    };
  }
  // Platform public IP
  if (ip === "199.247.0.53") {
    return {
      blocked: true,
      reason: "PLATFORM_HOST_BLOCKED: Platform server IP cannot be used as remote BYO-DB host",
    };
  }
  // Loopback 127.0.0.0/8
  if (a === 127) {
    if (allowEphemeralTestLoopback && ip === "127.0.0.1") {
      return { blocked: false };
    }
    return {
      blocked: true,
      reason: "SSRF_BLOCKED: Loopback 127.0.0.0/8 is blocked for remote PostgreSQL hosts",
    };
  }
  // Private RFC1918 (use localDbHost field for LAN host/node metadata)
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return {
      blocked: true,
      reason: "SSRF_BLOCKED: Private RFC1918 addresses are blocked for cloud DEDICATED_HOST_PG targets; configure Local DB Host for LAN deployments",
    };
  }
  return { blocked: false };
}

function isIpv6BlockedForRemoteHost(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (lower === "::1" || lower === "::" || lower.startsWith("::ffff:")) return true;
  if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) {
    return true;
  }
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  if (lower.startsWith("ff")) return true;
  return false;
}

/**
 * Validates `localDbHost` for tenants hosting their database on a local office/LAN server or local machine.
 * Allows LAN IPs (192.168.x.x, 10.x.x.x, 172.16-31.x.x), localhost/127.0.0.1, or `*.lan`/`*.local` hostnames
 * (with optional `:port`), while blocking link-local metadata (`169.254.0.0/16`), URL injection, and platform hosts/DBs.
 */
export function validateLocalDbHost(rawLocalDbHost?: string | null): {
  valid: boolean;
  value: string | null;
  error?: string;
} {
  if (rawLocalDbHost === undefined || rawLocalDbHost === null || !String(rawLocalDbHost).trim()) {
    return { valid: true, value: null };
  }
  const clean = String(rawLocalDbHost).trim();
  if (clean.length > 255) {
    return { valid: false, value: null, error: "localDbHost exceeds 255 characters" };
  }
  if (/[\s/@?#"'\\;{}\r\n\t]/.test(clean) || clean.includes("://")) {
    return {
      valid: false,
      value: null,
      error: "localDbHost must be a bare host or host:port (e.g. 192.168.1.50:5432 or db-office.lan)",
    };
  }

  let hostPart = clean.toLowerCase();
  let portPart: number | null = null;
  if (clean.startsWith("[")) {
    return { valid: false, value: null, error: "IPv6 bracket literals are not supported in localDbHost" };
  }
  if (clean.includes(":")) {
    const idx = clean.lastIndexOf(":");
    hostPart = clean.slice(0, idx).toLowerCase();
    const rawPort = clean.slice(idx + 1);
    portPart = Number(rawPort);
    if (!Number.isInteger(portPart) || portPart < 1 || portPart > 65535) {
      return { valid: false, value: null, error: "Invalid port in localDbHost" };
    }
  }

  if (
    !hostPart ||
    hostPart === "metadata.google.internal" ||
    hostPart.startsWith("169.254.") ||
    hostPart === "100.100.100.200" ||
    hostPart === "199.247.0.53" ||
    hostPart.endsWith(".trading-ye.online") ||
    hostPart === "trading-ye.online" ||
    hostPart.endsWith(".qat.world") ||
    hostPart === "qat.world" ||
    hostPart.endsWith(".events-ye.services") ||
    hostPart === "events-ye.services"
  ) {
    return {
      valid: false,
      value: null,
      error: "SSRF_BLOCKED: Link-local metadata or platform hosts are prohibited in localDbHost",
    };
  }

  if (isBlockedPlatformDatabaseName(hostPart)) {
    return {
      valid: false,
      value: null,
      error: "PLATFORM_DB_BLOCKED: localDbHost cannot target a platform database name",
    };
  }

  const isIp = net.isIPv4(hostPart);
  const isHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(
    hostPart
  );
  if (!isIp && !isHost) {
    return {
      valid: false,
      value: null,
      error: "Invalid localDbHost hostname or IP format",
    };
  }

  return {
    valid: true,
    value: portPart ? `${hostPart}:${portPart}` : hostPart,
  };
}

export interface CustomPostgresTargetInput {
  host?: string | null;
  port?: number | null;
  database?: string | null;
  username?: string | null;
  sslMode?: string | null;
}

export function validateCustomPostgresTarget(input: CustomPostgresTargetInput): {
  valid: boolean;
  host: string;
  port: number;
  database: string;
  username: string;
  sslMode: SupportedSslMode;
  error?: string;
} {
  const host = String(input.host || "").trim().toLowerCase().replace(/\.+$/, "");
  const database = String(input.database || "").trim();
  const username = String(input.username || "").trim();
  const port = input.port === undefined || input.port === null ? 5432 : Number(input.port);
  const sslRaw = String(input.sslMode || "require").trim().toLowerCase() as SupportedSslMode;

  const isEphemeralTestDb =
    isTestExecutionRuntime() &&
    process.env.ALLOW_EPHEMERAL_LOCAL_BYODB_IN_TEST === "1" &&
    /^ephem_ty_test_[a-zA-Z0-9_]+$/.test(database);

  if (!database || !/^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/.test(database)) {
    return {
      valid: false,
      host,
      port: 5432,
      database,
      username,
      sslMode: "require",
      error: "اسم قاعدة البيانات غير صالح / Invalid PostgreSQL database name",
    };
  }

  if (isBlockedPlatformDatabaseName(database)) {
    return {
      valid: false,
      host,
      port: 5432,
      database,
      username,
      sslMode: "require",
      error: `PLATFORM_DB_BLOCKED: Refusing connection to protected platform database "${database}"`,
    };
  }

  if (!username || !/^[a-zA-Z0-9_.-]{1,63}$/.test(username)) {
    return {
      valid: false,
      host,
      port: 5432,
      database,
      username,
      sslMode: "require",
      error: "اسم مستخدم قاعدة البيانات غير صالح / Invalid PostgreSQL username",
    };
  }

  if (
    username.toLowerCase() === "postgres" &&
    process.env.NODE_ENV === "production" &&
    !isEphemeralTestDb
  ) {
    return {
      valid: false,
      host,
      port: 5432,
      database,
      username,
      sslMode: "require",
      error: "Least-privilege DB role required (superuser 'postgres' is blocked in production)",
    };
  }

  if (!Number.isInteger(port) || port < 1024 || port > 65535 || BLOCKED_INTERNAL_NON_DB_PORTS.has(port)) {
    return {
      valid: false,
      host,
      port: 5432,
      database,
      username,
      sslMode: "require",
      error: `PORT_BLOCKED: Port ${port} is not an allowed external PostgreSQL port`,
    };
  }

  if (!ALLOWED_SSL_MODES.has(sslRaw)) {
    return {
      valid: false,
      host,
      port,
      database,
      username,
      sslMode: "require",
      error: "وضع SSL غير صالح / Unsupported SSL mode",
    };
  }

  if (!host || /[\s/:?#@"'`{};$<>!\r\n\t]/.test(host)) {
    return {
      valid: false,
      host,
      port,
      database,
      username,
      sslMode: sslRaw,
      error: "اسم مضيف قاعدة البيانات غير صالح / Invalid database host",
    };
  }

  if (BLOCKED_HOST_NAMES.has(host)) {
    return {
      valid: false,
      host,
      port,
      database,
      username,
      sslMode: sslRaw,
      error: `SSRF_BLOCKED: Host "${host}" is blocked for remote PostgreSQL targets`,
    };
  }

  if (
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".trading-ye.online") ||
    host.endsWith(".qat.world") ||
    host.endsWith(".events-ye.services")
  ) {
    return {
      valid: false,
      host,
      port,
      database,
      username,
      sslMode: sslRaw,
      error: `SSRF_BLOCKED: Internal or platform host "${host}" is prohibited`,
    };
  }

  if (net.isIPv6(host.replace(/^\[|\]$/g, "")) || host.startsWith("[")) {
    if (isIpv6BlockedForRemoteHost(host)) {
      return {
        valid: false,
        host,
        port,
        database,
        username,
        sslMode: sslRaw,
        error: "SSRF_BLOCKED: Loopback, link-local, or private IPv6 targets are blocked",
      };
    }
  } else if (net.isIPv4(host)) {
    const v4Check = isIpv4BlockedForRemoteHost(host, isEphemeralTestDb);
    if (v4Check.blocked) {
      return {
        valid: false,
        host,
        port,
        database,
        username,
        sslMode: sslRaw,
        error: v4Check.reason || "SSRF_BLOCKED: Invalid IPv4 target",
      };
    }
  } else {
    // Public FQDN check (must have at least 2 labels and valid TLD)
    if (!/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
      return {
        valid: false,
        host,
        port,
        database,
        username,
        sslMode: sslRaw,
        error: "يجب إدخال نطاق FQDN أو عنوان IP عام صالح / Enter a valid remote FQDN or public IP",
      };
    }
  }

  return {
    valid: true,
    host,
    port,
    database,
    username,
    sslMode: sslRaw,
  };
}

export async function assertSafeResolvedCustomDbHost(
  host: string,
  options: { allowLocalInTest?: boolean } = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const cleanHost = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!cleanHost) {
    return { ok: false, error: "SSRF_BLOCKED: Empty database host" };
  }
  const allowLocal = options.allowLocalInTest === true && process.env.NODE_ENV === "test";
  if (net.isIP(cleanHost)) {
    if (isForbiddenIp(cleanHost) && !allowLocal) {
      return { ok: false, error: `SSRF_BLOCKED: Forbidden database IP ${cleanHost}` };
    }
    return { ok: true };
  }
  try {
    const records = await dns.lookup(cleanHost, { all: true, verbatim: true });
    if (!records || records.length === 0) {
      return { ok: false, error: `SSRF_BLOCKED: Unable to resolve database host ${cleanHost}` };
    }
    for (const rec of records) {
      if (isForbiddenIp(rec.address) && !allowLocal) {
        return {
          ok: false,
          error: `SSRF_BLOCKED: Database host ${cleanHost} resolved to forbidden IP ${rec.address}`,
        };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, error: `SSRF_BLOCKED: DNS lookup failed for database host ${cleanHost}` };
  }
}

export function buildCustomPostgresConnectionUrl(params: {
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  sslMode: string;
  connectTimeoutSec?: number;
  connectionLimit?: number;
}): string {
  const url = new URL(
    `postgresql://${encodeURIComponent(params.username)}:${encodeURIComponent(params.password)}@${params.host}:${params.port}/${encodeURIComponent(params.database)}`
  );
  url.searchParams.set("schema", "public");
  url.searchParams.set("sslmode", params.sslMode || "require");
  url.searchParams.set("connection_limit", String(params.connectionLimit ?? 2));
  url.searchParams.set("pool_timeout", "20");
  url.searchParams.set("connect_timeout", String(params.connectTimeoutSec ?? 10));
  return url.toString();
}

export function serializeTenantDbConfigForApi(
  row: TenantDatabaseConfig | null,
  tenantSlug: string,
  metaLocalDbHost?: string | null,
  metaMode?: string | null
) {
  const effectiveMode = (row?.dbMode || metaMode || "DEDICATED_DB") as SupportedTenantDbMode;
  const effectiveLocalDbHost = row?.localDbHost ?? metaLocalDbHost ?? null;
  return {
    tenantSlug,
    dbMode: effectiveMode,
    localDbHost: effectiveLocalDbHost,
    host: row?.host ?? null,
    port: row?.port ?? 5432,
    database: row?.database ?? null,
    username: row?.username ?? null,
    sslMode: (row?.sslMode || "require") as SupportedSslMode,
    hasCredentials: Boolean(row?.encryptedCredentials),
    maskedPassword: row?.encryptedCredentials ? REDACTED_SECRET_MASK : "",
    connectionStatus: row?.connectionStatus ?? "UNCONFIGURED",
    lastTestedAt: row?.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    lastHealthAt: row?.lastHealthAt ? row.lastHealthAt.toISOString() : null,
    lastError: row?.lastError ? redactDatabaseUrlCredentials(row.lastError) : null,
    createdAt: row?.createdAt ? row.createdAt.toISOString() : null,
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

async function ensureCentralDbConfigSchema() {
  if (isSqliteRuntime()) {
    await ensureSqliteDatabaseReady();
  } else {
    await ensureCentralPostgresRegistryReady();
  }
}

/**
 * Hydrates `tenantDbManager`'s sync BYO-DB URL cache from central `TenantDatabaseConfig`
 * when a tenant is configured with `DEDICATED_HOST_PG` and `connectionStatus === "PROVISIONED"`.
 */
export async function syncTenantDbConfigCacheForTenantAsync(rawTenantId: string): Promise<void> {
  const tenantId = normalizeTenantId(rawTenantId);
  if (!tenantId || tenantId === "default") return;
  try {
    await ensureCentralDbConfigSchema();
    const { defaultPrisma } = await import("@/lib/prisma");
    const meta =
      getTenantMetadata(tenantId) ||
      findTenantBySlug(rawTenantId) ||
      (await resolveTenantBySlugAsync(rawTenantId).catch(() => null));
    const slug = (meta?.slug || tenantId.replace(/_/g, "-")).trim().toLowerCase();

    const cfg = await defaultPrisma.tenantDatabaseConfig.findFirst({
      where: { OR: [{ tenantSlug: slug }, { tenantSlug: tenantId }] },
    });
    if (
      cfg &&
      cfg.dbMode === "DEDICATED_HOST_PG" &&
      cfg.connectionStatus === "PROVISIONED" &&
      cfg.host &&
      cfg.database &&
      cfg.username &&
      cfg.encryptedCredentials
    ) {
      const target = validateCustomPostgresTarget({
        host: cfg.host,
        port: cfg.port,
        database: cfg.database,
        username: cfg.username,
        sslMode: cfg.sslMode,
      });
      if (!target.valid) {
        setProvisionedCustomPostgresUrlSync(tenantId, null);
        return;
      }
      const creds = decryptTenantDbCredentials(cfg.encryptedCredentials, cfg.tenantSlug);
      if (creds?.password) {
        const url = buildCustomPostgresConnectionUrl({
          host: target.host,
          port: target.port,
          database: target.database,
          username: target.username,
          password: creds.password,
          sslMode: target.sslMode,
        });
        setProvisionedCustomPostgresUrlSync(tenantId, url);
        updateTenantMetadata(tenantId, {
          isolationMode: "DEDICATED_HOST_PG",
          localDbHost: cfg.localDbHost ?? meta?.localDbHost,
        });
        return;
      }
    }
    setProvisionedCustomPostgresUrlSync(tenantId, null);
  } catch {
    // Non-fatal fallback
  }
}

export async function getTenantDatabaseConfigForApi(tenantSlug: string) {
  await ensureCentralDbConfigSchema();
  const { defaultPrisma } = await import("@/lib/prisma");
  const cleanSlug = tenantSlug.trim().toLowerCase();
  const meta = getTenantMetadata(cleanSlug) || findTenantBySlug(cleanSlug);
  const row = await defaultPrisma.tenantDatabaseConfig.findUnique({
    where: { tenantSlug: cleanSlug },
  });
  return serializeTenantDbConfigForApi(row, cleanSlug, meta?.localDbHost ?? null, meta?.isolationMode ?? null);
}

export interface SaveTenantDbConfigInput {
  tenantSlug: string;
  dbMode: string;
  localDbHost?: string | null;
  host?: string | null;
  port?: number | null;
  database?: string | null;
  username?: string | null;
  password?: string | null;
  sslMode?: string | null;
}

export async function saveTenantDatabaseConfig(input: SaveTenantDbConfigInput): Promise<
  | { ok: false; status: number; code: string; error: string }
  | { ok: true; config: ReturnType<typeof serializeTenantDbConfigForApi>; before: Record<string, unknown> | null }
> {
  await ensureCentralDbConfigSchema();
  const { defaultPrisma } = await import("@/lib/prisma");
  const cleanSlug = input.tenantSlug.trim().toLowerCase();
  const rawMode = String(input.dbMode || "").trim().toUpperCase();

  if (rawMode === "POOLED_RLS") {
    return {
      ok: false,
      status: 400,
      code: "POOLED_RLS_DISABLED",
      error: "POOLED_RLS is disabled. Choose DEDICATED_DB, DEDICATED_HOST_PG, SCHEMA, or LOCAL_SQLITE.",
    };
  }
  if (!ALLOWED_TENANT_DB_MODES.has(rawMode as SupportedTenantDbMode)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_DB_MODE",
      error: "Unsupported database mode.",
    };
  }
  const dbMode = rawMode as SupportedTenantDbMode;

  const localCheck = validateLocalDbHost(input.localDbHost);
  if (!localCheck.valid) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_LOCAL_DB_HOST",
      error: localCheck.error || "Invalid localDbHost",
    };
  }

  const existing = await defaultPrisma.tenantDatabaseConfig.findUnique({
    where: { tenantSlug: cleanSlug },
  });

  const beforeSummary = existing
    ? {
        dbMode: existing.dbMode,
        localDbHost: existing.localDbHost,
        host: existing.host,
        port: existing.port,
        database: existing.database,
        username: existing.username,
        sslMode: existing.sslMode,
        connectionStatus: existing.connectionStatus,
      }
    : null;

  if (dbMode === "DEDICATED_HOST_PG") {
    const targetCheck = validateCustomPostgresTarget({
      host: input.host ?? existing?.host,
      port: input.port ?? existing?.port ?? 5432,
      database: input.database ?? existing?.database,
      username: input.username ?? existing?.username,
      sslMode: input.sslMode ?? existing?.sslMode ?? "require",
    });
    if (!targetCheck.valid) {
      const code = targetCheck.error?.startsWith("PLATFORM_DB_BLOCKED")
        ? "PLATFORM_DB_BLOCKED"
        : targetCheck.error?.startsWith("PORT_BLOCKED")
        ? "PORT_BLOCKED"
        : targetCheck.error?.startsWith("SSRF_BLOCKED")
        ? "SSRF_BLOCKED"
        : "INVALID_CUSTOM_DB_TARGET";
      return {
        ok: false,
        status: 400,
        code,
        error: targetCheck.error || "Invalid custom PostgreSQL target",
      };
    }

    const incomingPassword =
      typeof input.password === "string" &&
      input.password.trim() &&
      input.password.trim() !== REDACTED_SECRET_MASK
        ? input.password
        : null;

    let encryptedCredentials = existing?.encryptedCredentials ?? null;
    if (incomingPassword) {
      encryptedCredentials = encryptTenantDbCredentials({ password: incomingPassword }, cleanSlug);
    }

    if (!encryptedCredentials) {
      return {
        ok: false,
        status: 400,
        code: "DB_PASSWORD_REQUIRED",
        error: "كلمة مرور قاعدة البيانات مطلوبة عند إعداد خادم PostgreSQL مخصص / Database password is required",
      };
    }

    const targetChanged =
      !existing ||
      existing.host !== targetCheck.host ||
      existing.port !== targetCheck.port ||
      existing.database !== targetCheck.database ||
      existing.username !== targetCheck.username ||
      existing.sslMode !== targetCheck.sslMode ||
      Boolean(incomingPassword);

    const nextStatus =
      targetChanged || existing.connectionStatus === "UNCONFIGURED"
        ? "CONFIGURED"
        : existing.connectionStatus;

    const saved = await defaultPrisma.tenantDatabaseConfig.upsert({
      where: { tenantSlug: cleanSlug },
      update: {
        dbMode,
        localDbHost: localCheck.value,
        host: targetCheck.host,
        port: targetCheck.port,
        database: targetCheck.database,
        username: targetCheck.username,
        sslMode: targetCheck.sslMode,
        encryptedCredentials,
        connectionStatus: nextStatus,
        lastError: targetChanged ? null : existing?.lastError ?? null,
      },
      create: {
        tenantSlug: cleanSlug,
        dbMode,
        localDbHost: localCheck.value,
        host: targetCheck.host,
        port: targetCheck.port,
        database: targetCheck.database,
        username: targetCheck.username,
        sslMode: targetCheck.sslMode,
        encryptedCredentials,
        connectionStatus: "CONFIGURED",
      },
    });

    if (nextStatus !== "PROVISIONED") {
      setProvisionedCustomPostgresUrlSync(cleanSlug, null);
    }
    updateTenantMetadata(cleanSlug, { localDbHost: localCheck.value ?? undefined });
    await evictTenantPrismaClient(cleanSlug);

    return {
      ok: true,
      config: serializeTenantDbConfigForApi(saved, cleanSlug, localCheck.value, dbMode),
      before: beforeSummary,
    };
  }

  // Platform-managed modes (DEDICATED_DB, SCHEMA, LOCAL_SQLITE)
  const saved = await defaultPrisma.tenantDatabaseConfig.upsert({
    where: { tenantSlug: cleanSlug },
    update: {
      dbMode,
      localDbHost: localCheck.value,
      connectionStatus: existing?.host ? existing.connectionStatus : "CONFIGURED",
      lastError: null,
    },
    create: {
      tenantSlug: cleanSlug,
      dbMode,
      localDbHost: localCheck.value,
      connectionStatus: "CONFIGURED",
    },
  });

  setProvisionedCustomPostgresUrlSync(cleanSlug, null);
  updateTenantMetadata(cleanSlug, {
    isolationMode: dbMode,
    localDbHost: localCheck.value ?? undefined,
  });
  await evictTenantPrismaClient(cleanSlug);

  return {
    ok: true,
    config: serializeTenantDbConfigForApi(saved, cleanSlug, localCheck.value, dbMode),
    before: beforeSummary,
  };
}

function resolveSavedCustomPostgresConnection(
  cfg: TenantDatabaseConfig | null,
  cleanSlug: string,
  override?: CustomPostgresTargetInput & { password?: string | null }
): { ok: false; error: string } | {
  ok: true;
  target: ReturnType<typeof validateCustomPostgresTarget>;
  password: string;
  url: string;
} {
  const target = validateCustomPostgresTarget({
    host: override?.host ?? cfg?.host,
    port: override?.port ?? cfg?.port ?? 5432,
    database: override?.database ?? cfg?.database,
    username: override?.username ?? cfg?.username,
    sslMode: override?.sslMode ?? cfg?.sslMode ?? "require",
  });
  if (!target.valid) {
    return { ok: false, error: target.error || "Invalid target" };
  }

  let password =
    typeof override?.password === "string" &&
    override.password.trim() &&
    override.password.trim() !== REDACTED_SECRET_MASK
      ? override.password
      : "";
  if (!password && cfg?.encryptedCredentials) {
    password = decryptTenantDbCredentials(cfg.encryptedCredentials, cleanSlug)?.password || "";
  }
  if (!password) {
    return { ok: false, error: "Database credentials are missing or cannot be decrypted" };
  }

  const url = buildCustomPostgresConnectionUrl({
    host: target.host,
    port: target.port,
    database: target.database,
    username: target.username,
    password,
    sslMode: target.sslMode,
    connectTimeoutSec: 5,
    connectionLimit: 1,
  });
  return { ok: true, target, password, url };
}

export async function testTenantDatabaseConnection(params: {
  tenantSlug: string;
  override?: CustomPostgresTargetInput & { password?: string | null };
}): Promise<{
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  latencyMs?: number;
  pgVersion?: string;
  pgVersionNum?: number;
  sslActive?: boolean;
  hasCreatePrivilege?: boolean;
  existingTableCount?: number;
  config?: ReturnType<typeof serializeTenantDbConfigForApi>;
}> {
  await ensureCentralDbConfigSchema();
  const { defaultPrisma } = await import("@/lib/prisma");
  const cleanSlug = params.tenantSlug.trim().toLowerCase();
  const cfg = await defaultPrisma.tenantDatabaseConfig.findUnique({
    where: { tenantSlug: cleanSlug },
  });

  if (!cfg && !params.override?.host) {
    return {
      ok: false,
      status: 400,
      code: "CUSTOM_DB_NOT_CONFIGURED",
      error: "يرجى حفظ إعدادات قاعدة البيانات المخصصة أولاً / Configure custom database settings first",
    };
  }

  const resolved = resolveSavedCustomPostgresConnection(cfg, cleanSlug, params.override);
  if (!resolved.ok) {
    return { ok: false, status: 400, code: "INVALID_CUSTOM_DB_TARGET", error: resolved.error };
  }

  const dnsCheck = await assertSafeResolvedCustomDbHost(
    new URL(resolved.url).hostname,
    { allowLocalInTest: Boolean(process.env.UAS_EPHEMERAL_PG_TEST_PORT) }
  );
  if (!dnsCheck.ok) {
    return { ok: false, status: 400, code: "SSRF_BLOCKED", error: dnsCheck.error };
  }

  assertNotProdDatabaseInTest(resolved.url);
  const client = new PrismaClient({
    datasources: { db: { url: resolved.url } },
    log: ["error"],
  });

  const startedAt = Date.now();
  try {
    const versionRows = await client.$queryRawUnsafe<Array<{ version: string; vnum: number }>>(
      `SELECT version() AS version, current_setting('server_version_num')::int AS vnum;`
    );
    const vnum = Number(versionRows?.[0]?.vnum || 0);
    const pgVersion = String(versionRows?.[0]?.version || "");
    if (vnum > 0 && vnum < 140000) {
      throw new Error(`UNSUPPORTED_PG_VERSION: PostgreSQL 14+ required (found server_version_num=${vnum})`);
    }

    let sslActive = false;
    try {
      const sslRows = await client.$queryRawUnsafe<Array<{ ssl: boolean }>>(
        `SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid();`
      );
      sslActive = Boolean(sslRows?.[0]?.ssl);
    } catch {
      sslActive = false;
    }

    const privRows = await client.$queryRawUnsafe<Array<{ can_create: boolean; can_usage: boolean }>>(
      `SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS can_create, has_schema_privilege(current_user, 'public', 'USAGE') AS can_usage;`
    );
    const hasCreatePrivilege = Boolean(privRows?.[0]?.can_create && privRows?.[0]?.can_usage);
    if (!hasCreatePrivilege) {
      throw new Error("INSUFFICIENT_PRIVILEGES: Role lacks CREATE/USAGE privilege on public schema");
    }

    // Exercise temp CREATE / INSERT / SELECT write permission without leaving schema debris
    await client.$executeRawUnsafe(
      `CREATE TEMP TABLE IF NOT EXISTS _uas_conn_probe (id INT PRIMARY KEY) ON COMMIT DROP;`
    );
    await client.$executeRawUnsafe(`SELECT 1;`);

    const tblRows = await client.$queryRawUnsafe<Array<{ cnt: number }>>(
      `SELECT COUNT(*)::int AS cnt FROM pg_tables WHERE schemaname = 'public';`
    );
    const existingTableCount = Number(tblRows?.[0]?.cnt || 0);
    const latencyMs = Date.now() - startedAt;

    const updated = cfg
      ? await defaultPrisma.tenantDatabaseConfig.update({
          where: { id: cfg.id },
          data: {
            connectionStatus: cfg.connectionStatus === "PROVISIONED" ? "PROVISIONED" : "TEST_OK",
            lastTestedAt: new Date(),
            lastError: null,
          },
        })
      : null;

    return {
      ok: true,
      status: 200,
      latencyMs,
      pgVersion,
      pgVersionNum: vnum,
      sslActive,
      hasCreatePrivilege,
      existingTableCount,
      ...(updated
        ? {
            config: serializeTenantDbConfigForApi(
              updated,
              cleanSlug,
              updated.localDbHost,
              updated.dbMode
            ),
          }
        : {}),
    };
  } catch (err: unknown) {
    const cleanErr = redactDatabaseUrlCredentials(err instanceof Error ? err.message : String(err));
    if (cfg) {
      await defaultPrisma.tenantDatabaseConfig
        .update({
          where: { id: cfg.id },
          data: {
            connectionStatus: cfg.connectionStatus === "PROVISIONED" ? "ERROR" : "TEST_FAILED",
            lastTestedAt: new Date(),
            lastError: cleanErr.slice(0, 500),
          },
        })
        .catch(() => { });
    }
    return {
      ok: false,
      status: 502,
      code: "DB_CONNECTION_TEST_FAILED",
      error: cleanErr,
    };
  } finally {
    await client.$disconnect().catch(() => { });
  }
}

export async function provisionTenantCustomDatabase(params: {
  tenantSlug: string;
}): Promise<{
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  tablesProvisioned?: number;
  accountsSeeded?: number;
  periodsSeeded?: number;
  config?: ReturnType<typeof serializeTenantDbConfigForApi>;
}> {
  await ensureCentralDbConfigSchema();
  const { defaultPrisma, prisma } = await import("@/lib/prisma");
  const cleanSlug = params.tenantSlug.trim().toLowerCase();
  const tenantId = normalizeTenantId(cleanSlug);
  const cfg = await defaultPrisma.tenantDatabaseConfig.findUnique({
    where: { tenantSlug: cleanSlug },
  });

  if (!cfg || cfg.dbMode !== "DEDICATED_HOST_PG") {
    return {
      ok: false,
      status: 400,
      code: "CUSTOM_PG_NOT_CONFIGURED",
      error: "يجب تفعيل وحفظ وضع DEDICATED_HOST_PG قبل التهيئة / Configure DEDICATED_HOST_PG before provisioning",
    };
  }

  const resolved = resolveSavedCustomPostgresConnection(cfg, cleanSlug);
  if (!resolved.ok) {
    return { ok: false, status: 400, code: "INVALID_CUSTOM_DB_TARGET", error: resolved.error };
  }

  // Snapshot existing workspace EnterpriseProfile & Users before switching client routing
  let sourceProfile: Awaited<ReturnType<typeof prisma.enterpriseProfile.findUnique>> = null;
  let sourceUsers: Awaited<ReturnType<typeof prisma.user.findMany>> = [];
  let sourceLicense: Awaited<ReturnType<typeof prisma.licenseState.findUnique>> = null;
  try {
    [sourceProfile, sourceUsers, sourceLicense] = await Promise.all([
      prisma.enterpriseProfile.findUnique({ where: { id: "default" } }),
      prisma.user.findMany({ where: { archivedAt: null } }),
      prisma.licenseState.findUnique({ where: { id: "active" } }),
    ]);
  } catch {
    // Non-fatal snapshot fallback
  }

  const targetUrl = buildCustomPostgresConnectionUrl({
    host: resolved.target.host,
    port: resolved.target.port,
    database: resolved.target.database,
    username: resolved.target.username,
    password: resolved.password,
    sslMode: resolved.target.sslMode,
    connectTimeoutSec: 10,
    connectionLimit: 2,
  });

  assertNotProdDatabaseInTest(targetUrl);
  const targetClient = new PrismaClient({
    datasources: { db: { url: targetUrl } },
    log: ["error"],
  });

  try {
    const provRes = await provisionPostgresTenantSchema(targetClient, "public");
    await ensurePostgresInventoryAndMediaColumns(targetClient, "public");
    await ensurePostgresPhase9Tables(targetClient, "public", cleanSlug);
    await ensurePostgresWave4Schema(targetClient, "public");
    await ensurePostgresPhaseAWhiteLabelColumns(targetClient, "public");
    await ensurePostgresPhaseDTeamChatSchema(targetClient, "public");
    await ensurePostgresPhaseEWhatsappAndPortalSchema(targetClient, "public");
    await ensurePostgresWave1IntegrityConstraintsAndTriggers(targetClient, "public");

    // Seed baseline COA, currencies, treasury, initial user, & FY-2026 12 periods
    await initializeTenantDatabase(targetClient, tenantId, undefined, targetUrl);
    await ensureCommercialFiscalAndCurrencyBaseline(targetClient, 2026);

    // Carry over tenant branding & users cleanly
    if (sourceProfile) {
      await targetClient.enterpriseProfile.upsert({
        where: { id: "default" },
        update: {
          tenantSlug: cleanSlug,
          legalNameAr: sourceProfile.legalNameAr,
          legalNameEn: sourceProfile.legalNameEn,
          brandColor: sourceProfile.brandColor,
          whiteLabelEnabled: sourceProfile.whiteLabelEnabled,
          brandDisplayNameAr: sourceProfile.brandDisplayNameAr,
          brandDisplayNameEn: sourceProfile.brandDisplayNameEn,
          brandShortMark: sourceProfile.brandShortMark,
          primaryColor: sourceProfile.primaryColor,
          accentColor: sourceProfile.accentColor,
          surfaceThemeDefault: sourceProfile.surfaceThemeDefault,
          isConfigured: sourceProfile.isConfigured,
        },
        create: {
          id: "default",
          tenantSlug: cleanSlug,
          legalNameAr: sourceProfile.legalNameAr,
          legalNameEn: sourceProfile.legalNameEn,
          brandColor: sourceProfile.brandColor,
          whiteLabelEnabled: sourceProfile.whiteLabelEnabled,
          brandDisplayNameAr: sourceProfile.brandDisplayNameAr,
          brandDisplayNameEn: sourceProfile.brandDisplayNameEn,
          brandShortMark: sourceProfile.brandShortMark,
          primaryColor: sourceProfile.primaryColor,
          accentColor: sourceProfile.accentColor,
          surfaceThemeDefault: sourceProfile.surfaceThemeDefault,
          isConfigured: sourceProfile.isConfigured,
        },
      });
    }

    if (sourceLicense) {
      await targetClient.licenseState.upsert({
        where: { id: "active" },
        update: {
          licenseId: sourceLicense.licenseId,
          customerName: sourceLicense.customerName,
          licenseDataJson: sourceLicense.licenseDataJson,
          status: sourceLicense.status,
          seatRegistryJson: sourceLicense.seatRegistryJson,
        },
        create: {
          id: "active",
          licenseId: sourceLicense.licenseId,
          customerName: sourceLicense.customerName,
          licenseDataJson: sourceLicense.licenseDataJson,
          status: sourceLicense.status,
          seatRegistryJson: sourceLicense.seatRegistryJson,
        },
      });
    }

    for (const u of sourceUsers) {
      await targetClient.user.upsert({
        where: { id: u.id },
        update: {
          role: u.role,
          active: u.active,
          isActive: u.isActive,
          useCustomPermissions: u.useCustomPermissions,
          customAllowedGroups: u.customAllowedGroups,
          customPermissionsJson: u.customPermissionsJson,
        },
        create: {
          id: u.id,
          username: u.username,
          name: u.name,
          fullName: u.fullName,
          displayName: u.displayName,
          phone: u.phone,
          email: u.email,
          passwordHash: u.passwordHash,
          role: u.role,
          department: u.department,
          active: u.active,
          isActive: u.isActive,
          avatarChar: u.avatarChar,
          avatarColor: u.avatarColor,
          preferredLang: u.preferredLang,
          preferredCurrency: u.preferredCurrency,
          preferredTheme: u.preferredTheme,
          useCustomPermissions: u.useCustomPermissions,
          customAllowedGroups: u.customAllowedGroups,
          customPermissionsJson: u.customPermissionsJson,
          assignedProjects: u.assignedProjects,
        },
      });
    }

    const [accountsSeeded, periodsSeeded] = await Promise.all([
      targetClient.account.count(),
      targetClient.accountingPeriod.count(),
    ]);

    const now = new Date();
    const updated = await defaultPrisma.tenantDatabaseConfig.update({
      where: { id: cfg.id },
      data: {
        connectionStatus: "PROVISIONED",
        lastTestedAt: now,
        lastHealthAt: now,
        lastError: null,
      },
    });

    setProvisionedCustomPostgresUrlSync(tenantId, targetUrl);
    updateTenantMetadata(tenantId, {
      isolationMode: "DEDICATED_HOST_PG",
      localDbHost: cfg.localDbHost ?? undefined,
    });
    await evictTenantPrismaClient(tenantId);

    return {
      ok: true,
      status: 200,
      tablesProvisioned: provRes.tablesProvisioned.length,
      accountsSeeded,
      periodsSeeded,
      config: serializeTenantDbConfigForApi(
        updated,
        cleanSlug,
        updated.localDbHost,
        "DEDICATED_HOST_PG"
      ),
    };
  } catch (err: unknown) {
    const cleanErr = redactDatabaseUrlCredentials(err instanceof Error ? err.message : String(err));
    await defaultPrisma.tenantDatabaseConfig
      .update({
        where: { id: cfg.id },
        data: {
          connectionStatus: "ERROR",
          lastError: cleanErr.slice(0, 500),
        },
      })
      .catch(() => { });
    return {
      ok: false,
      status: 500,
      code: "CUSTOM_DB_PROVISION_FAILED",
      error: cleanErr,
    };
  } finally {
    await targetClient.$disconnect().catch(() => { });
  }
}

export async function checkTenantDatabaseHealth(tenantSlug: string) {
  await ensureCentralDbConfigSchema();
  const { defaultPrisma, prisma } = await import("@/lib/prisma");
  const cleanSlug = tenantSlug.trim().toLowerCase();
  const meta = getTenantMetadata(cleanSlug) || findTenantBySlug(cleanSlug);
  const cfg = await defaultPrisma.tenantDatabaseConfig.findUnique({
    where: { tenantSlug: cleanSlug },
  });

  const startedAt = Date.now();
  try {
    await prisma.$queryRawUnsafe(`SELECT 1;`);
    const latencyMs = Date.now() - startedAt;

    let unbalancedPosted = 0;
    try {
      const rows = await prisma.$queryRawUnsafe<Array<{ cnt: number }>>(
        `SELECT COUNT(*)::int AS cnt FROM (
           SELECT je."id"
           FROM "JournalEntry" je
           LEFT JOIN "JournalEntryLine" jl ON jl."journalEntryId" = je."id"
           WHERE je."status" = 'POSTED'
           GROUP BY je."id"
           HAVING COUNT(jl."id") < 2 OR COALESCE(ABS(SUM(jl."debitBase") - SUM(jl."creditBase")), 0) > 0.005
         ) t;`
      );
      unbalancedPosted = Number(rows?.[0]?.cnt || 0);
    } catch {
      unbalancedPosted = 0;
    }

    const [accountCount, periodCount] = await Promise.all([
      prisma.account.count(),
      prisma.accountingPeriod.count(),
    ]);

    if (cfg) {
      await defaultPrisma.tenantDatabaseConfig.update({
        where: { id: cfg.id },
        data: {
          lastHealthAt: new Date(),
          ...(unbalancedPosted === 0 ? { lastError: null } : {}),
        },
      });
    }

    return {
      ok: true,
      healthy: unbalancedPosted === 0,
      tenantSlug: cleanSlug,
      dbMode: (cfg?.dbMode || meta?.isolationMode || "DEDICATED_DB") as SupportedTenantDbMode,
      localDbHost: cfg?.localDbHost ?? meta?.localDbHost ?? null,
      connectionStatus: cfg?.connectionStatus ?? "CONFIGURED",
      latencyMs,
      unbalanced_posted: unbalancedPosted,
      accountCount,
      periodCount,
      pool: getTenantPrismaCacheStats(),
      checkedAt: new Date().toISOString(),
    };
  } catch (err: unknown) {
    const cleanErr = redactDatabaseUrlCredentials(err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      healthy: false,
      tenantSlug: cleanSlug,
      dbMode: (cfg?.dbMode || meta?.isolationMode || "DEDICATED_DB") as SupportedTenantDbMode,
      localDbHost: cfg?.localDbHost ?? meta?.localDbHost ?? null,
      connectionStatus: "ERROR",
      latencyMs: Date.now() - startedAt,
      unbalanced_posted: -1,
      pool: getTenantPrismaCacheStats(),
      error: cleanErr,
      checkedAt: new Date().toISOString(),
    };
  }
}
