import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  ensureControlAccountTx,
  getControlAccountsTx,
  getExchangeRateToYER,
  parsePersistedInvoiceLineUnits,
  parsePersistedInvoiceWalkInBuyer,
  postJournalEntry,
  postSalesInvoice,
  recordAuditDiffTx,
  syncTreasuryBalancesFromGlTx,
  type DirectSalesFulfillmentMode,
} from "@/lib/accounting/ledgerService";
import { WALKIN_CASH_GUEST_CODE } from "@/lib/sales/walkInCustomerPolicy";
import { computeDocumentTaxTx } from "@/lib/accounting/taxEngine";
import { reverseSalesInvoiceStockTx } from "@/lib/inventoryGlBridge";
import { releaseReservationBucketTx } from "@/lib/inventory/stockBucketEngine";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import {
  parseAllocationsJson,
  revertSalesCreditNoteAllocationsTx,
  voidOrReverseSubledgerJeTx,
  type InvoiceAllocationEntry,
} from "@/lib/accounting/subledgerReversalHelpers";
import { dAdd, dSub, round4Decimal } from "@/lib/decimalMath";
import { mapProjectIdToSalesRevenueCode } from "@/lib/accounting/coaCatalog";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { emitWorkspaceWebhookEventBackground } from "@/lib/workspaceWebhooks";
import {
  convertDraftSalesInvoice,
  deleteDraftSalesInvoice,
  getDraftSalesInvoice,
  listDraftSalesInvoices,
  releaseDraftSoftHold,
  releaseExpiredDraftSoftHoldsTx,
  saveDraftSalesInvoice,
  type DirectSalesDraftLineInput,
} from "@/lib/sales/directSalesDraftEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const { searchParams } = new URL(req.url);
    const draftId = (searchParams.get("draftId") || "").trim();
    const statusParam = (searchParams.get("status") || "").trim().toUpperCase();
    const draftsOnly = searchParams.get("draftsOnly") === "true" || statusParam === "DRAFT";

    if (draftId) {
      const draft = await getDraftSalesInvoice({
        tenantSlug,
        draftId,
        actor: {
          userId: auth.actor.userId ?? null,
          userRole: auth.actor.userRole,
          userDisplay: auth.actor.userDisplay || "مسؤول المبيعات",
        },
      });
      if (!draft) return jsonError("مسودة الفاتورة غير موجودة", 404);
      return NextResponse.json({ success: true, draft });
    }

    if (draftsOnly) {
      const res = await listDraftSalesInvoices({
        tenantSlug,
        actor: {
          userId: auth.actor.userId ?? null,
          userRole: auth.actor.userRole,
          userDisplay: auth.actor.userDisplay || "مسؤول المبيعات",
        },
      });
      return NextResponse.json({
        success: true,
        drafts: res.drafts,
        expiredReleasedCount: res.expiredReleasedCount,
      });
    }

    const rawTake = Number(searchParams.get("limit") || searchParams.get("take") || 200);
    const take = Number.isFinite(rawTake) && rawTake > 0 ? Math.min(500, Math.floor(rawTake)) : 200;
    const rawSkip = Number(searchParams.get("offset") || searchParams.get("skip") || 0);
    const skip = Number.isFinite(rawSkip) && rawSkip >= 0 ? Math.floor(rawSkip) : 0;
    const cursor = (searchParams.get("cursor") || "").trim() || null;

    const projectId = searchParams.get("projectId");
    const includeVoided = searchParams.get("includeVoided") === "true";
    const includeDrafts = searchParams.get("includeDrafts") === "true";
    const excludedStatuses = [
      ...(!includeVoided ? ["VOIDED"] : []),
      ...(!includeDrafts ? ["DRAFT"] : []),
    ];
    const invoices = await prisma.salesInvoice.findMany({
      where: {
        tenantSlug,
        ...(excludedStatuses.length > 0
          ? { status: { notIn: excludedStatuses }, documentStatus: { notIn: excludedStatuses } }
          : {}),
        ...(projectId && projectId !== "ALL" ? { projectId } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, nameAr: true, phone: true } },
        project: { select: { id: true, code: true, nameAr: true } },
        subProject: { select: { id: true, code: true, nameAr: true } },
        harvestCycle: { select: { id: true, name: true } },
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : { skip }),
      take: take + 1,
    });
    const hasMore = invoices.length > take;
    const pageRows = hasMore ? invoices.slice(0, take) : invoices;
    const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;
    return NextResponse.json({
      invoices: pageRows.map((inv) => ({
        ...inv,
        totalAmount: Number(inv.totalAmount),
        paidAmount: Number(inv.paidAmount),
        balanceDue: Number(inv.balanceDue),
        lineUnits: parsePersistedInvoiceLineUnits(inv.allocationsJson),
        walkInBuyer: parsePersistedInvoiceWalkInBuyer(inv.allocationsJson),
        isWalkInCashGuest: inv.customer?.code === WALKIN_CASH_GUEST_CODE,
      })),
      pagination: { take, skip: cursor ? 0 : skip, hasMore, nextCursor },
    });
  } catch (error) {
    console.error("GET /api/sales/invoices error:", error);
    return jsonError("تعذر تحميل فواتير المبيعات", 500);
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
      const tenantSlug = getActiveTenantSlug();
      const draftActor = {
        userId: actor.userId ?? null,
        userRole: actor.userRole,
        userDisplay: actor.userDisplay || "مسؤول المبيعات",
      };

      const bodyAction = String(body.action || "").trim().toUpperCase();
      const requestedStatus = String(body.status || "").trim().toUpperCase();

      if (bodyAction === "RELEASE_EXPIRED_HOLDS") {
        const res = await prisma.$transaction((tx) =>
          releaseExpiredDraftSoftHoldsTx(tx, { tenantSlug, actor: draftActor })
        );
        return NextResponse.json({ success: true, ...res });
      }

      if (bodyAction === "RELEASE_DRAFT_HOLD") {
        const targetDraftId = String(body.draftId || body.id || "").trim();
        if (!targetDraftId) return jsonError("معرف المسودة مطلوب لفك الحجز المبدئي", 400);
        const res = await releaseDraftSoftHold({
          tenantSlug,
          draftId: targetDraftId,
          actor: draftActor,
        });
        return NextResponse.json({ success: true, ...res });
      }

      if (bodyAction === "SAVE_DRAFT" || requestedStatus === "DRAFT") {
        const rawDraftItems = Array.isArray(body.items)
          ? (body.items as Array<Record<string, unknown>>)
          : [];
        const draftItems: DirectSalesDraftLineInput[] = rawDraftItems.map((it) => ({
          key: it.key ? String(it.key) : undefined,
          itemId: it.itemId ? String(it.itemId).trim() : null,
          sku: it.sku ? String(it.sku).trim() : "",
          description: String(it.description || "").trim(),
          unitId: it.unitId ? String(it.unitId).trim() : null,
          unitCode: it.unitCode ? String(it.unitCode).trim() : null,
          unitLabel: it.unitLabel ? String(it.unitLabel).trim() : null,
          customUnitLabel: it.customUnitLabel ? String(it.customUnitLabel).trim() : null,
          baseUnitLabel: it.baseUnitLabel ? String(it.baseUnitLabel).trim() : null,
          factorToBase: it.factorToBase !== undefined ? Number(it.factorToBase) : undefined,
          pricingMode: it.pricingMode ? String(it.pricingMode).trim().toUpperCase() : "QTY",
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
          priceOverridden: Boolean(it.priceOverridden),
          priceOverrideReason: it.priceOverrideReason ? String(it.priceOverrideReason) : null,
          warehouseId: it.warehouseId ? String(it.warehouseId).trim() : null,
        }));
        const draft = await saveDraftSalesInvoice({
          tenantSlug,
          draftId: body.draftId ? String(body.draftId).trim() : body.id ? String(body.id).trim() : null,
          ticketId: body.ticketId ? String(body.ticketId).trim() : undefined,
          ticketLabel: body.ticketLabel ? String(body.ticketLabel).trim() : undefined,
          customerId: body.customerId ? String(body.customerId).trim() : null,
          buyerMode:
            String(body.buyerMode || "").trim().toUpperCase() === "PERMANENT"
              ? "PERMANENT"
              : String(body.buyerMode || "").trim().toUpperCase() === "WALKIN_CASH"
                ? "WALKIN_CASH"
                : undefined,
          walkInBuyerName: body.walkInBuyerName ? String(body.walkInBuyerName).trim() : null,
          walkInBuyerPhone: body.walkInBuyerPhone ? String(body.walkInBuyerPhone).trim() : null,
          warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
          fulfillmentMode:
            String(body.fulfillmentMode || "").trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
              ? "QUEUE_OUTBOUND_PICK"
              : "DIRECT_COUNTER_DISPATCH",
          settlementMode:
            String(body.settlementMode || "CASH").trim().toUpperCase() === "CREDIT"
              ? "CREDIT"
              : String(body.settlementMode || "CASH").trim().toUpperCase() === "SPLIT"
                ? "SPLIT"
                : "CASH",
          splitPaidInput: body.splitPaidInput !== undefined ? String(body.splitPaidInput) : "",
          tenderedCash:
            body.tenderedCash !== undefined && body.tenderedCash !== null && body.tenderedCash !== ""
              ? Number(body.tenderedCash)
              : null,
          treasuryAccountId: body.treasuryAccountId ? String(body.treasuryAccountId).trim() : "t1",
          preferredPaymentMethodId: body.preferredPaymentMethodId
            ? String(body.preferredPaymentMethodId).trim()
            : null,
          preferredPaymentMethodLabelAr: body.preferredPaymentMethodLabelAr
            ? String(body.preferredPaymentMethodLabelAr).trim()
            : null,
          preferredPaymentMethodChannelType: body.preferredPaymentMethodChannelType
            ? String(body.preferredPaymentMethodChannelType).trim().toUpperCase()
            : null,
          paymentReference: body.paymentReference ? String(body.paymentReference).trim() : null,
          currency: body.currency ? String(body.currency).trim().toUpperCase() : "YER",
          date: body.date ? String(body.date).trim() : undefined,
          notes: body.notes ? String(body.notes) : "",
          overrideCreditLimit: Boolean(body.overrideCreditLimit),
          creditOverrideReason: body.creditOverrideReason ? String(body.creditOverrideReason) : null,
          softHoldEnabled: Boolean(body.softHoldEnabled),
          softHoldTtlMinutes:
            body.softHoldTtlMinutes !== undefined ? Number(body.softHoldTtlMinutes) : undefined,
          softHoldExpiresAt: body.softHoldExpiresAt ? String(body.softHoldExpiresAt) : null,
          items: draftItems,
          actor: draftActor,
        });
        return NextResponse.json({ success: true, draft }, { status: 201 });
      }

      if (bodyAction === "CONVERT_DRAFT") {
        const targetDraftId = String(body.draftId || body.id || "").trim();
        if (!targetDraftId) return jsonError("معرف المسودة مطلوب للترحيل", 400);
        const converted = await convertDraftSalesInvoice({
          tenantSlug,
          draftId: targetDraftId,
          customerId: body.customerId ? String(body.customerId).trim() : null,
          buyerMode:
            String(body.buyerMode || "").trim().toUpperCase() === "PERMANENT"
              ? "PERMANENT"
              : String(body.buyerMode || "").trim().toUpperCase() === "WALKIN_CASH"
                ? "WALKIN_CASH"
                : undefined,
          walkInBuyerName: body.walkInBuyerName ? String(body.walkInBuyerName).trim() : undefined,
          walkInBuyerPhone: body.walkInBuyerPhone ? String(body.walkInBuyerPhone).trim() : undefined,
          warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
          fulfillmentMode: body.fulfillmentMode
            ? String(body.fulfillmentMode).trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
              ? "QUEUE_OUTBOUND_PICK"
              : "DIRECT_COUNTER_DISPATCH"
            : undefined,
          creditPaid:
            body.creditPaid !== undefined
              ? Number(body.creditPaid)
              : body.credit !== undefined
                ? Number(body.credit)
                : undefined,
          tenderedCash:
            body.tenderedCash !== undefined && body.tenderedCash !== null && body.tenderedCash !== ""
              ? Number(body.tenderedCash)
              : null,
          treasuryAccountId: body.treasuryAccountId ? String(body.treasuryAccountId).trim() : null,
          currency: body.currency ? String(body.currency).trim().toUpperCase() : undefined,
          date: body.date ? String(body.date).trim() : undefined,
          notes: body.notes !== undefined ? String(body.notes) : undefined,
          overrideCreditLimit:
            body.overrideCreditLimit !== undefined ? Boolean(body.overrideCreditLimit) : undefined,
          creditOverrideReason: body.creditOverrideReason ? String(body.creditOverrideReason) : null,
          actor: draftActor,
        });
        emitWorkspaceWebhookEventBackground({
          workspaceSlug: tenantSlug,
          eventType: "invoice.posted",
          data: {
            invoiceId: converted.invoice.id,
            invoiceNumber: converted.invoice.invoiceNumber,
            totalAmount: converted.invoice.totalAmount,
            currency: converted.invoice.currency,
            convertedFromDraftNumber: converted.convertedFromDraftNumber,
          },
        });
        return NextResponse.json({ success: true, ...converted }, { status: 201 });
      }

      const customerId = String(body.customerId || "").trim();
      const projectId = body.projectId ? String(body.projectId).trim() || null : null;
      const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
      const harvestCycleId = body.harvestCycleId ? String(body.harvestCycleId).trim() : null;
      const invTypeRaw = String(body.invoiceType || "INVOICE").toUpperCase();
      const invoiceType =
        invTypeRaw === "CREDIT_NOTE" || invTypeRaw === "DEBIT_NOTE" ? invTypeRaw : "INVOICE";
      const originalInvoiceId = body.originalInvoiceId ? String(body.originalInvoiceId).trim() : null;
      const allocations = Array.isArray(body.allocations)
        ? (body.allocations as Array<Record<string, unknown>>)
          .filter((a) => a.invoiceId && Number(a.amount) > 0)
          .map((a) => ({ invoiceId: String(a.invoiceId).trim(), amount: Number(a.amount) }))
        : undefined;
      const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : undefined;
      const parsedItems = rawItems?.map((it) => ({
        description: String(it.description || "صنف مبيعات").trim(),
        pricingMode: it.pricingMode ? String(it.pricingMode).trim().toUpperCase() : "QTY",
        requestedAmount:
          it.requestedAmount !== undefined && it.requestedAmount !== null && it.requestedAmount !== ""
            ? Number(it.requestedAmount)
            : null,
        quantity: Number(it.quantity) || 0,
        unitPrice: Number(it.unitPrice) || 0,
        itemId: it.itemId ? String(it.itemId).trim() : null,
        warehouseId: it.warehouseId ? String(it.warehouseId).trim() : null,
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
        taxCodeId: it.taxCodeId ? String(it.taxCodeId).trim() : null,
        whtCodeId: it.whtCodeId ? String(it.whtCodeId).trim() : null,
      }));
      const fulfillmentMode: DirectSalesFulfillmentMode =
        String(body.fulfillmentMode || "").trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
          ? "QUEUE_OUTBOUND_PICK"
          : "DIRECT_COUNTER_DISPATCH";
      const itemsTotal =
        parsedItems?.reduce((s, it) => {
          if (it.pricingMode === "AMOUNT" && Number(it.requestedAmount) > 0) {
            return s + Number(it.requestedAmount);
          }
          return s + it.quantity * it.unitPrice;
        }, 0) ?? 0;
      const amount = Number(body.amount) || itemsTotal;
      const currency = String(body.currency || "YER").toUpperCase();
      const notes = body.notes ? String(body.notes).trim() : undefined;

      if (!customerId || amount <= 0) {
        return jsonError("يرجى تحديد العميل وإدخال مبلغ أكبر من الصفر", 400);
      }

      const customAccount =
        body.customAccount && typeof body.customAccount === "object"
          ? (body.customAccount as { nameAr: string; nameEn?: string; parentCode: string; code?: string })
          : undefined;
      const revenueAccountCode = body.revenueAccountCode ? String(body.revenueAccountCode).trim() : undefined;
      const revenueAccountId = body.revenueAccountId ? String(body.revenueAccountId).trim() : undefined;
      const treasuryAccountId = body.treasuryAccountId ? String(body.treasuryAccountId).trim() : undefined;
      const sequenceNumber = body.sequenceNumber ? String(body.sequenceNumber).trim() : undefined;
      const dailyBatchLabel = body.dailyBatchLabel ? String(body.dailyBatchLabel).trim() : undefined;
      const salesOfficerId = body.salesOfficerId ? String(body.salesOfficerId).trim() : undefined;
      const salesOfficerTitle = body.salesOfficerTitle ? String(body.salesOfficerTitle).trim() : undefined;
      const overrideCreditLimit =
        Boolean(body.overrideCreditLimit) &&
        (actor.userRole === "SUPER_ADMIN" || actor.userRole === "CHIEF_ACCOUNTANT");

      const result = await postSalesInvoice({
        customerId,
        projectId,
        subProjectId,
        harvestCycleId,
        invoiceType,
        fulfillmentMode,
        originalInvoiceId,
        allocations,
        items: parsedItems,
        amount,
        currency,
        date: body.date ? String(body.date) : new Date(),
        dueDate: body.dueDate ? String(body.dueDate) : null,
        taxCodeId: body.taxCodeId ? String(body.taxCodeId).trim() : null,
        whtCodeId: body.whtCodeId ? String(body.whtCodeId).trim() : null,
        taxInclusive: Boolean(body.taxInclusive),
        overrideCreditLimit,
        notes,
        revenueAccountId,
        revenueAccountCode,
        customAccount,
        sequenceNumber,
        dailyBatchLabel,
        salesOfficerId,
        salesOfficerTitle,
        treasuryAccountId,
        costCenterId: body.costCenterId ? String(body.costCenterId) : null,
        createdById: actor.userId ?? undefined,
        tenantSlug: getActiveTenantSlug(),
      });
      emitWorkspaceWebhookEventBackground({
        workspaceSlug: getActiveTenantSlug(),
        eventType: "invoice.posted",
        data: {
          invoiceId: result.invoice.id,
          invoiceNumber: result.invoice.invoiceNumber,
          customerId: result.invoice.customerId,
          totalAmount: Number(result.invoice.totalAmount),
          currency: result.invoice.currency,
          status: result.invoice.status,
        },
      });
      return NextResponse.json(result, { status: 201 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر إصدار فاتورة المبيعات";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      if (msg.includes("DRAFT_NOT_FOUND") || msg.includes("CUSTOMER_NOT_FOUND")) {
        return jsonError(msg, 404);
      }
      const conflict =
        msg.includes("CREDIT_LIMIT_EXCEEDED") ||
        msg.includes("ALLOCATION_EXCEEDS_BALANCE_DUE") ||
        msg.includes("OVER_ALLOCATION") ||
        msg.includes("INSUFFICIENT_AVAILABLE_STOCK") ||
        msg.includes("STOCK_CONCURRENCY_CONFLICT");
      return jsonError(msg, conflict ? 409 : 400);
    }
  });
});

