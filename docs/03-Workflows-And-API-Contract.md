# Workflows & API Contract — UAS Bulk & Partial Goods Trading Platform

**Platform:** UAS Bulk & Partial Goods Trading Platform (`uas-bulk-trade`)  
**Production Domain:** `https://trading-ye.online`  
**Scope:** End-to-end operational flows, API endpoints, payload contracts, and persona/role permissions

---

## 1. End-to-End Operational Workflows

### Flow A — Client Submission to Dispatch & Accounting Settlement

1. **Submit / Register Goods (Core 1):** An authenticated End User (`tenantSlug` + `clientId`) submits a catalog order (`catalog_order`) or client-initiated goods registration (`client_goods_registration`) with bulk/partial quantities, unit multipliers, and `delivery` or `branch_pickup` preference (`draft` -> `submitted`).
2. **Triage, Pricing & Confirmation (Core 1 / Core 2):** A Sales / Order Reviewer inspects the submission (`under_review`), maps custom items to SKUs, sets/confirms bulk or partial unit prices and approved quantities, and confirms the order (`confirmed`), reserving `reservedBaseQty` against `availableBaseQty`.
3. **Outbound Pick, Pack & Split (Core 2):** A Warehouse Operator picks, packs, splits bulk units into partial units when required, flags any short-picks, and stages stock (`pending_pick` -> `picking` -> `packed_staged`), moving quantities from `reservedBaseQty` to `outboundStagedBaseQty`.
4. **Dispatch Trip, Manifest & POD (Core 2 -> Core 1):** A Dispatch Coordinator groups staged orders into a dispatch trip (`trip_planned` -> `in_transit`), assigns driver/vehicle, generates the dispatch manifest, and records delivery/POD or partial return (`delivered` / `partially_delivered`), deducting `outboundStagedBaseQty` and `onHandBaseQty` and updating live order status for the End User.
5. **Ledger & Settlement Posting:** Confirmed orders, dispatches/COGS, receipts/payments, and credit/cash settlements post balanced double-entry journal entries with audit logging.

### Flow B — Vendor Purchase & Inbound GRN to Client Fulfillment

1. **Purchase & Receiving (`PO` -> `GRN`):** A Purchasing / Vendor Officer manages suppliers and purchase orders (`po_draft` -> `po_sent`), and a Warehouse Operator records received quantities/quality checks (`grn_receiving` -> `grn_posted`), increasing `onHandBaseQty` and raising payable/inventory entries.
2. **Fulfillment Allocation:** Increased `onHandBaseQty` raises `availableBaseQty`, enabling Sales/Order Reviewers to confirm pending bulk/partial client submissions and route them through outbound picking and dispatch.

### Flow C — End-to-End Thread Negotiation & Client Return / Deduction Initiation

1. **Threaded Negotiation (`OFFER_CARD`):** Client and staff exchange contextual messages and `https://` / internal attachments scoped strictly by `tenantSlug + clientId` (`/api/portal/threads` <-> `/api/portal-admin/threads`). Staff can attach a structured `OFFER_CARD` proposing updated per-line prices/quantities; one-click `RESPOND_OFFER` (`ACCEPT`) atomically updates `ClientGoodsRequestLine` quantities, base quantities, line totals, and `totalEstimated` on `submitted` / `under_review` orders.
2. **POD Confirmation & Return / Deduction Initiation (`RMA`):** After dispatch (`dispatched` / `delivered` / `partially_delivered`), the client records `POD` (`RECEIVED_IN_FULL`, `RECEIVED_PARTIAL` with per-line `deliveredQty`, or `DISPUTED`) via `PATCH /api/portal/orders/[id]`. On delivered orders, the client initiates either compound-unit `RETURN` requests (capped to remaining delivered base qty) or `BILLING_DEDUCTION` requests (capped to remaining order value) via `POST /api/portal/returns`, feeding the staff intake queue (`GET /api/portal-admin/returns`).

---

## 2. API Endpoints & Contracts

All endpoints operate within tenant context (`withTenantRoute` / `tenantSlug`), enforce verified server session authentication (`resolveVerifiedActor` returns `401` on bare unverified headers such as `x-uas-user-id: u1` and `403` on role spoofing) and module RBAC (`authorizeApiAction` on `GET`/`POST`/`PUT`/`PATCH`/`DELETE`), validate idempotency on mutating requests where applicable, and return structured JSON error responses (`400`, `401`, `403`, `404`, `409`, `422`, `423`, `500`). Unauthenticated `GET /api/bootstrap` returns a sanitized branding shell with empty operational/user arrays (`authenticated: false`).

### 2.1 External Client Portal APIs (`/api/portal/*`) & Staff Communication Hooks

