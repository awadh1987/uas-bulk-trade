# 01 — Executive Summary: Enterprise Accounting & ERP Audit

**Target System:** `/var/www/trading-ye` (`trading-ye.online`, `trading-ye.service` on `127.0.0.1:3010`)  
**Audit Date:** 2026-12-06  
**Codebase Baseline:** Git `HEAD` `3210bc5` (`feat(trading): consolidate commercial sector defaults and remove harvest mode`)  
**Audit Mode:** Strict Independent **READ-ONLY** Inspection (Zero code, config, migration, or database record mutations)  
**Databases Inspected (Read-Only):** `trading_ye_prod` (`public` + 5 leftover schemas) and `trading_ye_alnsyry` (`alnsyry` tenant DB)  
**Untouched Sibling Workloads Verified Active:** `/var/www/uas-qat` (`uas-qat.service`), `/opt/eventledger` (`eventledger-api.service`, `eventledger-web.service`, `eventledger-worker.service`)

---

## 1. Overall Audit Verdict

| Metric | Result |
|---|---|
| **Weighted Overall Score** | **42.40 / 100** |
| **Maturity Tier** | **محدود (Limited)** *(40% – < 60%)* |
| **Production Go-Live Readiness** | **BLOCKED / NO-GO FOR LIVE ENTERPRISE ACCOUNTING** |
| **Critical Defects Identified** | **22 Critical Defects** across Ledger, Closing, FX, Tax, Reports, Subledgers, DB, and Security |

> **Audit Override Rule:** Even if individual sub-components (such as the 6-generation Chart of Accounts tree, Core 2 warehouse logistics, or Prisma `numeric(65,30)` schema typing) score higher locally, the weighted average of **42.40%** does **not** mask critical defects in posting integrity, balance accuracy, period locking, financial reporting, or security/tenant isolation. Under current defects, balances and statutory financial statements **cannot be trusted** after edits, deletions, multi-currency transactions, or fiscal year-end closing.

---

## 2. Audit Methodology & Epistemic Classification

Every finding in the 12 deliverables is traced across UI (`src/components/*`), API (`src/app/api/*`), Application/Domain (`src/lib/*`), Database (`prisma/schema.prisma`, `prisma/migrations/*`, live PostgreSQL catalogs), and Tests (`tests/*.test.ts`), and classified strictly into:
- **PROVEN FACTS:** Directly verified in source files (`file:line`), configuration, or read-only PostgreSQL queries.
- **CONCLUSIONS:** Deductive engineering/accounting consequences derived directly from proven facts.
- **RISKS:** Quantified operational, financial, or security exposure if left unaddressed.
- **NOT VERIFIED:** Items intentionally not executed or outside `/var/www/trading-ye` (explicitly listed in Section 6 below).

---

## 3. Top 12 Critical Blockers (Go-Live Stoppers)

