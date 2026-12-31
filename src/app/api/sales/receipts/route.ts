import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  applyCustomerDepositToInvoices,
  getExchangeRateToYER,
  postCustomerReceipt,
  postJournalEntry,
  recordAuditDiffTx,
  syncTreasuryBalancesFromGlTx,
} from "@/lib/accounting/ledgerService";
import {
  applyReceiptAllocationsAndBuildLinesTx,
  parseAllocationsJson,
  revertReceiptAllocationsTx,
  voidOrReverseSubledgerJeTx,
  type InvoiceAllocationEntry,
} from "@/lib/accounting/subledgerReversalHelpers";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  createWhatsAppDraftTx,
  triggerAutoWhatsAppAfterCommit,
} from "@/lib/whatsapp/outboxService";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { dMul, round4Decimal } from "@/lib/decimalMath";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { emitWorkspaceWebhookEventBackground } from "@/lib/workspaceWebhooks";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const { searchParams } = new URL(req.url);
    const rawTake = Number(searchParams.get("limit") || searchParams.get("take") || 200);
    const take = Number.isFinite(rawTake) && rawTake > 0 ? Math.min(500, Math.floor(rawTake)) : 200;
    const rawSkip = Number(searchParams.get("offset") || searchParams.get("skip") || 0);
    const skip = Number.isFinite(rawSkip) && rawSkip >= 0 ? Math.floor(rawSkip) : 0;
    const cursor = (searchParams.get("cursor") || "").trim() || null;

    const receipts = await prisma.receiptVoucher.findMany({
      where: { tenantSlug, documentStatus: { not: "VOIDED" } },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true } },
        invoice: { select: { id: true, invoiceNumber: true, totalAmount: true, balanceDue: true } },
        treasury: { select: { id: true, code: true, nameAr: true, currency: true } },
        subProject: { select: { id: true, code: true, nameAr: true } },
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : { skip }),
      take: take + 1,
    });
    const hasMore = receipts.length > take;
    const pageRows = hasMore ? receipts.slice(0, take) : receipts;
    const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;
    return NextResponse.json({
      receipts: pageRows.map((r) => ({
        ...r,
        amount: Number(r.amount),
      })),
      pagination: { take, skip: cursor ? 0 : skip, hasMore, nextCursor },
    });
  } catch (error) {
    console.error("GET /api/sales/receipts error:", error);
    return jsonError("تعذر تحميل سندات القبض", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "sales",
        action: "create",
        dateChanged: Boolean(body.date),
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;

      const action = String(body.action || "").trim().toUpperCase();
      if (action === "APPLY_DEPOSIT") {
        const receiptVoucherId = String(body.receiptVoucherId || body.id || "").trim();
        const allocations = Array.isArray(body.allocations)
          ? (body.allocations as Array<Record<string, unknown>>)
            .filter((a) => a.invoiceId && Number(a.amount) > 0)
            .map((a) => ({ invoiceId: String(a.invoiceId).trim(), amount: Number(a.amount) }))
          : [];
        if (!receiptVoucherId || allocations.length === 0) {
          return jsonError("يرجى تحديد سند القبض وفواتير التوزيع", 400);
        }
        const appliedRes = await applyCustomerDepositToInvoices({
          receiptVoucherId,
          allocations,
          date: body.date ? String(body.date) : new Date(),
          notes: body.notes ? String(body.notes) : undefined,
          createdById: actor.userId ?? undefined,
        });
        return NextResponse.json(appliedRes, { status: 200 });
      }

      const customerId = String(body.customerId || "").trim();
      const invoiceId = body.invoiceId ? String(body.invoiceId).trim() : null;
      const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
      const treasuryId = String(body.treasuryId || "").trim();
      const amount = Number(body.amount) || 0;
      const currency = String(body.currency || "YER").toUpperCase();
      const referenceNumber = body.referenceNumber ? String(body.referenceNumber).trim() : undefined;
      const notes = body.notes ? String(body.notes).trim() : undefined;

      if (!customerId || !treasuryId || amount <= 0) {
        return jsonError("يرجى تحديد العميل والخزينة وإدخال مبلغ صحيح", 400);
      }

      const allocations = Array.isArray(body.allocations)
        ? (body.allocations as Array<Record<string, unknown>>)
          .filter((a) => a.invoiceId && Number(a.amount) > 0)
          .map((a) => ({ invoiceId: String(a.invoiceId).trim(), amount: Number(a.amount) }))
        : undefined;

      const result = await postCustomerReceipt({
        customerId,
        invoiceId,
        allocations,
        subProjectId,
        treasuryId,
        amount,
        currency,
        date: body.date ? String(body.date) : new Date(),
        referenceNumber,
        notes,
        costCenterId: body.costCenterId ? String(body.costCenterId) : null,
        createdById: actor.userId ?? undefined,
        tenantSlug: getActiveTenantSlug(),
      });

      // Keep linked SaleTransaction creditPaid/debitReceivable in sync with SalesInvoice
      try {
        const syncedInvIds = Array.from(
          new Set([
            ...(invoiceId ? [invoiceId] : []),
            ...(allocations || []).map((a) => a.invoiceId),
          ])
        );
        for (const invId of syncedInvIds) {
          const inv = await prisma.salesInvoice.findUnique({
            where: { id: invId },
            select: { sequenceNumber: true, journalEntryId: true, paidAmount: true, balanceDue: true },
          });
          if (!inv) continue;
          const sale =
            (inv.sequenceNumber
              ? await prisma.saleTransaction.findFirst({ where: { sequenceNumber: inv.sequenceNumber } })
              : null) ||
            (inv.journalEntryId
              ? await prisma.saleTransaction.findFirst({ where: { journalEntryId: inv.journalEntryId } })
              : null);
          if (sale) {
            await prisma.saleTransaction.update({
              where: { id: sale.id },
              data: {
                creditPaid: inv.paidAmount,
                debitReceivable: inv.balanceDue,
              },
            });
          }
        }
      } catch {
        // Non-fatal sync
      }

      // Queue an editable WhatsApp payment-receipt draft if customer has a linked phone
      try {
        await ensurePortalSchemaReady();
        const custPhone = result.receipt.customer?.phone;
        if (custPhone) {
          const portalAcc = await prisma.clientPortalAccount.findFirst({
            where: { customerId: result.receipt.customerId },
            select: { id: true, phone: true },
          });
          const openInvs = await prisma.salesInvoice.findMany({
            where: {
              customerId: result.receipt.customerId,
              balanceDue: { gt: 0 },
              status: { notIn: ["VOIDED", "DRAFT"] },
            },
            select: { balanceDue: true },
          });
          const balanceDue = openInvs.reduce((s, row) => s + Number(row.balanceDue || 0), 0);
          const tenantSlug = getActiveTenantSlug();
          const draft = await createWhatsAppDraftTx(prisma, {
            tenantSlug,
            idempotencyKey: `wa:receipt:${result.receipt.id}`,
            eventType: "PAYMENT_RECEIPT",
            clientAccountId: portalAcc?.id ?? null,
            customerId: result.receipt.customerId,
            recipientName: result.receipt.customer?.nameAr || "العميل",
            recipientPhone: portalAcc?.phone || custPhone,
            variables: {
              receiptNumber: result.receipt.voucherNumber,
              paidAmount: Number(result.receipt.amount || 0).toLocaleString("en-US"),
              balanceDue: Math.round(balanceDue).toLocaleString("en-US"),
              currency: result.receipt.currency || "YER",
            },
          });
          if (draft?.status === "QUEUED") {
            await triggerAutoWhatsAppAfterCommit(tenantSlug, draft);
          }
        }
      } catch {
        // Non-fatal: accounting receipt already posted
      }

      emitWorkspaceWebhookEventBackground({
        workspaceSlug: getActiveTenantSlug(),
        eventType: "payment.received",
        data: {
          receiptId: result.receipt.id,
          voucherNumber: result.receipt.voucherNumber,
          customerId: result.receipt.customerId,
          amount: Number(result.receipt.amount),
          currency: result.receipt.currency,
        },
      });

      return NextResponse.json(result, { status: 201 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر إصدار سند القبض";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      const conflict =
        msg.includes("DUPLICATE_COLLECTION_DOCUMENT") ||
        msg.includes("INVOICE_ALREADY_PAID") ||
        msg.includes("ALLOCATION_EXCEEDS_BALANCE_DUE") ||
        msg.includes("OVER_ALLOCATION");
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : conflict ? 409 : 400);
    }
  });
});

