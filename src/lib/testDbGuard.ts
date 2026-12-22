import fs from "node:fs";
import path from "node:path";

const ALLOWED_TEST_EXACT_DB_NAMES = new Set(["uas_unit_test_nodb"]);
const ALLOWED_TEST_DB_PREFIXES = ["ephem_ty_test_"];

export function isAllowedTestDatabaseName(dbName: string): boolean {
  const lowerDb = String(dbName || "").trim().toLowerCase();
  if (!lowerDb) return false;
  if (ALLOWED_TEST_EXACT_DB_NAMES.has(lowerDb)) return true;
  return ALLOWED_TEST_DB_PREFIXES.some((prefix) => lowerDb.startsWith(prefix));
}

export function isTestExecutionRuntime(): boolean {
  if (Boolean(process.env.NODE_TEST_CONTEXT)) return true;
  if (process.env.NODE_ENV === "test") return true;
  return process.argv.some(
    (arg) => arg === "--test" || arg.endsWith(".test.ts") || arg.endsWith(".test.mjs")
  );
}

function readDotEnvDatabaseUrl(): string {
  for (const relPath of [".env", ".env.production"]) {
    try {
      const envPath = path.join(process.cwd(), relPath);
      if (!fs.existsSync(envPath)) continue;
      const content = fs.readFileSync(envPath, "utf8");
      const match = content.match(/^DATABASE_URL\s*=\s*(.+)$/m);
      if (match && match[1].trim()) {
        return match[1].trim().replace(/^["']|["']$/g, "");
      }
    } catch {
      // Ignore individual unreadable env files
    }
  }
  return "";
}

export function extractPostgresDbName(urlStr: string): string | null {
  const trimmed = String(urlStr || "").trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith("postgresql://") && !lower.startsWith("postgres://")) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    const name = parsed.pathname.replace(/^\/+/, "").split("/")[0]?.trim() || "";
    return name || null;
  } catch {
    const match = trimmed.match(/\/([^/?#]+)(?:\?|$)/);
    return match ? match[1].trim() : null;
  }
}

export function assertPostgresUrlInTest(explicitUrl?: string | null): void {
  if (!isTestExecutionRuntime()) return;
  const effectiveUrl =
    (explicitUrl && explicitUrl.trim()) ||
    (process.env.DATABASE_URL && process.env.DATABASE_URL.trim()) ||
    readDotEnvDatabaseUrl();

  if (!effectiveUrl) {
    throw new Error(
      "TEST_DB_URL_MISSING: DATABASE_URL must be configured as a postgresql:// URL pointing to an isolated ephem_ty_test_* database."
    );
  }
  const lower = effectiveUrl.toLowerCase();
  if (!lower.startsWith("postgresql://") && !lower.startsWith("postgres://")) {
    throw new Error(
      `TEST_DB_URL_PROTOCOL_INVALID: Expected postgresql:// DATABASE_URL in test mode (received non-PostgreSQL scheme).`
    );
  }
}

/**
 * Hard safety guard preventing automated tests from ever connecting to live production databases.
 */
export function assertNotProdDatabaseInTest(explicitUrl?: string | null): void {
  if (!isTestExecutionRuntime()) return;
  const effectiveUrl =
    (explicitUrl && explicitUrl.trim()) ||
    (process.env.DATABASE_URL && process.env.DATABASE_URL.trim()) ||
    readDotEnvDatabaseUrl();

  const dbName = extractPostgresDbName(effectiveUrl);
  if (!dbName) {
    assertPostgresUrlInTest(effectiveUrl);
    return;
  }

  if (isAllowedTestDatabaseName(dbName)) return;
  throw new Error(
    `PROD_DB_GUARD_VIOLATION: Refusing to connect Prisma in test mode to non-allowlisted database "${dbName}". Only isolated ephemeral ephem_ty_test_* or uas_unit_test_nodb databases are permitted.`
  );
}
