import "./_guardProdDb";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { issueSessionToken } from "../src/lib/authSession";
import { canonicalizeLicensePayload, type UasSignedLicense } from "../src/lib/licensing";
import { prisma } from "../src/lib/prisma";
import {
  REDACTED_SECRET_MASK,
  assertTenantDbEncryptionKeyConfigured,
  decryptTenantDbCredentials,
  encryptTenantDbCredentials,
  ensureTenantRegistered,
  normalizeTenantId,
  redactDatabaseUrlCredentials,
  resetTenantClientsForTests,
  runWithTenant,
  unregisterTenant,
  validateCustomPostgresTarget,
  validateLocalDbHost,
} from "../src/lib/tenant";
import { POST as licensingActivatePOST } from "../src/app/api/licensing/activate/route";
import {
  GET as dbConfigGET,
  PUT as dbConfigPUT,
} from "../src/app/api/tenant/database/config/route";
import { POST as dbTestPOST } from "../src/app/api/tenant/database/test/route";
import { POST as dbProvisionPOST } from "../src/app/api/tenant/database/provision/route";
import { GET as dbHealthGET } from "../src/app/api/tenant/database/health/route";

function makeSignedLicense(
  slug: string,
  companyNameAr: string,
  companyNameEn: string
): UasSignedLicense {
  const privPath = path.join(process.cwd(), "keys", "uas-license-private.pem");
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, "utf8"));
  const licPayload = {
    license_id: `UAS-DB-${slug}-${Date.now()}`,
    customer_name: companyNameAr,
    company_name: companyNameAr,
    name_ar: companyNameAr,
    name_en: companyNameEn,
    tenant_slug: slug,
    tenant_url: `https://${slug}.trading-ye.online`,
    hwid: "*",
    allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
    max_branches: 3,
    max_lan_seats: 10,
    max_users: 10,
    per_user_devices: { windows: 1, android: 1 },
    issued_at: new Date(Date.now() - 60_000).toISOString(),
    expires_at: new Date(Date.now() + 86400_000 * 30).toISOString(),
  };
  const signature = crypto
    .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), privateKey)
    .toString("base64");
  return { ...licPayload, signature };
}

