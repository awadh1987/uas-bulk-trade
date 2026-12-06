import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import {
  getSectorTerms,
  getSectorUnitOptions,
  isHarvestSector,
  resolveDefaultTradingSector,
} from "../src/lib/sectorTerminology";
import { getDict } from "../src/lib/i18n";
import { ERP_GROUPS, getErpGroupsForSector, getSidebarSectionsForSector } from "../src/lib/erpNavigation";
import {
  DEFAULT_TENANT_FORM_CONFIG,
  type PortalUnitOption,
} from "../src/lib/clientPortal/portalConfig";
import { generateBulkImportSampleText } from "../src/lib/clientPortal/bulkRequestParser";
import { GET as portalConfigGET } from "../src/app/api/client-portal/config/route";

const REPO_ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

describe("Trading-First Defaults & Strict HARVEST Sector Scoping", () => {
  it("resolves COMMERCIAL by default on trading-ye.online and HARVEST only on qat.world", () => {
    const prevPub = process.env.NEXT_PUBLIC_APP_URL;
    const prevDom = process.env.APP_DOMAIN;
    try {
      process.env.NEXT_PUBLIC_APP_URL = "https://trading-ye.online";
      delete process.env.APP_DOMAIN;
      assert.equal(resolveDefaultTradingSector(), "COMMERCIAL");

      delete process.env.NEXT_PUBLIC_APP_URL;
      assert.equal(resolveDefaultTradingSector(), "COMMERCIAL");

      process.env.NEXT_PUBLIC_APP_URL = "https://qat.world";
      assert.equal(resolveDefaultTradingSector(), "HARVEST");
    } finally {
      if (prevPub === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
      else process.env.NEXT_PUBLIC_APP_URL = prevPub;
      if (prevDom === undefined) delete process.env.APP_DOMAIN;
      else process.env.APP_DOMAIN = prevDom;
    }

    assert.equal(isHarvestSector("HARVEST"), true);
    assert.equal(isHarvestSector("COMMERCIAL"), false);
    assert.equal(isHarvestSector(undefined), false);
  });

  it("scopes agricultural harvest/bundle terminology strictly to HARVEST", () => {
    const agriPattern = /(قطفة|القطفات|علاقية|علاقيات|مقطوف|حصاد|مرشة|فرز المحصول)/;
    const commTerms = getSectorTerms("COMMERCIAL", "ar");
    assert.equal(agriPattern.test(JSON.stringify(commTerms)), false);

    const harvestTerms = getSectorTerms("HARVEST", "ar");
    assert.equal(harvestTerms.cycleLabel, "القطفة / المرشة");
    assert.equal(harvestTerms.unitSingular, "علاقية");
    assert.equal(harvestTerms.inboundQtyLabel, "العلاقيات المقطوفة");
  });

  it("uses trading-first labels in i18n and ERP_GROUPS by default, and HARVEST labels when HARVEST is selected", () => {
    const agriPattern = /(قطفة|القطفات|علاقيات|فرز المحصول)/;
    const defaultArDict = getDict("ar");
    assert.equal(agriPattern.test(JSON.stringify(defaultArDict)), false);
    assert.equal(defaultArDict.allHarvests, "كافة الدفعات / الفترات");

    const harvestArDict = getDict("ar", "HARVEST");
    assert.equal(harvestArDict.allHarvests, "كل القطفات/المرشات");

    assert.equal(agriPattern.test(JSON.stringify(ERP_GROUPS)), false);
    const harvestGroups = getErpGroupsForSector("HARVEST");
    assert.ok(harvestGroups.some((g) => g.labelAr.includes("القطفات")));
    assert.ok(harvestGroups.some((g) => g.labelAr.includes("فرز المحصول")));
  });

  it("excludes QAT_BUNCH (علاقية قات) from COMMERCIAL unit dropdowns and defaults while keeping HARVEST separate", () => {
    const legacyMixed: PortalUnitOption[] = [
      { code: "QAT_BUNCH", labelAr: "علاقية قات", labelEn: "Qat Bunch" },
      { code: "KG", labelAr: "كجم", labelEn: "Kg", defaultUnitPrice: 2500 },
      { code: "OTHER", labelAr: "أخرى", labelEn: "Other" },
    ];
    const commFromMixed = getSectorUnitOptions(legacyMixed, "COMMERCIAL");
    assert.equal(
      commFromMixed.some(
        (u: PortalUnitOption) =>
          u.code === "QAT_BUNCH" || u.labelAr.includes("علاقية") || u.labelAr.includes("قات")
      ),
      false
    );
    assert.deepEqual(
      commFromMixed.map((u: PortalUnitOption) => u.code),
      ["CARTON", "BUNDLE", "BAG", "PIECE", "KG", "LITER", "OTHER"]
    );
    assert.equal(commFromMixed.find((u: PortalUnitOption) => u.code === "KG")?.defaultUnitPrice, 2500);

    const commUnits = getSectorUnitOptions(DEFAULT_TENANT_FORM_CONFIG.unitOptions, "COMMERCIAL");
    assert.equal(
      commUnits.some(
        (u: PortalUnitOption) =>
          u.code === "QAT_BUNCH" || u.labelAr.includes("علاقية") || u.labelAr.includes("قات")
      ),
      false
    );
    assert.equal(commUnits[0]?.code, "CARTON");
    assert.equal(commUnits[0]?.labelAr, "كرتون");
    assert.equal(
      DEFAULT_TENANT_FORM_CONFIG.unitOptions.some(
        (u: PortalUnitOption) => u.code === "QAT_BUNCH" || u.labelAr.includes("قات")
      ),
      false
    );

    const harvestUnits = getSectorUnitOptions(DEFAULT_TENANT_FORM_CONFIG.unitOptions, "HARVEST");
    assert.equal(harvestUnits[0]?.code, "QAT_BUNCH");

    const commSample = generateBulkImportSampleText("COMMERCIAL");
    assert.equal(/قات|علاقية|قطفة/.test(commSample), false);

    const harvestSample = generateBulkImportSampleText("HARVEST");
    assert.ok(harvestSample.includes("علاقية"));
    assert.equal(harvestSample.includes("قات"), false);
  });

  it("orders Commercial Sector before Agricultural Sector in SidebarNav and ClientPortalApp and removes Qat placeholders", () => {
    const sidebar = readSrc("src/components/SidebarNav.tsx");
    const sideCommIdx = sidebar.indexOf('data-testid="workspace-sector-tab-commercial"');
    const sideHarvIdx = sidebar.indexOf('data-testid="workspace-sector-tab-harvest"');
    assert.ok(sideCommIdx > 0 && sideHarvIdx > 0 && sideCommIdx < sideHarvIdx);

    const portal = readSrc("src/components/client-portal/ClientPortalApp.tsx");
    const portCommIdx = portal.indexOf('data-testid="portal-sector-tab-commercial"');
    const portHarvIdx = portal.indexOf('data-testid="portal-sector-tab-harvest"');
    assert.ok(portCommIdx > 0 && portHarvIdx > 0 && portCommIdx < portHarvIdx);

    assert.equal(portal.includes("قات صوطي"), false);
    assert.equal(portal.includes("علاقية قات"), false);
    const portalSectionPage = readSrc("src/app/client/portal/[section]/page.tsx");
    assert.ok(portalSectionPage.includes("initialSector={routeSpec.sector}"));

    assert.equal(DEFAULT_TENANT_FORM_CONFIG.unitOptions[0]?.code, "CARTON");
    assert.ok(DEFAULT_TENANT_FORM_CONFIG.unitOptions.some((u) => u.code === "OTHER"));
    assert.ok(portal.includes("قائمة الأسعار والأصناف"));
    assert.ok(portal.includes("استيراد أصناف بالجملة"));
    assert.ok(portal.includes("سلة الأصناف المتكررة"));
    assert.ok(readSrc("src/components/portal-admin/TenantClientPortalAdminPanel.tsx").includes("إعادة للعميل للموافقة"));

    assert.equal(/القات/.test(readSrc("src/components/LoginView.tsx")), false);
    assert.equal(/القات/.test(readSrc("src/components/SuperadminLicenseGeneratorPanel.tsx")), false);
  });

  it("serves commercial-first /api/client-portal/config with zero QAT_BUNCH or علاقية قات for trading-ye.online", async () => {
    const prevPub = process.env.NEXT_PUBLIC_APP_URL;
    const prevDom = process.env.APP_DOMAIN;
    try {
      process.env.NEXT_PUBLIC_APP_URL = "https://trading-ye.online";
      process.env.APP_DOMAIN = "trading-ye.online";

      for (const reqUrl of [
        "https://trading-ye.online/api/client-portal/config",
        "https://trading-ye.online/api/client-portal/config?sector=COMMERCIAL",
      ]) {
        const res = await portalConfigGET(
          new NextRequest(reqUrl, {
            method: "GET",
            headers: { host: "trading-ye.online" },
          })
        );
        assert.equal(res.status, 200);
        const bodyText = await res.text();
        assert.equal(bodyText.includes("علاقية قات"), false);
        assert.equal(bodyText.includes("QAT_BUNCH"), false);
        const payload = JSON.parse(bodyText) as {
          formConfig: { unitOptions: PortalUnitOption[] };
        };
        assert.equal(payload.formConfig.unitOptions[0]?.code, "CARTON");
        assert.equal(payload.formConfig.unitOptions[0]?.labelAr, "كرتون");
      }
    } finally {
      if (prevPub === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
      else process.env.NEXT_PUBLIC_APP_URL = prevPub;
      if (prevDom === undefined) delete process.env.APP_DOMAIN;
      else process.env.APP_DOMAIN = prevDom;
    }
  });

  it("regroups SidebarNav into trading-first collapsible dropdown sections cleanly scoped by sector", () => {
    const agriPattern = /(قطفة|القطفات|علاقيات|فرز المحصول)/;
    const commSections = getSidebarSectionsForSector("COMMERCIAL");
    assert.deepEqual(
      commSections.map((s) => s.id),
      [
        "overview_sectors",
        "sales_portal",
        "procurement_vendors",
        "inventory_operations",
        "finance_accounting",
        "reports_audit",
        "system_admin",
      ]
    );
    assert.equal(commSections[0].defaultExpanded, true);
    assert.equal(commSections[1].defaultExpanded, true);
    for (const secondary of commSections.slice(2)) {
      assert.equal(secondary.defaultExpanded, false);
    }

    const overviewItemIds: string[] = commSections[0].items.map((item) => item.id);
    assert.ok(overviewItemIds.indexOf("sector_commercial") < overviewItemIds.indexOf("sector_harvest"));
    assert.equal(agriPattern.test(JSON.stringify(commSections)), false);

    const harvestSections = getSidebarSectionsForSector("HARVEST");
    const harvestSerialized = JSON.stringify(harvestSections);
    assert.ok(harvestSerialized.includes("القطفات"));
    assert.ok(harvestSerialized.includes("فرز المحصول"));

    const sidebar = readSrc("src/components/SidebarNav.tsx");
    assert.ok(sidebar.includes("ChevronDown"));
    const commIdx = sidebar.indexOf('data-testid="workspace-sector-tab-commercial"');
    const harvIdx = sidebar.indexOf('data-testid="workspace-sector-tab-harvest"');
    assert.ok(commIdx > 0 && harvIdx > 0 && commIdx < harvIdx);
  });

  it("keeps full Client Portal Admin inside SystemTab while scoping Sales & Customers portal views to orders", () => {
    const portalAdminSrc = readSrc("src/components/portal-admin/TenantClientPortalAdminPanel.tsx");
    assert.ok(portalAdminSrc.includes('export type PortalAdminPanelMode = "full_admin" | "sales_desk"'));
    assert.ok(portalAdminSrc.includes("{!isSalesDesk && activeSection === \"catalog\""));
    assert.ok(portalAdminSrc.includes("{!isSalesDesk && activeSection === \"registrations\""));
    assert.ok(portalAdminSrc.includes("{!isSalesDesk && activeSection === \"accounts\""));
    assert.ok(portalAdminSrc.includes("{!isSalesDesk && activeSection === \"payment_channels\""));
    assert.ok(portalAdminSrc.includes("{!isSalesDesk && activeSection === \"settings\""));
    assert.ok(portalAdminSrc.includes('data-testid="open-full-portal-admin-btn"'));

    const systemSrc = readSrc("src/components/tabs/SystemTab.tsx");
    assert.ok(systemSrc.includes('mode="full_admin"'));
    assert.ok(systemSrc.includes('initialSection="catalog"'));

    const customersSrc = readSrc("src/components/tabs/CustomersTab.tsx");
    assert.ok(customersSrc.includes('mode="sales_desk"'));
    assert.ok(customersSrc.includes("canManageSettings={false}"));
    assert.ok(customersSrc.includes("onOpenFullPortalAdmin={"));

    const salesSrc = readSrc("src/components/tabs/SalesTab.tsx");
    assert.ok(salesSrc.includes('mode="sales_desk"'));
    assert.ok(salesSrc.includes("canManageSettings={false}"));
    assert.ok(salesSrc.includes("طلبات بوابة العملاء الواردة"));

    const shellSrc = readSrc("src/components/UasAppShell.tsx");
    assert.ok(shellSrc.includes('if (parts[0] === "requests")'));
    assert.ok(shellSrc.includes('if (hTab === "requests")'));
    assert.ok(shellSrc.includes("openFullClientPortalAdmin"));
  });
});
