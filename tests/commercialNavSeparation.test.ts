import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  getSidebarSectionsForSector,
  resolveCommercialHashForSubTab,
  resolveCommercialSubTabFromHash,
  resolveSidebarCommercialItemForSubTab,
  type CommercialWorkspaceSubTab,
} from "../src/lib/erpNavigation";

describe("Commercial Navigation Separation — Overview vs Catalog/Pricing vs Core 2", () => {
  it("maps the 3 commercial sidebar items to 3 distinct hashes and 3 distinct active sidebar IDs", () => {
    const subTabs: CommercialWorkspaceSubTab[] = ["orders", "warehouse", "core2"];

    const hashes = subTabs.map((sub) => resolveCommercialHashForSubTab(sub));
    assert.deepEqual(hashes, [
      "#/commercial/orders",
      "#/commercial/catalog-pricing",
      "#/commercial/core2",
    ]);
    assert.equal(new Set(hashes).size, 3);

    const activeSidebarItems = subTabs.map((sub) => resolveSidebarCommercialItemForSubTab(sub));
    assert.deepEqual(activeSidebarItems, [
      "sector_commercial",
      "commercial_orders",
      "commercial_dispatch",
    ]);
    assert.equal(new Set(activeSidebarItems).size, 3);

    // Round-trip hash -> subTab -> hash stays deterministic
    for (const sub of subTabs) {
      const hash = resolveCommercialHashForSubTab(sub);
      assert.equal(resolveCommercialSubTabFromHash(hash), sub);
    }
  });

  it("preserves backward-compatible fallbacks for legacy /commercial, warehouse, and dispatch links", () => {
    assert.equal(resolveCommercialSubTabFromHash(undefined), "orders");
    assert.equal(resolveCommercialSubTabFromHash(""), "orders");
    assert.equal(resolveCommercialSubTabFromHash("commercial"), "orders");
    assert.equal(resolveCommercialSubTabFromHash("#/commercial"), "orders");
    assert.equal(resolveCommercialSubTabFromHash("#/commercial/overview"), "orders");
    assert.equal(resolveCommercialSubTabFromHash("#/commercial/catalog"), "catalog");

    assert.equal(resolveCommercialSubTabFromHash("#/commercial/catalog-pricing"), "warehouse");
    assert.equal(resolveCommercialSubTabFromHash("warehouse"), "warehouse");
    assert.equal(resolveCommercialSubTabFromHash("#/commercial/pricing"), "warehouse");

    assert.equal(resolveCommercialSubTabFromHash("#/commercial/core2"), "core2");
    assert.equal(resolveCommercialSubTabFromHash("#/commercial/dispatch"), "core2");
    assert.equal(resolveCommercialSubTabFromHash("#/commercial/inbound"), "core2");
    assert.equal(resolveCommercialSubTabFromHash("#/commercial/outbound"), "core2");
    assert.equal(resolveCommercialSubTabFromHash("#/commercial/returns"), "core2");
  });

  it("wires SidebarNav, UasAppShell, and CommercialSectorWorkspace to distinct screens without duplicate views", () => {
    const sections = getSidebarSectionsForSector("COMMERCIAL");
    const allItemIds = sections.flatMap((s) => s.items.map((i) => i.id));
    assert.ok(allItemIds.includes("sector_commercial"));
    assert.ok(allItemIds.includes("commercial_orders"));
    assert.ok(allItemIds.includes("commercial_dispatch"));

    const sidebarSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/SidebarNav.tsx"),
      "utf8"
    );
    assert.ok(sidebarSrc.includes("resolveSidebarCommercialItemForSubTab"));
    assert.ok(
      sidebarSrc.includes('case "commercial_orders":') &&
        sidebarSrc.includes('setCommSubTab("warehouse")'),
      "الكتالوج والتسعير must open canonical catalog/pricing editor (warehouse)"
    );
    assert.ok(
      sidebarSrc.includes('case "commercial_dispatch":') &&
        sidebarSrc.includes('setCommSubTab("core2")'),
      "الوارد والصادر والإرساليات (Core 2) must open CommercialCore2OpsPanel (core2)"
    );

    const shellSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/UasAppShell.tsx"),
      "utf8"
    );
    assert.ok(shellSrc.includes("resolveCommercialHashForSubTab(commercialSubTab)"));
    assert.equal(
      shellSrc.includes('expectedHash = "#/commercial";'),
      false,
      "UasAppShell must not collapse all commercial screens into a single #/commercial hash"
    );
    assert.ok(shellSrc.includes("activeCommercialSubTab={commercialSubTab}"));
    assert.ok(shellSrc.includes("activeSubTab={commercialSubTab}"));

    const workspaceSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/CommercialSectorWorkspace.tsx"),
      "utf8"
    );
    assert.ok(workspaceSrc.includes('data-testid="commercial-screen-catalog-pricing"'));
    assert.ok(workspaceSrc.includes('data-testid="commercial-screen-core2"'));
    assert.ok(workspaceSrc.includes('data-testid="commercial-screen-overview"'));
  });
});
