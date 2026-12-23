import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  ensureTenantDeviceColumns,
  resolveWorkspaceActivationInfo,
  updateDeviceGovernance,
} from "@/lib/devices/deviceService";

export const KIOSK_PLATFORM = "kiosk";
export const KIOSK_CONFIG_KIND = "KIOSK_CONFIG_V1";
export const DEFAULT_KIOSK_IDLE_TIMEOUT_SEC = 90;
export const MIN_KIOSK_IDLE_TIMEOUT_SEC = 30;
export const MAX_KIOSK_IDLE_TIMEOUT_SEC = 600;

export type KioskRunMode = "PAIRED_KIOSK" | "LOCKED_COUNTER_TAB";
export type KioskScreenMode = "KIOSK_GATE" | "GOODS_REGISTRATION_SCREEN";
export type KioskReloadCommandType = "CATALOG" | "PAGE";
export type KioskConnectionType = "ethernet" | "wifi" | "cellular" | "unknown";

export interface KioskDeviceHealthTelemetry {
  connectionType: KioskConnectionType;
  effectiveType?: string | null;
  batteryPct: number | null;
  batteryCharging: boolean | null;
  viewportWidth: number | null;
  viewportHeight: number | null;
  browserLabel: string | null;
  lastPingAt: string;
}

interface StoredKioskConfig {
  __kind: typeof KIOSK_CONFIG_KIND;
  mode: KioskRunMode;
  screenMode: KioskScreenMode;
  tokenHash: string;
  idleTimeoutSec: number;
  hasExitPin: boolean;
  exitPinSalt: string | null;
  exitPinHash: string | null;
  pairedAt: string;
  pairedBy: string;
  maintenanceMode: boolean;
  maintenanceReason: string | null;
  allowVisualMirror: boolean;
  allowStaffTakeover: boolean;
  allowKioskAi: boolean;
  warehouseId: string | null;
  warehouseName: string | null;
  branchName: string | null;
  reloadCommandSeq: number;
  reloadCommandType: KioskReloadCommandType | null;
  reloadCommandAt: string | null;
}

export interface PublicKioskDeviceView {
  id: string;
  deviceId: string;
  slug: string;
  label: string;
  status: "ACTIVE" | "SUSPENDED" | "REVOKED" | string;
  activityState: "ONLINE" | "IDLE" | "MAINTENANCE" | "SUSPENDED" | "REVOKED";
  mode: KioskRunMode;
  screenMode: KioskScreenMode;
  idleTimeoutSec: number;
  hasExitPin: boolean;
  maintenanceMode: boolean;
  maintenanceReason: string | null;
  allowVisualMirror: boolean;
  allowStaffTakeover: boolean;
  allowKioskAi: boolean;
  warehouseId: string | null;
  warehouseName: string | null;
  branchName: string | null;
  reloadCommandSeq: number;
  reloadCommandType: KioskReloadCommandType | null;
  reloadCommandAt: string | null;
  health?: KioskDeviceHealthTelemetry | null;
  lastSeenAt: string;
  pairedAt: string;
  pairedBy: string;
  ipAddress: string | null;
}

export interface KioskScreenSummary {
  totalScreens: number;
  activeScreens: number;
  onlineScreens: number;
  idleScreens: number;
  maintenanceCount: number;
  kioskGateCount: number;
  goodsRegistrationCount: number;
  suspendedCount: number;
  revokedCount: number;
}

export interface KioskTokenVerificationResult {
  ok: boolean;
  httpStatus: number;
  code?: "DEVICE_REVOKED" | "DEVICE_SUSPENDED" | "KIOSK_UNAUTHORIZED" | "TENANT_MISMATCH";
  error?: string;
  clearCredentials?: boolean;
  device?: PublicKioskDeviceView;
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function normalizeKioskScreenMode(raw?: unknown): KioskScreenMode {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "GOODS_REGISTRATION_SCREEN" || s === "GOODS_REGISTRATION") {
    return "GOODS_REGISTRATION_SCREEN";
  }
  return "KIOSK_GATE";
}

