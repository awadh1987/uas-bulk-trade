import dns from "node:dns/promises";
import net from "node:net";

const FORBIDDEN_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
]);

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isForbiddenIpv4(ip: string): boolean {
  const p = parseIpv4(ip);
  if (!p) return false;
  const [a, b] = p;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isForbiddenIp(rawIp: string): boolean {
  let ip = String(rawIp || "").trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);

  if (ip.startsWith("::ffff:")) {
    const rest = ip.slice(7);
    if (net.isIPv4(rest)) return isForbiddenIpv4(rest);
    // Handle hex-mapped IPv4 (e.g. ::ffff:7f00:1)
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const mapped = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isForbiddenIpv4(mapped);
    }
    return true;
  }

  if (net.isIPv4(ip)) {
    return isForbiddenIpv4(ip);
  }

  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1" || ip === "0:0:0:0:0:0:0:1" || ip === "0:0:0:0:0:0:0:0") {
      return true;
    }
    // Unique local fc00::/7 (fc/fd)
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
    // Link-local fe80::/10 (fe80-febf)
    if (/^fe[89ab]/i.test(ip)) return true;
    // Multicast ff00::/8
    if (ip.startsWith("ff")) return true;
    return false;
  }

  return true;
}

export interface AssertSafeUrlOptions {
  allowHttp?: boolean;
  allowLocalInTest?: boolean;
  allowedHosts?: string[];
  resolver?: (hostname: string) => Promise<Array<{ address: string }>>;
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: AssertSafeUrlOptions = {}
): Promise<URL> {
  const input = String(rawUrl || "").trim();
  if (!input) {
    throw new Error("SSRF_BLOCKED: Empty outbound URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error("SSRF_BLOCKED: Invalid outbound URL");
  }

  const allowHttp = options.allowHttp === true;
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    throw new Error(`SSRF_BLOCKED: Disallowed URL scheme ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("SSRF_BLOCKED: Embedded URL credentials are not allowed");
  }

  const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) {
    throw new Error("SSRF_BLOCKED: Missing hostname");
  }

  const allowLocalForTest = options.allowLocalInTest === true && process.env.NODE_ENV === "test";
  if (Array.isArray(options.allowedHosts) && options.allowedHosts.length > 0) {
    const normalizedAllowed = options.allowedHosts.map((h) => h.trim().toLowerCase());
    if (!normalizedAllowed.includes(host)) {
      throw new Error(`SSRF_BLOCKED: Host ${host} is not in allowlist`);
    }
  }

  if (FORBIDDEN_HOSTNAMES.has(host) || host.endsWith(".localhost") || host.endsWith(".internal")) {
    if (!allowLocalForTest) {
      throw new Error(`SSRF_BLOCKED: Forbidden hostname ${host}`);
    }
    return parsed;
  }

  if (net.isIP(host)) {
    if (isForbiddenIp(host) && !allowLocalForTest) {
      throw new Error(`SSRF_BLOCKED: Forbidden IP address ${host}`);
    }
    return parsed;
  }

  const resolver =
    options.resolver ||
    (async (h: string) => dns.lookup(h, { all: true, verbatim: true }));

  let records: Array<{ address: string }>;
  try {
    records = await resolver(host);
  } catch {
    throw new Error(`SSRF_BLOCKED: DNS resolution failed for ${host}`);
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`SSRF_BLOCKED: Host ${host} resolved to no addresses`);
  }
  for (const rec of records) {
    if (isForbiddenIp(rec.address) && !allowLocalForTest) {
      throw new Error(`SSRF_BLOCKED: Host ${host} resolved to forbidden IP ${rec.address}`);
    }
  }

  return parsed;
}

type CircuitState = {
  failures: number;
  openedUntil: number;
};

const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_OPEN_MS = 30_000;
const circuits = new Map<string, CircuitState>();

export function checkCircuit(serviceKey: string, now = Date.now()): { allowed: boolean; retryAfterMs: number } {
  const state = circuits.get(serviceKey);
  if (!state) return { allowed: true, retryAfterMs: 0 };
  if (state.openedUntil > now) {
    return { allowed: false, retryAfterMs: state.openedUntil - now };
  }
  if (state.openedUntil > 0 && now >= state.openedUntil) {
    circuits.delete(serviceKey);
  }
  return { allowed: true, retryAfterMs: 0 };
}

export function recordCircuitSuccess(serviceKey: string): void {
  circuits.delete(serviceKey);
}

export function recordCircuitFailure(
  serviceKey: string,
  threshold = CIRCUIT_FAILURE_THRESHOLD,
  openMs = CIRCUIT_OPEN_MS,
  now = Date.now()
): void {
  const current = circuits.get(serviceKey) || { failures: 0, openedUntil: 0 };
  const nextFailures = current.failures + 1;
  circuits.set(serviceKey, {
    failures: nextFailures,
    openedUntil: nextFailures >= threshold ? now + openMs : 0,
  });
}

export function resetOutboundCircuitBreakersForTests(): void {
  circuits.clear();
}

export interface SafeOutboundFetchOptions extends RequestInit {
  timeoutMs?: number;
  allowHttp?: boolean;
  allowLocalInTest?: boolean;
  allowedHosts?: string[];
  circuitKey?: string;
  resolver?: (hostname: string) => Promise<Array<{ address: string }>>;
}

export async function safeOutboundFetch(
  rawUrl: string,
  options: SafeOutboundFetchOptions = {}
): Promise<Response> {
  const {
    timeoutMs = 10_000,
    allowHttp = false,
    allowLocalInTest = false,
    allowedHosts,
    circuitKey,
    resolver,
    ...fetchInit
  } = options;

  const parsed = await assertSafeOutboundUrl(rawUrl, {
    allowHttp,
    allowLocalInTest,
    allowedHosts,
    resolver,
  });

  const cKey = circuitKey || parsed.origin;
  const gate = checkCircuit(cKey);
  if (!gate.allowed) {
    throw new Error(`CIRCUIT_OPEN: Outbound target ${cKey} temporarily paused`);
  }

  const boundedTimeout = Math.max(500, Math.min(timeoutMs, 60_000));
  const controller = new AbortController();
  const timeoutSignal = AbortSignal.timeout(boundedTimeout);
  const signals: AbortSignal[] = [timeoutSignal];
  if (fetchInit.signal) signals.push(fetchInit.signal);
  const combinedSignal =
    typeof AbortSignal.any === "function" ? AbortSignal.any(signals) : controller.signal;

  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  if (typeof AbortSignal.any !== "function") {
    fallbackTimer = setTimeout(() => controller.abort(), boundedTimeout);
    fetchInit.signal?.addEventListener("abort", () => controller.abort(), { once: true });
  }

  try {
    const res = await fetch(parsed.toString(), {
      ...fetchInit,
      redirect: "error",
      signal: combinedSignal,
    });
    if (res.status >= 500) {
      recordCircuitFailure(cKey);
    } else {
      recordCircuitSuccess(cKey);
    }
    return res;
  } catch (err) {
    recordCircuitFailure(cKey);
    throw err;
  } finally {
    if (fallbackTimer) clearTimeout(fallbackTimer);
  }
}
