import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { canManageUsers, normalizeRole } from "@/lib/permissions";
import { resolveVerifiedActor } from "@/lib/apiHelpers";
import { getMachineHwid } from "./hwid";

export function isLoopbackHostname(hostname: string): boolean {
  const clean = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return clean === "localhost" || clean === "::1" || /^127(?:\.\d{1,3}){3}$/.test(clean);
}

/** True when the HTTP request comes from the machine that runs the server (desktop app). */
export function isLoopbackRequest(req: NextRequest): boolean {
  const host = (req.headers.get("host") || req.nextUrl?.hostname || "").toLowerCase();
  const hostname = host.startsWith("[") ? host.slice(1, host.indexOf("]")) : host.split(":")[0];
  return isLoopbackHostname(hostname);
}

/** Deterministic placeholder HWID for cloud web browsers so switching origins/browsers never burns seats. */
export function buildWebSeatHwid(licenseId: string, userEmail: string): string {
  const key = `${String(licenseId ?? "").trim().toUpperCase()}:${String(userEmail ?? "").trim().toLowerCase()}`;
  return `WEB-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 28).toUpperCase()}`;
}

/**
 * Device identity used for a seat:
 *   - Windows desktop app talking to its own local server → this machine's hardware HWID
 *   - Remote web browser session → deterministic per-(licenseId, userEmail) WEB-* seat id
 *   - Native Android APK / desktop remote client → persistent client-generated device id
 */
export function resolveSeatHwid(
  req: NextRequest,
  platform: string,
  deviceId: unknown,
  opts?: { clientType?: unknown; licenseId?: string; userEmail?: string }
): string | null {
  if (platform === "windows" && isLoopbackRequest(req)) return getMachineHwid();
  const rawType = String(opts?.clientType ?? "").trim().toLowerCase();
  const rawPlat = String(platform ?? "").trim().toLowerCase();
  if ((rawType === "web" || rawPlat === "web") && opts?.licenseId && opts?.userEmail?.trim()) {
    return buildWebSeatHwid(opts.licenseId, opts.userEmail);
  }
  const id = typeof deviceId === "string" ? deviceId.trim() : "";
  return id.length >= 8 ? id : null;
}

export function isTenantAdminRole(role?: string | null): boolean {
  const raw = String(role ?? "").trim().toUpperCase();
  if (!raw) return false;
  if (raw === "ADMIN" || raw === "SUPER_ADMIN" || raw === "TENANT_ADMIN") return true;
  if (raw.includes("ADMIN") || raw.includes("مدير النظام")) return normalizeRole(raw) === "SUPER_ADMIN";
  return false;
}

export interface SuperAdminActor {
  userId: string;
  userDisplay: string;
  userRole: string;
  email?: string;
}

export interface ResolvedTenantSeatActor {
  authenticated: boolean;
  isTenantAdmin: boolean;
  unlimitedDevices: boolean;
  tenantMismatch: boolean;
  invalidToken: boolean;
  spoofAttempt: boolean;
  deviceRevoked: boolean;
  actor: SuperAdminActor | null;
  effectiveRole: string | null;
}

/**
 * Resolves the caller's tenant-scoped role via active session context (`resolveVerifiedActor`),
 * keeping tenant-scoped tokens strictly confined to their own tenant `tid`.
 */
