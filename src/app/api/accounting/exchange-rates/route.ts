import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { action: "view" });
    if (!auth.ok) return auth.response;
    const currencyCode = req.nextUrl.searchParams.get("currencyCode")?.trim().toUpperCase() || "";
    const asOfParam = req.nextUrl.searchParams.get("date")?.trim() || "";

    if (currencyCode && asOfParam) {
      const asOfDate = new Date(asOfParam.length === 10 ? `${asOfParam}T23:59:59.999Z` : asOfParam);
      const effective = await prisma.exchangeRate.findFirst({
        where: {
          currencyCode,
          ...(Number.isNaN(asOfDate.getTime()) ? {} : { rateDate: { lte: asOfDate } }),
        },
        orderBy: { rateDate: "desc" },
      });
      if (effective) {
        return NextResponse.json({ currencyCode, effectiveRate: effective });
      }
      const settingsRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const baseCur = (settingsRow?.defaultCurrency || "YER").toUpperCase();
      if (currencyCode === baseCur || currencyCode === "YER") {
        return NextResponse.json({
          currencyCode,
          effectiveRate: {
            currencyCode,
            buyRate: 1,
            sellRate: 1,
            midRate: 1,
            rateDate: new Date().toISOString(),
            source: "BASE_CURRENCY",
          },
        });
      }
      const fallback = await prisma.currencyRate.findUnique({ where: { currencyCode } });
      if (fallback && Number(fallback.rateToYER) > 0) {
        return NextResponse.json({
          currencyCode,
          effectiveRate: {
            currencyCode,
            buyRate: fallback.rateToYER,
            sellRate: fallback.rateToYER,
            midRate: fallback.rateToYER,
            rateDate: new Date().toISOString(),
            source: "SPOT_FALLBACK",
          },
        });
      }
      return jsonError(
        `FX_RATE_NOT_FOUND: لا يوجد سعر صرف معرف للعملة ${currencyCode} في التاريخ المطلوب / No exchange rate found for ${currencyCode}.`,
        404
      );
    }

    const rates = await prisma.exchangeRate.findMany({
      where: currencyCode ? { currencyCode } : undefined,
      orderBy: [{ rateDate: "desc" }, { createdAt: "desc" }],
      take: 100,
    });

    return NextResponse.json({ rates });
  } catch (error) {
    console.error("GET /api/accounting/exchange-rates error:", error);
    return jsonError("تعذر تحميل أسعار الصرف / Failed to load exchange rates", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "ledger",
      action: "edit",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const currencyCode = String(body.currencyCode || "").trim().toUpperCase();
    const buyRate = Number(body.buyRate ?? body.midRate ?? 0);
    const sellRate = Number(body.sellRate ?? body.midRate ?? 0);
    const midRate = Number(body.midRate ?? (buyRate + sellRate) / 2);
    const rateDate = body.rateDate ? new Date(String(body.rateDate)) : new Date();
    const source = String(body.source || "MANUAL").trim();

    if (!currencyCode || !Number.isFinite(midRate) || midRate <= 0) {
      return jsonError("يرجى إدخال رمز العملة وسعر صرف صحيح (> 0) / Valid currencyCode and positive rate required.", 400);
    }

    const created = await prisma.$transaction(async (tx) => {
      // Ensure currency exists (supports custom currencies on the fly)
      await tx.currency.upsert({
        where: { code: currencyCode },
        update: {},
        create: {
          code: currencyCode,
          nameAr: String(body.nameAr || currencyCode),
          nameEn: String(body.nameEn || currencyCode),
          symbol: String(body.symbol || currencyCode),
          decimalPlaces: currencyCode === "YER" ? 0 : 2,
          isBaseCurrency: currencyCode === "YER",
          isCustom: !["YER", "SAR", "USD", "AED", "OMR"].includes(currencyCode),
          isActive: true,
        },
      });

      const rate = await tx.exchangeRate.create({
        data: {
          currencyCode,
          rateDate: Number.isNaN(rateDate.getTime()) ? new Date() : rateDate,
          buyRate: buyRate > 0 ? buyRate : midRate,
          sellRate: sellRate > 0 ? sellRate : midRate,
          midRate,
          source,
          createdBy: actor.userDisplay,
        },
      });

      // Only update spot CurrencyRate to the chronologically latest ExchangeRate so backdated inserts never clobber spot
      const latestEffective = await tx.exchangeRate.findFirst({
        where: { currencyCode },
        orderBy: [{ rateDate: "desc" }, { createdAt: "desc" }],
      });
      const spotMid = latestEffective ? Number(latestEffective.midRate) : midRate;
      await tx.currencyRate.upsert({
        where: { currencyCode },
        update: { rateToYER: spotMid },
        create: { currencyCode, rateToYER: spotMid },
      });

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "تحديث سعر صرف العملة",
        entityReference: `ExchangeRate:${currencyCode}`,
        details: `${currencyCode} | Buy: ${rate.buyRate} | Mid: ${rate.midRate} | Sell: ${rate.sellRate}`,
      });

      return rate;
    });

    return NextResponse.json({ success: true, rate: created }, { status: 201 });
  } catch (error) {
    console.error("POST /api/accounting/exchange-rates error:", error);
    return jsonError("تعذر حفظ سعر الصرف / Failed to save exchange rate", 500);
  }
});
