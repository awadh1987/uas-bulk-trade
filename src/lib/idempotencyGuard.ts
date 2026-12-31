import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getActiveTenantId } from "@/lib/tenant/tenantContext";

export const IDEMPOTENCY_HEADER = "x-idempotency-key";
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const IN_PROGRESS_STATUS = 102;

interface InFlightEntry {
  status: number;
  bodyText: string;
  headers: Record<string, string>;
}

// In-process deduplication tracker scoped by (tenantId, method, endpoint, key) with payload hash check
const inFlightMap = new Map<string, { promise: Promise<InFlightEntry>; requestHash: string }>();

const PRUNE_INTERVAL_MS = 5 * 60 * 1000;
let lastPruneMs = 0;

async function maybePruneExpiredIdempotencyRecords(): Promise<void> {
  const nowMs = Date.now();
  if (nowMs - lastPruneMs < PRUNE_INTERVAL_MS) return;
  lastPruneMs = nowMs;
  try {
    await prisma.idempotencyRecord.deleteMany({
      where: { expiresAt: { lte: new Date(nowMs) } },
    });
  } catch {
    // Non-fatal background cleanup
  }
}

export function buildScopedIdempotencyKey(
  tenantId: string,
  method: string,
  endpoint: string,
  rawKey: string
): string {
  return crypto
    .createHash("sha256")
    .update(`${tenantId.toLowerCase()}|${method.toUpperCase()}|${endpoint}|${rawKey}`, "utf8")
    .digest("hex");
}

function buildScopedKey(tenantId: string, method: string, endpoint: string, rawKey: string): string {
  return buildScopedIdempotencyKey(tenantId, method, endpoint, rawKey);
}

function hashPayload(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (e?.code === "P2002") return true;
  const msg = String(e?.message || "").toLowerCase();
  return msg.includes("unique constraint") || msg.includes("duplicate key");
}

/**
 * Extracts the idempotency key from request headers (case-insensitive).
 */
