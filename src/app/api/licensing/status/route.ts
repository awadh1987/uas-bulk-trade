import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantId, getTenantMetadata } from "@/lib/tenant";
import { getMachineHwid, getMachineRequestCode } from "@/lib/licensing/hwid";
import { loadInstalledLicense } from "@/lib/licensing/verifier";
import { checkLicenseAndClock } from "@/lib/licensing/guard";
import { getRuntimeConfig, getServerLanIps, getLanServerUrl } from "@/lib/runtimeMode";
import { getLicenseSeatPolicy } from "@/lib/licensing/licenseSchema";
import { createPrismaSeatStore } from "@/lib/licensing/prismaSeatStore";
import { createPrismaProfileRepo } from "@/lib/licensing/companyLockServer";
import { evaluateCompanyLock } from "@/lib/licensing/companyLock";
import { getSeatUsage, seatPolicyFromLicense } from "@/lib/licensing/seatService";
import { isLoopbackHostname } from "@/lib/licensing/seatContext";
import {
  extractCloudRootDomainFromOriginOrHost,
  LEGACY_CLOUD_DOMAIN,
} from "@/lib/serverConnection";

import { isAdminPortalRequestHeaders } from "@/lib/licensing/adminPortalHost";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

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

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  // On the isolated admin portal host this endpoint is only for authenticated platform admins.
  if (isAdminPortalRequestHeaders(req.headers)) {
    const adminAuth = await requireSuperadminRootAuth(req);
    if (!adminAuth.ok) return adminAuth.response;
  }
  const hwid = getMachineHwid();
  const requestCode = getMachineRequestCode();
  const runtimeConfig = getRuntimeConfig();
  const lanIps = getServerLanIps();
  const lanUrl = getLanServerUrl(runtimeConfig.port);

  const tenantId = getActiveTenantId();
  const meta = getTenantMetadata(tenantId);
  const seatToken = req.headers.get("x-uas-seat-token") || undefined;
  const clientIp = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local";

  const guardResult = await checkLicenseAndClock(runtimeConfig.mode, seatToken, clientIp);
  const { license } = loadInstalledLicense(tenantId);

  let remainingDays = 0;
  if (license?.expires_at) {
    const diff = new Date(license.expires_at).getTime() - Date.now();
    remainingDays = Math.max(0, Math.floor(diff / (1000 * 60 * 60 * 24)));
  }

  // Company lock + seat usage (company-locked v2 licenses only; counts only — no emails/devices)
  const seatPolicy = license ? getLicenseSeatPolicy(license) : null;
  let seats: { used_users: number; max_users: number; windows_bound: number; android_bound: number } | null = null;
  let companyMatches: boolean | null = null;
  if (license && seatPolicy?.companyLocked) {
    try {
      const usage = await getSeatUsage(createPrismaSeatStore(), license.license_id, seatPolicyFromLicense(license));
      seats = {
        used_users: usage.usedUsers,
        max_users: usage.maxUsers,
        windows_bound: usage.windowsBound,
        android_bound: usage.androidBound,
      };
      const evaluation = evaluateCompanyLock(seatPolicy.companyName as string, await createPrismaProfileRepo().get());
      companyMatches = evaluation.outcome !== "MISMATCH";
    } catch (e) {
      console.error("[Licensing Status] seat usage unavailable:", e);
    }
  }

  const effectiveRootDomain = resolveRequestRootDomain(req);
  const effectiveSlug =
    meta?.slug && meta.slug !== "default" ? meta.slug : tenantId === "default" ? null : tenantId;
  const rawTenantUrl =
    meta?.tenantUrl || (effectiveSlug ? `https://${effectiveSlug}.${effectiveRootDomain}` : null);
  const legacyDomainRe = new RegExp(`\\.${LEGACY_CLOUD_DOMAIN.replace(/\./g, "\\.")}(?=\\/|$)`, "gi");
  const effectiveTenantUrl = (() => {
    if (!rawTenantUrl) return null;
    if (effectiveRootDomain !== LEGACY_CLOUD_DOMAIN && legacyDomainRe.test(rawTenantUrl)) {
      return rawTenantUrl.replace(legacyDomainRe, `.${effectiveRootDomain}`);
    }
    if (effectiveRootDomain !== "trading-ye.online" && /\.trading-ye\.online(\/|$)/i.test(rawTenantUrl)) {
      return rawTenantUrl.replace(/\.trading-ye\.online/gi, `.${effectiveRootDomain}`);
    }
    return rawTenantUrl;
  })();
  const fallbackCloudUrl =
    effectiveRootDomain !== LEGACY_CLOUD_DOMAIN &&
    (!runtimeConfig.cloudUrl || runtimeConfig.cloudUrl.toLowerCase() === `https://${LEGACY_CLOUD_DOMAIN}`)
      ? `https://${effectiveRootDomain}`
      : runtimeConfig.cloudUrl;

  return NextResponse.json({
    request_code: requestCode,
    hwid,
    active_mode: runtimeConfig.mode,
    server_port: runtimeConfig.port,
    tenant_id: tenantId,
    tenant_slug: effectiveSlug,
    tenantSlug: effectiveSlug,
    tenant_url: effectiveTenantUrl,
    tenantUrl: effectiveTenantUrl,
    license_status: guardResult.status,
    code: guardResult.code || null,
    is_valid: guardResult.allowed,
    error: guardResult.error || null,
    customer_name: license?.customer_name || null,
    company_name: seatPolicy?.companyName ?? null,
    company_locked: Boolean(seatPolicy?.companyLocked),
    company_matches: companyMatches,
    seat_managed: Boolean(seatPolicy?.companyLocked),
    max_users: seatPolicy?.companyLocked ? seatPolicy.maxUsers : null,
    per_user_devices: seatPolicy?.companyLocked ? seatPolicy.perUserDevices : null,
    seats,
    license_id: license?.license_id || null,
    allowed_modes: license?.allowed_modes || meta?.allowedModes || ["local", "lan", "cloud"],
    allowedModes: license?.allowed_modes || meta?.allowedModes || ["local", "lan", "cloud"],
    max_branches: license?.max_branches || 1,
    max_lan_seats: license?.max_lan_seats || 1,
    active_seats: guardResult.activeSeatsCount || 1,
    expires_at: license?.expires_at || null,
    issued_at: license?.issued_at || null,
    remaining_days: remainingDays,
    server_lan_ips: lanIps,
    lan_url: lanUrl,
    cloud_url: effectiveTenantUrl || fallbackCloudUrl,
  });
});
