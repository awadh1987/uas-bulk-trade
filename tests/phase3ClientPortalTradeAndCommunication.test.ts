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
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import { CLIENT_PORTAL_TOKEN_HEADER } from "../src/lib/clientPortal/clientAuth";
import {
  advanceClientOrderLifecycleTx,
  PortalTradeError,
  serializePortalSubmission,
} from "../src/lib/clientPortal/portalTradeService";
import { POST as controlPOST } from "../src/app/api/ops/inventory/control/route";
import { POST as portalRegisterPOST } from "../src/app/api/client-portal/register/route";
import { POST as adminClientsPOST } from "../src/app/api/portal-admin/clients/route";
import { GET as adminRequestsGET } from "../src/app/api/portal-admin/requests/route";
import { GET as commercialOpsGET } from "../src/app/api/commercial/ops/route";
import {
  GET as portalCatalogGET,
  POST as portalCatalogPOST,
} from "../src/app/api/portal/catalog/route";
import {
  GET as portalSubmissionsGET,
  POST as portalSubmissionsPOST,
} from "../src/app/api/portal/submissions/route";
import {
  DELETE as portalOrderByIdDELETE,
  GET as portalOrderByIdGET,
  PATCH as portalOrderByIdPATCH,
} from "../src/app/api/portal/orders/[id]/route";
import {
  GET as portalThreadsGET,
  POST as portalThreadsPOST,
} from "../src/app/api/portal/threads/route";
import {
  GET as portalReturnsGET,
  PATCH as portalReturnsPATCH,
  POST as portalReturnsPOST,
} from "../src/app/api/portal/returns/route";
import { GET as portalStatementGET } from "../src/app/api/portal/statement/route";
import {
  GET as staffThreadsGET,
  POST as staffThreadsPOST,
} from "../src/app/api/portal-admin/threads/route";
import { GET as staffReturnsGET } from "../src/app/api/portal-admin/returns/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const PHONE_TAIL = String(Math.floor(100000 + Math.random() * 899999));
const TENANT_A = `p3_portal_a_${TEST_TAG}`;
const SLUG_A = TENANT_A.replace(/_/g, "-");
const TENANT_B = `p3_portal_b_${TEST_TAG}`;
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

function pastYmd(days = 5): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

