import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getBootstrapState } from "@/lib/serverBootstrap";
import { ensureCommercialTenantDefaults } from "@/lib/tenant/commercialBootstrapDefaults";
import {
  createCostCenter,
  costCenterProfitAndLoss,
  ensure6GenerationCoaHierarchy,
} from "@/lib/accountingCoreEngine";
import { postJournalEntry, reverseJournalEntry } from "@/lib/accounting/ledgerService";
import {
  listOverheadAllocationRules,
  runOverheadAllocation,
  saveOverheadAllocationRules,
} from "@/lib/accounting/overheadAllocationEngine";
import {
  receiveStockBucketTx,
  transferWarehouseStockBucketTx,
} from "@/lib/inventory/stockBucketEngine";
import { bulkDeleteUnifiedCatalogItems } from "@/lib/catalog/unifiedCatalogService";
import {
  emitWorkspaceWebhookEvent,
  ensureWorkspaceWebhookTables,
} from "@/lib/workspaceWebhooks";
import {
  computeWhatsAppRetryPolicyMeta,
  parseWhatsAppRetryPolicyMeta,
  processRetryableWhatsAppOutbox,
  WHATSAPP_OUTBOX_MAX_RETRIES,
} from "@/lib/whatsapp/outboxService";
import {
  getApprovalReadinessSummary,
  seedBaselineApprovalRules,
} from "@/lib/approvalEngine";
import { PUT as putSystemSettings } from "@/app/api/system/settings/route";
import { issueSessionToken, SESSION_COOKIE_NAME } from "@/lib/authSession";
import { assertNotProdDatabaseInTest } from "@/lib/testDbGuard";

