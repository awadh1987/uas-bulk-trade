/**
 * Trading-YE — Client-Safe Unified AI Types, Accent Profiles & Markdown Helpers
 */
import type { TabId } from "@/types/uas";

export type UnifiedActorType =
  | "visitor"
  | "client"
  | "workspace_member"
  | "workspace_admin"
  | "agency_owner"
  | "platform_super_admin";

export type ArabicAccentId =
  | "msa"
  | "ye-sanaani"
  | "ye-adeni"
  | "ye-hadhrami"
  | "ye-taizzi";

export type TradingSubagentId =
  | "teacher_ai"
  | "accounting_ledger"
  | "inventory_warehouse"
  | "commercial_invoicing"
  | "client_portal";

export interface UnifiedActionChip {
  id: string;
  kind: "open_screen" | "prefill_draft" | "next_step";
  labelAr: string;
  labelEn: string;
  targetTab?: TabId;
  targetRoute?: string;
  promptAr?: string;
  promptEn?: string;
  requiresConfirmation?: boolean;
}

export interface UnifiedFollowUpChip {
  labelAr: string;
  labelEn: string;
  promptAr: string;
  promptEn: string;
  accentSwitch?: ArabicAccentId;
  subagent?: TradingSubagentId;
}

export interface UnifiedExecutionTrace {
  intent: string;
  subagent: TradingSubagentId;
  subagentLabelAr: string;
  subagentLabelEn: string;
  targetRouteOrModal: string;
  parameters: Record<string, string | number | boolean | null>;
  safetyTier: "read_only" | "guided_walkthrough" | "draft_with_confirmation_gate" | "restricted_denied";
  identityScope: string;
  workspaceScope: string;
}

export interface UnifiedContextEnvelope {
  platformId: "trading-ye";
  actorType: UnifiedActorType;
  userId: string | null;
  displayName: string;
  displayRoleAr: string;
  displayRoleEn: string;
  rawRole: string;
  locale: "ar" | "en";
  dialect: ArabicAccentId;
  workspaceSlug: string;
  workspaceLabel: string;
  activeRoute: string;
  activeScreen: string;
  activeScreenLabelAr: string;
  activeScreenLabelEn: string;
  selectedEntityIds: Record<string, string>;
  currency: string;
  units: string[];
  allowedSubagents: TradingSubagentId[];
  canDraftFinancials: boolean;
  canNavigateErp: boolean;
  privacyScope: "public_only" | "client_self_only" | "workspace_scoped" | "platform_admin";
  badgeAr: string;
  badgeEn: string;
  serverVerified: true;
}

export interface AccentUiProfile {
  id: ArabicAccentId;
  shortAr: string;
  shortEn: string;
  isYemeni: boolean;
  locale: string;
  rate: number;
  pitch: number;
}

export const ACCENT_STORAGE_KEY = "trading_ye_ai_concierge_accent";

export const ACCENT_ORDER: ArabicAccentId[] = [
  "msa",
  "ye-sanaani",
  "ye-adeni",
  "ye-hadhrami",
  "ye-taizzi",
];

export const ACCENT_UI_PROFILES: Record<ArabicAccentId, AccentUiProfile> = {
  msa: {
    id: "msa",
    shortAr: "فصحى (معتدل)",
    shortEn: "MSA",
    isYemeni: false,
    locale: "ar-SA",
    rate: 1.0,
    pitch: 1.0,
  },
  "ye-sanaani": {
    id: "ye-sanaani",
    shortAr: "يمني · صنعاني",
    shortEn: "Yemeni · Sana'ani",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.95,
    pitch: 0.97,
  },
  "ye-adeni": {
    id: "ye-adeni",
    shortAr: "يمني · عدني",
    shortEn: "Yemeni · Adeni",
    isYemeni: true,
    locale: "ar-YE",
    rate: 1.02,
    pitch: 1.04,
  },
  "ye-hadhrami": {
    id: "ye-hadhrami",
    shortAr: "يمني · حضرمي",
    shortEn: "Yemeni · Hadhrami",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.96,
    pitch: 0.98,
  },
  "ye-taizzi": {
    id: "ye-taizzi",
    shortAr: "يمني · تعزي",
    shortEn: "Yemeni · Ta'izzi",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.99,
    pitch: 1.02,
  },
};

export const SCREEN_LABEL_MAP: Record<string, { ar: string; en: string }> = {
  dashboard: { ar: "لوحة التحكم", en: "Dashboard" },
  commercial: { ar: "النشاط التجاري", en: "Commercial" },
  sales: { ar: "المبيعات والفوترة", en: "Sales & Invoicing" },
  inventory: { ar: "المخزون والمستودعات", en: "Inventory & Warehouses" },
  procurement: { ar: "المشتريات والموردين", en: "Procurement" },
  customers: { ar: "العملاء والذمم", en: "Customers & AR" },
  accounting: { ar: "المحاسبة", en: "Accounting" },
  ledger: { ar: "دفتر الأستاذ", en: "General Ledger" },
  coa: { ar: "دليل الحسابات", en: "Chart of Accounts" },
  treasury: { ar: "الخزينة والبنوك", en: "Treasury & Banks" },
  finance: { ar: "المالية", en: "Finance" },
  reports: { ar: "التقارير المالية", en: "Financial Reports" },
  operations: { ar: "العمليات", en: "Operations" },
  projects: { ar: "مراكز التكلفة", en: "Cost Centers" },
  expenses: { ar: "المصروفات", en: "Expenses" },
  workers: { ar: "الموظفين", en: "Staff" },
  audit: { ar: "التدقيق وإقفال الفترات", en: "Audit & Period Lock" },
  system: { ar: "إعدادات مساحة العمل", en: "Workspace Settings" },
  "client-portal": { ar: "بوابة العملاء", en: "Client Portal" },
  "control-panel": { ar: "وحدة التحكم العليا", en: "Platform Console" },
  landing: { ar: "الصفحة الرئيسية", en: "Home" },
};

export function normalizeAccentId(raw: unknown): ArabicAccentId {
  const v = String(raw || "").trim();
  if (
    v === "msa" ||
    v === "ye-sanaani" ||
    v === "ye-adeni" ||
    v === "ye-hadhrami" ||
    v === "ye-taizzi"
  ) {
    return v;
  }
  if (v === "yemeni") return "ye-sanaani";
  return "ye-sanaani";
}
