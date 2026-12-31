import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import { authorizeApiAction, forbiddenError, jsonError } from "@/lib/apiHelpers";
import { canManageSettings, canManageUsers } from "@/lib/permissions";
import {
  clampDiskAlertThresholdPercent,
  CONTROL_ACCOUNT_EXPECTED_TYPES,
  type ControlAccountsMap,
  DEFAULT_CONTROL_ACCOUNTS,
  DEFAULT_DOCUMENT_SEQUENCES,
  parseAccountingSettings,
  parseTenantAdminConfigJson,
} from "@/lib/accountingSettings";

export const dynamic = "force-dynamic";

  export const GET = withTenantRoute(async function GET(req: NextRequest) {
    try {
      if (isSqliteRuntime()) {
        await ensureSqliteDatabaseReady();
      }
      const auth = await authorizeApiAction({}, req, {
        moduleId: "system",
        action: "view",
      });
      if (!auth.ok) return auth.response;

      const row = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const accountingSettings = parseAccountingSettings(row);
      return NextResponse.json({ success: true, settings: accountingSettings });
    } catch (error) {
      console.error("GET /api/system/settings error:", error);
      return jsonError("تعذر تحميل إعدادات النظام / Failed to load system settings", 500);
    }
  });

  async function saveSettings(req: NextRequest) {
    try {
      if (isSqliteRuntime()) {
        await ensureSqliteDatabaseReady();
      }
      const body = (await req.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, req, {
        moduleId: "system",
        action: "settings",
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;
      const actorIdentity = actor.user || actor.userRole;
      if (!canManageUsers(actorIdentity) && !canManageSettings(actorIdentity)) {
        return forbiddenError(
          "⛔ تعديل إعدادات النظام محصور بمدير النظام / Modifying system settings requires admin permission"
        );
      }

      const existingRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const current = parseAccountingSettings(existingRow);

      const orgName = body.orgName !== undefined ? String(body.orgName).trim() : undefined;
      const logoText = body.logoText !== undefined ? String(body.logoText).trim() : undefined;
      const defaultLang =
        body.defaultLang === "en" || body.defaultLang === "ar" ? body.defaultLang : undefined;
      const defaultTheme =
        body.defaultTheme === "light" ||
          body.defaultTheme === "emerald" ||
          body.defaultTheme === "dark" ||
          body.defaultTheme === "royal" ||
          body.defaultTheme === "system"
          ? body.defaultTheme
          : undefined;
      const defaultCurrency =
        typeof body.defaultCurrency === "string" && body.defaultCurrency.trim().length >= 2
          ? body.defaultCurrency.trim().toUpperCase()
          : undefined;

      const fiscalYearStart =
        typeof body.fiscalYearStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.fiscalYearStart.trim())
          ? body.fiscalYearStart.trim()
          : undefined;
      const fiscalYearEnd =
        typeof body.fiscalYearEnd === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.fiscalYearEnd.trim())
          ? body.fiscalYearEnd.trim()
          : undefined;
      const periodLockDate =
        body.periodLockDate === null || body.periodLockDate === ""
          ? null
          : typeof body.periodLockDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.periodLockDate.trim())
            ? body.periodLockDate.trim()
            : undefined;

      const requireApprovalWorkflow =
        typeof body.requireApprovalWorkflow === "boolean" ? body.requireApprovalWorkflow : undefined;
      const costingMethod =
        body.costingMethod === "WEIGHTED_AVERAGE" || body.costingMethod === "FIFO"
          ? body.costingMethod
          : undefined;
      const negativeStockPolicy =
        body.negativeStockPolicy === "BLOCK" || body.negativeStockPolicy === "WARN"
          ? body.negativeStockPolicy
          : undefined;
      const printLayout =
        typeof body.printLayout === "string" && body.printLayout.trim()
          ? body.printLayout.trim().toUpperCase()
          : undefined;

      let mergedControlAccounts = current.controlAccounts;
      if (body.controlAccounts && typeof body.controlAccounts === "object" && !Array.isArray(body.controlAccounts)) {
        const incomingCtrl = body.controlAccounts as Record<string, unknown>;
        const knownKeys = new Set<string>(Object.keys(DEFAULT_CONTROL_ACCOUNTS));
        const normalizedPatch: Record<string, string> = {};
        const codesToVerify = new Set<string>();

        for (const [k, rawVal] of Object.entries(incomingCtrl)) {
          if (!knownKeys.has(k)) {
            return jsonError(
              `INVALID_CONTROL_ACCOUNT: مفتاح حساب رقابي غير معروف (${k}) / Unknown control account key (${k})`,
              400
            );
          }
          const code = String(rawVal ?? "").trim();
          if (!code) {
            return jsonError(
              `INVALID_CONTROL_ACCOUNT: كود الحساب الرقابي (${k}) مطلوب / Control account code for ${k} cannot be empty`,
              400
            );
          }
          normalizedPatch[k] = code;
          codesToVerify.add(code);
        }

        if (codesToVerify.size > 0) {
          const foundAccounts = await prisma.account.findMany({
            where: { code: { in: Array.from(codesToVerify) } },
            select: { code: true, type: true, isPosting: true, isActive: true, archivedAt: true },
          });
          const byCode = new Map(foundAccounts.map((a) => [a.code, a]));

          for (const [k, code] of Object.entries(normalizedPatch)) {
            const acc = byCode.get(code);
            if (!acc) {
              return jsonError(
                `INVALID_CONTROL_ACCOUNT: الحساب (${code}) المخصص لـ ${k} غير موجود في دليل الحسابات / Control account code ${code} for ${k} does not exist`,
                400
              );
            }
            if (!acc.isActive || acc.archivedAt !== null) {
              return jsonError(
                `INVALID_CONTROL_ACCOUNT: الحساب (${code}) المخصص لـ ${k} غير نشط أو مؤرشف / Control account ${code} for ${k} is inactive or archived`,
                400
              );
            }
            if (!acc.isPosting) {
              return jsonError(
                `INVALID_CONTROL_ACCOUNT: الحساب (${code}) المخصص لـ ${k} حساب تجميعي وليس حساب ترحيل / Control account ${code} for ${k} must be a posting account`,
                400
              );
            }
            const allowedTypes = CONTROL_ACCOUNT_EXPECTED_TYPES[k as keyof ControlAccountsMap];
            if (allowedTypes && !allowedTypes.includes(acc.type as never)) {
              return jsonError(
                `INVALID_CONTROL_ACCOUNT: نوع الحساب (${code}: ${acc.type}) لا يطابق النوع المتوقع لـ ${k} (${allowedTypes.join("/")}) / Account type mismatch for ${k}`,
                400
              );
            }
          }
        }

        mergedControlAccounts = {
          ...DEFAULT_CONTROL_ACCOUNTS,
          ...current.controlAccounts,
          ...normalizedPatch,
        };
      }

      const mergedSequences =
        body.documentSequences && typeof body.documentSequences === "object"
          ? { ...DEFAULT_DOCUMENT_SEQUENCES, ...current.documentSequences, ...(body.documentSequences as Record<string, unknown>) }
          : current.documentSequences;

      const existingAdminCfg = parseTenantAdminConfigJson(existingRow?.tenantAdminConfigJson);
      const hasThresholdUpdate =
        body.diskAlertThresholdPercent !== undefined &&
        body.diskAlertThresholdPercent !== null &&
        String(body.diskAlertThresholdPercent).trim() !== "";
      const nextDiskThreshold = hasThresholdUpdate
        ? clampDiskAlertThresholdPercent(
          body.diskAlertThresholdPercent,
          current.diskAlertThresholdPercent
        )
        : undefined;
      const hasAdminExtUpdate =
        hasThresholdUpdate ||
        body.budgetControlPolicy !== undefined ||
        typeof body.enableMultiCompanyConsolidation === "boolean" ||
        typeof body.enablePosShifts === "boolean" ||
        typeof body.enableHrPayrollEosb === "boolean";
      const nextTenantAdminConfigJson = hasAdminExtUpdate
        ? JSON.stringify({
          ...existingAdminCfg,
          ...(nextDiskThreshold !== undefined ? { diskAlertThresholdPercent: nextDiskThreshold } : {}),
          ...(body.budgetControlPolicy !== undefined
            ? {
                budgetControlPolicy:
                  String(body.budgetControlPolicy).toUpperCase() === "BLOCK"
                    ? "BLOCK"
                    : String(body.budgetControlPolicy).toUpperCase() === "WARN"
                      ? "WARN"
                      : "OFF",
              }
            : {}),
          ...(typeof body.enableMultiCompanyConsolidation === "boolean"
            ? { enableMultiCompanyConsolidation: body.enableMultiCompanyConsolidation }
            : {}),
          ...(typeof body.enablePosShifts === "boolean"
            ? { enablePosShifts: body.enablePosShifts }
            : {}),
          ...(typeof body.enableHrPayrollEosb === "boolean"
            ? { enableHrPayrollEosb: body.enableHrPayrollEosb }
            : {}),
          ...(hasThresholdUpdate
            ? {
                diskAlertThresholdUpdatedAt: new Date().toISOString(),
                diskAlertThresholdUpdatedBy: actor.userId || actor.userDisplay,
              }
            : {}),
        })
        : undefined;

      const updatedRow = await prisma.$transaction(async (tx) => {
        const saved = await tx.systemSettings.upsert({
          where: { id: "default" },
          update: {
            ...(orgName ? { orgName } : {}),
            ...(logoText ? { logoText } : {}),
            ...(defaultLang ? { defaultLang } : {}),
            ...(defaultTheme ? { defaultTheme } : {}),
            ...(defaultCurrency ? { defaultCurrency } : {}),
            ...(fiscalYearStart !== undefined ? { fiscalYearStart } : {}),
            ...(fiscalYearEnd !== undefined ? { fiscalYearEnd } : {}),
            ...(periodLockDate !== undefined ? { periodLockDate } : {}),
            ...(requireApprovalWorkflow !== undefined ? { requireApprovalWorkflow } : {}),
            ...(costingMethod ? { costingMethod } : {}),
            ...(negativeStockPolicy ? { negativeStockPolicy } : {}),
            ...(printLayout ? { printLayout } : {}),
            ...(body.controlAccounts ? { controlAccountsJson: JSON.stringify(mergedControlAccounts) } : {}),
            ...(body.documentSequences ? { documentSequencesJson: JSON.stringify(mergedSequences) } : {}),
            ...(nextTenantAdminConfigJson !== undefined
              ? { tenantAdminConfigJson: nextTenantAdminConfigJson }
              : {}),
          },
          create: {
            id: "default",
            orgName: orgName || current.orgName,
            logoText: logoText || current.logoText,
            defaultLang: defaultLang || current.defaultLang,
            defaultTheme: defaultTheme || current.defaultTheme,
            defaultCurrency: defaultCurrency || current.defaultCurrency,
            fiscalYearStart: fiscalYearStart || current.fiscalYearStart,
            fiscalYearEnd: fiscalYearEnd || current.fiscalYearEnd,
            periodLockDate: periodLockDate ?? current.periodLockDate,
            requireApprovalWorkflow: requireApprovalWorkflow ?? current.requireApprovalWorkflow,
            costingMethod: costingMethod || current.costingMethod,
            negativeStockPolicy: negativeStockPolicy || current.negativeStockPolicy,
            printLayout: printLayout || current.printLayout,
            controlAccountsJson: JSON.stringify(mergedControlAccounts),
            documentSequencesJson: JSON.stringify(mergedSequences),
            ...(nextTenantAdminConfigJson !== undefined
              ? { tenantAdminConfigJson: nextTenantAdminConfigJson }
              : {}),
          },
        });

        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "تحديث الإعدادات المحاسبية والتشغيلية",
          entityReference: "SystemSettings:default",
          details: JSON.stringify({
            periodLockDate: saved.periodLockDate,
            costingMethod: saved.costingMethod,
            negativeStockPolicy: saved.negativeStockPolicy,
            printLayout: saved.printLayout,
            ...(nextDiskThreshold !== undefined
              ? { diskAlertThresholdPercent: nextDiskThreshold }
              : {}),
          }),
        });
        return saved;
      });

      const state = await getBootstrapState();
      return NextResponse.json({
        success: true,
        settings: parseAccountingSettings(updatedRow),
        state,
      });
    } catch (error) {
      console.error("PUT/PATCH /api/system/settings error:", error);
      return jsonError("تعذر حفظ إعدادات النظام / Failed to save system settings", 500);
    }
  }

  export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
    return saveSettings(req);
  });

  export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
    return saveSettings(req);
  });
