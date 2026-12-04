// Ed25519 public-key keyring for UAS cryptographic licensing.
// Public keys are safe to commit. Private keys NEVER live in Git (see /keys/ in .gitignore).

/** Legacy shared UAS / qat.world license public key (kept so previously issued licenses still verify). */
export const UAS_LEGACY_LICENSE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEArv+C6ux1yxRnz2F9VdgIUjBZ3ff+zEjs905WYj2bzBg=
-----END PUBLIC KEY-----`;

/** Isolated `trading-ye.online` platform license public key (private half stays on the server only). */
export const TRADING_YE_LICENSE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA/kTkhYMdzFK6vbdHrRE6gPr5aODmec+i5sdRoC4qH7U=
-----END PUBLIC KEY-----`;

export interface LicenseKeyringEntry {
  id: string;
  publicKeyPem: string;
}

/** Built-in keyring: `trading-ye` first (active signer), then legacy for backward compatibility. */
export const UAS_LICENSE_KEYRING: readonly LicenseKeyringEntry[] = [
  { id: "trading-ye", publicKeyPem: TRADING_YE_LICENSE_PUBLIC_KEY },
  { id: "uas-legacy", publicKeyPem: UAS_LEGACY_LICENSE_PUBLIC_KEY },
];

/** Default (primary) verification key — the isolated trading-ye key. */
export const UAS_LICENSE_PUBLIC_KEY = TRADING_YE_LICENSE_PUBLIC_KEY;

/**
 * Returns the candidate public keys for a verification call. When the caller passes the
 * default key (or nothing), every keyring entry is tried; an explicit custom key is exclusive.
 */
export function resolveVerificationKeys(
  explicitPem?: string,
  extraPems: readonly string[] = []
): string[] {
  if (explicitPem && explicitPem !== UAS_LICENSE_PUBLIC_KEY) return [explicitPem];
  const out: string[] = [];
  for (const pem of [...UAS_LICENSE_KEYRING.map((k) => k.publicKeyPem), ...extraPems]) {
    if (!out.includes(pem)) out.push(pem);
  }
  return out;
}
