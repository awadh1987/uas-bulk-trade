import crypto from "node:crypto";

export const REDACTED_SECRET_MASK = "••••••••••••";

const ENVELOPE_PREFIX = "tdb1$";

export function isTenantDbEncryptionKeyConfigured(): boolean {
  return String(process.env.TENANT_DB_ENCRYPTION_KEY || "").trim().length >= 32;
}

/**
 * Validates that TENANT_DB_ENCRYPTION_KEY (>= 32 chars) is present in production runtime.
 */
export function assertTenantDbEncryptionKeyConfigured(): void {
  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build" &&
    !isTenantDbEncryptionKeyConfigured()
  ) {
    throw new Error(
      "SECURITY_STARTUP_ABORT: Missing or weak (<32 chars) TENANT_DB_ENCRYPTION_KEY"
    );
  }
}

function resolveEncryptionMasterSecret(): string {
  const configured = String(process.env.TENANT_DB_ENCRYPTION_KEY || "").trim();
  if (configured.length >= 32) {
    return configured;
  }
  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    throw new Error(
      "SECURITY_CONFIG_ERROR: TENANT_DB_ENCRYPTION_KEY (>= 32 chars) is required in production"
    );
  }
  if (configured.length >= 16) {
    return configured;
  }
  const sessionFallback = String(process.env.UAS_SESSION_SECRET || "").trim();
  if (sessionFallback.length >= 16) {
    return sessionFallback;
  }
  return "dev-tenant-db-encryption-fallback-only-for-local-sqlite";
}

function deriveTenantDbAesKey(tenantSlug: string): Buffer {
  const normalizedSlug = String(tenantSlug || "default").trim().toLowerCase() || "default";
  const master = resolveEncryptionMasterSecret();
  return crypto
    .createHash("sha256")
    .update(`TENANT_DB_CRED_V1|${normalizedSlug}|${master}`, "utf8")
    .digest();
}

export interface EncryptedTenantDbCredentialsPayload {
  password: string;
}

/**
 * Encrypts tenant database credentials using AES-256-GCM with tenantSlug bound as AAD.
 * Output format: `tdb1$<ivHex>$<tagHex>$<cipherHex>`.
 */
export function encryptTenantDbCredentials(
  payload: EncryptedTenantDbCredentialsPayload,
  tenantSlug: string
): string {
  const normalizedSlug = String(tenantSlug || "default").trim().toLowerCase() || "default";
  const password = String(payload?.password ?? "");
  if (!password) {
    return "";
  }
  assertTenantDbEncryptionKeyConfigured();
  const key = deriveTenantDbAesKey(normalizedSlug);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(normalizedSlug, "utf8"));
  const plaintext = JSON.stringify({ password });
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString("hex")}$${tag.toString("hex")}$${encrypted.toString("hex")}`;
}

/**
 * Decrypts AES-256-GCM `tdb1$...` tenant DB credentials, verifying tenantSlug AAD & auth tag.
 */
export function decryptTenantDbCredentials(
  ciphertext: string | null | undefined,
  tenantSlug: string
): EncryptedTenantDbCredentialsPayload | null {
  if (!ciphertext || typeof ciphertext !== "string" || !ciphertext.startsWith(ENVELOPE_PREFIX)) {
    return null;
  }
  const parts = ciphertext.split("$");
  if (parts.length !== 4) return null;

  const normalizedSlug = String(tenantSlug || "default").trim().toLowerCase() || "default";
  try {
    const iv = Buffer.from(parts[1], "hex");
    const tag = Buffer.from(parts[2], "hex");
    const data = Buffer.from(parts[3], "hex");
    if (iv.length !== 12 || tag.length !== 16 || data.length === 0) {
      return null;
    }
    const key = deriveTenantDbAesKey(normalizedSlug);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(normalizedSlug, "utf8"));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(decrypted) as { password?: unknown };
    if (typeof parsed?.password === "string" && parsed.password.length > 0) {
      return { password: parsed.password };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Redacts embedded credentials from PostgreSQL URLs and error strings before returning or logging.
 */
export function redactDatabaseUrlCredentials(rawUrlOrMessage: string): string {
  return String(rawUrlOrMessage || "")
    .replace(/:\/\/([^:@/\s]+):([^@/\s]+)@/g, "://$1:********@")
    .replace(/(password\s*[=:]\s*)([^\s,;'"&]+)/gi, "$1********");
}
