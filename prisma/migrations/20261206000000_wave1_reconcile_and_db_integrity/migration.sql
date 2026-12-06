-- Wave 1: Reconcile 41 schema drift columns, IdempotencyRecord.requestHash,
-- missing indexes, missing foreign keys, JournalEntryLine CHECK constraints,
-- deferred POSTED JournalEntry balance trigger, and ImmutableAuditLog append-only trigger.

-- 1. Reconcile GoodsReceipt (13 columns)
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "orderedTotalQty" DECIMAL(65,30) NOT NULL DEFAULT 0;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "receivedTotalQty" DECIMAL(65,30) NOT NULL DEFAULT 0;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "invoicedTotalQty" DECIMAL(65,30) NOT NULL DEFAULT 0;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "qtyVariance" DECIMAL(65,30) NOT NULL DEFAULT 0;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "deliveryNoteRef" TEXT;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "shipmentRef" TEXT;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "grossWeightKg" DECIMAL(65,30);
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "volumeCbm" DECIMAL(65,30);
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "palletCount" INTEGER;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "cartonCount" INTEGER;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "whZone" TEXT;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;
ALTER TABLE "GoodsReceipt" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;

-- 2. Reconcile InventoryLot (8 columns + index)
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "batchCode" TEXT;
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "supplierBatchCode" TEXT;
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "manufacturedAt" TEXT;
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "expiresAt" TEXT;
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "whZone" TEXT;
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "shipmentRef" TEXT;
CREATE INDEX IF NOT EXISTS "InventoryLot_itemId_warehouseId_expiresAt_idx" ON "InventoryLot"("itemId", "warehouseId", "expiresAt");

-- 3. Reconcile InventoryItem (4 columns)
ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "whZone" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;

-- 4. Reconcile StockBalance (3 columns)
ALTER TABLE "StockBalance" ADD COLUMN IF NOT EXISTS "whZone" TEXT;
ALTER TABLE "StockBalance" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;
ALTER TABLE "StockBalance" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;

-- 5. Reconcile StockMovement (10 columns)
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "batchCode" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "expiresAt" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "whZone" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "zoneLocation" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "zoneBin" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "shipmentRef" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "deliveryNoteRef" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "orderedQty" DECIMAL(65,30);
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "receivedQty" DECIMAL(65,30);
ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "qtyVariance" DECIMAL(65,30);

-- 6. Reconcile ClientGoodsRequestLine & PortalCatalogBoardItem (2 columns)
ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN IF NOT EXISTS "referenceImageUrl" TEXT;
ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;

-- 7. IdempotencyRecord payload hash
ALTER TABLE "IdempotencyRecord" ADD COLUMN IF NOT EXISTS "requestHash" TEXT;

-- 8. Missing GL & Audit Performance Indexes
CREATE INDEX IF NOT EXISTS "JournalEntry_date_status_idx" ON "JournalEntry"("date", "status");
CREATE INDEX IF NOT EXISTS "JournalEntry_sourceType_sourceId_idx" ON "JournalEntry"("sourceType", "sourceId");
CREATE INDEX IF NOT EXISTS "JournalEntry_fiscalYearId_idx" ON "JournalEntry"("fiscalYearId");
CREATE INDEX IF NOT EXISTS "JournalEntryLine_journalEntryId_idx" ON "JournalEntryLine"("journalEntryId");
CREATE INDEX IF NOT EXISTS "JournalEntryLine_accountId_idx" ON "JournalEntryLine"("accountId");
CREATE INDEX IF NOT EXISTS "JournalEntryLine_costCenterId_idx" ON "JournalEntryLine"("costCenterId");
CREATE INDEX IF NOT EXISTS "AuditLog_timestamp_idx" ON "AuditLog"("timestamp");
CREATE INDEX IF NOT EXISTS "AuditLog_userId_idx" ON "AuditLog"("userId");
CREATE INDEX IF NOT EXISTS "AuditLog_entity_entityId_idx" ON "AuditLog"("entity", "entityId");
CREATE INDEX IF NOT EXISTS "ImmutableAuditLog_createdAt_idx" ON "ImmutableAuditLog"("createdAt");
CREATE INDEX IF NOT EXISTS "ImmutableAuditLog_actionType_idx" ON "ImmutableAuditLog"("actionType");

