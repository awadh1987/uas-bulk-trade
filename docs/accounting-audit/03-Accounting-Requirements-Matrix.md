# 03 — Comprehensive Accounting Requirements Matrix (Domains A–P + Technical, UI & Testing)

**Audit Date:** 2026-12-06 | **Baseline:** Git `3210bc5` (`/var/www/trading-ye`)  
**Classifications:** `IMPLEMENTED` | `PARTIALLY IMPLEMENTED` | `IMPLEMENTED BUT DEFECTIVE` | `MISSING` | `NOT VERIFIED` | `NOT APPLICABLE`  
**Severities:** `CRITICAL` | `HIGH` | `MEDIUM` | `LOW`

---

## Domain A: Financial Foundation & Accounting Configuration

| ID | Requirement | Status | Severity | Evidence (`file:line` / DB) | Audit Notes |
|---|---|---|---|---|---|
| A.01 | Financial entity / company settings | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `prisma/schema.prisma:135-211`; `src/app/api/system/settings/route.ts:16-166` | `GET /api/system/settings` has zero auth check; `saveSettings()` drops `enforceThreeWayMatch` & tolerance fields; `trading_ye_prod` has `24` legacy harvest-named accounts |
| A.02 | Chart of Accounts (COA) | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `src/lib/accounting/coaCatalog.ts:30-223`; `src/app/api/accounting/coa/route.ts:99-133` | 6-gen hierarchy exists, but `121300` collides (`Vehicles` vs `Projects`), renaming `code` breaks string-keyed references (`FixedAsset`/`TaxCode`), no delete/archive route |
| A.03 | Account types & normal balances | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `coaCatalog.ts:1,98,155`; `ledgerService.ts:3108-3111` | 5 types (`ASSET/LIABILITY/EQUITY/REVENUE/EXPENSE`) exist, but no `normalBalance` or `isContra` flag; contra accounts (`122101`, `411401`) display negative natural balances |
| A.04 | Account hierarchy, roll-up & posting flags | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:415-430,3095-3113`; `accountingCoreEngine.ts:372-387`; `coa/route.ts:125-133` | Post-order roll-up & `!isPosting` guard work, but `isActive`/`archivedAt` not checked on post, and `coa/route.ts` updates `isPosting` without `isPostable` |
| A.05 | Control Accounts protection | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `accountingSettings.ts:114-143`; `ledgerService.ts:653-870`; `coaCatalog.ts` | AR (`112101`/Gen-6), AP (`211101`/Gen-6), Inventory (`113xxx`), GRN/IR (`215101`), Tax (`114301`/`214101`) have `isPosting: true`; manual JEs are NOT blocked from posting directly to them |
| A.06 | Automated posting configurations | `PARTIALLY IMPLEMENTED` | `HIGH` | `accountingSettings.ts:114-143`; `SystemSettings.controlAccountsJson`; `AccountingSettingsPanel.tsx:371-393` | 28 default control accounts configurable, but UI uses unvalidated free-text inputs and `saveSettings()` accepts nonexistent codes; Core 2 / `ops/inventory/control` hardcode `512301`/`113101` |
| A.07 | Default accounts linked to operations | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `ledgerService.ts:1068+, 1872+`; `TaxCode.*AccountCode` | Operational engines map default accounts, but `TaxCode` account codes are ignored by `postVendorBill`/`postSalesInvoice` |
| A.08 | Currency, precision & rounding settings | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `prisma/schema.prisma` (`Decimal`->`numeric(65,30)`); `decimalMath.ts:14-137`; `ledgerService.ts:263,730,811` | DB uses `numeric(65,30)`, but `decimalMath` converts back to JS `Number`; base `"YER"` & precision are hardcoded ignoring `Currency.decimalPlaces` & `SystemSettings.defaultCurrency` |
| A.09 | Fiscal years & accounting periods config | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `prisma/schema.prisma:1503-1544`; `fiscalYearClosingEngine.ts:178-206`; live `trading_ye_prod` & `trading_ye_alnsyry` | Overlap check missing on FY creation; live `trading_ye_prod` has 12 periods with `fiscalYearId=NULL`; `trading_ye_alnsyry` has 0 FY and 0 periods |
| A.10 | Accounting dimensions configuration | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `prisma/schema.prisma:110-118`; `accountingCoreEngine.ts:30-40,296-366` | `CostCenter`, `Project`, `SubProject`, `HarvestCycle` supported on lines; no custom user-defined dimensions (Region/Channel/Department rules) or per-line CC input in GL UI |
| A.11 | Accounting policies | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `accountingSettings.ts:102-107` | Supports `costingMethod` (`WEIGHTED_AVERAGE`/`FIFO`), `negativeStockPolicy`, 3-way match, approval flag; lacks revenue recognition, FX rate type, and depreciation proration policies |
| A.12 | Document reference numbering | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:357-402`; `fiscalYearClosingEngine.ts:652,854`; `fixedAssetEngine.ts:154` | `nextSequenceCode` locks `SystemSettings` for JV/INV/BILL/PV/RV, but falls back to random UUID after 200 collisions, never resets per FY; PO/GRN use unlocked `count()+1`; `YEC/OPN/FA/TRF/ADJ` use `Date.now()`/UUID |

