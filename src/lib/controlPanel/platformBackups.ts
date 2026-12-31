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
  sha256: string;
}

export interface DbBackupSummaryReadOnly {
  available: boolean;
  latestDumpFile: string | null;
  latestDumpAt: string | null;
  latestDumpBytes: number | null;
  noteAr: string;
  noteEn: string;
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
  dbBackupStatus: DbBackupSummaryReadOnly;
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

function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(/*turbopackIgnore: true*/ filePath));
  return hash.digest("hex");
}

function listSnapshots(dir: string): SnapshotInfo[] {
  return fs
    .readdirSync(/*turbopackIgnore: true*/ dir)
    .filter((n) => SNAPSHOT_RE.test(n))
    .map((n) => {
      const fullPath = path.join(/*turbopackIgnore: true*/ dir, n);
      const st = fs.statSync(/*turbopackIgnore: true*/ fullPath);
      return {
        fileName: n,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString(),
        sha256: computeFileSha256(fullPath),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function readScheduledDbBackupStatus(): DbBackupSummaryReadOnly {
  const baseBackupsDir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "backups");
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ baseBackupsDir)) {
      return {
        available: false,
        latestDumpFile: null,
        latestDumpAt: null,
        latestDumpBytes: null,
        noteAr: "تُدار نسخ قواعد بيانات PostgreSQL المجدولة خارج هذه اللوحة عبر النظام (read-only).",
        noteEn: "Scheduled PostgreSQL backups are managed externally by the server timer (read-only).",
      };
    }
    const candidates = fs
      .readdirSync(/*turbopackIgnore: true*/ baseBackupsDir)
      .filter((name) => /\.(sql|sql\.gz|dump|tar\.gz|bak)$/i.test(name))
      .map((name) => {
        const st = fs.statSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ baseBackupsDir, name));
        return { name, mtimeMs: st.mtimeMs, iso: st.mtime.toISOString(), size: st.size };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (candidates.length === 0) {
      return {
        available: false,
        latestDumpFile: null,
        latestDumpAt: null,
        latestDumpBytes: null,
        noteAr: "لا توجد ملفات نسخ قاعدة بيانات مرئية داخل backups/ حالياً.",
        noteEn: "No PostgreSQL backup archives detected in backups/.",
      };
    }
    const latest = candidates[0];
    return {
      available: true,
      latestDumpFile: latest.name,
      latestDumpAt: latest.iso,
      latestDumpBytes: latest.size,
      noteAr: "حالة آخر نسخة قاعدة بيانات مرئية (قراءة فقط — هذه اللوحة لا تنفذ pg_dump).",
      noteEn: "Latest detected DB backup archive (read-only — this console creates data/ config snapshots only).",
    };
  } catch {
    return {
      available: false,
      latestDumpFile: null,
      latestDumpAt: null,
      latestDumpBytes: null,
      noteAr: "تعذر قراءة حالة مجلد backups/ (قراءة فقط).",
      noteEn: "Unable to inspect backups/ directory (read-only).",
    };
  }
}

export function resolveSnapshotFilePath(fileName: string): { fileName: string; fullPath: string; sizeBytes: number; createdAt: string; sha256: string } | null {
  const clean = path.basename(String(fileName || "").trim());
  if (!SNAPSHOT_RE.test(clean)) return null;
  const dataDir = resolveLicenseDataDirectory();
  const dir = snapshotsDir(dataDir);
  const fullPath = path.join(/*turbopackIgnore: true*/ dir, clean);
  if (!fs.existsSync(/*turbopackIgnore: true*/ fullPath)) return null;
  const st = fs.statSync(/*turbopackIgnore: true*/ fullPath);
  return {
    fileName: clean,
    fullPath,
    sizeBytes: st.size,
    createdAt: st.mtime.toISOString(),
    sha256: computeFileSha256(fullPath),
  };
}

export async function verifySnapshotIntegrity(fileName: string): Promise<{
  ok: boolean;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  encrypted: boolean;
  entryCount?: number;
  error?: string;
} | null> {
  const info = resolveSnapshotFilePath(fileName);
  if (!info) return null;
  const head = fs.readFileSync(/*turbopackIgnore: true*/ info.fullPath).subarray(0, 13).toString("utf8");
  const encrypted = head === "TYBAK_ENC_V1:";
  if (encrypted) {
    return {
      ok: true,
      fileName: info.fileName,
      sha256: info.sha256,
      sizeBytes: info.sizeBytes,
      encrypted: true,
    };
  }
  try {
    const { stdout } = await execFileAsync("tar", ["-tzf", info.fullPath], {
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const entryCount = stdout.split("\n").filter(Boolean).length;
    return {
      ok: true,
      fileName: info.fileName,
      sha256: info.sha256,
      sizeBytes: info.sizeBytes,
      encrypted: false,
      entryCount,
    };
  } catch (err) {
    return {
      ok: false,
      fileName: info.fileName,
      sha256: info.sha256,
      sizeBytes: info.sizeBytes,
      encrypted: false,
      error: err instanceof Error ? err.message : "Archive verification failed",
    };
  }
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
    dbBackupStatus: readScheduledDbBackupStatus(),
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
  return { fileName, sizeBytes: st.size, createdAt: st.mtime.toISOString(), sha256: computeFileSha256(target) };
}
