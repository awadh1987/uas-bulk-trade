import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import {
  ensureCustomerWithAccountTx,
  postCustomerReceipt,
  postSalesInvoice,
  syncTreasuryBalancesFromGlTx,
} from "../src/lib/accounting/ledgerService";
import { recordStockLayerInTx, reverseSalesInvoiceStockTx } from "../src/lib/inventoryGlBridge";
import { voidOrReverseSubledgerJeTx } from "../src/lib/accounting/subledgerReversalHelpers";

async function seedWarehouseAndMultiUnitItem() {
  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);

    let wh = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
    if (!wh) {
      wh = await tx.warehouse.create({
        data: { code: "WH-MAIN", nameAr: "المستودع الرئيسي", nameEn: "Main Warehouse", isDefault: true },
      });
    }

    const pieceUnit =
      (await tx.unitOfMeasure.findFirst({ where: { code: "PIECE" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "PIECE", nameAr: "حبة", nameEn: "Piece" },
      }));

    const cartonUnit =
      (await tx.unitOfMeasure.findFirst({ where: { code: "CARTON" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "CARTON", nameAr: "كرتون", nameEn: "Carton" },
      }));

    const item = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `DIRECT-SKU-${Date.now()}`,
        nameAr: "صنف اختبار مبيعات مباشرة",
        nameEn: "Direct Sale Test Item",
        sectorType: "COMMERCIAL",
        itemType: "STOCK",
        baseUnitId: pieceUnit.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 100,
        wholesalePrice: 2000,
        retailPrice: 180,
        conversions: {
          create: {
            unitId: cartonUnit.id,
            factorToBase: 12,
            sellPrice: 2000,
            bulkUnitPrice: 2000,
          },
        },
      },
    });

    // Receive 100 pieces @ 100 YER = 10,000 YER stock
    await recordStockLayerInTx(tx, {
      itemId: item.id,
      warehouseId: wh.id,
      enteredQty: 100,
      enteredUnitId: pieceUnit.id,
      factorToBase: 1,
      qtyBase: 100,
      unitCostBase: 100,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: "OPEN-DIRECT-TEST",
      postGl: false,
    });

    const customer = await ensureCustomerWithAccountTx(tx, {
      name: "عميل بيع مباشر",
      phone: "770112233",
      tenantSlug: "default",
    });
    const updatedCustomer = await tx.customer.update({
      where: { id: customer.id },
      data: { creditLimit: 5000 },
    });

    const treasury = await tx.treasuryAccount.findFirst({ orderBy: { code: "asc" } });
    assert.ok(treasury, "Expected seeded TreasuryAccount");

    return { wh, pieceUnit, cartonUnit, item, customer: updatedCustomer, treasury };
  });
}

