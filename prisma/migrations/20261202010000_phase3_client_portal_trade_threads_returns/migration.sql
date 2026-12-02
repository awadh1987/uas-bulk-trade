-- AlterTable
ALTER TABLE "ClientGoodsRequest" ADD COLUMN     "deliveredAt" TIMESTAMP(3),
ADD COLUMN     "deliveryAddress" TEXT,
ADD COLUMN     "dispatchedAt" TIMESTAMP(3),
ADD COLUMN     "fulfillmentPreference" TEXT NOT NULL DEFAULT 'branch_pickup',
ADD COLUMN     "lifecycleStatus" TEXT NOT NULL DEFAULT 'submitted',
ADD COLUMN     "podConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "podConfirmedByName" TEXT,
ADD COLUMN     "podNotes" TEXT,
ADD COLUMN     "podOutcome" TEXT,
ADD COLUMN     "requestedDeliveryDate" TEXT,
ADD COLUMN     "submittedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN     "appliedOfferId" TEXT,
ADD COLUMN     "baseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "bonusQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "deliveredQty" DECIMAL(65,30),
ADD COLUMN     "discountTotal" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "multiplierToBase" DECIMAL(65,30) NOT NULL DEFAULT 1,
ADD COLUMN     "optionValuesJson" TEXT NOT NULL DEFAULT '{}',
ADD COLUMN     "variantId" TEXT;

-- CreateTable
CREATE TABLE "ClientPortalThreadMessage" (
    "id" TEXT NOT NULL,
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
    "offerRespondedAt" TIMESTAMP(3),
    "readByClientAt" TIMESTAMP(3),
    "readByStaffAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientPortalThreadMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientReturnRequest" (
    "id" TEXT NOT NULL,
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
    "totalRequested" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "attachmentsJson" TEXT NOT NULL DEFAULT '[]',
    "staffNotes" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientReturnRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientPortalThreadMessage_tenantSlug_clientAccountId_create_idx" ON "ClientPortalThreadMessage"("tenantSlug", "clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPortalThreadMessage_tenantSlug_requestId_createdAt_idx" ON "ClientPortalThreadMessage"("tenantSlug", "requestId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientPortalThreadMessage_tenantSlug_returnRequestId_create_idx" ON "ClientPortalThreadMessage"("tenantSlug", "returnRequestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClientReturnRequest_returnNumber_key" ON "ClientReturnRequest"("returnNumber");

-- CreateIndex
CREATE INDEX "ClientReturnRequest_tenantSlug_clientAccountId_createdAt_idx" ON "ClientReturnRequest"("tenantSlug", "clientAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientReturnRequest_tenantSlug_requestId_idx" ON "ClientReturnRequest"("tenantSlug", "requestId");

-- CreateIndex
CREATE INDEX "ClientReturnRequest_tenantSlug_status_createdAt_idx" ON "ClientReturnRequest"("tenantSlug", "status", "createdAt");


-- Backfill Phase 3 client lifecycle + line base quantities idempotently
UPDATE "ClientGoodsRequest" SET "lifecycleStatus" = CASE
  WHEN "status" IN ('CANCELLED','REJECTED') THEN 'cancelled'
  WHEN "status" = 'COMPLETED' THEN 'delivered'
  WHEN "status" = 'READY_FOR_PICKUP' THEN 'outbound_picking'
  WHEN "status" = 'CONFIRMED' THEN 'confirmed'
  WHEN "status" = 'RETURNED_TO_CLIENT' THEN 'under_review'
  ELSE 'submitted' END
WHERE "lifecycleStatus" = 'submitted';

UPDATE "ClientGoodsRequestLine" SET "baseQty" = "requestedQty" * "multiplierToBase" WHERE "baseQty" = 0;
