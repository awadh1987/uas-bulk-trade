-- Allow SalesInvoice and SaleTransaction without an active project for commercial/client-portal delivery invoicing
ALTER TABLE "SalesInvoice" ALTER COLUMN "projectId" DROP NOT NULL;
ALTER TABLE "SalesInvoice" DROP CONSTRAINT IF EXISTS "SalesInvoice_projectId_fkey";
ALTER TABLE "SalesInvoice" ADD CONSTRAINT "SalesInvoice_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SaleTransaction" ALTER COLUMN "projectId" DROP NOT NULL;
ALTER TABLE "SaleTransaction" DROP CONSTRAINT IF EXISTS "SaleTransaction_projectId_fkey";
ALTER TABLE "SaleTransaction" ADD CONSTRAINT "SaleTransaction_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
