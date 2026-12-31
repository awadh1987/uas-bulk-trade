import { NextResponse } from "next/server";
import { SubscriptionError } from "./subscriptionService";
import { SuperadminValidationError } from "@/lib/licensing/superadminLicenseService";
import { extractTrustedClientIp } from "@/lib/security/clientIp";

export const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

export function billingJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function billingError(err: unknown, fallback: string) {
  if (err instanceof SubscriptionError) {
    return billingJson({ success: false, error: err.message, code: err.code }, err.status);
  }
  if (err instanceof SuperadminValidationError) {
    return billingJson({ success: false, error: err.message, code: err.code }, err.status || 400);
  }
  console.error(fallback, err instanceof Error ? err.message : "unknown error");
  return billingJson({ success: false, error: fallback }, 500);
}

const hits = new Map<string, number[]>();

/** Small in-memory sliding-window limiter for unauthenticated public endpoints. */
export function rateLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 2000) {
    for (const [k, v] of hits) if (v.every((t) => now - t >= windowMs)) hits.delete(k);
  }
  return false;
}

export function clientIp(req: Request): string {
  return extractTrustedClientIp(req, "unknown");
}
