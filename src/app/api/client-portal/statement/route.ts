import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveAuthenticatedClient } from "@/lib/clientPortal/clientAuth";
import {
  getClientPortalFinancialSnapshot,
  getClientPortalNotifications,
} from "@/lib/clientPortal/portalService";
import {
  getClientPortalInvoiceLines,
  listClientPortalAfterSaleRequests,
  normalizeAfterSaleRequestType,
  submitClientPortalAfterSaleRequest,
} from "@/lib/sales/afterSaleControlEngine";
import {
  isCustomerCreditEligibleTx,
  listClientPortalPaymentDeclarations,
  listTenantPublicPaymentMethods,
  submitClientPortalPaymentDeclaration,
} from "@/lib/payments/tenantPaymentMethodProjection";
import { withIdempotency } from "@/lib/idempotencyGuard";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/client-portal/statement
 * Strictly resolves only the authenticated client's own bills & account statement
 * within the resolved tenant workspace. Zero cross-client or cost leakage.
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await resolveAuthenticatedClient(req);
    if (!auth.ok) return jsonError(auth.error, auth.status);

    if (auth.account.status !== "ACTIVE") {
      return jsonError("حسابك قيد المراجعة — لا يمكن عرض الفواتير وكشف الحساب قبل التفعيل", 403);
    }

    const { searchParams } = new URL(req.url);
    const actionParam = (searchParams.get("action") || "").trim().toLowerCase();
    if (actionParam === "invoice_lines") {
      const invoiceId = (searchParams.get("invoiceId") || "").trim();
      if (!invoiceId) return jsonError("معرف الفاتورة مطلوب.", 400);
      const detail = await getClientPortalInvoiceLines({
        tenantSlug: auth.scope.tenantSlug,
        customerId: auth.account.customerId,
        invoiceId,
      });
      if (!detail) {
        return jsonError("الفاتورة غير موجودة أو غير مصرح بعرضها.", 404);
      }
      return NextResponse.json({ success: true, invoice: detail });
    }

    const fromDate = (searchParams.get("fromDate") || "").trim() || undefined;
    const toDate = (searchParams.get("toDate") || "").trim() || undefined;
    const search = (searchParams.get("search") || searchParams.get("q") || "").trim().toLowerCase();
    const page = searchParams.get("page") ? Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1) : null;
    const pageSize = Math.min(200, Math.max(1, Number.parseInt(searchParams.get("pageSize") || "50", 10) || 50));

    const [snapshot, notifications, afterSaleRequests, creditCheck, paymentDeclarations] =
      await Promise.all([
        getClientPortalFinancialSnapshot({
          customerId: auth.account.customerId,
          fromDate,
          toDate,
        }),
        getClientPortalNotifications(auth.account.id),
        listClientPortalAfterSaleRequests({
          tenantSlug: auth.scope.tenantSlug,
          clientAccountId: auth.account.id,
          customerId: auth.account.customerId,
        }),
        isCustomerCreditEligibleTx(prisma, {
          tenantSlug: auth.scope.tenantSlug,
          customerId: auth.account.customerId,
        }),
        listClientPortalPaymentDeclarations({
          tenantSlug: auth.scope.tenantSlug,
          clientAccountId: auth.account.id,
        }),
      ]);

    const paymentMethods = await listTenantPublicPaymentMethods({
      tenantSlug: auth.scope.tenantSlug,
      surface: "CLIENT_PORTAL",
      customerCreditEligible: creditCheck.eligible,
    });

    const filteredBills = search
      ? snapshot.bills.filter(
        (b) =>
          b.invoiceNumber.toLowerCase().includes(search) ||
          b.notes.toLowerCase().includes(search)
      )
      : snapshot.bills;
    const filteredRows = search
      ? snapshot.statementRows.filter(
        (r) =>
          r.reference.toLowerCase().includes(search) ||
          r.description.toLowerCase().includes(search) ||
          r.typeAr.toLowerCase().includes(search)
      )
      : snapshot.statementRows;

    const pagedBills = page ? filteredBills.slice((page - 1) * pageSize, page * pageSize) : filteredBills;
    const pagedRows = page ? filteredRows.slice((page - 1) * pageSize, page * pageSize) : filteredRows;

    return NextResponse.json({
      success: true,
      tenantSlug: auth.scope.tenantSlug,
      clientName: auth.account.tradeName || auth.account.fullName,
      phone: auth.account.phone,
      summary: snapshot.summary,
      bills: pagedBills,
      receipts: snapshot.receipts,
      statementRows: pagedRows,
      pagination: {
        page: page || 1,
        pageSize,
        totalBills: filteredBills.length,
        totalStatementRows: filteredRows.length,
        totalPagesBills: Math.max(1, Math.ceil(filteredBills.length / pageSize)),
        totalPagesRows: Math.max(1, Math.ceil(filteredRows.length / pageSize)),
      },
      notifications,
      afterSaleRequests,
      creditEligible: creditCheck.eligible,
      paymentMethods,
      paymentDeclarations,
    });
  } catch (err) {
    console.error("GET /api/client-portal/statement error:", err);
    return jsonError("تعذر تحميل كشف الحساب والفواتير", 500);
  }
});

