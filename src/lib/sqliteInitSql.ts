// Auto-generated from prisma/schema.prisma (full model parity, TYE-HIGH-010)
// Pinned to Prisma 6.19.3 SQLite DDL — used as zero-dependency fallback for pure-runtime self-healing.

export const INITIAL_MIGRATION_NAME = "20261229200000_sqlite_full_parity";

export const EMBEDDED_SQLITE_MIGRATION_SQL = `-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "isPosting" BOOLEAN NOT NULL DEFAULT false,
    "parentCode" TEXT,
    "parentId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "parentAccountId" TEXT,
    "isPostable" BOOLEAN NOT NULL DEFAULT false,
    "subLedgerType" TEXT,
    "subLedgerEntityId" TEXT,
    "defaultCostCenterId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    CONSTRAINT "Account_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Account_defaultCostCenterId_fkey" FOREIGN KEY ("defaultCostCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "entryNumber" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "reference" TEXT,
    "narrationAr" TEXT NOT NULL,
    "narrationEn" TEXT,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "sourceType" TEXT,
    "sourceId" TEXT,
    "entryType" TEXT NOT NULL DEFAULT 'NORMAL',
    "fiscalYearId" TEXT,
    "projectId" TEXT,
    "subProjectId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "documentStatus" TEXT NOT NULL DEFAULT 'POSTED',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "isReversed" BOOLEAN NOT NULL DEFAULT false,
    "reversedByEntryId" TEXT,
    "autoReverseNextPeriod" BOOLEAN NOT NULL DEFAULT false,
    "autoReverseDate" DATETIME,
    "autoReversedByEntryId" TEXT,
    "recurringScheduleId" TEXT,
    CONSTRAINT "JournalEntry_fiscalYearId_fkey" FOREIGN KEY ("fiscalYearId") REFERENCES "FiscalYear" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "JournalEntry_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "JournalEntry_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "JournalEntry_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JournalEntryLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "journalEntryId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "debit" DECIMAL NOT NULL DEFAULT 0,
    "credit" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1.0,
    "foreignDebit" DECIMAL NOT NULL DEFAULT 0,
    "foreignCredit" DECIMAL NOT NULL DEFAULT 0,
    "debitBase" DECIMAL NOT NULL DEFAULT 0,
    "creditBase" DECIMAL NOT NULL DEFAULT 0,
    "baseDebit" DECIMAL NOT NULL DEFAULT 0,
    "baseCredit" DECIMAL NOT NULL DEFAULT 0,
    "memo" TEXT,
    "projectId" TEXT,
    "subProjectId" TEXT,
    "harvestCycleId" TEXT,
    "costCenterId" TEXT,
    CONSTRAINT "JournalEntryLine_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "JournalEntryLine_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JournalEntryLine_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "JournalEntryLine_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "JournalEntryLine_harvestCycleId_fkey" FOREIGN KEY ("harvestCycleId") REFERENCES "HarvestCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "JournalEntryLine_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Attachment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "journalEntryId" TEXT,
    "fileName" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Attachment_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EnterpriseProfile" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "legalNameAr" TEXT NOT NULL,
    "legalNameEn" TEXT NOT NULL,
    "taxNumber" TEXT,
    "commercialReg" TEXT,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "isConfigured" BOOLEAN NOT NULL DEFAULT false,
    "address" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "logoUrl" TEXT,
    "faviconUrl" TEXT,
    "brandColor" TEXT NOT NULL DEFAULT '#059669',
    "taglineAr" TEXT NOT NULL DEFAULT '',
    "taglineEn" TEXT NOT NULL DEFAULT '',
    "showUasLogo" BOOLEAN NOT NULL DEFAULT true,
    "uasLogoStyle" TEXT NOT NULL DEFAULT 'official-brand',
    "uasLogoCustomUrl" TEXT,
    "showEnterpriseLogo" BOOLEAN NOT NULL DEFAULT false,
    "enterpriseLogoStyle" TEXT NOT NULL DEFAULT 'official-brand',
    "enterpriseLogoCustomUrl" TEXT,
    "heroBadgeAr" TEXT NOT NULL DEFAULT 'منصة تجارة الجملة والتجزئة وإدارة المستودعات | UAS Trading',
    "heroBadgeEn" TEXT NOT NULL DEFAULT 'Wholesale & Partial Goods Trading Platform | UAS ERP',
    "heroTitleAr" TEXT NOT NULL DEFAULT 'المنصة المتكاملة لتجارة الجملة والتجزئة وإدارة المستودعات وبوابات العملاء',
    "heroTitleEn" TEXT NOT NULL DEFAULT 'Unified Platform for Wholesale & Partial Goods Trading, Warehouses & Client Portals',
    "heroSubtitleAr" TEXT NOT NULL DEFAULT 'كتالوج أصناف متعدد الوحدات (جملة ومجزأ)، إدارة الفروع والمستودعات ورحلات التوصيل، بوابة عملاء ذاتية لطلبات الشراء وكشوف الحساب، ومحاسبة قيد مزدوج لحظية.',
    "heroSubtitleEn" TEXT NOT NULL DEFAULT 'Multi-unit bulk & partial catalog, multi-warehouse & branch fulfillment, dispatch & POD tracking, self-service client portals, and real-time double-entry accounting.',
    "aboutMissionAr" TEXT NOT NULL DEFAULT 'تمكين المنشآت التجارية وتجار الجملة والتجزئة من إدارة الفروع والمستودعات وطلبات العملاء والموردين بشفافية مالية كاملة وتقارير فورية.',
    "aboutMissionEn" TEXT NOT NULL DEFAULT 'Empowering wholesale and partial-goods merchants with multi-warehouse control, self-service client portals, and audit-ready financial reporting.',
    "contactPhone" TEXT NOT NULL DEFAULT '',
    "contactWhatsApp" TEXT NOT NULL DEFAULT '',
    "contactAddress" TEXT NOT NULL DEFAULT 'الجمهورية اليمنية - صنعاء',
    "showPublicMetrics" BOOLEAN NOT NULL DEFAULT true,
    "showPublicVerify" BOOLEAN NOT NULL DEFAULT true,
    "ctaPrimaryTextAr" TEXT NOT NULL DEFAULT 'دخول النظام المحاسبي',
    "ctaPrimaryTextEn" TEXT NOT NULL DEFAULT 'Enter ERP Workspace',
    "tenantSlug" TEXT,
    "welcomeNoticeAr" TEXT NOT NULL DEFAULT '',
    "welcomeNoticeEn" TEXT NOT NULL DEFAULT '',
    "supportEmail" TEXT NOT NULL DEFAULT '',
    "whiteLabelEnabled" BOOLEAN NOT NULL DEFAULT false,
    "brandDisplayNameAr" TEXT,
    "brandDisplayNameEn" TEXT,
    "brandShortMark" TEXT,
    "primaryColor" TEXT,
    "accentColor" TEXT,
    "surfaceThemeDefault" TEXT,
    "logoLightUrl" TEXT,
    "logoDarkUrl" TEXT,
    "loginBannerUrl" TEXT,
    "loginHeadlineAr" TEXT,
    "loginHeadlineEn" TEXT,
    "loginSubtitleAr" TEXT,
    "loginSubtitleEn" TEXT,
    "footerCopyrightAr" TEXT,
    "footerCopyrightEn" TEXT,
    "documentFooterNoteAr" TEXT,
    "documentFooterNoteEn" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SystemSettings" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "orgName" TEXT NOT NULL DEFAULT 'منصة تجارة الجملة والتجزئة الموحدة | UAS',
    "logoText" TEXT NOT NULL DEFAULT 'UAS',
    "defaultLang" TEXT NOT NULL DEFAULT 'ar',
    "defaultTheme" TEXT NOT NULL DEFAULT 'emerald',
    "defaultCurrency" TEXT NOT NULL DEFAULT 'YER',
    "fiscalYearStart" TEXT DEFAULT '2026-01-01',
    "fiscalYearEnd" TEXT DEFAULT '2026-12-31',
    "periodLockDate" TEXT,
    "requireApprovalWorkflow" BOOLEAN NOT NULL DEFAULT false,
    "enforceThreeWayMatch" BOOLEAN NOT NULL DEFAULT true,
    "threeWayTolerancePct" DECIMAL NOT NULL DEFAULT 0,
    "threeWayToleranceAmount" DECIMAL NOT NULL DEFAULT 0.01,
    "costingMethod" TEXT NOT NULL DEFAULT 'WEIGHTED_AVERAGE',
    "negativeStockPolicy" TEXT NOT NULL DEFAULT 'BLOCK',
    "printLayout" TEXT NOT NULL DEFAULT 'A4',
    "controlAccountsJson" TEXT NOT NULL DEFAULT '{}',
    "documentSequencesJson" TEXT NOT NULL DEFAULT '{}',
    "autoSyncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "autoSyncIntervalSec" INTEGER NOT NULL DEFAULT 60,
    "defaultDeviceSyncMode" TEXT NOT NULL DEFAULT 'AUTO',
    "requireDeviceApproval" BOOLEAN NOT NULL DEFAULT false,
    "tenantAdminConfigJson" TEXT NOT NULL DEFAULT '{}',
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CurrencyRate" (
    "currencyCode" TEXT NOT NULL PRIMARY KEY,
    "rateToYER" DECIMAL NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Currency" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "symbol" TEXT NOT NULL DEFAULT '',
    "decimalPlaces" INTEGER NOT NULL DEFAULT 2,
    "isBaseCurrency" BOOLEAN NOT NULL DEFAULT false,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ExchangeRate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "currencyCode" TEXT NOT NULL,
    "rateDate" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "buyRate" DECIMAL NOT NULL,
    "sellRate" DECIMAL NOT NULL,
    "midRate" DECIMAL NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "createdBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExchangeRate_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency" ("code") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'مشروع رئيسي',
    "parentProjectId" TEXT,
    "vendorId" TEXT,
    "budgetTotal" DECIMAL NOT NULL DEFAULT 0,
    "estimatedValue" DECIMAL NOT NULL DEFAULT 0,
    "plannedHarvestCount" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "startDate" DATETIME,
    "endDate" DATETIME,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "glAccountId" TEXT,
    "costCenterId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    CONSTRAINT "Project_parentProjectId_fkey" FOREIGN KEY ("parentProjectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Project_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Project_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Project_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProjectAcquisitionCycle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "cycleTitle" TEXT NOT NULL,
    "startDate" DATETIME NOT NULL,
    "endDate" DATETIME NOT NULL,
    "contractAmount" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProjectAcquisitionCycle_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SubProject" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "budget" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT NOT NULL DEFAULT '',
    "vendorId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SubProject_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SubProject_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "HarvestCycle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "cycleNumber" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "lockedByUserId" TEXT,
    "lockedById" TEXT,
    "lockedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HarvestCycle_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Vendor" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "taxRegistration" TEXT,
    "address" TEXT,
    "accountId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "glAccountId" TEXT,
    "costCenterId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    "linkedTenantSlug" TEXT,
    CONSTRAINT "Vendor_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Vendor_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Vendor_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PurchaseOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "poNumber" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "subProjectId" TEXT,
    "acquisitionCycleId" TEXT,
    "warehouseId" TEXT,
    "date" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expectedDate" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "workflowStatus" TEXT NOT NULL DEFAULT 'po_draft',
    "sentAt" DATETIME,
    "subTotal" DECIMAL NOT NULL DEFAULT 0,
    "taxTotal" DECIMAL NOT NULL DEFAULT 0,
    "grandTotal" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "notes" TEXT,
    "sourceTenantSlug" TEXT,
    "linkedClientRequestId" TEXT,
    "b2bStatus" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PurchaseOrder_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseOrder_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseOrder_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PurchaseOrder_acquisitionCycleId_fkey" FOREIGN KEY ("acquisitionCycleId") REFERENCES "ProjectAcquisitionCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PurchaseOrderItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "purchaseOrderId" TEXT NOT NULL,
    "itemId" TEXT,
    "variantId" TEXT,
    "description" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "unitCode" TEXT,
    "multiplierToBase" DECIMAL NOT NULL DEFAULT 1,
    "orderedBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "receivedBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "quantity" DECIMAL NOT NULL,
    "unitPrice" DECIMAL NOT NULL,
    "totalPrice" DECIMAL NOT NULL,
    CONSTRAINT "PurchaseOrderItem_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GoodsReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "grnNumber" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "warehouseId" TEXT,
    "journalEntryId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'grn_posted',
    "qualityStatus" TEXT NOT NULL DEFAULT 'PASSED',
    "receivedById" TEXT,
    "receivedByName" TEXT,
    "receivedDate" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "postedAt" DATETIME,
    "receivedTotal" DECIMAL NOT NULL DEFAULT 0,
    "hasVariance" BOOLEAN NOT NULL DEFAULT false,
    "orderedTotalQty" DECIMAL,
    "receivedTotalQty" DECIMAL,
    "invoicedTotalQty" DECIMAL,
    "qtyVariance" DECIMAL,
    "deliveryNoteRef" TEXT,
    "shipmentRef" TEXT,
    "grossWeightKg" DECIMAL,
    "volumeCbm" DECIMAL,
    "palletCount" INTEGER,
    "cartonCount" INTEGER,
    "whZone" TEXT,
    "zoneLocation" TEXT,
    "zoneBin" TEXT,
    "itemsSummary" TEXT,
    "itemsJson" TEXT,
    "warehouseNotes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GoodsReceipt_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VendorBill" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "billNumber" TEXT NOT NULL,
    "billType" TEXT NOT NULL DEFAULT 'BILL',
    "originalBillId" TEXT,
    "allocationsJson" TEXT,
    "unappliedAmount" DECIMAL NOT NULL DEFAULT 0,
    "vendorId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "subProjectId" TEXT,
    "purchaseOrderId" TEXT,
    "acquisitionCycleId" TEXT,
    "date" DATETIME NOT NULL,
    "dueDate" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "subTotal" DECIMAL NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL NOT NULL DEFAULT 0,
    "whtAmount" DECIMAL NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL NOT NULL,
    "paidAmount" DECIMAL NOT NULL DEFAULT 0,
    "balanceDue" DECIMAL NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1.0,
    "foreignAmount" DECIMAL NOT NULL DEFAULT 0,
    "baseAmount" DECIMAL NOT NULL DEFAULT 0,
    "isInventory" BOOLEAN NOT NULL DEFAULT false,
    "debitAccountId" TEXT,
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "costCenterId" TEXT,
    "documentStatus" TEXT NOT NULL DEFAULT 'POSTED',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "supplierInvoiceNumber" TEXT,
    "duplicateOverrideById" TEXT,
    "duplicateOverrideReason" TEXT,
    CONSTRAINT "VendorBill_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "VendorBill_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "VendorBill_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "VendorBill_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "VendorBill_acquisitionCycleId_fkey" FOREIGN KEY ("acquisitionCycleId") REFERENCES "ProjectAcquisitionCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "VendorBill_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VendorBillItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "billId" TEXT NOT NULL,
    "itemId" TEXT,
    "warehouseId" TEXT,
    "taxCodeId" TEXT,
    "description" TEXT NOT NULL,
    "unitId" TEXT,
    "quantity" DECIMAL NOT NULL,
    "unitPrice" DECIMAL NOT NULL,
    "netAmount" DECIMAL NOT NULL,
    "taxAmount" DECIMAL NOT NULL DEFAULT 0,
    "whtAmount" DECIMAL NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL NOT NULL,
    CONSTRAINT "VendorBillItem_billId_fkey" FOREIGN KEY ("billId") REFERENCES "VendorBill" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PaymentVoucher" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "voucherNumber" TEXT NOT NULL,
    "date" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "vendorId" TEXT NOT NULL,
    "billId" TEXT,
    "allocationsJson" TEXT,
    "unappliedAmount" DECIMAL NOT NULL DEFAULT 0,
    "treasuryId" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "transferFee" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1.0,
    "foreignAmount" DECIMAL NOT NULL DEFAULT 0,
    "baseAmount" DECIMAL NOT NULL DEFAULT 0,
    "referenceNumber" TEXT,
    "notes" TEXT,
    "projectId" TEXT,
    "subProjectId" TEXT,
    "acquisitionCycleId" TEXT,
    "journalEntryId" TEXT,
    "qrVerificationHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "costCenterId" TEXT,
    "documentStatus" TEXT NOT NULL DEFAULT 'POSTED',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "unappliedAccountCode" TEXT,
    CONSTRAINT "PaymentVoucher_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PaymentVoucher_billId_fkey" FOREIGN KEY ("billId") REFERENCES "VendorBill" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentVoucher_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "TreasuryAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PaymentVoucher_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentVoucher_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentVoucher_acquisitionCycleId_fkey" FOREIGN KEY ("acquisitionCycleId") REFERENCES "ProjectAcquisitionCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaymentVoucher_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT,
    "phone" TEXT NOT NULL DEFAULT '',
    "address" TEXT,
    "creditLimit" DECIMAL NOT NULL DEFAULT 0,
    "pricingTier" TEXT NOT NULL DEFAULT 'WHOLESALE',
    "accountId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "glAccountId" TEXT,
    "costCenterId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    CONSTRAINT "Customer_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Customer_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Customer_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SalesInvoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "invoiceNumber" TEXT NOT NULL,
    "invoiceType" TEXT NOT NULL DEFAULT 'INVOICE',
    "originalInvoiceId" TEXT,
    "allocationsJson" TEXT,
    "unappliedAmount" DECIMAL NOT NULL DEFAULT 0,
    "customerId" TEXT NOT NULL,
    "projectId" TEXT,
    "subProjectId" TEXT,
    "harvestCycleId" TEXT,
    "sequenceNumber" TEXT,
    "dailyBatchLabel" TEXT,
    "salesOfficerId" TEXT,
    "salesOfficerTitle" TEXT,
    "revenueAccountCode" TEXT DEFAULT '411101',
    "treasuryAccountId" TEXT,
    "date" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueDate" DATETIME,
    "subTotal" DECIMAL NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL NOT NULL DEFAULT 0,
    "whtAmount" DECIMAL NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL NOT NULL,
    "paidAmount" DECIMAL NOT NULL DEFAULT 0,
    "balanceDue" DECIMAL NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1.0,
    "foreignAmount" DECIMAL NOT NULL DEFAULT 0,
    "baseAmount" DECIMAL NOT NULL DEFAULT 0,
    "notes" TEXT,
    "journalEntryId" TEXT,
    "cogsJournalEntryId" TEXT,
    "qrVerificationHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "costCenterId" TEXT,
    "documentStatus" TEXT NOT NULL DEFAULT 'POSTED',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "writtenOffAmount" DECIMAL NOT NULL DEFAULT 0,
    CONSTRAINT "SalesInvoice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SalesInvoice_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SalesInvoice_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SalesInvoice_harvestCycleId_fkey" FOREIGN KEY ("harvestCycleId") REFERENCES "HarvestCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SalesInvoice_treasuryAccountId_fkey" FOREIGN KEY ("treasuryAccountId") REFERENCES "TreasuryAccount" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SalesInvoice_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SalesInvoiceItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceId" TEXT NOT NULL,
    "itemId" TEXT,
    "warehouseId" TEXT,
    "taxCodeId" TEXT,
    "description" TEXT NOT NULL,
    "unitId" TEXT,
    "quantity" DECIMAL NOT NULL,
    "unitPrice" DECIMAL NOT NULL,
    "netAmount" DECIMAL NOT NULL,
    "taxAmount" DECIMAL NOT NULL DEFAULT 0,
    "whtAmount" DECIMAL NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL NOT NULL,
    "costOfGoodsSold" DECIMAL NOT NULL DEFAULT 0,
    CONSTRAINT "SalesInvoiceItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "SalesInvoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ReceiptVoucher" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "voucherNumber" TEXT NOT NULL,
    "linkedPaymentReceiptId" TEXT,
    "referenceNumber" TEXT,
    "date" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "customerId" TEXT NOT NULL,
    "invoiceId" TEXT,
    "allocationsJson" TEXT,
    "unappliedAmount" DECIMAL NOT NULL DEFAULT 0,
    "treasuryId" TEXT NOT NULL,
    "subProjectId" TEXT,
    "amount" DECIMAL NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1.0,
    "foreignAmount" DECIMAL NOT NULL DEFAULT 0,
    "baseAmount" DECIMAL NOT NULL DEFAULT 0,
    "notes" TEXT,
    "journalEntryId" TEXT,
    "qrVerificationHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "costCenterId" TEXT,
    "documentStatus" TEXT NOT NULL DEFAULT 'POSTED',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "unappliedAccountCode" TEXT,
    CONSTRAINT "ReceiptVoucher_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ReceiptVoucher_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "SalesInvoice" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ReceiptVoucher_treasuryId_fkey" FOREIGN KEY ("treasuryId") REFERENCES "TreasuryAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ReceiptVoucher_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ReceiptVoucher_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InventoryLot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "lotNumber" TEXT NOT NULL,
    "projectId" TEXT,
    "harvestCycleId" TEXT,
    "itemId" TEXT,
    "warehouseId" TEXT,
    "grade" TEXT NOT NULL,
    "initialQuantity" DECIMAL NOT NULL,
    "currentQuantity" DECIMAL NOT NULL,
    "shrinkageCount" DECIMAL NOT NULL DEFAULT 0,
    "unitCost" DECIMAL NOT NULL DEFAULT 0,
    "batchCode" TEXT,
    "supplierBatchCode" TEXT,
    "manufacturedAt" TEXT,
    "expiresAt" TEXT,
    "whZone" TEXT,
    "zoneLocation" TEXT,
    "zoneBin" TEXT,
    "shipmentRef" TEXT,
    "receivedDate" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InventoryLot_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "InventoryLot_harvestCycleId_fkey" FOREIGN KEY ("harvestCycleId") REFERENCES "HarvestCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "HarvestInventoryBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "subProjectId" TEXT,
    "harvestCycleId" TEXT,
    "harvestName" TEXT NOT NULL,
    "productGrade" TEXT NOT NULL,
    "harvestedBundles" INTEGER NOT NULL,
    "shrinkageBundles" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HarvestInventoryBatch_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HarvestInventoryBatch_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "HarvestInventoryBatch_harvestCycleId_fkey" FOREIGN KEY ("harvestCycleId") REFERENCES "HarvestCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TreasuryAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'VAULT',
    "providerNameAr" TEXT NOT NULL DEFAULT '',
    "providerNameEn" TEXT NOT NULL DEFAULT '',
    "accountHolderName" TEXT NOT NULL DEFAULT '',
    "accountNumber" TEXT NOT NULL,
    "ibanOrSwift" TEXT NOT NULL DEFAULT '',
    "branchOrAgent" TEXT NOT NULL DEFAULT '',
    "transferFeePercent" DECIMAL NOT NULL DEFAULT 0,
    "dailyLimit" DECIMAL NOT NULL DEFAULT 0,
    "isDefaultReceipts" BOOLEAN NOT NULL DEFAULT false,
    "isDefaultPayments" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT NOT NULL DEFAULT '',
    "accountId" TEXT NOT NULL,
    "balance" DECIMAL NOT NULL DEFAULT 0,
    "balanceYER" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "gatewayProvider" TEXT NOT NULL DEFAULT 'MANUAL',
    "gatewayMerchantId" TEXT,
    "gatewayEndpointUrl" TEXT,
    "gatewayCredentialsEnc" TEXT,
    "isSandbox" BOOLEAN NOT NULL DEFAULT true,
    "dailyUsedAmount" DECIMAL NOT NULL DEFAULT 0,
    "lastDailyResetDate" TEXT,
    "archivedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TreasuryAccount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OperatingExpense" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "subProjectId" TEXT,
    "harvestCycleId" TEXT,
    "harvestName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "subType" TEXT NOT NULL,
    "quantity" DECIMAL NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL NOT NULL DEFAULT 0,
    "taxCodeId" TEXT,
    "netAmount" DECIMAL NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL NOT NULL DEFAULT 0,
    "whtAmount" DECIMAL NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL NOT NULL DEFAULT 0,
    "expenseDate" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "journalEntryId" TEXT,
    "documentStatus" TEXT NOT NULL DEFAULT 'POSTED',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OperatingExpense_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OperatingExpense_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "OperatingExpense_harvestCycleId_fkey" FOREIGN KEY ("harvestCycleId") REFERENCES "HarvestCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Worker" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "defaultDailyWage" DECIMAL NOT NULL DEFAULT 0,
    "accountId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "glAccountId" TEXT,
    "costCenterId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    CONSTRAINT "Worker_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Worker_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Worker_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "WorkerWageEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workerId" TEXT NOT NULL,
    "workerName" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "subProjectId" TEXT,
    "harvestCycleId" TEXT,
    "harvestName" TEXT NOT NULL,
    "dailyWage" DECIMAL NOT NULL,
    "daysWorked" DECIMAL NOT NULL,
    "totalWage" DECIMAL NOT NULL,
    "creditAmount" DECIMAL NOT NULL DEFAULT 0,
    "debitBalance" DECIMAL NOT NULL,
    "workDate" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "journalEntryId" TEXT,
    "documentStatus" TEXT NOT NULL DEFAULT 'POSTED',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkerWageEntry_workerId_fkey" FOREIGN KEY ("workerId") REFERENCES "Worker" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkerWageEntry_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkerWageEntry_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "WorkerWageEntry_harvestCycleId_fkey" FOREIGN KEY ("harvestCycleId") REFERENCES "HarvestCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SaleTransaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sequenceNumber" TEXT,
    "dailyBatchLabel" TEXT,
    "salesOfficerId" TEXT,
    "salesOfficerTitle" TEXT,
    "revenueAccountCode" TEXT NOT NULL DEFAULT '411101',
    "treasuryAccountId" TEXT,
    "projectId" TEXT,
    "subProjectId" TEXT,
    "harvestCycleId" TEXT,
    "harvestName" TEXT NOT NULL,
    "saleBatchLabel" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT NOT NULL,
    "productGrade" TEXT NOT NULL,
    "bundlesCount" INTEGER NOT NULL,
    "unitPrice" DECIMAL NOT NULL,
    "totalAmount" DECIMAL NOT NULL,
    "creditPaid" DECIMAL NOT NULL DEFAULT 0,
    "debitReceivable" DECIMAL NOT NULL,
    "saleDate" TEXT NOT NULL,
    "receiptVoucherNo" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "journalEntryId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SaleTransaction_treasuryAccountId_fkey" FOREIGN KEY ("treasuryAccountId") REFERENCES "TreasuryAccount" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SaleTransaction_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SaleTransaction_subProjectId_fkey" FOREIGN KEY ("subProjectId") REFERENCES "SubProject" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SaleTransaction_harvestCycleId_fkey" FOREIGN KEY ("harvestCycleId") REFERENCES "HarvestCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SaleTransaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InstallmentVoucher" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "voucherNo" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "saleTransactionId" TEXT,
    "workerWageEntryId" TEXT,
    "targetName" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "treasuryAccountId" TEXT NOT NULL,
    "amountYER" DECIMAL NOT NULL,
    "qrVerificationHash" TEXT NOT NULL,
    "paymentDate" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "journalEntryId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InstallmentVoucher_saleTransactionId_fkey" FOREIGN KEY ("saleTransactionId") REFERENCES "SaleTransaction" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "InstallmentVoucher_workerWageEntryId_fkey" FOREIGN KEY ("workerWageEntryId") REFERENCES "WorkerWageEntry" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "InstallmentVoucher_treasuryAccountId_fkey" FOREIGN KEY ("treasuryAccountId") REFERENCES "TreasuryAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "displayName" TEXT,
    "phone" TEXT,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'FIELD_ACCOUNTANT',
    "department" TEXT NOT NULL DEFAULT 'المالية والعمليات',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    "avatarChar" TEXT NOT NULL DEFAULT 'م',
    "avatarUrl" TEXT,
    "avatarColor" TEXT NOT NULL DEFAULT '#059669',
    "preferredLang" TEXT NOT NULL DEFAULT 'ar',
    "preferredCurrency" TEXT NOT NULL DEFAULT 'YER',
    "preferredTheme" TEXT NOT NULL DEFAULT 'emerald',
    "defaultModule" TEXT,
    "lastLoginAt" DATETIME,
    "useCustomPermissions" BOOLEAN NOT NULL DEFAULT false,
    "customAllowedGroups" TEXT NOT NULL DEFAULT '[]',
    "customPermissionsJson" TEXT NOT NULL DEFAULT '{}',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "passwordUpdatedAt" DATETIME,
    "assignedProjects" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "ipAddress" TEXT,
    "timestamp" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ImmutableAuditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "timestamp" TEXT NOT NULL,
    "userId" TEXT,
    "userDisplay" TEXT NOT NULL,
    "userRole" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "entityReference" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "sha256Hash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AdjustmentEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT,
    "harvestCycleId" TEXT,
    "periodLabel" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "amountYER" DECIMAL NOT NULL,
    "createdByUser" TEXT NOT NULL,
    "journalEntryId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AdjustmentEntry_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AdjustmentEntry_harvestCycleId_fkey" FOREIGN KEY ("harvestCycleId") REFERENCES "HarvestCycle" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LicenseState" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'active',
    "license_id" TEXT,
    "customer_name" TEXT,
    "hwid_hash" TEXT,
    "last_verified_utc" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'UNLICENSED',
    "seat_registry_json" TEXT NOT NULL DEFAULT '[]',
    "license_data_json" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LicenseDeviceBinding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "licenseId" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "hwid" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL DEFAULT '',
    "activatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "active" BOOLEAN NOT NULL DEFAULT true
);

-- CreateTable
CREATE TABLE "LicenseSeatDeviceRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "licenseId" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "hwid" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL DEFAULT '',
    "platform" TEXT NOT NULL,
    "userAgent" TEXT NOT NULL DEFAULT '',
    "ipAddress" TEXT NOT NULL DEFAULT '',
    "requestedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "reviewedBy" TEXT,
    "reviewedAt" DATETIME,
    "reviewNote" TEXT
);

-- CreateTable
CREATE TABLE "TreasuryTransaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "treasuryId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1.0,
    "foreignAmount" DECIMAL NOT NULL DEFAULT 0,
    "baseAmount" DECIMAL NOT NULL DEFAULT 0,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "notes" TEXT,
    "date" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "UnitOfMeasure" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "isBaseDefault" BOOLEAN NOT NULL DEFAULT false,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ItemCategory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "parentId" TEXT,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ItemCategory_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ItemCategory" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Warehouse" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "location" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "glAccountId" TEXT,
    "costCenterId" TEXT,
    CONSTRAINT "Warehouse_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Warehouse_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InventoryItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "sku" TEXT NOT NULL,
    "barcode" TEXT,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "brand" TEXT,
    "categoryId" TEXT,
    "subCategory" TEXT,
    "tagsJson" TEXT NOT NULL DEFAULT '[]',
    "substituteItemIdsJson" TEXT NOT NULL DEFAULT '[]',
    "itemType" TEXT NOT NULL DEFAULT 'STOCKABLE',
    "sectorType" TEXT NOT NULL DEFAULT 'COMMERCIAL',
    "grade" TEXT,
    "origin" TEXT,
    "producerCompany" TEXT,
    "countryOfOrigin" TEXT,
    "productionDate" TEXT,
    "expiryDate" TEXT,
    "trackBatchOrLot" BOOLEAN NOT NULL DEFAULT false,
    "trackExpiry" BOOLEAN NOT NULL DEFAULT false,
    "imageUrl" TEXT,
    "mediaGalleryJson" TEXT NOT NULL DEFAULT '[]',
    "shortVideoUrl" TEXT,
    "videoPosterUrl" TEXT,
    "videoDurationSec" REAL,
    "whZone" TEXT,
    "zoneLocation" TEXT,
    "zoneBin" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "baseUnitId" TEXT NOT NULL,
    "defaultWarehouseId" TEXT,
    "purchasePrice" DECIMAL NOT NULL DEFAULT 0,
    "dispatchCost" DECIMAL NOT NULL DEFAULT 0,
    "taxRate" DECIMAL NOT NULL DEFAULT 0,
    "wholesalePrice" DECIMAL NOT NULL DEFAULT 0,
    "retailPrice" DECIMAL NOT NULL DEFAULT 0,
    "minSellPrice" DECIMAL NOT NULL DEFAULT 0,
    "minOrderQty" DECIMAL NOT NULL DEFAULT 1,
    "stepQty" DECIMAL NOT NULL DEFAULT 1,
    "allowBulk" BOOLEAN NOT NULL DEFAULT true,
    "allowPartial" BOOLEAN NOT NULL DEFAULT true,
    "minStockAlert" DECIMAL NOT NULL DEFAULT 0,
    "maxStockLevel" DECIMAL NOT NULL DEFAULT 0,
    "inventoryAccountId" TEXT,
    "cogsAccountId" TEXT,
    "revenueAccountId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "InventoryItem_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ItemCategory" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "InventoryItem_baseUnitId_fkey" FOREIGN KEY ("baseUnitId") REFERENCES "UnitOfMeasure" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "InventoryItem_defaultWarehouseId_fkey" FOREIGN KEY ("defaultWarehouseId") REFERENCES "Warehouse" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ItemUnitConversion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "unitCode" TEXT,
    "unitName" TEXT,
    "customUnitLabel" TEXT,
    "factorToBase" DECIMAL NOT NULL,
    "multiplierToBase" DECIMAL NOT NULL DEFAULT 1,
    "barcode" TEXT,
    "purchasePrice" DECIMAL,
    "sellPrice" DECIMAL,
    "allowBulk" BOOLEAN NOT NULL DEFAULT true,
    "allowPartial" BOOLEAN NOT NULL DEFAULT false,
    "bulkUnitPrice" DECIMAL,
    "partialUnitPrice" DECIMAL,
    "minOrderQty" DECIMAL NOT NULL DEFAULT 1,
    "stepQty" DECIMAL NOT NULL DEFAULT 1,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDefaultSalesUnit" BOOLEAN NOT NULL DEFAULT false,
    "isDefaultPurchaseUnit" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "ItemUnitConversion_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ItemUnitConversion_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "UnitOfMeasure" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BarcodeAlias" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "conversionId" TEXT,
    "variantId" TEXT,
    "barcode" TEXT NOT NULL,
    "symbology" TEXT NOT NULL DEFAULT 'CODE128',
    "aliasType" TEXT NOT NULL DEFAULT 'LEGACY',
    "note" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BarcodeAlias_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BarcodeAlias_conversionId_fkey" FOREIGN KEY ("conversionId") REFERENCES "ItemUnitConversion" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StockBalance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "qtyOnHandBase" DECIMAL NOT NULL DEFAULT 0,
    "onHandBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "reservedBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "outboundStagedBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "availableBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "avgUnitCostBase" DECIMAL NOT NULL DEFAULT 0,
    "whZone" TEXT,
    "zoneLocation" TEXT,
    "zoneBin" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StockBalance_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StockBalance_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "movementType" TEXT NOT NULL,
    "enteredQty" DECIMAL NOT NULL,
    "enteredUnitId" TEXT NOT NULL,
    "factorToBase" DECIMAL NOT NULL DEFAULT 1,
    "baseQtyDelta" DECIMAL NOT NULL,
    "unitCostBase" DECIMAL NOT NULL DEFAULT 0,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "batchCode" TEXT,
    "expiresAt" TEXT,
    "whZone" TEXT,
    "zoneLocation" TEXT,
    "zoneBin" TEXT,
    "shipmentRef" TEXT,
    "deliveryNoteRef" TEXT,
    "orderedQty" DECIMAL,
    "receivedQty" DECIMAL,
    "qtyVariance" DECIMAL,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "costCenterId" TEXT,
    "documentStatus" TEXT NOT NULL DEFAULT 'POSTED',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "StockMovement_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StockMovement_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "StockMovement_enteredUnitId_fkey" FOREIGN KEY ("enteredUnitId") REFERENCES "UnitOfMeasure" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "StockMovement_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ItemOptionGroup" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ItemOptionGroup_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ItemOptionValue" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "groupId" TEXT NOT NULL,
    "valueCode" TEXT NOT NULL,
    "labelAr" TEXT NOT NULL,
    "labelEn" TEXT,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "priceDelta" DECIMAL NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ItemOptionValue_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ItemOptionGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ItemVariant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "barcode" TEXT,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT,
    "optionValuesJson" TEXT NOT NULL DEFAULT '{}',
    "unitCode" TEXT,
    "multiplierToBase" DECIMAL NOT NULL DEFAULT 1,
    "allowBulk" BOOLEAN NOT NULL DEFAULT true,
    "allowPartial" BOOLEAN NOT NULL DEFAULT true,
    "bulkPriceOverride" DECIMAL,
    "partialPriceOverride" DECIMAL,
    "purchaseCostOverride" DECIMAL,
    "minOrderQty" DECIMAL NOT NULL DEFAULT 1,
    "stepQty" DECIMAL NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ItemVariant_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VariantStockBalance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "onHandBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "reservedBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "outboundStagedBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "availableBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "avgUnitCostBase" DECIMAL NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "VariantStockBalance_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "VariantStockBalance_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ItemVariant" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "VariantStockBalance_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ItemSpecialOffer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "variantId" TEXT,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT,
    "offerType" TEXT NOT NULL DEFAULT 'PERCENTAGE',
    "saleModeTarget" TEXT NOT NULL DEFAULT 'BOTH',
    "clientTier" TEXT,
    "discountPct" DECIMAL NOT NULL DEFAULT 0,
    "discountAmount" DECIMAL NOT NULL DEFAULT 0,
    "specialUnitPrice" DECIMAL,
    "minQty" DECIMAL NOT NULL DEFAULT 1,
    "unitCode" TEXT,
    "buyQty" DECIMAL,
    "bonusQty" DECIMAL,
    "bonusUnitCode" TEXT,
    "slabRulesJson" TEXT NOT NULL DEFAULT '[]',
    "startsAt" DATETIME,
    "endsAt" DATETIME,
    "badgeLabelAr" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ItemSpecialOffer_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CatalogImportBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "batchNumber" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "fileName" TEXT NOT NULL,
    "fileFormat" TEXT NOT NULL DEFAULT 'XLSX',
    "mode" TEXT NOT NULL DEFAULT 'DRY_RUN',
    "status" TEXT NOT NULL DEFAULT 'VALIDATED',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "validRows" INTEGER NOT NULL DEFAULT 0,
    "invalidRows" INTEGER NOT NULL DEFAULT 0,
    "committedItems" INTEGER NOT NULL DEFAULT 0,
    "columnMappingJson" TEXT NOT NULL DEFAULT '{}',
    "errorsJson" TEXT NOT NULL DEFAULT '[]',
    "summaryJson" TEXT NOT NULL DEFAULT '{}',
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "CostCenter" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "parentId" TEXT,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "centerType" TEXT NOT NULL DEFAULT 'OTHER',
    "customLabel" TEXT,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CostCenter_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "CostCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FiscalYear" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "startDate" DATETIME NOT NULL,
    "endDate" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closingJournalEntryId" TEXT,
    "openingJournalEntryId" TEXT,
    "retainedEarningsAccountId" TEXT,
    "netProfitLossBase" DECIMAL,
    "closedById" TEXT,
    "closedByName" TEXT,
    "closedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AccountingPeriod" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "fiscalYearId" TEXT,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "startDate" DATETIME NOT NULL,
    "endDate" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closedById" TEXT,
    "closedAt" DATETIME,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AccountingPeriod_fiscalYearId_fkey" FOREIGN KEY ("fiscalYearId") REFERENCES "FiscalYear" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TaxCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "taxType" TEXT NOT NULL DEFAULT 'VAT',
    "ratePct" DECIMAL NOT NULL DEFAULT 0,
    "isCompound" BOOLEAN NOT NULL DEFAULT false,
    "isInclusive" BOOLEAN NOT NULL DEFAULT false,
    "salesTaxAccountCode" TEXT DEFAULT '214101',
    "purchaseTaxAccountCode" TEXT DEFAULT '114301',
    "whtAccountCode" TEXT DEFAULT '214201',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "TaxRate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "taxCodeId" TEXT NOT NULL,
    "ratePct" DECIMAL NOT NULL,
    "effectiveFrom" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaxRate_taxCodeId_fkey" FOREIGN KEY ("taxCodeId") REFERENCES "TaxCode" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "WorkspaceDraft" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "draftNumber" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "formType" TEXT NOT NULL,
    "entityId" TEXT,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL DEFAULT '',
    "payloadJson" TEXT NOT NULL,
    "totalAmount" DECIMAL,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "visibility" TEXT NOT NULL DEFAULT 'SHARED_WORKSPACE',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE_DRAFT',
    "convertedEntityId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "updatedById" TEXT,
    "updatedByName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ApprovalRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "module" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "minAmountBase" DECIMAL NOT NULL DEFAULT 0,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "requiredRole" TEXT NOT NULL DEFAULT 'CHIEF_ACCOUNTANT',
    "approverUserIdsJson" TEXT NOT NULL DEFAULT '[]',
    "allowSelfApproval" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ApprovalRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requestNumber" TEXT NOT NULL,
    "ruleId" TEXT,
    "module" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "summaryAr" TEXT NOT NULL,
    "summaryEn" TEXT NOT NULL DEFAULT '',
    "amountBase" DECIMAL NOT NULL DEFAULT 0,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "beforeSnapshotJson" TEXT,
    "afterSnapshotJson" TEXT NOT NULL,
    "reasonAr" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "reviewedById" TEXT,
    "reviewedByName" TEXT,
    "reviewNotes" TEXT,
    "reviewedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ApprovalRequest_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "ApprovalRule" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "idempotencyKey" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "userId" TEXT,
    "requestHash" TEXT,
    "statusCode" INTEGER NOT NULL,
    "responseJson" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "BankPaymentDispatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dispatchNumber" TEXT NOT NULL,
    "treasuryAccountId" TEXT NOT NULL,
    "sourceVoucherType" TEXT NOT NULL,
    "sourceVoucherId" TEXT NOT NULL,
    "beneficiaryName" TEXT NOT NULL,
    "beneficiaryAccountOrPhone" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "feeAmount" DECIMAL NOT NULL DEFAULT 0,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1,
    "baseAmount" DECIMAL NOT NULL,
    "provider" TEXT NOT NULL,
    "externalReferenceId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "rawResponseJson" TEXT,
    "errorMessage" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "costCenterId" TEXT,
    "journalEntryId" TEXT,
    "executedById" TEXT NOT NULL,
    "executedByName" TEXT NOT NULL,
    "executedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BankPaymentDispatch_treasuryAccountId_fkey" FOREIGN KEY ("treasuryAccountId") REFERENCES "TreasuryAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SyncChangeLog" (
    "cursor" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "deviceId" TEXT,
    "actorUserId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SyncConflict" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "deviceId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'CONFLICT_PENDING',
    "reason" TEXT NOT NULL,
    "clientPayloadJson" TEXT NOT NULL,
    "serverSnapshotJson" TEXT NOT NULL,
    "resolutionNotes" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "NotificationEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventType" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'general',
    "severity" TEXT NOT NULL DEFAULT 'INFO',
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "messageAr" TEXT NOT NULL,
    "messageEn" TEXT NOT NULL,
    "targetTab" TEXT,
    "targetEntityType" TEXT,
    "targetEntityId" TEXT,
    "recipientUserId" TEXT,
    "actorUserId" TEXT,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "readAt" DATETIME,
    "metadataJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "TenantDevice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "activationKey" TEXT,
    "platform" TEXT NOT NULL,
    "appVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "osVersion" TEXT NOT NULL DEFAULT '',
    "deviceLabel" TEXT NOT NULL DEFAULT '',
    "userId" TEXT,
    "userEmail" TEXT,
    "userDisplay" TEXT,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipAddress" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "syncMode" TEXT NOT NULL DEFAULT 'AUTO',
    "syncIntervalSec" INTEGER NOT NULL DEFAULT 60,
    "pendingQueueCount" INTEGER NOT NULL DEFAULT 0,
    "lastCursor" INTEGER NOT NULL DEFAULT 0,
    "lastSyncAt" DATETIME,
    "lastSyncError" TEXT,
    "pendingCommand" TEXT,
    "pendingCommandAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ClientPortalAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "globalClientId" TEXT,
    "customerId" TEXT,
    "fullName" TEXT NOT NULL,
    "tradeName" TEXT,
    "phone" TEXT NOT NULL,
    "normalizedPhone" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL DEFAULT '',
    "passwordHash" TEXT NOT NULL,
    "avatarUrl" TEXT,
    "avatarColor" TEXT NOT NULL DEFAULT '#059669',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "passwordUpdatedAt" DATETIME,
    "sessionVersion" INTEGER NOT NULL DEFAULT 1,
    "sectorMode" TEXT NOT NULL DEFAULT 'INHERIT',
    "suspendedAt" DATETIME,
    "archivedAt" DATETIME,
    "deviceLimit" INTEGER NOT NULL DEFAULT 3,
    "clientType" TEXT NOT NULL DEFAULT 'DIRECT_CLIENT',
    "customClientType" TEXT,
    "preferredPickup" TEXT NOT NULL DEFAULT 'السوق',
    "customFieldsJson" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "notes" TEXT,
    "approvedById" TEXT,
    "approvedByName" TEXT,
    "approvedAt" DATETIME,
    "rejectedReason" TEXT,
    "lastLoginAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ClientPasswordResetToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientAccountId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "initiatedBy" TEXT NOT NULL DEFAULT 'SELF',
    "staffUserId" TEXT,
    "staffUserName" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientPasswordResetToken_clientAccountId_fkey" FOREIGN KEY ("clientAccountId") REFERENCES "ClientPortalAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ClientGoodsRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "requestNumber" TEXT NOT NULL,
    "clientAccountId" TEXT NOT NULL,
    "customerId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    "pickupType" TEXT NOT NULL DEFAULT 'MARKET',
    "pickupLocation" TEXT NOT NULL DEFAULT 'السوق',
    "pickupNotes" TEXT,
    "customDataJson" TEXT NOT NULL DEFAULT '{}',
    "reserveStock" BOOLEAN NOT NULL DEFAULT false,
    "reservedSummaryJson" TEXT NOT NULL DEFAULT '[]',
    "totalEstimated" DECIMAL NOT NULL DEFAULT 0,
    "totalConfirmed" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "projectId" TEXT,
    "subProjectId" TEXT,
    "harvestName" TEXT,
    "linkedInvoiceId" TEXT,
    "linkedSaleId" TEXT,
    "linkedReceiptId" TEXT,
    "linkedSalesRecordId" TEXT,
    "linkedDraftId" TEXT,
    "creditPaidPlanned" DECIMAL NOT NULL DEFAULT 0,
    "debitPlanned" DECIMAL NOT NULL DEFAULT 0,
    "approvedByUserId" TEXT,
    "approvedByName" TEXT,
    "approvedAt" DATETIME,
    "reviewedById" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" DATETIME,
    "readyAt" DATETIME,
    "handedOverById" TEXT,
    "handedOverByName" TEXT,
    "handedOverAt" DATETIME,
    "staffNotes" TEXT,
    "reviewerRemarks" TEXT,
    "amendmentDiffJson" TEXT NOT NULL DEFAULT '[]',
    "beforeSnapshotJson" TEXT,
    "afterSnapshotJson" TEXT,
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "returnedToClientAt" DATETIME,
    "returnedByUserId" TEXT,
    "returnedByName" TEXT,
    "returnEditPermissionsJson" TEXT NOT NULL DEFAULT '{}',
    "clientResponseStatus" TEXT,
    "clientResponseNote" TEXT,
    "clientRespondedAt" DATETIME,
    "sectorType" TEXT NOT NULL DEFAULT 'COMMERCIAL',
    "submissionType" TEXT NOT NULL DEFAULT 'catalog_order',
    "fulfillmentPreference" TEXT NOT NULL DEFAULT 'branch_pickup',
    "requestedDeliveryDate" TEXT,
    "deliveryAddress" TEXT,
    "lifecycleStatus" TEXT NOT NULL DEFAULT 'submitted',
    "submittedAt" DATETIME,
    "dispatchedAt" DATETIME,
    "deliveredAt" DATETIME,
    "podConfirmedAt" DATETIME,
    "podConfirmedByName" TEXT,
    "podOutcome" TEXT,
    "buyerTenantSlug" TEXT,
    "buyerPurchaseOrderId" TEXT,
    "podNotes" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" DATETIME,
    "archivedBy" TEXT,
    "isArchivedByClient" BOOLEAN NOT NULL DEFAULT false,
    "archivedByClientAt" DATETIME,
    "isHiddenByClient" BOOLEAN NOT NULL DEFAULT false,
    "hiddenByClientAt" DATETIME,
    "isHiddenByStaff" BOOLEAN NOT NULL DEFAULT false,
    "hiddenByStaffAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ClientGoodsRequest_clientAccountId_fkey" FOREIGN KEY ("clientAccountId") REFERENCES "ClientPortalAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ClientGoodsRequestLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requestId" TEXT NOT NULL,
    "lineOrder" INTEGER NOT NULL DEFAULT 1,
    "itemId" TEXT,
    "catalogBoardItemId" TEXT,
    "itemTitle" TEXT NOT NULL,
    "requestedQty" DECIMAL NOT NULL,
    "confirmedQty" DECIMAL,
    "unitCode" TEXT NOT NULL DEFAULT 'CARTON',
    "unitLabel" TEXT NOT NULL DEFAULT 'كرتون',
    "customUnitLabel" TEXT,
    "unitPrice" DECIMAL NOT NULL DEFAULT 0,
    "lineTotal" DECIMAL NOT NULL DEFAULT 0,
    "saleMode" TEXT NOT NULL DEFAULT 'BULK',
    "notes" TEXT,
    "variantId" TEXT,
    "optionValuesJson" TEXT NOT NULL DEFAULT '{}',
    "multiplierToBase" DECIMAL NOT NULL DEFAULT 1,
    "baseQty" DECIMAL NOT NULL DEFAULT 0,
    "appliedOfferId" TEXT,
    "discountTotal" DECIMAL NOT NULL DEFAULT 0,
    "bonusQty" DECIMAL NOT NULL DEFAULT 0,
    "deliveredQty" DECIMAL,
    "referenceImageUrl" TEXT,
    CONSTRAINT "ClientGoodsRequestLine_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ClientGoodsRequest" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ClientPortalThreadMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "clientAccountId" TEXT NOT NULL,
    "requestId" TEXT,
    "returnRequestId" TEXT,
    "contextType" TEXT NOT NULL DEFAULT 'ORDER',
    "senderType" TEXT NOT NULL DEFAULT 'CLIENT',
    "senderId" TEXT,
    "senderName" TEXT NOT NULL,
    "messageType" TEXT NOT NULL DEFAULT 'TEXT',
    "body" TEXT NOT NULL,
    "attachmentsJson" TEXT NOT NULL DEFAULT '[]',
    "offerJson" TEXT,
    "offerStatus" TEXT,
    "offerRespondedAt" DATETIME,
    "readByClientAt" DATETIME,
    "readByStaffAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ClientReturnRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "returnNumber" TEXT NOT NULL,
    "clientAccountId" TEXT NOT NULL,
    "customerId" TEXT,
    "requestId" TEXT NOT NULL,
    "requestKind" TEXT NOT NULL DEFAULT 'RETURN',
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "settlementPreference" TEXT NOT NULL DEFAULT 'billing_deduction',
    "reasonCode" TEXT NOT NULL DEFAULT 'OTHER',
    "reasonNote" TEXT,
    "linesJson" TEXT NOT NULL DEFAULT '[]',
    "totalRequested" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "attachmentsJson" TEXT NOT NULL DEFAULT '[]',
    "staffNotes" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" DATETIME,
    "qcStatus" TEXT NOT NULL DEFAULT 'PENDING_QC',
    "warehouseId" TEXT,
    "restockBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "scrapBaseQty" DECIMAL NOT NULL DEFAULT 0,
    "qcNotes" TEXT,
    "inspectedByName" TEXT,
    "inspectedAt" DATETIME,
    "approvedAmount" DECIMAL NOT NULL DEFAULT 0,
    "settlementStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "creditNoteInvoiceId" TEXT,
    "refundJournalEntryId" TEXT,
    "restockJournalEntryId" TEXT,
    "treasuryAccountId" TEXT,
    "replacementRequestId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CommercialOutboundOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "outboundNumber" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_pick',
    "hasUnitSplit" BOOLEAN NOT NULL DEFAULT false,
    "hasShortPick" BOOLEAN NOT NULL DEFAULT false,
    "shortPickReason" TEXT,
    "splitNotesJson" TEXT NOT NULL DEFAULT '[]',
    "linesJson" TEXT NOT NULL DEFAULT '[]',
    "dispatchTripId" TEXT,
    "pickedByName" TEXT,
    "pickedAt" DATETIME,
    "packedByName" TEXT,
    "stagedAt" DATETIME,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CommercialDispatchTrip" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "tripNumber" TEXT NOT NULL,
    "manifestNumber" TEXT NOT NULL,
    "warehouseId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'trip_planned',
    "driverName" TEXT NOT NULL,
    "driverPhone" TEXT,
    "vehicleInfo" TEXT NOT NULL,
    "plateNumber" TEXT,
    "routeNotes" TEXT,
    "outboundOrderIdsJson" TEXT NOT NULL DEFAULT '[]',
    "manifestJson" TEXT NOT NULL DEFAULT '{}',
    "podSummaryJson" TEXT NOT NULL DEFAULT '{}',
    "plannedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "departedAt" DATETIME,
    "completedAt" DATETIME,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "WhatsAppOutboxMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "draftNumber" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "direction" TEXT NOT NULL DEFAULT 'OUTBOUND',
    "eventType" TEXT NOT NULL,
    "clientAccountId" TEXT,
    "customerId" TEXT,
    "requestId" TEXT,
    "recipientName" TEXT NOT NULL,
    "recipientPhone" TEXT NOT NULL,
    "templateKey" TEXT,
    "originalMessageText" TEXT NOT NULL,
    "finalMessageText" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "dispatchChannel" TEXT NOT NULL DEFAULT 'WHATSAPP_LINK',
    "externalMessageId" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "deliveredAt" DATETIME,
    "readAt" DATETIME,
    "mediaUrl" TEXT,
    "metadataJson" TEXT NOT NULL DEFAULT '{}',
    "approvedByUserId" TEXT,
    "approvedByName" TEXT,
    "approvedAt" DATETIME,
    "sentAt" DATETIME,
    "skippedReason" TEXT,
    "providerResponseJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "TenantIntegrationSetting" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'whatsapp',
    "provider" TEXT NOT NULL DEFAULT 'WHATSAPP_WEB_LINK',
    "gatewayUrl" TEXT,
    "credentialsEnc" TEXT,
    "senderPhone" TEXT,
    "defaultCountryCode" TEXT NOT NULL DEFAULT '967',
    "autoDraftEventsJson" TEXT NOT NULL DEFAULT '{}',
    "templatesJson" TEXT NOT NULL DEFAULT '{}',
    "configJson" TEXT NOT NULL DEFAULT '{}',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PortalCatalogBoardItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "inventoryItemId" TEXT,
    "harvestBatchId" TEXT,
    "projectId" TEXT,
    "harvestName" TEXT,
    "sku" TEXT,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT,
    "gradeLabel" TEXT NOT NULL DEFAULT 'درجة أولى',
    "categoryLabel" TEXT NOT NULL DEFAULT 'أصناف عامة',
    "sectorType" TEXT NOT NULL DEFAULT 'COMMERCIAL',
    "categoryGroup" TEXT NOT NULL DEFAULT 'GENERAL_COMMERCIAL',
    "saleMode" TEXT NOT NULL DEFAULT 'BOTH',
    "producerCompany" TEXT,
    "countryOfOrigin" TEXT,
    "productionDate" TEXT,
    "expiryDate" TEXT,
    "imageUrl" TEXT,
    "mediaGalleryJson" TEXT NOT NULL DEFAULT '[]',
    "shortVideoUrl" TEXT,
    "videoPosterUrl" TEXT,
    "videoDurationSec" REAL,
    "taxRate" DECIMAL NOT NULL DEFAULT 0,
    "unitCode" TEXT NOT NULL DEFAULT 'CARTON',
    "unitLabel" TEXT NOT NULL DEFAULT 'كرتون',
    "customUnitLabel" TEXT,
    "unitPrice" DECIMAL NOT NULL DEFAULT 0,
    "bulkUnitLabel" TEXT,
    "partialUnitLabel" TEXT,
    "partialUnitPrice" DECIMAL NOT NULL DEFAULT 0,
    "multiplierToBase" DECIMAL NOT NULL DEFAULT 1,
    "publishedQty" DECIMAL,
    "remainingQty" DECIMAL,
    "lowStockThreshold" DECIMAL NOT NULL DEFAULT 5,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "availabilityStatus" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "pickupLocation" TEXT,
    "freshnessLabel" TEXT NOT NULL DEFAULT 'قائمة أسعار اليوم',
    "effectiveDate" TEXT,
    "validityNote" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 1,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" DATETIME,
    "publishedById" TEXT,
    "publishedByName" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CommercialDispatchOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dispatchNumber" TEXT NOT NULL,
    "requestId" TEXT,
    "sectorType" TEXT NOT NULL DEFAULT 'COMMERCIAL',
    "warehouseId" TEXT,
    "driverName" TEXT,
    "vehicleInfo" TEXT,
    "tripStatus" TEXT NOT NULL DEFAULT 'PENDING_PICK',
    "podNotes" TEXT,
    "pickedAt" DATETIME,
    "packedAt" DATETIME,
    "dispatchedAt" DATETIME,
    "deliveredAt" DATETIME,
    "itemsJson" TEXT NOT NULL DEFAULT '[]',
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "tenants" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "nameAr" TEXT,
    "nameEn" TEXT,
    "tenantUrl" TEXT,
    "licenseId" TEXT,
    "plan" TEXT,
    "isolationMode" TEXT NOT NULL DEFAULT 'DEDICATED_DB',
    "postgresDb" TEXT,
    "sqliteDbPath" TEXT,
    "localDbHost" TEXT,
    "schemaOrDb" TEXT NOT NULL,
    "allowedModesJson" TEXT NOT NULL DEFAULT '["local","lan","cloud"]',
    "maxSeats" INTEGER NOT NULL DEFAULT 10,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "subscriptionStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "trialStartedAt" DATETIME,
    "trialEndsAt" DATETIME,
    "trialUsedAt" DATETIME,
    "selectedPlan" TEXT,
    "suspendedAt" DATETIME,
    "suspensionReason" TEXT,
    "showOnHomepage" BOOLEAN NOT NULL DEFAULT true,
    "sector" TEXT,
    "logoUrl" TEXT,
    "brandColor" TEXT,
    "taglineAr" TEXT,
    "taglineEn" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "TenantCustomDomain" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "verificationToken" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_DNS',
    "sslStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "lastCheckedAt" DATETIME,
    "verifiedAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "TenantDatabaseConfig" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL,
    "dbMode" TEXT NOT NULL DEFAULT 'DEDICATED_DB',
    "localDbHost" TEXT,
    "host" TEXT,
    "port" INTEGER NOT NULL DEFAULT 5432,
    "database" TEXT,
    "username" TEXT,
    "sslMode" TEXT NOT NULL DEFAULT 'require',
    "encryptedCredentials" TEXT,
    "connectionStatus" TEXT NOT NULL DEFAULT 'UNCONFIGURED',
    "lastTestedAt" DATETIME,
    "lastHealthAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "GlobalClientIdentity" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "normalizedPhone" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "tradeName" TEXT,
    "passwordHash" TEXT NOT NULL,
    "avatarUrl" TEXT,
    "avatarColor" TEXT NOT NULL DEFAULT '#059669',
    "sessionVersion" INTEGER NOT NULL DEFAULT 1,
    "lastLoginAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "GlobalClientMembership" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "globalClientId" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tenantName" TEXT,
    "clientAccountId" TEXT NOT NULL,
    "customerId" TEXT,
    "normalizedPhone" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "creditLimit" DECIMAL NOT NULL DEFAULT 0,
    "balance" DECIMAL NOT NULL DEFAULT 0,
    "deviceLimit" INTEGER NOT NULL DEFAULT 3,
    "lastSyncedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "GlobalClientMembership_globalClientId_fkey" FOREIGN KEY ("globalClientId") REFERENCES "GlobalClientIdentity" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TenantPaymentChannel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "category" TEXT NOT NULL,
    "providerCode" TEXT NOT NULL DEFAULT 'CUSTOM',
    "displayNameAr" TEXT NOT NULL,
    "displayNameEn" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "accountOrWalletNumber" TEXT NOT NULL,
    "beneficiaryName" TEXT NOT NULL,
    "ibanOrBranch" TEXT,
    "qrImageUrl" TEXT,
    "instructionsAr" TEXT,
    "treasuryAccountId" TEXT NOT NULL,
    "glAccountId" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ClientPaymentReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "submissionNumber" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "clientAccountId" TEXT NOT NULL,
    "customerId" TEXT,
    "channelId" TEXT NOT NULL,
    "channelCategory" TEXT NOT NULL,
    "channelNameAr" TEXT NOT NULL,
    "treasuryAccountId" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "transferReference" TEXT NOT NULL,
    "normalizedReference" TEXT NOT NULL,
    "transferAt" DATETIME NOT NULL,
    "transferDateDmy" TEXT NOT NULL,
    "transferTimeHm" TEXT NOT NULL,
    "linkedInvoiceIdsJson" TEXT NOT NULL DEFAULT '[]',
    "linkedRequestIdsJson" TEXT NOT NULL DEFAULT '[]',
    "clientNotes" TEXT,
    "receiptFileName" TEXT,
    "receiptFilePath" TEXT,
    "receiptMimeType" TEXT,
    "receiptFileSize" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "staffNotes" TEXT,
    "clarificationReason" TEXT,
    "rejectionReason" TEXT,
    "reviewedByUserId" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" DATETIME,
    "linkedReceiptVoucherId" TEXT,
    "linkedJournalEntryId" TEXT,
    "auditHistoryJson" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ClientPaymentReceipt_clientAccountId_fkey" FOREIGN KEY ("clientAccountId") REFERENCES "ClientPortalAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FixedAsset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "assetCode" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'EQUIPMENT',
    "acquisitionDate" DATETIME NOT NULL,
    "inServiceDate" DATETIME NOT NULL,
    "acquisitionCost" DECIMAL NOT NULL,
    "salvageValue" DECIMAL NOT NULL DEFAULT 0,
    "usefulLifeMonths" INTEGER NOT NULL DEFAULT 60,
    "depreciationMethod" TEXT NOT NULL DEFAULT 'STRAIGHT_LINE',
    "accumulatedDepreciation" DECIMAL NOT NULL DEFAULT 0,
    "netBookValue" DECIMAL NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "assetAccountCode" TEXT NOT NULL DEFAULT '121201',
    "accumDeprAccountCode" TEXT NOT NULL DEFAULT '122101',
    "deprExpenseAccountCode" TEXT NOT NULL DEFAULT '533101',
    "costCenterId" TEXT,
    "projectId" TEXT,
    "vendorId" TEXT,
    "treasuryId" TEXT,
    "acquisitionJournalEntryId" TEXT,
    "disposedAt" DATETIME,
    "disposalProceeds" DECIMAL,
    "disposalJournalEntryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "FixedAssetDepreciation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "assetId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "depreciationDate" DATETIME NOT NULL,
    "amount" DECIMAL NOT NULL,
    "accumulatedAfter" DECIMAL NOT NULL,
    "netBookValueAfter" DECIMAL NOT NULL,
    "journalEntryId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FixedAssetDepreciation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BankReconciliationStatement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "statementNumber" TEXT NOT NULL,
    "treasuryId" TEXT NOT NULL,
    "statementDate" DATETIME NOT NULL,
    "openingBalance" DECIMAL NOT NULL DEFAULT 0,
    "closingBalance" DECIMAL NOT NULL DEFAULT 0,
    "glBookBalance" DECIMAL NOT NULL DEFAULT 0,
    "depositsInTransitTotal" DECIMAL NOT NULL DEFAULT 0,
    "outstandingChequesTotal" DECIMAL NOT NULL DEFAULT 0,
    "adjustedBankBalance" DECIMAL NOT NULL DEFAULT 0,
    "unreconciledDifference" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "createdById" TEXT,
    "finalizedById" TEXT,
    "finalizedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "BankReconciliationLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "statementId" TEXT NOT NULL,
    "lineType" TEXT NOT NULL DEFAULT 'STATEMENT_ROW',
    "lineDate" DATETIME NOT NULL,
    "reference" TEXT,
    "description" TEXT NOT NULL,
    "debit" DECIMAL NOT NULL DEFAULT 0,
    "credit" DECIMAL NOT NULL DEFAULT 0,
    "signedAmount" DECIMAL NOT NULL DEFAULT 0,
    "matchStatus" TEXT NOT NULL DEFAULT 'UNMATCHED_BANK',
    "matchedJournalLineId" TEXT,
    "matchedJournalEntryId" TEXT,
    "matchedDispatchId" TEXT,
    "adjustmentJournalEntryId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BankReconciliationLine_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "BankReconciliationStatement" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PostDatedCheque" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "pdcNumber" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "chequeNumber" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "issueDate" DATETIME NOT NULL,
    "maturityDate" DATETIME NOT NULL,
    "customerId" TEXT,
    "vendorId" TEXT,
    "treasuryId" TEXT,
    "amount" DECIMAL NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1.0,
    "baseAmount" DECIMAL NOT NULL,
    "allocationsJson" TEXT,
    "unappliedAmount" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "issueJournalEntryId" TEXT,
    "clearJournalEntryId" TEXT,
    "bounceJournalEntryId" TEXT,
    "clearedAt" DATETIME,
    "bouncedAt" DATETIME,
    "bounceReason" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PettyCashFund" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "custodianUserId" TEXT,
    "custodianName" TEXT NOT NULL,
    "treasuryAccountId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "imprestLimit" DECIMAL NOT NULL,
    "singleExpenseLimit" DECIMAL NOT NULL DEFAULT 0,
    "currentBalance" DECIMAL NOT NULL DEFAULT 0,
    "currencyCode" TEXT NOT NULL DEFAULT 'YER',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "costCenterId" TEXT,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PettyCashVoucher" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "voucherNumber" TEXT NOT NULL,
    "fundId" TEXT NOT NULL,
    "voucherType" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "amount" DECIMAL NOT NULL,
    "countedAmount" DECIMAL,
    "varianceAmount" DECIMAL DEFAULT 0,
    "expenseAccountId" TEXT,
    "sourceTreasuryId" TEXT,
    "costCenterId" TEXT,
    "projectId" TEXT,
    "description" TEXT NOT NULL,
    "receiptRef" TEXT,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "journalEntryId" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PettyCashVoucher_fundId_fkey" FOREIGN KEY ("fundId") REFERENCES "PettyCashFund" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BadDebtProvisionRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "runNumber" TEXT NOT NULL,
    "asOfDate" DATETIME NOT NULL,
    "bucketRatesJson" TEXT NOT NULL,
    "totalArExposedBase" DECIMAL NOT NULL DEFAULT 0,
    "requiredAllowance" DECIMAL NOT NULL DEFAULT 0,
    "previousAllowance" DECIMAL NOT NULL DEFAULT 0,
    "adjustmentDeltaBase" DECIMAL NOT NULL DEFAULT 0,
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "BadDebtWriteOff" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "writeOffNumber" TEXT NOT NULL,
    "actionType" TEXT NOT NULL DEFAULT 'WRITE_OFF',
    "customerId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "amountBase" DECIMAL NOT NULL,
    "allowanceUsed" DECIMAL NOT NULL DEFAULT 0,
    "directExpense" DECIMAL NOT NULL DEFAULT 0,
    "treasuryId" TEXT,
    "reason" TEXT NOT NULL,
    "journalEntryId" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LandedCostAllocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "allocationNumber" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "allocationMethod" TEXT NOT NULL DEFAULT 'VALUE',
    "fundingSource" TEXT NOT NULL DEFAULT 'CLEARING',
    "vendorId" TEXT,
    "vendorBillId" TEXT,
    "treasuryId" TEXT,
    "freightBase" DECIMAL NOT NULL DEFAULT 0,
    "customsBase" DECIMAL NOT NULL DEFAULT 0,
    "clearanceBase" DECIMAL NOT NULL DEFAULT 0,
    "handlingBase" DECIMAL NOT NULL DEFAULT 0,
    "totalLandedCostBase" DECIMAL NOT NULL DEFAULT 0,
    "capitalizedInventoryBase" DECIMAL NOT NULL DEFAULT 0,
    "cogsExpensedBase" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LandedCostAllocationLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "allocationId" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "basisWeight" DECIMAL NOT NULL DEFAULT 0,
    "allocatedCostBase" DECIMAL NOT NULL DEFAULT 0,
    "capitalizedBase" DECIMAL NOT NULL DEFAULT 0,
    "cogsExpensedBase" DECIMAL NOT NULL DEFAULT 0,
    "qtyOnHandAtAlloc" DECIMAL NOT NULL DEFAULT 0,
    "qtyInitial" DECIMAL NOT NULL DEFAULT 0,
    "unitCostBefore" DECIMAL NOT NULL DEFAULT 0,
    "unitCostAfter" DECIMAL NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LandedCostAllocationLine_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "LandedCostAllocation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InventoryNrvValuation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "valuationNumber" TEXT NOT NULL,
    "asOfDate" DATETIME NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "lotId" TEXT,
    "qtyOnHandBase" DECIMAL NOT NULL DEFAULT 0,
    "costPerUnitBase" DECIMAL NOT NULL DEFAULT 0,
    "nrvPerUnitBase" DECIMAL NOT NULL DEFAULT 0,
    "requiredWriteDown" DECIMAL NOT NULL DEFAULT 0,
    "previousWriteDown" DECIMAL NOT NULL DEFAULT 0,
    "adjustmentDeltaBase" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "BudgetHeader" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "budgetCode" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "fiscalYearCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "controlPolicy" TEXT NOT NULL DEFAULT 'WARN',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "totalBudgetBase" DECIMAL NOT NULL DEFAULT 0,
    "approvedById" TEXT,
    "approvedAt" DATETIME,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "BudgetLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "budgetId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "costCenterId" TEXT,
    "projectId" TEXT,
    "month" INTEGER NOT NULL,
    "periodCode" TEXT NOT NULL,
    "budgetedAmount" DECIMAL NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BudgetLine_budgetId_fkey" FOREIGN KEY ("budgetId") REFERENCES "BudgetHeader" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RecurringJournalSchedule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "scheduleCode" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "frequency" TEXT NOT NULL,
    "startDate" DATETIME NOT NULL,
    "nextRunDate" DATETIME NOT NULL,
    "endDate" DATETIME,
    "lastRunAt" DATETIME,
    "lastRunEntryId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "autoPost" BOOLEAN NOT NULL DEFAULT true,
    "autoReverseNext" BOOLEAN NOT NULL DEFAULT false,
    "linesJson" TEXT NOT NULL,
    "runCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SaasSubscriptionRevenueSchedule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "orderId" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "customerTenantSlug" TEXT,
    "planId" TEXT NOT NULL,
    "billingCycle" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "exchangeRate" DECIMAL NOT NULL DEFAULT 1,
    "grossForeignAmount" DECIMAL NOT NULL DEFAULT 0,
    "totalBaseAmount" DECIMAL NOT NULL DEFAULT 0,
    "recognizedBaseAmount" DECIMAL NOT NULL DEFAULT 0,
    "deferredBaseBalance" DECIMAL NOT NULL DEFAULT 0,
    "serviceStartDate" DATETIME NOT NULL,
    "serviceEndDate" DATETIME NOT NULL,
    "validityDays" INTEGER NOT NULL DEFAULT 30,
    "collectionJournalId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SaasRevenueRecognitionLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "scheduleId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "recognizedDate" DATETIME NOT NULL,
    "amountBase" DECIMAL NOT NULL,
    "journalEntryId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SaasRevenueRecognitionLog_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "SaasSubscriptionRevenueSchedule" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ConsolidationGroup" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "groupCode" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "parentTenantSlug" TEXT NOT NULL DEFAULT 'default',
    "reportingCurrency" TEXT NOT NULL DEFAULT 'YER',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ConsolidationEntity" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "groupId" TEXT NOT NULL,
    "entityCode" TEXT NOT NULL,
    "entityNameAr" TEXT NOT NULL,
    "entityNameEn" TEXT NOT NULL DEFAULT '',
    "memberTenantSlug" TEXT,
    "functionalCurrency" TEXT NOT NULL DEFAULT 'YER',
    "ownershipPct" DECIMAL NOT NULL DEFAULT 100,
    "consolidationMethod" TEXT NOT NULL DEFAULT 'FULL',
    "isParent" BOOLEAN NOT NULL DEFAULT false,
    "closingRateOverride" DECIMAL,
    "averageRateOverride" DECIMAL,
    "externalTrialBalanceJson" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ConsolidationEntity_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ConsolidationGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IntercompanyEliminationRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "groupId" TEXT NOT NULL,
    "ruleType" TEXT NOT NULL,
    "sourceEntityCode" TEXT NOT NULL,
    "targetEntityCode" TEXT NOT NULL,
    "debitAccountCode" TEXT NOT NULL,
    "creditAccountCode" TEXT NOT NULL,
    "eliminationAmountBase" DECIMAL NOT NULL DEFAULT 0,
    "description" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "IntercompanyEliminationRule_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ConsolidationGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ConsolidationRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "groupId" TEXT NOT NULL,
    "runNumber" TEXT NOT NULL,
    "asOfDate" DATETIME NOT NULL,
    "summaryJson" TEXT NOT NULL,
    "isBalanced" BOOLEAN NOT NULL DEFAULT true,
    "ctaAmountBase" DECIMAL NOT NULL DEFAULT 0,
    "nciEquityBase" DECIMAL NOT NULL DEFAULT 0,
    "eliminationsTotal" DECIMAL NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ConsolidationRun_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ConsolidationGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PosShift" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "openingFloatBase" DECIMAL NOT NULL DEFAULT 0,
    "cashSalesBase" DECIMAL NOT NULL DEFAULT 0,
    "cardSalesBase" DECIMAL NOT NULL DEFAULT 0,
    "cashReturnsBase" DECIMAL NOT NULL DEFAULT 0,
    "cashInBase" DECIMAL NOT NULL DEFAULT 0,
    "cashOutBase" DECIMAL NOT NULL DEFAULT 0,
    "taxTotalBase" DECIMAL NOT NULL DEFAULT 0,
    "cogsTotalBase" DECIMAL NOT NULL DEFAULT 0,
    "expectedCashBase" DECIMAL NOT NULL DEFAULT 0,
    "countedCashBase" DECIMAL,
    "overShortBase" DECIMAL NOT NULL DEFAULT 0,
    "openedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" DATETIME,
    "zReportJournalEntryId" TEXT,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PosShiftTransaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "shiftId" TEXT NOT NULL,
    "txNumber" TEXT NOT NULL,
    "txType" TEXT NOT NULL,
    "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
    "itemId" TEXT,
    "unitId" TEXT,
    "quantity" DECIMAL NOT NULL DEFAULT 1,
    "subTotalBase" DECIMAL NOT NULL DEFAULT 0,
    "taxBase" DECIMAL NOT NULL DEFAULT 0,
    "totalBase" DECIMAL NOT NULL DEFAULT 0,
    "cogsBase" DECIMAL NOT NULL DEFAULT 0,
    "description" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PosShiftTransaction_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "PosShift" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "HrEmployee" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "employeeCode" TEXT NOT NULL,
    "fullNameAr" TEXT NOT NULL,
    "fullNameEn" TEXT NOT NULL DEFAULT '',
    "jobTitle" TEXT NOT NULL DEFAULT '',
    "department" TEXT NOT NULL DEFAULT '',
    "hireDate" DATETIME NOT NULL,
    "terminationDate" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "basicSalaryBase" DECIMAL NOT NULL DEFAULT 0,
    "housingAllowance" DECIMAL NOT NULL DEFAULT 0,
    "transportAllowance" DECIMAL NOT NULL DEFAULT 0,
    "otherAllowances" DECIMAL NOT NULL DEFAULT 0,
    "monthlyLeaveDays" DECIMAL NOT NULL DEFAULT 2.5,
    "eosbMonthsPerYear" DECIMAL NOT NULL DEFAULT 1.0,
    "accumulatedEosbBase" DECIMAL NOT NULL DEFAULT 0,
    "accumulatedLeaveBase" DECIMAL NOT NULL DEFAULT 0,
    "advanceBalanceBase" DECIMAL NOT NULL DEFAULT 0,
    "costCenterId" TEXT,
    "salaryExpenseAccountCode" TEXT NOT NULL DEFAULT '535101',
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PayrollRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "runNumber" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "payDate" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "totalGrossBase" DECIMAL NOT NULL DEFAULT 0,
    "totalDeductionsBase" DECIMAL NOT NULL DEFAULT 0,
    "totalTaxWithheldBase" DECIMAL NOT NULL DEFAULT 0,
    "totalNetPayBase" DECIMAL NOT NULL DEFAULT 0,
    "totalLeaveAccrualBase" DECIMAL NOT NULL DEFAULT 0,
    "totalEosbAccrualBase" DECIMAL NOT NULL DEFAULT 0,
    "accrualJournalEntryId" TEXT,
    "payoutJournalEntryId" TEXT,
    "treasuryId" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PayrollSlip" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "payrollRunId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "basicSalaryBase" DECIMAL NOT NULL DEFAULT 0,
    "allowancesBase" DECIMAL NOT NULL DEFAULT 0,
    "grossPayBase" DECIMAL NOT NULL DEFAULT 0,
    "absenceDeduction" DECIMAL NOT NULL DEFAULT 0,
    "advanceDeduction" DECIMAL NOT NULL DEFAULT 0,
    "taxWithheldBase" DECIMAL NOT NULL DEFAULT 0,
    "netPayBase" DECIMAL NOT NULL DEFAULT 0,
    "leaveAccrualBase" DECIMAL NOT NULL DEFAULT 0,
    "eosbAccrualBase" DECIMAL NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PayrollSlip_payrollRunId_fkey" FOREIGN KEY ("payrollRunId") REFERENCES "PayrollRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PayrollSlip_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "HrEmployee" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EosbAccrualEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "employeeId" TEXT NOT NULL,
    "entryType" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "amountBase" DECIMAL NOT NULL,
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "EosbAccrualEntry_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "HrEmployee" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TeamChatChannel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "channelType" TEXT NOT NULL DEFAULT 'PUBLIC',
    "linkedEntityType" TEXT,
    "linkedEntityId" TEXT,
    "linkedEntityRef" TEXT,
    "createdById" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "TeamChatMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "channelId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "lastReadAt" DATETIME,
    "muted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TeamChatMember_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "TeamChatChannel" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TeamChatMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "channelId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "senderName" TEXT NOT NULL DEFAULT '',
    "senderRole" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL,
    "mentionsJson" TEXT,
    "linkedEntityType" TEXT,
    "linkedEntityId" TEXT,
    "linkedEntityRef" TEXT,
    "replyToMessageId" TEXT,
    "editedAt" DATETIME,
    "deletedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TeamChatMessage_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "TeamChatChannel" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TeamChatAttachment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "channelId" TEXT,
    "messageId" TEXT,
    "fileName" TEXT NOT NULL,
    "storedPath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "attachmentKind" TEXT NOT NULL DEFAULT 'PDF',
    "sha256" TEXT NOT NULL,
    "summaryJson" TEXT,
    "uploadedById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TeamChatAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "TeamChatMessage" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Account_code_key" ON "Account"("code");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_entryNumber_key" ON "JournalEntry"("entryNumber");

-- CreateIndex
CREATE INDEX "JournalEntry_date_status_idx" ON "JournalEntry"("date", "status");

-- CreateIndex
CREATE INDEX "JournalEntry_sourceType_sourceId_idx" ON "JournalEntry"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "JournalEntry_fiscalYearId_idx" ON "JournalEntry"("fiscalYearId");

-- CreateIndex
CREATE INDEX "JournalEntry_autoReverseNextPeriod_autoReverseDate_idx" ON "JournalEntry"("autoReverseNextPeriod", "autoReverseDate");

-- CreateIndex
CREATE INDEX "JournalEntryLine_journalEntryId_idx" ON "JournalEntryLine"("journalEntryId");

-- CreateIndex
CREATE INDEX "JournalEntryLine_accountId_idx" ON "JournalEntryLine"("accountId");

-- CreateIndex
CREATE INDEX "JournalEntryLine_costCenterId_idx" ON "JournalEntryLine"("costCenterId");

-- CreateIndex
CREATE UNIQUE INDEX "Currency_code_key" ON "Currency"("code");

-- CreateIndex
CREATE INDEX "ExchangeRate_currencyCode_rateDate_idx" ON "ExchangeRate"("currencyCode", "rateDate");

-- CreateIndex
CREATE UNIQUE INDEX "Project_code_key" ON "Project"("code");

-- CreateIndex
CREATE UNIQUE INDEX "SubProject_projectId_code_key" ON "SubProject"("projectId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "HarvestCycle_projectId_name_key" ON "HarvestCycle"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Vendor_code_key" ON "Vendor"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Vendor_accountId_key" ON "Vendor"("accountId");

-- CreateIndex
CREATE INDEX "Vendor_tenantSlug_isActive_idx" ON "Vendor"("tenantSlug", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrder_poNumber_key" ON "PurchaseOrder"("poNumber");

-- CreateIndex
CREATE INDEX "PurchaseOrder_tenantSlug_workflowStatus_createdAt_idx" ON "PurchaseOrder"("tenantSlug", "workflowStatus", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GoodsReceipt_grnNumber_key" ON "GoodsReceipt"("grnNumber");

-- CreateIndex
CREATE INDEX "GoodsReceipt_tenantSlug_status_createdAt_idx" ON "GoodsReceipt"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "VendorBill_billNumber_key" ON "VendorBill"("billNumber");

-- CreateIndex
CREATE INDEX "VendorBill_tenantSlug_vendorId_date_idx" ON "VendorBill"("tenantSlug", "vendorId", "date");

-- CreateIndex
CREATE INDEX "VendorBill_tenantSlug_vendorId_supplierInvoiceNumber_idx" ON "VendorBill"("tenantSlug", "vendorId", "supplierInvoiceNumber");

-- CreateIndex
CREATE INDEX "VendorBillItem_billId_idx" ON "VendorBillItem"("billId");

-- CreateIndex
CREATE INDEX "VendorBillItem_itemId_idx" ON "VendorBillItem"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentVoucher_voucherNumber_key" ON "PaymentVoucher"("voucherNumber");

-- CreateIndex
CREATE INDEX "PaymentVoucher_tenantSlug_vendorId_date_idx" ON "PaymentVoucher"("tenantSlug", "vendorId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_code_key" ON "Customer"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_name_key" ON "Customer"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_accountId_key" ON "Customer"("accountId");

-- CreateIndex
CREATE INDEX "Customer_tenantSlug_phone_idx" ON "Customer"("tenantSlug", "phone");

-- CreateIndex
CREATE INDEX "Customer_tenantSlug_isActive_idx" ON "Customer"("tenantSlug", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "SalesInvoice_invoiceNumber_key" ON "SalesInvoice"("invoiceNumber");

-- CreateIndex
CREATE INDEX "SalesInvoice_tenantSlug_customerId_createdAt_idx" ON "SalesInvoice"("tenantSlug", "customerId", "createdAt");

-- CreateIndex
CREATE INDEX "SalesInvoice_tenantSlug_status_idx" ON "SalesInvoice"("tenantSlug", "status");

-- CreateIndex
CREATE INDEX "SalesInvoiceItem_invoiceId_idx" ON "SalesInvoiceItem"("invoiceId");

-- CreateIndex
CREATE INDEX "SalesInvoiceItem_itemId_idx" ON "SalesInvoiceItem"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "ReceiptVoucher_voucherNumber_key" ON "ReceiptVoucher"("voucherNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ReceiptVoucher_linkedPaymentReceiptId_key" ON "ReceiptVoucher"("linkedPaymentReceiptId");

-- CreateIndex
CREATE INDEX "ReceiptVoucher_tenantSlug_customerId_createdAt_idx" ON "ReceiptVoucher"("tenantSlug", "customerId", "createdAt");

-- CreateIndex
CREATE INDEX "ReceiptVoucher_tenantSlug_referenceNumber_idx" ON "ReceiptVoucher"("tenantSlug", "referenceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryLot_lotNumber_key" ON "InventoryLot"("lotNumber");

-- CreateIndex
CREATE INDEX "InventoryLot_itemId_warehouseId_receivedDate_idx" ON "InventoryLot"("itemId", "warehouseId", "receivedDate");

-- CreateIndex
CREATE INDEX "InventoryLot_itemId_warehouseId_expiresAt_idx" ON "InventoryLot"("itemId", "warehouseId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TreasuryAccount_code_key" ON "TreasuryAccount"("code");

-- CreateIndex
CREATE UNIQUE INDEX "TreasuryAccount_accountId_key" ON "TreasuryAccount"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "Worker_name_key" ON "Worker"("name");

-- CreateIndex
CREATE UNIQUE INDEX "InstallmentVoucher_voucherNo_key" ON "InstallmentVoucher"("voucherNo");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "AuditLog_timestamp_idx" ON "AuditLog"("timestamp");

-- CreateIndex
CREATE INDEX "AuditLog_userId_idx" ON "AuditLog"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_idx" ON "AuditLog"("entity", "entityId");

-- CreateIndex
CREATE INDEX "ImmutableAuditLog_createdAt_idx" ON "ImmutableAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "ImmutableAuditLog_actionType_idx" ON "ImmutableAuditLog"("actionType");

-- CreateIndex
CREATE INDEX "LicenseDeviceBinding_licenseId_idx" ON "LicenseDeviceBinding"("licenseId");

-- CreateIndex
CREATE UNIQUE INDEX "LicenseDeviceBinding_licenseId_userEmail_platform_key" ON "LicenseDeviceBinding"("licenseId", "userEmail", "platform");

-- CreateIndex
CREATE INDEX "LicenseSeatDeviceRequest_licenseId_status_idx" ON "LicenseSeatDeviceRequest"("licenseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "LicenseSeatDeviceRequest_licenseId_userEmail_platform_hwid_key" ON "LicenseSeatDeviceRequest"("licenseId", "userEmail", "platform", "hwid");

-- CreateIndex
CREATE INDEX "TreasuryTransaction_treasuryId_date_idx" ON "TreasuryTransaction"("treasuryId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "UnitOfMeasure_code_key" ON "UnitOfMeasure"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ItemCategory_code_key" ON "ItemCategory"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_code_key" ON "Warehouse"("code");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryItem_sku_key" ON "InventoryItem"("sku");

-- CreateIndex
CREATE INDEX "InventoryItem_sectorType_isActive_idx" ON "InventoryItem"("sectorType", "isActive");

-- CreateIndex
CREATE INDEX "InventoryItem_tenantSlug_sectorType_isActive_idx" ON "InventoryItem"("tenantSlug", "sectorType", "isActive");

-- CreateIndex
CREATE INDEX "InventoryItem_tenantSlug_status_idx" ON "InventoryItem"("tenantSlug", "status");

-- CreateIndex
CREATE INDEX "InventoryItem_tenantSlug_barcode_idx" ON "InventoryItem"("tenantSlug", "barcode");

-- CreateIndex
CREATE INDEX "ItemUnitConversion_barcode_idx" ON "ItemUnitConversion"("barcode");

-- CreateIndex
CREATE UNIQUE INDEX "ItemUnitConversion_itemId_unitId_key" ON "ItemUnitConversion"("itemId", "unitId");

-- CreateIndex
CREATE INDEX "BarcodeAlias_tenantSlug_barcode_idx" ON "BarcodeAlias"("tenantSlug", "barcode");

-- CreateIndex
CREATE INDEX "BarcodeAlias_tenantSlug_itemId_isActive_idx" ON "BarcodeAlias"("tenantSlug", "itemId", "isActive");

-- CreateIndex
CREATE INDEX "BarcodeAlias_conversionId_idx" ON "BarcodeAlias"("conversionId");

-- CreateIndex
CREATE INDEX "StockBalance_tenantSlug_itemId_warehouseId_idx" ON "StockBalance"("tenantSlug", "itemId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "StockBalance_itemId_warehouseId_key" ON "StockBalance"("itemId", "warehouseId");

-- CreateIndex
CREATE INDEX "StockMovement_itemId_warehouseId_createdAt_idx" ON "StockMovement"("itemId", "warehouseId", "createdAt");

-- CreateIndex
CREATE INDEX "ItemOptionGroup_itemId_sortOrder_idx" ON "ItemOptionGroup"("itemId", "sortOrder");

-- CreateIndex
CREATE INDEX "ItemOptionValue_groupId_sortOrder_idx" ON "ItemOptionValue"("groupId", "sortOrder");

-- CreateIndex
CREATE INDEX "ItemVariant_itemId_isActive_idx" ON "ItemVariant"("itemId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ItemVariant_tenantSlug_sku_key" ON "ItemVariant"("tenantSlug", "sku");

-- CreateIndex
CREATE INDEX "VariantStockBalance_tenantSlug_itemId_warehouseId_idx" ON "VariantStockBalance"("tenantSlug", "itemId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "VariantStockBalance_variantId_warehouseId_key" ON "VariantStockBalance"("variantId", "warehouseId");

-- CreateIndex
CREATE INDEX "ItemSpecialOffer_tenantSlug_itemId_isActive_idx" ON "ItemSpecialOffer"("tenantSlug", "itemId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogImportBatch_batchNumber_key" ON "CatalogImportBatch"("batchNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogImportBatch_idempotencyKey_key" ON "CatalogImportBatch"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CatalogImportBatch_tenantSlug_createdAt_idx" ON "CatalogImportBatch"("tenantSlug", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CostCenter_code_key" ON "CostCenter"("code");

-- CreateIndex
CREATE UNIQUE INDEX "FiscalYear_code_key" ON "FiscalYear"("code");

-- CreateIndex
CREATE UNIQUE INDEX "AccountingPeriod_code_key" ON "AccountingPeriod"("code");

-- CreateIndex
CREATE INDEX "AccountingPeriod_startDate_endDate_status_idx" ON "AccountingPeriod"("startDate", "endDate", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AccountingPeriod_year_month_key" ON "AccountingPeriod"("year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "TaxCode_code_key" ON "TaxCode"("code");

-- CreateIndex
CREATE INDEX "TaxRate_taxCodeId_effectiveFrom_idx" ON "TaxRate"("taxCodeId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceDraft_draftNumber_key" ON "WorkspaceDraft"("draftNumber");

-- CreateIndex
CREATE INDEX "WorkspaceDraft_module_status_idx" ON "WorkspaceDraft"("module", "status");

-- CreateIndex
CREATE INDEX "WorkspaceDraft_createdById_visibility_idx" ON "WorkspaceDraft"("createdById", "visibility");

-- CreateIndex
CREATE INDEX "ApprovalRule_module_actionType_isActive_idx" ON "ApprovalRule"("module", "actionType", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalRequest_requestNumber_key" ON "ApprovalRequest"("requestNumber");

-- CreateIndex
CREATE INDEX "ApprovalRequest_status_module_idx" ON "ApprovalRequest"("status", "module");

-- CreateIndex
CREATE INDEX "ApprovalRequest_targetType_targetId_idx" ON "ApprovalRequest"("targetType", "targetId");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_idempotencyKey_key" ON "IdempotencyRecord"("idempotencyKey");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_idempotencyKey_idx" ON "IdempotencyRecord"("idempotencyKey");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "BankPaymentDispatch_dispatchNumber_key" ON "BankPaymentDispatch"("dispatchNumber");

-- CreateIndex
CREATE UNIQUE INDEX "BankPaymentDispatch_idempotencyKey_key" ON "BankPaymentDispatch"("idempotencyKey");

-- CreateIndex
CREATE INDEX "BankPaymentDispatch_treasuryAccountId_idx" ON "BankPaymentDispatch"("treasuryAccountId");

-- CreateIndex
CREATE INDEX "BankPaymentDispatch_status_idx" ON "BankPaymentDispatch"("status");

-- CreateIndex
CREATE INDEX "BankPaymentDispatch_provider_idx" ON "BankPaymentDispatch"("provider");

-- CreateIndex
CREATE INDEX "BankPaymentDispatch_sourceVoucherType_sourceVoucherId_idx" ON "BankPaymentDispatch"("sourceVoucherType", "sourceVoucherId");

-- CreateIndex
CREATE UNIQUE INDEX "SyncChangeLog_idempotencyKey_key" ON "SyncChangeLog"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SyncChangeLog_entityType_entityId_idx" ON "SyncChangeLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "SyncChangeLog_createdAt_idx" ON "SyncChangeLog"("createdAt");

-- CreateIndex
CREATE INDEX "SyncConflict_status_createdAt_idx" ON "SyncConflict"("status", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationEvent_isRead_createdAt_idx" ON "NotificationEvent"("isRead", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationEvent_eventType_createdAt_idx" ON "NotificationEvent"("eventType", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationEvent_recipientUserId_isRead_idx" ON "NotificationEvent"("recipientUserId", "isRead");

-- CreateIndex
CREATE UNIQUE INDEX "TenantDevice_deviceId_key" ON "TenantDevice"("deviceId");

-- CreateIndex
CREATE INDEX "TenantDevice_status_lastSeenAt_idx" ON "TenantDevice"("status", "lastSeenAt");

-- CreateIndex
CREATE INDEX "TenantDevice_userId_idx" ON "TenantDevice"("userId");

-- CreateIndex
CREATE INDEX "ClientPortalAccount_tenantSlug_status_createdAt_idx" ON "ClientPortalAccount"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPortalAccount_tenantSlug_normalizedPhone_idx" ON "ClientPortalAccount"("tenantSlug", "normalizedPhone");

-- CreateIndex
CREATE INDEX "ClientPortalAccount_tenantSlug_normalizedEmail_idx" ON "ClientPortalAccount"("tenantSlug", "normalizedEmail");

-- CreateIndex
CREATE INDEX "ClientPortalAccount_status_createdAt_idx" ON "ClientPortalAccount"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPortalAccount_customerId_idx" ON "ClientPortalAccount"("customerId");

-- CreateIndex
CREATE INDEX "ClientPortalAccount_globalClientId_idx" ON "ClientPortalAccount"("globalClientId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientPortalAccount_tenantSlug_normalizedPhone_key" ON "ClientPortalAccount"("tenantSlug", "normalizedPhone");

-- CreateIndex
CREATE UNIQUE INDEX "ClientPortalAccount_tenantSlug_normalizedEmail_key" ON "ClientPortalAccount"("tenantSlug", "normalizedEmail");

-- CreateIndex
CREATE INDEX "ClientPasswordResetToken_clientAccountId_createdAt_idx" ON "ClientPasswordResetToken"("clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPasswordResetToken_expiresAt_idx" ON "ClientPasswordResetToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClientGoodsRequest_requestNumber_key" ON "ClientGoodsRequest"("requestNumber");

-- CreateIndex
CREATE INDEX "ClientGoodsRequest_tenantSlug_clientAccountId_createdAt_idx" ON "ClientGoodsRequest"("tenantSlug", "clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientGoodsRequest_tenantSlug_status_createdAt_idx" ON "ClientGoodsRequest"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ClientGoodsRequest_clientAccountId_createdAt_idx" ON "ClientGoodsRequest"("clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientGoodsRequest_customerId_status_idx" ON "ClientGoodsRequest"("customerId", "status");

-- CreateIndex
CREATE INDEX "ClientGoodsRequest_status_createdAt_idx" ON "ClientGoodsRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ClientGoodsRequest_linkedSalesRecordId_idx" ON "ClientGoodsRequest"("linkedSalesRecordId");

-- CreateIndex
CREATE INDEX "ClientGoodsRequest_sectorType_status_idx" ON "ClientGoodsRequest"("sectorType", "status");

-- CreateIndex
CREATE INDEX "ClientGoodsRequestLine_requestId_idx" ON "ClientGoodsRequestLine"("requestId");

-- CreateIndex
CREATE INDEX "ClientPortalThreadMessage_tenantSlug_clientAccountId_createdAt_idx" ON "ClientPortalThreadMessage"("tenantSlug", "clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPortalThreadMessage_tenantSlug_requestId_createdAt_idx" ON "ClientPortalThreadMessage"("tenantSlug", "requestId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPortalThreadMessage_tenantSlug_returnRequestId_createdAt_idx" ON "ClientPortalThreadMessage"("tenantSlug", "returnRequestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClientReturnRequest_returnNumber_key" ON "ClientReturnRequest"("returnNumber");

-- CreateIndex
CREATE INDEX "ClientReturnRequest_tenantSlug_clientAccountId_createdAt_idx" ON "ClientReturnRequest"("tenantSlug", "clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientReturnRequest_tenantSlug_requestId_idx" ON "ClientReturnRequest"("tenantSlug", "requestId");

-- CreateIndex
CREATE INDEX "ClientReturnRequest_tenantSlug_status_createdAt_idx" ON "ClientReturnRequest"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommercialOutboundOrder_outboundNumber_key" ON "CommercialOutboundOrder"("outboundNumber");

-- CreateIndex
CREATE INDEX "CommercialOutboundOrder_tenantSlug_status_createdAt_idx" ON "CommercialOutboundOrder"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CommercialOutboundOrder_tenantSlug_requestId_idx" ON "CommercialOutboundOrder"("tenantSlug", "requestId");

-- CreateIndex
CREATE INDEX "CommercialOutboundOrder_dispatchTripId_idx" ON "CommercialOutboundOrder"("dispatchTripId");

-- CreateIndex
CREATE UNIQUE INDEX "CommercialDispatchTrip_tripNumber_key" ON "CommercialDispatchTrip"("tripNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CommercialDispatchTrip_manifestNumber_key" ON "CommercialDispatchTrip"("manifestNumber");

-- CreateIndex
CREATE INDEX "CommercialDispatchTrip_tenantSlug_status_createdAt_idx" ON "CommercialDispatchTrip"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppOutboxMessage_draftNumber_key" ON "WhatsAppOutboxMessage"("draftNumber");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppOutboxMessage_idempotencyKey_key" ON "WhatsAppOutboxMessage"("idempotencyKey");

-- CreateIndex
CREATE INDEX "WhatsAppOutboxMessage_status_createdAt_idx" ON "WhatsAppOutboxMessage"("status", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsAppOutboxMessage_tenantSlug_status_createdAt_idx" ON "WhatsAppOutboxMessage"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsAppOutboxMessage_tenantSlug_direction_createdAt_idx" ON "WhatsAppOutboxMessage"("tenantSlug", "direction", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsAppOutboxMessage_externalMessageId_idx" ON "WhatsAppOutboxMessage"("externalMessageId");

-- CreateIndex
CREATE INDEX "WhatsAppOutboxMessage_clientAccountId_createdAt_idx" ON "WhatsAppOutboxMessage"("clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsAppOutboxMessage_customerId_createdAt_idx" ON "WhatsAppOutboxMessage"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "PortalCatalogBoardItem_isPublished_displayOrder_idx" ON "PortalCatalogBoardItem"("isPublished", "displayOrder");

-- CreateIndex
CREATE INDEX "PortalCatalogBoardItem_gradeLabel_availabilityStatus_idx" ON "PortalCatalogBoardItem"("gradeLabel", "availabilityStatus");

-- CreateIndex
CREATE INDEX "PortalCatalogBoardItem_sectorType_isPublished_idx" ON "PortalCatalogBoardItem"("sectorType", "isPublished");

-- CreateIndex
CREATE UNIQUE INDEX "CommercialDispatchOrder_dispatchNumber_key" ON "CommercialDispatchOrder"("dispatchNumber");

-- CreateIndex
CREATE INDEX "CommercialDispatchOrder_tripStatus_createdAt_idx" ON "CommercialDispatchOrder"("tripStatus", "createdAt");

-- CreateIndex
CREATE INDEX "CommercialDispatchOrder_requestId_idx" ON "CommercialDispatchOrder"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_tenantId_key" ON "tenants"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- CreateIndex
CREATE INDEX "tenants_status_updatedAt_idx" ON "tenants"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "tenants_slug_status_idx" ON "tenants"("slug", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TenantCustomDomain_domain_key" ON "TenantCustomDomain"("domain");

-- CreateIndex
CREATE INDEX "TenantCustomDomain_tenantSlug_status_idx" ON "TenantCustomDomain"("tenantSlug", "status");

-- CreateIndex
CREATE INDEX "TenantCustomDomain_status_updatedAt_idx" ON "TenantCustomDomain"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TenantDatabaseConfig_tenantSlug_key" ON "TenantDatabaseConfig"("tenantSlug");

-- CreateIndex
CREATE INDEX "TenantDatabaseConfig_dbMode_connectionStatus_idx" ON "TenantDatabaseConfig"("dbMode", "connectionStatus");

-- CreateIndex
CREATE UNIQUE INDEX "GlobalClientIdentity_normalizedPhone_key" ON "GlobalClientIdentity"("normalizedPhone");

-- CreateIndex
CREATE UNIQUE INDEX "GlobalClientIdentity_normalizedEmail_key" ON "GlobalClientIdentity"("normalizedEmail");

-- CreateIndex
CREATE INDEX "GlobalClientIdentity_normalizedPhone_idx" ON "GlobalClientIdentity"("normalizedPhone");

-- CreateIndex
CREATE INDEX "GlobalClientIdentity_normalizedEmail_idx" ON "GlobalClientIdentity"("normalizedEmail");

-- CreateIndex
CREATE INDEX "GlobalClientMembership_globalClientId_status_idx" ON "GlobalClientMembership"("globalClientId", "status");

-- CreateIndex
CREATE INDEX "GlobalClientMembership_tenantSlug_status_createdAt_idx" ON "GlobalClientMembership"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GlobalClientMembership_tenantSlug_normalizedPhone_key" ON "GlobalClientMembership"("tenantSlug", "normalizedPhone");

-- CreateIndex
CREATE UNIQUE INDEX "GlobalClientMembership_tenantSlug_normalizedEmail_key" ON "GlobalClientMembership"("tenantSlug", "normalizedEmail");

-- CreateIndex
CREATE UNIQUE INDEX "GlobalClientMembership_tenantSlug_clientAccountId_key" ON "GlobalClientMembership"("tenantSlug", "clientAccountId");

-- CreateIndex
CREATE INDEX "TenantPaymentChannel_tenantSlug_isActive_displayOrder_idx" ON "TenantPaymentChannel"("tenantSlug", "isActive", "displayOrder");

-- CreateIndex
CREATE INDEX "TenantPaymentChannel_treasuryAccountId_idx" ON "TenantPaymentChannel"("treasuryAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientPaymentReceipt_submissionNumber_key" ON "ClientPaymentReceipt"("submissionNumber");

-- CreateIndex
CREATE INDEX "ClientPaymentReceipt_tenantSlug_clientAccountId_createdAt_idx" ON "ClientPaymentReceipt"("tenantSlug", "clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPaymentReceipt_tenantSlug_status_createdAt_idx" ON "ClientPaymentReceipt"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPaymentReceipt_customerId_status_idx" ON "ClientPaymentReceipt"("customerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ClientPaymentReceipt_tenantSlug_channelId_normalizedReference_key" ON "ClientPaymentReceipt"("tenantSlug", "channelId", "normalizedReference");

-- CreateIndex
CREATE UNIQUE INDEX "FixedAsset_assetCode_key" ON "FixedAsset"("assetCode");

-- CreateIndex
CREATE INDEX "FixedAsset_tenantSlug_status_category_idx" ON "FixedAsset"("tenantSlug", "status", "category");

-- CreateIndex
CREATE INDEX "FixedAssetDepreciation_tenantSlug_periodCode_idx" ON "FixedAssetDepreciation"("tenantSlug", "periodCode");

-- CreateIndex
CREATE UNIQUE INDEX "FixedAssetDepreciation_assetId_periodCode_key" ON "FixedAssetDepreciation"("assetId", "periodCode");

-- CreateIndex
CREATE UNIQUE INDEX "BankReconciliationStatement_statementNumber_key" ON "BankReconciliationStatement"("statementNumber");

-- CreateIndex
CREATE INDEX "BankReconciliationStatement_tenantSlug_treasuryId_statementDate_idx" ON "BankReconciliationStatement"("tenantSlug", "treasuryId", "statementDate");

-- CreateIndex
CREATE INDEX "BankReconciliationStatement_tenantSlug_status_idx" ON "BankReconciliationStatement"("tenantSlug", "status");

-- CreateIndex
CREATE INDEX "BankReconciliationLine_statementId_matchStatus_idx" ON "BankReconciliationLine"("statementId", "matchStatus");

-- CreateIndex
CREATE INDEX "BankReconciliationLine_matchedJournalLineId_idx" ON "BankReconciliationLine"("matchedJournalLineId");

-- CreateIndex
CREATE INDEX "BankReconciliationLine_matchedJournalEntryId_idx" ON "BankReconciliationLine"("matchedJournalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "PostDatedCheque_pdcNumber_key" ON "PostDatedCheque"("pdcNumber");

-- CreateIndex
CREATE INDEX "PostDatedCheque_tenantSlug_direction_status_maturityDate_idx" ON "PostDatedCheque"("tenantSlug", "direction", "status", "maturityDate");

-- CreateIndex
CREATE INDEX "PostDatedCheque_customerId_status_idx" ON "PostDatedCheque"("customerId", "status");

-- CreateIndex
CREATE INDEX "PostDatedCheque_vendorId_status_idx" ON "PostDatedCheque"("vendorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PettyCashFund_code_key" ON "PettyCashFund"("code");

-- CreateIndex
CREATE UNIQUE INDEX "PettyCashFund_treasuryAccountId_key" ON "PettyCashFund"("treasuryAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "PettyCashFund_accountId_key" ON "PettyCashFund"("accountId");

-- CreateIndex
CREATE INDEX "PettyCashFund_tenantSlug_isActive_idx" ON "PettyCashFund"("tenantSlug", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "PettyCashVoucher_voucherNumber_key" ON "PettyCashVoucher"("voucherNumber");

-- CreateIndex
CREATE INDEX "PettyCashVoucher_tenantSlug_fundId_date_idx" ON "PettyCashVoucher"("tenantSlug", "fundId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "BadDebtProvisionRun_runNumber_key" ON "BadDebtProvisionRun"("runNumber");

-- CreateIndex
CREATE INDEX "BadDebtProvisionRun_tenantSlug_asOfDate_idx" ON "BadDebtProvisionRun"("tenantSlug", "asOfDate");

-- CreateIndex
CREATE UNIQUE INDEX "BadDebtWriteOff_writeOffNumber_key" ON "BadDebtWriteOff"("writeOffNumber");

-- CreateIndex
CREATE INDEX "BadDebtWriteOff_tenantSlug_customerId_date_idx" ON "BadDebtWriteOff"("tenantSlug", "customerId", "date");

-- CreateIndex
CREATE INDEX "BadDebtWriteOff_invoiceId_date_idx" ON "BadDebtWriteOff"("invoiceId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "LandedCostAllocation_allocationNumber_key" ON "LandedCostAllocation"("allocationNumber");

-- CreateIndex
CREATE INDEX "LandedCostAllocation_tenantSlug_date_status_idx" ON "LandedCostAllocation"("tenantSlug", "date", "status");

-- CreateIndex
CREATE INDEX "LandedCostAllocationLine_allocationId_idx" ON "LandedCostAllocationLine"("allocationId");

-- CreateIndex
CREATE INDEX "LandedCostAllocationLine_lotId_idx" ON "LandedCostAllocationLine"("lotId");

-- CreateIndex
CREATE INDEX "LandedCostAllocationLine_itemId_warehouseId_idx" ON "LandedCostAllocationLine"("itemId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryNrvValuation_valuationNumber_key" ON "InventoryNrvValuation"("valuationNumber");

-- CreateIndex
CREATE INDEX "InventoryNrvValuation_tenantSlug_itemId_warehouseId_asOfDate_idx" ON "InventoryNrvValuation"("tenantSlug", "itemId", "warehouseId", "asOfDate");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetHeader_budgetCode_key" ON "BudgetHeader"("budgetCode");

-- CreateIndex
CREATE INDEX "BudgetHeader_tenantSlug_fiscalYearCode_status_idx" ON "BudgetHeader"("tenantSlug", "fiscalYearCode", "status");

-- CreateIndex
CREATE INDEX "BudgetLine_tenantSlug_periodCode_accountId_idx" ON "BudgetLine"("tenantSlug", "periodCode", "accountId");

-- CreateIndex
CREATE INDEX "BudgetLine_costCenterId_periodCode_idx" ON "BudgetLine"("costCenterId", "periodCode");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetLine_budgetId_accountId_costCenterId_projectId_month_key" ON "BudgetLine"("budgetId", "accountId", "costCenterId", "projectId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "RecurringJournalSchedule_scheduleCode_key" ON "RecurringJournalSchedule"("scheduleCode");

-- CreateIndex
CREATE INDEX "RecurringJournalSchedule_tenantSlug_status_nextRunDate_idx" ON "RecurringJournalSchedule"("tenantSlug", "status", "nextRunDate");

-- CreateIndex
CREATE UNIQUE INDEX "SaasSubscriptionRevenueSchedule_orderId_key" ON "SaasSubscriptionRevenueSchedule"("orderId");

-- CreateIndex
CREATE INDEX "SaasSubscriptionRevenueSchedule_status_serviceEndDate_idx" ON "SaasSubscriptionRevenueSchedule"("status", "serviceEndDate");

-- CreateIndex
CREATE INDEX "SaasRevenueRecognitionLog_periodCode_idx" ON "SaasRevenueRecognitionLog"("periodCode");

-- CreateIndex
CREATE UNIQUE INDEX "SaasRevenueRecognitionLog_scheduleId_periodCode_key" ON "SaasRevenueRecognitionLog"("scheduleId", "periodCode");

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationGroup_groupCode_key" ON "ConsolidationGroup"("groupCode");

-- CreateIndex
CREATE INDEX "ConsolidationGroup_tenantSlug_isActive_idx" ON "ConsolidationGroup"("tenantSlug", "isActive");

-- CreateIndex
CREATE INDEX "ConsolidationEntity_groupId_isActive_idx" ON "ConsolidationEntity"("groupId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationEntity_groupId_entityCode_key" ON "ConsolidationEntity"("groupId", "entityCode");

-- CreateIndex
CREATE INDEX "IntercompanyEliminationRule_groupId_isActive_idx" ON "IntercompanyEliminationRule"("groupId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationRun_runNumber_key" ON "ConsolidationRun"("runNumber");

-- CreateIndex
CREATE INDEX "ConsolidationRun_groupId_asOfDate_idx" ON "ConsolidationRun"("groupId", "asOfDate");

-- CreateIndex
CREATE UNIQUE INDEX "PosShift_shiftNumber_key" ON "PosShift"("shiftNumber");

-- CreateIndex
CREATE INDEX "PosShift_tenantSlug_registerCode_status_idx" ON "PosShift"("tenantSlug", "registerCode", "status");

-- CreateIndex
CREATE INDEX "PosShift_cashierUserId_status_idx" ON "PosShift"("cashierUserId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PosShiftTransaction_txNumber_key" ON "PosShiftTransaction"("txNumber");

-- CreateIndex
CREATE INDEX "PosShiftTransaction_shiftId_txType_idx" ON "PosShiftTransaction"("shiftId", "txType");

-- CreateIndex
CREATE UNIQUE INDEX "HrEmployee_employeeCode_key" ON "HrEmployee"("employeeCode");

-- CreateIndex
CREATE INDEX "HrEmployee_tenantSlug_status_idx" ON "HrEmployee"("tenantSlug", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollRun_runNumber_key" ON "PayrollRun"("runNumber");

-- CreateIndex
CREATE INDEX "PayrollRun_tenantSlug_status_idx" ON "PayrollRun"("tenantSlug", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollRun_tenantSlug_periodCode_key" ON "PayrollRun"("tenantSlug", "periodCode");

-- CreateIndex
CREATE INDEX "PayrollSlip_employeeId_idx" ON "PayrollSlip"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollSlip_payrollRunId_employeeId_key" ON "PayrollSlip"("payrollRunId", "employeeId");

-- CreateIndex
CREATE INDEX "EosbAccrualEntry_employeeId_periodCode_idx" ON "EosbAccrualEntry"("employeeId", "periodCode");

-- CreateIndex
CREATE INDEX "TeamChatChannel_tenantSlug_channelType_isArchived_idx" ON "TeamChatChannel"("tenantSlug", "channelType", "isArchived");

-- CreateIndex
CREATE INDEX "TeamChatChannel_tenantSlug_linkedEntityType_linkedEntityId_idx" ON "TeamChatChannel"("tenantSlug", "linkedEntityType", "linkedEntityId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamChatChannel_tenantSlug_code_key" ON "TeamChatChannel"("tenantSlug", "code");

-- CreateIndex
CREATE INDEX "TeamChatMember_userId_muted_idx" ON "TeamChatMember"("userId", "muted");

-- CreateIndex
CREATE UNIQUE INDEX "TeamChatMember_channelId_userId_key" ON "TeamChatMember"("channelId", "userId");

-- CreateIndex
CREATE INDEX "TeamChatMessage_channelId_createdAt_idx" ON "TeamChatMessage"("channelId", "createdAt");

-- CreateIndex
CREATE INDEX "TeamChatMessage_tenantSlug_linkedEntityType_linkedEntityId_idx" ON "TeamChatMessage"("tenantSlug", "linkedEntityType", "linkedEntityId");

-- CreateIndex
CREATE INDEX "TeamChatMessage_senderId_createdAt_idx" ON "TeamChatMessage"("senderId", "createdAt");

-- CreateIndex
CREATE INDEX "TeamChatAttachment_tenantSlug_channelId_createdAt_idx" ON "TeamChatAttachment"("tenantSlug", "channelId", "createdAt");

-- CreateIndex
CREATE INDEX "TeamChatAttachment_messageId_idx" ON "TeamChatAttachment"("messageId");

-- CreateIndex
CREATE INDEX "TeamChatAttachment_uploadedById_createdAt_idx" ON "TeamChatAttachment"("uploadedById", "createdAt");

-- CreateTable
CREATE TABLE IF NOT EXISTS "PlatformMasterSettings" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "platformNameAr" TEXT NOT NULL DEFAULT 'منصة تجارة الجملة والتجزئة الموحدة',
    "platformNameEn" TEXT NOT NULL DEFAULT 'UAS | Trading Online',
    "taglineAr" TEXT NOT NULL DEFAULT 'تجارة الجملة والتجزئة • المستودعات والفروع • بوابات العملاء والمحاسبة',
    "taglineEn" TEXT NOT NULL DEFAULT 'Wholesale & Partial Trading • Warehouses & Branches • Client Portals & ERP',
    "logoLightUrl" TEXT,
    "logoDarkUrl" TEXT,
    "faviconUrl" TEXT,
    "loginBannerUrl" TEXT,
    "primaryColor" TEXT NOT NULL DEFAULT '#059669',
    "secondaryColor" TEXT NOT NULL DEFAULT '#0f172a',
    "accentColor" TEXT NOT NULL DEFAULT '#0284c7',
    "defaultTheme" TEXT NOT NULL DEFAULT 'emerald',
    "supportEmail" TEXT NOT NULL DEFAULT 'support@trading-ye.online',
    "supportPhone" TEXT NOT NULL DEFAULT '',
    "supportWhatsApp" TEXT NOT NULL DEFAULT '',
    "footerLocationAr" TEXT NOT NULL DEFAULT 'الجمهورية اليمنية - صنعاء',
    "footerLocationEn" TEXT NOT NULL DEFAULT 'Sana''a, Republic of Yemen',
    "footerCopyrightAr" TEXT NOT NULL DEFAULT '© 2026 منصة تجارة الجملة والتجزئة الموحدة. جميع الحقوق محفوظة.',
    "footerCopyrightEn" TEXT NOT NULL DEFAULT '© 2026 UAS Trading Online. All rights reserved.',
    "legalTermsUrl" TEXT NOT NULL DEFAULT '/terms',
    "privacyPolicyUrl" TEXT NOT NULL DEFAULT '/privacy',
    "enableSovereigntyBadge" BOOLEAN NOT NULL DEFAULT true,
    "sovereigntyBadgeTitleAr" TEXT NOT NULL DEFAULT 'سياسة سيادة البيانات وأمن البنية التحتية',
    "sovereigntyBadgeTitleEn" TEXT NOT NULL DEFAULT 'Data Sovereignty & Infrastructure Security',
    "sovereigntyBadgeTextAr" TEXT NOT NULL DEFAULT 'تُحفظ بيانات المنشآت والدفاتر المحاسبية ضمن بيئات معزولة مع تشفير النقل والتخزين وسجلات تدقيق كاملة.',
    "sovereigntyBadgeTextEn" TEXT NOT NULL DEFAULT 'Tenant accounting ledgers and operational records remain strictly isolated with encrypted storage and full audit trails.',
    "emailRecoveryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "smsRecoveryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "emailHeaderHtml" TEXT NOT NULL DEFAULT '',
    "emailFooterHtml" TEXT NOT NULL DEFAULT '',
    "emailFromNameAr" TEXT NOT NULL DEFAULT 'منصة تجارة الجملة والتجزئة الموحدة',
    "emailFromNameEn" TEXT NOT NULL DEFAULT 'UAS | Trading Online',
    "dataResidencyRegion" TEXT NOT NULL DEFAULT 'YE-SANAA',
    "auditRetentionDays" INTEGER NOT NULL DEFAULT 365,
    "enforceTenantIsolation" BOOLEAN NOT NULL DEFAULT true,
    "allowTenantCustomDomains" BOOLEAN NOT NULL DEFAULT true,
    "metadataJson" TEXT NOT NULL DEFAULT '{}',
    "updatedBy" TEXT,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CommunicationGatewaySetting" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scope" TEXT NOT NULL DEFAULT 'PLATFORM',
    "tenantId" TEXT,
    "channel" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'smtp',
    "senderIdentity" TEXT NOT NULL,
    "hostOrUrl" TEXT NOT NULL DEFAULT '',
    "port" INTEGER,
    "username" TEXT NOT NULL DEFAULT '',
    "useTls" BOOLEAN NOT NULL DEFAULT true,
    "configJson" TEXT NOT NULL DEFAULT '{}',
    "secretEncrypted" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastTestAt" DATETIME,
    "lastTestStatus" TEXT,
    "lastTestSummary" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EmailTemplate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scope" TEXT NOT NULL DEFAULT 'PLATFORM',
    "tenantId" TEXT NOT NULL DEFAULT '',
    "templateKey" TEXT NOT NULL,
    "subjectAr" TEXT NOT NULL,
    "subjectEn" TEXT NOT NULL,
    "bodyHtmlAr" TEXT NOT NULL,
    "bodyHtmlEn" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "CommunicationGatewaySetting_scope_channel_isActive_idx" ON "CommunicationGatewaySetting"("scope", "channel", "isActive");
CREATE INDEX IF NOT EXISTS "CommunicationGatewaySetting_tenantId_channel_idx" ON "CommunicationGatewaySetting"("tenantId", "channel");
CREATE UNIQUE INDEX IF NOT EXISTS "EmailTemplate_scope_tenantId_templateKey_key" ON "EmailTemplate"("scope", "tenantId", "templateKey");
CREATE INDEX IF NOT EXISTS "EmailTemplate_scope_isActive_idx" ON "EmailTemplate"("scope", "isActive");

-- CreateTable
CREATE TABLE IF NOT EXISTS "CmsLandingSection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT '__platform__',
    "sectionKey" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "title" TEXT NOT NULL DEFAULT '',
    "subtitle" TEXT NOT NULL DEFAULT '',
    "contentJson" TEXT NOT NULL DEFAULT '{}',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isVisible" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CmsPolicyPage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantSlug" TEXT NOT NULL DEFAULT '__platform__',
    "slug" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "summaryAr" TEXT NOT NULL DEFAULT '',
    "summaryEn" TEXT NOT NULL DEFAULT '',
    "sectionsJson" TEXT NOT NULL DEFAULT '[]',
    "version" TEXT NOT NULL DEFAULT '1.0',
    "effectiveDate" TEXT NOT NULL DEFAULT '2026-01-01',
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SystemBroadcast" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "messageAr" TEXT NOT NULL,
    "messageEn" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'info',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startsAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME,
    "isDismissible" BOOLEAN NOT NULL DEFAULT true,
    "targetScope" TEXT NOT NULL DEFAULT 'all',
    "createdBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "CmsLandingSection_tenantSlug_sectionKey_locale_key" ON "CmsLandingSection"("tenantSlug", "sectionKey", "locale");
CREATE INDEX IF NOT EXISTS "CmsLandingSection_tenantSlug_isVisible_sortOrder_idx" ON "CmsLandingSection"("tenantSlug", "isVisible", "sortOrder");
CREATE UNIQUE INDEX IF NOT EXISTS "CmsPolicyPage_tenantSlug_slug_key" ON "CmsPolicyPage"("tenantSlug", "slug");
CREATE INDEX IF NOT EXISTS "CmsPolicyPage_tenantSlug_isPublished_idx" ON "CmsPolicyPage"("tenantSlug", "isPublished");
CREATE INDEX IF NOT EXISTS "SystemBroadcast_isActive_startsAt_idx" ON "SystemBroadcast"("isActive", "startsAt");`;
