import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  extractSubdomainSlugFromHost,
  getTenantMetadata,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { resolveVerifiedActor } from "../src/lib/apiHelpers";
import { getBackupsDirectory } from "../src/lib/backupService";
import { hashPassword } from "../src/lib/serverBootstrap";
import {
  COST_CENTER_TYPES,
  createCostCenter,
  ensure6GenerationCoaHierarchy,
} from "../src/lib/accountingCoreEngine";
import {
  createTreasuryAccount,
  ensureCustomerWithAccountTx,
  generateFinancialReports,
  postJournalEntry,
  postSalesInvoice,
  reverseJournalEntry,
  syncTreasuryBalancesFromGlTx,
  updateJournalEntry,
} from "../src/lib/accounting/ledgerService";
import { ensurePeriodsForYear, updateAccountingPeriodStatus } from "../src/lib/accounting/periodEngine";
import { createFiscalYear, executeFiscalYearCloseAndRollover } from "../src/lib/fiscalYearClosingEngine";
import { GET as bootstrapGET } from "../src/app/api/bootstrap/route";
import { GET as coaGET } from "../src/app/api/accounting/coa/route";
import { GET as journalGET } from "../src/app/api/accounting/journal/route";
import { GET as customersGET } from "../src/app/api/sales/customers/route";
import { GET as invoicesGET } from "../src/app/api/sales/invoices/route";
import { GET as commercialOpsGET } from "../src/app/api/commercial/ops/route";
import { POST as auditLockPOST } from "../src/app/api/audit/lock/route";
import { POST as treasuryPOST } from "../src/app/api/treasury/route";
import { POST as licensingActivatePOST } from "../src/app/api/licensing/activate/route";
import { canonicalizeLicensePayload, type UasSignedLicense } from "../src/lib/licensing";
import { resolveTenantLicensePath } from "../src/lib/licensing/verifier";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEST_TENANT = `p1_bulk_${TEST_TAG}`;
const TEST_SLUG = TEST_TENANT.replace(/_/g, "-");
let PREV_DATA_DIR: string | undefined;
let TMP_DATA_DIR = "";

function makeReq(
  urlPath: string,
  method: string,
  opts: { token?: string; headers?: Record<string, string>; body?: unknown } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": TEST_TENANT,
    ...(opts.headers || {}),
  };
  if (opts.token) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.token}`;
  }
  let bodyText: string | undefined;
  if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  return new NextRequest(`http://localhost${urlPath}`, {
    method,
    headers,
    body: bodyText,
  });
}

