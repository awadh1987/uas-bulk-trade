import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "@/lib/prisma";
import { getBootstrapState } from "@/lib/serverBootstrap";
import { ensure6GenerationCoaHierarchy } from "@/lib/accountingCoreEngine";
import { ensureCommercialTenantDefaults } from "@/lib/tenant/commercialBootstrapDefaults";
import { postJournalEntry } from "@/lib/accounting/ledgerService";
import {
  hasLegacyAgriLabel,
  normalizeCommercialCoaLabelsTx,
  runCommercialHygieneCheck,
} from "@/lib/commercialHygieneCheck";
import {
  assertNotProdDatabaseInTest,
  assertPostgresUrlInTest,
} from "@/lib/testDbGuard";

test("Stage 1 — Commercial COA Hygiene, Legacy 113101 Normalization & Postgres URL Guard", async (t) => {
  assertNotProdDatabaseInTest();
  assertPostgresUrlInTest();
  await getBootstrapState();
  await ensure6GenerationCoaHierarchy();
  await ensureCommercialTenantDefaults(undefined, { reconcileCatalog: false });

  await t.test("1. testDbGuard validates postgresql:// scheme and blocks prod DB names", () => {
    assert.throws(
      () => assertPostgresUrlInTest("file:./prisma/dev.db"),
      /TEST_DB_URL_PROTOCOL_INVALID/
    );
    assert.throws(
      () => assertNotProdDatabaseInTest("postgresql://u:p@localhost:5432/trading_ye_prod"),
      /PROD_DB_GUARD_VIOLATION/
    );
    assert.doesNotThrow(() =>
      assertNotProdDatabaseInTest("postgresql://u:p@localhost:5432/ephem_ty_test_stage1")
    );
  });

  await t.test("2. Renames legacy 113101 agri COA label non-destructively while preserving GL lines", async () => {
    const acc113101 = await prisma.account.findUniqueOrThrow({ where: { code: "113101" } });

    // Post a balanced inventory JE referencing 113101
    const je = await postJournalEntry({
      date: new Date(),
      reference: `S1-HYG-${Date.now()}`,
      narrationAr: "قيد اختبار سلامة 113101",
      sourceType: "INVENTORY_MOVEMENT",
      skipApprovalCheck: true,
      lines: [
        { accountId: acc113101.id, debit: 1500 },
        { accountCode: "311101", credit: 1500 },
      ],
    });
    assert.equal(je.status, "POSTED");

    // Simulate legacy agricultural label on 113101
    await prisma.account.update({
      where: { id: acc113101.id },
      data: { nameAr: "علاقيات صنف 1 ممتاز", nameEn: "Grade 1 Qat Stock" },
    });

    const beforeCheck = await runCommercialHygieneCheck();
    assert.equal(beforeCheck.ok, false);
    assert.ok(beforeCheck.legacyAgriAccounts.some((a) => a.code === "113101"));

    // Run non-destructive normalization
    const res = await normalizeCommercialCoaLabelsTx();
    assert.equal(res.renamedCount, 1);
    assert.equal(res.renamed[0]?.code, "113101");
    assert.equal(hasLegacyAgriLabel(res.renamed[0]?.afterNameAr, res.renamed[0]?.afterNameEn), false);

    // Account ID and JE line reference remain 100% intact
    const reloaded = await prisma.account.findUniqueOrThrow({ where: { id: acc113101.id } });
    assert.equal(reloaded.code, "113101");
    assert.equal(hasLegacyAgriLabel(reloaded.nameAr, reloaded.nameEn), false);

    const lineCount = await prisma.journalEntryLine.count({
      where: { journalEntryId: je.id, accountId: acc113101.id },
    });
    assert.equal(lineCount, 1);

    const afterCheck = await runCommercialHygieneCheck();
    assert.equal(afterCheck.ok, true);
    assert.equal(afterCheck.legacyAgriAccounts.length, 0);
    assert.equal(afterCheck.glBalanced, true);
    assert.equal(afterCheck.invalidControlAccounts.length, 0);
    assert.equal(afterCheck.invalidTaxAccounts.length, 0);
    assert.equal(afterCheck.unlinkedActiveWarehouses.length, 0);
  });
});
