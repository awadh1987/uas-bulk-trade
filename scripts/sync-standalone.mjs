import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const nextDir = path.join(rootDir, ".next");
const standaloneDir = path.join(nextDir, "standalone");

if (!fs.existsSync(standaloneDir)) {
  console.error("[sync-standalone] Missing .next/standalone directory. Run `next build` first.");
  process.exit(1);
}

function copyDirClean(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function mergeMissingFiles(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: false, errorOnExist: false });
}

// Preserve any runtime-uploaded assets and runtime governance/billing/license state inside standalone/data before syncing rootDir/data -> standalone/data
const PERSISTENT_DATA_SUBDIRS = [
  "branding",
  "item-images",
  "uploads",
  "vision-archive",
  "copilot-memory",
  "thread-attachments",
  "portal-thread-attachments",
  "billing",
  "licenses",
  "control-panel",
  "backups",
  "tenants",
];

for (const persistentSubdir of PERSISTENT_DATA_SUBDIRS) {
  mergeMissingFiles(
    path.join(standaloneDir, "data", persistentSubdir),
    path.join(rootDir, "data", persistentSubdir)
  );
  fs.mkdirSync(path.join(rootDir, "data", persistentSubdir), { recursive: true });
}

copyDirClean(path.join(nextDir, "static"), path.join(standaloneDir, ".next", "static"));
copyDirClean(path.join(rootDir, "public"), path.join(standaloneDir, "public"));
copyDirClean(path.join(rootDir, "data"), path.join(standaloneDir, "data"));
for (const persistentSubdir of PERSISTENT_DATA_SUBDIRS) {
  fs.mkdirSync(path.join(standaloneDir, "data", persistentSubdir), { recursive: true });
}

for (const fileName of [".env.production", "tenants_registry.json"]) {
  const srcFile = path.join(rootDir, fileName);
  if (fs.existsSync(srcFile)) {
    fs.copyFileSync(srcFile, path.join(standaloneDir, fileName));
  }
}

const sqliteSrc = path.join(rootDir, "prisma", "dev.db");
if (fs.existsSync(sqliteSrc)) {
  fs.mkdirSync(path.join(standaloneDir, "prisma"), { recursive: true });
  fs.copyFileSync(sqliteSrc, path.join(standaloneDir, "prisma", "dev.db"));
}

const schemaSrc = path.join(rootDir, "prisma", "schema.prisma");
if (fs.existsSync(schemaSrc)) {
  fs.mkdirSync(path.join(standaloneDir, "prisma"), { recursive: true });
  fs.copyFileSync(schemaSrc, path.join(standaloneDir, "prisma", "schema.prisma"));
}
copyDirClean(path.join(rootDir, "prisma", "migrations"), path.join(standaloneDir, "prisma", "migrations"));
copyDirClean(path.join(rootDir, "node_modules", ".prisma"), path.join(standaloneDir, "node_modules", ".prisma"));

// Verify all binaries and manifest in public/downloads/ were preserved cleanly in standalone
const pubDownloads = path.join(rootDir, "public", "downloads");
const outDownloads = path.join(standaloneDir, "public", "downloads");
if (fs.existsSync(pubDownloads)) {
  fs.mkdirSync(outDownloads, { recursive: true });
  const entries = fs.readdirSync(pubDownloads, { withFileTypes: true }).filter((e) => e.isFile());
  for (const entry of entries) {
    const src = path.join(pubDownloads, entry.name);
    const dst = path.join(outDownloads, entry.name);
    const srcStat = fs.statSync(src);
    if (!fs.existsSync(dst) || fs.statSync(dst).size !== srcStat.size) {
      fs.copyFileSync(src, dst);
    }
    fs.chmodSync(dst, 0o644);
    console.log(`[sync-standalone] Verified download asset: ${entry.name} (${srcStat.size} bytes)`);
  }
}

// Verify critical static root icons exist cleanly in standalone/public
for (const iconName of [
  "favicon-32x32.png",
  "favicon-16x16.png",
  "favicon.ico",
  "apple-touch-icon.png",
  "uas-logo.png",
]) {
  const srcIcon = path.join(rootDir, "public", iconName);
  const dstIcon = path.join(standaloneDir, "public", iconName);
  if (!fs.existsSync(srcIcon)) {
    console.warn(`[sync-standalone] Missing source public icon: ${iconName}`);
    continue;
  }
  const srcStat = fs.statSync(srcIcon);
  if (srcStat.size <= 0) {
    console.error(`[sync-standalone] Invalid empty source icon: ${iconName}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(dstIcon), { recursive: true });
  if (!fs.existsSync(dstIcon) || fs.statSync(dstIcon).size !== srcStat.size) {
    fs.copyFileSync(srcIcon, dstIcon);
  }
  fs.chmodSync(dstIcon, 0o644);
  console.log(`[sync-standalone] Verified icon asset: ${iconName} (${srcStat.size} bytes)`);
}

// Verify tenant Open Graph social cards and square icons exist cleanly in standalone/public/og/
const pubOgDir = path.join(rootDir, "public", "og");
const outOgDir = path.join(standaloneDir, "public", "og");
if (fs.existsSync(pubOgDir)) {
  const tenantDirs = fs.readdirSync(pubOgDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const tDir of tenantDirs) {
    const srcTDir = path.join(pubOgDir, tDir.name);
    const dstTDir = path.join(outOgDir, tDir.name);
    fs.mkdirSync(dstTDir, { recursive: true });
    for (const file of fs.readdirSync(srcTDir)) {
      const src = path.join(srcTDir, file);
      const dst = path.join(dstTDir, file);
      if (!fs.statSync(src).isFile()) continue;
      const srcStat = fs.statSync(src);
      if (!fs.existsSync(dst) || fs.statSync(dst).size !== srcStat.size) {
        fs.copyFileSync(src, dst);
      }
      fs.chmodSync(dst, 0o644);
      console.log(`[sync-standalone] Verified OG asset: og/${tDir.name}/${file} (${srcStat.size} bytes)`);
    }
  }
}

console.log("[sync-standalone] Standalone sync completed successfully.");
