# 04 — Missing Features Report

**Audit Date:** 2026-12-06 | **Baseline:** Git `3210bc5` (`/var/www/trading-ye`)

This report catalogs every accounting and ERP financial capability classified as **`MISSING`** (or functionally absent across end-to-end layers), grouped by domain, with commercial trading relevance and operational/financial impact.

---

## 1. Classification by Commercial Trading Relevance

To avoid confusing core commercial accounting needs with specialized industrial or holding-company modules, missing features are categorized into:
- **Tier 1 — Core Commercial Trading Must-Haves:** Required for any wholesale/retail commercial trading enterprise (`trading-ye.online`) before production accounting use.
- **Tier 2 — Enterprise Control & Scalability Extensions:** Expected in mid-market/enterprise ERP deployments.
- **Tier 3 — Specialized / Scope-Dependent Modules:** Required only for groups, manufacturers, retail POS counters, or salaried HR structures.

---

## 2. Detailed Catalog of Missing Features

### Domain A & B: Foundation & General Ledger
| Feature | Tier | Severity | Importance & Impact of Absence |
|---|---|---|---|
| **DB-Level Double-Entry & Append-Only Enforcement (`CHECK` / Deferred Triggers)** | Tier 1 | `CRITICAL` | Without PostgreSQL constraints/triggers, application bugs or test scripts can persist unbalanced `POSTED` journals (proven live by `JV-2026-00015`, `+700.00` variance) or mutate/delete posted lines. |
| **Control Account Manual Posting Lock** | Tier 1 | `CRITICAL` | Manual journals can post directly to `1121xx` (AR), `2111xx` (AP), `113xxx` (Inventory), and `215101` (GRN/IR), permanently breaking subledger-to-GL tie-out. |
| **Recurring & Auto-Reversing Journals** | Tier 2 | `MEDIUM` | Accountants must manually re-key monthly rent, utilities, prepaid amortizations, and month-end accruals/reversals, increasing human error and missed cutoffs. |
| **General GL Open-Item / Clearing Reconciliation** | Tier 2 | `MEDIUM` | Beyond subledger tie-out and Treasury rec, clearing/suspense accounts (e.g., `215101` GRN/IR, transit accounts) cannot match individual open debit/credit items. |
| **Suspense Accounts Workflow** | Tier 2 | `LOW` | Unidentified deposits/charges lack a structured temporary suspense clearing queue with aging alerts. |

### Domain C & D: Accounts Receivable & Accounts Payable
| Feature | Tier | Severity | Importance & Impact of Absence |
|---|---|---|---|
| **`SalesInvoice` & `ReceiptVoucher` Void / Reversal Endpoints** | Tier 1 | `CRITICAL` | No dedicated void/reversal API exists for AR invoices or receipts, forcing accountants to edit posted rows (which corrupts VAT/WHT/COGS/allocations) or post manual JEs that desync subledgers. |
| **Duplicate Supplier Invoice Number Detection** | Tier 1 | `HIGH` | `VendorBill` only generates internal `BILL-YYYY-xxxxx` sequences and never enforces uniqueness on `(vendorId, supplierInvoiceNo)`, exposing trading firms to double-paying vendor invoices. |
| **Bad Debt Provision (IFRS 9 ECL) & AR Write-Offs** | Tier 1 | `HIGH` | Commercial credit trading carries customer default risk; without an Allowance for Doubtful Accounts and formal write-off/recovery flow, AR assets and Net Profit are overstated. |
| **Separated Customer Deposits (`213101`) & Vendor Advances (`1141xx`)** | Tier 1 | `HIGH` | Unapplied customer/vendor cash currently nets directly against AR/AP control balances instead of presenting Gross Trade Receivables/Payables vs Contract Liabilities/Prepayments per IAS 1. |
| **AP Payment Scheduling & Batch Payment Run** | Tier 2 | `MEDIUM` | Treasury cannot batch-pay due vendor bills from an AP aging schedule and automatically clear paid bills upon bank confirmation. |
| **Line/Header Trade & Cash Settlement Discounts (GL Split)** | Tier 2 | `MEDIUM` | `postSalesInvoice` and `postVendorBill` have no dedicated discount fields/contra accounts (`4115xx` Sales Discounts / Purchase Discounts) for gross-vs-net margin analysis. |

### Domain E: Cash & Bank Management
| Feature | Tier | Severity | Importance & Impact of Absence |
|---|---|---|---|
| **Cheques & Post-Dated Cheques (PDC) Register** | Tier 1 | `HIGH` | In Yemeni and regional wholesale trading, post-dated cheques are heavily used; without PDC receivable/payable tracking, maturity alerts, clearing, and bounced-cheque reversal, cash risk is unmonitored. |
| **Persistent Bank Reconciliation Statement Model** | Tier 1 | `HIGH` | Current reconciliation replays only the latest 25 `AuditLog` entries (`ledgerService.ts:4266`) and lacks deposits-in-transit, unpresented cheques, bank-fee auto-posting, and signed reconciliation statements. |
| **Petty Cash Imprest & Custodian Float** | Tier 2 | `MEDIUM` | Branch/warehouse daily cash expenses cannot be managed via capped custodian floats and voucher replenishment cycles. |
| **Cash Flow Forecasting** | Tier 2 | `MEDIUM` | No forward liquidity projection combining Treasury cash, expected AR maturities, and upcoming AP/wage obligations. |

