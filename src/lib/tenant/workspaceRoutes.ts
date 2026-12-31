import type { TabId } from "@/types/uas";
import type { SectorType } from "@/lib/clientPortal/portalPolicy";

export interface WorkspaceRouteSection {
  tab: TabId;
  sector?: SectorType;
  customersSection?: "cards" | "portal" | "ledger" | "both" | "whatsapp";
  salesViewMode?: "sales" | "customers" | "procurement" | "inventory" | "portal";
}

/**
 * Clean subdomain sub-paths under https://<slug>.trading-ye.online/<section>
 * Maps Arabic-aligned commercial ERP domains and workspace shortcuts deterministically.
 */
export const WORKSPACE_ROUTE_SECTIONS: Record<string, WorkspaceRouteSection> = {
  commercial: { tab: "commercial", sector: "COMMERCIAL" },
  "inbound-outbound": { tab: "inventory", sector: "COMMERCIAL" },
  payments: { tab: "treasury" },
  dashboard: { tab: "dashboard" },
  sales: { tab: "sales", salesViewMode: "sales" },
  inventory: { tab: "inventory", sector: "COMMERCIAL" },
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
};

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
          ? { tab: "commercial", sector: "COMMERCIAL" }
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
  // Team chat overlay hashes are always valid anywhere
  if (hashRoot === "chat" || hashRoot === "team-chat") return false;

  const route = resolveWorkspaceRouteSection(pathname);
  if (!route) return false;

  if (route.tab === "customers") {
    // Clean /sales/portal and /sales/ledgers paths own their section directly; any #/... hash is stale
    return true;
  }
  if (route.tab === "sales") {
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
  preferHarvestPath?: boolean;
  currentPath?: string;
}): string {
  switch (params.activeTab) {
    case "commercial":
      return "/commercial";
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
      return params.currentPath === "/inventory" ? "/inventory" : "/inbound-outbound";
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
    case "dashboard":
    default:
      return "/dashboard";
  }
}
