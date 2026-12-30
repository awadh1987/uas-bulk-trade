-- Phase M2: Tenant-to-Tenant (B2B) Marketplace Linkage Fields
-- Purely additive and idempotent across all PostgreSQL tenant databases.

ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "linkedTenantSlug" TEXT;
CREATE INDEX IF NOT EXISTS "Vendor_tenantSlug_linkedTenantSlug_idx"
  ON "Vendor"("tenantSlug", "linkedTenantSlug");

ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "sourceTenantSlug" TEXT;
ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "linkedClientRequestId" TEXT;
ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "b2bStatus" TEXT;
CREATE INDEX IF NOT EXISTS "PurchaseOrder_tenantSlug_sourceTenantSlug_idx"
  ON "PurchaseOrder"("tenantSlug", "sourceTenantSlug");

ALTER TABLE "ClientGoodsRequest" ADD COLUMN IF NOT EXISTS "buyerTenantSlug" TEXT;
ALTER TABLE "ClientGoodsRequest" ADD COLUMN IF NOT EXISTS "buyerPurchaseOrderId" TEXT;
CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_tenantSlug_buyerTenantSlug_idx"
  ON "ClientGoodsRequest"("tenantSlug", "buyerTenantSlug");
