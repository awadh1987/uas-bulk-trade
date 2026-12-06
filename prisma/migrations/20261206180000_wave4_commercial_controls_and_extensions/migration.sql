-- Wave 4: Commercial Controls, Budgeting, Recurring/Auto-Reverse GL, SaaS IFRS 15 & Enterprise Extensions

ALTER TABLE "JournalEntry" ADD COLUMN IF NOT EXISTS "autoReverseNextPeriod" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "JournalEntry" ADD COLUMN IF NOT EXISTS "autoReverseDate" TIMESTAMP(3);
ALTER TABLE "JournalEntry" ADD COLUMN IF NOT EXISTS "autoReversedByEntryId" TEXT;
ALTER TABLE "JournalEntry" ADD COLUMN IF NOT EXISTS "recurringScheduleId" TEXT;

ALTER TABLE "VendorBill" ADD COLUMN IF NOT EXISTS "supplierInvoiceNumber" TEXT;
ALTER TABLE "VendorBill" ADD COLUMN IF NOT EXISTS "duplicateOverrideById" TEXT;
ALTER TABLE "VendorBill" ADD COLUMN IF NOT EXISTS "duplicateOverrideReason" TEXT;

ALTER TABLE "PaymentVoucher" ADD COLUMN IF NOT EXISTS "unappliedAccountCode" TEXT;

ALTER TABLE "SalesInvoice" ADD COLUMN IF NOT EXISTS "writtenOffAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;

