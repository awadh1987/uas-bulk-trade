import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const EPHEM_DB_PREFIX = "ephem_ty_test_";

export function assertSafeEphemeralName(dbName) {
  const clean = String(dbName || "").trim();
  if (!/^ephem_ty_test_[a-zA-Z0-9_]+$/.test(clean) || clean.length > 62) {
    throw new Error(`UNSAFE_EPHEMERAL_DB_NAME: "${clean}"`);
  }
  return clean;
}

export function resolveBasePostgresUrl() {
  const candidates = [
    process.env.TEST_PG_BASE_URL,
    process.env.EPHEM_PG_BASE_URL,
  ];
  for (const relEnv of [".env.production", ".env"]) {
    const p = path.join(REPO_ROOT, relEnv);
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, "utf8");
    const m = text.match(/^DATABASE_URL\s*=\s*(.+)$/m);
    if (m && m[1].trim()) {
      candidates.push(m[1].trim().replace(/^["']|["']$/g, ""));
    }
  }
  for (const raw of candidates) {
    const c = String(raw || "").trim().replace(/^["']|["']$/g, "");
    if (c.toLowerCase().startsWith("postgresql://") || c.toLowerCase().startsWith("postgres://")) {
      return c;
    }
  }
  throw new Error("NO_POSTGRES_BASE_URL_FOUND_FOR_EPHEMERAL_TESTS");
}

export function buildPrismaDbUrl(baseUrl, dbName, schema = "public") {
  const u = new URL(baseUrl);
  if (u.port === "6432") u.port = "5432";
  u.pathname = `/${dbName}`;
  u.searchParams.delete("pgbouncer");
  u.searchParams.set("schema", schema);
  return u.toString();
}

export function buildPsqlLibpqUri(baseUrl, dbName) {
  const u = new URL(baseUrl);
  if (u.port === "6432") u.port = "5432";
  u.pathname = `/${dbName}`;
  u.search = "";
  return u.toString();
}

function runPsql(baseUrl, dbName, { sql, file } = {}) {
  const uri = buildPsqlLibpqUri(baseUrl, dbName);
  const args = [uri, "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1"];
  if (sql) args.push("-c", sql);
  if (file) args.push("-f", file);
  return execFileSync("psql", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function listAllPostgresDatabases(baseUrl = resolveBasePostgresUrl()) {
  const out = runPsql(baseUrl, "postgres", {
    sql: "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname;",
  });
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function dropEphemeralDb(dbName, baseUrl = resolveBasePostgresUrl()) {
  const safeName = assertSafeEphemeralName(dbName);
  try {
    runPsql(baseUrl, "postgres", {
      sql: `DROP DATABASE IF EXISTS "${safeName}" WITH (FORCE);`,
    });
  } catch {
    runPsql(baseUrl, "postgres", {
      sql: `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${safeName}' AND pid <> pg_backend_pid();`,
    });
    runPsql(baseUrl, "postgres", {
      sql: `DROP DATABASE IF EXISTS "${safeName}";`,
    });
  }
}

export function isAllowedTestDatabaseName(dbName) {
  const clean = String(dbName || "").trim();
  const lower = clean.toLowerCase();
  if (!clean) return false;
  if (lower === "uas_unit_test_nodb") return true;
  return /^ephem_ty_test_[a-zA-Z0-9_]+$/.test(clean) && clean.length <= 62;
}

export function dropNewlyLeakedDb(dbName, beforeSet, baseUrl = resolveBasePostgresUrl()) {
  const clean = String(dbName || "").trim();
  if (!clean || beforeSet.has(clean)) {
    throw new Error(`REFUSING_TO_DROP_PREEXISTING_DB: "${clean}"`);
  }
  if (!isAllowedTestDatabaseName(clean)) {
    throw new Error(
      `REFUSING_TO_DROP_NON_ALLOWLISTED_DB: "${clean}" (only ephem_ty_test_* or uas_unit_test_nodb may be dropped)`
    );
  }
  try {
    runPsql(baseUrl, "postgres", {
      sql: `DROP DATABASE IF EXISTS "${clean}" WITH (FORCE);`,
    });
  } catch {
    // Ignore best-effort cleanup failure
  }
}

function applyWave1IntegritySql(targetUrl, baseUrl, dbName) {
  const migPath = path.join(
    REPO_ROOT,
    "prisma",
    "migrations",
    "20261206000000_wave1_reconcile_and_db_integrity",
    "migration.sql"
  );
  if (!fs.existsSync(migPath)) return;
  const fullSql = fs.readFileSync(migPath, "utf8");
  const marker = "-- 9. JournalEntryLine CHECK Constraints";
  const idx = fullSql.indexOf(marker);
  if (idx < 0) return;
  const integritySql = fullSql.slice(idx);
  const tmpSqlFile = path.join("/tmp", `uas_wave1_int_${dbName}.sql`);
  fs.writeFileSync(tmpSqlFile, integritySql, "utf8");
  try {
    runPsql(baseUrl, dbName, { file: tmpSqlFile });
  } finally {
    fs.rmSync(tmpSqlFile, { force: true });
  }
  void targetUrl;
}

export function initSchemaAndSeedDb(dbName, baseUrl = resolveBasePostgresUrl()) {
  const safeName = assertSafeEphemeralName(dbName);
  dropEphemeralDb(safeName, baseUrl);
  runPsql(baseUrl, "postgres", { sql: `CREATE DATABASE "${safeName}";` });

  const targetUrl = buildPrismaDbUrl(baseUrl, safeName, "public");
  const childEnv = {
    ...process.env,
    DATABASE_URL: targetUrl,
    NODE_ENV: "test",
    UAS_SESSION_SECRET:
      process.env.UAS_SESSION_SECRET || "test-session-secret-0123456789abcdef0123456789abcdef",
    UAS_CLIENT_PORTAL_SECRET:
      process.env.UAS_CLIENT_PORTAL_SECRET || "test-portal-secret-0123456789abcdef0123456789abcdef",
    UAS_WEBHOOK_SECRET:
      process.env.UAS_WEBHOOK_SECRET || "test-webhook-secret-0123456789abcdef0123456789abcdef",
    TRADING_YE_GATE_TOKEN:
      process.env.TRADING_YE_GATE_TOKEN || "test-gate-token-0123456789abcdef0123456789abcdef",
    TENANT_DB_ENCRYPTION_KEY:
      process.env.TENANT_DB_ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    UAS_TEST_DEFAULT_SCHEMA_ISOLATION: "1",
  };

  execFileSync(
    process.execPath,
    [
      path.join(REPO_ROOT, "node_modules/prisma/build/index.js"),
      "db",
      "push",
      "--skip-generate",
      "--accept-data-loss",
    ],
    { cwd: REPO_ROOT, env: childEnv, stdio: "pipe" }
  );

  applyWave1IntegritySql(targetUrl, baseUrl, safeName);

  execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs"), path.join(REPO_ROOT, "prisma/seed.ts")],
    { cwd: REPO_ROOT, env: childEnv, stdio: "pipe" }
  );

  return targetUrl;
}

export function cloneFromTemplateDb(newDbName, templateDbName, baseUrl = resolveBasePostgresUrl()) {
  const safeNew = assertSafeEphemeralName(newDbName);
  const safeTpl = assertSafeEphemeralName(templateDbName);
  dropEphemeralDb(safeNew, baseUrl);
  runPsql(baseUrl, "postgres", {
    sql: `CREATE DATABASE "${safeNew}" TEMPLATE "${safeTpl}";`,
  });
  return buildPrismaDbUrl(baseUrl, safeNew, "public");
}

// CLI mode when executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , cmd, arg1, arg2] = process.argv;
  const baseUrl = resolveBasePostgresUrl();
  if (cmd === "init-template" || cmd === "create-single") {
    const url = initSchemaAndSeedDb(arg1, baseUrl);
    process.stdout.write(url + "\n");
  } else if (cmd === "clone") {
    const url = cloneFromTemplateDb(arg1, arg2, baseUrl);
    process.stdout.write(url + "\n");
  } else if (cmd === "drop") {
    dropEphemeralDb(arg1, baseUrl);
  } else if (cmd === "list-dbs") {
    process.stdout.write(listAllPostgresDatabases(baseUrl).join("\n") + "\n");
  } else {
    console.error(`Unknown command: ${cmd}`);
    process.exit(2);
  }
}
