import { logStructured } from "@/lib/observability/structuredLog";

let shutdownHookRegistered = false;

function registerGracefulShutdownHandlers() {
  if (shutdownHookRegistered) return;
  shutdownHookRegistered = true;

  let shuttingDown = false;
  const handleSignal = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logStructured("info", "shutdown_signal_received", { signal });
    try {
      const [{ defaultPrisma }, tenantMgr] = await Promise.all([
        import("@/lib/prisma"),
        import("@/lib/tenant/tenantDbManager"),
      ]);
      await Promise.allSettled([
        defaultPrisma.$disconnect(),
        tenantMgr.resetTenantClientsForTests(),
      ]);
      logStructured("info", "shutdown_clean_complete", { signal });
      process.exit(0);
    } catch (err) {
      logStructured("error", "shutdown_error", { signal, error: err });
      process.exit(1);
    }
  };

  process.once("SIGTERM", () => void handleSignal("SIGTERM"));
  process.once("SIGINT", () => void handleSignal("SIGINT"));
}

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    registerGracefulShutdownHandlers();
    if (
      process.env.NODE_ENV === "production" &&
      process.env.NEXT_PHASE !== "phase-production-build"
    ) {
      const requiredSecrets = [
        "UAS_SESSION_SECRET",
        "UAS_CLIENT_PORTAL_SECRET",
        "UAS_WEBHOOK_SECRET",
        "TRADING_YE_GATE_TOKEN",
        "TENANT_DB_ENCRYPTION_KEY",
      ] as const;
      const missing = requiredSecrets.filter(
        (k) =>
          (process.env[k] || "").trim().length <
          (k === "TENANT_DB_ENCRYPTION_KEY" ? 32 : 16)
      );
      if (missing.length > 0) {
        throw new Error(
          `SECURITY_STARTUP_ABORT: Missing or weak production secrets: ${missing.join(", ")}`
        );
      }
    }
    try {
      const { ensureSqliteDatabaseReady } = await import("@/lib/sqliteBootstrap");
      await ensureSqliteDatabaseReady();
    } catch (error) {
      logStructured("error", "startup_sqlite_init_failed", { error });
    }
    try {
      const { syncCustomDomainsWithDb } = await import("@/lib/tenant/customDomainService");
      await syncCustomDomainsWithDb(true);
    } catch (error) {
      logStructured("warn", "startup_custom_domains_sync_skipped", { error });
    }
  }
}