async function handleReceiptUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف سند القبض مطلوب للتعديل", 400);

    const tenantSlug = getActiveTenantSlug();
    const existing = await prisma.receiptVoucher.findFirst({
      where: { id, tenantSlug },
      include: { customer: true, treasury: true, invoice: true },
    });
    if (!existing) return jsonError("سند القبض غير موجود", 404);
    if (existing.documentStatus === "VOIDED") {
      return jsonError("لا يمكن تعديل سند قبض ملغى", 400);
    }
    if (existing.documentStatus === "PENDING_APPROVAL" || existing.documentStatus === "REJECTED") {
      return jsonError("لا يمكن تعديل سند قبض قيد الاعتماد أو مرفوض", 400);
    }

    const dateChanged =
      body.date !== undefined &&
      String(body.date).slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const nextAmount = body.amount !== undefined ? Number(body.amount) : Number(existing.amount);
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
      return jsonError("مبلغ سند القبض غير صالح", 400);
    }
    const nextTreasuryId = body.treasuryId ? String(body.treasuryId).trim() : existing.treasuryId;
    const nextSubProjectId =
      body.subProjectId !== undefined
        ? body.subProjectId
          ? String(body.subProjectId).trim()
          : null
        : existing.subProjectId;
    const nextDate = body.date ? new Date(String(body.date)) : existing.date;
    const nextNotes =
      body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : existing.notes;
    const nextAllocsInput = Array.isArray(body.allocations)
      ? (body.allocations as InvoiceAllocationEntry[])
      : undefined;

    const financialChanged =
      dateChanged ||
      Math.abs(nextAmount - Number(existing.amount)) > 0.005 ||
      nextTreasuryId !== existing.treasuryId ||
      nextSubProjectId !== existing.subProjectId ||
      Boolean(nextAllocsInput);

    const updated = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, existing.date);
      if (dateChanged) {
        await assertCommercialPostingDateOpenTx(tx, nextDate);
      }

      let nextJournalEntryId = existing.journalEntryId;
      const rcpCurr = (existing.currency || "YER").toUpperCase();
      let rcpRate = Number(existing.exchangeRate) > 0 && rcpCurr !== "YER" ? Number(existing.exchangeRate) : 1;
      let nextAllocsRaw: InvoiceAllocationEntry[] = parseAllocationsJson<InvoiceAllocationEntry>(existing.allocationsJson);
      let nextUnapplied = Number(existing.unappliedAmount) || 0;

      if (financialChanged) {
        const nextTreasury = await tx.treasuryAccount.findUnique({ where: { id: nextTreasuryId } });
        if (!nextTreasury) throw new Error("TREASURY_NOT_FOUND");

        rcpRate =
          !dateChanged && Number(existing.exchangeRate) > 0 && rcpCurr !== "YER"
            ? Number(existing.exchangeRate)
            : await getExchangeRateToYER(tx, rcpCurr, nextDate);

        // 1) Symmetrically revert ALL existing invoice allocations (multi-invoice allocationsJson or singular invoiceId)
        await revertReceiptAllocationsTx(tx, existing);

        // 2) Reverse old GL JE cleanly
        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: existing.journalEntryId,
          targetType: "ReceiptVoucher",
          targetId: existing.id,
          createdById: auth.actor.userId,
          reason: `تعديل سند القبض ${existing.voucherNumber}`,
        });

        // 3) Determine target allocations for updated receipt amount
        let targetAllocs: InvoiceAllocationEntry[];
        if (nextAllocsInput) {
          targetAllocs = nextAllocsInput;
        } else {
          const existingAllocs = parseAllocationsJson<InvoiceAllocationEntry>(existing.allocationsJson);
          if (existingAllocs.length === 1) {
            targetAllocs = [{ invoiceId: existingAllocs[0].invoiceId, amount: Math.min(nextAmount, nextAmount) }];
          } else if (existingAllocs.length > 1) {
            targetAllocs = existingAllocs;
          } else if (existing.invoiceId) {
            targetAllocs = [{ invoiceId: existing.invoiceId, amount: nextAmount }];
          } else {
            targetAllocs = [];
          }
        }

        // 4) Re-apply invoice allocations & compute multi-invoice Realized FX lines
        const applied = await applyReceiptAllocationsAndBuildLinesTx(tx, {
          customerId: existing.customerId,
          customerNameAr: existing.customer.nameAr,
          customerAccountId: existing.customer.accountId,
          receiptAmount: nextAmount,
          currency: rcpCurr,
          rate: rcpRate,
          date: nextDate,
          voucherNumber: existing.voucherNumber,
          notes: nextNotes,
          allocations: targetAllocs,
          defaultProjectId: existing.invoice?.projectId ?? null,
          defaultSubProjectId: nextSubProjectId,
          defaultHarvestCycleId: existing.invoice?.harvestCycleId ?? null,
          unappliedAccountCode: existing.unappliedAccountCode,
        });
        nextAllocsRaw = applied.allocList;
        nextUnapplied = applied.unappliedAmount;

        const newJe = await postJournalEntry({
          tx,
          date: nextDate,
          costCenterId: existing.costCenterId ?? existing.customer.costCenterId ?? null,
          reference: `${existing.voucherNumber}-R${existing.revisionNumber + 1}`,
          narrationAr: `قيد معدل لسند القبض ${existing.voucherNumber} - ${existing.customer.nameAr}`,
          narrationEn: `Amended Receipt Voucher ${existing.voucherNumber}`,
          sourceType: "CUSTOMER_RECEIPT",
          sourceId: existing.id,
          projectId: existing.invoice?.projectId ?? null,
          subProjectId: nextSubProjectId,
          createdById: auth.actor.userId ?? undefined,
          skipApprovalCheck: true,
          lines: [
            {
              accountId: nextTreasury.accountId,
              debit: nextAmount,
              currency: rcpCurr,
              exchangeRate: rcpRate,
              memo: `توريد إلى ${nextTreasury.nameAr}`,
              projectId: existing.invoice?.projectId ?? null,
              subProjectId: nextSubProjectId,
              harvestCycleId: existing.invoice?.harvestCycleId ?? null,
            },
            ...(applied.fxLine ? [applied.fxLine] : []),
            ...applied.arLines,
          ],
        });
        nextJournalEntryId = newJe.id;

        // 5) Reconcile Treasury balances directly from GL once (eliminating manual drift)
        await syncTreasuryBalancesFromGlTx(tx);
      }

      const nextBaseYER = round4Decimal(dMul(nextAmount, rcpRate, 4));
      const receipt = await tx.receiptVoucher.update({
        where: { id },
        data: {
          date: nextDate,
          treasuryId: nextTreasuryId,
          subProjectId: nextSubProjectId,
          amount: nextAmount,
          foreignAmount: nextAmount,
          exchangeRate: rcpRate,
          baseAmount: nextBaseYER,
          allocationsJson: nextAllocsRaw.length > 0 ? JSON.stringify(nextAllocsRaw) : null,
          unappliedAmount: nextUnapplied,
          invoiceId: nextAllocsRaw[0]?.invoiceId ?? existing.invoiceId,
          revisionNumber: existing.revisionNumber + 1,
          notes: nextNotes,
          journalEntryId: nextJournalEntryId,
        },
        include: { customer: true, invoice: true, treasury: true },
      });

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "ReceiptVoucher",
        entityId: id,
        before: {
          date: existing.date.toISOString().slice(0, 10),
          amount: Number(existing.amount),
          treasuryId: existing.treasuryId,
        },
        after: {
          date: receipt.date.toISOString().slice(0, 10),
          amount: Number(receipt.amount),
          treasuryId: receipt.treasuryId,
        },
      });

      return receipt;
    });

    return NextResponse.json({ receipt: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل سند القبض";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, (r) => handleReceiptUpdate(r), { failClosed: true });
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return withIdempotency(req, (r) => handleReceiptUpdate(r), { failClosed: true });
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const { searchParams } = new URL(r.url);
      let id = searchParams.get("id");
      let body: Record<string, unknown> = {};
      try {
        body = (await r.json()) as Record<string, unknown>;
        if (!id && body.id) id = String(body.id).trim();
      } catch {
        // Optional body when id passed in query param
      }
      if (!id) return jsonError("يرجى تحديد معرف سند القبض المطلوب إلغاؤه", 400);

      const auth = await authorizeApiAction(body, r, {
        moduleId: "sales",
        action: "delete",
      });
      if (!auth.ok) return auth.response;

      const tenantSlug = getActiveTenantSlug();
      const existing = await prisma.receiptVoucher.findFirst({
        where: { id, tenantSlug },
      });
      if (!existing) return jsonError("سند القبض غير موجود", 404);
      if (existing.documentStatus === "VOIDED") {
        return jsonError("سند القبض ملغى مسبقاً", 400);
      }

      const isPending = existing.documentStatus === "PENDING_APPROVAL";

      await prisma.$transaction(async (tx) => {
        await assertCommercialPostingDateOpenTx(tx, existing.date);

        if (!isPending) {
          await revertReceiptAllocationsTx(tx, existing);
          // Sync linked SaleTransaction balances after receipt reversal
          const affectedInvIds = Array.from(
            new Set([
              ...(existing.invoiceId ? [existing.invoiceId] : []),
              ...parseAllocationsJson<InvoiceAllocationEntry>(existing.allocationsJson).map((a) => a.invoiceId),
            ])
          );
          for (const invId of affectedInvIds) {
            const inv = await tx.salesInvoice.findUnique({
              where: { id: invId },
              select: { sequenceNumber: true, journalEntryId: true, paidAmount: true, balanceDue: true },
            });
            if (!inv) continue;
            const sale =
              (inv.sequenceNumber
                ? await tx.saleTransaction.findFirst({ where: { sequenceNumber: inv.sequenceNumber } })
                : null) ||
              (inv.journalEntryId
                ? await tx.saleTransaction.findFirst({ where: { journalEntryId: inv.journalEntryId } })
                : null);
            if (sale) {
              await tx.saleTransaction.update({
                where: { id: sale.id },
                data: {
                  creditPaid: inv.paidAmount,
                  debitReceivable: inv.balanceDue,
                },
              });
            }
          }
        }

        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: existing.journalEntryId,
          targetType: "ReceiptVoucher",
          targetId: existing.id,
          createdById: auth.actor.userId,
          reason: `إلغاء وعكس سند القبض: ${existing.voucherNumber}`,
        });

        await syncTreasuryBalancesFromGlTx(tx);

        await tx.receiptVoucher.update({
          where: { id },
          data: { documentStatus: "VOIDED" },
        });

        await recordAuditDiffTx(tx, {
          userId: auth.actor.userId,
          action: "VOID",
          entity: "ReceiptVoucher",
          entityId: id,
          before: {
            voucherNumber: existing.voucherNumber,
            amount: Number(existing.amount),
            documentStatus: existing.documentStatus,
          },
          after: { documentStatus: "VOIDED" },
        });
      });

      return NextResponse.json({
        success: true,
        voided: true,
        deletedId: id,
        voucherNumber: existing.voucherNumber,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر إلغاء سند القبض";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError(msg, 400);
    }
  });
});

