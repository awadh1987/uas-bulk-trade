import crypto from "node:crypto";

export const COMMS_SECRET_MASK = "••••••••••••";

const ENVELOPE_PREFIX = "cgw1$";

function resolveCommsMasterSecret(): string {
  const candidates = [
    process.env.COMMS_ENCRYPTION_KEY,
    process.env.TENANT_DB_ENCRYPTION_KEY,
    process.env.UAS_SESSION_SECRET,
  ];
  for (const raw of candidates) {
    const trimmed = String(raw || "").trim();
    if (trimmed.length >= 32) {
      return trimmed;
    }
  }
  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    throw new Error(
      "SECURITY_CONFIG_ERROR: Missing >=32 char COMMS_ENCRYPTION_KEY / TENANT_DB_ENCRYPTION_KEY / UAS_SESSION_SECRET"
    );
  }
  return "dev-comms-encryption-fallback-key-only-for-tests-0123456789";
}

function deriveAesKey(aadContext: string): Buffer {
  const master = resolveCommsMasterSecret();
  return crypto
    .createHash("sha256")
    .update(`COMMS_GATEWAY_V1|${aadContext}|${master}`, "utf8")
    .digest();
}

export function isMaskedOrBlankSecret(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== "string") return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed === COMMS_SECRET_MASK) return true;
  if (/^[•*]+$/.test(trimmed)) return true;
  return false;
}

/**
 * Encrypts SMTP password or SMS API key/token using AES-256-GCM with AAD binding.
 * Envelope format: `cgw1$<ivHex>$<tagHex>$<cipherHex>`.
 */
export function encryptCommsSecret(plaintext: string, aadContext: string): string {
  const clean = String(plaintext || "").trim();
  if (!clean) return "";
  const normalizedAad = String(aadContext || "platform").trim().toLowerCase() || "platform";
  const key = deriveAesKey(normalizedAad);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(normalizedAad, "utf8"));
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString("hex")}$${tag.toString("hex")}$${encrypted.toString("hex")}`;
}

/**
 * Decrypts AES-256-GCM `cgw1$...` secret, verifying AAD & auth tag.
 */
export function decryptCommsSecret(
  ciphertext: string | null | undefined,
  aadContext: string
): string | null {
  if (!ciphertext || typeof ciphertext !== "string" || !ciphertext.startsWith(ENVELOPE_PREFIX)) {
    return null;
  }
  const parts = ciphertext.split("$");
  if (parts.length !== 4) return null;

  const normalizedAad = String(aadContext || "platform").trim().toLowerCase() || "platform";
  try {
    const iv = Buffer.from(parts[1], "hex");
    const tag = Buffer.from(parts[2], "hex");
    const data = Buffer.from(parts[3], "hex");
    if (iv.length !== 12 || tag.length !== 16 || data.length === 0) {
      return null;
    }
    const key = deriveAesKey(normalizedAad);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(normalizedAad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
