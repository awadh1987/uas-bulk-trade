import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { NextRequest, NextResponse } from "next/server";
import { isPlatformAdminSurfaceEnabled } from "@/lib/buildTarget";
import { extractSessionTokenFromRequest } from "@/lib/authSession";
import { forbiddenError, unauthorizedError } from "@/lib/apiHelpers";
import {
  extractUasKeyToken,
  validateLicenseStructure,
  type RuntimeMode,
} from "@/lib/licensing/licenseSchema";
import { hasLicensePrivateKey } from "@/lib/licensing/licenseSigner";
import {
  isPlatformOwnerIdentity,
  normalizeLicenseHwidInput,
  parseAllowedModesInput,
} from "@/lib/licensing/platformOwnerAuth";
import {
  resolveLicenseDataDirectory,
  resolveWritableProjectRoot,
} from "@/lib/licensing/verifier";
import {
  isDeviceSessionRevoked,
  isUserSessionRevoked,
} from "@/lib/controlPanel/governanceStore";
import { defaultPrisma } from "@/lib/prisma";
import {
  isAdminPortalEnforced,
  isAdminPortalRequestHeaders,
  isLoopbackHost,
  resolveEffectiveRequestHost,
} from "@/lib/licensing/adminPortalHost";
import { recordAdminPortalAccess } from "@/lib/licensing/adminPortalAudit";
import { resolveTradingYePrivateKeyPath } from "@/lib/licensing/keyring";
import { resolveDefaultCloudDomain } from "@/lib/serverConnection";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  buildTenantWorkspaceUrl,
  ensureRegistryInitialized,
  extractSubdomainSlugFromHost,
  extractTenantResolutionFromRequest,
  getRegistryFilePath,
  getTenantMetadata,
  getTenantPrisma,
  isInfraDnsHostSlug,
  isReservedOrInfraTenantSlug,
  listRegisteredTenants,
  normalizeTenantId,
  resetRegistryForTests,
  validateTenantSlug,
} from "@/lib/tenant";
import { upsertTenantInCentralDb } from "@/lib/tenant/tenantRegistry";

const execFileAsync = promisify(execFile);

export type SuperadminLicensePlan = "enterprise" | "pro" | "starter";

export const VALID_LICENSE_PLANS = new Set<SuperadminLicensePlan>([
  "enterprise",
  "pro",
  "starter",
]);

export const STRICT_TENANT_SLUG_REGEX = /^[a-z0-9-]{3,32}$/;

export interface SuperadminActor {
  id: string;
  username: string;
  email: string;
  name: string;
  role: string;
}

export interface IssuedSuperadminLicense {
  licenseId: string;
  slug: string;
  companyName: string;
  nameAr: string;
  nameEn: string;
  workspaceUrl: string;
  plan: SuperadminLicensePlan;
  adminEmail: string;
  adminUsername: string;
  adminPassword: string;
  uaskey: string;
  hwid: string;
  allowedModes: RuntimeMode[];
  maxUsers: number;
  winPerUser: number;
  androidPerUser: number;
  maxBranches: number;
  maxLanSeats: number;
  provisioned: boolean;
  expiresAt: string;
  issuedAt: string;
  hasUasFile: boolean;
  hasTxtFile: boolean;
}

export interface SuperadminTenantLicenseRow {
  slug: string;
  tenantId: string;
  companyName: string;
  nameAr: string;
  nameEn: string;
  workspaceUrl: string;
  plan: string;
  licenseId: string | null;
  expiresAt: string | null;
  issuedAt: string | null;
  adminEmail: string | null;
  adminUsername: string | null;
  uaskey: string | null;
  hwid?: string;
  allowedModes?: RuntimeMode[];
  winPerUser?: number;
  androidPerUser?: number;
  maxBranches?: number;
  maxLanSeats?: number;
  provisioned?: boolean;
  maxSeats: number;
  status: string;
  hasUasFile: boolean;
  hasTxtFile: boolean;
  createdAt: string;
  updatedAt: string;
}

function getRequestSubdomain(req: NextRequest): string | null {
  const forwardedHost = req.headers.get("x-forwarded-host");
  const hostHeader = req.headers.get("host");
  let urlHost = "";
  try {
    urlHost = new URL(req.url, "http://localhost").host;
  } catch {
    urlHost = "";
  }
  return (
    extractSubdomainSlugFromHost(forwardedHost) ||
    extractSubdomainSlugFromHost(hostHeader) ||
    extractSubdomainSlugFromHost(urlHost)
  );
}

/**
 * Strictly authorizes root-platform (`qat.world` / non-tenant) superadmin requests.
 * Rejects tenant subdomains (`*.qat.world`), tenant-scoped sessions/headers,
 * unauthenticated requests (`401`), and non-owner accounts (`403`).
 */