export async function resolveTenantSeatActor(
  req: NextRequest,
  body: Record<string, unknown> = {},
  targetUserEmail?: string
): Promise<ResolvedTenantSeatActor> {
  const verified = await resolveVerifiedActor(body, req);

  if (
    verified.tenantMismatch ||
    verified.invalidToken ||
    verified.spoofAttempt ||
    verified.sessionRevoked ||
    verified.deviceRevoked ||
    verified.inactive
  ) {
    return {
      authenticated: false,
      isTenantAdmin: false,
      unlimitedDevices: false,
      tenantMismatch: Boolean(verified.tenantMismatch),
      invalidToken: Boolean(verified.invalidToken),
      spoofAttempt: Boolean(verified.spoofAttempt),
      deviceRevoked: Boolean(verified.deviceRevoked),
      actor: null,
      effectiveRole: null,
    };
  }

  const normalizedTargetEmail = String(targetUserEmail ?? "").trim().toLowerCase();
  let targetDbUser: { id: string; role: string; email: string | null; active: boolean; isActive: boolean; archivedAt: Date | null } | null = null;
  if (normalizedTargetEmail) {
    try {
      targetDbUser = await prisma.user.findFirst({
        where: { email: normalizedTargetEmail },
        select: { id: true, role: true, email: true, active: true, isActive: true, archivedAt: true },
      });
    } catch {
      targetDbUser = null;
    }
  }
  const targetIsActive = Boolean(
    targetDbUser && targetDbUser.active !== false && targetDbUser.isActive !== false && !targetDbUser.archivedAt
  );

  if (verified.authenticated && verified.userId) {
    const callerRole = verified.user?.role || verified.userRole;
    const callerIsAdmin = isTenantAdminRole(callerRole) || canManageUsers(verified.user || callerRole);
    const callerEmail = String(verified.user?.email ?? "").trim().toLowerCase();

    let effectiveRole: string | null = callerRole;
    let unlimitedDevices = callerIsAdmin;

    // Only verified tenant admins may resolve effectiveRole/unlimitedDevices for another user's email.
    if (callerIsAdmin && normalizedTargetEmail && normalizedTargetEmail !== callerEmail) {
      if (targetIsActive && targetDbUser) {
        effectiveRole = targetDbUser.role;
        unlimitedDevices = isTenantAdminRole(targetDbUser.role);
      } else {
        effectiveRole = null;
        unlimitedDevices = false;
      }
    }

    return {
      authenticated: true,
      isTenantAdmin: callerIsAdmin,
      unlimitedDevices,
      tenantMismatch: false,
      invalidToken: false,
      spoofAttempt: false,
      deviceRevoked: false,
      actor: {
        userId: verified.userId,
        userDisplay: verified.userDisplay,
        userRole: verified.userRole,
        email: callerEmail || undefined,
      },
      effectiveRole,
    };
  }

  // Strictly disallow unauthenticated x-uas-user-id / body.actor.userId spoofing.
  // Synthetic fallback is impossible in production and disabled by default even in tests.
  const allowSyntheticTestActor =
    process.env.NODE_ENV === "test" && process.env.UAS_TEST_ALLOW_SYNTHETIC_SEAT_ACTOR === "1";

  if (!allowSyntheticTestActor) {
    return {
      authenticated: false,
      isTenantAdmin: false,
      unlimitedDevices: false,
      tenantMismatch: false,
      invalidToken: false,
      spoofAttempt: false,
      deviceRevoked: false,
      actor: null,
      effectiveRole: null,
    };
  }

  const bodyActor = (body.actor as { userId?: unknown } | undefined) || {};
  const headerUserId = String(req.headers.get("x-uas-user-id") || bodyActor.userId || "").trim();
  let callerDbUser: {
    id: string;
    name: string;
    displayName: string | null;
    email: string | null;
    role: string;
    active: boolean;
    isActive: boolean;
    archivedAt: Date | null;
  } | null = null;

  if (headerUserId) {
    try {
      callerDbUser = await prisma.user.findUnique({
        where: { id: headerUserId },
        select: {
          id: true,
          name: true,
          displayName: true,
          email: true,
          role: true,
          active: true,
          isActive: true,
          archivedAt: true,
        },
      });
    } catch {
      callerDbUser = null;
    }
  }

  const callerIsActive = Boolean(
    callerDbUser && callerDbUser.active !== false && callerDbUser.isActive !== false && !callerDbUser.archivedAt
  );
  const callerRole = callerIsActive && callerDbUser ? normalizeRole(callerDbUser.role) : null;
  const callerIsAdmin = Boolean(callerIsActive && callerDbUser && isTenantAdminRole(callerDbUser.role));

  let effectiveRole: string | null = callerIsActive && callerDbUser ? callerDbUser.role : null;
  let unlimitedDevices = callerIsAdmin;

  if (targetIsActive && targetDbUser) {
    if (!callerIsActive || callerIsAdmin || callerDbUser?.id === targetDbUser.id) {
      effectiveRole = targetDbUser.role;
      unlimitedDevices = isTenantAdminRole(targetDbUser.role);
    }
  }

  return {
    authenticated: false,
    isTenantAdmin: callerIsAdmin,
    unlimitedDevices,
    tenantMismatch: false,
    invalidToken: false,
    spoofAttempt: false,
    deviceRevoked: false,
    actor:
      callerIsActive && callerDbUser && callerRole
        ? {
            userId: callerDbUser.id,
            userDisplay: `${callerDbUser.displayName || callerDbUser.name} (${callerRole})`,
            userRole: callerRole,
            email: callerDbUser.email || undefined,
          }
        : null,
    effectiveRole,
  };
}

/**
 * Requires an authenticated active tenant admin (`ADMIN` or tenant-confined `SUPER_ADMIN`).
 * Unauthenticated callers, cross-tenant tokens (`tid` != active tenant), and non-admins are strictly rejected.
 */
export async function requireTenantSeatAdmin(
  req: NextRequest,
  body: Record<string, unknown> = {}
): Promise<
  | { ok: true; actor: SuperAdminActor }
  | {
      ok: false;
      unauthenticated?: boolean;
      tenantMismatch?: boolean;
      spoofAttempt?: boolean;
      deviceRevoked?: boolean;
    }
> {
  const resolved = await resolveTenantSeatActor(req, body);
  if (resolved.tenantMismatch || resolved.invalidToken || resolved.spoofAttempt || resolved.deviceRevoked) {
    return {
      ok: false,
      tenantMismatch: resolved.tenantMismatch,
      spoofAttempt: resolved.spoofAttempt,
      deviceRevoked: resolved.deviceRevoked,
      unauthenticated: Boolean(
        resolved.invalidToken && !resolved.tenantMismatch && !resolved.spoofAttempt && !resolved.deviceRevoked
      ),
    };
  }
  if (!resolved.authenticated || !resolved.actor) {
    return { ok: false, unauthenticated: true };
  }
  if (!resolved.isTenantAdmin) {
    return { ok: false };
  }
  return { ok: true, actor: resolved.actor };
}

export const requireSuperAdmin = requireTenantSeatAdmin;
