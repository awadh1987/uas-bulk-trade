# 12 — Evidence & Source References Index

**Audit Date:** 2026-12-06 | **Baseline:** Git `3210bc5` (`/var/www/trading-ye`)

This index catalogs all primary source files, database objects, configuration files, and test suites directly inspected during the read-only audit.

---

## 1. Environment, Infrastructure & Live PostgreSQL Observations (Read-Only)

| Source / Command | Key Verified Facts |
|---|---|
| `git -C /var/www/trading-ye log -n 10 --oneline` | `HEAD` is `3210bc5` (`feat(trading): consolidate commercial sector defaults and remove harvest mode`). |
| `/var/www/trading-ye/.env.production` (Boolean key presence only) | `SESSION_SECRET=SET`, `JWT_SECRET=SET`, `DATABASE_URL=SET`; **`UAS_SESSION_SECRET=UNSET`**, **`UAS_VENDOR_ADMIN_TOKEN=UNSET`**, **`UAS_CLIENT_PORTAL_SECRET=UNSET`**, **`UAS_WEBHOOK_SECRET=UNSET`**, **`TRADING_YE_GATE_TOKEN=UNSET`**, **`TRADING_YE_GATE_URL=UNSET`**. |
| `systemctl is-active ...` & `ss -tlnp` | `trading-ye.service` (`127.0.0.1:3010`), `uas-qat.service`, `eventledger-api.service`, `eventledger-web.service`, `eventledger-worker.service` all `active`. `python3` actively listening on `127.0.0.1:8765`. |
| `/etc/nginx/sites-enabled/*trading-ye*` | Proxies `trading-ye.online`, `*.trading-ye.online`, and `adminportal.trading-ye.online` `location /` -> `127.0.0.1:3010`; no block on `/api/internal/*` or `/api/voice-gate`. |
| `/var/www/trading-ye/tenants_registry.json` | Lists `default` and `alnsyry` (`trading_ye_alnsyry`); omits `kamel` present in `public.tenants`. |
| PostgreSQL `trading_ye_prod` (`SET default_transaction_read_only = on`) | 6 schemas (`public`, `tenant_alpha_1796424408853`, `tenant_beta_1796424408853`, `tenant_gamma_1796424408853`, `tenant_kamel`, `tenant_sync_gov_test_520652`). `_prisma_migrations` does not exist. 204 numeric columns are `numeric(65,30)`. `0` `CHECK` constraints, `0` triggers. `JournalEntry`: 14 rows (`JV-2026-00015` `POSTED` Debit `700.00` Credit `0.00`; `JV-2026-00003`/`JV-2026-00007` `VOIDED` unbalanced). `AccountingPeriod`: 12 rows (`fiscalYearId = NULL`). `Currency`: 0, `ExchangeRate`: 0, `CurrencyRate`: 3 (`YER=1`, `SAR=425`, `USD=1620`). `24` harvest-named accounts. |
| PostgreSQL `trading_ye_alnsyry` (`SET default_transaction_read_only = on`) | 86 tables; `_prisma_migrations` does not exist; 204 `numeric(65,30)` cols; `0` CHECK/triggers; `FiscalYear=0`, `AccountingPeriod=0`, `Currency=0`, `ExchangeRate=0`, `JournalEntry=0`, `ClientGoodsRequest=5`, `5` harvest-named accounts. |
| PostgreSQL `\l` | ~48 leftover test databases owned by `trading_ye_user` (`trading_ye_p1_*`..`p6_*`, `phase0_*`, `phase2_3_*`, etc.). |

---

## 2. Schema & Migration Sources (`prisma/`)

| File | Verified References |
|---|---|
| `prisma/schema.prisma` | 2,420 lines, `postgresql`, 0 `Float` fields, all monetary/qty fields `Decimal`; `JournalEntry` (`L57-86`), `JournalEntryLine` (`L88-119`, 0 indexes), `EnterpriseProfile` (`L135-184`), `SystemSettings` (`L186-211`), `CurrencyRate`/`Currency`/`ExchangeRate` (`L213-247`), `PurchaseOrder`/`GoodsReceipt`/`VendorBill`/`PaymentVoucher` (`L411-610`), `Customer`/`SalesInvoice`/`ReceiptVoucher` (`L616-761`), `InventoryLot` (`L767-794`), `TreasuryAccount`/`TreasuryTransaction` (`L816-857, 1123-1138`), `AuditLog`/`ImmutableAuditLog` (`L1029-1052`, 0 indexes), `InventoryItem`/`StockBalance`/`StockMovement` (`L1188-1337`), `CostCenter`/`FiscalYear`/`AccountingPeriod`/`TaxCode`/`TaxRate` (`L1471-1574`), `FixedAsset`/`FixedAssetDepreciation` (`L2367-2420`). `onDelete: Cascade` on `L91, 468, 771, 799, 862, 906, 909, 939, 947, 1285, 1287, 1306, 1865, 2324, 2407`. |
| `prisma/migrations/*/migration.sql` | 6 migrations (`00000000000000_baseline_postgresql` through `20261203170000_license_seat_device_requests`); 41 columns across 7 tables missing from migrations (`GoodsReceipt`, `InventoryLot`, `InventoryItem`, `StockBalance`, `StockMovement`, `ClientGoodsRequestLine`, `PortalCatalogBoardItem`). |
| `prisma/seed.ts` | Default `EnterpriseProfile`, COA seeding (`L64-85`). |

