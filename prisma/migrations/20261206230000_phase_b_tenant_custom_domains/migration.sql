-- Phase B: Custom Domain Hosting (TenantCustomDomain)
-- Purely additive migration (safe across public and any existing tenant_* schemas).

CREATE TABLE IF NOT EXISTS "TenantCustomDomain" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tenantSlug" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "verificationToken" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING_DNS',
  "sslStatus" TEXT NOT NULL DEFAULT 'PENDING',
  "isPrimary" BOOLEAN NOT NULL DEFAULT false,
  "lastCheckedAt" TIMESTAMP(3),
  "verifiedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "TenantCustomDomain_domain_key" ON "TenantCustomDomain"("domain");
CREATE INDEX IF NOT EXISTS "TenantCustomDomain_tenantSlug_status_idx" ON "TenantCustomDomain"("tenantSlug", "status");
CREATE INDEX IF NOT EXISTS "TenantCustomDomain_status_updatedAt_idx" ON "TenantCustomDomain"("status", "updatedAt");

DO $$
DECLARE
  sch TEXT;
BEGIN
  FOR sch IN
    SELECT schema_name
    FROM information_schema.schemata
    WHERE schema_name LIKE 'tenant_%'
  LOOP
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I."TenantCustomDomain" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantSlug" TEXT NOT NULL,
        "domain" TEXT NOT NULL,
        "verificationToken" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT ''PENDING_DNS'',
        "sslStatus" TEXT NOT NULL DEFAULT ''PENDING'',
        "isPrimary" BOOLEAN NOT NULL DEFAULT false,
        "lastCheckedAt" TIMESTAMP(3),
        "verifiedAt" TIMESTAMP(3),
        "lastError" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )',
      sch
    );
    EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS "TenantCustomDomain_domain_key" ON %I."TenantCustomDomain"("domain")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TenantCustomDomain_tenantSlug_status_idx" ON %I."TenantCustomDomain"("tenantSlug", "status")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TenantCustomDomain_status_updatedAt_idx" ON %I."TenantCustomDomain"("status", "updatedAt")', sch);
  END LOOP;
END $$;
