import "./_guardProdDb";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { issueSessionToken } from "../src/lib/authSession";
import {
  resolveEffectiveBrandInfo,
} from "../src/lib/branding";
import {
  deleteTenantBrandAssetFile,
  resolveTenantBrandingDir,
} from "../src/lib/brandingAssets";
import { canonicalizeLicensePayload, type UasSignedLicense } from "../src/lib/licensing";
import {
  buildFinancialStatementsWorkbook,
  buildFullWorkbook,
} from "../src/lib/excelExport";
import {
  buildUasPrintHtml,
  buildUasPrintJobTitle,
  resolveLetterheadFromProfile,
} from "../src/lib/print/uasDocumentPrinter";
import { buildTenantExportFilename } from "../src/lib/uiFormatters";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  normalizeTenantId,
  resetTenantClientsForTests,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { POST as licensingActivatePOST } from "../src/app/api/licensing/activate/route";
import { GET as publicTenantBrandingGET } from "../src/app/api/public/tenant-branding/route";
import { GET as tenantConfigGET, PATCH as tenantConfigPATCH } from "../src/app/api/tenant/config/route";

function containsForbiddenUasString(raw: string): boolean {
  return /\buas\b/i.test(raw) || raw.includes("النظام المحاسبي الموحد") || raw.includes("/uas-logo.png");
}

function makeSignedLicense(slug: string, companyNameAr: string, companyNameEn: string): UasSignedLicense {
  const privPath = path.join(process.cwd(), "keys", "uas-license-private.pem");
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, "utf8"));
  const licPayload = {
    license_id: `UAS-WL-${slug}-${Date.now()}`,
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

const SAFE_LIGHT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1e3a8a"/><text x="32" y="40" text-anchor="middle" fill="#ffffff" font-size="22">NK</text></svg>';
const SAFE_DARK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f172a"/><text x="32" y="40" text-anchor="middle" fill="#38bdf8" font-size="22">NK</text></svg>';
const SAFE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SAFE_LIGHT_SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(SAFE_LIGHT_SVG, "utf8").toString("base64")}`;
const SAFE_DARK_SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(SAFE_DARK_SVG, "utf8").toString("base64")}`;
const SAFE_PNG_DATA_URL = `data:image/png;base64,${SAFE_PNG_BASE64}`;

