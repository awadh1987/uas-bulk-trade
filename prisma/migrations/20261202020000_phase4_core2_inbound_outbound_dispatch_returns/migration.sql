-- AlterTable
ALTER TABLE "ClientReturnRequest" ADD COLUMN     "approvedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "creditNoteInvoiceId" TEXT,
ADD COLUMN     "inspectedAt" TIMESTAMP(3),
ADD COLUMN     "inspectedByName" TEXT,
ADD COLUMN     "qcNotes" TEXT,
ADD COLUMN     "qcStatus" TEXT NOT NULL DEFAULT 'PENDING_QC',
ADD COLUMN     "refundJournalEntryId" TEXT,
ADD COLUMN     "replacementRequestId" TEXT,
ADD COLUMN     "restockBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "restockJournalEntryId" TEXT,
ADD COLUMN     "scrapBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "settlementStatus" TEXT NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "treasuryAccountId" TEXT,
ADD COLUMN     "warehouseId" TEXT;

-- AlterTable
ALTER TABLE "GoodsReceipt" ADD COLUMN     "postedAt" TIMESTAMP(3),
ADD COLUMN     "qualityStatus" TEXT NOT NULL DEFAULT 'PASSED',
ADD COLUMN     "receivedById" TEXT,
ADD COLUMN     "receivedByName" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'grn_posted',
ADD COLUMN     "tenantSlug" TEXT NOT NULL DEFAULT 'default';

-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN     "expectedDate" TEXT,
ADD COLUMN     "sentAt" TIMESTAMP(3),
ADD COLUMN     "tenantSlug" TEXT NOT NULL DEFAULT 'default',
ADD COLUMN     "warehouseId" TEXT,
ADD COLUMN     "workflowStatus" TEXT NOT NULL DEFAULT 'po_draft';

-- AlterTable
ALTER TABLE "PurchaseOrderItem" ADD COLUMN     "itemId" TEXT,
ADD COLUMN     "multiplierToBase" DECIMAL(65,30) NOT NULL DEFAULT 1,
ADD COLUMN     "orderedBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "receivedBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "unitCode" TEXT,
ADD COLUMN     "variantId" TEXT;

-- AlterTable
ALTER TABLE "Vendor" ADD COLUMN     "tenantSlug" TEXT NOT NULL DEFAULT 'default';

-- CreateTable
CREATE TABLE "CommercialOutboundOrder" (
    "id" TEXT NOT NULL,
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
    "pickedAt" TIMESTAMP(3),
    "packedByName" TEXT,
    "stagedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommercialOutboundOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommercialDispatchTrip" (
    "id" TEXT NOT NULL,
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
    "plannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "departedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommercialDispatchTrip_pkey" PRIMARY KEY ("id")
);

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
CREATE INDEX "GoodsReceipt_tenantSlug_status_createdAt_idx" ON "GoodsReceipt"("tenantSlug", "status", "createdAt");

-- CreateIndex
CREATE INDEX "PurchaseOrder_tenantSlug_workflowStatus_createdAt_idx" ON "PurchaseOrder"("tenantSlug", "workflowStatus", "createdAt");

-- CreateIndex
CREATE INDEX "Vendor_tenantSlug_isActive_idx" ON "Vendor"("tenantSlug", "isActive");


-- Backfill Phase 4 PurchaseOrder workflowStatus idempotently
UPDATE "PurchaseOrder" SET "workflowStatus" = CASE
  WHEN "status" IN ('APPROVED','POSTED','PAID') THEN 'grn_posted'
  WHEN "status" = 'VOIDED' THEN 'cancelled'
  ELSE 'po_draft' END
WHERE "workflowStatus" = 'po_draft';
