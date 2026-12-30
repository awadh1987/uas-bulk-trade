import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma, runWithTenant } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  invalidateTenantRegistryCache,
  updateTenantMetadata,
  upsertTenantInCentralDb,
} from "../src/lib/tenant/tenantRegistry";
import { POST as registerBuyerRoute } from "../src/app/api/marketplace/auth/register/route";
import { GET as getMarketplaceMeRoute } from "../src/app/api/marketplace/me/route";
import { POST as splitCheckoutRoute } from "../src/app/api/marketplace/checkout/route";
import {
  createB2bMarketplaceOrder,
  listB2bOutgoingOrders,
} from "../src/lib/marketplace/b2bMarketplaceService";

async function provisionSellerTenant(params: {
  slug: string;
  nameAr: string;
  nameEn: string;
  sku: string;
  titleAr: string;
  unitPrice: number;
}): Promise<{ itemId: string; boardItemId: string }> {
  ensureTenantRegistered(params.slug, params.nameAr, {
    slug: params.slug,
    nameAr: params.nameAr,
    nameEn: params.nameEn,
    isolationMode: "SCHEMA",
  });
  const updated = updateTenantMetadata(params.slug, {
    status: "ACTIVE",
    showOnHomepage: true,
    sector: "GENERAL_TRADING",
    brandColor: "#059669",
    logoUrl: "/uas-logo.png",
  });
  if (updated) {
    await upsertTenantInCentralDb(updated);
  }

  return runWithTenant(params.slug, async () => {
    await prisma.enterpriseProfile.upsert({
      where: { id: "default" },
      update: { legalNameAr: params.nameAr, legalNameEn: params.nameEn },
      create: { id: "default", legalNameAr: params.nameAr, legalNameEn: params.nameEn },
    });

    const uom = await prisma.unitOfMeasure.upsert({
      where: { code: "PIECE" },
      update: {},
      create: { code: "PIECE", nameAr: "حبة", nameEn: "Piece", isBaseDefault: true },
    });

    const cat = await prisma.itemCategory.upsert({
      where: { code: "GENERAL" },
      update: {},
      create: { code: "GENERAL", nameAr: "مواد غذائية", nameEn: "Food" },
    });

    const inv = await prisma.inventoryItem.create({
      data: {
        sku: params.sku,
        nameAr: params.titleAr,
        nameEn: params.titleAr,
        categoryId: cat.id,
        baseUnitId: uom.id,
        wholesalePrice: params.unitPrice,
        retailPrice: params.unitPrice + 100,
        isActive: true,
        status: "ACTIVE",
      },
    });

    const board = await prisma.portalCatalogBoardItem.create({
      data: {
        inventoryItemId: inv.id,
        sku: params.sku,
        titleAr: params.titleAr,
        titleEn: params.titleAr,
        categoryLabel: "مواد غذائية",
        sectorType: "COMMERCIAL",
        unitCode: "CARTON",
        unitLabel: "كرتون",
        bulkUnitLabel: "كرتون",
        unitPrice: params.unitPrice,
        partialUnitPrice: params.unitPrice,
        multiplierToBase: 1,
        currency: "YER",
        availabilityStatus: "AVAILABLE",
        isPublished: true,
        publishedAt: new Date(),
      },
    });

    return { itemId: inv.id, boardItemId: board.id };
  });
}

