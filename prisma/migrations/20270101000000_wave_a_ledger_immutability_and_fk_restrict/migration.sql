-- Post-Audit Wave A: Posted JournalEntry Immutability Triggers & Core Financial FK Protection
-- Addresses CRIT-02 and HIGH-04.
-- Strictly idempotent and preserves all existing data; handles both *_fkey and *_fkey_public constraint names.

-- 1. Replace ON DELETE CASCADE foreign keys on core financial & inventory ledger tables
DO $$
DECLARE
  rec RECORD;
  new_action TEXT;
  fk_row RECORD;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('JournalEntryLine',          'journalEntryId',  'JournalEntry',        'RESTRICT'),
      ('GoodsReceipt',              'purchaseOrderId', 'PurchaseOrder',       'RESTRICT'),
      ('InventoryLot',              'projectId',       'Project',             'SET NULL'),
      ('OperatingExpense',          'projectId',       'Project',             'RESTRICT'),
      ('WorkerWageEntry',           'workerId',        'Worker',              'RESTRICT'),
      ('WorkerWageEntry',           'projectId',       'Project',             'RESTRICT'),
      ('SaleTransaction',           'customerId',      'Customer',            'RESTRICT'),
      ('StockBalance',              'itemId',          'InventoryItem',       'RESTRICT'),
      ('StockBalance',              'warehouseId',     'Warehouse',           'RESTRICT'),
      ('VariantStockBalance',       'itemId',          'InventoryItem',       'RESTRICT'),
      ('VariantStockBalance',       'warehouseId',     'Warehouse',           'RESTRICT'),
      ('StockMovement',             'itemId',          'InventoryItem',       'RESTRICT'),
      ('ClientPaymentReceipt',      'clientAccountId', 'ClientPortalAccount', 'RESTRICT'),
      ('FixedAssetDepreciation',    'assetId',         'FixedAsset',          'RESTRICT'),
      ('LandedCostAllocationLine',  'allocationId',    'LandedCostAllocation','RESTRICT'),
      ('PosShiftTransaction',       'shiftId',         'PosShift',            'RESTRICT'),
      ('PayrollSlip',               'payrollRunId',    'PayrollRun',          'RESTRICT')
    ) AS t(child_tbl, fk_col, parent_tbl, target_action)
  LOOP
    IF to_regclass('public.' || quote_ident(rec.child_tbl)) IS NULL
       OR to_regclass('public.' || quote_ident(rec.parent_tbl)) IS NULL THEN
      CONTINUE;
    END IF;

    new_action := rec.target_action;

    FOR fk_row IN
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attnum = ANY(c.conkey) AND a.attrelid = c.conrelid
      WHERE c.contype = 'f'
        AND c.conrelid = to_regclass('public.' || quote_ident(rec.child_tbl))
        AND a.attname = rec.fk_col
        AND c.confdeltype = 'c'
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', rec.child_tbl, fk_row.conname);
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I("id") ON DELETE %s ON UPDATE CASCADE',
        rec.child_tbl,
        fk_row.conname,
        rec.fk_col,
        rec.parent_tbl,
        new_action
      );
    END LOOP;
  END LOOP;
END $$;

-- 2. Harden deferred posted journal balance trigger to check both debitBase/creditBase and baseDebit/baseCredit
CREATE OR REPLACE FUNCTION uas_fn_enforce_posted_journal_balance()
RETURNS TRIGGER AS $$
DECLARE
  v_je_id TEXT;
  v_status TEXT;
  v_line_count INT;
  v_diff NUMERIC;
  v_base_diff NUMERIC;