---

## 3. Core Backend Libraries (`src/lib/`)

| File | Verified Functions & Line References |
|---|---|
| `src/lib/accounting/ledgerService.ts` | `getExchangeRateToYER` (`L262-270`), `nextSequenceCode` (`L357-402`), `resolvePostingAccount` (`L415-430`), `postJournalEntry` (`L653-965`), `documentDelegatedSources` (`L873-891`), `reverseJournalEntry` (`L971-1061`), `postVendorBill` (`L1068-1545`), `postVendorPayment` (`L1551-1865`), `postSalesInvoice` (`L1872-2350`), `postCustomerReceipt` (`L2356-2640`), `postOperatingExpenseJournalTx` (`L2645-2805`), `postWorkerWageJournalTx` (`L2810-2960`), `buildHierarchicalCoaTree` (`L3095-3113`), `createHierarchicalAccount` (`L3275-3289`), `getCoaTreeWithBalances` (`L3370-3393`), `generateFinancialReports` (`L3407-3685`), `createTreasuryAccount` (`L3751-3910`), `syncTreasuryBalancesFromGlTx` (`L4022-4065`), `transferBetweenTreasuries` (`L4114-4204`), `getTreasuryLedgerAndReconcile` (`L4232-4357`), `updateJournalEntry` (`L4515-4665`), `updateSaleTransactionAtomic` (`L5021-5227`). |
| `src/lib/accounting/coaCatalog.ts` | 6-generation COA catalog (`L1-223`, `121300` Vehicles `L94`, contra `122101` `L98`, `411401` `L155`). |
| `src/lib/accountingCoreEngine.ts` | `SUB_LEDGER_CONTROL_SPECS` (`L103-108` `121300` collision), `assertPostableAccount` (`L372-387`), `costCenterProfitAndLoss` (`L475-538`). |
| `src/lib/accountingSettings.ts` | `DEFAULT_CONTROL_ACCOUNTS` (`L114-143`), `parseAccountingSettings` (`L175-263`). |
| `src/lib/accounting/periodEngine.ts` | `assertDateInOpenAccountingPeriod` (`L105`), `assertCommercialPostingDateOpenTx` (`L126-160`), `runPeriodCloseChecklist` (`L162-256`), `updateAccountingPeriodStatus` (`L258-295`). |
| `src/lib/fiscalYearClosingEngine.ts` | `createFiscalYear` (`L178-206`), `runFiscalYearPrecheck` (`L256-487`), `executeFiscalYearCloseAndRollover` (`L497-931`, `OPN` `L853-875`, RE plug `L830-850`, FX sign `L799`). |
| `src/lib/multiCurrencyEngine.ts` | `DEFAULT_CURRENCIES` (`L15-66`), `balanceDualCurrencyLines` (`L126-198`), `computeRealizedFxGainLoss` (`L215-241`), `computeUnrealizedFxRevaluation` (`L266-379`). |
| `src/lib/accounting/fixedAssetEngine.ts` | `registerFixedAsset` (`L114-287`), `runMonthlyDepreciation` (`L302-454`), `disposeFixedAsset` (`L456-620`). |
| `src/lib/accounting/taxEngine.ts` | Default tax codes (`L19-55`), `resolveTaxCodeTx` (`L91-120`), `computeDocumentTaxTx` (`L135-185`), `generateTaxSummaryReport` (`L187-338`). |
| `src/lib/accounting/statutoryReportsEngine.ts` | `generateCashFlowStatement` (`L26-216`), `generateStatementOfChangesInEquity` (`L221-276`), `generateAgingReport` (`L281-506`), `generatePartyStatement` (`L511-665`), `generateFinancialRatios` (`L662-720`), `drilldown` (`L725-825, 1038-1254`), `generateStatutoryDisclosureNotes` (`L838-1033`). |
| `src/lib/accounting/reconciliationEngine.ts` | `runSubLedgerReconciliation` (`L31-252`, `tolerance=1` `L197`, `Math.max` `L180`). |
| `src/lib/decimalMath.ts` | `BigInt` 10^8 scale, `scaledIntToNumber` (`L69`). |
| `src/lib/excelExport.ts` | `exportFinancialStatementsToExcel` (`L432-493`). |
| `src/lib/treasury/bankWalletGateway.ts` | `executeBankOrWalletPayout` (`L184-530`, `fetch` in tx `L312-327`, fake hash `L516`), webhook (`L537-736`, fallback secret `L552-555`), `autoReconcileStatementRows` (`L849-942`). |
| `src/lib/ops/core2OpsService.ts` | Inbound GRN (`L1374-1520`), Outbound Dispatch (`L2256-2462`, WAC `L2380`, replacement skip `L2415`), Returns (`L2761-3150`). |
| `src/lib/multiUnitInventoryEngine.ts` & `src/lib/inventoryGlBridge.ts` & `src/lib/catalog/catalogImportEngine.ts` | Negative WAC `Math.max(0, prevQtyBase)` (`multiUnitInventoryEngine.ts:85`); stock layer GL bridge; unposted bulk import (`catalogImportEngine.ts:904-951`). |
| `src/lib/clientPortal/portalService.ts` & `paymentGateService.ts` | Post-handover `AMEND` (`portalService.ts:2576-2880`), `HANDOVER` (`L3349-3425`), payment gate (`paymentGateService.ts:885-1130`), `clientAuth.ts:126-138`. |
| `src/lib/authSession.ts`, `permissions.ts`, `approvalEngine.ts`, `apiHelpers.ts`, `idempotencyGuard.ts` | Session fallback (`authSession.ts:21-30`), RBAC matrix (`permissions.ts:249-308, 706-726`), `decideApprovalRequest` (`approvalEngine.ts:487-803`), `resolveVerifiedActor` (`apiHelpers.ts:176-264`), `inFlightMap` (`idempotencyGuard.ts:14-243`). |
| `src/lib/tenant/tenantDbManager.ts`, `tenantContext.ts`, `src/proxy.ts`, `src/lib/prisma.ts` | `AsyncLocalStorage` proxy (`prisma.ts:30-40`), `POOLED_RLS` (`tenantDbManager.ts:316-374`), runtime column patch (`L938-995, 1255-1258`), header precedence (`tenantContext.ts:76-134`, `proxy.ts:145-167`). |
| `src/lib/serverBootstrap.ts`, `backupService.ts`, `scopedResetEngine.ts`, `sync/syncEngine.ts`, `ai/agentServerExecutor.ts`, `billing/subscriptionService.ts` | `generateAuditHash` (`serverBootstrap.ts:127-137`), restore audit wipe (`backupService.ts:136-137, 1737-1789`), reset (`scopedResetEngine.ts:84,248,546-604`), unposted sync (`syncEngine.ts:643-727`), AI agent (`agentServerExecutor.ts:315-343, 1080-1349`), SaaS `orders.json` (`subscriptionService.ts`). |

