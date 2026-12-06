import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import {
  loadInstalledLicense,
  saveInstalledLicense,
} from "../src/lib/licensing/verifier";
import { assertNotProdDatabaseInTest } from "../src/lib/testDbGuard";
import { provisionPooledTenantRlsPolicies } from "../src/lib/tenant/tenantDbManager";
import {
  issueSessionToken,
  SESSION_COOKIE_NAME,
  signConfirmationCard,
} from "../src/lib/authSession";
import { processInboundCollectionWebhook } from "../src/lib/treasury/bankWalletGateway";
import {
  createTreasuryAccount,
  getCoaTreeWithBalances,
  getTreasuryLedgerAndReconcile,
  postJournalEntry,
  postOperatingExpenseJournalTx,
  reverseJournalEntry,
  syncTreasuryBalancesFromGlTx,
  updateJournalEntry,
} from "../src/lib/accounting/ledgerService";
import { executeFiscalYearCloseAndRollover } from "../src/lib/fiscalYearClosingEngine";
import {
  generateCashFlowStatement,
  generateStatementOfChangesInEquity,
} from "../src/lib/accounting/statutoryReportsEngine";
import { decideApprovalRequest } from "../src/lib/approvalEngine";
import { canConfigureApprovals, canLockPeriod } from "../src/lib/permissions";
import { GET as voiceGateGET, POST as voiceGatePOST } from "../src/app/api/voice-gate/route";
import { POST as voiceExecPOST } from "../src/app/api/internal/voice-gate/execute/route";
import { GET as supportChatGET, POST as supportChatPOST } from "../src/app/api/support/chat/route";
import { GET as settingsGET } from "../src/app/api/system/settings/route";
import { GET as threadFileGET } from "../src/app/api/portal/thread-file/[tenantKey]/[filename]/route";
import { GET as visionAttGET } from "../src/app/api/public/vision-attachment/[tenantKey]/[filename]/route";
import { GET as publicVerifyGET } from "../src/app/api/public/verify/route";
import { POST as journalPOST } from "../src/app/api/accounting/journal/route";
import { POST as auditLogPOST } from "../src/app/api/audit/log/route";
import { POST as aiAgentPOST } from "../src/app/api/ai/agent/route";
import { POST as syncPushPOST } from "../src/app/api/sync/push/route";
import { POST as restorePOST } from "../src/app/api/system/restore/route";

const TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TENANT_W1 = `w1_test_${TAG}`;

function reqWithHeaders(
  url: string,
  opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": TENANT_W1,
    ...(opts.headers || {}),
  };
  let bodyText: string | undefined;
  if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  return new NextRequest(url, {
    method: opts.method || "GET",
    headers,
    ...(bodyText !== undefined ? { body: bodyText } : {}),
  });
}

