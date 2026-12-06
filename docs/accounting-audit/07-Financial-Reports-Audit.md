# 07 — Financial Reports & Statements Audit

**Audit Date:** 2026-12-06 | **Baseline:** Git `3210bc5` (`/var/www/trading-ye`)

This report provides a mathematical and code-level verification of every statutory statement, analytical report, drill-down, Excel export, and PDF print template in `src/lib/accounting/ledgerService.ts`, `src/lib/accounting/statutoryReportsEngine.ts`, `src/lib/accounting/reconciliationEngine.ts`, `src/lib/accounting/taxEngine.ts`, `src/lib/excelExport.ts`, and `src/components/FinancialReportsTab.tsx`.

---

## 1. Statement-by-Statement Mathematical Verification

### 1.1 Trial Balance (`ledgerService.ts:3426-3456`, `/api/accounting/reports/trial-balance`)
- **Verified Strength:** Filters `status: "POSTED"` and `documentStatus: "POSTED"`, excludes `entryType: "YEAR_END_CLOSING"` by default (`L3410-3414`), aggregates strictly across `isPosting` leaves (preventing parent roll-up double-counting), and asserts `|totalLedgerDebits - totalLedgerCredits| <= 0.005` (`L3452-3455`).
- **PROVEN DEFECTS:**
  1. **[CRITICAL] Post-Rollover Double-Counting (`ledgerService.ts:3370-3393, 3427-3456`):** Unlike Balance Sheet (`L3591-3618`), `getCoaTreeWithBalances()` and Trial Balance do **not** anchor at `latestOpeningEntry.date`. When a fiscal year closes and `OPN-FY-YYYY` posts Year-2 opening Asset/Liability/Equity balances while Year-1 BS entries remain `POSTED`, an unfiltered Trial Balance sums **both** Year-1 and Year-2 opening lines — **doubling every Balance Sheet account**.
  2. **[HIGH] Date-Filtered TB Lacks Opening Balances:** Passing `fromDate` and `toDate` aggregates period movement only (`L3370-3393`); there are no Opening Balance columns (`Opening DR/CR`, `Period DR/CR`, `Ending DR/CR`), misrepresenting movement deltas as closing balances.
  3. **[HIGH] Excel Export Multiplies Totals Up to 6x (`excelExport.ts:432-471`):** Writes rows for ALL 6 COA hierarchy levels (`Gen 1`..`Gen 6`) and sets Excel formulas `SUM(H2:H${lastRow})` and `SUM(I2:I${lastRow})` (`L465-466`) across all rows — summing parent roll-ups plus leaf accounts repeatedly (up to 6x inflation) while columns F/G print leaf-only totals.
  4. **[MEDIUM] Post-Closing TB Parameter Dropped (`trial-balance/route.ts:13-22`):** API never reads or forwards `includeYearEndClosing` to `generateFinancialReports()`.

### 1.2 Income Statement / P&L (`ledgerService.ts:3457-3574`, `/api/accounting/reports/income-statement`)
- **Verified Strength:** Derived purely from posted GL `JournalEntryLine` records (no operational table mixing in backend).
- **PROVEN DEFECTS:**
  1. **[CRITICAL] Silent Exclusion of Non-`51/52/53` Expense Accounts (`ledgerService.ts:3459-3475`):**
     ```
     Income Statement: totalExpenses = Sum(51*) + Sum(52*) + Sum(53*)
     Balance Sheet:    bsExpenses    = Sum(ALL accounts where type === "EXPENSE")  [L3625-3630]
     ```
     Any `EXPENSE` account created under `54*`, `55*`, `59*`, `6*`, or a custom code is **silently excluded** from `incomeStatement.totalExpenses` and `incomeStatement.netProfit`, while included in `balanceSheet.currentYearNetProfit`. Thus `P&L Net Profit != Balance Sheet Current Year Net Profit`.
  2. **[MEDIUM] Project Breakdown Uses Different Filter (`L3495-3505`):** Project P&L puts all non-`51*` expenses into `opex`, meaning Project P&L sums `54*`/`59*` expenses while Consolidated P&L drops them.
  3. **[MEDIUM] Excel P&L Sheet Omits Statement Lines (`excelExport.ts:476-493`):** Writes only `projectBreakdown`, omitting `revenueLines`, `cogsLines`, `operatingExpenseLines`, `adminExpenseLines`, Gross Profit, and consolidated Net Profit.