All `/api/portal/*` routes resolve `requirePortalClient` (`tenantSlug + clientId`, returning `401 UNAUTHORIZED` when unauthenticated, `403 FORBIDDEN` on cross-tenant/disabled accounts or `ACCOUNT_NOT_ACTIVE`, `404 NOT_FOUND` on foreign client resources), wrap mutations with `withIdempotency` (`X-Idempotency-Key`), and return `{ success: false, code, error, details? }` across `400`, `401`, `403`, `404`, `409`, and `422`.

* **`GET /api/portal/catalog` & `POST /api/portal/catalog` (`action: "QUOTE"`):** `GET` lists commercial catalogue items, option groups, variants, bulk/partial unit tiers, client-tier special offers, and ATP availability (strictly sanitized via `sanitizeCatalogItemForPortal`, plus legacy commercial `boardItems`). `POST` computes server-side line pricing, compound base-unit breakdowns, stock warnings, and structured line rule errors (`PARTIAL_DISABLED_FOR_UNIT`, `BELOW_MIN_ORDER_QTY`, `INVALID_STEP_QTY`, etc.).
* **`GET /api/portal/submissions` & `POST /api/portal/submissions`:** `GET` returns paginated client-owned submissions (`lifecycle`, `submissionType`, `search`), unread thread counts, return counts, and `lifecycleCounts`. `POST` (idempotent) creates `catalog_order` or `client_goods_registration` in `mode: "DRAFT"` (hidden from staff queues) or `"SUBMIT"`, validating `fulfillmentPreference` (`delivery` requires `deliveryAddress`; future/today `requestedDeliveryDate`).
* **`GET /api/portal/orders/[id]`, `PATCH /api/portal/orders/[id]` & `DELETE /api/portal/orders/[id]`:** `GET` returns the serialized order (without internal staff/GL fields), lifecycle timeline, thread messages, and linked returns. `PATCH` (idempotent) handles `UPDATE_DRAFT`, `SUBMIT` (server re-pricing), `CANCEL` (allowed in `draft`/`submitted`/`under_review`; `409 CANCEL_NOT_ALLOWED` later), and `CONFIRM_POD` (`RECEIVED_IN_FULL`, `RECEIVED_PARTIAL` with `deliveredLines[]`, or `DISPUTED`; `409 POD_NOT_ELIGIBLE` / `POD_ALREADY_CONFIRMED`). `DELETE` deletes `draft` orders only (`409 NOT_A_DRAFT`).
* **`GET /api/portal/threads` & `POST /api/portal/threads`:** `GET` fetches the client's order (`?requestId=`), return (`?returnId=`), or general thread (marking merchant/system messages read) or unread summary (`?summary=1`). `POST` sends a client message + validated attachments (`https://` or internal `/`), or executes `action: "RESPOND_OFFER"` (`ACCEPT` | `REJECT`) on a merchant `OFFER_CARD` (`409 OFFER_ALREADY_RESOLVED` / `OFFER_NO_LONGER_APPLICABLE`).
* **`GET /api/portal/returns`, `POST /api/portal/returns` & `PATCH /api/portal/returns`:** `GET` lists own `ClientReturnRequest` records plus Arabic reason & settlement catalogs. `POST` (idempotent) initiates `RETURN` (compound `components[]` or `qty`, capped to `delivered - priorReturns`, `422 RETURN_QTY_EXCEEDS_DELIVERED`) or `BILLING_DEDUCTION` (capped to `orderTotal - priorReturns`, `422 DEDUCTION_EXCEEDS_ORDER_TOTAL`; `replacement` disallowed for deductions `400 INVALID_SETTLEMENT`; `OTHER` requires `reasonNote` `400 REASON_NOTE_REQUIRED`) on `delivered` / `partially_delivered` orders (`409 RETURN_NOT_ELIGIBLE`). `PATCH` handles `action: "CANCEL"` on `SUBMITTED` requests.
* **`GET /api/portal/statement`:** Returns the authenticated client's financial snapshot (`summary`, `bills`, `receipts`, `statementRows`) alongside `ordersLifecycleCounts`, `returnsSummary`, and `unreadMessages` scoped strictly to `tenantSlug + clientId`.
* **Staff Portal Communication & Return Intake Hooks:** `GET /api/portal-admin/threads` (grouped inbox or thread view marking client messages read) & `POST /api/portal-admin/threads` (staff reply or `OFFER_CARD`; `authorizeApiAction` `sales` `view`/`create`), plus `GET /api/portal-admin/returns` (tenant-scoped return/deduction intake queue; `sales` `view`).

### 2.2 Supply, Warehouse & Dispatch APIs (`/api/ops/*`)

