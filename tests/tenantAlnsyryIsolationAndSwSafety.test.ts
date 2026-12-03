import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import {
  applyPgBouncerParams,
  ensurePostgresInventoryAndMediaColumns,
  getMaxCachedTenantClients,
  isPostgresRuntime,
  provisionPostgresTenantSchema,
  syncPostgresMissingColumnsFromPublic,
  syncPostgresTenantSequences,
} from "../src/lib/tenant/tenantDbManager";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { hashPassword } from "../src/lib/serverBootstrap";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { FALLBACK_DOWNLOAD_PACKAGES } from "../src/lib/downloadsTypes";
import {
  getStoredTenantId,
  safeFetchJson,
  setStoredTenantId,
} from "../src/lib/apiClient";
import { GET as bootstrapGET } from "../src/app/api/bootstrap/route";
import { GET as devicesGET, POST as devicesPOST } from "../src/app/api/devices/route";
import { GET as syncPullGET } from "../src/app/api/sync/pull/route";
import { GET as seatsGET } from "../src/app/api/licensing/seats/route";
import { GET as publicTenantGET } from "../src/app/api/public/tenant/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TENANT_ALNSYRY_SIM = `alnsyry_sim_${TEST_TAG}`;
const SLUG_ALNSYRY_SIM = TENANT_ALNSYRY_SIM.replace(/_/g, "-");
const TENANT_FUTURE = `future_co_${TEST_TAG}`;
const SLUG_FUTURE = TENANT_FUTURE.replace(/_/g, "-");

let PREV_DATA_DIR: string | undefined;
let PREV_CONN_LIMIT: string | undefined;
let TMP_DATA_DIR = "";

function makeReq(
  tenantSlug: string,
  urlPath: string,
  method = "GET",
  opts: {
    staffToken?: string;
    host?: string;
    body?: unknown;
  } = {}
): NextRequest {
  const host = opts.host || `${tenantSlug}.trading-ye.online`;
  const headers: Record<string, string> = {
    host,
    "x-uas-tenant-id": tenantSlug,
  };
  if (opts.staffToken) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.staffToken}`;
  }
  let bodyText: string | undefined;
  if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  return new NextRequest(`https://${host}${urlPath}`, {
    method,
    headers,
    ...(bodyText !== undefined ? { body: bodyText } : {}),
  });
}

