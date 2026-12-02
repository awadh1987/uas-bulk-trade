# Product Requirements Document (PRD): UAS Bulk & Partial Goods Trading Platform

**Product:** UAS Bulk & Partial Goods Trading Platform (`uas-bulk-trade`)  
**Production Domain:** `https://trading-ye.online` (and tenant subdomains where configured)  
**Baseline Lineage:** Forked from UAS Accounting System (`uas-accounting-system`) with strict isolation from `uas-qat` (`/var/www/uas-qat`, `uas-qat.service`)

---

## 1. Purpose & Product Vision

The **UAS Bulk & Partial Goods Trading Platform** is a client-core wholesale and split-unit trading system paired with a supply, warehouse, dispatch, and double-entry accounting engine. It enables external commercial buyers (shops, groceries, sub-dealers, bulk buyers) to order in **bulk (`جملة / كرتون / ربطة`)** and **partial (`تجزئة / حبة / كسر وحدة`)** quantities or register/submit requested goods online, while giving internal staff end-to-end control over review, pricing, stock reservation, inbound receiving (`GRN`), outbound picking/packing/splitting, dispatch manifests/POD, and auditable general ledger postings.

---

## 2. Isolation & Domain Scope

* **Independent Repository & Runtime:** Maintained in its own repository and deployment environment (`trading-ye.online`) completely isolated from the existing UAS Accounting System (`/var/www/uas-qat`, `uas-qat.service`), with its own `.env`, database/schema namespace, and backup paths.
* **Tenant & Client Scoping:** Every query, API route, attachment, and sync batch is strictly scoped by `tenantSlug` (and `clientId` for external buyers), backed by verified signed session tokens/JWTs (`resolveVerifiedActor` rejects header-only identity spoofing with `401`/`403`, and unauthenticated `/api/bootstrap` exposes only non-sensitive public branding shell data).
* **Zero Admin Leakage in Client/Edge Builds:** End-user portal, mobile (`./out`), and desktop builds must never expose superadmin/platform-admin routes, controls, or secrets (`LEAK_CHECK=0`, `ADMIN_CHECK=0`).

---

## 3. Personas & Access Boundaries

| Persona | Primary Core / Area | Responsibilities & Boundaries |
| --- | --- | --- |
| **End User (External Client)** | Core 1 (Client Portal & Trade Center `/client/portal/trade-center`) | Scoped strictly to `tenantSlug` + `clientId`. Browses intensive commercial catalog (multi-option variants, bulk & partial unit tiers, client-tier special offers) with zero internal cost/margin/admin leakage (`LEAK_CHECK=0`, `ADMIN_CHECK=0`), runs live price quotes, submits `catalog_order` or `client_goods_registration` drafts/orders (`delivery` / `branch_pickup`), negotiates via contextual threads & offer cards, tracks 9-state lifecycle, confirms `POD`, initiates item returns / billing-deduction requests, and reviews own account statement. |
| **Sales / Order Reviewer** | Core 1 Triage + Core 2 Outbound View | Reviews submitted client orders/registrations (drafts remain private to the client until submitted), responds in E2E client threads with structured `OFFER_CARD` proposals, maps client-registered items to SKUs, sets/confirms bulk and partial prices, triages return/deduction requests, and approves orders (triggering stock reservation). |
| **Warehouse Operator** | Core 2 (Inventory, Inbound, Outbound) | Executes supplier `GRN` inbound receiving, manages multi-unit stock (`كرتون / ربطة / حبة / وزن`), and performs outbound picking, packing, and bulk-to-partial unit splitting. |
| **Dispatch Coordinator** | Core 2 (Dispatch) | Groups confirmed outbound orders into dispatch trips, assigns driver/vehicle, generates dispatch manifests, and records delivery/POD or partial returns. |
| **Purchasing / Vendor Officer** | Core 2 (Vendors & Inbound) | Manages supplier directory, purchase orders (`PO`), vendor bills, and inbound schedules. |
| **Accountant / Tenant Admin** | Shared Accounting + Tenant Ops | Manages Chart of Accounts, customer credit limits, receipts/payments, device/session governance, tenant settings, and backups within `tenantSlug`. |

---

## 4. Functional Requirements & User Stories

### 4.1 Core 1 — External Client ("End User") Portal & Self-Service Order/Registration

