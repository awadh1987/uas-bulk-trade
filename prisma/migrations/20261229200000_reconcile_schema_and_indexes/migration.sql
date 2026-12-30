-- TYE-HIGH-009 & TYE-MED-008: Reconciliation Migration (Additive, Idempotent)
-- Adds missing BarcodeAlias table, 14 drifted columns, and hot FK / seq-scan B-tree indexes.

CREATE TABLE IF NOT EXISTS "BarcodeAlias" (
    "id" TEXT NOT NULL,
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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BarcodeAlias_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "BarcodeAlias_tenantSlug_barcode_idx"
    ON "BarcodeAlias"("tenantSlug", "barcode");
CREATE INDEX IF NOT EXISTS "BarcodeAlias_tenantSlug_itemId_isActive_idx"
    ON "BarcodeAlias"("tenantSlug", "itemId", "isActive");
CREATE INDEX IF NOT EXISTS "BarcodeAlias_conversionId_idx"
    ON "BarcodeAlias"("conversionId");

-- 14 columns reconciled across InventoryItem, PortalCatalogBoardItem, and LicenseState
ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "mediaGalleryJson" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "shortVideoUrl" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "videoDurationSec" INTEGER;
ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "videoPosterUrl" TEXT;

ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "mediaGalleryJson" TEXT;
ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "shortVideoUrl" TEXT;
ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "videoDurationSec" INTEGER;
ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "videoPosterUrl" TEXT;

ALTER TABLE "LicenseState" ADD COLUMN IF NOT EXISTS "customerName" TEXT;
ALTER TABLE "LicenseState" ADD COLUMN IF NOT EXISTS "hwidHash" TEXT;
ALTER TABLE "LicenseState" ADD COLUMN IF NOT EXISTS "lastVerifiedUtc" TIMESTAMP(3);
ALTER TABLE "LicenseState" ADD COLUMN IF NOT EXISTS "licenseDataJson" TEXT;
ALTER TABLE "LicenseState" ADD COLUMN IF NOT EXISTS "licenseId" TEXT;
ALTER TABLE "LicenseState" ADD COLUMN IF NOT EXISTS "seatRegistryJson" TEXT;

-- Hot FK & high seq-scan indexes (use CONCURRENTLY in live maintenance runs)
CREATE INDEX IF NOT EXISTS "GlobalClientMembership_tenantId_idx" ON "GlobalClientMembership"("tenantId");
CREATE INDEX IF NOT EXISTS "TenantDevice_status_idx" ON "TenantDevice"("status");
CREATE INDEX IF NOT EXISTS "TenantDevice_lastSeenAt_idx" ON "TenantDevice"("lastSeenAt");
CREATE INDEX IF NOT EXISTS "NotificationEvent_recipientUserId_createdAt_idx" ON "NotificationEvent"("recipientUserId", "createdAt");
CREATE INDEX IF NOT EXISTS "NotificationEvent_createdAt_idx" ON "NotificationEvent"("createdAt");
CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_tenantSlug_status_idx" ON "ClientGoodsRequest"("tenantSlug", "status");
CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_clientAccountId_idx" ON "ClientGoodsRequest"("clientAccountId");
CREATE INDEX IF NOT EXISTS "JournalEntry_createdById_idx" ON "JournalEntry"("createdById");
CREATE INDEX IF NOT EXISTS "JournalEntry_projectId_idx" ON "JournalEntry"("projectId");
CREATE INDEX IF NOT EXISTS "JournalEntry_subProjectId_idx" ON "JournalEntry"("subProjectId");
CREATE INDEX IF NOT EXISTS "JournalEntryLine_projectId_idx" ON "JournalEntryLine"("projectId");
CREATE INDEX IF NOT EXISTS "JournalEntryLine_subProjectId_idx" ON "JournalEntryLine"("subProjectId");
CREATE INDEX IF NOT EXISTS "JournalEntryLine_harvestCycleId_idx" ON "JournalEntryLine"("harvestCycleId");
CREATE INDEX IF NOT EXISTS "SalesInvoice_customerId_idx" ON "SalesInvoice"("customerId");
CREATE INDEX IF NOT EXISTS "SalesInvoice_projectId_idx" ON "SalesInvoice"("projectId");
CREATE INDEX IF NOT EXISTS "SalesInvoice_subProjectId_idx" ON "SalesInvoice"("subProjectId");
CREATE INDEX IF NOT EXISTS "SalesInvoice_journalEntryId_idx" ON "SalesInvoice"("journalEntryId");
CREATE INDEX IF NOT EXISTS "VendorBill_vendorId_idx" ON "VendorBill"("vendorId");
CREATE INDEX IF NOT EXISTS "VendorBill_projectId_idx" ON "VendorBill"("projectId");
CREATE INDEX IF NOT EXISTS "VendorBill_subProjectId_idx" ON "VendorBill"("subProjectId");
CREATE INDEX IF NOT EXISTS "VendorBill_journalEntryId_idx" ON "VendorBill"("journalEntryId");
CREATE INDEX IF NOT EXISTS "ReceiptVoucher_customerId_idx" ON "ReceiptVoucher"("customerId");
CREATE INDEX IF NOT EXISTS "ReceiptVoucher_invoiceId_idx" ON "ReceiptVoucher"("invoiceId");
CREATE INDEX IF NOT EXISTS "ReceiptVoucher_treasuryId_idx" ON "ReceiptVoucher"("treasuryId");
CREATE INDEX IF NOT EXISTS "PaymentVoucher_vendorId_idx" ON "PaymentVoucher"("vendorId");
CREATE INDEX IF NOT EXISTS "PaymentVoucher_billId_idx" ON "PaymentVoucher"("billId");
CREATE INDEX IF NOT EXISTS "PaymentVoucher_treasuryId_idx" ON "PaymentVoucher"("treasuryId");
CREATE INDEX IF NOT EXISTS "StockMovement_itemId_idx" ON "StockMovement"("itemId");
CREATE INDEX IF NOT EXISTS "StockMovement_warehouseId_idx" ON "StockMovement"("warehouseId");
CREATE INDEX IF NOT EXISTS "SaleTransaction_customerId_idx" ON "SaleTransaction"("customerId");
CREATE INDEX IF NOT EXISTS "WorkerWageEntry_workerId_idx" ON "WorkerWageEntry"("workerId");
CREATE INDEX IF NOT EXISTS "PurchaseOrder_vendorId_idx" ON "PurchaseOrder"("vendorId");