describe("Phase 1 — Auth, Multi-Tenant Schema Isolation, Immutability, Commercial Locks & Financial Core", () => {
  let adminUserId = "";
  let fieldUserId = "";
  let adminToken = "";
  let cashAccountId = "";
  let revenueAccountId = "";
  let equityAccountId = "";

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-p1b-data-");
    process.env.UAS_DATA_DIR = path.join(TMP_DATA_DIR, "data");

    const ephemKeys = crypto.generateKeyPairSync("ed25519");
    const privateKey = ephemKeys.privateKey;
    const origVerify = crypto.verify.bind(crypto);
    mock.method(
      crypto,
      "verify",
      (
        algorithm: string | null | undefined,
        data: NodeJS.ArrayBufferView,
        _key: Parameters<typeof crypto.verify>[2],
        signature: NodeJS.ArrayBufferView
      ) => origVerify(algorithm, data, ephemKeys.publicKey, signature)
    );

    const companyName = "شركة التجارة الموحدة (اختبار المرحلة 1)";
    ensureTenantRegistered(TEST_TENANT, companyName, {
      slug: TEST_SLUG,
      nameAr: companyName,
      nameEn: "UAS Bulk Trade Phase 1 Test",
    });

    await runWithTenant(TEST_TENANT, async () => {
      await ensure6GenerationCoaHierarchy();
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        create: { id: "default", legalNameAr: companyName, legalNameEn: "UAS Bulk Trade Phase 1 Test", isConfigured: true },
        update: { legalNameAr: companyName, isConfigured: true },
      });

      const licPayload = {
        license_id: `LIC-P1B-${TEST_TAG}`,
        customer_name: companyName,
        company_name: companyName,
        name_ar: companyName,
        name_en: "UAS Bulk Trade Phase 1 Test",
        tenant_slug: TEST_SLUG,
        tenant_url: `https://${TEST_SLUG}.trading-ye.online`,
        edition: "ENTERPRISE" as const,
        hwid: "*",
        allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
        max_branches: 5,
        max_lan_seats: 10,
        max_users: 7,
        per_user_devices: { windows: 1, android: 1 },
        issued_at: new Date(Date.now() - 60_000).toISOString(),
        expires_at: new Date(Date.now() + 86400_000 * 30).toISOString(),
      };
      const signature = crypto
        .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), privateKey)
        .toString("base64");
      const signedLic: UasSignedLicense = { ...licPayload, signature };
      const actRes = await licensingActivatePOST(
        new NextRequest(`http://localhost/api/licensing/activate`, {
          method: "POST",
          headers: { "x-uas-tenant-id": TEST_TENANT, "content-type": "application/json" },
          body: JSON.stringify({
            licenseFileContent: JSON.stringify(signedLic),
            userEmail: `p1b_admin_${TEST_TAG}@trading-ye.online`,
            platform: "windows",
          }),
        })
      );
      if (actRes.status !== 200) {
        const errBody = await actRes.text();
        throw new Error(`License activation failed (${actRes.status}): ${errBody}`);
      }

      const admin = await prisma.user.create({
        data: {
          username: `p1b_admin_${TEST_TAG}`,
          name: "مدير المرحلة 1",
          fullName: "Phase 1 Bulk Admin",
          email: `p1b_admin_${TEST_TAG}@trading-ye.online`,
          passwordHash: hashPassword("BulkP1Admin@2026"),
          role: "SUPER_ADMIN",
          department: "الإدارة",
          active: true,
          isActive: true,
        },
      });
      adminUserId = admin.id;
      adminToken = issueSessionToken({
        userId: admin.id,
        userRole: "SUPER_ADMIN",
        tenantId: TEST_TENANT,
      });

      const field = await prisma.user.create({
        data: {
          username: `p1b_field_${TEST_TAG}`,
          name: "محاسب تشغيلي",
          fullName: "Operational Accountant",
          email: `p1b_field_${TEST_TAG}@trading-ye.online`,
          passwordHash: hashPassword("BulkP1Field@2026"),
          role: "FIELD_ACCOUNTANT",
          department: "المبيعات",
          active: true,
          isActive: true,
        },
      });
      fieldUserId = field.id;

      cashAccountId = (await prisma.account.findUniqueOrThrow({ where: { code: "111101" } })).id;
      equityAccountId = (await prisma.account.findUniqueOrThrow({ where: { code: "311101" } })).id;
      revenueAccountId = (await prisma.account.findUniqueOrThrow({ where: { code: "411101" } })).id;
    });
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    const schemaName = resolveTenantSchemaName(TEST_TENANT);
    try {
      await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`);
    } catch {
      // Ignore cleanup error if SQLite or schema absent
    }
    const licPath = resolveTenantLicensePath(TEST_TENANT);
    if (fs.existsSync(licPath)) {
      fs.rmSync(path.dirname(licPath), { recursive: true, force: true });
    }
    unregisterTenant(TEST_TENANT);
    await new Promise((r) => setTimeout(r, 80));
    await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: TEST_TENANT } }).catch(() => {});
    await defaultPrisma.$disconnect().catch(() => {});

    if (PREV_DATA_DIR === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = PREV_DATA_DIR;
    if (TMP_DATA_DIR && fs.existsSync(TMP_DATA_DIR)) {
      fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
    }
  });

  it("enforces verified server session tokens (rejects bare x-uas-user-id headers) & protects /api/bootstrap + internal GET routes", async () => {
    await runWithTenant(TEST_TENANT, async () => {
      // Bare unverified x-uas-user-id matching a SUPER_ADMIN without a signed token must NOT authenticate
      const bareAdmin = await resolveVerifiedActor(
        {},
        makeReq("/api/accounting/journal", "GET", {
          headers: { "x-uas-user-id": adminUserId },
        })
      );
      assert.equal(bareAdmin.authenticated, false);
      assert.equal(bareAdmin.sessionVerified, false);

      // Mismatched claimed role without token still triggers 403 anti-spoof
      const roleSpoof = await resolveVerifiedActor(
        {},
        makeReq("/api/accounting/journal", "GET", {
          headers: { "x-uas-user-id": fieldUserId, "x-uas-role": "SUPER_ADMIN" },
        })
      );
      assert.equal(roleSpoof.authenticated, false);
      assert.equal(roleSpoof.spoofAttempt, true);
    });

    // Unauthenticated /api/bootstrap hides all operational/user collections
    const pubBoot = await bootstrapGET(makeReq("/api/bootstrap", "GET"));
    assert.equal(pubBoot.status, 200);
    const pubJson = await pubBoot.json();
    assert.equal(pubJson.authenticated, false);
    assert.deepEqual(pubJson.users, []);
    assert.deepEqual(pubJson.sales, []);
    assert.deepEqual(pubJson.treasuryAccounts, []);
    assert.deepEqual(pubJson.auditLogs, []);

    // Authenticated /api/bootstrap returns seeded users
    const authBoot = await bootstrapGET(makeReq("/api/bootstrap", "GET", { token: adminToken }));
    assert.equal(authBoot.status, 200);
    const authJson = await authBoot.json();
    assert.equal(authJson.authenticated, true);
    assert.ok(Array.isArray(authJson.users) && authJson.users.length >= 2);

    // Unauthenticated ERP GET endpoints reject with 401
    for (const handler of [coaGET, journalGET, customersGET, invoicesGET]) {
      const r = await handler(makeReq("/api/test", "GET"));
      assert.equal(r.status, 401);
    }

    // Authenticated ERP GET endpoints succeed with 200
    const jOk = await journalGET(makeReq("/api/accounting/journal", "GET", { token: adminToken }));
    assert.equal(jOk.status, 200);
  });

  it("supports trading-ye.online subdomain routing, BACKUP_DIR, PostgreSQL SCHEMA fallback, & tenantSlug scoping", async () => {
    // Subdomain extraction for trading-ye.online
    assert.equal(extractSubdomainSlugFromHost("albaraka.trading-ye.online"), "albaraka");
    assert.equal(extractSubdomainSlugFromHost("trading-ye.online"), null);
    assert.equal(extractSubdomainSlugFromHost("www.trading-ye.online"), null);
    assert.equal(extractSubdomainSlugFromHost("admin.trading-ye.online"), null);

    // BACKUP_DIR support
    const prevUasBackup = process.env.UAS_BACKUPS_DIR;
    const prevBackup = process.env.BACKUP_DIR;
    try {
      delete process.env.UAS_BACKUPS_DIR;
      process.env.BACKUP_DIR = "/tmp/uas-backup-dir-check";
      assert.equal(getBackupsDirectory(), "/tmp/uas-backup-dir-check");
    } finally {
      if (prevUasBackup === undefined) delete process.env.UAS_BACKUPS_DIR;
      else process.env.UAS_BACKUPS_DIR = prevUasBackup;
      if (prevBackup === undefined) delete process.env.BACKUP_DIR;
      else process.env.BACKUP_DIR = prevBackup;
      if (fs.existsSync("/tmp/uas-backup-dir-check")) {
        fs.rmSync("/tmp/uas-backup-dir-check", { recursive: true, force: true });
      }
    }

    // On non-CREATEDB trading_ye_user, test tenant cleanly fell back to SCHEMA isolation
    const meta = getTenantMetadata(TEST_TENANT);
    assert.ok(meta);
    assert.equal(meta!.isolationMode, "SCHEMA");

    // tenantSlug scoping on Customer, SalesInvoice & ClientGoodsRequest (/api/commercial/ops)
    await runWithTenant(TEST_TENANT, async () => {
      const proj = await prisma.project.create({
        data: {
          code: `PRJ-SC-${TEST_TAG}`,
          name: "فرع الجملة الرئيسي",
          nameAr: "فرع الجملة الرئيسي",
          nameEn: "Main Wholesale Branch",
        },
      });
      const ownCust = await prisma.$transaction((tx) =>
        ensureCustomerWithAccountTx(tx, {
          name: `عميل النطاق الحالي ${TEST_TAG}`,
          phone: "770010001",
          tenantSlug: TEST_SLUG,
        })
      );
      const otherCust = await prisma.$transaction((tx) =>
        ensureCustomerWithAccountTx(tx, {
          name: `عميل نطاق آخر ${TEST_TAG}`,
          phone: "770010002",
          tenantSlug: "other-tenant-slug",
        })
      );
      await postSalesInvoice({
        customerId: ownCust.id,
        projectId: proj.id,
        amount: 5000,
        date: "2026-06-10",
        createdById: adminUserId,
        tenantSlug: TEST_SLUG,
      });
      await postSalesInvoice({
        customerId: otherCust.id,
        projectId: proj.id,
        amount: 9000,
        date: "2026-06-10",
        createdById: adminUserId,
        tenantSlug: "other-tenant-slug",
      });

      const cliAcc = await prisma.clientPortalAccount.create({
        data: {
          tenantSlug: "other-tenant-slug",
          phone: `770099${TEST_TAG.slice(-3)}`,
          normalizedPhone: `770099${TEST_TAG.slice(-3)}`,
          email: `other_${TEST_TAG}@trading-ye.online`,
          normalizedEmail: `other_${TEST_TAG}@trading-ye.online`,
          fullName: "عميل نطاق آخر",
          passwordHash: "x",
          status: "ACTIVE",
        },
      });
      await prisma.clientGoodsRequest.create({
        data: {
          requestNumber: `REQ-OTHER-${TEST_TAG}`,
          tenantSlug: "other-tenant-slug",
          sectorType: "COMMERCIAL",
          clientAccountId: cliAcc.id,
          totalEstimated: 12000,
          status: "PENDING_REVIEW",
        },
      });
    });

    const custRes = await customersGET(makeReq("/api/sales/customers", "GET", { token: adminToken }));
    const custJson = await custRes.json();
    assert.equal(custJson.customers.some((c: { tenantSlug?: string; nameAr: string }) => c.nameAr.includes("عميل نطاق آخر")), false);
    assert.equal(custJson.customers.some((c: { nameAr: string }) => c.nameAr.includes("عميل النطاق الحالي")), true);

    const invRes = await invoicesGET(makeReq("/api/sales/invoices", "GET", { token: adminToken }));
    const invJson = await invRes.json();
    assert.equal(invJson.invoices.some((i: { totalAmount: number }) => i.totalAmount === 9000), false);
    assert.equal(invJson.invoices.some((i: { totalAmount: number }) => i.totalAmount === 5000), true);

    const opsRes = await commercialOpsGET(makeReq("/api/commercial/ops", "GET", { token: adminToken }));
    assert.equal(opsRes.status, 200);
    const opsJson = await opsRes.json();
    const leaked = (opsJson.requests || []).some(
      (r: { requestNumber?: string }) => r.requestNumber === `REQ-OTHER-${TEST_TAG}`
    );
    assert.equal(leaked, false, "/api/commercial/ops must filter ClientGoodsRequest strictly by tenantSlug");
  });

  it("enforces POSTED journal immutability, atomic reversals preserving costCenterId/FX, and commercial period locks without HarvestCycle locks", async () => {
    await runWithTenant(TEST_TENANT, async () => {
      // Clear ledger state inside test tenant schema
      await prisma.journalEntryLine.deleteMany({});
      await prisma.journalEntry.deleteMany({});
      await prisma.accountingPeriod.deleteMany({});
      await prisma.fiscalYear.deleteMany({});

      // Create commercial cost center types (BRANCH, WAREHOUSE, DEPARTMENT, FLEET_VEHICLE, TRADE_LINE)
      assert.ok(COST_CENTER_TYPES.includes("WAREHOUSE"));
      assert.ok(COST_CENTER_TYPES.includes("FLEET_VEHICLE"));
      assert.ok(COST_CENTER_TYPES.includes("TRADE_LINE"));

      const ccBranch = await createCostCenter({
        code: `CC-BR-${TEST_TAG}`,
        nameAr: "الفرع التجاري - صنعاء",
        nameEn: "Sanaa Commercial Branch",
        centerType: "BRANCH",
      });
      const proj = await prisma.project.create({
        data: {
          code: `PRJ-LOCK-${TEST_TAG}`,
          name: "مركز الجملة",
          nameAr: "مركز الجملة",
          nameEn: "Wholesale Center",
        },
      });
      // Locked legacy HarvestCycle MUST NOT block normal commercial postings when period is open!
      await prisma.harvestCycle.create({
        data: {
          projectId: proj.id,
          name: "دورة قديمة مقفلة",
          cycleNumber: 1,
          isLocked: true,
        },
      });

      const je = await postJournalEntry({
        date: "2026-07-10T10:00:00.000Z",
        narrationAr: "قيد مبيعات جملة بالريال السعودي",
        costCenterId: ccBranch.id,
        createdById: adminUserId,
        lines: [
          {
            accountId: cashAccountId,
            debit: 100,
            currency: "SAR",
            exchangeRate: 425,
            costCenterId: ccBranch.id,
          },
          {
            accountId: revenueAccountId,
            credit: 100,
            currency: "SAR",
            exchangeRate: 425,
            costCenterId: ccBranch.id,
          },
        ],
      });

      // Mutating lines, date, or projectId on POSTED entry must fail
      await assert.rejects(
        () => updateJournalEntry({ id: je.id, projectId: proj.id, createdById: adminUserId }),
        /POSTED_JOURNAL_IMMUTABLE/
      );

      // Lock commercial month 2026-07 via POST /api/audit/lock (SOFT_CLOSED -> then HARD_CLOSED)
      const lockRes = await auditLockPOST(
        makeReq("/api/audit/lock", "POST", {
          token: adminToken,
          body: { periodCode: "2026-07", status: "HARD_CLOSED", notes: "إقفال شهر يوليو التجاري" },
        })
      );
      assert.equal(lockRes.status, 200);

      // Both new posting AND reversing in HARD_CLOSED 2026-07 must fail with PERIOD_HARD_CLOSED
      await assert.rejects(
        () =>
          postJournalEntry({
            date: "2026-07-15T10:00:00.000Z",
            narrationAr: "محاولة ترحيل في شهر مقفل نهائياً",
            createdById: adminUserId,
            lines: [
              { accountId: cashAccountId, debit: 1000 },
              { accountId: equityAccountId, credit: 1000 },
            ],
          }),
        /PERIOD_HARD_CLOSED/
      );
      await assert.rejects(
        () => reverseJournalEntry({ journalEntryId: je.id, createdById: adminUserId }),
        /PERIOD_HARD_CLOSED/
      );

      // Reopen 2026-07 -> reversal succeeds and cancels balance + cost center balance to 0.00
      const pJul = await prisma.accountingPeriod.findUniqueOrThrow({ where: { code: "2026-07" } });
      await updateAccountingPeriodStatus({ periodId: pJul.id, status: "OPEN", actorUserId: adminUserId });

      const rev = await reverseJournalEntry({ journalEntryId: je.id, createdById: adminUserId, reason: "عكس نظيف" });
      assert.equal(rev.date.toISOString().slice(0, 10), "2026-07-10");
      const netLines = await prisma.journalEntryLine.findMany({
        where: { costCenterId: ccBranch.id, journalEntry: { status: "POSTED" } },
      });
      const netCash = netLines
        .filter((l) => l.accountId === cashAccountId)
        .reduce((s, l) => s + Number(l.baseDebit) - Number(l.baseCredit), 0);
      assert.equal(netCash, 0);

      // Verify ensurePeriodsForYear exists cleanly
      const all2026 = await ensurePeriodsForYear(2026);
      assert.equal(all2026.length, 12);
    });
  });

  it("keeps manual mid-year OPENING entries cumulative on Balance Sheet & synchronizes GL-Treasury drift via /api/treasury reconcile_gl", async () => {
    await runWithTenant(TEST_TENANT, async () => {
      await prisma.journalEntryLine.deleteMany({});
      await prisma.journalEntry.deleteMany({});
      await prisma.accountingPeriod.deleteMany({});
      await prisma.fiscalYear.deleteMany({});
      await prisma.treasuryAccount.deleteMany({});
      await prisma.systemSettings.upsert({
        where: { id: "default" },
        create: { id: "default" },
        update: { periodLockDate: null },
      });

      // Normal entry in Jan + manual OPENING adjustment in Feb must BOTH appear on Balance Sheet
      await postJournalEntry({
        date: "2026-01-10T10:00:00Z",
        narrationAr: "رأس مال يناير",
        createdById: adminUserId,
        lines: [
          { accountId: cashAccountId, debit: 50000 },
          { accountId: equityAccountId, credit: 50000 },
        ],
      });
      await postJournalEntry({
        date: "2026-02-01T10:00:00Z",
        narrationAr: "رصيد افتتاحي يدوي لمحطة ثانية",
        entryType: "OPENING",
        sourceType: "MANUAL",
        createdById: adminUserId,
        lines: [
          { accountId: cashAccountId, debit: 20000 },
          { accountId: equityAccountId, credit: 20000 },
        ],
      });
      const midReport = await generateFinancialReports({ toDate: "2026-03-01" });
      assert.equal(midReport.balanceSheet.totalAssets, 70000, "Manual non-rollover OPENING must not hide prior entries");

      // Rollover FiscalYear closing at 2025 -> FY2026 OPENING anchors cleanly with zero double count
      await prisma.journalEntryLine.deleteMany({});
      await prisma.journalEntry.deleteMany({});
      const fy25 = await createFiscalYear({
        code: "FY2025B",
        nameAr: "2025",
        startDate: "2025-01-01T00:00:00Z",
        endDate: "2025-12-31T23:59:59Z",
      });
      await createFiscalYear({
        code: "FY2026B",
        nameAr: "2026",
        startDate: "2026-01-01T00:00:00Z",
        endDate: "2026-12-31T23:59:59Z",
      });
      await postJournalEntry({
        date: "2025-05-01T10:00:00Z",
        fiscalYearId: fy25.id,
        narrationAr: "إيراد تجاري 2025",
        createdById: adminUserId,
        lines: [
          { accountId: cashAccountId, debit: 10000 },
          { accountId: revenueAccountId, credit: 10000 },
        ],
      });
      await executeFiscalYearCloseAndRollover(fy25.id, { userId: adminUserId });

      const fy25Pnl = await generateFinancialReports({ fromDate: "2025-01-01", toDate: "2025-12-31" });
      assert.equal(fy25Pnl.incomeStatement.totalRevenue, 10000);
      assert.equal(fy25Pnl.balanceSheet.totalAssets, 10000);

      // Reopen 2026 & test GL -> Treasury reconciliation after simulated subledger drift
      await prisma.systemSettings.update({ where: { id: "default" }, data: { periodLockDate: null } });
      const tr = await createTreasuryAccount({
        type: "VAULT",
        nameAr: "صندوق مطابقة الأستاذ",
        currency: "YER",
        openingBalance: 15000,
        createdById: adminUserId,
      });
      // Simulate drifted cached balance
      await prisma.treasuryAccount.update({
        where: { id: tr.treasury.id },
        data: { balance: 9999, balanceYER: 9999 },
      });

      const rows = await syncTreasuryBalancesFromGlTx(prisma);
      const hit = rows.find((r) => r.treasuryId === tr.treasury.id);
      assert.ok(hit && hit.updated);
      assert.equal(hit!.glBalanceYER, 15000);
      const afterSync = await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: tr.treasury.id } });
      assert.equal(Number(afterSync.balanceYER), 15000);
    });

    // Trigger via HTTP route POST /api/treasury { action: "reconcile_gl" }
    const recRes = await treasuryPOST(
      makeReq("/api/treasury", "POST", {
        token: adminToken,
        body: { action: "reconcile_gl" },
      })
    );
    assert.equal(recRes.status, 200);
    const recJson = await recRes.json();
    assert.equal(recJson.ok, true);
  });
});