---

## Domain B: General Ledger

| ID | Requirement | Status | Severity | Evidence (`file:line` / DB) | Audit Notes |
|---|---|---|---|---|---|
| B.01 | Journal Entries (core double-entry) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:653-965`; live `trading_ye_prod` `JV-2026-00015` | Live DB contains unbalanced `POSTED` entry (`DR 700 / CR 0`); zero DB `CHECK` constraints or triggers |
| B.02 | Manual Journals | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `src/app/api/accounting/journal/route.ts:149-222`; `GeneralLedgerTab.tsx` | Can post directly to AR/AP/Inventory/Tax control accounts; `PATCH` edits `POSTED` narration/ref without revision increment; `GeneralLedgerTab` missing `isReversed` flag & has fake attachments |
| B.03 | Recurring Journals | `MISSING` | `MEDIUM` | Searched `src/` — no recurring schedule/template | No recurring journal templates, frequency rules, or automated batch generator |
| B.04 | Reversing Journals (auto-reversing) | `MISSING` | `MEDIUM` | `ledgerService.ts:971-1061` (manual reversal only) | No auto-reversing accruals or next-period scheduled reversal |
| B.05 | Accrual Entries | `MISSING` | `MEDIUM` | Searched `src/` | No automated period-end accrual/reversal workflow |
| B.06 | Adjustment Entries | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `journal/route.ts:189`; `src/app/api/audit/adjustments/route.ts:36-93` | `audit/adjustments` uses `Math.abs(amountYER)`, always debits `531101`/credits Treasury, forces `allowLockedAdjustment: true`, and bypasses approval before treasury update; `journal` `ADJUSTMENT` skips `ApprovalRule` |
| B.07 | Opening Balances | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:668,896`; `journal/route.ts:189`; `fiscalYearClosingEngine.ts:853-875` | `entryType:"OPENING"` bypasses ALL period/FY locks & approvals; Year-2 opening causes double-counting across COA/TB/Treasury/FX |
| B.08 | Journal Approval | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `approvalEngine.ts:487-803`; `ledgerService.ts:893-925,4515-4519` | `PENDING_APPROVAL` journals can be edited mid-approval (TOCTOU); approving skips period lock check; rejecting fails to roll back pre-mutated Treasury/Stock |
| B.09 | Journal Posting | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:653-965` | Accepts inactive accounts, control accounts, and `OPENING` lock bypass; `fx-revaluation` & `audit/adjustments` mutate/skip sync |
| B.10 | Journal Reversal | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:971-1061` | Missing atomic `isReversed=false` guard (double-reversal race); allows reversing `DRAFT`/`PENDING_APPROVAL`/`REVERSAL`/subledger/closing JEs; skips approval |
| B.11 | General Ledger | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:3370-3393`; `journal/route.ts:1-148` | `getCoaTreeWithBalances` sums across closed FYs (doubles after rollover); `GET /api/accounting/journal` has no pagination & uses float sums |
| B.12 | Trial Balance | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:3426-3456`; `excelExport.ts:432-471` | Doubles balances after FY rollover; date-filtered TB lacks Opening Balance columns; Excel export double-counts up to 6x across parent hierarchy levels |
| B.13 | Account Ledger / Drill-down | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `statutoryReportsEngine.ts:725-825,1038-1254` | Traverses COA tree & links major docs, but hard-capped at `250` rows with no pagination and lacks source lookup for Expense/Wage/Transfer/Stock JEs |
| B.14 | Account Reconciliation (GL open-item) | `PARTIALLY IMPLEMENTED` | `HIGH` | `reconciliationEngine.ts:31-252`; `ledgerService.ts:4232-4357` | Subledger tie-out fails historical `asOfDate`, ignores `tenantSlug`, uses `tolerance=1`; general GL clearing/open-item reconciliation is missing |
| B.15 | Suspense Accounts | `MISSING` | `LOW` | Searched `coaCatalog.ts`, `src/` | Only GRN/IR (`215101`) exists; no general suspense/clearing workflow |
| B.16 | Intercompany Journals | `MISSING` | `LOW` | Searched `src/` | No multi-company entity structure or intercompany due-to/due-from posting |
| B.17 | Journal Audit Trail | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `schema.prisma:57-86,1029-1052`; `serverBootstrap.ts:127-200` | `JournalEntry` lacks `postedById/postedAt/approvedById/approvedAt/reversedAt`; `ImmutableAuditLog` hash is 24-bit non-verifiable and wipes on JSON restore |

---