ALTER TABLE "ReceiptVoucher" ADD COLUMN IF NOT EXISTS "unappliedAccountCode" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "BankReconciliationStatement" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "statementNumber" TEXT NOT NULL,
    "treasuryId" TEXT NOT NULL,
    "statementDate" TIMESTAMP(3) NOT NULL,
    "openingBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "closingBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "glBookBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "depositsInTransitTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "outstandingChequesTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "adjustedBankBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "unreconciledDifference" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "createdById" TEXT,
    "finalizedById" TEXT,
    "finalizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankReconciliationStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "BankReconciliationLine" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "statementId" TEXT NOT NULL,
    "lineType" TEXT NOT NULL DEFAULT 'STATEMENT_ROW',
    "lineDate" TIMESTAMP(3) NOT NULL,
    "reference" TEXT,
    "description" TEXT NOT NULL,
    "debit" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "credit" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "signedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "matchStatus" TEXT NOT NULL DEFAULT 'UNMATCHED_BANK',
    "matchedJournalLineId" TEXT,
    "matchedJournalEntryId" TEXT,
    "matchedDispatchId" TEXT,
    "adjustmentJournalEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankReconciliationLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PostDatedCheque" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "pdcNumber" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "chequeNumber" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "issueDate" TIMESTAMP(3) NOT NULL,
    "maturityDate" TIMESTAMP(3) NOT NULL,
    "customerId" TEXT,
    "vendorId" TEXT,
    "treasuryId" TEXT,
    "amount" DECIMAL(65,30) NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL(65,30) NOT NULL DEFAULT 1.0,
    "baseAmount" DECIMAL(65,30) NOT NULL,
    "allocationsJson" TEXT,
    "unappliedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "issueJournalEntryId" TEXT,
    "clearJournalEntryId" TEXT,
    "bounceJournalEntryId" TEXT,
    "clearedAt" TIMESTAMP(3),
    "bouncedAt" TIMESTAMP(3),
    "bounceReason" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostDatedCheque_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PettyCashFund" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "custodianUserId" TEXT,
    "custodianName" TEXT NOT NULL,
    "treasuryAccountId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "imprestLimit" DECIMAL(65,30) NOT NULL,
    "singleExpenseLimit" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "currentBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "costCenterId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PettyCashFund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PettyCashVoucher" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "voucherNumber" TEXT NOT NULL,
    "fundId" TEXT NOT NULL,
    "voucherType" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "countedAmount" DECIMAL(65,30),
    "varianceAmount" DECIMAL(65,30) DEFAULT 0,
    "expenseAccountId" TEXT,
    "sourceTreasuryId" TEXT,
    "costCenterId" TEXT,
    "projectId" TEXT,
    "description" TEXT NOT NULL,
    "receiptRef" TEXT,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "journalEntryId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PettyCashVoucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "BadDebtProvisionRun" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "runNumber" TEXT NOT NULL,
    "asOfDate" TIMESTAMP(3) NOT NULL,
    "bucketRatesJson" TEXT NOT NULL,
    "totalArExposedBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "requiredAllowance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "previousAllowance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "adjustmentDeltaBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BadDebtProvisionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "BadDebtWriteOff" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "writeOffNumber" TEXT NOT NULL,
    "actionType" TEXT NOT NULL DEFAULT 'WRITE_OFF',
    "customerId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amountBase" DECIMAL(65,30) NOT NULL,
    "allowanceUsed" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "directExpense" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "treasuryId" TEXT,
    "reason" TEXT NOT NULL,
    "journalEntryId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BadDebtWriteOff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "LandedCostAllocation" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "allocationNumber" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "allocationMethod" TEXT NOT NULL DEFAULT 'VALUE',
    "fundingSource" TEXT NOT NULL DEFAULT 'CLEARING',
    "vendorId" TEXT,
    "vendorBillId" TEXT,
    "treasuryId" TEXT,
    "freightBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "customsBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "clearanceBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "handlingBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalLandedCostBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "capitalizedInventoryBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cogsExpensedBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LandedCostAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "LandedCostAllocationLine" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "allocationId" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "basisWeight" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "allocatedCostBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "capitalizedBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cogsExpensedBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "qtyOnHandAtAlloc" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "qtyInitial" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "unitCostBefore" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "unitCostAfter" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LandedCostAllocationLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "InventoryNrvValuation" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "valuationNumber" TEXT NOT NULL,
    "asOfDate" TIMESTAMP(3) NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "lotId" TEXT,
    "qtyOnHandBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "costPerUnitBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "nrvPerUnitBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "requiredWriteDown" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "previousWriteDown" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "adjustmentDeltaBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryNrvValuation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "BudgetHeader" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "budgetCode" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "fiscalYearCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "controlPolicy" TEXT NOT NULL DEFAULT 'WARN',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "totalBudgetBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetHeader_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "BudgetLine" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "budgetId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "costCenterId" TEXT,
    "projectId" TEXT,
    "month" INTEGER NOT NULL,
    "periodCode" TEXT NOT NULL,
    "budgetedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "RecurringJournalSchedule" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "scheduleCode" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "frequency" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "nextRunDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastRunEntryId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "autoPost" BOOLEAN NOT NULL DEFAULT true,
    "autoReverseNext" BOOLEAN NOT NULL DEFAULT false,
    "linesJson" TEXT NOT NULL,
    "runCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecurringJournalSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SaasSubscriptionRevenueSchedule" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "orderId" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "customerTenantSlug" TEXT,
    "planId" TEXT NOT NULL,
    "billingCycle" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "exchangeRate" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "grossForeignAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalBaseAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "recognizedBaseAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "deferredBaseBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "serviceStartDate" TIMESTAMP(3) NOT NULL,
    "serviceEndDate" TIMESTAMP(3) NOT NULL,
    "validityDays" INTEGER NOT NULL DEFAULT 30,
    "collectionJournalId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaasSubscriptionRevenueSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SaasRevenueRecognitionLog" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "scheduleId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "recognizedDate" TIMESTAMP(3) NOT NULL,
    "amountBase" DECIMAL(65,30) NOT NULL,
    "journalEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaasRevenueRecognitionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ConsolidationGroup" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "groupCode" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "parentTenantSlug" TEXT NOT NULL DEFAULT 'default',
    "reportingCurrency" TEXT NOT NULL DEFAULT 'YER',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConsolidationGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ConsolidationEntity" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "groupId" TEXT NOT NULL,
    "entityCode" TEXT NOT NULL,
    "entityNameAr" TEXT NOT NULL,
    "entityNameEn" TEXT NOT NULL DEFAULT '',
    "memberTenantSlug" TEXT,
    "functionalCurrency" TEXT NOT NULL DEFAULT 'YER',
    "ownershipPct" DECIMAL(65,30) NOT NULL DEFAULT 100,
    "consolidationMethod" TEXT NOT NULL DEFAULT 'FULL',
    "isParent" BOOLEAN NOT NULL DEFAULT false,
    "closingRateOverride" DECIMAL(65,30),
    "averageRateOverride" DECIMAL(65,30),
    "externalTrialBalanceJson" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConsolidationEntity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "IntercompanyEliminationRule" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "groupId" TEXT NOT NULL,
    "ruleType" TEXT NOT NULL,
    "sourceEntityCode" TEXT NOT NULL,
    "targetEntityCode" TEXT NOT NULL,
    "debitAccountCode" TEXT NOT NULL,
    "creditAccountCode" TEXT NOT NULL,
    "eliminationAmountBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "description" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntercompanyEliminationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ConsolidationRun" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "groupId" TEXT NOT NULL,
    "runNumber" TEXT NOT NULL,
    "asOfDate" TIMESTAMP(3) NOT NULL,
    "summaryJson" TEXT NOT NULL,
    "isBalanced" BOOLEAN NOT NULL DEFAULT true,
    "ctaAmountBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "nciEquityBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "eliminationsTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConsolidationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PosShift" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "shiftNumber" TEXT NOT NULL,
    "registerCode" TEXT NOT NULL DEFAULT 'POS-01',
    "warehouseId" TEXT NOT NULL,
    "treasuryId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "costCenterId" TEXT,
    "cashierUserId" TEXT NOT NULL,
    "cashierName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "openingFloatBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cashSalesBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cardSalesBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cashReturnsBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cashInBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cashOutBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "taxTotalBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cogsTotalBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "expectedCashBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "countedCashBase" DECIMAL(65,30),
    "overShortBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "zReportJournalEntryId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PosShift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PosShiftTransaction" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "shiftId" TEXT NOT NULL,
    "txNumber" TEXT NOT NULL,
    "txType" TEXT NOT NULL,
    "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
    "itemId" TEXT,
    "unitId" TEXT,
    "quantity" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "subTotalBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "taxBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cogsBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PosShiftTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "HrEmployee" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "employeeCode" TEXT NOT NULL,
    "fullNameAr" TEXT NOT NULL,
    "fullNameEn" TEXT NOT NULL DEFAULT '',
    "jobTitle" TEXT NOT NULL DEFAULT '',
    "department" TEXT NOT NULL DEFAULT '',
    "hireDate" TIMESTAMP(3) NOT NULL,
    "terminationDate" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "basicSalaryBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "housingAllowance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "transportAllowance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "otherAllowances" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "monthlyLeaveDays" DECIMAL(65,30) NOT NULL DEFAULT 2.5,
    "eosbMonthsPerYear" DECIMAL(65,30) NOT NULL DEFAULT 1.0,
    "accumulatedEosbBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "accumulatedLeaveBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "advanceBalanceBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "costCenterId" TEXT,
    "salaryExpenseAccountCode" TEXT NOT NULL DEFAULT '535101',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrEmployee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PayrollRun" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "runNumber" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "payDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "totalGrossBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalDeductionsBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalTaxWithheldBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalNetPayBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalLeaveAccrualBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalEosbAccrualBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "accrualJournalEntryId" TEXT,
    "payoutJournalEntryId" TEXT,
    "treasuryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PayrollSlip" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "payrollRunId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "basicSalaryBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "allowancesBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "grossPayBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "absenceDeduction" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "advanceDeduction" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "taxWithheldBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "netPayBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "leaveAccrualBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "eosbAccrualBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollSlip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EosbAccrualEntry" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "employeeId" TEXT NOT NULL,
    "entryType" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amountBase" DECIMAL(65,30) NOT NULL,
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EosbAccrualEntry_pkey" PRIMARY KEY ("id")
);

