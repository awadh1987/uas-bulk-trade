import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import {
  runOverheadAllocation,
  saveOverheadAllocationRules,
} from "../src/lib/accounting/overheadAllocationEngine";
import {
  ensureWorkspaceWebhookTables,
  processRetryableWorkspaceWebhooks,
} from "../src/lib/workspaceWebhooks";
import { runScheduledOperationalAlerts } from "../src/lib/ops/scheduledAlertsEngine";
import { ensureCustomerWithAccountTx } from "../src/lib/accounting/ledgerService";

test("Track 5B: Overhead Allocation supports dry-run preview and posts balanced allocation JE", async () => {
  const [srcCc, tgtA, tgtB] = await Promise.all([
    prisma.costCenter.create({
      data: { code: `CC-OH-SRC-${Date.now()}`, nameAr: "الإدارة العامة", nameEn: "General Admin", isActive: true },
    }),
    prisma.costCenter.create({
      data: { code: `CC-OH-A-${Date.now()}`, nameAr: "فرع المبيعات أ", nameEn: "Sales A", isActive: true },
    }),
    prisma.costCenter.create({
      data: { code: `CC-OH-B-${Date.now()}`, nameAr: "فرع المبيعات ب", nameEn: "Sales B", isActive: true },
    }),
  ]);

  const expenseAcc = await prisma.account.findFirst({
    where: { type: "EXPENSE", isPosting: true, isActive: true, archivedAt: null },
    select: { code: true },
  });
  assert.ok(expenseAcc, "Expected at least one active posting EXPENSE account");

  const savedRules = await saveOverheadAllocationRules([
    {
      nameAr: "توزيع المصاريف الإدارية التجريبي",
      sourceCostCenterId: srcCc.id,
      allocationAccountCode: expenseAcc.code,
      driver: "PERCENTAGE",
      isActive: true,
      targets: [
        { costCenterId: tgtA.id, weightPercent: 60 },
        { costCenterId: tgtB.id, weightPercent: 40 },
      ],
    },
  ]);
  assert.equal(savedRules.length, 1);

  // 1. Dry-run preview must NOT post a journal entry
  const preview = await runOverheadAllocation({
    ruleId: savedRules[0].id,
    explicitPoolAmountBase: 1000,
    dryRun: true,
  });
  assert.equal(preview.skipped, false);
  assert.equal(preview.reason, "DRY_RUN_PREVIEW");
  assert.equal(preview.journalEntryId, null);
  assert.equal(preview.allocations.length, 2);
  assert.equal(preview.allocations[0].amountBase, 600);
  assert.equal(preview.allocations[1].amountBase, 400);

  // 2. Live execution posts a balanced JE
  const posted = await runOverheadAllocation({
    ruleId: savedRules[0].id,
    explicitPoolAmountBase: 1000,
    dryRun: false,
  });
  assert.equal(posted.skipped, false);
  assert.ok(posted.journalEntryId);
  assert.ok(posted.entryNumber);
});

