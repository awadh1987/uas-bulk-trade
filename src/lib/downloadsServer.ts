import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  FALLBACK_DOWNLOAD_PACKAGES,
  formatDownloadBytes,
  type DownloadPackageInfo,
  type PublicDownloadsResponse,
} from "./downloadsTypes";

interface VersionPackageEntry {
  fileName?: string;
  sizeBytes?: number;
  sha256?: string;
  version?: string;
}

interface VersionManifest {
  version?: string;
  versionCode?: number;
  appName?: string;
  domain?: string;
  updatedAt?: string;
  fileName?: string;
  packages?: Record<string, VersionPackageEntry | undefined>;
}

const sha256Cache = new Map<string, string>();

function computeCachedFileSha256(filePath: string, stat: fs.Stats): string {
  const key = `${filePath}:${stat.size}:${stat.mtimeMs}`;
  const hit = sha256Cache.get(key);
  if (hit) return hit;

  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(/*turbopackIgnore: true*/ filePath, "r");
  const buf = Buffer.allocUnsafe(65536);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  const digest = hash.digest("hex");
  if (sha256Cache.size > 32) sha256Cache.clear();
  sha256Cache.set(key, digest);
  return digest;
}

function resolveDownloadsDir(): string {
  const candidates = [
    path.join(/*turbopackIgnore: true*/ process.cwd(), "public", "downloads"),
    path.join(/*turbopackIgnore: true*/ process.cwd(), ".next", "standalone", "public", "downloads"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(/*turbopackIgnore: true*/ dir)) {
      return dir;
    }
  }
  return candidates[0];
}

export function getPublicDownloadsInventory(
  customDownloadsDir?: string
): PublicDownloadsResponse {
  const downloadsDir = customDownloadsDir || resolveDownloadsDir();
  let manifest: VersionManifest = {};
  const manifestPath = path.join(downloadsDir, "version.json");

  if (fs.existsSync(/*turbopackIgnore: true*/ manifestPath)) {
    try {
      manifest = JSON.parse(
        fs.readFileSync(/*turbopackIgnore: true*/ manifestPath, "utf8")
      ) as VersionManifest;
    } catch {
      manifest = {};
    }
  }

  const version = String(manifest.version || "1.0.0");
  let latestTimestamp: string | null = manifest.updatedAt || null;

  const packages: DownloadPackageInfo[] = FALLBACK_DOWNLOAD_PACKAGES.map((pkg) => {
    const primaryPath = path.join(downloadsDir, pkg.fileName);
    const mirrorPath = pkg.mirrorFileName
      ? path.join(downloadsDir, pkg.mirrorFileName)
      : "";

    let chosenPath = "";
    let resolvedFileName = pkg.fileName;
    let resolvedUrl = pkg.downloadUrl;

    if (fs.existsSync(/*turbopackIgnore: true*/ primaryPath)) {
      chosenPath = primaryPath;
    } else if (mirrorPath && fs.existsSync(/*turbopackIgnore: true*/ mirrorPath)) {
      chosenPath = mirrorPath;
      resolvedFileName = pkg.mirrorFileName!;
      resolvedUrl = pkg.mirrorDownloadUrl!;
    }

    if (!chosenPath) {
      return {
        ...pkg,
        version,
        exists: false,
        sizeBytes: 0,
        sizeFormatted: "—",
        sha256: null,
        updatedAt: null,
      };
    }

    const stat = fs.statSync(/*turbopackIgnore: true*/ chosenPath);
    const updatedIso = stat.mtime.toISOString();
    if (!latestTimestamp || updatedIso > latestTimestamp) {
      latestTimestamp = updatedIso;
    }

    const mirrorExists =
      Boolean(mirrorPath) && fs.existsSync(/*turbopackIgnore: true*/ mirrorPath);

    const manifestPkg = manifest.packages?.[pkg.platform];
    const manifestSha =
      manifestPkg &&
      typeof manifestPkg.sha256 === "string" &&
      /^[a-f0-9]{64}$/i.test(manifestPkg.sha256) &&
      (!manifestPkg.fileName || manifestPkg.fileName === resolvedFileName) &&
      typeof manifestPkg.sizeBytes === "number" &&
      manifestPkg.sizeBytes === stat.size
        ? manifestPkg.sha256.toLowerCase()
        : null;

    const sha256 =
      stat.size > 0 ? manifestSha || computeCachedFileSha256(chosenPath, stat) : null;

    return {
      ...pkg,
      fileName: resolvedFileName,
      downloadUrl: resolvedUrl,
      mirrorFileName: mirrorExists ? pkg.mirrorFileName : undefined,
      mirrorDownloadUrl: mirrorExists ? pkg.mirrorDownloadUrl : undefined,
      version: String(manifestPkg?.version || version),
      exists: stat.size > 0,
      sizeBytes: stat.size,
      sizeFormatted: formatDownloadBytes(stat.size),
      sha256,
      updatedAt: updatedIso,
    };
  });

  return {
    ok: true,
    version,
    updatedAt: latestTimestamp,
    packages,
  };
}