-- Indexes
CREATE INDEX IF NOT EXISTS "JournalEntry_autoReverseNextPeriod_autoReverseDate_idx" ON "JournalEntry"("autoReverseNextPeriod", "autoReverseDate");
CREATE INDEX IF NOT EXISTS "VendorBill_tenantSlug_vendorId_supplierInvoiceNumber_idx" ON "VendorBill"("tenantSlug", "vendorId", "supplierInvoiceNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "BankReconciliationStatement_statementNumber_key" ON "BankReconciliationStatement"("statementNumber");
CREATE INDEX IF NOT EXISTS "BankReconciliationStatement_tenantSlug_treasuryId_statement_idx" ON "BankReconciliationStatement"("tenantSlug", "treasuryId", "statementDate");
CREATE INDEX IF NOT EXISTS "BankReconciliationStatement_tenantSlug_status_idx" ON "BankReconciliationStatement"("tenantSlug", "status");
CREATE INDEX IF NOT EXISTS "BankReconciliationLine_statementId_matchStatus_idx" ON "BankReconciliationLine"("statementId", "matchStatus");
CREATE INDEX IF NOT EXISTS "BankReconciliationLine_matchedJournalLineId_idx" ON "BankReconciliationLine"("matchedJournalLineId");
CREATE INDEX IF NOT EXISTS "BankReconciliationLine_matchedJournalEntryId_idx" ON "BankReconciliationLine"("matchedJournalEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "PostDatedCheque_pdcNumber_key" ON "PostDatedCheque"("pdcNumber");
CREATE INDEX IF NOT EXISTS "PostDatedCheque_tenantSlug_direction_status_maturityDate_idx" ON "PostDatedCheque"("tenantSlug", "direction", "status", "maturityDate");
CREATE INDEX IF NOT EXISTS "PostDatedCheque_customerId_status_idx" ON "PostDatedCheque"("customerId", "status");
CREATE INDEX IF NOT EXISTS "PostDatedCheque_vendorId_status_idx" ON "PostDatedCheque"("vendorId", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "PettyCashFund_code_key" ON "PettyCashFund"("code");
CREATE UNIQUE INDEX IF NOT EXISTS "PettyCashFund_treasuryAccountId_key" ON "PettyCashFund"("treasuryAccountId");
CREATE UNIQUE INDEX IF NOT EXISTS "PettyCashFund_accountId_key" ON "PettyCashFund"("accountId");
CREATE INDEX IF NOT EXISTS "PettyCashFund_tenantSlug_isActive_idx" ON "PettyCashFund"("tenantSlug", "isActive");
CREATE UNIQUE INDEX IF NOT EXISTS "PettyCashVoucher_voucherNumber_key" ON "PettyCashVoucher"("voucherNumber");
CREATE INDEX IF NOT EXISTS "PettyCashVoucher_tenantSlug_fundId_date_idx" ON "PettyCashVoucher"("tenantSlug", "fundId", "date");
CREATE UNIQUE INDEX IF NOT EXISTS "BadDebtProvisionRun_runNumber_key" ON "BadDebtProvisionRun"("runNumber");
CREATE INDEX IF NOT EXISTS "BadDebtProvisionRun_tenantSlug_asOfDate_idx" ON "BadDebtProvisionRun"("tenantSlug", "asOfDate");
CREATE UNIQUE INDEX IF NOT EXISTS "BadDebtWriteOff_writeOffNumber_key" ON "BadDebtWriteOff"("writeOffNumber");
CREATE INDEX IF NOT EXISTS "BadDebtWriteOff_tenantSlug_customerId_date_idx" ON "BadDebtWriteOff"("tenantSlug", "customerId", "date");
CREATE INDEX IF NOT EXISTS "BadDebtWriteOff_invoiceId_date_idx" ON "BadDebtWriteOff"("invoiceId", "date");
CREATE UNIQUE INDEX IF NOT EXISTS "LandedCostAllocation_allocationNumber_key" ON "LandedCostAllocation"("allocationNumber");
CREATE INDEX IF NOT EXISTS "LandedCostAllocation_tenantSlug_date_status_idx" ON "LandedCostAllocation"("tenantSlug", "date", "status");
CREATE INDEX IF NOT EXISTS "LandedCostAllocationLine_allocationId_idx" ON "LandedCostAllocationLine"("allocationId");
CREATE INDEX IF NOT EXISTS "LandedCostAllocationLine_lotId_idx" ON "LandedCostAllocationLine"("lotId");
CREATE INDEX IF NOT EXISTS "LandedCostAllocationLine_itemId_warehouseId_idx" ON "LandedCostAllocationLine"("itemId", "warehouseId");
CREATE UNIQUE INDEX IF NOT EXISTS "InventoryNrvValuation_valuationNumber_key" ON "InventoryNrvValuation"("valuationNumber");
CREATE INDEX IF NOT EXISTS "InventoryNrvValuation_tenantSlug_itemId_warehouseId_asOfDat_idx" ON "InventoryNrvValuation"("tenantSlug", "itemId", "warehouseId", "asOfDate");
CREATE UNIQUE INDEX IF NOT EXISTS "BudgetHeader_budgetCode_key" ON "BudgetHeader"("budgetCode");
CREATE INDEX IF NOT EXISTS "BudgetHeader_tenantSlug_fiscalYearCode_status_idx" ON "BudgetHeader"("tenantSlug", "fiscalYearCode", "status");
CREATE INDEX IF NOT EXISTS "BudgetLine_tenantSlug_periodCode_accountId_idx" ON "BudgetLine"("tenantSlug", "periodCode", "accountId");
CREATE INDEX IF NOT EXISTS "BudgetLine_costCenterId_periodCode_idx" ON "BudgetLine"("costCenterId", "periodCode");
CREATE UNIQUE INDEX IF NOT EXISTS "BudgetLine_budgetId_accountId_costCenterId_projectId_month_key" ON "BudgetLine"("budgetId", "accountId", "costCenterId", "projectId", "month");
CREATE UNIQUE INDEX IF NOT EXISTS "RecurringJournalSchedule_scheduleCode_key" ON "RecurringJournalSchedule"("scheduleCode");
CREATE INDEX IF NOT EXISTS "RecurringJournalSchedule_tenantSlug_status_nextRunDate_idx" ON "RecurringJournalSchedule"("tenantSlug", "status", "nextRunDate");
CREATE UNIQUE INDEX IF NOT EXISTS "SaasSubscriptionRevenueSchedule_orderId_key" ON "SaasSubscriptionRevenueSchedule"("orderId");
CREATE INDEX IF NOT EXISTS "SaasSubscriptionRevenueSchedule_status_serviceEndDate_idx" ON "SaasSubscriptionRevenueSchedule"("status", "serviceEndDate");
CREATE INDEX IF NOT EXISTS "SaasRevenueRecognitionLog_periodCode_idx" ON "SaasRevenueRecognitionLog"("periodCode");
CREATE UNIQUE INDEX IF NOT EXISTS "SaasRevenueRecognitionLog_scheduleId_periodCode_key" ON "SaasRevenueRecognitionLog"("scheduleId", "periodCode");
CREATE UNIQUE INDEX IF NOT EXISTS "ConsolidationGroup_groupCode_key" ON "ConsolidationGroup"("groupCode");
CREATE INDEX IF NOT EXISTS "ConsolidationGroup_tenantSlug_isActive_idx" ON "ConsolidationGroup"("tenantSlug", "isActive");
CREATE INDEX IF NOT EXISTS "ConsolidationEntity_groupId_isActive_idx" ON "ConsolidationEntity"("groupId", "isActive");
CREATE UNIQUE INDEX IF NOT EXISTS "ConsolidationEntity_groupId_entityCode_key" ON "ConsolidationEntity"("groupId", "entityCode");
CREATE INDEX IF NOT EXISTS "IntercompanyEliminationRule_groupId_isActive_idx" ON "IntercompanyEliminationRule"("groupId", "isActive");
CREATE UNIQUE INDEX IF NOT EXISTS "ConsolidationRun_runNumber_key" ON "ConsolidationRun"("runNumber");
CREATE INDEX IF NOT EXISTS "ConsolidationRun_groupId_asOfDate_idx" ON "ConsolidationRun"("groupId", "asOfDate");
CREATE UNIQUE INDEX IF NOT EXISTS "PosShift_shiftNumber_key" ON "PosShift"("shiftNumber");
CREATE INDEX IF NOT EXISTS "PosShift_tenantSlug_registerCode_status_idx" ON "PosShift"("tenantSlug", "registerCode", "status");
CREATE INDEX IF NOT EXISTS "PosShift_cashierUserId_status_idx" ON "PosShift"("cashierUserId", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "PosShiftTransaction_txNumber_key" ON "PosShiftTransaction"("txNumber");
CREATE INDEX IF NOT EXISTS "PosShiftTransaction_shiftId_txType_idx" ON "PosShiftTransaction"("shiftId", "txType");
CREATE UNIQUE INDEX IF NOT EXISTS "HrEmployee_employeeCode_key" ON "HrEmployee"("employeeCode");
CREATE INDEX IF NOT EXISTS "HrEmployee_tenantSlug_status_idx" ON "HrEmployee"("tenantSlug", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "PayrollRun_runNumber_key" ON "PayrollRun"("runNumber");
CREATE INDEX IF NOT EXISTS "PayrollRun_tenantSlug_status_idx" ON "PayrollRun"("tenantSlug", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "PayrollRun_tenantSlug_periodCode_key" ON "PayrollRun"("tenantSlug", "periodCode");
CREATE INDEX IF NOT EXISTS "PayrollSlip_employeeId_idx" ON "PayrollSlip"("employeeId");
CREATE UNIQUE INDEX IF NOT EXISTS "PayrollSlip_payrollRunId_employeeId_key" ON "PayrollSlip"("payrollRunId", "employeeId");
CREATE INDEX IF NOT EXISTS "EosbAccrualEntry_employeeId_periodCode_idx" ON "EosbAccrualEntry"("employeeId", "periodCode");

-- Foreign Keys
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'BankReconciliationLine_statementId_fkey') THEN
    ALTER TABLE "BankReconciliationLine" ADD CONSTRAINT "BankReconciliationLine_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "BankReconciliationStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PettyCashVoucher_fundId_fkey') THEN
    ALTER TABLE "PettyCashVoucher" ADD CONSTRAINT "PettyCashVoucher_fundId_fkey" FOREIGN KEY ("fundId") REFERENCES "PettyCashFund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LandedCostAllocationLine_allocationId_fkey') THEN
    ALTER TABLE "LandedCostAllocationLine" ADD CONSTRAINT "LandedCostAllocationLine_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "LandedCostAllocation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'BudgetLine_budgetId_fkey') THEN
    ALTER TABLE "BudgetLine" ADD CONSTRAINT "BudgetLine_budgetId_fkey" FOREIGN KEY ("budgetId") REFERENCES "BudgetHeader"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SaasRevenueRecognitionLog_scheduleId_fkey') THEN
    ALTER TABLE "SaasRevenueRecognitionLog" ADD CONSTRAINT "SaasRevenueRecognitionLog_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "SaasSubscriptionRevenueSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ConsolidationEntity_groupId_fkey') THEN
    ALTER TABLE "ConsolidationEntity" ADD CONSTRAINT "ConsolidationEntity_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ConsolidationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'IntercompanyEliminationRule_groupId_fkey') THEN
    ALTER TABLE "IntercompanyEliminationRule" ADD CONSTRAINT "IntercompanyEliminationRule_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ConsolidationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ConsolidationRun_groupId_fkey') THEN
    ALTER TABLE "ConsolidationRun" ADD CONSTRAINT "ConsolidationRun_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ConsolidationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PosShiftTransaction_shiftId_fkey') THEN
    ALTER TABLE "PosShiftTransaction" ADD CONSTRAINT "PosShiftTransaction_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "PosShift"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PayrollSlip_payrollRunId_fkey') THEN
    ALTER TABLE "PayrollSlip" ADD CONSTRAINT "PayrollSlip_payrollRunId_fkey" FOREIGN KEY ("payrollRunId") REFERENCES "PayrollRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PayrollSlip_employeeId_fkey') THEN
    ALTER TABLE "PayrollSlip" ADD CONSTRAINT "PayrollSlip_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "HrEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EosbAccrualEntry_employeeId_fkey') THEN
    ALTER TABLE "EosbAccrualEntry" ADD CONSTRAINT "EosbAccrualEntry_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "HrEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