---

## 4. API Routes (`src/app/api/`)

- **Accounting & Reports:** `/api/accounting/coa`, `cost-centers`, `currencies`, `exchange-rates`, `fiscal-years/*`, `fixed-assets`, `fx-revaluation`, `journal`, `periods`, `reconciliation`, `taxes`, and all 12 `/api/accounting/reports/*` routes.
- **Subledgers & Operations:** `/api/sales`, `/api/sales/[id]`, `invoices`, `receipts`, `customers`, `/api/installments`, `/api/procurement/{vendors,pos,bills,payments}`, `/api/treasury/*`, `/api/inventory/*`, `/api/ops/*`, `/api/commercial/ops`, `/api/expenses/*`, `/api/workers/*`, `/api/projects/*`, `/api/portal/*`, `/api/portal-admin/*`.
- **Governance, Sync, AI & Voice:** `/api/approvals/*`, `/api/audit/*`, `/api/auth/*`, `/api/bootstrap`, `/api/users/*`, `/api/system/{settings,reset,restore}`, `/api/sync/*`, `/api/ai/{agent,extract-document/post}`, `/api/support/chat`, `/api/public/verify`, `/api/voice-gate`, `/api/internal/voice-gate/execute`.

---

## 5. UI Components (`src/components/`) & Test Suite (`tests/`)

- **UI Audited:** `CoaTreeTab.tsx`, `GeneralLedgerTab.tsx`, `FinancialReportsTab.tsx`, `FiscalYearClosingModal.tsx`, `MultiCurrencyFxPanel.tsx`, `AccountingSettingsPanel.tsx`, `ProcurementTab.tsx`, `ApprovalsCenter.tsx`, `ApprovalRulesMatrixPanel.tsx`, `VoucherModal.tsx`, `UasAppShell.tsx`, `CommercialCore2OpsPanel.tsx`, `ProjectsManagerTab.tsx`, and `tabs/{SalesTab,TreasuryTab,ExpensesTab,InventoryTab,CustomersTab,AuditTab,DashboardTab,WorkersTab,ProjectsTab}.tsx`.
- **Tests Audited:** All **84** `tests/*.test.ts` files (inventory & categorization in Report 10), including live-DB mutator `tests/accountingCore6GenAndCostCenter.test.ts` (`L45-71, 244-255`).