test("Track 5D: processRetryableWorkspaceWebhooks retries failed deliveries and transitions exhausted rows to dead_letter", async () => {
  await ensureWorkspaceWebhookTables();
  const nowIso = new Date().toISOString();
  const whId = `wh-test-${Date.now()}`;
  const delId = `del-test-${Date.now()}`;

  await prisma.$executeRawUnsafe(
    `INSERT INTO workspace_webhooks
     (id, workspace_slug, name, description, target_url, events_json, signing_secret, is_enabled, created_by, created_at, updated_at)
     VALUES ($1, 'default', 'DLQ Test Hook', '', 'http://127.0.0.1:1/blocked', '["order.created"]', 'whsec_test_1234567890', 1, 'test', $2, $2)`,
    whId,
    nowIso
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO workspace_webhook_deliveries
     (id, delivery_id, webhook_id, workspace_slug, event_type, payload_json, error_message, attempt_count, status, created_at)
     VALUES ($1, $2, $3, 'default', 'order.created', '{"ok":true}', 'prev error', 4, 'failed', $4)`,
    delId,
    `dlv-${Date.now()}`,
    whId,
    nowIso
  );

  const summary = await processRetryableWorkspaceWebhooks({
    workspaceSlug: "default",
    maxRetries: 5,
    limit: 10,
  });
  assert.equal(summary.processed, 1);
  assert.equal(summary.deadLettered, 1);

  const updated = await prisma.$queryRawUnsafe<Array<{ status: string; attempt_count: number }>>(
    `SELECT status, attempt_count FROM workspace_webhook_deliveries WHERE id = $1`,
    delId
  );
  assert.equal(updated[0]?.status, "dead_letter");
  assert.equal(Number(updated[0]?.attempt_count), 5);
});

test("Track 5E: Scheduled FEFO expiry, low-stock, and overdue-AR alerts emit once per day with strict deduplication", async () => {
  const now = new Date();
  const expiredYmd = new Date(now.getTime() - 3 * 86400_000).toISOString().slice(0, 10);
  const soon10dYmd = new Date(now.getTime() + 10 * 86400_000).toISOString().slice(0, 10);

  await prisma.inventoryLot.createMany({
    data: [
      {
        lotNumber: `LOT-EXP-${Date.now()}`,
        grade: "قياسي",
        initialQuantity: 10,
        currentQuantity: 5,
        expiresAt: expiredYmd,
      },
      {
        lotNumber: `LOT-10D-${Date.now()}`,
        grade: "قياسي",
        initialQuantity: 10,
        currentQuantity: 4,
        expiresAt: soon10dYmd,
      },
    ],
  });

  const uom = await prisma.unitOfMeasure.upsert({
    where: { code: "PIECE" },
    update: {},
    create: { code: "PIECE", nameAr: "حبة", nameEn: "Piece", isBaseDefault: true },
  });
  await prisma.inventoryItem.create({
    data: {
      sku: `LOW-SKU-${Date.now()}`,
      nameAr: "صنف منخفض المخزون",
      nameEn: "Low Stock SKU",
      baseUnitId: uom.id,
      minStockAlert: 10,
      isActive: true,
      status: "ACTIVE",
    },
  });

  const cust = await prisma.$transaction((tx) =>
    ensureCustomerWithAccountTx(tx, {
      name: "عميل ذمم متأخرة 45 يوم",
      phone: "776661133",
      tenantSlug: "default",
    })
  );
  await prisma.salesInvoice.create({
    data: {
      tenantSlug: "default",
      invoiceNumber: `INV-AR45-${Date.now()}`,
      customerId: cust.id,
      date: new Date(now.getTime() - 60 * 86400_000),
      dueDate: new Date(now.getTime() - 45 * 86400_000),
      status: "POSTED",
      subTotal: 2500,
      taxAmount: 0,
      totalAmount: 2500,
      paidAmount: 0,
      balanceDue: 2500,
      currency: "YER",
    },
  });

  // First run emits all 3 daily alerts
  const first = await runScheduledOperationalAlerts({ tenantSlug: "default", now });
  assert.ok(first.fefoExpiry.expiredCount >= 1);
  assert.ok(first.fefoExpiry.expiring15dCount >= 1);
  assert.equal(first.fefoExpiry.emitted, true);
  assert.ok(first.lowStock.flaggedItemCount >= 1);
  assert.equal(first.lowStock.emitted, true);
  assert.ok(first.overdueAr.buckets.days31to60.count >= 1);
  assert.equal(first.overdueAr.emitted, true);
  assert.equal(first.totalNotificationsEmitted, 3);

  // Second run on the same day must deduplicate cleanly (0 new notifications)
  const second = await runScheduledOperationalAlerts({ tenantSlug: "default", now });
  assert.equal(second.totalNotificationsEmitted, 0);
  assert.equal(second.fefoExpiry.emitted, false);
  assert.equal(second.lowStock.emitted, false);
  assert.equal(second.overdueAr.emitted, false);
});
