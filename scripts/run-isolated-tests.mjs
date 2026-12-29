import fs from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  cloneFromTemplateDb,
  dropEphemeralDb,
  dropNewlyLeakedDb,
  initSchemaAndSeedDb,
  listAllPostgresDatabases,
  resolveBasePostgresUrl,
} from "./ephemeral-pg-helper.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TESTS_DIR = path.join(REPO_ROOT, "tests");
const TSX_CLI = path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs");

function discoverTestFiles(filters) {
  const all = fs
    .readdirSync(TESTS_DIR)
    .filter((f) => f.endsWith(".test.ts"))
    .sort()
    .map((f) => path.join("tests", f));
  if (!filters || filters.length === 0) return all;
  return all.filter((rel) => filters.some((flt) => rel.toLowerCase().includes(flt.toLowerCase())));
}

function runSingleTestProcess(relFile, dbUrl, tmpDataDir) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [TSX_CLI, "--import", "./tests/_guardProdDb.ts", "--test", relFile],
      {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          NODE_ENV: "test",
          DATABASE_URL: dbUrl,
          UAS_DATA_DIR: tmpDataDir,
          UAS_TEST_DEFAULT_SCHEMA_ISOLATION: "1",
          UAS_SESSION_SECRET:
            process.env.UAS_SESSION_SECRET || "test-session-secret-0123456789abcdef0123456789abcdef",
          UAS_CLIENT_PORTAL_SECRET:
            process.env.UAS_CLIENT_PORTAL_SECRET ||
            "test-portal-secret-0123456789abcdef0123456789abcdef",
          UAS_WEBHOOK_SECRET:
            process.env.UAS_WEBHOOK_SECRET || "test-webhook-secret-0123456789abcdef0123456789abcdef",
          TRADING_YE_GATE_TOKEN:
            process.env.TRADING_YE_GATE_TOKEN ||
            "test-gate-token-0123456789abcdef0123456789abcdef",
        },
      }
    );

    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d.toString();
    });
    child.stderr.on("data", (d) => {
      err += d.toString();
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout: out, stderr: err });
    });
  });
}

async function main() {
  if (
    fs.existsSync("/etc/systemd/system/trading-ye.service") &&
    process.env.ALLOW_LIVE_HOST_ISOLATED_TESTS !== "1"
  ) {
    console.error(
      "[isolated-tests] REFUSED: Detected live production host (/etc/systemd/system/trading-ye.service). Set ALLOW_LIVE_HOST_ISOLATED_TESTS=1 only during an approved maintenance window."
    );
    process.exit(1);
  }
  const filters = process.argv.slice(2).filter(Boolean);
  const testFiles = discoverTestFiles(filters);
  if (testFiles.length === 0) {
    console.error("No test files matched:", filters);
    process.exit(1);
  }

  // Ensure Prisma client is generated cleanly before running
  execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, "node_modules/prisma/build/index.js"), "generate"],
    { cwd: REPO_ROOT, stdio: "ignore" }
  );

  const baseUrl = resolveBasePostgresUrl();
  const beforeDbs = new Set(listAllPostgresDatabases(baseUrl));
  const runId = `${Date.now().toString(36)}_${Math.floor(Math.random() * 10000)}`;
  const tplDbName = `ephem_ty_test_tpl_${runId}`;
  const createdTempDbs = new Set([tplDbName]);
  const results = [];

  console.log(`[isolated-tests] Initializing template DB ${tplDbName} for ${testFiles.length} test file(s)...`);
  try {
    initSchemaAndSeedDb(tplDbName, baseUrl);
    console.log(`[isolated-tests] Template ready. Running tests serially on cloned ephemeral DBs...`);

    for (let idx = 0; idx < testFiles.length; idx++) {
      const relFile = testFiles[idx];
      const dbName = `ephem_ty_test_${idx}_${runId}`;
      createdTempDbs.add(dbName);
      const tmpRoot = fs.mkdtempSync(path.join("/tmp", `uas-ephem-run-${runId}-`));
      const tmpDataDir = path.join(tmpRoot, "data");
      fs.mkdirSync(tmpDataDir, { recursive: true });
      const repoDefaultLic = path.join(REPO_ROOT, "data/licenses/default/license.uas");
      if (fs.existsSync(repoDefaultLic)) {
        const tmpDefDir = path.join(tmpDataDir, "licenses/default");
        fs.mkdirSync(tmpDefDir, { recursive: true });
        fs.copyFileSync(repoDefaultLic, path.join(tmpDefDir, "license.uas"));
      }

      let dbUrl = "";
      try {
        dbUrl = cloneFromTemplateDb(dbName, tplDbName, baseUrl);
        const res = await runSingleTestProcess(relFile, dbUrl, tmpDataDir);
        const passed = res.code === 0;
        results.push({ file: relFile, passed, code: res.code, stdout: res.stdout, stderr: res.stderr });
        console.log(`${passed ? "PASS" : "FAIL"} ${relFile} (exit ${res.code})`);
        if (!passed) {
          process.stdout.write(res.stdout);
          process.stderr.write(res.stderr);
        }
      } finally {
        dropEphemeralDb(dbName, baseUrl);
        createdTempDbs.delete(dbName);
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
  } finally {
    dropEphemeralDb(tplDbName, baseUrl);
    createdTempDbs.delete(tplDbName);

    // Sweep ONLY databases created during this run (afterDbs - beforeDbs), never pre-existing DBs
    const afterDbs = listAllPostgresDatabases(baseUrl);
    for (const db of afterDbs) {
      if (!beforeDbs.has(db)) {
        dropNewlyLeakedDb(db, beforeDbs, baseUrl);
      }
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed);
  console.log(`\n[isolated-tests] Summary: ${passedCount}/${results.length} test files passed.`);
  if (failed.length > 0) {
    console.error("[isolated-tests] Failed files:");
    for (const f of failed) {
      console.error(`  - ${f.file} (exit ${f.code})`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[isolated-tests] Fatal error:", err);
  process.exit(1);
});
