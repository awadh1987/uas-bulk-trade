import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { assertNotProdDatabaseInTest, isAllowedTestDatabaseName } from "../src/lib/testDbGuard";
import { sortLotsForFefoPick } from "../src/lib/multiUnitInventoryEngine";
import { POST as conciergeTtsPOST } from "../src/app/api/ai/concierge-tts/route";
import { POST as conciergeChatPOST } from "../src/app/api/ai/concierge-chat/route";
import { GET as publicTenantGET } from "../src/app/api/public/tenant/route";
import { GET as seatsGET } from "../src/app/api/licensing/seats/route";
import { prisma } from "../src/lib/prisma";
import {
  postJournalEntry,
  reverseJournalEntry,
  postVendorBill,
} from "../src/lib/accounting/ledgerService";
import {
  ensure6GenerationCoaHierarchy,
  createCostCenter,
} from "../src/lib/accountingCoreEngine";
import {
  createInboundPurchaseOrder,
  transitionPoWorkflow,
  postGoodsReceipt,
} from "../src/lib/ops/core2OpsService";
import { ensureCommercialTenantDefaults } from "../src/lib/tenant/commercialBootstrapDefaults";
import { resolveThreadAttachmentsDir } from "../src/lib/clientPortal/threadAttachmentStorage";
import { resolveTenantReceiptsDir } from "../src/lib/clientPortal/receiptStorage";
import { resolvePublicAvatarsDir } from "../src/lib/avatarAssets";