BEGIN
  IF TG_TABLE_NAME = 'JournalEntry' THEN
    v_je_id := NEW."id";
  ELSE
    v_je_id := COALESCE(NEW."journalEntryId", OLD."journalEntryId");
  END IF;

  IF v_je_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT "status" INTO v_status FROM "JournalEntry" WHERE "id" = v_je_id;
  IF v_status IS NULL OR v_status <> 'POSTED' THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*),
         COALESCE(ABS(SUM("debitBase") - SUM("creditBase")), 0),
         COALESCE(ABS(SUM("baseDebit") - SUM("baseCredit")), 0)
  INTO v_line_count, v_diff, v_base_diff
  FROM "JournalEntryLine"
  WHERE "journalEntryId" = v_je_id;

  IF v_line_count < 2 THEN
    RAISE EXCEPTION 'DB_INTEGRITY_VIOLATION: POSTED JournalEntry % must have at least 2 lines (found %)', v_je_id, v_line_count;
  END IF;

  IF v_diff > 0.005 OR v_base_diff > 0.005 THEN
    RAISE EXCEPTION 'DB_INTEGRITY_VIOLATION: POSTED JournalEntry % is unbalanced (debitBase diff=%, baseDebit diff=%)', v_je_id, v_diff, v_base_diff;
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- 3. BEFORE UPDATE OR DELETE trigger on JournalEntry protecting POSTED entries
CREATE OR REPLACE FUNCTION uas_fn_prevent_posted_journal_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'POSTED' THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot DELETE POSTED JournalEntry %. Reverse it instead.', OLD."id";
    END IF;
    RETURN OLD;
  END IF;

  -- TG_OP = 'UPDATE'
  IF OLD."status" = 'POSTED' THEN
    -- Block status downgrades; allow only staying POSTED or transitioning POSTED -> REVERSED
    IF NEW."status" IS DISTINCT FROM OLD."status" AND NEW."status" <> 'REVERSED' THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot change POSTED JournalEntry % status from POSTED to %', OLD."id", NEW."status";
    END IF;

    -- Block mutation of immutable posted identity/financial attributes
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."entryNumber" IS DISTINCT FROM OLD."entryNumber"
       OR NEW."date" IS DISTINCT FROM OLD."date"
       OR NEW."sourceType" IS DISTINCT FROM OLD."sourceType"
       OR NEW."entryType" IS DISTINCT FROM OLD."entryType"
       OR NEW."fiscalYearId" IS DISTINCT FROM OLD."fiscalYearId"
       OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
       OR NEW."subProjectId" IS DISTINCT FROM OLD."subProjectId"
       OR NEW."createdById" IS DISTINCT FROM OLD."createdById" THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot mutate posted header fields on POSTED JournalEntry %', OLD."id";
    END IF;

    -- Allow NULL -> doc.id backfill on sourceId immediately after creation, but block altering an existing non-null sourceId
    IF OLD."sourceId" IS NOT NULL AND NEW."sourceId" IS DISTINCT FROM OLD."sourceId" THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot alter sourceId on POSTED JournalEntry %', OLD."id";
    END IF;

    -- Allow one-way reversal flags (false -> true, NULL -> reversalId), never un-reversing
    IF OLD."isReversed" = TRUE AND NEW."isReversed" IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot clear isReversed flag on POSTED JournalEntry %', OLD."id";
    END IF;

    IF OLD."reversedByEntryId" IS NOT NULL AND NEW."reversedByEntryId" IS DISTINCT FROM OLD."reversedByEntryId" THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot overwrite reversedByEntryId on POSTED JournalEntry %', OLD."id";
    END IF;

    IF OLD."autoReversedByEntryId" IS NOT NULL AND NEW."autoReversedByEntryId" IS DISTINCT FROM OLD."autoReversedByEntryId" THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot overwrite autoReversedByEntryId on POSTED JournalEntry %', OLD."id";
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF to_regclass('public."JournalEntry"') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS "uas_prevent_posted_journal_mutation" ON "JournalEntry";
    CREATE TRIGGER "uas_prevent_posted_journal_mutation"
      BEFORE UPDATE OR DELETE ON "JournalEntry"
      FOR EACH ROW
      EXECUTE FUNCTION uas_fn_prevent_posted_journal_mutation();
  END IF;
END $$;

-- 4. BEFORE UPDATE OR DELETE trigger on JournalEntryLine protecting lines of POSTED entries
-- (Note: INSERT is intentionally NOT blocked here because Prisma inserts the POSTED header before its lines;
--  the deferred constraint trigger validates line count and balance at COMMIT.)
CREATE OR REPLACE FUNCTION uas_fn_prevent_posted_journal_line_mutation()
RETURNS TRIGGER AS $$
DECLARE
  v_parent_status TEXT;
BEGIN
  SELECT "status" INTO v_parent_status
  FROM "JournalEntry"
  WHERE "id" = OLD."journalEntryId";

  IF v_parent_status = 'POSTED' THEN
    RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot % JournalEntryLine % belonging to POSTED JournalEntry %', TG_OP, OLD."id", OLD."journalEntryId";
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF to_regclass('public."JournalEntryLine"') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS "uas_prevent_posted_journal_line_mutation" ON "JournalEntryLine";
    CREATE TRIGGER "uas_prevent_posted_journal_line_mutation"
      BEFORE UPDATE OR DELETE ON "JournalEntryLine"
      FOR EACH ROW
      EXECUTE FUNCTION uas_fn_prevent_posted_journal_line_mutation();
  END IF;
END $$;
