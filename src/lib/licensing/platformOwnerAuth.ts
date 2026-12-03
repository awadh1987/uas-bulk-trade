import type { RuntimeMode } from "./licenseSchema";

export const PLATFORM_OWNER_DEFAULT_EMAILS = new Set<string>([
  "admin@uas-ye.com",
  "admin@trading-ye.online",
  "admin@qat.world",
]);

const VALID_RUNTIME_MODES: readonly RuntimeMode[] = ["local", "lan", "cloud"];

export interface PlatformOwnerIdentityInput {
  role?: string | null;
  email?: string | null;
  username?: string | null;
}

/**
 * Checks whether a user identity represents the platform root superadmin/owner.
 * Allows legacy/test `admin@qat.world`, `trading-ye.online` defaults, and `system_owner`.
 */
export function isPlatformOwnerIdentity(identity: PlatformOwnerIdentityInput): boolean {
  const rawRole = String(identity.role || "")
    .trim()
    .toUpperCase();
  const email = String(identity.email || "")
    .trim()
    .toLowerCase();
  const username = String(identity.username || "")
    .trim()
    .toLowerCase();

  if (rawRole === "OWNER") {
    return true;
  }

  return (
    rawRole === "SUPER_ADMIN" &&
    (username === "system_owner" || PLATFORM_OWNER_DEFAULT_EMAILS.has(email))
  );
}

/**
 * Normalizes HWID or `REQ-...` request-code inputs into canonical license targets.
 */
export function normalizeLicenseHwidInput(raw?: string | null): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || trimmed === "*" || trimmed.toLowerCase() === "any" || trimmed.toLowerCase() === "all") {
    return "*";
  }

  const tokens = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      if (part === "*" || part.toLowerCase() === "any" || part.toLowerCase() === "all") {
        return "*";
      }
      return /^REQ-?/i.test(part) ? part.replace(/^REQ-?/i, "").toUpperCase() : part.toUpperCase();
    });

  if (tokens.length === 0 || tokens.includes("*")) {
    return "*";
  }

  return Array.from(new Set(tokens)).join(",");
}

/**
 * Parses allowed runtime modes from an array or comma-separated string.
 */
export function parseAllowedModesInput(input: unknown): RuntimeMode[] {
  const rawItems = Array.isArray(input)
    ? input.map((item) => String(item || "").trim().toLowerCase())
    : typeof input === "string"
      ? input
          .split(",")
          .map((item) => item.trim().toLowerCase())
      : [];

  const unique = new Set<RuntimeMode>();
  for (const item of rawItems) {
    if ((VALID_RUNTIME_MODES as readonly string[]).includes(item)) {
      unique.add(item as RuntimeMode);
    }
  }

  return unique.size > 0 ? Array.from(unique) : ["local", "lan", "cloud"];
}
