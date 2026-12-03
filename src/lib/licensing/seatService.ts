/**
 * Shared seat-binding service — the SINGLE implementation of the company-license seat rules:
 *
 *   • at most `maxUsers` distinct ACTIVE users per license (default 7)
 *   • at most `perUserDevices.windows` / `.android` active device(s) per user (default 1 + 1)
 *     unless the caller/user is a tenant admin (`ADMIN` / tenant-confined `SUPER_ADMIN`),
 *     who may register unlimited devices & browsers
 *   • re-activating the same (userEmail, platform, hwid) refreshes `lastSeenAt` and succeeds
 *   • `WEB-*` browser placeholders refresh non-destructively without overwriting hardware HWIDs
 *   • 2nd+ hardware devices for standard users enter `PENDING_APPROVAL` for tenant-admin review
 *   • releasing/revoking a seat frees the slot
 *
 * It is storage-agnostic (SeatStore) so the exact same rules run in:
 *   - local / LAN SQLite  (Prisma `LicenseDeviceBinding`)      → prismaSeatStore.ts
 *   - the trading-ye.online cloud authority (`/api/licensing/verify-key`) → prismaSeatStore.ts
 *   - the Capacitor Android app when offline (localStorage)     → seatClient.ts
 *   - unit tests (in-memory)                                    → MemorySeatStore below
 *
 * No Node-only imports — safe for the browser / static Capacitor bundle.
 */
import type { PerUserDevices, SeatPlatform } from "./licenseSchema";
import { DEFAULT_MAX_USERS, DEFAULT_PER_USER_DEVICES } from "./licenseSchema";

export const SEAT_PLATFORMS: readonly SeatPlatform[] = ["windows", "android"] as const;

export type SeatDeviceRequestStatus = "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "REVOKED";

export interface SeatBindingRecord {
  id?: string;
  licenseId: string;
  userEmail: string;
  platform: SeatPlatform;
  hwid: string;
  deviceName: string;
  activatedAt: Date;
  lastSeenAt: Date;
  active: boolean;
}

export interface SeatDeviceRequestRecord {
  id?: string;
  licenseId: string;
  userEmail: string;
  deviceId: string;
  hwid: string;
  deviceName: string;
  platform: SeatPlatform;
  userAgent: string;
  ipAddress: string;
  requestedAt: Date;
  lastSeenAt: Date;
  status: SeatDeviceRequestStatus;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewNote?: string | null;
}

export interface SeatDeviceRequestSummary {
  id?: string;
  licenseId: string;
  userEmail: string;
  deviceId: string;
  hwid: string;
  deviceName: string;
  platform: SeatPlatform;
  userAgent: string;
  ipAddress: string;
  clientSummary: string;
  requestedAt: string;
  lastSeenAt: string;
  status: SeatDeviceRequestStatus;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote?: string | null;
}

export interface SeatStore {
  /** All rows (active and released) for a license. */
  list(licenseId: string): Promise<SeatBindingRecord[]>;
  /** Insert or update the row identified by (licenseId, userEmail, platform). */
  upsert(record: SeatBindingRecord): Promise<SeatBindingRecord>;
  /** Mark rows active/inactive. Returns the number of rows changed. */
  setActive(licenseId: string, userEmail: string, platform: SeatPlatform | "all", active: boolean): Promise<number>;
  /** Optional: list 2nd+ device approval/review records for a license. */
  listDeviceRequests?(licenseId: string): Promise<SeatDeviceRequestRecord[]>;
  /** Optional: insert or update a 2nd+ device approval/review record identified by (licenseId, userEmail, platform, hwid). */
  upsertDeviceRequest?(record: SeatDeviceRequestRecord): Promise<SeatDeviceRequestRecord>;
  /** Optional: run `fn` atomically (serializes concurrent binds). */
  transaction?<T>(fn: (store: SeatStore) => Promise<T>): Promise<T>;
}

export interface SeatPolicy {
  maxUsers: number;
  perUserDevices: PerUserDevices;
}

export interface SeatSlot {
  hwid: string;
  deviceName: string;
  activatedAt: string;
  lastSeenAt: string;
}

export interface SeatUserUsage {
  userEmail: string;
  windows: SeatSlot | null;
  android: SeatSlot | null;
}

