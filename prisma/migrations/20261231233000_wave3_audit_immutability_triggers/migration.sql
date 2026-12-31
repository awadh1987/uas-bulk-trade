-- Wave 3 (M-28): Idempotent PostgreSQL append-only triggers on AuditLog and PlatformAuditLog
-- Mirrors uas_prevent_immutable_audit_mutation on ImmutableAuditLog.

CREATE OR REPLACE FUNCTION uas_fn_prevent_audit_log_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_LOG_IMMUTABLE_VIOLATION: UPDATE or DELETE on % is prohibited', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF to_regclass('public."AuditLog"') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS "uas_prevent_audit_log_mutation" ON "AuditLog"';
    EXECUTE 'CREATE TRIGGER "uas_prevent_audit_log_mutation" BEFORE UPDATE OR DELETE ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION uas_fn_prevent_audit_log_mutation()';
  END IF;
  IF to_regclass('public."PlatformAuditLog"') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS "uas_prevent_platform_audit_log_mutation" ON "PlatformAuditLog"';
    EXECUTE 'CREATE TRIGGER "uas_prevent_platform_audit_log_mutation" BEFORE UPDATE OR DELETE ON "PlatformAuditLog" FOR EACH ROW EXECUTE FUNCTION uas_fn_prevent_audit_log_mutation()';
  END IF;
END
$$;