async function handleInvoiceUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف فاتورة المبيعات مطلوب", 400);

    const tenantSlug = getActiveTenantSlug();
    const existing = await prisma.salesInvoice.findFirst({
      where: { id, tenantSlug },
      include: { customer: true, project: true, harvestCycle: true, items: true },
    });
    if (!existing) return jsonError("فاتورة المبيعات غير موجودة", 404);

    if (existing.status === "DRAFT" && existing.documentStatus === "DRAFT") {
      const draftAuth = await authorizeApiAction(body, req, {
        moduleId: "sales",
        action: "edit",
      });
      if (!draftAuth.ok) return draftAuth.response;
      const draftActor = {
        userId: draftAuth.actor.userId ?? null,
        userRole: draftAuth.actor.userRole,
        userDisplay: draftAuth.actor.userDisplay || "مسؤول المبيعات",
      };
      const patchAction = String(body.action || "").trim().toUpperCase();
      if (patchAction === "RELEASE_DRAFT_HOLD") {
        const rel = await releaseDraftSoftHold({
          tenantSlug,
          draftId: existing.id,
          actor: draftActor,
        });
        return NextResponse.json({ success: true, ...rel });
      }
      const rawDraftItems = Array.isArray(body.items)
        ? (body.items as Array<Record<string, unknown>>)
        : [];
      const draft = await saveDraftSalesInvoice({
        tenantSlug,
        draftId: existing.id,
        ticketId: body.ticketId ? String(body.ticketId).trim() : undefined,
        ticketLabel: body.ticketLabel ? String(body.ticketLabel).trim() : undefined,
        customerId: body.customerId ? String(body.customerId).trim() : null,
        warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
        fulfillmentMode:
          String(body.fulfillmentMode || "").trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
            ? "QUEUE_OUTBOUND_PICK"
            : "DIRECT_COUNTER_DISPATCH",
        settlementMode:
          String(body.settlementMode || "CASH").trim().toUpperCase() === "CREDIT"
            ? "CREDIT"
            : String(body.settlementMode || "CASH").trim().toUpperCase() === "SPLIT"
              ? "SPLIT"
              : "CASH",
        splitPaidInput: body.splitPaidInput !== undefined ? String(body.splitPaidInput) : "",
        tenderedCash:
          body.tenderedCash !== undefined && body.tenderedCash !== null && body.tenderedCash !== ""
            ? Number(body.tenderedCash)
            : null,
        treasuryAccountId: body.treasuryAccountId ? String(body.treasuryAccountId).trim() : "t1",
        preferredPaymentMethodId: body.preferredPaymentMethodId
          ? String(body.preferredPaymentMethodId).trim()
          : null,
        preferredPaymentMethodLabelAr: body.preferredPaymentMethodLabelAr
          ? String(body.preferredPaymentMethodLabelAr).trim()
          : null,
        preferredPaymentMethodChannelType: body.preferredPaymentMethodChannelType
          ? String(body.preferredPaymentMethodChannelType).trim().toUpperCase()
          : null,
        paymentReference: body.paymentReference ? String(body.paymentReference).trim() : null,
        currency: body.currency ? String(body.currency).trim().toUpperCase() : existing.currency,
        date: body.date ? String(body.date).trim() : existing.date.toISOString().slice(0, 10),
        notes: body.notes !== undefined ? String(body.notes) : existing.notes || "",
        overrideCreditLimit: Boolean(body.overrideCreditLimit),
        creditOverrideReason: body.creditOverrideReason ? String(body.creditOverrideReason) : null,
        softHoldEnabled: Boolean(body.softHoldEnabled),
        softHoldTtlMinutes:
          body.softHoldTtlMinutes !== undefined ? Number(body.softHoldTtlMinutes) : undefined,
        softHoldExpiresAt: body.softHoldExpiresAt ? String(body.softHoldExpiresAt) : null,
        items: rawDraftItems.map((it) => ({
          key: it.key ? String(it.key) : undefined,
          itemId: it.itemId ? String(it.itemId).trim() : null,
          sku: it.sku ? String(it.sku).trim() : "",
          description: String(it.description || "").trim(),
          unitId: it.unitId ? String(it.unitId).trim() : null,
          unitCode: it.unitCode ? String(it.unitCode).trim() : null,
          unitLabel: it.unitLabel ? String(it.unitLabel).trim() : null,
          customUnitLabel: it.customUnitLabel ? String(it.customUnitLabel).trim() : null,
          baseUnitLabel: it.baseUnitLabel ? String(it.baseUnitLabel).trim() : null,
          factorToBase: it.factorToBase !== undefined ? Number(it.factorToBase) : undefined,
          pricingMode: it.pricingMode ? String(it.pricingMode).trim().toUpperCase() : "QTY",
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
          priceOverridden: Boolean(it.priceOverridden),
          priceOverrideReason: it.priceOverrideReason ? String(it.priceOverrideReason) : null,
          warehouseId: it.warehouseId ? String(it.warehouseId).trim() : null,
        })),
        actor: draftActor,
      });
      return NextResponse.json({ success: true, draft });
    }
    if (existing.status === "VOIDED" || existing.documentStatus === "VOIDED") {
      return jsonError("لا يمكن تعديل فاتورة ملغاة", 400);
    }
    if (existing.status === "PENDING_APPROVAL" || existing.documentStatus === "PENDING_APPROVAL" || existing.documentStatus === "REJECTED") {
      return jsonError("لا يمكن تعديل فاتورة قيد الاعتماد أو مرفوضة", 400);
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

    const isCreditNote = existing.invoiceType === "CREDIT_NOTE";
    const rawAmount = body.amount !== undefined ? Number(body.amount) : Number(existing.subTotal) || Number(existing.totalAmount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return jsonError("قيمة الفاتورة غير صالحة", 400);
    }
    const nextProjectId =
      body.projectId !== undefined
        ? body.projectId
          ? String(body.projectId).trim() || null
          : null
        : existing.projectId;
    const nextSubProjectId =
      body.subProjectId !== undefined
        ? body.subProjectId
          ? String(body.subProjectId).trim()
          : null
        : existing.subProjectId;
    const nextCycleId =
      body.harvestCycleId !== undefined
        ? body.harvestCycleId
          ? String(body.harvestCycleId).trim()
          : null
        : existing.harvestCycleId;
    const nextDate = body.date ? new Date(String(body.date)) : existing.date;
    const nextNotes =
      body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : existing.notes;
    const nextTaxCodeId = body.taxCodeId !== undefined ? (body.taxCodeId ? String(body.taxCodeId).trim() : null) : (existing.items?.[0]?.taxCodeId ?? null);
    const nextWhtCodeId = body.whtCodeId !== undefined ? (body.whtCodeId ? String(body.whtCodeId).trim() : null) : null;
    const taxOverrideProvided =
      body.taxCodeId !== undefined || body.whtCodeId !== undefined || body.taxInclusive !== undefined || body.amount !== undefined;

    const existingTotal = Number(existing.totalAmount);
    const updated = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, existing.date);
      if (dateChanged) {
        await assertCommercialPostingDateOpenTx(tx, nextDate);
      }

      const controlAccounts = await getControlAccountsTx(tx);
      const curr = (existing.currency || "YER").toUpperCase();
      const rate =
        !dateChanged && Number(existing.exchangeRate) > 0 && curr !== "YER"
          ? Number(existing.exchangeRate)
          : await getExchangeRateToYER(tx, curr, nextDate);

      let nextNet = Number(existing.subTotal) || existingTotal;
      let nextTax = Number(existing.taxAmount) || 0;
      let nextWht = Number(existing.whtAmount) || 0;
      let nextTotal = existingTotal;
      let salesVatCode = controlAccounts.taxPayableAccount || "214101";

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
          salesVatCode = taxBreak.salesTaxAccountCode || salesVatCode;
        } else if (body.taxCodeId === null) {
          nextNet = round4Decimal(rawAmount);
          nextTax = 0;
          nextWht = 0;
          nextTotal = round4Decimal(rawAmount);
        } else {
          // Proportionally preserve existing VAT & WHT when amount edits omit taxCodeId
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
          `AMEND_BELOW_PAID_AMOUNT: لا يمكن تقليص الفاتورة (${nextTotal}) لأقل من المبلغ المحصل (${paid}).`
        );
      }

      const financialChanged =
        dateChanged ||
        Math.abs(nextTotal - existingTotal) > 0.005 ||
        Math.abs(nextTax - Number(existing.taxAmount)) > 0.005 ||
        Math.abs(nextWht - Number(existing.whtAmount)) > 0.005 ||
        nextProjectId !== existing.projectId ||
        nextSubProjectId !== existing.subProjectId ||
        nextCycleId !== existing.harvestCycleId;

      let nextJournalEntryId = existing.journalEntryId;
      if (financialChanged && existing.journalEntryId) {
        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: existing.journalEntryId,
          targetType: "SalesInvoice",
          targetId: existing.id,
          createdById: auth.actor.userId,
          reason: `تعديل فاتورة مبيعات ${existing.invoiceNumber}`,
        });

        const revCode =
          existing.revenueAccountCode ||
          (isCreditNote ? controlAccounts.salesReturnsAccount || "411401" : mapProjectIdToSalesRevenueCode(nextProjectId));

        let whtRecAccountId: string | null = null;
        if (nextWht > 0.005) {
          const whtRecAcc = await ensureControlAccountTx(tx, controlAccounts.whtReceivableAccount || "114401", {
            nameAr: "ضريبة استقطاع من المنبع لدى العملاء",
            nameEn: "Withholding Tax Receivable",
            type: "ASSET",
            parentCode: "114400",
          });
          whtRecAccountId = whtRecAcc.id;
        }

        const lines = !isCreditNote
          ? [
            {
              accountId: existing.customer.accountId,
              debit: nextTotal,
              currency: curr,
              exchangeRate: rate,
              memo: `ذمة مدينة معدلة - ${existing.customer.nameAr}`,
              projectId: nextProjectId,
              subProjectId: nextSubProjectId,
              harvestCycleId: nextCycleId,
            },
            ...(nextWht > 0.005 && whtRecAccountId
              ? [{
                accountId: whtRecAccountId,
                debit: nextWht,
                currency: curr,
                exchangeRate: rate,
                memo: `ضريبة مستقطعة لدى العميل - ${existing.invoiceNumber}`,
                projectId: nextProjectId,
                subProjectId: nextSubProjectId,
                harvestCycleId: nextCycleId,
              }]
              : []),
            {
              accountCode: revCode,
              credit: nextNet,
              currency: curr,
              exchangeRate: rate,
              memo: nextNotes || `إيراد مبيعات معدل`,
              projectId: nextProjectId,
              subProjectId: nextSubProjectId,
              harvestCycleId: nextCycleId,
            },
            ...(nextTax > 0.005
              ? [{
                accountCode: salesVatCode,
                credit: nextTax,
                currency: curr,
                exchangeRate: rate,
                memo: `ضريبة مخرجات معدلة - ${existing.invoiceNumber}`,
                projectId: nextProjectId,
                subProjectId: nextSubProjectId,
                harvestCycleId: nextCycleId,
              }]
              : []),
          ]
          : [
            {
              accountCode: revCode,
              debit: nextNet,
              currency: curr,
              exchangeRate: rate,
              memo: nextNotes || `إشعار دائن مبيعات معدل ${existing.invoiceNumber}`,
              projectId: nextProjectId,
              subProjectId: nextSubProjectId,
              harvestCycleId: nextCycleId,
            },
            ...(nextTax > 0.005
              ? [{
                accountCode: salesVatCode,
                debit: nextTax,
                currency: curr,
                exchangeRate: rate,
                memo: `عكس ضريبة مخرجات معدلة - ${existing.invoiceNumber}`,
                projectId: nextProjectId,
                subProjectId: nextSubProjectId,
                harvestCycleId: nextCycleId,
              }]
              : []),
            ...(nextWht > 0.005 && whtRecAccountId
              ? [{
                accountId: whtRecAccountId,
                credit: nextWht,
                currency: curr,
                exchangeRate: rate,
                memo: `عكس ضريبة مستقطعة معدلة - ${existing.invoiceNumber}`,
                projectId: nextProjectId,
                subProjectId: nextSubProjectId,
                harvestCycleId: nextCycleId,
              }]
              : []),
            {
              accountId: existing.customer.accountId,
              credit: nextTotal,
              currency: curr,
              exchangeRate: rate,
              memo: `تخفيض ذمة عميل (إشعار دائن معدل) - ${existing.customer.nameAr}`,
              projectId: nextProjectId,
              subProjectId: nextSubProjectId,
              harvestCycleId: nextCycleId,
            },
          ];

        const newJe = await postJournalEntry({
          tx,
          date: nextDate,
          costCenterId: existing.costCenterId ?? null,
          reference: `${existing.invoiceNumber}-R${existing.revisionNumber + 1}`,
          narrationAr: `قيد معدل لفاتورة مبيعات ${existing.invoiceNumber} - ${existing.customer.nameAr}`,
          narrationEn: `Amended Sales Invoice ${existing.invoiceNumber}`,
          sourceType: "SALES_INVOICE",
          sourceId: existing.id,
          projectId: nextProjectId,
          subProjectId: nextSubProjectId,
          createdById: auth.actor.userId ?? undefined,
          skipApprovalCheck: true,
          lines,
        });
        nextJournalEntryId = newJe.id;
      }

      const nextDue = isCreditNote ? 0 : Math.max(0, round4Decimal(dSub(nextTotal, paid, 4)));
      const invoice = await tx.salesInvoice.update({
        where: { id },
        data: {
          projectId: nextProjectId,
          subProjectId: nextSubProjectId,
          harvestCycleId: nextCycleId,
          date: nextDate,
          subTotal: nextNet,
          taxAmount: nextTax,
          whtAmount: nextWht,
          totalAmount: nextTotal,
          paidAmount: isCreditNote ? nextTotal : paid,
          balanceDue: nextDue,
          exchangeRate: rate,
          foreignAmount: nextTotal,
          baseAmount: round4Decimal(nextTotal * rate),
          revisionNumber: existing.revisionNumber + 1,
          status: isCreditNote ? "PAID" : nextDue <= 0.005 ? "PAID" : paid > 0 ? "PARTIALLY_PAID" : "POSTED",
          notes: nextNotes,
          journalEntryId: nextJournalEntryId,
        },
        include: { customer: true, project: true, harvestCycle: true },
      });

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "SalesInvoice",
        entityId: id,
        before: {
          date: existing.date.toISOString().slice(0, 10),
          subTotal: Number(existing.subTotal),
          taxAmount: Number(existing.taxAmount),
          whtAmount: Number(existing.whtAmount),
          totalAmount: existingTotal,
          projectId: existing.projectId,
        },
        after: {
          date: invoice.date.toISOString().slice(0, 10),
          subTotal: Number(invoice.subTotal),
          taxAmount: Number(invoice.taxAmount),
          whtAmount: Number(invoice.whtAmount),
          totalAmount: Number(invoice.totalAmount),
          projectId: invoice.projectId,
        },
      });

      return invoice;
    });

    return NextResponse.json({ invoice: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل فاتورة المبيعات";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    return jsonError(msg, 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, (r) => handleInvoiceUpdate(r), { failClosed: true });
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return withIdempotency(req, (r) => handleInvoiceUpdate(r), { failClosed: true });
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
        // Optional body when id passed as query param
      }
      if (!id) return jsonError("يرجى تحديد معرف فاتورة المبيعات المطلوب إلغاؤها", 400);

      const auth = await authorizeApiAction(body, r, {
        moduleId: "sales",
        action: "delete",
      });
      if (!auth.ok) return auth.response;

      const tenantSlug = getActiveTenantSlug();
      const existing = await prisma.salesInvoice.findFirst({
        where: { id, tenantSlug },
      });
      if (!existing) return jsonError("فاتورة المبيعات غير موجودة", 404);

      if (existing.status === "DRAFT" && existing.documentStatus === "DRAFT") {
        const deleted = await deleteDraftSalesInvoice({
          tenantSlug,
          draftId: existing.id,
          actor: {
            userId: auth.actor.userId ?? null,
            userRole: auth.actor.userRole,
            userDisplay: auth.actor.userDisplay || "مسؤول المبيعات",
          },
        });
        return NextResponse.json({
          success: true,
          draftDeleted: true,
          ...deleted,
        });
      }
      if (existing.status === "VOIDED" || existing.documentStatus === "VOIDED") {
        return jsonError("فاتورة المبيعات ملغاة مسبقاً", 400);
      }

      const isCreditNote = existing.invoiceType === "CREDIT_NOTE";
      const isPending = existing.status === "PENDING_APPROVAL" || existing.documentStatus === "PENDING_APPROVAL";

      if (!isCreditNote && !isPending) {
        if (Number(existing.paidAmount) > 0.005) {
          return jsonError("لا يمكن إلغاء فاتورة مبيعات تم تحصيلها أو تحصيل جزء منها. يرجى إلغاء سندات القبض المرتبطة أولاً.", 400);
        }
        const activeReceipts = await prisma.receiptVoucher.findMany({
          where: { tenantSlug, documentStatus: { not: "VOIDED" } },
          select: { id: true, voucherNumber: true, invoiceId: true, allocationsJson: true },
        });
        const linkedRcp = activeReceipts.find(
          (rcp) =>
            rcp.invoiceId === id ||
            parseAllocationsJson<InvoiceAllocationEntry>(rcp.allocationsJson).some((a) => a.invoiceId === id)
        );
        if (linkedRcp) {
          return jsonError(`لا يمكن إلغاء الفاتورة لوجود سند قبض مرتبط (${linkedRcp.voucherNumber}).`, 400);
        }
        const activeCreditNotes = await prisma.salesInvoice.findMany({
          where: { tenantSlug, invoiceType: "CREDIT_NOTE", status: { not: "VOIDED" }, documentStatus: { not: "VOIDED" } },
          select: { id: true, invoiceNumber: true, originalInvoiceId: true, allocationsJson: true },
        });
        const linkedCn = activeCreditNotes.find(
          (cn) =>
            cn.id !== id &&
            (cn.originalInvoiceId === id ||
              parseAllocationsJson<InvoiceAllocationEntry>(cn.allocationsJson).some((a) => a.invoiceId === id))
        );
        if (linkedCn) {
          return jsonError(`لا يمكن إلغاء الفاتورة لوجود إشعار دائن مرتبط (${linkedCn.invoiceNumber}).`, 400);
        }
      }

      await prisma.$transaction(async (tx) => {
        await assertCommercialPostingDateOpenTx(tx, existing.date);

        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: existing.journalEntryId,
          targetType: "SalesInvoice",
          targetId: existing.id,
          createdById: auth.actor.userId,
          reason: `إلغاء وعكس فاتورة مبيعات: ${existing.invoiceNumber}`,
        });

        if (existing.cogsJournalEntryId) {
          await voidOrReverseSubledgerJeTx(tx, {
            journalEntryId: existing.cogsJournalEntryId,
            targetType: "SalesInvoice",
            targetId: existing.id,
            createdById: auth.actor.userId,
            reason: `عكس تكلفة مبيعات عند إلغاء الفاتورة: ${existing.invoiceNumber}`,
          });
        }

        if (!isPending && !isCreditNote) {
          await reverseSalesInvoiceStockTx(tx, {
            invoiceNumber: existing.invoiceNumber,
            createdById: auth.actor.userId ?? undefined,
            reason: `استرداد مخزون عند إلغاء الفاتورة ${existing.invoiceNumber}`,
          });

          // Release any queued outbound reservations created via QUEUE_OUTBOUND_PICK
          const queuedOutbounds = await tx.commercialOutboundOrder.findMany({
            where: {
              tenantSlug,
              requestId: existing.id,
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
                  postingDate: existing.date,
                  referenceId: existing.invoiceNumber,
                  actor: {
                    userId: auth.actor.userId ?? null,
                    userDisplay: auth.actor.userDisplay || "مسؤول المبيعات",
                    userRole: auth.actor.userRole,
                  },
                });
              }
            }
            await tx.commercialOutboundOrder.update({
              where: { id: out.id },
              data: { status: "cancelled", notes: `${out.notes || ""} [ملغى مع الفاتورة]` },
            });
          }
        }

        if (!isPending && isCreditNote) {
          await revertSalesCreditNoteAllocationsTx(tx, {
            id: existing.id,
            allocationsJson: existing.allocationsJson,
            originalInvoiceId: existing.originalInvoiceId,
            totalAmount: existing.totalAmount,
          });
        }

        await tx.salesInvoice.update({
          where: { id },
          data: { status: "VOIDED", documentStatus: "VOIDED", balanceDue: 0 },
        });
        await syncTreasuryBalancesFromGlTx(tx);
        await syncPublishedCatalogStockTx(tx).catch(() => null);

        await recordAuditDiffTx(tx, {
          userId: auth.actor.userId,
          action: "VOID",
          entity: "SalesInvoice",
          entityId: id,
          before: {
            invoiceNumber: existing.invoiceNumber,
            totalAmount: Number(existing.totalAmount),
            status: existing.status,
            documentStatus: existing.documentStatus,
          },
          after: { status: "VOIDED", documentStatus: "VOIDED", balanceDue: 0 },
        });
      });

      return NextResponse.json({
        success: true,
        voided: true,
        deletedId: id,
        invoiceNumber: existing.invoiceNumber,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر إلغاء فاتورة المبيعات";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError(msg, 400);
    }
  });
});

