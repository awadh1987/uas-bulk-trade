import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { formatDownloadBytes } from "../src/lib/downloadsTypes";
import { getPublicDownloadsInventory } from "../src/lib/downloadsServer";

test("formatDownloadBytes formats installer sizes cleanly", () => {
  assert.equal(formatDownloadBytes(0), "0 B");
  assert.equal(formatDownloadBytes(512), "512 B");
  assert.equal(formatDownloadBytes(4848454), "4.62 MB");
  assert.equal(formatDownloadBytes(57509784), "54.8 MB");
});

test("getPublicDownloadsInventory inspects present and missing artifacts safely", () => {
  const pkgDir = fs.mkdtempSync(path.join(os.tmpdir(), "uas-real-dl-"));
  try {
    fs.writeFileSync(
      path.join(pkgDir, "version.json"),
      JSON.stringify({
        version: "1.0.0",
        updatedAt: "2026-12-03T00:00:00.000Z",
      })
    );
    fs.writeFileSync(path.join(pkgDir, "UAS-Mobile-Release-trading-ye.apk"), Buffer.alloc(1_500_000));
    fs.writeFileSync(path.join(pkgDir, "UAS-Setup-Win64.exe"), Buffer.alloc(12_000_000));

    const live = getPublicDownloadsInventory(pkgDir);
    assert.equal(live.ok, true);
    assert.equal(live.packages.length, 2);

    const apk = live.packages.find((p) => p.platform === "android");
    const exe = live.packages.find((p) => p.platform === "windows");
    assert.ok(apk && apk.exists);
    assert.equal(apk.downloadUrl, "/downloads/UAS-Mobile-Release-trading-ye.apk");
    assert.equal(apk.mimeType, "application/vnd.android.package-archive");
    assert.ok(apk.sizeBytes > 1000000);
    assert.match(apk.sha256 || "", /^[a-f0-9]{64}$/);

    assert.ok(exe && exe.exists);
    assert.equal(exe.downloadUrl, "/downloads/UAS-Setup-Win64.exe");
    assert.equal(exe.mimeType, "application/vnd.microsoft.portable-executable");
    assert.ok(exe.sizeBytes > 10000000);
    assert.match(exe.sha256 || "", /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(pkgDir, { recursive: true, force: true });
  }

  // Missing directory gracefully returns pending availability without crashing
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "uas-empty-dl-"));
  try {
    const empty = getPublicDownloadsInventory(emptyDir);
    assert.equal(empty.ok, true);
    assert.equal(empty.packages[0].exists, false);
    assert.equal(empty.packages[0].sha256, null);
    assert.equal(empty.packages[1].exists, false);
    assert.equal(empty.packages[1].sha256, null);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("LandingPage and LoginView expose public /downloads links without admin leakage", () => {
  const repoRoot = path.resolve(__dirname, "..");
  const landing = fs.readFileSync(path.join(repoRoot, "src/components/LandingPage.tsx"), "utf8");
  // Landing keeps only the two top download buttons (no duplicate downloads section).
  assert.ok(!landing.includes('data-testid="public-downloads-section"'));
  assert.ok(landing.includes("/downloads/UAS-Mobile-Release-trading-ye.apk"));
  assert.ok(landing.includes("/downloads/UAS-Setup-Win64.exe"));
  assert.ok(!landing.includes("superadmin") && !landing.includes("control-panel"));

  const login = fs.readFileSync(path.join(repoRoot, "src/components/LoginView.tsx"), "utf8");
  assert.ok(login.includes("/downloads/UAS-Mobile-Release-trading-ye.apk"));
  assert.ok(login.includes("/downloads/UAS-Setup-Win64.exe"));
});
