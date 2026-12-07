import "./_guardProdDb";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { issueSessionToken } from "../src/lib/authSession";
import { isAllowedCorsOrigin } from "../src/lib/cors";
import { canonicalizeLicensePayload, type UasSignedLicense } from "../src/lib/licensing";
import { prisma } from "../src/lib/prisma";
import { proxy } from "../src/proxy";
import {
  buildCustomDomainNginxConfig,
  ensureTenantRegistered,
  extractTenantResolutionFromRequest,
  normalizeAndValidateCustomDomain,
  normalizeTenantId,
  resetCustomDomainCacheForTests,
  resetTenantClientsForTests,
  runWithTenant,
  setCustomDomainDnsResolverForTests,
  setCustomDomainProvisionerForTests,
  unregisterTenant,
} from "../src/lib/tenant";
import { POST as licensingActivatePOST } from "../src/app/api/licensing/activate/route";
import { GET as publicTenantBrandingGET } from "../src/app/api/public/tenant-branding/route";
import {
  GET as domainsGET,
  POST as domainsPOST,
} from "../src/app/api/tenant/domains/route";
import { POST as domainVerifyPOST } from "../src/app/api/tenant/domains/[id]/verify/route";
import { POST as domainActivatePOST } from "../src/app/api/tenant/domains/[id]/activate/route";
import { DELETE as domainDELETE } from "../src/app/api/tenant/domains/[id]/route";

