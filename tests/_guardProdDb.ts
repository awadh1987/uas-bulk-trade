import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertNotProdDatabaseInTest } from "../src/lib/testDbGuard";

const REPO_ROOT = path.resolve(__dirname, "..");

function ensureTestSecrets() {
  if (!process.env.UAS_SESSION_SECRET || process.env.UAS_SESSION_SECRET.length < 16) {
    process.env.UAS_SESSION_SECRET = "test-session-secret-0123456789abcdef0123456789abcdef";
  }
  if (!process.env.UAS_CLIENT_PORTAL_SECRET || process.env.UAS_CLIENT_PORTAL_SECRET.length < 16) {
    process.env.UAS_CLIENT_PORTAL_SECRET = "test-portal-secret-0123456789abcdef0123456789abcdef";
  }
  if (!process.env.UAS_WEBHOOK_SECRET || process.env.UAS_WEBHOOK_SECRET.length < 16) {
    process.env.UAS_WEBHOOK_SECRET = "test-webhook-secret-0123456789abcdef0123456789abcdef";
  }
  if (!process.env.TRADING_YE_GATE_TOKEN || process.env.TRADING_YE_GATE_TOKEN.length < 16) {
    process.env.TRADING_YE_GATE_TOKEN = "test-gate-token-0123456789abcdef0123456789abcdef";
  }
  if (!process.env.TENANT_DB_ENCRYPTION_KEY || process.env.TENANT_DB_ENCRYPTION_KEY.length < 32) {
    process.env.TENANT_DB_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  }
  process.env.UAS_TEST_DEFAULT_SCHEMA_ISOLATION = "1";
}

function ensureIsolatedDataDir() {
  const cur = (process.env.UAS_DATA_DIR || "").trim();
  const isInsideRepo = cur ? path.resolve(cur).startsWith(REPO_ROOT) : true;
  if (!cur || isInsideRepo) {
    const tmpRoot = fs.mkdtempSync("/tmp/uas-ephem-guard-");
    const tmpData = path.join(tmpRoot, "data");
    fs.mkdirSync(tmpData, { recursive: true });
    const repoDefaultLic = path.join(REPO_ROOT, "data/licenses/default/license.uas");
    if (fs.existsSync(repoDefaultLic)) {
      const tmpDefDir = path.join(tmpData, "licenses/default");
      fs.mkdirSync(tmpDefDir, { recursive: true });
      fs.copyFileSync(repoDefaultLic, path.join(tmpDefDir, "license.uas"));
    }
    process.env.UAS_DATA_DIR = tmpData;
    process.on("exit", () => {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    });
  }
}

function ensureEphemeralDbIfUnset() {
  const existingUrl = (process.env.DATABASE_URL || "").trim();
  if (!existingUrl) {
    const dbName = `ephem_ty_test_s_${process.pid}_${Math.floor(Math.random() * 10000)}`;
    const helperPath = path.join(REPO_ROOT, "scripts/ephemeral-pg-helper.mjs");
    const out = execFileSync(process.execPath, [helperPath, "create-single", dbName], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    process.env.DATABASE_URL = out;
    process.on("exit", () => {
      try {
        execFileSync(process.execPath, [helperPath, "drop", dbName], {
          cwd: REPO_ROOT,
          stdio: "ignore",
        });
      } catch {
        // Ignore cleanup errors
      }
    });
  }
}

ensureTestSecrets();
ensureIsolatedDataDir();
ensureEphemeralDbIfUnset();
assertNotProdDatabaseInTest(process.env.DATABASE_URL);