export function parseStoredKioskConfig(raw: string | null | undefined): StoredKioskConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredKioskConfig>;
    if (!parsed || typeof parsed !== "object" || parsed.__kind !== KIOSK_CONFIG_KIND) {
      return null;
    }
    if (!parsed.tokenHash || typeof parsed.tokenHash !== "string") return null;
    return {
      __kind: KIOSK_CONFIG_KIND,
      mode: parsed.mode === "LOCKED_COUNTER_TAB" ? "LOCKED_COUNTER_TAB" : "PAIRED_KIOSK",
      screenMode: normalizeKioskScreenMode(parsed.screenMode),
      tokenHash: parsed.tokenHash,
      idleTimeoutSec: Math.min(
        MAX_KIOSK_IDLE_TIMEOUT_SEC,
        Math.max(MIN_KIOSK_IDLE_TIMEOUT_SEC, Number(parsed.idleTimeoutSec) || DEFAULT_KIOSK_IDLE_TIMEOUT_SEC)
      ),
      hasExitPin: Boolean(parsed.hasExitPin && parsed.exitPinHash),
      exitPinSalt: parsed.exitPinSalt ? String(parsed.exitPinSalt) : null,
      exitPinHash: parsed.exitPinHash ? String(parsed.exitPinHash) : null,
      pairedAt: parsed.pairedAt ? String(parsed.pairedAt) : new Date().toISOString(),
      pairedBy: parsed.pairedBy ? String(parsed.pairedBy) : "مدير المنشأة",
      maintenanceMode: Boolean(parsed.maintenanceMode),
      maintenanceReason: parsed.maintenanceReason ? String(parsed.maintenanceReason).slice(0, 200) : null,
      allowVisualMirror: parsed.allowVisualMirror !== false,
      allowStaffTakeover: parsed.allowStaffTakeover !== false,
      allowKioskAi: parsed.allowKioskAi !== false,
      warehouseId: parsed.warehouseId ? String(parsed.warehouseId).trim() : null,
      warehouseName: parsed.warehouseName ? String(parsed.warehouseName).trim().slice(0, 120) : null,
      branchName: parsed.branchName ? String(parsed.branchName).trim().slice(0, 120) : null,
      reloadCommandSeq: Math.max(0, Math.floor(Number(parsed.reloadCommandSeq) || 0)),
      reloadCommandType:
        parsed.reloadCommandType === "PAGE"
          ? "PAGE"
          : parsed.reloadCommandType === "CATALOG"
            ? "CATALOG"
            : null,
      reloadCommandAt: parsed.reloadCommandAt ? String(parsed.reloadCommandAt) : null,
    };
  } catch {
    return null;
  }
}

const KIOSK_ONLINE_WINDOW_MS = 5 * 60_000;

export function computeKioskActivityState(
  status: string,
  lastSeenAt: Date | string,
  maintenanceMode = false
): "ONLINE" | "IDLE" | "MAINTENANCE" | "SUSPENDED" | "REVOKED" {
  if (status === "REVOKED" || status === "REJECTED") return "REVOKED";
  if (status === "SUSPENDED") return "SUSPENDED";
  if (maintenanceMode) return "MAINTENANCE";
  const lastMs =
    lastSeenAt instanceof Date ? lastSeenAt.getTime() : new Date(lastSeenAt).getTime();
  if (Number.isFinite(lastMs) && Date.now() - lastMs <= KIOSK_ONLINE_WINDOW_MS) {
    return "ONLINE";
  }
  return "IDLE";
}

function toPublicKioskView(row: {
  id: string;
  deviceId: string;
  tenantSlug: string;
  deviceLabel: string;
  status: string;
  osVersion: string;
  lastSeenAt: Date;
  ipAddress: string | null;
  createdAt: Date;
}): PublicKioskDeviceView {
  const cfg = parseStoredKioskConfig(row.osVersion);
  const maintenanceMode = Boolean(cfg?.maintenanceMode);
  return {
    id: row.id,
    deviceId: row.deviceId,
    slug: row.tenantSlug,
    label: row.deviceLabel || row.deviceId,
    status: row.status,
    activityState: computeKioskActivityState(row.status, row.lastSeenAt, maintenanceMode),
    mode: cfg?.mode || "PAIRED_KIOSK",
    screenMode: cfg?.screenMode || "KIOSK_GATE",
    idleTimeoutSec: cfg?.idleTimeoutSec ?? DEFAULT_KIOSK_IDLE_TIMEOUT_SEC,
    hasExitPin: Boolean(cfg?.hasExitPin),
    maintenanceMode,
    maintenanceReason: cfg?.maintenanceReason ?? null,
    allowVisualMirror: cfg ? cfg.allowVisualMirror : true,
    allowStaffTakeover: cfg ? cfg.allowStaffTakeover : true,
    allowKioskAi: cfg ? cfg.allowKioskAi : true,
    warehouseId: cfg?.warehouseId ?? null,
    warehouseName: cfg?.warehouseName ?? null,
    branchName: cfg?.branchName ?? null,
    reloadCommandSeq: cfg?.reloadCommandSeq ?? 0,
    reloadCommandType: cfg?.reloadCommandType ?? null,
    reloadCommandAt: cfg?.reloadCommandAt ?? null,
    lastSeenAt: row.lastSeenAt.toISOString(),
    pairedAt: cfg?.pairedAt || row.createdAt.toISOString(),
    pairedBy: cfg?.pairedBy || "مدير المنشأة",
    ipAddress: row.ipAddress ?? null,
  };
}

