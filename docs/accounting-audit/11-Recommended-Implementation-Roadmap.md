# 11 — Recommended Implementation Roadmap

**Audit Date:** 2026-12-06 | **Baseline:** Git `3210bc5` (`/var/www/trading-ye`)  
**Current Score:** `42.40 / 100` (`محدود / Limited`) — **LIVE GO-LIVE BLOCKED**

This dependency-ordered roadmap provides a concrete, staged engineering and accounting remediation plan. *Per strict audit rules, no changes have been applied yet.*

---

## Phase 0 — Immediate Emergency Production Lockdown (24–48 Hours / Stop-Bleeding)
**Goal:** Eliminate active remote takeover vectors, live secret fallbacks, and live database corruption before any production accounting activity continues.

1. **Fix Production Environment Secrets & Purge Hardcoded Fallbacks:**
   - Align `.env.production` and `authSession.ts` / `clientAuth.ts` / `outboxService.ts` / `bankWalletGateway.ts` so they require non-empty `UAS_SESSION_SECRET`, `UAS_CLIENT_PORTAL_SECRET`, and `UAS_WEBHOOK_SECRET` (minimum 32 chars) and **throw hard startup errors** in production instead of falling back to `"uas-enterprise-hmac-session-secret-2026"` or `"uas-default-webhook-hmac-secret-2026"`.
2. **Lock Down Voice-Gate & Unauthenticated Endpoints:**
   - Make `TRADING_YE_GATE_TOKEN` mandatory with constant-time comparison (`crypto.timingSafeEqual`) in `/api/internal/voice-gate/execute`, wrap it in `withTenantRoute`, and remove hardcoded `SUPERADMIN` bypasses for unlicensed/unauthenticated callers.
   - Add strict session auth + RBAC to `/api/voice-gate`, `/api/support/chat`, `/api/system/settings` (`GET`), `/api/portal/thread-file/[tenantKey]/[filename]`, and `/api/public/vision-attachment/[tenantKey]/[filename]`.
   - Enforce `showPublicMetrics` / `showPublicVerify` in `/api/public/verify` and block sequential document enumeration.
   - Add an explicit Nginx `location ^~ /api/internal/` `deny all;` rule on `trading-ye.online`.
3. **Quarantine `POOLED_RLS` & Live DB Hygiene:**
   - Disable `POOLED_RLS` tenant provisioning until `setTenantRlsContextTx()` is wired on every transaction, `NULL` bypass is removed, and RLS covers all 86 tables.
   - In `trading_ye_prod`: resolve unbalanced test entry `JV-2026-00015` via an audited reversing/correcting entry (or quarantine in a dedicated test-cleanup migration), link the 12 `2026` `AccountingPeriod` rows to `FY-2026`, reconcile `tenants_registry.json` with `public.tenants` (`kamel`), and create `FY-2026` + 12 periods in `trading_ye_alnsyry`.
   - Revoke `CREATEDB` from `trading_ye_user` in production and add an automated test guard refusing to run any test when `DATABASE_URL` points to `trading_ye_prod`.

---

## Phase 1 — Ledger, Closing, Multi-Currency & Database Integrity Hardening (Weeks 1–3)
**Target Domains:** Core Accounting, GL, Closing, DB Integrity, Internal Controls (`Score impact: ~42 -> ~68`)

1. **Fix Post-Rollover Double-Counting Across All Engines:**
   - Refactor `getCoaTreeWithBalances()`, Trial Balance, `syncTreasuryBalancesFromGlTx()`, `getTreasuryLedgerAndReconcile()`, `collectOpenFxPositions()`, `generateCashFlowStatement()`, and `generateStatementOfChangesInEquity()` to share a single `latestOpeningEntry` anchor and properly exclude rolled-over prior-year profit from Year-2 `contributedEquity` deltas.
2. **Eliminate Journal Lifecycle & Approval Bypasses:**
   - Restrict `entryType: "OPENING"` to internal closing/migration services (never callable via `POST /api/accounting/journal` into closed periods/years).
   - Block editing lines/amounts on `PENDING_APPROVAL` and `POSTED` entries (`updateJournalEntry`); require `reverseJournalEntry()` with atomic `updateMany({ where: { id, isReversed: false } })` and block reversing `DRAFT`/`PENDING_APPROVAL`/`REVERSAL`/subledger-owned JEs directly.
   - Defer ALL Stock, Treasury, and PO mutations until `ApprovalRequest` is `APPROVED`; validate period & FY locks inside `decideApprovalRequest()`; roll back cleanly on `REJECTED`.
   - Block `sourceType: "MANUAL"` postings to Control Accounts (`1121*`, `2111*`, `113*`, `215101`, `114301`, `214101`, `214201`) and block posting to `isActive=false` / `archivedAt != null` accounts.
