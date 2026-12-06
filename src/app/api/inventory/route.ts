import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { postJournalEntry, recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { dMul, dSub, round2Decimal } from "@/lib/decimalMath";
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
import { validateHarvestStockAfterBatchUpdateTx } from "@/lib/harvestStockGuard";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "view" });
    if (!auth.ok) return auth.response;
    const state = await getBootstrapState();
    return NextResponse.json({ inventoryBatches: state.inventoryBatches });
  } catch (error) {
    console.error("GET /api/inventory error:", error);
    return jsonError("تعذر تحميل سجل المخزون", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "create",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const projectId = String(body.projectId || "").trim();
    const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
    const harvestName = String(body.harvest || "").trim();
    const productGrade = String(body.grade || "رقم 1").trim();
    const harvestedBundles = Math.max(0, Math.round(Number(body.harvestedBundles) || 0));
    const shrinkageBundles = Math.max(0, Math.round(Number(body.shrinkageBundles) || 0));
    const unitCost = Math.max(0, Number(body.unitCost) || 0);
    const notes = String(body.notes || "").trim();

    if (!projectId || !harvestName) {
      return jsonError("يرجى اختيار المشروع والدفعة", 400);
    }

    const result = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, new Date());

      const cycle = await findHarvestCycle(tx, projectId, harvestName);
      const batch = await tx.harvestInventoryBatch.create({
        data: {
          projectId,
          subProjectId,
          harvestCycleId: cycle?.id ?? null,
          harvestName,
          productGrade,
          harvestedBundles,
          shrinkageBundles,
          notes,
        },
      });

      if (unitCost > 0) {
        const netBundles = Math.max(0, harvestedBundles - shrinkageBundles);
        const netVal = round2Decimal(dMul(netBundles, unitCost, 4));
        const shrinkVal = round2Decimal(dMul(shrinkageBundles, unitCost, 4));
        const project = await tx.project.findUnique({ where: { id: projectId }, select: { costCenterId: true } });
        const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
        const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
        const invCode = controlAccounts.inventoryAssetAccount || "113101";
        const contraCode = body.contraAccountCode
          ? String(body.contraAccountCode).trim()
          : controlAccounts.capitalAccount || "311101";
        const shrinkCode = controlAccounts.inventoryShrinkageAccount || "512301";
        const glLines: Array<{ accountCode: string; debit?: number; credit?: number; memo: string; projectId: string; costCenterId: string | null }> = [];
        if (netVal > 0.005) {
          glLines.push({
            accountCode: invCode,
            debit: netVal,
            memo: `إثبات مخزون دفعة ${harvestName} (${productGrade})`,
            projectId,
            costCenterId: project?.costCenterId ?? null,
          });
          glLines.push({
            accountCode: contraCode,
            credit: netVal,
            memo: `مقابل توريد مخزون ${harvestName}`,
            projectId,
            costCenterId: project?.costCenterId ?? null,
          });
        }
        if (shrinkVal > 0.005) {
          glLines.push({
            accountCode: shrinkCode,
            debit: shrinkVal,
            memo: `فاقد وتلف دفعة ${harvestName} (${productGrade})`,
            projectId,
            costCenterId: project?.costCenterId ?? null,
          });
          glLines.push({
            accountCode: invCode,
            credit: shrinkVal,
            memo: `تخفيض مخزون مقابل فاقد ${harvestName}`,
            projectId,
            costCenterId: project?.costCenterId ?? null,
          });
        }
        if (glLines.length >= 2) {
          await postJournalEntry({
            tx,
            date: new Date(),
            reference: `BATCH-${batch.id.slice(-6).toUpperCase()}`,
            narrationAr: `قيد مخزون دفعة ${harvestName} (${productGrade})`,
            narrationEn: `Inventory Batch ${harvestName} (${productGrade})`,
            sourceType: "INVENTORY_MOVEMENT",
            sourceId: batch.id,
            projectId,
            costCenterId: project?.costCenterId ?? null,
            createdById: actor.userId ?? undefined,
            status: "POSTED",
            skipApprovalCheck: true,
            lines: glLines,
          });
        }
      }

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "إضافة دفعة مخزون تجارية",
        entityReference: batch.id,
        details: `${harvestName} (${productGrade}) — ${harvestedBundles} طرد`,
      });

      await syncPublishedCatalogStockTx(tx).catch(() => null);

      return { batch };
    });

    const state = await getBootstrapState();
    return NextResponse.json({ createdId: result.batch.id, state }, { status: 201 });
  } catch (error) {
    console.error("POST /api/inventory error:", error);
    const msg = error instanceof Error ? error.message : "تعذر تسجيل دفعة المخزون";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    return jsonError("تعذر تسجيل دفعة المخزون", 500);
  }
});