export function buildKioskScreenSummary(devices: PublicKioskDeviceView[]): KioskScreenSummary {
  let activeScreens = 0;
  let onlineScreens = 0;
  let idleScreens = 0;
  let maintenanceCount = 0;
  let kioskGateCount = 0;
  let goodsRegistrationCount = 0;
  let suspendedCount = 0;
  let revokedCount = 0;
  for (const d of devices) {
    if (d.status === "ACTIVE") {
      activeScreens++;
      if (d.activityState === "MAINTENANCE") maintenanceCount++;
      else if (d.activityState === "ONLINE") onlineScreens++;
      else idleScreens++;
    } else if (d.status === "SUSPENDED") suspendedCount++;
    else if (d.status === "REVOKED" || d.status === "REJECTED") revokedCount++;

    if (d.screenMode === "GOODS_REGISTRATION_SCREEN") goodsRegistrationCount++;
    else kioskGateCount++;
  }
  return {
    totalScreens: devices.length,
    activeScreens,
    onlineScreens,
    idleScreens,
    maintenanceCount,
    kioskGateCount,
    goodsRegistrationCount,
    suspendedCount,
    revokedCount,
  };
}

/**
 * Pairs a new tenant-scoped KIOSK or GOODS_REGISTRATION_SCREEN device (or locked counter tab)
 * in the existing TenantDevice registry. Supports unlimited concurrent screens per tenant.
 * Returns the one-time revocable `pairingToken` (stored ONLY as SHA-256 hash in DB).
 */