| # | Blocker | Severity | Proven Evidence | Financial / Security Impact |
|---|---|---|---|---|
| 1 | **Live Unbalanced `POSTED` Journal Entry & Zero DB Constraints** | `CRITICAL` | Live `trading_ye_prod.public."JournalEntry"` `JV-2026-00015` (`status='POSTED'`, Debit `700.00`, Credit `0.00`, variance `+700.00`); `pg_constraint` `contype='c'` = `0` rows; `information_schema.triggers` = `0` rows; caused by `tests/accountingCore6GenAndCostCenter.test.ts:62-66` | Live production GL is out of balance; DB allows orphan single-sided lines and arbitrary deletions |
| 2 | **Hardcoded Fallback Secrets Active in Live Production** | `CRITICAL` | `.env.production` has `UAS_SESSION_SECRET=UNSET`, `UAS_VENDOR_ADMIN_TOKEN=UNSET`, `UAS_CLIENT_PORTAL_SECRET=UNSET`, `UAS_WEBHOOK_SECRET=UNSET` (sets `SESSION_SECRET`/`JWT_SECRET` instead); `src/lib/authSession.ts:21-30`, `src/lib/clientPortal/clientAuth.ts:126-138`, `src/lib/treasury/bankWalletGateway.ts:552-555` | Staff sessions, client portal tokens, and inbound bank webhooks use known hardcoded secrets (`uas-enterprise-hmac-session-secret-2026`, `uas-default-webhook-hmac-secret-2026`) |
| 3 | **Unauthenticated Public Voice-Gate Takeover Chain** | `CRITICAL` | `.env.production`: `TRADING_YE_GATE_TOKEN=UNSET`, `TRADING_YE_GATE_URL=UNSET`; `python3` active on `127.0.0.1:8765`; Nginx proxies all `/`; `src/app/api/voice-gate/route.ts:20-78` (no auth); `src/app/api/internal/voice-gate/execute/route.ts:19-25,67,90-93` (fail-open + `SUPERADMIN`) | Unauthenticated callers can reach `/api/internal/voice-gate/execute` to provision free tenants, mint Ed25519 licenses, and inject approval requests |
| 4 | **Year-End Rollover Doubles All Balance Sheet, Treasury & FX Balances** | `CRITICAL` | `src/lib/fiscalYearClosingEngine.ts:855-870` posts Year-2 `OPENING` while Year-1 BS remains `POSTED`; `src/lib/accounting/ledgerService.ts:3370-3393,3427-3456,4022-4065,4240-4244` & `src/app/api/accounting/fx-revaluation/route.ts:28-41` omit `latestOpeningEntry.date` anchor | COA tree, Trial Balance, Treasury sync, Treasury reconcile, and FX positions double immediately upon fiscal year close |
| 5 | **Period & Closed Fiscal Year Lock Bypasses + TOCTOU Approval Tampering** | `CRITICAL` | `ledgerService.ts:668-673` & `journal/route.ts:188-209` (`entryType:"OPENING"` skips locks & approvals); `approvalEngine.ts:550-591` (skips period lock on approve); `ledgerService.ts:4515-4519` (`PENDING_APPROVAL` lines editable); `1429-1498,2159-2321,2769-2802,2921-2958` (mutates stock/treasury before approval) | Closed periods/years can be posted to; pending journals can be modified mid-approval; rejected requests leave mutated Treasury/Stock |
| 6 | **Cash Flow (IAS 7) & Changes in Equity Broken After Rollover** | `CRITICAL` | `src/lib/accounting/statutoryReportsEngine.ts:134-140` (Financing CF double-counts prior-year net profit); `244-262` (Equity statement double-counts prior-year net profit & sets `isReconciled: false`) | Statutory Cash Flow and Equity statements fail reconciliation in every post-rollover period |
| 7 | **Income Statement Silently Drops Expense Accounts Outside `51/52/53`** | `CRITICAL` | `ledgerService.ts:3459-3475` vs `3625-3630` | Any `EXPENSE` account with prefix `54*`, `55*`, `59*`, `6*` is excluded from P&L Net Profit while included in Balance Sheet Net Profit |
| 8 | **Broken Multi-Currency FX Rates, Skipped Realized FX & Invalid Revaluation** | `CRITICAL` | `ledgerService.ts:262-270` (ignores date/ExchangeRate, falls back to `1`); `1674-1676, 2473-2475` (skips `allocations[]`, divides total YER by allocated FX); `fx-revaluation/route.ts:28-50,66-67,159-161` (revalues non-monetary assets, trusts client `positions`, ignores `asOfDate`) | Severe FX gain/loss distortion, non-IAS-21 revaluation of inventory/fixed assets, and arbitrary client-supplied revaluation postings |
| 9 | **Sales WHT Debits Input VAT (`114301`) & Tax Codes Ignored on Posting** | `CRITICAL` | `ledgerService.ts:1299,1310,2059-2070,2083`; `src/lib/accounting/taxEngine.ts:204-254,310-319` | Customer WHT falsely reduces Net VAT Payable as Input VAT; `TaxCode` GL accounts ignored; unapproved docs counted in tax report |
| 10 | **Subledger-to-GL Corruption on Edits, Deletes, Bank Dispatch & 7 Stock Paths** | `CRITICAL` | `ledgerService.ts:5021-5227` (`updateSaleTransactionAtomic`); `sales/[id]/route.ts:111-207`; `installments/route.ts:286-362`; `bankWalletGateway.ts:184-736`; `core2OpsService.ts:1374-1520,2380,2415`; `inventory/items/route.ts`, `catalogImportEngine.ts`, `ops/inventory/control/route.ts` | Duplicate AR invoices, double cash receipts, orphaned COGS/receipt GL, double-posted payments, foreign GRNs off by 425–1620x, and 7 stock paths with zero GL |
| 11 | **Direct Manual Posting to Control Accounts & Broken Historical `asOfDate` Reports** | `CRITICAL` | `ledgerService.ts:653-870` (no block on `MANUAL` posting to AR/AP/Inventory/Tax); `reconciliationEngine.ts:59-121` & `statutoryReportsEngine.ts:343-457` (read live `balanceDue`/`StockBalance`/`TreasuryAccount` for historical `asOfDate`) | Manual entries break AR/AP/Inventory tie-out; historical aging and reconciliation are mathematically invalid |
| 12 | **`POOLED_RLS` Multi-Tenant Isolation Fail-Open & Cross-Tenant Leaks** | `CRITICAL` | `src/lib/tenant/tenantDbManager.ts:316-374` (`setTenantRlsContextTx` dead code, RLS allows `NULL`, covers only 7/86 tables); `idempotencyGuard.ts:56`; `/api/support/chat`, `/api/public/verify`, `/api/portal/thread-file/*`, `/api/public/vision-attachment/*` | Any tenant in `POOLED_RLS` has zero isolation; unauthenticated endpoints expose diagnostics, metrics, sequential documents, and uploaded files |

