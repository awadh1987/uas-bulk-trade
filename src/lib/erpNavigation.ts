import type { ErpGroupId, LanguageCode, TabId, UasUser } from "../types/uas";
import { canAccessModule } from "./permissions";
import type { TradingSectorMode } from "./sectorTerminology";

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

export const ERP_GROUPS: ErpGroupDef[] = [
  {
    id: "public",
    domainPath: "public/dashboard",
    defaultTab: "dashboard",
    labelAr: "لوحة التحكم التجارية التنفيذية",
    labelEn: "Commercial Executive Dashboard",
    descriptionAr: "مؤشرات المخزون والمبيعات والوارد والصادر ومراكز التكلفة والخزينة",
    descriptionEn: "Live Commercial KPIs, Inventory, Core 2 Ops, Cost Centers & Treasury",
    subTabs: [],
  },
  {
    id: "projects",
    domainPath: "projects/portfolio",
    defaultTab: "projects",
    labelAr: "المشاريع والفروع والدورات",
    labelEn: "Projects, Branches & Cycles",
    descriptionAr: "المشاريع الرئيسية والفروع وعقود الاستحواذ وإقفال الفترات",
    descriptionEn: "Main/Sub Projects, Branches, Acquisitions & Period Locks",
    subTabs: [],
  },
  {
    id: "commercial",
    domainPath: "commercial/procurement",
    defaultTab: "sales",
    labelAr: "المبيعات والمشتريات وبوابة العملاء",
    labelEn: "Sales, Procurement & Client Portal",
    descriptionAr: "المبيعات وبوابة العملاء والطلبات، كشوفات العملاء، والمشتريات والموردون",
    descriptionEn: "Sales & Client Portal, Client Ledgers, and Procurement & Vendors",
    subTabs: [
      { id: "sales", subdomain: "sales/invoices", labelAr: "المبيعات وبوابة العملاء", labelEn: "Sales & Client Portal" },
      { id: "procurement", subdomain: "procurement", labelAr: "المشتريات والموردون", labelEn: "Procurement & Vendors" },
    ],
  },
  {
    id: "inventory",
    domainPath: "commercial/inventory",
    defaultTab: "inventory",
    labelAr: "المخزون والمستودعات والأصناف",
    labelEn: "Inventory, Warehouses & Items",
    descriptionAr: "إدارة المستودعات والأصناف ومطابقة الدفعات وربطها المباشر بقائمة أسعار العملاء",
    descriptionEn: "Multi-Unit Warehouses, Batch Reconciliation & Live Catalog Sync",
    subTabs: [],
  },
  {
    id: "operations",
    domainPath: "operations/expenses",
    defaultTab: "expenses",
    labelAr: "العمليات الميدانية والعمالة",
    labelEn: "Field Ops & Labor",
    descriptionAr: "المصروفات التشغيلية وسجلات العمال والأجور اليومية",
    descriptionEn: "Operating Expenses & Daily Worker Wages",
    subTabs: [
      { id: "expenses", subdomain: "operations/expenses", labelAr: "المصروفات التشغيلية", labelEn: "Operating Expenses" },
      { id: "workers", subdomain: "operations/workers", labelAr: "العمال والأجور اليومية", labelEn: "Workers & Daily Wages" },
    ],
  },
  {
    id: "finance",
    domainPath: "finance/treasury",
    defaultTab: "coa",
    labelAr: "المحاسبة والخزينة والبنوك",
    labelEn: "Finance, Treasury & Banks",
    descriptionAr: "شجرة الحسابات الخماسية، دفتر اليومية العام، الصندوق والبنوك والمحافظ",
    descriptionEn: "5-Tier COA, General Ledger, Vaults, Banks & Digital Wallets",
    subTabs: [
      { id: "coa", subdomain: "finance/coa", labelAr: "شجرة الحسابات (5-Tier COA)", labelEn: "Chart of Accounts (5-Tier)" },
      { id: "ledger", subdomain: "finance/ledger", labelAr: "دفتر اليومية العام", labelEn: "General Ledger" },
      { id: "treasury", subdomain: "finance/treasury", labelAr: "الخزينة والبنوك والمحافظ", labelEn: "Treasury, Banks & Wallets" },
    ],
  },
  {
    id: "intelligence",
    domainPath: "intelligence/reports",
    defaultTab: "reports",
    labelAr: "التقارير والرقابة المالية",
    labelEn: "Intelligence & Audit",
    descriptionAr: "القوائم المالية والموازنة وسجل التدقيق غير القابل للتعديل",
    descriptionEn: "Financial Statements, Budgets & Immutable Audit Trail",
    subTabs: [
      { id: "reports", subdomain: "intelligence/reports", labelAr: "القوائم المالية والموازنة", labelEn: "Financial Statements" },
      { id: "audit", subdomain: "intelligence/audit", labelAr: "الرقابة وسجل التدقيق", labelEn: "Audit Trail & Adjustments" },
    ],
  },
  {
    id: "admin",
    domainPath: "admin/system",
    defaultTab: "system",
    labelAr: "إدارة النظام والهوية",
    labelEn: "Admin, Branding & CMS",
    descriptionAr: "الهوية المؤسسية، إدارة الصفحة العامة، مصفوفة الصلاحيات، ومزامنة PWA",
    descriptionEn: "Dual Logo Branding, Landing CMS, RBAC Matrix & Mobile PWA",
    subTabs: [
      { id: "system", subdomain: "admin/branding", labelAr: "الهوية والصلاحيات وCMS", labelEn: "Branding, RBAC & CMS" },
      { id: "mobile", subdomain: "admin/mobile", labelAr: "تطبيق الجوال والمزامنة", labelEn: "Mobile App & PWA Sync" },
      { id: "prompt", subdomain: "admin/prompt", labelAr: "موجه الوكيل الذكي", labelEn: "Agent Prompt" },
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
  if (tab === "customers") {
    return groups.find((g) => g.id === "commercial")!;
  }
  if (tab === "accounting") {
    return groups.find((g) => g.id === "finance")!;
  }
  const direct = groups.find(
    (g) => g.id === tab || g.defaultTab === tab || g.subTabs.some((s) => s.id === tab)
  );
  return direct || groups[0];
}

export function resolveEffectiveTab(tab: TabId, user?: UasUser | null): TabId {
  if (tab === "commercial") {
    return "commercial";
  }
  // Map group IDs to their default sub-tab (taking user permissions into account)
  const group = ERP_GROUPS.find((g) => g.id === tab);
  if (group && group.subTabs.length > 0) {
    const allowedSub = group.subTabs.find((s) => !user || canAccessModule(user, s.id));
    return allowedSub ? allowedSub.id : group.defaultTab;
  }
  return tab;
}

export function getBreadcrumb(
  tab: TabId,
  lang: LanguageCode,
  sector: TradingSectorMode = "COMMERCIAL"
): { groupLabel: string; subLabel?: string } {
  const isAr = lang === "ar";
  const group = resolveGroupForTab(tab, sector);
  const groupLabel = isAr ? group.labelAr : group.labelEn;
  if (tab === "customers") {
    return {
      groupLabel,
      subLabel: isAr ? "المبيعات والعملاء — كشوفات العملاء" : "Sales & Clients — Ledgers",
    };
  }
  const sub = group.subTabs.find((s) => s.id === tab);
  return {
    groupLabel,
    subLabel: sub ? (isAr ? sub.labelAr : sub.labelEn) : undefined,
  };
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
  | "procurement_vendors"
  | "inventory_operations"
  | "finance_accounting"
  | "reports_audit"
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

/** Canonical mapping aligning each sidebar section to its parent ERP group(s) so breadcrumbs and sidebar share one IA. */
export const SIDEBAR_SECTION_ERP_GROUP_MAP: Record<SidebarSectionId, ErpGroupId[]> = {
  overview_sectors: ["public"],
  sales_portal: ["commercial"],
  procurement_vendors: ["commercial"],
  inventory_operations: ["inventory", "projects", "operations"],
  finance_accounting: ["finance"],
  reports_audit: ["intelligence"],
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
      labelAr: "نظرة عامة والقطاع التجاري",
      labelEn: "Overview & Commercial Sector",
      defaultExpanded: true,
      items: [
        {
          id: "sector_commercial",
          labelAr: "القطاع التجاري",
          labelEn: "Commercial Sector",
          requiredModule: "commercial",
          testId: "workspace-sector-tab-commercial",
        },
        {
          id: "dashboard",
          labelAr: "لوحة المؤشرات والملخصات",
          labelEn: "Executive Dashboard",
          requiredModule: "dashboard",
        },
      ],
    },
    {
      id: "sales_portal",
      labelAr: "المبيعات وبوابة العملاء",
      labelEn: "Sales & Client Portal",
      defaultExpanded: true,
      testId: "workspace-part-sales-portal",
      items: [
        {
          id: "sales_invoices",
          labelAr: "فواتير المبيعات",
          labelEn: "Sales Invoices",
          requiredModule: "sales",
          testId: "workspace-nav-sales-invoices",
        },
        {
          id: "client_ledgers",
          labelAr: "حسابات وكشوفات العملاء",
          labelEn: "Client Ledgers",
          requiredModule: "customers",
          testId: "workspace-nav-client-ledgers",
        },
        {
          id: "client_portal",
          labelAr: "بوابة العملاء",
          labelEn: "Client Portal",
          requiredModule: "customers",
          testId: "workspace-nav-client-portal",
        },
        {
          id: "commercial_orders",
          labelAr: "الكتالوج والتسعير",
          labelEn: "Catalog & Pricing",
          requiredModule: "commercial",
        },
      ],
    },
    {
      id: "procurement_vendors",
      labelAr: "المشتريات والموردون",
      labelEn: "Procurement & Vendors",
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
      id: "inventory_operations",
      labelAr: "المخزون والعمليات التشغيلية",
      labelEn: "Inventory & Operations",
      defaultExpanded: false,
      items: [
        {
          id: "inventory",
          labelAr: "المخزون والمستودعات والأصناف",
          labelEn: "Inventory & Warehouses",
          requiredModule: "inventory",
        },
        {
          id: "commercial_dispatch",
          labelAr: "الوارد والصادر والإرساليات (Core 2)",
          labelEn: "Inbound, Outbound & Dispatch (Core 2)",
          requiredModule: "commercial",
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
      ],
    },
    {
      id: "finance_accounting",
      labelAr: "المالية والمحاسبة والخزينة",
      labelEn: "Finance & Accounting",
      defaultExpanded: false,
      items: [
        {
          id: "coa",
          labelAr: "شجرة الحسابات (5-Tier COA)",
          labelEn: "Chart of Accounts (5-Tier)",
          requiredModule: "coa",
        },
        {
          id: "ledger",
          labelAr: "دفتر اليومية العام",
          labelEn: "General Ledger",
          requiredModule: "ledger",
        },
        {
          id: "treasury",
          labelAr: "الخزينة والبنوك والمحافظ",
          labelEn: "Treasury, Banks & Wallets",
          requiredModule: "treasury",
        },
      ],
    },
    {
      id: "reports_audit",
      labelAr: "التقارير والرقابة المالية",
      labelEn: "Reports & Audit",
      defaultExpanded: false,
      items: [
        {
          id: "reports",
          labelAr: "القوائم المالية والموازنة",
          labelEn: "Financial Statements",
          requiredModule: "reports",
        },
        {
          id: "audit",
          labelAr: "الرقابة وسجل التدقيق",
          labelEn: "Audit Trail & Adjustments",
          requiredModule: "audit",
        },
      ],
    },
    {
      id: "system_admin",
      labelAr: "النظام والإدارة",
      labelEn: "System & Admin",
      defaultExpanded: false,
      items: [
        {
          id: "system",
          labelAr: "الهوية والصلاحيات وCMS",
          labelEn: "Branding, RBAC & CMS",
          requiredModule: "system",
        },
        {
          id: "superadmin_licenses",
          labelAr: "مولد التراخيص والمنشآت",
          labelEn: "Superadmin License Generator",
          requiredModule: "system",
          testId: "workspace-nav-superadmin-licenses",
        },
        {
          id: "control_panel",
          labelAr: "لوحة تحكم المنصة والحوكمة",
          labelEn: "Platform Control Panel",
          requiredModule: "system",
          testId: "workspace-nav-control-panel",
        },
        {
          id: "mobile",
          labelAr: "تطبيق الجوال والمزامنة",
          labelEn: "Mobile App & PWA Sync",
          requiredModule: "mobile",
        },
        {
          id: "prompt",
          labelAr: "موجه الوكيل الذكي",
          labelEn: "Agent Prompt",
          requiredModule: "prompt",
        },
      ],
    },
  ];
}

