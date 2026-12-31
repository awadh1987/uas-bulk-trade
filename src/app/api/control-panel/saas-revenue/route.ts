import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import {
  listSaasRevenueSchedules,
  recognizeDueSaasDeferredRevenue,
  syncUnpostedPaidOrdersToGl,
} from "@/lib/billing/saasBillingGlEngine";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const data = await listSaasRevenueSchedules();
    return billingJson({ success: true, ...data });
  } catch (err) {
    return billingError(err, "Failed to load SaaS IFRS 15 revenue schedules");
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "RECOGNIZE").trim().toUpperCase();

    if (action === "SYNC_ORDERS") {
      const synced = await syncUnpostedPaidOrdersToGl();
      appendControlPanelAudit({
        actorEmail: auth.actor.email,
        actorUserId: auth.actor.id,
        actorRole: auth.actor.role,
        actionType: "SAAS_REVENUE_SYNC_ORDERS",
        targetEntityType: "PLATFORM",
        targetEntityId: "saas-revenue",
        targetTenantSlug: null,
        details: `Synced ${synced.syncedCount ?? 0} paid orders to deferred revenue GL`,
      });
      const summary = await listSaasRevenueSchedules();
      return billingJson({ success: true, ...synced, ...summary });
    }

    const synced = await syncUnpostedPaidOrdersToGl();
    const rec = await recognizeDueSaasDeferredRevenue({
      asOfDate: body.asOfDate ? String(body.asOfDate) : undefined,
      periodCode: body.periodCode ? String(body.periodCode) : undefined,
      createdById: auth.actor.id,
    });
    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorUserId: auth.actor.id,
      actorRole: auth.actor.role,
      actionType: "SAAS_REVENUE_RECOGNIZE",
      targetEntityType: "PLATFORM",
      targetEntityId: body.periodCode ? String(body.periodCode) : "saas-revenue",
      targetTenantSlug: null,
      details: `IFRS 15 sync=${synced.syncedCount ?? 0}, recognized=${rec.recognizedCount ?? 0}`,
    });
    const summary = await listSaasRevenueSchedules();

    return billingJson({
      success: true,
      synced,
      recognition: rec,
      ...summary,
    });
  } catch (err) {
    return billingError(err, "Failed to process SaaS IFRS 15 GL recognition");
  }
}
