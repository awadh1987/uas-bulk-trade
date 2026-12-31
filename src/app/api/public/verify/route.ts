import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { generateFinancialReports } from "@/lib/accounting/ledgerService";
import { normalizeCommercialLandingCopy } from "@/lib/commercialLandingCopy";
import { jsonError } from "@/lib/apiHelpers";
import { consumeSlidingRateLimit, extractTrustedClientIp } from "@/lib/security/clientIp";

export const dynamic = "force-dynamic";

const MIN_VERIFICATION_HASH_LEN = 12;

function isValidVerificationHashQuery(q: string): boolean {
  // Block sequential document number enumeration (e.g., INV-2026-0001, JV-2026-0001, BILL-*, RV-*, PV-*)
  return q.length >= MIN_VERIFICATION_HASH_LEN && /^[A-Za-z0-9_-]+$/.test(q) && !/^(INV|JV|BILL|PV|RV|VCH|PO|GRN)-/i.test(q);
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const ip = extractTrustedClientIp(req, "unknown");
    const rl = consumeSlidingRateLimit(`public-verify:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many verification requests" },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
      );
    }

    const { searchParams } = new URL(req.url);
    const q = searchParams.get("q")?.trim();
    const profile = await prisma.enterpriseProfile.findUnique({
      where: { id: "default" },
      select: {
        legalNameAr: true,
        legalNameEn: true,
        taglineAr: true,
        taglineEn: true,
        ctaPrimaryTextAr: true,
        ctaPrimaryTextEn: true,
        brandColor: true,
        primaryColor: true,
        logoUrl: true,
        logoLightUrl: true,
        logoDarkUrl: true,
        contactPhone: true,
        contactAddress: true,
        showPublicMetrics: true,
        showPublicVerify: true,
        updatedAt: true,
      },
    });

    if (!q) {
      const showPublicMetrics = profile?.showPublicMetrics !== false;
      if (!showPublicMetrics) {
        return NextResponse.json({
          profile: normalizeCommercialLandingCopy(profile),
          metrics: null,
        });
      }

      const [warehouseCount, catalogItemCount, reports] = await Promise.all([
        prisma.warehouse.count({ where: { isActive: true } }).catch(() => 0),
        prisma.inventoryItem.count({ where: { isActive: true } }).catch(() => 0),
        generateFinancialReports(),
      ]);

      return NextResponse.json({
        profile: normalizeCommercialLandingCopy(profile),
        metrics: {
          warehouses: warehouseCount,
          catalogItems: catalogItemCount,
          isLedgerBalanced: reports.trialBalance.isBalanced,
        },
      });
    }

    if (profile?.showPublicVerify === false) {
      return jsonError("التحقق العام غير مفعل لهذه المنشأة / Public document verification is disabled", 403);
    }

    if (!isValidVerificationHashQuery(q)) {
      return NextResponse.json(
        {
          verified: false,
          message: "يرجى إدخال رمز التحقق الإلكتروني (QR Hash) المكوّن من 12 خانة على الأقل — التعداد المتسلسل غير مسموح",
        },
        { status: 400 }
      );
    }

    // Lookup strictly by high-entropy qrVerificationHash (prevent sequential doc enumeration)
    const [installment, payment, receipt, invoice] = await Promise.all([
      prisma.installmentVoucher.findFirst({
        where: { qrVerificationHash: q },
        select: { type: true, voucherNo: true, paymentDate: true },
      }),
      prisma.paymentVoucher.findFirst({
        where: { qrVerificationHash: q },
        select: { voucherNumber: true, currency: true, date: true, documentStatus: true },
      }),
      prisma.receiptVoucher.findFirst({
        where: { qrVerificationHash: q },
        select: { voucherNumber: true, currency: true, date: true, documentStatus: true },
      }),
      prisma.salesInvoice.findFirst({
        where: { qrVerificationHash: q },
        select: { invoiceNumber: true, currency: true, date: true, status: true },
      }),
    ]);

    if (installment) {
      return NextResponse.json({
        verified: true,
        documentType: installment.type === "CUSTOMER_RECEIPT" ? "سند قبض عميل" : "سند صرف عامل",
        reference: installment.voucherNo,
        currency: "YER",
        date: installment.paymentDate,
        status: "VERIFIED_IMMUTABLE",
      });
    }
    if (payment) {
      return NextResponse.json({
        verified: true,
        documentType: "سند صرف مورد (Payment Voucher)",
        reference: payment.voucherNumber,
        currency: payment.currency,
        date: payment.date.toISOString().slice(0, 10),
        status: payment.documentStatus,
      });
    }
    if (receipt) {
      return NextResponse.json({
        verified: true,
        documentType: "سند قبض مبيعات (Receipt Voucher)",
        reference: receipt.voucherNumber,
        currency: receipt.currency,
        date: receipt.date.toISOString().slice(0, 10),
        status: receipt.documentStatus,
      });
    }
    if (invoice) {
      return NextResponse.json({
        verified: true,
        documentType: "فاتورة مبيعات ضريبية (Sales Invoice)",
        reference: invoice.invoiceNumber,
        currency: invoice.currency,
        date: invoice.date.toISOString().slice(0, 10),
        status: invoice.status,
      });
    }

    return NextResponse.json({
      verified: false,
      message: "لم يتم العثور على مستند مطابق لرمز التحقق الإلكتروني",
    });
  } catch (error) {
    console.error("GET /api/public/verify error:", error);
    return jsonError("تعذر التحقق من المستند", 500);
  }
});
