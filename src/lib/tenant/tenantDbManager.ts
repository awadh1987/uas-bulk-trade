import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { assertNotProdDatabaseInTest } from "@/lib/testDbGuard";
import { STANDARD_COA_NODES } from "@/lib/accounting/coaCatalog";
import { EMBEDDED_SQLITE_MIGRATION_SQL } from "@/lib/sqliteInitSql";
import { resolveDefaultCloudDomain } from "@/lib/serverConnection";
import { hashPassword } from "@/lib/serverBootstrap";
import {
  ensureSqliteAdditiveSchema,
  isSqliteRuntime,
  resolveSqliteFilePath,
} from "@/lib/sqliteBootstrap";
import {
  buildPostgresPortalDdlStatements,
  ensureDefaultPortalSettingsRow,
} from "@/lib/clientPortal/ensurePortalSchema";
import { normalizeTenantId } from "./tenantContext";
import { ensureCommercialTenantDefaults } from "./commercialBootstrapDefaults";
import {
  ensureTenantRegistered,
  findTenantBySlug,
  getTenantMetadata,
  updateTenantMetadata,
} from "./tenantRegistry";

export interface TenantInitOptions {
  adminUsername?: string;
  adminEmail?: string;
  adminPassword?: string;
  adminName?: string;
  forceReinitialize?: boolean;
}

interface CachedTenantClientEntry {
  client: PrismaClient;
  dbUrl: string;
  lastUsedAt: number;
  createdAt: number;
}

const tenantPrismaCache = new Map<string, CachedTenantClientEntry>();
const readyTenantDbUrls = new Set<string>();
const pendingTenantInitializations = new Map<string, Promise<PrismaClient>>();
const provisionedCustomPostgresUrlCache = new Map<string, string>();
let lastIdleSweepAtMs = 0;

export function setProvisionedCustomPostgresUrlSync(
  rawTenantId: string,
  url: string | null
): void {
  const tid = normalizeTenantId(rawTenantId);
  if (!tid || tid === "default") return;
  if (url && url.trim()) {
    provisionedCustomPostgresUrlCache.set(tid, url.trim());
  } else {
    provisionedCustomPostgresUrlCache.delete(tid);
  }
}

export function getProvisionedCustomPostgresUrlSync(rawTenantId: string): string | null {
  const tid = normalizeTenantId(rawTenantId);
  if (!tid || tid === "default") return null;
  return provisionedCustomPostgresUrlCache.get(tid) ?? null;
}

export async function evictTenantPrismaClient(rawTenantId: string): Promise<void> {
  const tid = normalizeTenantId(rawTenantId);
  const existing = tenantPrismaCache.get(tid);
  if (existing) {
    tenantPrismaCache.delete(tid);
    readyTenantDbUrls.delete(existing.dbUrl);
    await existing.client.$disconnect().catch(() => { });
  }
}

export function getMaxCachedTenantClients(): number {
  const parsed = Number(process.env.UAS_TENANT_PRISMA_MAX_CLIENTS || 8);
  return Number.isFinite(parsed) && parsed >= 2 ? Math.floor(parsed) : 8;
}

export function getTenantPrismaIdleTtlMs(): number {
  const parsed = Number(process.env.UAS_TENANT_PRISMA_IDLE_MS || 3 * 60 * 1000);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3 * 60 * 1000;
}

export function getTenantPrismaCacheStats(): {
  size: number;
  maxClients: number;
  idleTtlMs: number;
  tenantIds: string[];
} {
  return {
    size: tenantPrismaCache.size,
    maxClients: getMaxCachedTenantClients(),
    idleTtlMs: getTenantPrismaIdleTtlMs(),
    tenantIds: Array.from(tenantPrismaCache.keys()),
  };
}

/**
 * Evicts idle tenant PrismaClients beyond `idleTtlMs` and caps total cached clients via LRU.
 */
export async function evictTenantPrismaCacheIfNeeded(
  preserveTenantId?: string,
  maxAllowedSize = getMaxCachedTenantClients()
): Promise<number> {
  const now = Date.now();
  const idleMs = getTenantPrismaIdleTtlMs();
  const maxClients = Math.max(1, maxAllowedSize);
  let evicted = 0;

  // 1. Idle eviction (never evict "default" or the currently requested tenant)
  for (const [tid, entry] of Array.from(tenantPrismaCache.entries())) {
    if (tid === "default" || tid === preserveTenantId) continue;
    if (now - entry.lastUsedAt >= idleMs) {
      tenantPrismaCache.delete(tid);
      readyTenantDbUrls.delete(entry.dbUrl);
      evicted++;
      await entry.client.$disconnect().catch(() => { });
    }
  }

  // 2. LRU capacity cap eviction (Map preserves insertion/access order)
  while (tenantPrismaCache.size > maxClients) {
    let victimKey: string | null = null;
    for (const k of tenantPrismaCache.keys()) {
      if (k !== "default" && k !== preserveTenantId) {
        victimKey = k;
        break;
      }
    }
    if (!victimKey) break;
    const victim = tenantPrismaCache.get(victimKey);
    tenantPrismaCache.delete(victimKey);
    if (victim) {
      readyTenantDbUrls.delete(victim.dbUrl);
      evicted++;
      await victim.client.$disconnect().catch(() => { });
    }
  }

  return evicted;
}