## Domain C: Accounts Receivable (AR)

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| C.01 | Customer & balance management | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:470-570`; `src/app/api/sales/customers/route.ts:69-71` | Auto-creates Gen-6 GL account & CC; `GET /customers` sums `VOIDED` and `CREDIT_NOTE` invoices in customer totals |
| C.02 | Sales invoices | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:1872-2350`; `src/app/api/sales/invoices/route.ts:160-314`; `sales/[id]/route.ts:111-207` | Creation posts AR+Rev+Tax+COGS; **no DELETE/void route on `SalesInvoice`**; `PATCH` strips VAT/WHT/CC/COGS; `updateSaleTransactionAtomic` duplicates invoices |
| C.03 | Debit and credit notes | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `invoices/route.ts:160-314`; `approvalEngine.ts:550-585`; `ledgerService.ts:2159+` | `PATCH` flips `CREDIT_NOTE` into regular invoice; approved `CREDIT_NOTE` `allocationsJson` never applied; `CREDIT_NOTE` doesn't reverse COGS |
| C.04 | Receipts & collection vouchers | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:2356-2640`; `receipts/route.ts:149-356`; `installments/route.ts:286-362` | No `DELETE`/void on `ReceiptVoucher`; `PATCH` uses stale treasury, spot FX, drops realized FX & allocations; `DELETE /installments` forgets `SalesInvoice.paidAmount` |
| C.05 | Advance payments / customer deposits | `PARTIALLY IMPLEMENTED` | `HIGH` | `ledgerService.ts:2426-2437`; `bankWalletGateway.ts:654` | Unapplied receipts credit AR `1121xx` directly instead of Customer Deposits Liability (`213101`); only unmatched webhook uses `213101` |
| C.06 | Customer settlements / Payment allocation | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:2442-2522`; `receipts/route.ts:244-263`; `paymentGateService.ts:985` | `POST` allocates across invoices, **but skips realized FX when `allocations[]` used without singular `invoiceId`**; portal gate compares alloc without FX conversion |
| C.07 | Aging Analysis | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `statutoryReportsEngine.ts:281-506` | Historical `asOfDate` reads live current `balanceDue`; excess unapplied credits floor at `0` (cannot tie out to AR GL); fails to exclude `DRAFT` |
| C.08 | Credit Limits | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `ledgerService.ts:2008-2031`; `core2OpsService.ts:2324`; `invoices/route.ts:160` | Enforced on `postSalesInvoice`, bypassed on invoice `PATCH`, bypassed on Core 2 dispatch (`overrideCreditLimit`), ignored on `SaleTransaction` |
| C.09 | Customer Statements | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `statutoryReportsEngine.ts:511-665` | GL-driven statement works for `YER`, lacks foreign currency columns and opening-anchor protection after FY rollover |
| C.10 | Bad Debt Provision (IFRS 9 ECL) | `MISSING` | `HIGH` | Searched `src/` — no allowance/ECL logic | No aging-bucket ECL matrix, bad debt expense, or allowance for doubtful accounts (`1122xx`) |
| C.11 | Write-off Management | `MISSING` | `HIGH` | Searched `src/` | No AR bad-debt write-off or recovery workflow |
| C.12 | Revenue Recognition | `PARTIALLY IMPLEMENTED` | `HIGH` | `ledgerService.ts:1872+`; `subscriptionService.ts` | Point-in-time recognition on invoice/handover only; no deferred revenue schedules or SaaS revenue GL posting |

---

## Domain D: Accounts Payable (AP)

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| D.01 | Vendor management | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `ledgerService.ts:575-650`; `src/app/api/procurement/vendors/route.ts:33-35` | Auto Gen-6 GL account & CC; `GET /vendors` sums `VOIDED` bills |
| D.02 | Purchase invoices (Vendor Bills) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:1068-1545`; `src/app/api/procurement/bills/route.ts:241-512` | `PATCH` drops VAT/WHT/CC/3-way-match; `DELETE` voids GL but leaks inventory `StockBalance`/`InventoryLot` & CN allocations |
| D.03 | Debit and credit notes | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `bills/route.ts:241-408`; `approvalEngine.ts:550-585` | `PATCH` flips `CREDIT_NOTE` to normal `BILL`; approved `CREDIT_NOTE` `allocationsJson` never applied |
| D.04 | Payment vouchers | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:1551-1865`; `payments/route.ts:152-547`; `bankWalletGateway.ts:184+` | `DELETE` ignores `allocationsJson` & reverts balances on unapproved vouchers; `PATCH` uses spot FX & hardcoded `531201`; gateway double-posts `PAYMENT_VOUCHER` |
| D.05 | Advance payments / vendor deposits | `PARTIALLY IMPLEMENTED` | `HIGH` | `ledgerService.ts:1630-1641` | Unapplied vendor payments debit AP `2111xx` directly instead of Vendor Prepayments Asset (`1141xx`) |
| D.06 | Payment scheduling | `MISSING` | `MEDIUM` | `src/app/api/treasury/batch-export/route.ts` | No AP due-date payment run, approval batch, or automated bill clearing on bank payout |
| D.07 | Three-way / invoice matching (PO & GRN) | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:1161-1205`; `settings/route.ts:46-166`; `pos/route.ts:231` | Match logic exists with tolerances, **but** settings API cannot persist tolerance changes, foreign GRNs corrupt `215101`, and `acquisitions` POs lack GRNs |
| D.08 | Vendor Reconciliation | `PARTIALLY IMPLEMENTED` | `HIGH` | `reconciliationEngine.ts:88-114` | Live AP-to-GL tie-out works today, fails historical `asOfDate`, tolerance `1` hides variances |
| D.09 | AP Aging | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `statutoryReportsEngine.ts:399-506` | Broken historical `asOfDate` (uses current `balanceDue`) & zero-flooring of unapplied debits |
| D.10 | Supplier Statements | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `statutoryReportsEngine.ts:511-665` | Works in `YER`, lacks multi-currency statement view |
| D.11 | Withholding Tax (WHT) | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:1310,1361`; `taxEngine.ts:135-185,204-254` | Calculated & credited to `214201` on bill POST, **but** dropped on `PATCH`, ignores `TaxCode.whtAccountCode`, and UI lacks WHT selector |
| D.12 | Duplicate Invoice Detection | `MISSING` | `HIGH` | `ledgerService.ts:1583-1598` (checks Payment ref only) | No `(vendorId, supplierInvoiceNumber)` unique check or duplicate bill warning |

