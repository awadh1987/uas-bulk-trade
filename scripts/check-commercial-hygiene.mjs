#!/usr/bin/env node
/**
 * Repeatable read-only commercial COA & DB hygiene verifier.
 * Usage:
 *   DATABASE_URL="postgresql://..." node scripts/check-commercial-hygiene.mjs
 * Or pass --db <db_name> to run read-only via local postgres (never prints credentials).
 */
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const dbIdx = args.indexOf("--db");
const dbs =
  dbIdx >= 0 && args[dbIdx + 1]
    ? [args[dbIdx + 1]]
    : ["trading_ye_prod", "trading_ye_alnsyry", "trading_ye_kamel", "trading_ye_alqtamy"];

function queryPsql(db, sql) {
  return execFileSync(
    "sudo",
    ["-u", "postgres", "psql", "-P", "pager=off", "-At", "-F", "|", "-d", db, "-c", sql],
    { encoding: "utf8" }
  ).trim();
}

let allPassed = true;

for (const db of dbs) {
  const agriAccounts = queryPsql(
    db,
    `SELECT code, "nameAr", "nameEn" FROM "Account"
     WHERE "isActive" = true AND "archivedAt" IS NULL
       AND ("nameAr" ~ '(علاق|القات|حصاد|قطف|مرش|مقطوف|مزرع|محاصيل|محصول|مزارع|نبات|بزغ|زراعي|مزارعين)'
         OR "nameEn" ~* '(qat|harvest|farm|alaq|crop|agri)')
     ORDER BY code;`
  );
  const glDiff = Number(
    queryPsql(
      db,
      `SELECT COALESCE(ROUND(SUM(l."baseDebit" - l."baseCredit")::numeric, 4), 0)
       FROM "JournalEntryLine" l
       JOIN "JournalEntry" j ON j.id = l."journalEntryId"
       WHERE j.status = 'POSTED' AND j."documentStatus" = 'POSTED';`
    ) || "0"
  );
  const unlinkedWh = queryPsql(
    db,
    `SELECT code, "nameAr" FROM "Warehouse"
     WHERE "isActive" = true AND ("glAccountId" IS NULL OR "costCenterId" IS NULL);`
  );
  const invalidTaxAcc = queryPsql(
    db,
    `SELECT tc.code, tc."salesTaxAccountCode", tc."purchaseTaxAccountCode", tc."whtAccountCode"
     FROM "TaxCode" tc
     WHERE tc."isActive" = true AND (
       NOT EXISTS (SELECT 1 FROM "Account" a WHERE a.code = tc."salesTaxAccountCode" AND a."isActive" = true AND a."isPosting" = true)
       OR NOT EXISTS (SELECT 1 FROM "Account" a WHERE a.code = tc."purchaseTaxAccountCode" AND a."isActive" = true AND a."isPosting" = true)
       OR NOT EXISTS (SELECT 1 FROM "Account" a WHERE a.code = tc."whtAccountCode" AND a."isActive" = true AND a."isPosting" = true)
     );`
  );

  const ok =
    agriAccounts === "" &&
    Math.abs(glDiff) <= 0.01 &&
    unlinkedWh === "" &&
    invalidTaxAcc === "";
  if (!ok) allPassed = false;

  console.log(
    JSON.stringify({
      db,
      ok,
      legacyAgriAccountsCount: agriAccounts ? agriAccounts.split("\n").length : 0,
      glBalanceDiff: glDiff,
      unlinkedActiveWarehousesCount: unlinkedWh ? unlinkedWh.split("\n").length : 0,
      invalidTaxAccountsCount: invalidTaxAcc ? invalidTaxAcc.split("\n").length : 0,
    })
  );
}

process.exit(allPassed ? 0 : 1);
