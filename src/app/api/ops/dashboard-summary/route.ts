import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { costCenterProfitAndLoss } from "@/lib/accountingCoreEngine";
import { runCommercialHygieneCheck } from "@/lib/commercialHygieneCheck";
import { evaluateExpiryStatus } from "@/lib/multiUnitInventoryEngine";
import { buildTenantSlugVariants } from "@/lib/whatsapp/outboxService";
import { dAdd, dMul, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

export const dynamic = "force-dynamic";

type DashboardPeriodKey = "ALL" | "TODAY" | "7D" | "30D" | "THIS_MONTH" | "THIS_YEAR";

function resolvePeriodRange(
  rawPeriod: string | null,
  rawFrom: string | null,
  rawTo: string | null
): { period: DashboardPeriodKey; fromDate: Date | null; toDate: Date | null } {
  const now = new Date();
  if (rawFrom || rawTo) {
    const f = rawFrom ? new Date(rawFrom) : null;
    const t = rawTo ? new Date(rawTo) : null;
    if (t && rawTo && rawTo.length <= 10) t.setUTCHours(23, 59, 59, 999);
    return {
      period: "ALL",
      fromDate: f && Number.isFinite(f.getTime()) ? f : null,
      toDate: t && Number.isFinite(t.getTime()) ? t : null,
    };
  }
  const p = String(rawPeriod || "ALL").trim().toUpperCase() as DashboardPeriodKey;
  if (p === "TODAY") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
    return { period: "TODAY", fromDate: start, toDate: now };
  }
  if (p === "7D") {
    return { period: "7D", fromDate: new Date(now.getTime() - 7 * 86_400_000), toDate: now };
  }
  if (p === "30D") {
    return { period: "30D", fromDate: new Date(now.getTime() - 30 * 86_400_000), toDate: now };
  }
  if (p === "THIS_MONTH") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
    return { period: "THIS_MONTH", fromDate: start, toDate: now };
  }
  if (p === "THIS_YEAR") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1, 0, 0, 0));
    return { period: "THIS_YEAR", fromDate: start, toDate: now };
  }
  return { period: "ALL", fromDate: null, toDate: null };
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "dashboard", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const slugVariants = buildTenantSlugVariants(tenantSlug);
    const { searchParams } = new URL(req.url);

    const rawWarehouseId = (searchParams.get("warehouseId") || "ALL").trim();
    const warehouseId = rawWarehouseId && rawWarehouseId !== "ALL" ? rawWarehouseId : null;
    const rawCostCenterId = (searchParams.get("costCenterId") || "ALL").trim();
    const costCenterId = rawCostCenterId && rawCostCenterId !== "ALL" ? rawCostCenterId : null;
    const rawImportBatchId = (searchParams.get("importBatchId") || "ALL").trim();
    const importBatchId = rawImportBatchId && rawImportBatchId !== "ALL" ? rawImportBatchId : null;

    const { period, fromDate, toDate } = resolvePeriodRange(
      searchParams.get("period"),
      searchParams.get("fromDate"),
      searchParams.get("toDate")
    );

    const dateWhere =
      fromDate || toDate
        ? {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDate ? { lte: toDate } : {}),
        }
        : undefined;

    // Resolve optional importBatchId SKU/item scope
    let batchItemIds: string[] | null = null;
    if (importBatchId) {
      const batchRow = await prisma.catalogImportBatch.findFirst({
        where: { id: importBatchId, tenantSlug: { in: slugVariants } },
        select: { summaryJson: true },
      });
      if (batchRow) {
        try {
          const parsed = JSON.parse(batchRow.summaryJson || "{}") as {
            committedItemIds?: string[];
            createdItemIds?: string[];
          };
          const ids = [
            ...(Array.isArray(parsed.committedItemIds) ? parsed.committedItemIds : []),
            ...(Array.isArray(parsed.createdItemIds) ? parsed.createdItemIds : []),
          ].filter(Boolean);
          if (ids.length > 0) batchItemIds = Array.from(new Set(ids));
        } catch {
          batchItemIds = null;
        }
      }
    }

    const [
      warehouses,
      costCenters,
      importBatches,
      settingsRow,
      lockedPeriodsCount,
      totalActiveSkusCount,
      activeItems,
      publishedPortalSkus,
      stockBalances,
      activeLots,
      purchaseOrderGroups,
      postedGrnAgg,
      outboundOrderGroups,
      dispatchTripGroups,
      returnRequestGroups,
      totalSalesInvoicesCount,
      salesInvoices,
      receiptVoucherGroups,
      portalAccountGroups,
      portalRequestGroups,
      unreadClientThreadsCount,
      treasuryAccounts,
      unreadNotificationsCount,
      recentNotifications,
      whatsappGroups,
      pendingApprovalsCount,
      ccPnl,
      hygiene,
    ] = await Promise.all([
      prisma.warehouse.findMany({
        where: { isActive: true },
        orderBy: [{ isDefault: "desc" }, { code: "asc" }],
        select: { id: true, code: true, nameAr: true, nameEn: true, isDefault: true, costCenterId: true },
      }),
      prisma.costCenter.findMany({
        where: { isActive: true, archivedAt: null },
        orderBy: { code: "asc" },
        select: { id: true, code: true, nameAr: true, nameEn: true, centerType: true },
      }),
      prisma.catalogImportBatch.findMany({
        where: { tenantSlug: { in: slugVariants }, mode: "COMMIT" },
        orderBy: { createdAt: "desc" },
        take: 15,
        select: {
          id: true,
          batchNumber: true,
          fileName: true,
          status: true,
          committedItems: true,
          createdAt: true,
        },
      }),
      prisma.systemSettings.findUnique({
        where: { id: "default" },
        select: { periodLockDate: true, orgName: true, defaultCurrency: true },
      }),
      prisma.accountingPeriod.count({ where: { status: "LOCKED" } }),
      prisma.inventoryItem.count({
        where: {
          tenantSlug: { in: slugVariants },
          isActive: true,
          archivedAt: null,
          ...(batchItemIds ? { id: { in: batchItemIds } } : {}),
        },
      }),
      prisma.inventoryItem.findMany({
        where: {
          tenantSlug: { in: slugVariants },
          isActive: true,
          archivedAt: null,
          ...(batchItemIds ? { id: { in: batchItemIds } } : {}),
        },
        select: { id: true, minStockAlert: true },
        take: 5000,
      }),
      prisma.portalCatalogBoardItem.count({
        where: { isPublished: true },
      }),
      prisma.stockBalance.findMany({
        where: {
          ...(warehouseId ? { warehouseId } : {}),
          ...(batchItemIds ? { itemId: { in: batchItemIds } } : {}),
          item: { tenantSlug: { in: slugVariants }, isActive: true, archivedAt: null },
        },
        select: {
          itemId: true,
          warehouseId: true,
          onHandBaseQty: true,
          qtyOnHandBase: true,
          availableBaseQty: true,
          reservedBaseQty: true,
          outboundStagedBaseQty: true,
          avgUnitCostBase: true,
          item: { select: { minStockAlert: true } },
        },
        take: 5000,
      }),
      prisma.inventoryLot.findMany({
        where: {
          currentQuantity: { gt: 0 },
          expiresAt: { not: null },
          ...(warehouseId ? { warehouseId } : {}),
          ...(batchItemIds ? { itemId: { in: batchItemIds } } : {}),
        },
        select: { itemId: true, expiresAt: true, currentQuantity: true },
        take: 5000,
      }),
      prisma.purchaseOrder.groupBy({
        by: ["status", "workflowStatus"],
        where: {
          tenantSlug: { in: slugVariants },
          ...(warehouseId ? { warehouseId } : {}),
          ...(dateWhere ? { date: dateWhere } : {}),
        },
        _count: { _all: true },
      }),
      prisma.goodsReceipt.aggregate({
        where: {
          tenantSlug: { in: slugVariants },
          status: "grn_posted",
          ...(warehouseId ? { warehouseId } : {}),
          ...(dateWhere ? { receivedDate: dateWhere } : {}),
        },
        _count: { _all: true },
        _sum: { receivedTotal: true },
      }),
      prisma.commercialOutboundOrder.groupBy({
        by: ["status"],
        where: {
          tenantSlug: { in: slugVariants },
          ...(warehouseId ? { warehouseId } : {}),
          ...(dateWhere ? { createdAt: dateWhere } : {}),
        },
        _count: { _all: true },
      }),
      prisma.commercialDispatchTrip.groupBy({
        by: ["status"],
        where: {
          tenantSlug: { in: slugVariants },
          ...(warehouseId ? { warehouseId } : {}),
          ...(dateWhere ? { plannedAt: dateWhere } : {}),
        },
        _count: { _all: true },
      }),
      prisma.clientReturnRequest.groupBy({
        by: ["status", "settlementStatus"],
        where: {
          tenantSlug: { in: slugVariants },
          ...(warehouseId ? { warehouseId } : {}),
          ...(dateWhere ? { createdAt: dateWhere } : {}),
        },
        _count: { _all: true },
      }),
      prisma.salesInvoice.count({
        where: {
          status: { notIn: ["VOIDED", "DRAFT"] },
          ...(costCenterId ? { costCenterId } : {}),
          ...(dateWhere ? { date: dateWhere } : {}),
        },
      }),
      prisma.salesInvoice.findMany({
        where: {
          status: { notIn: ["VOIDED", "DRAFT"] },
          ...(costCenterId ? { costCenterId } : {}),
          ...(dateWhere ? { date: dateWhere } : {}),
        },
        orderBy: { date: "desc" },
        take: 5000,
        select: {
          totalAmount: true,
          paidAmount: true,
          balanceDue: true,
          exchangeRate: true,
          dueDate: true,
          date: true,
          invoiceType: true,
        },
      }),
      prisma.receiptVoucher.groupBy({
        by: ["exchangeRate"],
        where: {
          documentStatus: { not: "VOIDED" },
          ...(dateWhere ? { date: dateWhere } : {}),
        },
        _count: { _all: true },
        _sum: { amount: true },
      }),
      prisma.clientPortalAccount.groupBy({
        by: ["status"],
        where: { tenantSlug: { in: slugVariants } },
        _count: { _all: true },
      }),
      prisma.clientGoodsRequest.groupBy({
        by: ["status"],
        where: {
          tenantSlug: { in: slugVariants },
          ...(dateWhere ? { createdAt: dateWhere } : {}),
        },
        _count: { _all: true },
      }),
      prisma.clientPortalThreadMessage.count({
        where: {
          tenantSlug: { in: slugVariants },
          senderType: "CLIENT",
          readByStaffAt: null,
        },
      }),
      prisma.treasuryAccount.findMany({
        where: { isActive: true },
        orderBy: [{ type: "asc" }, { code: "asc" }],
        select: {
          id: true,
          code: true,
          nameAr: true,
          nameEn: true,
          type: true,
          currency: true,
          balance: true,
          balanceYER: true,
        },
      }),
      prisma.notificationEvent.count({
        where: {
          isRead: false,
          ...(auth.actor.userRole === "SUPER_ADMIN"
            ? {}
            : { OR: [{ recipientUserId: null }, { recipientUserId: auth.actor.userId }] }),
        },
      }),
      prisma.notificationEvent.findMany({
        where: {
          ...(auth.actor.userRole === "SUPER_ADMIN"
            ? {}
            : { OR: [{ recipientUserId: null }, { recipientUserId: auth.actor.userId }] }),
        },
        orderBy: { createdAt: "desc" },
        take: 6,
        select: {
          id: true,
          eventType: true,
          severity: true,
          titleAr: true,
          titleEn: true,
          targetTab: true,
          isRead: true,
          createdAt: true,
        },
      }),
      prisma.whatsAppOutboxMessage.groupBy({
        by: ["status"],
        where: { tenantSlug: { in: slugVariants } },
        _count: { _all: true },
      }),
      prisma.approvalRequest.count({ where: { status: "PENDING" } }),
      costCenterProfitAndLoss({
        ...(costCenterId ? { costCenterId } : {}),
        ...(fromDate ? { fromDate } : {}),
        ...(toDate ? { toDate } : {}),
        includeYearEndClosing: false,
      }),
      runCommercialHygieneCheck(),
    ]);

    // 1. Catalog & Multi-Unit Stock Buckets (Zero HarvestInventoryBatch double-counting!)
    const whMap = new Map(warehouses.map((w) => [w.id, w]));
    const whAgg = new Map<
      string,
      {
        warehouseId: string;
        code: string;
        nameAr: string;
        skuSet: Set<string>;
        onHandBase: number;
        availableBase: number;
        reservedBase: number;
        stagedBase: number;
        stockValueBase: number;
      }
    >();
    for (const w of warehouses) {
      if (warehouseId && w.id !== warehouseId) continue;
      whAgg.set(w.id, {
        warehouseId: w.id,
        code: w.code,
        nameAr: w.nameAr,
        skuSet: new Set(),
        onHandBase: 0,
        availableBase: 0,
        reservedBase: 0,
        stagedBase: 0,
        stockValueBase: 0,
      });
    }

    let totalOnHandBase = 0;
    let totalAvailableBase = 0;
    let totalReservedBase = 0;
    let totalOutboundStagedBase = 0;
    let totalInventoryValueBase = 0;
    const itemOnHandMap = new Map<string, { onHand: number; minAlert: number }>();

    for (const sb of stockBalances) {
      const onHand = toDecimalNumber(sb.onHandBaseQty) || toDecimalNumber(sb.qtyOnHandBase);
      const avail = toDecimalNumber(sb.availableBaseQty);
      const resv = toDecimalNumber(sb.reservedBaseQty);
      const staged = toDecimalNumber(sb.outboundStagedBaseQty);
      const avgCost = toDecimalNumber(sb.avgUnitCostBase);
      const val = round2Decimal(dMul(onHand, avgCost, 4));

      totalOnHandBase = round4Decimal(dAdd(totalOnHandBase, onHand, 4));
      totalAvailableBase = round4Decimal(dAdd(totalAvailableBase, avail, 4));
      totalReservedBase = round4Decimal(dAdd(totalReservedBase, resv, 4));
      totalOutboundStagedBase = round4Decimal(dAdd(totalOutboundStagedBase, staged, 4));
      totalInventoryValueBase = round2Decimal(dAdd(totalInventoryValueBase, val, 4));

      const prevItem = itemOnHandMap.get(sb.itemId) || {
        onHand: 0,
        minAlert: toDecimalNumber(sb.item?.minStockAlert, 0),
      };
      prevItem.onHand = round4Decimal(dAdd(prevItem.onHand, onHand, 4));
      itemOnHandMap.set(sb.itemId, prevItem);

      const whEntry = whAgg.get(sb.warehouseId);
      if (whEntry) {
        if (onHand > 0) whEntry.skuSet.add(sb.itemId);
        whEntry.onHandBase = round4Decimal(dAdd(whEntry.onHandBase, onHand, 4));
        whEntry.availableBase = round4Decimal(dAdd(whEntry.availableBase, avail, 4));
        whEntry.reservedBase = round4Decimal(dAdd(whEntry.reservedBase, resv, 4));
        whEntry.stagedBase = round4Decimal(dAdd(whEntry.stagedBase, staged, 4));
        whEntry.stockValueBase = round2Decimal(dAdd(whEntry.stockValueBase, val, 4));
      } else if (whMap.has(sb.warehouseId)) {
        // filtered out
      }
    }

    let lowStockCount = 0;
    for (const it of activeItems) {
      const alert = toDecimalNumber(it.minStockAlert, 0);
      if (alert <= 0) continue;
      const cur = itemOnHandMap.get(it.id)?.onHand ?? 0;
      if (cur <= alert) lowStockCount += 1;
    }

    const activeItemIdSet = new Set(activeItems.map((i) => i.id));
    let expiredLotsCount = 0;
    let expiring7DaysCount = 0;
    let expiring30DaysCount = 0;
    for (const lot of activeLots) {
      if (!lot.itemId || !activeItemIdSet.has(lot.itemId)) continue;
      const exp = evaluateExpiryStatus(lot.expiresAt);
      if (exp.status === "EXPIRED") expiredLotsCount += 1;
      else if (exp.daysRemaining !== null && exp.daysRemaining <= 7) expiring7DaysCount += 1;
      else if (exp.daysRemaining !== null && exp.daysRemaining <= 30) expiring30DaysCount += 1;
    }

    // 2. Core 2 Inbound / Outbound / Dispatch / Returns
    const openPoCount = purchaseOrderGroups
      .filter(
        (po) =>
          po.status !== "VOIDED" &&
          po.workflowStatus !== "grn_posted" &&
          po.workflowStatus !== "cancelled"
      )
      .reduce((s, g) => s + g._count._all, 0);
    const grnPostedCount = postedGrnAgg._count._all;
    const grnTotalValueBase = round2Decimal(toDecimalNumber(postedGrnAgg._sum.receivedTotal));

    const outboundPendingPick = outboundOrderGroups
      .filter((o) => o.status === "pending_pick" || o.status === "picking")
      .reduce((s, g) => s + g._count._all, 0);
    const outboundPackedStaged = outboundOrderGroups
      .filter((o) => o.status === "packed_staged")
      .reduce((s, g) => s + g._count._all, 0);
    const outboundDispatched = outboundOrderGroups
      .filter((o) => o.status === "dispatched" || o.status === "delivered")
      .reduce((s, g) => s + g._count._all, 0);

    const tripsPlanned = dispatchTripGroups
      .filter((t) => t.status === "trip_planned")
      .reduce((s, g) => s + g._count._all, 0);
    const tripsInTransit = dispatchTripGroups
      .filter((t) => t.status === "in_transit")
      .reduce((s, g) => s + g._count._all, 0);
    const tripsDelivered = dispatchTripGroups
      .filter((t) => t.status === "delivered")
      .reduce((s, g) => s + g._count._all, 0);

    const returnsOpenCount = returnRequestGroups
      .filter((r) => !["COMPLETED", "REJECTED", "CANCELLED"].includes(r.status))
      .reduce((s, g) => s + g._count._all, 0);
    const returnsSettledCount = returnRequestGroups
      .filter((r) => r.settlementStatus === "SETTLED" || r.status === "COMPLETED")
      .reduce((s, g) => s + g._count._all, 0);

    // 3. Sales, AR Aging & Client Portal
    let totalInvoicedBase = 0;
    let totalPaidBase = 0;
    let totalReceivablesBase = 0;
    const arAging = { current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90Plus: 0 };
    const nowMs = Date.now();

    for (const inv of salesInvoices) {
      const sign = inv.invoiceType === "CREDIT_NOTE" ? -1 : 1;
      const rate = toDecimalNumber(inv.exchangeRate, 1) || 1;
      const totBase = round2Decimal(dMul(toDecimalNumber(inv.totalAmount), rate, 4)) * sign;
      const paidBase = round2Decimal(dMul(toDecimalNumber(inv.paidAmount), rate, 4)) * sign;
      const dueBase = Math.max(0, round2Decimal(dMul(toDecimalNumber(inv.balanceDue), rate, 4)));

      totalInvoicedBase = round2Decimal(dAdd(totalInvoicedBase, totBase, 4));
      totalPaidBase = round2Decimal(dAdd(totalPaidBase, paidBase, 4));
      if (sign > 0 && dueBase > 0.005) {
        totalReceivablesBase = round2Decimal(dAdd(totalReceivablesBase, dueBase, 4));
        const refDate = inv.dueDate || inv.date;
        const overdueDays = Math.floor((nowMs - new Date(refDate).getTime()) / 86_400_000);
        if (overdueDays <= 0) arAging.current = round2Decimal(dAdd(arAging.current, dueBase, 4));
        else if (overdueDays <= 30) arAging.days1to30 = round2Decimal(dAdd(arAging.days1to30, dueBase, 4));
        else if (overdueDays <= 60) arAging.days31to60 = round2Decimal(dAdd(arAging.days31to60, dueBase, 4));
        else if (overdueDays <= 90) arAging.days61to90 = round2Decimal(dAdd(arAging.days61to90, dueBase, 4));
        else arAging.days90Plus = round2Decimal(dAdd(arAging.days90Plus, dueBase, 4));
      }
    }

    const receiptCount = receiptVoucherGroups.reduce((s, g) => s + g._count._all, 0);
    const totalCollectedBase = round2Decimal(
      receiptVoucherGroups.reduce(
        (s, g) =>
          dAdd(
            s,
            dMul(toDecimalNumber(g._sum.amount), toDecimalNumber(g.exchangeRate, 1) || 1, 4),
            4
          ),
        0
      )
    );

    const portalClientsActive = portalAccountGroups
      .filter((c) => c.status === "ACTIVE")
      .reduce((s, g) => s + g._count._all, 0);
    const portalClientsPending = portalAccountGroups
      .filter((c) => c.status === "PENDING_APPROVAL")
      .reduce((s, g) => s + g._count._all, 0);
    const triagePendingCount = portalRequestGroups
      .filter((r) => r.status === "PENDING_REVIEW" || r.status === "RETURNED_TO_CLIENT")
      .reduce((s, g) => s + g._count._all, 0);
    const ordersInFulfillmentCount = portalRequestGroups
      .filter((r) => r.status === "CONFIRMED" || r.status === "READY_FOR_PICKUP")
      .reduce((s, g) => s + g._count._all, 0);
    const ordersDeliveredCount = portalRequestGroups
      .filter((r) => r.status === "COMPLETED")
      .reduce((s, g) => s + g._count._all, 0);

    // 4. Treasury Breakdown
    let treasuryTotalYer = 0;
    const treasuryByType = { VAULT: 0, BANK: 0, WALLET: 0 };
    const formattedTreasuries = treasuryAccounts.map((t) => {
      const balYer = round2Decimal(toDecimalNumber(t.balanceYER));
      treasuryTotalYer = round2Decimal(dAdd(treasuryTotalYer, balYer, 4));
      if (t.type === "VAULT") treasuryByType.VAULT = round2Decimal(dAdd(treasuryByType.VAULT, balYer, 4));
      else if (t.type === "BANK") treasuryByType.BANK = round2Decimal(dAdd(treasuryByType.BANK, balYer, 4));
      else treasuryByType.WALLET = round2Decimal(dAdd(treasuryByType.WALLET, balYer, 4));
      return {
        id: t.id,
        code: t.code,
        nameAr: t.nameAr,
        nameEn: t.nameEn,
        type: t.type,
        currency: t.currency,
        balance: round2Decimal(toDecimalNumber(t.balance)),
        balanceYER: balYer,
      };
    });

    // 5. WhatsApp Outbox Summary
    const whatsapp = { pendingApproval: 0, queued: 0, sent: 0, failed: 0, deadLetter: 0 };
    for (const w of whatsappGroups) {
      const cnt = w._count._all;
      if (w.status === "PENDING_APPROVAL") whatsapp.pendingApproval += cnt;
      else if (w.status === "QUEUED") whatsapp.queued += cnt;
      else if (["SENT", "APPROVED_SENT", "DISPATCHED_LINK", "DELIVERED", "READ"].includes(w.status)) {
        whatsapp.sent += cnt;
      } else if (w.status === "FAILED") whatsapp.failed += cnt;
      else if (w.status === "DEAD_LETTER") whatsapp.deadLetter += cnt;
    }

    return NextResponse.json({
      success: true,
      generatedAt: new Date().toISOString(),
      scope: {
        tenantSlug,
        orgName: settingsRow?.orgName || "",
        defaultCurrency: settingsRow?.defaultCurrency || "YER",
        warehouseId: warehouseId || "ALL",
        costCenterId: costCenterId || "ALL",
        period,
        fromDate: fromDate?.toISOString() ?? null,
        toDate: toDate?.toISOString() ?? null,
        importBatchId: importBatchId || "ALL",
        periodLockDate: settingsRow?.periodLockDate ?? null,
        lockedPeriodsCount,
        warehouses,
        costCenters,
        importBatches,
      },
      catalogAndStock: {
        totalActiveSkus: totalActiveSkusCount,
        publishedPortalSkus,
        totalOnHandBase,
        totalAvailableBase,
        totalReservedBase,
        totalOutboundStagedBase,
        totalInventoryValueBase,
        lowStockCount,
        expiredLotsCount,
        expiring7DaysCount,
        expiring30DaysCount,
        recentImportBatchesCount: importBatches.length,
        warehouseBreakdown: Array.from(whAgg.values()).map((w) => ({
          warehouseId: w.warehouseId,
          code: w.code,
          nameAr: w.nameAr,
          skuCount: w.skuSet.size,
          onHandBase: w.onHandBase,
          availableBase: w.availableBase,
          reservedBase: w.reservedBase,
          stagedBase: w.stagedBase,
          stockValueBase: w.stockValueBase,
        })),
      },
      core2Ops: {
        openPoCount,
        grnPostedCount,
        grnTotalValueBase,
        outboundPendingPick,
        outboundPackedStaged,
        outboundDispatched,
        tripsPlanned,
        tripsInTransit,
        tripsDelivered,
        returnsOpenCount,
        returnsSettledCount,
      },
      salesAndPortal: {
        invoiceCount: totalSalesInvoicesCount,
        totalInvoicedBase,
        totalPaidBase,
        totalReceivablesBase,
        receiptCount,
        totalCollectedBase,
        arAging,
        portalClientsActive,
        portalClientsPending,
        triagePendingCount,
        ordersInFulfillmentCount,
        ordersDeliveredCount,
        unreadClientThreadsCount,
      },
      accountingAndTreasury: {
        glBalanced: hygiene.glBalanced,
        glBalanceDiff: hygiene.glBalanceDiff,
        hygieneOk: hygiene.ok,
        invalidControlAccountsCount: hygiene.invalidControlAccounts.length,
        legacyAgriAccountsCount: hygiene.legacyAgriAccounts.length,
        unlinkedActiveWarehousesCount: hygiene.unlinkedActiveWarehouses.length,
        costCenterPnl: {
          totalRevenue: ccPnl.totals.grandTotalRevenue,
          totalExpenses: ccPnl.totals.grandTotalExpenses,
          netProfitOrLoss: ccPnl.totals.grandNetProfit,
          rows: ccPnl.rows.slice(0, 25),
        },
        treasuryTotalYer,
        treasuryByType,
        treasuryAccounts: formattedTreasuries,
      },
      notificationsAndOutbox: {
        unreadNotificationsCount,
        recentNotifications,
        whatsapp,
        pendingApprovalsCount,
      },
    });
  } catch (error) {
    console.error("GET /api/ops/dashboard-summary error:", error);
    return jsonError("تعذر تحميل ملخص لوحة التحكم التجارية / Failed to load commercial dashboard summary", 500);
  }
});