---

## Domain E: Cash & Bank Management

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| E.01 | Cash Accounts | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:3751-3910`; `TreasuryTab.tsx` | Vaults/wallets/banks auto-create Gen-6 GL accounts, but `syncTreasuryBalancesFromGlTx` doubles after FY rollover |
| E.02 | Cash Receipts & Payments | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:2356+, 1551+`; `ExpensesTab`, `WorkersTab` | Multiple pre-approval treasury mutation bugs & `PATCH`/`DELETE` desyncs |
| E.03 | Bank Accounts & Transfers | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:4114-4204`; `bankWalletGateway.ts` | Transfers compute effective FX rate cleanly, **but** lack idempotency, mutate balances before approval hold, and lack void/reversal |
| E.04 | Cheque Management & Post-Dated Cheques (PDC) | `MISSING` | `HIGH` | Searched `prisma/schema.prisma`, `src/` | Zero Cheque or PDC register, maturity tracking, clearing, or bounced-cheque workflow |
| E.05 | Bank Reconciliation & Statement Import | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:4232-4357`; `reconcile/route.ts`; `reconcile-import/route.ts`; `bankWalletGateway.ts:849-942` | Reconcile state lost after 25 `AuditLog` rows; `autoReconcileStatementRows` ignores GL lines & never persists matches; no Bank Rec Statement model |
| E.06 | Cash Flow Statement | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `statutoryReportsEngine.ts:26-216` | Post-rollover financing CF double-counts prior-year net profit; direct method drops `TREASURY_TRANSFER` bank fees |
| E.07 | Cash Forecasting | `MISSING` | `MEDIUM` | Searched `src/` | No cash inflow/outflow projection by AR/AP due dates |
| E.08 | Petty Cash | `MISSING` | `MEDIUM` | Searched `src/` | No petty cash imprest limit, custodian advance, or replenishment cycle |
| E.09 | Cash Position Reporting | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `TreasuryTab.tsx`; `statutoryReportsEngine.ts:869-885` | Current balances shown, invalidated post-rollover by `syncTreasuryBalancesFromGlTx` bug |

---

## Domain F: Multi-Currency Management

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| F.01 | Multi-currency support (Base / Functional / Presentation) | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `multiCurrencyEngine.ts:15-66`; `ledgerService.ts:263`; `FinancialReportsTab.tsx:336` | Base `"YER"` hardcoded everywhere; presentation currency toggle in Reports UI is dead code; live `Currency` table has 0 rows |
| F.02 | Historical & Transaction-specific exchange rates | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:262-270`; `exchange-rates/route.ts:108-112` | `getExchangeRateToYER` ignores date & `ExchangeRate` table, silently returns `1` for unknown currencies; backdated rate POST overwrites spot `CurrencyRate`; AI uses `530/2000` |
| F.03 | Foreign balance revaluation & Unrealized FX Gain/Loss | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `src/app/api/accounting/fx-revaluation/route.ts:27-311`; `MultiCurrencyFxPanel.tsx:188` | Revalues non-monetary assets/liabilities (violates IAS 21), ignores `asOfDate`, doubles across FYs, trusts client `positions`, lacks auto-reversal & treasury sync |
| F.04 | Realized Exchange Gain/Loss | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:1674-1722, 2473-2522` | Skipped on `allocations[]` without singular ID; divides total `amountYER` by allocated foreign amount on overpayments; omitted on cross-FX treasury transfers |
| F.05 | Currency Translation (IAS 21 foreign ops) | `MISSING` | `LOW` | Searched `src/` | `NOT APPLICABLE` for single domestic YER entity; `MISSING` if foreign subsidiaries exist |
| F.06 | Currency Rounding & FX Reconciliation | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `ledgerService.ts:780-829,4059-4060`; `multiCurrencyEngine.ts:126-198` | Auto-plugs up to `1.0` base unit (`532103`); `balanceDualCurrencyLines` rounds 2-dec vs 4-dec; `syncTreasuryBalancesFromGlTx` uses spot rate for mismatched currency lines |