### 1.3 Balance Sheet (`ledgerService.ts:3575-3685`, `/api/accounting/reports/balance-sheet`)
- **Verified Strength:** Correctly anchors cumulative BS balances at `latestOpeningEntry.date <= toDate` (`L3583-3608`), computes unclosed current-year profit `bsNetProfit = bsRevenue - bsExpenses` (`L3620-3630`), sets `totalEquity = contributedEquity + bsNetProfit`, and checks `|totalAssets - liabilitiesPlusEquity| <= 0.005` (`L3636-3641`).
- **PROVEN DEFECTS:**
  1. **[HIGH] PDF Print Omits `currentYearNetProfit` Row (`FinancialReportsTab.tsx:898-913`):** PDF export passes `rows: [...bs.liabilityLines, ...bs.equityLines]` while `totalsRow` prints `bs.liabilitiesPlusEquity` (which includes `currentYearNetProfit`). Whenever `currentYearNetProfit !== 0`, printed lines do not add up to the printed total.
  2. **[HIGH] Comparative UI Drops Liabilities & Equity (`FinancialReportsTab.tsx:1339-1399`):** Comparative column is rendered ONLY for `assetLines`, omitted for `liabilityLines`, `equityLines`, and `currentYearNetProfit`.
  3. **[MEDIUM] Dimension-Filtered BS Breaks Accounting Equation (`L3407-3409`):** Filtering BS by `projectId` or `costCenterId` breaks `A = L + E` whenever multi-line JEs tag P&L lines with a dimension while leaving Cash/AR/AP untagged.

### 1.4 Cash Flow Statement — IAS 7 (`statutoryReportsEngine.ts:26-216`, `/api/accounting/reports/cash-flow`)
- **PROVEN DEFECTS:**
  1. **[CRITICAL] Post-Rollover Financing Cash Flow Double-Count (`statutoryReportsEngine.ts:134-140`):**
     - For `fromDate = YYYY-01-01` after closing `FY-(YYYY-1)`, `openingToDate = (YYYY-1)-12-31T23:59:59.999Z`.
     - `openBs.contributedEquity` excludes `(YYYY-1)` net profit (still sitting in `currentYearNetProfit` on `12-31`), whereas `closeBs.contributedEquity` includes `(YYYY-1)` net profit (transferred into Retained Earnings `312101` by `OPN-FY-YYYY` on `01-01`).
     - Therefore `financingCashFlow = (closeBs.contributedEquity - openBs.contributedEquity) + ...` **falsely inflates Financing Cash Flow by 100% of prior-year net profit**, causing `netChangeInCash !== actualCashChange`!
  2. **[HIGH] Prefix Whitelist Drops Other BS Accounts (`L81-140`):** Only tracks `111`, `112`, `113`, `114`, `12`, `21`, `22`. Assets/Liabilities under `115*`, `13*`, `23*` are silently omitted, breaking `indirectMethod` reconciliation.
  3. **[HIGH] Direct Method Heuristics & Dropped Transfer Fees (`L162-180`):** Classifies cash lines by `sourceType` substring heuristics (dumping bank loans/drawings into customer receipts / supplier payments) and skips ALL `TREASURY_TRANSFER` lines (`L166`), silently dropping bank transfer fees credited out of source treasury (`ledgerService.ts:4173-4183`).
  4. **[MEDIUM] Drops Transaction Context (`L44-55`):** Calls `generateFinancialReports` without forwarding `client`.

### 1.5 Statement of Changes in Equity (`statutoryReportsEngine.ts:221-276`, `/api/accounting/reports/changes-in-equity`)
- **PROVEN DEFECTS:**
  1. **[CRITICAL] Fails Reconciliation After Rollover & When `fromDate` Omitted (`L244-262`):**
     - After rollover (`fromDate = YYYY-01-01`), `openingEquity` (`totalEquity`) already includes prior-year net profit, AND `capitalChanges = closeBs.contributedEquity - openBs.contributedEquity` ALSO includes prior-year net profit rolled into `312101`. Result: `expectedClosing = closingEquity + priorYearNetProfit`, setting `isReconciled: false` and mislabeling prior-year profit as `capitalAdditions`.
     - When `fromDate` is omitted, `openingEquity = 0` while `netProfitForPeriod` sums all historical years, again causing `isReconciled: false`.
  2. **[MEDIUM] Conflated Additions & Drawings (`L253-256`):** Derives `capitalAdditions` and `ownerDrawings` from net delta of `31*`, masking offsetting capital injections and drawings within the same period.

