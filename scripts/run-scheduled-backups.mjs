import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function loadEnvFileIfPresent(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

async function main() {
  const rootDir = process.cwd();
  loadEnvFileIfPresent(path.join(rootDir, ".env.production"));
  loadEnvFileIfPresent(path.join(rootDir, ".env"));

  const { recordFatalScheduledBackupFailure, runScheduledBackupsAndMonitoring } = await import(
    "../src/lib/backupMonitoringService"
  );
  const { getBackupEncryptionAndOffsiteStatus } = await import("../src/lib/backupService");
  const { resetTenantClientsForTests } = await import("../src/lib/tenant");

  const securityStatus = getBackupEncryptionAndOffsiteStatus();
  if (!securityStatus.offsiteHookConfigured) {
    console.warn(
      "[run-scheduled-backups] NOTICE: No off-site backup hook configured (UAS_BACKUP_OFFSITE_HOOK / UAS_BACKUP_S3_BUCKET). Backups remain local to this host."
    );
  }

  try {
    const summary = await runScheduledBackupsAndMonitoring();
    let offsiteHookResult = null;
    const hookPath = (process.env.UAS_BACKUP_OFFSITE_HOOK || "").trim();
    if (summary.ok && hookPath) {
      try {
        const resolvedHook = path.resolve(hookPath);
        if (fs.existsSync(resolvedHook)) {
          const out = execFileSync(resolvedHook, [], {
            env: process.env,
            encoding: "utf8",
            timeout: 300_000,
            stdio: ["ignore", "pipe", "pipe"],
          }).trim();
          offsiteHookResult = { ok: true, status: out.slice(0, 300) || "OK" };
        } else {
          offsiteHookResult = { ok: false, status: "HOOK_SCRIPT_NOT_FOUND" };
        }
      } catch (hookErr) {
        const msg = hookErr instanceof Error ? hookErr.message : String(hookErr);
        console.error("[run-scheduled-backups] Off-site hook failed:", msg);
        offsiteHookResult = { ok: false, status: msg.slice(0, 300) };
      }
    }
    console.log(
      JSON.stringify(
        {
          event: "UAS_SCHEDULED_BACKUP_RUN",
          ok: summary.ok && (!offsiteHookResult || offsiteHookResult.ok),
          ranAt: summary.ranAt,
          status: summary.status,
          encryptionConfigured: securityStatus.encryptionConfigured,
          encryptionSource: securityStatus.encryptionSource,
          offsiteHookConfigured: securityStatus.offsiteHookConfigured,
          offsiteHookResult,
          tenantsProcessed: summary.tenantsProcessed,
          succeededCount: summary.succeededCount,
          failedCount: summary.failedCount,
          diskUsagePercent: summary.disk.usagePercent,
          diskAvail: summary.disk.availFormatted,
          alertsTriggeredCount: summary.alertsTriggered.length,
          fatalError: summary.fatalError,
          tenants: summary.tenantResults.map((t) => ({
            slug: t.tenantSlug,
            engine: t.engine,
            ok: t.ok,
            filename: t.filename,
            sizeBytes: t.sizeBytes,
            prunedCount: t.pruned?.totalDeleted ?? 0,
            diskThresholdPercent: t.thresholdPercent,
            error: t.error,
          })),
        },
        null,
        2
      )
    );
    await resetTenantClientsForTests();
    if (!summary.ok) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error("[run-scheduled-backups] Fatal error:", err);
    await recordFatalScheduledBackupFailure(err).catch(() => {});
    await resetTenantClientsForTests().catch(() => {});
    process.exitCode = 1;
  }
}

void main();