---

## 4. 16-Domain Scoring Matrix (Weighted Out of 100)

**Scoring Tier Scale:**  
`< 40%`: **ضعيف (Weak)** | `40% – < 60%`: **محدود (Limited)** | `60% – < 75%`: **متوسط (Moderate)** | `75% – < 90%`: **متقدم (Advanced)** | `90% – 100%`: **متقدم جداً (Very Advanced)**

| # | Domain | Weight | Weight Justification | Score / 100 | Weighted Score | Tier (AR / EN) |
|---|---|---:|---|---:|---:|---|
| 1 | **Accounting Core (Foundation & Config)** | 8% | Governs COA hierarchy, control accounts, numbering, settings, and currency precision | 58 | 4.64 | محدود (Limited) |
| 2 | **General Ledger** | 10% | Core double-entry engine, lifecycle, reversals, balances, and auditability | 52 | 5.20 | محدود (Limited) |
| 3 | **AR & AP** | 10% | Primary commercial trading subledgers (invoices, bills, receipts, payments, aging, 3-way match) | 54 | 5.40 | محدود (Limited) |
| 4 | **Cash & Bank** | 8% | Multi-currency vaults/banks, transfers, reconciliation, gateway payouts, cash flow | 46 | 3.68 | محدود (Limited) |
| 5 | **Multi-Currency** | 6% | Critical in Yemen trading (`YER`/`SAR`/`USD`), historical rates, realized/unrealized FX | 34 | 2.04 | ضعيف (Weak) |
| 6 | **Fixed Assets** | 4% | Supporting asset register, depreciation, and disposals | 48 | 1.92 | محدود (Limited) |
| 7 | **Cost Accounting** | 5% | Branch/warehouse/project P&L, lot/batch tracking, cost centers | 44 | 2.20 | محدود (Limited) |
| 8 | **Budgeting** | 3% | Enterprise planning & budgetary control (present only on projects) | 12 | 0.36 | ضعيف (Weak) |
| 9 | **Tax Management** | 5% | VAT/WHT compliance, GL tax account routing, returns, tax summary | 38 | 1.90 | ضعيف (Weak) |
| 10 | **Financial Closing** | 7% | Period locking, month-end checklists, year-end P&L close and safe rollover | 36 | 2.52 | ضعيف (Weak) |
| 11 | **Financial Reporting** | 8% | Trial Balance, P&L, Balance Sheet, Cash Flow, Equity, Disclosures, Exports | 42 | 3.36 | محدود (Limited) |
| 12 | **Consolidation** | 2% | Multi-company consolidation (not needed for single-company, essential for groups) | 0 | 0.00 | ضعيف (Weak) |
| 13 | **Internal Controls** | 8% | Authentication, RBAC, SoD, approvals, audit trail immutability, multi-tenancy | 35 | 2.80 | ضعيف (Weak) |
| 14 | **ERP Integration** | 6% | Sales, Purchasing, Inventory, Core 2 Logistics, Expenses, Wages, Portal, Banking | 45 | 2.70 | محدود (Limited) |
| 15 | **Technical Integrity** | 6% | Decimal precision, DB constraints/indexes, ACID/idempotency, schema/migration hygiene | 40 | 2.40 | محدود (Limited) |
| 16 | **Testing & Quality** | 4% | Automated verification depth, isolation safety, concurrency/regression coverage | 32 | 1.28 | ضعيف (Weak) |
| **TOTAL** | **Overall Audit Score** | **100%** | **Enterprise Accounting & ERP Readiness** | **42.40** | **42.40** | **محدود (Limited) — LIVE BLOCKED** |