---

## Domain G: Fixed Assets Management

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| G.01 | Asset Register & Categories | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `prisma/schema.prisma:2367-2401`; `fixedAssetEngine.ts` | 7 categories & register exist; `assetCode` `@unique` is global not tenant-scoped; no UI edit/search/schedule view |
| G.02 | Asset Acquisition & Capitalization | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `fixedAssetEngine.ts:114-287`; `FinancialReportsTab.tsx:569` | `VENDOR_AP` bypasses `VendorBill` (breaks AP rec); foreign treasuries hardcoded YER; `NONE` creates unbacked assets; UI hardcodes `OPENING_CAPITAL`; no PO/CIP capitalization |
| G.03 | Depreciation Methods & Posting | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `fixedAssetEngine.ts:302-454`; `statutoryReportsEngine.ts:949` | SL & 200% DDB work with `@@unique([assetId,periodCode])`, **but** no pro-rata month, reversed rows block re-run, `postingDate` unchecked vs `periodCode`, `skipApprovalCheck: true` |
| G.04 | Asset Disposal | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `fixedAssetEngine.ts:456-620`; `FinancialReportsTab.tsx` | Backend posts gain/loss & guards double disposal, **but** foreign treasury hardcoded YER, credit proceeds break AR rec, unposted depr unchecked, **no UI** |
| G.05 | Asset Transfer / Revaluation / Impairment / Maintenance / Components | `MISSING` | `MEDIUM` | Searched `fixedAssetEngine.ts`, `prisma/schema.prisma` | None of these 5 lifecycle capabilities exist (Revaluation/Impairment/Components needed under IAS 16/36 for material PPE) |
| G.06 | Asset History & Reporting | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `statutoryReportsEngine.ts:860,949`; `FinancialReportsTab.tsx:1741-1848` | Summary register & Note 5 exist, **but** Note 5 ignores `toDate` and hardcodes `"Straight-Line Monthly"` |

---

## Domain H: Cost & Management Accounting *(Commercial Trading Framing)*

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| H.01 | Cost Centers (branches, warehouses, departments) | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `accountingCoreEngine.ts:30-538`; `/api/accounting/cost-centers` | 6-gen CC tree & auto-provisioning exist, **but** `costCenterProfitAndLoss` doesn't roll up child CCs and `POST/PUT` write no `AuditLog` |
| H.02 | Profit Centers | `MISSING` | `MEDIUM` | `accountingCoreEngine.ts:30-40` | Only `CostCenter` exists (no separate Profit Center / Branch P&L hierarchy with internal transfer pricing) |
| H.03 | Cost Elements, Direct/Indirect Costs & Overhead Allocation | `MISSING` | `HIGH` | Searched `src/` | No landed-cost allocation (freight/customs/clearance onto inventory lots) or overhead allocation rules across branches/warehouses |
| H.04 | Product / Batch / Lot Costing (Commercial Trading) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `inventoryGlBridge.ts`, `multiUnitInventoryEngine.ts:85-90`, `core2OpsService.ts:2380` | FIFO/FEFO & WAC exist, **but** 7 stock paths skip GL, Core 2 forces WAC under FIFO, negative-stock WAC creates phantom stock, foreign GRNs drop FX |
| H.05 | Project Costing (Commercial Campaigns / Consignments) | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `ledgerService.ts:3495-3571`; `projects/route.ts` | Project/Sub-Project P&L works, **but** `sub-projects` route fails to exclude `YEAR_END_CLOSING` JEs |
| H.06 | Service / Manufacturing / Standard Costing | `NOT APPLICABLE` | `LOW` | Commercial bulk/partial goods trading (`3210bc5`) | Standard manufacturing/BOM/WIP costing is N/A for pure wholesale/retail trading (unless light kitting/repackaging cost allocation is added) |
| H.07 | Variance & Profitability Analysis | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `core2OpsService.ts` (GRN qty variance); `ledgerService.ts` (Project P&L) | Warehouse receipt qty variance exists; no SKU/Customer/Branch gross-margin & landed-cost variance analytics |

---