3. **Database & Migration Hardening:**
   - Generate a clean reconciled baseline + delta migration covering all **41 missing columns** so `prisma migrate deploy` matches `schema.prisma` 100%.
   - Add PostgreSQL deferred constraint trigger enforcing `SUM(debit) = SUM(credit)` and `SUM(debitBase) = SUM(creditBase)` on `POSTED` entries, `CHECK` constraints (`debit >= 0`, `credit >= 0`, single-sided lines), and append-only triggers on `ImmutableAuditLog`.
   - Replace dangerous `onDelete: Cascade` on financial subledgers with `onDelete: Restrict`; add missing FKs (`journalEntryId`, `TreasuryTransaction.treasuryId`) and missing indexes on `JournalEntryLine(journalEntryId, accountId, costCenterId)`, `JournalEntry(date, status, sourceType, sourceId)`, and audit tables.
   - Fix `idempotencyGuard.ts` using DB atomic reservation (`INSERT ... ON CONFLICT`) scoped by `(tenantId, method, path, idempotencyKey, bodyHash)`.
4. **Harden Closing & RBAC Controls:**
   - Remove `canConfigureApprovals` from `CHIEF_ACCOUNTANT` (or enforce `allowSelfApproval` immutably `false` for non-owners) and remove `canLockPeriod` / null-rule GL approval from `PROJECT_MANAGER`.
   - Enforce `runPeriodCloseChecklist` before `HARD_CLOSED` (guard `forceClose` to `SUPER_ADMIN` with mandatory audit reason), close/create monthly `AccountingPeriod` rows during year-end rollover, fix `Math.abs(grp.netForeign)` sign flip, and remove unbounded Retained Earnings plug.
   - Fix `POST /api/audit/log` (`EXTERNAL_AUDITOR` write block), `POST /api/sync/push` (module RBAC + GL posting), `POST /api/ai/agent` (`canManageTreasury` + signed action tokens + idempotency), and `POST /api/system/restore` (auth before disk read; exclude `ImmutableAuditLog` overwrite).

---

## Phase 2 — Subledger-to-GL Integrity, Multi-Currency FX & Tax Accuracy (Weeks 4–6)
**Target Domains:** AR, AP, Cash/Bank, Inventory, Multi-Currency, Tax, ERP Integration (`Score impact: ~68 -> ~80`)

1. **Rebuild Symmetric Document Void / Reversal & Edit Flows:**
   - Add proper void/credit-note workflows for `SalesInvoice` and `ReceiptVoucher`.
   - Fix `updateSaleTransactionAtomic`, `DELETE /api/sales/[id]`, `DELETE /api/installments`, `PATCH/DELETE /api/procurement/bills`, `PATCH/DELETE /api/procurement/payments`, and `portalService` post-handover edits/handover (`unitId`, `CREDIT_NOTE` preservation, VAT/WHT, COGS/inventory layer reversal, multi-invoice/multi-bill `allocationsJson` reversal).
   - Fix `POST /api/audit/adjustments` (signed debit/credit direction, proper accounts, period/approval enforcement).
2. **Fix Bank Gateway & Inventory-to-GL Gaps:**
   - In `bankWalletGateway.ts`: eliminate `PAYMENT_VOUCHER` double-posting, update `VendorBill`/`WorkerWageEntry` when dispatching against them, move HTTP `fetch()` outside `prisma.$transaction` (state machine `INITIATED -> SENT -> CONFIRMED/FAILED`), and add FX checks on limits.
   - Wire GL posting into all 7 unposted stock paths (`inventory/items`, `catalogImportEngine`, `commercial/ops`, `ops/inventory/control`, `inventory/movements`, `HarvestInventoryBatch`, Core 2 replacement dispatches).
   - Fix foreign-currency GRNs (multiply PO prices by `exchangeRate`), fix Core 2 FIFO COGS (`core2OpsService.ts:2380`), and fix negative-stock WAC recovery (`multiUnitInventoryEngine.ts:85`).
   - Route AI/OCR document posting through subledger services (`postSalesInvoice`/`postVendorBill`/`postCustomerReceipt`/`postVendorPayment`), remove hardcoded `530/2000` FX, and eliminate duplicate `ApprovalRequest` creation.
