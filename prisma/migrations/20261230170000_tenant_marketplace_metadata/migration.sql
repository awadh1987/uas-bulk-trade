-- Phase M1: Open Marketplace Hub metadata on central tenants registry (`public.tenants`)
-- Purely additive and idempotent across all PostgreSQL tenant databases.

ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "showOnHomepage" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sector" TEXT;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "logoUrl" TEXT;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "brandColor" TEXT;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "taglineAr" TEXT;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "taglineEn" TEXT;
