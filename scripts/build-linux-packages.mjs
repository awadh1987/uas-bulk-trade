#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");

const ANDROID_SDK_DIR = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "/opt/android-sdk";
const JAVA_HOME_DIR =
  process.env.JAVA_HOME && fs.existsSync(path.join(process.env.JAVA_HOME, "bin", "java"))
    ? process.env.JAVA_HOME
    : "/usr/lib/jvm/java-21-openjdk-amd64";
const APKSIGNER_BIN = path.join(ANDROID_SDK_DIR, "build-tools", "36.0.0", "apksigner");

const TARGET_DOMAIN = "trading-ye.online";
const TARGET_APP_URL = `https://${TARGET_DOMAIN}`;
const APK_FILENAME = "UAS-Mobile-Release-trading-ye.apk";
const EXE_FILENAME = "UAS-Setup-Win64.exe";

const pkgJson = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
const APP_VERSION = String(pkgJson.version || "1.0.0");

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

function assertTool(cmd, args = ["--version"]) {
  execFileSync(cmd, args, { stdio: "ignore" });
}

function ensureAndroidConfig() {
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
        "CN=UAS Enterprise ERP, OU=Mobile, O=Trading-YE, L=Sanaa, S=Sanaa, C=YE",
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    fs.chmodSync(keystorePath, 0o600);
    // build.gradle uses file(keystoreProperties['storeFile']) relative to android/app/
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

async function ensureWin64NodeBinary() {
  const cacheDir = path.join(PROJECT_ROOT, ".cache", "win64-node");
  const nodeExePath = path.join(cacheDir, "node.exe");
  fs.mkdirSync(cacheDir, { recursive: true });

  const sumsRes = await fetch("https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt");
  if (!sumsRes.ok) {
    throw new Error(`Failed to fetch Node.js Win64 SHASUMS256.txt (HTTP ${sumsRes.status})`);
  }
  const sumsText = await sumsRes.text();
  const match = sumsText.match(/^([a-f0-9]{64})\s+win-x64\/node\.exe$/im);
  if (!match) {
    throw new Error("Could not find win-x64/node.exe hash in Node.js SHASUMS256.txt");
  }
  const expectedSha = match[1].toLowerCase();

  if (fs.existsSync(nodeExePath)) {
    const existingSha = sha256File(nodeExePath);
    if (existingSha === expectedSha) {
      console.log(`[win64] Reusing verified Win64 node.exe cache (${formatDownloadBytes(fs.statSync(nodeExePath).size)})`);
      return nodeExePath;
    }
  }

  console.log("[win64] Downloading official Windows x64 Node.js v22 runtime...");
  const binRes = await fetch("https://nodejs.org/dist/latest-v22.x/win-x64/node.exe");
  if (!binRes.ok) {
    throw new Error(`Failed to download win-x64/node.exe (HTTP ${binRes.status})`);
  }
  const arrayBuf = await binRes.arrayBuffer();
  const buf = Buffer.from(arrayBuf);
  const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
  if (actualSha !== expectedSha) {
    throw new Error(`SHA-256 mismatch for win-x64/node.exe: expected ${expectedSha}, got ${actualSha}`);
  }
  if (buf.length < 10_000_000 || buf.subarray(0, 2).toString("ascii") !== "MZ") {
    throw new Error("Downloaded win-x64/node.exe failed PE header sanity check");
  }
  const tmpPath = `${nodeExePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, nodeExePath);
  console.log(`[win64] Verified Win64 node.exe (${formatDownloadBytes(buf.length)}, sha256:${actualSha.slice(0, 12)}...)`);
  return nodeExePath;
}

function createIsolatedStageDir() {
  const stageDir = `/tmp/uas-pkg-stage-${process.pid}-${Date.now()}`;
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

  for (const dirName of ["src", "scripts", "deploy", "infra", "android"]) {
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
            !norm.includes("/android/.gradle/")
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
  if (fs.existsSync(path.join(PROJECT_ROOT, "prisma", "seed.ts"))) {
    fs.copyFileSync(path.join(PROJECT_ROOT, "prisma", "seed.ts"), path.join(prismaDest, "seed.ts"));
  }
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

function buildAndroidApk(stageDir, destApkPath) {
  console.log("\n=== [1/2] BUILDING ANDROID RELEASE APK ===");
  const androidEnv = {
    ...process.env,
    JAVA_HOME: JAVA_HOME_DIR,
    ANDROID_HOME: ANDROID_SDK_DIR,
    ANDROID_SDK_ROOT: ANDROID_SDK_DIR,
    PATH: `${path.join(JAVA_HOME_DIR, "bin")}:${process.env.PATH || ""}`,
    APP_DOMAIN: TARGET_DOMAIN,
    NEXT_PUBLIC_APP_DOMAIN: TARGET_DOMAIN,
    NEXT_PUBLIC_APP_URL: TARGET_APP_URL,
  };
  delete androidEnv.DATABASE_URL;

  execFileSync(process.execPath, [path.join(stageDir, "scripts", "build-capacitor.mjs")], {
    cwd: stageDir,
    env: androidEnv,
    stdio: "inherit",
  });

  const gradlewPath = path.join(stageDir, "android", "gradlew");
  fs.chmodSync(gradlewPath, 0o755);
  execFileSync(gradlewPath, ["assembleRelease", "--no-daemon"], {
    cwd: path.join(stageDir, "android"),
    env: androidEnv,
    stdio: "inherit",
  });

  const builtApkPath = path.join(
    stageDir,
    "android",
    "app",
    "build",
    "outputs",
    "apk",
    "release",
    "app-release.apk"
  );
  if (!fs.existsSync(builtApkPath)) {
    throw new Error(`Expected release APK not found at ${builtApkPath}`);
  }

  execFileSync(APKSIGNER_BIN, ["verify", "--verbose", builtApkPath], {
    env: androidEnv,
    stdio: "inherit",
  });

  copyAtomic(builtApkPath, destApkPath, 0o644);
  console.log(`[android] Published signed APK: ${destApkPath} (${formatDownloadBytes(fs.statSync(destApkPath).size)})`);
}

function prepareStagePrismaForWindowsSqlite(stageDir) {
  const schemaPath = path.join(stageDir, "prisma", "schema.prisma");
  let schema = fs.readFileSync(schemaPath, "utf8");
  schema = schema.replace(/provider\s*=\s*"postgresql"/, 'provider = "sqlite"');
  if (/binaryTargets\s*=/.test(schema)) {
    schema = schema.replace(/binaryTargets\s*=\s*\[[^\]]*\]/, 'binaryTargets = ["native", "windows"]');
  } else {
    schema = schema.replace(
      /(generator\s+client\s*\{[\s\S]*?provider\s*=\s*"prisma-client-js"[^\n]*)/,
      '$1\n  binaryTargets = ["native", "windows"]'
    );
  }
  fs.writeFileSync(schemaPath, schema, "utf8");

  const prismaCli = path.join(stageDir, "node_modules", "prisma", "build", "index.js");
  execFileSync(process.execPath, [prismaCli, "generate"], {
    cwd: stageDir,
    env: {
      ...process.env,
      DATABASE_URL: `file:${path.join(stageDir, "prisma", "dev.db")}`,
    },
    stdio: "inherit",
  });
}

function buildWindowsInstaller(stageDir, winNodeCachePath, destExePath) {
  console.log("\n=== [2/2] BUILDING WINDOWS X64 SELF-EXTRACTING INSTALLER ===");
  prepareStagePrismaForWindowsSqlite(stageDir);

  const winEnv = {
    ...process.env,
    DATABASE_URL: `file:${path.join(stageDir, "prisma", "dev.db")}`,
    APP_DOMAIN: TARGET_DOMAIN,
    NEXT_PUBLIC_APP_DOMAIN: TARGET_DOMAIN,
    NEXT_PUBLIC_APP_URL: TARGET_APP_URL,
  };

  execFileSync(
    process.execPath,
    [path.join(stageDir, "scripts", "build-commercial-release.mjs"), "--skip-win-compile"],
    {
      cwd: stageDir,
      env: winEnv,
      stdio: "inherit",
    }
  );

  const releaseRoot = path.join(stageDir, "release", "UAS-Commercial-Dist");
  const runtimeNodeDest = path.join(releaseRoot, "app", "runtime", "node.exe");
  copyAtomic(winNodeCachePath, runtimeNodeDest, 0o755);

  const winResObj = path.join(stageDir, "scripts", "windows", "UasLauncher.res");
  const winRcFile = path.join(stageDir, "scripts", "windows", "UasLauncher.rc");
  const winCFile = path.join(stageDir, "scripts", "windows", "UasLauncher.c");
  const uasExeDest = path.join(releaseRoot, "UAS.exe");

  execFileSync("x86_64-w64-mingw32-windres", [winRcFile, "-O", "coff", "-o", winResObj], {
    cwd: stageDir,
    stdio: "inherit",
  });
  execFileSync(
    "x86_64-w64-mingw32-gcc",
    [
      "-municode",
      "-DUNICODE",
      "-D_UNICODE",
      "-O2",
      "-Wall",
      "-Wextra",
      "-mwindows",
      "-o",
      uasExeDest,
      winCFile,
      winResObj,
      "-lwinhttp",
      "-lshell32",
      "-luser32",
    ],
    {
      cwd: stageDir,
      stdio: "inherit",
    }
  );

  const queryEngineWin = path.join(
    releaseRoot,
    "app",
    "node_modules",
    ".prisma",
    "client",
    "query_engine-windows.dll.node"
  );
  if (!fs.existsSync(queryEngineWin)) {
    throw new Error(`Missing Prisma Windows query engine in bundle: ${queryEngineWin}`);
  }

  const outInstallerStage = path.join(stageDir, EXE_FILENAME);
  const nsiPath = path.join(stageDir, "deploy", "windows", "uas-installer.nsi");
  execFileSync(
    "makensis",
    [
      "-V3",
      `-DSTAGE_RELEASE=${releaseRoot}`,
      `-DSRC_ROOT=${stageDir}`,
      `-DOUTFILE=${outInstallerStage}`,
      `-DAPP_VERSION=${APP_VERSION}`,
      nsiPath,
    ],
    {
      cwd: stageDir,
      stdio: "inherit",
    }
  );

  if (!fs.existsSync(outInstallerStage)) {
    throw new Error(`NSIS failed to produce installer at ${outInstallerStage}`);
  }
  const fd = fs.openSync(outInstallerStage, "r");
  const magic = Buffer.alloc(2);
  fs.readSync(fd, magic, 0, 2, 0);
  fs.closeSync(fd);
  const stat = fs.statSync(outInstallerStage);
  if (magic.toString("ascii") !== "MZ" || stat.size < 10_000_000) {
    throw new Error(`Invalid Windows installer binary (${magic.toString("hex")}, ${stat.size} bytes)`);
  }

  copyAtomic(outInstallerStage, destExePath, 0o644);
  console.log(`[win64] Published installer: ${destExePath} (${formatDownloadBytes(fs.statSync(destExePath).size)})`);
}

function writeDownloadsManifest(downloadsDir, apkPath, exePath) {
  const updatedAt = new Date().toISOString();
  const apkStat = fs.statSync(apkPath);
  const exeStat = fs.statSync(exePath);
  const apkSha = sha256File(apkPath);
  const exeSha = sha256File(exePath);

  const manifest = {
    version: APP_VERSION,
    versionCode: 1,
    appName: "UAS Enterprise ERP",
    domain: TARGET_DOMAIN,
    fileName: APK_FILENAME,
    downloadUrl: `/downloads/${APK_FILENAME}`,
    sizeBytes: apkStat.size,
    sizeFormatted: formatDownloadBytes(apkStat.size),
    sha256: apkSha,
    updatedAt,
    packages: {
      android: {
        fileName: APK_FILENAME,
        downloadUrl: `/downloads/${APK_FILENAME}`,
        version: APP_VERSION,
        sizeBytes: apkStat.size,
        sizeFormatted: formatDownloadBytes(apkStat.size),
        sha256: apkSha,
      },
      windows: {
        fileName: EXE_FILENAME,
        downloadUrl: `/downloads/${EXE_FILENAME}`,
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

async function main() {
  assertTool(path.join(JAVA_HOME_DIR, "bin", "java"), ["-version"]);
  assertTool(APKSIGNER_BIN, ["--version"]);
  assertTool("x86_64-w64-mingw32-gcc", ["--version"]);
  assertTool("x86_64-w64-mingw32-windres", ["--version"]);
  assertTool("makensis", ["-VERSION"]);

  ensureAndroidConfig();
  const winNodePath = await ensureWin64NodeBinary();

  const downloadsDir = path.join(PROJECT_ROOT, "public", "downloads");
  fs.mkdirSync(downloadsDir, { recursive: true });
  const destApkPath = path.join(downloadsDir, APK_FILENAME);
  const destExePath = path.join(downloadsDir, EXE_FILENAME);

  const stageDir = createIsolatedStageDir();
  try {
    buildAndroidApk(stageDir, destApkPath);
    buildWindowsInstaller(stageDir, winNodePath, destExePath);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  writeDownloadsManifest(downloadsDir, destApkPath, destExePath);
  console.log("\n[SUCCESS] Built and published trading-ye.online Android APK & Windows Win64 installer.");
}

main().catch((err) => {
  console.error("[build-linux-packages] Failed:", err);
  process.exit(1);
});