/**
 * POST /api/client-portal/statement
 * Authenticated Client Portal Request-Only After-Sale submission (PARTIAL_RETURN / FULL_REFUND / EDIT_INVOICE).
 * Strictly validates invoice ownership and NEVER mutates GL, stock, or treasury directly.
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensurePortalSchemaReady();
      const auth = await resolveAuthenticatedClient(r);
      if (!auth.ok) return jsonError(auth.error, auth.status);
      if (auth.account.status !== "ACTIVE") {
        return jsonError("حسابك قيد المراجعة — لا يمكن تقديم طلبات ما بعد البيع قبل التفعيل", 403);
      }

      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      const action = String(body.action || "SUBMIT_AFTER_SALE_REQUEST").trim().toUpperCase();

      if (action === "SUBMIT_PAYMENT_DECLARATION") {
        const idempotencyKey =
          (r.headers.get("x-idempotency-key") || "").trim() ||
          (body.idempotencyKey ? String(body.idempotencyKey).trim() : null);

        const result = await submitClientPortalPaymentDeclaration({
          tenantSlug: auth.scope.tenantSlug,
          clientAccountId: auth.account.id,
          customerId: auth.account.customerId,
          clientDisplayName: auth.account.tradeName || auth.account.fullName,
          clientPhone: auth.account.phone,
          paymentMethodId: String(body.paymentMethodId || body.preferredPaymentMethodId || "").trim(),
          transferReference: body.transferReference
            ? String(body.transferReference)
            : body.paymentReference
              ? String(body.paymentReference)
              : null,
          amount:
            body.amount !== undefined && body.amount !== null && body.amount !== ""
              ? Number(body.amount)
              : null,
          currency: body.currency ? String(body.currency) : null,
          note: body.note ? String(body.note) : body.clientNotes ? String(body.clientNotes) : null,
          invoiceId: body.invoiceId ? String(body.invoiceId).trim() : null,
          idempotencyKey,
        });

        return NextResponse.json(
          {
            success: true,
            declaration: result.declaration,
            idempotentReplay: result.idempotentReplay,
            message: result.idempotentReplay
              ? "ℹ️ تم تسجيل هذا التصريح مسبقاً (حماية ضد التكرار)"
              : "✅ تم تسجيل تفضيل/تصريح السداد بنجاح — بانتظار مراجعة واعتماد المحاسب",
          },
          { status: result.idempotentReplay ? 200 : 201 }
        );
      }

      if (action !== "SUBMIT_AFTER_SALE_REQUEST") {
        return jsonError("إجراء غير معروف في كشف الحساب", 400);
      }

      const invoiceId = String(body.invoiceId || "").trim();
      if (!invoiceId) return jsonError("معرف الفاتورة مطلوب.", 400);
      const rawLines = Array.isArray(body.requestedLines)
        ? (body.requestedLines as Array<Record<string, unknown>>)
        : [];

      const created = await submitClientPortalAfterSaleRequest({
        tenantSlug: auth.scope.tenantSlug,
        clientAccountId: auth.account.id,
        customerId: auth.account.customerId,
        clientDisplayName: auth.account.tradeName || auth.account.fullName,
        clientPhone: auth.account.phone,
        invoiceId,
        requestType: normalizeAfterSaleRequestType(body.requestType),
        reason: String(body.reason || ""),
        customerNote: body.customerNote ? String(body.customerNote) : undefined,
        requestedLines: rawLines.map((l) => ({
          invoiceItemId: l.invoiceItemId ? String(l.invoiceItemId).trim() : null,
          quantity: Number(l.quantity) || 0,
        })),
      });

      return NextResponse.json(
        {
          success: true,
          request: created,
        },
        { status: 201 }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "تعذر تنفيذ الطلب في كشف الحساب";
      const status =
        msg.includes("INVOICE_NOT_OWNED") || msg.includes("CREDIT_NOT_ELIGIBLE") ? 403 : 400;
      return jsonError(msg, status);
    }
  });
});