test("Wave 4 — Cost Centers, GL Immutability, Control Accounts, Inter-WH GL, Overhead, Webhooks, WhatsApp DLQ & Approvals", async (t) => {
  assertNotProdDatabaseInTest();
  await getBootstrapState();
  await ensure6GenerationCoaHierarchy();
  await ensureCommercialTenantDefaults(undefined, { reconcileCatalog: false });

  const adminUser = await prisma.user.findFirst({
    where: { role: { in: ["SUPER_ADMIN", "CHIEF_ACCOUNTANT"] } },
    orderBy: { createdAt: "asc" },
  });
  assert.ok(adminUser, "Expected bootstrapped admin user");

  const actor = {
    userId: adminUser.id,
    userRole: adminUser.role,
    userDisplay: adminUser.name,
  };

  await t.test("1. Rejects inactive/archived CostCenter in postJournalEntry while allowing historical reversals", async () => {
    const cc = await createCostCenter({
      nameAr: "مركز تكلفة اختبار أرشفة",
      nameEn: "Test Archive CC",
      centerType: "OTHER",
    });

    // Post a valid entry while active
    const je = await postJournalEntry({
      date: new Date(),
      reference: `W4-CC-ACT-${Date.now()}`,
      narrationAr: "قيد اختبار مركز تكلفة نشط",
      sourceType: "MANUAL",
      costCenterId: cc.id,
      createdById: adminUser.id,
      skipApprovalCheck: true,
      lines: [
        { accountCode: "531101", debit: 500, costCenterId: cc.id },
        { accountCode: "111101", credit: 500, costCenterId: cc.id },
      ],
    });
    assert.equal(je.status, "POSTED");

    // Archive the CostCenter
    await prisma.costCenter.update({
      where: { id: cc.id },
      data: { isActive: false, archivedAt: new Date() },
    });

    // Attempt new posting with archived CostCenter -> MUST FAIL
    await assert.rejects(
      () =>
        postJournalEntry({
          date: new Date(),
          reference: `W4-CC-ARC-${Date.now()}`,
          narrationAr: "محاولة ترحيل على مركز تكلفة مؤرشف",
          sourceType: "MANUAL",
          costCenterId: cc.id,
          createdById: adminUser.id,
          skipApprovalCheck: true,
          lines: [
            { accountCode: "531101", debit: 100, costCenterId: cc.id },
            { accountCode: "111101", credit: 100, costCenterId: cc.id },
          ],
        }),
      /COST_CENTER_INACTIVE_OR_NOT_FOUND/
    );

    // Reversing the historical entry whose CC was later archived MUST SUCCEED and preserve CC
    const rev = await reverseJournalEntry({
      journalEntryId: je.id,
      createdById: adminUser.id,
      reason: "عكس قيد تاريخي بعد أرشفة المركز",
    });
    assert.ok(rev.id);
    assert.equal(rev.sourceType, "REVERSAL");
    const revLines = await prisma.journalEntryLine.findMany({
      where: { journalEntryId: rev.id },
    });
    assert.ok(revLines.every((l) => l.costCenterId === cc.id));
  });

  await t.test("2. IMP-OPEN-* catalog batch rollback posts reversing JE instead of hard-deleting", async () => {
    const uom = await prisma.unitOfMeasure.findFirstOrThrow({ orderBy: { createdAt: "asc" } });
    const wh = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true } });
    const sku = `W4-IMP-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    const item = await prisma.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku,
        nameAr: "صنف اختبار تراجع استيراد",
        nameEn: "Rollback Import Test Item",
        baseUnitId: uom.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 200,
        wholesalePrice: 260,
        retailPrice: 300,
      },
    });

    await prisma.stockBalance.create({
      data: {
        itemId: item.id,
        warehouseId: wh.id,
        qtyOnHandBase: 10,
        onHandBaseQty: 10,
        availableBaseQty: 10,
        reservedBaseQty: 0,
        outboundStagedBaseQty: 0,
        avgUnitCostBase: 200,
      },
    });

    await prisma.inventoryLot.create({
      data: {
        lotNumber: `LOT-IMP-${sku}`,
        itemId: item.id,
        warehouseId: wh.id,
        grade: item.nameAr,
        initialQuantity: 10,
        currentQuantity: 10,
        unitCost: 200,
      },
    });

    const mv = await prisma.stockMovement.create({
      data: {
        itemId: item.id,
        warehouseId: wh.id,
        movementType: "OPENING",
        enteredQty: 10,
        enteredUnitId: uom.id,
        factorToBase: 1,
        baseQtyDelta: 10,
        unitCostBase: 200,
        referenceType: "CATALOG_IMPORT",
        referenceId: "W4-BATCH",
      },
    });

    const openJe = await postJournalEntry({
      date: new Date(),
      reference: `IMP-OPEN-${sku}`,
      narrationAr: `قيد رصيد افتتاحي ${sku}`,
      sourceType: "INVENTORY_MOVEMENT",
      sourceId: mv.id,
      createdById: adminUser.id,
      skipApprovalCheck: true,
      lines: [
        { accountCode: "113101", debit: 2000 },
        { accountCode: "311101", credit: 2000 },
      ],
    });

    const batch = await prisma.catalogImportBatch.create({
      data: {
        tenantSlug: "default",
        batchNumber: `IMP-W4-${Date.now()}`,
        fileName: "wave4_rollback_test.xlsx",
        status: "COMPLETED",
        summaryJson: JSON.stringify({ committedItemIds: [item.id], committedSkus: [sku] }),
      },
    });

    const rollbackRes = await bulkDeleteUnifiedCatalogItems({
      importBatchId: batch.id,
      tenantSlug: "default",
      actor,
    });
    assert.equal(rollbackRes.deletedCount, 1);

    // Original JE MUST still exist (immutable audit trail) and be marked reversed
    const originalAfter = await prisma.journalEntry.findUnique({ where: { id: openJe.id } });
    assert.ok(originalAfter, "Original IMP-OPEN JE must NOT be hard-deleted");
    assert.equal(originalAfter.isReversed, true);

    const reversalJe = await prisma.journalEntry.findFirst({
      where: { sourceType: "REVERSAL", sourceId: openJe.id },
      include: { lines: true },
    });
    assert.ok(reversalJe, "Balanced REVERSAL JE must be created");
    assert.equal(reversalJe.status, "POSTED");
    assert.equal(reversalJe.lines.length, 2);
  });

  await t.test("3. PUT /api/system/settings validates controlAccounts existence, isPosting, and AccountType", async () => {
    const sessionToken = issueSessionToken({
      userId: adminUser.id,
      userRole: adminUser.role,
      tenantId: "default",
      userDisplay: "System Admin",
    });
    const makePut = (controlAccounts: Record<string, string>) =>
      new NextRequest("http://localhost:3010/api/system/settings", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        },
        body: JSON.stringify({ controlAccounts }),
      });

    // Non-existent account code -> 400
    const resMissing = await putSystemSettings(makePut({ cashAccount: "999888777" }));
    assert.equal(resMissing.status, 400);
    const bodyMissing = (await resMissing.json()) as { error?: string };
    assert.match(bodyMissing.error || "", /INVALID_CONTROL_ACCOUNT/);

    // Non-posting header account -> 400
    const nonPosting = await prisma.account.findFirst({
      where: { isPosting: false, isActive: true },
    });
    assert.ok(nonPosting, "Expected at least one non-posting summary account");
    const resSummary = await putSystemSettings(makePut({ cashAccount: nonPosting.code }));
    assert.equal(resSummary.status, 400);

    // Wrong account type (EXPENSE assigned to ASSET cashAccount) -> 400
    const resWrongType = await putSystemSettings(makePut({ cashAccount: "531101" }));
    assert.equal(resWrongType.status, 400);

    // Valid active posting ASSET account -> 200
    const resValid = await putSystemSettings(makePut({ cashAccount: "111101" }));
    assert.equal(resValid.status, 200);
  });

  await t.test("4. Inter-warehouse transfer posts GL reclassification when warehouse glAccountId or costCenterId differ", async () => {
    const ccA = await createCostCenter({ nameAr: "مركز مستودع أ", centerType: "WAREHOUSE" });
    const ccB = await createCostCenter({ nameAr: "مركز مستودع ب", centerType: "WAREHOUSE" });
    const uom = await prisma.unitOfMeasure.findFirstOrThrow({ orderBy: { createdAt: "asc" } });
    const invParent = await prisma.account.findFirst({ where: { code: "113100" } });

    const accA = await prisma.account.create({
      data: {
        code: `1131${Math.floor(50 + Math.random() * 20)}`,
        nameAr: "مخزون مستودع اختبار أ",
        nameEn: "Test WH-A Inventory",
        type: "ASSET",
        level: 6,
        isPosting: true,
        isActive: true,
        parentId: invParent?.id ?? null,
      },
    });
    const accB = await prisma.account.create({
      data: {
        code: `1131${Math.floor(71 + Math.random() * 20)}`,
        nameAr: "مخزون مستودع اختبار ب",
        nameEn: "Test WH-B Inventory",
        type: "ASSET",
        level: 6,
        isPosting: true,
        isActive: true,
        parentId: invParent?.id ?? null,
      },
    });

    const whA = await prisma.warehouse.create({
      data: {
        code: `WH-W4A-${Date.now()}`,
        nameAr: "مستودع اختبار أ",
        nameEn: "Test WH A",
        isActive: true,
        glAccountId: accA.id,
        costCenterId: ccA.id,
      },
    });
    const whB = await prisma.warehouse.create({
      data: {
        code: `WH-W4B-${Date.now()}`,
        nameAr: "مستودع اختبار ب",
        nameEn: "Test WH B",
        isActive: true,
        glAccountId: accB.id,
        costCenterId: ccB.id,
      },
    });

    const item = await prisma.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `W4-TRF-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        nameAr: "صنف تحويل بين مستودعات",
        nameEn: "Inter-Warehouse Transfer Item",
        baseUnitId: uom.id,
        defaultWarehouseId: whA.id,
        purchasePrice: 150,
        wholesalePrice: 200,
        retailPrice: 230,
      },
    });

    const trfResult = await prisma.$transaction(async (tx) => {
      await receiveStockBucketTx(tx, {
        tenantSlug: "default",
        itemId: item.id,
        warehouseId: whA.id,
        qtyBase: 20,
        unitCostBase: 150,
        actor,
      });

      return transferWarehouseStockBucketTx(tx, {
        tenantSlug: "default",
        itemId: item.id,
        fromWarehouseId: whA.id,
        toWarehouseId: whB.id,
        qtyBase: 8,
        actor,
      });
    });

    assert.ok(trfResult.reclassificationJournalEntryId, "Expected inter-warehouse reclassification JE");
    const je = await prisma.journalEntry.findUnique({
      where: { id: trfResult.reclassificationJournalEntryId },
      include: { lines: true },
    });
    assert.ok(je);
    assert.equal(je.status, "POSTED");
    const drLine = je.lines.find((l) => Number(l.debit) > 0);
    const crLine = je.lines.find((l) => Number(l.credit) > 0);
    assert.ok(drLine && crLine);
    assert.equal(drLine.accountId, accB.id);
    assert.equal(drLine.costCenterId, ccB.id);
    assert.equal(Number(drLine.debit), 1200);
    assert.equal(crLine.accountId, accA.id);
    assert.equal(crLine.costCenterId, ccA.id);
    assert.equal(Number(crLine.credit), 1200);
  });

  await t.test("5. Overhead allocation engine excludes YEAR_END_CLOSING and allocates by REVENUE_SHARE", async () => {
    const ccAdmin = await createCostCenter({ nameAr: "مركز الإدارة المشتركة", centerType: "DEPARTMENT" });
    const ccOp1 = await createCostCenter({ nameAr: "مركز التشغيل 1", centerType: "BRANCH" });
    const ccOp2 = await createCostCenter({ nameAr: "مركز التشغيل 2", centerType: "BRANCH" });

    const testDate = new Date("2026-06-15T12:00:00.000Z");

    // 10,000 indirect overhead in ccAdmin
    await postJournalEntry({
      date: testDate,
      reference: "W4-OH-POOL",
      narrationAr: "مصروف إيجار وإدارة مشترك",
      sourceType: "MANUAL",
      createdById: adminUser.id,
      skipApprovalCheck: true,
      lines: [
        { accountCode: "531101", debit: 10000, costCenterId: ccAdmin.id },
        { accountCode: "111101", credit: 10000, costCenterId: ccAdmin.id },
      ],
    });

    // Operating revenue: 30,000 for ccOp1 (75%), 10,000 for ccOp2 (25%)
    await postJournalEntry({
      date: testDate,
      reference: "W4-OH-REV",
      narrationAr: "إيرادات مراكز التشغيل",
      sourceType: "MANUAL",
      createdById: adminUser.id,
      skipApprovalCheck: true,
      lines: [
        { accountCode: "111101", debit: 40000 },
        { accountCode: "411101", credit: 30000, costCenterId: ccOp1.id },
        { accountCode: "411101", credit: 10000, costCenterId: ccOp2.id },
      ],
    });

    // YEAR_END_CLOSING entry on ccAdmin & ccOp1 -> MUST BE EXCLUDED from both pool and driver!
    await postJournalEntry({
      date: testDate,
      reference: "W4-OH-CLOSE",
      narrationAr: "قيد إقفال سنوي يجب استبعاده",
      sourceType: "YEAR_END_CLOSING",
      entryType: "YEAR_END_CLOSING",
      createdById: adminUser.id,
      skipApprovalCheck: true,
      lines: [
        { accountCode: "531101", debit: 99999, costCenterId: ccAdmin.id },
        { accountCode: "411101", credit: 99999, costCenterId: ccOp1.id },
      ],
    });

    const saved = await saveOverheadAllocationRules([
      {
        id: "OHR-TEST-REV",
        nameAr: "توزيع المصاريف الإدارية حسب الإيرادات",
        sourceCostCenterId: ccAdmin.id,
        allocationAccountCode: "531101",
        driver: "REVENUE_SHARE",
        targets: [{ costCenterId: ccOp1.id }, { costCenterId: ccOp2.id }],
        isActive: true,
      },
    ]);
    assert.equal(saved.length, 1);
    const listed = await listOverheadAllocationRules();
    assert.equal(listed[0]?.id, "OHR-TEST-REV");

    const alloc = await runOverheadAllocation({
      ruleId: "OHR-TEST-REV",
      fromDate: "2026-06-01",
      toDate: "2026-06-30",
      postingDate: "2026-06-30",
      createdById: adminUser.id,
    });

    assert.equal(alloc.skipped, false);
    assert.equal(alloc.poolAmountBase, 10000, "YEAR_END_CLOSING must be excluded from overhead pool");
    assert.ok(alloc.journalEntryId);

    const share1 = alloc.allocations.find((a) => a.costCenterId === ccOp1.id);
    const share2 = alloc.allocations.find((a) => a.costCenterId === ccOp2.id);
    assert.equal(share1?.amountBase, 7500);
    assert.equal(share2?.amountBase, 2500);

    // Check Cost Center P&L for June 2026: ccAdmin net expense = 0, ccOp1 = 7500, ccOp2 = 2500
    const pnl = await costCenterProfitAndLoss({
      fromDate: "2026-06-01",
      toDate: "2026-06-30",
    });
    const row1 = pnl.rows.find((r) => r.costCenterId === ccOp1.id);
    const row2 = pnl.rows.find((r) => r.costCenterId === ccOp2.id);
    assert.equal(row1?.totalRevenue, 30000);
    assert.equal(row1?.totalExpenses, 7500);
    assert.equal(row2?.totalRevenue, 10000);
    assert.equal(row2?.totalExpenses, 2500);
  });

  await t.test("6. Workspace webhook emitter handles retries, backoff, delivery, and dead-lettering", async () => {
    await ensureWorkspaceWebhookTables();
    const nowIso = new Date().toISOString();
    const whOkId = `wh_ok_${crypto.randomBytes(4).toString("hex")}`;
    const whDlqId = `wh_dlq_${crypto.randomBytes(4).toString("hex")}`;

    await prisma.$executeRawUnsafe(
      `INSERT INTO workspace_webhooks (
        id, workspace_slug, name, description, target_url, events_json, signing_secret, is_enabled, created_by, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9, $9)`,
      whOkId,
      "default",
      "Webhook Retry-Then-OK",
      "",
      "https://example.com/hook-ok",
      JSON.stringify(["invoice.posted"]),
      "whsec_test_ok",
      "test",
      nowIso
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO workspace_webhooks (
        id, workspace_slug, name, description, target_url, events_json, signing_secret, is_enabled, created_by, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9, $9)`,
      whDlqId,
      "default",
      "Webhook Always-Fail",
      "",
      "https://example.com/hook-fail",
      JSON.stringify(["invoice.posted"]),
      "whsec_test_fail",
      "test",
      nowIso
    );

    const callsByUrl = new Map<string, number>();
    const emitRes = await emitWorkspaceWebhookEvent({
      workspaceSlug: "default",
      eventType: "invoice.posted",
      data: { invoiceNumber: "INV-W4-001", totalAmount: 5000 },
      maxAttempts: 3,
      backoffMs: [1, 1, 1],
      dispatcher: async ({ url }) => {
        const next = (callsByUrl.get(url) ?? 0) + 1;
        callsByUrl.set(url, next);
        if (url.endsWith("/hook-ok") && next === 3) {
          return { ok: true, statusCode: 200, latencyMs: 12, errorMessage: "" };
        }
        return { ok: false, statusCode: 503, latencyMs: 15, errorMessage: "HTTP 503 Service Unavailable" };
      },
    });

    assert.equal(emitRes.matched, 2);
    assert.equal(emitRes.delivered, 1);
    assert.equal(emitRes.deadLettered, 1);

    const okDelivery = emitRes.deliveries.find((d) => d.webhookId === whOkId);
    const dlqDelivery = emitRes.deliveries.find((d) => d.webhookId === whDlqId);
    assert.equal(okDelivery?.status, "delivered");
    assert.equal(okDelivery?.attemptCount, 3);
    assert.equal(dlqDelivery?.status, "dead_letter");
    assert.equal(dlqDelivery?.attemptCount, 3);
    assert.match(dlqDelivery?.errorMessage || "", /\[DEAD_LETTER after 3 attempts\]/);
  });

  await t.test("7. WhatsApp outbox retry/backoff/dead-letter policy and deferred retry processing", async () => {
    const baseNow = new Date("2026-12-22T12:00:00.000Z");
    const step1 = computeWhatsAppRetryPolicyMeta(1, baseNow);
    assert.equal(step1.status, "FAILED");
    assert.equal(step1.retryPolicy.nextRetryAt, "2026-12-22T12:01:00.000Z");
    assert.equal(step1.retryPolicy.deadLetteredAt, null);

    const step2 = computeWhatsAppRetryPolicyMeta(2, baseNow);
    assert.equal(step2.status, "FAILED");
    assert.equal(step2.retryPolicy.nextRetryAt, "2026-12-22T12:05:00.000Z");

    const step3 = computeWhatsAppRetryPolicyMeta(WHATSAPP_OUTBOX_MAX_RETRIES, baseNow);
    assert.equal(step3.status, "DEAD_LETTER");
    assert.equal(step3.retryPolicy.nextRetryAt, null);
    assert.equal(step3.retryPolicy.deadLetteredAt, baseNow.toISOString());

    const futureRetryJson = JSON.stringify({
      ok: false,
      retryPolicy: {
        attempt: 1,
        maxRetries: 3,
        nextRetryAt: new Date(baseNow.getTime() + 600_000).toISOString(),
        deadLetteredAt: null,
      },
    });
    const parsed = parseWhatsAppRetryPolicyMeta(futureRetryJson);
    assert.equal(parsed?.attempt, 1);

    const msg = await prisma.whatsAppOutboxMessage.create({
      data: {
        tenantSlug: "default",
        draftNumber: `WA-W4-${Date.now()}`,
        idempotencyKey: `wa:w4:${crypto.randomBytes(4).toString("hex")}`,
        eventType: "CUSTOM",
        recipientName: "عميل اختبار",
        recipientPhone: "967777000111",
        originalMessageText: "رسالة اختبار",
        finalMessageText: "رسالة اختبار",
        status: "FAILED",
        dispatchChannel: "GATEWAY_API",
        retryCount: 1,
        providerResponseJson: futureRetryJson,
      },
    });

    const proc = await processRetryableWhatsAppOutbox({
      tenantSlug: "default",
      now: baseNow,
    });
    assert.ok(proc.deferred >= 1, "Message inside backoff window must be deferred, not retried early");
    assert.equal(proc.processed, 0);

    await prisma.whatsAppOutboxMessage.delete({ where: { id: msg.id } });
  });

  await t.test("8. Approval baseline templates remain disabled by default so manual flows stay unblocked", async () => {
    const before = await getApprovalReadinessSummary();
    assert.equal(before.baselineTemplatesCount, 5);
    assert.equal(before.manualFlowUnblocked, true);

    const seeded = await seedBaselineApprovalRules({ activate: false });
    assert.equal(seeded.created.length, 5);

    const after = await getApprovalReadinessSummary();
    assert.equal(after.totalRules, 5);
    assert.equal(after.activeRules, 0);
    assert.equal(after.manualFlowUnblocked, true);
    assert.ok(after.templates.every((tpl) => tpl.configured && !tpl.active));
  });
});