function cleanEnvDatabaseUrl(raw?: string | null): string {
  return (raw || "").trim().replace(/^["']|["']$/g, "");
}

/**
 * Checks whether the active database runtime is PostgreSQL.
 */
export function isPostgresRuntime(): boolean {
  const url = cleanEnvDatabaseUrl(process.env.DATABASE_URL).toLowerCase();
  return url.startsWith("postgresql://") || url.startsWith("postgres://");
}

/**
 * Resolves the isolated PostgreSQL database name for a tenant.
 * - 'default' -> 'uas_qat_prod'
 * - 'yasser-albukli' -> 'uas_yasser_albukli'
 */
export function resolveTenantPostgresDbName(rawTenantId?: string | null): string {
  const tenantId = normalizeTenantId(rawTenantId);
  const rawBaseUrl = cleanEnvDatabaseUrl(process.env.DATABASE_URL).toLowerCase();
  const isTradingYeProd = /\/trading_ye_(?:prod|[a-z0-9_]+)(?:\?|$)/.test(rawBaseUrl);
  if (tenantId === "default") {
    return isTradingYeProd ? "trading_ye_prod" : "uas_qat_prod";
  }
  const clean = tenantId.replace(/^(?:uas_|trading_ye_)/, "");
  return `${isTradingYeProd ? "trading_ye_" : "uas_"}${clean}`;
}

/**
 * Resolves the isolated SQLite database file path (`data/tenants/<slug>.db`).
 */
export function resolveTenantSqliteFilePath(rawTenantId?: string | null): string {
  const tenantId = normalizeTenantId(rawTenantId);
  const envDataDir = (process.env.UAS_DATA_DIR || process.env.DATA_DIR || "").trim();
  let root = process.cwd();
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalizedRoot.endsWith("/.next/standalone")) {
    root = path.resolve(/*turbopackIgnore: true*/ root, "..", "..");
  }
  const dataDir = envDataDir
    ? path.resolve(/*turbopackIgnore: true*/ envDataDir)
    : path.join(/*turbopackIgnore: true*/ root, "data");

  const meta = getTenantMetadata(tenantId) || findTenantBySlug(rawTenantId);
  const slugOrId =
    meta?.slug && meta.slug !== "default"
      ? meta.slug.trim().toLowerCase()
      : tenantId.replace(/_/g, "-");

  let targetPath: string;
  if (meta?.sqliteDbPath && !envDataDir) {
    targetPath = path.isAbsolute(meta.sqliteDbPath)
      ? meta.sqliteDbPath
      : path.resolve(/*turbopackIgnore: true*/ root, meta.sqliteDbPath);
  } else {
    targetPath = path.join(/*turbopackIgnore: true*/ dataDir, "tenants", `${slugOrId}.db`);
  }

  const parent = path.dirname(targetPath);
  if (!fs.existsSync(/*turbopackIgnore: true*/ parent)) {
    fs.mkdirSync(/*turbopackIgnore: true*/ parent, { recursive: true });
  }
  return targetPath;
}

/**
 * Resolves the isolated database file path or schema identifier for a tenant.
 */
export function resolveTenantDbFilePath(rawTenantId?: string | null): string | null {
  const tenantId = normalizeTenantId(rawTenantId);
  if (!isSqliteRuntime()) return null;

  if (tenantId === "default") {
    return resolveSqliteFilePath();
  }

  return resolveTenantSqliteFilePath(rawTenantId);
}

/**
 * Resolves the PostgreSQL schema name for a tenant.
 * - 'default' -> 'public'
 * - 'tenant_alpha' or 'tenant-alpha' -> 'tenant_alpha' (avoids double 'tenant_tenant_...' prefix)
 */
export function resolveTenantSchemaName(rawTenantId?: string | null): string {
  const tenantId = normalizeTenantId(rawTenantId);
  if (tenantId === "default") return "public";
  return tenantId.startsWith("tenant_") ? tenantId : `tenant_${tenantId}`;
}

export function applyPgBouncerParams(
  rawUrl: string,
  options?: { pgbouncer?: boolean; connectionLimit?: number }
): string {
  const usePgBouncer =
    options?.pgbouncer === true ||
    process.env.UAS_PGBOUNCER_ENABLED === "true" ||
    Boolean(process.env.UAS_PGBOUNCER_URL?.trim()) ||
    rawUrl.includes("pgbouncer=true");
  const connLimit =
    options?.connectionLimit ??
    Number(process.env.UAS_PRISMA_CONNECTION_LIMIT || 2);
  const poolBase = process.env.UAS_PGBOUNCER_URL?.trim() || rawUrl;

  try {
    const url = new URL(poolBase);
    if (usePgBouncer) {
      url.searchParams.set("pgbouncer", "true");
    }
    if (!url.searchParams.has("connection_limit") && Number.isFinite(connLimit) && connLimit > 0) {
      url.searchParams.set("connection_limit", String(Math.floor(connLimit)));
    }
    if (!url.searchParams.has("pool_timeout")) {
      url.searchParams.set("pool_timeout", "20");
    }
    if (!url.searchParams.has("connect_timeout")) {
      url.searchParams.set("connect_timeout", "10");
    }
    return url.toString();
  } catch {
    return poolBase;
  }
}

function replacePostgresDatabaseName(rawUrl: string, dbName: string, schemaName = "public"): string {
  try {
    const url = new URL(applyPgBouncerParams(rawUrl));
    url.pathname = `/${dbName}`;
    url.searchParams.set("schema", schemaName);
    return url.toString();
  } catch {
    const [beforeQuery, query] = rawUrl.split("?");
    const baseNoDb = beforeQuery.replace(/\/[^/]*$/, "");
    const params = new URLSearchParams(query || "");
    params.set("schema", schemaName);
    return `${baseNoDb}/${dbName}?${params.toString()}`;
  }
}

/**
 * Resolves connection URL for a tenant.
 * - SQLite: returns file:<path-to-data/tenants/<slug>.db> (or default DB for POOLED_RLS)
 * - PostgreSQL:
 *   - `POOLED_RLS`: routes to the shared pooled PostgreSQL DB with `?pgbouncer=true` (when enabled) + RLS context.
 *   - `DEDICATED_DB`: routes registered isolated-DB tenants to `/${meta.postgresDb}?schema=public`.
 *   - `SCHEMA`: falls back to `?schema=tenant_<slug>`.
 */
export function resolveTenantDatabaseUrl(
  rawTenantId?: string | null,
  overrideBaseUrl?: string
): string {
  const tenantId = normalizeTenantId(rawTenantId);
  const rawBaseUrl = cleanEnvDatabaseUrl(overrideBaseUrl || process.env.DATABASE_URL) || "file:./dev.db";
  const lowerBaseUrl = rawBaseUrl.toLowerCase();

  const isSqlite =
    lowerBaseUrl.startsWith("file:") ||
    (!lowerBaseUrl.startsWith("postgresql://") &&
      !lowerBaseUrl.startsWith("postgres://") &&
      !lowerBaseUrl.includes("://"));

  const meta = !overrideBaseUrl ? getTenantMetadata(tenantId) || findTenantBySlug(rawTenantId) : null;

  if (isSqlite || (!overrideBaseUrl && meta?.isolationMode === "LOCAL_SQLITE")) {
    if (tenantId === "default" || meta?.isolationMode === "POOLED_RLS") {
      return rawBaseUrl;
    }
    const tenantPath = resolveTenantSqliteFilePath(rawTenantId || tenantId);
    return `file:${tenantPath.replace(/\\/g, "/")}`;
  }

  // PostgreSQL runtime:
  if (meta?.isolationMode === "POOLED_RLS") {
    throw new Error(
      "POOLED_RLS_DISABLED: POOLED_RLS isolation is disabled until full 86-table RLS and setTenantRlsContextTx() are enforced. Use DEDICATED_DB or SCHEMA."
    );
  }
  if (tenantId === "default") {
    return applyPgBouncerParams(rawBaseUrl);
  }

  // BYO-DB / Custom dedicated PostgreSQL server
  if (!overrideBaseUrl) {
    const customHostUrl = getProvisionedCustomPostgresUrlSync(tenantId);
    if (
      customHostUrl &&
      (meta?.isolationMode === "DEDICATED_HOST_PG" || !meta?.isolationMode)
    ) {
      return customHostUrl;
    }
  }

  if (
    meta?.isolationMode === "DEDICATED_DB" ||
    (meta?.isolationMode !== "SCHEMA" && meta?.postgresDb)
  ) {
      const targetDb =
        meta?.postgresDb ||
        (meta?.schemaOrDb &&
          meta.schemaOrDb !== "default" &&
          !meta.schemaOrDb.startsWith("tenant_")
          ? meta.schemaOrDb
          : resolveTenantPostgresDbName(tenantId));
      return replacePostgresDatabaseName(rawBaseUrl, targetDb, "public");
    }

    const schemaName = resolveTenantSchemaName(tenantId);
    try {
      const url = new URL(applyPgBouncerParams(rawBaseUrl));
      url.searchParams.set("schema", schemaName);
      return url.toString();
    } catch {
      const sep = rawBaseUrl.includes("?") ? "&" : "?";
      return `${rawBaseUrl}${sep}schema=${schemaName}`;
    }
  }

  /**
   * Sets transaction-local PostgreSQL RLS tenant context (`SET LOCAL` equivalent via `set_config(..., true)`),
   * which is 100% safe under PgBouncer `pool_mode = transaction`.
   */
  export async function setTenantRlsContextTx(
    client: QueryableClient,
    tenantSlug: string
  ): Promise<void> {
    if (isSqliteRuntime()) return;
    const cleanSlug = String(tenantSlug || "default").trim().toLowerCase() || "default";
    await client.$queryRawUnsafe(
      `SELECT set_config('app.current_tenant', $1, true);`,
      cleanSlug
    );
  }

  export function buildPooledTenantRlsStatements(
    tables: string[],
    schemaName = "public"
  ): string[] {
    const stmts: string[] = [];
    for (const tbl of tables) {
      const fq = `"${schemaName}"."${tbl}"`;
      const policyName = `uas_rls_${tbl.toLowerCase()}_tenant`;
      stmts.push(
        `ALTER TABLE ${fq} ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE ${fq} FORCE ROW LEVEL SECURITY;`,
        `DROP POLICY IF EXISTS "${policyName}" ON ${fq};`,
        `CREATE POLICY "${policyName}" ON ${fq} USING (
        current_setting('app.bypass_rls', true) = 'on'
        OR "tenantSlug" = NULLIF(current_setting('app.current_tenant', true), '')
      ) WITH CHECK (
        current_setting('app.bypass_rls', true) = 'on'
        OR "tenantSlug" = NULLIF(current_setting('app.current_tenant', true), '')
      );`
      );
    }
    return stmts;
  }

  /**
   * Enables and forces PostgreSQL Row-Level Security (RLS) on pooled multi-tenant tables
   * so `POOLED_RLS` tenants are isolated at the database engine layer.
   */
  export async function provisionPooledTenantRlsPolicies(
    _client: QueryableClient,
    _schemaName = "public"
  ): Promise<void> {
    void _client;
    void _schemaName;
    throw new Error(
      "POOLED_RLS_DISABLED: POOLED_RLS provisioning is disabled until full 86-table RLS and setTenantRlsContextTx() are enforced."
    );
  }

  export function splitSqlStatements(rawSql: string): string[] {
    const clean = rawSql.replace(/^\uFEFF/, "");
    const statements: string[] = [];
    let current = "";
    let inSingleQuote = false;
    let inDoubleQuote = false;
    let inDollarQuote = false;

    const lines = clean.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!inSingleQuote && !inDoubleQuote && !inDollarQuote && (trimmed.startsWith("--") || trimmed === "")) {
        continue;
      }

      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (!inSingleQuote && !inDoubleQuote && ch === "$" && line[i + 1] === "$") {
          inDollarQuote = !inDollarQuote;
          current += "$$";
          i++;
        } else if (ch === "'" && !inDoubleQuote && !inDollarQuote) {
          inSingleQuote = !inSingleQuote;
          current += ch;
        } else if (ch === '"' && !inSingleQuote && !inDollarQuote) {
          inDoubleQuote = !inDoubleQuote;
          current += ch;
        } else if (ch === ";" && !inSingleQuote && !inDoubleQuote && !inDollarQuote) {
          const stmt = current.trim();
          if (stmt) statements.push(stmt);
          current = "";
        } else {
          current += ch;
        }
      }
      current += "\n";
    }

    const tail = current.trim();
    if (tail) statements.push(tail);
    return statements;
  }

  export function makeStatementIdempotent(stmt: string): string {
    return stmt
      .replace(/^CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/i, "CREATE TABLE IF NOT EXISTS ")
      .replace(
        /^CREATE\s+UNIQUE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS)/i,
        "CREATE UNIQUE INDEX IF NOT EXISTS "
      )
      .replace(/^CREATE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS)/i, "CREATE INDEX IF NOT EXISTS ");
  }

  /**
   * Converts a SQLite DDL statement into PostgreSQL-compatible DDL targeting the specified schema.
   */
  export function convertSqliteStatementToPostgres(stmt: string, schemaName: string): string {
    let s = stmt.trim();
    if (!s) return "";

    // Replace SQLite AUTOINCREMENT with PostgreSQL SERIAL
    s = s.replace(/\bINTEGER\s+NOT\s+NULL\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, "SERIAL PRIMARY KEY");
    s = s.replace(/\bAUTOINCREMENT\b/gi, "");

    // Replace DATETIME with TIMESTAMP(3)
    s = s.replace(/\bDATETIME\b/g, "TIMESTAMP(3)");

    // Qualify CREATE TABLE "TableName" with schemaName
    s = s.replace(
      /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z0-9_]+)"?/i,
      `CREATE TABLE IF NOT EXISTS "${schemaName}"."$1"`
    );

    // Qualify CREATE [UNIQUE] INDEX "IndexName" ON "TableName"("col")
    s = s.replace(
      /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z0-9_]+)"?\s+ON\s+"?([a-zA-Z0-9_]+)"?/i,
      `CREATE $1INDEX IF NOT EXISTS "$2_${schemaName}" ON "${schemaName}"."$3"`
    );

    // Qualify REFERENCES "TargetTable" with schemaName
    s = s.replace(
      /REFERENCES\s+"?([a-zA-Z0-9_]+)"?/gi,
      `REFERENCES "${schemaName}"."$1"`
    );

    // Qualify CONSTRAINT "Name" to avoid global collision
    s = s.replace(
      /CONSTRAINT\s+"?([a-zA-Z0-9_]+)"?/gi,
      `CONSTRAINT "$1_${schemaName}"`
    );

    return s;
  }

  /**
   * Generates an array of PostgreSQL DDL statements targeting a tenant schema from raw SQLite migration SQL.
   */
  export function generatePostgresDdlFromSqlite(rawSql: string, schemaName: string): string[] {
    const rawStmts = splitSqlStatements(rawSql);
    const result: string[] = [];
    for (const raw of rawStmts) {
      const converted = convertSqliteStatementToPostgres(raw, schemaName);
      if (converted) {
        result.push(converted);
      }
    }
    return result;
  }

  export type QueryableClient = {
    $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<unknown>;
    $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
  };

  export interface PostgresProvisioningResult {
    tablesProvisioned: string[];
    enumsProvisioned: string[];
    columnsRemapped: number;
    fksProvisioned: number;
    clonedFromPublic: boolean;
  }

  /**
   * Clones all PostgreSQL ENUM types from the 'public' schema into the target tenant schema.
   */
  export async function clonePostgresEnumTypes(
    client: QueryableClient,
    schemaName: string
  ): Promise<string[]> {
    if (isSqliteRuntime()) return [];
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return [];
    const enumRows = await client.$queryRawUnsafe<
      Array<{
        type_name: string;
        enum_label: string;
        sort_order?: number;
      }>
    >(`
    SELECT
      t.typname AS type_name,
      e.enumlabel AS enum_label,
      e.enumsortorder AS sort_order
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE n.nspname = 'public' AND t.typtype = 'e'
    ORDER BY t.typname, e.enumsortorder;
  `);

    if (!Array.isArray(enumRows) || enumRows.length === 0) {
      return [];
    }

    const enumMap = new Map<string, string[]>();
    for (const row of enumRows) {
      const list = enumMap.get(row.type_name) || [];
      list.push(row.enum_label);
      enumMap.set(row.type_name, list);
    }

    const enumsCreated: string[] = [];

    for (const [typeName, labels] of enumMap.entries()) {
      try {
        const quotedLabels = labels.map((l) => `'${l.replace(/'/g, "''")}'`).join(", ");
        await client.$executeRawUnsafe(`
        DO $$
        BEGIN
          CREATE TYPE "${schemaName}"."${typeName}" AS ENUM (${quotedLabels});
        EXCEPTION
          WHEN duplicate_object THEN NULL;
        END $$;
      `);
        enumsCreated.push(typeName);

        // Ensure any additional labels are added if enum already existed
        for (const label of labels) {
          try {
            await client.$executeRawUnsafe(`
            DO $$
            BEGIN
              ALTER TYPE "${schemaName}"."${typeName}" ADD VALUE IF NOT EXISTS '${label.replace(/'/g, "''")}';
            EXCEPTION
              WHEN duplicate_object THEN NULL;
            END $$;
          `);
          } catch {
            // Non-fatal
          }
        }
      } catch (enumErr) {
        console.warn(`[TenantDbManager] Notice creating enum ${typeName} in ${schemaName}:`, enumErr);
      }
    }

    return enumsCreated;
  }

  /**
   * Remaps columns in the tenant schema that reference 'public' ENUM types so they use
   * the tenant's own isolated enum types (e.g. "tenant_beta"."Role" instead of public."Role").
   */
  export async function remapPostgresEnumColumns(
    client: QueryableClient,
    schemaName: string,
    enumNames: Set<string>
  ): Promise<number> {
    if (isSqliteRuntime()) return 0;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return 0;
    if (enumNames.size === 0) return 0;

    let columnsToRemap: Array<{
      table_name: string;
      column_name: string;
      udt_name: string;
      column_default: string | null;
    }> = [];

    try {
      columnsToRemap = await client.$queryRawUnsafe<
        Array<{
          table_name: string;
          column_name: string;
          udt_name: string;
          column_default: string | null;
        }>
      >(
        `
      SELECT
        c.table_name,
        c.column_name,
        c.udt_name,
        c.column_default
      FROM information_schema.columns c
      WHERE c.table_schema = $1
        AND c.udt_schema = 'public';
      `,
        schemaName
      );
    } catch (colErr) {
      console.warn(`[TenantDbManager] Notice checking columns for enum remapping in ${schemaName}:`, colErr);
      return 0;
    }

    let remappedCount = 0;

    for (const col of columnsToRemap) {
      if (!enumNames.has(col.udt_name)) continue;

      try {
        // 1. Drop existing default if present to allow type alteration
        if (col.column_default) {
          await client.$executeRawUnsafe(
            `ALTER TABLE "${schemaName}"."${col.table_name}" ALTER COLUMN "${col.column_name}" DROP DEFAULT;`
          );
        }

        // 2. Alter column type to use tenant's enum type
        await client.$executeRawUnsafe(
          `ALTER TABLE "${schemaName}"."${col.table_name}" ALTER COLUMN "${col.column_name}" TYPE "${schemaName}"."${col.udt_name}" USING "${col.column_name}"::text::"${schemaName}"."${col.udt_name}";`
        );

        // 3. Re-apply rewritten default pointing to tenant enum
        if (col.column_default) {
          const rewrittenDefault = col.column_default.replace(
            /(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?/g,
            (match, name) => (name === col.udt_name ? `"${schemaName}"."${col.udt_name}"` : match)
          );
          await client.$executeRawUnsafe(
            `ALTER TABLE "${schemaName}"."${col.table_name}" ALTER COLUMN "${col.column_name}" SET DEFAULT ${rewrittenDefault};`
          );
        }

        remappedCount++;
      } catch (remapErr) {
        console.warn(
          `[TenantDbManager] Notice remapping column ${col.table_name}.${col.column_name} to ${schemaName}.${col.udt_name}:`,
          remapErr
        );
      }
    }

    return remappedCount;
  }

  /**
   * Ensures all sequences from `public` exist inside the tenant PostgreSQL schema,
   * rewrites `nextval(...)` column defaults to the tenant schema sequence, and synchronizes `setval`.
   */
  export async function syncPostgresTenantSequences(
    client: QueryableClient,
    schemaName: string
  ): Promise<number> {
    if (isSqliteRuntime()) return 0;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName) || schemaName === "public") return 0;

    let syncedCount = 0;
    try {
      const pubSeqs = await client.$queryRawUnsafe<Array<{ sequence_name: string }>>(
        `SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'public';`
      );
      for (const seq of pubSeqs || []) {
        const seqName = seq.sequence_name;
        if (!seqName || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(seqName)) continue;
        await client.$executeRawUnsafe(
          `CREATE SEQUENCE IF NOT EXISTS "${schemaName}"."${seqName}";`
        );
        syncedCount++;
      }

      const nextvalCols = await client.$queryRawUnsafe<
        Array<{
          table_name: string;
          column_name: string;
          column_default: string | null;
        }>
      >(
        `
      SELECT table_name, column_name, column_default
      FROM information_schema.columns
      WHERE table_schema = $1
        AND column_default LIKE '%nextval(%';
      `,
        schemaName
      );

      for (const col of nextvalCols || []) {
        const def = String(col.column_default || "");
        const m = def.match(/nextval\('(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?'::regclass\)/i);
        const seqName = m?.[1];
        if (
          !seqName ||
          !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(seqName) ||
          !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col.table_name) ||
          !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col.column_name)
        ) {
          continue;
        }
        await client.$executeRawUnsafe(
          `CREATE SEQUENCE IF NOT EXISTS "${schemaName}"."${seqName}";`
        );
        if (!def.includes(`"${schemaName}".`)) {
          await client.$executeRawUnsafe(
            `ALTER TABLE "${schemaName}"."${col.table_name}" ALTER COLUMN "${col.column_name}" SET DEFAULT nextval('"${schemaName}"."${seqName}"'::regclass);`
          );
        }
        await client.$queryRawUnsafe(
          `SELECT setval(
          '"${schemaName}"."${seqName}"',
          GREATEST(COALESCE((SELECT MAX("${col.column_name}")::bigint FROM "${schemaName}"."${col.table_name}"), 0), 1),
          COALESCE((SELECT MAX("${col.column_name}")::bigint FROM "${schemaName}"."${col.table_name}"), 0) > 0
        );`
        );
        syncedCount++;
      }
    } catch (seqErr) {
      console.warn(`[TenantDbManager] Notice syncing sequences for ${schemaName}:`, seqErr);
    }
    return syncedCount;
  }

  /**
   * Automatically adds any columns present on matching `public` tables that are missing
   * in the tenant PostgreSQL schema (idempotent schema drift self-repair).
   */
  export async function syncPostgresMissingColumnsFromPublic(
    client: QueryableClient,
    schemaName: string
  ): Promise<number> {
    if (isSqliteRuntime()) return 0;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName) || schemaName === "public") return 0;

    let added = 0;
    try {
      const missingCols = await client.$queryRawUnsafe<
        Array<{
          table_name: string;
          column_name: string;
          formatted_type: string;
          type_schema: string;
          type_name: string;
          not_null: boolean;
          default_expr: string | null;
        }>
      >(
        `
      SELECT
        c.relname AS table_name,
        a.attname AS column_name,
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS formatted_type,
        tn.nspname AS type_schema,
        t.typname AS type_name,
        a.attnotnull AS not_null,
        pg_get_expr(d.adbin, d.adrelid) AS default_expr
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      JOIN pg_type t ON t.oid = a.atttypid
      JOIN pg_namespace tn ON tn.oid = t.typnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE c.relkind = 'r'
        AND c.relname NOT LIKE '_prisma_%'
        AND EXISTS (
          SELECT 1 FROM pg_tables pt WHERE pt.schemaname = $1 AND pt.tablename = c.relname
        )
        AND NOT EXISTS (
          SELECT 1
          FROM information_schema.columns ic
          WHERE ic.table_schema = $1 AND ic.table_name = c.relname AND ic.column_name = a.attname
        )
      ORDER BY c.relname, a.attnum;
      `,
        schemaName
      );

      for (const col of missingCols || []) {
        if (
          !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col.table_name) ||
          !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col.column_name)
        ) {
          continue;
        }
        const isPublicEnumOrCustom = col.type_schema === "public" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col.type_name);
        const colType = isPublicEnumOrCustom
          ? `"${schemaName}"."${col.type_name}"`
          : col.formatted_type;
        let defaultExpr = col.default_expr ? String(col.default_expr) : "";
        if (defaultExpr) {
          defaultExpr = defaultExpr.replace(
            /::(?:"?public"?\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/g,
            (match, typeIdent) =>
              isPublicEnumOrCustom && typeIdent === col.type_name
                ? `::"${schemaName}"."${col.type_name}"`
                : match
          );
        }
        const defaultClause = defaultExpr ? ` DEFAULT ${defaultExpr}` : "";
        const nullClause = col.not_null && defaultClause ? " NOT NULL" : "";
        try {
          await client.$executeRawUnsafe(
            `ALTER TABLE "${schemaName}"."${col.table_name}" ADD COLUMN IF NOT EXISTS "${col.column_name}" ${colType}${defaultClause}${nullClause};`
          );
          added++;
        } catch (colErr) {
          console.warn(
            `[TenantDbManager] Notice adding missing column ${schemaName}.${col.table_name}.${col.column_name}:`,
            colErr
          );
        }
      }
    } catch (err) {
      console.warn(`[TenantDbManager] Notice syncing missing columns for ${schemaName}:`, err);
    }
    return added;
  }

  async function executePostgresFallbackDdl(
    client: QueryableClient,
    schemaName: string
  ): Promise<{ tablesProvisioned: string[]; enumsProvisioned: string[]; fksProvisioned: number }> {
    const roleLabels = [
      "SUPER_ADMIN",
      "PROJECT_MANAGER",
      "CHIEF_ACCOUNTANT",
      "PROCUREMENT_OFFICER",
      "SALES_COLLECTOR",
      "FIELD_ACCOUNTANT",
      "EXTERNAL_AUDITOR",
    ];
    const quotedRoleLabels = roleLabels.map((l) => `'${l}'`).join(", ");
    await client.$executeRawUnsafe(`
    DO $$
    BEGIN
      CREATE TYPE "${schemaName}"."Role" AS ENUM (${quotedRoleLabels});
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END $$;
  `);

    const postgresStatements = generatePostgresDdlFromSqlite(EMBEDDED_SQLITE_MIGRATION_SQL, schemaName);
    const tableStatements: string[] = [];
    const indexStatements: string[] = [];
    const deferredFks: Array<{ table: string; name: string; def: string }> = [];

    for (const stmt of postgresStatements) {
      const createTableMatch = stmt.match(
        new RegExp(`^CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+"${schemaName}"\\."([^"]+)"`, "i")
      );
      if (createTableMatch) {
        const tableName = createTableMatch[1];
        let adjusted = stmt;

        if (tableName === "AuditLog") {
          adjusted = adjusted.replace(/"details"\s+TEXT\s+NOT\s+NULL/i, `"details" JSONB NOT NULL`);
        }
        if (tableName === "User") {
          adjusted = adjusted.replace(
            /"role"\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'FIELD_ACCOUNTANT'/i,
            `"role" "${schemaName}"."Role" NOT NULL DEFAULT 'FIELD_ACCOUNTANT'::"${schemaName}"."Role"`
          );
        }

        const fkRegex =
          /,\s*CONSTRAINT\s+"([^"]+)"\s+(FOREIGN\s+KEY\s*\([^)]+\)\s*REFERENCES\s+[^\n;]+?)(?=\s*(?:,\s*CONSTRAINT|\r?\n\s*\)))/gi;
        adjusted = adjusted.replace(fkRegex, (_match, name: string, def: string) => {
          deferredFks.push({ table: tableName, name: name.slice(0, 63), def: def.trim() });
          return "";
        });

        adjusted = adjusted.replace(/,\s*\n(\s*\);?\s*)$/, "\n$1");
        tableStatements.push(adjusted);
      } else {
        indexStatements.push(stmt);
      }
    }

    const tablesProvisioned: string[] = [];
    for (const stmt of tableStatements) {
      try {
        await client.$executeRawUnsafe(stmt);
        tablesProvisioned.push("DDL_STATEMENT");
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("already exists") || msg.includes("duplicate")) continue;
        throw err;
      }
    }

    for (const stmt of indexStatements) {
      try {
        await client.$executeRawUnsafe(stmt);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("already exists") || msg.includes("duplicate")) continue;
        console.warn(`[TenantDbManager] Fallback index creation notice for ${schemaName}:`, msg);
      }
    }

    let fksProvisioned = 0;
    for (const fk of deferredFks) {
      try {
        await client.$executeRawUnsafe(
          `ALTER TABLE "${schemaName}"."${fk.table}" ADD CONSTRAINT "${fk.name}" ${fk.def};`
        );
        fksProvisioned++;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("already exists") || msg.includes("duplicate")) continue;
        console.warn(`[TenantDbManager] Fallback FK notice on ${schemaName}.${fk.table}:`, msg);
      }
    }

    return {
      tablesProvisioned,
      enumsProvisioned: ["Role"],
      fksProvisioned,
    };
  }

  export async function ensurePostgresInventoryAndMediaColumns(
    client: QueryableClient,
    schemaName: string
  ): Promise<void> {
    if (isSqliteRuntime()) return;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return;
    const lotIdxName = `InventoryLot_itemId_warehouseId_expiresAt_${schemaName}_idx`.slice(0, 63);
    const statements = [
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "orderedTotalQty" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "receivedTotalQty" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "invoicedTotalQty" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "qtyVariance" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "deliveryNoteRef" TEXT;`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "shipmentRef" TEXT;`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "grossWeightKg" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "volumeCbm" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "palletCount" INTEGER;`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "cartonCount" INTEGER;`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "whZone" TEXT;`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;`,
      `ALTER TABLE "${schemaName}"."GoodsReceipt" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryLot" ADD COLUMN IF NOT EXISTS "batchCode" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryLot" ADD COLUMN IF NOT EXISTS "supplierBatchCode" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryLot" ADD COLUMN IF NOT EXISTS "manufacturedAt" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryLot" ADD COLUMN IF NOT EXISTS "expiresAt" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryLot" ADD COLUMN IF NOT EXISTS "whZone" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryLot" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryLot" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryLot" ADD COLUMN IF NOT EXISTS "shipmentRef" TEXT;`,
      `CREATE INDEX IF NOT EXISTS "${lotIdxName}" ON "${schemaName}"."InventoryLot"("itemId", "warehouseId", "expiresAt");`,
      `ALTER TABLE "${schemaName}"."InventoryItem" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryItem" ADD COLUMN IF NOT EXISTS "mediaGalleryJson" TEXT NOT NULL DEFAULT '[]';`,
      `ALTER TABLE "${schemaName}"."InventoryItem" ADD COLUMN IF NOT EXISTS "shortVideoUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryItem" ADD COLUMN IF NOT EXISTS "videoPosterUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryItem" ADD COLUMN IF NOT EXISTS "videoDurationSec" DOUBLE PRECISION;`,
      `ALTER TABLE "${schemaName}"."InventoryItem" ADD COLUMN IF NOT EXISTS "whZone" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryItem" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;`,
      `ALTER TABLE "${schemaName}"."InventoryItem" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockBalance" ADD COLUMN IF NOT EXISTS "whZone" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockBalance" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockBalance" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "batchCode" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "expiresAt" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "whZone" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "shipmentRef" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "deliveryNoteRef" TEXT;`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "orderedQty" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "receivedQty" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."StockMovement" ADD COLUMN IF NOT EXISTS "qtyVariance" NUMERIC(65,30);`,
      `ALTER TABLE "${schemaName}"."ClientGoodsRequestLine" ADD COLUMN IF NOT EXISTS "referenceImageUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "mediaGalleryJson" TEXT NOT NULL DEFAULT '[]';`,
      `ALTER TABLE "${schemaName}"."PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "shortVideoUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "videoPosterUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "videoDurationSec" DOUBLE PRECISION;`,
    ];
    for (const stmt of statements) {
      try {
        await client.$executeRawUnsafe(stmt);
      } catch {
        // Non-fatal idempotent additive column check
      }
    }
  }

  export async function ensurePostgresPhase9Tables(
    client: QueryableClient,
    schemaName: string,
    tenantSlug = "default"
  ): Promise<void> {
    if (isSqliteRuntime()) return;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return;
    const statements = buildPostgresPortalDdlStatements(schemaName, tenantSlug);
    for (const stmt of statements) {
      try {
        await client.$executeRawUnsafe(stmt);
      } catch {
        // Non-fatal idempotent additive creation
      }
    }
  }

  export async function ensurePostgresWave4Schema(
    client: QueryableClient,
    schemaName: string
  ): Promise<void> {
    if (isSqliteRuntime()) return;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return;
    const alterStmts = [
      `ALTER TABLE "${schemaName}"."JournalEntry" ADD COLUMN IF NOT EXISTS "autoReverseNextPeriod" BOOLEAN NOT NULL DEFAULT false;`,
      `ALTER TABLE "${schemaName}"."JournalEntry" ADD COLUMN IF NOT EXISTS "autoReverseDate" TIMESTAMP(3);`,
      `ALTER TABLE "${schemaName}"."JournalEntry" ADD COLUMN IF NOT EXISTS "autoReversedByEntryId" TEXT;`,
      `ALTER TABLE "${schemaName}"."JournalEntry" ADD COLUMN IF NOT EXISTS "recurringScheduleId" TEXT;`,
      `ALTER TABLE "${schemaName}"."VendorBill" ADD COLUMN IF NOT EXISTS "supplierInvoiceNumber" TEXT;`,
      `ALTER TABLE "${schemaName}"."VendorBill" ADD COLUMN IF NOT EXISTS "duplicateOverrideById" TEXT;`,
      `ALTER TABLE "${schemaName}"."VendorBill" ADD COLUMN IF NOT EXISTS "duplicateOverrideReason" TEXT;`,
      `ALTER TABLE "${schemaName}"."PaymentVoucher" ADD COLUMN IF NOT EXISTS "unappliedAccountCode" TEXT;`,
      `ALTER TABLE "${schemaName}"."SalesInvoice" ADD COLUMN IF NOT EXISTS "writtenOffAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;`,
      `ALTER TABLE "${schemaName}"."ReceiptVoucher" ADD COLUMN IF NOT EXISTS "unappliedAccountCode" TEXT;`,
      `CREATE INDEX IF NOT EXISTS "JournalEntry_autoReverseNextPeriod_autoReverseDate_idx" ON "${schemaName}"."JournalEntry"("autoReverseNextPeriod", "autoReverseDate");`,
      `CREATE INDEX IF NOT EXISTS "VendorBill_tenantSlug_vendorId_supplierInvoiceNumber_idx" ON "${schemaName}"."VendorBill"("tenantSlug", "vendorId", "supplierInvoiceNumber");`,
    ];
    for (const stmt of alterStmts) {
      try {
        await client.$executeRawUnsafe(stmt);
      } catch {
        // Non-fatal idempotent additive check
      }
    }
    try {
      const migPath = path.resolve(
        /*turbopackIgnore: true*/ process.cwd(),
        "prisma",
        "migrations",
        "20261206180000_wave4_commercial_controls_and_extensions",
        "migration.sql"
      );
      if (fs.existsSync(/*turbopackIgnore: true*/ migPath)) {
        const raw = fs.readFileSync(/*turbopackIgnore: true*/ migPath, "utf8");
        const scoped = raw
          .replace(/CREATE TABLE IF NOT EXISTS "/g, `CREATE TABLE IF NOT EXISTS "${schemaName}"."`)
          .replace(/ON "([A-Za-z0-9_]+)"\(/g, `ON "${schemaName}"."$1"(`)
          .replace(/ALTER TABLE "/g, `ALTER TABLE "${schemaName}"."`)
          .replace(/REFERENCES "([A-Za-z0-9_]+)"\(/g, `REFERENCES "${schemaName}"."$1"(`);
        const statements = splitSqlStatements(scoped);
        for (const piece of statements) {
          const s = piece.trim();
          if (!s || s.startsWith("--") || /^DO\s+\$\$/i.test(s)) continue;
          try {
            await client.$executeRawUnsafe(s);
          } catch {
            // Non-fatal idempotent additive check
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  export async function ensurePostgresPhaseAWhiteLabelColumns(
    client: QueryableClient,
    schemaName: string
  ): Promise<void> {
    if (isSqliteRuntime()) return;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return;
    const alterStmts = [
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "faviconUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "whiteLabelEnabled" BOOLEAN NOT NULL DEFAULT false;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandDisplayNameAr" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandDisplayNameEn" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandShortMark" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "primaryColor" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "accentColor" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "surfaceThemeDefault" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "logoLightUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "logoDarkUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginBannerUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginHeadlineAr" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginHeadlineEn" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginSubtitleAr" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginSubtitleEn" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "footerCopyrightAr" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "footerCopyrightEn" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "documentFooterNoteAr" TEXT;`,
      `ALTER TABLE "${schemaName}"."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "documentFooterNoteEn" TEXT;`,
    ];
    for (const stmt of alterStmts) {
      try {
        await client.$executeRawUnsafe(stmt);
      } catch {
        // Non-fatal idempotent additive check
      }
    }
  }

  /**
   * Ensures Phase D Team Chat & Attachment tables & indexes exist on a PostgreSQL tenant schema (or public for BYO-DB).
   */
  export async function ensurePostgresPhaseDTeamChatSchema(
    client: QueryableClient,
    schemaName: string
  ): Promise<void> {
    if (isSqliteRuntime()) return;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return;

    try {
      const existingTbls = await client.$queryRawUnsafe<Array<{ tablename: string }>>(
        `SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename IN ('TeamChatChannel', 'TeamChatMember', 'TeamChatMessage', 'TeamChatAttachment');`,
        schemaName
      );
      const existingIdxs = await client.$queryRawUnsafe<Array<{ indexname: string }>>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename IN ('TeamChatChannel', 'TeamChatMember', 'TeamChatMessage', 'TeamChatAttachment') AND indexname IN (
          'TeamChatChannel_tenantSlug_code_key',
          'TeamChatChannel_tenantSlug_channelType_isArchived_idx',
          'TeamChatChannel_tenantSlug_linkedEntityType_linkedEntityId_idx',
          'TeamChatMember_channelId_userId_key',
          'TeamChatMember_userId_muted_idx',
          'TeamChatMessage_channelId_createdAt_idx',
          'TeamChatMessage_tenantSlug_linkedEntityType_linkedEntityId_idx',
          'TeamChatMessage_senderId_createdAt_idx',
          'TeamChatAttachment_tenantSlug_channelId_createdAt_idx',
          'TeamChatAttachment_messageId_idx',
          'TeamChatAttachment_uploadedById_createdAt_idx'
        );`,
        schemaName
      );
      if ((existingTbls?.length ?? 0) === 4 && (existingIdxs?.length ?? 0) === 11) {
        return;
      }
    } catch {
      // Fall through to idempotent DDL execution
    }

    const ddlStmts = [
      `CREATE TABLE IF NOT EXISTS "${schemaName}"."TeamChatChannel" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantSlug" TEXT NOT NULL DEFAULT 'default',
        "code" TEXT NOT NULL,
        "nameAr" TEXT NOT NULL,
        "nameEn" TEXT NOT NULL,
        "channelType" TEXT NOT NULL DEFAULT 'PUBLIC',
        "linkedEntityType" TEXT,
        "linkedEntityId" TEXT,
        "linkedEntityRef" TEXT,
        "createdById" TEXT,
        "isArchived" BOOLEAN NOT NULL DEFAULT false,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_code_key" ON "${schemaName}"."TeamChatChannel"("tenantSlug", "code");`,
      `CREATE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_channelType_isArchived_idx" ON "${schemaName}"."TeamChatChannel"("tenantSlug", "channelType", "isArchived");`,
      `CREATE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_linkedEntityType_linkedEntityId_idx" ON "${schemaName}"."TeamChatChannel"("tenantSlug", "linkedEntityType", "linkedEntityId");`,
      `CREATE TABLE IF NOT EXISTS "${schemaName}"."TeamChatMember" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "channelId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "role" TEXT NOT NULL DEFAULT 'MEMBER',
        "lastReadAt" TIMESTAMP(3),
        "muted" BOOLEAN NOT NULL DEFAULT false,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TeamChatMember_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "${schemaName}"."TeamChatChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "TeamChatMember_channelId_userId_key" ON "${schemaName}"."TeamChatMember"("channelId", "userId");`,
      `CREATE INDEX IF NOT EXISTS "TeamChatMember_userId_muted_idx" ON "${schemaName}"."TeamChatMember"("userId", "muted");`,
      `CREATE TABLE IF NOT EXISTS "${schemaName}"."TeamChatMessage" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantSlug" TEXT NOT NULL DEFAULT 'default',
        "channelId" TEXT NOT NULL,
        "senderId" TEXT NOT NULL,
        "senderName" TEXT NOT NULL DEFAULT '',
        "senderRole" TEXT NOT NULL DEFAULT '',
        "body" TEXT NOT NULL,
        "mentionsJson" TEXT,
        "linkedEntityType" TEXT,
        "linkedEntityId" TEXT,
        "linkedEntityRef" TEXT,
        "replyToMessageId" TEXT,
        "editedAt" TIMESTAMP(3),
        "deletedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TeamChatMessage_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "${schemaName}"."TeamChatChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );`,
      `CREATE INDEX IF NOT EXISTS "TeamChatMessage_channelId_createdAt_idx" ON "${schemaName}"."TeamChatMessage"("channelId", "createdAt");`,
      `CREATE INDEX IF NOT EXISTS "TeamChatMessage_tenantSlug_linkedEntityType_linkedEntityId_idx" ON "${schemaName}"."TeamChatMessage"("tenantSlug", "linkedEntityType", "linkedEntityId");`,
      `CREATE INDEX IF NOT EXISTS "TeamChatMessage_senderId_createdAt_idx" ON "${schemaName}"."TeamChatMessage"("senderId", "createdAt");`,
      `CREATE TABLE IF NOT EXISTS "${schemaName}"."TeamChatAttachment" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantSlug" TEXT NOT NULL DEFAULT 'default',
        "channelId" TEXT,
        "messageId" TEXT,
        "fileName" TEXT NOT NULL,
        "storedPath" TEXT NOT NULL,
        "mimeType" TEXT NOT NULL,
        "fileSizeBytes" INTEGER NOT NULL,
        "attachmentKind" TEXT NOT NULL DEFAULT 'PDF',
        "sha256" TEXT NOT NULL,
        "summaryJson" TEXT,
        "uploadedById" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TeamChatAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "${schemaName}"."TeamChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );`,
      `CREATE INDEX IF NOT EXISTS "TeamChatAttachment_tenantSlug_channelId_createdAt_idx" ON "${schemaName}"."TeamChatAttachment"("tenantSlug", "channelId", "createdAt");`,
      `CREATE INDEX IF NOT EXISTS "TeamChatAttachment_messageId_idx" ON "${schemaName}"."TeamChatAttachment"("messageId");`,
      `CREATE INDEX IF NOT EXISTS "TeamChatAttachment_uploadedById_createdAt_idx" ON "${schemaName}"."TeamChatAttachment"("uploadedById", "createdAt");`,
    ];
    for (const stmt of ddlStmts) {
      try {
        await client.$executeRawUnsafe(stmt);
      } catch {
        // Non-fatal idempotent additive check
      }
    }
  }

  /**
   * Ensures Phase E WhatsApp Gateway & Commercial Pricing Tier columns/indexes exist on a PostgreSQL tenant schema.
   */
  export async function ensurePostgresPhaseEWhatsappAndPortalSchema(
    client: QueryableClient,
    schemaName: string
  ): Promise<void> {
    if (isSqliteRuntime()) return;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return;

    const ddlStmts = [
      `ALTER TABLE "${schemaName}"."Customer" ADD COLUMN IF NOT EXISTS "pricingTier" TEXT NOT NULL DEFAULT 'WHOLESALE';`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "tenantSlug" TEXT NOT NULL DEFAULT 'default';`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "direction" TEXT NOT NULL DEFAULT 'OUTBOUND';`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "externalMessageId" TEXT;`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "retryCount" INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "lastError" TEXT;`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMP(3);`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "readAt" TIMESTAMP(3);`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "mediaUrl" TEXT;`,
      `ALTER TABLE "${schemaName}"."WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "metadataJson" TEXT NOT NULL DEFAULT '{}';`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_idempotencyKey_key" ON "${schemaName}"."WhatsAppOutboxMessage"("idempotencyKey");`,
      `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_tenantSlug_status_createdAt_idx" ON "${schemaName}"."WhatsAppOutboxMessage"("tenantSlug", "status", "createdAt");`,
      `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_tenantSlug_direction_createdAt_idx" ON "${schemaName}"."WhatsAppOutboxMessage"("tenantSlug", "direction", "createdAt");`,
      `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_externalMessageId_idx" ON "${schemaName}"."WhatsAppOutboxMessage"("externalMessageId");`,
    ];
    for (const stmt of ddlStmts) {
      try {
        await client.$executeRawUnsafe(stmt);
      } catch {
        // Non-fatal idempotent additive check
      }
    }
  }

  /**
   * Ensures Wave 1 PostgreSQL integrity controls on a tenant schema (including BYO-DB public schema):
   * - JournalEntryLine non-negative & single-sided CHECK constraints
   * - Deferred constraint trigger enforcing SUM(debitBase) == SUM(creditBase) & >= 2 lines on POSTED entries
   * - Append-only trigger blocking UPDATE/DELETE on ImmutableAuditLog
   */
  export async function ensurePostgresWave1IntegrityConstraintsAndTriggers(
    client: QueryableClient,
    schemaName = "public"
  ): Promise<void> {
    if (isSqliteRuntime()) return;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) return;

    const hasBothJelConstraints = async (): Promise<boolean> => {
      try {
        const tbl = await client.$queryRawUnsafe<Array<{ tablename: string }>>(
          `SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename = 'JournalEntryLine';`,
          schemaName
        );
        if (!tbl || tbl.length === 0) return true;
        const rows = await client.$queryRawUnsafe<Array<{ conname: string }>>(
          `SELECT c.conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = $1 AND c.conname IN ('chk_jel_non_negative_amounts', 'chk_jel_single_sided');`,
          schemaName
        );
        return (rows?.length ?? 0) === 2;
      } catch {
        return false;
      }
    };

    const hasJournalBalanceGuard = async (): Promise<boolean> => {
      try {
        const fnRows = await client.$queryRawUnsafe<Array<{ proname: string }>>(
          `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = 'uas_fn_enforce_posted_journal_balance';`,
          schemaName
        );
        if (!fnRows || fnRows.length === 0) return false;
        const trigRows = await client.$queryRawUnsafe<Array<{ tgname: string }>>(
          `SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND NOT t.tgisinternal AND ((c.relname = 'JournalEntry' AND t.tgname = 'uas_enforce_posted_journal_balance_je') OR (c.relname = 'JournalEntryLine' AND t.tgname = 'uas_enforce_posted_journal_balance_line'));`,
          schemaName
        );
        return (trigRows?.length ?? 0) === 2;
      } catch {
        return false;
      }
    };

    const hasImmutableAuditGuard = async (): Promise<boolean> => {
      try {
        const fnRows = await client.$queryRawUnsafe<Array<{ proname: string }>>(
          `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = 'uas_fn_prevent_immutable_audit_mutation';`,
          schemaName
        );
        if (!fnRows || fnRows.length === 0) return false;
        const trigRows = await client.$queryRawUnsafe<Array<{ tgname: string }>>(
          `SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND NOT t.tgisinternal AND c.relname = 'ImmutableAuditLog' AND t.tgname = 'uas_prevent_immutable_audit_mutation';`,
          schemaName
        );
        return (trigRows?.length ?? 0) === 1;
      } catch {
        return false;
      }
    };

    if (!(await hasBothJelConstraints())) {
      const constraintStmt = `DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = '${schemaName}' AND tablename = 'JournalEntryLine')
           AND NOT EXISTS (
             SELECT 1 FROM pg_constraint c
             JOIN pg_namespace n ON n.oid = c.connamespace
             WHERE n.nspname = '${schemaName}' AND c.conname = 'chk_jel_non_negative_amounts'
           ) THEN
          ALTER TABLE "${schemaName}"."JournalEntryLine" ADD CONSTRAINT "chk_jel_non_negative_amounts"
            CHECK (
              "debit" >= 0 AND "credit" >= 0 AND
              "debitBase" >= 0 AND "creditBase" >= 0 AND
              "baseDebit" >= 0 AND "baseCredit" >= 0 AND
              "foreignDebit" >= 0 AND "foreignCredit" >= 0
            );
        END IF;
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = '${schemaName}' AND tablename = 'JournalEntryLine')
           AND NOT EXISTS (
             SELECT 1 FROM pg_constraint c
             JOIN pg_namespace n ON n.oid = c.connamespace
             WHERE n.nspname = '${schemaName}' AND c.conname = 'chk_jel_single_sided'
           ) THEN
          ALTER TABLE "${schemaName}"."JournalEntryLine" ADD CONSTRAINT "chk_jel_single_sided"
            CHECK (
              NOT ("debit" > 0 AND "credit" > 0) AND
              NOT ("debitBase" > 0 AND "creditBase" > 0) AND
              NOT ("baseDebit" > 0 AND "baseCredit" > 0)
            );
        END IF;
      END $$;`;
      try {
        await client.$executeRawUnsafe(constraintStmt);
      } catch (err) {
        if (!(await hasBothJelConstraints())) {
          throw err;
        }
      }
    }

    if (!(await hasJournalBalanceGuard())) {
      const journalStatements = [
        `CREATE OR REPLACE FUNCTION "${schemaName}".uas_fn_enforce_posted_journal_balance()
        RETURNS TRIGGER AS $fn$
        DECLARE
          v_je_id TEXT;
          v_status TEXT;
          v_line_count INT;
          v_diff NUMERIC;
        BEGIN
          IF TG_TABLE_NAME = 'JournalEntry' THEN
            v_je_id := NEW."id";
          ELSE
            v_je_id := COALESCE(NEW."journalEntryId", OLD."journalEntryId");
          END IF;

          IF v_je_id IS NULL THEN
            RETURN NULL;
          END IF;

          EXECUTE format('SELECT "status" FROM %I."JournalEntry" WHERE "id" = $1', TG_TABLE_SCHEMA)
            INTO v_status USING v_je_id;
          IF v_status IS NULL OR v_status <> 'POSTED' THEN
            RETURN NULL;
          END IF;

          EXECUTE format('SELECT COUNT(*), COALESCE(ABS(SUM("debitBase") - SUM("creditBase")), 0) FROM %I."JournalEntryLine" WHERE "journalEntryId" = $1', TG_TABLE_SCHEMA)
            INTO v_line_count, v_diff USING v_je_id;

          IF v_line_count < 2 THEN
            RAISE EXCEPTION 'DB_INTEGRITY_VIOLATION: POSTED JournalEntry % must have at least 2 lines (found %)', v_je_id, v_line_count;
          END IF;

          IF v_diff > 0.005 THEN
            RAISE EXCEPTION 'DB_INTEGRITY_VIOLATION: POSTED JournalEntry % is unbalanced by % base units', v_je_id, v_diff;
          END IF;

          RETURN NULL;
        END;
        $fn$ LANGUAGE plpgsql;`,
        `DROP TRIGGER IF EXISTS "uas_enforce_posted_journal_balance_je" ON "${schemaName}"."JournalEntry";`,
        `CREATE CONSTRAINT TRIGGER "uas_enforce_posted_journal_balance_je"
          AFTER INSERT OR UPDATE OF "status" ON "${schemaName}"."JournalEntry"
          DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW
          EXECUTE FUNCTION "${schemaName}".uas_fn_enforce_posted_journal_balance();`,
        `DROP TRIGGER IF EXISTS "uas_enforce_posted_journal_balance_line" ON "${schemaName}"."JournalEntryLine";`,
        `CREATE CONSTRAINT TRIGGER "uas_enforce_posted_journal_balance_line"
          AFTER INSERT OR UPDATE OR DELETE ON "${schemaName}"."JournalEntryLine"
          DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW
          EXECUTE FUNCTION "${schemaName}".uas_fn_enforce_posted_journal_balance();`,
      ];
      try {
        for (const stmt of journalStatements) {
          await client.$executeRawUnsafe(stmt);
        }
      } catch (err) {
        if (!(await hasJournalBalanceGuard())) {
          throw err;
        }
      }
    }

    if (!(await hasImmutableAuditGuard())) {
      const auditStatements = [
        `CREATE OR REPLACE FUNCTION "${schemaName}".uas_fn_prevent_immutable_audit_mutation()
        RETURNS TRIGGER AS $fn$
        BEGIN
          RAISE EXCEPTION 'IMMUTABLE_AUDIT_LOG_VIOLATION: UPDATE or DELETE on ImmutableAuditLog is prohibited';
        END;
        $fn$ LANGUAGE plpgsql;`,
        `DROP TRIGGER IF EXISTS "uas_prevent_immutable_audit_mutation" ON "${schemaName}"."ImmutableAuditLog";`,
        `CREATE TRIGGER "uas_prevent_immutable_audit_mutation"
          BEFORE UPDATE OR DELETE ON "${schemaName}"."ImmutableAuditLog"
          FOR EACH ROW
          EXECUTE FUNCTION "${schemaName}".uas_fn_prevent_immutable_audit_mutation();`,
      ];
      try {
        for (const stmt of auditStatements) {
          await client.$executeRawUnsafe(stmt);
        }
      } catch (err) {
        if (!(await hasImmutableAuditGuard())) {
          throw err;
        }
      }
    }
  }

  const MONTH_NAMES_AR = [
    "يناير",
    "فبراير",
    "مارس",
    "أبريل",
    "مايو",
    "يونيو",
    "يوليو",
    "أغسطس",
    "سبتمبر",
    "أكتوبر",
    "نوفمبر",
    "ديسمبر",
  ];
  const MONTH_NAMES_EN = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  /**
   * Idempotently seeds base Currencies (YER, SAR, USD), FX rates, FiscalYear (`FY-2026`),
   * and all 12 monthly AccountingPeriod rows on a provisioned tenant or BYO-DB PostgreSQL database.
   */
  export async function ensureCommercialFiscalAndCurrencyBaseline(
    client: PrismaClient,
    fiscalYearNum = 2026
  ): Promise<void> {
    const currencyDefs = [
      { code: "YER", nameAr: "ريال يمني", nameEn: "Yemeni Rial", symbol: "ر.ي", decimalPlaces: 0, isBaseCurrency: true },
      { code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", symbol: "ر.س", decimalPlaces: 2, isBaseCurrency: false },
      { code: "USD", nameAr: "دولار أمريكي", nameEn: "US Dollar", symbol: "$", decimalPlaces: 2, isBaseCurrency: false },
    ];
    for (const c of currencyDefs) {
      await client.currency.upsert({
        where: { code: c.code },
        update: {},
        create: {
          ...c,
          isCustom: false,
          isActive: true,
        },
      });
    }

    const existingFxCount = await client.exchangeRate.count();
    if (existingFxCount === 0) {
      await client.exchangeRate.createMany({
        data: [
          { currencyCode: "YER", buyRate: 1, sellRate: 1, midRate: 1, source: "SYSTEM" },
          { currencyCode: "SAR", buyRate: 425, sellRate: 425, midRate: 425, source: "SYSTEM" },
          { currencyCode: "USD", buyRate: 1620, sellRate: 1620, midRate: 1620, source: "SYSTEM" },
        ],
      });
    }

    const fyCode = `FY-${fiscalYearNum}`;
    const fy = await client.fiscalYear.upsert({
      where: { code: fyCode },
      update: {},
      create: {
        code: fyCode,
        nameAr: `السنة المالية ${fiscalYearNum}`,
        nameEn: `Fiscal Year ${fiscalYearNum}`,
        startDate: new Date(Date.UTC(fiscalYearNum, 0, 1, 0, 0, 0, 0)),
        endDate: new Date(Date.UTC(fiscalYearNum, 11, 31, 23, 59, 59, 999)),
        status: "OPEN",
      },
    });

    for (let idx = 0; idx < 12; idx++) {
      const month = idx + 1;
      const code = `${fiscalYearNum}-${String(month).padStart(2, "0")}`;
      const startDate = new Date(Date.UTC(fiscalYearNum, idx, 1, 0, 0, 0, 0));
      const endDate = new Date(Date.UTC(fiscalYearNum, idx + 1, 0, 23, 59, 59, 999));
      await client.accountingPeriod.upsert({
        where: { code },
        update: {},
        create: {
          fiscalYearId: fy.id,
          year: fiscalYearNum,
          month,
          code,
          nameAr: `${MONTH_NAMES_AR[idx]} ${fiscalYearNum}`,
          nameEn: `${MONTH_NAMES_EN[idx]} ${fiscalYearNum}`,
          startDate,
          endDate,
          status: "OPEN",
        },
      });
    }
  }

  /**
   * Provisions all Prisma tables, indexes, constraints, and sequences into a PostgreSQL tenant schema.
   * Clones structure from the authoritative 'public' schema using:
   * `CREATE TABLE IF NOT EXISTS "${schemaName}"."${tbl}" (LIKE public."${tbl}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`
   * and replicates intra-schema foreign key constraints.
   */
  export async function provisionPostgresTenantSchema(
    client: QueryableClient,
    schemaName: string
  ): Promise<PostgresProvisioningResult> {
    if (isSqliteRuntime()) {
      return {
        tablesProvisioned: [],
        enumsProvisioned: [],
        columnsRemapped: 0,
        fksProvisioned: 0,
        clonedFromPublic: false,
      };
    }
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) {
      throw new Error(`Invalid PostgreSQL tenant schema identifier: "${schemaName}"`);
    }

    // 1. Ensure schema exists
    await client.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schemaName}";`);

    // 2. Clone all PostgreSQL ENUM types from 'public' into the tenant schema BEFORE cloning tables
    let enumsProvisioned: string[] = [];
    try {
      enumsProvisioned = await clonePostgresEnumTypes(client, schemaName);
    } catch (enumErr) {
      console.warn(`[TenantDbManager] Notice cloning enums for ${schemaName}:`, enumErr);
    }
    const clonedEnumSet = new Set(enumsProvisioned);

    // 3. Query existing tables in tenant schema
    let existingRows: Array<{ tablename: string }> = [];
    try {
      existingRows = await client.$queryRawUnsafe<Array<{ tablename: string }>>(
        `SELECT tablename FROM pg_tables WHERE schemaname = $1;`,
        schemaName
      );
    } catch {
      existingRows = [];
    }
    const existingSet = new Set((existingRows || []).map((r) => r.tablename));

    // 4. Query public schema tables (authoritative Prisma tables)
    let publicRows: Array<{ tablename: string }> = [];
    try {
      publicRows = await client.$queryRawUnsafe<Array<{ tablename: string }>>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '_prisma_%';`
      );
    } catch (err) {
      console.warn(`[TenantDbManager] Notice checking public schema tables on PostgreSQL:`, err);
    }

    const tablesProvisioned: string[] = [];
    let columnsRemapped = 0;
    let fksProvisioned = 0;

    if (schemaName === "public") {
      const publicSet = new Set((publicRows || []).map((r) => r.tablename));
      const hasAllPublicCore =
        publicSet.has("User") &&
        publicSet.has("Account") &&
        publicSet.has("JournalEntry") &&
        publicSet.has("JournalEntryLine") &&
        publicSet.has("FiscalYear") &&
        publicSet.has("AccountingPeriod");
      if (hasAllPublicCore) {
        return {
          tablesProvisioned: [],
          enumsProvisioned: [],
          columnsRemapped: 0,
          fksProvisioned: 0,
          clonedFromPublic: false,
        };
      }
      const fallback = await executePostgresFallbackDdl(client, "public");
      return {
        tablesProvisioned: fallback.tablesProvisioned,
        enumsProvisioned: fallback.enumsProvisioned,
        columnsRemapped: 0,
        fksProvisioned: fallback.fksProvisioned,
        clonedFromPublic: false,
      };
    }

    if (Array.isArray(publicRows) && publicRows.length > 0) {
      // Clone each table from public into tenant schema
      for (const row of publicRows) {
        const tbl = row.tablename;
        if (!existingSet.has(tbl)) {
          await client.$executeRawUnsafe(
            `CREATE TABLE IF NOT EXISTS "${schemaName}"."${tbl}" (LIKE public."${tbl}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES);`
          );
          tablesProvisioned.push(tbl);
        }
      }

      // 5. Remap all columns that were copied from public referencing public ENUMs to the tenant's own ENUMs
      try {
        columnsRemapped = await remapPostgresEnumColumns(client, schemaName, clonedEnumSet);
      } catch (colErr) {
        console.warn(`[TenantDbManager] Notice remapping enum columns for ${schemaName}:`, colErr);
      }

      // 5b. Sync any missing columns added to public migrations & tenant-local sequences
      await syncPostgresMissingColumnsFromPublic(client, schemaName);
      await syncPostgresTenantSequences(client, schemaName);

      // 6. Replicate foreign keys silently & idempotently
      try {
        const existingFkRows = await client.$queryRawUnsafe<Array<{ conname: string }>>(
          `
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = $1 AND c.contype = 'f';
        `,
          schemaName
        );
        const existingFkNames = new Set((existingFkRows || []).map((r) => r.conname));

        const fkRows = await client.$queryRawUnsafe<
          Array<{
            constraint_name: string;
            table_name: string;
            def: string;
          }>
        >(`
        SELECT
          c.conname AS constraint_name,
          src_tbl.relname AS table_name,
          pg_get_constraintdef(c.oid) AS def
        FROM pg_constraint c
        JOIN pg_class src_tbl ON src_tbl.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'public' AND c.contype = 'f';
      `);

        if (Array.isArray(fkRows)) {
          for (const fk of fkRows) {
            const safeConstraintName = `${fk.constraint_name}_${schemaName}`.slice(0, 63);
            if (existingFkNames.has(safeConstraintName)) continue;
            try {
              const rewrittenDef = fk.def.replace(
                /REFERENCES\s+(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?/i,
                `REFERENCES "${schemaName}"."$1"`
              );
              const escapedStmt = `ALTER TABLE "${schemaName}"."${fk.table_name}" ADD CONSTRAINT "${safeConstraintName}" ${rewrittenDef};`;
              await client.$executeRawUnsafe(`
              DO $$
              BEGIN
                ${escapedStmt}
              EXCEPTION
                WHEN duplicate_object THEN NULL;
              END $$;
            `);
              fksProvisioned++;
            } catch {
              // Foreign key may fail non-fatally if target constraint differs
            }
          }
        }
      } catch (fkErr) {
        console.warn(`[TenantDbManager] Non-fatal notice cloning foreign keys for ${schemaName}:`, fkErr);
      }

      return {
        tablesProvisioned,
        enumsProvisioned,
        columnsRemapped,
        fksProvisioned,
        clonedFromPublic: true,
      };
    } else {
      // Fallback: public schema is empty or inaccessible, provision from embedded migration DDL
      const fallback = await executePostgresFallbackDdl(client, schemaName);
      return {
        tablesProvisioned: fallback.tablesProvisioned,
        enumsProvisioned: fallback.enumsProvisioned,
        columnsRemapped: 0,
        fksProvisioned: fallback.fksProvisioned,
        clonedFromPublic: false,
      };
    }
  }

  /**
   * Initializes and seeds a newly provisioned tenant database/schema.
   */
  export async function initializeTenantDatabase(
    client: PrismaClient,
    tenantId: string,
    options?: TenantInitOptions,
    effectiveDbUrl?: string
  ): Promise<void> {
    let connectedSchema: string | undefined;
    if (effectiveDbUrl && !isSqliteRuntime()) {
      try {
        connectedSchema = new URL(effectiveDbUrl).searchParams.get("schema") || undefined;
      } catch {
        // Ignore URL parse error
      }
    }
    let meta = getTenantMetadata(tenantId) || ensureTenantRegistered(tenantId);
    const hasCustomPostgresUrl = Boolean(getProvisionedCustomPostgresUrlSync(tenantId));
    if (
      !isSqliteRuntime() &&
      !hasCustomPostgresUrl &&
      tenantId !== "default" &&
      connectedSchema &&
      connectedSchema !== "public" &&
      meta.isolationMode !== "SCHEMA"
    ) {
      meta =
        updateTenantMetadata(tenantId, {
          isolationMode: "SCHEMA",
          postgresDb: undefined,
          schemaOrDb: connectedSchema,
        }) || meta;
    }
    const companyName = meta.companyName || (tenantId === "default" ? "النظام المحاسبي الموحد" : `منشأة ${tenantId}`);

    if (isSqliteRuntime() || (!effectiveDbUrl && meta.isolationMode === "LOCAL_SQLITE") || (effectiveDbUrl || "").startsWith("file:")) {
      try {
        await client.$executeRawUnsafe("PRAGMA foreign_keys = ON;");
        await client.$queryRawUnsafe("PRAGMA journal_mode = WAL;");
        await client.$queryRawUnsafe("PRAGMA busy_timeout = 5000;");
      } catch {
        // Non-fatal
      }

      const statements = splitSqlStatements(EMBEDDED_SQLITE_MIGRATION_SQL);
      for (const rawStmt of statements) {
        const stmt = makeStatementIdempotent(rawStmt);
        try {
          await client.$executeRawUnsafe(stmt);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("already exists") || msg.includes("duplicate column name")) {
            continue;
          }
          throw err;
        }
      }
      await ensureSqliteAdditiveSchema(client);
    } else {
      // PostgreSQL runtime:
      if (tenantId === "default") {
        // Default tenant continues using existing public schema without alteration
        return;
      }
      const schemaName =
        connectedSchema ||
        (meta.isolationMode !== "SCHEMA" && meta.postgresDb ? "public" : resolveTenantSchemaName(tenantId));
      await provisionPostgresTenantSchema(client, schemaName);

      const requiredCoreTables = [
        "User",
        "EnterpriseProfile",
        "SystemSettings",
        "Account",
        "TreasuryAccount",
        "CurrencyRate",
        "LicenseState",
        "ImmutableAuditLog",
        "SyncChangeLog",
        "TenantDevice",
      ];
      const tableRows = await client.$queryRawUnsafe<Array<{ tablename: string }>>(
        `SELECT tablename FROM pg_tables WHERE schemaname = $1;`,
        schemaName
      );
      const presentTables = new Set((tableRows || []).map((r) => r.tablename));
      const missingTables = requiredCoreTables.filter((tbl) => !presentTables.has(tbl));
      if (missingTables.length > 0) {
        throw new Error(
          `PostgreSQL tenant schema "${schemaName}" is incomplete; missing required tables: ${missingTables.join(", ")}`
        );
      }
      try {
        await client.$executeRawUnsafe(
          `ALTER TABLE "${schemaName}"."TenantDevice" ADD COLUMN IF NOT EXISTS "activationKey" TEXT;`
        );
      } catch {
        // Non-fatal additive column check
      }
      await ensurePostgresInventoryAndMediaColumns(client, schemaName);
      await ensurePostgresPhase9Tables(client, schemaName, meta.slug || tenantId);
      await ensurePostgresWave4Schema(client, schemaName);
      await ensurePostgresPhaseAWhiteLabelColumns(client, schemaName);
      await ensurePostgresPhaseDTeamChatSchema(client, schemaName);
      await ensurePostgresPhaseEWhatsappAndPortalSchema(client, schemaName);
      await ensurePostgresWave1IntegrityConstraintsAndTriggers(client, schemaName);
      if (meta.isolationMode === "POOLED_RLS") {
        await provisionPooledTenantRlsPolicies(client, schemaName);
        throw new Error(
          "POOLED_RLS_DISABLED: POOLED_RLS isolation is disabled until full 86-table RLS and setTenantRlsContextTx() are enforced."
        );
      }
    }

    // 1. EnterpriseProfile
    const profileNameAr = meta.nameAr || companyName;
    const profileNameEn = meta.nameEn || `${tenantId.toUpperCase()} Enterprise`;
    const profileSlug = meta.slug && meta.slug !== "default" ? meta.slug : null;
    await client.enterpriseProfile.upsert({
      where: { id: "default" },
      update: {
        legalNameAr: profileNameAr,
        ...(meta.nameEn ? { legalNameEn: profileNameEn } : {}),
        ...(profileSlug ? { tenantSlug: profileSlug } : {}),
      },
      create: {
        id: "default",
        legalNameAr: profileNameAr,
        legalNameEn: profileNameEn,
        tenantSlug: profileSlug,
        taxNumber: "",
        commercialReg: "",
        currencyCode: "YER",
        isConfigured: true,
        address: "",
        phone: "",
        email: "",
        logoUrl: "/uas-logo.png",
        faviconUrl: null,
        brandColor: "#059669",
        taglineAr: "",
        taglineEn: "",
        showUasLogo: true,
        uasLogoStyle: "official-brand",
        showEnterpriseLogo: false,
        contactPhone: "",
        contactWhatsApp: "",
        contactAddress: "",
      },
    });

    // 2. SystemSettings
    await client.systemSettings.upsert({
      where: { id: "default" },
      update: {
        orgName: companyName,
      },
      create: {
        id: "default",
        orgName: companyName,
        logoText: "UAS",
        defaultLang: "ar",
        defaultTheme: "emerald",
        defaultCurrency: "YER",
      },
    });

    // 3. LicenseState
    await client.licenseState.upsert({
      where: { id: "active" },
      update: {},
      create: {
        id: "active",
        status: "ACTIVE",
        seatRegistryJson: "[]",
      },
    });

    // 4. Default Currencies & Rates
    const ratesCount = await client.currencyRate.count();
    if (ratesCount === 0) {
      await client.currencyRate.createMany({
        data: [
          { currencyCode: "YER", rateToYER: 1 },
          { currencyCode: "SAR", rateToYER: 425 },
          { currencyCode: "USD", rateToYER: 1620 },
        ],
      });
    }

    // 5. 6-Generation Chart of Accounts
    const accountCount = await client.account.count();
    let cashAccId: string | undefined;
    if (accountCount === 0) {
      const accountIdByCode = new Map<string, string>();
      for (const level of [1, 2, 3, 4, 5, 6] as const) {
        const nodes = STANDARD_COA_NODES.filter((n) => n.level === level);
        for (const node of nodes) {
          const parentId = node.parentCode
            ? (accountIdByCode.get(node.parentCode) ?? null)
            : null;
          const created = await client.account.create({
            data: {
              code: node.code,
              nameAr: node.nameAr,
              nameEn: node.nameEn,
              level: node.level,
              type: node.type,
              isPosting: node.isPosting,
              parentCode: node.parentCode,
              parentId,
              generation: node.level,
              isPostable: node.isPosting,
              parentAccountId: parentId,
            },
          });
          accountIdByCode.set(node.code, created.id);
        }
      }
      cashAccId = accountIdByCode.get("111101");
    }

    // 6. Main Cash Vault
    const treasuryCount = await client.treasuryAccount.count();
    if (treasuryCount === 0) {
      if (!cashAccId) {
        const acc = await client.account.findUnique({ where: { code: "111101" } });
        cashAccId = acc?.id;
      }
      if (cashAccId) {
        await client.treasuryAccount.create({
          data: {
            id: "t1",
            code: "TR-VAULT-YER",
            name: "الصندوق الرئيسي - يمني (Main Cash Vault - YER)",
            nameAr: "الصندوق الرئيسي - يمني",
            nameEn: "Main Cash Vault - YER",
            type: "VAULT",
            providerNameAr: "الخزينة النقدية الرئيسية",
            providerNameEn: "Main Cash Vault",
            accountHolderName: "الإدارة المالية",
            accountNumber: "CASH-01",
            branchOrAgent: "المركز الرئيسي",
            transferFeePercent: 0,
            dailyLimit: 0,
            isDefaultReceipts: true,
            isDefaultPayments: true,
            isActive: true,
            accountId: cashAccId,
            currency: "YER",
            currencyCode: "YER",
            balance: 0,
            balanceYER: 0,
          },
        });
      }
    }

    // 7. Initial SUPER_ADMIN / OWNER user
    const hasExplicitAdminInput = Boolean(
      options?.adminUsername || options?.adminEmail || options?.adminPassword
    );
    const adminUsername = (options?.adminUsername || "system_owner").trim() || "system_owner";
    const adminEmail = (
      options?.adminEmail ||
      (tenantId === "default"
        ? "admin@uas-ye.com"
        : meta.slug && meta.slug !== "default"
          ? `admin@${meta.slug}.${resolveDefaultCloudDomain()}`
          : `admin@${tenantId}.uas`)
    )
      .trim()
      .toLowerCase();
    const generatedOneTimePassword = !options?.adminPassword
      ? crypto.randomBytes(18).toString("base64url")
      : "";
    const adminPassword = options?.adminPassword || generatedOneTimePassword;
    const mustChangeGeneratedPassword = Boolean(generatedOneTimePassword);
    const adminName = (options?.adminName || "مدير النظام العام").trim() || "مدير النظام العام";

    const activeSuperAdmin = await client.user.findFirst({
      where: {
        role: "SUPER_ADMIN",
        active: true,
        isActive: true,
      },
      select: { id: true },
    });

    if (!activeSuperAdmin) {
      const existingU1 = await client.user.findUnique({ where: { id: "u1" }, select: { id: true } });
      const targetId = existingU1 ? undefined : "u1";
      await client.user.create({
        data: {
          ...(targetId ? { id: targetId } : {}),
          username: existingU1 ? `${adminUsername}_${tenantId}` : adminUsername,
          name: adminName,
          fullName: `${adminName} / ${companyName}`,
          displayName: "مدير النظام",
          phone: "",
          email: existingU1 ? `owner.${Date.now()}@${tenantId}.uas` : adminEmail,
          passwordHash: hashPassword(adminPassword),
          role: "SUPER_ADMIN",
          department: "الإدارة العليا",
          active: true,
          isActive: true,
          mustChangePassword: mustChangeGeneratedPassword,
          avatarChar: adminName.charAt(0) || "م",
          avatarColor: "#059669",
          preferredLang: "ar",
          preferredCurrency: "YER",
          preferredTheme: "emerald",
          assignedProjects: "[]",
        },
      });
    } else if (hasExplicitAdminInput) {
      const matchedAdmin = await client.user.findFirst({
        where: {
          OR: [{ username: adminUsername }, { email: adminEmail }],
        },
        select: { id: true },
      });

      if (matchedAdmin) {
        await client.user.update({
          where: { id: matchedAdmin.id },
          data: {
            role: "SUPER_ADMIN",
            active: true,
            isActive: true,
            archivedAt: null,
            ...(options?.adminName ? { name: adminName, fullName: `${adminName} / ${companyName}` } : {}),
            ...(options?.adminPassword ? { passwordHash: hashPassword(adminPassword) } : {}),
          },
        });
      } else {
        await client.user.create({
          data: {
            username: adminUsername,
            name: adminName,
            fullName: `${adminName} / ${companyName}`,
            displayName: "مدير النظام",
            phone: "",
            email: adminEmail,
            passwordHash: hashPassword(adminPassword),
            role: "SUPER_ADMIN",
            department: "الإدارة العليا",
            active: true,
            isActive: true,
            mustChangePassword: mustChangeGeneratedPassword,
            avatarChar: adminName.charAt(0) || "م",
            avatarColor: "#059669",
            preferredLang: "ar",
            preferredCurrency: "YER",
            preferredTheme: "emerald",
            assignedProjects: "[]",
          },
        });
      }
    }

    // 8. Baseline Audit Log
    const auditCount = await client.immutableAuditLog.count();
    if (auditCount === 0) {
      const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");
      const hash =
        "SHA256-" +
        crypto
          .createHash("sha256")
          .update(`UAS-TENANT-${tenantId}-INIT`)
          .digest("hex")
          .slice(0, 12)
          .toUpperCase();

      await client.immutableAuditLog.create({
        data: {
          id: `aud-init-${tenantId}`,
          timestamp: nowStr,
          userId: "u1",
          userDisplay: "مدير النظام العام (SUPER_ADMIN)",
          userRole: "SUPER_ADMIN",
          actionType: "تهيئة قاعدة بيانات المنشأة المستقلة",
          entityReference: `TENANT:${tenantId}`,
          details: `تمت تهيئة قاعدة البيانات المستقلة للمنشأة (${companyName}) بنجاح مع شجرة الحسابات والمسؤول الافتراضي.`,
          sha256Hash: hash,
        },
      });
    }

    // 9. Ensure default Client Portal form configuration row is present for new tenants
    await ensureDefaultPortalSettingsRow(client);

    // 10. Ensure Zero-Custom-Data-Entry commercial defaults in runtime environments
    // (Skipped under NODE_ENV=test so isolated tests that explicitly verify blank setup or manually call createFiscalYear keep full control)
    if (process.env.NODE_ENV !== "test") {
      await ensureCommercialTenantDefaults(client, {
        tenantSlug: meta.slug || tenantId,
        force: true,
        reconcileCatalog: false,
      }).catch((err) => {
        console.warn("[TenantDbManager] ensureCommercialTenantDefaults warning:", err);
      });
    }
  }

  async function ensurePostgresDatabaseExists(
    baseDbUrl: string,
    dbName: string
  ): Promise<"db_ready" | "fallback_schema"> {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbName)) {
      throw new Error(`Invalid PostgreSQL database identifier: "${dbName}"`);
    }
    assertNotProdDatabaseInTest(baseDbUrl);
    const adminClient = new PrismaClient({
      datasources: { db: { url: applyPgBouncerParams(baseDbUrl, { connectionLimit: 1 }) } },
      log: ["error"],
    });
    try {
      const rows = await adminClient.$queryRawUnsafe<Array<{ datname: string }>>(
        `SELECT datname FROM pg_database WHERE datname = $1;`,
        dbName
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return "db_ready";
      }

      const privRows = await adminClient.$queryRawUnsafe<Array<{ rolcreatedb: boolean; rolsuper: boolean }>>(
        `SELECT rolcreatedb, rolsuper FROM pg_roles WHERE rolname = current_user;`
      );
      const canCreateDb = Boolean(privRows?.[0]?.rolcreatedb || privRows?.[0]?.rolsuper);
      if (!canCreateDb) {
        return "fallback_schema";
      }

      try {
        await adminClient.$executeRawUnsafe(`CREATE DATABASE "${dbName}";`);
        return "db_ready";
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/permission denied|42501|insufficient_privilege/i.test(msg)) {
          return "fallback_schema";
        }
        throw err;
      }
    } finally {
      await adminClient.$disconnect().catch(() => { });
    }
  }

  /**
   * Retrieves or initializes an isolated PrismaClient for the given tenant ID.
   * Never caches an uninitialized client or marks a URL ready if initialization fails.
   */
  export async function getTenantPrisma(
    rawTenantId?: string | null,
    options?: TenantInitOptions
  ): Promise<PrismaClient> {
    const tenantId = normalizeTenantId(rawTenantId);
    if (tenantId !== "default" && !getProvisionedCustomPostgresUrlSync(tenantId)) {
      try {
        const { syncTenantDbConfigCacheForTenantAsync } = await import("./customDbService");
        await syncTenantDbConfigCacheForTenantAsync(tenantId);
      } catch {
        // Non-fatal fallback if central TenantDatabaseConfig table is unavailable yet
      }
    }
    const tenantDbUrl = resolveTenantDatabaseUrl(tenantId);

    if (!options?.forceReinitialize) {
      const existing = tenantPrismaCache.get(tenantId);
      if (existing && existing.dbUrl === tenantDbUrl && readyTenantDbUrls.has(tenantDbUrl)) {
        // LRU touch: update timestamp and move to end of Map
        const now = Date.now();
        existing.lastUsedAt = now;
        tenantPrismaCache.delete(tenantId);
        tenantPrismaCache.set(tenantId, existing);
        if (now - lastIdleSweepAtMs > 30_000) {
          lastIdleSweepAtMs = now;
          void evictTenantPrismaCacheIfNeeded(tenantId);
        }
        return existing.client;
      }
      if (existing && existing.dbUrl !== tenantDbUrl) {
        tenantPrismaCache.delete(tenantId);
        readyTenantDbUrls.delete(existing.dbUrl);
        await existing.client.$disconnect().catch(() => { });
      }
    } else {
      const stale = tenantPrismaCache.get(tenantId);
      if (stale) {
        tenantPrismaCache.delete(tenantId);
        readyTenantDbUrls.delete(tenantDbUrl);
        await stale.client.$disconnect().catch(() => { });
      }
    }

    const inflight = pendingTenantInitializations.get(tenantId);
    if (inflight) {
      return inflight;
    }

    const initPromise = (async (): Promise<PrismaClient> => {
      let meta = getTenantMetadata(tenantId) || findTenantBySlug(rawTenantId);
      let effectiveDbUrl = tenantDbUrl;
      if (
        isPostgresRuntime() &&
        tenantId !== "default" &&
        !getProvisionedCustomPostgresUrlSync(tenantId) &&
        meta?.isolationMode !== "DEDICATED_HOST_PG" &&
        meta?.isolationMode !== "LOCAL_SQLITE" &&
        meta?.postgresDb &&
        meta?.isolationMode !== "POOLED_RLS" &&
        meta?.isolationMode !== "SCHEMA"
      ) {
        const dbResult = await ensurePostgresDatabaseExists(
          cleanEnvDatabaseUrl(process.env.DATABASE_URL),
          meta.postgresDb
        );
        if (dbResult === "fallback_schema") {
          const schemaName = resolveTenantSchemaName(tenantId);
          meta =
            updateTenantMetadata(tenantId, {
              isolationMode: "SCHEMA",
              postgresDb: undefined,
              schemaOrDb: schemaName,
            }) || meta;
          effectiveDbUrl = resolveTenantDatabaseUrl(tenantId);
        }
      }

      await evictTenantPrismaCacheIfNeeded(
        tenantId,
        Math.max(1, getMaxCachedTenantClients() - 1)
      );

      assertNotProdDatabaseInTest(effectiveDbUrl);
      const client = new PrismaClient({
        datasources: {
          db: {
            url: effectiveDbUrl,
          },
        },
        log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
      });

      try {
        if (meta?.isolationMode === "POOLED_RLS") {
          throw new Error(
            "POOLED_RLS_DISABLED: POOLED_RLS isolation is disabled until full 86-table RLS and setTenantRlsContextTx() are enforced."
          );
        }
        await initializeTenantDatabase(client, tenantId, options, effectiveDbUrl);
        readyTenantDbUrls.add(effectiveDbUrl);
        const now = Date.now();
        tenantPrismaCache.set(tenantId, {
          client,
          dbUrl: effectiveDbUrl,
          lastUsedAt: now,
          createdAt: now,
        });
        await evictTenantPrismaCacheIfNeeded(tenantId);
        return client;
      } catch (err) {
        readyTenantDbUrls.delete(effectiveDbUrl);
        tenantPrismaCache.delete(tenantId);
        await client.$disconnect().catch(() => { });
        console.error(`[TenantDbManager] Error initializing tenant DB for '${tenantId}':`, err);
        throw err;
      }
    })().finally(() => {
      pendingTenantInitializations.delete(tenantId);
    });

      pendingTenantInitializations.set(tenantId, initPromise);
      return initPromise;
    }

/**
 * Resets tenant clients cache and disconnects all connections (for test cleanup).
 */
export async function resetTenantClientsForTests(): Promise<void> {
      for (const entry of tenantPrismaCache.values()) {
        try {
          await entry.client.$disconnect();
        } catch {
          // Ignore disconnect error
        }
      }
      tenantPrismaCache.clear();
      readyTenantDbUrls.clear();
      pendingTenantInitializations.clear();
      provisionedCustomPostgresUrlCache.clear();
    }