export interface SuperadminRootAuthOptions {
  /** Allows strict loopback Host (`127.0.0.1` / `localhost` / `::1`) with no external X-Forwarded-Host for internal sidecar callbacks. */
  allowInternalLoopbackHost?: boolean;
}

export async function requireSuperadminRootAuth(
  req: NextRequest,
  opts?: SuperadminRootAuthOptions
): Promise<{ ok: true; actor: SuperadminActor } | { ok: false; response: NextResponse }> {
  const host = resolveEffectiveRequestHost(req.headers);
  const method = req.method || "GET";
  let pathname = "";
  try {
    pathname = new URL(req.url, "http://localhost").pathname;
  } catch {
    pathname = "";
  }
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0]?.trim() || null;

  const result = await authorizeSuperadminRoot(req, opts);
  if (result.ok) {
    recordAdminPortalAccess({
      outcome: "GRANTED",
      method,
      pathname,
      host,
      actorEmail: result.actor.email,
      actorRole: result.actor.role,
      ip,
    });
  } else {
    recordAdminPortalAccess({
      outcome: "DENIED",
      method,
      pathname,
      host,
      reason: `HTTP ${result.response.status}`,
      ip,
    });
  }
  return result;
}

async function authorizeSuperadminRoot(
  req: NextRequest,
  opts?: SuperadminRootAuthOptions
): Promise<{ ok: true; actor: SuperadminActor } | { ok: false; response: NextResponse }> {
  if (!isPlatformAdminSurfaceEnabled()) {
    return {
      ok: false,
      response: forbiddenError(
        "⛔ لوحة تحكم المنصة ومولد التراخيص غير متاحين في نسخ التطبيق المستقلة / Platform control panel and license generator are excluded from standalone/mobile builds"
      ),
    };
  }

  const domain = resolveDefaultCloudDomain();
  const onAdminPortalHost = isAdminPortalRequestHeaders(req.headers);
  const forwardedHost = (req.headers.get("x-forwarded-host") || "").trim();
  const hostHeader = (req.headers.get("host") || "").trim();
  const isInternalLoopbackAllowed =
    opts?.allowInternalLoopbackHost === true &&
    isLoopbackHost(hostHeader) &&
    (!forwardedHost || isLoopbackHost(forwardedHost));
  if (isAdminPortalEnforced() && !onAdminPortalHost && !isInternalLoopbackAllowed) {
    return {
      ok: false,
      response: forbiddenError(
        `⛔ لوحة المنصة متاحة فقط عبر adminportal.${domain} / Platform admin is only available via adminportal.${domain}`
      ),
    };
  }
  const subdomain = getRequestSubdomain(req);
  if (subdomain) {
    return {
      ok: false,
      response: forbiddenError(
        `⛔ هذا القسم متاح من المنصة الرئيسية (${domain}) فقط ولا يُسمح به من نطاقات المنشآت / Restricted to root platform (${domain})`
      ),
    };
  }

  const resolution = extractTenantResolutionFromRequest(req);
  if (resolution.tenantId !== "default") {
    return {
      ok: false,
      response: forbiddenError(
        "⛔ هذا القسم محصور بمساحة المنصة الرئيسية / Restricted to root platform workspace"
      ),
    };
  }

  const session = extractSessionTokenFromRequest(req);
  if (!session.payload) {
    return {
      ok: false,
      response: unauthorizedError(
        "غير مصرح: يرجى تسجيل الدخول بحساب مالك المنصة / Authentication required"
      ),
    };
  }

  if (normalizeTenantId(session.payload.tid) !== "default") {
    return {
      ok: false,
      response: forbiddenError(
        "⛔ جلسات المنشآت الفرعية غير مخولة للوصول لإدارة التراخيص / Tenant session cannot access platform superadmin APIs"
      ),
    };
  }

  // Enforce server-side session & device revocation on root platform admin calls
  if (isUserSessionRevoked("default", session.payload.uid, session.payload.iat)) {
    return {
      ok: false,
      response: unauthorizedError(
        "غير مصرح: تم إلغاء الجلسة، يرجى إعادة تسجيل الدخول / Session has been revoked"
      ),
    };
  }
  const reqDeviceId = String(req.headers.get("x-uas-device-id") || "").trim();
  const effectiveDeviceId = reqDeviceId || String(session.payload.did || "").trim();
  if (effectiveDeviceId && isDeviceSessionRevoked("default", effectiveDeviceId, session.payload.iat)) {
    return {
      ok: false,
      response: unauthorizedError(
        "غير مصرح: تم إلغاء صلاحية هذا الجهاز / Device session has been revoked"
      ),
    };
  }

  const dbUser = await defaultPrisma.user.findFirst({
    where: {
      OR: [{ id: session.payload.uid }, { username: session.payload.uid }],
    },
    select: {
      id: true,
      username: true,
      email: true,
      name: true,
      displayName: true,
      role: true,
      active: true,
      isActive: true,
      archivedAt: true,
    },
  });

  if (!dbUser) {
    return {
      ok: false,
      response: unauthorizedError(
        "غير مصرح: الحساب غير موجود / Authenticated user not found"
      ),
    };
  }

  if (dbUser.active === false || dbUser.isActive === false || Boolean(dbUser.archivedAt)) {
    return {
      ok: false,
      response: forbiddenError("🔒 الحساب موقوف أو مؤرشف / Account is suspended or archived"),
    };
  }

  const email = String(dbUser.email || "").trim().toLowerCase();
  const username = String(dbUser.username || "").trim().toLowerCase();
  const rawRole = String(dbUser.role || "").trim().toUpperCase();
  const isOwner = isPlatformOwnerIdentity({
    role: rawRole,
    email,
    username,
  });

  if (!isOwner) {
    return {
      ok: false,
      response: forbiddenError(
        "⛔ الوصول محصور بمالك المنصة (SUPER_ADMIN Root) / Access restricted to platform owner"
      ),
    };
  }

  return {
    ok: true,
    actor: {
      id: dbUser.id,
      username: dbUser.username,
      email,
      name: dbUser.displayName || dbUser.name,
      role: rawRole,
    },
  };
}

