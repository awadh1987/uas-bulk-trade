# UAS Bulk & Partial Goods Trading Platform (`trading-ye.online`) — Intensive Multi-Phase Roadmap

**Target Platform:** UAS Bulk & Partial Goods Trading Platform (`uas-bulk-trade`)  
**Target Domain:** `https://trading-ye.online` (and `<slug>.trading-ye.online` where tenant subdomains apply)  
**Primary Workspace & Runtime:** `/var/www/trading-ye` (`origin`: `https://github.com/awadh1987/uas-bulk-trade.git`), `trading-ye.service` bound to `127.0.0.1:3010` via `.next/standalone/server.js`, `.env.production`, PostgreSQL database `trading_ye_prod`, and `/var/backups/trading-ye`

---

## 1. Non-Negotiable Environment Isolation & Security Mandates

* **Isolated Co-Hosted Systems (Do Not Modify, Stop, Overwrite, or Collide):**
  1. `uas-accounting-system` (`/var/www/uas-qat`, `uas-qat.service`, port `3000`)
  2. `eventledger-qat` (`/opt/eventledger/app`, `eventledger-api.service`, `eventledger-web.service`, `eventledger-worker.service`)
* **Strict Multi-Tenant & Client Scoping:** Every route, query, catalogue item, cell-level control action, import batch, message thread, return/refund/deduction note, sub-ledger entry, and sync queue must enforce `tenantSlug` scoping (and `clientId` scoping for external buyers).
* **Zero Cost, Margin, or Admin Leakage:** Never expose internal purchase cost, landed cost, profit margin, superadmin/platform-admin controls, or secrets into the End User portal, mobile (`./out`), or desktop builds (`LEAK_CHECK=0`, `ADMIN_CHECK=0`).
* **Canonical Documentation Alignment:** Keep `docs/01-PRD-Client-Core-Bulk-Trading.md`, `docs/02-Architecture-And-Data-Model.md`, `docs/03-Workflows-And-API-Contract.md`, and `docs/04-Fork-Deployment-And-Runbook.md` synchronized with actual implementation.
* **Arabic RTL & UX Standards:** Enforce `dir="rtl"`, `dd / mm / yyyy` date formatting, real `تحديث` refresh controls with loading states and last-updated timestamps, RTL `PDF` / `Print` / `Excel` exports, `⋮` menus with explicit confirmation prompts, and safe bottom padding across UI views.

---

## 2. Commercial De-Agriculturalization Strategy (`التحول الكامل للتجارة الجُملية والتجزئة`)

Because `uas-bulk-trade` is forked from an agricultural-rooted ERP (`uas-accounting-system`), the repository contains agricultural placeholders, farm/harvest seed assumptions, crop/bundle terminology, and harvest-cycle lock hooks. Rather than performing a risky "big-bang" database rename that could break double-entry accounting or offline sync queues, **commercial de-agriculturalization** is executed systematically across every phase using a **Strangler & Domain-Neutralization Pattern**:

1. **Preserve Core Engine Plumbing:** Keep battle-tested double-entry posting, audit logging, multi-unit conversion math, and SQLite/IndexedDB sync internals intact so ledger integrity is never disrupted.
2. **Decouple Accounting Locks & Cost Centers from Farm Entities:** Replace agricultural harvest-cycle lock dependencies with standard `AccountingPeriod` and `periodLockDate` governance, and generalize cost-center dimensions to commercial operations (`BRANCH`, `WAREHOUSE`, `DEPARTMENT`, `FLEET_VEHICLE`, `TRADE_LINE`, `OTHER`).
3. **Commercialize Seeds, Catalogues & Tenant Sector Presets:** Purge default farm/crop/harvest titles, sample data, and placeholders; replace them with commercial wholesale/partial presets (Food & Groceries, Grains/Flour/Oils, Beverages, Household/Cleaning, Packaging, Hardware/Building Supplies, or Blank/Custom) plus inline `"أخرى / مخصص"` extensibility.
4. **Commercialize All UI Copy, Reports, Exports & Portals:** Ensure every Arabic/English label, validation message, PDF/Excel export header, and client portal screen speaks the native language of Yemen's wholesale merchants, warehouse teams, and retail/sub-dealer buyers.