*Note: Zero points were awarded for unverified requirements.*

---

## 5. Definitive Answers to All 15 Audit Questions (Section 12)

### 1. Is the accounting system genuinely integrated?
**Conclusion: Partially integrated on initial happy-path creation, but severely fragmented on edits, voids, bulk/warehouse operations, and auxiliary modules.**  
- **Proven Facts:** Core creation routes (`POST /api/sales/invoices`, `POST /api/procurement/bills`, `POST /api/sales/receipts`, `POST /api/procurement/payments`, `POST /api/expenses`, `POST /api/workers`) invoke centralized wrappers in `src/lib/accounting/ledgerService.ts`. However, **7 inventory entry points** mutate `StockBalance`/`InventoryLot` with **zero GL posting** (`POST /api/inventory/items`, `catalogImportEngine.ts:904-951`, `commercial/ops` `CREATE_INBOUND_GRN`, `ops/inventory/control` `RECEIVE`/`DISPATCH_COMMIT`/`ADJUST(+)`, `inventory/movements` with `postGl: false`, `HarvestInventoryBatch`, and Core 2 replacement dispatches at `core2OpsService.ts:2415`). SaaS subscription billing (`subscriptionService.ts`) writes JSON files with zero GL integration, AI OCR/agent posts raw JEs without creating subledger documents (`extract-document/post`, `agentServerExecutor.ts:1172,1266`), and `POST /api/sync/push` (`syncEngine.ts:643-727`) inserts `OperatingExpense`, `WorkerWageEntry`, and `SaleTransaction` rows with zero GL journals.

### 2. Which accounting modules exist?
**Proven Facts:** The following modules exist across schema, service, API, and/or partial UI layers:
- **Accounting Foundation & 6-Generation COA** (`coaCatalog.ts`, `accountingCoreEngine.ts`, `accountingSettings.ts`)
- **General Ledger & Journal Entries** (`ledgerService.ts`, `/api/accounting/journal`, `GeneralLedgerTab.tsx`)
- **Accounts Receivable (AR)** (`Customer`, `SalesInvoice`, `ReceiptVoucher`, `InstallmentVoucher`, Client Portal `portalService.ts`/`paymentGateService.ts`)
- **Accounts Payable (AP)** (`Vendor`, `PurchaseOrder`, `GoodsReceipt`, `VendorBill`, `PaymentVoucher`, `ProcurementTab.tsx`)
- **Cash, Bank & Treasury** (`TreasuryAccount`, `TreasuryTransaction`, `BankPaymentDispatch`, `/api/treasury/*`, `TreasuryTab.tsx`, `bankWalletGateway.ts`)
- **Multi-Currency & FX Revaluation** (`Currency`, `CurrencyRate`, `ExchangeRate`, `multiCurrencyEngine.ts`, `/api/accounting/fx-revaluation`, `MultiCurrencyFxPanel.tsx`)
- **Fixed Assets** (`FixedAsset`, `FixedAssetDepreciation`, `fixedAssetEngine.ts`, `/api/accounting/fixed-assets`)
- **Cost Centers & Project Accounting** (`CostCenter`, `Project`, `SubProject`, `accountingCoreEngine.ts`)
- **Tax Engine (VAT/WHT)** (`TaxCode`, `TaxRate`, `taxEngine.ts`, `/api/accounting/taxes`)
- **Fiscal Years, Periods & Closing** (`FiscalYear`, `AccountingPeriod`, `periodEngine.ts`, `fiscalYearClosingEngine.ts`)
- **Statutory Financial Statements & Reconciliation** (`statutoryReportsEngine.ts`, `reconciliationEngine.ts`, `FinancialReportsTab.tsx`)
- **Approvals, Audit Logs & Multi-Tenancy Infrastructure** (`approvalEngine.ts`, `AuditLog`, `ImmutableAuditLog`, `tenantDbManager.ts`)