export interface SeatUsage {
  licenseId: string;
  usedUsers: number;
  maxUsers: number;
  perUserDevices: PerUserDevices;
  windowsBound: number;
  androidBound: number;
  pendingCount?: number;
  pendingRequests?: SeatDeviceRequestSummary[];
  deviceRequests?: SeatDeviceRequestSummary[];
  users: SeatUserUsage[];
}

export type SeatErrorCode =
  | "INVALID_REQUEST"
  | "PLATFORM_NOT_ALLOWED"
  | "MAX_USERS_REACHED"
  | "DEVICE_LIMIT_REACHED"
  | "DEVICE_REJECTED"
  | "DEVICE_REVOKED";

export type SeatBindResult =
  | {
      ok: true;
      status: "CREATED" | "REFRESHED" | "REBOUND" | "PENDING_APPROVAL";
      pendingApproval?: boolean;
      binding: SeatBindingRecord;
      deviceRequest?: SeatDeviceRequestRecord;
      usage: SeatUsage;
    }
  | {
      ok: false;
      code: SeatErrorCode;
      error: string;
      usage?: SeatUsage;
    };

export interface SeatBindRequest {
  licenseId: string;
  userEmail: string;
  platform: string;
  hwid: string;
  deviceName?: string;
  userRole?: string | null;
  unlimitedDevices?: boolean;
  allowPendingApproval?: boolean;
  userAgent?: string | null;
  ipAddress?: string | null;
}

// ---------------------------------------------------------------------------
// Normalization & Role Helpers
// ---------------------------------------------------------------------------

export function normalizeUserEmail(email: string): string {
  return String(email ?? "").trim().toLowerCase();
}

export function normalizePlatform(platform: string): SeatPlatform | null {
  const p = String(platform ?? "").trim().toLowerCase();
  return p === "windows" || p === "android" ? p : null;
}

export function normalizeSeatHwid(hwid: string): string {
  return String(hwid ?? "").trim().toUpperCase();
}