describe("Wave 0 + Wave 1 Security, Storage, Inventory & Accounting Hotfixes", () => {
  it("enforces strict allowlist in testDbGuard (blocks alqtamy and all co-hosted DBs)", () => {
    assert.equal(isAllowedTestDatabaseName("ephem_ty_test_demo"), true);
    assert.equal(isAllowedTestDatabaseName("uas_unit_test_nodb"), true);
    assert.equal(isAllowedTestDatabaseName("trading_ye_alqtamy"), false);
    assert.equal(isAllowedTestDatabaseName("trading_ye_newtenant"), false);
    assert.equal(isAllowedTestDatabaseName("spareparts_ye"), false);
    assert.equal(isAllowedTestDatabaseName("eemp_db"), false);
    assert.equal(isAllowedTestDatabaseName("trucker_prod"), false);

    assert.throws(
      () => assertNotProdDatabaseInTest("postgresql://u:p@127.0.0.1:5432/trading_ye_alqtamy"),
      /PROD_DB_GUARD_VIOLATION/
    );
    assert.throws(
      () => assertNotProdDatabaseInTest("postgresql://u:p@127.0.0.1:5432/spareparts_ye"),
      /PROD_DB_GUARD_VIOLATION/
    );
    assert.doesNotThrow(() =>
      assertNotProdDatabaseInTest("postgresql://u:p@127.0.0.1:5432/ephem_ty_test_ok")
    );
  });

  it("resolves canonical storage directories without data/data or data/public nesting", () => {
    const prev = process.env.UAS_DATA_DIR;
    try {
      process.env.UAS_DATA_DIR = "/var/www/trading-ye/data";
      const threadDir = resolveThreadAttachmentsDir("alnsyry").replace(/\\/g, "/");
      const receiptDir = resolveTenantReceiptsDir("alnsyry").replace(/\\/g, "/");
      const avatarDir = resolvePublicAvatarsDir("default").replace(/\\/g, "/");

      assert.ok(threadDir.endsWith("/data/portal-thread-attachments/alnsyry"), threadDir);
      assert.ok(!threadDir.includes("/data/data/"), threadDir);
      assert.ok(receiptDir.endsWith("/data/uploads/alnsyry/receipts"), receiptDir);
      assert.ok(!receiptDir.includes("/data/data/"), receiptDir);
      assert.ok(avatarDir.endsWith("/public/uploads/avatars/default"), avatarDir);
      assert.ok(!avatarDir.includes("/data/public/"), avatarDir);
    } finally {
      if (prev === undefined) delete process.env.UAS_DATA_DIR;
      else process.env.UAS_DATA_DIR = prev;
    }
  });

  it("blocks unauthenticated concierge-tts, anonymous concierge-chat uploads, unauthenticated seats GET, and public clientCards", async () => {
    const ttsReq = new NextRequest("https://trading-ye.online/api/ai/concierge-tts", {
      method: "POST",
      headers: { host: "trading-ye.online", "content-type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    });
    const ttsRes = await conciergeTtsPOST(ttsReq);
    assert.equal(ttsRes.status, 401);

    const chatAttReq = new NextRequest("https://trading-ye.online/api/ai/concierge-chat", {
      method: "POST",
      headers: { host: "trading-ye.online", "content-type": "application/json" },
      body: JSON.stringify({
        message: "analyze this",
        attachments: [{ dataUrl: "data:image/png;base64,iVBORw0KGgo=" }],
      }),
    });
    const chatAttRes = await conciergeChatPOST(chatAttReq);
    assert.equal(chatAttRes.status, 401);

    const pubReq = new NextRequest("https://trading-ye.online/api/public/tenant", {
      headers: { host: "trading-ye.online" },
    });
    const pubRes = await publicTenantGET(pubReq);
    assert.equal(pubRes.status, 200);
    const pubJson = (await pubRes.json()) as { clientCards?: unknown[] };
    assert.deepEqual(pubJson.clientCards, []);

    const seatsReq = new NextRequest("https://trading-ye.online/api/licensing/seats", {
      headers: { host: "trading-ye.online" },
    });
    const seatsRes = await seatsGET(seatsReq);
    assert.ok(seatsRes.status === 401 || seatsRes.status === 403, `Expected 401/403, got ${seatsRes.status}`);
  });

  it("excludes EXPIRED lots by default from sortLotsForFefoPick", () => {
    const ref = new Date("2026-12-22T00:00:00.000Z");
    const picked = sortLotsForFefoPick(
      [
        { id: "expired-1", expiresAt: "2026-10-01", receivedDate: new Date("2026-01-01") },
        { id: "fresh-2", expiresAt: "2027-06-01", receivedDate: new Date("2026-02-01") },
        { id: "fresh-1", expiresAt: "2027-02-01", receivedDate: new Date("2026-03-01") },
      ],
      { referenceDate: ref }
    );
    assert.deepEqual(
      picked.map((l) => l.id),
      ["fresh-1", "fresh-2"]
    );
  });

  it("preserves null line costCenterId on reverseJournalEntry for mixed entries", async () => {
    await ensureCommercialTenantDefaults(undefined, { tenantSlug: "default", reconcileCatalog: false });
    await ensure6GenerationCoaHierarchy(prisma);

    const cc = await createCostCenter({
      code: `CC-W1-${Date.now().toString().slice(-4)}`,
      nameAr: "مركز تكلفة اختبار عكس",
      centerType: "OTHER",
    });

    const cashAcc = await prisma.account.findFirstOrThrow({ where: { code: "111101" } });
    const revAcc = await prisma.account.findFirstOrThrow({ where: { code: "411101" } });

    const orig = await postJournalEntry({
      date: new Date("2026-12-20T00:00:00.000Z"),
      narrationAr: "قيد مختلط مركز تكلفة",
      sourceType: "MANUAL",
      preserveExactLineCostCenters: true,
      skipApprovalCheck: true,
      lines: [
        { accountId: cashAcc.id, debit: 500, costCenterId: cc.id },
        { accountId: revAcc.id, credit: 500, costCenterId: null },
      ],
    });

    const rev = await reverseJournalEntry({
      journalEntryId: orig.id,
      reason: "اختبار الحفاظ على null",
    });

    const revLines = await prisma.journalEntryLine.findMany({
      where: { journalEntryId: rev.id },
    });
    const revCash = revLines.find((l) => l.accountId === cashAcc.id);
    const revSales = revLines.find((l) => l.accountId === revAcc.id);
    assert.equal(revCash?.costCenterId, cc.id);
    assert.equal(revSales?.costCenterId, null);
  });

  it("supports multi-chunk partial GRN, blocks over-receipt, and clears 215101 via PPV", async () => {
    await ensureCommercialTenantDefaults(undefined, { tenantSlug: "default", reconcileCatalog: false });
    await ensure6GenerationCoaHierarchy(prisma);

    const wh = await prisma.warehouse.findFirstOrThrow({ where: { code: "WH-MAIN" } });
    const uom = await prisma.unitOfMeasure.findFirstOrThrow({ where: { code: "PIECE" } });
    const cat = await prisma.itemCategory.findFirstOrThrow();
    const vendorAcc = await prisma.account.findFirstOrThrow({ where: { code: "211101" } });
    const vendor = await prisma.vendor.create({
      data: {
        tenantSlug: "default",
        code: `VND-W1-${Date.now().toString().slice(-4)}`,
        nameAr: "مورد اختبار جزئي",
        phone: "777123456",
        accountId: vendorAcc.id,
      },
    });
    const item = await prisma.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `SKU-W1-${Date.now().toString().slice(-5)}`,
        nameAr: "صنف اختبار استلام جزئي",
        nameEn: "Wave1 Partial GRN Item",
        categoryId: cat.id,
        baseUnitId: uom.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 100,
        wholesalePrice: 120,
        retailPrice: 130,
        sectorType: "COMMERCIAL",
      },
    });

    const actor = {
      userId: null,
      userRole: "SUPER_ADMIN",
      userDisplay: "Wave1 Tester",
      tenantSlug: "default",
    };

    const poRes = await createInboundPurchaseOrder(actor, {
      vendorId: vendor.id,
      warehouseId: wh.id,
      currency: "YER",
      items: [{ itemId: item.id, description: item.nameAr, quantity: 10, unitPrice: 100 }],
    });
    await transitionPoWorkflow(actor, { purchaseOrderId: poRes.purchaseOrder.id, action: "SEND_PO" });

    // Partial GRN #1: 4 of 10 -> PO stays grn_receiving
    await postGoodsReceipt(actor, {
      purchaseOrderId: poRes.purchaseOrder.id,
      warehouseId: wh.id,
      items: [{ poItemId: poRes.purchaseOrder.items[0].id, itemId: item.id, quantity: 4, unitCost: 100 }],
    });
    const poAfterFirst = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poRes.purchaseOrder.id } });
    assert.equal(poAfterFirst.workflowStatus, "grn_receiving");

    // Over-receipt attempt: +7 (total 11 > 10) -> rejected 422 GRN_OVER_RECEIPT
    await assert.rejects(
      () =>
        postGoodsReceipt(actor, {
          purchaseOrderId: poRes.purchaseOrder.id,
          warehouseId: wh.id,
          items: [{ poItemId: poRes.purchaseOrder.items[0].id, itemId: item.id, quantity: 7, unitCost: 100 }],
        }),
      /GRN_OVER_RECEIPT/
    );

    // Partial GRN #2: remaining 6 of 10 -> PO moves to grn_posted
    await postGoodsReceipt(actor, {
      purchaseOrderId: poRes.purchaseOrder.id,
      warehouseId: wh.id,
      items: [{ poItemId: poRes.purchaseOrder.items[0].id, itemId: item.id, quantity: 6, unitCost: 100 }],
    });
    const poAfterSecond = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poRes.purchaseOrder.id } });
    assert.equal(poAfterSecond.workflowStatus, "grn_posted");

    // VendorBill with 5 YER price variance (1005 vs 1000 accrued) -> clears 215101 for 1000 & posts 5 to PPV
    const billRes = await postVendorBill({
      vendorId: vendor.id,
      projectId: poRes.purchaseOrder.projectId,
      purchaseOrderId: poRes.purchaseOrder.id,
      totalAmount: 1005,
      currency: "YER",
      isInventory: true,
      overrideThreeWayMatch: true,
      skipApprovalCheck: true,
    });
    const billLines = await prisma.journalEntryLine.findMany({
      where: { journalEntryId: billRes.journalEntry!.id },
      include: { account: { select: { code: true } } },
    });
    const clearingLine = billLines.find((l) => l.account.code === "215101");
    const ppvLine = billLines.find((l) => l.account.code === "512201");
    assert.equal(Number(clearingLine?.debit || 0), 1000);
    assert.equal(Number(ppvLine?.debit || 0), 5);
  });
});