describe("Phase 3 — Commercial Client Portal, Strict Tenant/Client Isolation, E2E Threads & Returns", () => {
  let staffTokenA = "";
  let staffTokenB = "";
  let clientTokenA = "";
  let clientTokenB = "";
  let clientTokenPending = "";
  let clientTokenOtherTenant = "";

  let itemIdA = "";
  let baseUnitCodeA = "";
  let optionValueDeltaId = "";
  let optionGroupName = "";
  let optionValueLabel = "";
  let orderAId = "";
  let orderALineId = "";
  let orderA2Id = "";
  let returnIdToCancel = "";

  const registeredPhones = [
    `771${PHONE_TAIL}`,
    `773${PHONE_TAIL}`,
    `777${PHONE_TAIL}`,
    `778${PHONE_TAIL}`,
  ];

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-p3-data-");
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
      let token = "";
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
          license_id: `LIC-P3-${slug}`,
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
            username: `p3_admin_${slug}`,
            name: `مدير ${slug}`,
            fullName: `Phase 3 Admin ${slug}`,
            email: `admin_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase3Portal@2026"),
            role: "SUPER_ADMIN",
            department: "المبيعات",
            active: true,
            isActive: true,
          },
        });
        token = issueSessionToken({
          userId: admin.id,
          userRole: "SUPER_ADMIN",
          tenantId,
        });
      });
      return token;
    };

    staffTokenA = await setupTenant(TENANT_A, SLUG_A, "شركة النخبة للتجارة الجملية أ");
    staffTokenB = await setupTenant(TENANT_B, SLUG_B, "شركة المنافس التجارية ب");

    // Register & approve clients on TENANT_A
    const regA = await (
      await portalRegisterPOST(
        makeReq(SLUG_A, "/api/client-portal/register", "POST", {
          body: {
            fullName: "شركة الوادي لتجارة الجملة",
            phone: registeredPhones[0],
            email: `clienta_${TEST_TAG}@trading-ye.test`,
            password: "ClientPass1!",
            clientType: "WHOLESALE",
          },
        })
      )
    ).json();
    assert.equal(regA.success, true);
    clientTokenA = regA.token;
    await adminClientsPOST(
      makeReq(SLUG_A, "/api/portal-admin/clients", "POST", {
        staffToken: staffTokenA,
        body: { clientAccountId: regA.account.id, action: "APPROVE", creditLimit: 500000 },
      })
    );

    const regB = await (
      await portalRegisterPOST(
        makeReq(SLUG_A, "/api/client-portal/register", "POST", {
          body: {
            fullName: "بقالة السعادة للتجزئة",
            phone: registeredPhones[1],
            email: `clientb_${TEST_TAG}@trading-ye.test`,
            password: "ClientPass2!",
            clientType: "RETAIL",
          },
        })
      )
    ).json();
    assert.equal(regB.success, true);
    clientTokenB = regB.token;
    await adminClientsPOST(
      makeReq(SLUG_A, "/api/portal-admin/clients", "POST", {
        staffToken: staffTokenA,
        body: { clientAccountId: regB.account.id, action: "APPROVE", creditLimit: 200000 },
      })
    );

    const regPending = await (
      await portalRegisterPOST(
        makeReq(SLUG_A, "/api/client-portal/register", "POST", {
          body: {
            fullName: "عميل بانتظار الاعتماد",
            phone: registeredPhones[2],
            email: `pending_${TEST_TAG}@trading-ye.test`,
            password: "ClientPass3!",
          },
        })
      )
    ).json();
    assert.equal(regPending.success, true);
    clientTokenPending = regPending.token;

    const regOther = await (
      await portalRegisterPOST(
        makeReq(SLUG_B, "/api/client-portal/register", "POST", {
          body: {
            fullName: "عميل المنشأة ب",
            phone: registeredPhones[3],
            email: `other_${TEST_TAG}@trading-ye.test`,
            password: "ClientPass4!",
            clientType: "WHOLESALE",
          },
        })
      )
    ).json();
    assert.equal(regOther.success, true);
    clientTokenOtherTenant = regOther.token;
    await adminClientsPOST(
      makeReq(SLUG_B, "/api/portal-admin/clients", "POST", {
        staffToken: staffTokenB,
        body: { clientAccountId: regOther.account.id, action: "APPROVE", creditLimit: 300000 },
      })
    );

    // Seed intensive catalogue item on TENANT_A
    const createA = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "UPSERT_ITEM_FULL",
          sku: `P3-SUGAR-${TEST_TAG}`,
          barcode: `6293330001`,
          nameAr: "سكر ناعم مستورد 1 كجم",
          nameEn: "Fine Sugar 1KG",
          brand: "الضيافة",
          customCategoryName: "مواد غذائية أساسية",
          subCategory: "سكر ومشتقاته",
          tags: ["سكر", "جملة", "غذائية"],
          customBaseUnitName: "حبة",
          purchasePrice: 1850,
          wholesalePrice: 2400,
          retailPrice: 2700,
          minOrderQty: 1,
          stepQty: 1,
          minStockAlert: 24,
          units: [
            {
              unitCode: "CARTON",
              unitName: "كرتون 12 حبة",
              multiplierToBase: 12,
              allowBulk: true,
              allowPartial: false,
              bulkUnitPrice: 27600,
              partialUnitPrice: null,
              minOrderQty: 2,
              stepQty: 1,
            },
          ],
          openingQtyBase: 240,
        },
      })
    );
    assert.equal(createA.status, 201);
    const createdAJson = await createA.json();
    itemIdA = createdAJson.item.id;
    baseUnitCodeA = createdAJson.item.baseUnit.code;

    const optRes = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "UPSERT_OPTION_MATRIX",
          itemId: itemIdA,
          optionGroups: [
            {
              code: "OTHER",
              customName: "نوع التغليف",
              isCustom: true,
              values: [
                { labelAr: "تغليف قياسي", priceDelta: 0 },
                { valueCode: "OTHER", customLabel: "تغليف مقوى للتصدير", priceDelta: 50 },
              ],
            },
          ],
          variants: [
            {
              sku: `P3-SUGAR-EXP-${TEST_TAG}`,
              barcode: `6293330002`,
              titleAr: "سكر ناعم - كرتون مقوى للتصدير",
              optionValues: { "نوع التغليف": "تغليف مقوى للتصدير" },
              unitCode: "CARTON",
              multiplierToBase: 12,
              allowBulk: true,
              allowPartial: false,
              bulkPriceOverride: 28000,
              purchaseCostOverride: 1950,
              minOrderQty: 2,
              stepQty: 1,
              onHandBaseQty: 60,
            },
          ],
        },
      })
    );
    assert.equal(optRes.status, 200);
    const optJson = await optRes.json();
    optionGroupName = optJson.item.optionGroups[0].nameAr;
    const paidOpt = optJson.item.optionGroups[0].values.find(
      (v: { priceDelta: number }) => Number(v.priceDelta) === 50
    );
    assert.ok(paidOpt);
    optionValueDeltaId = paidOpt.id;
    optionValueLabel = paidOpt.labelAr;

    // Volume slab (qty >= 5 cartons => 26400)
    const slabRes = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "UPSERT_SPECIAL_OFFER",
          itemId: itemIdA,
          titleAr: "خصم كميات الجملة (5 كراتين فأكثر)",
          offerType: "VOLUME_SLAB",
          saleModeTarget: "BULK",
          unitCode: "CARTON",
          slabRules: [{ minQty: 5, unitPrice: 26400 }],
          badgeLabelAr: "سعر خاص للكمية",
        },
      })
    );
    assert.equal(slabRes.status, 201);

    // Client-tier WHOLESALE-only 5% offer (applies at minQty 2 for WHOLESALE, invisible to RETAIL)
    const tierRes = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "UPSERT_SPECIAL_OFFER",
          itemId: itemIdA,
          titleAr: "عرض تجار الجملة 5%",
          offerType: "CLIENT_TIER",
          saleModeTarget: "BULK",
          clientTier: "WHOLESALE",
          discountPct: 5,
          minQty: 2,
          badgeLabelAr: "خصم الجملة 5%",
        },
      })
    );
    assert.equal(tierRes.status, 201);

    // Expired offer (must never appear or apply)
    await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "UPSERT_SPECIAL_OFFER",
          itemId: itemIdA,
          titleAr: "عرض قديم منتهي",
          offerType: "PERCENTAGE",
          discountPct: 50,
          endsAt: new Date(Date.now() - 86_400_000).toISOString(),
        },
      })
    );

    // Distinct item on TENANT_B (must never leak into TENANT_A portal)
    const createB = await controlPOST(
      makeReq(SLUG_B, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenB,
        body: {
          action: "UPSERT_ITEM_FULL",
          sku: `TENANTB-SECRET-${TEST_TAG}`,
          nameAr: "صنف سري خاص بالمنشأة ب",
          nameEn: "Tenant B Secret Item",
          customBaseUnitName: "حبة",
          purchasePrice: 999,
          wholesalePrice: 1500,
          retailPrice: 1700,
          openingQtyBase: 50,
        },
      })
    );
    assert.equal(createB.status, 201);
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

  it("1. enforces 401 unauthenticated, 403 pending account, and 403 cross-tenant guards", async () => {
    for (const [fn, pathStr, method] of [
      [portalCatalogGET, "/api/portal/catalog", "GET"],
      [portalSubmissionsGET, "/api/portal/submissions", "GET"],
      [portalThreadsGET, "/api/portal/threads", "GET"],
      [portalReturnsGET, "/api/portal/returns", "GET"],
      [portalStatementGET, "/api/portal/statement", "GET"],
    ] as const) {
      const res = await fn(makeReq(SLUG_A, pathStr, method));
      assert.equal(res.status, 401, `${pathStr} should reject unauthenticated requests`);
    }

    const pendingRes = await portalCatalogGET(
      makeReq(SLUG_A, "/api/portal/catalog", "GET", { clientToken: clientTokenPending })
    );
    assert.equal(pendingRes.status, 403);
    const pendingJson = await pendingRes.json();
    assert.equal(pendingJson.code, "ACCOUNT_NOT_ACTIVE");

    const crossTenantRes = await portalCatalogGET(
      makeReq(SLUG_B, "/api/portal/catalog", "GET", { clientToken: clientTokenA })
    );
    assert.equal(crossTenantRes.status, 403);

    const crossTenantReverse = await portalSubmissionsGET(
      makeReq(SLUG_A, "/api/portal/submissions", "GET", { clientToken: clientTokenOtherTenant })
    );
    assert.equal(crossTenantReverse.status, 403);
  });

  it("2. sanitizes catalog output (zero cost/margin/cross-tenant leak) & enforces server-side quote math", async () => {
    const catARes = await portalCatalogGET(
      makeReq(SLUG_A, "/api/portal/catalog", "GET", { clientToken: clientTokenA })
    );
    assert.equal(catARes.status, 200);
    const catA = await catARes.json();

    assert.equal(findForbiddenKeys(catA).length, 0, "Catalog JSON must contain zero internal cost/GL keys");
    const itemA = catA.items.find((i: { id: string }) => i.id === itemIdA);
    assert.ok(itemA, "TENANT_A commercial item should appear");
    assert.equal(
      catA.items.some((i: { sku: string }) => i.sku.startsWith("TENANTB-SECRET")),
      false,
      "TENANT_B item must never leak into TENANT_A"
    );
    assert.equal(
      itemA.offers.some((o: { titleAr: string }) => o.titleAr.includes("منتهي")),
      false,
      "Expired offer must not appear in portal"
    );
    assert.equal(
      itemA.offers.some((o: { titleAr: string }) => o.titleAr.includes("تجار الجملة")),
      true,
      "WHOLESALE client A should see WHOLESALE client-tier offer"
    );

    const catBRes = await portalCatalogGET(
      makeReq(SLUG_A, "/api/portal/catalog", "GET", { clientToken: clientTokenB })
    );
    assert.equal(catBRes.status, 200);
    const catB = await catBRes.json();
    const itemBView = catB.items.find((i: { id: string }) => i.id === itemIdA);
    assert.equal(
      itemBView.offers.some((o: { titleAr: string }) => o.titleAr.includes("تجار الجملة")),
      false,
      "RETAIL client B must not see WHOLESALE-only offer"
    );

    // Server-side QUOTE: 5 CARTON BULK + optionDelta (50 * 12 = 600 => starting 28200, slab => 26400)
    const quoteRes = await portalCatalogPOST(
      makeReq(SLUG_A, "/api/portal/catalog", "POST", {
        clientToken: clientTokenA,
        body: {
          action: "QUOTE",
          lines: [
            {
              inventoryItemId: itemIdA,
              unitCode: "CARTON",
              saleMode: "BULK",
              qty: 5,
              optionValueIds: [optionValueDeltaId],
            },
            {
              inventoryItemId: itemIdA,
              unitCode: baseUnitCodeA,
              saleMode: "PARTIAL",
              qty: 150,
            },
            {
              inventoryItemId: itemIdA,
              unitCode: "CARTON",
              saleMode: "PARTIAL",
              qty: 2,
            },
            {
              inventoryItemId: itemIdA,
              unitCode: "CARTON",
              saleMode: "BULK",
              qty: 1,
            },
          ],
        },
      })
    );
    assert.equal(quoteRes.status, 200);
    const quote = await quoteRes.json();
    assert.equal(findForbiddenKeys(quote).length, 0);
    assert.equal(quote.lines.length, 2);
    assert.equal(quote.lines[0].baseQty, 60);
    assert.equal(quote.lines[0].optionPriceDelta, 600);
    assert.equal(quote.lines[0].unitPrice, 26400);
    assert.equal(quote.lines[0].discountTotal, 9000);
    assert.equal(quote.lines[0].lineTotal, 132000);
    assert.equal(quote.lines[0].optionValues[optionGroupName], optionValueLabel);

    assert.equal(quote.lines[1].baseQty, 150);
    assert.equal(quote.lines[1].breakdown, "12 كرتون 12 حبة + 6 حبة");

    assert.equal(quote.errors.length, 2);
    assert.equal(quote.errors[0].code, "PARTIAL_DISABLED_FOR_UNIT");
    assert.equal(quote.errors[1].code, "BELOW_MIN_ORDER_QTY");
  });

  it("3. supports catalog_order drafts (hidden from staff), draft edits/delete, idempotent submit & re-pricing", async () => {
    const draftRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        body: {
          submissionType: "catalog_order",
          mode: "DRAFT",
          fulfillmentPreference: "branch_pickup",
          clientNotes: "مسودة طلب أولية",
          lines: [
            {
              inventoryItemId: itemIdA,
              unitCode: "CARTON",
              saleMode: "BULK",
              qty: 2,
              optionValueIds: [optionValueDeltaId],
            },
          ],
        },
      })
    );
    assert.equal(draftRes.status, 201);
    const draftJson = await draftRes.json();
    orderAId = draftJson.submission.id;
    assert.equal(draftJson.submission.lifecycleStatus, "draft");

    // Disposable second draft for DELETE verification
    const tempDraftRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        body: {
          submissionType: "catalog_order",
          mode: "DRAFT",
          lines: [{ inventoryItemId: itemIdA, unitCode: "CARTON", saleMode: "BULK", qty: 2 }],
        },
      })
    );
    assert.equal(tempDraftRes.status, 201);
    const tempDraftId = (await tempDraftRes.json()).submission.id;

    // Staff queues must exclude drafts
    const staffReqRes = await adminRequestsGET(
      makeReq(SLUG_A, "/api/portal-admin/requests?status=ALL", "GET", { staffToken: staffTokenA })
    );
    assert.equal(staffReqRes.status, 200);
    const staffReqJson = await staffReqRes.json();
    assert.equal(
      staffReqJson.requests.some((r: { id: string }) => r.id === orderAId),
      false,
      "Draft orders must stay hidden from /api/portal-admin/requests"
    );

    const commOpsRes = await commercialOpsGET(
      makeReq(SLUG_A, "/api/commercial/ops", "GET", { staffToken: staffTokenA })
    );
    assert.equal(commOpsRes.status, 200);
    const commOpsJson = await commOpsRes.json();
    assert.equal(
      commOpsJson.requests.some((r: { id: string }) => r.id === orderAId),
      false,
      "Draft orders must stay hidden from /api/commercial/ops"
    );

    // Update draft to qty 5, delete disposable draft, submit orderAId
    const updRes = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "PATCH", {
        clientToken: clientTokenA,
        body: {
          action: "UPDATE_DRAFT",
          fulfillmentPreference: "delivery",
          deliveryAddress: "صنعاء - شارع الستين الجنوبي",
          requestedDeliveryDate: futureYmd(3),
          clientNotes: "توصيل صباحي",
          lines: [
            {
              inventoryItemId: itemIdA,
              unitCode: "CARTON",
              saleMode: "BULK",
              qty: 5,
              optionValueIds: [optionValueDeltaId],
            },
          ],
        },
      }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(updRes.status, 200);
    const updJson = await updRes.json();
    assert.equal(updJson.submission.totalEstimated, 132000);

    const delTempRes = await portalOrderByIdDELETE(
      makeReq(SLUG_A, `/api/portal/orders/${tempDraftId}`, "DELETE", { clientToken: clientTokenA }),
      { params: Promise.resolve({ id: tempDraftId }) }
    );
    assert.equal(delTempRes.status, 200);

    const subRes = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "PATCH", {
        clientToken: clientTokenA,
        body: { action: "SUBMIT" },
      }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(subRes.status, 200);
    const subJson = await subRes.json();
    assert.equal(subJson.submission.lifecycleStatus, "submitted");
    assert.equal(subJson.submission.lines[0].unitPrice, 26400);
    orderALineId = subJson.submission.lines[0].id;

    // Now visible to staff, and client cannot DELETE submitted order
    const staffReqAfter = await (
      await adminRequestsGET(
        makeReq(SLUG_A, "/api/portal-admin/requests?status=ALL", "GET", { staffToken: staffTokenA })
      )
    ).json();
    assert.equal(
      staffReqAfter.requests.some((r: { id: string }) => r.id === orderAId),
      true
    );

    const delSubmittedRes = await portalOrderByIdDELETE(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "DELETE", { clientToken: clientTokenA }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(delSubmittedRes.status, 409);

    // Idempotent POST /api/portal/submissions replay creates only 1 record
    const idemKey = `p3-sub-idem-${TEST_TAG}`;
    const firstOrderRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        headers: { "x-idempotency-key": idemKey },
        body: {
          submissionType: "catalog_order",
          mode: "SUBMIT",
          fulfillmentPreference: "branch_pickup",
          lines: [{ inventoryItemId: itemIdA, unitCode: "CARTON", saleMode: "BULK", qty: 2 }],
        },
      })
    );
    assert.equal(firstOrderRes.status, 201);
    const firstOrderJson = await firstOrderRes.json();
    orderA2Id = firstOrderJson.submission.id;

    const replayOrderRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        headers: { "x-idempotency-key": idemKey },
        body: {
          submissionType: "catalog_order",
          mode: "SUBMIT",
          fulfillmentPreference: "branch_pickup",
          lines: [{ inventoryItemId: itemIdA, unitCode: "CARTON", saleMode: "BULK", qty: 2 }],
        },
      })
    );
    assert.equal(replayOrderRes.status, 201);
    assert.equal(replayOrderRes.headers.get("x-idempotency-hit"), "true");
    const replayOrderJson = await replayOrderRes.json();
    assert.equal(replayOrderJson.submission.id, orderA2Id);
  });

  it("4. validates client_goods_registration and enforces strict sibling client isolation (404) & field stripping", async () => {
    const missingAddrRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        body: {
          submissionType: "client_goods_registration",
          mode: "SUBMIT",
          fulfillmentPreference: "delivery",
          lines: [{ itemTitle: "دقيق قمح خاص", unitLabel: "شوال 50 كجم", requestedQty: 10 }],
        },
      })
    );
    assert.equal(missingAddrRes.status, 400);
    assert.equal((await missingAddrRes.json()).code, "MISSING_DELIVERY_ADDRESS");

    const pastDateRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        body: {
          submissionType: "client_goods_registration",
          mode: "SUBMIT",
          fulfillmentPreference: "branch_pickup",
          requestedDeliveryDate: pastYmd(2),
          lines: [{ itemTitle: "دقيق قمح خاص", unitLabel: "شوال 50 كجم", requestedQty: 10 }],
        },
      })
    );
    assert.equal(pastDateRes.status, 400);
    assert.equal((await pastDateRes.json()).code, "PAST_DELIVERY_DATE");

    const regGoodsRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        body: {
          submissionType: "client_goods_registration",
          mode: "SUBMIT",
          fulfillmentPreference: "delivery",
          deliveryAddress: "عدن - المنصورة",
          requestedDeliveryDate: futureYmd(4),
          lines: [
            {
              itemTitle: "معجون طماطم معلب خاص",
              unitLabel: "كرتون 24 علبة",
              multiplierToBase: 24,
              requestedQty: 15,
              proposedUnitPrice: 9500,
            },
          ],
        },
      })
    );
    assert.equal(regGoodsRes.status, 201);
    const regGoodsJson = await regGoodsRes.json();
    assert.match(regGoodsJson.submission.requestNumber, /^CGR-/);
    assert.equal(regGoodsJson.submission.submissionType, "client_goods_registration");
    assert.equal(regGoodsJson.submission.lines[0].baseQty, 360);

    // Sibling clientB on same TENANT_A cannot read/mutate/thread/return clientA's order
    const getByB = await portalOrderByIdGET(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "GET", { clientToken: clientTokenB }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(getByB.status, 404);

    const patchByB = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "PATCH", {
        clientToken: clientTokenB,
        body: { action: "CANCEL" },
      }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(patchByB.status, 404);

    const threadGetByB = await portalThreadsGET(
      makeReq(SLUG_A, `/api/portal/threads?requestId=${orderAId}`, "GET", { clientToken: clientTokenB })
    );
    assert.equal(threadGetByB.status, 404);

    const threadPostByB = await portalThreadsPOST(
      makeReq(SLUG_A, "/api/portal/threads", "POST", {
        clientToken: clientTokenB,
        body: { requestId: orderAId, body: "رسالة متطفلة" },
      })
    );
    assert.equal(threadPostByB.status, 404);

    const retPostByB = await portalReturnsPOST(
      makeReq(SLUG_A, "/api/portal/returns", "POST", {
        clientToken: clientTokenB,
        body: {
          requestId: orderAId,
          requestKind: "BILLING_DEDUCTION",
          settlementPreference: "billing_deduction",
          reasonCode: "COMMERCIAL_AGREEMENT",
          requestedAmount: 100,
        },
      })
    );
    assert.equal(retPostByB.status, 404);

    // Verify serializePortalSubmission strips internal staff/GL fields
    const detailA = await (
      await portalOrderByIdGET(
        makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "GET", { clientToken: clientTokenA }),
        { params: Promise.resolve({ id: orderAId }) }
      )
    ).json();
    for (const hiddenKey of [
      "staffNotes",
      "approvedByUserId",
      "returnedByUserId",
      "linkedDraftId",
      "linkedSalesRecordId",
      "reservedSummary",
    ]) {
      assert.equal(hiddenKey in detailA.submission, false, `${hiddenKey} must be stripped from portal submission`);
    }
    assert.equal(typeof serializePortalSubmission, "function");
  });

  it("5. runs E2E contextual threads, attachment safety, staff inbox & OFFER_CARD accept/reject", async () => {
    // Unsafe http:// attachment blocked
    const badAttachRes = await portalThreadsPOST(
      makeReq(SLUG_A, "/api/portal/threads", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: orderAId,
          body: "مرفق غير آمن",
          attachments: [{ name: "bad.jpg", url: "http://insecure.example/bad.jpg" }],
        },
      })
    );
    assert.equal(badAttachRes.status, 400);
    assert.equal((await badAttachRes.json()).code, "INVALID_ATTACHMENT");

    // Valid client message + safe https attachment
    const goodMsgRes = await portalThreadsPOST(
      makeReq(SLUG_A, "/api/portal/threads", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: orderAId,
          body: "هل يتوفر خصم إضافي إذا زدنا الكمية إلى 6 كراتين؟",
          attachments: [{ name: "po-ref.pdf", url: "https://trading-ye.online/uploads/po-ref.pdf" }],
        },
      })
    );
    assert.equal(goodMsgRes.status, 201);

    // Staff inbox reports unread client message, viewing marks read
    const inboxRes = await staffThreadsGET(
      makeReq(SLUG_A, "/api/portal-admin/threads", "GET", { staffToken: staffTokenA })
    );
    assert.equal(inboxRes.status, 200);
    const inboxJson = await inboxRes.json();
    const threadSummary = inboxJson.threads.find(
      (t: { requestId: string | null }) => t.requestId === orderAId
    );
    assert.ok(threadSummary && threadSummary.unreadFromClient >= 1);

    const staffViewThreadRes = await staffThreadsGET(
      makeReq(SLUG_A, `/api/portal-admin/threads?requestId=${orderAId}`, "GET", { staffToken: staffTokenA })
    );
    assert.equal(staffViewThreadRes.status, 200);

    // Staff posts structured OFFER_CARD
    const offerPostRes = await staffThreadsPOST(
      makeReq(SLUG_A, "/api/portal-admin/threads", "POST", {
        staffToken: staffTokenA,
        body: {
          body: "عرض معتمد لـ 6 كراتين بسعر 26000 للكرتون",
          requestId: orderAId,
          offer: {
            note: "عرض كمية خاصة ساري اليوم",
            lines: [{ lineId: orderALineId, proposedQty: 6, proposedUnitPrice: 26000 }],
          },
        },
      })
    );
    assert.equal(offerPostRes.status, 201);
    const offerPostJson = await offerPostRes.json();
    const offerMsgId = offerPostJson.message.id;
    assert.equal(offerPostJson.message.offerStatus, "PENDING");

    // Client unread badge reflects new staff offer
    const unreadRes = await portalThreadsGET(
      makeReq(SLUG_A, "/api/portal/threads?summary=1", "GET", { clientToken: clientTokenA })
    );
    assert.equal(unreadRes.status, 200);
    assert.ok((await unreadRes.json()).unreadTotal >= 1);

    // Client ACCEPTs offer -> updates order line qty, price, baseQty, totalEstimated & status
    const acceptRes = await portalThreadsPOST(
      makeReq(SLUG_A, "/api/portal/threads", "POST", {
        clientToken: clientTokenA,
        body: { action: "RESPOND_OFFER", messageId: offerMsgId, decision: "ACCEPT", note: "موافق" },
      })
    );
    assert.equal(acceptRes.status, 200);
    const acceptJson = await acceptRes.json();
    assert.equal(acceptJson.message.offerStatus, "ACCEPTED");
    assert.equal(acceptJson.submission.lifecycleStatus, "under_review");
    assert.equal(acceptJson.submission.lines[0].requestedQty, 6);
    assert.equal(acceptJson.submission.lines[0].unitPrice, 26000);
    assert.equal(acceptJson.submission.lines[0].baseQty, 72);
    assert.equal(acceptJson.submission.totalEstimated, 156000);

    // Duplicate response rejected with 409
    const dupOfferRes = await portalThreadsPOST(
      makeReq(SLUG_A, "/api/portal/threads", "POST", {
        clientToken: clientTokenA,
        body: { action: "RESPOND_OFFER", messageId: offerMsgId, decision: "REJECT" },
      })
    );
    assert.equal(dupOfferRes.status, 409);
    assert.equal((await dupOfferRes.json()).code, "OFFER_ALREADY_RESOLVED");
  });

  it("6. enforces lifecycle transition guards, cancellation gates & POD confirmation (full + partial)", async () => {
    // Disposable order cancelled by client before confirmation
    const cancelableRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        body: {
          submissionType: "catalog_order",
          mode: "SUBMIT",
          lines: [{ inventoryItemId: itemIdA, unitCode: "CARTON", saleMode: "BULK", qty: 2 }],
        },
      })
    );
    const cancelableId = (await cancelableRes.json()).submission.id;
    const cancelOk = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${cancelableId}`, "PATCH", {
        clientToken: clientTokenA,
        body: { action: "CANCEL", reason: "تغيير الكمية" },
      }),
      { params: Promise.resolve({ id: cancelableId }) }
    );
    assert.equal(cancelOk.status, 200);
    assert.equal((await cancelOk.json()).submission.lifecycleStatus, "cancelled");

    // Illegal lifecycle jump via advanceClientOrderLifecycleTx throws 409
    await runWithTenant(TENANT_A, async () => {
      await assert.rejects(
        () =>
          prisma.$transaction((tx) =>
            advanceClientOrderLifecycleTx(tx, {
              tenantSlug: SLUG_A,
              requestId: orderAId,
              to: "delivered",
              actorName: "مدير التوصيل",
            })
          ),
        (err: unknown) => err instanceof PortalTradeError && err.status === 409 && err.code === "INVALID_LIFECYCLE_TRANSITION"
      );

      await prisma.$transaction((tx) =>
        advanceClientOrderLifecycleTx(tx, {
          tenantSlug: SLUG_A,
          requestId: orderAId,
          to: "confirmed",
          actorName: "مسؤول المبيعات",
        })
      );
    });

    // Cancellation & early POD blocked once confirmed
    const cancelBlocked = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "PATCH", {
        clientToken: clientTokenA,
        body: { action: "CANCEL" },
      }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(cancelBlocked.status, 409);
    assert.equal((await cancelBlocked.json()).code, "CANCEL_NOT_ALLOWED");

    const podTooEarly = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "PATCH", {
        clientToken: clientTokenA,
        body: { action: "CONFIRM_POD", outcome: "RECEIVED_IN_FULL" },
      }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(podTooEarly.status, 409);
    assert.equal((await podTooEarly.json()).code, "POD_NOT_ELIGIBLE");

    // Advance orderA -> outbound_picking -> dispatched, and orderA2 -> dispatched
    await runWithTenant(TENANT_A, async () => {
      for (const next of ["outbound_picking", "dispatched"] as const) {
        await prisma.$transaction((tx) =>
          advanceClientOrderLifecycleTx(tx, {
            tenantSlug: SLUG_A,
            requestId: orderAId,
            to: next,
            actorName: "منسق الشحن",
          })
        );
      }
      for (const next of ["confirmed", "outbound_picking", "dispatched"] as const) {
        await prisma.$transaction((tx) =>
          advanceClientOrderLifecycleTx(tx, {
            tenantSlug: SLUG_A,
            requestId: orderA2Id,
            to: next,
            actorName: "منسق الشحن",
          })
        );
      }
    });

    // Full POD on orderA
    const podFullRes = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "PATCH", {
        clientToken: clientTokenA,
        body: { action: "CONFIRM_POD", outcome: "RECEIVED_IN_FULL", notes: "وصلت كاملة وبحالة ممتازة" },
      }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(podFullRes.status, 200);
    const podFullJson = await podFullRes.json();
    assert.equal(podFullJson.submission.lifecycleStatus, "delivered");
    assert.equal(podFullJson.submission.lines[0].deliveredQty, 6);
    assert.ok(podFullJson.submission.podConfirmedAt);

    // Duplicate POD rejected
    const podDupRes = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${orderAId}`, "PATCH", {
        clientToken: clientTokenA,
        body: { action: "CONFIRM_POD", outcome: "RECEIVED_IN_FULL" },
      }),
      { params: Promise.resolve({ id: orderAId }) }
    );
    assert.equal(podDupRes.status, 409);
    assert.equal((await podDupRes.json()).code, "POD_ALREADY_CONFIRMED");

    // Partial POD on orderA2
    const detailA2 = await (
      await portalOrderByIdGET(
        makeReq(SLUG_A, `/api/portal/orders/${orderA2Id}`, "GET", { clientToken: clientTokenA }),
        { params: Promise.resolve({ id: orderA2Id }) }
      )
    ).json();
    const podPartialRes = await portalOrderByIdPATCH(
      makeReq(SLUG_A, `/api/portal/orders/${orderA2Id}`, "PATCH", {
        clientToken: clientTokenA,
        body: {
          action: "CONFIRM_POD",
          outcome: "RECEIVED_PARTIAL",
          notes: "استلام كرتون واحد فقط عند البوابة",
          deliveredLines: [{ lineId: detailA2.submission.lines[0].id, deliveredQty: 1 }],
        },
      }),
      { params: Promise.resolve({ id: orderA2Id }) }
    );
    assert.equal(podPartialRes.status, 200);
    const podPartialJson = await podPartialRes.json();
    assert.equal(podPartialJson.submission.lifecycleStatus, "partially_delivered");
    assert.equal(podPartialJson.submission.lines[0].deliveredQty, 1);
  });

  it("7. validates returns & billing-deduction requests, exposes staff intake queue & aggregates statement", async () => {
    // Create an undelivered order to test eligibility gate
    const freshOrderRes = await portalSubmissionsPOST(
      makeReq(SLUG_A, "/api/portal/submissions", "POST", {
        clientToken: clientTokenA,
        body: {
          submissionType: "catalog_order",
          mode: "SUBMIT",
          lines: [{ inventoryItemId: itemIdA, unitCode: "CARTON", saleMode: "BULK", qty: 2 }],
        },
      })
    );
    const undeliveredId = (await freshOrderRes.json()).submission.id;

    const ineligibleRet = await portalReturnsPOST(
      makeReq(SLUG_A, "/api/portal/returns", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: undeliveredId,
          requestKind: "RETURN",
          settlementPreference: "billing_deduction",
          reasonCode: "DAMAGED_IN_TRANSIT",
          lines: [{ lineId: "x", qty: 1 }],
        },
      })
    );
    assert.equal(ineligibleRet.status, 409);
    assert.equal((await ineligibleRet.json()).code, "RETURN_NOT_ELIGIBLE");

    // Validation checks on delivered orderA (delivered = 6 cartons = 72 base units, unitPrice = 26000, total = 156000)
    const missingNoteRes = await portalReturnsPOST(
      makeReq(SLUG_A, "/api/portal/returns", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: orderAId,
          requestKind: "BILLING_DEDUCTION",
          settlementPreference: "billing_deduction",
          reasonCode: "OTHER",
          requestedAmount: 1000,
        },
      })
    );
    assert.equal(missingNoteRes.status, 400);
    assert.equal((await missingNoteRes.json()).code, "REASON_NOTE_REQUIRED");

    const invalidSettleRes = await portalReturnsPOST(
      makeReq(SLUG_A, "/api/portal/returns", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: orderAId,
          requestKind: "BILLING_DEDUCTION",
          settlementPreference: "replacement",
          reasonCode: "COMMERCIAL_AGREEMENT",
          requestedAmount: 1000,
        },
      })
    );
    assert.equal(invalidSettleRes.status, 400);
    assert.equal((await invalidSettleRes.json()).code, "INVALID_SETTLEMENT");

    const exceedDeliveredRes = await portalReturnsPOST(
      makeReq(SLUG_A, "/api/portal/returns", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: orderAId,
          requestKind: "RETURN",
          settlementPreference: "replacement",
          reasonCode: "DAMAGED_IN_TRANSIT",
          lines: [{ lineId: orderALineId, qty: 7 }],
        },
      })
    );
    assert.equal(exceedDeliveredRes.status, 422);
    assert.equal((await exceedDeliveredRes.json()).code, "RETURN_QTY_EXCEEDS_DELIVERED");

    // Valid compound RETURN: 1 carton (12) + 2 base units (2) = 14 base units
    const retOkRes = await portalReturnsPOST(
      makeReq(SLUG_A, "/api/portal/returns", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: orderAId,
          requestKind: "RETURN",
          settlementPreference: "billing_deduction",
          reasonCode: "DAMAGED_IN_TRANSIT",
          reasonNote: "عبوتان مثقوبتان وكرتون مبلل",
          attachments: [{ name: "damage.jpg", url: "/uploads/damage.jpg" }],
          lines: [
            {
              lineId: orderALineId,
              components: [
                { qty: 1, multiplierToBase: 12, label: "كرتون" },
                { qty: 2, multiplierToBase: 1, label: "حبة" },
              ],
            },
          ],
        },
      })
    );
    assert.equal(retOkRes.status, 201);
    const retOkJson = await retOkRes.json();
    assert.match(retOkJson.returnRequest.returnNumber, /^RMA-/);
    assert.equal(retOkJson.returnRequest.lines[0].returnBaseQty, 14);
    assert.ok(retOkJson.returnRequest.totalRequested > 0);

    // Valid BILLING_DEDUCTION on orderA2 (total 55200) -> 5000 ok, then 55000 exceeds remaining
    const dedOkRes = await portalReturnsPOST(
      makeReq(SLUG_A, "/api/portal/returns", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: orderA2Id,
          requestKind: "BILLING_DEDUCTION",
          settlementPreference: "billing_deduction",
          reasonCode: "COMMERCIAL_AGREEMENT",
          requestedAmount: 5000,
        },
      })
    );
    assert.equal(dedOkRes.status, 201);
    returnIdToCancel = (await dedOkRes.json()).returnRequest.id;

    const dedExceedRes = await portalReturnsPOST(
      makeReq(SLUG_A, "/api/portal/returns", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: orderA2Id,
          requestKind: "BILLING_DEDUCTION",
          settlementPreference: "billing_deduction",
          reasonCode: "COMMERCIAL_AGREEMENT",
          requestedAmount: 55000,
        },
      })
    );
    assert.equal(dedExceedRes.status, 422);
    assert.equal((await dedExceedRes.json()).code, "DEDUCTION_EXCEEDS_ORDER_TOTAL");

    // Staff return intake queue lists both records with client details
    const staffRetRes = await staffReturnsGET(
      makeReq(SLUG_A, "/api/portal-admin/returns?status=ALL", "GET", { staffToken: staffTokenA })
    );
    assert.equal(staffRetRes.status, 200);
    const staffRetJson = await staffRetRes.json();
    assert.ok(staffRetJson.returns.length >= 2);
    assert.ok(staffRetJson.returns[0].client?.phone);

    // Cancel SUBMITTED billing deduction
    const cancelRetRes = await portalReturnsPATCH(
      makeReq(SLUG_A, "/api/portal/returns", "PATCH", {
        clientToken: clientTokenA,
        body: { action: "CANCEL", returnId: returnIdToCancel },
      })
    );
    assert.equal(cancelRetRes.status, 200);
    assert.equal((await cancelRetRes.json()).returnRequest.status, "CANCELLED");

    // Client portal statement aggregates lifecycle counts & pending returns with zero leaked fields
    const stmtRes = await portalStatementGET(
      makeReq(SLUG_A, "/api/portal/statement", "GET", { clientToken: clientTokenA })
    );
    assert.equal(stmtRes.status, 200);
    const stmtJson = await stmtRes.json();
    assert.equal(stmtJson.success, true);
    assert.equal(findForbiddenKeys(stmtJson).length, 0);
    assert.ok(stmtJson.ordersLifecycleCounts.delivered >= 1);
    assert.ok(stmtJson.ordersLifecycleCounts.partially_delivered >= 1);
    assert.ok(stmtJson.ordersLifecycleCounts.cancelled >= 1);
    assert.equal(stmtJson.returnsSummary.pending, 1);
  });
});
