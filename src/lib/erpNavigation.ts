import type { ErpGroupId, LanguageCode, TabId, UasUser } from "../types/uas";
import { MODULE_TO_ERP_GROUP } from "./erpModuleGroups";
import { canAccessModule } from "./permissions";
import type { TradingSectorMode } from "./sectorTerminology";

export { MODULE_TO_ERP_GROUP };

export interface ErpSubTabDef {
  id: TabId;
  subdomain: string;
  labelAr: string;
  labelEn: string;
}

export interface ErpGroupDef {
  id: ErpGroupId;
  domainPath: string;
  defaultTab: TabId;
  labelAr: string;
  labelEn: string;
  descriptionAr: string;
  descriptionEn: string;
  subTabs: ErpSubTabDef[];
}

const IS_DEV_MODE = process.env.NODE_ENV === "development";

/**
 * Single canonical source of truth for the 7 operational domains of Trading-YE ERP.
 * Shared by SidebarNav, TopCommandBar breadcrumbs, and CommandSearchModal (Ctrl+K).
 */
export const ERP_GROUPS: ErpGroupDef[] = [
  {
    id: "public",
    domainPath: "dashboard",
    defaultTab: "dashboard",
    labelAr: "الرئيسية والمؤشرات",
    labelEn: "Overview & KPIs",
    descriptionAr: "لوحة المؤشرات التنفيذية والمبيعات والمخزون والخزينة",
    descriptionEn: "Executive KPIs, sales, inventory, and treasury health",
    subTabs: [],
  },
  {
    id: "commercial",
    domainPath: "sales",
    defaultTab: "sales",
    labelAr: "المبيعات ونقاط البيع",
    labelEn: "Sales & POS",
    descriptionAr: "فواتير المبيعات، فاتورة البيع المباشر، والطابور الحضوري",
    descriptionEn: "Sales invoices, direct POS composer, and walk-in queue",
    subTabs: [
      { id: "sales", subdomain: "sales/invoices", labelAr: "فواتير المبيعات ونقاط البيع", labelEn: "Sales Invoices & POS" },
    ],
  },
  {
    id: "inventory",
    domainPath: "inventory",
    defaultTab: "inventory",
    labelAr: "المخزون والمستودعات",
    labelEn: "Inventory & Warehouses",
    descriptionAr: "الأصناف والمستودعات، الكتالوج والتسعير، والتجهيز والشحن والمرتجعات",
    descriptionEn: "Warehouses, multi-unit items, catalog pricing, fulfillment, dispatch & returns",
    subTabs: [
      { id: "inventory", subdomain: "inventory", labelAr: "المخزون والمستودعات", labelEn: "Inventory & Warehouses" },
    ],
  },
  {
    id: "operations",
    domainPath: "procurement",
    defaultTab: "procurement",
    labelAr: "المشتريات والموردون",
    labelEn: "Procurement & Suppliers",
    descriptionAr: "أوامر الشراء والاستلام، فواتير الموردين، وسندات الصرف",
    descriptionEn: "Purchase orders, goods receipts, vendor bills, and payouts",
    subTabs: [
      { id: "procurement", subdomain: "procurement", labelAr: "المشتريات والموردون", labelEn: "Procurement & Suppliers" },
    ],
  },
  {
    id: "projects",
    domainPath: "customers",
    defaultTab: "customers",
    labelAr: "العملاء وبوابة الطلبات",
    labelEn: "Customers & Client Portal",
    descriptionAr: "دليل وكشوفات العملاء، وبوابة الطلبات والمحادثات الموحدة",
    descriptionEn: "Customer directory, account statements, and unified client portal desk",
    subTabs: [
      { id: "customers", subdomain: "customers", labelAr: "العملاء وبوابة الطلبات", labelEn: "Customers & Client Portal" },
    ],
  },
  {
    id: "finance",
    domainPath: "finance",
    defaultTab: "treasury",
    labelAr: "المحاسبة والخزينة",
    labelEn: "Accounting & Treasury",
    descriptionAr: "الخزينة والبنوك، المصروفات، الأجور، شجرة الحسابات، اليومية، التقارير والتدقيق",
    descriptionEn: "Treasury, expenses, payroll, COA, general ledger, financial reports & audit trail",
    subTabs: [
      { id: "treasury", subdomain: "payments", labelAr: "الخزينة والبنوك والمحافظ", labelEn: "Treasury, Banks & Wallets" },
      { id: "expenses", subdomain: "expenses", labelAr: "المصروفات التشغيلية", labelEn: "Operating Expenses" },
      { id: "workers", subdomain: "workers", labelAr: "العمال والأجور اليومية", labelEn: "Workers & Daily Wages" },
      { id: "coa", subdomain: "coa", labelAr: "دليل الحسابات", labelEn: "Chart of Accounts" },
      { id: "ledger", subdomain: "ledger", labelAr: "دفتر اليومية العام", labelEn: "General Ledger" },
      { id: "reports", subdomain: "reports", labelAr: "التقارير المالية", labelEn: "Financial Reports" },
      { id: "audit", subdomain: "audit", labelAr: "الرقابة وسجل التدقيق", labelEn: "Audit & Controls" },
    ],
  },
  {
    id: "admin",
    domainPath: "system",
    defaultTab: "system",
    labelAr: "المتجر الإلكتروني والإعدادات",
    labelEn: "Online Storefront & Settings",
    descriptionAr: "إعدادات المتجر والهوية، المستخدمون والصلاحيات، الأجهزة، وتطبيق الجوال",
    descriptionEn: "Storefront & branding, users & RBAC, devices, security & mobile sync",
    subTabs: [
      { id: "system", subdomain: "system", labelAr: "الهوية والإعدادات والمتجر", labelEn: "Storefront & Settings" },
      { id: "mobile", subdomain: "admin/mobile", labelAr: "تطبيق الجوال والمزامنة", labelEn: "Mobile App & PWA Sync" },
      ...(IS_DEV_MODE
        ? [{ id: "prompt" as TabId, subdomain: "admin/prompt", labelAr: "موجه الوكيل الذكي (Dev)", labelEn: "Agent Prompt (Dev)" }]
        : []),
    ],
  },
];

