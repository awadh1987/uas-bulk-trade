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
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import { CLIENT_PORTAL_TOKEN_HEADER } from "../src/lib/clientPortal/clientAuth";
import { POST as controlPOST } from "../src/app/api/ops/inventory/control/route";
import {
  GET as triageGET,
  PATCH as triagePATCH,
  POST as triagePOST,
} from "../src/app/api/ops/triage/route";
import {
  GET as inboundGET,
  PATCH as inboundPATCH,
  POST as inboundPOST,
} from "../src/app/api/ops/inbound/route";
import {
  GET as outboundGET,
  PATCH as outboundPATCH,
} from "../src/app/api/ops/outbound/route";
import {
  GET as dispatchGET,
  PATCH as dispatchPATCH,
  POST as dispatchPOST,
} from "../src/app/api/ops/dispatch/route";
import {
  GET as returnsGET,
  PATCH as returnsPATCH,
  POST as returnsPOST,
} from "../src/app/api/ops/returns/route";
import { POST as portalRegisterPOST } from "../src/app/api/client-portal/register/route";
import { POST as adminClientsPOST } from "../src/app/api/portal-admin/clients/route";
import { POST as portalSubmissionsPOST } from "../src/app/api/portal/submissions/route";
import { GET as portalOrderByIdGET } from "../src/app/api/portal/orders/[id]/route";
import { POST as portalReturnsPOST } from "../src/app/api/portal/returns/route";
import { GET as portalStatementGET } from "../src/app/api/portal/statement/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const PHONE_TAIL = String(Math.floor(100000 + Math.random() * 899999));
const TENANT_A = `p4_core2_a_${TEST_TAG}`;
const SLUG_A = TENANT_A.replace(/_/g, "-");
const TENANT_B = `p4_core2_b_${TEST_TAG}`;
const SLUG_B = TENANT_B.replace(/_/g, "-");

let PREV_DATA_DIR: string | undefined;
let TMP_DATA_DIR = "";

const FORBIDDEN_PORTAL_KEYS = new Set([
  "purchasePrice",
  "purchaseCostOverride",
  "avgUnitCostBase",
  "dispatchCost",
  "minSellPrice",
  "cogsAccountId",
  "inventoryAccountId",
  "revenueAccountId",
]);

function findForbiddenKeys(obj: unknown, prefix = ""): string[] {
  const hits: string[] = [];
  if (!obj || typeof obj !== "object") return hits;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => hits.push(...findForbiddenKeys(v, `${prefix}[${i}]`)));
    return hits;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_PORTAL_KEYS.has(k)) hits.push(p);
    hits.push(...findForbiddenKeys(v, p));
  }
  return hits;
}

