-- Phase 5: Sub-Ledger Controls, Multi-Document Allocations, Fixed Assets & Depreciation Register (IAS 16)

ALTER TABLE "VendorBill" ADD COLUMN IF NOT EXISTS "tenantSlug" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "VendorBill" ADD COLUMN IF NOT EXISTS "allocationsJson" TEXT;
ALTER TABLE "VendorBill" ADD COLUMN IF NOT EXISTS "unappliedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "VendorBill_tenantSlug_vendorId_date_idx" ON "VendorBill"("tenantSlug", "vendorId", "date");

ALTER TABLE "PaymentVoucher" ADD COLUMN IF NOT EXISTS "tenantSlug" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "PaymentVoucher" ADD COLUMN IF NOT EXISTS "unappliedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "PaymentVoucher_tenantSlug_vendorId_date_idx" ON "PaymentVoucher"("tenantSlug", "vendorId", "date");

ALTER TABLE "SalesInvoice" ADD COLUMN IF NOT EXISTS "allocationsJson" TEXT;
ALTER TABLE "SalesInvoice" ADD COLUMN IF NOT EXISTS "unappliedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;

ALTER TABLE "ReceiptVoucher" ADD COLUMN IF NOT EXISTS "referenceNumber" TEXT;
ALTER TABLE "ReceiptVoucher" ADD COLUMN IF NOT EXISTS "unappliedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "ReceiptVoucher_tenantSlug_referenceNumber_idx" ON "ReceiptVoucher"("tenantSlug", "referenceNumber");

CREATE TABLE IF NOT EXISTS "FixedAsset" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tenantSlug" TEXT NOT NULL DEFAULT 'default',
  "assetCode" TEXT NOT NULL,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL DEFAULT '',
  "category" TEXT NOT NULL DEFAULT 'EQUIPMENT',
  "acquisitionDate" TIMESTAMP(3) NOT NULL,
  "inServiceDate" TIMESTAMP(3) NOT NULL,
  "acquisitionCost" DECIMAL(65,30) NOT NULL,
  "salvageValue" DECIMAL(65,30) NOT NULL DEFAULT 0,
  "usefulLifeMonths" INTEGER NOT NULL DEFAULT 60,
  "depreciationMethod" TEXT NOT NULL DEFAULT 'STRAIGHT_LINE',
  "accumulatedDepreciation" DECIMAL(65,30) NOT NULL DEFAULT 0,
  "netBookValue" DECIMAL(65,30) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "assetAccountCode" TEXT NOT NULL DEFAULT '121201',
  "accumDeprAccountCode" TEXT NOT NULL DEFAULT '122101',
  "deprExpenseAccountCode" TEXT NOT NULL DEFAULT '533101',
  "costCenterId" TEXT,
  "projectId" TEXT,
  "vendorId" TEXT,
  "treasuryId" TEXT,
  "acquisitionJournalEntryId" TEXT,
  "disposedAt" TIMESTAMP(3),
  "disposalProceeds" DECIMAL(65,30),
  "disposalJournalEntryId" TEXT,
  "notes" TEXT,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "FixedAsset_assetCode_key" ON "FixedAsset"("assetCode");
CREATE INDEX IF NOT EXISTS "FixedAsset_tenantSlug_status_category_idx" ON "FixedAsset"("tenantSlug", "status", "category");

CREATE TABLE IF NOT EXISTS "FixedAssetDepreciation" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tenantSlug" TEXT NOT NULL DEFAULT 'default',
  "assetId" TEXT NOT NULL,
  "periodCode" TEXT NOT NULL,
  "depreciationDate" TIMESTAMP(3) NOT NULL,
  "amount" DECIMAL(65,30) NOT NULL,
  "accumulatedAfter" DECIMAL(65,30) NOT NULL,
  "netBookValueAfter" DECIMAL(65,30) NOT NULL,
  "journalEntryId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'POSTED',
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FixedAssetDepreciation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "FixedAssetDepreciation_assetId_periodCode_key" ON "FixedAssetDepreciation"("assetId", "periodCode");
CREATE INDEX IF NOT EXISTS "FixedAssetDepreciation_tenantSlug_periodCode_idx" ON "FixedAssetDepreciation"("tenantSlug", "periodCode");
