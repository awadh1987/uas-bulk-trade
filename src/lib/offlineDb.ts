"use client";

import Dexie, { type Table } from "dexie";
import type { UasBootstrapState } from "@/types/uas";

export interface OfflineMutationItem {
  id?: number;
  tenantId?: string;
  endpoint: string;
  method: "POST" | "PATCH" | "DELETE";
  payload: Record<string, unknown>;
  label: string;
  createdAt: string;
  idempotencyKey?: string;
  entityType?: string;
  entityId?: string;
  baseUpdatedAt?: string | null;
  status?: "QUEUED" | "SYNCED" | "CONFLICT_PENDING" | "FAILED";
  error?: string;
}

export interface OfflineSnapshotRow {
  key: string;
  state: UasBootstrapState;
  updatedAt: string;
}

export interface OfflineSyncMetaRow {
  key: string;
  cursor: number;
  lastSyncAt: string | null;
  lastError: string | null;
  syncMode: "AUTO" | "MANUAL";
  syncIntervalSec: number;
}

class UasOfflineDatabase extends Dexie {
  snapshots!: Table<OfflineSnapshotRow, string>;
  queue!: Table<OfflineMutationItem, number>;
  syncMeta!: Table<OfflineSyncMetaRow, string>;

  constructor() {
    super("uas_offline_db");
    this.version(1).stores({
      snapshots: "key, updatedAt",
      queue: "++id, endpoint, method, createdAt",
    });
    this.version(2).stores({
      snapshots: "key, updatedAt",
      queue: "++id, endpoint, method, createdAt, idempotencyKey, status",
      syncMeta: "key",
    });
  }
}

let dbInstance: UasOfflineDatabase | null = null;

function getDb(): UasOfflineDatabase | null {
  if (typeof window === "undefined") return null;
  if (!dbInstance) {
    dbInstance = new UasOfflineDatabase();
  }
  return dbInstance;
}

function generateOfflineKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `off-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeTenantKey(tenantId?: string | null): string {
  const clean = String(tenantId || "default").trim().toLowerCase();
  return clean || "default";
}

function snapshotKeyForTenant(tenantId?: string | null): string {
  return `${normalizeTenantKey(tenantId)}:latest`;
}

export async function saveOfflineSnapshot(
  state: UasBootstrapState,
  tenantId?: string | null
): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    const inferredTenant =
      tenantId ||
      (state as unknown as { tenant?: { slug?: string; id?: string } })?.tenant?.slug ||
      (state as unknown as { tenant?: { id?: string } })?.tenant?.id ||
      (typeof window !== "undefined" ? window.localStorage.getItem("uas_tenant_id") : null) ||
      "default";
    await db.snapshots.put({
      key: snapshotKeyForTenant(inferredTenant),
      state,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn("IndexedDB snapshot save skipped:", err);
  }
}

export async function loadOfflineSnapshot(
  tenantId?: string | null
): Promise<UasBootstrapState | null> {
  const db = getDb();
  if (!db) return null;
  try {
    const effectiveTenant =
      tenantId ||
      (typeof window !== "undefined" ? window.localStorage.getItem("uas_tenant_id") : null) ||
      "default";
    const row = await db.snapshots.get(snapshotKeyForTenant(effectiveTenant));
    return row?.state ?? null;
  } catch (err) {
    console.warn("IndexedDB snapshot load skipped:", err);
    return null;
  }
}

export async function clearTenantOfflineCaches(tenantId?: string | null): Promise<void> {
  const db = getDb();
  if (!db) return;
  const key = normalizeTenantKey(tenantId);
  try {
    await db.snapshots.delete(snapshotKeyForTenant(key));
    await db.syncMeta.delete(key);
    const rows = await db.queue.toArray();
    const toDelete = rows
      .filter((r) => normalizeTenantKey(r.tenantId) === key && typeof r.id === "number")
      .map((r) => r.id as number);
    if (toDelete.length > 0) await db.queue.bulkDelete(toDelete);
  } catch (err) {
    console.warn("IndexedDB tenant purge skipped:", err);
  }
}

export async function clearAllOfflineCaches(): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    await Promise.all([db.snapshots.clear(), db.queue.clear(), db.syncMeta.clear()]);
  } catch (err) {
    console.warn("IndexedDB full purge skipped:", err);
  }
}

export async function enqueueOfflineMutation(
  item: Omit<OfflineMutationItem, "id" | "createdAt">
): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const effectiveTenant =
    item.tenantId ||
    (typeof window !== "undefined" ? window.localStorage.getItem("uas_tenant_id") : null) ||
    "default";
  await db.queue.add({
    ...item,
    tenantId: normalizeTenantKey(effectiveTenant),
    idempotencyKey: item.idempotencyKey || generateOfflineKey(),
    status: item.status || "QUEUED",
    createdAt: new Date().toISOString(),
  });
  return db.queue.count();
}

export async function getOfflineQueue(tenantId?: string | null): Promise<OfflineMutationItem[]> {
  const db = getDb();
  if (!db) return [];
  const all = await db.queue.orderBy("id").toArray();
  if (!tenantId) return all;
  const target = normalizeTenantKey(tenantId);
  return all.filter((r) => normalizeTenantKey(r.tenantId) === target);
}

export async function getOfflineQueueCount(tenantId?: string | null): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  try {
    if (!tenantId) return await db.queue.count();
    const target = normalizeTenantKey(tenantId);
    const all = await db.queue.toArray();
    return all.filter((r) => normalizeTenantKey(r.tenantId) === target).length;
  } catch {
    return 0;
  }
}

export async function removeOfflineQueueItem(id: number): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.queue.delete(id);
}

export async function updateOfflineQueueItem(
  id: number,
  patch: Partial<OfflineMutationItem>
): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.queue.update(id, patch);
}

export async function clearOfflineQueue(): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.queue.clear();
}

export async function getSyncMeta(tenantKey = "default"): Promise<OfflineSyncMetaRow> {
  const normKey = normalizeTenantKey(tenantKey);
  const fallback: OfflineSyncMetaRow = {
    key: normKey,
    cursor: 0,
    lastSyncAt: null,
    lastError: null,
    syncMode: "AUTO",
    syncIntervalSec: 60,
  };
  const db = getDb();
  if (!db) return fallback;
  try {
    const row = await db.syncMeta.get(normKey);
    return row || fallback;
  } catch {
    return fallback;
  }
}

export async function saveSyncMeta(
  patch: Partial<Omit<OfflineSyncMetaRow, "key">>,
  tenantKey = "default"
): Promise<OfflineSyncMetaRow> {
  const normKey = normalizeTenantKey(tenantKey);
  const current = await getSyncMeta(normKey);
  const next: OfflineSyncMetaRow = {
    ...current,
    ...patch,
    key: normKey,
  };
  const db = getDb();
  if (db) {
    try {
      await db.syncMeta.put(next);
    } catch {
      // Ignore IndexedDB error
    }
  }
  return next;
}