export function parseBoundHwids(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of String(raw ?? "").split(",")) {
    const clean = normalizeSeatHwid(part);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function isWebPlaceholderHwid(hwid: string): boolean {
  return normalizeSeatHwid(hwid).startsWith("WEB-");
}

export function isTenantAdminSeatRole(role?: string | null): boolean {
  const norm = String(role ?? "").trim().toUpperCase();
  return norm === "ADMIN" || norm === "SUPER_ADMIN" || norm === "TENANT_ADMIN";
}

export function formatClientSummary(ipAddress?: string | null, userAgent?: string | null): string {
  const ip = String(ipAddress ?? "").trim();
  const ua = String(userAgent ?? "").trim().replace(/\s+/g, " ");
  const shortUa = ua.length > 96 ? `${ua.slice(0, 93)}...` : ua;
  if (ip && shortUa) return `${ip} • ${shortUa}`;
  return ip || shortUa || "—";
}

export function toDeviceRequestSummary(r: SeatDeviceRequestRecord): SeatDeviceRequestSummary {
  return {
    id: r.id,
    licenseId: r.licenseId,
    userEmail: r.userEmail,
    deviceId: r.deviceId || r.hwid,
    hwid: r.hwid,
    deviceName: r.deviceName,
    platform: r.platform,
    userAgent: r.userAgent,
    ipAddress: r.ipAddress,
    clientSummary: formatClientSummary(r.ipAddress, r.userAgent),
    requestedAt: r.requestedAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
    status: r.status,
    reviewedBy: r.reviewedBy,
    reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
    reviewNote: r.reviewNote ?? null,
  };
}

export function seatPolicyFromLicense(license: {
  max_users?: number;
  per_user_devices?: Partial<PerUserDevices>;
}): SeatPolicy {
  return {
    maxUsers: Number.isFinite(Number(license.max_users)) && Number(license.max_users) >= 1
      ? Number(license.max_users)
      : DEFAULT_MAX_USERS,
    perUserDevices: {
      windows: Number(license.per_user_devices?.windows ?? DEFAULT_PER_USER_DEVICES.windows),
      android: Number(license.per_user_devices?.android ?? DEFAULT_PER_USER_DEVICES.android),
    },
  };
}

const PLATFORM_LABEL: Record<SeatPlatform, { ar: string; en: string }> = {
  windows: { ar: "ويندوز", en: "Windows" },
  android: { ar: "أندرويد", en: "Android" },
};

export function seatErrorMessage(code: SeatErrorCode, ctx: { maxUsers?: number; platform?: SeatPlatform } = {}): string {
  const label = ctx.platform ? PLATFORM_LABEL[ctx.platform] : { ar: "", en: "" };
  switch (code) {
    case "MAX_USERS_REACHED":
      return `تم الوصول للحد الأقصى لعدد المستخدمين المرخّصين (${ctx.maxUsers}). يرجى إلغاء ربط مستخدم آخر أولاً. / Maximum licensed users (${ctx.maxUsers}) reached. Release another user's seat first.`;
    case "DEVICE_LIMIT_REACHED":
      return `لدى هذا المستخدم جهاز ${label.ar} مربوط بالفعل. يرجى إلغاء ربط الجهاز القديم أولاً. / This user already has a bound ${label.en} device. Release the old device first.`;
    case "DEVICE_REJECTED":
      return `تم رفض طلب تفعيل جهاز ${label.ar} هذا من قِبل مدير المنشأة. / This ${label.en} device request was rejected by the tenant administrator.`;
    case "DEVICE_REVOKED":
      return `تم إلغاء صلاحية جهاز ${label.ar} هذا من قِبل مدير المنشأة. / This ${label.en} device has been revoked by the tenant administrator.`;
    case "PLATFORM_NOT_ALLOWED":
      return `هذا الترخيص لا يتضمن أجهزة ${label.ar}. / This license does not include ${label.en} devices.`;
    default:
      return "طلب ربط الجهاز غير صالح (البريد الإلكتروني أو المنصة أو معرّف الجهاز). / Invalid seat request (email, platform or device id).";
  }
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

function toSlot(r: SeatBindingRecord): SeatSlot {
  return {
    hwid: r.hwid,
    deviceName: r.deviceName,
    activatedAt: r.activatedAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
  };
}

export function computeSeatUsage(
  licenseId: string,
  rows: SeatBindingRecord[],
  policy: SeatPolicy,
  requests: SeatDeviceRequestRecord[] = []
): SeatUsage {
  const byUser = new Map<string, SeatUserUsage>();
  let windowsBound = 0;
  let androidBound = 0;
  for (const r of rows) {
    if (!r.active) continue;
    let u = byUser.get(r.userEmail);
    if (!u) {
      u = { userEmail: r.userEmail, windows: null, android: null };
      byUser.set(r.userEmail, u);
    }
    u[r.platform] = toSlot(r);
    const boundCount = Math.max(1, parseBoundHwids(r.hwid).length);
    if (r.platform === "windows") windowsBound += boundCount;
    else androidBound += boundCount;
  }
  const users = [...byUser.values()].sort((a, b) => a.userEmail.localeCompare(b.userEmail));
  const sortedRequests = [...requests]
    .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
    .map(toDeviceRequestSummary);
  const pendingRequests = sortedRequests.filter((r) => r.status === "PENDING_APPROVAL");
  return {
    licenseId,
    usedUsers: users.length,
    maxUsers: policy.maxUsers,
    perUserDevices: policy.perUserDevices,
    windowsBound,
    androidBound,
    pendingCount: pendingRequests.length,
    pendingRequests,
    deviceRequests: sortedRequests,
    users,
  };
}

export async function getSeatUsage(store: SeatStore, licenseId: string, policy: SeatPolicy): Promise<SeatUsage> {
  const [rows, requests] = await Promise.all([
    store.list(licenseId),
    store.listDeviceRequests ? store.listDeviceRequests(licenseId) : Promise.resolve([]),
  ]);
  return computeSeatUsage(licenseId, rows, policy, requests);
}

/** Strips device identifiers / emails — safe to show to non-admin callers. */
export function summarizeSeatUsage(usage: SeatUsage): Omit<SeatUsage, "users" | "pendingRequests" | "deviceRequests"> {
  const { users: _users, pendingRequests: _pending, deviceRequests: _reqs, ...rest } = usage;
  void _users;
  void _pending;
  void _reqs;
  return rest;
}

// ---------------------------------------------------------------------------
// Bind / review / release
// ---------------------------------------------------------------------------

async function bindSeatCore(
  store: SeatStore,
  policy: SeatPolicy,
  req: SeatBindRequest,
  now: Date
): Promise<SeatBindResult> {
  const licenseId = String(req.licenseId ?? "").trim().toUpperCase();
  const userEmail = normalizeUserEmail(req.userEmail);
  const platform = normalizePlatform(req.platform);
  const hwid = normalizeSeatHwid(req.hwid);

  if (!licenseId || !userEmail || userEmail.length > 254 || !platform || !hwid) {
    return { ok: false, code: "INVALID_REQUEST", error: seatErrorMessage("INVALID_REQUEST") };
  }

  const isAdminBypass = Boolean(req.unlimitedDevices) || isTenantAdminSeatRole(req.userRole);
  const [rows, deviceRequests] = await Promise.all([
    store.list(licenseId),
    store.listDeviceRequests ? store.listDeviceRequests(licenseId) : Promise.resolve([]),
  ]);
  const usage = computeSeatUsage(licenseId, rows, policy, deviceRequests);

  const limit = policy.perUserDevices[platform];
  if (!isAdminBypass && limit < 1) {
    return {
      ok: false,
      code: "PLATFORM_NOT_ALLOWED",
      error: seatErrorMessage("PLATFORM_NOT_ALLOWED", { platform }),
      usage,
    };
  }

  const existingReq = deviceRequests.find(
    (r) => r.userEmail === userEmail && r.platform === platform && normalizeSeatHwid(r.hwid) === hwid
  );

  // Explicitly revoked or rejected device cannot silently re-bind without admin approval.
  if (existingReq?.status === "REVOKED") {
    if (store.upsertDeviceRequest) {
      await store.upsertDeviceRequest({
        ...existingReq,
        lastSeenAt: now,
        userAgent: String(req.userAgent ?? existingReq.userAgent ?? "").slice(0, 500),
        ipAddress: String(req.ipAddress ?? existingReq.ipAddress ?? "").slice(0, 120),
      });
    }
    return {
      ok: false,
      code: "DEVICE_REVOKED",
      error: seatErrorMessage("DEVICE_REVOKED", { platform }),
      usage,
    };
  }
  if (!isAdminBypass && existingReq?.status === "REJECTED") {
    if (store.upsertDeviceRequest) {
      await store.upsertDeviceRequest({
        ...existingReq,
        lastSeenAt: now,
        userAgent: String(req.userAgent ?? existingReq.userAgent ?? "").slice(0, 500),
        ipAddress: String(req.ipAddress ?? existingReq.ipAddress ?? "").slice(0, 120),
      });
    }
    return {
      ok: false,
      code: "DEVICE_REJECTED",
      error: seatErrorMessage("DEVICE_REJECTED", { platform }),
      usage,
    };
  }

  const userRows = rows.filter((r) => r.userEmail === userEmail);
  const sameSlot = userRows.find((r) => r.platform === platform);
  const userIsActive = userRows.some((r) => r.active);
  const boundHwids = sameSlot && sameSlot.active ? parseBoundHwids(sameSlot.hwid) : [];

  // 1) Exact (user, platform, hwid) already active → refresh and succeed.
  if (sameSlot && sameSlot.active && boundHwids.includes(hwid)) {
    const updated = await store.upsert({
      ...sameSlot,
      deviceName: req.deviceName?.trim() || sameSlot.deviceName,
      lastSeenAt: now,
    });
    if (existingReq && existingReq.status === "APPROVED" && store.upsertDeviceRequest) {
      await store.upsertDeviceRequest({
        ...existingReq,
        deviceName: req.deviceName?.trim() || existingReq.deviceName,
        userAgent: String(req.userAgent ?? existingReq.userAgent ?? "").slice(0, 500),
        ipAddress: String(req.ipAddress ?? existingReq.ipAddress ?? "").slice(0, 120),
        lastSeenAt: now,
      });
    }
    return { ok: true, status: "REFRESHED", binding: updated, usage: await getSeatUsage(store, licenseId, policy) };
  }

  // 2) Web browser placeholder on an already-active slot → refresh without overwriting hardware HWID.
  if (sameSlot && sameSlot.active && isWebPlaceholderHwid(hwid)) {
    const updated = await store.upsert({
      ...sameSlot,
      deviceName: sameSlot.deviceName || req.deviceName?.trim() || "Web Browser",
      lastSeenAt: now,
    });
    return { ok: true, status: "REFRESHED", binding: updated, usage: await getSeatUsage(store, licenseId, policy) };
  }

  // 3) Real hardware device upgrading a web-only placeholder slot → replace placeholder cleanly.
  if (
    sameSlot &&
    sameSlot.active &&
    !isWebPlaceholderHwid(hwid) &&
    boundHwids.length > 0 &&
    boundHwids.every(isWebPlaceholderHwid)
  ) {
    const updated = await store.upsert({
      ...sameSlot,
      hwid,
      deviceName: req.deviceName?.trim() || sameSlot.deviceName,
      activatedAt: now,
      lastSeenAt: now,
    });
    return { ok: true, status: "REBOUND", binding: updated, usage: await getSeatUsage(store, licenseId, policy) };
  }

  // 4) Tenant admin unlimited devices OR multi-device per-user allowance → bind additional hardware HWID immediately.
  const hardwareHwids = boundHwids.filter((x) => !isWebPlaceholderHwid(x));
  if (sameSlot && sameSlot.active && (isAdminBypass || hardwareHwids.length < limit)) {
    const nextHwids = [...hardwareHwids];
    if (!nextHwids.includes(hwid)) nextHwids.push(hwid);
    const updated = await store.upsert({
      ...sameSlot,
      hwid: nextHwids.join(","),
      deviceName: req.deviceName?.trim() || sameSlot.deviceName,
      lastSeenAt: now,
    });
    return { ok: true, status: "CREATED", binding: updated, usage: await getSeatUsage(store, licenseId, policy) };
  }

  // 5) Standard user already holds active hardware device(s) on this platform → queue PENDING_APPROVAL instead of hard 409.
  if (sameSlot && sameSlot.active) {
    if (store.upsertDeviceRequest && req.allowPendingApproval !== false) {
      const pendingRecord = await store.upsertDeviceRequest({
        id: existingReq?.id,
        licenseId,
        userEmail,
        deviceId: hwid,
        hwid,
        deviceName:
          req.deviceName?.trim() ||
          existingReq?.deviceName ||
          `${PLATFORM_LABEL[platform].en} Device`,
        platform,
        userAgent: String(req.userAgent ?? existingReq?.userAgent ?? "").slice(0, 500),
        ipAddress: String(req.ipAddress ?? existingReq?.ipAddress ?? "").slice(0, 120),
        requestedAt: existingReq?.status === "PENDING_APPROVAL" ? existingReq.requestedAt : now,
        lastSeenAt: now,
        status: "PENDING_APPROVAL",
        reviewedBy: null,
        reviewedAt: null,
        reviewNote: null,
      });
      return {
        ok: true,
        status: "PENDING_APPROVAL",
        pendingApproval: true,
        binding: sameSlot,
        deviceRequest: pendingRecord,
        usage: await getSeatUsage(store, licenseId, policy),
      };
    }

    return {
      ok: false,
      code: "DEVICE_LIMIT_REACHED",
      error: seatErrorMessage("DEVICE_LIMIT_REACHED", { platform }),
      usage,
    };
  }

  // 6) A brand-new active standard user must fit under max_users.
  if (!isAdminBypass && !userIsActive && usage.usedUsers >= policy.maxUsers) {
    return {
      ok: false,
      code: "MAX_USERS_REACHED",
      error: seatErrorMessage("MAX_USERS_REACHED", { maxUsers: policy.maxUsers }),
      usage,
    };
  }

  // 7) Auto-bind 1st device on this platform (or re-activate a previously released slot).
  const record: SeatBindingRecord = {
    id: sameSlot?.id,
    licenseId,
    userEmail,
    platform,
    hwid,
    deviceName: req.deviceName?.trim() || sameSlot?.deviceName || "",
    activatedAt: now,
    lastSeenAt: now,
    active: true,
  };
  const saved = await store.upsert(record);
  return {
    ok: true,
    status: sameSlot ? "REBOUND" : "CREATED",
    binding: saved,
    usage: await getSeatUsage(store, licenseId, policy),
  };
}

export async function bindSeat(
  store: SeatStore,
  policy: SeatPolicy,
  req: SeatBindRequest,
  now: Date = new Date()
): Promise<SeatBindResult> {
  if (store.transaction) {
    return store.transaction((tx) => bindSeatCore(tx, policy, req, now));
  }
  return bindSeatCore(store, policy, req, now);
}

export type SeatDeviceReviewAction = "APPROVE" | "REJECT" | "REVOKE";

export interface SeatDeviceReviewInput {
  licenseId: string;
  userEmail: string;
  platform: string;
  deviceId: string;
  deviceName?: string;
  action: SeatDeviceReviewAction;
  reviewedBy: string;
  reviewNote?: string | null;
}

export interface SeatDeviceReviewResult {
  ok: true;
  action: SeatDeviceReviewAction;
  deviceRequest: SeatDeviceRequestRecord;
  binding: SeatBindingRecord | null;
  usage: SeatUsage;
}

async function reviewSeatDeviceCore(
  store: SeatStore,
  policy: SeatPolicy,
  input: SeatDeviceReviewInput,
  now: Date
): Promise<SeatDeviceReviewResult> {
  const licenseId = String(input.licenseId ?? "").trim().toUpperCase();
  const userEmail = normalizeUserEmail(input.userEmail);
  const platform = normalizePlatform(input.platform);
  const hwid = normalizeSeatHwid(input.deviceId);
  const reviewedBy = String(input.reviewedBy ?? "").trim() || "Tenant Admin";

  if (!licenseId || !userEmail || !platform || !hwid) {
    throw new Error("INVALID_REQUEST");
  }

  const [rows, reqs] = await Promise.all([
    store.list(licenseId),
    store.listDeviceRequests ? store.listDeviceRequests(licenseId) : Promise.resolve([]),
  ]);
  const sameSlot = rows.find((r) => r.userEmail === userEmail && r.platform === platform);
  const existingReq = reqs.find(
    (r) => r.userEmail === userEmail && r.platform === platform && normalizeSeatHwid(r.hwid) === hwid
  );

  const nextStatus: SeatDeviceRequestStatus =
    input.action === "APPROVE" ? "APPROVED" : input.action === "REJECT" ? "REJECTED" : "REVOKED";

  let binding: SeatBindingRecord | null = sameSlot ? { ...sameSlot } : null;

  if (input.action === "APPROVE") {
    const existingHwids =
      sameSlot && sameSlot.active
        ? parseBoundHwids(sameSlot.hwid).filter((x) => !isWebPlaceholderHwid(x))
        : [];
    if (!existingHwids.includes(hwid)) {
      existingHwids.push(hwid);
    }
    binding = await store.upsert({
      id: sameSlot?.id,
      licenseId,
      userEmail,
      platform,
      hwid: existingHwids.join(","),
      deviceName:
        input.deviceName?.trim() ||
        existingReq?.deviceName ||
        sameSlot?.deviceName ||
        `${PLATFORM_LABEL[platform].en} Device`,
      activatedAt: sameSlot?.activatedAt ?? now,
      lastSeenAt: now,
      active: true,
    });
  } else if (sameSlot && sameSlot.active) {
    const currentHwids = parseBoundHwids(sameSlot.hwid);
    if (currentHwids.includes(hwid)) {
      const remaining = currentHwids.filter((x) => x !== hwid);
      if (remaining.length > 0) {
        binding = await store.upsert({
          ...sameSlot,
          hwid: remaining.join(","),
          lastSeenAt: now,
          active: true,
        });
      } else {
        binding = await store.upsert({
          ...sameSlot,
          lastSeenAt: now,
          active: false,
        });
      }
    }
  }

  const reqPayload: SeatDeviceRequestRecord = {
    id: existingReq?.id,
    licenseId,
    userEmail,
    deviceId: hwid,
    hwid,
    deviceName:
      input.deviceName?.trim() ||
      existingReq?.deviceName ||
      sameSlot?.deviceName ||
      `${PLATFORM_LABEL[platform].en} Device`,
    platform,
    userAgent: existingReq?.userAgent ?? "",
    ipAddress: existingReq?.ipAddress ?? "",
    requestedAt: existingReq?.requestedAt ?? now,
    lastSeenAt: input.action === "APPROVE" ? now : existingReq?.lastSeenAt ?? now,
    status: nextStatus,
    reviewedBy,
    reviewedAt: now,
    reviewNote: input.reviewNote ?? null,
  };

  const deviceRequest = store.upsertDeviceRequest
    ? await store.upsertDeviceRequest(reqPayload)
    : reqPayload;

  return {
    ok: true,
    action: input.action,
    deviceRequest,
    binding,
    usage: await getSeatUsage(store, licenseId, policy),
  };
}

export async function reviewSeatDevice(
  store: SeatStore,
  policy: SeatPolicy,
  input: SeatDeviceReviewInput,
  now: Date = new Date()
): Promise<SeatDeviceReviewResult> {
  if (store.transaction) {
    return store.transaction((tx) => reviewSeatDeviceCore(tx, policy, input, now));
  }
  return reviewSeatDeviceCore(store, policy, input, now);
}

export interface SeatReleaseResult {
  released: number;
  usage: SeatUsage;
}

/** Frees one platform slot of a user (or both with platform "all"). Idempotent. */
export async function releaseSeat(
  store: SeatStore,
  policy: SeatPolicy,
  licenseId: string,
  userEmail: string,
  platform: SeatPlatform | "all" = "all"
): Promise<SeatReleaseResult> {
  const id = String(licenseId ?? "").trim().toUpperCase();
  const email = normalizeUserEmail(userEmail);
  const released = await store.setActive(id, email, platform, false);
  return { released, usage: await getSeatUsage(store, id, policy) };
}

// ---------------------------------------------------------------------------
// In-memory store (unit tests / reference implementation)
// ---------------------------------------------------------------------------

export class MemorySeatStore implements SeatStore {
  protected rows = new Map<string, SeatBindingRecord>();
  protected requests = new Map<string, SeatDeviceRequestRecord>();
  private chain: Promise<unknown> = Promise.resolve();

  private key(r: { licenseId: string; userEmail: string; platform: string }): string {
    return `${r.licenseId}|${r.userEmail}|${r.platform}`;
  }

  private reqKey(r: { licenseId: string; userEmail: string; platform: string; hwid: string }): string {
    return `${r.licenseId}|${r.userEmail}|${r.platform}|${normalizeSeatHwid(r.hwid)}`;
  }

  async list(licenseId: string): Promise<SeatBindingRecord[]> {
    return [...this.rows.values()].filter((r) => r.licenseId === licenseId).map((r) => ({ ...r }));
  }

  async upsert(record: SeatBindingRecord): Promise<SeatBindingRecord> {
    const saved = { ...record, id: record.id ?? `mem-${this.rows.size + 1}-${Math.random().toString(36).slice(2, 8)}` };
    this.rows.set(this.key(saved), saved);
    return { ...saved };
  }

  async setActive(licenseId: string, userEmail: string, platform: SeatPlatform | "all", active: boolean): Promise<number> {
    let n = 0;
    for (const r of this.rows.values()) {
      if (r.licenseId !== licenseId || r.userEmail !== userEmail) continue;
      if (platform !== "all" && r.platform !== platform) continue;
      if (r.active !== active) {
        r.active = active;
        n++;
      }
    }
    return n;
  }

  async listDeviceRequests(licenseId: string): Promise<SeatDeviceRequestRecord[]> {
    return [...this.requests.values()]
      .filter((r) => r.licenseId === licenseId)
      .map((r) => ({ ...r }));
  }

  async upsertDeviceRequest(record: SeatDeviceRequestRecord): Promise<SeatDeviceRequestRecord> {
    const hwid = normalizeSeatHwid(record.hwid || record.deviceId);
    const saved: SeatDeviceRequestRecord = {
      ...record,
      hwid,
      deviceId: normalizeSeatHwid(record.deviceId || hwid),
      id: record.id ?? `mem-req-${this.requests.size + 1}-${Math.random().toString(36).slice(2, 8)}`,
    };
    this.requests.set(this.reqKey(saved), saved);
    return { ...saved };
  }

  /** Serializes concurrent binds so the quota cannot be raced. */
  transaction<T>(fn: (store: SeatStore) => Promise<T>): Promise<T> {
    const run = this.chain.then(() => fn(this));
    this.chain = run.catch(() => undefined);
    return run;
  }

  snapshot(): SeatBindingRecord[] {
    return [...this.rows.values()].map((r) => ({ ...r }));
  }

  snapshotRequests(): SeatDeviceRequestRecord[] {
    return [...this.requests.values()].map((r) => ({ ...r }));
  }
}
