import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AdminLoginClient } from "@/components/admin/AdminLoginClient";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/authSession";
import { isAdminPortalHost } from "@/lib/licensing/adminPortalHost";
import { resolveTenantStorefrontBranding } from "@/lib/marketplace/marketplaceService";
import { extractCloudRootDomainFromOriginOrHost } from "@/lib/serverConnection";
import {
  extractSubdomainSlugFromHost,
  getActiveCustomDomainSlugFromMemory,
  resolveMarketplaceHostInfo,
} from "@/lib/tenant/edgeHostRouting";

export const dynamic = "force-dynamic";

function normalizeSlug(raw?: string | null): string {
  const clean = String(raw || "").trim().toLowerCase();
  if (!clean || clean === "default") return "";
  return /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(clean) ? clean : "";
}

async function resolveAdminHostContext() {
  const reqHeaders = await headers();
  const rawHost = (
    reqHeaders.get("x-forwarded-host") ||
    reqHeaders.get("host") ||
    ""
  )
    .split(",")[0]
    .trim()
    .toLowerCase();
  const hostNoPort = rawHost.split(":")[0];
  const isLocalHost =
    hostNoPort === "localhost" ||
    hostNoPort === "127.0.0.1" ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostNoPort);
  const rootDomain =
    extractCloudRootDomainFromOriginOrHost(hostNoPort) ||
    (process.env.APP_DOMAIN || process.env.NEXT_PUBLIC_APP_DOMAIN || "trading-ye.online")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "") ||
    "trading-ye.online";

  const marketHost = resolveMarketplaceHostInfo(hostNoPort, rootDomain);
  const onAdminPortal = isAdminPortalHost(hostNoPort);
  const customSlug = normalizeSlug(getActiveCustomDomainSlugFromMemory(hostNoPort));
  const resolvedHeader = normalizeSlug(reqHeaders.get("x-uas-resolved-tenant"));
  const subSlug = marketHost.isMarketplaceHost
    ? ""
    : normalizeSlug(extractSubdomainSlugFromHost(hostNoPort, rootDomain));

  const tenantSlug = onAdminPortal ? "" : customSlug || subSlug || resolvedHeader;

  return {
    rawHost,
    hostNoPort,
    isLocalHost,
    rootDomain,
    marketHost,
    onAdminPortal,
    tenantSlug,
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await resolveAdminHostContext();
  if (ctx.tenantSlug) {
    const branding = await resolveTenantStorefrontBranding(ctx.tenantSlug, ctx.rootDomain);
    const title = branding
      ? `${branding.nameAr} — بوابة الإدارة | Admin`
      : `${ctx.tenantSlug} — Admin Login`;
    return {
      title,
      robots: { index: false, follow: false },
      ...(branding?.effectiveFaviconUrl
        ? {
            icons: {
              icon: [{ url: branding.effectiveFaviconUrl }],
              shortcut: [{ url: branding.effectiveFaviconUrl }],
              apple: [{ url: branding.effectiveFaviconUrl }],
            },
          }
        : {}),
    };
  }
  return {
    title: "UAS Platform Administration | بوابة إدارة المنصة",
    robots: { index: false, follow: false },
  };
}

export default async function AdminLoginPage() {
  const ctx = await resolveAdminHostContext();

  // Never expose admin login forms on marketplace domains
  if (ctx.marketHost.isMarketplaceHost) {
    if (ctx.isLocalHost) {
      notFound();
    }
    const target = ctx.marketHost.tenantSlug
      ? `https://${ctx.marketHost.tenantSlug}.${ctx.rootDomain}/admin`
      : `https://${ctx.rootDomain}/admin`;
    redirect(target);
  }

  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(SESSION_COOKIE_NAME)?.value || null;
  const verified = verifySessionToken(sessionToken);

  if (ctx.tenantSlug) {
    const expectedTid = ctx.tenantSlug.replace(/-/g, "_");
    if (
      verified &&
      verified.tid.replace(/-/g, "_") === expectedTid
    ) {
      redirect("/dashboard");
    }

    const branding = await resolveTenantStorefrontBranding(ctx.tenantSlug, ctx.rootDomain);
    return (
      <AdminLoginClient
        mode="tenant"
        rootDomain={ctx.rootDomain}
        tenantSlug={ctx.tenantSlug}
        tenantBranding={branding}
      />
    );
  }

  // Platform Apex / AdminPortal host
  if (verified && verified.tid === "default" && verified.role === "SUPER_ADMIN") {
    redirect("/control-panel");
  }

  return (
    <AdminLoginClient
      mode="platform"
      rootDomain={ctx.rootDomain}
    />
  );
}
