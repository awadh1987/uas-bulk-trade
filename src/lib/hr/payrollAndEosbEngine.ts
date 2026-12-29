import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_CONTROL_ACCOUNTS, parseAccountingSettings } from "@/lib/accountingSettings";
import { dAdd, dDiv, dMul, dSub, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { ensureStandardCoaAccountTx } from "@/lib/accounting/coaEnsureHelper";
import {
  getExchangeRateToYER,
  postJournalEntry,
  syncTreasuryBalancesFromGlTx,
  type JournalLineInput,
} from "@/lib/accounting/ledgerService";

export function computePayrollSlipAmounts(input: {
  basicSalaryBase: number;
  allowancesBase: number;
  absenceDeduction?: number;
  advanceBalanceBase?: number;
  requestedAdvanceDeduction?: number;
  taxWithheldBase?: number;
}) {
  const basic = Math.max(0, round4(toNum(input.basicSalaryBase)));
  const allowances = Math.max(0, round4(toNum(input.allowancesBase)));
  const gross = round4(dAdd(basic, allowances, 4));
  const absenceDed = Math.min(gross, Math.max(0, round4(toNum(input.absenceDeduction))));
  const recognizedSalaryExp = Math.max(0, round4(dSub(gross, absenceDed, 4)));
  const tax = Math.min(recognizedSalaryExp, Math.max(0, round4(toNum(input.taxWithheldBase))));
  const remainingAfterTax = Math.max(0, round4(dSub(recognizedSalaryExp, tax, 4)));
  const advBal = Math.max(0, round4(toNum(input.advanceBalanceBase)));
  const requestedAdv =
    input.requestedAdvanceDeduction !== undefined
      ? Math.max(0, round4(toNum(input.requestedAdvanceDeduction)))
      : advBal;
  const advDed = Math.min(advBal, requestedAdv, remainingAfterTax);
  const netPay = Math.max(0, round4(dSub(remainingAfterTax, advDed, 4)));
  const carriedForwardAdvance = Math.max(0, round4(dSub(advBal, advDed, 4)));
  return {
    basic,
    allowances,
    gross,
    absenceDed,
    recognizedSalaryExp,
    tax,
    advDed,
    netPay,
    carriedForwardAdvance,
  };
}

async function resolveTreasuryPayoutFxTx(
  tx: Prisma.TransactionClient,
  treasury: { currency?: string | null; balance: unknown },
  amountBase: number,
  txDate: Date
): Promise<{
  currency: string;
  exchangeRate: number;
  amountForeign: number;
  amountBase: number;
}> {
  const curr = (treasury.currency || "YER").trim().toUpperCase() || "YER";
  const rate = curr === "YER" ? 1 : await getExchangeRateToYER(tx, curr, txDate);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(`EXCHANGE_RATE_MISSING:${curr}`);
  }
  const cleanBase = round4(amountBase);
  const amountForeign = curr === "YER" ? cleanBase : round4(dDiv(cleanBase, rate, 4));
  if (toNum(treasury.balance) < amountForeign - 0.0001) {
    throw new Error("INSUFFICIENT_TREASURY_BALANCE");
  }
  return { currency: curr, exchangeRate: rate, amountForeign, amountBase: cleanBase };
}

function toNum(v: unknown, fallback = 0): number {
  if (v === null || v === undefined) return fallback;
  return toDecimalNumber(
    typeof v === "number" || typeof v === "string" || (typeof v === "object" && "toString" in v)
      ? (v as DecimalLike)
      : String(v),
    fallback
  );
}

function round4(n: number): number {
  return round4Decimal(n);
}

export async function assertHrPayrollEnabled(): Promise<void> {
  const row = await prisma.systemSettings.findUnique({ where: { id: "default" } });
  const settings = parseAccountingSettings(row);
  if (!settings.enableHrPayrollEosb) {
    throw new Error("FEATURE_EXTENSION_DISABLED:enableHrPayrollEosb");
  }
}

