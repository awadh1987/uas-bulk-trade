import type { ErpGroupId, TabId } from "@/types/uas";

/**
 * Single canonical module-to-domain-group map shared by `permissions.ts` and `erpNavigation.ts`.
 * Kept in a zero-dependency leaf module to avoid circular imports.
 */
export const MODULE_TO_ERP_GROUP: Record<TabId, ErpGroupId> = {
  dashboard: "public",
  projects: "public",
  commercial: "commercial",
  sales: "commercial",
  inventory: "inventory",
  operations: "operations",
  procurement: "operations",
  customers: "projects",
  finance: "finance",
  accounting: "finance",
  coa: "finance",
  ledger: "finance",
  treasury: "finance",
  expenses: "finance",
  workers: "finance",
  reports: "finance",
  audit: "finance",
  system: "admin",
  mobile: "admin",
  prompt: "admin",
};