function readTxtMetadata(txtPath: string): {
  uaskey: string | null;
  adminEmail: string | null;
  adminUsername: string | null;
  adminPassword: string | null;
} {
  if (!fs.existsSync(/*turbopackIgnore: true*/ txtPath)) {
    return { uaskey: null, adminEmail: null, adminUsername: null, adminPassword: null };
  }
  try {
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ txtPath, "utf8");
    const uaskey = extractUasKeyToken(raw);
    const emailMatch = raw.match(/^\s*Admin Email\s*:\s*(.+)$/im);
    const userMatch = raw.match(/^\s*Admin Username\s*:\s*(.+)$/im);
    const passMatch = raw.match(/^\s*Admin Password\s*:\s*(.+)$/im);
    return {
      uaskey,
      adminEmail: emailMatch?.[1]?.trim() || null,
      adminUsername: userMatch?.[1]?.trim() || null,
      adminPassword: passMatch?.[1]?.trim() || null,
    };
  } catch {
    return { uaskey: null, adminEmail: null, adminUsername: null, adminPassword: null };
  }
}

function readUasFileMetadata(uasPath: string) {
  if (!fs.existsSync(/*turbopackIgnore: true*/ uasPath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ uasPath, "utf8");
    const parsed = JSON.parse(raw);
    const valid = validateLicenseStructure(parsed);
    if (!valid) return null;
    const token = `UASKEY-${Buffer.from(JSON.stringify(valid), "utf8").toString("base64")}`;
    return { license: valid, uaskey: token };
  } catch {
    return null;
  }
}

function inferPlanFromSeatCount(maxUsers?: number | null): SuperadminLicensePlan {
  if (typeof maxUsers === "number" && maxUsers > 0) {
    if (maxUsers <= 2) return "starter";
    if (maxUsers <= 5) return "pro";
  }
  return "enterprise";
}

/**
 * Lists all provisioned tenants from `tenants_registry.json` enriched with
 * license metadata and file presence flags from `data/licenses/<slug>/`.
 */
