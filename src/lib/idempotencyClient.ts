/**
 * Lightweight client-side idempotency key tracker keyed by intent fingerprint.
 * Ensures double-clicks and network retries for the same payload reuse the exact
 * same X-Idempotency-Key, while changing payload or completing the request rotates it.
 */
export function makeClientIdempotencyKey(prefix = "req"): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${rand}`;
}

export function getIntentIdempotencyKey(
  store: Map<string, string>,
  fingerprint: string,
  prefix = "req"
): string {
  const existing = store.get(fingerprint);
  if (existing) return existing;
  const created = makeClientIdempotencyKey(prefix);
  store.set(fingerprint, created);
  return created;
}

export function clearIntentIdempotencyKey(
  store: Map<string, string>,
  fingerprint: string
): void {
  store.delete(fingerprint);
}
