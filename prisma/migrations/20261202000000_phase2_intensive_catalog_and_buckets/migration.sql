-- AlterTable
ALTER TABLE "InventoryItem" ADD COLUMN     "allowBulk" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "allowPartial" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "brand" TEXT,
ADD COLUMN     "minOrderQty" DECIMAL(65,30) NOT NULL DEFAULT 1,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "stepQty" DECIMAL(65,30) NOT NULL DEFAULT 1,
ADD COLUMN     "subCategory" TEXT,
ADD COLUMN     "substituteItemIdsJson" TEXT NOT NULL DEFAULT '[]',
ADD COLUMN     "tagsJson" TEXT NOT NULL DEFAULT '[]',
ADD COLUMN     "tenantSlug" TEXT NOT NULL DEFAULT 'default',
ADD COLUMN     "trackBatchOrLot" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "trackExpiry" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "sectorType" SET DEFAULT 'COMMERCIAL';

-- AlterTable
ALTER TABLE "ItemUnitConversion" ADD COLUMN     "allowBulk" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "allowPartial" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "bulkUnitPrice" DECIMAL(65,30),
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "minOrderQty" DECIMAL(65,30) NOT NULL DEFAULT 1,
ADD COLUMN     "multiplierToBase" DECIMAL(65,30) NOT NULL DEFAULT 1,
ADD COLUMN     "partialUnitPrice" DECIMAL(65,30),
ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "stepQty" DECIMAL(65,30) NOT NULL DEFAULT 1,
ADD COLUMN     "unitCode" TEXT,
ADD COLUMN     "unitName" TEXT;

-- AlterTable
ALTER TABLE "StockBalance" ADD COLUMN     "availableBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "onHandBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "outboundStagedBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "reservedBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
ADD COLUMN     "tenantSlug" TEXT NOT NULL DEFAULT 'default';

-- CreateTable
CREATE TABLE "ItemOptionGroup" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemOptionGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemOptionValue" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "valueCode" TEXT NOT NULL,
    "labelAr" TEXT NOT NULL,
    "labelEn" TEXT,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "priceDelta" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ItemOptionValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemVariant" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "barcode" TEXT,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT,
    "optionValuesJson" TEXT NOT NULL DEFAULT '{}',
    "unitCode" TEXT,
    "multiplierToBase" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "allowBulk" BOOLEAN NOT NULL DEFAULT true,
    "allowPartial" BOOLEAN NOT NULL DEFAULT true,
    "bulkPriceOverride" DECIMAL(65,30),
    "partialPriceOverride" DECIMAL(65,30),
    "purchaseCostOverride" DECIMAL(65,30),
    "minOrderQty" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "stepQty" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ItemVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VariantStockBalance" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "onHandBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "reservedBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "outboundStagedBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "availableBaseQty" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "avgUnitCostBase" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VariantStockBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemSpecialOffer" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "itemId" TEXT NOT NULL,
    "variantId" TEXT,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT,
    "offerType" TEXT NOT NULL DEFAULT 'PERCENTAGE',
    "saleModeTarget" TEXT NOT NULL DEFAULT 'BOTH',
    "clientTier" TEXT,
    "discountPct" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "discountAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "specialUnitPrice" DECIMAL(65,30),
    "minQty" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "unitCode" TEXT,
    "buyQty" DECIMAL(65,30),
    "bonusQty" DECIMAL(65,30),
    "bonusUnitCode" TEXT,
    "slabRulesJson" TEXT NOT NULL DEFAULT '[]',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "badgeLabelAr" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ItemSpecialOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogImportBatch" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "batchNumber" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "fileName" TEXT NOT NULL,
    "fileFormat" TEXT NOT NULL DEFAULT 'XLSX',
    "mode" TEXT NOT NULL DEFAULT 'DRY_RUN',
    "status" TEXT NOT NULL DEFAULT 'VALIDATED',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "validRows" INTEGER NOT NULL DEFAULT 0,
    "invalidRows" INTEGER NOT NULL DEFAULT 0,
    "committedItems" INTEGER NOT NULL DEFAULT 0,
    "columnMappingJson" TEXT NOT NULL DEFAULT '{}',
    "errorsJson" TEXT NOT NULL DEFAULT '[]',
    "summaryJson" TEXT NOT NULL DEFAULT '{}',
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CatalogImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ItemOptionGroup_itemId_sortOrder_idx" ON "ItemOptionGroup"("itemId", "sortOrder");

-- CreateIndex
CREATE INDEX "ItemOptionValue_groupId_sortOrder_idx" ON "ItemOptionValue"("groupId", "sortOrder");

-- CreateIndex
CREATE INDEX "ItemVariant_itemId_isActive_idx" ON "ItemVariant"("itemId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ItemVariant_tenantSlug_sku_key" ON "ItemVariant"("tenantSlug", "sku");

-- CreateIndex
CREATE INDEX "VariantStockBalance_tenantSlug_itemId_warehouseId_idx" ON "VariantStockBalance"("tenantSlug", "itemId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "VariantStockBalance_variantId_warehouseId_key" ON "VariantStockBalance"("variantId", "warehouseId");

-- CreateIndex
CREATE INDEX "ItemSpecialOffer_tenantSlug_itemId_isActive_idx" ON "ItemSpecialOffer"("tenantSlug", "itemId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogImportBatch_batchNumber_key" ON "CatalogImportBatch"("batchNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogImportBatch_idempotencyKey_key" ON "CatalogImportBatch"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CatalogImportBatch_tenantSlug_createdAt_idx" ON "CatalogImportBatch"("tenantSlug", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryItem_tenantSlug_sectorType_isActive_idx" ON "InventoryItem"("tenantSlug", "sectorType", "isActive");

-- CreateIndex
CREATE INDEX "InventoryItem_tenantSlug_status_idx" ON "InventoryItem"("tenantSlug", "status");

-- CreateIndex
CREATE INDEX "InventoryItem_tenantSlug_barcode_idx" ON "InventoryItem"("tenantSlug", "barcode");

-- CreateIndex
CREATE INDEX "StockBalance_tenantSlug_itemId_warehouseId_idx" ON "StockBalance"("tenantSlug", "itemId", "warehouseId");

-- AddForeignKey
ALTER TABLE "ItemOptionGroup" ADD CONSTRAINT "ItemOptionGroup_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemOptionValue" ADD CONSTRAINT "ItemOptionValue_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ItemOptionGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemVariant" ADD CONSTRAINT "ItemVariant_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantStockBalance" ADD CONSTRAINT "VariantStockBalance_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantStockBalance" ADD CONSTRAINT "VariantStockBalance_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ItemVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantStockBalance" ADD CONSTRAINT "VariantStockBalance_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemSpecialOffer" ADD CONSTRAINT "ItemSpecialOffer_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill Phase 2 buckets and unit conversion aliases idempotently
UPDATE "StockBalance"
SET "onHandBaseQty" = "qtyOnHandBase",
    "availableBaseQty" = "qtyOnHandBase" - "reservedBaseQty" - "outboundStagedBaseQty"
WHERE "onHandBaseQty" = 0 AND "qtyOnHandBase" <> 0;

UPDATE "ItemUnitConversion"
SET "multiplierToBase" = "factorToBase",
    "bulkUnitPrice" = COALESCE("bulkUnitPrice", "sellPrice")
WHERE "multiplierToBase" = 1 AND "factorToBase" <> 1;
