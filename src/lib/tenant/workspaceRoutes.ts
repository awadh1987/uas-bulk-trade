import type { TabId } from "@/types/uas";
import type { SectorType } from "@/lib/clientPortal/portalPolicy";

export type InventorySectionId = "items" | "catalog" | "fulfillment";

export interface WorkspaceRouteSection {
  tab: TabId;
  sector?: SectorType;
  customersSection?: "cards" | "portal" | "ledger" | "both" | "whatsapp";
  salesViewMode?: "sales" | "customers" | "procurement" | "inventory" | "portal";
  inventorySection?: InventorySectionId;
}

/**
 * Clean subdomain sub-paths under https://<slug>.trading-ye.online/<section>
 * Maps Arabic-aligned commercial ERP domains and workspace shortcuts deterministically.
 */
export const WORKSPACE_ROUTE_SECTIONS: Record<string, WorkspaceRouteSection> = {
  commercial: { tab: "customers", customersSection: "portal", sector: "COMMERCIAL" },
  "inbound-outbound": { tab: "inventory", inventorySection: "fulfillment", sector: "COMMERCIAL" },
  payments: { tab: "treasury" },
  dashboard: { tab: "dashboard" },
  sales: { tab: "sales", salesViewMode: "sales" },
  inventory: { tab: "inventory", inventorySection: "items", sector: "COMMERCIAL" },
  harvest: { tab: "dashboard", sector: "COMMERCIAL" },
  customers: { tab: "customers", customersSection: "cards" },
  accounting: { tab: "coa" },
  coa: { tab: "coa" },
  ledger: { tab: "ledger" },
  procurement: { tab: "procurement" },
  reports: { tab: "reports" },
  projects: { tab: "projects" },
  expenses: { tab: "expenses" },
  workers: { tab: "workers" },
  system: { tab: "system" },
  audit: { tab: "audit" },
  mobile: { tab: "mobile" },
};

/**
 * Resolves any legacy `/commercial` or `#/commercial/...` link/bookmark to its canonical Phase 7 destination:
 * - warehouse / catalog / catalog-pricing / pricing -> Inventory: Catalog & Pricing
 * - core2 / dispatch / inbound / outbound / returns -> Inventory: Fulfillment & Dispatch
 * - /commercial / orders / overview -> Client Portal Hub (/sales/portal)
 */
export function resolveLegacyCommercialRedirect(
  rawHashOrSub?: string | null
): WorkspaceRouteSection {
  let token = String(rawHashOrSub || "").trim().toLowerCase();
  if (token.startsWith("#")) token = token.replace(/^#\/?/, "");
  if (token.startsWith("commercial/")) token = token.slice("commercial/".length);
  if (token === "commercial") token = "";
  const segment = token.split("/")[0] || "";
  switch (segment) {
    case "warehouse":
    case "catalog":
    case "catalog-pricing":
    case "catalog_pricing":
    case "pricing":
    case "board":
      return { tab: "inventory", inventorySection: "catalog", sector: "COMMERCIAL" };
    case "core2":
    case "dispatch":
    case "inbound":
    case "outbound":
    case "returns":
      return { tab: "inventory", inventorySection: "fulfillment", sector: "COMMERCIAL" };
    case "orders":
    case "overview":
    default:
      return { tab: "customers", customersSection: "portal", sector: "COMMERCIAL" };
  }
}

export const WORKSPACE_SALES_SUBSECTIONS: Record<string, WorkspaceRouteSection> = {
  portal: { tab: "customers", customersSection: "portal" },
  ledgers: { tab: "customers", customersSection: "cards" },
  invoices: { tab: "sales", salesViewMode: "sales" },
};

export function resolveWorkspaceRouteSection(
  pathname: string,
  search = ""
): WorkspaceRouteSection | null {
  const clean = String(pathname || "").toLowerCase().replace(/^\/+|\/+$/g, "");
  let matched: WorkspaceRouteSection | null = null;
  if (clean) {
    if (clean.startsWith("sales/")) {
      const sub = clean.slice("sales/".length);
      if (sub && !sub.includes("/")) {
        matched = WORKSPACE_SALES_SUBSECTIONS[sub] || null;
      }
    } else if (!clean.includes("/")) {
      matched = WORKSPACE_ROUTE_SECTIONS[clean] || null;
    }
  }
  if (search) {
    try {
      const sp = new URLSearchParams(search);
      const sec = (sp.get("sector") || sp.get("sectorType") || "").trim().toUpperCase();
      if (sec === "COMMERCIAL" || sec === "HARVEST") {
        if (matched) {
          return { ...matched, sector: sec };
        }
        return sec === "COMMERCIAL"
          ? { tab: "customers", customersSection: "portal", sector: "COMMERCIAL" }
          : { tab: "projects", sector: "HARVEST" };
      }
    } catch {
      // ignore invalid search string
    }
  }
  return matched;
}

export function isHashStaleForWorkspaceRoute(
  pathname: string,
  rawHash: string
): boolean {
  const hashClean = String(rawHash || "").replace(/^#\/?/, "").trim().toLowerCase();
  if (!hashClean) return false;
  const hashRoot = hashClean.split("/")[0] || "";
  // Team chat & utility tab hashes are always valid anywhere
  if (hashRoot === "chat" || hashRoot === "team-chat" || hashRoot === "mobile" || hashRoot === "prompt") {
    return false;
  }
  // Never discard legacy redirect hashes before UasAppShell executes them
  if (hashRoot === "commercial" || hashClean === "system/client-portal") {
    return false;
  }

  const route = resolveWorkspaceRouteSection(pathname);
  if (!route) return false;

  if (route.tab === "customers" || route.tab === "sales" || route.tab === "inventory") {
    // Clean dedicated paths (/sales/portal, /sales/ledgers, /sales/invoices, /inventory, /inbound-outbound)
    // own their section directly; any #/... hash (including stale #/commercial/...) should be stripped.
    return true;
  }
  if (route.tab === "system") {
    return hashRoot !== "system";
  }
  if (route.tab === "commercial") {
    return hashRoot !== "commercial";
  }
  return hashRoot !== route.tab && hashRoot !== (pathname.toLowerCase().replace(/^\/+|\/+$/g, ""));
}

export function resolveCanonicalWorkspacePath(params: {
  activeTab: TabId;
  activeTradingSector: SectorType;
  customersInitialSection?: "cards" | "portal" | "ledger" | "both" | "whatsapp";
  salesViewMode?: "sales" | "customers" | "procurement" | "inventory" | "portal";
  inventorySection?: InventorySectionId;
  preferHarvestPath?: boolean;
  currentPath?: string;
}): string {
  switch (params.activeTab) {
    case "commercial":
      return "/sales/portal";
    case "customers":
      return params.customersInitialSection === "portal"
        ? "/sales/portal"
        : "/sales/ledgers";
    case "sales":
      return params.salesViewMode === "portal" ? "/sales/portal" : "/sales/invoices";
    case "procurement":
      return "/procurement";
    case "treasury":
      return "/payments";
    case "inventory":
      return params.inventorySection === "fulfillment"
        ? "/inbound-outbound"
        : "/inventory";
    case "coa":
      return params.currentPath === "/coa" ? "/coa" : "/accounting";
    case "ledger":
      return "/ledger";
    case "reports":
      return "/reports";
    case "projects":
      return "/projects";
    case "expenses":
      return "/expenses";
    case "workers":
      return "/workers";
    case "system":
      return "/system";
    case "audit":
      return "/audit";
    case "mobile":
      return "/mobile";
    case "dashboard":
    default:
      return "/dashboard";
  }
}