export function getErpGroupsForSector(_sector: TradingSectorMode = "COMMERCIAL"): ErpGroupDef[] {
  void _sector;
  return ERP_GROUPS;
}

export function resolveGroupForTab(
  tab: TabId,
  sector: TradingSectorMode = "COMMERCIAL"
): ErpGroupDef {
  const groups = getErpGroupsForSector(sector);
  if (tab === "accounting") {
    return groups.find((g) => g.id === "finance")!;
  }
  if (tab === "customers") {
    return groups.find((g) => g.id === "projects")!;
  }
  if (tab === "procurement") {
    return groups.find((g) => g.id === "operations")!;
  }
  if (tab === "expenses" || tab === "workers" || tab === "reports" || tab === "audit" || tab === "treasury" || tab === "coa" || tab === "ledger") {
    return groups.find((g) => g.id === "finance")!;
  }
  if (tab === "projects") {
    return groups.find((g) => g.id === "public")!;
  }
  const direct = groups.find(
    (g) => g.id === tab || g.defaultTab === tab || g.subTabs.some((s) => s.id === tab)
  );
  return direct || groups[0];
}

export function resolveEffectiveTab(tab: TabId, user?: UasUser | null): TabId {
  if (tab === "prompt" && !IS_DEV_MODE) {
    return "dashboard";
  }
  if (tab === "commercial") {
    return "customers";
  }
  const group = ERP_GROUPS.find((g) => g.id === tab);
  if (group && group.subTabs.length > 0) {
    const allowedSub = group.subTabs.find((s) => !user || canAccessModule(user, s.id));
    return allowedSub ? allowedSub.id : group.defaultTab;
  }
  return tab;
}

export interface BreadcrumbContext {
  customersSection?: string;
  commercialSubTab?: CommercialWorkspaceSubTab;
  inventorySection?: "items" | "catalog" | "fulfillment";
}

