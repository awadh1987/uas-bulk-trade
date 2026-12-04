import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { issueSessionToken } from "../src/lib/authSession";
import { getSidebarSectionsForSector } from "../src/lib/erpNavigation";
import {
  isPlatformOwnerIdentity,
  normalizeLicenseHwidInput,
  parseAllowedModesInput,
} from "../src/lib/licensing/platformOwnerAuth";
import { hasLicensePrivateKey, signLicensePayload } from "../src/lib/licensing/licenseSigner";
import { resolveLicenseDataDirectory, verifyLicenseSignature } from "../src/lib/licensing/verifier";
import { getRegistryFilePath } from "../src/lib/tenant";
import { defaultPrisma } from "../src/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "../src/lib/sqliteBootstrap";
import { GET as superadminGet, POST as superadminPost } from "../src/app/api/superadmin/licenses/route";

const REPO_ROOT = path.resolve(__dirname, "..");

function ensureDatabaseEnvForSchema(): void {
  if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0) {
    return;
  }
  const schemaPath = path.join(REPO_ROOT, "prisma", "schema.prisma");
  const schemaText = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, "utf8") : "";
  const isPostgresSchema = /provider\s*=\s*"postgresql"/.test(schemaText);

  if (isPostgresSchema) {
    const envProdPath = path.join(REPO_ROOT, ".env.production");
    if (fs.existsSync(envProdPath)) {
      for (const rawLine of fs.readFileSync(envProdPath, "utf8").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key && process.env[key] === undefined) {
          process.env[key] = val;
        }
      }
    }
  } else {
    process.env.DATABASE_URL = `file:${path.join(REPO_ROOT, "prisma", "dev.db")}`;
  }
}

