-- Enterprise Expansion Phase E: External WhatsApp Gateway & Commercial Client Portal Upgrades
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "pricingTier" TEXT NOT NULL DEFAULT 'WHOLESALE';

ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "tenantSlug" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "direction" TEXT NOT NULL DEFAULT 'OUTBOUND';
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "externalMessageId" TEXT;
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "retryCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "lastError" TEXT;
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMP(3);
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "readAt" TIMESTAMP(3);
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "mediaUrl" TEXT;
ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN IF NOT EXISTS "metadataJson" TEXT NOT NULL DEFAULT '{}';

CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_idempotencyKey_key" ON "WhatsAppOutboxMessage"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_tenantSlug_status_createdAt_idx" ON "WhatsAppOutboxMessage"("tenantSlug", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_tenantSlug_direction_createdAt_idx" ON "WhatsAppOutboxMessage"("tenantSlug", "direction", "createdAt");
CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_externalMessageId_idx" ON "WhatsAppOutboxMessage"("externalMessageId");
