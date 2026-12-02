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
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { hashPassword } from "../src/lib/serverBootstrap";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { createTreasuryAccount } from "../src/lib/accounting/ledgerService";
import { ensureDefaultTaxCodes } from "../src/lib/accounting/taxEngine";
import {
  generateAgingReport,
  generateCashFlowStatement,
  generateStatementOfChangesInEquity,
} from "../src/lib/accounting/statutoryReportsEngine";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import { CLIENT_PORTAL_TOKEN_HEADER } from "../src/lib/clientPortal/clientAuth";
import { POST as rulesPOST, PUT as rulesPUT } from "../src/app/api/approvals/rules/route";
import { POST as decidePOST } from "../src/app/api/approvals/[id]/decide/route";
import { GET as periodsGET, POST as periodsPOST } from "../src/app/api/accounting/periods/route";
import { POST as journalPOST } from "../src/app/api/accounting/journal/route";
import { POST as invoicesPOST } from "../src/app/api/sales/invoices/route";
import { POST as receiptsPOST } from "../src/app/api/sales/receipts/route";
import { POST as billsPOST } from "../src/app/api/procurement/bills/route";
import { POST as controlPOST } from "../src/app/api/ops/inventory/control/route";
import { PATCH as inboundPATCH, POST as inboundPOST } from "../src/app/api/ops/inbound/route";
import { POST as returnsPOST } from "../src/app/api/ops/returns/route";
import { GET as fixedAssetsGET, POST as fixedAssetsPOST } from "../src/app/api/accounting/fixed-assets/route";
import { GET as reconciliationGET } from "../src/app/api/accounting/reconciliation/route";
import { GET as disclosuresGET } from "../src/app/api/accounting/reports/disclosures/route";
import { GET as drilldownGET } from "../src/app/api/accounting/reports/drilldown/route";
import { POST as portalRegisterPOST } from "../src/app/api/client-portal/register/route";
import { POST as adminClientsPOST } from "../src/app/api/portal-admin/clients/route";
import { POST as portalSubmissionsPOST } from "../src/app/api/portal/submissions/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const PHONE_TAIL = String(Math.floor(100000 + Math.random() * 899999));
const TENANT_A = `p5_acct_a_${TEST_TAG}`;
const SLUG_A = TENANT_A.replace(/_/g, "-");
const TENANT_B = `p5_acct_b_${TEST_TAG}`;
const SLUG_B = TENANT_B.replace(/_/g, "-");

let PREV_DATA_DIR: string | undefined;
let TMP_DATA_DIR = "";
let keyCounter = 0;

function nextKey(prefix: string): string {
  keyCounter += 1;
  return `p5-${TEST_TAG}-${prefix}-${keyCounter}`;
}

function makeReq(
  tenantSlug: string,
  urlPath: string,
  method: string,
  opts: {
    staffToken?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": tenantSlug,
    ...(method !== "GET" && method !== "DELETE"
      ? { "x-idempotency-key": nextKey(urlPath.replace(/[^a-z0-9]/gi, "_")) }
      : {}),
    ...(opts.headers || {}),
  };
  if (opts.staffToken) headers.cookie = `${SESSION_COOKIE_NAME}=${opts.staffToken}`;
  let bodyText: string | undefined;
  if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  return new NextRequest(`http://${tenantSlug}.trading-ye.online${urlPath}`, {
    method,
    headers,
    ...(bodyText !== undefined ? { body: bodyText } : {}),
  });
}

