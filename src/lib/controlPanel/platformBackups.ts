import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { resolveLicenseDataDirectory } from "@/lib/licensing/verifier";

const execFileAsync = promisify(execFile);

export const PLATFORM_SNAPSHOT_RETENTION = 10;
/** Entries under `data/` that make up the platform state snapshot (no keys, no attachments, no secrets). */
export const PLATFORM_SNAPSHOT_ENTRIES = ["control-panel", "licenses", "billing", "tenants_registry.json"] as const;
const SNAPSHOT_RE = /^ty-data-\d{8}T\d{6}Z\.tar\.gz$/;

export interface SnapshotInfo {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

export interface PlatformBackupStatus {
  /** Database name only (never credentials). */
  databaseName: string | null;
  isolatedProductionDb: boolean;
  dataDirectory: string;
  snapshotsDirectory: string;
  snapshots: SnapshotInfo[];
  lastSnapshotAt: string | null;
  retention: number;
  includedEntries: string[];
  excludes: string[];
}

export function parseDatabaseName(url: string | undefined | null): string | null {
  const raw = String(url || "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (!/^postgres(ql)?:$/.test(u.protocol)) return null;
    const name = decodeURIComponent(u.pathname.replace(/^\//, ""));
    return /^[A-Za-z0-9_.-]{1,63}$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

function snapshotsDir(dataDir: string): string {
  const dir = path.join(/*turbopackIgnore: true*/ dataDir, "platform-backups");
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true, mode: 0o700 });
  return dir;
}

function listSnapshots(dir: string): SnapshotInfo[] {
  return fs
    .readdirSync(/*turbopackIgnore: true*/ dir)
    .filter((n) => SNAPSHOT_RE.test(n))
    .map((n) => {
      const st = fs.statSync(/*turbopackIgnore: true*/ path.join(dir, n));
      return { fileName: n, sizeBytes: st.size, createdAt: st.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getPlatformBackupStatus(): PlatformBackupStatus {
  const dataDir = resolveLicenseDataDirectory();
  const dir = snapshotsDir(dataDir);
  const snapshots = listSnapshots(dir);
  const databaseName = parseDatabaseName(process.env.DATABASE_URL);
  return {
    databaseName,
    isolatedProductionDb: databaseName === "trading_ye_prod",
    dataDirectory: "data/",
    snapshotsDirectory: "data/platform-backups/",
    snapshots,
    lastSnapshotAt: snapshots[0]?.createdAt ?? null,
    retention: PLATFORM_SNAPSHOT_RETENTION,
    includedEntries: PLATFORM_SNAPSHOT_ENTRIES.filter((e) => fs.existsSync(/*turbopackIgnore: true*/ path.join(dataDir, e))),
    excludes: ["billing/.secret", "payment-attachments/", "platform-backups/", "private signing keys"],
  };
}

function stamp(d = new Date()): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/** Creates a local, 0600 tar.gz snapshot of platform state under `data/platform-backups/` and prunes old ones. */
export async function createPlatformDataSnapshot(): Promise<SnapshotInfo> {
  const dataDir = resolveLicenseDataDirectory();
  const dir = snapshotsDir(dataDir);
  const entries = PLATFORM_SNAPSHOT_ENTRIES.filter((e) => fs.existsSync(/*turbopackIgnore: true*/ path.join(dataDir, e)));
  if (entries.length === 0) throw new Error("Nothing to snapshot: no platform data entries exist yet");

  const fileName = `ty-data-${stamp()}.tar.gz`;
  const target = path.join(dir, fileName);
  await execFileAsync(
    "tar",
    ["-czf", target, "--exclude=billing/.secret", "-C", dataDir, ...entries],
    { timeout: 120_000, maxBuffer: 1024 * 1024 }
  );
  // Post-write archive integrity verification
  await execFileAsync("tar", ["-tzf", target], {
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  // Optional AES-256-GCM encryption at rest when UAS_BACKUP_ENCRYPTION_KEY is configured
  const encKeyRaw = (process.env.UAS_BACKUP_ENCRYPTION_KEY || "").trim();
  let finalTarget = target;
  if (encKeyRaw.length >= 16) {
    const plain = fs.readFileSync(/*turbopackIgnore: true*/ target);
    const key = crypto.createHash("sha256").update(encKeyRaw, "utf8").digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const encBuf = Buffer.concat([Buffer.from("TYBAK_ENC_V1:", "utf8"), iv, tag, ct]);
    fs.writeFileSync(/*turbopackIgnore: true*/ target, encBuf, { mode: 0o600 });
    finalTarget = target;
  }
  fs.chmodSync(/*turbopackIgnore: true*/ finalTarget, 0o600);

  const all = listSnapshots(dir);
  for (const old of all.slice(PLATFORM_SNAPSHOT_RETENTION)) {
    try {
      fs.unlinkSync(/*turbopackIgnore: true*/ path.join(dir, old.fileName));
    } catch {
      // best-effort pruning
    }
  }
  const st = fs.statSync(/*turbopackIgnore: true*/ target);
  return { fileName, sizeBytes: st.size, createdAt: st.mtime.toISOString() };
}
