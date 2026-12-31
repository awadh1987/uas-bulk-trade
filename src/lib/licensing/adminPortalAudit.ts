import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";

const throttle = new Map<string, number>();
const THROTTLE_MS = 60_000;

function shouldRecord(key: string): boolean {
  const now = Date.now();
  const last = throttle.get(key) || 0;
  if (now - last < THROTTLE_MS) return false;
  throttle.set(key, now);
  if (throttle.size > 500) {
    for (const [k, t] of throttle) if (now - t > THROTTLE_MS) throttle.delete(k);
  }
  return true;
}

export interface AdminPortalAuditInput {
  outcome: "GRANTED" | "DENIED";
  method: string;
  pathname: string;
  host: string;
  reason?: string;
  actorEmail?: string | null;
  actorRole?: string | null;
  ip?: string | null;
}

/**
 * Records platform admin portal access in the control-panel audit trail.
 * Denials and mutations are always recorded (throttled per source); reads once per minute per actor.
 */
export function recordAdminPortalAccess(input: AdminPortalAuditInput): void {
  try {
    const mutating = !["GET", "HEAD", "OPTIONS"].includes(input.method.toUpperCase());
    const key = `${input.outcome}|${input.actorEmail || input.ip || "anon"}|${input.reason || ""}|${mutating ? input.pathname : ""}`;
    if (!mutating && !shouldRecord(key)) return;
    if (mutating && input.outcome === "DENIED" && !shouldRecord(key)) return;
    appendControlPanelAudit({
      actorEmail: input.actorEmail || "anonymous",
      actorRole: input.actorRole || "NONE",
      actionType: `ADMIN_PORTAL_ACCESS_${input.outcome}`,
      targetTenantSlug: null,
      targetEntityType: "TENANT",
      targetEntityId: "adminportal",
      details: `${input.method} ${input.pathname}${input.reason ? ` — ${input.reason}` : ""}`,
      metadata: { host: input.host, ip: input.ip || null },
    });
  } catch (err) {
    // Audit failure must never break request handling, but must emit structured error telemetry.
    console.error("[AdminPortalAudit] Failed to record access event:", {
      outcome: input.outcome,
      method: input.method,
      pathname: input.pathname,
      actorEmail: input.actorEmail,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