### 3. Which modules are completely missing?
**Proven Facts:**
- **Multi-Company Consolidation & Intercompany Accounting** (0 tables, 0 services, 0 elimination/translation logic).
- **GL/Account-Level & Period-Level Budgeting & Budgetary Control** (only scalar `Project.budgetTotal` and `SubProject.budget` exist).
- **Point of Sale (POS)** (no registers, shifts, Z-reports, or cash over/short).
- **Human Resources (HR) & Enterprise Payroll** (no employee master, contracts, salaries, leave accruals, end-of-service indemnity, or statutory payroll deductions; only daily `WorkerWageEntry` exists).
- **Manufacturing / Assembly Accounting** (no BOM, Work Orders, WIP `113xxx`, or overhead absorption).
- **Recurring & Auto-Reversing Journal Schedules**.
- **Cheque & Post-Dated Cheque (PDC) Management**.
- **Petty Cash Imprest Management**.
- **Bad Debt Provision (IFRS 9 ECL) & AR Write-Off Workflows**.
- **Duplicate Vendor Invoice Number Detection & AP Batch Payment Scheduling**.
- **IAS 2 NRV Valuation, IAS 16 Revaluation/Components, IAS 36 Impairment, IFRS 16 Leases, Cash Flow Forecasting, and Suspense Accounts**.
- **Tax Codes Configuration UI** (backend API `/api/accounting/taxes` exists, UI is completely absent).

### 4. Which modules are partially implemented?
**Proven Facts:**
- **Fixed Assets:** Register, acquisition, SL/DDB depreciation, and disposal exist in backend; missing asset transfers, CIP capitalization, pro-rata depreciation, revaluation/impairment, AP subledger bill creation (`VENDOR_AP` skips `VendorBill`), and UI lacks Disposal, Schedule, and Cash/AP funding selection (`FinancialReportsTab.tsx:569`).
- **Cost & Management Accounting:** 6-generation `CostCenter` hierarchy and flat P&L report exist, but child cost centers do not roll up (`accountingCoreEngine.ts:508-526`), Profit Centers and overhead allocation rules do not exist.
- **Budgeting:** Project/Sub-Project scalar budget vs actual exists; account/cost-center/monthly budgets and encumbrance control are missing.
- **Tax Management:** VAT/WHT calculation engine and Tax Summary report exist, but UI is missing, `TaxCode` GL accounts are ignored by `postVendorBill`/`postSalesInvoice`, and tax filing/locking/exemptions are absent.
- **Cash & Bank Reconciliation:** Reconciliation toggle and CSV/Excel import preview exist, but reconciled flags are lost after 25 `AuditLog` entries (`ledgerService.ts:4266`), `autoReconcileStatementRows` ignores GL lines (`bankWalletGateway.ts:849`), and no bank rec statement model exists.
- **Contracts:** Only `ProjectAcquisitionCycle` lease contracts exist; no customer recurring billing or IFRS 15 schedules.
- **UI & Reporting Exports:** Comparative mode, FX display toggle (`FinancialReportsTab.tsx:336`), PDF printing (10 of 14 tabs), and Excel exports (`excelExport.ts`) are partially wired or broken.

### 5. Which accounting operations do not work properly?
**Proven Facts (Verified in Code / Live DB):**
1. **Editing/Deleting Quick Sales** (`updateSaleTransactionAtomic`, `DELETE /api/sales/[id]`): Duplicates AR invoices and cash receipts, fails to reverse COGS/inventory, and leaves orphaned receipt GL entries.
2. **Deleting Installments** (`DELETE /api/installments`): Never reverts `SalesInvoice.paidAmount` or `balanceDue`.
3. **Editing/Deleting AR Invoices, Receipts, AP Bills, & AP Payments** (`PATCH`/`DELETE` routes): Flips `CREDIT_NOTE` into normal invoices/bills, strips VAT/WHT/cost centers, ignores `allocationsJson` on multi-document payment deletion, and fails to reverse inventory layers on bill deletion.
4. **Bank Gateway Payouts** (`POST /api/treasury/dispatch`): Double-posts `PAYMENT_VOUCHER` payments, skips AP/Worker subledger updates, runs HTTP `fetch` inside `$transaction`, and uses a hardcoded fallback webhook secret.
5. **Fiscal Year-End Rollover** (`executeFiscalYearCloseAndRollover`): Causes post-rollover double-counting across COA tree, Trial Balance, Treasury sync, FX positions, Cash Flow, and Changes in Equity.
6. **Multi-Document Realized FX & Period-End FX Revaluation:** Skips realized FX on `allocations[]`, inflates settlement FX rate on partial allocations, revalues non-monetary accounts, ignores `asOfDate`, and trusts client-supplied `positions`.
7. **Sales WHT Posting:** Debits Input VAT (`114301`) instead of a WHT receivable account, corrupting VAT returns.
8. **Audit Adjustments (`POST /api/audit/adjustments`):** Uses `Math.abs(amountYER)` and always debits `531101` / credits Treasury, turning negative adjustments into cash outflows.
9. **Approval Rejections & Holds:** Mutates Treasury/Inventory before approval and fails to roll them back when `REJECTED`.
10. **Foreign-Currency GRNs:** Posts `DR Inventory / CR GRN-IR (215101)` without converting PO currency to YER.