test("Direct sales invoice: multi-unit stock/COGS posting, single canonical receipt, credit-limit guard, outbound queue, period lock, and return/reversal symmetry", async () => {
  const { wh, cartonUnit, item, customer, treasury } = await seedWarehouseAndMultiUnitItem();
  const initialTreasuryBalance = Number(treasury.balanceYER);

  // 1) Direct counter cash sale: 2 cartons (24 base pieces @ 100 cost = 2,400 COGS) @ 2,000/carton = 4,000 YER
  const sale1 = await postSalesInvoice({
    customerId: customer.id,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    items: [
      {
        itemId: item.id,
        warehouseId: wh.id,
        unitCode: "CARTON",
        description: item.nameAr,
        quantity: 2,
        unitPrice: 2000,
      },
    ],
    amount: 4000,
    currency: "YER",
    creditPaidImmediate: 4000,
    date: "2026-07-10",
    skipApprovalCheck: true,
    tenantSlug: "default",
  });

  assert.equal(Number(sale1.invoice.totalAmount), 4000);
  assert.ok(sale1.cogsJournalEntryId, "Expected COGS journal entry for DIRECT_COUNTER_DISPATCH");

  // Verify COGS JE is balanced (2,400 DR COGS / 2,400 CR Inventory)
  const cogsJe = await prisma.journalEntry.findUnique({
    where: { id: sale1.cogsJournalEntryId! },
    include: { lines: true },
  });
  assert.ok(cogsJe);
  const cogsDebit = cogsJe.lines.reduce((s, l) => s + Number(l.debit), 0);
  const cogsCredit = cogsJe.lines.reduce((s, l) => s + Number(l.credit), 0);
  assert.equal(cogsDebit, 2400);
  assert.equal(cogsCredit, 2400);

  // Verify StockBalance dropped from 100 -> 76
  const balAfterSale1 = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterSale1?.onHandBaseQty), 76);
  assert.equal(Number(balAfterSale1?.availableBaseQty), 76);

  // Post single canonical ReceiptVoucher (no duplicate InstallmentVoucher)
  const refNo = `RV-DIRECT-${Date.now()}`;
  const rcp1 = await postCustomerReceipt({
    customerId: customer.id,
    invoiceId: sale1.invoice.id,
    treasuryId: treasury.id,
    amount: 4000,
    currency: "YER",
    date: "2026-07-10",
    referenceNumber: refNo,
    skipApprovalCheck: true,
    tenantSlug: "default",
  });
  assert.equal(Number(rcp1.receipt.amount), 4000);
  assert.equal(await prisma.installmentVoucher.count({ where: { voucherNo: refNo } }), 0);

  // Duplicate collection document with same referenceNumber is blocked
  await assert.rejects(
    () =>
      postCustomerReceipt({
        customerId: customer.id,
        treasuryId: treasury.id,
        amount: 500,
        currency: "YER",
        date: "2026-07-10",
        referenceNumber: refNo,
        skipApprovalCheck: true,
        tenantSlug: "default",
      }),
    /DUPLICATE_COLLECTION_DOCUMENT/
  );

  // 2) Credit-limit enforcement: customer creditLimit = 5,000; 6,000 credit invoice must fail
  await assert.rejects(
    () =>
      postSalesInvoice({
        customerId: customer.id,
        amount: 6000,
        currency: "YER",
        creditPaidImmediate: 0,
        date: "2026-07-11",
        skipApprovalCheck: true,
        tenantSlug: "default",
      }),
    /CREDIT_LIMIT_EXCEEDED/
  );

  // 3) QUEUE_OUTBOUND_PICK: reserves 1 carton (12 baseQty) without deducting onHandBaseQty yet
  const queuedSale = await postSalesInvoice({
    customerId: customer.id,
    fulfillmentMode: "QUEUE_OUTBOUND_PICK",
    items: [
      {
        itemId: item.id,
        warehouseId: wh.id,
        unitId: cartonUnit.id,
        description: item.nameAr,
        quantity: 1,
        unitPrice: 2000,
      },
    ],
    amount: 2000,
    currency: "YER",
    creditPaidImmediate: 0,
    date: "2026-07-12",
    skipApprovalCheck: true,
    tenantSlug: "default",
  });

  assert.equal(queuedSale.cogsJournalEntryId, null, "COGS deferred until outbound dispatch");
  assert.ok(queuedSale.outboundOrder, "Expected CommercialOutboundOrder queued");
  assert.equal(queuedSale.outboundOrder?.status, "pending_pick");

  const balAfterQueue = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterQueue?.onHandBaseQty), 76);
  assert.equal(Number(balAfterQueue?.reservedBaseQty), 12);
  assert.equal(Number(balAfterQueue?.availableBaseQty), 64);

  // 4) Sales Return CREDIT_NOTE symmetry: returning 1 carton (12 baseQty) restores stock (+12 -> 88) & posts COGS reversal
  const creditNote = await postSalesInvoice({
    customerId: customer.id,
    invoiceType: "CREDIT_NOTE",
    originalInvoiceId: queuedSale.invoice.id,
    items: [
      {
        itemId: item.id,
        warehouseId: wh.id,
        unitCode: "CARTON",
        description: `مرتجع ${item.nameAr}`,
        quantity: 1,
        unitPrice: 2000,
      },
    ],
    amount: 2000,
    currency: "YER",
    date: "2026-07-13",
    skipApprovalCheck: true,
    tenantSlug: "default",
  });
  assert.ok(creditNote.cogsJournalEntryId, "Expected COGS reversal JE for returned items");
  const balAfterReturn = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterReturn?.onHandBaseQty), 88);

  // 5) Reversal symmetry without hard-deleting posted GL entries: reverse sale1 + receipt1
  const jeCountBeforeVoid = await prisma.journalEntry.count();
  await prisma.$transaction(async (tx) => {
    await voidOrReverseSubledgerJeTx(tx, {
      journalEntryId: rcp1.journalEntry.id,
      targetType: "ReceiptVoucher",
      targetId: rcp1.receipt.id,
      reason: "عكس سند قبض اختبار",
    });
    await voidOrReverseSubledgerJeTx(tx, {
      journalEntryId: sale1.journalEntry.id,
      targetType: "SalesInvoice",
      targetId: sale1.invoice.id,
      reason: "عكس فاتورة بيع اختبار",
    });
    await voidOrReverseSubledgerJeTx(tx, {
      journalEntryId: sale1.cogsJournalEntryId!,
      targetType: "SalesInvoice",
      targetId: sale1.invoice.id,
      reason: "عكس قيد تكلفة مبيعات اختبار",
    });
    await reverseSalesInvoiceStockTx(tx, {
      invoiceNumber: sale1.invoice.invoiceNumber,
      reason: "استرداد مخزون فاتورة معكوسة",
    });
    await syncTreasuryBalancesFromGlTx(tx);
  });

  // Posted JEs are never hard-deleted (count only grows with reversing entries!)
  const jeCountAfterVoid = await prisma.journalEntry.count();
  assert.ok(jeCountAfterVoid > jeCountBeforeVoid, "Reversals must append counter-JEs, never hard-delete");

  const treasuryAfterVoid = await prisma.treasuryAccount.findUnique({ where: { id: treasury.id } });
  assert.equal(
    Math.round(Number(treasuryAfterVoid?.balanceYER) * 100) / 100,
    Math.round(initialTreasuryBalance * 100) / 100,
    "Treasury balance must return to initial level after receipt reversal"
  );

  // 6) Period-lock enforcement rejects backdated invoice
  await prisma.systemSettings.upsert({
    where: { id: "default" },
    update: { periodLockDate: "2026-06-30" },
    create: { id: "default", periodLockDate: "2026-06-30" },
  });

  await assert.rejects(
    () =>
      postSalesInvoice({
        customerId: customer.id,
        amount: 500,
        currency: "YER",
        date: "2026-06-15",
        skipApprovalCheck: true,
        tenantSlug: "default",
      }),
    /PERIOD_LOCKED|مقفلة/
  );
});