* **`/api/ops/inventory/control` (`GET`, `PATCH`, `POST`):** Tenant-scoped intensive catalogue and per-cell / per-item control panel API. `GET` returns items, option matrices, active offers, stock buckets, compound breakdowns, and `COMMERCIAL_SECTOR_PRESETS` (or single-item drawer detail via `?itemId=`); `PATCH` executes audited inline cell updates (`bulkUnitPrice`, `partialUnitPrice`, `minOrderQty`, `stepQty`, `minStockAlert`, `status`, `offerToggle`); `POST` handles `APPLY_SECTOR_PRESET`, `UPSERT_ITEM_FULL` (with `"OTHER"` inline lookup creation), `UPSERT_OPTION_MATRIX`, `UPSERT_SPECIAL_OFFER`, `DELETE_SPECIAL_OFFER`, and `BUCKET_ACTION` (`RECEIVE`, `RESERVE`, `RELEASE_RESERVATION`, `STAGE_OUTBOUND`, `DISPATCH_COMMIT`, `ADJUST`, `TRANSFER`).
* **`/api/ops/inventory/import` (`GET`, `POST`):** Optional Excel/CSV item onboarding engine. `GET ?action=template&format=xlsx|csv` downloads the commercial template; `GET ?batchId=<id>&download=errors&format=xlsx|csv` downloads invalid-row reports; `POST` runs `DRY_RUN` validation preview or idempotent atomic `COMMIT` inside `prisma.$transaction` (`422 IMPORT_VALIDATION_FAILED`, `423 PERIOD_LOCKED`).
* **`/api/ops/triage` (`GET`, `POST`, `PATCH`):** Tenant-scoped submission triage queue (`START_REVIEW`, `MAP_OR_PROMOTE_LINE` supporting `MAP_EXISTING` and `PROMOTE_NEW_SKU`, `SEND_OFFER`, `CONFIRM_ORDER` with credit-limit/period-lock enforcement & atomic `reservedBaseQty` locking, and `CANCEL_ORDER` releasing reservations).
* **`/api/ops/inbound` (`GET`, `POST`, `PATCH`):** Manages vendors (`CREATE_VENDOR`), purchase orders (`CREATE_PO`, `SEND_PO`: `po_draft` -> `po_sent`), goods receipts (`START_GRN_RECEIVING`, `CREATE_GRN`, `POST_GRN`: `grn_receiving` -> `grn_posted`, increasing `onHandBaseQty` & posting `113101` / `215101`), and `VendorBill` / `VendorPayment` (`POST_VENDOR_BILL`, `POST_VENDOR_PAYMENT`, clearing `215101` without duplicate stock).
* **`/api/ops/outbound` (`GET`, `POST`, `PATCH`):** Manages pick lists (`CREATE_OUTBOUND`, `START_PICKING`), bulk-to-partial unit splitting (`SPLIT_BULK_UNIT`), short-pick handling, and staging (`PACK_AND_STAGE`: `pending_pick` -> `picking` -> `packed_staged`), transitioning `reservedBaseQty` -> `outboundStagedBaseQty` and updating Core 1 to `outbound_picking`.
* **`/api/ops/dispatch` (`GET`, `POST`, `PATCH`):** Manages dispatch trips (`CREATE_TRIP`, `START_TRANSIT`, `RECORD_DELIVERY`: `trip_planned` -> `in_transit` -> `delivered` / `partial_return`), driver/vehicle assignment, manifests, `POD` / doorstep partial returns (`unstageUndeliveredBucketTx`), stock deduction, `SalesInvoice` + `COGS` + receipt posting, and Core 1 lifecycle synchronization.
* **`/api/ops/returns` (`GET`, `POST`, `PATCH`):** Manages return & billing-deduction triage (`START_REVIEW`, `INSPECT_QC` with `restock` vs. `scrap` base quantities, `REJECT`, `APPROVE_AND_SETTLE` executing `billing_deduction` `CREDIT_NOTE`, `cash_bank_refund` synced with `TreasuryAccount`, or zero-priced `replacement` outbound orders).

### 2.3 Shared Accounting, Auth & Governance APIs