## Domain I: Budgeting & Financial Planning

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| I.01 | Annual / Department / Branch / Cost Center / Revenue / Expense Budgets | `MISSING` | `HIGH` | `prisma/schema.prisma` (only `Project.budgetTotal` & `SubProject.budget`) | Zero GL account, period, branch, or cost-center budget models or UI |
| I.02 | Project Budgets & Actual vs Budget | `PARTIALLY IMPLEMENTED` | `MEDIUM` | `ledgerService.ts:3506-3571`; `FinancialReportsTab.tsx` | Cumulative actual-vs-budget variance exists for `Project`/`SubProject` only |
| I.03 | Budget Approval, Revision, Control, Alerts & Rolling Forecasts | `MISSING` | `HIGH` | Searched `src/` | Zero budget workflow, encumbrance/over-budget block, alerts, or forecasting |

---

## Domain J: Tax Management

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| J.01 | Tax Configuration & Effective-Date Rates | `IMPLEMENTED BUT DEFECTIVE` | `MEDIUM` | `taxEngine.ts:19-120`; `taxes/route.ts:58-68` | `TaxCode`/`TaxRate` exist, **but** `isCompound` ignored, `POST` drops account edits & creates duplicate rates, backdated tx falls back to current rate, **no UI** |
| J.02 | VAT, Sales Tax, Purchase Tax & Withholding Tax | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `taxEngine.ts:135-185`; `ledgerService.ts:1299,1310,2059-2083` | `postVendorBill`/`postSalesInvoice` ignore `TaxCode` accounts; **Sales WHT debits Input VAT (`114301`)**; `PATCH` on invoices/bills/expenses strips all tax; Core 2 invoices omit tax |
| J.03 | Tax Exemptions & Tax Returns / Filing | `MISSING` | `HIGH` | Searched `src/` | No exempt/zero-rated/out-of-scope distinction, no tax period return lock or VAT netting entry |
| J.04 | Tax Reports & Audit Trail | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `taxEngine.ts:187-338`; `taxes/route.ts` | `generateTaxSummaryReport` hardcodes 3 accounts & counts `DRAFT`/`PENDING_APPROVAL`/`REJECTED` documents; `taxes` CRUD writes zero `AuditLog` rows |

---

## Domain K: Financial Closing & Fiscal Year Management

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| K.01 | Fiscal Year & Period Setup | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `fiscalYearClosingEngine.ts:178-206`; live DBs | Overlapping FYs allowed; missing period rows silently allow posting; live `alnsyry` has 0 FY/periods |
| K.02 | Period Opening, Closing & Locking | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `periodEngine.ts:105-295`; `periods/route.ts:72-92`; `audit/lock/route.ts` | 6 period-lock bypasses (`OPENING`, `approvalEngine`, `bankWalletGateway`, `inventoryGlBridge`, `audit/adjustments`, `journal ADJUSTMENT`); `forceClose` unguarded; `PROJECT_MANAGER` holds `canLockPeriod` |
| K.03 | Month-End Checklist & Depreciation/Reconciliation Closing | `PARTIALLY IMPLEMENTED` | `HIGH` | `periodEngine.ts:162-256`; `periods/route.ts:81-92` | Checklist exists, **but** NOT enforced by default on `HARD_CLOSED`, ignores `DRAFT` docs, and doesn't verify depreciation unless flag passed |
| K.04 | Year-End Closing, Retained Earnings & Rollover | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `fiscalYearClosingEngine.ts:256-931`; `ledgerService.ts:3370-3456,4022-4065` | Precheck misses vouchers/expenses/wages/depreciation; rollover doesn't close/create periods, plugs unbounded diffs into RE, flips FX sign, and **doubles Year-2 balances** |
| K.05 | Prior Period Adjustments (IAS 8) & Post-Closing Trial Balance | `MISSING` | `MEDIUM` | `trial-balance/route.ts:13-22` | No IAS 8 restatement workflow; `trial-balance` API never forwards `includeYearEndClosing` |

---