describe("Phase 5 — Sub-Ledger Controls, Fixed Assets, Approvals, Period Governance & Statutory Reporting", () => {
  let adminTokenA = "";
  let chiefTokenA = "";
  let collectorTokenA = "";
  let fieldAcctTokenA = "";
  let auditorTokenA = "";
  let adminTokenB = "";

  let treasuryIdA = "";
  let treasuryGlAccIdA = "";
  let projectIdA = "";
  let customerIdA = "";
  let clientTokenA = "";
  let clientAccountAId = "";
  let itemIdA = "";
  let warehouseIdA = "";
  let vatCodeIdA = "";
  let whtCodeIdA = "";

  let glRuleId = "";
  let invAId = "";
  let assetJeId = "";

  const registeredPhones = [
    `771${PHONE_TAIL}`,
    `773${PHONE_TAIL}`,
    `777${PHONE_TAIL}`,
  ];

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-p5-data-");
    process.env.UAS_DATA_DIR = path.join(TMP_DATA_DIR, "data");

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

    const setupTenant = async (tenantId: string, slug: string, companyName: string) => {
      ensureTenantRegistered(tenantId, companyName, {
        slug,
        nameAr: companyName,
        nameEn: `Test ${slug}`,
      });

      let aToken = "";
      let cToken = "";
      let sToken = "";
      let fToken = "";
      let vToken = "";
      let tId = "";
      let tAccId = "";
      let pId = "";
      let cId = "";
      let vatId = "";
      let whtId = "";

      await runWithTenant(tenantId, async () => {
        await ensurePortalSchemaReady(slug);
        await ensure6GenerationCoaHierarchy();

        await prisma.enterpriseProfile.upsert({
          where: { id: "default" },
          create: {
            id: "default",
            legalNameAr: companyName,
            legalNameEn: `Test ${slug}`,
            isConfigured: true,
          },
          update: { legalNameAr: companyName, isConfigured: true },
        });

        const licPayload = {
          license_id: `LIC-P5-${slug}`,
          customer_name: companyName,
          company_name: companyName,
          name_ar: companyName,
          name_en: `Test ${slug}`,
          tenant_slug: slug,
          tenant_url: `https://${slug}.trading-ye.online`,
          edition: "ENTERPRISE" as const,
          hwid: "*",
          allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
          max_branches: 5,
          max_lan_seats: 10,
          max_users: 10,
          per_user_devices: { windows: 1, android: 1 },
          issued_at: new Date(Date.now() - 60_000).toISOString(),
          expires_at: new Date(Date.now() + 86_400_000 * 30).toISOString(),
        };
        const sig = crypto
          .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), ephemKeys.privateKey)
          .toString("base64");
        saveInstalledLicense({ ...licPayload, signature: sig } as UasSignedLicense, tenantId);

        const admin = await prisma.user.create({
          data: {
            username: `p5_admin_${slug}`,
            name: `مدير ${slug}`,
            fullName: `Phase 5 Super Admin ${slug}`,
            email: `p5admin_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase5Admin@2026"),
            role: "SUPER_ADMIN",
            department: "الإدارة",
            active: true,
            isActive: true,
          },
        });
        aToken = issueSessionToken({ userId: admin.id, userRole: "SUPER_ADMIN", tenantId });

        const chief = await prisma.user.create({
          data: {
            username: `p5_chief_${slug}`,
            name: `رئيس الحسابات ${slug}`,
            fullName: `Chief Accountant ${slug}`,
            email: `p5chief_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase5Chief@2026"),
            role: "CHIEF_ACCOUNTANT",
            department: "المالية",
            active: true,
            isActive: true,
          },
        });
        cToken = issueSessionToken({ userId: chief.id, userRole: "CHIEF_ACCOUNTANT", tenantId });

        const collector = await prisma.user.create({
          data: {
            username: `p5_collector_${slug}`,
            name: `محصل مبيعات ${slug}`,
            fullName: `Sales Collector ${slug}`,
            email: `p5coll_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase5Sales@2026"),
            role: "SALES_COLLECTOR",
            department: "المبيعات",
            useCustomPermissions: true,
            customAllowedGroups: JSON.stringify(["public", "commercial", "inventory", "finance"]),
            customPermissionsJson: JSON.stringify({ canEditDate: true }),
            active: true,
            isActive: true,
          },
        });
        sToken = issueSessionToken({ userId: collector.id, userRole: "SALES_COLLECTOR", tenantId });

        const fieldAcct = await prisma.user.create({
          data: {
            username: `p5_field_${slug}`,
            name: `محاسب ميداني ${slug}`,
            fullName: `Field Accountant ${slug}`,
            email: `p5field_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase5Field@2026"),
            role: "FIELD_ACCOUNTANT",
            department: "الحسابات",
            useCustomPermissions: true,
            customAllowedGroups: JSON.stringify(["public", "projects", "commercial", "inventory", "operations", "finance"]),
            customPermissionsJson: JSON.stringify({ canPostLedger: true, canEditDate: true }),
            active: true,
            isActive: true,
          },
        });
        fToken = issueSessionToken({ userId: fieldAcct.id, userRole: "FIELD_ACCOUNTANT", tenantId });

        const auditor = await prisma.user.create({
          data: {
            username: `p5_auditor_${slug}`,
            name: `مراجع خارجي ${slug}`,
            fullName: `External Auditor ${slug}`,
            email: `p5aud_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase5Aud@2026"),
            role: "EXTERNAL_AUDITOR",
            department: "المراجعة",
            active: true,
            isActive: true,
          },
        });
        vToken = issueSessionToken({ userId: auditor.id, userRole: "EXTERNAL_AUDITOR", tenantId });

        const tr = await createTreasuryAccount({
          type: "VAULT",
          nameAr: `الصندوق الرئيسي ${slug}`,
          nameEn: `Main Vault ${slug}`,
          currency: "YER",
          openingBalance: 4000000,
          isDefaultReceipts: true,
          isDefaultPayments: true,
          createdById: admin.id,
        });
        tId = tr.treasury.id;
        tAccId = tr.treasury.accountId;

        const proj = await prisma.project.create({
          data: {
            code: `PRJ-${slug.slice(-6).toUpperCase()}`,
            name: "الفرع التجاري الرئيسي",
            nameAr: "الفرع التجاري الرئيسي",
            nameEn: "Main Commercial Branch",
            status: "ACTIVE",
          },
        });
        pId = proj.id;

        const arParent = await prisma.account.findFirstOrThrow({ where: { code: "112101" } });
        const custAcc = await prisma.account.create({
          data: {
            code: `112101-P5-${slug.slice(-6).toUpperCase()}-${TEST_TAG.slice(-4)}`,
            nameAr: "عميل جملة النخبة",
            nameEn: "Elite Wholesale Customer",
            type: "ASSET",
            level: 6,
            generation: 6,
            parentCode: arParent.code,
            parentAccountId: arParent.id,
            isPostable: true,
            isPosting: true,
          },
        });
        const cust = await prisma.customer.create({
          data: {
            tenantSlug: slug,
            code: `CUST-P5-${slug.slice(-6).toUpperCase()}-${TEST_TAG.slice(-4)}`,
            name: `عميل جملة النخبة ${slug}`,
            nameAr: "عميل جملة النخبة",
            nameEn: "Elite Wholesale Customer",
            phone: registeredPhones[1],
            creditLimit: 5000000,
            accountId: custAcc.id,
          },
        });
        cId = cust.id;

        await ensureDefaultTaxCodes(prisma);
        const vatTax = await prisma.taxCode.findUniqueOrThrow({ where: { code: "VAT15" } });
        const whtTax = await prisma.taxCode.findUniqueOrThrow({ where: { code: "WHT2" } });
        vatId = vatTax.id;
        whtId = whtTax.id;
      });

      return { aToken, cToken, sToken, fToken, vToken, tId, tAccId, pId, cId, vatId, whtId };
    };

    const resA = await setupTenant(TENANT_A, SLUG_A, "مجموعة التجارة الشاملة أ");
    adminTokenA = resA.aToken;
    chiefTokenA = resA.cToken;
    collectorTokenA = resA.sToken;
    fieldAcctTokenA = resA.fToken;
    auditorTokenA = resA.vToken;
    treasuryIdA = resA.tId;
    treasuryGlAccIdA = resA.tAccId;
    projectIdA = resA.pId;
    customerIdA = resA.cId;
    vatCodeIdA = resA.vatId;
    whtCodeIdA = resA.whtId;

    const resB = await setupTenant(TENANT_B, SLUG_B, "مؤسسة التجارة المعزولة ب");
    adminTokenB = resB.aToken;

    // Seed commercial inventory item with ZERO opening stock (inbound stock arrives via GRN so inventory ties 100% to 113101)
    const itemRes = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "UPSERT_ITEM_FULL",
          sku: `P5-OIL-${TEST_TAG}`,
          nameAr: "زيت طهي نقي 20 لتر",
          nameEn: "Pure Cooking Oil 20L",
          customCategoryName: "زيوت ومواد غذائية",
          customBaseUnitName: "جالون",
          purchasePrice: 1000,
          wholesalePrice: 1400,
          retailPrice: 1600,
          allowBulk: true,
          allowPartial: true,
          openingQtyBase: 0,
        },
      })
    );
    assert.equal(itemRes.status, 201);
    const itemJson = await itemRes.json();
    itemIdA = itemJson.item.id;
    warehouseIdA = itemJson.item.defaultWarehouseId;

    // Register & approve Portal Client linked to TENANT_A for Return Tax tests
    const regRes = await portalRegisterPOST(
      makeReq(SLUG_A, "/api/client-portal/register", "POST", {
        body: {
          fullName: "مؤسسة بوابة التجزئة",
          phone: registeredPhones[0],
          email: `p5client_${TEST_TAG}@trading-ye.test`,
          password: "ClientP5!Pass",
          clientType: "WHOLESALE",
        },
      })
    );
    const regJson = await regRes.json();
    assert.equal(regJson.success, true);
    clientTokenA = regJson.token;
    clientAccountAId = regJson.account.id;
    const appCliRes = await adminClientsPOST(
      makeReq(SLUG_A, "/api/portal-admin/clients", "POST", {
        staffToken: adminTokenA,
        body: { clientAccountId: clientAccountAId, action: "APPROVE", creditLimit: 5000000 },
      })
    );
    assert.equal(appCliRes.status, 200);
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    for (const t of [TENANT_A, TENANT_B]) {
      const schemaName = resolveTenantSchemaName(t);
      try {
        await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`);
      } catch {
        // ignore missing schema
      }
      unregisterTenant(t);
      await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: t } }).catch(() => {});
    }
    await defaultPrisma.globalClientMembership
      .deleteMany({ where: { tenantSlug: { in: [SLUG_A, SLUG_B] } } })
      .catch(() => {});
    await defaultPrisma.globalClientIdentity
      .deleteMany({ where: { normalizedPhone: { in: registeredPhones } } })
      .catch(() => {});
    await defaultPrisma.$disconnect().catch(() => {});

    if (PREV_DATA_DIR === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = PREV_DATA_DIR;
    if (TMP_DATA_DIR && fs.existsSync(TMP_DATA_DIR)) {
      fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
    }
  });

  it("1. enforces Approval workflows, SoD, deferred voucher posting, and Monthly AccountingPeriod Open/Soft-Close/Hard-Close/Reopen governance", async () => {
    // Seed a baseline SalesInvoice in 2026-06 for testing deferred ReceiptVoucher approval
    const baseInvRes = await invoicesPOST(
      makeReq(SLUG_A, "/api/sales/invoices", "POST", {
        staffToken: adminTokenA,
        body: {
          customerId: customerIdA,
          projectId: projectIdA,
          totalAmount: 300000,
          date: "2026-06-05",
          items: [{ description: "مبيعات جملة مرجعية", quantity: 100, unitPrice: 3000 }],
        },
      })
    );
    assert.equal(baseInvRes.status, 201);
    const baseInv = (await baseInvRes.json()).invoice;

    // 1A. Create TREASURY CREATE_AND_POST ApprovalRule (>= 100,000 YER, requiredRole CHIEF_ACCOUNTANT, SoD allowSelfApproval=false)
    const ruleRes = await rulesPOST(
      makeReq(SLUG_A, "/api/approvals/rules", "POST", {
        staffToken: adminTokenA,
        body: {
          module: "TREASURY",
          actionType: "CREATE_AND_POST",
          minAmountBase: 100000,
          requiredRole: "CHIEF_ACCOUNTANT",
          allowSelfApproval: false,
        },
      })
    );
    assert.equal(ruleRes.status, 201);
    glRuleId = (await ruleRes.json()).rule.id;

    // Stock Write-Off rule (>= 5,000 YER)
    const swoRuleRes = await rulesPOST(
      makeReq(SLUG_A, "/api/approvals/rules", "POST", {
        staffToken: adminTokenA,
        body: {
          module: "INVENTORY",
          actionType: "STOCK_WRITE_OFF",
          minAmountBase: 5000,
          requiredRole: "CHIEF_ACCOUNTANT",
          allowSelfApproval: false,
        },
      })
    );
    assert.equal(swoRuleRes.status, 201);

    // Price Offer Override & Return Settlement rules
    const poRuleRes = await rulesPOST(
      makeReq(SLUG_A, "/api/approvals/rules", "POST", {
        staffToken: adminTokenA,
        body: {
          module: "SALES",
          actionType: "PRICE_OFFER_OVERRIDE",
          minAmountBase: 20,
          requiredRole: "CHIEF_ACCOUNTANT",
          allowSelfApproval: false,
        },
      })
    );
    assert.equal(poRuleRes.status, 201);

    // 1B. Receipt >= 100,000 posted by SALES_COLLECTOR -> PENDING_APPROVAL (no AR reduction, no Treasury change yet)
    const trBefore = await runWithTenant(TENANT_A, () =>
      prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryIdA } })
    );
    const rcpt1Res = await receiptsPOST(
      makeReq(SLUG_A, "/api/sales/receipts", "POST", {
        staffToken: collectorTokenA,
        body: {
          customerId: customerIdA,
          invoiceId: baseInv.id,
          treasuryId: treasuryIdA,
          amount: 150000,
          referenceNumber: `COLL-P5-PENDING-${TEST_TAG}`,
          date: "2026-06-06",
          notes: "تحصيل ينتظر الاعتماد",
        },
      })
    );
    assert.equal(rcpt1Res.status, 201);
    const rcpt1Json = await rcpt1Res.json();
    assert.equal(rcpt1Json.receipt.documentStatus, "PENDING_APPROVAL");
    assert.ok(rcpt1Json.approvalRequest?.id);
    const req1Id = rcpt1Json.approvalRequest.id as string;

    await runWithTenant(TENANT_A, async () => {
      const invStillOpen = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: baseInv.id } });
      assert.equal(Number(invStillOpen.balanceDue), 300000, "AR must NOT drop while receipt is PENDING_APPROVAL");
      const trMid = await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryIdA } });
      assert.equal(Number(trMid.balance), Number(trBefore.balance), "Treasury must NOT change while pending");
    });

    // Self-approval / non-approver / wrong role must fail with 403
    const selfDecide = await decidePOST(
      makeReq(SLUG_A, `/api/approvals/${req1Id}/decide`, "POST", {
        staffToken: collectorTokenA,
        body: { decision: "APPROVED" },
      }),
      { params: Promise.resolve({ id: req1Id }) }
    );
    assert.equal(selfDecide.status, 403);

    const auditorDecide = await decidePOST(
      makeReq(SLUG_A, `/api/approvals/${req1Id}/decide`, "POST", {
        staffToken: auditorTokenA,
        body: { decision: "APPROVED" },
      }),
      { params: Promise.resolve({ id: req1Id }) }
    );
    assert.equal(auditorDecide.status, 403);

    // CHIEF_ACCOUNTANT approves -> ReceiptVoucher posts atomically, updates invoice & treasury
    const approveRcpt1 = await decidePOST(
      makeReq(SLUG_A, `/api/approvals/${req1Id}/decide`, "POST", {
        staffToken: chiefTokenA,
        body: { decision: "APPROVED", reviewNotes: "اعتماد سند القبض" },
      }),
      { params: Promise.resolve({ id: req1Id }) }
    );
    assert.equal(approveRcpt1.status, 200);
    const appJson1 = await approveRcpt1.json();
    assert.equal(appJson1.request.status, "APPROVED");

    await runWithTenant(TENANT_A, async () => {
      const rcptAfter = await prisma.receiptVoucher.findUniqueOrThrow({ where: { id: rcpt1Json.receipt.id } });
      assert.equal(rcptAfter.documentStatus, "POSTED");
      const invAfter = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: baseInv.id } });
      assert.equal(Number(invAfter.balanceDue), 150000);
      const trAfter = await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryIdA } });
      assert.equal(Number(trAfter.balance), Number(trBefore.balance) + 150000);
    });

    // Second high-value receipt rejected -> stays REJECTED and does NOT change AR or Treasury
    const rcpt2Res = await receiptsPOST(
      makeReq(SLUG_A, "/api/sales/receipts", "POST", {
        staffToken: collectorTokenA,
        body: {
          customerId: customerIdA,
          invoiceId: baseInv.id,
          treasuryId: treasuryIdA,
          amount: 120000,
          referenceNumber: `COLL-P5-REJECT-${TEST_TAG}`,
          date: "2026-06-07",
        },
      })
    );
    assert.equal(rcpt2Res.status, 201);
    const rcpt2Json = await rcpt2Res.json();
    const rejRes = await decidePOST(
      makeReq(SLUG_A, `/api/approvals/${rcpt2Json.approvalRequest.id}/decide`, "POST", {
        staffToken: chiefTokenA,
        body: { decision: "REJECTED", reviewNotes: "مستند غير مطابق" },
      }),
      { params: Promise.resolve({ id: rcpt2Json.approvalRequest.id }) }
    );
    assert.equal(rejRes.status, 200);

    await runWithTenant(TENANT_A, async () => {
      const invUnchanged = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: baseInv.id } });
      assert.equal(Number(invUnchanged.balanceDue), 150000);
      const r2 = await prisma.receiptVoucher.findUniqueOrThrow({ where: { id: rcpt2Json.receipt.id } });
      assert.equal(r2.documentStatus, "REJECTED");
    });

    // 1C. Monthly AccountingPeriod lifecycle: Generate 2026, test SOFT_CLOSED override RBAC, HARD_CLOSED checklist gate, REOPEN
    const genRes = await periodsPOST(
      makeReq(SLUG_A, "/api/accounting/periods", "POST", {
        staffToken: adminTokenA,
        body: { action: "GENERATE_YEAR", year: 2026 },
      })
    );
    assert.equal(genRes.status, 201);
    const genJson = await genRes.json();
    const mayPeriod = (genJson.periods as Array<{ id: string; code: string }>).find((p) => p.code === "2026-05")!;
    assert.ok(mayPeriod);

    // Create a pending-approval voucher dated inside 2026-05 before soft-closing 2026-05
    const rcpt3Res = await receiptsPOST(
      makeReq(SLUG_A, "/api/sales/receipts", "POST", {
        staffToken: collectorTokenA,
        body: {
          customerId: customerIdA,
          invoiceId: baseInv.id,
          treasuryId: treasuryIdA,
          amount: 150000,
          referenceNumber: `COLL-P5-CHK-${TEST_TAG}`,
          date: "2026-05-20",
        },
      })
    );
    assert.equal(rcpt3Res.status, 201);
    const rcpt3Json = await rcpt3Res.json();
    const pendingId = rcpt3Json.approvalRequest.id as string;

    // Transition 2026-05 -> SOFT_CLOSED
    const softRes = await periodsPOST(
      makeReq(SLUG_A, "/api/accounting/periods", "POST", {
        staffToken: chiefTokenA,
        body: { action: "SET_STATUS", periodId: mayPeriod.id, status: "SOFT_CLOSED" },
      })
    );
    assert.equal(softRes.status, 200);

    // Regular JE in 2026-05 by field accountant -> 423 PERIOD_LOCKED
    const regJeLocked = await journalPOST(
      makeReq(SLUG_A, "/api/accounting/journal", "POST", {
        staffToken: fieldAcctTokenA,
        body: {
          date: "2026-05-15",
          narrationAr: "قيد عادي مرفوض",
          lines: [
            { accountCode: "531101", debit: 1000, credit: 0 },
            { accountId: treasuryGlAccIdA, debit: 0, credit: 1000 },
          ],
        },
      })
    );
    assert.equal(regJeLocked.status, 423);

    // Field accountant attempting allowLockedAdjustment -> 403
    const adjDenied = await journalPOST(
      makeReq(SLUG_A, "/api/accounting/journal", "POST", {
        staffToken: fieldAcctTokenA,
        body: {
          date: "2026-05-15",
          entryType: "ADJUSTMENT",
          allowLockedAdjustment: true,
          narrationAr: "محاولة تسوية غير مصرحة",
          lines: [
            { accountCode: "531101", debit: 1000, credit: 0 },
            { accountId: treasuryGlAccIdA, debit: 0, credit: 1000 },
          ],
        },
      })
    );
    assert.equal(adjDenied.status, 403);

    // CHIEF_ACCOUNTANT posting ADJUSTMENT with allowLockedAdjustment -> 201
    const adjOk = await journalPOST(
      makeReq(SLUG_A, "/api/accounting/journal", "POST", {
        staffToken: chiefTokenA,
        body: {
          date: "2026-05-15",
          entryType: "ADJUSTMENT",
          allowLockedAdjustment: true,
          narrationAr: "قيد تسوية معتمد في إقفال مؤقت",
          lines: [
            { accountCode: "531101", debit: 1000, credit: 0 },
            { accountId: treasuryGlAccIdA, debit: 0, credit: 1000 },
          ],
        },
      })
    );
    assert.equal(adjOk.status, 201);

    // Attempt HARD_CLOSED while 2026-05 still has pending approval -> 409 PERIOD_CHECKLIST_FAILED
    const hardBlockedRes = await periodsPOST(
      makeReq(SLUG_A, "/api/accounting/periods", "POST", {
        staffToken: chiefTokenA,
        body: { action: "SET_STATUS", periodId: mayPeriod.id, status: "HARD_CLOSED" },
      })
    );
    assert.equal(hardBlockedRes.status, 409);
    assert.equal((await hardBlockedRes.json()).code, "PERIOD_CHECKLIST_FAILED");

    // Approve pending receipt -> settle baseInv remaining 150,000 cleanly!
    const app3Res = await decidePOST(
      makeReq(SLUG_A, `/api/approvals/${pendingId}/decide`, "POST", {
        staffToken: chiefTokenA,
        body: { decision: "APPROVED" },
      }),
      { params: Promise.resolve({ id: pendingId }) }
    );
    assert.equal(app3Res.status, 200);

    const chkGet = await periodsGET(
      makeReq(SLUG_A, `/api/accounting/periods?checklistId=${mayPeriod.id}`, "GET", {
        staffToken: adminTokenA,
      })
    );
    assert.equal(chkGet.status, 200);
    assert.equal((await chkGet.json()).canHardClose, true);

    const hardOkRes = await periodsPOST(
      makeReq(SLUG_A, "/api/accounting/periods", "POST", {
        staffToken: chiefTokenA,
        body: { action: "SET_STATUS", periodId: mayPeriod.id, status: "HARD_CLOSED" },
      })
    );
    assert.equal(hardOkRes.status, 200);

    // Reopen HARD_CLOSED: CHIEF_ACCOUNTANT -> 403; SUPER_ADMIN without notes -> 400; SUPER_ADMIN with notes -> 200
    const reopenChief = await periodsPOST(
      makeReq(SLUG_A, "/api/accounting/periods", "POST", {
        staffToken: chiefTokenA,
        body: { action: "SET_STATUS", periodId: mayPeriod.id, status: "OPEN", notes: "طلب فتح" },
      })
    );
    assert.equal(reopenChief.status, 403);

    const reopenNoReason = await periodsPOST(
      makeReq(SLUG_A, "/api/accounting/periods", "POST", {
        staffToken: adminTokenA,
        body: { action: "SET_STATUS", periodId: mayPeriod.id, status: "OPEN" },
      })
    );
    assert.equal(reopenNoReason.status, 400);

    const reopenOk = await periodsPOST(
      makeReq(SLUG_A, "/api/accounting/periods", "POST", {
        staffToken: adminTokenA,
        body: { action: "SET_STATUS", periodId: mayPeriod.id, status: "OPEN", notes: "مراجعة تدقيق سنوي" },
      })
    );
    assert.equal(reopenOk.status, 200);

    // Deactivate the broad GL_POSTING threshold rule so Groups 2 & 3 execute immediately
    const disableGlRule = await rulesPUT(
      makeReq(SLUG_A, "/api/approvals/rules", "PUT", {
        staffToken: adminTokenA,
        body: { id: glRuleId, isActive: false },
      })
    );
    assert.equal(disableGlRule.status, 200);
  });

  it("2. enforces 3-Way Match, multi-invoice Receipt allocations, duplicate/already-paid guards, Vendor Credit Notes & Return VAT/WHT reversals", async () => {
    // Enable strict 3-way match (2% / 100 YER tolerance)
    await runWithTenant(TENANT_A, async () => {
      await prisma.systemSettings.upsert({
        where: { id: "default" },
        create: {
          id: "default",
          enforceThreeWayMatch: true,
          threeWayTolerancePct: 2,
          threeWayToleranceAmount: 100,
        },
        update: {
          enforceThreeWayMatch: true,
          threeWayTolerancePct: 2,
          threeWayToleranceAmount: 100,
        },
      });
    });

    // Create Vendor + PO (100 base units * 1,000 = 100,000) -> SEND_PO
    const vendRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "CREATE_VENDOR",
          nameAr: "شركة المورد الموحد",
          phone: registeredPhones[2],
        },
      })
    );
    assert.equal(vendRes.status, 201);
    const vendorId = (await vendRes.json()).vendor.id as string;

    const poRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "CREATE_PO",
          vendorId,
          warehouseId: warehouseIdA,
          currency: "YER",
          items: [
            {
              itemId: itemIdA,
              description: "زيت طهي نقي 20 لتر",
              unit: "جالون",
              unitCode: "GALLON",
              multiplierToBase: 1,
              quantity: 100,
              unitPrice: 1000,
            },
          ],
        },
      })
    );
    assert.equal(poRes.status, 201);
    const poId = (await poRes.json()).purchaseOrder.id as string;

    await inboundPATCH(
      makeReq(SLUG_A, "/api/ops/inbound", "PATCH", {
        staffToken: adminTokenA,
        body: { action: "SEND_PO", purchaseOrderId: poId },
      })
    );

    // 2A. Bill BEFORE GRN -> 400 THREE_WAY_MATCH_GRN_REQUIRED
    const billNoGrn = await billsPOST(
      makeReq(SLUG_A, "/api/procurement/bills", "POST", {
        staffToken: adminTokenA,
        body: {
          vendorId,
          projectId: projectIdA,
          purchaseOrderId: poId,
          totalAmount: 100000,
          date: "2026-06-10",
        },
      })
    );
    assert.equal(billNoGrn.status, 400);
    assert.match((await billNoGrn.json()).error, /THREE_WAY_MATCH_GRN_REQUIRED/);

    // Receive GRN (100 units = 100,000 -> DR 113101 / CR 215101)
    const grnStart = await inboundPATCH(
      makeReq(SLUG_A, "/api/ops/inbound", "PATCH", {
        staffToken: adminTokenA,
        body: { action: "START_GRN_RECEIVING", purchaseOrderId: poId, warehouseId: warehouseIdA },
      })
    );
    const grnId = (await grnStart.json()).goodsReceipt.id as string;
    const grnPost = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "POST_GRN",
          purchaseOrderId: poId,
          grnId,
          warehouseId: warehouseIdA,
          qualityStatus: "PASSED",
          autoPostBill: false,
          postingDate: "2026-06-10",
        },
      })
    );
    assert.equal(grnPost.status, 201);

    // 2B. Bill exceeding tolerance -> 400 THREE_WAY_MATCH_VARIANCE_EXCEEDED
    const billOver = await billsPOST(
      makeReq(SLUG_A, "/api/procurement/bills", "POST", {
        staffToken: adminTokenA,
        body: {
          vendorId,
          projectId: projectIdA,
          purchaseOrderId: poId,
          totalAmount: 112000,
          date: "2026-06-11",
        },
      })
    );
    assert.equal(billOver.status, 400);
    assert.match((await billOver.json()).error, /THREE_WAY_MATCH_VARIANCE_EXCEEDED/);

    // Matching VendorBill (100,000 subtotal + VAT15 15,000 - WHT2 2,000 = 113,000 net AP)
    const billOkRes = await billsPOST(
      makeReq(SLUG_A, "/api/procurement/bills", "POST", {
        staffToken: adminTokenA,
        body: {
          vendorId,
          projectId: projectIdA,
          purchaseOrderId: poId,
          isInventory: true,
          totalAmount: 100000,
          taxCodeId: vatCodeIdA,
          whtCodeId: whtCodeIdA,
          date: "2026-06-11",
          items: [{ description: "زيت طهي نقي 20 لتر", quantity: 100, unitPrice: 1000 }],
        },
      })
    );
    assert.equal(billOkRes.status, 201);
    const billJson = await billOkRes.json();
    assert.equal(Number(billJson.bill.totalAmount), 113000);

    // Duplicate bill on already-billed PO rejected
    const dupPoBill = await billsPOST(
      makeReq(SLUG_A, "/api/procurement/bills", "POST", {
        staffToken: adminTokenA,
        body: {
          vendorId,
          projectId: projectIdA,
          purchaseOrderId: poId,
          isInventory: true,
          totalAmount: 100000,
          date: "2026-06-11",
        },
      })
    );
    assert.equal(dupPoBill.status, 400);

    // Vendor CREDIT_NOTE reversing 20,000 base + VAT15 (3,000) - WHT2 (400) = 22,600 against VendorBill
    const vendCnRes = await billsPOST(
      makeReq(SLUG_A, "/api/procurement/bills", "POST", {
        staffToken: adminTokenA,
        body: {
          vendorId,
          projectId: projectIdA,
          billType: "CREDIT_NOTE",
          originalBillId: billJson.bill.id,
          debitAccountCode: "511101",
          totalAmount: 20000,
          taxCodeId: vatCodeIdA,
          whtCodeId: whtCodeIdA,
          date: "2026-06-12",
          notes: "إشعار دائن مورد بضريبة واستقطاع",
        },
      })
    );
    assert.equal(vendCnRes.status, 201);
    await runWithTenant(TENANT_A, async () => {
      const updatedBill = await prisma.vendorBill.findUniqueOrThrow({ where: { id: billJson.bill.id } });
      assert.equal(Number(updatedBill.balanceDue), 113000 - 22600);
    });

    // 2C. Stock shrinkage negative adjustment triggers STOCK_WRITE_OFF approval rule (>= 5,000 -> 10 units * 1,000 = 10,000)
    const adjAdminRes = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "ADJUST",
          itemId: itemIdA,
          warehouseId: warehouseIdA,
          deltaBaseQty: -10,
          notes: "تلف مخزون جالون زيت",
          postingDate: "2026-06-12",
        },
      })
    );
    assert.equal(adjAdminRes.status, 202);
    const adjAdminJson = await adjAdminRes.json();
    assert.equal(adjAdminJson.requiresApproval, true);
    const swoAppRes = await decidePOST(
      makeReq(SLUG_A, `/api/approvals/${adjAdminJson.approvalRequest.id}/decide`, "POST", {
        staffToken: chiefTokenA,
        body: { decision: "APPROVED" },
      }),
      { params: Promise.resolve({ id: adjAdminJson.approvalRequest.id }) }
    );
    assert.equal(swoAppRes.status, 200);
    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: itemIdA, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.onHandBaseQty), 90);
    });

    // 2D. Multi-invoice ReceiptVoucher allocations + unappliedAmount + 409 DUPLICATE_COLLECTION_DOCUMENT + 409 INVOICE_ALREADY_PAID
    const inv1Res = await invoicesPOST(
      makeReq(SLUG_A, "/api/sales/invoices", "POST", {
        staffToken: adminTokenA,
        body: {
          customerId: customerIdA,
          projectId: projectIdA,
          totalAmount: 60000,
          date: "2026-06-14",
          items: [{ description: "فاتورة 1", quantity: 10, unitPrice: 6000 }],
        },
      })
    );
    const inv2Res = await invoicesPOST(
      makeReq(SLUG_A, "/api/sales/invoices", "POST", {
        staffToken: adminTokenA,
        body: {
          customerId: customerIdA,
          projectId: projectIdA,
          totalAmount: 50000,
          date: "2026-06-14",
          items: [{ description: "فاتورة 2", quantity: 10, unitPrice: 5000 }],
        },
      })
    );
    assert.equal(inv1Res.status, 201);
    assert.equal(inv2Res.status, 201);
    invAId = (await inv1Res.json()).invoice.id;
    const invBId = (await inv2Res.json()).invoice.id as string;

    const multiRcpt = await receiptsPOST(
      makeReq(SLUG_A, "/api/sales/receipts", "POST", {
        staffToken: adminTokenA,
        body: {
          customerId: customerIdA,
          treasuryId: treasuryIdA,
          amount: 120000,
          referenceNumber: `BNK-REF-9001-${TEST_TAG}`,
          date: "2026-06-15",
          allocations: [
            { invoiceId: invAId, amount: 60000 },
            { invoiceId: invBId, amount: 50000 },
          ],
        },
      })
    );
    assert.equal(multiRcpt.status, 201);
    const multiRcptJson = await multiRcpt.json();
    assert.equal(Number(multiRcptJson.receipt.unappliedAmount), 10000);

    await runWithTenant(TENANT_A, async () => {
      const [i1, i2] = await Promise.all([
        prisma.salesInvoice.findUniqueOrThrow({ where: { id: invAId } }),
        prisma.salesInvoice.findUniqueOrThrow({ where: { id: invBId } }),
      ]);
      assert.equal(i1.status, "PAID");
      assert.equal(Number(i1.balanceDue), 0);
      assert.equal(i2.status, "PAID");
      assert.equal(Number(i2.balanceDue), 0);
    });

    // Duplicate bank reference -> 409 DUPLICATE_COLLECTION_DOCUMENT
    const dupRefRes = await receiptsPOST(
      makeReq(SLUG_A, "/api/sales/receipts", "POST", {
        staffToken: adminTokenA,
        body: {
          customerId: customerIdA,
          treasuryId: treasuryIdA,
          amount: 5000,
          referenceNumber: `BNK-REF-9001-${TEST_TAG}`,
          date: "2026-06-16",
        },
      })
    );
    assert.equal(dupRefRes.status, 409);

    // Paying already-paid invoice -> 409 INVOICE_ALREADY_PAID
    const paidInvRes = await receiptsPOST(
      makeReq(SLUG_A, "/api/sales/receipts", "POST", {
        staffToken: adminTokenA,
        body: {
          customerId: customerIdA,
          invoiceId: invAId,
          treasuryId: treasuryIdA,
          amount: 5000,
          referenceNumber: `BNK-REF-9002-${TEST_TAG}`,
          date: "2026-06-16",
        },
      })
    );
    assert.equal(paidInvRes.status, 409);

    // 2E. Return / Billing Deduction VAT + WHT Tax Adjustment on /api/ops/returns
    const invTaxedRes = await invoicesPOST(
      makeReq(SLUG_A, "/api/sales/invoices", "POST", {
        staffToken: adminTokenA,
        body: {
          customerId: customerIdA,
          projectId: projectIdA,
          totalAmount: 40000,
          taxCodeId: vatCodeIdA,
          whtCodeId: whtCodeIdA,
          date: "2026-06-17",
          items: [{ description: "فاتورة مبيعات خاضعة للضريبة", quantity: 10, unitPrice: 4000 }],
        },
      })
    );
    assert.equal(invTaxedRes.status, 201);
    const invTaxedId = (await invTaxedRes.json()).invoice.id as string;

    // Seed a portal ClientGoodsRequest + ClientReturnRequest directly for the Billing Deduction test
    const subRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        headers: { [CLIENT_PORTAL_TOKEN_HEADER]: clientTokenA },
        body: {
          mode: "SUBMIT",
          submissionType: "client_goods_registration",
          fulfillmentPreference: "branch_pickup",
          requestedDeliveryDate: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
          lines: [{ itemTitle: "زيت طهي نقي 20 لتر", requestedQty: 5, unitLabel: "جالون", saleMode: "BULK" }],
        },
      })
    );
    assert.equal(subRes.status, 201);
    const subOrderId = (await subRes.json()).submission.id as string;

    let retReqId = "";
    await runWithTenant(TENANT_A, async () => {
      await prisma.clientGoodsRequest.update({
        where: { id: subOrderId },
        data: { customerId: customerIdA, lifecycleStatus: "delivered", totalConfirmed: 40000 },
      });
      const rma = await prisma.clientReturnRequest.create({
        data: {
          tenantSlug: SLUG_A,
          returnNumber: `RMA-P5-${TEST_TAG}`,
          clientAccountId: clientAccountAId,
          customerId: customerIdA,
          requestId: subOrderId,
          requestKind: "BILLING_DEDUCTION",
          status: "SUBMITTED",
          settlementPreference: "billing_deduction",
          reasonCode: "COMMERCIAL_AGREEMENT",
          reasonNote: "خصم تجاري مع ضريبة",
          totalRequested: 10000,
        },
      });
      retReqId = rma.id;
    });

    const settleRetRes = await returnsPOST(
      makeReq(SLUG_A, "/api/ops/returns", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "APPROVE_AND_SETTLE",
          returnId: retReqId,
          settlementPreference: "billing_deduction",
          approvedAmount: 10000,
          taxCodeId: vatCodeIdA,
          whtCodeId: whtCodeIdA,
          originalInvoiceId: invTaxedId,
          postingDate: "2026-06-18",
        },
      })
    );
    assert.equal(settleRetRes.status, 200);
    const settleRetJson = await settleRetRes.json();
    assert.equal(settleRetJson.returnRequest.status, "COMPLETED");
    const retInvId = settleRetJson.returnRequest.creditNoteInvoiceId as string;
    const retJeId = settleRetJson.returnRequest.refundJournalEntryId as string;
    assert.ok(retInvId);
    assert.ok(retJeId);

    await runWithTenant(TENANT_A, async () => {
      const jeLines = await prisma.journalEntryLine.findMany({
        where: { journalEntryId: retJeId },
        include: { account: { select: { code: true } } },
      });
      assert.ok(
        jeLines.some((l) => l.account.code === "214101" && Number(l.debit) > 0),
        "Return credit note must debit Output VAT 214101"
      );
    });
  });

  it("3. manages Fixed Assets (Register, Idempotent Monthly Depreciation, Disposal Gain/Loss) and reconciles AR/AP/Inventory/Treasury vs GL", async () => {
    // Asset 1: 1,800,000 YER, 60 months -> 30,000/month
    const fa1Res = await fixedAssetsPOST(
      makeReq(SLUG_A, "/api/accounting/fixed-assets", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "REGISTER_ASSET",
          nameAr: "شاحنة توزيع مبردة",
          nameEn: "Refrigerated Delivery Truck",
          category: "FLEET_VEHICLE",
          acquisitionDate: "2026-06-01",
          acquisitionCost: 1800000,
          salvageValue: 0,
          usefulLifeMonths: 60,
          fundingSource: "TREASURY",
          treasuryId: treasuryIdA,
        },
      })
    );
    assert.equal(fa1Res.status, 201);
    const fa1Json = await fa1Res.json();
    const fa1Id = fa1Json.asset.id as string;
    assetJeId = fa1Json.asset.acquisitionJournalEntryId as string;

    // Run 2026-06 depreciation -> 30,000
    const depJun = await fixedAssetsPOST(
      makeReq(SLUG_A, "/api/accounting/fixed-assets", "POST", {
        staffToken: adminTokenA,
        body: { action: "RUN_DEPRECIATION", periodCode: "2026-06", assetIds: [fa1Id] },
      })
    );
    assert.equal(depJun.status, 201);
    const depJunJson = await depJun.json();
    assert.equal(depJunJson.processedCount, 1);
    assert.equal(depJunJson.totalDepreciation, 30000);

    // Repeat 2026-06 -> idempotent (0 posted)
    const depJunDup = await fixedAssetsPOST(
      makeReq(SLUG_A, "/api/accounting/fixed-assets", "POST", {
        staffToken: adminTokenA,
        body: { action: "RUN_DEPRECIATION", periodCode: "2026-06", assetIds: [fa1Id] },
      })
    );
    assert.equal(depJunDup.status, 201);
    assert.equal((await depJunDup.json()).processedCount, 0);

    // Asset 2: 600,000 YER, 60 months -> 10,000/month in 2026-07 -> NBV 590,000 -> dispose for 650,000 (Gain 60,000)
    const fa2Res = await fixedAssetsPOST(
      makeReq(SLUG_A, "/api/accounting/fixed-assets", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "REGISTER_ASSET",
          nameAr: "رافعة شوكية مستودع",
          nameEn: "Warehouse Forklift",
          category: "EQUIPMENT",
          acquisitionDate: "2026-07-01",
          acquisitionCost: 600000,
          salvageValue: 0,
          usefulLifeMonths: 60,
          fundingSource: "TREASURY",
          treasuryId: treasuryIdA,
        },
      })
    );
    assert.equal(fa2Res.status, 201);
    const fa2Id = (await fa2Res.json()).asset.id as string;

    // Run 2026-07 across both active assets -> 30,000 + 10,000 = 40,000
    const depJul = await fixedAssetsPOST(
      makeReq(SLUG_A, "/api/accounting/fixed-assets", "POST", {
        staffToken: adminTokenA,
        body: { action: "RUN_DEPRECIATION", periodCode: "2026-07" },
      })
    );
    assert.equal(depJul.status, 201);
    const depJulJson = await depJul.json();
    assert.equal(depJulJson.processedCount, 2);
    assert.equal(depJulJson.totalDepreciation, 40000);

    await runWithTenant(TENANT_A, async () => {
      const a1 = await prisma.fixedAsset.findUniqueOrThrow({ where: { id: fa1Id } });
      assert.equal(Number(a1.netBookValue), 1740000);
      const a2 = await prisma.fixedAsset.findUniqueOrThrow({ where: { id: fa2Id } });
      assert.equal(Number(a2.netBookValue), 590000);
    });

    // Dispose Asset 2 for 650,000 YER -> Gain 60,000 on 422101
    const dispRes = await fixedAssetsPOST(
      makeReq(SLUG_A, "/api/accounting/fixed-assets", "POST", {
        staffToken: adminTokenA,
        body: {
          action: "DISPOSE_ASSET",
          assetId: fa2Id,
          disposalDate: "2026-07-20",
          proceeds: 650000,
          treasuryId: treasuryIdA,
          notes: "بيع رافعة مستغنى عنها بربح",
        },
      })
    );
    assert.equal(dispRes.status, 200);
    const dispJson = await dispRes.json();
    assert.equal(dispJson.asset.status, "DISPOSED");
    assert.equal(dispJson.gainOrLoss, 60000);

    // Check Sub-Ledger vs GL Reconciliation -> zero variance across all 4 ledgers
    const recRes = await reconciliationGET(
      makeReq(SLUG_A, "/api/accounting/reconciliation", "GET", { staffToken: adminTokenA })
    );
    assert.equal(recRes.status, 200);
    const recJson = await recRes.json();
    assert.equal(recJson.ar.isTied, true, `AR variance=${recJson.ar.variance}`);
    assert.equal(recJson.ap.isTied, true, `AP variance=${recJson.ap.variance}`);
    assert.equal(recJson.inventory.isTied, true, `INV variance=${recJson.inventory.variance}`);
    assert.equal(recJson.treasury.isTied, true, `TR variance=${recJson.treasury.variance}`);
    assert.equal(recJson.isAllReconciled, true);
  });

  it("4. reconciles IAS 7 Cash Flow, Equity Changes, Aging credit netting, 7 commercial Disclosures, Voucher Drill-Down, Cross-Tenant Isolation & Global GL Balance", async () => {
    const cfData = await runWithTenant(TENANT_A, () =>
      generateCashFlowStatement({ fromDate: "2026-05-01", toDate: "2026-12-31" })
    );
    assert.equal(cfData.indirectMethod.adjustments.depreciationAndAmortization, 70000);
    assert.equal(cfData.indirectMethod.adjustments.disposalGainLossAdjustment, -60000);
    assert.ok(
      Math.abs(cfData.indirectMethod.netChangeInCash - cfData.reconciliation.actualCashChange) <= 0.05,
      `Cash Flow Indirect (${cfData.indirectMethod.netChangeInCash}) must match actual cash delta (${cfData.reconciliation.actualCashChange})`
    );

    const eqData = await runWithTenant(TENANT_A, () =>
      generateStatementOfChangesInEquity({ fromDate: "2026-05-01", toDate: "2026-12-31" })
    );
    assert.equal(eqData.isReconciled, true);

    const arAging = await runWithTenant(TENANT_A, () =>
      generateAgingReport({ type: "AR", asOfDate: "2026-12-31" })
    );
    assert.ok(arAging.totals.unappliedCredits >= 10000, "Unapplied receipt credit (10,000) must appear in AR Aging");
    assert.ok(arAging.totals.totalOpen <= arAging.totals.grossTotalOpen);

    // Disclosures API -> 7 commercial notes, zero agricultural wording
    const discRes = await disclosuresGET(
      makeReq(SLUG_A, "/api/accounting/reports/disclosures", "GET", { staffToken: adminTokenA })
    );
    assert.equal(discRes.status, 200);
    const discJson = await discRes.json();
    assert.equal(discJson.notes.length, 7);
    assert.equal(/قطفة|محصول|مزرعة|علاقية/.test(JSON.stringify(discJson.notes)), false);

    // Voucher-level drilldown
    const drillRes = await drilldownGET(
      makeReq(SLUG_A, `/api/accounting/reports/drilldown?journalEntryId=${assetJeId}`, "GET", {
        staffToken: adminTokenA,
      })
    );
    assert.equal(drillRes.status, 200);
    const drillJson = await drillRes.json();
    assert.ok(drillJson.entry?.lines?.length >= 2);
    assert.ok(drillJson.sourceDocument?.documentNumber);

    // Cross-tenant isolation: TENANT_B sees 0 of TENANT_A's assets or disclosures
    const faBRes = await fixedAssetsGET(
      makeReq(SLUG_B, "/api/accounting/fixed-assets", "GET", { staffToken: adminTokenB })
    );
    assert.equal(faBRes.status, 200);
    assert.equal((await faBRes.json()).assets.length, 0);

    // Global Double-Entry Accounting Invariant across every POSTED JE in TENANT_A
    await runWithTenant(TENANT_A, async () => {
      const postedJes = await prisma.journalEntry.findMany({
        where: { status: "POSTED" },
        include: { lines: true },
      });
      assert.ok(postedJes.length >= 8);
      for (const je of postedJes) {
        assert.ok(je.lines.length >= 2, `JE ${je.entryNumber} must have >= 2 lines`);
        const sumDr = je.lines.reduce((s, l) => s + Number(l.baseDebit), 0);
        const sumCr = je.lines.reduce((s, l) => s + Number(l.baseCredit), 0);
        assert.ok(
          Math.abs(sumDr - sumCr) < 0.0001,
          `JE ${je.entryNumber} unbalanced: DR=${sumDr} CR=${sumCr}`
        );
      }
    });
  });
});