export function listSuperadminTenantLicenses(): SuperadminTenantLicenseRow[] {
  resetRegistryForTests();
  ensureRegistryInitialized();

  const dataDir = resolveLicenseDataDirectory();
  const defaultDomain = resolveDefaultCloudDomain();
  const rows: SuperadminTenantLicenseRow[] = [];
  const seenSlugs = new Set<string>();

  for (const meta of listRegisteredTenants()) {
    const slug = (meta.slug || meta.tenantId || "").trim().toLowerCase();
    if (
      !slug ||
      slug === "default" ||
      meta.tenantId === "default" ||
      isInfraDnsHostSlug(slug) ||
      isInfraDnsHostSlug(meta.tenantId) ||
      isReservedOrInfraTenantSlug(slug)
    ) {
      continue;
    }
    seenSlugs.add(slug);

    const licDir = path.join(/*turbopackIgnore: true*/ dataDir, "licenses", slug);
    const slugUasPath = path.join(/*turbopackIgnore: true*/ licDir, `${slug}.uas`);
    const fallbackUasPath = path.join(/*turbopackIgnore: true*/ licDir, "license.uas");
    const slugTxtPath = path.join(/*turbopackIgnore: true*/ licDir, `${slug}.uaskey.txt`);
    const fallbackTxtPath = path.join(/*turbopackIgnore: true*/ licDir, "license.uaskey.txt");

    const hasUasFile = fs.existsSync(/*turbopackIgnore: true*/ slugUasPath);
    const hasTxtFile = fs.existsSync(/*turbopackIgnore: true*/ slugTxtPath);

    const uasInfo =
      readUasFileMetadata(slugUasPath) || readUasFileMetadata(fallbackUasPath);
    const txtInfo = readTxtMetadata(
      hasTxtFile ? slugTxtPath : fallbackTxtPath
    );

    const lic = uasInfo?.license;
    const plan =
      meta.plan && VALID_LICENSE_PLANS.has(meta.plan as SuperadminLicensePlan)
        ? meta.plan
        : inferPlanFromSeatCount(lic?.max_users ?? meta.maxSeats);

    rows.push({
      slug,
      tenantId: meta.tenantId,
      companyName: meta.companyName || lic?.company_name || slug,
      nameAr: meta.nameAr || lic?.name_ar || meta.companyName || slug,
      nameEn: meta.nameEn || lic?.name_en || meta.companyName || slug,
      workspaceUrl:
        meta.tenantUrl || lic?.tenant_url || buildTenantWorkspaceUrl(slug, defaultDomain),
      plan,
      licenseId: lic?.license_id || meta.licenseId || null,
      expiresAt: lic?.expires_at || null,
      issuedAt: lic?.issued_at || null,
      adminEmail: lic?.admin_credentials?.email || txtInfo.adminEmail || null,
      adminUsername: lic?.admin_credentials?.username || txtInfo.adminUsername || null,
      uaskey: txtInfo.uaskey || uasInfo?.uaskey || null,
      hwid: lic?.hwid || "*",
      allowedModes:
        lic?.allowed_modes || meta.allowedModes || ["local", "lan", "cloud"],
      winPerUser: lic?.per_user_devices?.windows ?? 1,
      androidPerUser: lic?.per_user_devices?.android ?? 1,
      maxBranches: lic?.max_branches ?? 3,
      maxLanSeats: lic?.max_lan_seats ?? Math.max(7, lic?.max_users ?? meta.maxSeats ?? 7),
      provisioned: true,
      maxSeats: lic?.max_users ?? meta.maxSeats ?? 7,
      status: meta.status || "ACTIVE",
      hasUasFile,
      hasTxtFile,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
    });
  }

  // Also include standalone (.uas) licenses created with provisionTenant=false
  const licensesDir = path.join(/*turbopackIgnore: true*/ dataDir, "licenses");
  if (fs.existsSync(/*turbopackIgnore: true*/ licensesDir)) {
    const entries = fs.readdirSync(/*turbopackIgnore: true*/ licensesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const slug = entry.name.trim().toLowerCase();
      if (!slug || slug === "default" || seenSlugs.has(slug)) continue;

      const licDir = path.join(/*turbopackIgnore: true*/ licensesDir, slug);
      const slugUasPath = path.join(/*turbopackIgnore: true*/ licDir, `${slug}.uas`);
      const fallbackUasPath = path.join(/*turbopackIgnore: true*/ licDir, "license.uas");
      const slugTxtPath = path.join(/*turbopackIgnore: true*/ licDir, `${slug}.uaskey.txt`);
      const fallbackTxtPath = path.join(/*turbopackIgnore: true*/ licDir, "license.uaskey.txt");
      const hasUasFile = fs.existsSync(/*turbopackIgnore: true*/ slugUasPath);
      const hasTxtFile = fs.existsSync(/*turbopackIgnore: true*/ slugTxtPath);
      const uasInfo = readUasFileMetadata(slugUasPath) || readUasFileMetadata(fallbackUasPath);
      if (!uasInfo) continue;

      const txtInfo = readTxtMetadata(hasTxtFile ? slugTxtPath : fallbackTxtPath);
      const lic = uasInfo.license;
      rows.push({
        slug,
        tenantId: slug,
        companyName: lic.company_name || lic.customer_name || slug,
        nameAr: lic.name_ar || lic.company_name || slug,
        nameEn: lic.name_en || lic.company_name || slug,
        workspaceUrl: lic.tenant_url || buildTenantWorkspaceUrl(slug, defaultDomain),
        plan: inferPlanFromSeatCount(lic.max_users),
        licenseId: lic.license_id || null,
        expiresAt: lic.expires_at || null,
        issuedAt: lic.issued_at || null,
        adminEmail: lic.admin_credentials?.email || txtInfo.adminEmail || null,
        adminUsername: lic.admin_credentials?.username || txtInfo.adminUsername || null,
        uaskey: txtInfo.uaskey || uasInfo.uaskey || null,
        hwid: lic.hwid || "*",
        allowedModes: lic.allowed_modes || ["local", "lan", "cloud"],
        winPerUser: lic.per_user_devices?.windows ?? 1,
        androidPerUser: lic.per_user_devices?.android ?? 1,
        maxBranches: lic.max_branches ?? 3,
        maxLanSeats: lic.max_lan_seats ?? Math.max(7, lic.max_users ?? 7),
        provisioned: false,
        maxSeats: lic.max_users ?? 7,
        status: "STANDALONE",
        hasUasFile,
        hasTxtFile,
        createdAt: lic.issued_at || new Date(0).toISOString(),
        updatedAt: lic.issued_at || new Date(0).toISOString(),
      });
    }
  }

  rows.sort((a, b) => {
    const ta = Date.parse(b.updatedAt || b.createdAt || "") || 0;
    const tb = Date.parse(a.updatedAt || a.createdAt || "") || 0;
    return ta - tb;
  });

  return rows;
}