## Domain L: Financial Statements & Reporting

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| L.01 | General Ledger, Journal & Trial Balance Reports | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:3370-3456`; `excelExport.ts:432-471` | Post-rollover doubling; date-filtered TB missing Opening Balances; Excel TB sums all 6 hierarchy levels |
| L.02 | Balance Sheet | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `ledgerService.ts:3575-3685`; `FinancialReportsTab.tsx:898-913` | Anchors at `latestOpeningEntry` (unlike TB), **but** dimension-filtered BS is unbalanced, PDF print omits `currentYearNetProfit`, comparative UI omits L&E |
| L.03 | Income Statement | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `ledgerService.ts:3457-3574`; `excelExport.ts:476-493` | **Silently drops any `EXPENSE` account outside `51*/52*/53*`**; Excel P&L omits statement lines |
| L.04 | Cash Flow Statement & Changes in Equity | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `statutoryReportsEngine.ts:26-276` | Both break after FY rollover (double-counting prior-year net profit); Direct CF drops `TREASURY_TRANSFER` fees |
| L.05 | Notes / Disclosures, Ratios, Aging & Party Statements | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `statutoryReportsEngine.ts:281-1033` | Broken historical `asOfDate` aging; unapplied credit zero-flooring; DSO/DPO hardcoded `*365`; Note 1 checks BS instead of TB & hardcodes WAC/SL |
| L.06 | Comparative, Multi-Currency, Drill-Down & PDF/Excel Export | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `FinancialReportsTab.tsx:336,780-960`; `excelExport.ts` | FX toggle dead; 10/14 PDF tabs fall back to Trial Balance; drill-down capped at 250; comparative missing on 5 reports |

---

## Domain M: Financial Consolidation & Multi-Company

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| M.01–M.09 | Multi-Company Accounting, Intercompany, Eliminations, Translation, Group COA & Consolidated Statements | `MISSING` | `MEDIUM` | `tenantDbManager.ts` (tenant isolation only) | Zero parent-subsidiary consolidation engine (`NOT APPLICABLE` for standalone single company; `MISSING` for holding/group entities) |

---

## Domain N: Internal Control & Financial Governance

| ID | Requirement | Status | Severity | Evidence (`file:line`) | Audit Notes |
|---|---|---|---|---|---|
| N.01 | Segregation of Duties (SoD) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `permissions.ts:249-308`; `approvalEngine.ts:502-510` | `CHIEF_ACCOUNTANT` holds `canPostLedger`, `canDecideApprovals` AND `canConfigureApprovals` (can enable `allowSelfApproval`); `PROJECT_MANAGER` can approve null-rule GL entries |
| N.02 | Role-Based Access Control (RBAC) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `voice-gate/route.ts`, `execute/route.ts`, `support/chat/route.ts`, `public/verify/route.ts`, `settings/route.ts`, `sync/push`, `ai/agent`, `approvals/rules` | Multiple unauthenticated endpoints, fail-open voice-gate, role-string override bypass, `TREASURY_TRANSFER` escalation, and over-exposed `/api/bootstrap` |
| N.03 | Approval Workflows & Multi-Level Approval | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `approvalEngine.ts`; `ledgerService.ts:668,873-898,4515` | Single-level rule match only (no sequential multi-level chain); bypassed by `OPENING`/`ADJUSTMENT`/OCR/Installments/Core 2; pre-approval side-effects unrolled on reject |
| N.04 | Audit Trail & Change History | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `serverBootstrap.ts:127-200`; `backupService.ts:1737-1789`; `audit/log/route.ts:30` | 24-bit unchained `Date.now()` hash; `EXTERNAL_AUDITOR` can write to `ImmutableAuditLog`; JSON/pg_restore deletes & replaces both audit tables |
| N.05 | Duplicate Prevention, Limits & Exception/Fraud Monitoring | `PARTIALLY IMPLEMENTED` | `HIGH` | `idempotencyGuard.ts`; `approvalEngine.ts` | Idempotency has multi-process race & un-scoped cache; no duplicate vendor bill detection; no automated fraud/anomaly monitoring dashboard |

---

## Domain O: Accounting Standards & Compliance *(Summary — Full Matrix in Report 09)*

| Standard | Commercial Relevance | Status | Severity | Summary Evidence |
|---|---|---|---|---|
| **IAS 1** Presentation | Core Mandatory | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | P&L drops `54+` expenses; Equity Statement breaks post-rollover; BS PDF omits Net Profit |
| **IAS 2** Inventories | Core Mandatory | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | 7 stock paths unposted; Core 2 ignores FIFO & skips replacement COGS; broken negative WAC; **NRV missing** |
| **IAS 7** Cash Flows | Core Mandatory | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Post-rollover Financing CF double-counts prior-year profit; Direct CF drops transfer fees |
| **IAS 8** Policies & Errors | Core Mandatory | `PARTIALLY IMPLEMENTED` | `HIGH` | Prior-period restatement missing; `OPENING`/period-lock bypasses threaten cutoff |
| **IAS 10** Events After Reporting | Core Mandatory | `MISSING` | `LOW` | No post-closing adjusting vs non-adjusting disclosure tagging |
| **IAS 12** Income Taxes | Specialized / Policy | `MISSING` | `LOW` | No corporate income tax provision or deferred tax assets/liabilities |
| **IAS 16** Property, Plant & Eq | Core Mandatory (PPE) | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | SL/DDB exist; `VENDOR_AP` breaks AP rec; no pro-rata, revaluation, or components |
| **IAS 19** Employee Benefits | Specialized (EOSB) | `MISSING` | `MEDIUM` | No payroll/leave/end-of-service indemnity accrual (daily wages only) |
| **IAS 21** Foreign Exchange | Core Mandatory (FX) | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Silent `rate=1`, historical rates ignored, non-monetary assets revalued, broken realized FX |
| **IAS 36** Impairment | Core / Policy | `MISSING` | `MEDIUM` | No fixed asset / CGU impairment write-down or reversal workflow |
| **IAS 37** Provisions | Specialized / Policy | `MISSING` | `LOW` | No legal/warranty provision or contingent liability register |
| **IFRS 9** Financial Instruments | Core Mandatory (AR ECL) | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | No Bad Debt / Expected Credit Loss (ECL) allowance or write-off |
| **IFRS 15** Revenue Contracts | Core / SaaS | `PARTIALLY IMPLEMENTED` | `HIGH` | Point-in-time trade revenue exists; no deferred revenue / SaaS billing GL |
| **IFRS 16** Leases | Specialized Evaluation | `MISSING` | `LOW` | No ROU asset / lease liability amortization schedule |

---

## Domain P: ERP Financial Integration *(Summary — Full Trace in Report 06)*

| Area | Status | Severity | Key Finding |
|---|---|---|---|
| **P.01 Sales** | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `POST` integrated, but `PATCH`/`DELETE` on `SaleTransaction`/`SalesInvoice`/`ReceiptVoucher` & Portal corrupt GL/AR/Treasury/COGS |
| **P.02 Purchasing** | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Foreign GRN ignores FX (425–1620x drift on `215101`); `DELETE` bill leaks stock; `DELETE` payment ignores `allocationsJson` |
| **P.03 Inventory** | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | 7 stock mutation paths post **0 GL**; negative-stock WAC flaw; Core 2 ignores FIFO |
| **P.04 Point of Sale** | `MISSING` | `MEDIUM` | No POS register, shift/Z-report, or cash drawer over/short |
| **P.05 Payroll** | `PARTIALLY IMPLEMENTED` | `MEDIUM` | Daily `WorkerWageEntry` only; no salaried payroll, deductions, or payslips |
| **P.06 HR** | `MISSING` | `MEDIUM` | No employee master, contracts, leave, or EOSB |
| **P.07 Fixed Assets** | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `VENDOR_AP` acquisition skips `VendorBill`; `skipApprovalCheck: true`; YER hardcoded |
| **P.08 Manufacturing** | `NOT APPLICABLE` | `LOW` | Pure commercial goods trading (`3210bc5`); no BOM/WIP required unless assembly added |
| **P.09 Projects / Branches** | `PARTIALLY IMPLEMENTED` | `MEDIUM` | Project P&L + CC auto-provisioning work; `sub-projects` includes `YEAR_END_CLOSING`; no inter-branch clearing |
| **P.10 Contracts** | `PARTIALLY IMPLEMENTED` | `LOW` | Acquisition lease contracts only (`ProjectAcquisitionCycle`); no customer recurring/SLA billing |
| **P.11 Expenses** | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | Missing POST idempotency; Treasury mutated before approval; `PATCH` drops VAT/WHT; `DELETE` hard-deletes |
| **P.12 Warehouse Ops (Core 2)** | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Inbound GRN drops FX, replacement dispatch skips COGS, bucket ops skip GL/Lots, bypasses approvals |
| **P.13 Banking** | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Gateway double-posts `PAYMENT_VOUCHER`, runs HTTP in DB tx, hardcoded webhook secret, 25-row rec limit |
| **P.14 Tax Management** | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Sales WHT debits Input VAT; `TaxCode` accounts ignored; Core 2 & `PATCH` omit tax |

---

## Technical Integrity, UI/UX & Testing Summary

| Area | Status | Severity | Key Finding |
|---|---|---|---|
| **T.01 Financial Data Integrity** | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | Schema uses `Decimal`/`numeric(65,30)`, **but** `decimalMath` converts to JS `Number`, raw float math persists in closing/FX/reports, live `JV-2026-00015` unbalanced, 0 DB constraints |
| **T.02 Transaction & Concurrency** | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `prisma.$transaction` widely used, **but** live HTTP in tx (`bankWalletGateway`), `idempotencyGuard` multi-process race & cross-tenant in-flight leak, missing `SELECT FOR UPDATE` |
| **T.03 Database & Migration Integrity** | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | `onDelete: Cascade` on financial subledgers, missing FKs on `journalEntryId`, 0 indexes on `JournalEntryLine`, 41-col migration drift, missing `_prisma_migrations` |
| **T.04 Multi-Tenancy Isolation** | `IMPLEMENTED BUT DEFECTIVE` | `CRITICAL` | `DEDICATED_DB` works when authenticated, **but** `POOLED_RLS` is completely fail-open & unauthenticated endpoints leak tenant data/files |
| **T.05 UI/UX & Reporting Controls** | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | Dead FX toggle, 10/14 PDF print fallback, missing Tax UI, `POSTED` edit button, stale `"2026-11-10"` dates, dummy payout CSV, client-side Dashboard divergence |
| **T.06 Testing & Quality Assurance** | `IMPLEMENTED BUT DEFECTIVE` | `HIGH` | 84 test files exist, **but** 16 mutate live `trading_ye_prod` (`JV-2026-00015`), 12 are static/unit-only, 0 real HTTP/Playwright E2E, missing rollover/FX/concurrency tests |