3. **Fix Multi-Currency FX & Tax Engines:**
   - Rewrite `getExchangeRateToYER(currency, txDate)` to resolve `ExchangeRate` by `rateDate <= txDate`, forbid silent `rate = 1` fallbacks, stop overwriting spot `CurrencyRate` on backdated entries, and pass configured `defaultCurrency` instead of hardcoded `"YER"`.
   - Fix realized FX calculation to iterate every entry in `allocations[]` using strictly the settled foreign amount (never dividing unapplied overpayments).
   - Restrict `fx-revaluation` to **monetary accounts only** (Cash/Bank, AR, AP, Monetary Loans — excluding Inventory, Fixed Assets, Advances), enforce `asOfDate`, ignore client-supplied `positions`, require server recalculation, add next-period auto-reversal, and sync Treasury balances.
   - Route Sales WHT to a dedicated WHT Receivable account (`1144xx`, NEVER `114301` Input VAT), honor `TaxCode` configured GL accounts on bills/invoices, exclude unapproved docs from `generateTaxSummaryReport`, and build a full **Tax Codes & Rates Configuration UI**.

---

## Phase 3 — Financial Reporting, Reconciliation & UI/UX Polish (Weeks 7–9)
**Target Domains:** Financial Reporting, Cost Accounting, UI/UX (`Score impact: ~80 -> ~86`)

1. **Fix Statutory Statements & Exports:**
   - Fix Income Statement to include ALL `EXPENSE` accounts (`51*` COGS, `52*` Selling/Opex, `53*–59*` Admin/Other) so P&L Net Profit === Balance Sheet Net Profit.
   - Fix `generateAgingReport` and `runSubLedgerReconciliation` to reconstruct point-in-time historical `asOfDate` balances from ledger/settlement history, remove zero-flooring of unapplied customer/vendor advances, lower reconciliation tolerance from `1` to `0.01`, and fix `arDaysDso`/`apDaysDpo` period-days multiplier.
   - Fix Cash Flow prefix coverage (`115*`, `13*`, `23*`) and Direct CF `TREASURY_TRANSFER` fee tracking.
   - Fix `excelExport.ts` (leaf-only TB totals + full P&L lines), fix PDF printing across all 14 `FinancialReportsTab` tabs + include `currentYearNetProfit` on Balance Sheet PDF, wire or remove the dead FX presentation toggle, add `isReversed` to `GET /api/accounting/journal`, remove `"2026-11-10"` hardcoded dates and dummy CSV beneficiary, align `DashboardTab` profit with GL, and add pagination + debounced report loading.
2. **Fix Fixed Assets & Cost Center Gaps:**
   - Route `VENDOR_AP` fixed-asset acquisition through `VendorBill` (and credit disposal through `SalesInvoice`), support FX treasuries, implement pro-rata depreciation, fix `Note 5`, and build UI for Asset Disposal, Schedule, and Cash/AP funding.
   - Add parent roll-up to `costCenterProfitAndLoss()`.

---

## Phase 4 — Commercial Enterprise Capabilities & QA Automation (Weeks 10–14)
**Target Domains:** Budgeting, AR/AP/Cash Controls, IAS/IFRS Compliance, Testing (`Score impact: ~86 -> 92+`)

1. **Commercial Must-Haves:**
   - Persistent `BankReconciliationStatement` model + GL-aware auto-matching.
   - Cheques & Post-Dated Cheques (PDC) register + Petty Cash imprest management.
   - Duplicate Supplier Invoice Number detection (`(vendorId, supplierInvoiceNo)`).
   - Bad Debt Provision (IFRS 9 ECL matrix) & Write-off/Recovery workflow + separated Customer/Vendor Advance accounts (`213101` / `1141xx`).
   - Landed Cost allocation (freight/customs onto `InventoryLot`) & IAS 2 NRV write-down engine.
   - GL Account & Cost-Center Monthly Budgeting + Budget Control alerts.
   - Recurring & Auto-Reversing Journal templates; SaaS Billing GL + IFRS 15 Deferred Revenue integration.
2. **Automated Testing Overhaul:**
   - Isolate all 16 live-DB tests into ephemeral per-run PostgreSQL schemas/DBs with automatic teardown.
   - Add real DB concurrency tests (stock overselling, receipt overpayment, double-reversal), post-rollover Cash Flow/Equity/TB regression tests, historical `asOfDate` aging/reconciliation tests, multi-currency rounding/revaluation tests, real HTTP `proxy.ts` security tests, and Playwright E2E tests for core accounting workflows.

---

## Phase 5 — Optional / Scope-Dependent Enterprise Extensions (Backlog)
- Multi-Company Consolidation & Intercompany Eliminations (`M`)
- Point of Sale (POS) shift/Z-report module (`P.04`)
- Full HR & Salaried Payroll + IAS 19 EOSB (`P.05`, `P.06`)
- Fixed Asset Revaluation / Impairment / Components (`IAS 16/36`) & IFRS 16 Lease schedules
