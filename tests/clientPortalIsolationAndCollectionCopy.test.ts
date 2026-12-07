import "./_guardProdDb";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { issueSessionToken } from "../src/lib/authSession";
import { CLIENT_PORTAL_TOKEN_HEADER } from "../src/lib/clientPortal/clientAuth";
import { canonicalizeLicensePayload, type UasSignedLicense } from "../src/lib/licensing";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/serverBootstrap";
import {
  ensureTenantRegistered,
  normalizeTenantId,
  resetTenantClientsForTests,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { POST as licensingActivatePOST } from "../src/app/api/licensing/activate/route";
import { GET as portalConfigGET } from "../src/app/api/client-portal/config/route";
import { GET as portalCatalogGET } from "../src/app/api/client-portal/catalog/route";
import { POST as portalRegisterPOST } from "../src/app/api/client-portal/register/route";
import { POST as portalLoginPOST } from "../src/app/api/client-portal/login/route";
import { GET as portalMeGET } from "../src/app/api/client-portal/me/route";
import { GET as portalTenantsGET } from "../src/app/api/client-portal/tenants/route";
import { POST as portalSwitchPOST } from "../src/app/api/client-portal/switch-tenant/route";
import { POST as adminClientsPOST } from "../src/app/api/portal-admin/clients/route";
import {
  ensurePostgresWave1IntegrityConstraintsAndTriggers,
  resolveTenantSchemaName,
} from "../src/lib/tenant/tenantDbManager";

function makeSignedLicense(slug: string, nameAr: string, nameEn: string): UasSignedLicense {
  const privPath = path.join(process.cwd(), "keys", "uas-license-private.pem");
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, "utf8"));
  const licPayload = {
    license_id: `UAS-ISO-${slug}-${Date.now()}`,
    customer_name: nameAr,
    company_name: nameAr,
    name_ar: nameAr,
    name_en: nameEn,
    tenant_slug: slug,
    tenant_url: `https://${slug}.trading-ye.online`,
    hwid: "*",
    allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
    max_branches: 5,
    max_lan_seats: 10,
    max_users: 10,
    per_user_devices: { windows: 1, android: 1 },
    issued_at: new Date(Date.now() - 60_000).toISOString(),
    expires_at: new Date(Date.now() + 86400_000 * 30).toISOString(),
  };
  const signature = crypto
    .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), privateKey)
    .toString("base64");
  return { ...licPayload, signature };
}

