import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import { createPlatformDataSnapshot, getPlatformBackupStatus } from "@/lib/controlPanel/platformBackups";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET — isolated database name + `data/` snapshot status (no credentials, no file contents). */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;
    return billingJson({ success: true, status: getPlatformBackupStatus() });
  } catch (err) {
    return billingError(err, "Failed to read backup status");
  }
}

/** POST — creates a local 0600 snapshot of platform state under data/platform-backups (audited). */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;
    const snapshot = await createPlatformDataSnapshot();
    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "PLATFORM_SNAPSHOT_CREATED",
      targetTenantSlug: null,
      targetEntityType: "TENANT",
      targetEntityId: "platform-data",
      details: `Local platform data snapshot ${snapshot.fileName} (${snapshot.sizeBytes} bytes)`,
    });
    return billingJson({ success: true, snapshot, status: getPlatformBackupStatus() }, 201);
  } catch (err) {
    return billingError(err, "Failed to create platform snapshot");
  }
}
