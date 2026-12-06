import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { dMul } from "@/lib/decimalMath";
import {
  getExchangeRateToYER,
  postCustomerReceipt,
  postJournalEntry,
  postOperatingExpenseJournalTx,
  postSalesInvoice,
  postVendorBill,
} from "@/lib/accounting/ledgerService";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { validateExtractedDraft } from "@/lib/ai/documentExtractionEngine";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, isCommercialPeriodLockError, jsonError, periodLockedError } from "@/lib/apiHelpers";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import type { ExtractedDocumentDraft } from "@/types/uas";

export const dynamic = "force-dynamic";

type ExtendedDraft = ExtractedDocumentDraft & {
  customerId?: string;
  vendorId?: string;
  treasuryId?: string;
  taxCodeId?: string | null;
  whtCodeId?: string | null;
  taxInclusive?: boolean;
};

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;

      // Enforce explicit human-in-the-loop confirmation before posting
      if (body.confirmed !== true) {
        return NextResponse.json(
          {
            success: false,
            code: "CONFIRMATION_REQUIRED",
            error: "⛔ يتطلب ترحيل المستندات المستخرجة تأكيداً صريحاً من المستخدم (تأكيد الترحيل) / Explicit user confirmation is required before posting.",
          },
          { status: 400 }
        );
      }

      const auth = await authorizeApiAction(body, r, {
        moduleId: "ledger",
        action: "post",
      });
      if (!auth.ok) return auth.response;

      const draft = body.draft as ExtendedDraft | undefined;
      if (!draft || !Array.isArray(draft.lines) || draft.lines.length < 2) {
        return jsonError("بيانات مسودة المستند غير مكتملة أو السطور المحاسبية غير صالحة", 400);
      }

      const [settings, closedYears] = await Promise.all([
        prisma.systemSettings.findUnique({ where: { id: "default" } }),
        prisma.fiscalYear.findMany({
          where: { status: "CLOSED" },
          select: { code: true, startDate: true, endDate: true },
        }),
      ]);

      const warnings = validateExtractedDraft(draft, {
        periodLockDate: settings?.periodLockDate ?? null,
        closedFiscalYears: closedYears.map((fy) => ({
          code: fy.code,
          startDate: fy.startDate.toISOString(),
          endDate: fy.endDate.toISOString(),
        })),
      });

      const blockingErrors = warnings.filter((w) => w.severity === "error");
      if (blockingErrors.length > 0) {
        return NextResponse.json(
          {
            success: false,
            code: blockingErrors[0].code,
            error: blockingErrors[0].messageAr,
            warnings,
          },
          { status: 400 }
        );
      }

      const entry = await prisma.$transaction(async (tx) => {
        await assertCommercialPostingDateOpenTx(tx, draft.date);
        const cur = (draft.currency || "YER").toUpperCase();
        const fxRate = cur === "YER" ? 1 : await getExchangeRateToYER(tx, cur, draft.date);
        const docType = String(draft.documentType || "").toUpperCase();
        let posted: { id: string; entryNumber: string; status: string } | null = null;

        if (docType === "SALES_INVOICE") {
          const customer = draft.customerId
            ? await tx.customer.findUnique({ where: { id: draft.customerId } })
            : draft.partyName
              ? await tx.customer.findFirst({ where: { nameAr: draft.partyName } })
              : null;
          const proj = draft.projectId
            ? await tx.project.findUnique({ where: { id: draft.projectId } })
            : await tx.project.findFirst({ orderBy: { createdAt: "asc" } });
          if (customer && proj) {
            const res = await postSalesInvoice({
              customerId: customer.id,
              projectId: proj.id,
              amount: Number(draft.totalAmount) || 0,
              currency: cur,
              date: draft.date,
              taxCodeId: draft.taxCodeId ?? null,
              whtCodeId: draft.whtCodeId ?? null,
              taxInclusive: Boolean(draft.taxInclusive),
              notes: draft.narrationAr || `فاتورة مبيعات (${draft.reference})`,
              createdById: auth.actor.userId ?? undefined,
              tx,
            });
            posted = res.journalEntry;
          }
        } else if (docType === "PURCHASE_BILL") {
          const vendor = draft.vendorId
            ? await tx.vendor.findUnique({ where: { id: draft.vendorId } })
            : draft.partyName
              ? await tx.vendor.findFirst({ where: { nameAr: draft.partyName } })
              : null;
          const proj = draft.projectId
            ? await tx.project.findUnique({ where: { id: draft.projectId } })
            : await tx.project.findFirst({ orderBy: { createdAt: "asc" } });
          if (vendor && proj) {
            const res = await postVendorBill({
              vendorId: vendor.id,
              projectId: proj.id,
              supplierInvoiceNumber: draft.reference ? String(draft.reference).trim() : null,
              totalAmount: Number(draft.totalAmount) || 0,
              currency: cur,
              date: draft.date,
              taxCodeId: draft.taxCodeId ?? null,
              whtCodeId: draft.whtCodeId ?? null,
              taxInclusive: Boolean(draft.taxInclusive),
              notes: draft.narrationAr || `فاتورة مشتريات (${draft.reference})`,
              createdById: auth.actor.userId ?? undefined,
              tx,
            });
            posted = res.journalEntry;
          }
        } else if (docType === "RECEIPT") {
          const customer = draft.customerId
            ? await tx.customer.findUnique({ where: { id: draft.customerId } })
            : draft.partyName
              ? await tx.customer.findFirst({ where: { nameAr: draft.partyName } })
              : null;
          const treasury = draft.treasuryId
            ? await tx.treasuryAccount.findUnique({ where: { id: draft.treasuryId } })
            : await tx.treasuryAccount.findFirst({ where: { isActive: true } });
          if (customer && treasury) {
            const res = await postCustomerReceipt({
              customerId: customer.id,
              treasuryId: treasury.id,
              amount: Number(draft.totalAmount) || 0,
              currency: cur,
              date: draft.date,
              notes: draft.narrationAr || `سند قبض (${draft.reference})`,
              createdById: auth.actor.userId ?? undefined,
              tx,
            });
            posted = res.journalEntry;
          }
        } else if (docType === "EXPENSE_SLIP") {
          const treasury = draft.treasuryId
            ? await tx.treasuryAccount.findUnique({ where: { id: draft.treasuryId } })
            : await tx.treasuryAccount.findFirst({ where: { isActive: true } });
          const proj = draft.projectId
            ? await tx.project.findUnique({ where: { id: draft.projectId } })
            : await tx.project.findFirst({ orderBy: { createdAt: "asc" } });
          if (treasury && proj) {
            const expTotalYer = cur === "YER" ? Number(draft.totalAmount) || 0 : dMul(Number(draft.totalAmount) || 0, fxRate, 4);
            const res = await postOperatingExpenseJournalTx(tx, {
              expenseId: draft.draftId || draft.reference,
              treasuryAccountId: treasury.id,
              projectId: proj.id,
              category: "مصاريف تشغيلية",
              subType: draft.narrationAr || `مصروف (${draft.reference})`,
              totalAmount: expTotalYer,
              date: String(draft.date).slice(0, 10),
              taxCodeId: draft.taxCodeId ?? null,
              whtCodeId: draft.whtCodeId ?? null,
              taxInclusive: Boolean(draft.taxInclusive),
              createdById: auth.actor.userId ?? undefined,
            });
            if (res) posted = res;
          }
        }

        if (!posted) {
          posted = await postJournalEntry({
            tx,
            date: draft.date,
            reference: draft.reference,
            narrationAr: draft.narrationAr || `${draft.documentType}: ${draft.partyName || draft.reference}`,
            narrationEn: draft.narrationEn || `${draft.documentType}: ${draft.partyName || draft.reference}`,
            sourceType: "AI_DOCUMENT_EXTRACT",
            projectId: draft.projectId || null,
            costCenterId: draft.costCenterId || null,
            createdById: auth.actor.userId || undefined,
            status: "POSTED",
            lines: draft.lines.map((l) => ({
              accountCode: l.accountCode,
              debit: Number(l.debit) || 0,
              credit: Number(l.credit) || 0,
              currency: cur,
              exchangeRate: fxRate,
              memo: l.description || draft.narrationAr,
              costCenterId: l.costCenterId || draft.costCenterId || null,
              projectId: l.projectId || draft.projectId || null,
            })),
            attachments: draft.fileName
              ? [
                {
                  fileName: draft.fileName,
                  fileUrl: `copilot://extracted/${draft.draftId}`,
                  fileType: draft.mimeType || "application/octet-stream",
                },
              ]
              : undefined,
          });
        }

        await appendAuditLogTx(tx, {
          ...auth.actor,
          actionType: "ترحيل مستند عبر المساعد الذكي [executed_by_ai: true]",
          entityReference: posted.entryNumber,
          details: `ترحيل ${draft.documentType} (${draft.reference}) بمبلغ ${draft.totalAmount} ${draft.currency} بعد مراجعة وتأكيد المستخدم`,
        });

        return posted;
      });

      const state = await getBootstrapState();

      return NextResponse.json(
        {
          success: true,
          entryNumber: entry.entryNumber,
          journalEntryId: entry.id,
          status: entry.status,
          state,
        },
        { status: entry.status === "PENDING_APPROVAL" ? 202 : 201 }
      );
    } catch (err) {
      console.error("POST /api/ai/extract-document/post error:", err);
      const msg = err instanceof Error ? err.message : "تعذر ترحيل المستند المستخرج / Failed to post extracted document";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      if (msg.includes("FX_RATE_NOT_FOUND") || msg.includes("CONTROL_ACCOUNT_DIRECT_POSTING_BLOCKED")) {
        return jsonError(msg, 400);
      }
      return jsonError(msg, 500);
    }
  });
});