describe("Enterprise Expansion Phase A: Total White-Label & Custom Branding", () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const testSlug = `nukhba-${uniqueSuffix}`;
  const testTenantId = normalizeTenantId(testSlug);
  const host = `${testSlug}.trading-ye.online`;

  after(async () => {
    deleteTenantBrandAssetFile(testSlug, "all");
    const brandDir = resolveTenantBrandingDir(testSlug);
    try {
      if (fs.existsSync(brandDir)) fs.rmSync(brandDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
    unregisterTenant(testTenantId);
    await resetTenantClientsForTests();
  });

  async function setupTenantWorkspace() {
    ensureTenantRegistered(testTenantId, "شركة النخبة للتجارة والمقاولات", {
      slug: testSlug,
      nameAr: "شركة النخبة للتجارة والمقاولات",
      nameEn: "Al-Nukhba Trading & Contracting",
      isolationMode: "SCHEMA",
    });

    await runWithTenant(testTenantId, async () => {
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        update: {
          tenantSlug: testSlug,
          legalNameAr: "شركة النخبة للتجارة والمقاولات",
          legalNameEn: "Al-Nukhba Trading & Contracting",
          taxNumber: "TAX-SECRET-998877",
          commercialReg: "CR-INTERNAL-5544",
          isConfigured: true,
        },
        create: {
          id: "default",
          tenantSlug: testSlug,
          legalNameAr: "شركة النخبة للتجارة والمقاولات",
          legalNameEn: "Al-Nukhba Trading & Contracting",
          taxNumber: "TAX-SECRET-998877",
          commercialReg: "CR-INTERNAL-5544",
          isConfigured: true,
        },
      });

      await prisma.systemSettings.upsert({
        where: { id: "default" },
        update: {
          tenantAdminConfigJson: JSON.stringify({ internalApiSecret: "DO_NOT_LEAK" }),
        },
        create: {
          id: "default",
          tenantAdminConfigJson: JSON.stringify({ internalApiSecret: "DO_NOT_LEAK" }),
        },
      });

      await prisma.user.upsert({
        where: { id: "u1" },
        update: { role: "SUPER_ADMIN", active: true, isActive: true },
        create: {
          id: "u1",
          username: "admin_nukhba",
          email: "admin@nukhba.test",
          name: "مدير النخبة",
          fullName: "مدير النخبة",
          displayName: "مدير النخبة",
          role: "SUPER_ADMIN",
          passwordHash: "$2a$10$testplaceholderhash000000000000000000000000000000000",
          active: true,
          isActive: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u-sales-deny" },
        update: {
          role: "SALES_COLLECTOR",
          active: true,
          isActive: true,
          useCustomPermissions: false,
          customPermissionsJson: "{}",
        },
        create: {
          id: "u-sales-deny",
          username: "sales_user",
          email: "sales@nukhba.test",
          name: "مندوب مبيعات",
          fullName: "مندوب مبيعات",
          displayName: "مندوب مبيعات",
          role: "SALES_COLLECTOR",
          passwordHash: "$2a$10$testplaceholderhash000000000000000000000000000000000",
          active: true,
          isActive: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u-delegated-settings" },
        update: {
          role: "CHIEF_ACCOUNTANT",
          active: true,
          isActive: true,
          useCustomPermissions: true,
          customPermissionsJson: JSON.stringify({
            canManageSettings: true,
            allowedGroups: ["admin"],
          }),
        },
        create: {
          id: "u-delegated-settings",
          username: "chief_brand_mgr",
          email: "chief@nukhba.test",
          name: "مدير الإعدادات المفوض",
          fullName: "مدير الإعدادات المفوض",
          displayName: "مدير الإعدادات المفوض",
          role: "CHIEF_ACCOUNTANT",
          passwordHash: "$2a$10$testplaceholderhash000000000000000000000000000000000",
          active: true,
          isActive: true,
          useCustomPermissions: true,
          customPermissionsJson: JSON.stringify({
            canManageSettings: true,
            allowedGroups: ["admin"],
          }),
        },
      });
    });

    const signed = makeSignedLicense(
      testSlug,
      "شركة النخبة للتجارة والمقاولات",
      "Al-Nukhba Trading & Contracting"
    );
    const actRes = await licensingActivatePOST(
      new NextRequest(`https://${host}/api/licensing/activate`, {
        method: "POST",
        headers: { host, "content-type": "application/json" },
        body: JSON.stringify({
          licenseFileContent: JSON.stringify(signed),
          userEmail: `admin@${host}`,
          platform: "windows",
        }),
      })
    );
    assert.equal(actRes.status, 200);
  }

  it("enforces RBAC, validates hex colors/assets, ensures idempotency, and writes AuditLog + ImmutableAuditLog on PATCH /api/tenant/config", async () => {
    await setupTenantWorkspace();

    const makePatchReq = (
      body: Record<string, unknown>,
      opts?: { token?: string; idempotencyKey?: string; rawHeaders?: Record<string, string> }
    ) =>
      new NextRequest(`https://${host}/api/tenant/config`, {
        method: "PATCH",
        headers: {
          host,
          "content-type": "application/json",
          ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
          ...(opts?.idempotencyKey ? { "x-idempotency-key": opts.idempotencyKey } : {}),
          ...(opts?.rawHeaders || {}),
        },
        body: JSON.stringify(body),
      });

    // 1. Unauthenticated (spoofed headers only) -> 401
    const unauthRes = await tenantConfigPATCH(
      makePatchReq(
        { whiteLabelEnabled: true },
        { rawHeaders: { "x-uas-user-id": "u1", "x-uas-role": "SUPER_ADMIN" } }
      )
    );
    assert.equal(unauthRes.status, 401);

    // 2. Non-privileged SALES_COLLECTOR -> 403
    const salesToken = issueSessionToken({
      userId: "u-sales-deny",
      userRole: "SALES_COLLECTOR",
      tenantId: testTenantId,
    });
    const denyRes = await tenantConfigPATCH(
      makePatchReq({ whiteLabelEnabled: true }, { token: salesToken })
    );
    assert.equal(denyRes.status, 403);

    // 3. Invalid hex colors -> 400
    const adminToken = issueSessionToken({
      userId: "u1",
      userRole: "SUPER_ADMIN",
      tenantId: testTenantId,
    });
    for (const badHex of ["red", "#12345", "javascript:alert(1)"]) {
      const badColorRes = await tenantConfigPATCH(
        makePatchReq({ primaryColor: badHex }, { token: adminToken })
      );
      assert.equal(badColorRes.status, 400, `Expected 400 for color ${badHex}`);
      const errJson = await badColorRes.json();
      assert.equal(errJson.code, "INVALID_HEX_COLOR");
    }

    // 4. Unsafe asset URLs & XSS SVG data URL -> 400
    const xssSvg = `data:image/svg+xml;base64,${Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64")}`;
    for (const [field, badUrl] of [
      ["logoLightUrl", "https://evil.example/logo.png"],
      ["faviconUrl", "//evil.example/fav.ico"],
      ["loginBannerUrl", "/../../etc/passwd"],
      ["logoDarkUrl", xssSvg],
    ] as const) {
      const badAssetRes = await tenantConfigPATCH(
        makePatchReq({ [field]: badUrl }, { token: adminToken })
      );
      assert.equal(badAssetRes.status, 400, `Expected 400 for ${field}=${badUrl}`);
      const errJson = await badAssetRes.json();
      assert.equal(errJson.code, "INVALID_ASSET_URL");
    }

    // 5. Delegated non-admin with customOverridesJson canManageSettings:true -> 200
    const delegatedToken = issueSessionToken({
      userId: "u-delegated-settings",
      userRole: "CHIEF_ACCOUNTANT",
      tenantId: testTenantId,
    });
    const validPayload = {
      whiteLabelEnabled: true,
      brandDisplayNameAr: "شركة النخبة للتجارة",
      brandDisplayNameEn: "Nukhba Trading Corp",
      brandShortMark: "NK",
      primaryColor: "#1e3a8a",
      accentColor: "#d97706",
      surfaceThemeDefault: "royal",
      logoLightUrl: SAFE_LIGHT_SVG_DATA_URL,
      logoDarkUrl: SAFE_DARK_SVG_DATA_URL,
      faviconUrl: SAFE_PNG_DATA_URL,
      loginBannerUrl: SAFE_PNG_DATA_URL,
      loginHeadlineAr: "بوابة النخبة المالية",
      loginHeadlineEn: "Nukhba Financial Portal",
      loginSubtitleAr: "نظام إدارة موارد المؤسسة الخاص",
      loginSubtitleEn: "Private Enterprise Resource System",
      footerCopyrightAr: "© 2026 شركة النخبة للتجارة",
      footerCopyrightEn: "© 2026 Nukhba Trading Corp",
      documentFooterNoteAr: "هذا المستند صادر عن أنظمة شركة النخبة للتجارة",
      documentFooterNoteEn: "Issued officially by Nukhba Trading Corp",
    };

    const idemKey = `wl-save-${Date.now()}`;
    const okRes = await tenantConfigPATCH(
      makePatchReq(validPayload, { token: delegatedToken, idempotencyKey: idemKey })
    );
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.success, true);
    assert.equal(okJson.config?.whiteLabelEnabled, true);
    assert.equal(okJson.config?.brandShortMark, "NK");
    assert.equal(okJson.config?.primaryColor, "#1e3a8a");
    assert.equal(okJson.config?.accentColor, "#d97706");

    // 6. Idempotent replay with same key & body returns cached response without duplicate audit logs
    const auditCountBeforeReplay = await runWithTenant(testTenantId, async () => {
      return {
        audit: await prisma.auditLog.count({
          where: { entity: "EnterpriseProfile", action: "UPDATE" },
        }),
        immutable: await prisma.immutableAuditLog.count({
          where: { entityReference: { contains: "TenantConfig" } },
        }),
      };
    });
    assert.ok(auditCountBeforeReplay.audit >= 1, "Expected AuditLog entry");
    assert.ok(auditCountBeforeReplay.immutable >= 1, "Expected ImmutableAuditLog entry");

    const replayRes = await tenantConfigPATCH(
      makePatchReq(validPayload, { token: delegatedToken, idempotencyKey: idemKey })
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("x-idempotency-hit"), "true");

    const auditCountAfterReplay = await runWithTenant(testTenantId, async () => {
      return {
        audit: await prisma.auditLog.count({
          where: { entity: "EnterpriseProfile", action: "UPDATE" },
        }),
        immutable: await prisma.immutableAuditLog.count({
          where: { entityReference: { contains: "TenantConfig" } },
        }),
      };
    });
    assert.equal(auditCountAfterReplay.audit, auditCountBeforeReplay.audit);
    assert.equal(auditCountAfterReplay.immutable, auditCountBeforeReplay.immutable);

    // 7. Reusing same key with modified body -> 409 Conflict
    const mismatchRes = await tenantConfigPATCH(
      makePatchReq(
        { ...validPayload, brandShortMark: "NK2" },
        { token: delegatedToken, idempotencyKey: idemKey }
      )
    );
    assert.equal(mismatchRes.status, 409);
  });

  it("resolves GET /api/public/tenant-branding strictly from Host / X-Forwarded-Host and never exposes secrets or financial data", async () => {
    // 1. Spoofing via ?slug= or x-uas-tenant headers on apex host MUST be ignored
    const spoofRes = await publicTenantBrandingGET(
      new NextRequest(`https://trading-ye.online/api/public/tenant-branding?slug=${testSlug}&tenant=${testSlug}`, {
        headers: {
          host: "trading-ye.online",
          "x-uas-tenant": testSlug,
          "x-uas-tenant-id": testTenantId,
        },
      })
    );
    assert.equal(spoofRes.status, 200);
    const spoofJson = await spoofRes.json();
    assert.equal(spoofJson.isTenantWorkspace, false);
    assert.equal(spoofJson.tenantSlug, null);
    assert.notEqual(spoofJson.branding?.brandShortMark, "NK");

    // 2. Unknown external host -> 404 (not fallback leak)
    const unknownRes = await publicTenantBrandingGET(
      new NextRequest("https://unknown-host.example/api/public/tenant-branding", {
        headers: { host: "unknown-host.example" },
      })
    );
    assert.equal(unknownRes.status, 404);

    // 3. Verified X-Forwarded-Host for registered tenant resolves full white-label branding cleanly
    const tenantRes = await publicTenantBrandingGET(
      new NextRequest("https://internal-upstream:3000/api/public/tenant-branding", {
        headers: {
          host: "internal-upstream:3000",
          "x-forwarded-host": host,
        },
      })
    );
    assert.equal(tenantRes.status, 200);
    const tenantJson = await tenantRes.json();
    assert.equal(tenantJson.isTenantWorkspace, true);
    assert.equal(tenantJson.tenantSlug, testSlug);

    const b = tenantJson.branding;
    assert.equal(b.whiteLabelEnabled, true);
    assert.equal(b.brandDisplayNameAr, "شركة النخبة للتجارة");
    assert.equal(b.brandDisplayNameEn, "Nukhba Trading Corp");
    assert.equal(b.brandShortMark, "NK");
    assert.equal(b.primaryColor, "#1e3a8a");
    assert.equal(b.accentColor, "#d97706");
    assert.equal(b.surfaceThemeDefault, "royal");
    assert.equal(b.tabTitleEn, "Nukhba Trading Corp");
    assert.equal(b.footerCopyrightEn, "© 2026 Nukhba Trading Corp");
    assert.equal(b.documentFooterNoteAr, "هذا المستند صادر عن أنظمة شركة النخبة للتجارة");

    // Public payload MUST contain zero "UAS" branding and zero internal/secret/financial keys
    const rawPayload = JSON.stringify(tenantJson);
    assert.equal(containsForbiddenUasString(rawPayload), false, `Unexpected UAS leak in ${rawPayload}`);
    for (const sensitiveFragment of [
      "TAX-SECRET-998877",
      "CR-INTERNAL-5544",
      "DO_NOT_LEAK",
      "tenantAdminConfigJson",
      "taxNumber",
      "commercialReg",
      "databaseName",
      "cashBoxes",
      "sales",
    ]) {
      assert.equal(
        rawPayload.includes(sensitiveFragment),
        false,
        `Sensitive fragment leaked: ${sensitiveFragment}`
      );
    }
  });

  it("completely suppresses UAS identity across branding helpers, print HTML, Excel exports, and filenames when whiteLabelEnabled === true, and restores cleanly on one-click reset", async () => {
    const profile = {
      id: "default",
      tenantSlug: "default",
      legalNameAr: "النظام المحاسبي الموحد",
      legalNameEn: "Unified Accounting System",
      currencyCode: "YER",
      brandColor: "#1e3a8a",
      whiteLabelEnabled: true,
      brandDisplayNameAr: "شركة النخبة للتجارة",
      brandDisplayNameEn: "Nukhba Trading Corp",
      brandShortMark: "NK",
      primaryColor: "#1e3a8a",
      accentColor: "#d97706",
      documentFooterNoteAr: "ملاحظة التذييل الرسمية للنخبة",
      documentFooterNoteEn: "Official Nukhba Document Footer",
    };

    // 1. Branding helper falls back to monogram SVG data URL (never /uas-logo.png or /favicon)
    const effective = resolveEffectiveBrandInfo(profile, null);
    assert.equal(effective.whiteLabelEnabled, true);
    assert.equal(effective.tabTitleEn, "Nukhba Trading Corp");
    assert.ok(effective.effectiveLogoLightUrl.startsWith("data:image/svg+xml"));
    assert.ok(effective.effectiveFaviconUrl.startsWith("data:image/svg+xml"));
    assert.equal(containsForbiddenUasString(JSON.stringify(effective)), false);

    // 2. Print HTML & Job Title suppression
    const lh = resolveLetterheadFromProfile(profile);
    assert.equal(lh.whiteLabelEnabled, true);
    assert.equal(lh.companyNameAr, "شركة النخبة للتجارة");
    assert.equal(lh.companyNameEn, "Nukhba Trading Corp");
    const printSpec = {
      titleAr: "ميزان المراجعة",
      titleEn: "Trial Balance",
      documentNumber: "TB-2026-001",
      letterhead: lh,
      columns: [{ key: "acc", labelAr: "الحساب", labelEn: "Account" }],
      rows: [{ acc: "الصندوق الرئيسي" }],
    };
    const printHtml = buildUasPrintHtml(printSpec);
    const jobTitle = buildUasPrintJobTitle(printSpec);
    assert.ok(printHtml.includes("شركة النخبة للتجارة"));
    assert.ok(printHtml.includes("ملاحظة التذييل الرسمية للنخبة"));
    assert.ok(printHtml.includes("#1e3a8a"));
    assert.ok(printHtml.includes("#d97706"));
    assert.equal(printHtml.includes("Powered by UAS"), false);
    assert.equal(printHtml.includes("/uas-logo.png"), false);
    assert.equal(printHtml.includes("Unified Accounting System"), false);
    assert.equal(printHtml.includes("النظام المحاسبي الموحد"), false);
    const renderedPrintText = printHtml
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ");
    assert.equal(containsForbiddenUasString(renderedPrintText), false);
    assert.equal(/\buas\b/i.test(jobTitle), false, `Unexpected uas in job title: ${jobTitle}`);
    assert.ok(jobTitle.startsWith("nk-"), `Expected nk- prefix in jobTitle, got ${jobTitle}`);

    // 3. Export Filenames & Excel Workbooks suppression
    const exportName = buildTenantExportFilename({
      tenantSlug: "default",
      module: "Ledger",
      ext: "xlsx",
      whiteLabelEnabled: true,
      brandShortMark: "NK",
      brandName: "Nukhba Trading Corp",
    });
    assert.ok(exportName.startsWith("nk-Ledger-"), `Expected nk-Ledger- prefix, got ${exportName}`);
    assert.equal(/\buas\b/i.test(exportName), false);

    const fsWb = buildFinancialStatementsWorkbook({
      currencyCode: "YER",
      tenantSlug: "default",
      tenantName: "شركة النخبة للتجارة",
      whiteLabelEnabled: true,
      brandShortMark: "NK",
      documentFooterNoteAr: "ملاحظة التذييل الرسمية للنخبة",
      documentFooterNoteEn: "Official Nukhba Document Footer",
      trialBalance: {
        rows: [
          {
            code: "101",
            nameAr: "النقدية",
            nameEn: "Cash",
            level: 1,
            type: "ASSET",
            isPosting: true,
            totalDebit: 1000,
            totalCredit: 0,
            netDebit: 1000,
            netCredit: 0,
          },
        ],
        totalDebits: 1000,
        totalCredits: 1000,
      },
      incomeStatement: {
        revenueLines: [],
        cogsLines: [],
        operatingExpenseLines: [],
        totalRevenue: 1000,
        totalCogs: 0,
        grossProfit: 1000,
        totalOperatingExpenses: 0,
        totalAdminExpenses: 0,
        netProfit: 1000,
        projectBreakdown: [],
      },
      balanceSheet: {
        assetLines: [{ code: "101", nameAr: "النقدية", balance: 1000 }],
        liabilityLines: [],
        equityLines: [],
        currentYearNetProfit: 1000,
        totalAssets: 1000,
        totalLiabilities: 0,
        totalEquity: 1000,
      },
    });
    assert.equal(fsWb.Props?.Company, "شركة النخبة للتجارة");
    assert.equal(containsForbiddenUasString(String(fsWb.Props?.Title || "")), false);
    const sigSheet = fsWb.Sheets["توقيع المُصدِر"];
    assert.ok(sigSheet);
    const sigCsv = XLSX.utils.sheet_to_csv(sigSheet);
    assert.ok(sigCsv.includes("ملاحظة التذييل الرسمية للنخبة"));
    assert.equal(containsForbiddenUasString(sigCsv), false);

    const fullWbResult = buildFullWorkbook({
      enterpriseProfile: profile as never,
      projects: [],
      sales: [],
      workers: [],
      expenses: [],
      installments: [],
      treasuryAccounts: [],
      inventoryBatches: [],
      auditLogs: [],
      settings: { defaultLang: "ar", defaultTheme: "emerald", defaultCurrency: "YER" } as never,
      users: [],
      lastUpdated: new Date().toISOString(),
    } as never);
    assert.ok(fullWbResult.filename.startsWith("nk-Workbook-"));
    assert.equal(/\buas\b/i.test(fullWbResult.filename), false);
    assert.equal(containsForbiddenUasString(String(fullWbResult.wb.Props?.Title || "")), false);

    // 4. One-click reset restores UAS defaults cleanly
    const adminToken = issueSessionToken({
      userId: "u1",
      userRole: "SUPER_ADMIN",
      tenantId: testTenantId,
    });
    const resetRes = await tenantConfigPATCH(
      new NextRequest(`https://${host}/api/tenant/config`, {
        method: "PATCH",
        headers: {
          host,
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
          "x-idempotency-key": `wl-reset-${Date.now()}`,
        },
        body: JSON.stringify({ resetToDefaultBrand: true }),
      })
    );
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.equal(resetJson.config?.whiteLabelEnabled, false);
    assert.equal(resetJson.config?.brandDisplayNameAr, null);
    assert.equal(resetJson.config?.brandDisplayNameEn, null);
    assert.equal(resetJson.config?.primaryColor, null);
    assert.equal(resetJson.config?.accentColor, null);
    assert.equal(resetJson.config?.logoUrl, "/uas-logo.png");
    assert.equal(resetJson.config?.logoLightUrl, null);
    assert.equal(resetJson.config?.logoDarkUrl, null);
    assert.equal(resetJson.config?.faviconUrl, null);
  });

  it("resolves trading-ye.online and active custom domain in GET /api/tenant/config and enforces clean SystemTab / TenantAdminConfigPanel UI labels", async () => {
    await setupTenantWorkspace();

    const rootCfgRes = await tenantConfigGET(
      new NextRequest("https://trading-ye.online/api/tenant/config", {
        headers: { host: "trading-ye.online", "x-forwarded-host": "trading-ye.online" },
      })
    );
    assert.equal(rootCfgRes.status, 200);
    const rootCfgJson = await rootCfgRes.json();
    assert.equal(rootCfgJson.config?.tenantUrl, "https://trading-ye.online");

    const tenantCfgRes = await tenantConfigGET(
      new NextRequest(`https://${host}/api/tenant/config`, {
        headers: { host, "x-forwarded-host": host },
      })
    );
    assert.equal(tenantCfgRes.status, 200);
    const tenantCfgJson = await tenantCfgRes.json();
    assert.equal(tenantCfgJson.config?.tenantUrl, `https://${testSlug}.trading-ye.online`);

    const customDom = `erp-wl-${uniqueSuffix}.example.com`;
    const createdDom = await defaultPrisma.tenantCustomDomain.create({
      data: {
        tenantSlug: testSlug,
        domain: customDom,
        verificationToken: `tok-${uniqueSuffix}`,
        status: "ACTIVE",
        sslStatus: "ACTIVE",
        isPrimary: true,
      },
    });
    try {
      const customCfgRes = await tenantConfigGET(
        new NextRequest(`https://${host}/api/tenant/config`, {
          headers: { host, "x-forwarded-host": host },
        })
      );
      assert.equal(customCfgRes.status, 200);
      const customCfgJson = await customCfgRes.json();
      assert.equal(customCfgJson.config?.tenantUrl, `https://${customDom}`);
    } finally {
      await defaultPrisma.tenantCustomDomain
        .delete({ where: { id: createdDom.id } })
        .catch(() => {});
    }

    const panelSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/TenantAdminConfigPanel.tsx"),
      "utf8"
    );
    assert.equal(panelSrc.includes("qat.world"), false, "TenantAdminConfigPanel must not contain qat.world");
    assert.equal(panelSrc.includes("(Tenant Admin Config)"), false);
    assert.equal(panelSrc.includes("استعادة UAS"), false);
    assert.ok(panelSrc.includes('data-testid="tenant-workspace-url-pill"'));

    const sysSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/tabs/SystemTab.tsx"),
      "utf8"
    );
    assert.equal(sysSrc.includes('value="tenant-config"'), false, "Duplicate tenant-config option must be removed");
    assert.equal(sysSrc.includes("(Tenant Config)"), false);
    assert.equal(sysSrc.includes("(Accounting Settings)"), false);
    assert.equal(sysSrc.includes("(Devices)"), false);
    assert.equal(sysSrc.includes("(Settings & Connectivity)"), false);
    assert.equal(sysSrc.includes("(Superadmin)"), false);
    assert.ok(sysSrc.includes("<TenantAdminConfigPanel"));
  });
});