describe("Tenant Isolation, Schema Parity (alnsyry + future), SW Response Safety & trading-ye Downloads", () => {
  let tokenSim = "";
  let tokenFuture = "";
  let simUserId = "";
  let futureUserId = "";

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    PREV_CONN_LIMIT = process.env.UAS_PRISMA_CONNECTION_LIMIT;
    process.env.UAS_PRISMA_CONNECTION_LIMIT = "1";
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-alnsyry-iso-");
    process.env.UAS_DATA_DIR = TMP_DATA_DIR;

    const ephemKeys = crypto.generateKeyPairSync("ed25519");
    const origVerify = crypto.verify.bind(crypto);
    mock.method(
      crypto,
      "verify",
      (
        algorithm: string | null | undefined,
        data: NodeJS.ArrayBufferView,
        _key: Parameters<typeof crypto.verify>[2],
        signature: NodeJS.ArrayBufferView
      ) => origVerify(algorithm, data, ephemKeys.publicKey, signature)
    );

    const setupSchemaTenant = async (
      tenantId: string,
      slug: string,
      companyName: string,
      licenseId: string
    ) => {
      ensureTenantRegistered(tenantId, companyName, {
        slug,
        nameAr: companyName,
        nameEn: companyName,
        isolationMode: "SCHEMA",
        licenseId,
      });

      let token = "";
      let adminUserId = "";
      await runWithTenant(tenantId, async () => {
        const licPayload = {
          license_id: licenseId,
          customer_name: companyName,
          company_name: companyName,
          name_ar: companyName,
          name_en: companyName,
          tenant_slug: slug,
          tenant_url: `https://${slug}.trading-ye.online`,
          edition: "ENTERPRISE" as const,
          hwid: "*",
          allowed_modes: ["cloud" as const, "lan" as const, "local" as const],
          max_branches: 3,
          max_lan_seats: 10,
          max_users: 7,
          per_user_devices: { windows: 1, android: 1 },
          issued_at: new Date(Date.now() - 60_000).toISOString(),
          expires_at: new Date(Date.now() + 86_400_000 * 30).toISOString(),
        };
        const sig = crypto
          .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), ephemKeys.privateKey)
          .toString("base64");
        const signed: UasSignedLicense = { ...licPayload, signature: sig };
        saveInstalledLicense(signed, tenantId);

        const admin = await prisma.user.create({
          data: {
            username: `iso_owner_${slug}`,
            name: `مدير ${slug}`,
            fullName: `مدير ${companyName}`,
            email: `iso_owner_${slug}@trading-ye.online`,
            passwordHash: hashPassword("TenantIso@2026"),
            role: "SUPER_ADMIN",
            department: "الإدارة",
            active: true,
            isActive: true,
          },
        });
        adminUserId = admin.id;
        token = issueSessionToken({
          userId: admin.id,
          userRole: "SUPER_ADMIN",
          tenantId,
        });
      });

      return { token, adminUserId };
    };

    const simSetup = await setupSchemaTenant(
      TENANT_ALNSYRY_SIM,
      SLUG_ALNSYRY_SIM,
      "وكالة النصيري للتجارة العامة (اختبار)",
      `UAS-SIM-${TEST_TAG}`
    );
    tokenSim = simSetup.token;
    simUserId = simSetup.adminUserId;

    const futSetup = await setupSchemaTenant(
      TENANT_FUTURE,
      SLUG_FUTURE,
      "مؤسسة التجارة المستقبلية (اختبار)",
      `UAS-FUT-${TEST_TAG}`
    );
    tokenFuture = futSetup.token;
    futureUserId = futSetup.adminUserId;
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    for (const t of [TENANT_ALNSYRY_SIM, TENANT_FUTURE]) {
      if (isPostgresRuntime()) {
        const schemaName = resolveTenantSchemaName(t);
        try {
          await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`);
        } catch {
          // ignore missing schema
        }
      }
      unregisterTenant(t);
      await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: t } }).catch(() => {});
    }
    await defaultPrisma.$disconnect().catch(() => {});

    if (PREV_DATA_DIR === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = PREV_DATA_DIR;
    if (PREV_CONN_LIMIT === undefined) delete process.env.UAS_PRISMA_CONNECTION_LIMIT;
    else process.env.UAS_PRISMA_CONNECTION_LIMIT = PREV_CONN_LIMIT;

    if (TMP_DATA_DIR && fs.existsSync(TMP_DATA_DIR)) {
      fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
    }
  });

  it("1. ensures public/sw.js never passes undefined to respondWith on offline/unreachable or non-GET/cross-origin fetches", async () => {
    const swCode = fs.readFileSync(path.join(process.cwd(), "public", "sw.js"), "utf8");
    assert.ok(swCode.includes("uas-pwa-cache-v8"));

    type ListenerFn = (event: unknown) => void;
    const listeners: Record<string, ListenerFn> = {};

    const sandbox = {
      self: {
        location: { origin: "https://trading-ye.online" },
        addEventListener: (type: string, fn: ListenerFn) => {
          listeners[type] = fn;
        },
        skipWaiting: () => {},
        clients: { claim: () => {} },
      },
      caches: {
        open: async () => ({
          addAll: async () => {},
          put: async () => {},
        }),
        keys: async () => ["uas-pwa-cache-v7", "uas-pwa-cache-v8"],
        delete: async () => true,
        match: async () => undefined,
      },
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
      Response,
      URL,
    };

    vm.runInNewContext(swCode, sandbox);
    assert.equal(typeof listeners.fetch, "function");

    const dispatchFetch = async (opts: { url: string; method?: string; mode?: string }) => {
      let respondPromise: Promise<unknown> | null = null;
      listeners.fetch({
        request: {
          url: opts.url,
          method: opts.method || "GET",
          mode: opts.mode || "cors",
        },
        respondWith: (p: Promise<unknown>) => {
          respondPromise = Promise.resolve(p);
        },
      });
      return respondPromise;
    };

    // Bypassed routes must NOT call event.respondWith
    assert.equal(await dispatchFetch({ url: "https://trading-ye.online/api/devices", method: "POST" }), null);
    assert.equal(await dispatchFetch({ url: "https://trading-ye.online/api/devices", method: "GET" }), null);
    assert.equal(
      await dispatchFetch({ url: "https://trading-ye.online/downloads/UAS-Mobile-Release-trading-ye.apk" }),
      null
    );
    assert.equal(
      await dispatchFetch({ url: "https://alnsyry.trading-ye.online/api/bootstrap" }),
      null
    );

    // Intercepted GET routes MUST always resolve to an instanceof Response even when offline + empty cache
    for (const reqOpts of [
      { url: "https://trading-ye.online/api/bootstrap" },
      { url: "https://trading-ye.online/", mode: "navigate" },
      { url: "https://trading-ye.online/_next/static/chunks/main.js" },
      { url: "https://trading-ye.online/uas-logo.png" },
    ]) {
      const p = await dispatchFetch(reqOpts);
      assert.ok(p !== null, `${reqOpts.url} should be intercepted`);
      const res = await p;
      assert.ok(res instanceof Response, `${reqOpts.url} must resolve to Response, got ${String(res)}`);
      assert.ok((res as Response).status >= 500);
    }
  });

  it("2. enforces trading-ye APK filename, capped PG connection limits, and client header defaults", async () => {
    const apk = FALLBACK_DOWNLOAD_PACKAGES.find((p) => p.platform === "android");
    assert.ok(apk);
    assert.equal(apk.fileName, "UAS-Mobile-Release-trading-ye.apk");
    assert.equal(apk.downloadUrl, "/downloads/UAS-Mobile-Release-trading-ye.apk");

    for (const relPath of [
      "src/components/LandingPage.tsx",
      "src/components/LoginView.tsx",
      "src/components/UserProfileDrawer.tsx",
      "src/components/tabs/MobileTab.tsx",
      "src/components/tabs/SystemTab.tsx",
    ]) {
      const content = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
      assert.equal(
        content.includes("UAS-Mobile-Release-qat.world.apk"),
        false,
        `${relPath} must not reference qat.world APK`
      );
      assert.ok(
        content.includes("UAS-Mobile-Release-trading-ye.apk"),
        `${relPath} should reference trading-ye APK`
      );
    }

    assert.ok(getMaxCachedTenantClients() <= 12);
    const capped = applyPgBouncerParams("postgresql://u:p@127.0.0.1:5432/trading_ye_prod", {
      connectionLimit: 2,
    });
    assert.ok(capped.includes("connection_limit=2"));
    assert.ok(capped.includes("pool_timeout=20"));
    assert.ok(capped.includes("connect_timeout=10"));

    // safeFetchJson must NOT override cookie tenant with x-uas-tenant-id: default when storage is unset
    const store = new Map<string, string>();
    const memStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window");
    const capturedTenantHeaders: Array<string | null> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const h = new Headers(init?.headers);
      capturedTenantHeaders.push(h.get("x-uas-tenant-id"));
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    try {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: {
          location: { origin: "https://trading-ye.online", hostname: "trading-ye.online" },
          localStorage: memStorage,
        },
      });
      assert.equal(getStoredTenantId(memStorage), "default");
      await safeFetchJson("/api/bootstrap", {}, mockFetch);
      setStoredTenantId("alnsyry", memStorage);
      await safeFetchJson("/api/bootstrap", {}, mockFetch);
      assert.deepEqual(capturedTenantHeaders, [null, "alnsyry"]);
    } finally {
      if (origWindowDesc) Object.defineProperty(globalThis, "window", origWindowDesc);
      else delete (globalThis as Record<string, unknown>).window;
    }
  });

  it("3. serves /api/public/tenant, /api/bootstrap, /api/devices, /api/sync/pull & /api/licensing/seats cleanly for alnsyry + future tenant with sequence & column parity", async () => {
    // SQLite safe-noop check for PG helpers
    if (!isPostgresRuntime()) {
      const fakeClient = {
        $executeRawUnsafe: async () => {
          throw new Error("Should not execute PG DDL on SQLite runtime");
        },
        $queryRawUnsafe: async () => {
          throw new Error("Should not execute PG query on SQLite runtime");
        },
      };
      const prov = await provisionPostgresTenantSchema(fakeClient, "tenant_sqlite_noop");
      assert.equal(prov.clonedFromPublic, false);
      await ensurePostgresInventoryAndMediaColumns(fakeClient, "tenant_sqlite_noop");
      assert.equal(await syncPostgresTenantSequences(fakeClient, "tenant_sqlite_noop"), 0);
      assert.equal(await syncPostgresMissingColumnsFromPublic(fakeClient, "tenant_sqlite_noop"), 0);
    } else {
      // PostgreSQL runtime: verify tenant schema has SyncChangeLog_cursor_seq & self-heals idempotently
      const simSchema = resolveTenantSchemaName(TENANT_ALNSYRY_SIM);
      await runWithTenant(TENANT_ALNSYRY_SIM, async () => {
        const seqRows = await prisma.$queryRawUnsafe<Array<{ sequence_name: string }>>(
          `SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = $1;`,
          simSchema
        );
        assert.ok(
          seqRows.some((r) => r.sequence_name === "SyncChangeLog_cursor_seq"),
          `Expected SyncChangeLog_cursor_seq in ${simSchema}`
        );
        const added = await syncPostgresMissingColumnsFromPublic(prisma, simSchema);
        assert.equal(added, 0);
      });
    }

    // Verify all 5 previously-failing endpoints succeed with strict tenant isolation for both tenants
    for (const t of [
      { slug: SLUG_ALNSYRY_SIM, tenantId: TENANT_ALNSYRY_SIM, token: tokenSim, userId: simUserId, expectedName: "النصيري" },
      { slug: SLUG_FUTURE, tenantId: TENANT_FUTURE, token: tokenFuture, userId: futureUserId, expectedName: "المستقبلية" },
    ]) {
      const pubRes = await publicTenantGET(
        makeReq(t.slug, `/api/public/tenant?slug=${encodeURIComponent(t.slug)}`, "GET", {
          host: "trading-ye.online",
        })
      );
      assert.equal(pubRes.status, 200);
      const pubJson = await pubRes.json();
      assert.equal(pubJson.tenantSlug, t.slug);
      assert.ok(String(pubJson.profile?.legalNameAr || "").includes(t.expectedName));

      // Create SyncChangeLog row to verify SyncChangeLog_cursor_seq auto-increment works cleanly
      await runWithTenant(t.tenantId, async () => {
        const createdLog = await prisma.syncChangeLog.create({
          data: {
            entityType: "Customer",
            entityId: `cust-${t.slug}-1`,
            operation: "CREATE",
            payloadJson: JSON.stringify({ tenant: t.slug }),
            deviceId: `dev-${t.slug}-1`,
            actorUserId: t.userId,
          },
        });
        assert.ok(createdLog.cursor >= 1);
      });

      const bootRes = await bootstrapGET(makeReq(t.slug, "/api/bootstrap", "GET", { staffToken: t.token }));
      assert.equal(bootRes.status, 200);
      const bootJson = await bootRes.json();
      assert.equal(bootJson.authenticated, true);
      assert.ok(String(bootJson.enterpriseProfile?.legalNameAr || "").includes(t.expectedName));

      const regDevRes = await devicesPOST(
        makeReq(t.slug, "/api/devices", "POST", {
          staffToken: t.token,
          body: {
            deviceId: `dev-${t.slug}-1`,
            platform: "web",
            deviceLabel: `Device ${t.slug}`,
          },
        })
      );
      assert.equal(regDevRes.status, 200);

      const devListRes = await devicesGET(makeReq(t.slug, "/api/devices", "GET", { staffToken: t.token }));
      assert.equal(devListRes.status, 200);
      const devListJson = await devListRes.json();
      assert.equal(devListJson.devices.length, 1);
      assert.equal(devListJson.devices[0].deviceId, `dev-${t.slug}-1`);

      const pullRes = await syncPullGET(
        makeReq(t.slug, `/api/sync/pull?sinceCursor=0&deviceId=dev-${t.slug}-1`, "GET", {
          staffToken: t.token,
        })
      );
      assert.equal(pullRes.status, 200);
      const pullJson = await pullRes.json();
      assert.equal(pullJson.success, true);
      assert.ok(Array.isArray(pullJson.changes) && pullJson.changes.length >= 1);
      assert.equal(pullJson.changes[0].entityId, `cust-${t.slug}-1`);

      const seatRes = await seatsGET(makeReq(t.slug, "/api/licensing/seats", "GET", { staffToken: t.token }));
      assert.equal(seatRes.status, 200);
      const seatJson = await seatRes.json();
      assert.equal(seatJson.success, true);
      assert.ok(String(seatJson.company_name || "").includes(t.expectedName));
    }
  });
});