function runHelper(args: string[]) {
  const helperPath = path.join(process.cwd(), "scripts/ephemeral-pg-helper.mjs");
  return execFileSync(process.execPath, [helperPath, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

describe("Enterprise Expansion Phase C: Custom Server DB & Local DB Host (BYO-DB)", () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const slugA = `byodb-a-${uniqueSuffix}`;
  const idA = normalizeTenantId(slugA);
  const hostA = `${slugA}.trading-ye.online`;

  const slugB = `byodb-b-${uniqueSuffix}`;
  const idB = normalizeTenantId(slugB);

  const customEphemDbName = `ephem_ty_test_byodb_${uniqueSuffix}`;
  const basePgUrl = new URL(String(process.env.DATABASE_URL));
  const pgUser = decodeURIComponent(basePgUrl.username || "postgres");
  const pgPass = decodeURIComponent(basePgUrl.password || "");
  const pgHost = basePgUrl.hostname || "127.0.0.1";
  const pgPort = Number(basePgUrl.port || 5432);

  let createdByoDb = false;

  after(async () => {
    delete process.env.ALLOW_EPHEMERAL_LOCAL_BYODB_IN_TEST;
    await resetTenantClientsForTests();
    unregisterTenant(idA);
    unregisterTenant(idB);
    if (createdByoDb) {
      try {
        runHelper(["drop", customEphemDbName]);
      } catch {
        // Ignore cleanup failure
      }
    }
  });

  async function seedTenant(slug: string, tenantId: string, nameAr: string, nameEn: string) {
    ensureTenantRegistered(tenantId, nameAr, {
      slug,
      nameAr,
      nameEn,
      isolationMode: "SCHEMA",
    });

    await runWithTenant(tenantId, async () => {
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        update: {
          tenantSlug: slug,
          legalNameAr: nameAr,
          legalNameEn: nameEn,
          whiteLabelEnabled: true,
          brandDisplayNameAr: nameAr,
          brandDisplayNameEn: nameEn,
          brandShortMark: slug.slice(0, 2).toUpperCase(),
          isConfigured: true,
        },
        create: {
          id: "default",
          tenantSlug: slug,
          legalNameAr: nameAr,
          legalNameEn: nameEn,
          whiteLabelEnabled: true,
          brandDisplayNameAr: nameAr,
          brandDisplayNameEn: nameEn,
          brandShortMark: slug.slice(0, 2).toUpperCase(),
          isConfigured: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u1" },
        update: { role: "SUPER_ADMIN", active: true, isActive: true },
        create: {
          id: "u1",
          username: `sa_${slug}`,
          email: `sa@${slug}.test`,
          passwordHash: "hash",
          role: "SUPER_ADMIN",
          name: "DB Admin",
          fullName: "DB Admin",
          displayName: "DB Admin",
          active: true,
          isActive: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u-aud" },
        update: { role: "EXTERNAL_AUDITOR", active: true, isActive: true },
        create: {
          id: "u-aud",
          username: `aud_${slug}`,
          email: `aud@${slug}.test`,
          passwordHash: "hash",
          role: "EXTERNAL_AUDITOR",
          name: "Auditor",
          fullName: "Auditor",
          displayName: "Auditor",
          active: true,
          isActive: true,
        },
      });
    });

    const signed = makeSignedLicense(slug, nameAr, nameEn);
    const actRes = await licensingActivatePOST(
      new NextRequest(`https://${slug}.trading-ye.online/api/licensing/activate`, {
        method: "POST",
        headers: { host: `${slug}.trading-ye.online`, "content-type": "application/json" },
        body: JSON.stringify({
          licenseFileContent: JSON.stringify(signed),
          userEmail: `sa@${slug}.trading-ye.online`,
          platform: "windows",
        }),
      })
    );
    assert.equal(actRes.status, 200);
  }

  it("1. Enforces AES-256-GCM encryption, AAD tenant binding, tamper resistance, and secret redaction", () => {
    const cipher = encryptTenantDbCredentials({ password: "SuperSecretDbPassword#2026" }, slugA);
    assert.ok(cipher.startsWith("tdb1$"));
    assert.equal(cipher.includes("SuperSecretDbPassword"), false);

    const decOk = decryptTenantDbCredentials(cipher, slugA);
    assert.equal(decOk?.password, "SuperSecretDbPassword#2026");

    // Cross-tenant AAD mismatch fails decryption
    assert.equal(decryptTenantDbCredentials(cipher, slugB), null);

    // Tampered ciphertext fails GCM auth tag check
    const parts = cipher.split("$");
    const tampered = `${parts[0]}$${parts[1]}$${parts[2]}$ff${parts[3].slice(2)}`;
    assert.equal(decryptTenantDbCredentials(tampered, slugA), null);

    const scrubbed = redactDatabaseUrlCredentials(
      "Error connecting to postgresql://app_user:TopSecret99@db.example.com:5432/mydb"
    );
    assert.equal(scrubbed.includes("TopSecret99"), false);
    assert.ok(scrubbed.includes("app_user:********@db.example.com"));

    // Startup guard throws in production when TENANT_DB_ENCRYPTION_KEY is missing/weak
    const envObj = process.env as Record<string, string | undefined>;
    const prevNodeEnv = envObj.NODE_ENV;
    const prevKey = envObj.TENANT_DB_ENCRYPTION_KEY;
    try {
      envObj.NODE_ENV = "production";
      envObj.TENANT_DB_ENCRYPTION_KEY = "short";
      assert.throws(() => assertTenantDbEncryptionKeyConfigured(), /SECURITY_STARTUP_ABORT/);
      envObj.TENANT_DB_ENCRYPTION_KEY = prevKey;
      assert.doesNotThrow(() => assertTenantDbEncryptionKeyConfigured());
    } finally {
      envObj.NODE_ENV = prevNodeEnv;
      envObj.TENANT_DB_ENCRYPTION_KEY = prevKey;
    }
  });

  it("2. Blocks SSRF metadata/internal/platform hosts & protected DBs while validating localDbHost", () => {
    const blockedTargets = [
      { host: "169.254.169.254", database: "tenant_db", username: "app", port: 5432 },
      { host: "metadata.google.internal", database: "tenant_db", username: "app", port: 5432 },
      { host: "127.0.0.1", database: "tenant_db", username: "app", port: 5432 },
      { host: "localhost", database: "tenant_db", username: "app", port: 5432 },
      { host: "[::1]", database: "tenant_db", username: "app", port: 5432 },
      { host: "10.0.0.12", database: "tenant_db", username: "app", port: 5432 },
      { host: "192.168.1.50", database: "tenant_db", username: "app", port: 5432 },
      { host: "199.247.0.53", database: "tenant_db", username: "app", port: 5432 },
      { host: "trading-ye.online", database: "tenant_db", username: "app", port: 5432 },
      { host: "db.qat.world", database: "tenant_db", username: "app", port: 5432 },
      { host: "db.customer-erp.com", database: "trading_ye_prod", username: "app", port: 5432 },
      { host: "db.customer-erp.com", database: "trading_ye_alnsyry", username: "app", port: 5432 },
      { host: "db.customer-erp.com", database: "uas_qat_prod", username: "app", port: 5432 },
      { host: "db.customer-erp.com", database: "eventledger_prod", username: "app", port: 5432 },
      { host: "db.customer-erp.com", database: "tenant_db", username: "app", port: 3010 },
      { host: "db.customer-erp.com", database: "tenant_db", username: "app", port: 22 },
    ];
    for (const target of blockedTargets) {
      const check = validateCustomPostgresTarget(target);
      assert.equal(check.valid, false, `Expected blocked target: ${JSON.stringify(target)}`);
    }

    assert.equal(validateCustomPostgresTarget({
      host: "pg-eu.customer-erp.com",
      port: 5432,
      database: "customer_ledger_prod",
      username: "uas_client_role",
      sslMode: "require",
    }).valid, true);

    assert.equal(validateLocalDbHost("192.168.1.50:5432").valid, true);
    assert.equal(validateLocalDbHost("office-server.lan").valid, true);
    assert.equal(validateLocalDbHost("169.254.169.254").valid, false);
    assert.equal(validateLocalDbHost("199.247.0.53").valid, false);
    assert.equal(validateLocalDbHost("trading_ye_prod").valid, false);
  });

  it("3. Executes full BYO-DB config, masking, RBAC, test connection, provisioning, Wave 1 constraints & tenant DB routing", async () => {
    await seedTenant(slugA, idA, "شركة النخبة BYO-DB", "Acme BYO-DB Co");
    await seedTenant(slugB, idB, "شركة بيتا المعزولة", "Beta Isolated Co");

    // Provision a fresh empty PostgreSQL database exclusively for Tenant A's BYO-DB test
    const basePostgresUri = new URL(String(process.env.DATABASE_URL));
    basePostgresUri.pathname = "/postgres";
    basePostgresUri.search = "";
    execFileSync(
      "psql",
      [basePostgresUri.toString(), "-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE "${customEphemDbName}";`],
      { cwd: process.cwd(), stdio: "pipe" }
    );
    createdByoDb = true;

    const saTokenA = issueSessionToken({
      userId: "u1",
      userRole: "SUPER_ADMIN",
      userDisplay: "DB Admin",
      tenantId: idA,
    });
    const audTokenA = issueSessionToken({
      userId: "u-aud",
      userRole: "EXTERNAL_AUDITOR",
      userDisplay: "Auditor",
      tenantId: idA,
    });

    // EXTERNAL_AUDITOR blocked from modifying DB config
    const audPut = await dbConfigPUT(
      new NextRequest(`https://${hostA}/api/tenant/database/config`, {
        method: "PUT",
        headers: {
          host: hostA,
          authorization: `Bearer ${audTokenA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ dbMode: "DEDICATED_DB", localDbHost: "192.168.1.50" }),
      })
    );
    assert.equal(audPut.status, 403);

    // POOLED_RLS rejected
    const pooledPut = await dbConfigPUT(
      new NextRequest(`https://${hostA}/api/tenant/database/config`, {
        method: "PUT",
        headers: {
          host: hostA,
          authorization: `Bearer ${saTokenA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ dbMode: "POOLED_RLS" }),
      })
    );
    assert.equal(pooledPut.status, 400);

    // Enable ephemeral local BYO-DB test mode (strictly scoped to ephem_ty_test_*)
    process.env.ALLOW_EPHEMERAL_LOCAL_BYODB_IN_TEST = "1";

    const putKey = `db-cfg-${uniqueSuffix}`;
    const effectivePass = pgPass || "ephem-local-pass";
    const putReq = () =>
      new NextRequest(`https://${hostA}/api/tenant/database/config`, {
        method: "PUT",
        headers: {
          host: hostA,
          authorization: `Bearer ${saTokenA}`,
          "x-idempotency-key": putKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          dbMode: "DEDICATED_HOST_PG",
          localDbHost: "192.168.10.25:5432",
          host: pgHost,
          port: pgPort,
          database: customEphemDbName,
          username: pgUser,
          password: effectivePass,
          sslMode: "disable",
        }),
      });

    const putRes = await dbConfigPUT(putReq());
    assert.equal(putRes.status, 200);
    const putText = await putRes.text();
    assert.equal(putText.includes(effectivePass), false, "Plaintext password must NEVER be returned");
    assert.equal(putText.includes("encryptedCredentials"), false, "Ciphertext envelope must NEVER be returned");
    const putJson = JSON.parse(putText);
    assert.equal(putJson.config.dbMode, "DEDICATED_HOST_PG");
    assert.equal(putJson.config.localDbHost, "192.168.10.25:5432");
    assert.equal(putJson.config.hasCredentials, true);
    assert.equal(putJson.config.maskedPassword, REDACTED_SECRET_MASK);

    // Password preserved when updating localDbHost without re-sending password
    const updateLocalRes = await dbConfigPUT(
      new NextRequest(`https://${hostA}/api/tenant/database/config`, {
        method: "PUT",
        headers: {
          host: hostA,
          authorization: `Bearer ${saTokenA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          dbMode: "DEDICATED_HOST_PG",
          localDbHost: "office-pg.lan:5432",
        }),
      })
    );
    assert.equal(updateLocalRes.status, 200);
    const updateLocalJson = await updateLocalRes.json();
    assert.equal(updateLocalJson.config.localDbHost, "office-pg.lan:5432");
    assert.equal(updateLocalJson.config.hasCredentials, true);

    const getRes = await dbConfigGET(
      new NextRequest(`https://${hostA}/api/tenant/database/config`, {
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      })
    );
    assert.equal(getRes.status, 200);
    const getText = await getRes.text();
    assert.equal(getText.includes(effectivePass), false);
    assert.equal(getText.includes("encryptedCredentials"), false);

    // POST /api/tenant/database/test
    const testRes = await dbTestPOST(
      new NextRequest(`https://${hostA}/api/tenant/database/test`, {
        method: "POST",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      })
    );
    assert.equal(testRes.status, 200);
    const testJson = await testRes.json();
    assert.equal(testJson.success, true);
    assert.ok(testJson.pgVersionNum >= 140000);
    assert.equal(testJson.hasCreatePrivilege, true);
    assert.equal(testJson.config.connectionStatus, "TEST_OK");

    // POST /api/tenant/database/provision -> creates all tables, Wave 1 triggers/CHECKs, COA, currencies, FY-2026 & 12 periods
    const provRes = await dbProvisionPOST(
      new NextRequest(`https://${hostA}/api/tenant/database/provision`, {
        method: "POST",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      })
    );
    assert.equal(provRes.status, 200);
    const provJson = await provRes.json();
    assert.equal(provJson.success, true);
    assert.ok(provJson.accountsSeeded > 50);
    assert.equal(provJson.periodsSeeded, 12);
    assert.equal(provJson.config.connectionStatus, "PROVISIONED");

    // Verify cold-start BYO-DB routing & complete isolation from Tenant B
    await resetTenantClientsForTests();
    const byoVerify = await runWithTenant(idA, async () => {
      const dbRow = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
        `SELECT current_database() AS db;`
      );
      assert.equal(dbRow[0]?.db, customEphemDbName);

      // Verify FY-2026 + 12 periods + currencies seeded
      const fy = await prisma.fiscalYear.findUnique({ where: { code: "FY-2026" } });
      assert.ok(fy);
      const periodCount = await prisma.accountingPeriod.count({ where: { fiscalYearId: fy.id } });
      assert.equal(periodCount, 12);
      const curCount = await prisma.currency.count();
      assert.ok(curCount >= 3);

      // Verify Wave 1 CHECK constraint rejects negative JournalEntryLine amounts
      const acc = await prisma.account.findFirst({ where: { isPosting: true } });
      assert.ok(acc);
      await assert.rejects(async () => {
        await prisma.$transaction(async (tx) => {
          const je = await tx.journalEntry.create({
            data: {
              entryNumber: `BAD-${uniqueSuffix}`,
              date: new Date("2026-06-01T10:00:00Z"),
              narrationAr: "اختبار قيد غير متوازن",
              status: "POSTED",
              createdById: "u1",
            },
          });
          await tx.journalEntryLine.create({
            data: {
              journalEntryId: je.id,
              accountId: acc.id,
              debit: 1000,
              debitBase: 1000,
              baseDebit: 1000,
              credit: 0,
              creditBase: 0,
              baseCredit: 0,
            },
          });
        });
      }, /DB_INTEGRITY_VIOLATION/);

      // Verify ImmutableAuditLog append-only trigger blocks DELETE
      const auditRow = await prisma.immutableAuditLog.findFirst();
      assert.ok(auditRow);
      await assert.rejects(async () => {
        await prisma.$executeRawUnsafe(
          `DELETE FROM "ImmutableAuditLog" WHERE "id" = $1;`,
          auditRow.id
        );
      }, /IMMUTABLE_AUDIT_LOG_VIOLATION/);

      return true;
    });
    assert.equal(byoVerify, true);

    // Tenant B remains completely isolated on platform schema DB (not Tenant A's BYO-DB)
    await runWithTenant(idB, async () => {
      const dbRow = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
        `SELECT current_database() AS db;`
      );
      assert.notEqual(dbRow[0]?.db, customEphemDbName);
    });

    // GET /api/tenant/database/health -> returns latency, pool, localDbHost, and unbalanced_posted === 0
    const healthRes = await dbHealthGET(
      new NextRequest(`https://${hostA}/api/tenant/database/health`, {
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      })
    );
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.success, true);
    assert.equal(healthJson.health.healthy, true);
    assert.equal(healthJson.health.dbMode, "DEDICATED_HOST_PG");
    assert.equal(healthJson.health.localDbHost, "office-pg.lan:5432");
    assert.equal(healthJson.health.unbalanced_posted, 0);
    assert.ok(healthJson.health.pool.size >= 1);
  });
});
