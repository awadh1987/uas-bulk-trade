/**
 * Trading-YE — Unified Identity, Workspace & Context Recognition Contract
 *
 * Strictly resolves caller identity on the server from verified session tokens /
 * client-portal cookies (NEVER trusting client-spoofed RBAC roles or permissions).
 */
import type { NextRequest } from "next/server";
import { resolveVerifiedActor } from "@/lib/apiHelpers";
import { resolveAuthenticatedClient } from "@/lib/clientPortal/clientAuth";
import { isPlatformOwnerIdentity } from "@/lib/licensing/platformOwnerAuth";
import { getActiveTenantId, getActiveTenantSlug, normalizeTenantId } from "@/lib/tenant/tenantContext";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import { normalizeRole } from "@/lib/permissions";
import type { UserRole } from "@/types/uas";
import {
  normalizeAccentId,
  SCREEN_LABEL_MAP,
  type ArabicAccentId,
  type TradingSubagentId,
  type UnifiedActionChip,
  type UnifiedActorType,
  type UnifiedContextEnvelope,
  type UnifiedExecutionTrace,
  type UnifiedFollowUpChip,
} from "./unifiedTypes";

export {
  normalizeAccentId,
  type ArabicAccentId,
  type TradingSubagentId,
  type UnifiedActionChip,
  type UnifiedActorType,
  type UnifiedContextEnvelope,
  type UnifiedExecutionTrace,
  type UnifiedFollowUpChip,
};

const SCREEN_LABELS = SCREEN_LABEL_MAP;

export function getScreenLabel(screen: string): { ar: string; en: string } {
  const clean = (screen || "landing").toLowerCase().replace(/^\/+|\/+$/g, "");
  if (SCREEN_LABELS[clean]) return SCREEN_LABELS[clean];
  if (clean.includes("portal")) return SCREEN_LABELS["client-portal"];
  if (clean.includes("control-panel") || clean.includes("superadmin")) return SCREEN_LABELS["control-panel"];
  if (clean.includes("sales")) return SCREEN_LABELS.sales;
  if (clean.includes("inventory") || clean.includes("warehouse")) return SCREEN_LABELS.inventory;
  if (clean.includes("ledger") || clean.includes("accounting")) return SCREEN_LABELS.ledger;
  if (clean.includes("treasury")) return SCREEN_LABELS.treasury;
  if (clean.includes("report")) return SCREEN_LABELS.reports;
  return { ar: clean || "الرئيسية", en: clean || "Home" };
}

export function mapErpRoleToActorType(role: UserRole): {
  actorType: UnifiedActorType;
  displayRoleAr: string;
  displayRoleEn: string;
  allowedSubagents: TradingSubagentId[];
  canDraftFinancials: boolean;
  privacyScope: UnifiedContextEnvelope["privacyScope"];
} {
  switch (role) {
    case "SUPER_ADMIN":
      return {
        actorType: "platform_super_admin",
        displayRoleAr: "مشرف عام",
        displayRoleEn: "Super Admin",
        allowedSubagents: [
          "teacher_ai",
          "accounting_ledger",
          "inventory_warehouse",
          "commercial_invoicing",
          "client_portal",
        ],
        canDraftFinancials: true,
        privacyScope: "platform_admin",
      };
    case "PROJECT_MANAGER":
    case "CHIEF_ACCOUNTANT":
      return {
        actorType: "workspace_admin",
        displayRoleAr: role === "CHIEF_ACCOUNTANT" ? "رئيس الحسابات" : "مدير مساحة العمل",
        displayRoleEn: role === "CHIEF_ACCOUNTANT" ? "Chief Accountant" : "Workspace Admin",
        allowedSubagents: [
          "teacher_ai",
          "accounting_ledger",
          "inventory_warehouse",
          "commercial_invoicing",
          "client_portal",
        ],
        canDraftFinancials: true,
        privacyScope: "workspace_scoped",
      };
    case "SALES_COLLECTOR":
      return {
        actorType: "workspace_member",
        displayRoleAr: "مبيعات وتحصيل",
        displayRoleEn: "Sales & Billing",
        allowedSubagents: ["teacher_ai", "commercial_invoicing", "inventory_warehouse", "client_portal"],
        canDraftFinancials: true,
        privacyScope: "workspace_scoped",
      };
    case "PROCUREMENT_OFFICER":
      return {
        actorType: "workspace_member",
        displayRoleAr: "مشتريات ومستودعات",
        displayRoleEn: "Procurement & Stock",
        allowedSubagents: ["teacher_ai", "inventory_warehouse", "commercial_invoicing"],
        canDraftFinancials: true,
        privacyScope: "workspace_scoped",
      };
    case "FIELD_ACCOUNTANT":
      return {
        actorType: "workspace_member",
        displayRoleAr: "محاسب تشغيلي",
        displayRoleEn: "Operations Accountant",
        allowedSubagents: ["teacher_ai", "accounting_ledger", "commercial_invoicing", "inventory_warehouse"],
        canDraftFinancials: true,
        privacyScope: "workspace_scoped",
      };
    case "EXTERNAL_AUDITOR":
    default:
      return {
        actorType: "workspace_member",
        displayRoleAr: "مراجع قراءة فقط",
        displayRoleEn: "Read-Only Auditor",
        allowedSubagents: ["teacher_ai", "accounting_ledger"],
        canDraftFinancials: false,
        privacyScope: "workspace_scoped",
      };
  }
}