test("Phase M2: Multi-tenant split checkout creates independent per-tenant orders, auto-links accounts, and /api/marketplace/me tracks across tenants", async () => {
  const seller1 = await provisionSellerTenant({
    slug: "seller-one",
    nameAr: "تاجر الجملة الأول",
    nameEn: "Seller One Wholesale",
    sku: "S1-SUGAR-50",
    titleAr: "سكر أبيض 50 كجم",
    unitPrice: 18500,
  });

  const seller2 = await provisionSellerTenant({
    slug: "seller-two",
    nameAr: "تاجر الجملة الثاني",
    nameEn: "Seller Two Wholesale",
    sku: "S2-FLOUR-50",
    titleAr: "دقيق أبيض 50 كجم",
    unitPrice: 14000,
  });

  invalidateTenantRegistryCache();

  // 1. Register unified marketplace buyer
  const regReq = new NextRequest("https://trading-ye.online/api/marketplace/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "مشتري السوق الموحد",
      tradeName: "بقالة الأمل",
      phone: "771234567",
      email: "buyer.unified@example.com",
      password: "Password123!",
    }),
  });
  const regRes = await registerBuyerRoute(regReq);
  assert.equal(regRes.status, 201);
  const regJson = (await regRes.json()) as {
    success: boolean;
    token: string;
    buyer: { globalClientId: string };
  };
  assert.equal(regJson.success, true);
  assert.ok(regJson.token);

  // 2. Submit single unified cart with items from 2 different tenants
  const chkReq = new NextRequest("https://trading-ye.online/api/marketplace/checkout", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-uas-marketplace-token": regJson.token,
      "x-idempotency-key": "test-split-checkout-001",
    },
    body: JSON.stringify({
      fulfillmentPreference: "delivery",
      deliveryAddress: "صنعاء - شارع الستين",
      lines: [
        {
          tenantSlug: "seller-one",
          itemId: seller1.itemId,
          boardItemId: seller1.boardItemId,
          unitCode: "CARTON",
          quantity: 2,
        },
        {
          tenantSlug: "seller-two",
          itemId: seller2.itemId,
          boardItemId: seller2.boardItemId,
          unitCode: "CARTON",
          quantity: 3,
        },
      ],
    }),
  });
  const chkRes = await splitCheckoutRoute(chkReq);
  assert.equal(chkRes.status, 201);
  const chkJson = (await chkRes.json()) as {
    success: boolean;
    orderCount: number;
    orders: Array<{
      tenantSlug: string;
      requestId: string;
      referenceCode: string;
      clientAccountId: string;
      customerId: string | null;
      totalAmount: number;
    }>;
  };
  assert.equal(chkJson.success, true);
  assert.equal(chkJson.orderCount, 2);
  assert.deepEqual(
    chkJson.orders.map((o) => o.tenantSlug).sort(),
    ["seller-one", "seller-two"]
  );

  // Verify independent per-tenant ClientPortalAccount & ClientGoodsRequest inside each DB
  for (const ord of chkJson.orders) {
    assert.ok(ord.customerId, `Customer should be auto-created in ${ord.tenantSlug}`);
    await runWithTenant(ord.tenantSlug, async () => {
      const acc = await prisma.clientPortalAccount.findUnique({
        where: { id: ord.clientAccountId },
      });
      assert.ok(acc, `ClientPortalAccount missing in ${ord.tenantSlug}`);
      assert.equal(acc.globalClientId, regJson.buyer.globalClientId);

      const reqRow = await prisma.clientGoodsRequest.findUnique({
        where: { id: ord.requestId },
        include: { lines: true },
      });
      assert.ok(reqRow, `ClientGoodsRequest missing in ${ord.tenantSlug}`);
      assert.equal(reqRow.lines.length, 1);
    });
  }

  // 3. Verify GET /api/marketplace/me returns cross-tenant buyer dashboard grouped by tenant
  const meReq = new NextRequest("https://trading-ye.online/api/marketplace/me", {
    headers: { "x-uas-marketplace-token": regJson.token },
  });
  const meRes = await getMarketplaceMeRoute(meReq);
  assert.equal(meRes.status, 200);
  const meJson = (await meRes.json()) as {
    success: boolean;
    ordersByTenant: Array<{
      tenantSlug: string;
      portalUrl: string;
      requests: Array<{ id: string; requestNumber: string }>;
    }>;
  };
  assert.equal(meJson.success, true);
  assert.equal(meJson.ordersByTenant.length, 2);
  for (const grp of meJson.ordersByTenant) {
    assert.ok(grp.requests.length >= 1, `Expected requests for ${grp.tenantSlug}`);
    assert.ok(grp.portalUrl.includes("/client/portal"));
  }
});