/** Subprocess env: pins the isolated trading-ye signing key and strips any inline legacy PEM. */
function buildIssuerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const tradingYePath = resolveTradingYePrivateKeyPath();
  if (tradingYePath) {
    env.TRADING_YE_LICENSE_PRIVATE_KEY_PATH = tradingYePath;
    delete env.UAS_LICENSE_PRIVATE_KEY_PEM;
  }
  return env;
}

export class SuperadminValidationError extends Error {
  status: number;
  code: string;
  constructor(message: string, code = "VALIDATION_ERROR", status = 400) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function cleanupStrayRootLicenseFiles(projectRoot: string): void {
  const candidates = [
    path.join(/*turbopackIgnore: true*/ projectRoot, "license.uas"),
    path.join(/*turbopackIgnore: true*/ projectRoot, "license.uaskey.txt"),
    path.join(/*turbopackIgnore: true*/ projectRoot, ".next", "standalone", "license.uas"),
    path.join(/*turbopackIgnore: true*/ projectRoot, ".next", "standalone", "license.uaskey.txt"),
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
        fs.unlinkSync(/*turbopackIgnore: true*/ filePath);
      }
    } catch {
      // Non-fatal cleanup
    }
  }
}

function mirrorArtifactsToStandalone(projectRoot: string, slug: string): void {
  if ((process.env.UAS_DATA_DIR || "").trim()) {
    return;
  }
  const standaloneDir = path.join(/*turbopackIgnore: true*/ projectRoot, ".next", "standalone");
  if (!fs.existsSync(/*turbopackIgnore: true*/ standaloneDir)) {
    return;
  }

  const srcLicDir = path.join(/*turbopackIgnore: true*/ projectRoot, "data", "licenses", slug);
  const dstLicDir = path.join(/*turbopackIgnore: true*/ standaloneDir, "data", "licenses", slug);
  if (fs.existsSync(/*turbopackIgnore: true*/ srcLicDir)) {
    fs.mkdirSync(/*turbopackIgnore: true*/ dstLicDir, { recursive: true });
    for (const fileName of ["license.uas", `${slug}.uas`, `${slug}.uaskey.txt`]) {
      const srcFile = path.join(/*turbopackIgnore: true*/ srcLicDir, fileName);
      const dstFile = path.join(/*turbopackIgnore: true*/ dstLicDir, fileName);
      if (fs.existsSync(/*turbopackIgnore: true*/ srcFile)) {
        fs.copyFileSync(/*turbopackIgnore: true*/ srcFile, /*turbopackIgnore: true*/ dstFile);
      }
    }
  }

  const srcSqlite = path.join(/*turbopackIgnore: true*/ projectRoot, "data", "tenants", `${slug}.db`);
  const dstSqlite = path.join(/*turbopackIgnore: true*/ standaloneDir, "data", "tenants", `${slug}.db`);
  if (fs.existsSync(/*turbopackIgnore: true*/ srcSqlite)) {
    fs.mkdirSync(path.dirname(/*turbopackIgnore: true*/ dstSqlite), { recursive: true });
    fs.copyFileSync(/*turbopackIgnore: true*/ srcSqlite, /*turbopackIgnore: true*/ dstSqlite);
  }

  const srcRegistry = getRegistryFilePath();
  const dstRegistry = path.join(/*turbopackIgnore: true*/ standaloneDir, "tenants_registry.json");
  if (fs.existsSync(/*turbopackIgnore: true*/ srcRegistry)) {
    fs.copyFileSync(/*turbopackIgnore: true*/ srcRegistry, /*turbopackIgnore: true*/ dstRegistry);
  }
}