describe("Client Portal Single-Tenant Isolation & Collection Channel Commercial Arabic", () => {
  const suffix = Date.now().toString().slice(-6);
  const slugA = `alnsyry-iso-${suffix}`;
  const idA = normalizeTenantId(slugA);
  const hostA = `${slugA}.trading-ye.online`;

  const slugB = `kamel-iso-${suffix}`;
  const idB = normalizeTenantId(slugB);
  const hostB = `${slugB}.trading-ye.online`;

  const sharedPhone = `77${suffix}99`.slice(0, 9);
  const sharedEmail = `client.${suffix}@example.ye`;
  const clientPass = "ClientIso@2026";

  let staffTokenA = "";
  let staffTokenB = "";
  let clientTokenA = "";
  let primaryAccountAId = "";
  let secondaryAccountAId = "";

  after(async () => {
    unregisterTenant(idA);
    unregisterTenant(idB);
    await resetTenantClientsForTests();
  });

  async function seedTenant(slug: string, tenantId: string, nameAr: string, nameEn: string) {
    ensureTenantRegistered(tenantId, nameAr, {
      slug,
      nameAr,
      nameEn,
      isolationMode: "SCHEMA",
    });

    let adminToken = "";
    await runWithTenant(tenantId, async () => {
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        update: { tenantSlug: slug, legalNameAr: nameAr, legalNameEn: nameEn, isConfigured: true },
        create: { id: "default", tenantSlug: slug, legalNameAr: nameAr, legalNameEn: nameEn, isConfigured: true },
      });

      const u = await prisma.user.upsert({
        where: { id: "u1" },
        update: { role: "SUPER_ADMIN", active: true, isActive: true },
        create: {
          id: "u1",
          username: `sa_${slug}`,
          email: `sa@${slug}.test`,
          passwordHash: hashPassword("AdminPass@2026"),
          role: "SUPER_ADMIN",
          name: "Tenant Admin",
          fullName: "Tenant Admin",
          displayName: "Tenant Admin",
          active: true,
          isActive: true,
        },
      });
      adminToken = issueSessionToken({
        userId: u.id,
        userRole: "SUPER_ADMIN",
        tenantId,
      });
    });

    const signed = makeSignedLicense(slug, nameAr, nameEn);
    const actRes = await licensingActivatePOST(
      new NextRequest(`https://${slug}.trading-ye.online/api/licensing/activate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: `${slug}.trading-ye.online`,
          "x-forwarded-host": `${slug}.trading-ye.online`,
        },
        body: JSON.stringify({
          licenseFileContent: JSON.stringify(signed),
          userEmail: `sa@${slug}.trading-ye.online`,
          platform: "windows",
        }),
      })
    );
    assert.equal(actRes.status, 200);
    return adminToken;
  }

  it("1. Replaces literal collection wording with natural commercial Arabic and removes منشآتي UI", () => {
    const adminPanel = fs.readFileSync(
      path.join(process.cwd(), "src/components/portal-admin/TenantClientPortalAdminPanel.tsx"),
      "utf8"
    );
    const paymentGate = fs.readFileSync(
      path.join(process.cwd(), "src/components/portal-admin/PortalAdminPaymentGateSection.tsx"),
      "utf8"
    );
    const portalPayments = fs.readFileSync(
      path.join(process.cwd(), "src/components/client-portal/ClientPaymentsSection.tsx"),
      "utf8"
    );
    const portalApp = fs.readFileSync(
      path.join(process.cwd(), "src/components/client-portal/ClientPortalApp.tsx"),
      "utf8"
    );

    assert.equal(adminPanel.includes("قنوات وحسابات التحصيل"), true);
    assert.equal(paymentGate.includes("إعداد قنوات وحسابات التحصيل"), true);
    assert.equal(portalPayments.includes("حسابات وقنوات السداد المعتمدة"), true);

    for (const forbidden of [
      "بوابات وحسابات الاستلام",
      "إعداد بوابات وحسابات الاستلام للمنشأة",
      "منشآتي ومساحات العمل المسجلة",
      "الانضمام السريع لمنشأة أخرى",
    ]) {
      assert.equal(adminPanel.includes(forbidden), false, `Found forbidden phrase: ${forbidden}`);
      assert.equal(paymentGate.includes(forbidden), false, `Found forbidden phrase: ${forbidden}`);
      assert.equal(portalApp.includes(forbidden), false, `Found forbidden phrase: ${forbidden}`);
    }
  });

  it("2. Blocks cross-tenant directory listing & workspace switching in /api/client-portal/*", async () => {
    staffTokenA = await seedTenant(slugA, idA, "مؤسسة النصيري التجارية", "Al-Nsyry Trading");
    staffTokenB = await seedTenant(slugB, idB, "شركة كامل التجارية", "Kamel Trading");

    // Register same phone/email on BOTH Tenant A and Tenant B
    const regA = await (
      await portalRegisterPOST(
        new NextRequest(`https://${hostA}/api/client-portal/register`, {
          method: "POST",
          headers: { host: hostA, "x-forwarded-host": hostA, "content-type": "application/json" },
          body: JSON.stringify({
            fullName: "تاجر الجملة أ",
            phone: sharedPhone,
            email: sharedEmail,
            password: clientPass,
            clientType: "WHOLESALE",
          }),
        })
      )
    ).json();
    assert.equal(regA.success, true);
    primaryAccountAId = regA.account.id;

    await adminClientsPOST(
      new NextRequest(`https://${hostA}/api/portal-admin/clients`, {
        method: "POST",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
          "content-type": "application/json",
          cookie: `uas_session=${encodeURIComponent(staffTokenA)}`,
        },
        body: JSON.stringify({
          clientAccountId: primaryAccountAId,
          action: "APPROVE",
          creditLimit: 250000,
        }),
      })
    );

    const regB = await (
      await portalRegisterPOST(
        new NextRequest(`https://${hostB}/api/client-portal/register`, {
          method: "POST",
          headers: { host: hostB, "x-forwarded-host": hostB, "content-type": "application/json" },
          body: JSON.stringify({
            fullName: "تاجر الجملة ب",
            phone: sharedPhone,
            email: sharedEmail,
            password: clientPass,
            clientType: "WHOLESALE",
          }),
        })
      )
    ).json();
    assert.equal(regB.success, true);

    await adminClientsPOST(
      new NextRequest(`https://${hostB}/api/portal-admin/clients`, {
        method: "POST",
        headers: {
          host: hostB,
          "x-forwarded-host": hostB,
          "content-type": "application/json",
          cookie: `uas_session=${encodeURIComponent(staffTokenB)}`,
        },
        body: JSON.stringify({
          clientAccountId: regB.account.id,
          action: "APPROVE",
          creditLimit: 500000,
        }),
      })
    );

    // Log in on Tenant A
    const loginRes = await portalLoginPOST(
      new NextRequest(`https://${hostA}/api/client-portal/login`, {
        method: "POST",
        headers: { host: hostA, "x-forwarded-host": hostA, "content-type": "application/json" },
        body: JSON.stringify({ identifier: sharedPhone, password: clientPass }),
      })
    );
    assert.equal(loginRes.status, 200);
    clientTokenA = (await loginRes.json()).token;

    // /api/client-portal/me returns only Tenant A in memberships
    const meRes = await portalMeGET(
      new NextRequest(`https://${hostA}/api/client-portal/me`, {
        method: "GET",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
          [CLIENT_PORTAL_TOKEN_HEADER]: clientTokenA,
        },
      })
    );
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(
      (meBody.memberships as Array<{ tenantSlug: string }>).every((m) => m.tenantSlug === slugA),
      true
    );

    // /api/client-portal/tenants never leaks Tenant B, default, or availableTenants
    const tenantsRes = await portalTenantsGET(
      new NextRequest(`https://${hostA}/api/client-portal/tenants`, {
        method: "GET",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
          [CLIENT_PORTAL_TOKEN_HEADER]: clientTokenA,
        },
      })
    );
    assert.equal(tenantsRes.status, 200);
    const tenantsBody = await tenantsRes.json();
    assert.equal(tenantsBody.activeTenantSlug, slugA);
    assert.equal((tenantsBody.availableTenants as unknown[]).length, 0);
    assert.equal(tenantsBody.subAccounts.length, 1);
    assert.equal(
      (tenantsBody.memberships as Array<{ tenantSlug: string }>).every((m) => m.tenantSlug === slugA),
      true
    );

    // Switching or quick-joining another tenant returns 403 CROSS_TENANT_SWITCH_DISABLED
    for (const payload of [
      { targetTenantSlug: slugB },
      { targetTenantSlug: "default" },
      { targetTenantSlug: `nonexistent-${suffix}`, joinIfMissing: true },
    ]) {
      const switchRes = await portalSwitchPOST(
        new NextRequest(`https://${hostA}/api/client-portal/switch-tenant`, {
          method: "POST",
          headers: {
            host: hostA,
            "x-forwarded-host": hostA,
            "content-type": "application/json",
            [CLIENT_PORTAL_TOKEN_HEADER]: clientTokenA,
          },
          body: JSON.stringify(payload),
        })
      );
      assert.equal(switchRes.status, 403);
      assert.equal((await switchRes.json()).code, "CROSS_TENANT_SWITCH_DISABLED");
    }
  });

  it("3. Allows switching strictly between same-tenant client sub-accounts when multiple exist", async () => {
    await runWithTenant(idA, async () => {
      const arAcc = await prisma.account.create({
        data: {
          code: `1121${suffix}`,
          nameAr: "ذمم فرع الجملة الثاني",
          nameEn: "AR Branch 2",
          type: "ASSET",
          level: 5,
          isPosting: true,
        },
      });
      const branchCust = await prisma.customer.create({
        data: {
          tenantSlug: slugA,
          code: `CUST-BR2-${suffix}`,
          name: "فرع الجملة الثاني",
          nameAr: "فرع الجملة الثاني",
          phone: sharedPhone,
          creditLimit: 900000,
          accountId: arAcc.id,
        },
      });
      const primary = await prisma.clientPortalAccount.findUniqueOrThrow({
        where: { id: primaryAccountAId },
        select: { globalClientId: true },
      });
      const subAcc = await prisma.clientPortalAccount.create({
        data: {
          tenantSlug: slugA,
          globalClientId: primary.globalClientId,
          customerId: branchCust.id,
          fullName: "فرع الجملة الثاني",
          tradeName: "فرع الجملة - الحديدة",
          phone: `${sharedPhone}01`,
          normalizedPhone: `${sharedPhone}01`,
          email: `branch2.${sharedEmail}`,
          normalizedEmail: `branch2.${sharedEmail}`,
          passwordHash: hashPassword(clientPass),
          clientType: "WHOLESALE",
          preferredPickup: "المستودع",
          status: "ACTIVE",
        },
      });
      secondaryAccountAId = subAcc.id;
    });

    const tenantsRes = await portalTenantsGET(
      new NextRequest(`https://${hostA}/api/client-portal/tenants`, {
        method: "GET",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
          [CLIENT_PORTAL_TOKEN_HEADER]: clientTokenA,
        },
      })
    );
    assert.equal(tenantsRes.status, 200);
    const tenantsBody = await tenantsRes.json();
    assert.equal(tenantsBody.subAccounts.length, 2);
    assert.equal(
      (tenantsBody.subAccounts as Array<{ tenantSlug: string }>).every((sa) => sa.tenantSlug === slugA),
      true
    );

    const switchSubRes = await portalSwitchPOST(
      new NextRequest(`https://${hostA}/api/client-portal/switch-tenant`, {
        method: "POST",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
          "content-type": "application/json",
          [CLIENT_PORTAL_TOKEN_HEADER]: clientTokenA,
        },
        body: JSON.stringify({
          targetTenantSlug: slugA,
          targetClientAccountId: secondaryAccountAId,
        }),
      })
    );
    assert.equal(switchSubRes.status, 200);
    const switchSubBody = await switchSubRes.json();
    assert.equal(switchSubBody.tenantSlug, slugA);
    assert.equal(switchSubBody.account.id, secondaryAccountAId);
    assert.equal(switchSubBody.account.creditLimit, 900000);
  });

  it("4. Serves commercial config/catalog, clean 400/401 auth errors, and idempotent Wave 1 trigger checks", async () => {
    const cfgRes = await portalConfigGET(
      new NextRequest(`https://${hostA}/api/client-portal/config?sector=COMMERCIAL`, {
        method: "GET",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
        },
      })
    );
    assert.equal(cfgRes.status, 200);
    const cfgBody = await cfgRes.json();
    assert.equal(cfgBody.tenantSlug, slugA);

    const catRes = await portalCatalogGET(
      new NextRequest(`https://${hostA}/api/client-portal/catalog?sector=COMMERCIAL`, {
        method: "GET",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
        },
      })
    );
    assert.equal(catRes.status, 200);
    const catBody = await catRes.json();
    assert.equal(catBody.success, true);
    assert.equal(catBody.tenantSlug, slugA);

    const unauthMeRes = await portalMeGET(
      new NextRequest(`https://${hostA}/api/client-portal/me`, {
        method: "GET",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
        },
      })
    );
    assert.equal(unauthMeRes.status, 401);
    const unauthMeBody = await unauthMeRes.json();
    assert.equal(typeof unauthMeBody.error, "string");

    const invalidMeRes = await portalMeGET(
      new NextRequest(`https://${hostA}/api/client-portal/me`, {
        method: "GET",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
          [CLIENT_PORTAL_TOKEN_HEADER]: "invalid.token.value",
        },
      })
    );
    assert.equal(invalidMeRes.status, 401);

    const badLoginRes = await portalLoginPOST(
      new NextRequest(`https://${hostA}/api/client-portal/login`, {
        method: "POST",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
          "content-type": "application/json",
        },
        body: JSON.stringify({ identifier: "770000000", password: "wrong-password" }),
      })
    );
    assert.equal(badLoginRes.status, 401);
    const badLoginBody = await badLoginRes.json();
    assert.equal(typeof badLoginBody.error, "string");

    const emptyLoginRes = await portalLoginPOST(
      new NextRequest(`https://${hostA}/api/client-portal/login`, {
        method: "POST",
        headers: {
          host: hostA,
          "x-forwarded-host": hostA,
          "content-type": "application/json",
        },
        body: JSON.stringify({ identifier: "", password: "" }),
      })
    );
    assert.equal(emptyLoginRes.status, 400);

    await runWithTenant(idA, async () => {
      await ensurePostgresWave1IntegrityConstraintsAndTriggers(
        prisma,
        resolveTenantSchemaName(idA)
      );
    });
  });
});