test("Phase M2: Tenant-to-Tenant B2B Buyer Mode creates linked PO (po_sent) on buyer DB, ClientGoodsRequest on seller DB, and dual ImmutableAuditLog entries", async () => {
  // Provision buyer-corp tenant
  ensureTenantRegistered("buyer-corp", "مؤسسة المشتري التجارية", {
    slug: "buyer-corp",
    nameAr: "مؤسسة المشتري التجارية",
    nameEn: "Buyer Corp Trading",
    isolationMode: "SCHEMA",
  });
  const buyerMeta = updateTenantMetadata("buyer-corp", {
    status: "ACTIVE",
    showOnHomepage: true,
    sector: "GENERAL_TRADING",
  });
  if (buyerMeta) {
    await upsertTenantInCentralDb(buyerMeta);
  }
  await runWithTenant("buyer-corp", async () => {
    await prisma.enterpriseProfile.upsert({
      where: { id: "default" },
      update: { legalNameAr: "مؤسسة المشتري التجارية", legalNameEn: "Buyer Corp Trading" },
      create: { id: "default", legalNameAr: "مؤسسة المشتري التجارية", legalNameEn: "Buyer Corp Trading" },
    });
  });

  const sellerItem = await provisionSellerTenant({
    slug: "seller-b2b",
    nameAr: "وكالة التوريد الكبرى",
    nameEn: "Grand Supply Agency",
    sku: "B2B-OIL-20L",
    titleAr: "زيت طعام جالون 20 لتر",
    unitPrice: 25000,
  });

  invalidateTenantRegistryCache();

  const receipt = await createB2bMarketplaceOrder({
    buyerTenantSlug: "buyer-corp",
    sellerTenantSlug: "seller-b2b",
    actor: {
      userId: "usr-buyer-admin",
      userName: "مدير المشتريات",
      userRole: "ADMIN",
    },
    lines: [
      {
        itemId: sellerItem.itemId,
        boardItemId: sellerItem.boardItemId,
        unitCode: "CARTON",
        quantity: 4,
      },
    ],
    fulfillmentPreference: "delivery",
    deliveryAddress: "مستودع المشتري المركزي",
    notes: "طلب توريد مخزون أسبوعي",
  });

  assert.equal(receipt.buyerTenantSlug, "buyer-corp");
  assert.equal(receipt.sellerTenantSlug, "seller-b2b");
  assert.equal(receipt.grandTotal, 100000);
  assert.equal(receipt.b2bStatus, "RECEIVED_BY_SELLER");

  // Verify Buyer DB: Vendor (linkedTenantSlug), PurchaseOrder (po_sent + linkedClientRequestId), ImmutableAuditLog
  await runWithTenant("buyer-corp", async () => {
    const vendor = await prisma.vendor.findFirst({
      where: { linkedTenantSlug: "seller-b2b" },
    });
    assert.ok(vendor, "B2B Vendor must be auto-created on buyer tenant");

    const po = await prisma.purchaseOrder.findUnique({
      where: { id: receipt.purchaseOrderId },
      include: { items: true },
    });
    assert.ok(po, "PurchaseOrder must exist on buyer tenant");
    assert.equal(po.workflowStatus, "po_sent");
    assert.equal(po.status, "APPROVED");
    assert.equal(po.sourceTenantSlug, "seller-b2b");
    assert.equal(po.linkedClientRequestId, receipt.linkedClientRequestId);
    assert.equal(po.items.length, 1);

    const buyerAudit = await prisma.immutableAuditLog.findFirst({
      where: {
        actionType: "B2B_PURCHASE_ORDER_DISPATCHED",
        entityReference: `PurchaseOrder:${po.id}`,
      },
    });
    assert.ok(buyerAudit, "Buyer ImmutableAuditLog must be recorded");
  });

  // Verify Seller DB: B2B Customer + ClientPortalAccount + ClientGoodsRequest (buyerTenantSlug & buyerPurchaseOrderId) + ImmutableAuditLog
  await runWithTenant("seller-b2b", async () => {
    const reqRow = await prisma.clientGoodsRequest.findUnique({
      where: { id: receipt.linkedClientRequestId },
      include: { clientAccount: true, lines: true },
    });
    assert.ok(reqRow, "Linked ClientGoodsRequest must exist on seller tenant");
    assert.equal(reqRow.buyerTenantSlug, "buyer-corp");
    assert.equal(reqRow.buyerPurchaseOrderId, receipt.purchaseOrderId);
    assert.equal(reqRow.clientAccount.clientType, "B2B_TENANT");
    assert.equal(reqRow.lines.length, 1);

    const sellerAudit = await prisma.immutableAuditLog.findFirst({
      where: {
        actionType: "B2B_INCOMING_ORDER_CREATED",
        entityReference: `ClientGoodsRequest:${reqRow.id}`,
      },
    });
    assert.ok(sellerAudit, "Seller ImmutableAuditLog must be recorded");
  });

  // Verify GET outgoing B2B orders resolves live seller fulfillment status
  const outgoing = await listB2bOutgoingOrders("buyer-corp");
  assert.equal(outgoing.length, 1);
  assert.equal(outgoing[0].poNumber, receipt.poNumber);
  assert.equal(outgoing[0].sellerRequestNumber, receipt.sellerRequestNumber);
  assert.ok(outgoing[0].sellerLifecycleStatus);
});