* Uses the tenant-scoped auth, RBAC, ledger, approval, draft, audit, sync, and backup endpoints (`/api/auth/*`, `/api/accounting/*`, `/api/approvals/*`, `/api/drafts/*`, `/api/system/*`, `/api/sync/*`), wrapped with `withTenantRoute` and `authorizeApiAction`.
* **`POST /api/audit/lock` & `/api/accounting/periods`:** Enforces commercial locks across monthly `AccountingPeriod` (`periodId` or `periodCode: "YYYY-MM"`, status `OPEN | SOFT_CLOSED | HARD_CLOSED`) and global `SystemSettings.periodLockDate` (returning `423 PERIOD_LOCKED` on blocked mutations/voids, `409 PERIOD_CHECKLIST_FAILED` when closing with pending approvals/unbalanced TB/unreconciled sub-ledgers, `CHIEF_ACCOUNTANT`/`SUPER_ADMIN` RBAC on `allowLockedAdjustment` in `POST /api/accounting/journal`, and `SUPER_ADMIN` + `REOPEN_REASON_REQUIRED` when reopening `HARD_CLOSED` periods).
* **`POST /api/treasury` (`action: "reconcile_gl"`) & `/api/accounting/reconciliation` (`GET`, `POST`):** Runs `runSubLedgerReconciliation` and `syncTreasuryBalancesFromGlTx` across AR (`112xxx`), AP (`211xxx`), Inventory + GRN Clearing (`113xxx` / `215101`), and Treasury (`111xxx`) vs. posted GL lines.
* **`GET/POST /api/accounting/fixed-assets` (`X-Idempotency-Key`):** Executes `REGISTER_ASSET` (`TREASURY` | `VENDOR_AP` | `OPENING_CAPITAL`), idempotent monthly `RUN_DEPRECIATION` (`periodCode`), and `DISPOSE_ASSET` with gain/loss recognition (`422101` / `534101`).
* **Offline Sync Topological Tiers (`getEndpointSyncPriority` / `inferEntityType` / `/api/sync/*`):** Orders offline queue mutations strictly parent-before-child (`/api/accounting/periods` Tier `10` -> `/api/ops/inventory/control|import` Tier `40` -> `/api/portal/submissions|orders` Tier `55` -> `/api/ops/triage|inbound|outbound|dispatch` & `/api/accounting/fixed-assets` Tier `60` -> `/api/portal/threads` Tier `65` -> `/api/portal/returns` Tier `70`) with tenant-scoped `InventoryItem`, `ClientPortalThreadMessage`, and `ClientReturnRequest` idempotent push/pull and `CONFLICT_PENDING` resolution.
* **`GET /api/accounting/reports/disclosures` & `GET /api/accounting/reports/drilldown`:** Serves 7 commercial statutory disclosure notes, account drill-downs, and `?journalEntryId=` voucher + linked `sourceDocument` inspection alongside upgraded IAS 7 Cash Flow (`depreciationAndAmortization`, `disposalGainLossAdjustment`), Equity Changes (`isReconciled`), and credit-netted AR/AP Aging.
* **Sub-Ledger & Approval Hardening (`POST /api/procurement/bills`, `payments`, `sales/invoices`, `receipts`, `installments`, `ops/returns`, `approvals/[id]/decide`):** Enforces 3-way matching (`GRN_REQUIRED`, `VARIANCE_EXCEEDED`), multi-doc `allocations[]`, duplicate collection guard (`409 DUPLICATE_COLLECTION_DOCUMENT`), already-paid guard (`409 INVOICE_ALREADY_PAID`), deferred posting on `PENDING_APPROVAL` receipts/payments until `APPROVED`, VAT/WHT reversal on credit/debit notes & sales returns, and SoD-enforced approval routing (`GL_POSTING`, `RETURN_SETTLEMENT`, `STOCK_WRITE_OFF`, `PRICE_OFFER_OVERRIDE`, `ASSET_DISPOSAL`).

---

## 3. Role & Access Matrix

| Endpoint Group | End User (Client) | Sales / Order Reviewer | Warehouse Operator | Dispatch Coordinator | Purchasing / Vendor Officer | Accountant / Tenant Admin |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/portal/catalog`, `/api/portal/statement` | Own (`tenantSlug` + `clientId`) | Read (Triage view) | Read (Stock view) | Read (Dispatch view) | Read | Read |
| `/api/portal/submissions`, `/api/portal/orders/[id]` | Create / Edit Draft / Submit / POD own | Review / Price / Confirm | View confirmed | View staged/dispatched | Read | Read |
| `/api/portal/threads`, `/api/portal/returns` | Message / Respond Offer / Request Return own | Via `/api/portal-admin/threads` & `/returns` | View / Inspect (Phase 4) | View / Inspect | Read | Read |
| `/api/portal-admin/threads`, `/api/portal-admin/returns`, `/api/ops/triage`, `/api/ops/returns` | Denied (`401`/`403`) | Triage / Map SKUs / Offer Cards / Settle Returns | Inspect / QC Restock-Scrap | Read | Read | Authorized per RBAC |
| `/api/ops/inbound` | Denied (`403`) | Read | Receive (`GRN`) | Read | Manage Vendors / `PO` | Full / Ledger |
| `/api/ops/outbound` | Denied (`403`) | View / Triage | Pick / Pack / Split / Stage | View staged | Read | Full / Ledger |
| `/api/ops/dispatch` | View own status / POD | View status | Handoff staged | Plan / Transit / `POD` / Return | Read | Full / Settlement |
| Accounting, Approvals, Settings & Backups | Denied (`403`) | Scoped | Scoped | Scoped | Scoped | Authorized per RBAC |