### 6. Is the journal entry and posting lifecycle sound?
**Conclusion: No — critical structural and concurrency flaws compromise journal integrity.**  
- **Proven Facts:** `postJournalEntry` (`ledgerService.ts:653-965`) enforces balanced `>=2` lines in `Decimal` on happy paths, **but**:
  - `entryType: "OPENING"` bypasses `assertCommercialPostingDateOpenTx` and `evaluateAndRouteApprovalTx` (`ledgerService.ts:668, 896`), exposed directly in `POST /api/accounting/journal` (`journal/route.ts:189`).
  - `PENDING_APPROVAL` journals can have lines/amounts mutated mid-approval via `PATCH /api/accounting/journal` (`ledgerService.ts:4515-4519`).
  - `POSTED` journal narrations/references can be overwritten in-place without incrementing `revisionNumber` (`ledgerService.ts:4557-4665`).
  - `reverseJournalEntry` (`ledgerService.ts:971-1061`) lacks an atomic `updateMany` guard (allowing double-reversal race), allows reversing `DRAFT`/`PENDING_APPROVAL`/subledger/closing entries, and breaks subledger tie-out.
  - PostgreSQL has **zero `CHECK` constraints or triggers**, evidenced by live `JV-2026-00015` (`POSTED`, Debit `700`, Credit `0`).
  - `postJournalEntry` does not block `MANUAL` postings to AR/AP/Inventory/Tax control accounts or inactive/archived accounts.

### 7. Can balances and financial statements be trusted?
**Conclusion: No — balances and statements cannot be relied upon for statutory, tax, or management decisions.**  
- **Proven Facts:**
  - Live `trading_ye_prod.public` already contains an unbalanced `POSTED` entry (`JV-2026-00015`, `+700.00` variance).
  - Post-rollover, COA Tree, Trial Balance, Treasury Sync, Cash Flow (`financingCashFlow`), and Changes in Equity (`isReconciled: false`) all double-count balances or prior-year profit.
  - Income Statement silently drops any `EXPENSE` account not prefixed `51*`/`52*`/`53*` (`ledgerService.ts:3459-3475`).
  - Trial Balance Excel export (`excelExport.ts:465-466`) multiplies totals up to 6x; PDF Balance Sheet (`FinancialReportsTab.tsx:898-913`) omits `currentYearNetProfit` rows from the printed table; 10 of 14 tabs print Trial Balance instead of their own report.
  - Historical `asOfDate` Aging and Sub-Ledger Reconciliation query current live balances rather than reconstructing point-in-time balances.
  - `DashboardTab.tsx` displays client-side operational profit ignoring COGS, bills, depreciation, and unposted status filters.

### 8. Are currencies and exchange rates handled properly?
**Conclusion: No — multi-currency handling fails IAS 21 and operational accuracy requirements.**  
- **Proven Facts:** `getExchangeRateToYER()` (`ledgerService.ts:262-270`) ignores transaction date, ignores the `ExchangeRate` table, and silently falls back to `1` for any currency other than `YER/SAR/USD`. `POST /api/accounting/exchange-rates` overwrites spot `CurrencyRate` even on backdated entries. `postVendorPayment`/`postCustomerReceipt` skip realized FX on `allocations[]` and miscalculate settlement rate on partial allocations. `fx-revaluation` revalues non-monetary accounts (Inventory, Fixed Assets, Advances), ignores `asOfDate`, accepts client-fabricated `positions`, has no auto-reversal, and leaves `TreasuryAccount` out of sync. `fixedAssetEngine.ts`, Core 2 GRNs, and `portalService` amendments hardcode `YER` or `rate = 1`.

