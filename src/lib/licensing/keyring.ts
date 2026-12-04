import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveVerificationKeys, UAS_LICENSE_KEYRING } from "./publicKey";

/** Env var pointing at the isolated trading-ye Ed25519 private key (PKCS#8 PEM, mode 0600). */
export const TRADING_YE_PRIVATE_KEY_ENV = "TRADING_YE_LICENSE_PRIVATE_KEY_PATH";
/** Optional directory of additional trusted `*.pem` public keys (key rotation). */
export const PUBLIC_KEYRING_DIR_ENV = "UAS_LICENSE_PUBLIC_KEYRING_DIR";

export class SigningKeyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SigningKeyConfigError";
  }
}

export function resolveTradingYePrivateKeyPath(): string | null {
  const raw = (process.env[TRADING_YE_PRIVATE_KEY_ENV] || "").trim();
  return raw ? path.resolve(/*turbopackIgnore: true*/ raw) : null;
}

/** A signing key must live outside any `public/` tree and must not be group/world accessible. */
export function assertSafePrivateKeyFile(keyPath: string): void {
  const segments = path.resolve(/*turbopackIgnore: true*/ keyPath).split(path.sep);
  if (segments.includes("public") || segments.includes("out")) {
    throw new SigningKeyConfigError("Signing key must not be stored inside a web-served directory");
  }
  const stat = fs.statSync(/*turbopackIgnore: true*/ keyPath);
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
    throw new SigningKeyConfigError("Signing key file permissions must be 0600 (no group/world access)");
  }
}

/** Reads the isolated trading-ye private key PEM, or null when the env path is not configured. */
export function readTradingYePrivateKeyPem(): string | null {
  const keyPath = resolveTradingYePrivateKeyPath();
  if (!keyPath) return null;
  if (!fs.existsSync(/*turbopackIgnore: true*/ keyPath)) {
    throw new SigningKeyConfigError(`Configured ${TRADING_YE_PRIVATE_KEY_ENV} file does not exist`);
  }
  assertSafePrivateKeyFile(keyPath);
  return fs.readFileSync(/*turbopackIgnore: true*/ keyPath, "utf8");
}

export function derivePublicKeyPem(privateKeyPem: string): string {
  return crypto
    .createPublicKey(crypto.createPrivateKey(privateKeyPem))
    .export({ type: "spki", format: "pem" })
    .toString()
    .trim();
}

function normalizePem(pem: string): string {
  return pem.replace(/\r/g, "").trim();
}

function loadExtraPublicKeys(): string[] {
  const dir = (process.env[PUBLIC_KEYRING_DIR_ENV] || "").trim();
  if (!dir || !fs.existsSync(/*turbopackIgnore: true*/ dir)) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(/*turbopackIgnore: true*/ dir)) {
    if (!name.endsWith(".pem")) continue;
    try {
      const pem = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, name), "utf8");
      if (pem.includes("BEGIN PUBLIC KEY")) out.push(normalizePem(pem));
    } catch {
      // ignore unreadable entries
    }
  }
  return out;
}

/** Public keys tried when verifying a license signature (built-in keyring + optional rotation dir). */
export function getServerVerificationKeys(explicitPem?: string): string[] {
  return resolveVerificationKeys(explicitPem, loadExtraPublicKeys());
}

/** True when the signing key's public half is a trusted keyring entry (prevents orphan licenses). */
export function isSigningKeyTrusted(privateKeyPem: string): boolean {
  const pub = normalizePem(derivePublicKeyPem(privateKeyPem));
  return [...UAS_LICENSE_KEYRING.map((k) => k.publicKeyPem), ...loadExtraPublicKeys()].some(
    (pem) => normalizePem(pem) === pub
  );
}
