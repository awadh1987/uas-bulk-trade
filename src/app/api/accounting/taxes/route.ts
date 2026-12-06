import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { listTaxCodes } from "@/lib/accounting/taxEngine";
import { appendAuditLogTx } from "@/lib/serverBootstrap";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "reports" });
    if (!auth.ok) return auth.response;
    const taxCodes = await listTaxCodes();
    return NextResponse.json({ taxCodes });
  } catch (error) {
    console.error("GET /api/accounting/taxes error:", error);
    return jsonError("تعذر تحميل أكواد الضرائب", 500);
  }
});

async function handleTaxUpsert(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "coa", action: "edit" });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const code = String(body.code || "").trim().toUpperCase();
    const nameAr = String(body.nameAr || "").trim();
    const nameEn = String(body.nameEn || nameAr).trim();
    const taxType = String(body.taxType || "VAT").trim().toUpperCase();
    const ratePct = Number(body.ratePct);
    const isInclusive = Boolean(body.isInclusive);
    const isCompound = Boolean(body.isCompound);
    const effectiveFrom = body.effectiveFrom ? new Date(String(body.effectiveFrom)) : new Date();
    const effectiveTo = body.effectiveTo ? new Date(String(body.effectiveTo)) : null;

    if (!code || !nameAr) {
      return jsonError("يرجى إدخال رمز واسم الضريبة", 400);
    }
    if (!["VAT", "WHT", "SALES_TAX"].includes(taxType)) {
      return jsonError("نوع الضريبة غير مدعوم (VAT | WHT | SALES_TAX)", 400);
    }
    if (!Number.isFinite(ratePct) || ratePct < 0 || ratePct > 100) {
      return jsonError("نسبة الضريبة يجب أن تكون بين 0% و 100% / Tax ratePct must be between 0 and 100.", 400);
    }
    if (Number.isNaN(effectiveFrom.getTime())) {
      return jsonError("تاريخ السريان غير صالح / Invalid effectiveFrom date.", 400);
    }

    const salesTaxAccountCode = body.salesTaxAccountCode ? String(body.salesTaxAccountCode).trim() : "214101";
    const purchaseTaxAccountCode = body.purchaseTaxAccountCode ? String(body.purchaseTaxAccountCode).trim() : "114301";
    const whtAccountCode = body.whtAccountCode ? String(body.whtAccountCode).trim() : "214201";

    const taxCode = await prisma.$transaction(async (tx) => {
      for (const accCode of [salesTaxAccountCode, purchaseTaxAccountCode, whtAccountCode]) {
        if (!accCode) continue;
        const foundAcc = await tx.account.findUnique({ where: { code: accCode }, select: { id: true, isActive: true, archivedAt: true } });
        if (!foundAcc || !foundAcc.isActive || foundAcc.archivedAt) {
          throw new Error(`INVALID_TAX_GL_ACCOUNT: حساب الضريبة ${accCode} غير موجود أو غير نشط في دليل الحسابات.`);
        }
      }

      const existing = await tx.taxCode.findUnique({
        where: { code },
        include: { rates: { orderBy: { effectiveFrom: "desc" } } },
      });

      let saved;
      if (!existing) {
        saved = await tx.taxCode.create({
          data: {
            code,
            nameAr,
            nameEn,
            taxType,
            ratePct,
            isInclusive,
            isCompound,
            salesTaxAccountCode,
            purchaseTaxAccountCode,
            whtAccountCode,
            isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
            rates: {
              create: [{ ratePct, effectiveFrom, ...(effectiveTo && !Number.isNaN(effectiveTo.getTime()) ? { effectiveTo } : {}) }],
            },
          },
          include: { rates: { orderBy: { effectiveFrom: "desc" } } },
        });
      } else {
        const latestRate = existing.rates[0];
        const sameRateAndDate =
          latestRate &&
          Math.abs(Number(latestRate.ratePct) - ratePct) < 0.0001 &&
          latestRate.effectiveFrom.toISOString().slice(0, 10) === effectiveFrom.toISOString().slice(0, 10);

        if (!sameRateAndDate && latestRate && !latestRate.effectiveTo) {
          const prevDay = new Date(effectiveFrom.getTime() - 1);
          if (prevDay.getTime() >= latestRate.effectiveFrom.getTime()) {
            await tx.taxRate.update({
              where: { id: latestRate.id },
              data: { effectiveTo: prevDay },
            });
          }
        }

        saved = await tx.taxCode.update({
          where: { id: existing.id },
          data: {
            nameAr,
            nameEn,
            taxType,
            ratePct,
            isInclusive,
            isCompound,
            salesTaxAccountCode,
            purchaseTaxAccountCode,
            whtAccountCode,
            ...(body.isActive !== undefined ? { isActive: Boolean(body.isActive) } : {}),
            ...(sameRateAndDate
              ? {}
              : {
                  rates: {
                    create: [{ ratePct, effectiveFrom, ...(effectiveTo && !Number.isNaN(effectiveTo.getTime()) ? { effectiveTo } : {}) }],
                  },
                }),
          },
          include: { rates: { orderBy: { effectiveFrom: "desc" } } },
        });
      }

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: existing ? "تعديل كود ضريبة" : "إضافة كود ضريبة",
        entityReference: `TaxCode:${saved.code}`,
        details: `${saved.code} (${saved.taxType}) ${saved.ratePct}% | Sales:${saved.salesTaxAccountCode} Purch:${saved.purchaseTaxAccountCode} WHT:${saved.whtAccountCode}`,
      });

      return saved;
    });

    return NextResponse.json({ taxCode }, { status: 201 });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر حفظ كود الضريبة";
    return jsonError(msg, 400);
  }
}

export const POST = withTenantRoute(handleTaxUpsert);
export const PATCH = withTenantRoute(handleTaxUpsert);
export const PUT = withTenantRoute(handleTaxUpsert);

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "coa", action: "delete" });
    if (!auth.ok) return auth.response;

    const id = new URL(req.url).searchParams.get("id")?.trim();
    if (!id) return jsonError("معرف الضريبة مطلوب", 400);

    await prisma.$transaction(async (tx) => {
      const updated = await tx.taxCode.update({ where: { id }, data: { isActive: false } });
      await appendAuditLogTx(tx, {
        ...auth.actor,
        actionType: "تعطيل كود ضريبة",
        entityReference: `TaxCode:${updated.code}`,
        details: `Deactivated TaxCode ${updated.code} (${updated.id})`,
      });
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعطيل كود الضريبة";
    return jsonError(msg, 400);
  }
});