export function getBreadcrumb(
  tab: TabId,
  lang: LanguageCode,
  sector: TradingSectorMode = "COMMERCIAL",
  context?: BreadcrumbContext
): { groupLabel: string; subLabel?: string } {
  const isAr = lang === "ar";
  const normalize = (value?: string) => (value || "").trim().toLowerCase();
  const dedupe = (groupLabel: string, subLabel?: string) => {
    if (!subLabel || normalize(subLabel) === normalize(groupLabel)) {
      return { groupLabel };
    }
    return { groupLabel, subLabel };
  };

  if (tab === "dashboard") {
    const group = resolveGroupForTab(tab, sector);
    return dedupe(
      isAr ? group.labelAr : group.labelEn,
      isAr ? "لوحة المؤشرات والملخصات" : "Executive Dashboard"
    );
  }
  if (tab === "customers") {
    const group = resolveGroupForTab(tab, sector);
    const isPortal = context?.customersSection === "portal";
    return dedupe(
      isAr ? group.labelAr : group.labelEn,
      isPortal
        ? isAr
          ? "بوابة الطلبات والمحادثات"
          : "Client Portal Hub"
        : isAr
          ? "حسابات وكشوفات العملاء"
          : "Client Ledgers"
    );
  }
  if (tab === "sales") {
    const group = resolveGroupForTab(tab, sector);
    return dedupe(
      isAr ? group.labelAr : group.labelEn,
      isAr ? "فواتير المبيعات ونقاط البيع" : "Sales Invoices & POS"
    );
  }
  if (tab === "commercial") {
    const subTab = context?.commercialSubTab;
    if (subTab === "warehouse" || subTab === "catalog") {
      return dedupe(
        isAr ? "المخزون والمستودعات" : "Inventory & Warehouses",
        isAr ? "الكتالوج والتسعير" : "Catalog & Pricing"
      );
    }
    if (subTab === "core2") {
      return dedupe(
        isAr ? "المخزون والمستودعات" : "Inventory & Warehouses",
        isAr ? "التجهيز والشحن والمرتجعات" : "Fulfillment & Dispatch"
      );
    }
    return dedupe(
      isAr ? "العملاء وبوابة الطلبات" : "Customers & Client Portal",
      isAr ? "بوابة الطلبات والمحادثات" : "Client Portal Hub"
    );
  }
  if (tab === "inventory") {
    const group = resolveGroupForTab(tab, sector);
    if (context?.inventorySection === "catalog") {
      return dedupe(
        isAr ? group.labelAr : group.labelEn,
        isAr ? "الكتالوج والتسعير" : "Catalog & Pricing"
      );
    }
    if (context?.inventorySection === "fulfillment") {
      return dedupe(
        isAr ? group.labelAr : group.labelEn,
        isAr ? "التجهيز والشحن والمرتجعات" : "Fulfillment & Dispatch"
      );
    }
    return dedupe(
      isAr ? group.labelAr : group.labelEn,
      isAr ? "الأصناف والمستودعات" : "Items & Warehouses"
    );
  }
  if (tab === "procurement") {
    const group = resolveGroupForTab(tab, sector);
    return dedupe(
      isAr ? group.labelAr : group.labelEn,
      isAr ? "أوامر الشراء والفواتير" : "Purchase Orders & Bills"
    );
  }
  if (tab === "projects") {
    const group = resolveGroupForTab(tab, sector);
    return dedupe(
      isAr ? group.labelAr : group.labelEn,
      isAr ? "المشاريع والفروع" : "Projects & Branches"
    );
  }

  const group = resolveGroupForTab(tab, sector);
  const groupLabel = isAr ? group.labelAr : group.labelEn;
  const sub = group.subTabs.find((s) => s.id === tab);
  return dedupe(groupLabel, sub ? (isAr ? sub.labelAr : sub.labelEn) : undefined);
}

export type CommercialWorkspaceSubTab = "orders" | "catalog" | "warehouse" | "core2";

/**
 * Resolves a commercial URL hash segment or stored sub-tab token into a canonical
 * CommercialWorkspaceSubTab while preserving backward compatibility for `/commercial`,
 * `#/commercial`, `#/commercial/warehouse`, and `#/commercial/dispatch`.
 */