function makeSignedLicense(
  slug: string,
  companyNameAr: string,
  companyNameEn: string
): UasSignedLicense {
  const privPath = path.join(process.cwd(), "keys", "uas-license-private.pem");
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, "utf8"));
  const licPayload = {
    license_id: `UAS-DOM-${slug}-${Date.now()}`,
    customer_name: companyNameAr,
    company_name: companyNameAr,
    name_ar: companyNameAr,
    name_en: companyNameEn,
    tenant_slug: slug,
    tenant_url: `https://${slug}.trading-ye.online`,
    hwid: "*",
    allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
    max_branches: 3,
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

describe("Enterprise Expansion Phase B: Custom Domain Hosting & Proxy Isolation", () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const slugA = `acme-dom-${uniqueSuffix}`;
  const idA = normalizeTenantId(slugA);
  const hostA = `${slugA}.trading-ye.online`;

  const slugB = `beta-dom-${uniqueSuffix}`;
  const idB = normalizeTenantId(slugB);
  const hostB = `${slugB}.trading-ye.online`;

  const customDomain = `erp.acme-${uniqueSuffix}.example`;
  const tmpNginxRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ty-phaseb-nginx-"));
  const availDir = path.join(tmpNginxRoot, "sites-available");
  const enabledDir = path.join(tmpNginxRoot, "sites-enabled");
  const prevAvail = process.env.CUSTOM_DOMAIN_NGINX_AVAILABLE_DIR;
  const prevEnabled = process.env.CUSTOM_DOMAIN_NGINX_ENABLED_DIR;
  const prevCertbot = process.env.ENABLE_AUTO_CERTBOT;

  process.env.CUSTOM_DOMAIN_NGINX_AVAILABLE_DIR = availDir;
  process.env.CUSTOM_DOMAIN_NGINX_ENABLED_DIR = enabledDir;

  after(async () => {
    setCustomDomainDnsResolverForTests(null);
    setCustomDomainProvisionerForTests(null);
    resetCustomDomainCacheForTests();
    if (prevAvail === undefined) delete process.env.CUSTOM_DOMAIN_NGINX_AVAILABLE_DIR;
    else process.env.CUSTOM_DOMAIN_NGINX_AVAILABLE_DIR = prevAvail;
    if (prevEnabled === undefined) delete process.env.CUSTOM_DOMAIN_NGINX_ENABLED_DIR;
    else process.env.CUSTOM_DOMAIN_NGINX_ENABLED_DIR = prevEnabled;
    if (prevCertbot === undefined) delete process.env.ENABLE_AUTO_CERTBOT;
    else process.env.ENABLE_AUTO_CERTBOT = prevCertbot;
    fs.rmSync(tmpNginxRoot, { recursive: true, force: true });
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

    await runWithTenant(tenantId, async () => {
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        update: {
          tenantSlug: slug,
          legalNameAr: nameAr,
          legalNameEn: nameEn,
          whiteLabelEnabled: true,
          brandDisplayNameAr: nameAr,
          brandDisplayNameEn: nameEn,
          brandShortMark: slug.slice(0, 2).toUpperCase(),
          primaryColor: "#0f766e",
          isConfigured: true,
        },
        create: {
          id: "default",
          tenantSlug: slug,
          legalNameAr: nameAr,
          legalNameEn: nameEn,
          whiteLabelEnabled: true,
          brandDisplayNameAr: nameAr,
          brandDisplayNameEn: nameEn,
          brandShortMark: slug.slice(0, 2).toUpperCase(),
          primaryColor: "#0f766e",
          isConfigured: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u1" },
        update: { role: "SUPER_ADMIN", active: true, isActive: true },
        create: {
          id: "u1",
          username: `sa_${slug}`,
          email: `sa@${slug}.test`,
          passwordHash: "hash",
          role: "SUPER_ADMIN",
          name: "Tenant Admin",
          fullName: "Tenant Admin",
          displayName: "Tenant Admin",
          active: true,
          isActive: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u-settings" },
        update: {
          role: "FIELD_ACCOUNTANT",
          useCustomPermissions: true,
          customPermissionsJson: JSON.stringify({ canManageSettings: true }),
          active: true,
          isActive: true,
        },
        create: {
          id: "u-settings",
          username: `mgr_${slug}`,
          email: `mgr@${slug}.test`,
          passwordHash: "hash",
          role: "FIELD_ACCOUNTANT",
          name: "Settings Manager",
          fullName: "Settings Manager",
          displayName: "Settings Manager",
          useCustomPermissions: true,
          customPermissionsJson: JSON.stringify({ canManageSettings: true }),
          active: true,
          isActive: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u-aud" },
        update: { role: "EXTERNAL_AUDITOR", active: true, isActive: true },
        create: {
          id: "u-aud",
          username: `aud_${slug}`,
          email: `aud@${slug}.test`,
          passwordHash: "hash",
          role: "EXTERNAL_AUDITOR",
          name: "Auditor",
          fullName: "Auditor",
          displayName: "Auditor",
          active: true,
          isActive: true,
        },
      });
    });

    const signed = makeSignedLicense(slug, nameAr, nameEn);
    const actRes = await licensingActivatePOST(
      new NextRequest(`https://${slug}.trading-ye.online/api/licensing/activate`, {
        method: "POST",
        headers: {
          host: `${slug}.trading-ye.online`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          licenseFileContent: JSON.stringify(signed),
          userEmail: `sa@${slug}.trading-ye.online`,
          platform: "windows",
        }),
      })
    );
    assert.equal(actRes.status, 200);
  }

  it("1. Rejects reserved, platform, IP, localhost, and Nginx-unsafe domains while normalizing valid FQDNs", () => {
    const rejected = [
      "",
      "trading-ye.online",
      "www.trading-ye.online",
      "adminportal.trading-ye.online",
      "shop.trading-ye.online",
      "qat.world",
      "coop.qat.world",
      "localhost",
      "sub.localhost",
      "127.0.0.1",
      "199.247.0.53",
      "[::1]",
      "https://erp.acme.com",
      "erp.acme.com/path",
      "erp.acme.com; server_name evil.com",
      "singlelabel",
    ];

    for (const candidate of rejected) {
      const res = normalizeAndValidateCustomDomain(candidate);
      assert.equal(res.valid, false, `Expected invalid for "${candidate}"`);
    }

    const ok = normalizeAndValidateCustomDomain("  ERP.AlNukhba-Trade.COM.  ");
    assert.equal(ok.valid, true);
    assert.equal(ok.domain, "erp.alnukhba-trade.com");
  });

  it("2. Enforces RBAC, idempotency, uniqueness, DNS verification, Nginx rollback & Auto-Certbot activation", async () => {
    await seedTenant(slugA, idA, "شركة النخبة التجارية", "Acme Trading Co");
    await seedTenant(slugB, idB, "شركة بيتا التجارية", "Beta Commerce Co");

    const saTokenA = issueSessionToken({
      userId: "u1",
      userRole: "SUPER_ADMIN",
      userDisplay: "Tenant Admin",
      tenantId: idA,
      deviceId: "dev-a1",
    });
    const settingsTokenA = issueSessionToken({
      userId: "u-settings",
      userRole: "FIELD_ACCOUNTANT",
      userDisplay: "Settings Manager",
      tenantId: idA,
      deviceId: "dev-a2",
    });
    const audTokenA = issueSessionToken({
      userId: "u-aud",
      userRole: "EXTERNAL_AUDITOR",
      userDisplay: "Auditor",
      tenantId: idA,
      deviceId: "dev-a3",
    });
    const saTokenB = issueSessionToken({
      userId: "u1",
      userRole: "SUPER_ADMIN",
      userDisplay: "Beta Admin",
      tenantId: idB,
      deviceId: "dev-b1",
    });

    // EXTERNAL_AUDITOR blocked from creating custom domains
    const audRes = await domainsPOST(
      new NextRequest(`https://${hostA}/api/tenant/domains`, {
        method: "POST",
        headers: {
          host: hostA,
          authorization: `Bearer ${audTokenA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ domain: customDomain }),
      })
    );
    assert.equal(audRes.status, 403);

    // Default workspace cannot claim custom domain
    const defaultToken = issueSessionToken({
      userId: "u1",
      userRole: "SUPER_ADMIN",
      userDisplay: "Root",
      tenantId: "default",
    });
    const defRes = await domainsPOST(
      new NextRequest("https://trading-ye.online/api/tenant/domains", {
        method: "POST",
        headers: {
          host: "trading-ye.online",
          authorization: `Bearer ${defaultToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ domain: customDomain }),
      })
    );
    assert.equal(defRes.status, 400);

    // Idempotent POST by canManageSettings user
    const createKey = `dom-create-${uniqueSuffix}`;
    const createReq = () =>
      new NextRequest(`https://${hostA}/api/tenant/domains`, {
        method: "POST",
        headers: {
          host: hostA,
          authorization: `Bearer ${settingsTokenA}`,
          "x-idempotency-key": createKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({ domain: `  ${customDomain.toUpperCase()}  ` }),
      });

    const createRes1 = await domainsPOST(createReq());
    assert.equal(createRes1.status, 201);
    const createdJson = await createRes1.json();
    assert.equal(createdJson.success, true);
    const domainId = createdJson.domain.id as string;
    const verificationToken = createdJson.domain.verificationToken as string;
    assert.equal(createdJson.domain.domain, customDomain);
    assert.equal(createdJson.domain.status, "PENDING_DNS");
    assert.equal(createdJson.domain.dnsInstructions.txtHost, `_uas-verify.${customDomain}`);

    // Replay returns same 201 without creating a duplicate row
    const createRes2 = await domainsPOST(createReq());
    assert.equal(createRes2.status, 201);
    const replayJson = await createRes2.json();
    assert.equal(replayJson.domain.id, domainId);

    // Cross-tenant attempt to claim the same domain -> 409 Conflict
    const conflictRes = await domainsPOST(
      new NextRequest(`https://${hostB}/api/tenant/domains`, {
        method: "POST",
        headers: {
          host: hostB,
          authorization: `Bearer ${saTokenB}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ domain: customDomain }),
      })
    );
    assert.equal(conflictRes.status, 409);

    // Cross-tenant verify/activate/delete targeting domainId -> 404
    const crossVerify = await domainVerifyPOST(
      new NextRequest(`https://${hostB}/api/tenant/domains/${domainId}/verify`, {
        method: "POST",
        headers: { host: hostB, authorization: `Bearer ${saTokenB}` },
      }),
      { params: Promise.resolve({ id: domainId }) }
    );
    assert.equal(crossVerify.status, 404);

    // Activate before DNS verification -> 409 Conflict
    const earlyActivate = await domainActivatePOST(
      new NextRequest(`https://${hostA}/api/tenant/domains/${domainId}/activate`, {
        method: "POST",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      }),
      { params: Promise.resolve({ id: domainId }) }
    );
    assert.equal(earlyActivate.status, 409);

    // Mock DNS mismatch -> 422 with diagnostic lastError
    setCustomDomainDnsResolverForTests({
      resolveTxt: async () => [["wrong-token"]],
      resolveCname: async () => ["unrelated.example.net"],
      resolve4: async () => ["1.2.3.4"],
    });
    const failVerifyRes = await domainVerifyPOST(
      new NextRequest(`https://${hostA}/api/tenant/domains/${domainId}/verify`, {
        method: "POST",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      }),
      { params: Promise.resolve({ id: domainId }) }
    );
    assert.equal(failVerifyRes.status, 422);
    const failVerifyJson = await failVerifyRes.json();
    assert.equal(failVerifyJson.code, "DNS_VERIFICATION_FAILED");
    assert.ok(failVerifyJson.domain.lastError);

    // Unverified custom domain MUST NOT route in proxy or tenant-branding
    const unverifiedBranding = await publicTenantBrandingGET(
      new NextRequest(`https://${customDomain}/api/public/tenant-branding`, {
        headers: { host: customDomain },
      })
    );
    assert.equal(unverifiedBranding.status, 404);

    // Mock matching TXT + CNAME -> 200 VERIFIED
    setCustomDomainDnsResolverForTests({
      resolveTxt: async (h) =>
        h === `_uas-verify.${customDomain}`
          ? [[`uas-domain-verify=${verificationToken}`]]
          : [],
      resolveCname: async (h) => (h === customDomain ? ["tenants.trading-ye.online"] : []),
      resolve4: async () => [],
    });
    const okVerifyRes = await domainVerifyPOST(
      new NextRequest(`https://${hostA}/api/tenant/domains/${domainId}/verify`, {
        method: "POST",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      }),
      { params: Promise.resolve({ id: domainId }) }
    );
    assert.equal(okVerifyRes.status, 200);
    const okVerifyJson = await okVerifyRes.json();
    assert.equal(okVerifyJson.domain.status, "VERIFIED");

    // Simulate nginx -t failure -> rollback ensures no broken file or symlink remains
    const siteFilename = `trading-ye-domain-${slugA}.conf`;
    setCustomDomainProvisionerForTests({
      testNginxConfig: () => {
        throw new Error("nginx: [emerg] synthetic test syntax error");
      },
      reloadNginx: () => {
        throw new Error("reload should not run when nginx -t fails");
      },
      certFilesExist: () => false,
    });
    const failedActivateRes = await domainActivatePOST(
      new NextRequest(`https://${hostA}/api/tenant/domains/${domainId}/activate`, {
        method: "POST",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      }),
      { params: Promise.resolve({ id: domainId }) }
    );
    assert.equal(failedActivateRes.status, 502);
    assert.equal(fs.existsSync(path.join(availDir, siteFilename)), false);
    assert.equal(fs.existsSync(path.join(enabledDir, siteFilename)), false);

    // Re-verify DNS after FAILED status so status returns to VERIFIED cleanly
    const reVerifyRes = await domainVerifyPOST(
      new NextRequest(`https://${hostA}/api/tenant/domains/${domainId}/verify`, {
        method: "POST",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      }),
      { params: Promise.resolve({ id: domainId }) }
    );
    assert.equal(reVerifyRes.status, 200);

    // Successful activation with ENABLE_AUTO_CERTBOT=true
    let nginxTested = 0;
    let nginxReloaded = 0;
    let certbotRanFor = "";
    process.env.ENABLE_AUTO_CERTBOT = "true";
    setCustomDomainProvisionerForTests({
      testNginxConfig: () => {
        nginxTested++;
      },
      reloadNginx: () => {
        nginxReloaded++;
      },
      certFilesExist: () => false,
      runCertbot: (d) => {
        certbotRanFor = d;
      },
    });

    const activateRes = await domainActivatePOST(
      new NextRequest(`https://${hostA}/api/tenant/domains/${domainId}/activate`, {
        method: "POST",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      }),
      { params: Promise.resolve({ id: domainId }) }
    );
    assert.equal(activateRes.status, 200);
    const activateJson = await activateRes.json();
    assert.equal(activateJson.success, true);
    assert.equal(activateJson.domain.status, "ACTIVE");
    assert.equal(activateJson.domain.sslStatus, "ISSUED");
    assert.equal(certbotRanFor, customDomain);
    assert.ok(nginxTested >= 2);
    assert.ok(nginxReloaded >= 2);

    const writtenConf = fs.readFileSync(path.join(availDir, siteFilename), "utf8");
    assert.ok(writtenConf.includes(`server_name ${customDomain};`));
    assert.ok(writtenConf.includes("location ^~ /api/internal/ {\n        deny all;\n    }"));
    assert.ok(writtenConf.includes("proxy_pass http://trading_ye_upstream;"));
    assert.equal(writtenConf.includes("upstream trading_ye_upstream"), false);

    // Verify SSL server block generator outputs TLS directives + /api/internal/ deny
    const sslConf = buildCustomDomainNginxConfig({
      tenantSlug: slugA,
      domains: [customDomain],
      sslEnabled: true,
      sslCertPath: `/etc/letsencrypt/live/${customDomain}/fullchain.pem`,
      sslKeyPath: `/etc/letsencrypt/live/${customDomain}/privkey.pem`,
    });
    assert.ok(sslConf.includes("listen 443 ssl http2;"));
    assert.ok(sslConf.includes("ssl_certificate "));
    assert.ok(sslConf.includes("location ^~ /api/internal/"));

    // Verify AuditLog & ImmutableAuditLog entries inside tenant A DB
    const auditCounts = await runWithTenant(idA, async () => {
      const [audit, immutable] = await Promise.all([
        prisma.auditLog.count({ where: { entity: "TenantCustomDomain" } }),
        prisma.immutableAuditLog.count({
          where: { entityReference: `TenantCustomDomain:${domainId}` },
        }),
      ]);
      return { audit, immutable };
    });
    assert.ok(auditCounts.audit >= 3);
    assert.ok(auditCounts.immutable >= 3);

    // 3. Routing, White-Label Branding, CORS & Anti-Spoofing on ACTIVE custom domain
    const resFromReq = extractTenantResolutionFromRequest(
      new NextRequest(`https://${customDomain}/api/tenant/domains`, {
        headers: {
          host: customDomain,
          "x-uas-tenant-id": slugB, // spoof attempt must be ignored!
        },
      })
    );
    assert.equal(resFromReq.source, "custom_domain");
    assert.equal(resFromReq.slug, slugA);
    assert.equal(resFromReq.tenantId, idA);

    const proxyRes = proxy(
      new NextRequest(`https://${customDomain}/dashboard`, {
        headers: {
          "x-forwarded-host": customDomain,
          "x-uas-tenant-id": slugB,
        },
      })
    );
    assert.equal(proxyRes.status, 200);
    assert.equal(proxyRes.headers.get("x-uas-tenant-slug"), slugA);

    // Unbound external domain rejected at proxy with 404
    const unboundProxyRes = proxy(
      new NextRequest("https://evil-unregistered-host.example/api/bootstrap", {
        headers: {
          host: "evil-unregistered-host.example",
          "x-uas-tenant-id": slugA,
        },
      })
    );
    assert.equal(unboundProxyRes.status, 404);

    assert.equal(isAllowedCorsOrigin(`https://${customDomain}`), true);
    assert.equal(isAllowedCorsOrigin("https://evil-unregistered-host.example"), false);

    // Cold-cache withTenantRoute resolution + cross-tenant session token rejection (403)
    resetCustomDomainCacheForTests();
    const coldPublicBrandRes = await publicTenantBrandingGET(
      new NextRequest(`https://${customDomain}/api/public/tenant-branding`, {
        headers: { "x-forwarded-host": customDomain },
      })
    );
    assert.equal(coldPublicBrandRes.status, 200);
    const coldBrandJson = await coldPublicBrandRes.json();
    assert.equal(coldBrandJson.isTenantWorkspace, true);
    assert.equal(coldBrandJson.tenantSlug, slugA);
    assert.equal(coldBrandJson.branding.brandDisplayNameEn, "Acme Trading Co");

    // Tenant B session token replayed against Tenant A's custom domain MUST be rejected with 403!
    const crossTokenRes = await domainsGET(
      new NextRequest(`https://${customDomain}/api/tenant/domains`, {
        headers: {
          host: customDomain,
          authorization: `Bearer ${saTokenB}`,
          "x-uas-tenant-id": slugB,
        },
      })
    );
    assert.equal(crossTokenRes.status, 403);

    // Same-tenant SUPER_ADMIN lists active custom domain via GET /api/tenant/domains
    const listRes = await domainsGET(
      new NextRequest(`https://${customDomain}/api/tenant/domains`, {
        headers: {
          host: customDomain,
          authorization: `Bearer ${saTokenA}`,
        },
      })
    );
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.tenantSlug, slugA);
    assert.equal(listJson.domains.length, 1);
    assert.equal(listJson.domains[0].status, "ACTIVE");

    // 4. Delete custom domain -> immediate cache eviction + 404 on next public-branding request
    const delRes = await domainDELETE(
      new NextRequest(`https://${hostA}/api/tenant/domains/${domainId}`, {
        method: "DELETE",
        headers: { host: hostA, authorization: `Bearer ${saTokenA}` },
      }),
      { params: Promise.resolve({ id: domainId }) }
    );
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(path.join(availDir, siteFilename)), false);

    const postDeleteBranding = await publicTenantBrandingGET(
      new NextRequest(`https://${customDomain}/api/public/tenant-branding`, {
        headers: { host: customDomain },
      })
    );
    assert.equal(postDeleteBranding.status, 404);
  });
});