* **Intensive Catalog Browsing & Sanitization:** The Commercial Client Portal Trade Center ([ClientTradeCenter.tsx](file:///var/www/trading-ye/src/components/client-portal/ClientTradeCenter.tsx) mounted on `/client/portal/trade-center` via `portalTab === "trade"`) enforces strict `tenantSlug + clientId` scoping and `sanitizeCatalogItemForPortal` whitelisting so zero internal costs (`purchasePrice`, `purchaseCostOverride`, `avgUnitCostBase`, `dispatchCost`, `minSellPrice`), margins, GL accounts (`cogsAccountId`), or platform-admin controls leak (`LEAK_CHECK=0`, `ADMIN_CHECK=0`).
* **Bulk & Partial Ordering, Options, Variants & Live Quotes:** As an End User, I can select multi-option/variant specs (`optionGroups[]`, `variants[]`), toggle Bulk (`جملة`) vs. Partial (`تجزئة`) packaging tiers (`units[]`), view client-tier & active special offer badges (`PERCENTAGE`, `FIXED_DISCOUNT`, `FIXED_PRICE`, `VOLUME_SLAB`, `BUY_X_GET_Y`, `CLIENT_TIER`, `FLASH_CLEARANCE`), run server-side `QUOTE` previews, and inspect exact base-unit normalization (`baseQty = qty * multiplierToBase`) with compound breakdowns (e.g., `12 كرتون + 6 حبة`).
* **Dual Submission Modes & Draft Lifecycle (`catalog_order` & `client_goods_registration`):** As an End User, I can save, edit, re-price, submit, or delete `draft` orders (excluded from staff queues until submitted) for either live catalog orders or custom/unlisted goods registrations (`client_goods_registration`), selecting `delivery` (requiring `deliveryAddress`) or `branch_pickup` with a validated `requestedDeliveryDate`, and track orders across all 9 lifecycle states: `draft` -> `submitted` -> `under_review` -> `confirmed` -> `outbound_picking` -> `dispatched` -> `delivered` / `partially_delivered` / `cancelled`.
* **End-to-End Contextual Communication (`ClientPortalThreadMessage`):** As an End User, I can exchange messages and safe `https://` / internal attachments with the merchant team per order, per return request, or in a general thread, receive merchant `OFFER_CARD` price/quantity proposals, and respond with one-click `ACCEPT` (atomically updating draft/under-review line quantities, totals, and status) or `REJECT`.
* **Proof of Delivery (`POD`), Self-Service Returns & Billing Deductions (`ClientReturnRequest`):** Once dispatched or delivered, I can confirm `POD` (`RECEIVED_IN_FULL`, `RECEIVED_PARTIAL` with per-line `deliveredQty`, or `DISPUTED`), initiate item returns (`RETURN` with compound unit breakdown capped to remaining delivered base qty) or commercial billing-deduction requests (`BILLING_DEDUCTION` capped to remaining order value) specifying settlement preferences (`billing_deduction`, `cash_bank_refund`, `replacement` for returns), track `RMA-...` status, review my live account statement (`/api/portal/statement`), and export Arabic RTL `Print` / `Excel` views.

### 4.2 Core 2 — Supply, Warehouse & Dispatch Engine

* **Intensive Commercial Catalogue, Sector Presets, Multi-Options & Special Offers:** Supports comprehensive commercial items (`sku`, `barcode`, `brand`, `category`, `subCategory`, `tags[]`, `trackBatchOrLot`, `trackExpiry`, `status`), multi-tier packaging units (`units[]` with `unitCode`, `unitName`, `multiplierToBase`, `allowBulk`, `allowPartial`, `bulkUnitPrice`, `partialUnitPrice`, `minOrderQty`, `stepQty`), option groups/variants (`ItemOptionGroup`, `ItemOptionValue`, `ItemVariant`), special offers (`PERCENTAGE`, `FIXED_DISCOUNT`, `FIXED_PRICE`, `VOLUME_SLAB`, `BUY_X_GET_Y`, `CLIENT_TIER`, `FLASH_CLEARANCE`), 7 sector presets plus inline `"أخرى / مخصص"` creation, optional Excel/CSV bulk import with dry-run & downloadable error sheets, and a per-item/per-cell RTL Inventory Control Panel (`CommercialCatalogControlPanel`).
* **Submission Triage & Stock Reservation:** As a Sales / Order Reviewer, I can review submitted orders and `client_goods_registration` items via [CommercialCore2OpsPanel.tsx](file:///var/www/trading-ye/src/components/CommercialCore2OpsPanel.tsx) (`/api/ops/triage`), map unlisted lines to existing SKUs (`MAP_EXISTING`) or promote them into new catalogue SKUs (`PROMOTE_NEW_SKU`), send revised `OFFER_CARD` proposals, confirm bulk/partial pricing and quantities, and atomically lock `reservedBaseQty` (`availableBaseQty = onHandBaseQty - reservedBaseQty - outboundStagedBaseQty`) with customer credit-limit and commercial period-lock enforcement.
* **Vendors & Inbound (`GRN`):** As a Purchasing / Vendor Officer and Warehouse Operator, I can manage suppliers, issue `PO`s, record `GRN` quality/quantity checks (`/api/ops/inbound`, `po_draft` -> `po_sent` -> `grn_receiving` -> `grn_posted`), post `113101` Inventory vs. `215101` GRN/IR accruals, and clear `215101` on `VendorBill` / `VendorPayment` without double-counting stock.
* **Outbound Pick, Pack & Unit Split:** As a Warehouse Operator, I can pick, pack, split bulk units into partial units when required (`SPLIT_BULK_UNIT`), flag short-picks (releasing unfulfilled `reservedBaseQty`), and stage stock (`/api/ops/outbound`, `pending_pick` -> `picking` -> `packed_staged`), moving quantities from `reservedBaseQty` to `outboundStagedBaseQty`.
* **Dispatch Trips, Manifests & `POD`:** As a Dispatch Coordinator, I can organize staged outbound orders into dispatch trips (`/api/ops/dispatch`, `trip_planned` -> `in_transit`), assign driver/vehicle, print/export manifests, record `POD` or partial returns (`delivered` / `partial_return`), release undelivered staged stock (`unstageUndeliveredBucketTx`), deduct `outboundStagedBaseQty` and `onHandBaseQty` on handoff, post `SalesInvoice` + `COGS` + receipts, and sync live status back to Core 1.
* **Returns QC, Credit Notes & Replacements:** Staff can inspect returned goods (`/api/ops/returns`), split quantities across `restock` vs. `scrap` QC buckets, and settle approved `RETURN` / `BILLING_DEDUCTION` claims via `billing_deduction` (`SalesInvoice` `CREDIT_NOTE` reflected in Core 1 statements), `cash_bank_refund` (GL + Treasury synced), or zero-priced `replacement` outbound orders.

### 4.3 Accounting & Governance Bridge

* **Atomic Double-Entry Postings:** Confirmed orders, inbound receipts, outbound dispatches/COGS, payments/receipts, fixed-asset acquisitions/depreciation/disposals, shrinkage write-offs, and credit/cash settlements post balanced double-entry ledger entries (`draft` -> `confirm` where applicable) with immutable `POSTED` journal lines/dates/attribution, atomic reversals preserving cost-center and currency amounts, commercial period/fiscal-year lock checks (`periodLockDate`, `AccountingPeriod`, and `FiscalYear`), and reconciled GL vs. sub-ledger/treasury balances.
* **Sub-Ledger Controls, Approvals & Statutory Reporting (Phase 5):** Enforces procurement 3-way matching (`PO -> GRN -> VendorBill`), multi-invoice/multi-bill allocations with unapplied credit tracking, duplicate receipt/reference & over-allocation guards, VAT/WHT credit/debit note & return adjustments, configurable `ApprovalRule` gates (with Segregation of Duties and `CHIEF_ACCOUNTANT` overrides), monthly `AccountingPeriod` `OPEN -> SOFT_CLOSED -> HARD_CLOSED` checklist governance, straight-line Fixed Asset depreciation & disposal, AR/AP/Inventory/Treasury vs. GL tie-outs, IAS 7 Cash Flow depreciation/disposal adjustments, Aging credit netting, and 7 commercial statutory disclosure notes ([FinancialReportsTab.tsx](file:///var/www/trading-ye/src/components/FinancialReportsTab.tsx), [AuditTab.tsx](file:///var/www/trading-ye/src/components/tabs/AuditTab.tsx)).
* **Offline-First & Multi-Device Sync (Phase 6):** Supports online web access on `https://trading-ye.online` as well as offline-capable mobile (`./out`) and desktop (`./release`) workflows with topological offline queue priorities (`offlineAndroidStore.ts` / `clientSyncManager.ts`) across control-panel edits, portal orders/threads, and RMA drafts, idempotent delta push/pull with conflict resolution (`syncEngine.ts`), tenant-scoped GFS backups in `/var/backups/trading-ye/<tenantSlug>`, and verified zero-leak target builds (`LEAK_CHECK=0`, `ADMIN_CHECK=0`).

---

## 5. Arabic RTL Ergonomics & UX Standards

All screens across Core 1, Core 2, and Accounting must enforce:

1. **Arabic RTL Layout:** Proper `dir="rtl"` alignment, legible Arabic typography, and safe bottom padding so floating widgets or navigation bars never overlap action buttons or tables.
2. **Date & Refresh Standards:** Consistent `dd / mm / yyyy` date formatting and real `تحديث` data refresh actions with loading states and last-updated timestamps.
3. **Exports & Action Menus:** Arabic RTL `PDF`, `Print`, and `Excel` exports, plus `⋮` three-dots menus for secondary or destructive actions with explicit confirmation prompts.
