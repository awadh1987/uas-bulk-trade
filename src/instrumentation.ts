export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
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
      console.error("[UAS Instrumentation] Startup SQLite self-healing check failed:", error);
    }
  }
}