function makeReq(
  tenantSlug: string,
  urlPath: string,
  method: string,
  opts: {
    clientToken?: string;
    staffToken?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": tenantSlug,
    ...(opts.headers || {}),
  };
  if (opts.clientToken) headers[CLIENT_PORTAL_TOKEN_HEADER] = opts.clientToken;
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

function futureYmd(days = 5): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

describe("Phase 4 — Core 2 Submission Triage, Inbound GRN, Outbound Pick/Split, Dispatch, Returns & Double-Entry Accounting", () => {
  let staffTokenA = "";
  let viewerTokenA = "";
  let staffTokenB = "";
  let clientTokenA = "";
  let clientAccountAId = "";
  let treasuryIdA = "";
  let treasuryGlAccountIdA = "";

  let itemIdA = "";
  let warehouseIdA = "";
  let promotedItemId = "";

  let order1Id = "";
  let order1LineId = "";
  let order2Id = "";
  let order2LineId = "";

  const registeredPhones = [
    `771${PHONE_TAIL}`,
    `773${PHONE_TAIL}`,
    `777${PHONE_TAIL}`,
    `778${PHONE_TAIL}`,
  ];

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-p4-data-");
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
      let adminToken = "";
      let viewerToken = "";
      let tId = "";
      let tAccId = "";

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
          license_id: `LIC-P4-${slug}`,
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
        const signed: UasSignedLicense = { ...licPayload, signature: sig };
        saveInstalledLicense(signed, tenantId);

        const admin = await prisma.user.create({
          data: {
            username: `p4_admin_${slug}`,
            name: `مدير ${slug}`,
            fullName: `Phase 4 Admin ${slug}`,
            email: `p4admin_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase4Ops@2026"),
            role: "SUPER_ADMIN",
            department: "التشغيل",
            active: true,
            isActive: true,
          },
        });
        adminToken = issueSessionToken({
          userId: admin.id,
          userRole: "SUPER_ADMIN",
          tenantId,
        });

        const viewer = await prisma.user.create({
          data: {
            username: `p4_viewer_${slug}`,
            name: `مدقق ${slug}`,
            fullName: `Phase 4 Auditor ${slug}`,
            email: `p4viewer_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase4View@2026"),
            role: "EXTERNAL_AUDITOR",
            department: "المراجعة",
            active: true,
            isActive: true,
          },
        });
        viewerToken = issueSessionToken({
          userId: viewer.id,
          userRole: "EXTERNAL_AUDITOR",
          tenantId,
        });

        const tr = await createTreasuryAccount({
          type: "VAULT",
          nameAr: `الصندوق الرئيسي ${slug}`,
          nameEn: `Main Vault ${slug}`,
          currency: "YER",
          openingBalance: 2000000,
          isDefaultReceipts: true,
          isDefaultPayments: true,
          createdById: admin.id,
        });
        tId = tr.treasury.id;
        tAccId = tr.treasury.accountId;
      });

      return { adminToken, viewerToken, tId, tAccId };
    };

    const resA = await setupTenant(TENANT_A, SLUG_A, "شركة الإمداد التجاري أ");
    staffTokenA = resA.adminToken;
    viewerTokenA = resA.viewerToken;
    treasuryIdA = resA.tId;
    treasuryGlAccountIdA = resA.tAccId;

    const resB = await setupTenant(TENANT_B, SLUG_B, "شركة المنشأة المعزولة ب");
    staffTokenB = resB.adminToken;

    // Register & approve Client A on TENANT_A
    const regA = await (
      await portalRegisterPOST(
        makeReq(SLUG_A, "/api/client-portal/register", "POST", {
          body: {
            fullName: "متجر الساحل التجاري",
            phone: registeredPhones[0],
            email: `p4clienta_${TEST_TAG}@trading-ye.test`,
            password: "ClientPass4!",
            clientType: "WHOLESALE",
          },
        })
      )
    ).json();
    assert.equal(regA.success, true);
    clientTokenA = regA.token;
    clientAccountAId = regA.account.id;
    const approveRes = await adminClientsPOST(
      makeReq(SLUG_A, "/api/portal-admin/clients", "POST", {
        staffToken: staffTokenA,
        body: { clientAccountId: clientAccountAId, action: "APPROVE", creditLimit: 500000 },
      })
    );
    assert.equal(approveRes.status, 200);

    // Seed commercial multi-unit catalog item with ZERO opening stock (stock arrives via Flow B GRN)
    const createItemRes = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "UPSERT_ITEM_FULL",
          sku: `P4-SUGAR-${TEST_TAG}`,
          barcode: `6294440001`,
          nameAr: "سكر أبيض مستورد 1 كجم",
          nameEn: "White Sugar 1KG",
          brand: "الضيافة",
          customCategoryName: "مواد غذائية أساسية",
          customBaseUnitName: "حبة",
          purchasePrice: 1000,
          wholesalePrice: 1500,
          retailPrice: 1700,
          allowBulk: true,
          allowPartial: true,
          minOrderQty: 1,
          stepQty: 1,
          minStockAlert: 12,
          units: [
            {
              unitCode: "CARTON",
              unitName: "كرتون 12 حبة",
              multiplierToBase: 12,
              allowBulk: true,
              allowPartial: false,
              bulkUnitPrice: 18000,
              partialUnitPrice: null,
              minOrderQty: 1,
              stepQty: 1,
            },
          ],
          openingQtyBase: 0,
        },
      })
    );
    assert.equal(createItemRes.status, 201);
    const createdItemJson = await createItemRes.json();
    itemIdA = createdItemJson.item.id;
    warehouseIdA = createdItemJson.item.defaultWarehouseId;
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

  it("1. enforces 401 unauthenticated/client-token rejection, 403 RBAC, and 404 cross-tenant isolation across /api/ops/*", async () => {
    for (const [handler, pathStr] of [
      [triageGET, "/api/ops/triage"],
      [inboundGET, "/api/ops/inbound"],
      [outboundGET, "/api/ops/outbound"],
      [dispatchGET, "/api/ops/dispatch"],
      [returnsGET, "/api/ops/returns"],
    ] as const) {
      const unauth = await handler(makeReq(SLUG_A, pathStr, "GET"));
      assert.equal(unauth.status, 401, `${pathStr} unauthenticated must return 401`);

      const withClientOnly = await handler(makeReq(SLUG_A, pathStr, "GET", { clientToken: clientTokenA }));
      assert.equal(withClientOnly.status, 401, `${pathStr} client token alone must not access staff ops`);
    }

    // VIEWER cannot create vendors (403)
    const viewerCreateRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: viewerTokenA,
        body: { action: "CREATE_VENDOR", nameAr: "مورد غير مصرح" },
      })
    );
    assert.equal(viewerCreateRes.status, 403);

    // Client creates a submission on TENANT_A; TENANT_B staff trying to review it gets 404
    const subProbe = await (
      await portalSubmissionsPOST(
        makeReq(SLUG_A, "/api/portal/submissions", "POST", {
          clientToken: clientTokenA,
          body: {
            mode: "SUBMIT",
            submissionType: "client_goods_registration",
            fulfillmentPreference: "branch_pickup",
            requestedDeliveryDate: futureYmd(4),
            lines: [{ itemTitle: "صنف اختبار العزل", requestedQty: 2, unitLabel: "كرتون", saleMode: "BULK" }],
          },
        })
      )
    ).json();
    assert.equal(subProbe.success, true);

    const crossTriage = await triagePOST(
      makeReq(SLUG_B, "/api/ops/triage", "POST", {
        staffToken: staffTokenB,
        body: { action: "START_REVIEW", requestId: subProbe.submission.id },
      })
    );
    assert.equal(crossTriage.status, 404);
  });

  it("2. executes Flow B: Vendor -> PO -> Period Lock (423) -> GRN (113101/215101) -> VendorBill (clears 215101 without double stock) -> VendorPayment", async () => {
    const vendRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "CREATE_VENDOR",
          nameAr: "شركة النخبة للاستيراد",
          nameEn: "Al-Nukhba Imports",
          phone: registeredPhones[2],
          address: "ميناء عدن",
        },
      })
    );
    assert.equal(vendRes.status, 201);
    const vendJson = await vendRes.json();
    const vendorId = vendJson.vendor.id as string;

    const poRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "CREATE_PO",
          vendorId,
          warehouseId: warehouseIdA,
          currency: "YER",
          items: [
            {
              itemId: itemIdA,
              description: "سكر أبيض مستورد 1 كجم (كرتون 12 حبة)",
              unit: "كرتون 12 حبة",
              unitCode: "CARTON",
              multiplierToBase: 12,
              quantity: 10,
              unitPrice: 12000,
            },
          ],
        },
      })
    );
    assert.equal(poRes.status, 201);
    const poJson = await poRes.json();
    const poId = poJson.purchaseOrder.id as string;
    assert.equal(poJson.purchaseOrder.workflowStatus, "po_draft");
    assert.equal(Number(poJson.purchaseOrder.grandTotal), 120000);

    const sendRes = await inboundPATCH(
      makeReq(SLUG_A, "/api/ops/inbound", "PATCH", {
        staffToken: staffTokenA,
        body: { action: "SEND_PO", purchaseOrderId: poId },
      })
    );
    assert.equal(sendRes.status, 200);
    assert.equal((await sendRes.json()).purchaseOrder.workflowStatus, "po_sent");

    const grnStartRes = await inboundPATCH(
      makeReq(SLUG_A, "/api/ops/inbound", "PATCH", {
        staffToken: staffTokenA,
        body: { action: "START_GRN_RECEIVING", purchaseOrderId: poId, warehouseId: warehouseIdA },
      })
    );
    assert.equal(grnStartRes.status, 200);
    const grnStartJson = await grnStartRes.json();
    const grnId = grnStartJson.goodsReceipt.id as string;
    assert.equal(grnStartJson.purchaseOrder.workflowStatus, "grn_receiving");

    // Period lock test: setting periodLockDate >= today blocks GRN posting with 423 PERIOD_LOCKED
    await runWithTenant(TENANT_A, async () => {
      await prisma.systemSettings.upsert({
        where: { id: "default" },
        create: { id: "default", periodLockDate: futureYmd(2) },
        update: { periodLockDate: futureYmd(2) },
      });
    });

    const lockedGrnRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "POST_GRN",
          purchaseOrderId: poId,
          grnId,
          warehouseId: warehouseIdA,
          qualityStatus: "PASSED",
        },
      })
    );
    assert.equal(lockedGrnRes.status, 423);
    assert.equal((await lockedGrnRes.json()).code, "PERIOD_LOCKED");

    // Lift period lock and post GRN
    await runWithTenant(TENANT_A, async () => {
      await prisma.systemSettings.update({
        where: { id: "default" },
        data: { periodLockDate: null },
      });
    });

    const postGrnRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "POST_GRN",
          purchaseOrderId: poId,
          grnId,
          warehouseId: warehouseIdA,
          qualityStatus: "PASSED",
          autoPostBill: false,
        },
      })
    );
    assert.equal(postGrnRes.status, 201);
    const postGrnJson = await postGrnRes.json();
    assert.equal(postGrnJson.goodsReceipt.status, "grn_posted");
    assert.ok(postGrnJson.journalEntry?.id);

    // Verify StockBalance = 120 base units and GL accrual DR 113101 / CR 215101
    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: itemIdA, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.onHandBaseQty), 120);
      assert.equal(Number(sb.availableBaseQty), 120);
      assert.equal(Number(sb.reservedBaseQty), 0);

      const jeLines = await prisma.journalEntryLine.findMany({
        where: { journalEntryId: postGrnJson.journalEntry.id },
        include: { account: { select: { code: true } } },
      });
      const dr113101 = jeLines
        .filter((l) => l.account.code === "113101")
        .reduce((s, l) => s + Number(l.debit), 0);
      const cr215101 = jeLines
        .filter((l) => l.account.code === "215101")
        .reduce((s, l) => s + Number(l.credit), 0);
      assert.equal(dr113101, 120000);
      assert.equal(cr215101, 120000);
    });

    // Post VendorBill -> must clear 215101 WITHOUT adding duplicate stock!
    const billRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "POST_VENDOR_BILL",
          vendorId,
          purchaseOrderId: poId,
        },
      })
    );
    assert.equal(billRes.status, 201);
    const billJson = await billRes.json();
    const billId = billJson.bill.id as string;

    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: itemIdA, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.onHandBaseQty), 120, "VendorBill after GRN must NOT double-add stock");

      const lines215101 = await prisma.journalEntryLine.findMany({
        where: { account: { code: "215101" }, journalEntry: { status: "POSTED" } },
      });
      const net215101 = lines215101.reduce((s, l) => s + Number(l.credit) - Number(l.debit), 0);
      assert.ok(Math.abs(net215101) < 0.01, `215101 GRN/IR clearing must net to 0, got ${net215101}`);
    });

    // Post VendorPayment from Treasury
    const payRes = await inboundPOST(
      makeReq(SLUG_A, "/api/ops/inbound", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "POST_VENDOR_PAYMENT",
          vendorId,
          billId,
          treasuryId: treasuryIdA,
          amount: 120000,
        },
      })
    );
    assert.equal(payRes.status, 201);

    await runWithTenant(TENANT_A, async () => {
      const tr = await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryIdA } });
      assert.equal(Number(tr.balance), 1880000);
    });
  });

  it("3. triages client_goods_registration, blocks unmapped lines (422), promotes SKU, enforces credit limit (409), reserves & releases on cancel", async () => {
    const regSubRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        body: {
          mode: "SUBMIT",
          submissionType: "client_goods_registration",
          fulfillmentPreference: "delivery",
          deliveryAddress: "صنعاء - شارع الزبيري",
          requestedDeliveryDate: futureYmd(3),
          lines: [
            {
              itemTitle: "قهوة عربية فاخرة محمصة",
              requestedQty: 5,
              unitLabel: "كيس",
              saleMode: "BULK",
              notes: "مطلوب توفيره",
            },
          ],
        },
      })
    );
    assert.equal(regSubRes.status, 201);
    const regOrder = (await regSubRes.json()).submission;
    const customReqId = regOrder.id as string;
    const customLineId = regOrder.lines[0].id as string;

    // Confirming before SKU mapping fails with 422 UNMAPPED_CUSTOM_LINE
    const unmappedRes = await triagePOST(
      makeReq(SLUG_A, "/api/ops/triage", "POST", {
        staffToken: staffTokenA,
        body: { action: "CONFIRM_ORDER", requestId: customReqId },
      })
    );
    assert.equal(unmappedRes.status, 422);
    assert.equal((await unmappedRes.json()).code, "UNMAPPED_CUSTOM_LINE");

    // Promote unlisted item into catalog SKU
    const promoteRes = await triagePOST(
      makeReq(SLUG_A, "/api/ops/triage", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "MAP_OR_PROMOTE_LINE",
          requestId: customReqId,
          lineId: customLineId,
          mode: "PROMOTE_NEW_SKU",
          sku: `P4-COFFEE-${TEST_TAG}`,
          nameAr: "قهوة عربية فاخرة محمصة",
          customCategoryName: "مشروبات ساخنة",
          customBaseUnitName: "كيس",
          multiplierToBase: 1,
          purchasePrice: 2000,
          wholesalePrice: 3000,
          retailPrice: 3500,
          unitPrice: 3000,
        },
      })
    );
    assert.equal(promoteRes.status, 200);
    const promoteJson = await promoteRes.json();
    promotedItemId = promoteJson.submission.lines[0].itemId;
    assert.ok(promotedItemId);

    // Fund promoted SKU via stock bucket RECEIVE (20 base units)
    const recvRes = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "RECEIVE",
          itemId: promotedItemId,
          warehouseId: warehouseIdA,
          qtyBase: 20,
          unitCostBase: 2000,
          notes: "رصيد أول المدة للصنف المرقى",
        },
      })
    );
    assert.equal(recvRes.status, 200);

    // Credit limit guard: temporarily set creditLimit = 5000 while order total = 5 * 3000 = 15000 -> 409 CREDIT_LIMIT_EXCEEDED
    const limitDownRes = await adminClientsPOST(
      makeReq(SLUG_A, "/api/portal-admin/clients", "POST", {
        staffToken: staffTokenA,
        body: { clientAccountId: clientAccountAId, action: "SET_CREDIT_LIMIT", creditLimit: 5000 },
      })
    );
    assert.equal(limitDownRes.status, 200);
    const overCreditRes = await triagePOST(
      makeReq(SLUG_A, "/api/ops/triage", "POST", {
        staffToken: staffTokenA,
        body: { action: "CONFIRM_ORDER", requestId: customReqId, warehouseId: warehouseIdA },
      })
    );
    assert.equal(overCreditRes.status, 409);
    assert.equal((await overCreditRes.json()).code, "CREDIT_LIMIT_EXCEEDED");

    // Restore creditLimit = 500000 and confirm order -> reserves 5 units
    const limitUpRes = await adminClientsPOST(
      makeReq(SLUG_A, "/api/portal-admin/clients", "POST", {
        staffToken: staffTokenA,
        body: { clientAccountId: clientAccountAId, action: "SET_CREDIT_LIMIT", creditLimit: 500000 },
      })
    );
    assert.equal(limitUpRes.status, 200);
    const confirmCustomRes = await triagePOST(
      makeReq(SLUG_A, "/api/ops/triage", "POST", {
        staffToken: staffTokenA,
        body: { action: "CONFIRM_ORDER", requestId: customReqId, warehouseId: warehouseIdA },
      })
    );
    assert.equal(confirmCustomRes.status, 200);
    const confirmCustomJson = await confirmCustomRes.json();
    assert.equal(confirmCustomJson.outboundOrder.status, "pending_pick");

    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: promotedItemId, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.reservedBaseQty), 5);
      assert.equal(Number(sb.availableBaseQty), 15);
    });

    // Cancel confirmed order -> releases reserved stock and cancels pending_pick outbound
    const cancelRes = await triagePATCH(
      makeReq(SLUG_A, "/api/ops/triage", "PATCH", {
        staffToken: staffTokenA,
        body: { action: "CANCEL_ORDER", requestId: customReqId, reason: "تراجع العميل" },
      })
    );
    assert.equal(cancelRes.status, 200);

    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: promotedItemId, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.reservedBaseQty), 0);
      assert.equal(Number(sb.availableBaseQty), 20);
      const outRow = await prisma.commercialOutboundOrder.findFirstOrThrow({
        where: { requestId: customReqId },
      });
      assert.equal(outRow.status, "cancelled");
    });
  });

  it("4. runs Flow A end-to-end: confirm & reserve -> pick/split/short-pick -> dispatch trip/manifest -> transit -> full & partial doorstep delivery -> AR/COGS/Receipt + live Core 1 sync", async () => {
    // Client A submits Order 1 (2 cartons = 24 base, 36000) & Order 2 (4 cartons = 48 base, 72000)
    const sub1 = await (
      await portalSubmissionsPOST(
        makeReq(SLUG_A, "/api/portal/submissions", "POST", {
          clientToken: clientTokenA,
          body: {
            mode: "SUBMIT",
            submissionType: "catalog_order",
            fulfillmentPreference: "delivery",
            deliveryAddress: "عدن - المنصورة",
            requestedDeliveryDate: futureYmd(2),
            lines: [
              { inventoryItemId: itemIdA, unitCode: "CARTON", saleMode: "BULK", qty: 2 },
            ],
          },
        })
      )
    ).json();
    assert.equal(sub1.success, true);
    order1Id = sub1.submission.id;
    order1LineId = sub1.submission.lines[0].id;

    const sub2 = await (
      await portalSubmissionsPOST(
        makeReq(SLUG_A, "/api/portal/submissions", "POST", {
          clientToken: clientTokenA,
          body: {
            mode: "SUBMIT",
            submissionType: "catalog_order",
            fulfillmentPreference: "delivery",
            deliveryAddress: "عدن - كريتر",
            requestedDeliveryDate: futureYmd(2),
            lines: [
              { inventoryItemId: itemIdA, unitCode: "CARTON", saleMode: "BULK", qty: 4 },
            ],
          },
        })
      )
    ).json();
    assert.equal(sub2.success, true);
    order2Id = sub2.submission.id;
    order2LineId = sub2.submission.lines[0].id;

    // Confirm both orders -> reserves 24 + 48 = 72 base units out of 120
    const conf1 = await (
      await triagePOST(
        makeReq(SLUG_A, "/api/ops/triage", "POST", {
          staffToken: staffTokenA,
          body: { action: "CONFIRM_ORDER", requestId: order1Id, warehouseId: warehouseIdA },
        })
      )
    ).json();
    assert.equal(conf1.success, true);
    const out1Id = conf1.outboundOrder.id as string;

    const conf2 = await (
      await triagePOST(
        makeReq(SLUG_A, "/api/ops/triage", "POST", {
          staffToken: staffTokenA,
          body: { action: "CONFIRM_ORDER", requestId: order2Id, warehouseId: warehouseIdA },
        })
      )
    ).json();
    assert.equal(conf2.success, true);
    const out2Id = conf2.outboundOrder.id as string;

    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: itemIdA, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.onHandBaseQty), 120);
      assert.equal(Number(sb.reservedBaseQty), 72);
      assert.equal(Number(sb.availableBaseQty), 48);
    });

    // Outbound 1: pick & full stage (24 base)
    assert.equal(
      (
        await outboundPATCH(
          makeReq(SLUG_A, "/api/ops/outbound", "PATCH", {
            staffToken: staffTokenA,
            body: { action: "START_PICKING", outboundId: out1Id },
          })
        )
      ).status,
      200
    );
    assert.equal(
      (
        await outboundPATCH(
          makeReq(SLUG_A, "/api/ops/outbound", "PATCH", {
            staffToken: staffTokenA,
            body: { action: "PACK_AND_STAGE", outboundId: out1Id },
          })
        )
      ).status,
      200
    );

    // Outbound 2: start picking -> split bulk carton -> short-pick to 36 (missing shortPickReason fails 400, with reason passes)
    assert.equal(
      (
        await outboundPATCH(
          makeReq(SLUG_A, "/api/ops/outbound", "PATCH", {
            staffToken: staffTokenA,
            body: { action: "START_PICKING", outboundId: out2Id },
          })
        )
      ).status,
      200
    );

    const splitRes = await outboundPATCH(
      makeReq(SLUG_A, "/api/ops/outbound", "PATCH", {
        staffToken: staffTokenA,
        body: {
          action: "SPLIT_BULK_UNIT",
          outboundId: out2Id,
          itemId: itemIdA,
          bulkQty: 1,
          multiplierToBase: 12,
          bulkUnitCode: "CARTON",
          note: "فتح كرتون واحد لتسليم حبات",
        },
      })
    );
    assert.equal(splitRes.status, 200);
    const splitJson = await splitRes.json();
    assert.equal(splitJson.outboundOrder.hasUnitSplit, true);
    assert.ok(splitJson.outboundOrder.splitNotes.length >= 1);

    const noReasonShort = await outboundPATCH(
      makeReq(SLUG_A, "/api/ops/outbound", "PATCH", {
        staffToken: staffTokenA,
        body: {
          action: "PACK_AND_STAGE",
          outboundId: out2Id,
          lines: [{ requestLineId: order2LineId, pickedBaseQty: 36, splitPerformed: true }],
        },
      })
    );
    assert.equal(noReasonShort.status, 400);
    assert.equal((await noReasonShort.json()).code, "SHORT_PICK_REASON_REQUIRED");

    const stage2Res = await outboundPATCH(
      makeReq(SLUG_A, "/api/ops/outbound", "PATCH", {
        staffToken: staffTokenA,
        body: {
          action: "PACK_AND_STAGE",
          outboundId: out2Id,
          shortPickReason: "تلف كرتون واحد في الممر",
          lines: [{ requestLineId: order2LineId, pickedBaseQty: 36, splitPerformed: true }],
        },
      })
    );
    assert.equal(stage2Res.status, 200);
    const stage2Json = await stage2Res.json();
    assert.equal(stage2Json.outboundOrder.status, "packed_staged");
    assert.equal(stage2Json.outboundOrder.hasShortPick, true);

    // Reserved should drop to 0, Staged = 24 + 36 = 60, Available = 60 (12 short-pick returned to available)
    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: itemIdA, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.reservedBaseQty), 0);
      assert.equal(Number(sb.outboundStagedBaseQty), 60);
      assert.equal(Number(sb.availableBaseQty), 60);
    });

    // Create Dispatch Trip + Manifest, move to transit, then record full (Stop 1) & partial doorstep return (Stop 2)
    const tripCreateRes = await dispatchPOST(
      makeReq(SLUG_A, "/api/ops/dispatch", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "CREATE_TRIP",
          outboundOrderIds: [out1Id, out2Id],
          driverName: "أحمد السائق",
          driverPhone: registeredPhones[3],
          vehicleInfo: "دينا نقل 2025",
          plateNumber: "عدن 4421",
          warehouseId: warehouseIdA,
        },
      })
    );
    assert.equal(tripCreateRes.status, 201);
    const tripCreateJson = await tripCreateRes.json();
    const tripId = tripCreateJson.trip.id as string;
    assert.equal(tripCreateJson.trip.status, "trip_planned");
    assert.match(tripCreateJson.trip.manifestNumber, /^MNF-/);

    const transitRes = await dispatchPATCH(
      makeReq(SLUG_A, "/api/ops/dispatch", "PATCH", {
        staffToken: staffTokenA,
        body: { action: "START_TRANSIT", tripId },
      })
    );
    assert.equal(transitRes.status, 200);
    assert.equal((await transitRes.json()).trip.status, "in_transit");

    // Record Delivery:
    // Stop 1 (Order 1): Full 24 base units, CREDIT_AR -> SalesInvoice 36,000 + COGS 24,000
    // Stop 2 (Order 2): Partial 30 out of 36 staged (6 returned at doorstep), CASH_TREASURY -> SalesInvoice 45,000 + COGS 30,000 + Receipt 45,000
    const delivRes = await dispatchPATCH(
      makeReq(SLUG_A, "/api/ops/dispatch", "PATCH", {
        staffToken: staffTokenA,
        body: {
          action: "RECORD_DELIVERY",
          tripId,
          deliveries: [
            {
              outboundOrderId: out1Id,
              settlementMode: "CREDIT_AR",
              clientSignedPod: true,
              podNotes: "تسليم كامل بتوقيع المستلم",
            },
            {
              outboundOrderId: out2Id,
              settlementMode: "CASH_TREASURY",
              treasuryId: treasuryIdA,
              clientSignedPod: true,
              podNotes: "تم إرجاع 6 حبات عند الباب",
              deliveredLines: [{ requestLineId: order2LineId, deliveredBaseQty: 30 }],
            },
          ],
        },
      })
    );
    assert.equal(delivRes.status, 200);
    const delivJson = await delivRes.json();
    assert.equal(delivJson.trip.status, "partial_return");
    assert.equal(delivJson.stops.length, 2);
    assert.equal(delivJson.stops[0].lifecycleStatus, "delivered");
    assert.equal(delivJson.stops[0].deliveredAmount, 36000);
    assert.equal(delivJson.stops[0].cogsAmount, 24000);
    assert.ok(delivJson.stops[0].invoiceId);
    assert.ok(delivJson.stops[0].cogsJournalEntryId);

    assert.equal(delivJson.stops[1].lifecycleStatus, "partially_delivered");
    assert.equal(delivJson.stops[1].deliveredAmount, 45000);
    assert.equal(delivJson.stops[1].cogsAmount, 30000);
    assert.ok(delivJson.stops[1].invoiceId);
    assert.ok(delivJson.stops[1].cogsJournalEntryId);
    assert.ok(delivJson.stops[1].receiptId);

    // Check buckets after dispatch + doorstep unstaging:
    // onHand = 120 - (24 + 30) = 66; staged = 0; reserved = 0; available = 66!
    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: itemIdA, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.onHandBaseQty), 66);
      assert.equal(Number(sb.outboundStagedBaseQty), 0);
      assert.equal(Number(sb.reservedBaseQty), 0);
      assert.equal(Number(sb.availableBaseQty), 66);

      const inv1 = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: delivJson.stops[0].invoiceId } });
      assert.equal(Number(inv1.totalAmount), 36000);
      assert.ok(inv1.cogsJournalEntryId);

      const tr = await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryIdA } });
      assert.equal(Number(tr.balance), 1925000, "1880000 + 45000 cash delivery receipt");
    });

    // Core 1 order view synced live with zero internal fields leaked
    const portalOrder2 = await (
      await portalOrderByIdGET(
        makeReq(SLUG_A, `/api/portal/orders/${order2Id}`, "GET", { clientToken: clientTokenA }),
        { params: Promise.resolve({ id: order2Id }) }
      )
    ).json();
    assert.equal(portalOrder2.submission.lifecycleStatus, "partially_delivered");
    assert.equal(findForbiddenKeys(portalOrder2).length, 0);
  });

  it("5. handles Flow C/D Returns QC (restock vs scrap) & all 3 settlements (CREDIT_NOTE statement deduction, cash_bank_refund, zero-priced replacement) + global GL invariants", async () => {
    // 5A. Client requests RETURN on Order 1 for 1 carton = 12 base (value 18,000) -> settlement: billing_deduction
    const ret1Create = await (
      await portalReturnsPOST(
        makeReq(SLUG_A, "/api/portal/returns", "POST", {
          clientToken: clientTokenA,
          body: {
            requestId: order1Id,
            requestKind: "RETURN",
            settlementPreference: "billing_deduction",
            reasonCode: "DAMAGED_IN_TRANSIT",
            reasonNote: "10 سليمة + 2 تالفة",
            lines: [
              {
                lineId: order1LineId,
                components: [{ qty: 1, multiplierToBase: 12, label: "كرتون 12 حبة" }],
              },
            ],
          },
        })
      )
    ).json();
    assert.equal(ret1Create.success, true);
    const ret1Id = ret1Create.returnRequest.id as string;

    // QC inspect splits 12 into 10 restock + 2 scrap
    const qcRes = await returnsPATCH(
      makeReq(SLUG_A, "/api/ops/returns", "PATCH", {
        staffToken: staffTokenA,
        body: {
          action: "INSPECT_QC",
          returnId: ret1Id,
          warehouseId: warehouseIdA,
          qcNotes: "فرز 10 صالحة و 2 تالفة",
          qcLines: [{ requestLineId: order1LineId, restockBaseQty: 10, scrapBaseQty: 2 }],
        },
      })
    );
    assert.equal(qcRes.status, 200);
    const qcJson = await qcRes.json();
    assert.equal(qcJson.returnRequest.qcStatus, "MIXED");
    assert.equal(qcJson.returnRequest.restockBaseQty, 10);
    assert.equal(qcJson.returnRequest.scrapBaseQty, 2);

    const settle1Res = await returnsPOST(
      makeReq(SLUG_A, "/api/ops/returns", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "APPROVE_AND_SETTLE",
          returnId: ret1Id,
          warehouseId: warehouseIdA,
          settlementPreference: "billing_deduction",
          approvedAmount: 18000,
        },
      })
    );
    assert.equal(settle1Res.status, 200);
    const settle1Json = await settle1Res.json();
    assert.equal(settle1Json.returnRequest.status, "COMPLETED");
    assert.ok(settle1Json.returnRequest.creditNoteInvoiceId);
    assert.ok(settle1Json.returnRequest.restockJournalEntryId);

    // Restock added 10 -> onHand = 66 + 10 = 76; scrap 2 not added to onHand; Client portal statement reflects CREDIT_NOTE (-18,000)
    await runWithTenant(TENANT_A, async () => {
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: itemIdA, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.onHandBaseQty), 76);
      assert.equal(Number(sb.availableBaseQty), 76);
    });

    const stmtJson = await (
      await portalStatementGET(
        makeReq(SLUG_A, "/api/portal/statement", "GET", { clientToken: clientTokenA })
      )
    ).json();
    assert.equal(stmtJson.success, true);
    assert.equal(findForbiddenKeys(stmtJson).length, 0);
    // Order 1 (36000) + Order 2 (45000, paid 45000) - Credit Note (18000) => net unpaid = 18000
    assert.equal(stmtJson.summary.totalUnpaid, 18000);
    assert.ok(stmtJson.statementRows.length >= 4);
    assert.equal(
      stmtJson.statementRows[stmtJson.statementRows.length - 1].runningBalance,
      stmtJson.summary.totalUnpaid
    );

    // 5B. BILLING_DEDUCTION settled via cash_bank_refund (5,000) -> reduces TreasuryAccount by 5,000
    const ret2Create = await (
      await portalReturnsPOST(
        makeReq(SLUG_A, "/api/portal/returns", "POST", {
          clientToken: clientTokenA,
          body: {
            requestId: order2Id,
            requestKind: "BILLING_DEDUCTION",
            settlementPreference: "cash_bank_refund",
            reasonCode: "COMMERCIAL_AGREEMENT",
            requestedAmount: 5000,
          },
        })
      )
    ).json();
    assert.equal(ret2Create.success, true);
    const ret2Id = ret2Create.returnRequest.id as string;

    const settle2Res = await returnsPOST(
      makeReq(SLUG_A, "/api/ops/returns", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "APPROVE_AND_SETTLE",
          returnId: ret2Id,
          settlementPreference: "cash_bank_refund",
          treasuryId: treasuryIdA,
          approvedAmount: 5000,
        },
      })
    );
    assert.equal(settle2Res.status, 200);
    const settle2Json = await settle2Res.json();
    assert.equal(settle2Json.returnRequest.status, "COMPLETED");
    assert.ok(settle2Json.returnRequest.refundJournalEntryId);

    // 5C. RETURN settled via zero-priced replacement (6 base units on Order 1 remaining 12)
    const ret3Create = await (
      await portalReturnsPOST(
        makeReq(SLUG_A, "/api/portal/returns", "POST", {
          clientToken: clientTokenA,
          body: {
            requestId: order1Id,
            requestKind: "RETURN",
            settlementPreference: "replacement",
            reasonCode: "NOT_AS_SPECIFIED",
            lines: [
              {
                lineId: order1LineId,
                components: [{ qty: 6, multiplierToBase: 1, label: "حبة" }],
              },
            ],
          },
        })
      )
    ).json();
    assert.equal(ret3Create.success, true);
    const ret3Id = ret3Create.returnRequest.id as string;

    const settle3Res = await returnsPOST(
      makeReq(SLUG_A, "/api/ops/returns", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "APPROVE_AND_SETTLE",
          returnId: ret3Id,
          warehouseId: warehouseIdA,
          settlementPreference: "replacement",
          qcLines: [{ requestLineId: order1LineId, restockBaseQty: 6, scrapBaseQty: 0 }],
        },
      })
    );
    assert.equal(settle3Res.status, 200);
    const settle3Json = await settle3Res.json();
    assert.equal(settle3Json.returnRequest.status, "COMPLETED");
    const repReqId = settle3Json.returnRequest.replacementRequestId as string;
    assert.ok(repReqId);

    await runWithTenant(TENANT_A, async () => {
      const repReq = await prisma.clientGoodsRequest.findUniqueOrThrow({ where: { id: repReqId } });
      assert.equal(Number(repReq.totalConfirmed), 0);
      assert.equal(repReq.lifecycleStatus, "confirmed");
      const repOutbound = await prisma.commercialOutboundOrder.findFirstOrThrow({
        where: { requestId: repReqId },
      });
      assert.equal(repOutbound.status, "pending_pick");

      // Restocked 6 (76 + 6 = 82) AND reserved 6 for replacement outbound -> available = 76, reserved = 6
      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: itemIdA, warehouseId: warehouseIdA } },
      });
      assert.equal(Number(sb.onHandBaseQty), 82);
      assert.equal(Number(sb.reservedBaseQty), 6);
      assert.equal(Number(sb.availableBaseQty), 76);

      // 5D. Global Double-Entry Accounting & Treasury Sync Invariants
      const postedJes = await prisma.journalEntry.findMany({
        where: { status: "POSTED" },
        include: { lines: true },
      });
      assert.ok(postedJes.length >= 6, "Expected >= 6 posted journal entries across Phase 4 flows");
      for (const je of postedJes) {
        assert.ok(je.lines.length >= 2, `JE ${je.entryNumber} must have >= 2 lines`);
        const dr = je.lines.reduce((s, l) => s + Number(l.debit), 0);
        const cr = je.lines.reduce((s, l) => s + Number(l.credit), 0);
        assert.ok(Math.abs(dr - cr) < 0.0001, `JE ${je.entryNumber} unbalanced: DR=${dr} CR=${cr}`);
      }

      const tr = await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryIdA } });
      const trGlLines = await prisma.journalEntryLine.findMany({
        where: { accountId: treasuryGlAccountIdA, journalEntry: { status: "POSTED" } },
      });
      const trGlNet = trGlLines.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
      assert.ok(
        Math.abs(Number(tr.balance) - trGlNet) < 0.01,
        `Treasury sub-ledger (${tr.balance}) must match GL (${trGlNet})`
      );
      assert.equal(Number(tr.balance), 1920000, "2000000 - 120000 vendor + 45000 receipt - 5000 refund");
    });
  });
});
