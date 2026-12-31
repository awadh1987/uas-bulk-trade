import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import {
  resolveSnapshotFilePath,
  verifySnapshotIntegrity,
} from "@/lib/controlPanel/platformBackups";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/control-panel/backups/[file]
 * - Default: authenticated binary download with SHA-256 header.
 * - `?action=verify`: returns archive integrity verification + SHA-256 checksum.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ file: string }> }
) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const { file } = await ctx.params;
    const action = req.nextUrl.searchParams.get("action") || "download";

    if (action === "verify") {
      const result = await verifySnapshotIntegrity(file);
      if (!result) {
        return billingJson({ success: false, error: "Snapshot not found" }, 404);
      }
      return billingJson({ success: true, verification: result });
    }

    const info = resolveSnapshotFilePath(file);
    if (!info) {
      return billingJson({ success: false, error: "Snapshot not found" }, 404);
    }

    const bytes = fs.readFileSync(/*turbopackIgnore: true*/ info.fullPath);
    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "PLATFORM_SNAPSHOT_DOWNLOADED",
      targetTenantSlug: null,
      targetEntityType: "PLATFORM",
      targetEntityId: info.fileName,
      details: `Downloaded platform config snapshot ${info.fileName} (sha256=${info.sha256.slice(0, 12)}…)`,
    });

    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="${info.fileName}"`,
        "X-Snapshot-SHA256": info.sha256,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return billingError(err, "Failed to access snapshot");
  }
}
