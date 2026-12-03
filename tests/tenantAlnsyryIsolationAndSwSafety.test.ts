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
  resetRegistryForTests,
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
  resolveTenantDatabaseUrl,
  resolveTenantPostgresDbName,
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
  getStoredSessionToken,
  getStoredTenantId,
  resetStaleTenantStateOnApexWeb,
  safeFetchJson,
  setStoredLicenseKeyId,
  setStoredSessionToken,
  setStoredTenantId,
} from "../src/lib/apiClient";
import { proxy } from "../src/proxy";
import { resolvePublicTenantFromRequest } from "../src/lib/publicTenantResolver";
import { GET as bootstrapGET } from "../src/app/api/bootstrap/route";
import { GET as devicesGET, POST as devicesPOST } from "../src/app/api/devices/route";
import { GET as syncPullGET } from "../src/app/api/sync/pull/route";
import { GET as seatsGET, POST as seatsPOST } from "../src/app/api/licensing/seats/route";
import { POST as verifyKeyPOST } from "../src/app/api/licensing/verify-key/route";
import { bindSeat, MemorySeatStore } from "../src/lib/licensing/seatService";
import { GET as publicTenantGET } from "../src/app/api/public/tenant/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TENANT_ALNSYRY_SIM = `alnsyry_sim_${TEST_TAG}`;
const SLUG_ALNSYRY_SIM = TENANT_ALNSYRY_SIM.replace(/_/g, "-");
const TENANT_FUTURE = `future_co_${TEST_TAG}`;
const SLUG_FUTURE = TENANT_FUTURE.replace(/_/g, "-");
const TENANT_DED_ISO = `ded_iso_${TEST_TAG}`;
const SLUG_DED_ISO = TENANT_DED_ISO.replace(/_/g, "-");
const DED_ISO_PG_DB = `trading_ye_${TENANT_DED_ISO}`;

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
  let simUaskey = "";
  const simCompanyName = "وكالة النصيري للتجارة العامة (اختبار)";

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
        if (tenantId === TENANT_ALNSYRY_SIM) {
          simUaskey = `UASKEY-${Buffer.from(JSON.stringify(signed), "utf8").toString("base64")}`;
        }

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
      simCompanyName,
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
    if (isPostgresRuntime()) {
      unregisterTenant(`alnsyry_url_check_${TEST_TAG}`);
      await new Promise((r) => setTimeout(r, 150));
      await defaultPrisma.tenantRegistry
        .deleteMany({ where: { tenantId: { in: [TENANT_DED_ISO, `alnsyry_url_check_${TEST_TAG}`] } } })
        .catch(() => {});
      try {
        await defaultPrisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DED_ISO_PG_DB}" WITH (FORCE);`);
      } catch {
        // ignore missing dedicated test db
      }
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
    assert.ok(swCode.includes("uas-pwa-cache-v9"));

    type ListenerFn = (event: unknown) => void;
    const listeners: Record<string, ListenerFn> = {};
    let mockFetchImpl: () => Promise<Response> = async () => {
      throw new TypeError("Failed to fetch");
    };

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
        keys: async () => ["uas-pwa-cache-v8", "uas-pwa-cache-v9"],
        delete: async () => true,
        match: async () => undefined,
      },
      fetch: async () => mockFetchImpl(),
      Response,
      URL,
      atob: globalThis.atob,
    };

    vm.runInNewContext(swCode, sandbox);
    assert.equal(typeof listeners.fetch, "function");

    const dispatchFetch = async (opts: {
      url: string;
      method?: string;
      mode?: string;
    }): Promise<Promise<unknown> | null> => {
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
      return respondPromise as Promise<unknown> | null;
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
      assert.ok(
        typeof res === "object" && res !== null && res instanceof Response,
        `${reqOpts.url} must resolve to Response, got ${String(res)}`
      );
      assert.ok(res.status >= 500);
    }

    // Favicon requests must NEVER resolve to 5xx even when offline or upstream returns 500
    for (const mode of ["offline", "upstream-500"] as const) {
      mockFetchImpl =
        mode === "offline"
          ? async () => {
              throw new TypeError("Failed to fetch");
            }
          : async () => new Response("error", { status: 500 });
      const favPromise = await dispatchFetch({ url: "https://trading-ye.online/favicon-32x32.png" });
      assert.ok(favPromise !== null);
      const favRes = await favPromise;
      assert.ok(favRes instanceof Response);
      assert.equal(favRes.status, 200);
      assert.equal(favRes.headers.get("content-type"), "image/png");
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

  it("4. enforces DEDICATED_DB routing, keeps trading-ye.online apex clean of alnsyry, and clears stale apex storage/cookies", async () => {
    const basePg = "postgresql://u:p@127.0.0.1:5432/trading_ye_prod";
    const expectedConnLimit = Number(process.env.UAS_PRISMA_CONNECTION_LIMIT || 2);
    const alnsyryTestSlug = `alnsyry-url-check-${TEST_TAG}`;
    const alnsyryTestId = alnsyryTestSlug.replace(/-/g, "_");
    ensureTenantRegistered(alnsyryTestId, "وكالة النصيري للاختبار", {
      slug: alnsyryTestSlug,
      isolationMode: "DEDICATED_DB",
      postgresDb: "trading_ye_alnsyry",
    });
    try {
      const defUrl = resolveTenantDatabaseUrl("default", basePg);
      assert.ok(defUrl.includes("/trading_ye_prod"));
      assert.ok(defUrl.includes(`connection_limit=${expectedConnLimit}`));

      const prevDbUrl = process.env.DATABASE_URL;
      process.env.DATABASE_URL = basePg;
      try {
        assert.equal(resolveTenantPostgresDbName("default"), "trading_ye_prod");
        assert.equal(resolveTenantPostgresDbName("alnsyry"), "trading_ye_alnsyry");
        const dedUrl = resolveTenantDatabaseUrl(alnsyryTestId);
        assert.ok(dedUrl.includes("/trading_ye_alnsyry"));
        assert.ok(dedUrl.includes("schema=public"));
        assert.ok(dedUrl.includes(`connection_limit=${expectedConnLimit}`));
      } finally {
        if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = prevDbUrl;
      }
    } finally {
      unregisterTenant(alnsyryTestId);
      await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: alnsyryTestId } }).catch(() => {});
      resetRegistryForTests();
    }

    // Bare apex trading-ye.online must resolve to default even if stale header or session cookie says SLUG_ALNSYRY_SIM
    const staleApexReq = new NextRequest("https://trading-ye.online/api/public/tenant", {
      headers: {
        host: "trading-ye.online",
        "x-forwarded-host": "trading-ye.online",
        "x-uas-tenant-id": SLUG_ALNSYRY_SIM,
        cookie: `${SESSION_COOKIE_NAME}=${tokenSim}; uas_tenant_id=${SLUG_ALNSYRY_SIM}`,
      },
    });
    const apexLookup = await resolvePublicTenantFromRequest(staleApexReq);
    assert.equal(apexLookup.tenantId, "default");
    assert.equal(apexLookup.resolvedSlug, null);

    const apexRes = await publicTenantGET(staleApexReq);
    assert.equal(apexRes.status, 200);
    const apexJson = await apexRes.json();
    assert.equal(apexJson.isTenantWorkspace, false);
    assert.equal(apexJson.tenantSlug, null);

    // Subdomain & ?slug= still resolve the tenant
    const subPubRes = await publicTenantGET(makeReq(SLUG_ALNSYRY_SIM, "/api/public/tenant", "GET"));
    assert.equal(subPubRes.status, 200);
    const subPubJson = await subPubRes.json();
    assert.equal(subPubJson.isTenantWorkspace, true);
    assert.equal(subPubJson.tenantSlug, SLUG_ALNSYRY_SIM);

    const queryPubRes = await publicTenantGET(
      new NextRequest(`https://trading-ye.online/api/public/tenant?slug=${encodeURIComponent(SLUG_ALNSYRY_SIM)}`, {
        headers: { host: "trading-ye.online" },
      })
    );
    assert.equal(queryPubRes.status, 200);
    const queryPubJson = await queryPubRes.json();
    assert.equal(queryPubJson.isTenantWorkspace, true);
    assert.equal(queryPubJson.tenantSlug, SLUG_ALNSYRY_SIM);

    // proxy() expires non-default cookies on bare apex navigation, preserves tid === "default"
    const proxyStaleRes = proxy(
      new NextRequest("https://trading-ye.online/", {
        headers: {
          host: "trading-ye.online",
          cookie: `${SESSION_COOKIE_NAME}=${tokenSim}; uas_tenant_id=${SLUG_ALNSYRY_SIM}`,
        },
      })
    );
    const clearedSetCookie = proxyStaleRes.headers.get("set-cookie") || "";
    assert.ok(clearedSetCookie.includes(`${SESSION_COOKIE_NAME}=;`));
    assert.ok(clearedSetCookie.includes("uas_tenant_id=;"));

    const rootOwnerTok = issueSessionToken({
      userId: "u1",
      userRole: "SUPER_ADMIN",
      tenantId: "default",
    });
    const proxyDefaultRes = proxy(
      new NextRequest("https://trading-ye.online/", {
        headers: {
          host: "trading-ye.online",
          cookie: `${SESSION_COOKIE_NAME}=${rootOwnerTok}`,
        },
      })
    );
    assert.equal(proxyDefaultRes.headers.get("set-cookie"), null);

    // resetStaleTenantStateOnApexWeb clears stale storage on bare apex, keeps on subdomain & ?slug=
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
    const seedTenantStorage = () => {
      setStoredTenantId("alnsyry", memStorage);
      setStoredSessionToken(tokenSim, memStorage);
      setStoredLicenseKeyId("UAS-2026-9619", memStorage);
      memStorage.setItem("uas_user", "u1");
      memStorage.setItem("uas_license_data_v1", JSON.stringify({ tenant_slug: "alnsyry" }));
    };

    seedTenantStorage();
    assert.equal(
      resetStaleTenantStateOnApexWeb(
        { location: { host: "alnsyry.trading-ye.online", hostname: "alnsyry.trading-ye.online", search: "" } },
        memStorage
      ),
      false
    );
    assert.equal(getStoredTenantId(memStorage), "alnsyry");
    assert.equal(getStoredSessionToken(memStorage), tokenSim);

    assert.equal(
      resetStaleTenantStateOnApexWeb(
        { location: { host: "trading-ye.online", hostname: "trading-ye.online", search: "?slug=alnsyry" } },
        memStorage
      ),
      false
    );
    assert.equal(getStoredTenantId(memStorage), "alnsyry");

    assert.equal(
      resetStaleTenantStateOnApexWeb(
        { location: { host: "trading-ye.online", hostname: "trading-ye.online", search: "" } },
        memStorage
      ),
      true
    );
    assert.equal(getStoredTenantId(memStorage), "default");
    assert.equal(getStoredSessionToken(memStorage), "");
    assert.equal(memStorage.getItem("uas_user"), null);
    assert.equal(memStorage.getItem("uas_license_data_v1"), null);

    // End-to-end DEDICATED_DB runtime check on PostgreSQL
    if (isPostgresRuntime()) {
      ensureTenantRegistered(TENANT_DED_ISO, "منشأة قاعدة معزولة اختبار", {
        slug: SLUG_DED_ISO,
        nameAr: "منشأة قاعدة معزولة اختبار",
        nameEn: "Isolated Dedicated DB Co",
        isolationMode: "DEDICATED_DB",
        postgresDb: DED_ISO_PG_DB,
      });
      await runWithTenant(TENANT_DED_ISO, async () => {
        const ep = await prisma.enterpriseProfile.findUnique({ where: { id: "default" } });
        assert.ok(ep);
        assert.equal(ep.tenantSlug, SLUG_DED_ISO);
        assert.ok(ep.legalNameAr.includes("معزولة"));
      });
    }
  });

  it("5. serves /favicon-32x32.png directly in proxy and prevents spurious /api/licensing/seats 409 conflicts", async () => {
    const favFile = path.join(process.cwd(), "public", "favicon-32x32.png");
    assert.ok(fs.existsSync(favFile));
    const favStat = fs.statSync(favFile);
    assert.ok(favStat.size > 0);

    const favProxyRes = proxy(
      new NextRequest("https://alnsyry.trading-ye.online/favicon-32x32.png", {
        headers: { host: "alnsyry.trading-ye.online" },
      })
    );
    assert.equal(favProxyRes.status, 200);
    assert.equal(favProxyRes.headers.get("content-type"), "image/png");
    assert.equal(Number(favProxyRes.headers.get("content-length")), favStat.size);
    const etag = favProxyRes.headers.get("etag");
    assert.ok(etag);

    const fav304Res = proxy(
      new NextRequest("https://alnsyry.trading-ye.online/favicon-32x32.png", {
        headers: { host: "alnsyry.trading-ye.online", "if-none-match": etag },
      })
    );
    assert.equal(fav304Res.status, 304);

    // Web logins across different browser origins/ids must never trigger 409 or clobber hardware seats
    const ownerEmail = `iso_owner_${SLUG_ALNSYRY_SIM}@trading-ye.online`;
    const webLogin1 = await seatsPOST(
      makeReq(SLUG_ALNSYRY_SIM, "/api/licensing/seats", "POST", {
        staffToken: tokenSim,
        body: {
          userEmail: ownerEmail,
          platform: "windows",
          clientType: "web",
          deviceId: "BROWSER_ORIGIN_A_12345678",
        },
      })
    );
    assert.equal(webLogin1.status, 200);
    const webJson1 = await webLogin1.json();
    assert.equal(webJson1.success, true);
    assert.ok(String(webJson1.binding?.hwid || "").startsWith("WEB-"));

    // Upgrade web placeholder with a real hardware device HWID -> REBOUND 200
    const hwBind = await seatsPOST(
      makeReq(SLUG_ALNSYRY_SIM, "/api/licensing/seats", "POST", {
        staffToken: tokenSim,
        body: {
          userEmail: ownerEmail,
          platform: "windows",
          clientType: "native",
          deviceId: "REALWINHWID0001",
          deviceName: "Office-PC",
        },
      })
    );
    assert.equal(hwBind.status, 200);
    const hwJson = await hwBind.json();
    assert.equal(hwJson.seat_status, "REBOUND");
    assert.equal(hwJson.binding?.hwid, "REALWINHWID0001");

    // Subsequent web login on another browser must succeed (200) and preserve REALWINHWID0001
    const webLogin2 = await seatsPOST(
      makeReq(SLUG_ALNSYRY_SIM, "/api/licensing/seats", "POST", {
        staffToken: tokenSim,
        body: {
          userEmail: ownerEmail,
          platform: "windows",
          clientType: "web",
          deviceId: "BROWSER_ORIGIN_B_98765432",
        },
      })
    );
    assert.equal(webLogin2.status, 200);
    const webJson2 = await webLogin2.json();
    assert.equal(webJson2.seat_status, "REFRESHED");
    assert.equal(webJson2.binding?.hwid, "REALWINHWID0001");

    // Multi-device per_user_devices (> 1) vs single-device (= 1)
    const memStore = new MemorySeatStore();
    const multiPolicy = { maxUsers: 7, perUserDevices: { windows: 3, android: 3 } };
    for (const hwid of ["HW-11111111", "HW-22222222", "HW-33333333"]) {
      const okBind = await bindSeat(memStore, multiPolicy, {
        licenseId: "UAS-MULTI-1",
        userEmail: "user@test.local",
        platform: "windows",
        hwid,
      });
      assert.equal(okBind.ok, true);
    }
    const fourthPending = await bindSeat(memStore, multiPolicy, {
      licenseId: "UAS-MULTI-1",
      userEmail: "user@test.local",
      platform: "windows",
      hwid: "HW-44444444",
    });
    assert.equal(fourthPending.ok, true);
    if (fourthPending.ok) {
      assert.equal(fourthPending.status, "PENDING_APPROVAL");
    }
    const fourthBlocked = await bindSeat(memStore, multiPolicy, {
      licenseId: "UAS-MULTI-1",
      userEmail: "user@test.local",
      platform: "windows",
      hwid: "HW-44444444",
      allowPendingApproval: false,
    });
    assert.equal(fourthBlocked.ok, false);
    if (!fourthBlocked.ok) {
      assert.equal(fourthBlocked.code, "DEVICE_LIMIT_REACHED");
    }

    // verify-key must route tenant seat bindings into the tenant's own LicenseDeviceBinding table (never default)
    assert.ok(simUaskey.startsWith("UASKEY-"));
    const verifyRes = await verifyKeyPOST(
      new NextRequest("https://trading-ye.online/api/licensing/verify-key", {
        method: "POST",
        headers: { host: "trading-ye.online", "content-type": "application/json" },
        body: JSON.stringify({
          key: simUaskey,
          company_name: simCompanyName,
          user_email: ownerEmail,
          platform: "android",
          hwid: "ANDROID-TENANT-HWID-001",
          device_name: "Pixel Test",
        }),
      })
    );
    assert.equal(verifyRes.status, 200);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.success, true);
    assert.equal(verifyJson.tenant_slug, SLUG_ALNSYRY_SIM);

    const leakedInDefault = await defaultPrisma.licenseDeviceBinding.count({
      where: { licenseId: `UAS-SIM-${TEST_TAG}` },
    });
    assert.equal(leakedInDefault, 0);

    await runWithTenant(TENANT_ALNSYRY_SIM, async () => {
      const rows = await prisma.licenseDeviceBinding.findMany({
        where: { licenseId: `UAS-SIM-${TEST_TAG}`, userEmail: ownerEmail },
      });
      assert.ok(rows.some((r) => r.platform === "android" && r.hwid === "ANDROID-TENANT-HWID-001"));
    });
  });
});
