import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { withIdempotency } from "@/lib/idempotencyGuard";
import {
  syncTreasuryBalancesFromGlTx,
  updateSaleTransactionAtomic,
} from "@/lib/accounting/ledgerService";
import { voidOrReverseSubledgerJeTx } from "@/lib/accounting/subledgerReversalHelpers";
import { reverseSalesInvoiceStockTx } from "@/lib/inventoryGlBridge";
import { releaseReservationBucketTx } from "@/lib/inventory/stockBucketEngine";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";

async function handleSaleByIdUpdate(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as Record<string, unknown>;
    const existing = await prisma.saleTransaction.findUnique({ where: { id } });
    if (!existing) return jsonError("عملية البيع غير موجودة", 404);

    const dateChanged =
      body.date !== undefined && String(body.date).trim() !== existing.saleDate;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const updated = await updateSaleTransactionAtomic({
      id,
      projectId: body.projectId ? String(body.projectId) : undefined,
      subProjectId:
        body.subProjectId !== undefined
          ? body.subProjectId
            ? String(body.subProjectId)
            : null
          : undefined,
      harvestName: body.harvest ? String(body.harvest) : undefined,
      batch: body.batch ? String(body.batch) : undefined,
      dailyBatchLabel: body.dailyBatchLabel ? String(body.dailyBatchLabel).trim() : undefined,
      customer: body.customer ? String(body.customer) : undefined,
      phone: body.phone ? String(body.phone) : undefined,
      grade: body.grade ? String(body.grade) : undefined,
      bundles: body.bundles !== undefined ? Number(body.bundles) : undefined,
      price: body.price !== undefined ? Number(body.price) : undefined,
      credit: body.credit !== undefined ? Number(body.credit) : undefined,
      date: body.date ? String(body.date) : undefined,
      voucherNo: body.voucherNo ? String(body.voucherNo) : undefined,
      notes: body.notes !== undefined ? String(body.notes) : undefined,
      salesOfficerId: body.salesOfficerId ? String(body.salesOfficerId).trim() : undefined,
      salesOfficerTitle: body.salesOfficerTitle ? String(body.salesOfficerTitle).trim() : undefined,
      revenueAccountCode: body.revenueAccountCode ? String(body.revenueAccountCode).trim() : undefined,
      treasuryAccountId: body.treasuryAccountId ? String(body.treasuryAccountId).trim() : undefined,
      createdById: auth.actor.userId ?? undefined,
      allowNegativeStock: Boolean(body.allowNegativeStock),
      actorRole: auth.actor.userRole ?? undefined,
    });

    await syncPublishedCatalogStockTx(prisma).catch(() => null);
    const state = await getBootstrapState();
    return NextResponse.json({ sale: updated, state });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل عملية البيع";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    if (msg.includes("NEGATIVE_STOCK_OVERRIDE_FORBIDDEN")) return jsonError(msg, 403);
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return withIdempotency(req, (r) => handleSaleByIdUpdate(r, context));
});

export const PUT = withTenantRoute(async function PUT(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return withIdempotency(req, (r) => handleSaleByIdUpdate(r, context));
});