/**
 * Validates issuance input, executes `scripts/licensing/issue-license.mjs` asynchronously,
 * mirrors artifacts into `.next/standalone`, cleans stray root files, and returns credentials.
 */
export async function issueSuperadminTenantLicense(rawInput: Record<string, unknown>): Promise<IssuedSuperadminLicense> {
  const slug = typeof rawInput.slug === "string" ? rawInput.slug.trim().toLowerCase() : "";
  if (!slug || !STRICT_TENANT_SLUG_REGEX.test(slug)) {
    throw new SuperadminValidationError(
      "النطاق الفرعي يجب أن يكون 3-32 حرفاً إنجليزياً صغيراً أو أرقاماً أو شرطة / Slug must match /^[a-z0-9-]{3,32}$/",
      "INVALID_SLUG"
    );
  }
  const slugValidation = validateTenantSlug(slug);
  if (!slugValidation.valid) {
    throw new SuperadminValidationError(
      slugValidation.error || "Invalid or reserved tenant slug",
      "INVALID_SLUG"
    );
  }

  const companyName =
    typeof rawInput.companyName === "string" ? rawInput.companyName.trim().replace(/\s+/g, " ") : "";
  if (!companyName || companyName.length < 2 || companyName.length > 150) {
    throw new SuperadminValidationError(
      "اسم المنشأة مطلوب (حرفان على الأقل) / Company name is required (2-150 chars)",
      "INVALID_COMPANY_NAME"
    );
  }

  const nameAr =
    typeof rawInput.nameAr === "string" && rawInput.nameAr.trim()
      ? rawInput.nameAr.trim().replace(/\s+/g, " ")
      : companyName;
  const nameEn =
    typeof rawInput.nameEn === "string" && rawInput.nameEn.trim()
      ? rawInput.nameEn.trim().replace(/\s+/g, " ")
      : companyName;

  const defaultDomain =
    typeof rawInput.rootDomain === "string" && rawInput.rootDomain.trim()
      ? resolveDefaultCloudDomain(rawInput.rootDomain)
      : resolveDefaultCloudDomain();
  const provisionTenant = rawInput.provisionTenant !== false;
  const rawAdminEmail =
    typeof rawInput.adminEmail === "string" ? rawInput.adminEmail.trim().toLowerCase() : "";
  const adminEmail = rawAdminEmail || `admin@${slug}.${defaultDomain}`;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail) || adminEmail.length > 160) {
    throw new SuperadminValidationError(
      "صيغة البريد الإلكتروني غير صحيحة / Invalid adminEmail format",
      "INVALID_EMAIL"
    );
  }

  const rawPlan =
    typeof rawInput.plan === "string" && rawInput.plan.trim()
      ? rawInput.plan.trim().toLowerCase()
      : "enterprise";
  if (!VALID_LICENSE_PLANS.has(rawPlan as SuperadminLicensePlan)) {
    throw new SuperadminValidationError(
      "الخطة غير صالحة (enterprise, pro, starter) / Invalid plan",
      "INVALID_PLAN"
    );
  }
  const plan = rawPlan as SuperadminLicensePlan;

  let rawExpiresAt =
    typeof rawInput.expiresAt === "string" && rawInput.expiresAt.trim()
      ? rawInput.expiresAt.trim()
      : "";
  if (!rawExpiresAt && rawInput.validityDays !== undefined && rawInput.validityDays !== null && rawInput.validityDays !== "") {
    const parsedDays = Math.round(Number(rawInput.validityDays));
    if (!Number.isFinite(parsedDays) || parsedDays < 1 || parsedDays > 36500) {
      throw new SuperadminValidationError(
        "مدة الصلاحية بالأيام يجب أن تكون بين 1 و 36500 / validityDays must be 1..36500",
        "INVALID_EXPIRY"
      );
    }
    rawExpiresAt = new Date(Date.now() + parsedDays * 86_400_000).toISOString();
  }
  if (!rawExpiresAt) {
    rawExpiresAt = "2027-12-31";
  }
  const parsedExpiry = new Date(rawExpiresAt);
  if (Number.isNaN(parsedExpiry.getTime()) || parsedExpiry.getTime() <= Date.now()) {
    throw new SuperadminValidationError(
      "تاريخ الانتهاء يجب أن يكون تاريخاً صحيحاً في المستقبل / expiresAt must be a valid future date",
      "INVALID_EXPIRY"
    );
  }

  const clampOptInt = (val: unknown, min: number, max: number): number | undefined => {
    if (val === undefined || val === null || val === "") return undefined;
    const n = Math.round(Number(val));
    if (!Number.isFinite(n)) return undefined;
    return Math.max(min, Math.min(max, n));
  };

  const maxUsersOpt = clampOptInt(rawInput.maxUsers ?? rawInput.maxSeats ?? rawInput.users, 1, 10000);
  const winPerUserOpt = clampOptInt(rawInput.winPerUser, 0, 10);
  const androidPerUserOpt = clampOptInt(rawInput.androidPerUser, 0, 10);
  if (
    winPerUserOpt !== undefined &&
    androidPerUserOpt !== undefined &&
    winPerUserOpt + androidPerUserOpt < 1
  ) {
    throw new SuperadminValidationError(
      "يجب السماح بجهاز واحد على الأقل لكل مستخدم (ويندوز أو أندرويد) / At least one device per user required",
      "INVALID_DEVICE_LIMITS"
    );
  }
  const maxBranchesOpt = clampOptInt(rawInput.maxBranches, 1, 1000);
  const maxLanSeatsOpt = clampOptInt(rawInput.maxLanSeats, 1, 10000);

  const rawHwidSource =
    typeof rawInput.requestCode === "string" && rawInput.requestCode.trim()
      ? rawInput.requestCode
      : typeof rawInput.hwid === "string"
        ? rawInput.hwid
        : "*";
  const normalizedHwid = normalizeLicenseHwidInput(rawHwidSource);
  const allowedModes = parseAllowedModesInput(rawInput.allowedModes);

  if (!hasLicensePrivateKey()) {
    throw new SuperadminValidationError(
      "مفتاح التوقيع الخاص غير متوفر على الخادم (keys/uas-license-private.pem) / Signing private key missing on server",
      "SIGNING_KEY_MISSING",
      503
    );
  }

  const projectRoot = resolveWritableProjectRoot();
  const dataDir = resolveLicenseDataDirectory();
  const scriptPath = path.join(/*turbopackIgnore: true*/ projectRoot, "scripts", "licensing", "issue-license.mjs");
  if (!fs.existsSync(/*turbopackIgnore: true*/ scriptPath)) {
    throw new Error(`License issuer script not found at ${scriptPath}`);
  }

  const outUasPath = path.join(/*turbopackIgnore: true*/ dataDir, "licenses", slug, `${slug}.uas`);
  fs.mkdirSync(path.dirname(/*turbopackIgnore: true*/ outUasPath), { recursive: true });

  const args = [
    scriptPath,
    "--slug",
    slug,
    "--root-domain",
    defaultDomain,
    "--company",
    companyName,
    "--name-ar",
    nameAr,
    "--name-en",
    nameEn,
    "--plan",
    plan,
    "--expires",
    rawExpiresAt,
    "--hwid",
    normalizedHwid,
    "--modes",
    allowedModes.join(","),
    "--out",
    outUasPath,
  ];

  if (maxUsersOpt !== undefined) args.push("--users", String(maxUsersOpt));
  if (winPerUserOpt !== undefined) args.push("--win-per-user", String(winPerUserOpt));
  if (androidPerUserOpt !== undefined) args.push("--android-per-user", String(androidPerUserOpt));
  if (maxBranchesOpt !== undefined) args.push("--branches", String(maxBranchesOpt));
  if (maxLanSeatsOpt !== undefined) args.push("--seats", String(maxLanSeatsOpt));

  if (provisionTenant) {
    args.push("--admin-email", adminEmail);
    if (typeof rawInput.adminUsername === "string" && rawInput.adminUsername.trim()) {
      args.push("--admin-username", rawInput.adminUsername.trim());
    }
    if (typeof rawInput.adminName === "string" && rawInput.adminName.trim()) {
      args.push("--admin-name", rawInput.adminName.trim().replace(/\s+/g, " ").slice(0, 100));
    }
    if (typeof rawInput.adminPassword === "string" && rawInput.adminPassword.length >= 6) {
      args.push("--admin-password", rawInput.adminPassword);
    }
  } else {
    args.push("--no-provision");
  }

  await execFileAsync(process.execPath, args, {
    cwd: projectRoot,
    env: buildIssuerEnv(),
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });

  cleanupStrayRootLicenseFiles(projectRoot);
  mirrorArtifactsToStandalone(projectRoot, slug);

  // Refresh in-memory registry so the running process immediately recognizes the new subdomain
  resetRegistryForTests();
  ensureRegistryInitialized();

  const slugUasPath = path.join(/*turbopackIgnore: true*/ dataDir, "licenses", slug, `${slug}.uas`);
  const slugTxtPath = path.join(/*turbopackIgnore: true*/ dataDir, "licenses", slug, `${slug}.uaskey.txt`);
  const uasMeta = readUasFileMetadata(slugUasPath);
  const txtMeta = readTxtMetadata(slugTxtPath);

  if (!uasMeta) {
    throw new Error(`Issued license file missing or invalid at ${slugUasPath}`);
  }

  const lic = uasMeta.license;
  const finalAdminEmail = lic.admin_credentials?.email || txtMeta.adminEmail || adminEmail;
  const finalAdminUsername = lic.admin_credentials?.username || txtMeta.adminUsername || "admin";
  const finalAdminPassword = lic.admin_credentials?.password || txtMeta.adminPassword || "";

  if (provisionTenant && !isSqliteRuntime()) {
    const regMeta = getTenantMetadata(slug);
    if (regMeta) {
      await upsertTenantInCentralDb(regMeta).catch(() => {});
    }
    await getTenantPrisma(slug, {
      adminEmail: finalAdminEmail,
      adminUsername: finalAdminUsername,
      adminPassword: finalAdminPassword || undefined,
      adminName: companyName,
    });
  }

  return {
    licenseId: lic.license_id,
    slug,
    companyName: lic.company_name || lic.customer_name || companyName,
    nameAr: lic.name_ar || nameAr,
    nameEn: lic.name_en || nameEn,
    workspaceUrl: lic.tenant_url || buildTenantWorkspaceUrl(slug, defaultDomain),
    plan,
    adminEmail: finalAdminEmail,
    adminUsername: finalAdminUsername,
    adminPassword: finalAdminPassword,
    uaskey: txtMeta.uaskey || uasMeta.uaskey,
    hwid: lic.hwid || normalizedHwid,
    allowedModes: lic.allowed_modes || allowedModes,
    maxUsers: lic.max_users ?? maxUsersOpt ?? 7,
    winPerUser: lic.per_user_devices?.windows ?? winPerUserOpt ?? 1,
    androidPerUser: lic.per_user_devices?.android ?? androidPerUserOpt ?? 1,
    maxBranches: lic.max_branches ?? maxBranchesOpt ?? 3,
    maxLanSeats: lic.max_lan_seats ?? maxLanSeatsOpt ?? lic.max_users ?? maxUsersOpt ?? 7,
    provisioned: provisionTenant,
    expiresAt: lic.expires_at,
    issuedAt: lic.issued_at,
    hasUasFile: fs.existsSync(/*turbopackIgnore: true*/ slugUasPath),
    hasTxtFile: fs.existsSync(/*turbopackIgnore: true*/ slugTxtPath),
  };
}