### Domain F: Multi-Currency Management
| Feature | Tier | Severity | Importance & Impact of Absence |
|---|---|---|---|
| **Date-Effective Historical FX Rate Enforcement (Strict Lookup)** | Tier 1 | `CRITICAL` | Missing strict `rateDate <= txDate` lookup against `ExchangeRate` (and missing buy/sell/mid rate policy) causes silent `rate=1` postings. |
| **Next-Period Auto-Reversal & Batch Audit for FX Revaluation** | Tier 1 | `HIGH` | Without period-locked revaluation batch logs and automatic opening-day reversal, repeated FX revaluations compound unrealized gains/losses indefinitely. |
| **Multi-Currency Financial Statement Presentation** | Tier 2 | `MEDIUM` | `FinancialReportsTab` has a dead FX toggle; management cannot view statements in USD/SAR or per-currency subledger balances. |

### Domain G & H: Fixed Assets & Commercial Cost Accounting
| Feature | Tier | Severity | Importance & Impact of Absence |
|---|---|---|---|
| **Fixed Asset UI: Disposal, Schedule & Funding Selection** | Tier 1 | `HIGH` | Backend disposal and Cash/AP acquisition exist, but users cannot trigger them from UI. |
| **Landed Cost & Indirect Overhead Allocation Engine** | Tier 1 | `HIGH` | Commercial importers/wholesalers incur shipping, customs, transport, and port clearance that must capitalize into inventory lot unit costs (`IAS 2`) rather than expensing immediately. |
| **Fixed Asset Transfers, CIP Capitalization, Revaluation & Impairment** | Tier 2 | `MEDIUM` | Assets cannot be transferred across branches/cost centers with historical tracking, capitalized from POs/CIP, revalued (`IAS 16`), or impaired (`IAS 36`). |
| **IAS 2 NRV (Lower of Cost or Net Realizable Value) Valuation** | Tier 1 | `HIGH` | Slow-moving, damaged, or expiring batches (`FEFO`) cannot be systematically tested against NRV and written down to `Cost vs NRV` reserve. |
| **Profit Centers & Cost Center Parent Roll-Up** | Tier 2 | `MEDIUM` | Branch/department P&L cannot aggregate sub-cost-centers into parent regional/branch totals. |

### Domain I & J: Budgeting & Tax Management
| Feature | Tier | Severity | Importance & Impact of Absence |
|---|---|---|---|
| **Tax Codes & Rates Configuration UI** | Tier 1 | `HIGH` | Backend `/api/accounting/taxes` has zero frontend UI; administrators cannot create/edit VAT/WHT codes or map tax GL accounts without direct API/DB access. |
| **Tax Return Filing, Locking & VAT Netting Settlement** | Tier 1 | `HIGH` | Cannot finalize/lock a VAT period return, prevent backdated edits into filed tax periods, or post Output-vs-Input VAT settlement entries. |
| **Tax Exemption & Zero-Rated vs Exempt Classification** | Tier 2 | `MEDIUM` | Essential for accurate commercial VAT compliance where exempt supplies disallow Input VAT recovery while zero-rated supplies allow it. |
| **GL Account & Cost-Center Monthly Budgeting + Budget Control** | Tier 2 | `HIGH` | Enterprises cannot set annual/monthly revenue & expense budgets per account/branch, run approval revisions, or block/warn on over-budget expenses/POs. |

### Domain K, L & M: Closing, Reporting & Consolidation
| Feature | Tier | Severity | Importance & Impact of Absence |
|---|---|---|---|
| **Post-Closing Trial Balance & IAS 8 Prior Period Restatement** | Tier 2 | `MEDIUM` | `trial-balance` API ignores `includeYearEndClosing`; no formal restatement mechanism for prior-year errors. |
| **Working PDF Printing (10 Reports) & Consolidated Excel P&L/TB** | Tier 1 | `HIGH` | Users exporting or printing Cash Flow, Equity, Aging, Tax, Ratios, Disclosures, or TB receive either wrong report (TB fallback), 6x-inflated totals, or missing P&L lines. |
| **SaaS Subscription GL & IFRS 15 Deferred Revenue Integration** | Tier 1 | `HIGH` | Platform subscription revenue (`subscriptionService.ts`) sits in `orders.json` outside the accounting ledger entirely. |
| **Multi-Company Consolidation & Intercompany Eliminations** | Tier 3 | `LOW` | Required only when managing holding companies/subsidiaries (`NOT APPLICABLE` for standalone single entities). |

### Domain N, P & QA: Governance, Extended ERP & Testing
| Feature | Tier | Severity | Importance & Impact of Absence |
|---|---|---|---|
| **Hash-Chained Tamper-Evident Audit Log & Backup/Restore Exclusion** | Tier 1 | `HIGH` | Audit trail hashes cannot be verified and JSON restore overwrites audit history. |
| **True Multi-Level Sequential Approval Chains & Anomaly Monitoring** | Tier 2 | `MEDIUM` | High-value documents cannot route sequentially (e.g., Branch Manager -> Finance Controller -> CFO). |
| **Point of Sale (POS) Shift / Z-Report Accounting** | Tier 3 | `MEDIUM` | Needed if the commercial tenant operates retail cash counters alongside wholesale dispatch. |
| **Full Payroll & HR (Salaries, Leave, EOSB/IAS 19)** | Tier 3 | `MEDIUM` | Needed once commercial operations move beyond daily field/warehouse labor to salaried staff. |
| **Automated Isolated-DB CI Suite, Concurrency & E2E Playwright Tests** | Tier 1 | `HIGH` | Current suite mutates live `trading_ye_prod` and misses concurrency, rollover reporting, and real HTTP middleware security tests. |
