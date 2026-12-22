import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { computeOperatingExpenseTotal } from "@/lib/formulas";
import {
  postOperatingExpenseJournalTx,
  updateOperatingExpenseAtomic,
} from "@/lib/accounting/ledgerService";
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

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (idemReq) => {
    try {
      const body = (await idemReq.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, idemReq, {
      moduleId: "expenses",
      action: "create",
      dateChanged: Boolean(body.date),
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const projectId = String(body.projectId || "").trim();
    const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
    const harvestName = String(body.harvest || "").trim();
    const category = String(body.category || "وقود/محروقات").trim();
    const subType = String(body.subType || category).trim();
    const quantity = Number(body.qty) || 1;
    const unitPrice = Number(body.unitPrice) || 0;
    const expenseDate = String(body.date || new Date().toISOString().slice(0, 10));
    const notes = String(body.notes || "").trim();

    if (!projectId || !harvestName) {
      return jsonError("يرجى اختيار المشروع والدفعة", 400);
    }

    const totalAmount = computeOperatingExpenseTotal(quantity, unitPrice);
    const expenseAccountCode = body.expenseAccountCode ? String(body.expenseAccountCode).trim() : undefined;
    const expenseAccountId = body.expenseAccountId ? String(body.expenseAccountId).trim() : undefined;
    const treasuryAccountId = body.treasuryAccountId ? String(body.treasuryAccountId).trim() : undefined;
    const customAccount =
      body.customAccount && typeof body.customAccount === "object"
        ? (body.customAccount as { nameAr: string; nameEn?: string; parentCode: string; code?: string })
        : undefined;

    const result = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, expenseDate);

      const cycle = await findHarvestCycle(tx, projectId, harvestName);
      const expense = await tx.operatingExpense.create({
        data: {
          projectId,
          subProjectId,
          harvestCycleId: cycle?.id ?? null,
          harvestName,
          category,
          subType,
          quantity,
          unitPrice,
          totalAmount,
          expenseDate,
          notes,
        },
      });

      const je = await postOperatingExpenseJournalTx(tx, {
        expenseId: expense.id,
        projectId,
        subProjectId,
        harvestCycleId: cycle?.id ?? null,
        category,
        subType,
        totalAmount,
        date: expenseDate,
        expenseAccountId,
        expenseAccountCode,
        customAccount,
        treasuryAccountId,
        taxCodeId: body.taxCodeId ? String(body.taxCodeId).trim() : null,
        whtCodeId: body.whtCodeId ? String(body.whtCodeId).trim() : null,
        taxInclusive: Boolean(body.taxInclusive),
        createdById: actor.userId ?? undefined,
      });

      if (je) {
        await tx.operatingExpense.update({
          where: { id: expense.id },
          data: { journalEntryId: je.id },
        });
      }

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "إضافة مصروف تشغيلي",
        entityReference: expense.id,
        details: `${category}: ${subType} — ${totalAmount.toLocaleString("en-US")} ريال (${harvestName})`,
      });

      return { expense };
    });

    const state = await getBootstrapState();
    return NextResponse.json({ createdId: result.expense.id, state }, { status: 201 });
    } catch (error) {
      console.error("POST /api/expenses error:", error);
      const msg = error instanceof Error ? error.message : "تعذر حفظ المصروف التشغيلي";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError("تعذر حفظ المصروف التشغيلي", 500);
    }
  });
});

async function handleExpensePatch(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف المصروف مطلوب للتعديل", 400);

    const existing = await prisma.operatingExpense.findUnique({ where: { id } });
    if (!existing) return jsonError("المصروف غير موجود", 404);

    const dateChanged =
      body.date !== undefined && String(body.date).trim() !== existing.expenseDate;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "expenses",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const updated = await updateOperatingExpenseAtomic({
      id,
      projectId: body.projectId ? String(body.projectId) : undefined,
      subProjectId:
        body.subProjectId !== undefined
          ? body.subProjectId
            ? String(body.subProjectId).trim()
            : null
          : undefined,
      harvestName: body.harvest ? String(body.harvest) : undefined,
      category: body.category ? String(body.category) : undefined,
      subType: body.subType ? String(body.subType) : undefined,
      quantity: body.qty !== undefined ? Number(body.qty) : undefined,
      unitPrice: body.unitPrice !== undefined ? Number(body.unitPrice) : undefined,
      date: body.date ? String(body.date) : undefined,
      notes: body.notes !== undefined ? String(body.notes) : undefined,
      taxCodeId: body.taxCodeId !== undefined ? (body.taxCodeId ? String(body.taxCodeId).trim() : null) : undefined,
      whtCodeId: body.whtCodeId !== undefined ? (body.whtCodeId ? String(body.whtCodeId).trim() : null) : undefined,
      taxInclusive: typeof body.taxInclusive === "boolean" ? body.taxInclusive : undefined,
      treasuryAccountId: body.treasuryAccountId ? String(body.treasuryAccountId).trim() : undefined,
      createdById: auth.actor.userId ?? undefined,
    });

    const state = await getBootstrapState();
    return NextResponse.json({ expense: updated, state });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل المصروف التشغيلي";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, handleExpensePatch);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return withIdempotency(req, handleExpensePatch);
});