-- 9. JournalEntryLine CHECK Constraints (PostgreSQL)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_jel_non_negative_amounts' AND conrelid = '"JournalEntryLine"'::regclass) THEN
    ALTER TABLE "JournalEntryLine" ADD CONSTRAINT "chk_jel_non_negative_amounts"
      CHECK (
        "debit" >= 0 AND "credit" >= 0 AND
        "debitBase" >= 0 AND "creditBase" >= 0 AND
        "baseDebit" >= 0 AND "baseCredit" >= 0 AND
        "foreignDebit" >= 0 AND "foreignCredit" >= 0
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_jel_single_sided' AND conrelid = '"JournalEntryLine"'::regclass) THEN
    ALTER TABLE "JournalEntryLine" ADD CONSTRAINT "chk_jel_single_sided"
      CHECK (
        NOT ("debit" > 0 AND "credit" > 0) AND
        NOT ("debitBase" > 0 AND "creditBase" > 0) AND
        NOT ("baseDebit" > 0 AND "baseCredit" > 0)
      );
  END IF;
END $$;

-- 10. Missing Subledger -> JournalEntry & TreasuryAccount Foreign Keys
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorBill_journalEntryId_fkey') THEN
    ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_journalEntryId_fkey"
      FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SalesInvoice_journalEntryId_fkey') THEN
    ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_journalEntryId_fkey"
      FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PaymentVoucher_journalEntryId_fkey') THEN
    ALTER TABLE "PaymentVoucher" ADD CONSTRAINT "PaymentVoucher_journalEntryId_fkey"
      FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceiptVoucher_journalEntryId_fkey') THEN
    ALTER TABLE "ReceiptVoucher" ADD CONSTRAINT "ReceiptVoucher_journalEntryId_fkey"
      FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OperatingExpense_journalEntryId_fkey') THEN
    ALTER TABLE "OperatingExpense" ADD CONSTRAINT "OperatingExpense_journalEntryId_fkey"
      FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkerWageEntry_journalEntryId_fkey') THEN
    ALTER TABLE "WorkerWageEntry" ADD CONSTRAINT "WorkerWageEntry_journalEntryId_fkey"
      FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SaleTransaction_journalEntryId_fkey') THEN
    ALTER TABLE "SaleTransaction" ADD CONSTRAINT "SaleTransaction_journalEntryId_fkey"
      FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TreasuryTransaction_treasuryId_fkey') THEN
    ALTER TABLE "TreasuryTransaction" ADD CONSTRAINT "TreasuryTransaction_treasuryId_fkey"
      FOREIGN KEY ("treasuryId") REFERENCES "TreasuryAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- 11. Deferred Constraint Trigger: Every POSTED JournalEntry must have >= 2 lines and SUM(debitBase) == SUM(creditBase)
CREATE OR REPLACE FUNCTION uas_fn_enforce_posted_journal_balance()
RETURNS TRIGGER AS $$
DECLARE
  v_je_id TEXT;
  v_status TEXT;
  v_line_count INT;
  v_diff NUMERIC;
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

  SELECT COUNT(*), COALESCE(ABS(SUM("debitBase") - SUM("creditBase")), 0)
  INTO v_line_count, v_diff
  FROM "JournalEntryLine"
  WHERE "journalEntryId" = v_je_id;

  IF v_line_count < 2 THEN
    RAISE EXCEPTION 'DB_INTEGRITY_VIOLATION: POSTED JournalEntry % must have at least 2 lines (found %)', v_je_id, v_line_count;
  END IF;

  IF v_diff > 0.005 THEN
    RAISE EXCEPTION 'DB_INTEGRITY_VIOLATION: POSTED JournalEntry % is unbalanced by % base units', v_je_id, v_diff;
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "uas_enforce_posted_journal_balance_je" ON "JournalEntry";
CREATE CONSTRAINT TRIGGER "uas_enforce_posted_journal_balance_je"
  AFTER INSERT OR UPDATE OF "status" ON "JournalEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION uas_fn_enforce_posted_journal_balance();

DROP TRIGGER IF EXISTS "uas_enforce_posted_journal_balance_line" ON "JournalEntryLine";
CREATE CONSTRAINT TRIGGER "uas_enforce_posted_journal_balance_line"
  AFTER INSERT OR UPDATE OR DELETE ON "JournalEntryLine"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION uas_fn_enforce_posted_journal_balance();

-- 12. Append-Only Trigger on ImmutableAuditLog
CREATE OR REPLACE FUNCTION uas_fn_prevent_immutable_audit_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_AUDIT_LOG_VIOLATION: UPDATE or DELETE on ImmutableAuditLog is prohibited';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "uas_prevent_immutable_audit_mutation" ON "ImmutableAuditLog";
CREATE TRIGGER "uas_prevent_immutable_audit_mutation"
  BEFORE UPDATE OR DELETE ON "ImmutableAuditLog"
  FOR EACH ROW
  EXECUTE FUNCTION uas_fn_prevent_immutable_audit_mutation();
