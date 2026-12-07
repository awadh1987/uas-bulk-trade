-- Phase A: Total White-Label & Custom Branding on EnterpriseProfile
-- Purely additive migration (safe across public and any existing tenant_* schemas).

ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "faviconUrl" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "whiteLabelEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandDisplayNameAr" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandDisplayNameEn" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandShortMark" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "primaryColor" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "accentColor" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "surfaceThemeDefault" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "logoLightUrl" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "logoDarkUrl" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginBannerUrl" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginHeadlineAr" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginHeadlineEn" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginSubtitleAr" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginSubtitleEn" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "footerCopyrightAr" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "footerCopyrightEn" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "documentFooterNoteAr" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "documentFooterNoteEn" TEXT;

-- Also sync any existing schema-isolated tenant_* schemas inside the database
DO $$
DECLARE
  sch TEXT;
BEGIN
  FOR sch IN
    SELECT table_schema
    FROM information_schema.tables
    WHERE table_name = 'EnterpriseProfile'
      AND table_schema LIKE 'tenant_%'
  LOOP
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "faviconUrl" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "whiteLabelEnabled" BOOLEAN NOT NULL DEFAULT false', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandDisplayNameAr" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandDisplayNameEn" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandShortMark" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "primaryColor" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "accentColor" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "surfaceThemeDefault" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "logoLightUrl" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "logoDarkUrl" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginBannerUrl" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginHeadlineAr" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginHeadlineEn" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginSubtitleAr" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "loginSubtitleEn" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "footerCopyrightAr" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "footerCopyrightEn" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "documentFooterNoteAr" TEXT', sch);
    EXECUTE format('ALTER TABLE %I."EnterpriseProfile" ADD COLUMN IF NOT EXISTS "documentFooterNoteEn" TEXT', sch);
  END LOOP;
END $$;