### 1.6 Aging Reports & Subledger Reconciliation (`statutoryReportsEngine.ts:281-506`, `reconciliationEngine.ts:31-252`)
- **PROVEN DEFECTS:**
  1. **[CRITICAL] Broken Historical `asOfDate` (`statutoryReportsEngine.ts:343-457`, `reconciliationEngine.ts:59-121`):** Filters document date `<= asOfDate` but reads **live current** `balanceDue`, `unappliedAmount`, `StockBalance.onHandBaseQty * avgUnitCostBase`, and `TreasuryAccount.balanceYER` — making historical aging and historical subledger-to-GL tie-out mathematically invalid whenever subsequent payments/receipts/stock moves occur.
  2. **[HIGH] Zero-Flooring of Excess Unapplied Credits (`statutoryReportsEngine.ts:459-479`):** Deducts unapplied credits from aging buckets down to `0` and discards excess advance balances, preventing `aging.totals.totalOpen` from ever equaling AR (`1121*`) or AP (`2111*`) control balances when customers/vendors hold net advances. Also fails to exclude `DRAFT` documents (`notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"]`).
  3. **[HIGH] Reconciliation Engine Masks Variances (`reconciliationEngine.ts:119, 180, 197`):** Uses `tolerance = 1` (`1.00 YER` shown as `"✅ Zero Variance"` in UI), skips `isActive: false` treasuries still holding GL balances, ignores `tenantSlug` parameter, and takes `Math.max(onHandBaseQty, qtyOnHandBase)`.

### 1.7 Notes/Disclosures, Ratios, Tax Summary, Cost Centers & Drill-Down
- **Disclosures (`statutoryReportsEngine.ts:838-1033`):** Dynamic 7-note computation, **but** Note 1 (`L947`) sets `trialBalanceBalanced: reports.balanceSheet.isBalanced` (checks BS not TB!), Note 1 (`L948-949`) hardcodes `"Weighted Average Cost"` and `"Straight-Line Monthly"`, and Note 5 (`L860`) ignores `toDate`.
- **Financial Ratios (`statutoryReportsEngine.ts:662-720`):** `arDaysDso` and `apDaysDpo` hardcode `* 365` (`L697-698`) regardless of actual date-range length (12x overstated on monthly reports); ignores `costCenterId`.
- **Tax Summary (`taxEngine.ts:187-338`):** Counts `DRAFT`/`PENDING_APPROVAL`/`REJECTED` invoices and bills (`L204-205, 222-223`), loads all expenses unfiltered (`L239-251`), hardcodes `214101`/`114301`/`214201`, and deducts Sales WHT from Output VAT!
- **Cost Center P&L (`accountingCoreEngine.ts:475-538`):** Does not roll up child cost centers into parent cost centers.
- **Drill-Down (`statutoryReportsEngine.ts:725-825, 1038-1254`):** Traverses COA hierarchy cleanly, **but** hard-caps ledger drill-down at `take: 250` with no pagination and lacks source links for `OperatingExpense`, `WorkerWage`, `TreasuryTransfer`, and `StockMovement` JEs.

---

## 2. Summary of Report Trustworthiness, Comparative & Export Controls

| Report / Feature | Mathematically Trustworthy Today? | Comparative Supported? | Multi-Currency Supported? | PDF / Excel Export Status |
|---|---|---|---|---|
| **Trial Balance** | **NO** (Post-rollover 2x; date-filtered missing opening) | `MISSING` | `MISSING` (Dead toggle) | **BROKEN** (Excel sums all 6 hierarchy levels -> up to 6x) |
| **Income Statement** | **NO** (Drops `54+` expenses) | API + UI (`PARTIAL` — hides comp-only rows) | `MISSING` | **BROKEN** (Excel writes only `projectBreakdown`) |
| **Balance Sheet** | **CONDITIONAL** (Entity-wide current FY only; fails dimension filter) | API + UI (`PARTIAL` — omits L&E comparative) | `MISSING` | **BROKEN** (PDF omits `currentYearNetProfit` line) |
| **Cash Flow (IAS 7)** | **NO** (Post-rollover 2x profit; missing prefixes; direct drops fees) | API only (UI drops it) | `MISSING` | **BROKEN** (PDF falls back to Trial Balance) |
| **Changes in Equity** | **NO** (Post-rollover `isReconciled: false`) | `MISSING` | `MISSING` | **BROKEN** (PDF falls back to Trial Balance) |
| **AR / AP Aging** | **NO** (Historical `asOfDate` invalid; excess credits floored to 0) | `MISSING` | `MISSING` | **BROKEN** (PDF falls back to Trial Balance) |
| **Subledger Reconciliation** | **NO** (Historical `asOfDate` invalid; `tolerance = 1`; `Math.max` stock) | `MISSING` | `MISSING` | **BROKEN** (PDF falls back to Trial Balance) |
| **Tax Summary** | **NO** (Sales WHT in Input VAT; unapproved docs counted) | API only (UI drops it) | `MISSING` | **BROKEN** (PDF falls back to Trial Balance) |
| **Disclosures & Ratios** | **PARTIAL** (Hardcoded policy text; DSO/DPO `* 365`) | Ratios API only | `MISSING` | **BROKEN** (PDF falls back to Trial Balance) |