export const DELETE = withTenantRoute(async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return withIdempotency(req, async (req) => {
  try {
    const { id } = await context.params;
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "delete",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const result = await prisma.$transaction(async (tx) => {
      const rec = await tx.saleTransaction.findUnique({ where: { id } });
      if (!rec) return { status: "NOT_FOUND" as const };
      await assertCommercialPostingDateOpenTx(tx, rec.saleDate);

      // 1. Reverse or void any linked installment vouchers and remove them
      const linkedInstallments = await tx.installmentVoucher.findMany({
        where: { saleTransactionId: rec.id },
      });
      for (const inst of linkedInstallments) {
        if (inst.journalEntryId) {
          await voidOrReverseSubledgerJeTx(tx, {
            journalEntryId: inst.journalEntryId,
            targetType: "InstallmentVoucher",
            targetId: inst.id,
            createdById: actor.userId,
            reason: `عكس سند دفعة بيع ملغى: ${inst.voucherNo}`,
          });
        }
        await tx.installmentVoucher.delete({ where: { id: inst.id } });
      }

      // 2. Locate linked SalesInvoice & ReceiptVoucher(s), reverse COGS + stock + receipts, and void them
      const linkedInvoice =
        (rec.journalEntryId
          ? await tx.salesInvoice.findFirst({
            where: { journalEntryId: rec.journalEntryId, status: { not: "VOIDED" } },
          })
          : null) ||
        (rec.sequenceNumber
          ? await tx.salesInvoice.findFirst({
            where: { sequenceNumber: rec.sequenceNumber, status: { not: "VOIDED" } },
          })
          : null);

      if (linkedInvoice) {
        const linkedReceipts = await tx.receiptVoucher.findMany({
          where: {
            invoiceId: linkedInvoice.id,
            documentStatus: { not: "VOIDED" },
          },
        });
        for (const rcp of linkedReceipts) {
          await voidOrReverseSubledgerJeTx(tx, {
            journalEntryId: rcp.journalEntryId,
            targetType: "ReceiptVoucher",
            targetId: rcp.id,
            createdById: actor.userId,
            reason: `عكس سند قبض لبيع محذوف: ${rcp.voucherNumber}`,
          });
          await tx.receiptVoucher.update({
            where: { id: rcp.id },
            data: { documentStatus: "VOIDED" },
          });
        }

        if (linkedInvoice.cogsJournalEntryId) {
          await voidOrReverseSubledgerJeTx(tx, {
            journalEntryId: linkedInvoice.cogsJournalEntryId,
            targetType: "SalesInvoice",
            targetId: linkedInvoice.id,
            createdById: actor.userId,
            reason: `عكس تكلفة مبيعات لبيع محذوف: ${linkedInvoice.invoiceNumber}`,
          });
        }

        await reverseSalesInvoiceStockTx(tx, {
          invoiceNumber: linkedInvoice.invoiceNumber,
          createdById: actor.userId ?? undefined,
          reason: `استرداد مخزون لبيع محذوف (${linkedInvoice.invoiceNumber})`,
        });

        const tenantSlug = getActiveTenantSlug();
        const queuedOutbounds = await tx.commercialOutboundOrder.findMany({
          where: {
            tenantSlug,
            requestId: linkedInvoice.id,
            status: { in: ["pending_pick", "picking"] },
          },
        });
        for (const out of queuedOutbounds) {
          let outLines: Array<{ itemId?: string; warehouseId?: string; requestedBaseQty?: number }> = [];
          try {
            outLines = JSON.parse(out.linesJson || "[]");
          } catch {
            outLines = [];
          }
          for (const ol of outLines) {
            if (ol.itemId && Number(ol.requestedBaseQty || 0) > 0) {
              await releaseReservationBucketTx(tx, {
                tenantSlug,
                itemId: ol.itemId,
                warehouseId: ol.warehouseId || out.warehouseId,
                qtyBase: Number(ol.requestedBaseQty),
                postingDate: rec.saleDate,
                referenceId: linkedInvoice.invoiceNumber,
                actor: {
                  userId: actor.userId ?? null,
                  userDisplay: actor.userDisplay || "مسؤول المبيعات",
                  userRole: actor.userRole,
                },
              });
            }
          }
          await tx.commercialOutboundOrder.update({
            where: { id: out.id },
            data: { status: "cancelled", notes: `${out.notes || ""} [ملغى مع حذف البيع]` },
          });
        }

        await tx.salesInvoice.update({
          where: { id: linkedInvoice.id },
          data: { status: "VOIDED", documentStatus: "VOIDED", balanceDue: 0 },
        });
      }

      // 3. Reverse/void primary sale journal entry and any extra linked sourceId journal entries
      await voidOrReverseSubledgerJeTx(tx, {
        journalEntryId: rec.journalEntryId,
        targetType: "SalesInvoice",
        targetId: linkedInvoice?.id,
        createdById: actor.userId,
        reason: `عكس وإلغاء عملية بيع (${rec.customerName})`,
      });
      const linkedJes = await tx.journalEntry.findMany({
        where: { sourceId: rec.id, status: { in: ["POSTED", "PENDING_APPROVAL"] }, isReversed: false },
        select: { id: true },
      });
      for (const je of linkedJes) {
        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: je.id,
          createdById: actor.userId,
          reason: `عكس قيد بيع مرتبط (${rec.customerName})`,
        });
      }

      // 4. Reconcile Treasury balances strictly from GL once
      await syncTreasuryBalancesFromGlTx(tx);

      await tx.saleTransaction.delete({ where: { id } });
      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "عكس وحذف عملية بيع",
        entityReference: id,
        details: `${rec.customerName} - ${Number(rec.totalAmount).toLocaleString("en-US")} ريال`,
      });
      await syncPublishedCatalogStockTx(tx).catch(() => null);
      return { status: "OK" as const };
    });

    if (result.status === "NOT_FOUND") return jsonError("عملية البيع غير موجودة", 404);

    const state = await getBootstrapState();
    return NextResponse.json({ state });
  } catch (error) {
    console.error("DELETE /api/sales/[id] error:", error);
    const msg = error instanceof Error ? error.message : "تعذر عكس وحذف عملية البيع";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    return jsonError(msg, 400);
  }
  }, { failClosed: true });
});
