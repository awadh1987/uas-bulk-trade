/**
 * Edge-safe (no Node imports) host helpers for the isolated platform admin portal
 * (`adminportal.trading-ye.online`).
 */

export const ADMIN_PORTAL_LABEL = "adminportal";

function adminPortalRootDomains(): string[] {
  const roots = new Set<string>(["trading-ye.online"]);
  for (const raw of [process.env.NEXT_PUBLIC_APP_DOMAIN, process.env.UAS_ROOT_DOMAIN]) {
    const clean = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0]
      ?.split(":")[0]
      ?.replace(/^www\./, "");
    if (clean && clean !== "localhost" && clean !== "qat.world") roots.add(clean);
  }
  return Array.from(roots);
}

/** Normalizes a Host / X-Forwarded-Host value into a lowercase hostname without port. */
export function normalizeHostname(rawHost?: string | null): string {
  const first = String(rawHost || "").split(",")[0]?.trim().toLowerCase() || "";
  if (!first || first.startsWith("[")) return first;
  return first.split(":")[0]?.trim() || "";
}

/** True only for strict loopback hosts (used for internal sidecar calls to localhost). */
export function isLoopbackHost(rawHost?: string | null): boolean {
  const first = String(rawHost || "").split(",")[0]?.trim().toLowerCase() || "";
  if (first === "::1" || first === "[::1]" || first.startsWith("[::1]:")) return true;
  const hostname = normalizeHostname(first);
  return hostname === "127.0.0.1" || hostname === "localhost";
}

/** True only for `adminportal.<supported-root>` (or `adminportal.localhost` for local dev). */
export function isAdminPortalHost(rawHost?: string | null): boolean {
  const hostname = normalizeHostname(rawHost);
  if (!hostname) return false;
  if (hostname === `${ADMIN_PORTAL_LABEL}.localhost`) return true;
  return adminPortalRootDomains().some((root) => hostname === `${ADMIN_PORTAL_LABEL}.${root}`);
}

/** Resolves the effective request host (forwarded host from the trusted proxy wins). */
export function resolveEffectiveRequestHost(headers: { get(name: string): string | null }): string {
  return headers.get("x-forwarded-host") || headers.get("host") || "";
}

export function isAdminPortalRequestHeaders(headers: { get(name: string): string | null }): boolean {
  return isAdminPortalHost(resolveEffectiveRequestHost(headers));
}

/** When true, platform-admin APIs are reachable ONLY through the admin portal host. */
export function isAdminPortalEnforced(): boolean {
  const flag = String(process.env.UAS_ADMIN_PORTAL_ENFORCE || "").trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "no") return false;
  if (flag === "1" || flag === "true" || flag === "yes") return true;
  // Default to enforced in production cloud builds unless explicitly opted out
  return process.env.NODE_ENV === "production" && process.env.UAS_BUILD_TARGET === "cloud";
}

const ADMIN_PORTAL_ALLOWED_PREFIXES = [
  "/admin",
  "/control-panel",
  "/superadmin",
  "/api/control-panel",
  "/api/superadmin",
  "/api/auth/",
  // Platform license status & activation used by the control panel "Status & Activation" tab.
  // Both handlers additionally require a platform super-admin session on this host.
  "/api/licensing/status",
  "/api/licensing/activate",
  // Platform admin "My Profile & Security": own profile, password self-reset and avatar images.
  "/api/users/me/profile",
  "/api/users/me/password",
  "/api/public/avatar",
  // Platform ADK Voice Gate console & API (root platform owner only).
  "/api/voice-gate",
  "/voice-console.html",
  // Public branding/PWA assets required by admin portal browsers.
  "/icons/",
  "/manifest.webmanifest",
  "/uas-logo.png",
  "/robots.txt",
];

/** Paths served on the admin portal host; everything else is 404 so tenant workspaces stay isolated. */
export function isAdminPortalPathAllowed(pathname: string): boolean {
  return ADMIN_PORTAL_ALLOWED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`)
  );
}
