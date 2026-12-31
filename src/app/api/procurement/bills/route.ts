import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  getControlAccountsTx,
  getExchangeRateToYER,
  postJournalEntry,
  postVendorBill,
  recordAuditDiffTx,
} from "@/lib/accounting/ledgerService";
import { computeDocumentTaxTx } from "@/lib/accounting/taxEngine";
import { reverseVendorBillStockTx } from "@/lib/inventoryGlBridge";
import {
  parseAllocationsJson,
  revertVendorCreditNoteAllocationsTx,
  voidOrReverseSubledgerJeTx,
  type BillAllocationEntry,
} from "@/lib/accounting/subledgerReversalHelpers";
import { dAdd, dSub, round4Decimal } from "@/lib/decimalMath";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { ensureDefaultCommercialProjectTx } from "@/lib/ops/core2OpsService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "procurement", action: "view" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const projectId = searchParams.get("projectId");
    const vendorId = searchParams.get("vendorId");
    const includeVoided = searchParams.get("includeVoided") === "true";
    const rawTake = Number(searchParams.get("limit") || searchParams.get("take") || 200);
    const take = Number.isFinite(rawTake) && rawTake > 0 ? Math.min(500, Math.floor(rawTake)) : 200;
    const rawSkip = Number(searchParams.get("offset") || searchParams.get("skip") || 0);
    const skip = Number.isFinite(rawSkip) && rawSkip >= 0 ? Math.floor(rawSkip) : 0;
    const cursor = (searchParams.get("cursor") || "").trim() || null;

    const bills = await prisma.vendorBill.findMany({
      where: {
        ...(projectId && projectId !== "ALL" ? { projectId } : {}),
        ...(vendorId && vendorId !== "ALL" ? { vendorId } : {}),
        ...(includeVoided
          ? {}
          : { status: { not: "VOIDED" }, documentStatus: { not: "VOIDED" } }),
      },
      include: {
        vendor: { select: { id: true, code: true, nameAr: true, nameEn: true, phone: true } },
        project: { select: { id: true, code: true, nameAr: true, nameEn: true } },
        subProject: { select: { id: true, code: true, nameAr: true } },
        purchaseOrder: {
          include: { goodsReceipts: true },
        },
        paymentVouchers: true,
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : { skip }),
      take: take + 1,
    });
    const hasMore = bills.length > take;
    const pageRows = hasMore ? bills.slice(0, take) : bills;
    const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;

    const mapped = pageRows.map((b) => {
      const poTotal = b.purchaseOrder ? Number(b.purchaseOrder.grandTotal) : null;
      const grnTotal = b.purchaseOrder
        ? b.purchaseOrder.goodsReceipts.reduce((s, g) => s + Number(g.receivedTotal), 0)
        : null;
      const billTotal = Number(b.totalAmount);
      const threeWayStatus = !b.purchaseOrder
        ? "DIRECT_BILL"
        : b.purchaseOrder.goodsReceipts.length === 0
          ? "AWAITING_GRN"
          : Math.abs(billTotal - (grnTotal ?? 0)) <= 0.01 && Math.abs((poTotal ?? 0) - billTotal) <= 0.01
            ? "MATCHED"
            : "VARIANCE_DETECTED";

      return {
        id: b.id,
        billNumber: b.billNumber,
        vendorId: b.vendorId,
        vendor: b.vendor,
        projectId: b.projectId,
        project: b.project,
        subProjectId: b.subProjectId,
        subProject: b.subProject,
        purchaseOrderId: b.purchaseOrderId,
        poNumber: b.purchaseOrder?.poNumber || null,
        date: b.date.toISOString(),
        dueDate: b.dueDate ? b.dueDate.toISOString() : null,
        status: b.status,
        totalAmount: billTotal,
        paidAmount: Number(b.paidAmount),
        balanceDue: Number(b.balanceDue),
        currency: b.currency,
        isInventory: b.isInventory,
        journalEntryId: b.journalEntryId,
        notes: b.notes,
        threeWayStatus,
        paymentCount: b.paymentVouchers.length,
      };
    });

    return NextResponse.json({
      bills: mapped,
      pagination: { take, skip: cursor ? 0 : skip, hasMore, nextCursor },
    });
  } catch (error) {
    console.error("GET /api/procurement/bills error:", error);
    return jsonError("تعذر تحميل فواتير الموردين", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "procurement",
        action: "create",
        dateChanged: Boolean(body.date),
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;

      const vendorId = String(body.vendorId || "").trim();
      const rawProjectId = String(body.projectId || "").trim();
      const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
      const purchaseOrderId = body.purchaseOrderId ? String(body.purchaseOrderId).trim() : null;
      const acquisitionCycleId = body.acquisitionCycleId ? String(body.acquisitionCycleId).trim() : null;
      const billTypeRaw = String(body.billType || "BILL").toUpperCase();
      const billType =
        billTypeRaw === "CREDIT_NOTE" || billTypeRaw === "DEBIT_NOTE" ? billTypeRaw : "BILL";
      const originalBillId = body.originalBillId ? String(body.originalBillId).trim() : null;
      const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : undefined;
      const parsedItems = rawItems?.map((it) => ({
        description: String(it.description || "صنف مشتريات").trim(),
        quantity: Number(it.quantity) || 1,
        unitPrice: Number(it.unitPrice) || 0,
        itemId: it.itemId ? String(it.itemId).trim() : null,
        warehouseId: it.warehouseId ? String(it.warehouseId).trim() : null,
        unitId: it.unitId ? String(it.unitId).trim() : null,
        taxCodeId: it.taxCodeId ? String(it.taxCodeId).trim() : null,
        whtCodeId: it.whtCodeId ? String(it.whtCodeId).trim() : null,
      }));
      const itemsTotal = parsedItems?.reduce((s, it) => s + it.quantity * it.unitPrice, 0) ?? 0;
      const totalAmount = Number(body.totalAmount) || itemsTotal;
      const currency = String(body.currency || "YER").toUpperCase();
      const isInventory = Boolean(body.isInventory);
      const debitAccountCode = body.debitAccountCode ? String(body.debitAccountCode).trim() : undefined;
      const debitAccountId = body.debitAccountId ? String(body.debitAccountId).trim() : undefined;
      const taxCodeId = body.taxCodeId ? String(body.taxCodeId).trim() : null;
      const whtCodeId = body.whtCodeId ? String(body.whtCodeId).trim() : null;
      const taxInclusive = Boolean(body.taxInclusive);
      const customAccount =
        body.customAccount && typeof body.customAccount === "object"
          ? (body.customAccount as { nameAr: string; nameEn?: string; parentCode: string; code?: string })
          : undefined;
      const notes = body.notes ? String(body.notes).trim() : undefined;

      if (!vendorId || totalAmount <= 0) {
        return jsonError("يرجى تحديد المورد وإدخال مبلغ الفاتورة", 400);
      }

      const projectId =
        rawProjectId || (await ensureDefaultCommercialProjectTx(prisma)).id;

      const overrideThreeWayMatch =
        Boolean(body.overrideThreeWayMatch) &&
        (actor.userRole === "SUPER_ADMIN" || actor.userRole === "CHIEF_ACCOUNTANT");
      const rawSupplierInv =
        body.supplierInvoiceNumber ?? body.supplierInvoiceNo ?? body.vendorInvoiceNumber ?? null;
      const supplierInvoiceNumber = rawSupplierInv ? String(rawSupplierInv).trim() || null : null;
      const overrideDuplicateSupplierInvoice =
        Boolean(body.overrideDuplicateSupplierInvoice) &&
        (actor.userRole === "SUPER_ADMIN" || actor.userRole === "CHIEF_ACCOUNTANT");
      const duplicateOverrideReason = body.duplicateOverrideReason
        ? String(body.duplicateOverrideReason).trim()
        : null;
      const allocations = Array.isArray(body.allocations)
        ? (body.allocations as Array<Record<string, unknown>>)
          .filter((a) => a.billId && Number(a.amount) > 0)
          .map((a) => ({ billId: String(a.billId).trim(), amount: Number(a.amount) }))
        : undefined;

      // Step 2.3: Configurable 3-Way Matching Enforcement (PO vs GRN vs Bill)
      if (purchaseOrderId && billType === "BILL") {
        const [po, settingsRow] = await Promise.all([
          prisma.purchaseOrder.findUnique({
            where: { id: purchaseOrderId },
            include: { goodsReceipts: true },
          }),
          prisma.systemSettings.findUnique({ where: { id: "default" } }),
        ]);
        if (!po) return jsonError("أمر الشراء المرتبط غير موجود", 404);

        const settings = parseAccountingSettings(settingsRow);
        const canOverride = overrideThreeWayMatch;

        if (settings.enforceThreeWayMatch && !canOverride) {
          const postedGrns = po.goodsReceipts.filter(
            (g) => g.status === "grn_posted" || g.journalEntryId !== null || Number(g.receivedTotal) > 0
          );
          if (postedGrns.length === 0) {
            return jsonError(
              `THREE_WAY_MATCH_GRN_REQUIRED: لا يمكن اعتماد فاتورة لأمر الشراء (${po.poNumber}) قبل تسجيل سند استلام مخزني (GRN).`,
              400
            );
          }
          const poTotal = Number(po.grandTotal);
          const grnTotal = postedGrns.reduce((s, g) => s + Number(g.receivedTotal), 0);
          const allowedTolerance = Math.max(
            settings.threeWayToleranceAmount,
            (poTotal * settings.threeWayTolerancePct) / 100
          );
          if (
            totalAmount - grnTotal > allowedTolerance ||
            totalAmount - poTotal > allowedTolerance
          ) {
            return jsonError(
              `THREE_WAY_MATCH_VARIANCE_EXCEEDED: مبلغ الفاتورة (${totalAmount}) يتجاوز تفاوت المطابقة الثلاثية المسموح (${allowedTolerance.toFixed(2)}) مع أمر الشراء (${poTotal}) والاستلام (${grnTotal}).`,
              400
            );
          }
        }
      }

      const result = await postVendorBill({
        vendorId,
        projectId,
        subProjectId,
        purchaseOrderId,
        acquisitionCycleId,
        billType,
        originalBillId,
        allocations,
        overrideThreeWayMatch,
        supplierInvoiceNumber,
        overrideDuplicateSupplierInvoice,
        duplicateOverrideById: overrideDuplicateSupplierInvoice ? actor.userId : null,
        duplicateOverrideReason,
        items: parsedItems,
        totalAmount,
        currency,
        date: body.date ? String(body.date) : new Date(),
        dueDate: body.dueDate ? String(body.dueDate) : null,
        taxCodeId,
        whtCodeId,
        taxInclusive,
        isInventory,
        debitAccountCode,
        debitAccountId,
        customAccount,
        notes,
        costCenterId: body.costCenterId ? String(body.costCenterId) : null,
        createdById: actor.userId ?? undefined,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json(
        { bill: result.bill, journalEntry: result.journalEntry, approvalRequest: result.approvalRequest },
        { status: 201 }
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر إصدار فاتورة المورد";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError(
        msg,
        msg.includes("NOT_FOUND")
          ? 404
          : msg.includes("OVER_ALLOCATION") ||
              msg.includes("ALLOCATION_EXCEEDS") ||
              msg.includes("DUPLICATE_SUPPLIER_INVOICE")
            ? 409
            : 400
      );
    }
  });
});