/**
 * Resolves a downloadable license artifact (`.uas` or `.uaskey.txt`) with strict
 * slug validation and path traversal protection.
 */
export function resolveSafeLicenseDownloadFile(
  rawSlug: string,
  rawType: string | null
):
  | {
      ok: true;
      filePath: string;
      filename: string;
      contentType: string;
      content: Buffer;
    }
  | { ok: false; status: number; error: string } {
  const slug = String(rawSlug || "").trim().toLowerCase();
  if (!slug || !STRICT_TENANT_SLUG_REGEX.test(slug) || !validateTenantSlug(slug).valid) {
    return {
      ok: false,
      status: 400,
      error: "معرف النطاق الفرعي غير صالح / Invalid tenant slug",
    };
  }

  const type = String(rawType || "uas").trim().toLowerCase();
  if (type !== "uas" && type !== "txt") {
    return {
      ok: false,
      status: 400,
      error: "نوع الملف غير صالح (uas | txt) / Invalid file type (expected uas or txt)",
    };
  }

  const dataDir = resolveLicenseDataDirectory();
  const licensesBase = path.resolve(/*turbopackIgnore: true*/ dataDir, "licenses");
  const tenantDir = path.resolve(/*turbopackIgnore: true*/ licensesBase, slug);

  if (!tenantDir.startsWith(licensesBase + path.sep)) {
    return { ok: false, status: 400, error: "Invalid path" };
  }

  const candidates =
    type === "uas"
      ? [`${slug}.uas`, "license.uas"]
      : [`${slug}.uaskey.txt`, "license.uaskey.txt"];

  for (const name of candidates) {
    const resolved = path.resolve(/*turbopackIgnore: true*/ tenantDir, name);
    if (!resolved.startsWith(tenantDir + path.sep)) {
      return { ok: false, status: 400, error: "Invalid path" };
    }
    if (fs.existsSync(/*turbopackIgnore: true*/ resolved)) {
      const content = fs.readFileSync(/*turbopackIgnore: true*/ resolved);
      return {
        ok: true,
        filePath: resolved,
        filename: type === "uas" ? `${slug}.uas` : `${slug}.uaskey.txt`,
        contentType: type === "uas" ? "application/octet-stream" : "text/plain; charset=utf-8",
        content,
      };
    }
  }

  return {
    ok: false,
    status: 404,
    error: "ملف الترخيص غير موجود لهذه المنشأة / License file not found for this tenant",
  };
}
