#!/usr/bin/env node
/**
 * Dedicated Trading-YE Asynchronous Ops Worker (Track 5D + Track 5E).
 * Invoked by `trading-ye-ops-worker.timer` (via `npx tsx scripts/run-trading-ye-ops-worker.mjs`).
 * Iterates serially (concurrency = 1) over all ACTIVE DEDICATED_DB tenants with per-tenant
 * isolation and structured JSON logs (zero secrets).
 */
import { defaultPrisma, runWithTenant } from "../src/lib/prisma";
import { listRegisteredTenants, syncTenantRegistryWithDb } from "../src/lib/tenant/tenantRegistry";
import { processRetryableWhatsAppOutbox } from "../src/lib/whatsapp/outboxService";
import { processRetryableWorkspaceWebhooks } from "../src/lib/workspaceWebhooks";
import { runScheduledOperationalAlerts } from "../src/lib/ops/scheduledAlertsEngine";

async function main() {
  const startedAt = new Date().toISOString();
  await syncTenantRegistryWithDb(true).catch(() => {});

  const tenants = listRegisteredTenants().filter(
    (t) =>
      t.status === "ACTIVE" &&
      (t.isolationMode === "DEDICATED_DB" || !t.isolationMode) &&
      t.slug
  );

  const summary = {
    startedAt,
    tenantCount: tenants.length,
    results: [],
    errors: 0,
  };

  for (const tenant of tenants) {
    const slug = tenant.slug.trim().toLowerCase();
    try {
      const tenantReport = await runWithTenant(slug, async () => {
        const wa = await processRetryableWhatsAppOutbox({
          tenantSlug: slug,
          limit: 25,
          maxRetries: 5,
        }).catch((e) => ({ error: e instanceof Error ? e.message : "wa_error" }));

        const webhooks = await processRetryableWorkspaceWebhooks({
          workspaceSlug: slug,
          limit: 25,
          maxRetries: 5,
        }).catch((e) => ({ error: e instanceof Error ? e.message : "wh_error" }));

        const alerts = await runScheduledOperationalAlerts({
          tenantSlug: slug,
        }).catch((e) => ({ error: e instanceof Error ? e.message : "alerts_error" }));

        return {
          tenantSlug: slug,
          whatsapp: wa,
          webhooks,
          alerts:
            "totalNotificationsEmitted" in alerts
              ? {
                  dateYmd: alerts.dateYmd,
                  fefoFlagged: alerts.fefoExpiry.totalFlaggedLots,
                  lowStockFlagged: alerts.lowStock.flaggedItemCount,
                  overdueInvoices: alerts.overdueAr.overdueInvoiceCount,
                  emitted: alerts.totalNotificationsEmitted,
                }
              : alerts,
        };
      });
      summary.results.push(tenantReport);
    } catch (err) {
      summary.errors += 1;
      summary.results.push({
        tenantSlug: slug,
        error: err instanceof Error ? err.message : "tenant_worker_failed",
      });
    }
  }

  console.log(
    JSON.stringify({
      event: "trading_ye_ops_worker_complete",
      finishedAt: new Date().toISOString(),
      ...summary,
    })
  );

  await defaultPrisma.$disconnect();
  process.exit(summary.errors > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      event: "trading_ye_ops_worker_fatal",
      error: err instanceof Error ? err.message : String(err),
    })
  );
  process.exit(1);
});