describe("Wave 1 Security Lockdown, Core Ledger, Rollover, Approvals & DB Integrity", () => {
  let adminId = "";
  let adminToken = "";
  let chiefId = "";
  let collectorId = "";
  let collectorToken = "";
  let auditorToken = "";
  let cashAccId = "";
  let expAccId = "";

  before(async () => {
    if (!process.env.UAS_DATA_DIR || path.resolve(process.env.UAS_DATA_DIR).startsWith(process.cwd())) {
      const tmpDataDir = fs.mkdtempSync("/tmp/uas-w1-data-");
      process.env.UAS_DATA_DIR = path.join(tmpDataDir, "data");
      fs.mkdirSync(process.env.UAS_DATA_DIR, { recursive: true });
    }
    const defaultLicense = loadInstalledLicense("default").license;
    const licensedCompanyName = defaultLicense?.company_name || "Wave 1 Test Tenant";
    ensureTenantRegistered(TENANT_W1, licensedCompanyName, {
      nameAr: licensedCompanyName,
      nameEn: "Wave 1 Test Tenant",
    });
    if (defaultLicense) {
      saveInstalledLicense(defaultLicense, TENANT_W1);
    } else {
      const ephemKeys = crypto.generateKeyPairSync("ed25519");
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
      const licPayload = {
        license_id: `LIC-W1-${TAG}`,
        customer_name: licensedCompanyName,
        company_name: licensedCompanyName,
        name_ar: licensedCompanyName,
        name_en: "Wave 1 Test Tenant",
        tenant_slug: TENANT_W1.replace(/_/g, "-"),
        tenant_url: `https://${TENANT_W1.replace(/_/g, "-")}.trading-ye.online`,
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
        .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), ephemKeys.privateKey)
        .toString("base64");
      const signedLic: UasSignedLicense = { ...licPayload, signature };
      saveInstalledLicense(signedLic, TENANT_W1);
    }

    await runWithTenant(TENANT_W1, async () => {
      await ensure6GenerationCoaHierarchy();
      const admin = await prisma.user.create({
        data: {
          username: `admin_${TAG}`,
          email: `admin_${TAG}@test.local`,
          name: "Admin",
          fullName: "Super Admin",
          passwordHash: "hash",
          role: "SUPER_ADMIN",
          active: true,
          isActive: true,
        },
      });
      adminId = admin.id;
      adminToken = issueSessionToken({ userId: admin.id, userRole: "SUPER_ADMIN", tenantId: TENANT_W1 });

      const chief = await prisma.user.create({
        data: {
          username: `chief_${TAG}`,
          email: `chief_${TAG}@test.local`,
          name: "Chief",
          fullName: "Chief Accountant",
          passwordHash: "hash",
          role: "CHIEF_ACCOUNTANT",
          active: true,
          isActive: true,
        },
      });
      chiefId = chief.id;
      issueSessionToken({ userId: chief.id, userRole: "CHIEF_ACCOUNTANT", tenantId: TENANT_W1 });

      const collector = await prisma.user.create({
        data: {
          username: `coll_${TAG}`,
          email: `coll_${TAG}@test.local`,
          name: "Collector",
          fullName: "Sales Collector",
          passwordHash: "hash",
          role: "SALES_COLLECTOR",
          active: true,
          isActive: true,
        },
      });
      collectorId = collector.id;
      collectorToken = issueSessionToken({ userId: collector.id, userRole: "SALES_COLLECTOR", tenantId: TENANT_W1 });

      const auditor = await prisma.user.create({
        data: {
          username: `aud_${TAG}`,
          email: `aud_${TAG}@test.local`,
          name: "Auditor",
          fullName: "External Auditor",
          passwordHash: "hash",
          role: "EXTERNAL_AUDITOR",
          active: true,
          isActive: true,
        },
      });
      auditorToken = issueSessionToken({ userId: auditor.id, userRole: "EXTERNAL_AUDITOR", tenantId: TENANT_W1 });

      const resolveLeaf = async (
        parentCode: string,
        suffix: string,
        nameAr: string,
        nameEn: string,
        type: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE"
      ) => {
        const parent = await prisma.account.findUniqueOrThrow({ where: { code: parentCode } });
        if (parent.isPosting && parent.isPostable) return parent.id;
        const child = await prisma.account.findFirst({
          where: { parentId: parent.id, isPosting: true, isPostable: true },
        });
        if (child) return child.id;
        const created = await prisma.account.create({
          data: {
            code: `${parentCode}${suffix}`,
            nameAr,
            nameEn,
            type,
            level: 6,
            generation: 6,
            isPosting: true,
            isPostable: true,
            parentCode: parent.code,
            parentId: parent.id,
            parentAccountId: parent.id,
          },
        });
        return created.id;
      };

      cashAccId = await resolveLeaf("111101", "88", "صندوق اختبار W1", "W1 Test Cash", "ASSET");
      await resolveLeaf("411101", "88", "إيراد اختبار W1", "W1 Test Revenue", "REVENUE");
      expAccId = await resolveLeaf("524101", "88", "مصروف اختبار W1", "W1 Test Expense", "EXPENSE");
    });
  });

  after(async () => {
    try {
      const schemaName = resolveTenantSchemaName(TENANT_W1);
      await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`).catch(() => { });
      unregisterTenant(TENANT_W1);
      await resetTenantClientsForTests();
    } finally {
      await defaultPrisma.$disconnect();
    }
  });

  it("1. Test DB guard rejects trading_ye_prod and trading_ye_alnsyry", () => {
    assert.throws(
      () => assertNotProdDatabaseInTest("postgresql://u:p@127.0.0.1:5432/trading_ye_prod"),
      /PROD_DB_GUARD_VIOLATION/
    );
    assert.throws(
      () => assertNotProdDatabaseInTest("postgresql://u:p@127.0.0.1:5432/trading_ye_alnsyry"),
      /PROD_DB_GUARD_VIOLATION/
    );
  });

  it("2. Phase 0: Secret fallback throws in production & webhook fails closed without secret", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.UAS_SESSION_SECRET;
    const prevVendor = process.env.UAS_VENDOR_ADMIN_TOKEN;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.UAS_SESSION_SECRET;
      delete process.env.UAS_VENDOR_ADMIN_TOKEN;
      assert.throws(
        () => issueSessionToken({ userId: "u1", userRole: "SUPER_ADMIN", tenantId: "t1" }),
        /SECURITY_CONFIG_ERROR/
      );
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevSecret !== undefined) process.env.UAS_SESSION_SECRET = prevSecret;
      if (prevVendor !== undefined) process.env.UAS_VENDOR_ADMIN_TOKEN = prevVendor;
    }

    const prevWh = process.env.UAS_WEBHOOK_SECRET;
    try {
      delete process.env.UAS_WEBHOOK_SECRET;
      await runWithTenant(TENANT_W1, async () => {
        await assert.rejects(
          () =>
            processInboundCollectionWebhook({
              provider: "KURAIMI",
              payload: { eventId: `wh-${TAG}`, amount: 100 },
              signatureHeader: "bad-sig",
              requireSignature: true,
            }),
          /WEBHOOK_SECRET_NOT_CONFIGURED/
        );
      });
    } finally {
      if (prevWh !== undefined) process.env.UAS_WEBHOOK_SECRET = prevWh;
    }
  });

  it("3. Phase 0: Unauthenticated voice-gate, support, settings, attachments & verify enumeration are locked down", async () => {
    const vgGet = await voiceGateGET(reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/voice-gate`));
    assert.equal(vgGet.status, 401);

    const vgPost = await voiceGatePOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/voice-gate`, {
        method: "POST",
        body: { action: "command", command: "test" },
      })
    );
    assert.equal(vgPost.status, 401);

    const prevGateToken = process.env.TRADING_YE_GATE_TOKEN;
    try {
      process.env.TRADING_YE_GATE_TOKEN = "valid-gate-token-for-wave1-test-123456";
      const execNoAuth = await voiceExecPOST(
        reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/internal/voice-gate/execute`, {
          method: "POST",
          body: { executeAction: true, action: "register_override", slug: "evil" },
        })
      );
      assert.equal(execNoAuth.status, 401);

      const execBadSession = await voiceExecPOST(
        reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/internal/voice-gate/execute`, {
          method: "POST",
          headers: { authorization: `Bearer ${process.env.TRADING_YE_GATE_TOKEN}` },
          body: { executeAction: true, action: "register_override", slug: "evil" },
        })
      );
      assert.equal(execBadSession.status, 401);
    } finally {
      if (prevGateToken !== undefined) process.env.TRADING_YE_GATE_TOKEN = prevGateToken;
      else delete process.env.TRADING_YE_GATE_TOKEN;
    }

    const supGet = await supportChatGET(reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/support/chat`));
    assert.equal(supGet.status, 401);

    const supPost = await supportChatPOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/support/chat`, {
        method: "POST",
        body: { query: "help" },
      })
    );
    assert.equal(supPost.status, 401);

    const setGet = await settingsGET(reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/system/settings`));
    assert.equal(setGet.status, 401);

    const tfGet = await threadFileGET(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/portal/thread-file/${TENANT_W1}/doc.pdf`),
      { params: Promise.resolve({ tenantKey: TENANT_W1, filename: "doc.pdf" }) }
    );
    assert.equal(tfGet.status, 401);

    const visGet = await visionAttGET(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/public/vision-attachment/${TENANT_W1}/scan.png`),
      { params: Promise.resolve({ tenantKey: TENANT_W1, filename: "scan.png" }) }
    );
    assert.equal(visGet.status, 401);

    const verBase = await publicVerifyGET(reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/public/verify`));
    assert.equal(verBase.status, 200);
    const verJson = (await verBase.json()) as { metrics?: Record<string, unknown> };
    assert.equal(verJson.metrics?.totalAssets, undefined);
    assert.equal(verJson.metrics?.totalRevenue, undefined);

    const verEnum = await publicVerifyGET(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/public/verify?q=INV-2026-0001`)
    );
    assert.equal(verEnum.status, 400);
  });

  it("4. Phase 0: POOLED_RLS provisioning fails closed", async () => {
    await assert.rejects(
      () => provisionPooledTenantRlsPolicies(defaultPrisma as never, "public"),
      /POOLED_RLS_DISABLED/
    );
  });

  it("5. Phase 1: Journal OPENING block, control account lock, inactive account block, PENDING_APPROVAL immutability & atomic reversal", async () => {
    // Reject OPENING via POST /api/accounting/journal
    const openPost = await journalPOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/accounting/journal`, {
        method: "POST",
        headers: { "x-uas-session-token": adminToken },
        body: {
          narrationAr: "محاولة فتح قيد افتتاحي",
          entryType: "OPENING",
          date: "2020-01-01",
          lines: [
            { accountCode: "111101", debit: 100 },
            { accountCode: "311101", credit: 100 },
          ],
        },
      })
    );
    assert.equal(openPost.status, 403);

    await runWithTenant(TENANT_W1, async () => {
      // Reject MANUAL posting to control accounts (112101 / 211101 / 113101)
      await assert.rejects(
        () =>
          postJournalEntry({
            narrationAr: "manual control account test",
            createdById: adminId,
            lines: [
              { accountCode: "112101", debit: 500 },
              { accountCode: "411101", credit: 500 },
            ],
          }),
        /CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN/
      );

      // Reject inactive account posting
      const inactiveAcc = await prisma.account.create({
        data: {
          code: `539999_${TAG.slice(-4)}`,
          nameAr: "حساب معطل",
          nameEn: "Inactive Acc",
          type: "EXPENSE",
          level: 5,
          generation: 5,
          isPosting: true,
          isPostable: true,
          isActive: false,
        },
      });
      await assert.rejects(
        () =>
          postJournalEntry({
            narrationAr: "inactive test",
            createdById: adminId,
            lines: [
              { accountId: inactiveAcc.id, debit: 100 },
              { accountId: cashAccId, credit: 100 },
            ],
          }),
        /ACCOUNT_INACTIVE_OR_ARCHIVED/
      );

      // Block editing PENDING_APPROVAL journal lines
      const pendingJe = await postJournalEntry({
        narrationAr: "قيد معلق",
        createdById: adminId,
        status: "PENDING_APPROVAL",
        lines: [
          { accountId: expAccId, debit: 200 },
          { accountId: cashAccId, credit: 200 },
        ],
      });
      await assert.rejects(
        () =>
          updateJournalEntry({
            id: pendingJe.id,
            createdById: adminId,
            lines: [
              { accountId: expAccId, debit: 9999 },
              { accountId: cashAccId, credit: 9999 },
            ],
          }),
        /PENDING_APPROVAL_JOURNAL_IMMUTABLE/
      );

      // Reject reversing a PENDING_APPROVAL entry
      await assert.rejects(
        () => reverseJournalEntry({ journalEntryId: pendingJe.id, createdById: adminId }),
        /JOURNAL_NOT_POSTED/
      );

      // Reject double-reversal & reversing a REVERSAL
      const postedJe = await postJournalEntry({
        narrationAr: "قيد صالح للعكس",
        createdById: adminId,
        lines: [
          { accountId: expAccId, debit: 300 },
          { accountId: cashAccId, credit: 300 },
        ],
      });
      const revJe = await reverseJournalEntry({ journalEntryId: postedJe.id, createdById: adminId });
      await assert.rejects(
        () => reverseJournalEntry({ journalEntryId: postedJe.id, createdById: adminId }),
        /JOURNAL_ALREADY_VOIDED|JOURNAL_ALREADY_REVERSED/
      );
      await assert.rejects(
        () => reverseJournalEntry({ journalEntryId: revJe.id, createdById: adminId }),
        /REVERSAL_OF_REVERSAL_FORBIDDEN/
      );
    });
  });

  it("6. Phase 1: Deferred pre-approval Treasury mutation & clean REJECTED voiding", async () => {
    await runWithTenant(TENANT_W1, async () => {
      const { treasury } = await createTreasuryAccount({
        type: "VAULT",
        nameAr: `خزينة اختبار ${TAG}`,
        nameEn: `Test Vault ${TAG}`,
        currency: "YER",
        openingBalance: 10000,
        createdById: adminId,
      });

      const rule = await prisma.approvalRule.create({
        data: {
          module: "EXPENSES",
          actionType: "CREATE_AND_POST",
          minAmountBase: 1000,
          requiredRole: "CHIEF_ACCOUNTANT",
          allowSelfApproval: false,
          isActive: true,
        },
      });
      const proj = await prisma.project.create({
        data: { code: `PRJ-W1-${TAG}`, name: "مشروع", nameAr: "مشروع", nameEn: "Proj" },
      });
      const exp = await prisma.operatingExpense.create({
        data: {
          projectId: proj.id,
          harvestName: "عام",
          category: "مصروفات عامة",
          subType: "اختبار اعتماد",
          quantity: 1,
          unitPrice: 2500,
          totalAmount: 2500,
          expenseDate: "2026-06-15",
        },
      });
      const je = await postOperatingExpenseJournalTx(prisma as never, {
        expenseId: exp.id,
        projectId: proj.id,
        category: "مصروفات عامة",
        subType: "اختبار اعتماد",
        totalAmount: 2500,
        date: "2026-06-15",
        createdById: adminId,
        treasuryAccountId: treasury.id,
      });
      assert.ok(je, "Expected journal entry from postOperatingExpenseJournalTx");
      await prisma.operatingExpense.update({ where: { id: exp.id }, data: { journalEntryId: je.id } });
      assert.equal(je.status, "PENDING_APPROVAL");

      // Treasury must NOT be decremented while PENDING_APPROVAL!
      const trDuring = await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasury.id } });
      assert.equal(Number(trDuring.balance), 10000);

      // Rejecting must void linked JE and keep Treasury at 10000
      const appReq = await prisma.approvalRequest.findFirstOrThrow({
        where: { targetType: "OperatingExpense", targetId: exp.id, status: "PENDING" },
      });
      await decideApprovalRequest({
        requestId: appReq.id,
        decision: "REJECTED",
        reviewer: { userId: chiefId, userName: "Chief", userRole: "CHIEF_ACCOUNTANT" },
      });
      const jeAfterReject = await prisma.journalEntry.findUniqueOrThrow({ where: { id: je.id } });
      assert.equal(jeAfterReject.status, "VOIDED");
      const trAfterReject = await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasury.id } });
      assert.equal(Number(trAfterReject.balance), 10000);

      await prisma.approvalRule.update({ where: { id: rule.id }, data: { isActive: false } });
    });
  });

  it("7. Phase 1: Post-rollover COA, Treasury Sync, Cash Flow & Changes in Equity do NOT double-count", async () => {
    const rollTenant = `w1_roll_${TAG}`;
    ensureTenantRegistered(rollTenant, "Wave 1 Rollover Test", {
      nameAr: "Wave 1 Rollover Test",
      nameEn: "Wave 1 Rollover Test",
    });
    const defLic = loadInstalledLicense("default").license || loadInstalledLicense(TENANT_W1).license;
    if (defLic) saveInstalledLicense(defLic, rollTenant);
    try {
      await runWithTenant(rollTenant, async () => {
        await ensure6GenerationCoaHierarchy();
        const u = await prisma.user.create({
          data: {
            username: `u_${TAG}`,
            email: `u_${TAG}@test.local`,
            name: "Admin",
            fullName: "Admin",
            passwordHash: "h",
            role: "SUPER_ADMIN",
            active: true,
            isActive: true,
          },
        });
        const revParent = await prisma.account.findUniqueOrThrow({ where: { code: "411101" } });
        const rollRevId =
          revParent.isPosting && revParent.isPostable
            ? revParent.id
            : (
              await prisma.account.findFirst({
                where: { parentId: revParent.id, isPosting: true, isPostable: true },
              })
            )?.id ??
            (
              await prisma.account.create({
                data: {
                  code: "41110189",
                  nameAr: "إيراد ترحيل W1",
                  nameEn: "W1 Roll Revenue",
                  type: "REVENUE",
                  level: 6,
                  generation: 6,
                  isPosting: true,
                  isPostable: true,
                  parentCode: revParent.code,
                  parentId: revParent.id,
                  parentAccountId: revParent.id,
                },
              })
            ).id;
        const fy25 = await prisma.fiscalYear.create({
          data: {
            code: "FY-2025",
            nameAr: "2025",
            nameEn: "2025",
            startDate: new Date("2025-01-01T00:00:00Z"),
            endDate: new Date("2025-12-31T23:59:59.999Z"),
            status: "OPEN",
          },
        });
        const fy26 = await prisma.fiscalYear.create({
          data: {
            code: "FY-2026",
            nameAr: "2026",
            nameEn: "2026",
            startDate: new Date("2026-01-01T00:00:00Z"),
            endDate: new Date("2026-12-31T23:59:59.999Z"),
            status: "OPEN",
          },
        });
        const { treasury } = await createTreasuryAccount({
          type: "VAULT",
          nameAr: "خزينة الترحيل",
          nameEn: "Roll Vault",
          currency: "YER",
          openingBalance: 0,
          createdById: u.id,
        });
        await postJournalEntry({
          date: "2025-06-15T10:00:00Z",
          fiscalYearId: fy25.id,
          narrationAr: "مبيعات 2025",
          createdById: u.id,
          lines: [
            { accountId: treasury.accountId, debit: 50000 },
            { accountId: rollRevId, credit: 50000 },
          ],
        });
        await executeFiscalYearCloseAndRollover(fy25.id, { userId: u.id });

        // Post 2026 activity: +10,000 Revenue -> total cash should be 60,000 (NEVER 110,000!)
        await postJournalEntry({
          date: "2026-02-10T10:00:00Z",
          fiscalYearId: fy26.id,
          narrationAr: "مبيعات 2026",
          createdById: u.id,
          lines: [
            { accountId: treasury.accountId, debit: 10000 },
            { accountId: rollRevId, credit: 10000 },
          ],
        });

        const coaTree = await getCoaTreeWithBalances();
        const trLeaf = coaTree.flat.find((n) => n.id === treasury.accountId);
        assert.equal(trLeaf?.balance, 60000);

        await syncTreasuryBalancesFromGlTx(prisma);
        const rec = await getTreasuryLedgerAndReconcile(treasury.id);
        assert.equal(rec.treasury.balance, 60000);
        assert.equal(rec.treasury.glBookBalanceYER, 60000);

        const cf = await generateCashFlowStatement({ fromDate: "2026-01-01", toDate: "2026-12-31" });
        assert.equal(cf.indirectMethod.financingCashFlow, 0);
        assert.equal(cf.indirectMethod.netChangeInCash, 10000);
        assert.equal(cf.reconciliation.actualCashChange, 10000);

        const eq = await generateStatementOfChangesInEquity({ fromDate: "2026-01-01", toDate: "2026-12-31" });
        assert.equal(eq.isReconciled, true);
        assert.equal(eq.openingEquity, 50000);
        assert.equal(eq.netProfitForPeriod, 10000);
        assert.equal(eq.closingEquity, 60000);
      });
    } finally {
      const rollSchema = resolveTenantSchemaName(rollTenant);
      await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${rollSchema}" CASCADE;`).catch(() => { });
      unregisterTenant(rollTenant);
    }
  });

  it("8. Phase 1: SoD, RBAC, AI Confirmation Signature, Restore Auth & Idempotency Scoping", async () => {
    assert.equal(canConfigureApprovals("CHIEF_ACCOUNTANT"), false);
    assert.equal(canLockPeriod("PROJECT_MANAGER"), false);

    // EXTERNAL_AUDITOR blocked from POST /api/audit/log
    const audPost = await auditLogPOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/audit/log`, {
        method: "POST",
        headers: { "x-uas-session-token": auditorToken },
        body: { action: "FORGED_EVENT", details: "forged" },
      })
    );
    assert.equal(audPost.status, 403);

    // SALES_COLLECTOR blocked from pushing OperatingExpense via /api/sync/push
    const syncForbidden = await syncPushPOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/sync/push`, {
        method: "POST",
        headers: { "x-uas-session-token": collectorToken },
        body: {
          mutations: [
            {
              idempotencyKey: `sync-rbac-${TAG}`,
              entityType: "OperatingExpense",
              operation: "CREATE",
              payload: { projectId: "p1", unitPrice: 500 },
            },
          ],
        },
      })
    );
    assert.equal(syncForbidden.status, 200);
    const syncJson = (await syncForbidden.json()) as { results: Array<{ status: string }> };
    assert.equal(syncJson.results[0]?.status, "FORBIDDEN");

    // Forged/unsigned AI confirmationCard rejected with 403
    const aiForged = await aiAgentPOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/ai/agent`, {
        method: "POST",
        headers: { "x-uas-session-token": adminToken },
        body: {
          confirmAction: {
            actionId: "fake",
            toolName: "draft_journal_entry",
            operationType: "JOURNAL_ENTRY",
            date: "2026-06-01",
            totalDebit: 100,
            totalCredit: 100,
            lines: [],
            executionPayload: {},
          },
        },
      })
    );
    assert.equal(aiForged.status, 403);

    // Signed AI card for TREASURY_TRANSFER still enforces canManageTreasury (collector -> 403)
    const signedTransferCard = signConfirmationCard(
      {
        actionId: `tr-${TAG}`,
        toolName: "draft_treasury_transfer",
        operationType: "TREASURY_TRANSFER",
        titleAr: "t",
        titleEn: "t",
        narrationAr: "t",
        narrationEn: "t",
        date: "2026-06-01",
        currency: "YER",
        totalDebit: 100,
        totalCredit: 100,
        isBalanced: true,
        lines: [],
        confirmButtonLabelAr: "c",
        confirmButtonLabelEn: "c",
        confirmButtonLabel: "c",
        executionPayload: { fromTreasuryId: "a", toTreasuryId: "b", amount: 100 },
      },
      { tenantSlug: TENANT_W1, userId: collectorId }
    );
    const aiCollectorTransfer = await aiAgentPOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/ai/agent`, {
        method: "POST",
        headers: { "x-uas-session-token": collectorToken },
        body: { confirmAction: signedTransferCard },
      })
    );
    assert.equal(aiCollectorTransfer.status, 403);

    // Unauthenticated restore returns 401 BEFORE reading snapshot file
    const restoreUnauth = await restorePOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/system/restore`, {
        method: "POST",
        body: { localSnapshotName: "nonexistent-probe.json" },
      })
    );
    assert.equal(restoreUnauth.status, 401);

    // Idempotency payload mismatch returns 409
    const idemKey = `w1-idem-${TAG}`;
    const firstPost = await journalPOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/accounting/journal`, {
        method: "POST",
        headers: {
          "x-uas-session-token": adminToken,
          "x-idempotency-key": idemKey,
        },
        body: {
          narrationAr: "اختبار تكرار 1",
          date: "2026-06-10",
          lines: [
            { accountCode: "524101", debit: 150 },
            { accountCode: "111101", credit: 150 },
          ],
        },
      })
    );
    assert.equal(firstPost.status, 201);

    const mismatchPost = await journalPOST(
      reqWithHeaders(`https://${TENANT_W1}.trading-ye.online/api/accounting/journal`, {
        method: "POST",
        headers: {
          "x-uas-session-token": adminToken,
          "x-idempotency-key": idemKey,
        },
        body: {
          narrationAr: "اختبار تكرار مختلف",
          date: "2026-06-10",
          lines: [
            { accountCode: "524101", debit: 999 },
            { accountCode: "111101", credit: 999 },
          ],
        },
      })
    );
    assert.equal(mismatchPost.status, 409);

    // Same key on different tenant is isolated (not leaked)
    const otherRes = await journalPOST(
      new NextRequest(`https://default.trading-ye.online/api/accounting/journal`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-uas-tenant-id": "default",
          "x-idempotency-key": idemKey,
          cookie: `${SESSION_COOKIE_NAME}=${adminToken}`,
        },
        body: JSON.stringify({ narrationAr: "x", lines: [] }),
      })
    );
    assert.notEqual(otherRes.status, 201);
  });
});
