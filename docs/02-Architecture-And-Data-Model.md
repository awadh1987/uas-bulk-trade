# System Architecture & Data Model — UAS Bulk & Partial Goods Trading Platform

**Platform:** UAS Bulk & Partial Goods Trading Platform (`uas-bulk-trade`)  
**Production Domain:** `https://trading-ye.online` (and tenant subdomains where configured)  
**Baseline Lineage:** Forked from UAS Accounting System (`uas-accounting-system`), isolated from `/var/www/uas-qat` (`uas-qat.service`)

---

## 1. High-Level Two-Core + Accounting Architecture

The platform pairs a **Next.js (App Router) + TypeScript** web and mobile/desktop application layer with **PostgreSQL** (production cloud/server) and **SQLite / Dexie IndexedDB** (local/offline client storage), organized around:

* **Core 1 — External Client ("End User") Portal (`/client/portal/trade-center`, `src/lib/clientPortal/portalTradeService.ts`):** Self-service intensive catalog ordering (`catalog_order` with variants/options, bulk `جملة` vs. partial `تجزئة` unit tiers, client-tier special offers, live server `QUOTE` previews), client-initiated goods registration (`client_goods_registration` with `delivery` vs. `branch_pickup`), draft lifecycle, contextual E2E communication threads (`ClientPortalThreadMessage` with `OFFER_CARD` accept/reject), Proof of Delivery (`POD`) confirmation, self-service returns & billing-deduction requests (`ClientReturnRequest`), and client account statements.
* **Core 2 — Supply, Warehouse & Dispatch Engine (`src/lib/ops/core2OpsService.ts`, [CommercialCore2OpsPanel.tsx](file:///var/www/trading-ye/src/components/CommercialCore2OpsPanel.tsx)):** Submission triage, SKU mapping & custom-item promotion (`/api/ops/triage`), vendor, purchase order (`PO`), goods receipt (`GRN`) & clearing accounting (`/api/ops/inbound`), multi-unit inventory pool and stock balance buckets (`unstageUndeliveredBucketTx`), outbound picking/packing/unit-splitting/short-pick release (`/api/ops/outbound`), dispatch trip manifests, `POD`, doorstep partial returns & `SalesInvoice`/`COGS`/receipt posting (`/api/ops/dispatch`), and returns QC & settlement (`/api/ops/returns`).
* **Shared UAS Accounting & Governance Layer:** Multi-tenant isolation, session/RBAC enforcement, 6-generation Chart of Accounts, double-entry general ledger (`draft` -> `confirm` where applicable), cashboxes/banks/wallets, approval workflows, workspace drafts, audit logs, GFS backups, and Arabic RTL `PDF` / `Print` / `Excel` exports.

---

## 2. Multi-Tenant Routing & Isolation Boundaries

* **Deterministic Tenant Resolution:** Requests resolve tenant scope deterministically (subdomain/host mapping on `trading-ye.online` / `<slug>.trading-ye.online` and `APP_DOMAIN`, explicit tenant header, or authenticated session/token) and execute inside tenant-aware database context (`withTenantRoute`). Multi-tenant models (`Customer`, `SalesInvoice`, `ReceiptVoucher`, `ClientGoodsRequest`) enforce `tenantSlug` filtering across reads and writes.
* **Tenant Data & Storage Modes:** Supports isolated per-tenant databases/schemas and pooled tenant isolation patterns (`DEDICATED_DB`, `POOLED_RLS`, `SCHEMA`), keeping tenant records, attachments, and backups (`BACKUP_DIR=/var/backups/trading-ye`) strictly separated. When running under a least-privilege PostgreSQL role without `CREATEDB` (`trading_ye_user` on `trading_ye_prod`), tenant provisioning automatically falls back to isolated PostgreSQL schemas (`?schema=tenant_<slug>`) inside `trading_ye_prod`.
* **Local / Offline SQLite Bootstrap Hardening (`src/lib/sqliteBootstrap.ts`):** `splitSqlStatements` and `prepareSqliteMigrationStatements` preserve dollar-quoted blocks (`$$ ... $$`), strip PostgreSQL-only DDL (`SCHEMA`, `POLICY`, `RLS`, `GRANT`, `REVOKE`, `TYPE ... AS ENUM`, `DO $$ ... $$`, `ALTER TABLE ... ADD/DROP CONSTRAINT`), and transpile `SERIAL`, `TIMESTAMP(3)`, `DECIMAL(p,s)`, and `JSONB` cleanly for SQLite.
* **Access & Build Boundaries:** Every API route, query, attachment, and sync batch is scoped by `tenantSlug` (and `clientId` for external clients). End-user portal, mobile (`./out`), and desktop builds exclude superadmin/platform-admin routes, controls, and secrets (`LEAK_CHECK=0`, `ADMIN_CHECK=0`).

---

## 3. Multi-Unit Math & Inventory Balance Buckets

### 3.1 Intensive Multi-Unit Product, Options & Offers Model (`src/lib/catalog/intensiveCatalogEngine.ts`)

* `InventoryItem` carries commercial metadata (`tenantSlug`, `sku`, `barcode`, `brand`, `category`, `subCategory`, `tagsJson`, `substituteItemIdsJson`, `trackBatchOrLot`, `trackExpiry`, `status`, `minOrderQty`, `stepQty`, `allowBulk`, `allowPartial`) alongside commercial default units (`حبة`, `كرتون`, `عبوة / باكت`, `ربطة`, `كيس`, `صندوق`, `جالون`, `دزينة`, `كجم`, `جرام`, `لتر`, `طن`).
* Packaging tiers (`ItemUnitConversion`) define `unitCode`, `unitName`, `multiplierToBase`, `allowBulk`, `allowPartial`, `bulkUnitPrice`, `partialUnitPrice`, `minOrderQty`, and `stepQty`.
* **Multi-Options, Variants & Promotions:** `ItemOptionGroup`, `ItemOptionValue`, `ItemVariant`, `VariantStockBalance`, and `ItemSpecialOffer` support variant-level barcodes/stock/pricing and scheduled promotional/client-tier/bonus rules evaluated via exact `decimalMath`. `sanitizeCatalogItemForPortal` strips all internal purchase costs and GL/COGS fields before external exposure.
* Quantities normalize to base units via `baseQty = qty * multiplierToBase` (`dMul`) while displaying clear multi-unit breakdowns (e.g., `12 كرتون + 6 حبة`).

### 3.2 Inventory Balance Buckets (`src/lib/inventory/stockBucketEngine.ts`)

* Persisted on `StockBalance` (and `VariantStockBalance`) per item / warehouse / tenant:
  * `onHandBaseQty` (mirrored with `qtyOnHandBase`): Physical stock held in the warehouse.
  * `reservedBaseQty`: Stock locked by confirmed client orders awaiting outbound picking.
  * `outboundStagedBaseQty`: Stock picked, packed, and staged for dispatch.
  * `availableBaseQty`: Computed atomically as `onHandBaseQty - reservedBaseQty - outboundStagedBaseQty`.
* Transactional helpers (`receiveStockBucketTx`, `reserveStockBucketTx`, `releaseReservationBucketTx`, `stageOutboundBucketTx`, `commitOutboundDispatchBucketTx`, `adjustStockBucketTx`, `transferWarehouseStockBucketTx`) enforce ATP availability, customer `creditLimit` exposure (`computeCustomerCreditExposureTx`), and commercial period locks (`assertCommercialPostingDateOpenTx`) inside `prisma.$transaction`.

### 3.3 Validated Excel / CSV Catalogue Import (`src/lib/catalog/catalogImportEngine.ts`)

* Generates downloadable bilingual `.xlsx` / `.csv` templates (`generateCatalogImportTemplate`), parses uploaded sheets with Arabic/English header mapping, performs row-level validation (`CatalogImportBatch`), outputs downloadable `.xlsx`/`.csv` error reports (`generateImportErrorSheet`), and commits valid items/units/options/offers/opening stock atomically with idempotency (`X-Idempotency-Key`) and audit logs.

---

## 4. Core Domain Models & State Machines

### 4.1 Client Submission, Thread & Return Models (`ClientGoodsRequest`, `ClientPortalThreadMessage`, `ClientReturnRequest`)

* **`ClientGoodsRequest` Extensions:** `id`, `tenantSlug`, `requestNumber` (`CREQ-...` | `CGR-...`), `clientAccountId`, `customerId`, `sectorType`, `submissionType` (`catalog_order` | `client_goods_registration`), `status` (`DRAFT` | `PENDING_REVIEW` | ...), `lifecycleStatus` (`draft`..`cancelled`), `fulfillmentPreference` (`delivery` | `branch_pickup`), `requestedDeliveryDate` (`YYYY-MM-DD`), `deliveryAddress`, `submittedAt`, `dispatchedAt`, `deliveredAt`, `podConfirmedAt`, `podConfirmedByName`, `podOutcome` (`RECEIVED_IN_FULL` | `RECEIVED_PARTIAL` | `DISPUTED`), `podNotes`, `totalEstimated`, `totalConfirmed`, `currency`.
* **`ClientGoodsRequestLine` Extensions:** `id`, `requestId`, `lineOrder`, `itemId`, `catalogBoardItemId`, `variantId`, `itemTitle`, `requestedQty`, `unitCode`, `unitLabel`, `unitPrice`, `lineTotal`, `saleMode` (`BULK` | `PARTIAL`), `optionValuesJson`, `multiplierToBase`, `baseQty`, `appliedOfferId`, `discountTotal`, `bonusQty`, `deliveredQty`.
* **`ClientPortalThreadMessage`:** `id`, `tenantSlug`, `clientAccountId`, `requestId`, `returnRequestId`, `contextType` (`ORDER` | `RETURN` | `GENERAL`), `senderType` (`CLIENT` | `STAFF` | `SYSTEM`), `senderId`, `senderName`, `messageType` (`TEXT` | `OFFER_CARD` | `STATUS` | `POD`), `body`, `attachmentsJson`, `offerJson`, `offerStatus` (`PENDING` | `ACCEPTED` | `REJECTED`), `offerRespondedAt`, `readByClientAt`, `readByStaffAt`, `createdAt`.
* **`ClientReturnRequest`:** `id`, `tenantSlug`, `returnNumber` (`RMA-...`), `clientAccountId`, `customerId`, `requestId`, `requestKind` (`RETURN` | `BILLING_DEDUCTION`), `status` (`SUBMITTED` | `UNDER_REVIEW` | `APPROVED` | `REJECTED` | `COMPLETED` | `CANCELLED`), `settlementPreference` (`billing_deduction` | `cash_bank_refund` | `replacement`), `reasonCode`, `reasonNote`, `linesJson`, `totalRequested`, `currency`, `attachmentsJson`, `staffNotes`, `reviewedByName`, `reviewedAt`.
* **Lifecycle State Machine, Draft Isolation & Phase 4 Hook:** `deriveClientLifecycleStatus` & `canTransitionLifecycle` enforce `draft` -> `submitted` -> `under_review` -> `confirmed` -> `outbound_picking` -> `dispatched` -> `delivered` / `partially_delivered` / `cancelled`. `status: "DRAFT"` records remain private to the owning client and are filtered out of `/api/portal-admin/requests` and `/api/commercial/ops`. `advanceClientOrderLifecycleTx` provides the transactional hook for Phase 4 outbound/dispatch engines to transition confirmed orders cleanly. `serializePortalSubmission` strips internal fields (`staffNotes`, `approvedByUserId`, `returnedByUserId`, `linkedDraftId`, `linkedSalesRecordId`, `reservedSummary`).

### 4.2 Core 2 Operational State Machines & Models (`src/lib/ops/core2OpsService.ts`)

* **Inbound (`Vendor` -> `PurchaseOrder` -> `GoodsReceipt` -> `VendorBill`):** `Vendor` (`vendorCode`, `commercialRegNo`), `PurchaseOrder` (`workflowStatus`: `po_draft` | `po_sent` | `grn_receiving` | `grn_posted`), `PurchaseOrderItem` (`itemId`, `unitCode`, `multiplierToBase`, `baseQty`, `receivedBaseQty`), and `GoodsReceipt` (`tenantSlug`, `warehouseId`, `workflowStatus`, `qcStatus`, `qcNotes`, `journalEntryId`, `postedAt`) increase `onHandBaseQty`, post `DR 113101 Inventory` / `CR 215101 GRN/IR Clearing`, and settle `DR 215101` / `CR 211101 AP` via `postVendorBill` (`hasPostedGrnAccrual` prevents duplicate stock).
* **Outbound (`CommercialOutboundOrder`):** `outboundNumber` (`OUT-...`), `requestId`, `warehouseId`, `workflowStatus` (`pending_pick` -> `picking` -> `packed_staged` -> `dispatched` | `cancelled`), `linesJson`, `shortPickFlag`, `shortPickReason`, `splitEventsJson`, and `dispatchTripId`. Supports bulk-to-partial unit splitting (`SPLIT_BULK_UNIT`), transitions `reservedBaseQty` -> `outboundStagedBaseQty`, and releases unfulfilled short-pick reservations.
* **Dispatch (`CommercialDispatchTrip`):** `tripNumber` (`TRIP-...`), `workflowStatus` (`trip_planned` -> `in_transit` -> `delivered` / `partial_return` | `cancelled`), `driverName`, `vehiclePlate`, `manifestNumber`, `outboundOrderIdsJson`, `deliveryResultsJson`, and `accountingSummaryJson`. Releases undelivered staged stock (`unstageUndeliveredBucketTx`), deducts `outboundStagedBaseQty` and `onHandBaseQty`, posts `SalesInvoice` (with `itemId: null` lines so stock isn't double-consumed) + `COGS` JE (`DR 512201` / `CR 113101`, linked by `cogsJournalEntryId`) + optional `ReceiptVoucher`, and syncs live status back to Core 1 via `advanceClientOrderLifecycleTx`.
* **Returns QC & Settlement (`ClientReturnRequest`):** Extended with `qcStatus`, `qcRestockBaseQty`, `qcScrapBaseQty`, `qcWarehouseId`, `settlementInvoiceId`, `settlementJournalId`, `settlementTreasuryId`, `replacementRequestId`, and `scrapJournalId`. Restock runs `receiveStockBucketTx` (`DR 113101` / `CR 512201`), scrap reclassifies damaged returns (`DR 512301` / `CR 512201`), `billing_deduction` creates `SalesInvoice` (`invoiceType: "CREDIT_NOTE"`, `DR 411401` / `CR 112101`), `cash_bank_refund` posts `DR 411401` / `CR TreasuryAccount` with `syncTreasuryBalancesFromGlTx`, and `replacement` provisions a zero-priced confirmed replacement order + outbound pick.

---

## 5. Double-Entry Accounting & Integrity Rules

* **Atomic Ledger, Commercial Locks & Sub-Ledger Sync:** Financial and stock mutations run inside database transactions (`prisma.$transaction`), enforce commercial lock rules (`SystemSettings.periodLockDate`, `AccountingPeriod` `SOFT_CLOSED`/`HARD_CLOSED` with checklist & `SUPER_ADMIN` reopen governance, and `FiscalYear` `CLOSED`) via `assertCommercialPostingDateOpenTx`, synchronize Treasury vs. GL via `syncTreasuryBalancesFromGlTx`, and anchor Balance Sheets strictly on fiscal-year rollover `OPENING` entries while excluding `YEAR_END_CLOSING` from Income Statement & Cost Center P&L (`BRANCH`, `WAREHOUSE`, `DEPARTMENT`, `FLEET_VEHICLE`, `TRADE_LINE`, `PROJECT`, `FLEET`, `FARM`, `OTHER`).
* **Immutability & Reversals:** Posted journal entries reject in-place mutations to lines, amounts, dates, or project attribution (`POSTED_JOURNAL_IMMUTABLE`); cancellations/corrections use `reverseJournalEntry` inside open commercial periods so debits/credits (`∑ Debits ≡ ∑ Credits`), `costCenterId`, currency, and foreign/base amounts cancel cleanly to `0.00`.
* **Phase 5 Sub-Ledger, Fixed Asset & Statutory Models (`20261202030000_phase5_subledger_assets_statutory_controls`):**
  * **Multi-Document Allocation & Unapplied Credits:** `VendorBill`, `PaymentVoucher`, `SalesInvoice`, and `ReceiptVoucher` track `allocationsJson`, `unappliedAmount`, and `referenceNumber` (duplicate collection guard + over-allocation/already-paid enforcement + `PENDING_APPROVAL` deferral).
  * **Fixed Assets (`FixedAsset`, `FixedAssetDepreciation`) & Commercial COA Extensions:** Supports monthly straight-line depreciation (`[assetId, periodCode]` idempotency) and disposals across Delivery Fleet (`121301`), contra-asset Accumulated Depreciation (`122101`), Depreciation Expense (`533101`), Gain on Asset Disposal (`422101`), and Loss on Asset Disposal (`534101`).
  * **Reconciliation, Approvals & Statutory Reporting Engines:** `reconciliationEngine.ts` ties AR (`112xxx`), AP (`211xxx`), Inventory + GRN/IR Clearing (`113xxx` / `215101`), and Treasury (`111xxx`) sub-ledgers to GL; `approvalEngine.ts` covers `PRICE_OFFER_OVERRIDE`, `RETURN_SETTLEMENT`, `STOCK_WRITE_OFF`, and `ASSET_DISPOSAL`; `statutoryReportsEngine.ts` adds IAS 7 depreciation/disposal adjustments, reconciled Equity Changes, oldest-bucket-first Aging credit netting, 7 commercial disclosure notes, and voucher-level source document drill-down.
* **Phase 6 Multi-Device Sync & Portable GFS Backup Coverage:** `backupService.ts` (`FULL_SCHEMA_TABLE_ORDER`) includes all tenant-scoped Phase 1–5 tables (excluding global `TenantRegistry`, `GlobalClientIdentity`, and `GlobalClientMembership`) in FK parent-to-child order with GFS retention (`7 daily / 4 weekly / 6 monthly / 3 pre-restore`) stored under `/var/backups/trading-ye/<tenantSlug>` (`backup-alerts-state.json` co-located in `BACKUP_DIR`); `syncEngine.ts` enforces tenant-scoped conflict detection and safe mutations across `InventoryItem`, `ClientPortalThreadMessage`, `ClientReturnRequest`, `AccountingPeriod`, and `FiscalYear`.
