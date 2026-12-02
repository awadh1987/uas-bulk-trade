import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  bootstrapSqliteFileFromMigrations,
  prepareSqliteMigrationStatements,
  sanitizePostgresStatementForSqlite,
  splitSqlStatements,
} from "../src/lib/sqliteBootstrap";

function currentPrismaProvider(): "sqlite" | "postgresql" {
  const schemaText = fs.readFileSync(path.resolve(process.cwd(), "prisma", "schema.prisma"), "utf8");
  return /^\s*provider\s*=\s*"sqlite"/im.test(schemaText) ? "sqlite" : "postgresql";
}

describe("Pure-Runtime Self-Healing SQLite Initialization (Zero CLI / Zero npx)", () => {
  it("strips PostgreSQL-only DDL (SCHEMA, POLICY, RLS, GRANT, REVOKE, ENUM, DO $$, CONSTRAINT) and bootstraps SQLite from baseline PostgreSQL migrations", async () => {
    const adversarialPgDdl = `
      CREATE SCHEMA IF NOT EXISTS "public";
      CREATE TYPE "TradeMode" AS ENUM ('BULK', 'PARTIAL');
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
          RAISE NOTICE 'test block with ; semicolons inside';
        END IF;
      END $$;
      CREATE TABLE "public"."CommercialWidget" (
        "cursor" SERIAL NOT NULL,
        "timestamp" TEXT NOT NULL,
        "mode" "TradeMode" NOT NULL DEFAULT 'BULK'::"TradeMode",
        "meta" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "amount" DECIMAL(18, 4) NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "CommercialWidget_pkey" PRIMARY KEY ("cursor")
      );
      CREATE INDEX "CommercialWidget_mode_idx" ON "public"."CommercialWidget" USING BTREE ("mode");
      ALTER TABLE "public"."CommercialWidget" ENABLE ROW LEVEL SECURITY;
      ALTER TABLE "public"."CommercialWidget" FORCE ROW LEVEL SECURITY;
      CREATE POLICY "widget_tenant_policy" ON "public"."CommercialWidget" USING (true);
      GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA public TO PUBLIC;
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      ALTER TABLE "CommercialWidget" ADD CONSTRAINT "fk_self" FOREIGN KEY ("cursor") REFERENCES "CommercialWidget"("cursor");
    `;

    const split = splitSqlStatements(adversarialPgDdl);
    assert.ok(
      split.some((s) => s.startsWith("DO $$") && s.includes("END $$")),
      "DO $$ ... END $$ block with internal semicolon must stay intact as one statement"
    );

    assert.equal(sanitizePostgresStatementForSqlite(`CREATE SCHEMA IF NOT EXISTS "public"`), null);
    assert.equal(sanitizePostgresStatementForSqlite(`CREATE POLICY "p" ON "T" USING (true)`), null);
    assert.equal(sanitizePostgresStatementForSqlite(`ALTER TABLE "T" ENABLE ROW LEVEL SECURITY`), null);
    assert.equal(sanitizePostgresStatementForSqlite(`GRANT SELECT ON "T" TO PUBLIC`), null);
    assert.equal(sanitizePostgresStatementForSqlite(`REVOKE ALL ON "T" FROM PUBLIC`), null);

    const prepared = prepareSqliteMigrationStatements(adversarialPgDdl);
    assert.equal(prepared.length, 2, "Only CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS should remain");
    assert.match(prepared[0], /^CREATE TABLE IF NOT EXISTS "CommercialWidget"/);
    assert.match(prepared[0], /"cursor" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT/);
    assert.match(prepared[0], /"timestamp" TEXT NOT NULL/);
    assert.match(prepared[0], /"mode" TEXT NOT NULL DEFAULT 'BULK'/);
    assert.match(prepared[0], /"meta" TEXT NOT NULL DEFAULT '\{\}'/);
    assert.match(prepared[0], /"amount" DECIMAL NOT NULL DEFAULT 0/);
    assert.match(prepared[0], /"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP/);
    assert.doesNotMatch(prepared[0], /DATETIME\s*\(/);
    assert.doesNotMatch(prepared[0], /CONSTRAINT\s+"CommercialWidget_pkey"/);

    const multiAlterPrepared = prepareSqliteMigrationStatements(`
      ALTER TABLE "CommercialWidget"
        ADD COLUMN IF NOT EXISTS "extraQty" DECIMAL(18, 4) NOT NULL DEFAULT 0,
        ADD COLUMN "note" TEXT DEFAULT 'a,b',
        ALTER COLUMN "amount" SET DEFAULT 1;
    `);
    assert.equal(multiAlterPrepared.length, 2, "Multi-clause ALTER TABLE should expand to 2 ADD COLUMN statements and drop ALTER COLUMN");
    assert.match(multiAlterPrepared[0], /^ALTER TABLE "CommercialWidget" ADD COLUMN "extraQty" DECIMAL NOT NULL DEFAULT 0$/);
    assert.match(multiAlterPrepared[1], /^ALTER TABLE "CommercialWidget" ADD COLUMN "note" TEXT DEFAULT 'a,b'$/);

    const tmpDir = path.resolve(process.cwd(), "tests", ".tmp-sqlite-pg-ddl");
    const tmpDbPath = path.join(tmpDir, "pg-sanitized.db");
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });

    try {
      const res = await bootstrapSqliteFileFromMigrations(tmpDbPath, adversarialPgDdl);
      assert.equal(fs.existsSync(tmpDbPath), true, "SQLite DB file must be created");
      assert.ok(res.appliedMigrations >= 2, "Baseline migration + extra adversarial DDL must apply");
      assert.ok(res.tableNames.includes("Account"), "Account table must be created");
      assert.ok(res.tableNames.includes("JournalEntry"), "JournalEntry table must be created");
      assert.ok(res.tableNames.includes("SyncChangeLog"), "SERIAL table SyncChangeLog must be created");
      assert.ok(res.tableNames.includes("CommercialWidget"), "Adversarial sanitized table must be created");
      assert.ok(res.tableNames.includes("ClientGoodsRequest"), "ClientGoodsRequest table must be created");
      assert.ok(res.tableNames.includes("ClientPortalThreadMessage"), "ClientPortalThreadMessage table must be created");
      assert.ok(res.tableNames.includes("ClientReturnRequest"), "ClientReturnRequest table must be created");
      assert.ok(res.tableNames.includes("StockBalance"), "StockBalance table must be created");
      assert.ok(res.tableNames.includes("CommercialOutboundOrder"), "CommercialOutboundOrder table must be created");
      assert.ok(res.tableNames.includes("CommercialDispatchTrip"), "CommercialDispatchTrip table must be created");
      assert.ok(res.tableNames.includes("FixedAsset"), "FixedAsset table must be created");
      assert.ok(res.tableNames.includes("FixedAssetDepreciation"), "FixedAssetDepreciation table must be created");
      assert.ok(res.tableNames.includes("_prisma_migrations"), "_prisma_migrations table must be created");
    } finally {
      if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("creates missing SQLite file, applies all migrations, and seeds baseline records automatically (when Prisma SQLite client is active)", (t) => {
    if (currentPrismaProvider() !== "sqlite") {
      t.skip("Prisma client currently compiled for postgresql (runtime SQLite tested via bootstrapSqliteFileFromMigrations & db:sqlite pass)");
      return;
    }

    const tmpDir = path.resolve(process.cwd(), "tests", ".tmp-sqlite-heal");
    const tmpDbPath = path.join(tmpDir, "fresh-customer.db");

    // Ensure fresh state: remove any prior temp DB
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    assert.equal(fs.existsSync(tmpDbPath), false, "DB file must not exist before self-healing");

    const dbUrl = `file:${tmpDbPath.replace(/\\/g, "/")}`;
    const runnerScript = `
      import { ensureSqliteDatabaseReady } from "../src/lib/sqliteBootstrap";
      import { prisma } from "../src/lib/prisma";

      async function run() {
        await ensureSqliteDatabaseReady();
        const tables = await prisma.$queryRawUnsafe("SELECT name FROM sqlite_master WHERE type='table'");
        const migrations = await prisma.$queryRawUnsafe("SELECT migration_name, applied_steps_count FROM _prisma_migrations");
        const profile = await prisma.enterpriseProfile.findUnique({ where: { id: "default" } });
        const settings = await prisma.systemSettings.findUnique({ where: { id: "default" } });
        const license = await prisma.licenseState.findUnique({ where: { id: "active" } });
        const accountCount = await prisma.account.count();
        const treasuryCount = await prisma.treasuryAccount.count();
        const ratesCount = await prisma.currencyRate.count();
        const projectCount = await prisma.project.count();

        // Call a second time to verify idempotency
        await ensureSqliteDatabaseReady();

        console.log(JSON.stringify({
          tableCount: tables.length,
          tableNames: tables.map((t) => t.name),
          migrations,
          hasProfile: Boolean(profile),
          hasSettings: Boolean(settings),
          licenseStatus: license?.status,
          accountCount,
          treasuryCount,
          ratesCount,
          projectCount,
        }));
        await prisma.$disconnect();
      }
      run().catch((err) => { console.error(err); process.exit(1); });
    `;

    const tmpScriptPath = path.resolve(process.cwd(), "tests", ".tmp-heal-runner.ts");
    fs.writeFileSync(tmpScriptPath, runnerScript, "utf8");

    try {
      const tsxBin = path.resolve(
        process.cwd(),
        "node_modules",
        ".bin",
        process.platform === "win32" ? "tsx.cmd" : "tsx"
      );
      const stdout = execFileSync(tsxBin, [tmpScriptPath], {
        cwd: process.cwd(),
        encoding: "utf8",
        shell: process.platform === "win32",
        env: {
          ...process.env,
          DATABASE_URL: dbUrl,
        },
      });

      const lastLine = stdout.trim().split(/\r?\n/).pop() || "{}";
      const summary = JSON.parse(lastLine);

      assert.equal(fs.existsSync(tmpDbPath), true, "SQLite DB file must be created automatically");
      assert.ok(summary.tableNames.includes("EnterpriseProfile"), "EnterpriseProfile table must exist");
      assert.ok(summary.tableNames.includes("LicenseState"), "LicenseState table must exist");
      assert.ok(summary.tableNames.includes("Account"), "Account table must exist");
      assert.ok(summary.tableNames.includes("Project"), "Project table must exist");
      assert.ok(summary.tableNames.includes("_prisma_migrations"), "_prisma_migrations table must exist");
      assert.ok(summary.migrations.length >= 1, "At least 1 migration must be recorded in _prisma_migrations");
      assert.equal(summary.hasProfile, true, "Default EnterpriseProfile must be upserted");
      assert.equal(summary.hasSettings, true, "Default SystemSettings must be upserted");
      assert.equal(summary.licenseStatus, "UNLICENSED", "Default LicenseState must be upserted");
      assert.ok(summary.accountCount > 50, `Full 6-generation COA should be seeded (got ${summary.accountCount})`);
      assert.equal(summary.treasuryCount, 1, "Main Cash Vault should be seeded");
      assert.equal(summary.ratesCount, 3, "Default currency rates (YER, SAR, USD) should be seeded");
      assert.equal(summary.projectCount, 0, "Zero-transaction clean baseline must have 0 demo projects");
    } finally {
      if (fs.existsSync(tmpScriptPath)) fs.unlinkSync(tmpScriptPath);
      if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