export function resolveCommercialSubTabFromHash(
  rawHashOrSub?: string | null
): CommercialWorkspaceSubTab {
  if (!rawHashOrSub) return "orders";
  let token = rawHashOrSub.trim().toLowerCase();
  if (token.startsWith("#")) token = token.replace(/^#\/?/, "");
  if (token.startsWith("commercial/")) token = token.slice("commercial/".length);
  if (token === "commercial" || token === "") return "orders";

  const segment = token.split("/")[0] || "";
  switch (segment) {
    case "catalog-pricing":
    case "catalog_pricing":
    case "pricing":
    case "warehouse":
      return "warehouse";
    case "core2":
    case "dispatch":
    case "inbound":
    case "outbound":
    case "returns":
      return "core2";
    case "catalog":
    case "board":
      return "catalog";
    case "orders":
    case "overview":
    default:
      return "orders";
  }
}

export function resolveCommercialHashForSubTab(
  subTab: CommercialWorkspaceSubTab
): string {
  switch (subTab) {
    case "warehouse":
      return "#/commercial/catalog-pricing";
    case "core2":
      return "#/commercial/core2";
    case "catalog":
      return "#/commercial/catalog";
    case "orders":
    default:
      return "#/commercial/orders";
  }
}

export function resolveSidebarCommercialItemForSubTab(
  subTab: CommercialWorkspaceSubTab
): "sector_commercial" | "commercial_orders" | "commercial_dispatch" {
  switch (subTab) {
    case "warehouse":
      return "commercial_orders";
    case "core2":
      return "commercial_dispatch";
    case "orders":
    case "catalog":
    default:
      return "sector_commercial";
  }
}

export type SidebarSectionId =
  | "overview_sectors"
  | "sales_portal"
  | "inventory_operations"
  | "procurement_vendors"
  | "customers_portal"
  | "finance_accounting"
  | "system_admin";

export type SidebarSectionItemId =
  | "sector_commercial"
  | "dashboard"
  | "sales_invoices"
  | "client_ledgers"
  | "client_portal"
  | "commercial_orders"
  | "proc_pos"
  | "proc_bills"
  | "proc_payments"
  | "proc_vendors"
  | "inventory"
  | "commercial_dispatch"
  | "projects"
  | "expenses"
  | "workers"
  | "coa"
  | "ledger"
  | "treasury"
  | "reports"
  | "audit"
  | "system"
  | "superadmin_licenses"
  | "control_panel"
  | "mobile"
  | "prompt";

/** Canonical 1:1 mapping aligning each of the 7 sidebar domains to its ERP group ID. */
export const SIDEBAR_SECTION_ERP_GROUP_MAP: Record<SidebarSectionId, ErpGroupId[]> = {
  overview_sectors: ["public"],
  sales_portal: ["commercial"],
  inventory_operations: ["inventory"],
  procurement_vendors: ["operations"],
  customers_portal: ["projects"],
  finance_accounting: ["finance"],
  system_admin: ["admin"],
};

export interface SidebarSectionItemDef {
  id: SidebarSectionItemId;
  labelAr: string;
  labelEn: string;
  requiredModule?: TabId;
  testId?: string;
}

export interface SidebarSectionDef {
  id: SidebarSectionId;
  labelAr: string;
  labelEn: string;
  defaultExpanded: boolean;
  testId?: string;
  items: SidebarSectionItemDef[];
}

export function getSidebarSectionsForSector(
  sector: TradingSectorMode = "COMMERCIAL"
): SidebarSectionDef[] {
  const isHarvest = sector === "HARVEST";
  return [
    {
      id: "overview_sectors",
      labelAr: "الرئيسية والمؤشرات",
      labelEn: "Overview & KPIs",
      defaultExpanded: true,
      items: [
        {
          id: "dashboard",
          labelAr: "لوحة المؤشرات والملخصات",
          labelEn: "Executive Dashboard",
          requiredModule: "dashboard",
        },
        ...(isHarvest
          ? [
              {
                id: "projects" as const,
                labelAr: "المشاريع والفروع والدورات",
                labelEn: "Projects, Branches & Cycles",
                requiredModule: "projects" as const,
              },
            ]
          : []),
      ],
    },
    {
      id: "sales_portal",
      labelAr: "المبيعات ونقاط البيع",
      labelEn: "Sales & POS",
      defaultExpanded: true,
      testId: "workspace-part-sales-portal",
      items: [
        {
          id: "sales_invoices",
          labelAr: "فواتير المبيعات ونقاط البيع",
          labelEn: "Sales Invoices & POS",
          requiredModule: "sales",
          testId: "workspace-nav-sales-invoices",
        },
      ],
    },
    {
      id: "inventory_operations",
      labelAr: "المخزون والمستودعات",
      labelEn: "Inventory & Warehouses",
      defaultExpanded: false,
      items: [
        {
          id: "inventory",
          labelAr: "المخزون والمستودعات والأصناف",
          labelEn: "Inventory & Warehouses",
          requiredModule: "inventory",
        },
        {
          id: "commercial_orders",
          labelAr: "الكتالوج والتسعير",
          labelEn: "Catalog & Pricing",
          requiredModule: "inventory",
          testId: "workspace-nav-catalog-pricing",
        },
        {
          id: "commercial_dispatch",
          labelAr: "التجهيز والشحن والمرتجعات",
          labelEn: "Fulfillment & Dispatch",
          requiredModule: "inventory",
          testId: "workspace-nav-fulfillment-dispatch",
        },
      ],
    },
    {
      id: "procurement_vendors",
      labelAr: "المشتريات والموردون",
      labelEn: "Procurement & Suppliers",
      defaultExpanded: false,
      testId: "workspace-part-procurement",
      items: [
        {
          id: "proc_pos",
          labelAr: "أوامر الشراء والاستلام",
          labelEn: "Purchase Orders & Receiving",
          requiredModule: "procurement",
        },
        {
          id: "proc_bills",
          labelAr: "فواتير الموردين",
          labelEn: "Vendor Bills",
          requiredModule: "procurement",
        },
        {
          id: "proc_payments",
          labelAr: "سندات الصرف والمدفوعات",
          labelEn: "Vendor Payouts",
          requiredModule: "procurement",
        },
        {
          id: "proc_vendors",
          labelAr: "دليل وحسابات الموردين",
          labelEn: "Vendors Directory",
          requiredModule: "procurement",
        },
      ],
    },
    {
      id: "customers_portal",
      labelAr: "العملاء وبوابة الطلبات",
      labelEn: "Customers & Client Portal",
      defaultExpanded: false,
      items: [
        {
          id: "client_ledgers",
          labelAr: "حسابات وكشوفات العملاء",
          labelEn: "Client Ledgers",
          requiredModule: "customers",
          testId: "workspace-nav-client-ledgers",
        },
        {
          id: "client_portal",
          labelAr: "بوابة الطلبات والمحادثات",
          labelEn: "Client Portal Hub",
          requiredModule: "customers",
          testId: "workspace-nav-client-portal",
        },
      ],
    },
    {
      id: "finance_accounting",
      labelAr: "المحاسبة والخزينة",
      labelEn: "Accounting & Treasury",
      defaultExpanded: false,
      items: [
        {
          id: "treasury",
          labelAr: "الخزينة والبنوك والمحافظ",
          labelEn: "Treasury, Banks & Wallets",
          requiredModule: "treasury",
        },
        {
          id: "expenses",
          labelAr: "المصروفات التشغيلية",
          labelEn: "Operating Expenses",
          requiredModule: "expenses",
        },
        {
          id: "workers",
          labelAr: "العمال والأجور اليومية",
          labelEn: "Workers & Daily Wages",
          requiredModule: "workers",
        },
        {
          id: "coa",
          labelAr: "دليل الحسابات",
          labelEn: "Chart of Accounts",
          requiredModule: "coa",
        },
        {
          id: "ledger",
          labelAr: "دفتر اليومية العام",
          labelEn: "General Ledger",
          requiredModule: "ledger",
        },
        {
          id: "reports",
          labelAr: "التقارير والقوائم المالية",
          labelEn: "Financial Reports",
          requiredModule: "reports",
        },
        {
          id: "audit",
          labelAr: "الرقابة وسجل التدقيق",
          labelEn: "Audit Trail & Controls",
          requiredModule: "audit",
        },
      ],
    },
    {
      id: "system_admin",
      labelAr: "المتجر الإلكتروني والإعدادات",
      labelEn: "Online Storefront & Settings",
      defaultExpanded: false,
      items: [
        {
          id: "system",
          labelAr: "الهوية والمتجر والصلاحيات",
          labelEn: "Storefront, Branding & RBAC",
          requiredModule: "system",
        },
        {
          id: "control_panel",
          labelAr: "لوحة تحكم المنصة والحوكمة",
          labelEn: "Platform Control Panel",
          requiredModule: "system",
          testId: "workspace-nav-control-panel",
        },
        {
          id: "superadmin_licenses",
          labelAr: "مولد التراخيص والمنشآت",
          labelEn: "Superadmin License Generator",
          requiredModule: "system",
          testId: "workspace-nav-superadmin-licenses",
        },
        {
          id: "mobile",
          labelAr: "تطبيق الجوال والمزامنة",
          labelEn: "Mobile App & PWA Sync",
          requiredModule: "mobile",
        },
        ...(IS_DEV_MODE
          ? [
              {
                id: "prompt" as const,
                labelAr: "موجه الوكيل الذكي (Dev)",
                labelEn: "Agent Prompt (Dev)",
                requiredModule: "prompt" as const,
              },
            ]
          : []),
      ],
    },
  ];
}
