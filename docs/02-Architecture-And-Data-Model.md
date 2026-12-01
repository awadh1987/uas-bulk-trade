# System Architecture & Data Model — UAS Bulk & Partial Goods Trading Platform

**Platform:** UAS Bulk & Partial Goods Trading Platform (`uas-bulk-trade`)  
**Production Domain:** `https://trading-ye.online` (and tenant subdomains where configured)  
**Baseline Lineage:** Forked from UAS Accounting System (`uas-accounting-system`), isolated from `/var/www/uas-qat` (`uas-qat.service`)

---

## 1. High-Level Two-Core + Accounting Architecture

The platform pairs a **Next.js (App Router) + TypeScript** web and mobile/desktop application layer with **PostgreSQL** (production cloud/server) and **SQLite / Dexie IndexedDB** (local/offline client storage), organized around:

* **Core 1 — External Client ("End User") Portal:** Self-service bulk (`جملة / كرتون / ربطة`) and partial (`تجزئة / حبة / كسر وحدة`) catalog ordering, client-initiated goods registration/submission (`تسجيل وتقديم البضائع`), order/dispatch status tracking, Proof of Delivery (`POD`) confirmation, and client account statements.
* **Core 2 — Supply, Warehouse & Dispatch Engine:** Submission triage and bulk/partial pricing, vendor and purchase order (`PO`) management, goods receipts (`GRN`), multi-unit inventory pool and stock balance buckets, outbound picking/packing/unit-splitting, and dispatch trip manifests, `POD`, and partial returns.
* **Shared UAS Accounting & Governance Layer:** Multi-tenant isolation, session/RBAC enforcement, 6-generation Chart of Accounts, double-entry general ledger (`draft` -> `confirm` where applicable), cashboxes/banks/wallets, approval workflows, workspace drafts, audit logs, GFS backups, and Arabic RTL `PDF` / `Print` / `Excel` exports.

---

## 2. Multi-Tenant Routing & Isolation Boundaries

* **Deterministic Tenant Resolution:** Requests resolve tenant scope deterministically (e.g., subdomain/host mapping on `trading-ye.online` / `<slug>.trading-ye.online`, explicit tenant header, or authenticated session/token) and execute inside tenant-aware database context (`withTenantRoute`).
* **Tenant Data & Storage Modes:** Supports isolated per-tenant databases/schemas and pooled tenant isolation patterns (`DEDICATED_DB`, `POOLED_RLS`, `SCHEMA`), keeping tenant records, attachments, and backups strictly separated.
* **Access & Build Boundaries:** Every API route, query, attachment, and sync batch is scoped by `tenantSlug` (and `clientId` for external clients). End-user portal, mobile (`./out`), and desktop builds exclude superadmin/platform-admin routes, controls, and secrets (`LEAK_CHECK=0`, `ADMIN_CHECK=0`).

---

## 3. Multi-Unit Math & Inventory Balance Buckets

### 3.1 Multi-Unit Product & Bulk/Partial Pricing
* Each item defines a canonical base unit (`baseUnit`, e.g., `حبة` / `قطعة` / `كجم`) and packaging tiers (`units[]`) containing `unitCode`, `unitName`, `multiplierToBase`, `allowBulk`, `allowPartial`, `bulkUnitPrice`, and `partialUnitPrice`.
* Quantities normalize to base units via `baseQty = qty * multiplierToBase` while displaying clear multi-unit breakdowns (e.g., `12 كرتون + 6 حبة`).

### 3.2 Inventory Balance Buckets (Per Item / Warehouse / Tenant)
* `onHandBaseQty`: Physical stock held in the warehouse.
* `reservedBaseQty`: Stock locked by confirmed client orders awaiting outbound picking.
* `outboundStagedBaseQty`: Stock picked, packed, and staged for dispatch.
* `availableBaseQty`: Computed as `onHandBaseQty - reservedBaseQty - outboundStagedBaseQty`.

---

## 4. Core Domain Models & State Machines

### 4.1 Client Submission (`ClientSubmission`)
* **Key Fields:** `id`, `tenantSlug`, `clientId`, `submissionNumber`, `submissionType` (`catalog_order` | `client_goods_registration`), `fulfillmentPreference` (`delivery` | `branch_pickup`), `requestedDeliveryDate`, `status`, `currency`, `lines[]` (`lineId`, `itemId`, `submittedItemName`, `unitCode`, `multiplierToBase`, `saleMode` (`bulk` | `partial`), `requestedQty`, `approvedQty`, `unitPrice`, `lineTotal`, `lineStatus`), `clientNotes`, `reviewerNotes`, `createdAt`, `updatedAt`.
* **State Machine:** `draft` -> `submitted` -> `under_review` -> `confirmed` -> `outbound_picking` -> `dispatched` -> `delivered` (or `partially_delivered` / `cancelled`).

### 4.2 Core 2 Operational State Machines
* **Inbound (`Vendor` -> `PO` -> `GRN` -> `Inventory`):** `po_draft` -> `po_sent` -> `grn_receiving` -> `grn_posted` — increases `onHandBaseQty` and posts inventory/payable ledger entries.
* **Outbound (`Confirmed Submission` -> `Pick List` -> `Pack/Split` -> `Ready for Dispatch`):** `pending_pick` -> `picking` -> `packed_staged` — supports bulk-to-partial unit splitting, transitions `reservedBaseQty` -> `outboundStagedBaseQty`, and flags short-picks.
* **Dispatch (`Staged Outbound` -> `Dispatch Trip` -> `POD` -> `Settlement`):** `trip_planned` -> `in_transit` -> `delivered` / `partial_return` — deducts `outboundStagedBaseQty` and `onHandBaseQty` on handoff, posts receivable/cash settlement on delivery confirmation, and syncs live status back to Core 1.

---

## 5. Double-Entry Accounting & Integrity Rules

* **Atomic Ledger & Sub-Ledger Sync:** Financial and stock mutations run inside database transactions (`prisma.$transaction`), enforce fiscal/period lock rules (`periodLockDate` and locked cycles/years), and keep General Ledger balances synchronized with Treasury, Inventory, Receivables, and Payables.
* **Immutability & Reversals:** Posted journal entries must not be silently mutated in-place; cancellations/corrections use atomic reversals/voids that preserve balanced debits and credits (`∑ Debits ≡ ∑ Credits`) and retain cost-center, currency, and base-amount metadata.
