import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { defaultPrisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { createPrismaSeatStore } from "@/lib/licensing/prismaSeatStore";
import { releaseKeySeat, verifyKeyRequest } from "@/lib/licensing/licenseAuthority";
import {
  decodeLicenseInput,
  loadInstalledLicense,
  verifyLicenseSignature,
} from "@/lib/licensing/verifier";
import { evaluateLicenseGovernance } from "@/lib/controlPanel/governanceStore";
import { isLoopbackHostname, isTenantAdminRole } from "@/lib/licensing/seatContext";
import { normalizeUserEmail } from "@/lib/licensing/seatService";
import {
  extractCloudRootDomainFromOriginOrHost,
  LEGACY_CLOUD_DOMAIN,
} from "@/lib/serverConnection";
import {
  buildTenantWorkspaceUrl,
  ensureTenantRegistered,
  findTenantBySlug,
  generateTenantSlug,
  getTenantPrisma,
  isPostgresRuntime,
  listExistingSlugs,
  normalizeTenantId,
  resolveTenantPostgresDbName,
  runWithTenant,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

/**
 * Cloud license authority — https://trading-ye.online/api/licensing/verify-key
 *
 * POST { key, company_name, user_email, platform, hwid, device_name? }
 *   → verifies the Ed25519-signed UASKEY, the company name and the seat quota
 *     (7 users × 1 Windows + 1 Android) in the shared LicenseDeviceBinding table.
 *
 * POST { action: "release", key, user_email, platform? }  + `Authorization: Bearer $UAS_VENDOR_ADMIN_TOKEN`
 *   → vendor-side seat release (disabled unless UAS_VENDOR_ADMIN_TOKEN is configured).
 *
 * CORS is applied globally by src/proxy.ts (the Android/Capacitor app calls this cross-origin).
 */

// Small per-IP rate limiter (best effort, in-memory)
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;
const hits = new Map<string, number[]>();

function rateLimited(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (v.every((t) => now - t >= WINDOW_MS)) hits.delete(k);
  }
  return recent.length > MAX_PER_WINDOW;
}

function timingSafeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function resolveRequestRootDomain(req: NextRequest): string {
  const hostRaw = (
    req.headers.get("x-forwarded-host") ||
    req.headers.get("host") ||
    ""
  )
    .split(",")[0]
    .trim()
    .toLowerCase()
    .split(":")[0];

  const fromHost = extractCloudRootDomainFromOriginOrHost(hostRaw);
  if (fromHost) return fromHost;

  const configured = (
    process.env.APP_DOMAIN ||
    process.env.NEXT_PUBLIC_APP_DOMAIN ||
    process.env.NEXT_PUBLIC_APP_URL ||
    ""
  )
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    ?.split(":")[0]
    ?.replace(/^www\./, "");

  return configured && !isLoopbackHostname(configured) ? configured : "trading-ye.online";
}

function normalizeTenantUrlForRootDomain(
  rawUrl: string | null | undefined,
  effectiveRootDomain: string
): string | null {
  if (!rawUrl) return null;
  const legacyPattern = new RegExp(`\\.${LEGACY_CLOUD_DOMAIN.replace(/\./g, "\\.")}(?=\\/|$)`, "gi");
  if (effectiveRootDomain !== LEGACY_CLOUD_DOMAIN && legacyPattern.test(rawUrl)) {
    return rawUrl.replace(legacyPattern, `.${effectiveRootDomain}`);
  }
  if (effectiveRootDomain !== "trading-ye.online" && /\.trading-ye\.online(\/|$)/i.test(rawUrl)) {
    return rawUrl.replace(/\.trading-ye\.online/gi, `.${effectiveRootDomain}`);
  }
  return rawUrl;
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const ip = (req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local").split(",")[0].trim();
    if (rateLimited(ip)) {
      return NextResponse.json(
        { success: false, code: "RATE_LIMITED", error: "محاولات كثيرة، حاول لاحقاً. / Too many requests, try again later." },
        { status: 429 }
      );
    }

    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const body = (await req.json()) as Record<string, unknown>;
    const effectiveRootDomain = resolveRequestRootDomain(req);
    const decodedPre = typeof body.key === "string" ? decodeLicenseInput(body.key) : null;
    const isValidSignedPre = Boolean(decodedPre && verifyLicenseSignature(decodedPre));

    if (body.action !== "release" && decodedPre && isValidSignedPre) {
      const existingBySlugPre = decodedPre.tenant_slug ? findTenantBySlug(decodedPre.tenant_slug) : null;
      const preGovCheck = evaluateLicenseGovernance({
        licenseId: decodedPre.license_id,
        slug: decodedPre.tenant_slug || existingBySlugPre?.slug || null,
        registryStatus: existingBySlugPre?.status || null,
        expiresAt: decodedPre.expires_at,
      });
      if (!preGovCheck.allowed) {
        return NextResponse.json(
          {
            success: false,
            code: preGovCheck.code || `LICENSE_${preGovCheck.status}`,
            status: preGovCheck.status,
            error: preGovCheck.error,
          },
          { status: 403 }
        );
      }
    }

    // Resolve target tenant DB BEFORE binding/releasing seats so isolated tenants (e.g. alnsyry) store seats in their own DB.
    let targetTenantId = "default";
    let targetPrisma = defaultPrisma;
    let resolvedMeta: ReturnType<typeof ensureTenantRegistered> | null = null;

    if (decodedPre && isValidSignedPre) {
      const existingBySlugPre = decodedPre.tenant_slug ? findTenantBySlug(decodedPre.tenant_slug) : null;
      const defaultInstalled = loadInstalledLicense("default").license;
      const isRootDefaultLicense =
        !existingBySlugPre &&
        !decodedPre.admin_credentials &&
        Boolean(defaultInstalled && defaultInstalled.license_id === decodedPre.license_id);
      const companyForTenant = (decodedPre.company_name || decodedPre.customer_name || "").trim();

      if (!isRootDefaultLicense && (existingBySlugPre || decodedPre.tenant_slug || companyForTenant)) {
        try {
          const derivedSlug =
            existingBySlugPre?.slug ||
            decodedPre.tenant_slug ||
            generateTenantSlug(decodedPre.name_en || companyForTenant, {
              existingSlugs: listExistingSlugs(),
              rootDomain: effectiveRootDomain,
            }).slug;
          const resolvedId = existingBySlugPre?.tenantId || normalizeTenantId(derivedSlug);
          const resolvedPgDb =
            existingBySlugPre?.postgresDb ||
            (isPostgresRuntime() && !existingBySlugPre?.schemaOrDb?.startsWith("tenant_")
              ? resolveTenantPostgresDbName(resolvedId)
              : undefined);
          resolvedMeta = ensureTenantRegistered(resolvedId, companyForTenant || derivedSlug, {
            slug: derivedSlug,
            nameAr: decodedPre.name_ar || companyForTenant || derivedSlug,
            nameEn: decodedPre.name_en || companyForTenant || derivedSlug,
            licenseId: decodedPre.license_id,
            postgresDb: resolvedPgDb,
            sqliteDbPath: existingBySlugPre?.sqliteDbPath || `data/tenants/${derivedSlug}.db`,
            allowedModes: decodedPre.allowed_modes,
            maxSeats: decodedPre.max_users,
          });
          targetTenantId = resolvedMeta.tenantId;
          targetPrisma = await getTenantPrisma(
            resolvedMeta.tenantId,
            decodedPre.admin_credentials
              ? {
                  adminEmail: decodedPre.admin_credentials.email,
                  adminUsername: decodedPre.admin_credentials.username,
                  adminPassword: decodedPre.admin_credentials.password,
                }
              : undefined
          );
        } catch (provErr) {
          console.warn("[Licensing verify-key] Non-fatal tenant DB pre-resolution notice:", provErr);
        }
      }
    }

    return await runWithTenant(targetTenantId, async () => {
      const store = createPrismaSeatStore(targetPrisma, targetPrisma);

      if (body.action === "release") {
        const adminToken = (process.env.UAS_VENDOR_ADMIN_TOKEN || "").trim();
        const auth = req.headers.get("authorization") || "";
        const presented = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
        if (!adminToken || !presented || !timingSafeEqual(adminToken, presented)) {
          return NextResponse.json(
            { success: false, code: "FORBIDDEN", error: "غير مصرح / Vendor admin authorization required." },
            { status: 403 }
          );
        }
        const out = await releaseKeySeat(body, { store });
        return NextResponse.json(out.body, { status: out.status });
      }

      let targetUserRole: string | null = null;
      let targetUnlimitedDevices = false;
      const normalizedEmail = normalizeUserEmail(typeof body.user_email === "string" ? body.user_email : "");
      if (normalizedEmail) {
        try {
          const matchedUser = await targetPrisma.user.findFirst({
            where: { email: normalizedEmail },
            select: { role: true, active: true, isActive: true, archivedAt: true },
          });
          if (matchedUser && matchedUser.active !== false && matchedUser.isActive !== false && !matchedUser.archivedAt) {
            targetUserRole = matchedUser.role;
            targetUnlimitedDevices = isTenantAdminRole(matchedUser.role);
          }
        } catch {
          // Non-fatal if User table unavailable
        }
      }

      const out = await verifyKeyRequest(body, {
        store,
        userRole: targetUserRole,
        unlimitedDevices: targetUnlimitedDevices,
        userAgent: (req.headers.get("user-agent") || "").trim(),
        ipAddress: ip,
      });
      if (out.status === 200 && out.body.success && out.body.license) {
        const lic = out.body.license as {
          company_name?: string;
          customer_name?: string;
          license_id?: string;
          tenant_slug?: string;
          tenant_url?: string;
          expires_at?: string;
          name_ar?: string;
          name_en?: string;
          max_users?: number;
          allowed_modes?: ("local" | "lan" | "cloud")[];
        };
        const existingBySlug = lic.tenant_slug ? findTenantBySlug(lic.tenant_slug) : resolvedMeta;
        const govCheck = evaluateLicenseGovernance({
          licenseId: lic.license_id,
          slug: lic.tenant_slug || existingBySlug?.slug || null,
          registryStatus: existingBySlug?.status || null,
          expiresAt: lic.expires_at || null,
        });
        if (!govCheck.allowed) {
          return NextResponse.json(
            {
              success: false,
              code: govCheck.code || `LICENSE_${govCheck.status}`,
              status: govCheck.status,
              error: govCheck.error,
            },
            { status: 403 }
          );
        }
        if (resolvedMeta) {
          out.body.tenant_slug = resolvedMeta.slug;
          out.body.tenant_url =
            normalizeTenantUrlForRootDomain(resolvedMeta.tenantUrl, effectiveRootDomain) ||
            buildTenantWorkspaceUrl(resolvedMeta.slug, effectiveRootDomain);
          out.body.tenant_id = resolvedMeta.tenantId;
          out.body.allowed_modes = lic.allowed_modes;
        } else if (lic.tenant_slug || lic.tenant_url) {
          const slug = existingBySlug?.slug || lic.tenant_slug;
          out.body.tenant_slug = slug;
          out.body.tenant_url =
            normalizeTenantUrlForRootDomain(lic.tenant_url, effectiveRootDomain) ||
            (slug ? buildTenantWorkspaceUrl(slug, effectiveRootDomain) : undefined);
          out.body.allowed_modes = lic.allowed_modes;
        }
      }
      return NextResponse.json(out.body, { status: out.status });
    });
  } catch (err) {
    console.error("[Licensing verify-key Error]:", err);
    return NextResponse.json(
      { success: false, code: "SERVER_ERROR", error: "تعذر التحقق من المفتاح. / Unable to verify key." },
      { status: 500 }
    );
  }
});