export function extractIdempotencyKey(req: NextRequest | Request): string | null {
  const key =
    req.headers.get("x-idempotency-key") ||
    req.headers.get("X-Idempotency-Key") ||
    req.headers.get("X-IDEMPOTENCY-KEY");
  const trimmed = key ? key.trim() : null;
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

/**
 * Executes a Next.js route handler guarded by the `X-Idempotency-Key` header.
 * Scopes keys by (tenantId, method, endpoint), verifies request payload hash,
 * and atomically claims a DB lock row before execution.
 */
export async function withIdempotency(
  req: NextRequest,
  handler: (req: NextRequest) => Promise<NextResponse>,
  opts?: {
    userId?: string | null;
    required?: boolean;
    failClosed?: boolean;
  }
): Promise<NextResponse> {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return handler(req);
  }

  const key = extractIdempotencyKey(req);
  if (!key) {
    if (opts?.required) {
      return NextResponse.json(
        {
          error:
            "IDEMPOTENCY_KEY_REQUIRED: X-Idempotency-Key header is required for this financial mutation.",
        },
        { status: 400 }
      );
    }
    return handler(req);
  }

  const endpoint = req.nextUrl?.pathname || new URL(req.url, "http://localhost").pathname;
  const tenantId = getActiveTenantId();
  const scopedKey = buildScopedKey(tenantId, method, endpoint, key);

    let rawReqBody = "";
    try {
      rawReqBody = await req.clone().text();
    } catch {
      rawReqBody = "";
    }
    const requestHash = hashPayload(rawReqBody);

    // Opportunistic throttled TTL cleanup sweep (every 5 minutes)
    void maybePruneExpiredIdempotencyRecords();

    // 1. In-process concurrency lock (scoped by tenant+method+endpoint+key + requestHash)
    const existingInFlight = inFlightMap.get(scopedKey);
    if (existingInFlight) {
      if (existingInFlight.requestHash !== requestHash) {
        return new NextResponse(
          JSON.stringify({
            error: "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: Idempotency key reused with a different request payload.",
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        );
      }
      try {
        const cached = await existingInFlight.promise;
        return new NextResponse(cached.bodyText, {
          status: cached.status,
          headers: {
            ...cached.headers,
            "Content-Type": "application/json",
            "X-Idempotency-Hit": "true",
            "X-Idempotency-Key": key,
          },
        });
      } catch {
        // In-flight execution failed; fall through to DB check / fresh execution
      }
    }

    const inFlight = (async (): Promise<InFlightEntry> => {
        const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
        let claimedInDb = false;

          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              await prisma.idempotencyRecord.create({
                data: {
                  idempotencyKey: scopedKey,
                  endpoint,
                  method,
                  userId: opts?.userId ?? null,
                  requestHash,
                  statusCode: IN_PROGRESS_STATUS,
                  responseJson: "__IN_PROGRESS__",
                  expiresAt,
                },
              });
              claimedInDb = true;
              break;
            } catch (claimErr) {
              if (!isUniqueViolation(claimErr)) {
                if (opts?.failClosed) {
                  console.error("[idempotencyGuard] DB claim error (fail-closed):", claimErr);
                  return {
                    status: 503,
                    bodyText: JSON.stringify({
                      error:
                        "IDEMPOTENCY_STORE_UNAVAILABLE: Unable to verify idempotency key; please retry.",
                    }),
                    headers: { "Content-Type": "application/json" },
                  };
                }
                console.warn("[idempotencyGuard] DB claim error, proceeding with in-process lock:", claimErr);
                break;
              }
              const existing = await prisma.idempotencyRecord.findUnique({
                where: { idempotencyKey: scopedKey },
              });
              if (!existing) {
                continue;
              }
              if (existing.expiresAt <= new Date()) {
                await prisma.idempotencyRecord.deleteMany({
                  where: { idempotencyKey: scopedKey, expiresAt: { lte: new Date() } },
                });
                continue;
              }
              if (existing.requestHash && existing.requestHash !== requestHash) {
                return {
                  status: 409,
                  bodyText: JSON.stringify({
                    error: "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: Idempotency key reused with a different request payload.",
                  }),
                  headers: { "Content-Type": "application/json" },
                };
              }
              if (existing.statusCode === IN_PROGRESS_STATUS) {
                return {
                  status: 409,
                  bodyText: JSON.stringify({
                    error: "IDEMPOTENCY_REQUEST_IN_PROGRESS: A matching request is currently executing.",
                  }),
                  headers: { "Content-Type": "application/json" },
                };
              }
              return {
                status: existing.statusCode,
                bodyText: existing.responseJson,
                headers: {
                  "Content-Type": "application/json",
                  "X-Idempotency-Hit": "true",
                  "X-Idempotency-Key": key,
                },
              };
            }
          }

          let res: NextResponse;
          try {
            res = await handler(req);
          } catch (handlerErr) {
            if (claimedInDb) {
              await prisma.idempotencyRecord.deleteMany({ where: { idempotencyKey: scopedKey } }).catch(() => { });
            }
            throw handlerErr;
          }

          const status = res.status;
          let bodyText = "";
          try {
            bodyText = await res.clone().text();
          } catch {
            bodyText = JSON.stringify({ success: res.ok });
          }

          const headers: Record<string, string> = {};
          res.headers.forEach((val, k) => {
            headers[k] = val;
          });

              if (claimedInDb) {
                if (status >= 200 && status < 400) {
                  await prisma.idempotencyRecord
                    .update({
                      where: { idempotencyKey: scopedKey },
                      data: {
                        statusCode: status,
                        responseJson: bodyText,
                        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
                      },
                    })
                    .catch((dbErr) => {
                      console.warn("[idempotencyGuard] Failed to finalize idempotency record:", dbErr);
                    });
                } else {
                  await prisma.idempotencyRecord.deleteMany({ where: { idempotencyKey: scopedKey } }).catch(() => { });
                }
              }

              return { status, bodyText, headers };
            }) ();

            inFlightMap.set(scopedKey, { promise: inFlight, requestHash });

            try {
              const entry = await inFlight;
              return new NextResponse(entry.bodyText, {
                status: entry.status,
                headers: {
                  ...entry.headers,
                  "X-Idempotency-Hit": entry.headers["X-Idempotency-Hit"] || "false",
                  "X-Idempotency-Key": key,
                },
              });
            } finally {
              inFlightMap.delete(scopedKey);
            }
          }

          const inFlightFnMap = new Map<
            string,
            { promise: Promise<{ statusCode: number; data: unknown; cached: boolean }>; requestHash: string }
          >();

          /**
           * Functional wrapper for programmatic operations (e.g. within services/actions).
           */
          export async function executeWithIdempotency<T>(
            key: string | null | undefined,
            meta: {
              endpoint: string;
              method: string;
              userId?: string | null;
              payloadHash?: string | null;
            },
            fn: () => Promise<{ statusCode: number; data: T }>
          ): Promise<{ statusCode: number; data: T; cached: boolean }> {
            if (!key || !key.trim()) {
              const fresh = await fn();
              return { ...fresh, cached: false };
            }

            const cleanKey = key.trim();
            const tenantId = getActiveTenantId();
            const scopedKey = buildScopedKey(tenantId, meta.method, meta.endpoint, cleanKey);
            const reqHash = meta.payloadHash || hashPayload(`${meta.method}|${meta.endpoint}|${cleanKey}`);

            void maybePruneExpiredIdempotencyRecords();

            const existingInFlight = inFlightFnMap.get(scopedKey);
            if (existingInFlight) {
              if (existingInFlight.requestHash !== reqHash) {
                throw new Error(
                  "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: Idempotency key reused with a different request payload."
                );
              }
              try {
                const res = await existingInFlight.promise;
                return { statusCode: res.statusCode, data: res.data as T, cached: true };
              } catch {
                // failed; fall through
              }
            }

            const promise = (async () => {
              const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
              let claimed = false;

                for (let attempt = 0; attempt < 2; attempt++) {
                  try {
                        await prisma.idempotencyRecord.create({
                          data: {
                            idempotencyKey: scopedKey,
                            endpoint: meta.endpoint,
                            method: meta.method,
                            userId: meta.userId ?? null,
                            requestHash: reqHash,
                            statusCode: IN_PROGRESS_STATUS,
                            responseJson: "__IN_PROGRESS__",
                            expiresAt,
                          },
                        });
                        claimed = true;
                        break;
                      } catch(err) {
                        if (!isUniqueViolation(err)) {
                          console.warn("[executeWithIdempotency] DB claim error:", err);
                          break;
                        }
                        const existing = await prisma.idempotencyRecord.findUnique({
                          where: { idempotencyKey: scopedKey },
                        });
                        if (!existing) continue;
                        if (existing.expiresAt <= new Date()) {
                          await prisma.idempotencyRecord.deleteMany({
                            where: { idempotencyKey: scopedKey, expiresAt: { lte: new Date() } },
                          });
                          continue;
                        }
                        if (existing.requestHash && existing.requestHash !== reqHash) {
                          throw new Error(
                            "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: Idempotency key reused with a different request payload."
                          );
                        }
                        if (existing.statusCode === IN_PROGRESS_STATUS) {
                          throw new Error("IDEMPOTENCY_REQUEST_IN_PROGRESS");
                        }
                        return {
                          statusCode: existing.statusCode,
                          data: JSON.parse(existing.responseJson) as T,
                          cached: true,
                        };
                      }
                    }

    let result: { statusCode: number; data: T };
                    try {
                      result = await fn();
                    } catch (fnErr) {
                      if (claimed) {
                        await prisma.idempotencyRecord.deleteMany({ where: { idempotencyKey: scopedKey } }).catch(() => { });
                      }
                      throw fnErr;
                    }

                    if (claimed) {
                      if (result.statusCode >= 200 && result.statusCode < 400) {
                        await prisma.idempotencyRecord
                          .update({
                            where: { idempotencyKey: scopedKey },
                            data: {
                              statusCode: result.statusCode,
                              responseJson: JSON.stringify(result.data),
                              expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
                            },
                          })
                          .catch((err) => {
                            console.warn("[executeWithIdempotency] DB finalize error:", err);
                          });
                      } else {
                        await prisma.idempotencyRecord.deleteMany({ where: { idempotencyKey: scopedKey } }).catch(() => { });
                      }
                    }

                    return { ...result, cached: false };
                  }) ();

                  inFlightFnMap.set(scopedKey, { promise, requestHash: reqHash });
                  try {
                    return (await promise) as { statusCode: number; data: T; cached: boolean };
                  } finally {
                    inFlightFnMap.delete(scopedKey);
                  }
                }
