import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getBootstrapState } from "@/lib/serverBootstrap";
import { createCostCenter, ensure6GenerationCoaHierarchy } from "@/lib/accountingCoreEngine";
import { ensureCommercialTenantDefaults } from "@/lib/tenant/commercialBootstrapDefaults";
import { postJournalEntry } from "@/lib/accounting/ledgerService";
import { receiveStockBucketTx } from "@/lib/inventory/stockBucketEngine";
import { issueSessionToken, SESSION_COOKIE_NAME } from "@/lib/authSession";
import { GET as dashboardSummaryGET } from "@/app/api/ops/dashboard-summary/route";
import { assertNotProdDatabaseInTest, assertPostgresUrlInTest } from "@/lib/testDbGuard";

test("Stage 2 — Commercial Dashboard Summary API Wiring, RBAC, Stock Buckets & Cost Center P&L", async (t) => {
  assertNotProdDatabaseInTest();
  assertPostgresUrlInTest();
  await getBootstrapState();
  await ensure6GenerationCoaHierarchy();
  await ensureCommercialTenantDefaults(undefined, { reconcileCatalog: false });

  const adminUser = await prisma.user.findFirstOrThrow({
    where: { role: { in: ["SUPER_ADMIN", "CHIEF_ACCOUNTANT"] } },
    orderBy: { createdAt: "asc" },
  });

  const token = issueSessionToken({
    userId: adminUser.id,
    userRole: adminUser.role,
    tenantId: "default",
    userDisplay: "System Admin",
  });

  const makeReq = (qs = "", withAuth = true) =>
    new NextRequest(`http://localhost:3010/api/ops/dashboard-summary${qs ? `?${qs}` : ""}`, {
      method: "GET",
      headers: withAuth ? { cookie: `${SESSION_COOKIE_NAME}=${token}` } : {},
    });

  await t.test("1. Rejects unauthenticated access with 401", async () => {
    const res = await dashboardSummaryGET(makeReq("", false));
    assert.equal(res.status, 401);
  });

  await t.test("2. Aggregates live StockBalance, CostCenter P&L (excl YEAR_END_CLOSING), Treasury & Hygiene", async () => {
    const uom = await prisma.unitOfMeasure.findFirstOrThrow({ orderBy: { createdAt: "asc" } });
    const wh = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true } });
    const cc = await createCostCenter({ nameAr: "مركز مبيعات اللوحة", centerType: "BRANCH" });

    const item = await prisma.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `S2-DASH-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        nameAr: "صنف اختبار لوحة التحكم",
        nameEn: "Dashboard Test Item",
        baseUnitId: uom.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 100,
        wholesalePrice: 150,
        retailPrice: 180,
      },
    });

    await prisma.$transaction(async (tx) => {
      await receiveStockBucketTx(tx, {
        tenantSlug: "default",
        itemId: item.id,
        warehouseId: wh.id,
        qtyBase: 40,
        unitCostBase: 100,
        actor: { userId: adminUser.id, userRole: adminUser.role, userDisplay: "System Admin" },
      });
    });

    // Post operational revenue + expense on cc AND a YEAR_END_CLOSING entry that MUST be excluded
    await postJournalEntry({
      date: new Date(),
      reference: `S2-REV-${Date.now()}`,
      narrationAr: "إيراد تجاري اختباري للوحة التحكم",
      sourceType: "MANUAL",
      createdById: adminUser.id,
      skipApprovalCheck: true,
      lines: [
        { accountCode: "111101", debit: 25000 },
        { accountCode: "411101", credit: 25000, costCenterId: cc.id },
      ],
    });
    await postJournalEntry({
      date: new Date(),
      reference: `S2-CLOSE-${Date.now()}`,
      narrationAr: "قيد إقفال سنوي يجب استبعاده من لوحة التحكم",
      sourceType: "YEAR_END_CLOSING",
      entryType: "YEAR_END_CLOSING",
      createdById: adminUser.id,
      skipApprovalCheck: true,
      lines: [
        { accountCode: "411101", debit: 25000, costCenterId: cc.id },
        { accountCode: "313101", credit: 25000, costCenterId: cc.id },
      ],
    });

    const res = await dashboardSummaryGET(
      makeReq(`warehouseId=${encodeURIComponent(wh.id)}&costCenterId=${encodeURIComponent(cc.id)}`)
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      success: boolean;
      catalogAndStock: { totalOnHandBase: number; totalAvailableBase: number; totalInventoryValueBase: number };
      accountingAndTreasury: {
        glBalanced: boolean;
        hygieneOk: boolean;
        legacyAgriAccountsCount: number;
        invalidControlAccountsCount: number;
        costCenterPnl: { totalRevenue: number; netProfitOrLoss: number };
      };
    };

    assert.equal(body.success, true);
    assert.ok(body.catalogAndStock.totalOnHandBase >= 40);
    assert.ok(body.catalogAndStock.totalAvailableBase >= 40);
    assert.ok(body.catalogAndStock.totalInventoryValueBase >= 4000);
    assert.equal(body.accountingAndTreasury.glBalanced, true);
    assert.equal(body.accountingAndTreasury.hygieneOk, true);
    assert.equal(body.accountingAndTreasury.legacyAgriAccountsCount, 0);
    assert.equal(body.accountingAndTreasury.invalidControlAccountsCount, 0);
    assert.equal(body.accountingAndTreasury.costCenterPnl.totalRevenue, 25000);
    assert.equal(body.accountingAndTreasury.costCenterPnl.netProfitOrLoss, 25000);
  });
});
