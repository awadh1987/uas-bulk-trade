import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { prisma } from "../src/lib/prisma";
import { ensureCommercialTenantDefaults } from "../src/lib/tenant/commercialBootstrapDefaults";

describe("Wave 2 — Migration Parity, Registry Unification & Warehouse Bootstrap Ordering", () => {
  it("links WH-MAIN and WH-DIST to Gen-6 GL account and CostCenter in a single bootstrap pass", async () => {
    await ensureCommercialTenantDefaults(prisma, {
      tenantSlug: "default",
      force: true,
      reconcileCatalog: false,
    });

    const warehouses = await prisma.warehouse.findMany({
      where: { code: { in: ["WH-MAIN", "WH-DIST"] } },
      select: { code: true, glAccountId: true, costCenterId: true },
      orderBy: { code: "asc" },
    });
    assert.equal(warehouses.length, 2, "Both WH-MAIN and WH-DIST must exist");
    for (const wh of warehouses) {
      assert.ok(wh.glAccountId, `${wh.code} must have glAccountId linked on initial bootstrap`);
      assert.ok(wh.costCenterId, `${wh.code} must have costCenterId linked on initial bootstrap`);
    }
  });

  it("loads .env before resolving registryFilePath and uses prisma migrate deploy in issue-license.mjs", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "scripts/licensing/issue-license.mjs"),
      "utf8"
    );
    const loadEnvCallIdx = src.indexOf("loadEnvFromDisk();");
    const regPathIdx = src.indexOf("const registryFilePath =");
    assert.ok(loadEnvCallIdx > 0 && regPathIdx > loadEnvCallIdx, "loadEnvFromDisk() must run before registryFilePath");
    assert.ok(src.includes('"migrate", "deploy"'), "issue-license.mjs must use prisma migrate deploy");

    const tlsSrc = fs.readFileSync(
      path.join(process.cwd(), "scripts/sync-tenant-tls.sh"),
      "utf8"
    );
    assert.ok(
      tlsSrc.includes('/var/www/trading-ye/data/tenants_registry.json'),
      "sync-tenant-tls.sh must target canonical data/tenants_registry.json"
    );
  });
});