export async function upsertHrEmployee(input: {
  employeeId?: string;
  employeeCode: string;
  fullNameAr: string;
  fullNameEn?: string;
  jobTitle?: string;
  department?: string;
  hireDate: Date | string;
  basicSalaryBase: number;
  housingAllowance?: number;
  transportAllowance?: number;
  otherAllowances?: number;
  monthlyLeaveDays?: number;
  eosbMonthsPerYear?: number;
  costCenterId?: string | null;
  salaryExpenseAccountCode?: string;
  notes?: string | null;
  tenantSlug?: string | null;
}) {
  await assertHrPayrollEnabled();
  const tenantSlug = input.tenantSlug || getActiveTenantSlug();
  const code = input.employeeCode.trim().toUpperCase();
  if (!code || !input.fullNameAr?.trim()) throw new Error("EMPLOYEE_CODE_AND_NAME_REQUIRED");
  const hireDate = new Date(input.hireDate);
  if (Number.isNaN(hireDate.getTime())) throw new Error("INVALID_HIRE_DATE");

  const payload = {
    tenantSlug,
    employeeCode: code,
    fullNameAr: input.fullNameAr.trim(),
    fullNameEn: input.fullNameEn?.trim() || input.fullNameAr.trim(),
    jobTitle: input.jobTitle?.trim() || "",
    department: input.department?.trim() || "",
    hireDate,
    basicSalaryBase: Math.max(0, round4(toNum(input.basicSalaryBase))),
    housingAllowance: Math.max(0, round4(toNum(input.housingAllowance))),
    transportAllowance: Math.max(0, round4(toNum(input.transportAllowance))),
    otherAllowances: Math.max(0, round4(toNum(input.otherAllowances))),
    monthlyLeaveDays: Math.max(0, round4(toNum(input.monthlyLeaveDays, 2.5))),
    eosbMonthsPerYear: Math.max(0, round4(toNum(input.eosbMonthsPerYear, 1.0))),
    costCenterId: input.costCenterId || null,
    salaryExpenseAccountCode: input.salaryExpenseAccountCode?.trim() || "535101",
    notes: input.notes?.trim() || null,
  };

  if (input.employeeId) {
    return prisma.hrEmployee.update({ where: { id: input.employeeId }, data: payload });
  }
  return prisma.hrEmployee.create({ data: payload });
}

export async function grantEmployeeAdvance(input: {
  employeeId: string;
  amountBase: number;
  treasuryId: string;
  date?: Date | string;
  notes?: string | null;
  createdById?: string | null;
}) {
  await assertHrPayrollEnabled();
  const amt = round4(toNum(input.amountBase));
  if (amt <= 0) throw new Error("ADVANCE_AMOUNT_MUST_BE_POSITIVE");
  const txDate = input.date ? new Date(input.date) : new Date();

  return prisma.$transaction(async (tx) => {
    const emp = await tx.hrEmployee.findUnique({ where: { id: input.employeeId } });
    if (!emp || emp.status !== "ACTIVE") throw new Error("ACTIVE_EMPLOYEE_NOT_FOUND");
    const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");
    const fx = await resolveTreasuryPayoutFxTx(tx, treasury, amt, txDate);

    const advAcc = await ensureStandardCoaAccountTx(tx, "114201");
    const je = await postJournalEntry({
      tx,
      date: txDate,
      reference: `ADV-${emp.employeeCode}`,
      narrationAr: `صرف سلفة موظف: ${emp.fullNameAr} (${emp.employeeCode})`,
      narrationEn: `Employee Advance: ${emp.fullNameEn || emp.fullNameAr}`,
      sourceType: "PAYROLL_PAYOUT",
      sourceId: emp.id,
      costCenterId: emp.costCenterId,
      createdById: input.createdById || undefined,
      status: "POSTED",
      lines: [
        {
          accountId: advAcc.id,
          debit: fx.amountBase,
          costCenterId: emp.costCenterId,
          memo: `سلفة موظف: ${emp.fullNameAr}`,
        },
        {
          accountId: treasury.accountId,
          credit: fx.amountForeign,
          ...(fx.currency !== "YER"
            ? {
              currency: fx.currency,
              exchangeRate: fx.exchangeRate,
              baseCredit: fx.amountBase,
            }
            : {}),
          costCenterId: emp.costCenterId,
          memo: `صرف سلفة من ${treasury.nameAr}`,
        },
      ],
    });

    await syncTreasuryBalancesFromGlTx(tx);
    const updatedEmp = await tx.hrEmployee.update({
      where: { id: emp.id },
      data: { advanceBalanceBase: round4(dAdd(toNum(emp.advanceBalanceBase), amt, 4)) },
    });

    return { employee: updatedEmp, journalEntry: je };
  });
}

