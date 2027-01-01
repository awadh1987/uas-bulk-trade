-- DropForeignKey
ALTER TABLE "AdjustmentEntry" DROP CONSTRAINT IF EXISTS "AdjustmentEntry_harvestCycleId_fkey";

-- DropForeignKey
ALTER TABLE "AdjustmentEntry" DROP CONSTRAINT IF EXISTS "AdjustmentEntry_projectId_fkey";

-- DropForeignKey
ALTER TABLE "HarvestCycle" DROP CONSTRAINT IF EXISTS "HarvestCycle_projectId_fkey";

-- DropForeignKey
ALTER TABLE "HarvestInventoryBatch" DROP CONSTRAINT IF EXISTS "HarvestInventoryBatch_harvestCycleId_fkey";

-- DropForeignKey
ALTER TABLE "HarvestInventoryBatch" DROP CONSTRAINT IF EXISTS "HarvestInventoryBatch_projectId_fkey";

-- DropForeignKey
ALTER TABLE "HarvestInventoryBatch" DROP CONSTRAINT IF EXISTS "HarvestInventoryBatch_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "InventoryLot" DROP CONSTRAINT IF EXISTS "InventoryLot_harvestCycleId_fkey";

-- DropForeignKey
ALTER TABLE "InventoryLot" DROP CONSTRAINT IF EXISTS "InventoryLot_projectId_fkey";

-- DropForeignKey
ALTER TABLE "JournalEntry" DROP CONSTRAINT IF EXISTS "JournalEntry_projectId_fkey";

-- DropForeignKey
ALTER TABLE "JournalEntry" DROP CONSTRAINT IF EXISTS "JournalEntry_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "JournalEntryLine" DROP CONSTRAINT IF EXISTS "JournalEntryLine_harvestCycleId_fkey";

-- DropForeignKey
ALTER TABLE "JournalEntryLine" DROP CONSTRAINT IF EXISTS "JournalEntryLine_projectId_fkey";

-- DropForeignKey
ALTER TABLE "JournalEntryLine" DROP CONSTRAINT IF EXISTS "JournalEntryLine_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "OperatingExpense" DROP CONSTRAINT IF EXISTS "OperatingExpense_harvestCycleId_fkey";

-- DropForeignKey
ALTER TABLE "OperatingExpense" DROP CONSTRAINT IF EXISTS "OperatingExpense_projectId_fkey";

-- DropForeignKey
ALTER TABLE "OperatingExpense" DROP CONSTRAINT IF EXISTS "OperatingExpense_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "PaymentVoucher" DROP CONSTRAINT IF EXISTS "PaymentVoucher_acquisitionCycleId_fkey";

-- DropForeignKey
ALTER TABLE "PaymentVoucher" DROP CONSTRAINT IF EXISTS "PaymentVoucher_projectId_fkey";

-- DropForeignKey
ALTER TABLE "PaymentVoucher" DROP CONSTRAINT IF EXISTS "PaymentVoucher_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "Project" DROP CONSTRAINT IF EXISTS "Project_costCenterId_fkey";

-- DropForeignKey
ALTER TABLE "Project" DROP CONSTRAINT IF EXISTS "Project_glAccountId_fkey";

-- DropForeignKey
ALTER TABLE "Project" DROP CONSTRAINT IF EXISTS "Project_parentProjectId_fkey";

-- DropForeignKey
ALTER TABLE "Project" DROP CONSTRAINT IF EXISTS "Project_vendorId_fkey";

-- DropForeignKey
ALTER TABLE "ProjectAcquisitionCycle" DROP CONSTRAINT IF EXISTS "ProjectAcquisitionCycle_projectId_fkey";

-- DropForeignKey
ALTER TABLE "PurchaseOrder" DROP CONSTRAINT IF EXISTS "PurchaseOrder_acquisitionCycleId_fkey";

-- DropForeignKey
ALTER TABLE "PurchaseOrder" DROP CONSTRAINT IF EXISTS "PurchaseOrder_projectId_fkey";

-- DropForeignKey
ALTER TABLE "PurchaseOrder" DROP CONSTRAINT IF EXISTS "PurchaseOrder_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "ReceiptVoucher" DROP CONSTRAINT IF EXISTS "ReceiptVoucher_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "SaleTransaction" DROP CONSTRAINT IF EXISTS "SaleTransaction_harvestCycleId_fkey";

