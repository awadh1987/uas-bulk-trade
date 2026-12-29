import type { NextRequest } from "next/server";

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^[0-9a-fA-F:]+$/;

function sanitizeIpCandidate(raw: string | null | undefined): string {
  if (!raw) return "";
  let v = raw.trim();
  if (!v) return "";
  // Strip IPv6 brackets and optional port: [::1]:3000 -> ::1
  if (v.startsWith("[")) {
    const closeIdx = v.indexOf("]");
    if (closeIdx > 1) {
      v = v.slice(1, closeIdx);
    }
  } else if (v.includes(".") && v.includes(":") && v.indexOf(":") === v.lastIndexOf(":")) {
    // IPv4:port -> IPv4
    v = v.slice(0, v.indexOf(":"));
  }
  if (v.startsWith("::ffff:")) {
    const mapped = v.slice(7);
    if (IPV4_RE.test(mapped)) v = mapped;
  }
  if (IPV4_RE.test(v)) {
    const parts = v.split(".").map((p) => Number(p));
    if (parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return v;
    }
    return "";
  }
  if (v.includes(":") && IPV6_RE.test(v) && v.length <= 45) {
    return v.toLowerCase();
  }
  return "";
}

/**
 * Extracts a client IP address without trusting spoofable leftmost X-Forwarded-For entries.
 * Priority:
 * 1. `x-real-ip` (set authoritatively by Nginx `proxy_set_header X-Real-IP $remote_addr`).
 * 2. `cf-connecting-ip` (when behind Cloudflare).
 * 3. Rightmost valid IP in `x-forwarded-for` (appended by the immediate trusted reverse proxy).
 * 4. `"unknown"` fallback.
 */
export function extractTrustedClientIp(
  req: Pick<NextRequest, "headers"> | { headers: Headers },
  fallback = "unknown"
): string {
  const realIp = sanitizeIpCandidate(req.headers.get("x-real-ip"));
  if (realIp) return realIp;

  const cfIp = sanitizeIpCandidate(req.headers.get("cf-connecting-ip"));
  if (cfIp) return cfIp;

  const xff = req.headers.get("x-forwarded-for") || "";
  if (xff) {
    const hops = xff.split(",");
    for (let i = hops.length - 1; i >= 0; i -= 1) {
      const candidate = sanitizeIpCandidate(hops[i]);
      if (candidate) return candidate;
    }
  }

  return fallback;
}

type SlidingBucket = {
  count: number;
  resetAt: number;
};

const MAX_RATE_LIMIT_BUCKETS = 20_000;
const rateBuckets = new Map<string, SlidingBucket>();

function pruneRateBuckets(now: number): void {
  if (rateBuckets.size <= MAX_RATE_LIMIT_BUCKETS) return;
  for (const [key, entry] of rateBuckets.entries()) {
    if (now >= entry.resetAt) {
      rateBuckets.delete(key);
    }
  }
  if (rateBuckets.size > MAX_RATE_LIMIT_BUCKETS) {
    const excess = rateBuckets.size - Math.floor(MAX_RATE_LIMIT_BUCKETS * 0.75);
    let dropped = 0;
    for (const key of rateBuckets.keys()) {
      rateBuckets.delete(key);
      dropped += 1;
      if (dropped >= excess) break;
    }
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
  count: number;
}

export function consumeSlidingRateLimit(
  bucketKey: string,
  limit: number,
  windowMs: number,
  now = Date.now()
): RateLimitResult {
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindow = Math.max(1_000, Math.floor(windowMs));
  const existing = rateBuckets.get(bucketKey);

  if (!existing || now >= existing.resetAt) {
    pruneRateBuckets(now);
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + safeWindow });
    return {
      allowed: true,
      remaining: safeLimit - 1,
      retryAfterSec: Math.ceil(safeWindow / 1000),
      count: 1,
    };
  }

  if (existing.count >= safeLimit) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec,
      count: existing.count,
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    remaining: safeLimit - existing.count,
    retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    count: existing.count,
  };
}

export function resetRateLimitsForTests(): void {
  rateBuckets.clear();
}