export async function resolveServerContextEnvelope(
  req: NextRequest,
  hints?: {
    route?: string;
    screen?: string;
    locale?: string;
    dialect?: string;
    currency?: string;
    selectedEntityIds?: Record<string, string>;
  }
): Promise<UnifiedContextEnvelope> {
  const locale: "ar" | "en" = hints?.locale === "en" ? "en" : "ar";
  const dialect = normalizeAccentId(hints?.dialect);
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  const hostSlug = extractSubdomainSlugFromHost(host);
  const workspaceSlug = (hostSlug || getActiveTenantSlug() || getActiveTenantId() || "default")
    .trim()
    .toLowerCase();
  const workspaceLabel = workspaceSlug === "default" ? "Trading-YE" : workspaceSlug;

  const activeRoute = String(hints?.route || "/").trim().slice(0, 120) || "/";
  const inferredScreen =
    hints?.screen?.trim() ||
    (activeRoute.includes("/portal")
      ? "client-portal"
      : activeRoute.includes("/control-panel") || activeRoute.includes("/superadmin")
      ? "control-panel"
      : activeRoute === "/"
      ? "landing"
      : activeRoute.replace(/^\/+/, "").split("/")[0] || "dashboard");
  const screenMeta = getScreenLabel(inferredScreen);

  const selectedEntityIds: Record<string, string> = {};
  if (hints?.selectedEntityIds && typeof hints.selectedEntityIds === "object") {
    for (const [k, v] of Object.entries(hints.selectedEntityIds).slice(0, 6)) {
      if (typeof v === "string" && v.trim()) {
        selectedEntityIds[k.slice(0, 32)] = v.trim().slice(0, 64);
      }
    }
  }

  const currency = String(hints?.currency || "YER").trim().toUpperCase().slice(0, 8) || "YER";
  const units = ["كرتون", "باكت", "حبة", "كيس"];

  // 1. Check verified ERP session via resolveVerifiedActor (checks tid, revocation, device revocation, active DB user)
  const erpActor = await resolveVerifiedActor({}, req);
  if (erpActor.authenticated && erpActor.userId) {
    const normalizedRole = normalizeRole(erpActor.userRole || "");
    const activeTenantId = normalizeTenantId(getActiveTenantId());
    const dbEmail = String(erpActor.user?.email || "").trim().toLowerCase();
    const dbUsername = String(erpActor.user?.username || "").trim().toLowerCase();
    const isRootOwner =
      activeTenantId === "default" &&
      isPlatformOwnerIdentity({
        role: normalizedRole,
        email: dbEmail,
        username: dbUsername,
      });
    // Only root platform owner gets platform_admin; tenant SUPER_ADMIN is scoped as workspace_member/admin
    const mapped =
      normalizedRole === "SUPER_ADMIN" && !isRootOwner
        ? {
            actorType: "workspace_member" as UnifiedActorType,
            displayRoleAr: "مدير المنشأة",
            displayRoleEn: "Workspace Administrator",
            allowedSubagents: ["teacher_ai", "accounting_ledger", "commercial_invoicing", "inventory_warehouse"] as TradingSubagentId[],
            canDraftFinancials: true,
            privacyScope: "workspace_scoped" as const,
          }
        : mapErpRoleToActorType(normalizedRole);
    const displayName = erpActor.userDisplay || mapped.displayRoleAr;
    return {
      platformId: "trading-ye",
      actorType: mapped.actorType,
      userId: erpActor.userId,
      displayName,
      displayRoleAr: mapped.displayRoleAr,
      displayRoleEn: mapped.displayRoleEn,
      rawRole: normalizedRole,
      locale,
      dialect,
      workspaceSlug,
      workspaceLabel,
      activeRoute,
      activeScreen: inferredScreen,
      activeScreenLabelAr: screenMeta.ar,
      activeScreenLabelEn: screenMeta.en,
      selectedEntityIds,
      currency,
      units,
      allowedSubagents: mapped.allowedSubagents,
      canDraftFinancials: mapped.canDraftFinancials,
      canNavigateErp: true,
      privacyScope: mapped.privacyScope,
      badgeAr: `${mapped.displayRoleAr} · ${workspaceLabel} · ${screenMeta.ar}`,
      badgeEn: `${mapped.displayRoleEn} · ${workspaceLabel} · ${screenMeta.en}`,
      serverVerified: true,
    };
  }

  // 2. Check verified Client Portal session cookie / token
  try {
    const clientAuth = await resolveAuthenticatedClient(req);
    if (clientAuth.ok && clientAuth.account) {
      const clientName = clientAuth.account.tradeName || clientAuth.account.fullName || "عميل البوابة";
      const clientWs = clientAuth.scope?.tenantSlug || workspaceLabel;
      return {
        platformId: "trading-ye",
        actorType: "client",
        userId: clientAuth.account.id,
        displayName: clientName,
        displayRoleAr: "عميل بوابة",
        displayRoleEn: "Client",
        rawRole: "CLIENT_PORTAL",
        locale,
        dialect,
        workspaceSlug: clientWs,
        workspaceLabel: clientWs === "default" ? "Trading-YE" : clientWs,
        activeRoute,
        activeScreen: inferredScreen === "landing" ? "client-portal" : inferredScreen,
        activeScreenLabelAr: inferredScreen === "landing" ? "بوابة العملاء" : screenMeta.ar,
        activeScreenLabelEn: inferredScreen === "landing" ? "Client Portal" : screenMeta.en,
        selectedEntityIds,
        currency,
        units,
        allowedSubagents: ["teacher_ai", "client_portal"],
        canDraftFinancials: false,
        canNavigateErp: false,
        privacyScope: "client_self_only",
        badgeAr: `عميل بوابة · ${clientWs === "default" ? "Trading-YE" : clientWs} · ${inferredScreen === "landing" ? "بوابة العملاء" : screenMeta.ar}`,
        badgeEn: `Client · ${clientWs === "default" ? "Trading-YE" : clientWs} · ${inferredScreen === "landing" ? "Client Portal" : screenMeta.en}`,
        serverVerified: true,
      };
    }
  } catch {
    // No active client session
  }

  // 3. Default unauthenticated Visitor (discovery & guided walkthroughs only)
  return {
    platformId: "trading-ye",
    actorType: "visitor",
    userId: null,
    displayName: locale === "ar" ? "زائر" : "Visitor",
    displayRoleAr: "زائر",
    displayRoleEn: "Visitor",
    rawRole: "VISITOR",
    locale,
    dialect,
    workspaceSlug,
    workspaceLabel,
    activeRoute,
    activeScreen: inferredScreen,
    activeScreenLabelAr: screenMeta.ar,
    activeScreenLabelEn: screenMeta.en,
    selectedEntityIds,
    currency,
    units,
    allowedSubagents: ["teacher_ai"],
    canDraftFinancials: false,
    canNavigateErp: false,
    privacyScope: "public_only",
    badgeAr: `زائر · ${workspaceLabel} · ${screenMeta.ar}`,
    badgeEn: `Visitor · ${workspaceLabel} · ${screenMeta.en}`,
    serverVerified: true,
  };
}