### 9. Is period and year-end closing complete?
**Conclusion: No — period locking has 6 bypass vectors and year-end rollover introduces severe data corruption.**  
- **Proven Facts:** Period locks can be bypassed via `entryType: "OPENING"`, `approvalEngine` approvals, `audit/adjustments`, `bankWalletGateway` (`assertDateNotInClosedFiscalYear` skips monthly periods), `inventoryGlBridge` (`postGl: false`), and `allowLockedAdjustment` / `forceClose`. `PROJECT_MANAGER` holds `canLockPeriod: true`. Year-end close (`fiscalYearClosingEngine.ts`) neither closes Year-1 monthly `AccountingPeriod` rows nor creates Year-2 periods, plugs unbounded imbalances into Retained Earnings, fails to revalue FX at closing rate, flips signs via `Math.abs(grp.netForeign)`, and causes Year-2 double-counting across GL/Treasury/FX/Cash Flow/Equity. Live `trading_ye_prod` has 12 `AccountingPeriod` rows all unlinked (`fiscalYearId = NULL`), and `trading_ye_alnsyry` has `0` FiscalYear and `0` AccountingPeriod rows.

### 10. Are internal controls and permissions sufficient?
**Conclusion: Critically insufficient for production or enterprise governance.**  
- **Proven Facts:** Live `.env.production` lacks `UAS_SESSION_SECRET`, `UAS_CLIENT_PORTAL_SECRET`, `UAS_WEBHOOK_SECRET`, and `TRADING_YE_GATE_TOKEN` — causing live runtime fallback to hardcoded secrets and fail-open `/api/internal/voice-gate/execute`. `/api/voice-gate`, `/api/support/chat`, `/api/public/verify`, `/api/system/settings` (GET), `/api/portal/thread-file/*`, and `/api/public/vision-attachment/*` lack authentication. SoD is broken (`CHIEF_ACCOUNTANT` can enable `allowSelfApproval`; `PROJECT_MANAGER` can approve null-rule GL entries and unlock periods). `ImmutableAuditLog` uses non-verifiable `Date.now()` 24-bit hashes, can be polluted by `EXTERNAL_AUDITOR` (`POST /api/audit/log`) or unauthenticated logout calls, and can be wiped via JSON/pg_restore (`FULL_SCHEMA_TABLE_ORDER`). `POOLED_RLS` multi-tenancy is completely fail-open.

### 11. Is cross-module integration accurate and reliable?
**Conclusion: Unreliable — subledgers and GL diverge under normal operational flows.**  
- **Proven Facts:** Seven stock workflows skip GL; foreign-currency GRNs mismatch `VendorBill` FX conversion by 425x–1620x; Core 2 replacement orders deduct stock without COGS and force WAC even under FIFO; `updateSaleTransactionAtomic`, `DELETE /api/sales/[id]`, `DELETE /api/installments`, `PATCH/DELETE` bills/payments/invoices/receipts, `executeBankOrWalletPayout`, and `fixedAssetEngine` (`VENDOR_AP`) all create direct GL-to-subledger discrepancies. `idempotencyGuard.ts` has a multi-process race condition and un-scoped in-memory cache across tenants/endpoints.

### 12. Are there core requirements of professional accounting systems that are unsupported?
**Proven Facts:** Yes — critical commercial and enterprise foundations are absent: DB-level double-entry & append-only triggers, control-account manual posting lock, proper document void/reversal across AR/AP, Cheque/PDC & Petty Cash management, Bank Reconciliation statement persistence, Bad Debt Provision (IFRS 9 ECL) & Write-offs, Duplicate Vendor Invoice Detection, Customer/Vendor Advance separation, IAS 2 NRV valuation, Recurring/Auto-Reversing journals, Account/Cost-Center Budgeting, Tax Codes UI & Tax Return locking, Consolidation, and true Payroll/HR/POS/Manufacturing.