export async function executeMonthlyPayrollRun(input: {
  periodCode: string; // YYYY-MM
  payDate?: Date | string;
  employeeAdjustments?: Array<{
    employeeId: string;
    absenceDeduction?: number;
    advanceDeduction?: number;
    taxWithheldBase?: number;
  }>;
  payNowTreasuryId?: string | null;
  notes?: string | null;
  createdById?: string | null;
  tenantSlug?: string | null;
}) {
  await assertHrPayrollEnabled();
  const tenantSlug = input.tenantSlug || getActiveTenantSlug();
  const periodCode = input.periodCode.trim();
  if (!/^\d{4}-\d{2}$/.test(periodCode)) {
    throw new Error("INVALID_PAYROLL_PERIOD_CODE");
  }
  const payDate = input.payDate ? new Date(input.payDate) : new Date(`${periodCode}-28T12:00:00Z`);
  if (Number.isNaN(payDate.getTime())) throw new Error("INVALID_PAYROLL_DATE");

  const adjMap = new Map(
    (input.employeeAdjustments || []).map((a) => [a.employeeId, a])
  );

  return prisma.$transaction(async (tx) => {
    const existing = await tx.payrollRun.findUnique({
      where: { tenantSlug_periodCode: { tenantSlug, periodCode } },
    });
    if (existing && existing.status !== "VOIDED") {
      throw new Error(`PAYROLL_RUN_ALREADY_EXISTS:${periodCode}`);
    }

    const employees = await tx.hrEmployee.findMany({
      where: { status: "ACTIVE" },
      orderBy: { employeeCode: "asc" },
    });
    if (employees.length === 0) throw new Error("NO_ACTIVE_HR_EMPLOYEES");

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;

    let totalGrossBase = 0;
    let totalAbsenceDeductions = 0;
    let totalAdvanceDeductions = 0;
    let totalTaxWithheldBase = 0;
    let totalNetPayBase = 0;
    let totalLeaveAccrualBase = 0;
    let totalEosbAccrualBase = 0;

    const salaryDebitsByKey = new Map<string, { accountCode: string; costCenterId: string | null; amount: number }>();

    const slipDrafts: Array<{
      employeeId: string;
      empName: string;
      costCenterId: string | null;
      basicSalaryBase: number;
      allowancesBase: number;
      grossPayBase: number;
      absenceDeduction: number;
      advanceDeduction: number;
      taxWithheldBase: number;
      netPayBase: number;
      leaveAccrualBase: number;
      eosbAccrualBase: number;
    }> = [];

    for (const emp of employees) {
      const adj = adjMap.get(emp.id);
      const allowancesSum = round4(
        dAdd(
          dAdd(toNum(emp.housingAllowance), toNum(emp.transportAllowance), 4),
          toNum(emp.otherAllowances),
          4
        )
      );
      const slipCalc = computePayrollSlipAmounts({
        basicSalaryBase: toNum(emp.basicSalaryBase),
        allowancesBase: allowancesSum,
        absenceDeduction: adj?.absenceDeduction,
        advanceBalanceBase: toNum(emp.advanceBalanceBase),
        requestedAdvanceDeduction: adj?.advanceDeduction,
        taxWithheldBase: adj?.taxWithheldBase,
      });
      const {
        basic,
        allowances,
        gross,
        absenceDed,
        recognizedSalaryExp,
        tax,
        advDed,
        netPay,
      } = slipCalc;

      // IAS 19 accruals (pro-rata monthly leave & EOSB liability)
      const leaveAccrual = round4(dMul(dDiv(basic, 30, 6), toNum(emp.monthlyLeaveDays, 2.5), 4));
      const eosbAccrual = round4(dDiv(dMul(basic, toNum(emp.eosbMonthsPerYear, 1), 6), 12, 4));
      const accCode = emp.salaryExpenseAccountCode || "535101";
      const sKey = `${accCode}::${emp.costCenterId || ""}`;
      const existingBucket = salaryDebitsByKey.get(sKey) ?? {
        accountCode: accCode,
        costCenterId: emp.costCenterId,
        amount: 0,
      };
      existingBucket.amount = round4(dAdd(existingBucket.amount, recognizedSalaryExp, 4));
      salaryDebitsByKey.set(sKey, existingBucket);

      totalGrossBase = dAdd(totalGrossBase, gross, 4);
      totalAbsenceDeductions = dAdd(totalAbsenceDeductions, absenceDed, 4);
      totalAdvanceDeductions = dAdd(totalAdvanceDeductions, advDed, 4);
      totalTaxWithheldBase = dAdd(totalTaxWithheldBase, tax, 4);
      totalNetPayBase = dAdd(totalNetPayBase, netPay, 4);
      totalLeaveAccrualBase = dAdd(totalLeaveAccrualBase, leaveAccrual, 4);
      totalEosbAccrualBase = dAdd(totalEosbAccrualBase, eosbAccrual, 4);

      slipDrafts.push({
        employeeId: emp.id,
        empName: emp.fullNameAr,
        costCenterId: emp.costCenterId,
        basicSalaryBase: basic,
        allowancesBase: allowances,
        grossPayBase: gross,
        absenceDeduction: absenceDed,
        advanceDeduction: advDed,
        taxWithheldBase: tax,
        netPayBase: netPay,
        leaveAccrualBase: leaveAccrual,
        eosbAccrualBase: eosbAccrual,
      });
    }

    const runCount = await tx.payrollRun.count();
    const runNumber = `PAY-${periodCode}-${String(runCount + 1).padStart(3, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;

    const run = await tx.payrollRun.create({
      data: {
        tenantSlug,
        runNumber,
        periodCode,
        payDate,
        status: "POSTED",
        totalGrossBase: round4(totalGrossBase),
        totalDeductionsBase: round4(dAdd(totalAbsenceDeductions, totalAdvanceDeductions, 4)),
        totalTaxWithheldBase: round4(totalTaxWithheldBase),
        totalNetPayBase: round4(totalNetPayBase),
        totalLeaveAccrualBase: round4(totalLeaveAccrualBase),
        totalEosbAccrualBase: round4(totalEosbAccrualBase),
        treasuryId: input.payNowTreasuryId || null,
        notes: input.notes?.trim() || null,
        createdById: input.createdById || null,
      },
    });

    const lines: JournalLineInput[] = [];
    for (const bucket of salaryDebitsByKey.values()) {
      if (bucket.amount <= 0) continue;
      const acc = await ensureStandardCoaAccountTx(tx, bucket.accountCode);
      lines.push({
        accountId: acc.id,
        debit: bucket.amount,
        costCenterId: bucket.costCenterId,
        memo: `رواتب وبدلات شهر ${periodCode}`,
      });
    }

    if (totalLeaveAccrualBase > 0.0001) {
      const leaveExp = await ensureStandardCoaAccountTx(tx, "535201");
      const leaveLiab = await ensureStandardCoaAccountTx(tx, "212301");
      lines.push(
        { accountId: leaveExp.id, debit: round4(totalLeaveAccrualBase), memo: `مصروف مخصص إجازات (${periodCode})` },
        { accountId: leaveLiab.id, credit: round4(totalLeaveAccrualBase), memo: `مخصص إجازات مستحقة (${periodCode})` }
      );
    }

    if (totalEosbAccrualBase > 0.0001) {
      const eosbExp = await ensureStandardCoaAccountTx(tx, "535301");
      const eosbLiab = await ensureStandardCoaAccountTx(tx, "221101");
      lines.push(
        { accountId: eosbExp.id, debit: round4(totalEosbAccrualBase), memo: `مصروف مكافأة نهاية الخدمة IAS 19 (${periodCode})` },
        { accountId: eosbLiab.id, credit: round4(totalEosbAccrualBase), memo: `مخصص نهاية الخدمة IAS 19 (${periodCode})` }
      );
    }

    if (totalNetPayBase > 0.0001) {
      const accruedSal = await ensureStandardCoaAccountTx(tx, "212201");
      lines.push({
        accountId: accruedSal.id,
        credit: round4(totalNetPayBase),
        memo: `صافي رواتب مستحقة الدفع (${periodCode})`,
      });
    }

    if (totalAdvanceDeductions > 0.0001) {
      const advAcc = await ensureStandardCoaAccountTx(tx, "114201");
      lines.push({
        accountId: advAcc.id,
        credit: round4(totalAdvanceDeductions),
        memo: `استرداد سلف موظفين (${periodCode})`,
      });
    }

    if (totalTaxWithheldBase > 0.0001) {
      const whtAcc = await ensureStandardCoaAccountTx(
        tx,
        ctrl.whtPayableAccount || DEFAULT_CONTROL_ACCOUNTS.whtPayableAccount || "214201"
      );
      lines.push({
        accountId: whtAcc.id,
        credit: round4(totalTaxWithheldBase),
        memo: `ضريبة الدخل/كسب العمل المستقطعة (${periodCode})`,
      });
    }

    const accrualJe = await postJournalEntry({
      tx,
      date: payDate,
      reference: runNumber,
      narrationAr: `استحقاق مسير الرواتب ومخصصات IAS 19 لشهر ${periodCode}`,
      narrationEn: `Monthly Payroll & IAS 19 Accrual Run ${periodCode}`,
      sourceType: "PAYROLL_ACCRUAL",
      sourceId: run.id,
      createdById: input.createdById || undefined,
      status: "POSTED",
      lines,
    });

    for (const slip of slipDrafts) {
      await tx.payrollSlip.create({
        data: {
          tenantSlug,
          payrollRunId: run.id,
          employeeId: slip.employeeId,
          basicSalaryBase: slip.basicSalaryBase,
          allowancesBase: slip.allowancesBase,
          grossPayBase: slip.grossPayBase,
          absenceDeduction: slip.absenceDeduction,
          advanceDeduction: slip.advanceDeduction,
          taxWithheldBase: slip.taxWithheldBase,
          netPayBase: slip.netPayBase,
          leaveAccrualBase: slip.leaveAccrualBase,
          eosbAccrualBase: slip.eosbAccrualBase,
        },
      });

      if (slip.eosbAccrualBase > 0) {
        await tx.eosbAccrualEntry.create({
          data: {
            tenantSlug,
            employeeId: slip.employeeId,
            entryType: "MONTHLY_ACCRUAL",
            periodCode,
            date: payDate,
            amountBase: slip.eosbAccrualBase,
            journalEntryId: accrualJe.id,
            notes: `مخصص نهاية خدمة شهري (${periodCode})`,
          },
        });
      }

      const empRow = await tx.hrEmployee.findUniqueOrThrow({ where: { id: slip.employeeId } });
      await tx.hrEmployee.update({
        where: { id: slip.employeeId },
        data: {
          accumulatedEosbBase: round4(dAdd(toNum(empRow.accumulatedEosbBase), slip.eosbAccrualBase, 4)),
          accumulatedLeaveBase: round4(dAdd(toNum(empRow.accumulatedLeaveBase), slip.leaveAccrualBase, 4)),
          advanceBalanceBase: Math.max(0, round4(dSub(toNum(empRow.advanceBalanceBase), slip.advanceDeduction, 4))),
        },
      });
    }

    let payoutJe: { id: string; entryNumber: string } | null = null;
    if (input.payNowTreasuryId && totalNetPayBase > 0.0001) {
      const treasury = await tx.treasuryAccount.findUnique({
        where: { id: input.payNowTreasuryId },
        include: { account: { select: { defaultCostCenterId: true } } },
      });
      if (!treasury) throw new Error("TREASURY_NOT_FOUND");
      const fx = await resolveTreasuryPayoutFxTx(tx, treasury, totalNetPayBase, payDate);
      const accruedSal = await ensureStandardCoaAccountTx(tx, "212201");
      const payoutCcId = treasury.account?.defaultCostCenterId ?? null;
      payoutJe = await postJournalEntry({
        tx,
        date: payDate,
        reference: `${runNumber}-PAY`,
        narrationAr: `صرف رواتب الموظفين لشهر ${periodCode} من ${treasury.nameAr}`,
        narrationEn: `Payroll Disbursement ${periodCode}`,
        sourceType: "PAYROLL_PAYOUT",
        sourceId: `${run.id}-PAY`,
        costCenterId: payoutCcId,
        createdById: input.createdById || undefined,
        status: "POSTED",
        lines: [
          {
            accountId: accruedSal.id,
            debit: fx.amountBase,
            costCenterId: payoutCcId,
            memo: `سداد رواتب مستحقة ${periodCode}`,
          },
          {
            accountId: treasury.accountId,
            credit: fx.amountForeign,
            ...(fx.currency !== "YER"
              ? {
                currency: fx.currency,
                exchangeRate: fx.exchangeRate,
                baseCredit: fx.amountBase,
              }
              : {}),
            costCenterId: payoutCcId,
            memo: `صرف رواتب من ${treasury.nameAr}`,
          },
        ],
      });
      await syncTreasuryBalancesFromGlTx(tx);
    }

    const updatedRun = await tx.payrollRun.update({
      where: { id: run.id },
      data: {
        status: payoutJe ? "PAID" : "POSTED",
        accrualJournalEntryId: accrualJe.id,
        payoutJournalEntryId: payoutJe?.id || null,
      },
      include: { slips: true },
    });

    return { run: updatedRun, accrualJournalEntry: accrualJe, payoutJournalEntry: payoutJe };
  });
}

export async function settleEmployeeTerminationEosb(input: {
  employeeId: string;
  terminationDate?: Date | string;
  finalEosbSettlementBase?: number;
  treasuryId: string;
  notes?: string | null;
  createdById?: string | null;
}) {
  await assertHrPayrollEnabled();
  const termDate = input.terminationDate ? new Date(input.terminationDate) : new Date();

  return prisma.$transaction(async (tx) => {
    const emp = await tx.hrEmployee.findUnique({ where: { id: input.employeeId } });
    if (!emp) throw new Error("HR_EMPLOYEE_NOT_FOUND");
    if (emp.status === "TERMINATED") throw new Error("EMPLOYEE_ALREADY_TERMINATED");

    const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");

    const accumulated = round4(toNum(emp.accumulatedEosbBase));
    const settlementAmt =
      input.finalEosbSettlementBase !== undefined
        ? Math.max(0, round4(toNum(input.finalEosbSettlementBase)))
        : accumulated;
    if (settlementAmt <= 0) throw new Error("EOSB_SETTLEMENT_AMOUNT_MUST_BE_POSITIVE");
    const fx = await resolveTreasuryPayoutFxTx(tx, treasury, settlementAmt, termDate);

    const eosbLiab = await ensureStandardCoaAccountTx(tx, "221101");
    const eosbExp = await ensureStandardCoaAccountTx(tx, "535301");
    const lines: JournalLineInput[] = [];

    const drawFromProvision = Math.min(accumulated, settlementAmt);
    if (drawFromProvision > 0.0001) {
      lines.push({
        accountId: eosbLiab.id,
        debit: round4(drawFromProvision),
        costCenterId: emp.costCenterId,
        memo: `تسوية مخصص نهاية خدمة IAS 19 - ${emp.fullNameAr}`,
      });
    }
    const diff = round4(dSub(settlementAmt, accumulated, 4));
    if (diff > 0.0001) {
      // Additional final service indemnity expense above accrued provision
      lines.push({
        accountId: eosbExp.id,
        debit: diff,
        costCenterId: emp.costCenterId,
        memo: `تسوية فروق مكافأة نهاية خدمة إضافية - ${emp.fullNameAr}`,
      });
    } else if (diff < -0.0001 && accumulated > settlementAmt) {
      // Release unused excess EOSB provision cleanly
      const excessRelease = round4(dSub(accumulated, settlementAmt, 4));
      lines.push(
        {
          accountId: eosbLiab.id,
          debit: excessRelease,
          costCenterId: emp.costCenterId,
          memo: `عكس فائض مخصص نهاية خدمة غير مستخدم - ${emp.fullNameAr}`,
        },
        {
          accountId: eosbExp.id,
          credit: excessRelease,
          costCenterId: emp.costCenterId,
          memo: `عكس مصروف نهاية خدمة زائد - ${emp.fullNameAr}`,
        }
      );
    }

    lines.push({
      accountId: treasury.accountId,
      credit: fx.amountForeign,
      ...(fx.currency !== "YER"
        ? {
          currency: fx.currency,
          exchangeRate: fx.exchangeRate,
          baseCredit: fx.amountBase,
        }
        : {}),
      costCenterId: emp.costCenterId,
      memo: `صرف مستحقات نهاية الخدمة - ${emp.fullNameAr}`,
    });

    const periodCode = `${termDate.getUTCFullYear()}-${String(termDate.getUTCMonth() + 1).padStart(2, "0")}`;
    const je = await postJournalEntry({
      tx,
      date: termDate,
      reference: `EOSB-${emp.employeeCode}`,
      narrationAr: `تسوية وصرف مستحقات نهاية الخدمة IAS 19: ${emp.fullNameAr}`,
      narrationEn: `IAS 19 EOSB Termination Settlement: ${emp.fullNameEn || emp.fullNameAr}`,
      sourceType: "EOSB_SETTLEMENT",
      sourceId: emp.id,
      costCenterId: emp.costCenterId,
      createdById: input.createdById || undefined,
      status: "POSTED",
      lines,
    });

    await syncTreasuryBalancesFromGlTx(tx);

    const eosbEntry = await tx.eosbAccrualEntry.create({
      data: {
        tenantSlug: emp.tenantSlug,
        employeeId: emp.id,
        entryType: "TERMINATION_SETTLEMENT",
        periodCode,
        date: termDate,
        amountBase: -settlementAmt,
        journalEntryId: je.id,
        notes: input.notes?.trim() || "صرف تسوية نهاية الخدمة",
      },
    });

    const updatedEmp = await tx.hrEmployee.update({
      where: { id: emp.id },
      data: {
        status: "TERMINATED",
        terminationDate: termDate,
        accumulatedEosbBase: 0,
      },
    });

    return { employee: updatedEmp, eosbEntry, journalEntry: je };
  });
}

export async function listHrPayrollSummary() {
  await assertHrPayrollEnabled();
  const [employees, runs, eosbEntries] = await Promise.all([
    prisma.hrEmployee.findMany({ orderBy: { employeeCode: "asc" } }),
    prisma.payrollRun.findMany({
      include: { slips: true },
      orderBy: { periodCode: "desc" },
      take: 24,
    }),
    prisma.eosbAccrualEntry.findMany({
      orderBy: { date: "desc" },
      take: 50,
    }),
  ]);
  return { employees, runs, eosbEntries };
}
