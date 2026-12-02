import { NextRequest, NextResponse } from "next/server";
import { authorizeApiAction } from "@/lib/apiHelpers";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { mapCore2Error, type Core2Actor } from "@/lib/ops/core2OpsService";
import type { ModuleIdentifier } from "@/lib/permissions";

export interface OpsAuthSuccess {
  ok: true;
  actor: Core2Actor;
  tenantSlug: string;
}

export type OpsAuthResult = OpsAuthSuccess | { ok: false; response: NextResponse };

export async function authorizeCore2Action(
  req: NextRequest,
  body: Record<string, unknown>,
  opts: { moduleId: ModuleIdentifier; action: "view" | "create" | "edit" | "delete" | "approve" }
): Promise<OpsAuthResult> {
  const scope = resolveRequestTenantScope(req);
  await ensurePortalSchemaReady(scope.tenantSlug);
  const auth = await authorizeApiAction(body, req, opts);
  if (!auth.ok) return { ok: false, response: auth.response };
  return {
    ok: true,
    tenantSlug: scope.tenantSlug,
    actor: {
      tenantSlug: scope.tenantSlug,
      userId: auth.actor.userId,
      userRole: auth.actor.userRole,
      userDisplay: auth.actor.userDisplay || "مسؤول العمليات",
    },
  };
}

export function core2ErrorResponse(err: unknown): NextResponse {
  const mapped = mapCore2Error(err);
  if (mapped.status >= 500) console.error("[ops-api]", err);
  return NextResponse.json(
    {
      success: false,
      code: mapped.code,
      error: mapped.error,
      ...(mapped.details !== undefined ? { details: mapped.details } : {}),
    },
    { status: mapped.status }
  );
}