describe("Trading-YE Superadmin License Generator & Platform Control Panel", () => {
  const createdTempDirs: string[] = [];
  let createdTempOwnerId: string | null = null;

  after(async () => {
    for (const dirPath of createdTempDirs) {
      if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
      }
    }
    if (createdTempOwnerId) {
      await defaultPrisma.user
        .delete({ where: { id: createdTempOwnerId } })
        .catch(() => undefined);
    }
  });

  it("authorizes trading-ye.online & legacy root owner identities cleanly", () => {
    assert.equal(
      isPlatformOwnerIdentity({
        role: "SUPER_ADMIN",
        username: "system_owner",
        email: "admin@uas-ye.com",
      }),
      true
    );
    assert.equal(
      isPlatformOwnerIdentity({
        role: "SUPER_ADMIN",
        username: "root",
        email: "admin@trading-ye.online",
      }),
      true
    );
    assert.equal(
      isPlatformOwnerIdentity({
        role: "SUPER_ADMIN",
        username: "legacy",
        email: "admin@qat.world",
      }),
      true
    );
    assert.equal(
      isPlatformOwnerIdentity({
        role: "OWNER",
        username: "anything",
        email: "owner@example.com",
      }),
      true
    );

    assert.equal(
      isPlatformOwnerIdentity({
        role: "SUPER_ADMIN",
        username: "other_sa",
        email: "other-sa@trading-ye.online",
      }),
      false
    );
    assert.equal(
      isPlatformOwnerIdentity({
        role: "MANAGER",
        username: "system_owner",
        email: "admin@uas-ye.com",
      }),
      false
    );
  });

  it("normalizes HWID / REQ- codes and parses allowed runtime modes", () => {
    assert.equal(normalizeLicenseHwidInput(""), "*");
    assert.equal(normalizeLicenseHwidInput("all"), "*");
    assert.equal(normalizeLicenseHwidInput("REQ-aabbcc11223344"), "AABBCC11223344");
    assert.equal(
      normalizeLicenseHwidInput("req-1122aabb, ccdd3344 , 1122AABB"),
      "1122AABB,CCDD3344"
    );

    assert.deepEqual(parseAllowedModesInput(["CLOUD", "local", "invalid"]), ["cloud", "local"]);
    assert.deepEqual(parseAllowedModesInput("lan,cloud"), ["lan", "cloud"]);
    assert.deepEqual(parseAllowedModesInput([]), ["local", "lan", "cloud"]);
  });

  it("signs and verifies Ed25519 license payloads using local signing key", () => {
    assert.equal(hasLicensePrivateKey(), true, "Expected local Ed25519 private signing key to exist");

    const now = new Date();
    const expires = new Date(now.getTime() + 90 * 86_400_000);
    const signed = signLicensePayload({
      license_id: `UAS-TEST-${Date.now()}`,
      customer_name: "Al-Noor Commercial Group",
      company_name: "Al-Noor Commercial Group",
      name_ar: "مجموعة النور التجارية",
      name_en: "Al-Noor Commercial Group",
      tenant_slug: "alnoor-test",
      tenant_url: "https://alnoor-test.trading-ye.online",
      hwid: "AABBCCDD11223344",
      allowed_modes: ["cloud", "lan", "local"],
      max_branches: 4,
      max_lan_seats: 12,
      max_users: 8,
      per_user_devices: { windows: 2, android: 1 },
      expires_at: expires.toISOString(),
      issued_at: now.toISOString(),
    });

    assert.equal(verifyLicenseSignature(signed), true);
  });

  it("serves GET and standalone POST /api/superadmin/licenses on trading-ye.online for system_owner", async () => {
    // Host isolation (adminportal.* enforcement) has dedicated coverage in
    // tradingYeSigningAdminPortalAndBilling.test.ts; this test exercises the apex root flow.
    process.env.UAS_ADMIN_PORTAL_ENFORCE = "0";
    ensureDatabaseEnvForSchema();
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }

    let owner = await defaultPrisma.user.findFirst({
      where: {
        OR: [{ username: "system_owner" }, { email: "admin@uas-ye.com" }],
        active: true,
        isActive: true,
      },
      select: { id: true, role: true, username: true, email: true, displayName: true, name: true },
    });

    if (!owner) {
      owner = await defaultPrisma.user.create({
        data: {
          username: "system_owner",
          name: "مدير النظام العام",
          fullName: "مدير النظام العام",
          displayName: "مدير النظام العام",
          phone: "",
          email: "admin@uas-ye.com",
          passwordHash: "scrypt$test$hash",
          role: "SUPER_ADMIN",
          department: "الإدارة العليا",
          active: true,
          isActive: true,
        },
        select: { id: true, role: true, username: true, email: true, displayName: true, name: true },
      });
      createdTempOwnerId = owner.id;
    }

    const token = issueSessionToken({
      userId: owner.id,
      userRole: owner.role,
      tenantId: "default",
      userDisplay: owner.displayName || owner.name,
    });

    const getRes = await superadminGet(
      new NextRequest("https://trading-ye.online/api/superadmin/licenses", {
        headers: {
          host: "trading-ye.online",
          "x-uas-session-token": token,
        },
      })
    );
    assert.equal(getRes.status, 200);
    const getBody = (await getRes.json()) as {
      success: boolean;
      signingReady: boolean;
      rootDomain: string;
      defaultSector: string;
    };
    assert.equal(getBody.success, true);
    assert.equal(getBody.signingReady, true);
    assert.equal(getBody.rootDomain, "trading-ye.online");
    assert.equal(getBody.defaultSector, "COMMERCIAL");

    const standaloneSlug = `ty-st-${Date.now().toString().slice(-6)}`;
    const dataDir = resolveLicenseDataDirectory();
    createdTempDirs.push(path.join(dataDir, "licenses", standaloneSlug));
    const standaloneCopy = path.join(REPO_ROOT, ".next", "standalone", "data", "licenses", standaloneSlug);
    createdTempDirs.push(standaloneCopy);

    const postRes = await superadminPost(
      new NextRequest("https://trading-ye.online/api/superadmin/licenses", {
        method: "POST",
        headers: {
          host: "trading-ye.online",
          "content-type": "application/json",
          "x-uas-session-token": token,
        },
        body: JSON.stringify({
          slug: standaloneSlug,
          companyName: "Aden Wholesale Trading",
          plan: "pro",
          provisionTenant: false,
          requestCode: "REQ-AABBCCDD11223344",
          allowedModes: ["local", "lan"],
          maxUsers: 4,
          winPerUser: 2,
          androidPerUser: 1,
          maxBranches: 2,
          maxLanSeats: 8,
          validityDays: 180,
        }),
      })
    );
    assert.equal(postRes.status, 201);
    const postBody = (await postRes.json()) as {
      success: boolean;
      license: {
        slug: string;
        workspaceUrl: string;
        adminEmail: string;
        hwid: string;
        allowedModes: string[];
        maxUsers: number;
        winPerUser: number;
        androidPerUser: number;
        maxBranches: number;
        maxLanSeats: number;
        provisioned: boolean;
        uaskey: string;
        hasUasFile: boolean;
        hasTxtFile: boolean;
      };
    };
    assert.equal(postBody.success, true);
    assert.equal(postBody.license.provisioned, false);
    assert.equal(postBody.license.workspaceUrl, `https://${standaloneSlug}.trading-ye.online`);
    assert.equal(postBody.license.adminEmail, `admin@${standaloneSlug}.trading-ye.online`);
    assert.equal(postBody.license.hwid, "AABBCCDD11223344");
    assert.deepEqual([...postBody.license.allowedModes].sort(), ["lan", "local"]);
    assert.equal(postBody.license.maxUsers, 4);
    assert.equal(postBody.license.winPerUser, 2);
    assert.equal(postBody.license.androidPerUser, 1);
    assert.equal(postBody.license.maxBranches, 2);
    assert.equal(postBody.license.maxLanSeats, 8);
    assert.equal(postBody.license.hasUasFile, true);
    assert.equal(postBody.license.hasTxtFile, true);
    assert.ok(postBody.license.uaskey.startsWith("UASKEY-"));

    const issuedFile = path.join(dataDir, "licenses", standaloneSlug, `${standaloneSlug}.uas`);
    assert.equal(fs.existsSync(issuedFile), true);
    const signedObj = JSON.parse(fs.readFileSync(issuedFile, "utf8"));
    assert.equal(verifyLicenseSignature(signedObj), true);

    const regPath = getRegistryFilePath();
    if (fs.existsSync(regPath)) {
      const reg = JSON.parse(fs.readFileSync(regPath, "utf8")) as Array<{ slug?: string }>;
      assert.equal(
        reg.some((entry) => entry.slug === standaloneSlug),
        false,
        "Standalone license should not add tenant database entry to registry"
      );
    }

    const listAfterRes = await superadminGet(
      new NextRequest("https://trading-ye.online/api/superadmin/licenses", {
        headers: {
          host: "trading-ye.online",
          "x-uas-session-token": token,
        },
      })
    );
    assert.equal(listAfterRes.status, 200);
    const listAfterBody = (await listAfterRes.json()) as {
      tenants: Array<{ slug: string; status: string; provisioned?: boolean }>;
    };
    const listedStandalone = listAfterBody.tenants.find((t) => t.slug === standaloneSlug);
    assert.ok(listedStandalone, "Expected standalone license to appear in superadmin listing");
    assert.equal(listedStandalone?.status, "STANDALONE");
    assert.equal(listedStandalone?.provisioned, false);
  });

  it("exposes superadmin & control panel nav items cleanly with zero agricultural terms", () => {
    const commSections = getSidebarSectionsForSector("COMMERCIAL");
    assert.equal(commSections.length, 7);
    const sysSection = commSections.find((s) => s.id === "system_admin");
    assert.ok(sysSection, "Expected system_admin sidebar section");
    const itemIds = sysSection.items.map((i) => i.id);
    assert.ok(itemIds.includes("superadmin_licenses"));
    assert.ok(itemIds.includes("control_panel"));

    const bannedHarvestTerms = /علاقي|القات|قطفة|قطفات|حصاد|مرشة|مقطوف/;
    for (const relPath of [
      "src/components/SuperadminLicenseGeneratorPanel.tsx",
      "src/components/PlatformControlPanel.tsx",
      "src/app/control-panel/page.tsx",
      "src/app/superadmin/licenses/page.tsx",
      "src/lib/licensing/platformOwnerAuth.ts",
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      assert.equal(
        bannedHarvestTerms.test(src),
        false,
        `Unexpected agricultural/harvest term found in ${relPath}`
      );
    }
  });
});