---

## 3. Strategic Platform Capabilities & Best-Practice Additions for `trading-ye.online`

To make `trading-ye.online` indispensable for both **Merchants (Tenants)** and **End Users (Tenants' Clients)**, the platform combines six high-impact operational layers:

### 3.1 Intensive Global Items Catalogue + Validated Excel/CSV Import

* **Universal Multi-Sector Coverage:** Supports heterogeneous commercial inventories via `sku`, `barcode`/`gtin`/`ean`, `nameAr`, `nameEn`, `brand`, `category`, `subCategory`, Arabic dialect-friendly `tags`/aliases, `baseUnit`, multi-tier `units[]` (`كرتون`, `ربطة`, `كيس`, `صندوق`, `عبوة`, `جالون`, `دزينة`, or inline `"أخرى / مخصص"`), `trackBatchOrLot`, `trackExpiry`, and `status`.
* **Optional Excel/CSV Bulk Onboarding:** Merchants can download a pre-formatted Excel/CSV template, run a dry-run parser/validator (catching duplicate SKUs/barcodes, invalid `multiplierToBase`, or missing pricing tiers), download an error-row sheet if needed, and commit valid items atomically inside `prisma.$transaction`.

### 3.2 Per-Item, Per-Cell Rich Inventory Control Panel (`لوحة التحكم الذكية لكل صنف ولكل خلية`)

* **Per-Item Control Drawer (`بطاقة التحكم الشاملة للصنف`):** Clicking any item opens a rich side-drawer with live tabs for:
  1. **Stock & Warehouse Buckets (`الأرصدة والمخازن`):** Live `onHandBaseQty`, `reservedBaseQty`, `outboundStagedBaseQty`, `availableBaseQty`, reorder point (`minStockAlert`), max cap, and quick stock adjustment / inter-warehouse transfer triggers.
  2. **Multi-Options & Variant Matrix (`لوحة الخيارات المتعددة والمواصفات`):** Manage item options & variants per SKU (flavor/grade, weight/volume size, packaging style, origin/brand line, color/spec) plus packaging unit tiers (`جملة` bulk vs. `تجزئة` partial) with per-option barcodes, multipliers, availability toggles, and price overrides.
  3. **Special Offers & Tiered Promotions (`لوحة العروض الخاصة والتسعير الديناميكي`):** Configure time-bound special offers, volume/slab discounts (`اشترِ X كرتون واحصل على سعر خاص`), bonus/free goods (`بونص: 10+1`), client-tier/VIP pricing, flash clearance offers, and automatic start/expiry scheduling—with instant badges in the Client Portal.
  4. **Item Ledger, History & Open Orders (`حركة الصنف والطلبات النشطة`):** Live feed of active client orders, inbound POs/GRNs, outbound picks, returns, and GL/COGS movement history.
* **Per-Cell Inline & Context Control (`التحكم المباشر على مستوى الخلية`):**
  * **Inline Quick-Edit Cells:** Double-click or click-to-edit supported cells directly in the grid—Bulk Price (`سعر الجملة`), Partial Price (`سعر التجزئة`), Minimum Order Qty (`الحد الأدنى للطلب`), Reorder Threshold (`حد إعادة الطلب`), Active Offer Toggle (`تفعيل العرض`), and Item Status (`نشط` / `موسمي` / `نفذت الكمية` / `موقوف`)—with keyboard `Enter`/`Esc` support, optimistic validation, period-lock checks, and immutable audit logging.
  * **Cell-Level Quick Action Popover (`⋮` / Right-Click / Cell Action Icon):** Stock cells open quick stock actions (Adjust, Transfer, Hold Qty); price/offer cells open the Offer & Tiered Pricing popover; options cells open the Multi-Options matrix; order/return cells jump directly to the linked client thread or RMA.

### 3.3 End-to-End Client Portal Communication (`التواصل المباشر من البداية للنهاية`)

* **Contextual Threaded Messaging:** Every catalogue item inquiry, custom goods registration, order, dispatch trip, and return/refund request has an embedded, real-time **End-to-End Communication Thread** linking the **End User (Client)** and the **Merchant's Sales/Operations/Billing Team**.
* **Structured Negotiation & Approval Cards Inside Chat:** Staff and buyers exchange text, photos/attachments (e.g., damaged item photo for return, sample photo for custom item request), price/quantity counter-offers, delivery window updates, and one-click `"قبول العرض / تأكيد التعديل"` action cards—strictly scoped to `tenantSlug + clientId`.

### 3.4 Item Returns, Refunds & Billing Deductions (`المرتجعات والاسترداد والخصومات الفوترية`)

* **Structured RMA / Item Return Workflow (`طلب إرجاع بضاعة`):** Supports full or partial unit returns (e.g., `2 كرتون + 4 حبة` out of `10 كرتون`), reason codes (`تالف أثناء النقل`, `مخالف للمواصفات`, `انتهاء صلاحية قريب`, `زيادة في الكمية`, `اتفاق تجاري`), photo evidence, and warehouse QC inspection (`restock -> onHandBaseQty` vs. `damaged/scrap -> write-off`).
* **Three Flexible Settlement Paths:**
  1. **Billing Deduction / Credit Note (`إشعار دائن / خصم من الفاتورة أو الرصيد`):** Deducts the approved amount from open AR invoices or applies credit toward future orders.
  2. **Cash / Bank / Wallet Refund (`استرداد نقدي / تحويل بنكي`):** Creates an approved refund payout voucher linked to Treasury/Cash/Bank accounts.
  3. **Replacement Dispatch (`استبدال الصنف`):** Generates a zero-priced replacement fulfillment order tied to the original RMA.

### 3.5 Additional Tailored Enhancements for `uas-bulk-trade` & End Users

* **Smart Substitute & Restock Alert (`بدائل ذكية وتنبيه التوفر`):** When an item has zero `availableBaseQty`, the Client Portal suggests approved equivalent items or lets the buyer click `"أبلغني عند التوفر / اطلب توفيره"` to feed Core 2 procurement demand.
* **Client Credit Exposure & Live Available-to-Promise (ATP) Guard:** Prevents overselling across simultaneous bulk and partial orders via real-time `ATP = onHandBaseQty - reservedBaseQty - outboundStagedBaseQty` and `clientCreditLimit - currentARBalance - pendingOrdersExposure` checks.
* **Quick Reorder, Saved Lists & Standing Supply Orders:** Lets wholesale buyers duplicate past orders in one click or maintain recurring weekly/monthly supply templates.
* **Multi-Tier Client Pricing (`تسعير حسب شريحة العميل`):** Supports wholesale tier pricing (e.g., `تاجر جملة رئيسي`, `تاجر نصف جملة`, `بقالة / تجزئة`, `عميل VIP`) alongside item-level special offers.

---

## 4. Phase Gate Execution Protocol

1. **One Phase Per Execution:** Execute **only the approved phase** and stop at the phase gate.
2. **Environment Loading:** Load `/var/www/trading-ye/.env.production` before running Prisma or CLI commands:

   ```bash
   set -a && source /var/www/trading-ye/.env.production && set +a
   ```

3. **Verification & Reporting:** Run `npm run typecheck` (or `npx tsc --noEmit`) and relevant tests/checks at the end of every phase, then output a **Phase Completion Report** with:
   1. Phase confirmed & exact files created/modified
   2. Verification results (typecheck, tests, schema/build outputs)
   3. Findings & edge cases discovered
   4. Remediation notes
   5. Approval prompt: `"Phase X is complete and verified. Please reply 'Approve Phase X+1' to proceed."`
4. **Explicit Gate Approval:** Never advance to the next phase without explicit user approval.

---

## 5. Detailed Multi-Phase Plan (With De-Agriculturalization Gates)

### Phase 0 — Baseline Isolation, De-Agriculturalization Audit & Canonical Docs Suite (`docs/01`–`docs/04`)

**Objective:** Lock down workspace and server isolation (`trading-ye` vs. `uas-qat` and `eventledger-qat`), catalogue all remaining agricultural placeholders/locks in the codebase, and establish the four commercial-first specification documents.

* **Tasks & Deliverables:**
  * Verify `/var/www/trading-ye`, `trading-ye.service` (`127.0.0.1:3010`), `trading_ye_prod`, and `/var/backups/trading-ye` operate cleanly without touching `/var/www/uas-qat` (`uas-qat.service`) or `/opt/eventledger/app` (`eventledger-*`).
  * Audit and list agricultural legacy references (seed files, navigation labels, cost-center enums, harvest lock checks, report titles) to schedule clean replacement without breaking core ledger/sync internals.
  * Author and maintain `docs/01-PRD-Client-Core-Bulk-Trading.md`, `docs/02-Architecture-And-Data-Model.md`, `docs/03-Workflows-And-API-Contract.md`, and `docs/04-Fork-Deployment-And-Runbook.md` using native commercial wholesale/partial trading terminology.
* **Exit Gate:** Baseline docs in place, isolation verified, `npm run typecheck` passes, and Phase 0 Completion Report delivered.

---

### Phase 1 — Auth, Multi-Tenancy, Ledger Immutability & Commercial Accounting Core Hardening

**Objective:** Eliminate critical security, multi-tenancy, journal immutability, financial statement, lock, sequencing, GL-to-Treasury drift, and SQLite bootstrap defects—while decoupling core accounting locks and seeds from agricultural assumptions.

* **Tasks & Deliverables:**
  * **Authentication, RBAC & Tenant Scoping:** Enforce verified server sessions/JWTs and RBAC (`authorizeApiAction`); remove unverified `u1` / `SUPER_ADMIN` fallbacks; wrap unprotected API routes with `withTenantRoute` and enforce `tenantSlug` scoping.
  * **Journal Immutability & Atomic Reversals:** Block in-place edits to line, amount, or date fields on `POSTED` journal entries; implement atomic reversal/void flows that preserve `costCenterId`, currency codes, foreign/base amounts, and balanced totals (`∑ Debits ≡ ∑ Credits`, net cancellation `0.00` without double-inversion distortion).
  * **Commercial Period Locks & Cost Center Generalization:**
    * Decouple posting locks from agricultural harvest-cycle locks; enforce `periodLockDate` and `AccountingPeriod` open/closed checks across all posting paths.
    * Generalize default Chart of Accounts, cost-center dimensions (`BRANCH`, `WAREHOUSE`, `DEPARTMENT`, `FLEET_VEHICLE`, `TRADE_LINE`, `OTHER`), and seed fixtures to commercial wholesale/partial trading (removing default farm/crop/harvest placeholders).
  * **Financial Statements & Reconciliation:**
    * Fix Balance Sheet cumulative calculation (`<= toDate` without double-counting `OPENING` balances plus prior normal activity).
    * Fix Income Statement and Cost Center P&L (`YEAR_END_CLOSING` exclusion unless explicitly inspecting post-close state).
    * Wire control account configuration, atomic document sequencing, and GL-to-Treasury balance synchronization (`balance` and base currency) across expenses, wages, adjustments, voids/reversals, and verified webhooks.
  * **Multi-Currency, Decimal & SQLite Bootstrap Hardening:** Harden FX revaluation/precision (`Decimal` / `decimal.js`) and harden `src/lib/sqliteBootstrap.ts` so PostgreSQL-only DDL (`SCHEMA`, `POLICY`, `GRANT`, `REVOKE`, etc.) does not break SQLite initialization during local or offline tests.
* **Exit Gate:** `npm run typecheck` and accounting/auth/tenant/SQLite tests pass; Phase 1 Completion Report delivered.

---

### Phase 2 — Commercial Catalogue, Multi-Options, Special Offers, Excel Import & Per-Item/Per-Cell Control Panel

**Objective:** Replace agricultural inventory framing with a commercial multi-sector item master, multi-options/variant matrix, special offers & client-tier pricing engine, validated Excel/CSV item import, inventory balance buckets, and the rich per-item / per-cell control panel.

* **Tasks & Deliverables:**
  * **Commercial Catalogue, Sector Presets, Multi-Options & Offers Schema:**
    * Extend Prisma schema and local/cloud database layers for commercial items (`sku`, `barcode`, `nameAr`, `nameEn`, `brand`, `category`, `subCategory`, `tags`, `baseUnit`, `minStockAlert`, `substituteItemIds`, `status`), packaging tiers (`units[]` with `unitCode`, `unitName`, `multiplierToBase`, `allowBulk`, `allowPartial`, `bulkUnitPrice`, `partialUnitPrice`, `minOrderQty`, `stepQty`), **Multi-Options / Variants** (`ItemOptionGroup`, `ItemOptionValue`, `ItemVariant`), and **Special Offers & Client-Tier Pricing** (`ItemSpecialOffer`: percentage/fixed discount, slab/volume tier pricing, `buyXGetY` bonus rules, client-group targeting, valid date window, and active toggle).
    * Provide commercial tenant starter presets (Food & Groceries, Grains/Oils, Beverages, Cleaning/Household, Packaging, Hardware, or Blank/Custom) plus inline `"أخرى / مخصص"` creation—purging farm/harvest unit defaults.
  * **Per-Item & Per-Cell Rich Inventory Control Panel (`/api/ops/inventory/control` & RTL Grid/Drawer UI):**
    * Interactive RTL Inventory Control Grid with **per-cell inline editing** (bulk price, partial price, min qty, reorder threshold, status, offer toggle) and **per-cell contextual popovers** (Stock Adjust/Transfer/Hold, Multi-Options Matrix, Special Offers Builder, Linked Orders/Returns).
    * **Per-Item Rich Control Drawer** unifying Stock Buckets, Multi-Options Matrix, Special Offers Manager, and Item Audit/Movement Ledger—with optimistic UI updates, RBAC checks, and full audit trail.
  * **Optional Excel / CSV Item Import Engine:**
    * Downloadable commercial Excel/CSV template generation (including multi-unit, option, and offer columns), upload parsing, row-level validation, dry-run preview, downloadable error-rows sheet, and atomic batch commit (`prisma.$transaction`).
  * **Inventory Balance Buckets:** Implement per-item / per-variant / per-warehouse / per-tenant tracking for `onHandBaseQty`, `reservedBaseQty`, `outboundStagedBaseQty`, and `availableBaseQty = onHandBaseQty - reservedBaseQty - outboundStagedBaseQty`.
  * **Tests:** Add unit/integration tests for per-cell updates, multi-options pricing/stock resolution, special offer evaluation, Excel/CSV import validation/commit, multi-unit conversions, and `Decimal` precision.
* **Exit Gate:** `npm run typecheck` and catalogue/control-panel/offers/options/Excel-import/inventory tests pass; Phase 2 Completion Report delivered.

---

### Phase 3 — Core 1: Commercial Client Portal, E2E Communication & Self-Service Returns/Orders

**Objective:** Deliver a commercial-native external buyer portal scoped to `tenantSlug + clientId` (with zero agricultural branding or internal cost/margin leakage) for browsing the intensive catalogue, ordering in bulk and partial quantities, registering custom/unlisted items, communicating end-to-end with the merchant, submitting item returns/refund/deduction requests, and viewing statements.

* **Tasks & Deliverables:**
  * **Scoped Portal APIs:** Implement `/api/portal/catalog`, `/api/portal/submissions`, `/api/portal/orders/[id]`, `/api/portal/threads`, `/api/portal/returns`, and `/api/portal/statement` strictly scoped to `tenantSlug + clientId`, stripping internal purchase costs, profit margins, and agricultural terminology.
  * **Catalog Orders, Multi-Options, Offers, Smart Substitutes & Custom Goods Registration:**
    * Let buyers select item options/variants, toggle Bulk (`جملة`) vs. Partial (`تجزئة`) tiers, see active special offers/bonuses and live base-unit breakdowns (`12 كرتون + 6 حبة`), view smart substitutes or request restock alerts on out-of-stock items, use quick reorder / saved lists, choose `delivery` or `branch_pickup`, or submit `client_goods_registration` for unlisted/custom items.
    * Enforce order lifecycle states: `draft` -> `submitted` -> `under_review` -> `confirmed` -> `outbound_picking` -> `dispatched` -> `delivered` (or `partially_delivered` / `cancelled`).
  * **End-to-End Client Communication Thread (`المراسلات المباشرة`):**
    * Contextual messaging on items, custom goods requests, orders, dispatches, and returns—supporting text, attachments/photos, structured price/quantity offer cards, and one-click client acceptance/rejection.
  * **Client Return, Refund & Billing Deduction Requests (`طلبات الإرجاع والاسترداد والخصم`):**
    * Allow buyers to request full or partial unit returns or commercial billing allowances against delivered orders, select preferred settlement (`billing_deduction` / `cash_bank_refund` / `replacement`), attach photos/reasons, and track approval status.
  * **Arabic RTL Portal UI:** Build commercial RTL views with `dd / mm / yyyy` dates, `تحديث` refresh with loading state and timestamp, RTL `PDF` / `Print` / `Excel` exports, `⋮` action menus with confirmations, and safe bottom padding.
* **Exit Gate:** `npm run typecheck` and portal isolation/E2E-chat/returns/workflow tests pass; Phase 3 Completion Report delivered.

---

### Phase 4 — Core 2: Submission Triage, Inbound GRN, Outbound Pick/Pack/Split, Dispatch & Returns/Deductions Engine

**Objective:** Connect client submissions, E2E communication, and return/refund/deduction requests to commercial sales triage/pricing/SKU mapping, supplier purchasing and GRN receiving, warehouse picking/packing/bulk-to-partial splitting, dispatch manifests/POD, and balanced double-entry ledger postings.

* **Tasks & Deliverables:**
  * **Submission Triage, SKU Mapping & E2E Negotiation:** Enable staff to review client submissions, map custom client-registered goods to existing SKUs or promote them into the commercial catalogue (configurable via the Per-Item Control Panel), apply/override special offers and bulk/partial prices, send interactive offer updates in the E2E thread, enforce credit/ATP checks, and atomically reserve `reservedBaseQty` upon confirmation.
  * **Inbound (`PO` -> `GRN`):** Implement `/api/ops/inbound` (commercial suppliers/vendors, `PO`, `GRN` receiving & stock-in posting: `po_draft` -> `po_sent` -> `grn_receiving` -> `grn_posted`) updating `onHandBaseQty` and payables/inventory entries.
  * **Outbound (`Pick / Pack / Split / Stage`):** Implement `/api/ops/outbound` (`pending_pick` -> `picking` -> `packed_staged`) supporting bulk-to-partial unit splitting, option/variant verification, short-pick flagging, and atomic movement from `reservedBaseQty` to `outboundStagedBaseQty`.
  * **Dispatch (`Trips / Manifests / POD / Partial Returns`):** Implement `/api/ops/dispatch` (`trip_planned` -> `in_transit` -> `delivered` / `partial_return`) with driver/vehicle assignment, manifests, POD/partial return handling, stock deduction, COGS/settlement postings, audit logs, and live status sync back to Core 1.
  * **Returns, Refunds & Billing Deductions Processing (`/api/ops/returns`):**
    * Implement RMA intake, warehouse QC inspection (`restock` vs. `damaged/scrap`), **Credit Note / Billing Deduction** application against open AR invoices or client credit balance, **Cash/Bank Refund** disbursement linked to Treasury, or **Replacement Order** creation—posting balanced double-entry journals (`Sales Returns & Allowances`, `Commercial Discounts/Deductions`, `Inventory/COGS` reversal on restock, `AR`/`Treasury` adjustment) without mutating `POSTED` entries.
* **Exit Gate:** `npm run typecheck` and end-to-end Flow A, Flow B, Flow C & Flow D (returns/refunds/deductions) tests pass; Phase 4 Completion Report delivered.

---

### Phase 5 — Sub-Ledger Controls, Statutory Reporting & Commercial Accounting Completeness

**Objective:** Close remaining sub-ledger, approval, period-close, tax, and reporting gaps—and complete a final sweep removing any residual agricultural wording from financial statements, disclosures, and exports.

* **Tasks & Deliverables:**
  * **Approvals & Period Governance:** Enforce approval routing across high-value price/offer overrides, large returns/refunds/billing deductions, and stock write-offs, plus monthly/period close controls (`AccountingPeriod` open/soft-close/hard-close) integrated with posting and period-end checklists.
  * **AR/AP & Inventory/GL Integration:** Enforce customer credit limits and 3-way matching tolerances (`PO` vs. `GRN` vs. bill/invoice), prevent duplicate collection documents, support credit/debit notes, billing deductions, and multi-invoice allocations, and keep inventory/COGS/GL reconciled.
  * **Statutory Statements & Tax/Asset Controls:** Add Cash Flow Statement, Statement of Changes in Equity, commercial disclosure notes, AR/AP aging (reflecting applied credit notes & deductions), GL/voucher drill-down, VAT/withholding tax adjustments on returns/deductions, and fixed asset/depreciation controls where applicable.
* **Exit Gate:** `npm run typecheck`, ledger reconciliation assertions, and accounting/reporting tests pass; Phase 5 Completion Report delivered.

---

### Phase 6 — Multi-Device Sync, GFS Backups, Packaging & `trading-ye.online` Production Rollout

**Objective:** Harden offline/multi-device sync and tenant-scoped GFS backups, verify build leak/admin/agricultural-copy gates, reconcile documentation, and roll out cleanly on `trading-ye.online`.

* **Tasks & Deliverables:**
  * **Offline Sync & Tenant GFS Backups:** Verify local SQLite/IndexedDB sync queues (including offline control-panel edits, E2E messages, and RMA drafts), idempotency keys, conflict resolution, and tenant-scoped GFS backup/restore scripts without cross-tenant or `uas-qat` collisions.
  * **Build, Leak & Domain-Purity Gate Verification:** Run End User portal, mobile (`./out`), and desktop build checks (`LEAK_CHECK=0`, `ADMIN_CHECK=0`) confirming zero superadmin/platform-admin leakage, zero internal cost/margin exposure, zero secrets, and zero residual agricultural UI branding.
  * **Production Deployment on `https://trading-ye.online`:** Reconcile `docs/01`–`docs/04`, build standalone output, sync `public/` and `.next/static/` into `.next/standalone`, reload/restart `trading-ye.service` on `127.0.0.1:3010`, and verify `https://trading-ye.online` while leaving `/var/www/uas-qat` (`uas-qat.service`) and `/opt/eventledger/app` (`eventledger-*`) completely untouched.
* **Exit Gate:** Full typecheck, build/leak checks, ledger balance check (`∑ Debits ≡ ∑ Credits`), and live `https://trading-ye.online` health check pass; Phase 6 Completion & Rollout Report delivered.
