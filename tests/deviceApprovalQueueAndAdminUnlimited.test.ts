import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  isPostgresRuntime,
  resetRegistryForTests,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { hashPassword } from "../src/lib/serverBootstrap";
import { canonicalizeLicensePayload, type UasSignedLicense } from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import {
  bindSeat,
  MemorySeatStore,
} from "../src/lib/licensing/seatService";
import { GET as seatsGET, POST as seatsPOST } from "../src/app/api/licensing/seats/route";
import { GET as reviewGET, POST as reviewPOST } from "../src/app/api/licensing/seats/review/route";

const TS = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TENANT_A = `devq_a_${TS}`;
const SLUG_A = TENANT_A.replace(/_/g, "-");
const TENANT_B = `devq_b_${TS}`;
const SLUG_B = TENANT_B.replace(/_/g, "-");

let PREV_DATA_DIR: string | undefined;
let TMP_DATA_DIR = "";

function makeReq(
  tenantSlug: string,
  urlPath: string,
  method = "GET",
  opts: {
    token?: string;
    body?: unknown;
    userAgent?: string;
    ip?: string;
  } = {}
): NextRequest {
  const host = `${tenantSlug}.trading-ye.online`;
  const headers: Record<string, string> = {
    host,
    "x-uas-tenant-id": tenantSlug,
  };
  if (opts.token) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.token}`;
  }
  if (opts.userAgent) {
    headers["user-agent"] = opts.userAgent;
  }
  if (opts.ip) {
    headers["x-forwarded-for"] = opts.ip;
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

describe("Tenant Admin Unlimited Devices & 2nd+ Device Approval Queue (PENDING_APPROVAL)", () => {
  let tokenSuperAdminA = "";
  let tokenAdminA = "";
  let tokenStaffA = "";
  let tokenAdminB = "";

  const superAdminEmailA = `superadmin-a@${SLUG_A}.trading-ye.online`;
  const adminEmailA = `admin-a@${SLUG_A}.trading-ye.online`;
  const staffEmailA = `staff-a@${SLUG_A}.trading-ye.online`;

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "uas-devq-"));
    process.env.UAS_DATA_DIR = TMP_DATA_DIR;
    resetRegistryForTests();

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

    const setupTenant = async (tenantId: string, slug: string, companyName: string, licenseId: string) => {
      ensureTenantRegistered(tenantId, companyName, {
        slug,
        nameAr: companyName,
        nameEn: companyName,
        isolationMode: "SCHEMA",
        licenseId,
      });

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
      });
    };

    await setupTenant(TENANT_A, SLUG_A, "شركة الاختبار أ", `UAS-DEVQ-A-${TS}`);
    await setupTenant(TENANT_B, SLUG_B, "شركة الاختبار ب", `UAS-DEVQ-B-${TS}`);

    await runWithTenant(TENANT_A, async () => {
      const sa = await prisma.user.create({
        data: {
          username: `sa_${SLUG_A}`,
          name: "مدير عام أ",
          fullName: "مدير عام أ",
          email: superAdminEmailA,
          passwordHash: hashPassword("Pass@2026"),
          role: "SUPER_ADMIN",
          active: true,
          isActive: true,
        },
      });
      const ad = await prisma.user.create({
        data: {
          username: `ad_${SLUG_A}`,
          name: "مدير أ",
          fullName: "مدير أ",
          email: adminEmailA,
          passwordHash: hashPassword("Pass@2026"),
          role: "SUPER_ADMIN",
          active: true,
          isActive: true,
        },
      });
      const st = await prisma.user.create({
        data: {
          username: `st_${SLUG_A}`,
          name: "محاسب أ",
          fullName: "محاسب أ",
          email: staffEmailA,
          passwordHash: hashPassword("Pass@2026"),
          role: "FIELD_ACCOUNTANT",
          active: true,
          isActive: true,
        },
      });

      tokenSuperAdminA = issueSessionToken({ userId: sa.id, userRole: "SUPER_ADMIN", tenantId: TENANT_A });
      tokenAdminA = issueSessionToken({ userId: ad.id, userRole: "ADMIN", tenantId: TENANT_A });
      tokenStaffA = issueSessionToken({ userId: st.id, userRole: "FIELD_ACCOUNTANT", tenantId: TENANT_A });
    });

    await runWithTenant(TENANT_B, async () => {
      const adminB = await prisma.user.create({
        data: {
          username: `sa_${SLUG_B}`,
          name: "مدير ب",
          fullName: "مدير ب",
          email: `admin-b@${SLUG_B}.trading-ye.online`,
          passwordHash: hashPassword("Pass@2026"),
          role: "SUPER_ADMIN",
          active: true,
          isActive: true,
        },
      });
      tokenAdminB = issueSessionToken({ userId: adminB.id, userRole: "SUPER_ADMIN", tenantId: TENANT_B });
    });
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    for (const t of [TENANT_A, TENANT_B]) {
      if (isPostgresRuntime()) {
        const schemaName = resolveTenantSchemaName(t);
        await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`).catch(() => {});
      }
      unregisterTenant(t);
      await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: t } }).catch(() => {});
    }
    if (PREV_DATA_DIR === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = PREV_DATA_DIR;
    if (TMP_DATA_DIR && fs.existsSync(TMP_DATA_DIR)) {
      fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
    }
  });

  it("allows tenant ADMIN & tenant-confined SUPER_ADMIN unlimited devices/browsers and rejects cross-tenant tokens", async () => {
    // Tenant SUPER_ADMIN binds 4 Windows + 3 Android + multiple web browsers with zero 409 lockouts
    for (let i = 1; i <= 4; i++) {
      const res = await seatsPOST(
        makeReq(SLUG_A, "/api/licensing/seats", "POST", {
          token: tokenSuperAdminA,
          body: {
            userEmail: superAdminEmailA,
            platform: "windows",
            clientType: "native",
            deviceId: `SA-WIN-HWID-000${i}`,
            deviceName: `SA-Laptop-${i}`,
          },
        })
      );
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.success, true);
      assert.notEqual(json.seat_status, "PENDING_APPROVAL");
    }

    for (let i = 1; i <= 3; i++) {
      const res = await seatsPOST(
        makeReq(SLUG_A, "/api/licensing/seats", "POST", {
          token: tokenSuperAdminA,
          body: {
            userEmail: superAdminEmailA,
            platform: "android",
            clientType: "native",
            deviceId: `SA-AND-HWID-000${i}`,
            deviceName: `SA-Phone-${i}`,
          },
        })
      );
      assert.equal(res.status, 200);
    }

    // Tenant ADMIN role binds 5 Windows devices + web browsers with zero 409 lockouts
    for (let i = 1; i <= 5; i++) {
      const res = await seatsPOST(
        makeReq(SLUG_A, "/api/licensing/seats", "POST", {
          token: tokenAdminA,
          body: {
            userEmail: adminEmailA,
            platform: "windows",
            clientType: "native",
            deviceId: `ADMIN-WIN-HWID-000${i}`,
            deviceName: `Admin-PC-${i}`,
          },
        })
      );
      assert.equal(res.status, 200);
    }

    const webRes = await seatsPOST(
      makeReq(SLUG_A, "/api/licensing/seats", "POST", {
        token: tokenAdminA,
        body: {
          userEmail: adminEmailA,
          platform: "web",
          clientType: "web",
          deviceId: "BROWSER-CHROME-1234",
        },
      })
    );
    assert.equal(webRes.status, 200);
    const webJson = await webRes.json();
    assert.equal(webJson.seat_status, "REFRESHED");

    // Direct bindSeat with explicit userRole="ADMIN" bypasses per-user device limits
    const memAdminStore = new MemorySeatStore();
    for (let i = 1; i <= 5; i++) {
      const adminBind = await bindSeat(memAdminStore, { maxUsers: 1, perUserDevices: { windows: 1, android: 1 } }, {
        licenseId: "UAS-ADMIN-TEST",
        userEmail: "tenant-admin@test.local",
        platform: "windows",
        hwid: `MEM-ADMIN-WIN-${i}`,
        userRole: "ADMIN",
      });
      assert.equal(adminBind.ok, true);
      if (adminBind.ok) {
        assert.notEqual(adminBind.status, "PENDING_APPROVAL");
      }
    }

    // Cross-tenant token confinement: Tenant B SUPER_ADMIN token is denied on Tenant A
    const crossGet = await seatsGET(
      makeReq(SLUG_A, "/api/licensing/seats", "GET", { token: tokenAdminB })
    );
    assert.equal(crossGet.status, 403);

    const crossReview = await reviewPOST(
      makeReq(SLUG_A, "/api/licensing/seats/review", "POST", {
        token: tokenAdminB,
        body: {
          action: "APPROVE",
          userEmail: staffEmailA,
          platform: "windows",
          deviceId: "ANY-HWID-1234",
        },
      })
    );
    assert.equal(crossReview.status, 403);
  });

  it("auto-binds standard user 1st device, keeps WEB-* non-destructive, queues 2nd+ as PENDING_APPROVAL, and completes approve/reject/revoke + audit trail", async () => {
    // 1) Standard user 1st Windows device auto-binds
    const firstWin = await seatsPOST(
      makeReq(SLUG_A, "/api/licensing/seats", "POST", {
        token: tokenStaffA,
        userAgent: "UAS-Desktop/2.0 Windows",
        ip: "10.10.1.11",
        body: {
          userEmail: staffEmailA,
          platform: "windows",
          clientType: "native",
          deviceId: "STAFF-WIN-HWID-001",
          deviceName: "Staff Primary PC",
        },
      })
    );
    assert.equal(firstWin.status, 200);
    const firstJson = await firstWin.json();
    assert.equal(firstJson.seat_status, "CREATED");
    assert.equal(firstJson.binding?.hwid, "STAFF-WIN-HWID-001");

    // 2) Switching browsers (WEB-*) must refresh cleanly without overwriting STAFF-WIN-HWID-001
    const webSwitch = await seatsPOST(
      makeReq(SLUG_A, "/api/licensing/seats", "POST", {
        token: tokenStaffA,
        body: {
          userEmail: staffEmailA,
          platform: "windows",
          clientType: "web",
          deviceId: "CHROME-SESSION-8888",
        },
      })
    );
    assert.equal(webSwitch.status, 200);
    const webSwitchJson = await webSwitch.json();
    assert.equal(webSwitchJson.seat_status, "REFRESHED");
    assert.equal(webSwitchJson.binding?.hwid, "STAFF-WIN-HWID-001");

    // 3) Standard user presents 2nd hardware device -> PENDING_APPROVAL (HTTP 200, never hard 409)
    const secondWin = await seatsPOST(
      makeReq(SLUG_A, "/api/licensing/seats", "POST", {
        token: tokenStaffA,
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64) Edge/130.0",
        ip: "10.10.1.22",
        body: {
          userEmail: staffEmailA,
          platform: "windows",
          clientType: "native",
          deviceId: "STAFF-WIN-HWID-002",
          deviceName: "Staff Home Laptop",
        },
      })
    );
    assert.equal(secondWin.status, 200);
    const secondJson = await secondWin.json();
    assert.equal(secondJson.success, true);
    assert.equal(secondJson.seat_status, "PENDING_APPROVAL");
    assert.equal(secondJson.pending_approval, true);
    assert.equal(secondJson.device_request?.deviceId, "STAFF-WIN-HWID-002");
    assert.equal(secondJson.device_request?.hwid, "STAFF-WIN-HWID-002");
    assert.equal(secondJson.device_request?.deviceName, "Staff Home Laptop");
    assert.equal(secondJson.device_request?.platform, "windows");
    assert.equal(secondJson.device_request?.ipAddress, "10.10.1.22");
    assert.match(String(secondJson.device_request?.userAgent || ""), /Edge\/130/);
    assert.equal(secondJson.device_request?.status, "PENDING_APPROVAL");
    assert.equal(secondJson.device_request?.reviewedBy, null);
    assert.equal(secondJson.device_request?.reviewedAt, null);
    assert.ok(secondJson.device_request?.requestedAt);
    assert.ok(secondJson.device_request?.lastSeenAt);

    // 4) Standard user also queues a 3rd hardware device to test rejection
    const thirdWin = await seatsPOST(
      makeReq(SLUG_A, "/api/licensing/seats", "POST", {
        token: tokenStaffA,
        userAgent: "UAS-Desktop/2.0 Unknown",
        ip: "10.10.1.33",
        body: {
          userEmail: staffEmailA,
          platform: "windows",
          clientType: "native",
          deviceId: "STAFF-WIN-HWID-003",
          deviceName: "Staff Suspect PC",
        },
      })
    );
    assert.equal(thirdWin.status, 200);
    const thirdJson = await thirdWin.json();
    assert.equal(thirdJson.seat_status, "PENDING_APPROVAL");

    // Standard user GET /api/licensing/seats sees can_manage=false and their own my_requests
    const staffGet = await seatsGET(
      makeReq(SLUG_A, "/api/licensing/seats", "GET", { token: tokenStaffA })
    );
    assert.equal(staffGet.status, 200);
    const staffGetJson = await staffGet.json();
    assert.equal(staffGetJson.can_manage, false);
    assert.equal(staffGetJson.usage?.users, undefined);
    assert.equal(staffGetJson.my_requests?.length, 2);

    // Standard user cannot call /api/licensing/seats/review -> 403
    const staffReviewBlocked = await reviewPOST(
      makeReq(SLUG_A, "/api/licensing/seats/review", "POST", {
        token: tokenStaffA,
        body: {
          action: "APPROVE",
          userEmail: staffEmailA,
          platform: "windows",
          deviceId: "STAFF-WIN-HWID-002",
        },
      })
    );
    assert.equal(staffReviewBlocked.status, 403);

    // 5) Tenant ADMIN lists pending devices via GET /api/licensing/seats/review
    const adminQueue = await reviewGET(
      makeReq(SLUG_A, "/api/licensing/seats/review", "GET", { token: tokenAdminA })
    );
    assert.equal(adminQueue.status, 200);
    const adminQueueJson = await adminQueue.json();
    assert.equal(adminQueueJson.usage?.pendingRequests?.length, 2);

    // 6) Tenant ADMIN approves 2nd device -> binds cleanly & records reviewer + timestamp
    const approveRes = await reviewPOST(
      makeReq(SLUG_A, "/api/licensing/seats/review", "POST", {
        token: tokenAdminA,
        body: {
          action: "APPROVE",
          userEmail: staffEmailA,
          platform: "windows",
          deviceId: "STAFF-WIN-HWID-002",
        },
      })
    );
    assert.equal(approveRes.status, 200);
    const approveJson = await approveRes.json();
    assert.equal(approveJson.device_request?.status, "APPROVED");
    assert.ok(approveJson.device_request?.reviewedBy);
    assert.ok(approveJson.device_request?.reviewedAt);
    assert.ok(String(approveJson.binding?.hwid || "").includes("STAFF-WIN-HWID-001"));
    assert.ok(String(approveJson.binding?.hwid || "").includes("STAFF-WIN-HWID-002"));

    // Subsequent login/bind from approved 2nd device succeeds with REFRESHED
    const retryApproved = await seatsPOST(
      makeReq(SLUG_A, "/api/licensing/seats", "POST", {
        token: tokenStaffA,
        body: {
          userEmail: staffEmailA,
          platform: "windows",
          clientType: "native",
          deviceId: "STAFF-WIN-HWID-002",
        },
      })
    );
    assert.equal(retryApproved.status, 200);
    assert.equal((await retryApproved.json()).seat_status, "REFRESHED");

    // 7) Tenant ADMIN rejects 3rd device -> subsequent attempt gets 403 DEVICE_REJECTED
    const rejectRes = await reviewPOST(
      makeReq(SLUG_A, "/api/licensing/seats/review", "POST", {
        token: tokenAdminA,
        body: {
          action: "REJECT",
          userEmail: staffEmailA,
          platform: "windows",
          deviceId: "STAFF-WIN-HWID-003",
          reason: "Unrecognized terminal",
        },
      })
    );
    assert.equal(rejectRes.status, 200);
    const rejectJson = await rejectRes.json();
    assert.equal(rejectJson.device_request?.status, "REJECTED");
    assert.ok(rejectJson.device_request?.reviewedBy);
    assert.ok(rejectJson.device_request?.reviewedAt);

    const retryRejected = await seatsPOST(
      makeReq(SLUG_A, "/api/licensing/seats", "POST", {
        token: tokenStaffA,
        body: {
          userEmail: staffEmailA,
          platform: "windows",
          clientType: "native",
          deviceId: "STAFF-WIN-HWID-003",
        },
      })
    );
    assert.equal(retryRejected.status, 403);
    assert.equal((await retryRejected.json()).code, "DEVICE_REJECTED");

    // 8) Tenant ADMIN revokes 2nd device -> keeps 1st device active and blocks 2nd with 403 DEVICE_REVOKED
    const revokeRes = await reviewPOST(
      makeReq(SLUG_A, "/api/licensing/seats/review", "POST", {
        token: tokenAdminA,
        body: {
          action: "REVOKE",
          userEmail: staffEmailA,
          platform: "windows",
          deviceId: "STAFF-WIN-HWID-002",
          reason: "Lost laptop",
        },
      })
    );
    assert.equal(revokeRes.status, 200);
    const revokeJson = await revokeRes.json();
    assert.equal(revokeJson.device_request?.status, "REVOKED");
    assert.equal(revokeJson.binding?.hwid, "STAFF-WIN-HWID-001");
    assert.equal(revokeJson.binding?.active, true);

    const retryRevoked = await seatsPOST(
      makeReq(SLUG_A, "/api/licensing/seats", "POST", {
        token: tokenStaffA,
        body: {
          userEmail: staffEmailA,
          platform: "windows",
          clientType: "native",
          deviceId: "STAFF-WIN-HWID-002",
        },
      })
    );
    assert.equal(retryRevoked.status, 403);
    assert.equal((await retryRevoked.json()).code, "DEVICE_REVOKED");

    // 9) Verify structured tenant-scoped ImmutableAuditLog entries in Tenant A and zero leakage into Tenant B
    await runWithTenant(TENANT_A, async () => {
      const logs = await prisma.immutableAuditLog.findMany({
        where: { entityReference: { startsWith: `LicenseSeatDevice:UAS-DEVQ-A-${TS}` } },
        orderBy: { createdAt: "asc" },
      });
      assert.equal(logs.length, 3);
      assert.ok(logs.some((l) => l.details.includes("action=APPROVE") && l.details.includes(`tenant=${SLUG_A}`)));
      assert.ok(logs.some((l) => l.details.includes("action=REJECT") && l.details.includes(`tenant=${SLUG_A}`)));
      assert.ok(logs.some((l) => l.details.includes("action=REVOKE") && l.details.includes(`tenant=${SLUG_A}`)));
    });

    await runWithTenant(TENANT_B, async () => {
      const leakedLogs = await prisma.immutableAuditLog.count({
        where: { entityReference: { startsWith: `LicenseSeatDevice:UAS-DEVQ-A-${TS}` } },
      });
      assert.equal(leakedLogs, 0);
    });
  });
});