export async function pairKioskDevice(input: {
  tenantSlug?: string;
  label: string;
  mode?: KioskRunMode;
  screenMode?: KioskScreenMode;
  idleTimeoutSec?: number;
  exitPin?: string | null;
  warehouseId?: string | null;
  branchName?: string | null;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<{ device: PublicKioskDeviceView; pairingToken: string }> {
  await ensureTenantDeviceColumns();
  const ctx = resolveWorkspaceActivationInfo();
  const tenantSlug = (input.tenantSlug || ctx.tenantSlug || "default").trim().toLowerCase() || "default";
  const screenMode = normalizeKioskScreenMode(input.screenMode);
  const label =
    String(input.label || "").trim() ||
    (screenMode === "GOODS_REGISTRATION_SCREEN"
      ? "شاشة تسجيل طلبات بضاعة"
      : "شاشة بوابة العملاء الحضورية");
  const mode: KioskRunMode =
    input.mode === "LOCKED_COUNTER_TAB" ? "LOCKED_COUNTER_TAB" : "PAIRED_KIOSK";
  const idleTimeoutSec = Math.min(
    MAX_KIOSK_IDLE_TIMEOUT_SEC,
    Math.max(
      MIN_KIOSK_IDLE_TIMEOUT_SEC,
      Math.round(Number(input.idleTimeoutSec) || DEFAULT_KIOSK_IDLE_TIMEOUT_SEC)
    )
  );

  const rawPin = String(input.exitPin || "").trim();
  if (rawPin && !/^\d{4,6}$/.test(rawPin)) {
    throw new Error("INVALID_EXIT_PIN: رمز الخروج يجب أن يتكون من 4 إلى 6 أرقام.");
  }
  const exitPinSalt = rawPin ? crypto.randomBytes(12).toString("hex") : null;
  const exitPinHash = rawPin && exitPinSalt ? sha256Hex(`${exitPinSalt}:${rawPin}`) : null;

  const cleanSlug = tenantSlug.replace(/[^a-z0-9_-]/g, "").slice(0, 16) || "default";
  const prefix = screenMode === "GOODS_REGISTRATION_SCREEN" ? "gregs" : "kiosk";
  const deviceId = `${prefix}-${cleanSlug}-${crypto.randomBytes(4).toString("hex")}`;
  const pairingToken = `uksk_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = sha256Hex(pairingToken);
  const now = new Date();

  let boundWarehouseId: string | null = null;
  let boundWarehouseName: string | null = null;
  if (input.warehouseId && String(input.warehouseId).trim()) {
    const wh = await prisma.warehouse.findUnique({
      where: { id: String(input.warehouseId).trim() },
      select: { id: true, nameAr: true, isActive: true },
    });
    if (!wh || !wh.isActive) {
      throw new Error("WAREHOUSE_NOT_FOUND: المستودع المحدد غير موجود أو غير نشط.");
    }
    boundWarehouseId = wh.id;
    boundWarehouseName = wh.nameAr;
  }

  const storedCfg: StoredKioskConfig = {
    __kind: KIOSK_CONFIG_KIND,
    mode,
    screenMode,
    tokenHash,
    idleTimeoutSec,
    hasExitPin: Boolean(exitPinHash),
    exitPinSalt,
    exitPinHash,
    pairedAt: now.toISOString(),
    pairedBy: input.actor.userDisplay,
    maintenanceMode: false,
    maintenanceReason: null,
    allowVisualMirror: true,
    allowStaffTakeover: true,
    allowKioskAi: true,
    warehouseId: boundWarehouseId,
    warehouseName: boundWarehouseName,
    branchName: input.branchName ? String(input.branchName).trim().slice(0, 120) : null,
    reloadCommandSeq: 0,
    reloadCommandType: null,
    reloadCommandAt: null,
  };

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.tenantDevice.create({
      data: {
        deviceId,
        tenantSlug,
        activationKey: ctx.workspaceLicenseKey ?? null,
        platform: KIOSK_PLATFORM,
        appVersion: screenMode === "GOODS_REGISTRATION_SCREEN" ? "goods-reg-1.0" : "kiosk-1.0",
        osVersion: JSON.stringify(storedCfg),
        deviceLabel: label,
        userId: input.actor.userId ?? null,
        userDisplay: input.actor.userDisplay,
        status: "ACTIVE",
        syncMode: "AUTO",
        syncIntervalSec: 30,
        lastSeenAt: now,
      },
    });

    await appendAuditLogTx(tx, {
      userId: input.actor.userId ?? null,
      userDisplay: input.actor.userDisplay,
      userRole: input.actor.userRole,
      actionType: "KIOSK_DEVICE_PAIRED",
      entityReference: `TenantDevice:${row.deviceId}`,
      details: `[tenant:${tenantSlug}] إقران شاشة (${label}) — نوع الشاشة: ${screenMode}، النمط: ${mode}، مهلة الخمول: ${idleTimeoutSec} ثانية${storedCfg.hasExitPin ? "، محمي برمز خروج PIN" : ""}`,
    });

    return row;
  });

  return {
    device: toPublicKioskView(created),
    pairingToken,
  };
}

/**
 * Provisions multiple concurrent KIOSK / GOODS_REGISTRATION_SCREEN terminals in one action (1..10).
 * Each screen receives a unique deviceId + SHA-256-hashed revocable token and independent revocation.
 */
export async function pairMultipleKioskDevices(input: {
  tenantSlug?: string;
  count: number;
  baseLabel?: string;
  mode?: KioskRunMode;
  screenMode?: KioskScreenMode;
  idleTimeoutSec?: number;
  exitPin?: string | null;
  warehouseId?: string | null;
  branchName?: string | null;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<Array<{ device: PublicKioskDeviceView; pairingToken: string }>> {
  const safeCount = Math.min(10, Math.max(1, Math.floor(Number(input.count) || 1)));
  const screenMode = normalizeKioskScreenMode(input.screenMode);
  const existing = await listKioskDevices(input.tenantSlug);
  const existingSameMode = existing.filter(
    (d) => d.screenMode === screenMode && d.status !== "REVOKED"
  ).length;

  const cleanBase = String(input.baseLabel || "")
    .replace(/\s*#\d+\s*$/, "")
    .trim();
  const defaultBase =
    cleanBase ||
    (screenMode === "GOODS_REGISTRATION_SCREEN"
      ? "شاشة تسجيل طلبات بضاعة"
      : "شاشة بوابة العملاء");

  const results: Array<{ device: PublicKioskDeviceView; pairingToken: string }> = [];
  for (let i = 0; i < safeCount; i++) {
    const num = existingSameMode + i + 1;
    const label = safeCount === 1 && cleanBase ? cleanBase : `${defaultBase} #${num}`;
    const paired = await pairKioskDevice({
      tenantSlug: input.tenantSlug,
      label,
      mode: input.mode,
      screenMode,
      idleTimeoutSec: input.idleTimeoutSec,
      exitPin: input.exitPin,
      warehouseId: input.warehouseId ?? null,
      branchName: input.branchName ?? null,
      actor: input.actor,
    });
    results.push(paired);
  }
  return results;
}

/**
 * Lists all tenant-scoped KIOSK devices without ever exposing raw tokens or PIN hashes.
 */
export async function listKioskDevices(tenantSlugOverride?: string): Promise<PublicKioskDeviceView[]> {
  await ensureTenantDeviceColumns();
  const ctx = resolveWorkspaceActivationInfo();
  const tenantSlug = (tenantSlugOverride || ctx.tenantSlug || "default").trim().toLowerCase() || "default";

  const rows = await prisma.tenantDevice.findMany({
    where: {
      tenantSlug,
      platform: KIOSK_PLATFORM,
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });

  return rows.map(toPublicKioskView);
}

/**
 * Updates kiosk device governance (APPROVE/ACTIVE, SUSPEND, REVOKE) reusing the canonical
 * TenantDevice control plane (`updateDeviceGovernance`) + ImmutableAuditLog.
 */
export async function setKioskDeviceStatus(input: {
  deviceId: string;
  action: "APPROVE" | "SUSPEND" | "REVOKE";
  reason?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<PublicKioskDeviceView> {
  await updateDeviceGovernance({
    deviceId: input.deviceId,
    action: input.action,
    reason: input.reason,
    actor: input.actor,
  });
  const refreshed = await prisma.tenantDevice.findUniqueOrThrow({
    where: { deviceId: input.deviceId },
  });
  return toPublicKioskView(refreshed);
}

async function loadOwnedKioskDeviceForMutation(tenantSlug: string, deviceId: string) {
  await ensureTenantDeviceColumns();
  const cleanSlug = tenantSlug.trim().toLowerCase() || "default";
  const row = await prisma.tenantDevice.findUnique({ where: { deviceId: deviceId.trim() } });
  if (!row || row.platform !== KIOSK_PLATFORM) {
    throw new Error("KIOSK_DEVICE_NOT_FOUND: جهاز الكشك غير موجود.");
  }
  if (row.tenantSlug && row.tenantSlug.toLowerCase() !== cleanSlug) {
    throw new Error("FORBIDDEN_CROSS_TENANT: لا يمكن إدارة جهاز كشك تابع لمنشأة أخرى.");
  }
  const cfg = parseStoredKioskConfig(row.osVersion);
  if (!cfg) {
    throw new Error("KIOSK_DEVICE_NOT_FOUND: إعدادات جهاز الكشك غير صالحة.");
  }
  return { row, cfg, tenantSlug: cleanSlug };
}

/**
 * Triggers a one-shot remote Refresh / Reload command delivered via heartbeat/SSE.
 * Logs tamper-evident `KIOSK_DEVICE_RELOAD` in `ImmutableAuditLog`.
 */
export async function triggerKioskDeviceReload(input: {
  tenantSlug: string;
  deviceId: string;
  reloadType?: KioskReloadCommandType;
  reason?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<PublicKioskDeviceView> {
  const { row, cfg, tenantSlug } = await loadOwnedKioskDeviceForMutation(
    input.tenantSlug,
    input.deviceId
  );
  if (row.status === "REVOKED" || row.status === "REJECTED") {
    throw new Error("DEVICE_REVOKED: لا يمكن إرسال أمر تحديث لشاشة ملغاة نهائياً.");
  }
  const reloadType: KioskReloadCommandType = input.reloadType === "PAGE" ? "PAGE" : "CATALOG";
  const nowIso = new Date().toISOString();
  const nextCfg: StoredKioskConfig = {
    ...cfg,
    reloadCommandSeq: (cfg.reloadCommandSeq || 0) + 1,
    reloadCommandType: reloadType,
    reloadCommandAt: nowIso,
  };

  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.tenantDevice.update({
      where: { id: row.id },
      data: { osVersion: JSON.stringify(nextCfg) },
    });
    await appendAuditLogTx(tx, {
      userId: input.actor.userId ?? null,
      userDisplay: input.actor.userDisplay,
      userRole: input.actor.userRole,
      actionType: "KIOSK_DEVICE_RELOAD",
      entityReference: `TenantDevice:${row.deviceId}`,
      details: `[tenant:${tenantSlug}] [device:${row.deviceId}] إرسال أمر تحديث عن بُعد (${reloadType}) للشاشة (${row.deviceLabel}) — تسلسل #${nextCfg.reloadCommandSeq}${input.reason ? ` — ${input.reason}` : ""}`,
    });
    return u;
  });

  return toPublicKioskView(updated);
}

/**
 * Toggles remote Lock / Maintenance Mode on a kiosk screen without disconnecting staff visibility.
 * Logs `KIOSK_DEVICE_LOCK` or `KIOSK_DEVICE_UNLOCK` in `ImmutableAuditLog`.
 */
export async function setKioskDeviceMaintenanceMode(input: {
  tenantSlug: string;
  deviceId: string;
  maintenanceMode: boolean;
  reason?: string | null;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<PublicKioskDeviceView> {
  const { row, cfg, tenantSlug } = await loadOwnedKioskDeviceForMutation(
    input.tenantSlug,
    input.deviceId
  );
  if (row.status === "REVOKED" || row.status === "REJECTED") {
    throw new Error("DEVICE_REVOKED: لا يمكن تعديل وضع الصيانة لشاشة ملغاة نهائياً.");
  }
  const nextMaintenance = Boolean(input.maintenanceMode);
  const cleanReason = input.reason ? String(input.reason).trim().slice(0, 200) : null;
  const nextCfg: StoredKioskConfig = {
    ...cfg,
    maintenanceMode: nextMaintenance,
    maintenanceReason: nextMaintenance ? cleanReason : null,
  };

  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.tenantDevice.update({
      where: { id: row.id },
      data: { osVersion: JSON.stringify(nextCfg) },
    });
    await appendAuditLogTx(tx, {
      userId: input.actor.userId ?? null,
      userDisplay: input.actor.userDisplay,
      userRole: input.actor.userRole,
      actionType: nextMaintenance ? "KIOSK_DEVICE_LOCK" : "KIOSK_DEVICE_UNLOCK",
      entityReference: `TenantDevice:${row.deviceId}`,
      details: `[tenant:${tenantSlug}] [device:${row.deviceId}] ${
        nextMaintenance ? "تفعيل وضع الصيانة والقفل عن بُعد" : "فك قفل الصيانة وإعادة تشغيل الشاشة"
      } (${row.deviceLabel})${cleanReason ? ` — ${cleanReason}` : ""}`,
    });
    return u;
  });

  return toPublicKioskView(updated);
}

/**
 * Updates per-screen Visual Mirror, Staff Takeover, label, and idle timeout policies.
 * Logs `KIOSK_DEVICE_POLICY_UPDATE` in `ImmutableAuditLog`.
 */
export async function updateKioskDevicePolicy(input: {
  tenantSlug: string;
  deviceId: string;
  allowVisualMirror?: boolean;
  allowStaffTakeover?: boolean;
  allowKioskAi?: boolean;
  idleTimeoutSec?: number;
  label?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<PublicKioskDeviceView> {
  const { row, cfg, tenantSlug } = await loadOwnedKioskDeviceForMutation(
    input.tenantSlug,
    input.deviceId
  );
  if (row.status === "REVOKED" || row.status === "REJECTED") {
    throw new Error("DEVICE_REVOKED: لا يمكن تعديل سياسات شاشة ملغاة نهائياً.");
  }
  const nextAllowVisual =
    input.allowVisualMirror !== undefined ? Boolean(input.allowVisualMirror) : cfg.allowVisualMirror;
  const nextAllowTakeover =
    input.allowStaffTakeover !== undefined
      ? Boolean(input.allowStaffTakeover)
      : cfg.allowStaffTakeover;
  const nextAllowKioskAi =
    input.allowKioskAi !== undefined ? Boolean(input.allowKioskAi) : cfg.allowKioskAi;
  const nextIdle =
    input.idleTimeoutSec !== undefined
      ? Math.min(
          MAX_KIOSK_IDLE_TIMEOUT_SEC,
          Math.max(MIN_KIOSK_IDLE_TIMEOUT_SEC, Math.round(Number(input.idleTimeoutSec) || cfg.idleTimeoutSec))
        )
      : cfg.idleTimeoutSec;
  const nextLabel =
    input.label !== undefined && String(input.label).trim()
      ? String(input.label).trim().slice(0, 120)
      : row.deviceLabel;

  const nextCfg: StoredKioskConfig = {
    ...cfg,
    allowVisualMirror: nextAllowVisual,
    allowStaffTakeover: nextAllowTakeover,
    allowKioskAi: nextAllowKioskAi,
    idleTimeoutSec: nextIdle,
  };

  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.tenantDevice.update({
      where: { id: row.id },
      data: {
        deviceLabel: nextLabel,
        osVersion: JSON.stringify(nextCfg),
      },
    });
    await appendAuditLogTx(tx, {
      userId: input.actor.userId ?? null,
      userDisplay: input.actor.userDisplay,
      userRole: input.actor.userRole,
      actionType: "KIOSK_DEVICE_POLICY_UPDATE",
      entityReference: `TenantDevice:${row.deviceId}`,
      details: `[tenant:${tenantSlug}] [device:${row.deviceId}] تحديث سياسات الشاشة (${nextLabel}): البث المرئي=${nextAllowVisual ? "مسموح" : "معطّل"}، التحكم عن بُعد=${nextAllowTakeover ? "مسموح" : "معطّل"}، مساعد الكشك الذكي=${nextAllowKioskAi ? "مسموح" : "معطّل"}، مهلة الخمول=${nextIdle}ث`,
    });
    return u;
  });

  return toPublicKioskView(updated);
}

/**
 * Binds a kiosk screen to a specific tenant Warehouse / Branch so stock buckets and tiles default accurately.
 * Logs `KIOSK_DEVICE_WAREHOUSE_CHANGE` in `ImmutableAuditLog`.
 */
export async function bindKioskDeviceWarehouse(input: {
  tenantSlug: string;
  deviceId: string;
  warehouseId: string | null;
  branchName?: string | null;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<PublicKioskDeviceView> {
  const { row, cfg, tenantSlug } = await loadOwnedKioskDeviceForMutation(
    input.tenantSlug,
    input.deviceId
  );
  if (row.status === "REVOKED" || row.status === "REJECTED") {
    throw new Error("DEVICE_REVOKED: لا يمكن تغيير المستودع المرتبط لشاشة ملغاة نهائياً.");
  }

  let nextWarehouseId: string | null = null;
  let nextWarehouseName: string | null = null;
  if (input.warehouseId && String(input.warehouseId).trim()) {
    const wh = await prisma.warehouse.findUnique({
      where: { id: String(input.warehouseId).trim() },
      select: { id: true, nameAr: true, isActive: true },
    });
    if (!wh || !wh.isActive) {
      throw new Error("WAREHOUSE_NOT_FOUND: المستودع المحدد غير موجود أو غير نشط في هذه المنشأة.");
    }
    nextWarehouseId = wh.id;
    nextWarehouseName = wh.nameAr;
  }

  const nextBranchName =
    input.branchName !== undefined
      ? input.branchName && String(input.branchName).trim()
        ? String(input.branchName).trim().slice(0, 120)
        : null
      : cfg.branchName;

  const nextCfg: StoredKioskConfig = {
    ...cfg,
    warehouseId: nextWarehouseId,
    warehouseName: nextWarehouseName,
    branchName: nextBranchName,
  };

  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.tenantDevice.update({
      where: { id: row.id },
      data: { osVersion: JSON.stringify(nextCfg) },
    });
    await appendAuditLogTx(tx, {
      userId: input.actor.userId ?? null,
      userDisplay: input.actor.userDisplay,
      userRole: input.actor.userRole,
      actionType: "KIOSK_DEVICE_WAREHOUSE_CHANGE",
      entityReference: `TenantDevice:${row.deviceId}`,
      details: `[tenant:${tenantSlug}] [device:${row.deviceId}] ربط الشاشة (${row.deviceLabel}) بالمستودع: ${nextWarehouseName || "المستودع الافتراضي"}${nextBranchName ? ` — الفرع: ${nextBranchName}` : ""}`,
    });
    return u;
  });

  return toPublicKioskView(updated);
}

/**
 * Strictly verifies a kiosk device request using ONLY its revocable device token and tenant slug.
 * Never touches staff session cookies. Returns `403 DEVICE_REVOKED` immediately on revoked devices.
 */
export async function verifyKioskDeviceToken(input: {
  tenantSlug: string;
  deviceId: string;
  token: string;
  ipAddress?: string | null;
  touchLastSeen?: boolean;
}): Promise<KioskTokenVerificationResult> {
  await ensureTenantDeviceColumns();
  const deviceId = String(input.deviceId || "").trim();
  const token = String(input.token || "").trim();
  const tenantSlug = String(input.tenantSlug || "default").trim().toLowerCase() || "default";

  if (!deviceId || !token) {
    return {
      ok: false,
      httpStatus: 401,
      code: "KIOSK_UNAUTHORIZED",
      error: "يلزم إقران جهاز الكشك أولاً برمز تفويض صالح.",
    };
  }

  const row = await prisma.tenantDevice.findUnique({ where: { deviceId } });
  if (!row || row.platform !== KIOSK_PLATFORM) {
    return {
      ok: false,
      httpStatus: 403,
      code: "DEVICE_REVOKED",
      error: "تم إلغاء أو حذف جهاز الكشك من سجل المنشأة.",
      clearCredentials: true,
    };
  }

  if (row.tenantSlug && row.tenantSlug.toLowerCase() !== tenantSlug) {
    return {
      ok: false,
      httpStatus: 403,
      code: "TENANT_MISMATCH",
      error: "رمز جهاز الكشك غير مصرح لهذا النطاق.",
      clearCredentials: true,
    };
  }

  // Immediate revocation enforcement BEFORE any other check
  if (row.status === "REVOKED" || row.status === "REJECTED") {
    return {
      ok: false,
      httpStatus: 403,
      code: "DEVICE_REVOKED",
      error: "تم إلغاء صلاحية جهاز الكشك نهائياً من قبل الإدارة.",
      clearCredentials: true,
    };
  }

  if (row.status === "SUSPENDED") {
    return {
      ok: false,
      httpStatus: 403,
      code: "DEVICE_SUSPENDED",
      error: "تم إيقاف جهاز الكشك مؤقتاً من قبل الإدارة.",
      clearCredentials: false,
    };
  }

  const cfg = parseStoredKioskConfig(row.osVersion);
  if (!cfg || !timingSafeHexEqual(cfg.tokenHash, sha256Hex(token))) {
    return {
      ok: false,
      httpStatus: 401,
      code: "KIOSK_UNAUTHORIZED",
      error: "رمز جهاز الكشك غير صحيح أو منتهي الصلاحية.",
    };
  }

  if (input.touchLastSeen !== false) {
    const now = new Date();
    // Touch lastSeenAt cleanly (throttle to every 15s to avoid write amplification)
    if (now.getTime() - row.lastSeenAt.getTime() > 15_000) {
      await prisma.tenantDevice
        .update({
          where: { id: row.id },
          data: {
            lastSeenAt: now,
            ...(input.ipAddress ? { ipAddress: input.ipAddress } : {}),
          },
        })
        .catch(() => null);
    }
  }

  return {
    ok: true,
    httpStatus: 200,
    device: toPublicKioskView(row),
  };
}

/**
 * Verifies the optional 4-digit exit PIN for locked-tab mode without exposing hashes to the client.
 */
export async function verifyKioskExitPin(input: {
  tenantSlug: string;
  deviceId: string;
  token: string;
  pin: string;
}): Promise<{ ok: boolean; valid: boolean; error?: string; code?: string; httpStatus: number }> {
  const auth = await verifyKioskDeviceToken({
    tenantSlug: input.tenantSlug,
    deviceId: input.deviceId,
    token: input.token,
    touchLastSeen: false,
  });
  if (!auth.ok) {
    return {
      ok: false,
      valid: false,
      error: auth.error,
      code: auth.code,
      httpStatus: auth.httpStatus,
    };
  }

  const row = await prisma.tenantDevice.findUnique({ where: { deviceId: input.deviceId } });
  const cfg = parseStoredKioskConfig(row?.osVersion);
  if (!cfg || !cfg.hasExitPin || !cfg.exitPinHash || !cfg.exitPinSalt) {
    return { ok: true, valid: true, httpStatus: 200 };
  }

  const candidate = sha256Hex(`${cfg.exitPinSalt}:${String(input.pin || "").trim()}`);
  const valid = timingSafeHexEqual(cfg.exitPinHash, candidate);
  return {
    ok: true,
    valid,
    httpStatus: valid ? 200 : 403,
    ...(valid ? {} : { error: "رمز الخروج غير صحيح." }),
  };
}