async function handleBillUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف فاتورة المورد مطلوب للتعديل", 400);

    const existing = await prisma.vendorBill.findUnique({
      where: { id },
      include: { vendor: true, items: true },
    });
    if (!existing) return jsonError("فاتورة المورد غير موجودة", 404);
    if (existing.status === "VOIDED" || existing.documentStatus === "VOIDED") {
      return jsonError("لا يمكن تعديل فاتورة ملغاة", 400);
    }
    if (
      existing.status === "PENDING_APPROVAL" ||
      existing.documentStatus === "PENDING_APPROVAL" ||
      existing.documentStatus === "REJECTED"
    ) {
      return jsonError("لا يمكن تعديل فاتورة قيد الاعتماد أو مرفوضة", 400);
    }

    const dateChanged =
      body.date !== undefined &&
      String(body.date).slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "procurement",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const isCreditNote = existing.billType === "CREDIT_NOTE";
    const rawAmount =
      body.totalAmount !== undefined ? Number(body.totalAmount) : Number(existing.subTotal) || Number(existing.totalAmount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return jsonError("إجمالي الفاتورة يجب أن يكون أكبر من صفر", 400);
    }

    const nextDate = body.date ? new Date(String(body.date)) : existing.date;
    const nextProjectId = body.projectId ? String(body.projectId).trim() : existing.projectId;
    const nextSubProjectId =
      body.subProjectId !== undefined
        ? body.subProjectId
          ? String(body.subProjectId).trim()
          : null
        : existing.subProjectId;
    const nextNotes = body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : existing.notes;
    const nextDebitAccountId = body.debitAccountId
      ? String(body.debitAccountId).trim()
      : existing.debitAccountId;
    const nextCurrency = body.currency ? String(body.currency).toUpperCase() : existing.currency;
    const nextTaxCodeId =
      body.taxCodeId !== undefined
        ? body.taxCodeId
          ? String(body.taxCodeId).trim()
          : null
        : (existing.items?.[0]?.taxCodeId ?? null);
    const nextWhtCodeId =
      body.whtCodeId !== undefined
        ? body.whtCodeId
          ? String(body.whtCodeId).trim()
          : null
        : null;
    const taxOverrideProvided =
      body.taxCodeId !== undefined ||
      body.whtCodeId !== undefined ||
      body.taxInclusive !== undefined ||
      body.totalAmount !== undefined;

    const existingTotal = Number(existing.totalAmount);
    const updated = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, existing.date);
      if (dateChanged) {
        await assertCommercialPostingDateOpenTx(tx, nextDate);
      }

      const controlAccounts = await getControlAccountsTx(tx);
      const rate =
        !dateChanged && nextCurrency === existing.currency && Number(existing.exchangeRate) > 0 && nextCurrency !== "YER"
          ? Number(existing.exchangeRate)
          : await getExchangeRateToYER(tx, nextCurrency, nextDate);

      let nextNet = Number(existing.subTotal) || existingTotal;
      let nextTax = Number(existing.taxAmount) || 0;
      let nextWht = Number(existing.whtAmount) || 0;
      let nextTotal = existingTotal;
      let purchaseVatCode = controlAccounts.taxReceivableAccount || "114301";
      let whtPayCode = controlAccounts.whtPayableAccount || "214201";

      if (taxOverrideProvided) {
        if (nextTaxCodeId || nextWhtCodeId) {
          const taxBreak = await computeDocumentTaxTx(tx, {
            baseAmount: rawAmount,
            taxCodeId: nextTaxCodeId,
            whtCodeId: nextWhtCodeId,
            taxInclusive: typeof body.taxInclusive === "boolean" ? body.taxInclusive : undefined,
            asOfDate: nextDate,
          });
          nextNet = taxBreak.netAmount;
          nextTax = taxBreak.taxAmount;
          nextWht = taxBreak.whtAmount;
          nextTotal = taxBreak.payableAfterWht;
          purchaseVatCode = taxBreak.purchaseTaxAccountCode || purchaseVatCode;
          whtPayCode = taxBreak.whtAccountCode || whtPayCode;
        } else if (body.taxCodeId === null) {
          nextNet = round4Decimal(rawAmount);
          nextTax = 0;
          nextWht = 0;
          nextTotal = round4Decimal(rawAmount);
        } else {
          const origGross = existingTotal + nextWht;
          const ratio = origGross > 0 ? round4Decimal(rawAmount / (Number(existing.subTotal) || origGross)) : 1;
          nextNet = round4Decimal(rawAmount);
          nextTax = Number(existing.taxAmount) > 0 ? round4Decimal(Number(existing.taxAmount) * ratio) : 0;
          nextWht = Number(existing.whtAmount) > 0 ? round4Decimal(Number(existing.whtAmount) * ratio) : 0;
          nextTotal = round4Decimal(dSub(dAdd(nextNet, nextTax, 4), nextWht, 4));
        }
      }

      const paid = Number(existing.paidAmount);
      if (!isCreditNote && nextTotal + 0.005 < paid) {
        throw new Error(
          `AMEND_BELOW_PAID_AMOUNT: لا يمكن تقليص فاتورة المورد (${nextTotal}) لأقل من المبلغ المدفوع (${paid}).`
        );
      }

      const financialChanged =
        dateChanged ||
        Math.abs(nextTotal - existingTotal) > 0.005 ||
        Math.abs(nextTax - Number(existing.taxAmount)) > 0.005 ||
        Math.abs(nextWht - Number(existing.whtAmount)) > 0.005 ||
        nextProjectId !== existing.projectId ||
        nextSubProjectId !== existing.subProjectId ||
        nextCurrency !== existing.currency ||
        (nextDebitAccountId && nextDebitAccountId !== existing.debitAccountId);

      let nextJournalEntryId = existing.journalEntryId;

      if (financialChanged && existing.journalEntryId) {
        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: existing.journalEntryId,
          targetType: "VendorBill",
          targetId: existing.id,
          createdById: auth.actor.userId,
          reason: `تعديل فاتورة المورد ${existing.billNumber}`,
        });

        let debitAccId = nextDebitAccountId;
        if (!debitAccId) {
          const fallbackAcc = await tx.account.findUnique({
            where: { code: existing.isInventory ? controlAccounts.inventoryInputsAccount || "113201" : controlAccounts.operatingExpenseAccount || "524101" },
          });
          debitAccId = fallbackAcc?.id ?? null;
        }
        if (!debitAccId) throw new Error("DEBIT_ACCOUNT_NOT_FOUND");

        const lines = !isCreditNote
          ? [
              {
                accountId: debitAccId,
                debit: nextNet,
                currency: nextCurrency,
                exchangeRate: rate,
                memo: nextNotes || `مشتريات معدلة - ${existing.vendor.nameAr}`,
                projectId: nextProjectId,
                subProjectId: nextSubProjectId,
              },
              ...(nextTax > 0.005
                ? [{
                    accountCode: purchaseVatCode,
                    debit: nextTax,
                    currency: nextCurrency,
                    exchangeRate: rate,
                    memo: `ضريبة مدخلات معدلة - ${existing.billNumber}`,
                    projectId: nextProjectId,
                    subProjectId: nextSubProjectId,
                  }]
                : []),
              ...(nextWht > 0.005
                ? [{
                    accountCode: whtPayCode,
                    credit: nextWht,
                    currency: nextCurrency,
                    exchangeRate: rate,
                    memo: `ضريبة استقطاع معدلة - ${existing.billNumber}`,
                    projectId: nextProjectId,
                    subProjectId: nextSubProjectId,
                  }]
                : []),
              {
                accountId: existing.vendor.accountId,
                credit: nextTotal,
                currency: nextCurrency,
                exchangeRate: rate,
                memo: `ذمة دائنة - ${existing.vendor.nameAr}`,
                projectId: nextProjectId,
                subProjectId: nextSubProjectId,
              },
            ]
          : [
              {
                accountId: existing.vendor.accountId,
                debit: nextTotal,
                currency: nextCurrency,
                exchangeRate: rate,
                memo: `إشعار دائن مورد معدل ${existing.billNumber} - ${existing.vendor.nameAr}`,
                projectId: nextProjectId,
                subProjectId: nextSubProjectId,
              },
              {
                accountId: debitAccId,
                credit: nextNet,
                currency: nextCurrency,
                exchangeRate: rate,
                memo: nextNotes || `عكس مشتريات معدل - ${existing.billNumber}`,
                projectId: nextProjectId,
                subProjectId: nextSubProjectId,
              },
              ...(nextTax > 0.005
                ? [{
                    accountCode: purchaseVatCode,
                    credit: nextTax,
                    currency: nextCurrency,
                    exchangeRate: rate,
                    memo: `عكس ضريبة مدخلات معدلة - ${existing.billNumber}`,
                    projectId: nextProjectId,
                    subProjectId: nextSubProjectId,
                  }]
                : []),
              ...(nextWht > 0.005
                ? [{
                    accountCode: whtPayCode,
                    debit: nextWht,
                    currency: nextCurrency,
                    exchangeRate: rate,
                    memo: `عكس ضريبة استقطاع معدلة - ${existing.billNumber}`,
                    projectId: nextProjectId,
                    subProjectId: nextSubProjectId,
                  }]
                : []),
            ];

        const newJe = await postJournalEntry({
          tx,
          date: nextDate,
          costCenterId: existing.costCenterId ?? null,
          reference: `${existing.billNumber}-R${existing.revisionNumber + 1}`,
          narrationAr: `قيد معدل لفاتورة المورد ${existing.billNumber} - ${existing.vendor.nameAr}`,
          narrationEn: `Amended Vendor Bill ${existing.billNumber}`,
          sourceType: "VENDOR_BILL",
          sourceId: existing.id,
          projectId: nextProjectId,
          subProjectId: nextSubProjectId,
          createdById: auth.actor.userId ?? undefined,
          skipApprovalCheck: true,
          lines,
        });
        nextJournalEntryId = newJe.id;
      }

      const nextSupplierInvRaw =
        body.supplierInvoiceNumber !== undefined || body.supplierInvoiceNo !== undefined
          ? String(body.supplierInvoiceNumber ?? body.supplierInvoiceNo ?? "").trim() || null
          : existing.supplierInvoiceNumber;
      if (nextSupplierInvRaw && !isCreditNote) {
        const dupUpdate = await tx.vendorBill.findFirst({
          where: {
            id: { not: id },
            tenantSlug: existing.tenantSlug,
            vendorId: existing.vendorId,
            billType: "BILL",
            supplierInvoiceNumber: { equals: nextSupplierInvRaw, mode: "insensitive" },
            status: { notIn: ["VOIDED", "REJECTED"] },
            documentStatus: { notIn: ["VOIDED", "REJECTED"] },
          },
          select: { id: true, billNumber: true },
        });
        if (dupUpdate) {
          const canDupOverride =
            Boolean(body.overrideDuplicateSupplierInvoice) &&
            (auth.actor.userRole === "SUPER_ADMIN" || auth.actor.userRole === "CHIEF_ACCOUNTANT") &&
            Boolean(body.duplicateOverrideReason && String(body.duplicateOverrideReason).trim());
          if (!canDupOverride) {
            throw new Error(
              `DUPLICATE_SUPPLIER_INVOICE: رقم فاتورة المورد (${nextSupplierInvRaw}) مسجل مسبقاً في ${dupUpdate.billNumber}.`
            );
          }
        }
      }

      const nextDue = isCreditNote ? 0 : Math.max(0, round4Decimal(dSub(nextTotal, paid, 4)));
      const nextStatus = isCreditNote ? "PAID" : nextDue <= 0.005 ? "PAID" : paid > 0 ? "PARTIALLY_PAID" : "POSTED";

      const bill = await tx.vendorBill.update({
        where: { id },
        data: {
          projectId: nextProjectId,
          subProjectId: nextSubProjectId,
          date: nextDate,
          supplierInvoiceNumber: nextSupplierInvRaw,
          ...(body.dueDate !== undefined
            ? { dueDate: body.dueDate ? new Date(String(body.dueDate)) : null }
            : {}),
          subTotal: nextNet,
          taxAmount: nextTax,
          whtAmount: nextWht,
          totalAmount: nextTotal,
          paidAmount: isCreditNote ? nextTotal : paid,
          balanceDue: nextDue,
          status: nextStatus,
          currency: nextCurrency,
          currencyCode: nextCurrency,
          exchangeRate: rate,
          foreignAmount: nextTotal,
          baseAmount: round4Decimal(nextTotal * rate),
          revisionNumber: existing.revisionNumber + 1,
          debitAccountId: nextDebitAccountId,
          journalEntryId: nextJournalEntryId,
          notes: nextNotes,
        },
        include: { vendor: true, project: true, subProject: true },
      });

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "VendorBill",
        entityId: id,
        before: {
          date: existing.date.toISOString().slice(0, 10),
          subTotal: Number(existing.subTotal),
          taxAmount: Number(existing.taxAmount),
          whtAmount: Number(existing.whtAmount),
          totalAmount: existingTotal,
          projectId: existing.projectId,
          notes: existing.notes,
        },
        after: {
          date: bill.date.toISOString().slice(0, 10),
          subTotal: Number(bill.subTotal),
          taxAmount: Number(bill.taxAmount),
          whtAmount: Number(bill.whtAmount),
          totalAmount: Number(bill.totalAmount),
          projectId: bill.projectId,
          notes: bill.notes,
        },
      });

      return bill;
    });

    return NextResponse.json({ bill: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل فاتورة المورد";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    return jsonError(
      msg,
      msg.includes("NOT_FOUND")
        ? 404
        : msg.includes("DUPLICATE_SUPPLIER_INVOICE")
          ? 409
          : 400
    );
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, (r) => handleBillUpdate(r), { failClosed: true });
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return withIdempotency(req, (r) => handleBillUpdate(r), { failClosed: true });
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
        // Body may be empty when passing query param ?id=...
      }

      if (!id) return jsonError("يرجى تحديد معرف الفاتورة المطلوب حذفها", 400);

      const auth = await authorizeApiAction(body, r, {
        moduleId: "procurement",
        action: "delete",
      });
      if (!auth.ok) return auth.response;

      const tenantSlug = getActiveTenantSlug();
      const existing = await prisma.vendorBill.findUnique({
        where: { id },
        include: {
          paymentVouchers: {
            where: { documentStatus: { not: "VOIDED" } },
          },
        },
      });
      if (!existing) return jsonError("فاتورة المورد غير موجودة", 404);
      if (existing.status === "VOIDED" || existing.documentStatus === "VOIDED") {
        return jsonError("فاتورة المورد ملغاة مسبقاً", 400);
      }

      const isCreditNote = existing.billType === "CREDIT_NOTE";
      const isPending = existing.status === "PENDING_APPROVAL" || existing.documentStatus === "PENDING_APPROVAL";

      if (!isCreditNote && !isPending) {
        if (Number(existing.paidAmount) > 0.005 || existing.paymentVouchers.length > 0) {
          return jsonError("لا يمكن إلغاء فاتورة تم سدادها أو سداد جزء منها. يرجى إلغاء سندات الصرف المرتبطة أولاً.", 400);
        }
        const activePayments = await prisma.paymentVoucher.findMany({
          where: { tenantSlug, documentStatus: { not: "VOIDED" } },
          select: { id: true, voucherNumber: true, billId: true, allocationsJson: true },
        });
        const linkedPv = activePayments.find(
          (pv) =>
            pv.billId === id ||
            parseAllocationsJson<BillAllocationEntry>(pv.allocationsJson).some((a) => a.billId === id)
        );
        if (linkedPv) {
          return jsonError(`لا يمكن إلغاء الفاتورة لوجود سند صرف مرتبط (${linkedPv.voucherNumber}).`, 400);
        }
        const activeCreditNotes = await prisma.vendorBill.findMany({
          where: { tenantSlug, billType: "CREDIT_NOTE", status: { not: "VOIDED" }, documentStatus: { not: "VOIDED" } },
          select: { id: true, billNumber: true, originalBillId: true, allocationsJson: true },
        });
        const linkedCn = activeCreditNotes.find(
          (cn) =>
            cn.id !== id &&
            (cn.originalBillId === id ||
              parseAllocationsJson<BillAllocationEntry>(cn.allocationsJson).some((a) => a.billId === id))
        );
        if (linkedCn) {
          return jsonError(`لا يمكن إلغاء الفاتورة لوجود إشعار دائن مرتبط (${linkedCn.billNumber}).`, 400);
        }
      }

      await prisma.$transaction(async (tx) => {
        await assertCommercialPostingDateOpenTx(tx, existing.date);

        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: existing.journalEntryId,
          targetType: "VendorBill",
          targetId: existing.id,
          createdById: auth.actor.userId,
          reason: `إلغاء وعكس فاتورة مورد: ${existing.billNumber}`,
        });

        if (!isPending && existing.isInventory && !isCreditNote) {
          await reverseVendorBillStockTx(tx, {
            billId: existing.id,
            createdById: auth.actor.userId ?? undefined,
            reason: `عكس توريد مخزون عند إلغاء الفاتورة ${existing.billNumber}`,
          });
        }

        if (!isPending && isCreditNote) {
          await revertVendorCreditNoteAllocationsTx(tx, {
            id: existing.id,
            allocationsJson: existing.allocationsJson,
            originalBillId: existing.originalBillId,
            totalAmount: existing.totalAmount,
          });
        }

        if (existing.purchaseOrderId) {
          const otherActivePoBills = await tx.vendorBill.count({
            where: {
              purchaseOrderId: existing.purchaseOrderId,
              id: { not: existing.id },
              status: { not: "VOIDED" },
              documentStatus: { not: "VOIDED" },
            },
          });
          if (otherActivePoBills === 0) {
            await tx.purchaseOrder.update({
              where: { id: existing.purchaseOrderId },
              data: { status: "POSTED" },
            });
          }
        }

        await recordAuditDiffTx(tx, {
          userId: auth.actor.userId,
          action: "VOID",
          entity: "VendorBill",
          entityId: id,
          before: {
            billNumber: existing.billNumber,
            vendorId: existing.vendorId,
            totalAmount: Number(existing.totalAmount),
            status: existing.status,
            date: existing.date.toISOString().slice(0, 10),
          },
          after: {
            status: "VOIDED",
            documentStatus: "VOIDED",
            balanceDue: 0,
          },
        });

        await tx.vendorBill.update({
          where: { id },
          data: {
            status: "VOIDED",
            documentStatus: "VOIDED",
            balanceDue: 0,
          },
        });
      });

      return NextResponse.json({
        success: true,
        voided: true,
        deletedId: id,
        billNumber: existing.billNumber,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر إلغاء فاتورة المورد";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError(msg, 400);
    }
  });
});