-- DropForeignKey
ALTER TABLE "SaleTransaction" DROP CONSTRAINT IF EXISTS "SaleTransaction_projectId_fkey";

-- DropForeignKey
ALTER TABLE "SaleTransaction" DROP CONSTRAINT IF EXISTS "SaleTransaction_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "SalesInvoice" DROP CONSTRAINT IF EXISTS "SalesInvoice_harvestCycleId_fkey";

-- DropForeignKey
ALTER TABLE "SalesInvoice" DROP CONSTRAINT IF EXISTS "SalesInvoice_projectId_fkey";

-- DropForeignKey
ALTER TABLE "SalesInvoice" DROP CONSTRAINT IF EXISTS "SalesInvoice_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "SubProject" DROP CONSTRAINT IF EXISTS "SubProject_projectId_fkey";

-- DropForeignKey
ALTER TABLE "SubProject" DROP CONSTRAINT IF EXISTS "SubProject_vendorId_fkey";

-- DropForeignKey
ALTER TABLE "VendorBill" DROP CONSTRAINT IF EXISTS "VendorBill_acquisitionCycleId_fkey";

-- DropForeignKey
ALTER TABLE "VendorBill" DROP CONSTRAINT IF EXISTS "VendorBill_projectId_fkey";

-- DropForeignKey
ALTER TABLE "VendorBill" DROP CONSTRAINT IF EXISTS "VendorBill_subProjectId_fkey";

-- DropForeignKey
ALTER TABLE "WorkerWageEntry" DROP CONSTRAINT IF EXISTS "WorkerWageEntry_harvestCycleId_fkey";

-- DropForeignKey
ALTER TABLE "WorkerWageEntry" DROP CONSTRAINT IF EXISTS "WorkerWageEntry_projectId_fkey";

-- DropForeignKey
ALTER TABLE "WorkerWageEntry" DROP CONSTRAINT IF EXISTS "WorkerWageEntry_subProjectId_fkey";

-- DropIndex
DROP INDEX IF EXISTS "BudgetLine_budgetId_accountId_costCenterId_projectId_month_key";

-- AlterTable
ALTER TABLE "AdjustmentEntry" DROP COLUMN IF EXISTS "harvestCycleId",
DROP COLUMN IF EXISTS "projectId";

-- AlterTable
ALTER TABLE "BudgetLine" DROP COLUMN IF EXISTS "projectId";

-- AlterTable
ALTER TABLE "ClientGoodsRequest" DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "FixedAsset" DROP COLUMN IF EXISTS "projectId";

-- AlterTable
ALTER TABLE "InventoryLot" DROP COLUMN IF EXISTS "harvestCycleId",
DROP COLUMN IF EXISTS "projectId";

-- AlterTable
ALTER TABLE "JournalEntry" DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "JournalEntryLine" DROP COLUMN IF EXISTS "harvestCycleId",
DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "OperatingExpense" DROP COLUMN IF EXISTS "harvestCycleId",
DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "PaymentVoucher" DROP COLUMN IF EXISTS "acquisitionCycleId",
DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "PettyCashVoucher" DROP COLUMN IF EXISTS "projectId";

-- AlterTable
ALTER TABLE "PortalCatalogBoardItem" DROP COLUMN IF EXISTS "projectId";

-- AlterTable
ALTER TABLE "PosShift" DROP COLUMN IF EXISTS "projectId";

-- AlterTable
ALTER TABLE "PurchaseOrder" DROP COLUMN IF EXISTS "acquisitionCycleId",
DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "ReceiptVoucher" DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "SaleTransaction" DROP COLUMN IF EXISTS "harvestCycleId",
DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "SalesInvoice" DROP COLUMN IF EXISTS "harvestCycleId",
DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "VendorBill" DROP COLUMN IF EXISTS "acquisitionCycleId",
DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- AlterTable
ALTER TABLE "WorkerWageEntry" DROP COLUMN IF EXISTS "harvestCycleId",
DROP COLUMN IF EXISTS "projectId",
DROP COLUMN IF EXISTS "subProjectId";

-- DropTable
DROP TABLE IF EXISTS "HarvestCycle" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "HarvestInventoryBatch" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "Project" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "ProjectAcquisitionCycle" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "SubProject" CASCADE;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "BudgetLine_budgetId_accountId_costCenterId_month_key" ON "BudgetLine"("budgetId", "accountId", "costCenterId", "month");

