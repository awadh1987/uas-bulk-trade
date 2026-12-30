#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");

const PROFILE_PATH = path.join(PROJECT_ROOT, "config", "build-profiles", "trading-ye.json");
const PROFILE = JSON.parse(fs.readFileSync(PROFILE_PATH, "utf8"));

const ANDROID_SDK_DIR = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "/opt/android-sdk";
const JAVA_HOME_DIR =
  process.env.JAVA_HOME && fs.existsSync(path.join(process.env.JAVA_HOME, "bin", "java"))
    ? process.env.JAVA_HOME
    : "/usr/lib/jvm/java-21-openjdk-amd64";
const APKSIGNER_BIN = path.join(ANDROID_SDK_DIR, "build-tools", "36.0.0", "apksigner");

const CACHE_ROOT = path.join(PROJECT_ROOT, ".cache");
const RUSTUP_HOME = path.join(CACHE_ROOT, "rustup");
const CARGO_HOME = path.join(CACHE_ROOT, "cargo");
const XDG_CACHE_HOME = path.join(CACHE_ROOT, "xdg");
const GRADLE_USER_HOME = path.join(CACHE_ROOT, "gradle");

const TARGET_DOMAIN = String(PROFILE.portalDomain || "trading-ye.online");
const TARGET_APP_URL = String(PROFILE.defaultServerUrl || `https://${TARGET_DOMAIN}`);
const FLAVOR = String(PROFILE.flavor || "tradingye");

const APK_ARTIFACT = String(PROFILE.android?.artifactName || "uas-trading-ye.apk");
const APK_MIRROR = String(PROFILE.android?.mirrorArtifactName || "UAS-Mobile-Release-trading-ye.apk");
const EXE_ARTIFACT = String(PROFILE.tauri?.artifactName || "uas-trading-ye-setup.exe");
const EXE_MIRROR = String(PROFILE.tauri?.mirrorArtifactName || "UAS-Setup-Win64.exe");

const pkgJson = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
const APP_VERSION = String(pkgJson.version || "1.0.0");
const gradleSrc = fs.readFileSync(path.join(PROJECT_ROOT, "android", "app", "build.gradle"), "utf8");
const ANDROID_VERSION_CODE = Number(gradleSrc.match(/versionCode\s+(\d+)/)?.[1] || 1);

function formatDownloadBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(value >= 100 || idx === 0 ? 0 : 1) : value.toFixed(2)} ${units[idx]}`;
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(65536);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function copyAtomic(src, dest, mode = 0o644) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmpDest = `${dest}.tmp-${process.pid}`;
  fs.copyFileSync(src, tmpDest);
  fs.chmodSync(tmpDest, mode);
  fs.renameSync(tmpDest, dest);
}

function assertTool(cmd, args = ["--version"], env = process.env) {
  execFileSync(cmd, args, { stdio: "ignore", env });
}

function createSanitizedBuildEnv() {
  const env = { ...process.env };
  // Never leak server-side secrets or production DB credentials into client builds
  for (const sensitiveKey of [
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "DATABASE_URL",
    "SESSION_SECRET",
    "JWT_SECRET",
    "UAS_LICENSE_PRIVATE_KEY",
    "UAS_SESSION_SECRET",
    "UAS_CLIENT_PORTAL_SECRET",
    "UAS_WEBHOOK_SECRET",
    "TRADING_YE_GATE_TOKEN",
    "TENANT_DB_ENCRYPTION_KEY",
  ]) {
    delete env[sensitiveKey];
  }

  fs.mkdirSync(XDG_CACHE_HOME, { recursive: true });
  fs.mkdirSync(GRADLE_USER_HOME, { recursive: true });

  const pathParts = [
    path.join(CARGO_HOME, "bin"),
    path.join(JAVA_HOME_DIR, "bin"),
    env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  ];

  return {
    ...env,
    PATH: pathParts.join(":"),
    JAVA_HOME: JAVA_HOME_DIR,
    ANDROID_HOME: ANDROID_SDK_DIR,
    ANDROID_SDK_ROOT: ANDROID_SDK_DIR,
    GRADLE_USER_HOME,
    RUSTUP_HOME,
    CARGO_HOME,
    XDG_CACHE_HOME,
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_OPTIONS: env.NODE_OPTIONS || "--max-old-space-size=2048",
    CARGO_BUILD_JOBS: env.CARGO_BUILD_JOBS || "2",
    UAS_FLAVOR: FLAVOR,
    APP_DOMAIN: TARGET_DOMAIN,
    NEXT_PUBLIC_APP_DOMAIN: TARGET_DOMAIN,
    NEXT_PUBLIC_APP_URL: TARGET_APP_URL,
    NEXT_PUBLIC_API_BASE_URL: TARGET_APP_URL,
    CAPACITOR_SERVER_URL: TARGET_APP_URL,
    UAS_DEFAULT_SERVER_URL: TARGET_APP_URL,
  };
}

function ensureAndroidConfig(buildEnv) {
  const androidDir = path.join(PROJECT_ROOT, "android");
  const localPropsPath = path.join(androidDir, "local.properties");
  const desiredLocalProps = `sdk.dir=${ANDROID_SDK_DIR}\n`;
  if (!fs.existsSync(localPropsPath) || fs.readFileSync(localPropsPath, "utf8") !== desiredLocalProps) {
    fs.writeFileSync(localPropsPath, desiredLocalProps, { encoding: "utf8", mode: 0o600 });
    console.log(`[android] Wrote ${localPropsPath}`);
  }

  const keystoreDir = path.join(androidDir, "keystore");
  const keystorePath = path.join(keystoreDir, "uas-release.jks");
  const keystorePropsPath = path.join(androidDir, "keystore.properties");

  if (!fs.existsSync(keystorePath) || !fs.existsSync(keystorePropsPath)) {
    fs.mkdirSync(keystoreDir, { recursive: true, mode: 0o700 });
    const pass = crypto.randomBytes(18).toString("base64url");
    const keytoolBin = path.join(JAVA_HOME_DIR, "bin", "keytool");
    if (fs.existsSync(keystorePath)) {
      fs.unlinkSync(keystorePath);
    }
    execFileSync(
      keytoolBin,
      [
        "-genkeypair",
        "-v",
        "-storetype",
        "PKCS12",
        "-keystore",
        keystorePath,
        "-alias",
        "uas-release",
        "-keyalg",
        "RSA",
        "-keysize",
        "2048",
        "-validity",
        "3650",
        "-storepass",
        pass,
        "-keypass",
        pass,
        "-dname",
        "CN=UAS Trading-YE, OU=Mobile, O=Trading-YE, L=Sanaa, S=Sanaa, C=YE",
      ],
      { stdio: ["ignore", "pipe", "pipe"], env: buildEnv }
    );
    fs.chmodSync(keystorePath, 0o600);
    const propsBody = [
      "storeFile=../keystore/uas-release.jks",
      `storePassword=${pass}`,
      "keyAlias=uas-release",
      `keyPassword=${pass}`,
      "",
    ].join("\n");
    fs.writeFileSync(keystorePropsPath, propsBody, { encoding: "utf8", mode: 0o600 });
    console.log("[android] Generated local release keystore (permissions 0600).");
  }
}

function createIsolatedStageDir() {
  const stageDir = `/tmp/uas-tradingye-stage-${process.pid}-${Date.now()}`;
  fs.mkdirSync(stageDir, { recursive: true });

  const topFiles = [
    "package.json",
    "package-lock.json",
    "next.config.ts",
    "tsconfig.json",
    "tailwind.config.ts",
    "postcss.config.mjs",
    "capacitor.config.ts",
    "next-env.d.ts",
    ".env.example",
    "eslint.config.mjs",
  ];
  for (const f of topFiles) {
    const src = path.join(PROJECT_ROOT, f);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(stageDir, f));
    }
  }

  for (const dirName of ["config", "docs", "src", "scripts", "deploy", "infra", "android", "src-tauri"]) {
    const src = path.join(PROJECT_ROOT, dirName);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(stageDir, dirName), {
        recursive: true,
        filter: (p) => {
          const norm = p.replace(/\\/g, "/");
          return (
            !norm.endsWith("/android/app/build") &&
            !norm.includes("/android/app/build/") &&
            !norm.endsWith("/android/.gradle") &&
            !norm.includes("/android/.gradle/") &&
            !norm.endsWith("/src-tauri/target") &&
            !norm.includes("/src-tauri/target/") &&
            !norm.endsWith("/src-tauri/gen") &&
            !norm.includes("/src-tauri/gen/")
          );
        },
      });
    }
  }

  const publicSrc = path.join(PROJECT_ROOT, "public");
  if (fs.existsSync(publicSrc)) {
    fs.cpSync(publicSrc, path.join(stageDir, "public"), {
      recursive: true,
      filter: (p) => {
        const lower = p.toLowerCase();
        return !lower.endsWith(".apk") && !lower.endsWith(".exe");
      },
    });
  }

  const prismaDest = path.join(stageDir, "prisma");
  fs.mkdirSync(prismaDest, { recursive: true });
  fs.copyFileSync(path.join(PROJECT_ROOT, "prisma", "schema.prisma"), path.join(prismaDest, "schema.prisma"));
  if (fs.existsSync(path.join(PROJECT_ROOT, "prisma", "migrations"))) {
    fs.cpSync(path.join(PROJECT_ROOT, "prisma", "migrations"), path.join(prismaDest, "migrations"), {
      recursive: true,
    });
  }

  console.log(`[stage] Copying node_modules into isolated stage ${stageDir}...`);
  execFileSync("cp", ["-a", path.join(PROJECT_ROOT, "node_modules"), path.join(stageDir, "node_modules")], {
    stdio: "inherit",
  });

  return stageDir;
}

function buildAndroidApk(stageDir, buildEnv, releaseDir, downloadsDir) {
  console.log("\n=== [1/2] BUILDING CAPACITOR ANDROID RELEASE APK (tradingye) ===");
  execFileSync(process.execPath, [path.join(stageDir, "scripts", "build-capacitor.mjs")], {
    cwd: stageDir,
    env: buildEnv,
    stdio: "inherit",
  });

  // Sync generated capacitor.config.json back into workspace assets for reference
  const stageCapCfg = path.join(stageDir, "android", "app", "src", "main", "assets", "capacitor.config.json");
  const repoCapCfg = path.join(PROJECT_ROOT, "android", "app", "src", "main", "assets", "capacitor.config.json");
  if (fs.existsSync(stageCapCfg)) {
    copyAtomic(stageCapCfg, repoCapCfg, 0o644);
  }

  const gradlewPath = path.join(stageDir, "android", "gradlew");
  fs.chmodSync(gradlewPath, 0o755);
  execFileSync(gradlewPath, ["assembleTradingyeRelease", "--no-daemon"], {
    cwd: path.join(stageDir, "android"),
    env: buildEnv,
    stdio: "inherit",
  });

  const builtApkPath = path.join(
    stageDir,
    "android",
    "app",
    "build",
    "outputs",
    "apk",
    "tradingye",
    "release",
    "app-tradingye-release.apk"
  );
  if (!fs.existsSync(builtApkPath)) {
    throw new Error(`Expected tradingye release APK not found at ${builtApkPath}`);
  }

  execFileSync(APKSIGNER_BIN, ["verify", "--verbose", builtApkPath], {
    env: buildEnv,
    stdio: "inherit",
  });

  const releaseApkPath = path.join(releaseDir, APK_ARTIFACT);
  const downloadApkPath = path.join(downloadsDir, APK_ARTIFACT);
  const mirrorApkPath = path.join(downloadsDir, APK_MIRROR);

  copyAtomic(builtApkPath, releaseApkPath, 0o644);
  copyAtomic(builtApkPath, downloadApkPath, 0o644);
  copyAtomic(builtApkPath, mirrorApkPath, 0o644);

  console.log(`[android] Published signed APK -> ${releaseApkPath} (${formatDownloadBytes(fs.statSync(releaseApkPath).size)})`);
  return { releaseApkPath, downloadApkPath, mirrorApkPath };
}

function findNsisInstaller(bundleNsisDir) {
  if (!fs.existsSync(bundleNsisDir)) return null;
  const entries = fs.readdirSync(bundleNsisDir, { withFileTypes: true });
  const exe = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith(".exe"));
  return exe ? path.join(bundleNsisDir, exe.name) : null;
}

function buildTauriWindowsExe(stageDir, buildEnv, releaseDir, downloadsDir) {
  console.log("\n=== [2/2] BUILDING TAURI V2 WINDOWS X64 NSIS INSTALLER ===");
  const tauriBin = path.join(stageDir, "node_modules", ".bin", "tauri");

  execFileSync(
    tauriBin,
    ["build", "--target", "x86_64-pc-windows-gnu", "--bundles", "nsis"],
    {
      cwd: stageDir,
      env: buildEnv,
      stdio: "inherit",
    }
  );

  // Preserve Cargo.lock back in workspace
  const stageCargoLock = path.join(stageDir, "src-tauri", "Cargo.lock");
  const repoCargoLock = path.join(PROJECT_ROOT, "src-tauri", "Cargo.lock");
  if (fs.existsSync(stageCargoLock)) {
    copyAtomic(stageCargoLock, repoCargoLock, 0o644);
  }

  const targetReleaseDir = path.join(stageDir, "src-tauri", "target", "x86_64-pc-windows-gnu", "release");
  const nsisScriptPath = path.join(targetReleaseDir, "nsis", "x64", "installer.nsi");
  if (fs.existsSync(nsisScriptPath)) {
    copyAtomic(nsisScriptPath, path.join(releaseDir, "tauri-nsis-installer.nsi"), 0o644);
  }

  const builtExePath = findNsisInstaller(path.join(targetReleaseDir, "bundle", "nsis"));
  if (!builtExePath) {
    throw new Error(`Tauri NSIS installer .exe not found under ${path.join(targetReleaseDir, "bundle", "nsis")}`);
  }

  const fd = fs.openSync(builtExePath, "r");
  const magic = Buffer.alloc(2);
  fs.readSync(fd, magic, 0, 2, 0);
  fs.closeSync(fd);
  const stat = fs.statSync(builtExePath);
  if (magic.toString("ascii") !== "MZ" || stat.size < 1_000_000) {
    throw new Error(`Invalid Windows installer binary (${magic.toString("hex")}, ${stat.size} bytes)`);
  }

  const releaseExePath = path.join(releaseDir, EXE_ARTIFACT);
  const downloadExePath = path.join(downloadsDir, EXE_ARTIFACT);
  const mirrorExePath = path.join(downloadsDir, EXE_MIRROR);

  copyAtomic(builtExePath, releaseExePath, 0o644);
  copyAtomic(builtExePath, downloadExePath, 0o644);
  copyAtomic(builtExePath, mirrorExePath, 0o644);

  console.log(`[tauri-win64] Published installer -> ${releaseExePath} (${formatDownloadBytes(stat.size)})`);
  return { releaseExePath, downloadExePath, mirrorExePath };
}

function writeDownloadsManifest(downloadsDir, apkPath, exePath) {
  const updatedAt = new Date().toISOString();
  const apkStat = fs.statSync(apkPath);
  const exeStat = fs.statSync(exePath);
  const apkSha = sha256File(apkPath);
  const exeSha = sha256File(exePath);

  const manifest = {
    version: APP_VERSION,
    versionCode: ANDROID_VERSION_CODE,
    appName: PROFILE.android?.appName || "UAS Trading-YE",
    domain: TARGET_DOMAIN,
    fileName: APK_MIRROR,
    downloadUrl: `/downloads/${APK_MIRROR}`,
    sizeBytes: apkStat.size,
    sizeFormatted: formatDownloadBytes(apkStat.size),
    sha256: apkSha,
    updatedAt,
    packages: {
      android: {
        fileName: APK_MIRROR,
        downloadUrl: `/downloads/${APK_MIRROR}`,
        mirrorFileName: APK_ARTIFACT,
        mirrorDownloadUrl: `/downloads/${APK_ARTIFACT}`,
        applicationId: PROFILE.android?.applicationId,
        appName: PROFILE.android?.appName,
        defaultServerUrl: TARGET_APP_URL,
        version: APP_VERSION,
        versionCode: ANDROID_VERSION_CODE,
        sizeBytes: apkStat.size,
        sizeFormatted: formatDownloadBytes(apkStat.size),
        sha256: apkSha,
      },
      windows: {
        fileName: EXE_MIRROR,
        downloadUrl: `/downloads/${EXE_MIRROR}`,
        mirrorFileName: EXE_ARTIFACT,
        mirrorDownloadUrl: `/downloads/${EXE_ARTIFACT}`,
        identifier: PROFILE.tauri?.identifier,
        productName: PROFILE.tauri?.productName,
        defaultServerUrl: TARGET_APP_URL,
        version: APP_VERSION,
        sizeBytes: exeStat.size,
        sizeFormatted: formatDownloadBytes(exeStat.size),
        sha256: exeSha,
      },
    },
  };

  const versionJsonPath = path.join(downloadsDir, "version.json");
  fs.writeFileSync(versionJsonPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  fs.chmodSync(versionJsonPath, 0o644);
  console.log(`[manifest] Updated ${versionJsonPath}`);
}

function syncStandaloneDownloads(downloadsDir) {
  const standaloneDownloads = path.join(PROJECT_ROOT, ".next", "standalone", "public", "downloads");
  if (!fs.existsSync(path.join(PROJECT_ROOT, ".next", "standalone"))) return;
  fs.mkdirSync(standaloneDownloads, { recursive: true });
  for (const entry of fs.readdirSync(downloadsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    copyAtomic(path.join(downloadsDir, entry.name), path.join(standaloneDownloads, entry.name), 0o644);
  }
  console.log(`[sync] Synced public/downloads to ${standaloneDownloads}`);
}

async function main() {
  const buildEnv = createSanitizedBuildEnv();

  assertTool(path.join(JAVA_HOME_DIR, "bin", "java"), ["-version"], buildEnv);
  assertTool(APKSIGNER_BIN, ["--version"], buildEnv);
  assertTool("x86_64-w64-mingw32-gcc", ["--version"], buildEnv);
  assertTool("x86_64-w64-mingw32-windres", ["--version"], buildEnv);
  assertTool("makensis", ["-VERSION"], buildEnv);
  assertTool(path.join(CARGO_HOME, "bin", "cargo"), ["--version"], buildEnv);
  assertTool(path.join(CARGO_HOME, "bin", "rustc"), ["--version"], buildEnv);

  ensureAndroidConfig(buildEnv);

  const releaseDir = path.join(PROJECT_ROOT, "release");
  const downloadsDir = path.join(PROJECT_ROOT, "public", "downloads");
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.mkdirSync(downloadsDir, { recursive: true });

  const stageDir = createIsolatedStageDir();
  try {
    const apkOut = buildAndroidApk(stageDir, buildEnv, releaseDir, downloadsDir);
    const exeOut = buildTauriWindowsExe(stageDir, buildEnv, releaseDir, downloadsDir);
    writeDownloadsManifest(downloadsDir, apkOut.downloadApkPath, exeOut.downloadExePath);
    syncStandaloneDownloads(downloadsDir);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  console.log("\n[SUCCESS] Built and published trading-ye.online Capacitor APK and Tauri Windows .exe.");
}

main().catch((err) => {
  console.error("[build-trading-ye-packages] Failed:", err);
  process.exit(1);
});
