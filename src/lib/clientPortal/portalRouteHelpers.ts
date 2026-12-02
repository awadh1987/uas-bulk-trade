import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveAuthenticatedClient } from "@/lib/clientPortal/clientAuth";
import { stripPolicyPrefix } from "@/lib/clientPortal/portalPolicy";
import {
  PortalTradeError,
  portalTradeErrorStatus,
  type PortalClientContext,
} from "@/lib/clientPortal/portalTradeService";

export type PortalAuthResult =
  | { ok: true; ctx: PortalClientContext }
  | { ok: false; response: NextResponse };

/**
 * Resolves the authenticated End User strictly within the resolved tenant workspace
 * (`tenantSlug + clientId`). Cross-tenant / spoofed tokens are rejected by `resolveAuthenticatedClient`.
 */
export async function requirePortalClient(
  req: NextRequest,
  opts: { requireActive?: boolean } = {}
): Promise<PortalAuthResult> {
  await ensurePortalSchemaReady();
  const auth = await resolveAuthenticatedClient(req);
  if (!auth.ok) {
    return {
      ok: false,
      response: NextResponse.json({ success: false, code: "UNAUTHORIZED", error: auth.error }, { status: auth.status }),
    };
  }
  if (opts.requireActive !== false && auth.account.status !== "ACTIVE") {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, code: "ACCOUNT_NOT_ACTIVE", error: "حسابك قيد المراجعة والاعتماد حالياً" },
        { status: 403 }
      ),
    };
  }
  return {
    ok: true,
    ctx: {
      tenantSlug: auth.scope.tenantSlug,
      account: {
        id: auth.account.id,
        customerId: auth.account.customerId,
        fullName: auth.account.fullName,
        tradeName: auth.account.tradeName,
        phone: auth.account.phone,
        status: auth.account.status,
        clientType: auth.account.clientType,
        mustChangePassword: auth.account.mustChangePassword,
        sectorMode: auth.account.sectorMode,
        preferredPickup: auth.account.preferredPickup,
      },
    },
  };
}

export function portalErrorResponse(err: unknown, fallback: string): NextResponse {
  if (err instanceof PortalTradeError) {
    const message = err.message.startsWith(`${err.code}: `) ? err.message.slice(err.code.length + 2) : err.message;
    return NextResponse.json(
      { success: false, code: err.code, error: message, ...(err.details ? { details: err.details } : {}) },
      { status: err.status }
    );
  }
  const raw = err instanceof Error ? err.message : fallback;
  const status = portalTradeErrorStatus(err);
  if (status >= 500 || (!(err instanceof Error))) {
    console.error("[portal-api]", err);
  }
  return NextResponse.json(
    { success: false, code: status === 403 ? "FORBIDDEN" : "BAD_REQUEST", error: stripPolicyPrefix(raw || fallback) },
    { status }
  );
}