async function handleInventoryUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "edit",
    });
    if (!auth.ok) return auth.response;

    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف دفعة المخزون مطلوب للتعديل", 400);

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.harvestInventoryBatch.findUnique({ where: { id } });
      if (!existing) return { status: "NOT_FOUND" as const };
      await assertCommercialPostingDateOpenTx(tx, existing.createdAt);

      const nextProjectId = body.projectId ? String(body.projectId).trim() : existing.projectId;
      const nextHarvestName = body.harvest ? String(body.harvest).trim() : existing.harvestName;

      const nextSubProjectId =
        body.subProjectId !== undefined
          ? body.subProjectId
            ? String(body.subProjectId).trim()
            : null
          : existing.subProjectId;
      const nextProductGrade =
        body.grade !== undefined ? String(body.grade).trim() : existing.productGrade;
      const nextHarvestedBundles =
        body.harvestedBundles !== undefined
          ? Math.max(0, Math.round(Number(body.harvestedBundles) || 0))
          : existing.harvestedBundles;
      const nextShrinkageBundles =
        body.shrinkageBundles !== undefined
          ? Math.max(0, Math.round(Number(body.shrinkageBundles) || 0))
          : existing.shrinkageBundles;

      const stockCheck = await validateHarvestStockAfterBatchUpdateTx(tx, {
        batchId: id,
        nextProjectId,
        nextSubProjectId,
        nextHarvestName,
        nextProductGrade,
        nextHarvestedBundles,
        nextShrinkageBundles,
        allowNegativeStock: Boolean(body.allowNegativeStock),
        actorRole: auth.actor.userRole,
      });

      const cycle = await findHarvestCycle(tx, nextProjectId, nextHarvestName);
      const updated = await tx.harvestInventoryBatch.update({
        where: { id },
        data: {
          projectId: nextProjectId,
          ...(body.subProjectId !== undefined ? { subProjectId: nextSubProjectId } : {}),
          harvestCycleId: cycle?.id ?? existing.harvestCycleId,
          harvestName: nextHarvestName,
          ...(body.grade !== undefined ? { productGrade: nextProductGrade } : {}),
          ...(body.harvestedBundles !== undefined ? { harvestedBundles: nextHarvestedBundles } : {}),
          ...(body.shrinkageBundles !== undefined ? { shrinkageBundles: nextShrinkageBundles } : {}),
          ...(body.notes !== undefined ? { notes: String(body.notes).trim() } : {}),
        },
      });

      const unitCost = Math.max(0, Number(body.unitCost) || 0);
      const prevNet = Math.max(0, existing.harvestedBundles - existing.shrinkageBundles);
      const nextNet = Math.max(0, nextHarvestedBundles - nextShrinkageBundles);
      const netDelta = dSub(nextNet, prevNet, 4);
      const deltaVal = round2Decimal(dMul(Math.abs(netDelta), unitCost, 4));
      if (unitCost > 0 && Math.abs(netDelta) > 0.0001 && deltaVal > 0.005) {
        const project = await tx.project.findUnique({ where: { id: nextProjectId }, select: { costCenterId: true } });
        const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
        const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
        const invCode = controlAccounts.inventoryAssetAccount || "113101";
        const varianceCode = controlAccounts.inventoryShrinkageAccount || "512301";
        await postJournalEntry({
          tx,
          date: existing.createdAt,
          reference: `BATCH-ADJ-${id.slice(-6).toUpperCase()}`,
          narrationAr: `تسوية مخزون دفعة ${updated.harvestName} (${updated.productGrade})`,
          narrationEn: `Inventory Batch Adjustment ${updated.harvestName}`,
          sourceType: "INVENTORY_MOVEMENT",
          sourceId: updated.id,
          projectId: nextProjectId,
          costCenterId: project?.costCenterId ?? null,
          createdById: auth.actor.userId ?? undefined,
          status: "POSTED",
          skipApprovalCheck: true,
          lines:
            netDelta > 0
              ? [
                  { accountCode: invCode, debit: deltaVal, memo: `زيادة رصيد الدفعة`, projectId: nextProjectId, costCenterId: project?.costCenterId ?? null },
                  { accountCode: varianceCode, credit: deltaVal, memo: `مقابل تسوية دفعة`, projectId: nextProjectId, costCenterId: project?.costCenterId ?? null },
                ]
              : [
                  { accountCode: varianceCode, debit: deltaVal, memo: `تخفيض / فاقد دفعة`, projectId: nextProjectId, costCenterId: project?.costCenterId ?? null },
                  { accountCode: invCode, credit: deltaVal, memo: `تخفيض رصيد الدفعة`, projectId: nextProjectId, costCenterId: project?.costCenterId ?? null },
                ],
        });
      }

      if (stockCheck.overridden) {
        await appendAuditLogTx(tx, {
          ...auth.actor,
          actionType: "تجاوز عجز مخزون الدفعة (اعتماد محاسبي)",
          entityReference: id,
          details: `${nextHarvestName} (${nextProductGrade}) — عجز ${stockCheck.deficitBundles} طرد`,
        });
      }

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "HarvestInventoryBatch",
        entityId: id,
        before: {
          harvestName: existing.harvestName,
          productGrade: existing.productGrade,
          harvestedBundles: existing.harvestedBundles,
          shrinkageBundles: existing.shrinkageBundles,
        },
        after: {
          harvestName: updated.harvestName,
          productGrade: updated.productGrade,
          harvestedBundles: updated.harvestedBundles,
          shrinkageBundles: updated.shrinkageBundles,
        },
      });

      await appendAuditLogTx(tx, {
        ...auth.actor,
        actionType: "تعديل دفعة مخزون",
        entityReference: id,
        details: `${updated.harvestName} (${updated.productGrade}) — ${updated.harvestedBundles} طرد`,
      });

      await syncPublishedCatalogStockTx(tx).catch(() => null);

      return { status: "OK" as const, batch: updated };
    });

    if (result.status === "NOT_FOUND") return jsonError("دفعة المخزون غير موجودة", 404);

    const state = await getBootstrapState();
    return NextResponse.json({ batch: result.batch, state });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    if (msg.includes("NEGATIVE_STOCK_OVERRIDE_FORBIDDEN")) {
      return jsonError(msg, 403);
    }
    if (msg.includes("NEGATIVE_STOCK_BLOCKED")) {
      return jsonError(msg, 400);
    }
    console.error("PATCH /api/inventory error:", error);
    return jsonError("تعذر تعديل دفعة المخزون", 500);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handleInventoryUpdate(req);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handleInventoryUpdate(req);
});

