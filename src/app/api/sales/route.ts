import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { computeSaleTotals } from "@/lib/formulas";
import {
  postCustomerReceipt,
  postSalesInvoice,
  updateSaleTransactionAtomic,
  type DirectSalesFulfillmentMode,
} from "@/lib/accounting/ledgerService";
import {
  resolveDirectSaleCustomerPolicyTx,
  WALKIN_CASH_GUEST_DEFAULT_LABEL,
} from "@/lib/sales/walkInCustomerPolicy";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  appendAuditLogTx,
  findHarvestCycle,
  getBootstrapState,
} from "@/lib/serverBootstrap";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { validateHarvestStockForSaleTx } from "@/lib/harvestStockGuard";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import {
  auditDirectSaleOverridesTx,
  computeTenderedCashSummary,
  consumeDraftHoldInsideTx,
  type PriceOverrideAuditItem,
} from "@/lib/sales/directSalesDraftEngine";
import {
  normalizeLinePricingMode,
  resolveLineAmountPricing,
} from "@/lib/sales/amountPricingEngine";
import { dAdd, dMul, round2Decimal, round4Decimal } from "@/lib/decimalMath";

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

    const rawProjectId = String(body.projectId || "").trim();
    const projectId = rawProjectId || null;
    const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
    const harvestName = String(body.harvest || "").trim() || "مبيعات تجارية مباشرة";
    const productGrade = String(body.grade || "صنف تجاري").trim();
    const explicitCustomerId = body.customerId ? String(body.customerId).trim() : null;
    const rawBuyerMode = String(body.buyerMode || "").trim().toUpperCase();
    const buyerMode: "WALKIN_CASH" | "PERMANENT" | null =
      rawBuyerMode === "WALKIN_CASH"
        ? "WALKIN_CASH"
        : rawBuyerMode === "PERMANENT"
          ? "PERMANENT"
          : null;
    const walkInBuyerName = String(body.walkInBuyerName ?? body.customer ?? "").trim();
    const walkInBuyerPhone = String(body.walkInBuyerPhone ?? body.phone ?? "").trim();
    const customerName = walkInBuyerName;
    const customerPhone = walkInBuyerPhone;
    const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : undefined;
    let bundlesFromItems = 0;
    let totalFromItems = 0;
    if (rawItems) {
      for (const it of rawItems) {
        const mode = normalizeLinePricingMode(it.pricingMode);
        const up = Math.max(0, round2Decimal(Number(it.unitPrice) || 0));
        if (mode === "AMOUNT" && Number(it.requestedAmount) > 0 && up > 0) {
          const calc = resolveLineAmountPricing({
            pricingMode: "AMOUNT",
            unitPrice: up,
            requestedAmount: Number(it.requestedAmount),
          });
          if (calc.ok) {
            bundlesFromItems = dAdd(bundlesFromItems, calc.derivedQty, 4);
            totalFromItems = dAdd(totalFromItems, calc.effectiveLineTotal, 2);
            continue;
          }
        }
        const q = Math.max(0, round4Decimal(Number(it.quantity) || 0));
        bundlesFromItems = dAdd(bundlesFromItems, q, 4);
        totalFromItems = dAdd(totalFromItems, round2Decimal(dMul(q, up, 4)), 2);
      }
    }
    const bundlesCount =
      rawItems && rawItems.length > 0
        ? Math.max(1, Math.round(bundlesFromItems))
        : Math.max(0, Math.round(Number(body.bundles) || 0));
    const unitPrice =
      rawItems && rawItems.length > 0 && bundlesCount > 0
        ? Math.round((totalFromItems / bundlesCount) * 10000) / 10000
        : Number(body.price) || 0;
    const creditPaid = Math.max(0, Number(body.credit) || 0);
    const tenderedCashInput =
      body.tenderedCash !== undefined && body.tenderedCash !== null && body.tenderedCash !== ""
        ? Number(body.tenderedCash)
        : null;
    const sourceDraftId = body.draftId ? String(body.draftId).trim() : null;
    const creditOverrideReason = body.creditOverrideReason
      ? String(body.creditOverrideReason).trim()
      : null;
    const explicitPriceOverrides: PriceOverrideAuditItem[] | undefined = Array.isArray(body.priceOverrides)
      ? (body.priceOverrides as Array<Record<string, unknown>>)
          .filter((o) => o && typeof o === "object")
          .map((o) => ({
            itemId: o.itemId ? String(o.itemId).trim() : null,
            sku: String(o.sku || ""),
            description: String(o.description || ""),
            unitCode: String(o.unitCode || "PIECE").toUpperCase(),
            listPrice: Number(o.listPrice) || 0,
            overriddenPrice: Number(o.overriddenPrice) || 0,
            delta: Math.round(((Number(o.overriddenPrice) || 0) - (Number(o.listPrice) || 0)) * 100) / 100,
            reason: o.reason ? String(o.reason).trim() : null,
          }))
      : undefined;
    const saleDate = String(body.date || new Date().toISOString().slice(0, 10));
    const currency = String(body.currency || "YER").trim().toUpperCase() || "YER";
    const fulfillmentMode: DirectSalesFulfillmentMode =
      String(body.fulfillmentMode || "").trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
        ? "QUEUE_OUTBOUND_PICK"
        : "DIRECT_COUNTER_DISPATCH";
    const receiptVoucherNo =
      String(body.voucherNo || "").trim() || `RV-${Math.floor(100 + Math.random() * 900)}`;
    const notes = String(body.notes || "").trim();

    const legacyTotals = computeSaleTotals(bundlesCount, unitPrice, creditPaid);
    const totalAmount = rawItems && rawItems.length > 0 ? Math.round(totalFromItems * 10000) / 10000 : legacyTotals.totalAmount;
    const debitReceivable = Math.max(0, Math.round((totalAmount - creditPaid) * 10000) / 10000);
    if (creditPaid > totalAmount + 0.01 && totalAmount > 0) {
      return jsonError("المبلغ المحصل نقداً لا يمكن أن يتجاوز إجمالي الفاتورة", 400);
    }
    const isWalkInCashSubmission =
      (buyerMode === "WALKIN_CASH" || (!explicitCustomerId && !customerName)) &&
      debitReceivable <= 0.005;
    if (!customerName && !explicitCustomerId && !isWalkInCashSubmission) {
      return jsonError(
        debitReceivable > 0.005
          ? "CREDIT_REQUIRES_PERMANENT_CUSTOMER: البيع الآجل أو المقسم يتطلب اختيار عميل دائم أو إدخال اسم ورقم جوال العميل للترقية التلقائية إلى حساب ذمم (112190xxx)."
          : "يرجى إدخال اسم العميل أو اختياره من الدليل",
        400
      );
    }
    const treasuryAccountId = body.treasuryAccountId ? String(body.treasuryAccountId).trim() : "t1";
    const revenueAccountCode = body.revenueAccountCode ? String(body.revenueAccountCode).trim() : undefined;
    const revenueAccountId = body.revenueAccountId ? String(body.revenueAccountId).trim() : undefined;
    const customAccount =
      body.customAccount && typeof body.customAccount === "object"
        ? (body.customAccount as { nameAr: string; nameEn?: string; parentCode: string; code?: string })
        : undefined;

    const result = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, saleDate);

      const activeTenantSlug = getActiveTenantSlug();
      const consumedDraft = sourceDraftId
        ? await consumeDraftHoldInsideTx(tx, {
            tenantSlug: activeTenantSlug,
            draftId: sourceDraftId,
            actor: {
              userId: actor.userId ?? null,
              userRole: actor.userRole,
              userDisplay: actor.userDisplay || "مسؤول المبيعات",
            },
          })
        : null;

      const year = new Date(saleDate).getFullYear() || 2026;
      const prefix = `SO-${year}-`;
      const countThisYear = await tx.saleTransaction.count({
        where: { sequenceNumber: { startsWith: prefix } },
      });
      let seqNum = countThisYear + 1;
      let sequenceNumber = body.sequenceNumber
        ? String(body.sequenceNumber).trim()
        : `${prefix}${String(seqNum).padStart(4, "0")}`;

      while (await tx.saleTransaction.findFirst({ where: { sequenceNumber } })) {
        seqNum++;
        sequenceNumber = `${prefix}${String(seqNum).padStart(4, "0")}`;
      }

      const dailyBatchLabel = body.dailyBatchLabel
        ? String(body.dailyBatchLabel).trim()
        : body.batch
        ? String(body.batch).trim()
        : `عملية بيع #${seqNum}`;

      const salesOfficerId = body.salesOfficerId
        ? String(body.salesOfficerId).trim()
        : actor.userId || null;
      const salesOfficerTitle = body.salesOfficerTitle
        ? String(body.salesOfficerTitle).trim()
        : actor.userDisplay || "مسؤول المبيعات";

      const cycle = projectId ? await findHarvestCycle(tx, projectId, harvestName) : null;
      const costCenterId = body.costCenterId ? String(body.costCenterId).trim() : null;
      const customerResolution = await resolveDirectSaleCustomerPolicyTx(tx, {
        tenantSlug: activeTenantSlug,
        explicitCustomerId,
        buyerMode,
        walkInBuyerName: customerName,
        walkInBuyerPhone: customerPhone,
        totalAmount,
        creditPaid,
        costCenterId,
        sourceReference: sequenceNumber,
        actor: {
          userId: actor.userId ?? null,
          userRole: actor.userRole,
          userDisplay: actor.userDisplay || "مسؤول المبيعات",
        },
      });
      const resolvedCustomer = customerResolution.customer;
      const displayBuyerName = customerResolution.isWalkInCashGuest
        ? customerResolution.walkInBuyerName || WALKIN_CASH_GUEST_DEFAULT_LABEL
        : resolvedCustomer.nameAr || resolvedCustomer.name;
      const displayBuyerPhone = customerResolution.isWalkInCashGuest
        ? customerResolution.walkInBuyerPhone
        : resolvedCustomer.phone || customerResolution.walkInBuyerPhone;

      let journalEntryId: string | null = null;
      let finalRevenueCode = revenueAccountCode || "411101";
      let postedInvoice: {
        id: string;
        invoiceNumber: string;
        totalAmount: number;
        paidAmount: number;
        balanceDue: number;
        currency: string;
        cogsJournalEntryId: string | null;
      } | null = null;
      let postedReceipt: { id: string; voucherNumber: string; amount: number } | null = null;
      let queuedOutboundOrder: {
        id: string;
        outboundNumber: string;
        warehouseId: string;
        status: string;
      } | null = null;

      const itemId = body.itemId ? String(body.itemId).trim() : null;
      const warehouseId = body.warehouseId ? String(body.warehouseId).trim() : null;
      const taxCodeId = body.taxCodeId ? String(body.taxCodeId).trim() : null;
      const whtCodeId = body.whtCodeId ? String(body.whtCodeId).trim() : null;
      const taxInclusive = Boolean(body.taxInclusive);
      const dueDate = body.dueDate ? String(body.dueDate) : null;
      const overrideCreditLimit =
        Boolean(body.overrideCreditLimit) &&
        (actor.userRole === "SUPER_ADMIN" || actor.userRole === "CHIEF_ACCOUNTANT");
      const parsedItems = rawItems
        ? rawItems.map((it) => ({
            description: String(it.description || dailyBatchLabel).trim(),
            pricingMode: normalizeLinePricingMode(it.pricingMode),
            requestedAmount:
              it.requestedAmount !== undefined && it.requestedAmount !== null && it.requestedAmount !== ""
                ? Number(it.requestedAmount)
                : null,
            quantity: Number(it.quantity) || 0,
            unitPrice: Number(it.unitPrice) || 0,
            listUnitPrice:
              it.listUnitPrice !== undefined && it.listUnitPrice !== null
                ? Number(it.listUnitPrice)
                : null,
            priceOverrideReason: it.priceOverrideReason ? String(it.priceOverrideReason).trim() : null,
            itemId: it.itemId ? String(it.itemId).trim() : null,
            warehouseId: it.warehouseId ? String(it.warehouseId).trim() : warehouseId,
            unitId: it.unitId ? String(it.unitId).trim() : null,
            unitCode: it.unitCode ? String(it.unitCode).trim() : null,
            unitLabel: it.customUnitLabel
              ? String(it.customUnitLabel).trim()
              : it.unitLabel
                ? String(it.unitLabel).trim()
                : null,
            factorToBase:
              it.factorToBase !== undefined && it.factorToBase !== null && Number(it.factorToBase) > 0
                ? Number(it.factorToBase)
                : null,
            taxCodeId: it.taxCodeId ? String(it.taxCodeId).trim() : taxCodeId,
          }))
        : itemId && bundlesCount > 0
        ? [
            {
              description: `${dailyBatchLabel} (${productGrade})`,
              quantity: bundlesCount,
              unitPrice,
              listUnitPrice: null,
              priceOverrideReason: null,
              itemId,
              warehouseId,
              unitId: body.unitId ? String(body.unitId).trim() : null,
              unitCode: body.unitCode ? String(body.unitCode).trim() : null,
              unitLabel: body.unitLabel ? String(body.unitLabel).trim() : null,
              factorToBase:
                body.factorToBase !== undefined && Number(body.factorToBase) > 0
                  ? Number(body.factorToBase)
                  : null,
              taxCodeId,
            },
          ]
        : undefined;

      if (totalAmount > 0) {
        const invRes = await postSalesInvoice({
          tx,
          customerId: resolvedCustomer.id,
          projectId,
          subProjectId,
          harvestCycleId: cycle?.id ?? null,
          fulfillmentMode,
          items: parsedItems,
          amount: totalAmount,
          currency,
          date: new Date(`${saleDate}T10:00:00Z`),
          dueDate,
          taxCodeId,
          whtCodeId,
          taxInclusive,
          overrideCreditLimit,
          creditPaidImmediate: creditPaid,
          notes: notes || `${dailyBatchLabel} (${bundlesCount} × ${unitPrice})`,
          sequenceNumber,
          dailyBatchLabel,
          salesOfficerId,
          salesOfficerTitle,
          revenueAccountId,
          revenueAccountCode,
          customAccount,
          treasuryAccountId,
          costCenterId,
          createdById: actor.userId ?? undefined,
          tenantSlug: activeTenantSlug,
          walkInBuyer: customerResolution.isWalkInCashGuest
            ? {
                name: displayBuyerName,
                phone: displayBuyerPhone,
                isWalkInCashGuest: true,
              }
            : null,
        });
        journalEntryId = invRes.journalEntry.id;
        finalRevenueCode = invRes.invoice.revenueAccountCode || finalRevenueCode;
        queuedOutboundOrder = invRes.outboundOrder ?? null;
        postedInvoice = {
          id: invRes.invoice.id,
          invoiceNumber: invRes.invoice.invoiceNumber,
          totalAmount: Number(invRes.invoice.totalAmount),
          paidAmount: Number(invRes.invoice.paidAmount),
          balanceDue: Number(invRes.invoice.balanceDue),
          currency: invRes.invoice.currency,
          cogsJournalEntryId: invRes.cogsJournalEntryId,
        };

        // Single canonical ReceiptVoucher when cash/split payment is collected at sale (never creates duplicate InstallmentVoucher)
        if (creditPaid > 0) {
          const rcpRes = await postCustomerReceipt({
            tx,
            customerId: resolvedCustomer.id,
            invoiceId: invRes.invoice.id,
            projectId,
            subProjectId,
            treasuryId: treasuryAccountId,
            amount: creditPaid,
            currency,
            date: new Date(`${saleDate}T10:05:00Z`),
            referenceNumber: receiptVoucherNo,
            notes: `تحصيل عند البيع المباشر (${receiptVoucherNo})`,
            createdById: actor.userId ?? undefined,
            tenantSlug: activeTenantSlug,
          });
          postedReceipt = {
            id: rcpRes.receipt.id,
            voucherNumber: rcpRes.receipt.voucherNumber,
            amount: Number(rcpRes.receipt.amount),
          };
          postedInvoice.paidAmount = Math.min(postedInvoice.totalAmount, creditPaid);
          postedInvoice.balanceDue = Math.max(0, postedInvoice.totalAmount - postedInvoice.paidAmount);
        }
      }

      const stockGuard =
        projectId && bundlesCount > 0 && (!parsedItems || parsedItems.length === 0)
          ? await validateHarvestStockForSaleTx(tx, {
              projectId,
              subProjectId,
              harvestName,
              productGrade,
              requestedBundles: bundlesCount,
              allowNegativeStock: Boolean(body.allowNegativeStock),
              actorRole: actor.userRole,
            })
          : { overridden: false, hasTrackedBatches: false, availableBundles: 0, shortageBundles: 0 };

      const sale = await tx.saleTransaction.create({
        data: {
          sequenceNumber,
          dailyBatchLabel,
          salesOfficerId,
          salesOfficerTitle,
          revenueAccountCode: finalRevenueCode,
          treasuryAccountId,
          projectId,
          subProjectId,
          harvestCycleId: cycle?.id ?? null,
          harvestName,
          saleBatchLabel: dailyBatchLabel,
          customerId: resolvedCustomer.id,
          customerName: displayBuyerName,
          customerPhone: displayBuyerPhone,
          productGrade,
          bundlesCount,
          unitPrice,
          totalAmount,
          creditPaid,
          debitReceivable,
          saleDate,
          receiptVoucherNo: postedReceipt?.voucherNumber || receiptVoucherNo,
          notes,
          journalEntryId,
        },
      });

      if (stockGuard.overridden) {
        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "تجاوز رصيد مخزون الدفعة السالب (اعتماد محاسبي)",
          entityReference: sale.id,
          details: `${harvestName} (${productGrade}) — متاح ${stockGuard.availableBundles}، مباع ${bundlesCount}، عجز ${stockGuard.shortageBundles} ${body.negativeStockReason ? `(${String(body.negativeStockReason).trim()})` : ""}`,
        });
      }

      const cashSummary = computeTenderedCashSummary({
        paidAmount: creditPaid,
        tenderedCash: tenderedCashInput,
      });

      const overrideAudit = await auditDirectSaleOverridesTx(tx, {
        tenantSlug: activeTenantSlug,
        entityReference: postedInvoice?.id || sale.id,
        invoiceNumber: postedInvoice?.invoiceNumber || sequenceNumber,
        customerName: resolvedCustomer.nameAr || resolvedCustomer.name,
        currency,
        items: parsedItems,
        explicitPriceOverrides,
        creditLimitOverridden: overrideCreditLimit,
        creditLimit: Number(resolvedCustomer.creditLimit || 0),
        creditOverrideReason,
        tenderedCash: cashSummary.tenderedCash,
        changeDue: cashSummary.changeDue,
        actor: {
          userId: actor.userId ?? null,
          userRole: actor.userRole,
          userDisplay: actor.userDisplay || "مسؤول المبيعات",
        },
      });

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "إضافة عملية بيع",
        entityReference: sale.id,
        details: `${resolvedCustomer.nameAr || resolvedCustomer.name} — ${sequenceNumber} / ${postedInvoice?.invoiceNumber || dailyBatchLabel} (${totalAmount.toLocaleString("en-US")} ${currency}، مسدد ${creditPaid.toLocaleString("en-US")}، ${fulfillmentMode}${consumedDraft ? `، محول من ${consumedDraft.draftNumber}` : ""}${cashSummary.tenderedCash !== null ? `، مستلم ${cashSummary.tenderedCash} / باقي ${cashSummary.changeDue}` : ""})`,
      });

      await syncPublishedCatalogStockTx(tx).catch(() => null);

      return {
        sale,
        invoice: postedInvoice,
        receipt: postedReceipt,
        outboundOrder: queuedOutboundOrder,
        tenderedCash: cashSummary.tenderedCash,
        changeDue: cashSummary.changeDue,
        priceOverridesCount: overrideAudit.priceOverrides.length,
        creditOverrideLogged: overrideAudit.creditOverrideLogged,
        convertedFromDraftNumber: consumedDraft?.draftNumber ?? null,
        isWalkInCashGuest: customerResolution.isWalkInCashGuest,
        walkInBuyerName: displayBuyerName,
        walkInBuyerPhone: displayBuyerPhone,
        customerAccountCode: resolvedCustomer.accountCode,
        promotedCustomer:
          customerResolution.wasAutoPromotedOnCredit || customerResolution.reusedExistingByPhone
            ? {
                id: resolvedCustomer.id,
                code: resolvedCustomer.code,
                nameAr: resolvedCustomer.nameAr,
                phone: resolvedCustomer.phone,
                accountCode: resolvedCustomer.accountCode,
                wasAutoPromotedOnCredit: customerResolution.wasAutoPromotedOnCredit,
                reusedExistingByPhone: customerResolution.reusedExistingByPhone,
              }
            : null,
      };
    });

    const state = await getBootstrapState();
    return NextResponse.json(
      {
        createdId: result.sale.id,
        invoice: result.invoice,
        receipt: result.receipt,
        outboundOrder: result.outboundOrder,
        tenderedCash: result.tenderedCash,
        changeDue: result.changeDue,
        priceOverridesCount: result.priceOverridesCount,
        creditOverrideLogged: result.creditOverrideLogged,
        convertedFromDraftNumber: result.convertedFromDraftNumber,
        isWalkInCashGuest: result.isWalkInCashGuest,
        walkInBuyerName: result.walkInBuyerName,
        walkInBuyerPhone: result.walkInBuyerPhone,
        customerAccountCode: result.customerAccountCode,
        promotedCustomer: result.promotedCustomer,
        state,
      },
      { status: 201 }
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر حفظ عملية البيع";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    if (msg.includes("NEGATIVE_STOCK_OVERRIDE_FORBIDDEN")) {
      return jsonError(msg, 403);
    }
    if (
      msg.includes("CREDIT_LIMIT_EXCEEDED") ||
      msg.includes("NEGATIVE_STOCK_BLOCKED") ||
      msg.includes("INSUFFICIENT_STOCK") ||
      msg.includes("DUPLICATE_COLLECTION_DOCUMENT")
    ) {
      return jsonError(msg, msg.includes("DUPLICATE_COLLECTION_DOCUMENT") ? 409 : 400);
    }
    console.error("POST /api/sales error:", error);
    return jsonError(msg, 500);
  }
  });
});

async function handleSalePatch(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف عملية البيع مطلوب للتعديل", 400);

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
            ? String(body.subProjectId).trim()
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

    const state = await getBootstrapState();
    return NextResponse.json({ sale: updated, state });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل عملية البيع";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    if (msg.includes("NEGATIVE_STOCK_OVERRIDE_FORBIDDEN")) return jsonError(msg, 403);
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handleSalePatch(req);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handleSalePatch(req);
});
