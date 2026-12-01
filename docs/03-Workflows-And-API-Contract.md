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

---

## 2. API Endpoints & Contracts

All endpoints operate within tenant context (`tenantSlug`), enforce authentication and role authorization, validate idempotency on mutating requests where applicable, and return structured JSON error responses (`400`, `401`, `403`, `404`, `409`, `422`, `423`, `500`).

### 2.1 External Client Portal APIs (`/api/portal/*`)
* **`GET /api/portal/catalog`:** Lists active items, bulk/partial unit tiers (`units[]`), conversion multipliers, pricing rules, and availability for the client's `tenantSlug` (without leaking internal cost/margin secrets).
* **`GET /api/portal/submissions` & `POST /api/portal/submissions`:** Lists the client's own submissions (`clientId` + `tenantSlug`) or creates/submits a catalog order or client-initiated goods registration (`lines[]`, `fulfillmentPreference`, `requestedDeliveryDate`, `clientNotes`).
* **`GET /api/portal/orders/[id]` & `PATCH /api/portal/orders/[id]`:** Fetches a client-owned order/submission timeline and dispatch status, or updates an eligible draft/pending submission according to workflow edit rules.
* **`GET /api/portal/statement`:** Returns the authenticated client's account statement, balances, invoices/receipts, and dispatch history scoped strictly to `tenantSlug` + `clientId`.

### 2.2 Supply, Warehouse & Dispatch APIs (`/api/ops/*`)
* **`/api/ops/inbound` (`GET`, `POST`, `PATCH`):** Manages vendors, purchase orders (`po_draft` -> `po_sent`), and goods receipts (`grn_receiving` -> `grn_posted`), updating stock balances and accounting postings.
* **`/api/ops/outbound` (`GET`, `POST`, `PATCH`):** Manages pick lists, bulk-to-partial unit splitting, short-pick handling, and staging (`pending_pick` -> `picking` -> `packed_staged`), transitioning `reservedBaseQty` -> `outboundStagedBaseQty`.
* **`/api/ops/dispatch` (`GET`, `POST`, `PATCH`):** Manages dispatch trips (`trip_planned` -> `in_transit` -> `delivered` / `partial_return`), driver/vehicle assignment, manifests, `POD` / partial returns, stock deduction, settlement hooks, and Core 1 status updates.

### 2.3 Shared Accounting, Auth & Governance APIs
* Uses the tenant-scoped auth, RBAC, ledger, approval, draft, audit, sync, and backup endpoints (`/api/auth/*`, `/api/accounting/*`, `/api/approvals/*`, `/api/drafts/*`, `/api/system/*`, `/api/sync/*`), wrapped with tenant resolution and role checks.

---

## 3. Role & Access Matrix

| Endpoint Group | End User (Client) | Sales / Order Reviewer | Warehouse Operator | Dispatch Coordinator | Purchasing / Vendor Officer | Accountant / Tenant Admin |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/portal/catalog`, `/api/portal/statement` | Own (`tenantSlug` + `clientId`) | Read (Triage view) | Read (Stock view) | Read (Dispatch view) | Read | Read |
| `/api/portal/submissions`, `/api/portal/orders/[id]` | Create / View own | Review / Price / Confirm | View confirmed | View staged/dispatched | Read | Read |
| `/api/ops/inbound` | Denied (`403`) | Read | Receive (`GRN`) | Read | Manage Vendors / `PO` | Full / Ledger |
| `/api/ops/outbound` | Denied (`403`) | View / Triage | Pick / Pack / Split / Stage | View staged | Read | Full / Ledger |
| `/api/ops/dispatch` | View own status / POD | View status | Handoff staged | Plan / Transit / `POD` / Return | Read | Full / Settlement |
| Accounting, Approvals, Settings & Backups | Denied (`403`) | Scoped | Scoped | Scoped | Scoped | Authorized per RBAC |
