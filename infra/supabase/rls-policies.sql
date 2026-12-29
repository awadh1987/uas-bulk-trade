-- TYE-HIGH-009: Dynamic Multi-Tenant RLS Policy Template
-- NOTE: Live Trading-YE production uses DEDICATED_DB isolation (one PostgreSQL database per tenant),
-- NOT shared-table POOLED_RLS. This script is maintained strictly as defense-in-depth for any
-- future shared-DB / Supabase deployment. Do NOT run blindly against trading_ye_user table owner
-- without first separating migration-owner and non-owner app roles.

DO $$
DECLARE
  rec RECORD;
  has_tenant_slug BOOLEAN;
  has_tenant_id BOOLEAN;
BEGIN
  FOR rec IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename <> '_prisma_migrations'
    ORDER BY tablename
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', rec.tablename);

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = rec.tablename AND column_name = 'tenantSlug'
    ) INTO has_tenant_slug;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = rec.tablename AND column_name = 'tenantId'
    ) INTO has_tenant_id;

    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON public.%I;', rec.tablename);

    IF has_tenant_slug THEN
      EXECUTE format(
        'CREATE POLICY tenant_isolation_policy ON public.%I USING ("tenantSlug" = current_setting(''app.current_tenant_slug'', true) OR current_setting(''app.bypass_rls'', true) = ''on'');',
        rec.tablename
      );
    ELSIF has_tenant_id THEN
      EXECUTE format(
        'CREATE POLICY tenant_isolation_policy ON public.%I USING ("tenantId" = current_setting(''app.current_tenant_id'', true) OR current_setting(''app.bypass_rls'', true) = ''on'');',
        rec.tablename
      );
    ELSE
      -- Dedicated-DB tables without tenant discriminator default to explicit session opt-in
      EXECUTE format(
        'CREATE POLICY tenant_isolation_policy ON public.%I USING (current_setting(''app.current_db_scoped'', true) = ''on'' OR current_setting(''app.bypass_rls'', true) = ''on'');',
        rec.tablename
      );
    END IF;
  END LOOP;
END $$;
