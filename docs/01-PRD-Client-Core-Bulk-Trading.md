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
* **Tenant & Client Scoping:** Every query, API route, attachment, and sync batch is strictly scoped by `tenantSlug` (and `clientId` for external buyers).
* **Zero Admin Leakage in Client/Edge Builds:** End-user portal, mobile (`./out`), and desktop builds must never expose superadmin/platform-admin routes, controls, or secrets (`LEAK_CHECK=0`, `ADMIN_CHECK=0`).

---

## 3. Personas & Access Boundaries

| Persona | Primary Core / Area | Responsibilities & Boundaries |
| --- | --- | --- |
| **End User (External Client)** | Core 1 (Client Portal) | Scoped to `tenantSlug` + `clientId`. Browses catalog (bulk & partial units), submits catalog orders or client-initiated goods registrations, views approved prices, tracks live dispatch status, confirms POD, and views own account statement. |
| **Sales / Order Reviewer** | Core 1 Triage + Core 2 Outbound View | Reviews client submissions, maps client-registered items to SKUs, sets/confirms bulk and partial prices, and approves orders (triggering stock reservation). |
| **Warehouse Operator** | Core 2 (Inventory, Inbound, Outbound) | Executes supplier `GRN` inbound receiving, manages multi-unit stock (`كرتون / ربطة / حبة / وزن`), and performs outbound picking, packing, and bulk-to-partial unit splitting. |
| **Dispatch Coordinator** | Core 2 (Dispatch) | Groups confirmed outbound orders into dispatch trips, assigns driver/vehicle, generates dispatch manifests, and records delivery/POD or partial returns. |
| **Purchasing / Vendor Officer** | Core 2 (Vendors & Inbound) | Manages supplier directory, purchase orders (`PO`), vendor bills, and inbound schedules. |
| **Accountant / Tenant Admin** | Shared Accounting + Tenant Ops | Manages Chart of Accounts, customer credit limits, receipts/payments, device/session governance, tenant settings, and backups within `tenantSlug`. |

---

## 4. Functional Requirements & User Stories

### 4.1 Core 1 — External Client ("End User") Portal & Self-Service Order/Registration
* **Bulk & Partial Ordering:** As an End User, I can order items using bulk packaging tiers (`جملة / كرتون / ربطة`) and partial/split quantities (`تجزئة / حبة / كسر وحدة`) with clear base-unit normalization (`baseQty = qty * multiplierToBase`) and human-readable unit breakdowns (e.g., `12 كرتون + 6 حبة`).
* **Client-Initiated Goods Registration & Submission (`تسجيل وتقديم البضائع`):** As an End User, I can register/submit desired items, quantities, preferred delivery or branch pickup windows, or requested/custom goods for staff triage, pricing, and confirmation alongside live catalog ordering.
* **Order & Dispatch Visibility:** As an End User, I can track my submissions across workflow states (`draft` -> `submitted` -> `under_review` -> `confirmed` -> `outbound_picking` -> `dispatched` -> `delivered` / `partially_delivered` / `cancelled`), confirm Proof of Delivery (`POD`), and review my account statement (`كشف حساب`).

### 4.2 Core 2 — Supply, Warehouse & Dispatch Engine
* **Submission Triage & Stock Reservation:** As a Sales / Order Reviewer, I can map client-registered items to SKUs, confirm bulk/partial pricing and quantities, and approve orders so `reservedBaseQty` is locked atomically (`availableBaseQty = onHandBaseQty - reservedBaseQty - outboundStagedBaseQty`).
* **Vendors & Inbound (`GRN`):** As a Purchasing / Vendor Officer and Warehouse Operator, I can manage suppliers, issue `PO`s, record `GRN` quality/quantity checks, and increase `onHandBaseQty` with matching accounting/payable entries.
* **Outbound Pick, Pack & Unit Split:** As a Warehouse Operator, I can pick, pack, split bulk units into partial units when required, flags any short-picks, and stages stock (`pending_pick` -> `picking` -> `packed_staged`), moving quantities from `reservedBaseQty` to `outboundStagedBaseQty`.
* **Dispatch Trips, Manifests & `POD`:** As a Dispatch Coordinator, I can organize staged outbound orders into dispatch trips (`trip_planned` -> `in_transit`), assign driver/vehicle, print/export manifests, record `POD` or partial returns, deduct `outboundStagedBaseQty` and `onHandBaseQty` on handoff, and sync live status back to Core 1.

### 4.3 Accounting & Governance Bridge
* **Atomic Double-Entry Postings:** Confirmed orders, inbound receipts, outbound dispatches/COGS, payments/receipts, and credit/cash settlements post balanced double-entry ledger entries (`draft` -> `confirm` where applicable) with immutable posted history, proper reversal/void flows, period/fiscal-year lock checks, and reconciled GL vs. sub-ledger balances.
* **Offline-First & Multi-Device Sync:** Supports online web access on `https://trading-ye.online` as well as offline-capable mobile/desktop workflows with queued mutations, cursor/idempotency sync, and tenant-scoped GFS backups.

---

## 5. Arabic RTL Ergonomics & UX Standards

All screens across Core 1, Core 2, and Accounting must enforce:
1. **Arabic RTL Layout:** Proper `dir="rtl"` alignment, legible Arabic typography, and safe bottom padding so floating widgets or navigation bars never overlap action buttons or tables.
2. **Date & Refresh Standards:** Consistent `dd / mm / yyyy` date formatting and real `تحديث` data refresh actions with loading states and last-updated timestamps.
3. **Exports & Action Menus:** Arabic RTL `PDF`, `Print`, and `Excel` exports, plus `⋮` three-dots menus for secondary or destructive actions with explicit confirmation prompts.
