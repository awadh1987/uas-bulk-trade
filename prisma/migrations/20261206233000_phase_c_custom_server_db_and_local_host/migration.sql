-- Phase C: Custom Server Database & Local DB Host (BYO-DB)
-- Purely additive migration (safe across public and any existing tenant_* schemas).

ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "localDbHost" TEXT;

CREATE TABLE IF NOT EXISTS "TenantDatabaseConfig" (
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
  "lastTestedAt" TIMESTAMP(3),
  "lastHealthAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "TenantDatabaseConfig_tenantSlug_key" ON "TenantDatabaseConfig"("tenantSlug");
CREATE INDEX IF NOT EXISTS "TenantDatabaseConfig_dbMode_connectionStatus_idx" ON "TenantDatabaseConfig"("dbMode", "connectionStatus");

DO $$
DECLARE
  sch TEXT;
BEGIN
  FOR sch IN
    SELECT schema_name
    FROM information_schema.schemata
    WHERE schema_name LIKE 'tenant_%'
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = sch AND table_name = 'tenants'
    ) THEN
      EXECUTE format('ALTER TABLE %I."tenants" ADD COLUMN IF NOT EXISTS "localDbHost" TEXT', sch);
    END IF;
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I."TenantDatabaseConfig" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantSlug" TEXT NOT NULL,
        "dbMode" TEXT NOT NULL DEFAULT ''DEDICATED_DB'',
        "localDbHost" TEXT,
        "host" TEXT,
        "port" INTEGER NOT NULL DEFAULT 5432,
        "database" TEXT,
        "username" TEXT,
        "sslMode" TEXT NOT NULL DEFAULT ''require'',
        "encryptedCredentials" TEXT,
        "connectionStatus" TEXT NOT NULL DEFAULT ''UNCONFIGURED'',
        "lastTestedAt" TIMESTAMP(3),
        "lastHealthAt" TIMESTAMP(3),
        "lastError" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )',
      sch
    );
    EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS "TenantDatabaseConfig_tenantSlug_key" ON %I."TenantDatabaseConfig"("tenantSlug")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TenantDatabaseConfig_dbMode_connectionStatus_idx" ON %I."TenantDatabaseConfig"("dbMode", "connectionStatus")', sch);
  END LOOP;
END $$;