### 13. What risks prevent adopting the system for live use?
1. **Security & Takeover Risk (CRITICAL):** Unauthenticated `/api/voice-gate` + fail-open `/api/internal/voice-gate/execute` (`SUPERADMIN` provisioning/licensing) and hardcoded active HMAC secrets.
2. **Data & Balance Corruption Risk (CRITICAL):** Zero DB constraints/triggers + live unbalanced `JV-2026-00015` + year-end rollover doubling balances + broken `PATCH`/`DELETE` subledger handlers + 7 unposted stock paths.
3. **Statutory & Tax Misstatement Risk (CRITICAL):** Broken post-rollover Cash Flow/Equity, omitted `54+` expenses in P&L, Sales WHT debiting Input VAT (`114301`), non-monetary FX revaluation, and broken historical `asOfDate` aging/reconciliation.
4. **Control & Tenant Isolation Risk (CRITICAL/HIGH):** Fail-open `POOLED_RLS`, unauthenticated info/file leaks, SoD bypasses, period lock bypasses, and tests mutating live `trading_ye_prod`.

### 14. What must be implemented first?
1. **Phase 0 (24–48h Emergency Lockdown):** Fix `.env.production` secret env names & purge hardcoded secrets; lock down `/api/voice-gate` & `/api/internal/voice-gate/execute` + Nginx `/api/internal/*` block; secure `/api/support/chat`, `/api/public/verify`, `/api/system/settings`, `/api/portal/thread-file/*`, `/api/public/vision-attachment/*`; disable `POOLED_RLS`; remediate `JV-2026-00015` via audited adjusting entry and block tests from touching live production DB.
2. **Phase 1 (Weeks 1–3 Core Integrity):** Fix post-rollover `latestOpeningEntry.date` anchoring across all engines/reports; block `OPENING` lock bypass, `PENDING_APPROVAL` edits, and manual control-account posting; enforce period lock in `approvalEngine` & defer Treasury/Stock side-effects until approval; add PostgreSQL `CHECK` constraints, deferred balanced-journal trigger, append-only `ImmutableAuditLog` trigger, missing indexes/FKs, and unified Prisma migrations; fix `idempotencyGuard`.
3. **Phase 2 (Weeks 4–6 Subledger, FX & Tax Fixes):** Repair `Sales`/`Installments`/`Invoices`/`Bills`/`Receipts`/`Payments` edits & voids; fix Bank Gateway double-posting & move HTTP out of `$transaction`; wire all 7 stock paths & Core 2 FX/FIFO/COGS; fix historical FX lookup, multi-allocation realized FX, IAS 21 monetary revaluation, and Sales WHT `114301` routing.

### 15. What is the true maturity level of the system compared to enterprise accounting systems?
**Maturity Verdict: `محدود (Limited)` — 42.40 / 100 (Early-Stage Prototype / Operational ERP with Unhardened Accounting Core).**  
While the platform demonstrates ambitious breadth (6-generation COA, Core 2 logistics, client portal, multi-UOM, AI copilot, and PostgreSQL `numeric(65,30)` columns), its accounting engine, statutory reporting, multi-currency FX, period closing, internal controls, and security posture fall well short of production-grade commercial ERP standards (e.g., Odoo Enterprise, ERPNext, SAP Business One, Dynamics 365 BC) and **must not go live for financial accounting** until Phases 0–3 are completed and verified.

---

## 6. Explicit Statement of `NOT VERIFIED` Items (Strict Read-Only Scope)

1. **Dynamic Test Suite Execution (`npm test`):** Intentionally **NOT EXECUTED** (`NOT VERIFIED`) because 16 of 84 test files connect directly to `DATABASE_URL` (`trading_ye_prod`) and mutate live production tables.
2. **External Python Voice-Gate Service (`127.0.0.1:8765`):** Process verified listening via `ss -tlnp`, but its source code outside `/var/www/trading-ye` was **NOT VERIFIED**.
3. **Live Backup Restore & Disaster Recovery Execution:** Not executed to preserve zero database mutation.
4. **Dedicated `trading_ye_kamel` Database Contents & External Client-Side Mobile/Desktop Binaries (`android/`, `src-tauri/`):** `kamel` entry observed in `public.tenants` and missing from `tenants_registry.json`; `trading_ye_kamel` DB and compiled APK/EXE runtime behavior were **NOT VERIFIED** for accounting logic beyond web/API layers.
5. **Production Runtime Logs & Historical Traffic Exploitation:** Not audited for prior external abuse of exposed routes.
