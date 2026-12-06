import fs from "node:fs";
import path from "node:path";

const PROTECTED_PROD_DB_NAMES = new Set([
  "trading_ye_prod",
  "trading_ye_alnsyry",
  "trading_ye_kamel",
  "trading_ye_kaml",
  "eventledger_prod",
  "postgres",
  "uas_qat_prod",
]);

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
  if (!dbName) return;

  const lowerDb = dbName.toLowerCase();
  if (lowerDb.startsWith("ephem_ty_test_") || lowerDb === "uas_unit_test_nodb") return;
  if (
    PROTECTED_PROD_DB_NAMES.has(lowerDb) ||
    lowerDb.endsWith("_prod") ||
    lowerDb.startsWith("uas_")
  ) {
    throw new Error(
      `PROD_DB_GUARD_VIOLATION: Refusing to connect Prisma in test mode to protected database "${dbName}". Use an isolated ephemeral ephem_ty_test_* database.`
    );
  }
}
