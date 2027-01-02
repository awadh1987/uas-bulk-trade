"use client";
import { isInstalledClientApp } from "@/lib/runtimePlatform";

import React, { useId, useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  Building2,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  ExternalLink,
  Globe2,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  Plus,
  QrCode,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  TrendingUp,
  UserPlus,
  Users,
} from "lucide-react";
import { DualLogoBadge } from "@/components/DualLogoBadge";
import { SubscriptionSignup } from "@/components/SubscriptionSignup";
import { LandingInstallerCards } from "@/components/landing/LandingInstallerCards";
import { ThemeSwitcherControl } from "@/components/ThemeSwitcherControl";
import { MotionModeToggle, SlideIn, Tilt3DCard } from "@/components/SlideMotion";
import { buildTenantAccentVars } from "@/lib/themeEngine";
import { getApiBaseUrl, resetStaleTenantStateOnApexWeb } from "@/lib/apiClient";
import { resolveBrandDisplayName, resolveEffectiveTagline } from "@/lib/branding";
import { isPlatformSaasCopy, resolveTenantBrand } from "@/lib/tenant/tenantBrandResolver";
import {
  COMMERCIAL_ROOT_NAME_AR,
  COMMERCIAL_ROOT_NAME_EN,
  COMMERCIAL_TAGLINE_AR,
  COMMERCIAL_TAGLINE_EN,
  normalizeCommercialLandingCopy,
} from "@/lib/commercialLandingCopy";
import { fmtNum } from "@/lib/formulas";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import {
  buildMarketplaceHubUrl,
  buildTenantMarketplaceUrl,
  extractSubdomainSlugFromHost,
} from "@/lib/tenant/edgeHostRouting";
import { isSafeActionUrl, isSafeMediaUrl } from "@/lib/security/safeUrl";
import type {
  CmsLandingSectionDto,
  CmsPolicyPageSummaryDto,
  PublicMasterSettingsDto,
  SystemBroadcastDto,
} from "@/lib/cms/cmsTypes";
import type {
  LanguageCode,
  TabId,
  ThemeName,
  UasBootstrapState,
  UasEnterpriseProfile,
  UasUser,
} from "@/types/uas";

function resolveDisplayRootDomain(): string {
  const configured = (
    process.env.NEXT_PUBLIC_APP_DOMAIN ||
    process.env.NEXT_PUBLIC_APP_URL ||
    ""
  )
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/^www\./, "");
  if (configured) return configured;
  return "trading-ye.online";
}

export type ClientPortalEntrySection =
  | "catalog"
  | "new_request"
  | "requests"
  | "statement"
  | "profile";

interface LandingPageProps {
  state: UasBootstrapState;
  lang: LanguageCode;
  theme?: ThemeName;
  currentUser?: UasUser | null;
  initialTenantSlug?: string | null;
  onEnterErp?: (tab?: TabId) => void;
  onOpenLogin?: () => void;
  onOpenClientPortal?: (
    initialAuthTab?: "login" | "register",
    initialSection?: ClientPortalEntrySection
  ) => void;
  onToggleLang: () => void;
  onChangeTheme?: (next: ThemeName) => void;
  onSelectProjectCard?: (projectId: string) => void;
}

interface PublicSummary {
  projects: number;
  warehouses?: number;
  catalogItems?: number;
  vendors: number;
  customers: number;
  postedJournals: number;
  totalAssets: number;
  totalRevenue: number;
  isLedgerBalanced: boolean;
}

const noopSubscribe = () => () => { };
const getClientInstalledSnapshot = () => isInstalledClientApp();
const getServerInstalledSnapshot = () => false;
const getClientYearSnapshot = () => new Date().getFullYear();
const getServerYearSnapshot = () => 2026;
const getClientHostSlugSnapshot = () =>
  typeof window !== "undefined" ? extractSubdomainSlugFromHost(window.location.host) : null;
const getServerHostSlugSnapshot = (): string | null => null;

interface VerifyResult {
  verified: boolean;
  documentType?: string;
  reference?: string;
  party?: string;
  amount?: number;
  currency?: string;
  date?: string;
  treasury?: string;
  hash?: string;
  status?: string;
  message?: string;
}

function shuffleItems<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function LandingPage({
  state,
  lang,
  theme = "emerald",
  initialTenantSlug = null,
  onOpenLogin,
  onOpenClientPortal,
  onToggleLang,
  onChangeTheme,
}: LandingPageProps) {
  const formUid = useId();
  const profile = state.enterpriseProfile;
  const isAr = lang === "ar";
  const isInstalledApp = useSyncExternalStore(
    noopSubscribe,
    getClientInstalledSnapshot,
    getServerInstalledSnapshot
  );
  const isHydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );
  const footerYear = useSyncExternalStore(noopSubscribe, getClientYearSnapshot, getServerYearSnapshot);
  const hydratedHostSlug = useSyncExternalStore(
    noopSubscribe,
    getClientHostSlugSnapshot,
    getServerHostSlugSnapshot
  );
  const [query, setQuery] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);
  const [publicMetrics, setPublicMetrics] = useState<PublicSummary | null>(null);
  const [publicProfile, setPublicProfile] = useState<Partial<UasEnterpriseProfile> | null>(null);
  const [cmsSettings, setCmsSettings] = useState<PublicMasterSettingsDto | null>(null);
  const [cmsSections, setCmsSections] = useState<CmsLandingSectionDto[]>([]);
  const [cmsPolicies, setCmsPolicies] = useState<CmsPolicyPageSummaryDto[]>([]);
  const [activeBroadcasts, setActiveBroadcasts] = useState<SystemBroadcastDto[]>([]);
  const [dismissedBroadcastIds, setDismissedBroadcastIds] = useState<string[]>([]);
  const [activeTenants, setActiveTenants] = useState<
    Array<{
      slug: string;
      nameAr: string;
      nameEn: string;
      tenantUrl: string;
      logoUrl?: string | null;
      brandColor?: string;
      sector?: string;
      taglineAr?: string;
      taglineEn?: string;
      publishedItemCount?: number;
    }>
  >([]);
  const [tenantClientCards, setTenantClientCards] = useState<
    Array<{
      id: string;
      displayName: string;
      avatarChar: string;
      avatarColor: string;
      clientType: string;
      loginUrl: string;
    }>
  >([]);
  const [fetchedTenantPortalInfo, setFetchedTenantPortalInfo] = useState<{
    isTenantWorkspace: boolean;
    tenantSlug: string | null;
    tenantUrl: string;
    taglineAr?: string;
    taglineEn?: string;
    welcomeNoticeAr?: string;
    welcomeNoticeEn?: string;
    supportEmail?: string;
  } | null>(null);
  const [tenantStoreStats, setTenantStoreStats] = useState<{
    publishedItemCount: number;
    categoryCount: number;
    loaded: boolean;
  }>({ publishedItemCount: 0, categoryCount: 0, loaded: false });
  const normalizedInitialSlug =
    initialTenantSlug && initialTenantSlug !== "default"
      ? initialTenantSlug.trim().toLowerCase()
      : null;
  const displayRootForRender = resolveDisplayRootDomain();
  const resolvedBootstrapSlug = hydratedHostSlug || normalizedInitialSlug;
  const tenantPortalInfo =
    fetchedTenantPortalInfo ??
    (resolvedBootstrapSlug
      ? {
          isTenantWorkspace: true,
          tenantSlug: resolvedBootstrapSlug,
          tenantUrl: `https://${resolvedBootstrapSlug}.${displayRootForRender}`,
        }
      : null);

  useEffect(() => {
    let active = true;
    resetStaleTenantStateOnApexWeb();
    const hostSlug =
      typeof window !== "undefined" ? extractSubdomainSlugFromHost(window.location.host) : null;
    const querySlug =
      typeof window !== "undefined"
        ? (new URLSearchParams(window.location.search).get("slug") || "").trim().toLowerCase()
        : "";
    const publicSlugSuffix = !hostSlug && querySlug ? `?slug=${encodeURIComponent(querySlug)}` : "";
    const displayRoot = resolveDisplayRootDomain();

    fetch(`/api/public/tenant-branding`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data?.branding || typeof data.branding !== "object") return;
        setPublicProfile((prev) => ({
          ...(prev || {}),
          ...(data.branding as Partial<UasEnterpriseProfile>),
        }));
      })
      .catch(() => null);

    fetch(`/api/public/tenant${publicSlugSuffix}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.profile && typeof data.profile === "object") {
          setPublicProfile((prev) => ({
            ...(prev || {}),
            ...(data.profile as Partial<UasEnterpriseProfile>),
          }));
        }
        if (Array.isArray(data.activeTenants)) {
          const normalizedTenants = (
            data.activeTenants as Array<{
              slug: string;
              nameAr: string;
              nameEn: string;
              tenantUrl: string;
            }>
          ).map((t) => ({
            ...t,
            tenantUrl:
              displayRoot !== "qat.world" && /\.qat\.world(\/|$)/i.test(t.tenantUrl || "")
                ? `https://${t.slug}.${displayRoot}`
                : t.tenantUrl || `https://${t.slug}.${displayRoot}`,
          }));
          setActiveTenants(shuffleItems(normalizedTenants));
        }
        if (Array.isArray(data.clientCards)) {
          setTenantClientCards(data.clientCards);
        }
        if (data.isTenantWorkspace) {
          setFetchedTenantPortalInfo({
            isTenantWorkspace: Boolean(data.isTenantWorkspace),
            tenantSlug: data.tenantSlug || hostSlug,
            tenantUrl:
              data.tenantUrl ||
              (hostSlug ? `https://${hostSlug}.${displayRoot}` : `https://${displayRoot}`),
            taglineAr: data.profile?.taglineAr || "",
            taglineEn: data.profile?.taglineEn || "",
            welcomeNoticeAr: data.profile?.welcomeNoticeAr || "",
            welcomeNoticeEn: data.profile?.welcomeNoticeEn || "",
            supportEmail: data.profile?.supportEmail || "",
          });
        }
      })
      .catch(() => null);

    fetch(`/api/public/verify${publicSlugSuffix}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.metrics) {
          setPublicMetrics(data.metrics as PublicSummary);
        }
        if (data.profile && typeof data.profile === "object") {
          setPublicProfile((prev) => prev || (data.profile as Partial<UasEnterpriseProfile>));
        }
      })
      .catch(() => null);

    fetch("/api/public/landing", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.settings) setCmsSettings(data.settings as PublicMasterSettingsDto);
        if (Array.isArray(data.sections)) setCmsSections(data.sections as CmsLandingSectionDto[]);
        if (Array.isArray(data.policies)) setCmsPolicies(data.policies as CmsPolicyPageSummaryDto[]);
        if (Array.isArray(data.broadcasts)) setActiveBroadcasts(data.broadcasts as SystemBroadcastDto[]);
      })
      .catch(() => null);

    return () => {
      active = false;
    };
  }, []);

  async function runVerifyLookup(lookupTerm: string) {
    const trimmed = lookupTerm.trim();
    if (!trimmed) return;
    setVerifying(true);
    try {
      const apiBase = getApiBaseUrl();
      const res = await fetch(`${apiBase}/api/public/verify?q=${encodeURIComponent(trimmed)}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as VerifyResult;
      setVerifyResult(data);
    } catch {
      setVerifyResult({
        verified: false,
        message: isAr ? "تعذر الاتصال بخدمة التحقق حالياً" : "Unable to reach verification service",
      });
    } finally {
      setVerifying(false);
    }
  }

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    await runVerifyLookup(query);
  }

  const baseEffectiveProfile = normalizeCommercialLandingCopy(
    publicProfile ? { ...profile, ...publicProfile } : profile
  );
  const isWhiteLabel = Boolean(baseEffectiveProfile?.whiteLabelEnabled);
  const isTenantBranded = Boolean(
    isWhiteLabel ||
    tenantPortalInfo?.isTenantWorkspace ||
    (baseEffectiveProfile?.tenantSlug && baseEffectiveProfile.tenantSlug !== "default")
  );
  const effectiveProfile =
    !isTenantBranded && cmsSettings
      ? {
          ...baseEffectiveProfile,
          ...(
            !baseEffectiveProfile?.logoLightUrl &&
            cmsSettings.logoLightUrl &&
            isSafeMediaUrl(cmsSettings.logoLightUrl)
              ? { logoLightUrl: cmsSettings.logoLightUrl }
              : {}
          ),
          ...(
            !baseEffectiveProfile?.logoDarkUrl &&
            cmsSettings.logoDarkUrl &&
            isSafeMediaUrl(cmsSettings.logoDarkUrl)
              ? { logoDarkUrl: cmsSettings.logoDarkUrl }
              : {}
          ),
        }
      : baseEffectiveProfile;
  const displayRootDomain = resolveDisplayRootDomain();
  const isLocalHostRuntime =
    isHydrated &&
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(window.location.hostname));
  const useLocalMarketplacePaths = isInstalledApp || isLocalHostRuntime;
  const activeTenantSlugRaw =
    tenantPortalInfo?.tenantSlug ||
    effectiveProfile?.tenantSlug ||
    normalizedInitialSlug ||
    null;
  const activeTenantSlug =
    activeTenantSlugRaw && activeTenantSlugRaw !== "default"
      ? activeTenantSlugRaw.trim().toLowerCase()
      : null;
  const isTenantStoreMode = Boolean(activeTenantSlug && isTenantBranded);

  useEffect(() => {
    if (!isTenantStoreMode || !activeTenantSlug) return;
    let active = true;
    fetch(
      `/api/public/marketplace?tenant=${encodeURIComponent(activeTenantSlug)}&locked=1&pageSize=1`,
      { cache: "no-store" }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            pagination?: { total?: number };
            categories?: unknown[];
          } | null
        ) => {
          if (!active || !d) return;
          setTenantStoreStats({
            publishedItemCount: Number(d.pagination?.total ?? 0),
            categoryCount: Array.isArray(d.categories) ? d.categories.length : 0,
            loaded: true,
          });
        }
      )
      .catch(() => null);
    return () => {
      active = false;
    };
  }, [activeTenantSlug, isTenantStoreMode]);

  const marketplaceUrl = isTenantStoreMode && activeTenantSlug
    ? buildTenantMarketplaceUrl(activeTenantSlug, displayRootDomain, {
        isLocalHost: useLocalMarketplacePaths,
      })
    : buildMarketplaceHubUrl(displayRootDomain, {
        isLocalHost: useLocalMarketplacePaths,
      });
  const marketplaceB2bUrl = isTenantStoreMode && activeTenantSlug
    ? useLocalMarketplacePaths
      ? `/portal?tier=wholesale&slug=${encodeURIComponent(activeTenantSlug)}`
      : `https://${activeTenantSlug}.${displayRootDomain}/portal?tier=wholesale`
    : useLocalMarketplacePaths
      ? buildMarketplaceHubUrl(displayRootDomain, {
          isLocalHost: true,
          extraQuery: "mode=b2b",
        })
      : `${marketplaceUrl}/?mode=b2b`;
  const marketplaceHostLabel = isTenantStoreMode && activeTenantSlug
    ? `market-${activeTenantSlug}.${displayRootDomain}`
    : `market.${displayRootDomain}`;
  const totalPublishedMarketplaceItems = activeTenants.reduce(
    (sum, t) => sum + (Number(t.publishedItemCount) || 0),
    0
  );
  const activeTenantUrl =
    tenantPortalInfo?.tenantUrl ||
    (activeTenantSlug ? `https://${activeTenantSlug}.${displayRootDomain}` : null);
  const welcomeNotice = isAr
    ? tenantPortalInfo?.welcomeNoticeAr || effectiveProfile?.welcomeNoticeAr || ""
    : tenantPortalInfo?.welcomeNoticeEn || effectiveProfile?.welcomeNoticeEn || "";
  const supportEmail =
    tenantPortalInfo?.supportEmail ||
    effectiveProfile?.supportEmail ||
    effectiveProfile?.email ||
    (!isTenantBranded ? cmsSettings?.supportEmail || "" : "");
  const effectiveContactPhone =
    profile?.contactPhone ||
    profile?.phone ||
    (!isTenantBranded ? cmsSettings?.supportPhone || "" : "");
  const effectiveContactWhatsApp =
    profile?.contactWhatsApp ||
    (!isTenantBranded ? cmsSettings?.supportWhatsApp || "" : "");
  const effectiveFooterLocation =
    profile?.contactAddress ||
    profile?.address ||
    (!isTenantBranded
      ? (isAr ? cmsSettings?.footerLocationAr : cmsSettings?.footerLocationEn) || ""
      : "");

  const isRootPlaceholderName =
    !isTenantBranded &&
    (!effectiveProfile?.isConfigured ||
      !effectiveProfile?.legalNameAr?.trim() ||
      effectiveProfile.legalNameAr.trim() === "اسم المنشأة" ||
      effectiveProfile.legalNameEn?.trim() === "Enterprise Name");
  const legalName = isWhiteLabel
    ? resolveBrandDisplayName(effectiveProfile, isAr ? "ar" : "en", activeTenantSlug)
    : isRootPlaceholderName
      ? isAr
        ? cmsSettings?.platformNameAr?.trim() || COMMERCIAL_ROOT_NAME_AR
        : cmsSettings?.platformNameEn?.trim() || COMMERCIAL_ROOT_NAME_EN
      : isAr
        ? effectiveProfile?.legalNameAr?.trim() || COMMERCIAL_ROOT_NAME_AR
        : effectiveProfile?.legalNameEn?.trim() || COMMERCIAL_ROOT_NAME_EN;
  const activePrimaryColor =
    effectiveProfile?.primaryColor ||
    effectiveProfile?.brandColor ||
    (!isTenantBranded ? cmsSettings?.primaryColor : undefined);
  const activeAccentColor =
    effectiveProfile?.accentColor ||
    (!isTenantBranded ? cmsSettings?.accentColor : undefined) ||
    activePrimaryColor;
  const activeLocale = isAr ? "ar" : "en";
  const cmsHero = !isTenantBranded
    ? cmsSections.find((s) => s.sectionKey === "hero" && s.locale === activeLocale && s.isVisible)
    : undefined;
  const cmsFooter = !isTenantBranded
    ? cmsSections.find((s) => s.sectionKey === "footer" && s.locale === activeLocale && s.isVisible)
    : undefined;
  const cmsAbout = !isTenantBranded
    ? cmsSections.find((s) => s.sectionKey === "about" && s.locale === activeLocale && s.isVisible)
    : undefined;
  const cmsBodySections = !isTenantBranded
    ? cmsSections
        .filter(
          (s) =>
            s.locale === activeLocale &&
            s.isVisible &&
            s.sectionKey !== "hero" &&
            s.sectionKey !== "footer" &&
            s.sectionKey !== "about"
        )
        .sort((a, b) => a.sortOrder - b.sortOrder)
    : [];
  const cmsHeroBadge =
    cmsHero && typeof cmsHero.content?.badge === "string" ? cmsHero.content.badge.trim() : "";
  const footerCopyright = isAr
    ? (effectiveProfile?.footerCopyrightAr || cmsSettings?.footerCopyrightAr || "").trim()
    : (effectiveProfile?.footerCopyrightEn || cmsSettings?.footerCopyrightEn || "").trim();
  const buildPolicyHref = (rawUrl: string | undefined, fallbackPath: string) => {
    const candidate = (rawUrl || fallbackPath).trim();
    const safe = isSafeActionUrl(candidate) ? candidate : fallbackPath;
    if (safe === "/privacy" || safe === "/terms" || safe.startsWith("/policies/")) {
      return `${safe}${safe.includes("?") ? "&" : "?"}lang=${activeLocale}`;
    }
    return safe;
  };
  const privacyHref = buildPolicyHref(cmsSettings?.privacyPolicyUrl, "/privacy");
  const termsHref = buildPolicyHref(cmsSettings?.legalTermsUrl, "/terms");
  const cmsFooterLinks = Array.isArray(cmsFooter?.content?.links)
    ? (cmsFooter!.content.links as Array<{ label?: unknown; url?: unknown }>)
        .filter(
          (lnk) =>
            typeof lnk?.label === "string" &&
            typeof lnk?.url === "string" &&
            lnk.label.trim() &&
            isSafeActionUrl(lnk.url.trim())
        )
        .map((lnk) => ({
          label: String(lnk.label).trim(),
          url: String(lnk.url).trim(),
        }))
    : [];
  const rawHeroBadgeAr =
    cmsHeroBadge || effectiveProfile?.heroBadgeAr || "منصة تجارة الجملة والتجزئة وإدارة المستودعات | UAS Trading";
  const rawHeroBadgeEn =
    cmsHeroBadge || effectiveProfile?.heroBadgeEn || "Wholesale & Partial Goods Trading Platform | UAS ERP";
  const heroBadgeText = isAr
    ? isWhiteLabel
      ? rawHeroBadgeAr.replace(/\s*\|\s*UAS.*$/i, "").trim() || legalName
      : rawHeroBadgeAr
    : isWhiteLabel
      ? rawHeroBadgeEn.replace(/\s*\|\s*UAS.*$/i, "").trim() || legalName
      : rawHeroBadgeEn;
  const customTagline = (
    isAr
      ? effectiveProfile?.taglineAr || tenantPortalInfo?.taglineAr || ""
      : effectiveProfile?.taglineEn || tenantPortalInfo?.taglineEn || ""
  ).trim();
  const tagline = customTagline
    ? resolveEffectiveTagline(
      {
        taglineAr: effectiveProfile?.taglineAr || tenantPortalInfo?.taglineAr || "",
        taglineEn: effectiveProfile?.taglineEn || tenantPortalInfo?.taglineEn || "",
      },
      lang
    )
    : !isTenantBranded
      ? isAr
        ? cmsSettings?.taglineAr?.trim() || COMMERCIAL_TAGLINE_AR
        : cmsSettings?.taglineEn?.trim() || COMMERCIAL_TAGLINE_EN
      : (() => {
          const tb = resolveTenantBrand(effectiveProfile, activeTenantSlug);
          return isAr ? tb.taglineAr : tb.taglineEn;
        })();

  const totalSalesFallback = state.sales.reduce((s, x) => s + Number(x.total || 0), 0);
  const canonicalTenantBrand = isTenantBranded
    ? resolveTenantBrand(effectiveProfile, activeTenantSlug)
    : null;
  const cleanTenantHost = activeTenantUrl
    ? activeTenantUrl.replace(/^https?:\/\//i, "").replace(/\/.*$/, "")
    : activeTenantSlug
      ? `${activeTenantSlug}.${displayRootDomain}`
      : "";
  const isHostSubdomainNow =
    isHydrated &&
    typeof window !== "undefined" &&
    Boolean(extractSubdomainSlugFromHost(window.location.host));
  const tenantSlugQueryParam =
    !isHostSubdomainNow && activeTenantSlug && activeTenantSlug !== "default"
      ? `slug=${encodeURIComponent(activeTenantSlug)}`
      : "";
  const tenantKioskHref = tenantSlugQueryParam
    ? `/portal/kiosk?${tenantSlugQueryParam}`
    : "/portal/kiosk";
  const isInternalAdminEmail = (email?: string | null) =>
    Boolean(email && /^admin@/i.test(email.trim()));
  const customerFacingSupportEmail =
    isTenantBranded && isInternalAdminEmail(supportEmail) ? "" : supportEmail;
  const tenantHeroTitle = isTenantStoreMode
    ? (() => {
        const rawCustomTitle = (
          isAr ? effectiveProfile?.heroTitleAr : effectiveProfile?.heroTitleEn
        )?.trim();
        if (rawCustomTitle && !isPlatformSaasCopy(rawCustomTitle)) {
          return rawCustomTitle;
        }
        return isAr
          ? `أهلاً بك في ${legalName}`
          : `Welcome to ${legalName}`;
      })()
    : null;
  const tenantHeroSubtitle = isTenantStoreMode
    ? canonicalTenantBrand
      ? isAr
        ? canonicalTenantBrand.hasCustomTagline
          ? canonicalTenantBrand.taglineAr
          : `${canonicalTenantBrand.taglineAr} — تصفح الأصناف والأسعار المنشورة، وأرسل طلبك مباشرة عبر متجرنا الإلكتروني أو بوابة العملاء.`
        : canonicalTenantBrand.hasCustomTagline
          ? canonicalTenantBrand.taglineEn
          : `${canonicalTenantBrand.taglineEn} — Browse published products & prices, and order directly via our storefront or client portal.`
      : tagline
    : null;

  return (
    <div
      className="min-h-screen flex flex-col overflow-x-clip pb-24 md:pb-0 bg-[var(--bg-primary)] text-[var(--text-primary)]"
      style={
        activePrimaryColor
          ? (buildTenantAccentVars(
              activePrimaryColor,
              theme === "dark" ? "dark" : "light",
              activeAccentColor
            ) as React.CSSProperties)
          : undefined
      }
    >
      {activeBroadcasts
        .filter((b) => !dismissedBroadcastIds.includes(b.id))
        .slice(0, 2)
        .map((b) => {
          const barClass =
            b.severity === "critical"
              ? "bg-rose-700 text-white"
              : b.severity === "warning"
              ? "bg-amber-600 text-white"
              : b.severity === "maintenance"
              ? "bg-indigo-700 text-white"
              : "bg-sky-700 text-white";
          return (
            <div
              key={b.id}
              data-testid={`landing-broadcast-${b.id}`}
              className={`px-4 py-2 text-center text-xs font-bold flex flex-wrap items-center justify-center gap-2 ${barClass}`}
            >
              <span className="font-black">{isAr ? b.titleAr : b.titleEn}</span>
              <span className="opacity-95">{isAr ? b.messageAr : b.messageEn}</span>
              {b.isDismissible && (
                <button
                  type="button"
                  onClick={() => setDismissedBroadcastIds((prev) => [...prev, b.id])}
                  className="ms-2 px-2 py-0.5 rounded bg-black/20 hover:bg-black/30 text-[11px] font-black"
                >
                  {isAr ? "إغلاق" : "Dismiss"}
                </button>
              )}
            </div>
          );
        })}
      {isTenantBranded && (
        <div
          data-testid="tenant-identity-top-strip"
          className="px-4 py-2 text-center text-[11px] font-bold text-white flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1"
          style={{ backgroundColor: activePrimaryColor || "#059669" }}
        >
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span className="font-black">{legalName}</span>
          {cleanTenantHost && (
            <span className="font-mono px-2 py-0.5 rounded bg-black/20" dir="ltr">
              {cleanTenantHost}
            </span>
          )}
          <span className="opacity-95">
            {isAr ? "متجر وبوابة عملاء معتمدة" : "Verified Store & Client Portal"}
          </span>
        </div>
      )}
      {/* Top Corporate Navigation Bar */}
      <header className="card-surface glass-nav sticky top-0 z-30 border-b border-emerald-500/20 dark:border-emerald-400/20 px-3 sm:px-8 py-3 shadow-sm backdrop-blur-xl backdrop-saturate-150 bg-white/75 dark:bg-emerald-950/45 ring-1 ring-inset ring-white/25 dark:ring-white/10 overflow-x-clip">
        <div className="max-w-7xl mx-auto flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 lg:gap-4 min-w-0">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 w-full lg:w-auto overflow-hidden">
            <div className="shrink-0">
              {isTenantBranded && canonicalTenantBrand ? (
                canonicalTenantBrand.hasCustomLogo ? (
                  <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 dark:border-slate-700 overflow-hidden shadow-sm shrink-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={canonicalTenantBrand.logoUrl}
                      alt={legalName}
                      className="w-full h-full object-contain p-0.5"
                    />
                  </div>
                ) : (
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center text-white font-black text-sm shadow-sm shrink-0"
                    style={{ backgroundColor: activePrimaryColor || "#059669" }}
                    aria-label={legalName}
                  >
                    {canonicalTenantBrand.brandShortMark}
                  </div>
                )
              ) : (
                <DualLogoBadge
                  profile={effectiveProfile}
                  logoText={state.settings.logoText}
                  size="md"
                  onDark={theme === "dark"}
                />
              )}
            </div>
            <div className="min-w-0 flex-1 overflow-hidden">
              <h1
                dir="auto"
                style={{ writingMode: "horizontal-tb" }}
                className="font-black text-[13px] sm:text-base leading-snug break-keep line-clamp-2 sm:whitespace-nowrap sm:truncate"
              >
                {legalName}
              </h1>
              <p
                dir="auto"
                style={{ writingMode: "horizontal-tb" }}
                className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-full"
              >
                <span>{tagline}</span>
                {profile?.commercialReg && (
                  <>
                    <span className="mx-1.5">•</span>
                    <span>
                      {isAr ? `سجل تجاري: ${profile.commercialReg}` : `CR: ${profile.commercialReg}`}
                    </span>
                  </>
                )}
                {profile?.taxNumber && (
                  <>
                    <span className="mx-1.5">•</span>
                    <span>
                      {isAr ? `الرقم الضريبي: ${profile.taxNumber}` : `Tax ID: ${profile.taxNumber}`}
                    </span>
                  </>
                )}
              </p>
            </div>
          </div>

          {/* Top Actions: Language Switcher + Marketplace + Discreet Staff Gate */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full lg:w-auto lg:justify-end max-w-full">
            {onChangeTheme && (
              <div className="shrink-0">
                <ThemeSwitcherControl
                  theme={theme}
                  lang={lang}
                  compact
                  testId="landing-theme-switcher"
                  onChangeTheme={onChangeTheme}
                />
              </div>
            )}

            <a
              href={marketplaceUrl}
              data-testid="landing-nav-marketplace-cta"
              className="shrink-0 whitespace-nowrap px-2.5 sm:px-3.5 py-2 rounded-xl border border-amber-500/50 bg-amber-50 dark:bg-amber-950/35 text-amber-800 dark:text-amber-200 text-xs font-extrabold flex items-center gap-1.5 hover:bg-amber-100 dark:hover:bg-amber-950/60 transition"
            >
              <ShoppingBag className="w-3.5 h-3.5 shrink-0" />
              <span>
                {isTenantStoreMode
                  ? isAr
                    ? "متجرنا الإلكتروني"
                    : "Storefront"
                  : isAr
                    ? "السوق التجاري"
                    : "Marketplace"}
              </span>
            </a>

            {!isTenantBranded && (
              <a
                href="#subscribe"
                data-testid="landing-nav-free-trial-cta"
                className="shrink-0 whitespace-nowrap px-2.5 sm:px-3.5 py-2 rounded-xl accent-bg text-xs font-black flex items-center gap-1.5 shadow-sm hover:opacity-95 transition"
              >
                <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                <span>{isAr ? "ابدأ مجاناً" : "Start Free Trial"}</span>
              </a>
            )}

            <div className="shrink-0">
              <MotionModeToggle lang={lang} />
            </div>

            <button
              type="button"
              onClick={onToggleLang}
              className="shrink-0 whitespace-nowrap px-2.5 sm:px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 transition text-slate-700 dark:text-slate-300 uas-light-btn"
            >
              <Globe2 className="w-3.5 h-3.5 shrink-0" />
              <span>{isAr ? "English" : "العربية"}</span>
            </button>

            {isTenantBranded && (
              <details className="relative shrink-0" data-testid="landing-nav-staff-gate">
                <summary className="list-none cursor-pointer whitespace-nowrap px-2.5 sm:px-3 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700/80 bg-slate-100/70 dark:bg-slate-800/60 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition">
                  {isAr ? "بوابة الموظفين والإدارة" : "Staff & Admin"}
                </summary>
                <div className="absolute end-0 mt-2 w-52 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-1.5 z-40 space-y-1 text-xs font-bold">
                  {onOpenLogin ? (
                    <button
                      type="button"
                      onClick={onOpenLogin}
                      data-testid="staff-gate-erp-login"
                      className="w-full text-start px-3 py-2 rounded-xl hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-slate-700 dark:text-slate-200 flex items-center gap-2 transition"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>{isAr ? "دخول النظام المحاسبي" : "ERP Staff Login"}</span>
                    </button>
                  ) : (
                    <Link
                      href="/admin"
                      data-testid="staff-gate-erp-login"
                      className="w-full px-3 py-2 rounded-xl hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-slate-700 dark:text-slate-200 flex items-center gap-2 transition"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>{isAr ? "دخول النظام المحاسبي" : "ERP Staff Login"}</span>
                    </Link>
                  )}
                  <Link
                    href={tenantKioskHref}
                    data-testid="staff-gate-kiosk-link"
                    className="w-full px-3 py-2 rounded-xl hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-slate-700 dark:text-slate-200 flex items-center gap-2 transition"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span>{isAr ? "بوابة الحضور" : "In-Person Gate"}</span>
                  </Link>
                </div>
              </details>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 pb-24 sm:pb-8">
        {/* Focused Hero Section */}
        <section className="max-w-7xl mx-auto px-4 sm:px-8 py-10 sm:py-14 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className={`${effectiveProfile?.showPublicVerify !== false ? "lg:col-span-7" : "lg:col-span-12 max-w-4xl"} space-y-6`}>
            <SlideIn direction="drop-bounce" immediate delayMs={40} durationMs={580}>
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full accent-badge text-xs font-black">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>
                  {isTenantStoreMode
                    ? isAr
                      ? `${legalName} • متجر وبوابة عملاء معتمدة`
                      : `${legalName} • Verified Store & Client Portal`
                    : heroBadgeText}
                </span>
              </div>
            </SlideIn>

            <SlideIn direction="curtain-up" immediate delayMs={120} durationMs={680}>
              <h2 className="text-3xl sm:text-4xl lg:text-5xl font-black leading-tight tracking-tight">
                {tenantHeroTitle ||
                  cmsHero?.title ||
                  (isAr
                    ? effectiveProfile?.heroTitleAr || "المنصة المتكاملة لتجارة الجملة والتجزئة وإدارة المستودعات وبوابات العملاء"
                    : effectiveProfile?.heroTitleEn || "Unified Platform for Wholesale & Partial Goods Trading, Warehouses & Client Portals")}
              </h2>
            </SlideIn>

            <SlideIn direction="blur-rise" immediate delayMs={200} durationMs={660}>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                {tenantHeroSubtitle ||
                  cmsHero?.subtitle ||
                  (isAr
                    ? effectiveProfile?.heroSubtitleAr ||
                      "كتالوج أصناف متعدد الوحدات (جملة ومجزأ)، إدارة الفروع والمستودعات ورحلات التوصيل، بوابة عملاء ذاتية لطلبات الشراء وكشوف الحساب، ومحاسبة قيد مزدوج لحظية."
                    : effectiveProfile?.heroSubtitleEn ||
                      "Multi-unit bulk & partial catalog, multi-warehouse & branch fulfillment, dispatch & POD tracking, self-service client portals, and real-time double-entry accounting.")}
              </p>
            </SlideIn>

            {welcomeNotice && (
              <SlideIn direction="curtain-side" immediate delayMs={260} durationMs={620}>
                <div className="p-3.5 rounded-2xl border border-emerald-300/70 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-bold text-emerald-900 dark:text-emerald-200 max-w-2xl">
                  {welcomeNotice}
                </div>
              </SlideIn>
            )}

            {/* Public Commercial / Customer-Facing Hero CTAs (zero ERP / admin / sign-in links) */}
            <div className="flex flex-wrap items-center gap-3 pt-1" data-testid="landing-hero-ctas">
              {isTenantStoreMode ? (
                <>
                  <a
                    href={marketplaceUrl}
                    data-testid="hero-tenant-storefront-cta"
                    className="flex-1 sm:flex-none justify-center px-5 py-3 rounded-2xl accent-bg text-xs sm:text-sm font-black shadow-md hover:opacity-95 transition inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <ShoppingBag className="w-4 h-4 shrink-0" />
                    <span>{isAr ? "تصفح متجرنا الإلكتروني" : "Browse Our Storefront"}</span>
                  </a>
                  {onOpenClientPortal ? (
                    <button
                      type="button"
                      onClick={() => onOpenClientPortal("login", "new_request")}
                      data-testid="hero-tenant-portal-cta"
                      className="flex-1 sm:flex-none justify-center px-5 py-3 rounded-2xl border border-emerald-500/40 bg-white/85 dark:bg-slate-900/75 text-emerald-800 dark:text-emerald-200 text-xs sm:text-sm font-extrabold hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <Users className="w-4 h-4 shrink-0" />
                      <span>
                        {(isAr
                          ? profile?.ctaPrimaryTextAr?.trim()
                          : profile?.ctaPrimaryTextEn?.trim()) ||
                          (isAr ? "بوابة العملاء" : "Client Portal")}
                      </span>
                    </button>
                  ) : (
                    <Link
                      href="/client/portal/"
                      data-testid="hero-tenant-portal-cta"
                      className="flex-1 sm:flex-none justify-center px-5 py-3 rounded-2xl border border-emerald-500/40 bg-white/85 dark:bg-slate-900/75 text-emerald-800 dark:text-emerald-200 text-xs sm:text-sm font-extrabold hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <Users className="w-4 h-4 shrink-0" />
                      <span>
                        {(isAr
                          ? profile?.ctaPrimaryTextAr?.trim()
                          : profile?.ctaPrimaryTextEn?.trim()) ||
                          (isAr ? "بوابة العملاء" : "Client Portal")}
                      </span>
                    </Link>
                  )}
                </>
              ) : (
                <>
                  <a
                    href={marketplaceUrl}
                    data-testid="hero-marketplace-cta"
                    className="px-5 py-3 rounded-2xl accent-bg text-xs sm:text-sm font-black shadow-md hover:opacity-95 transition inline-flex items-center gap-2"
                  >
                    <ShoppingBag className="w-4 h-4 shrink-0" />
                    <span>{isAr ? "تصفح السوق التجاري" : "Browse Marketplace"}</span>
                  </a>
                  <a
                    href="#subscribe"
                    data-testid="hero-free-trial-cta"
                    className="px-5 py-3 rounded-2xl border border-amber-500/45 bg-amber-50/85 dark:bg-amber-950/35 text-amber-800 dark:text-amber-200 text-xs sm:text-sm font-extrabold hover:bg-amber-100 dark:hover:bg-amber-950/60 transition inline-flex items-center gap-2"
                  >
                    <TrendingUp className="w-4 h-4 shrink-0" />
                    <span>
                      {isAr
                        ? "ابدأ التجربة المجانية (30 يوماً)"
                        : "Start 30-Day Free Trial"}
                    </span>
                  </a>
                </>
              )}
            </div>

          </div>

          {/* Clean Public Voucher QR Verification Box */}
          {profile?.showPublicVerify !== false && (
            <SlideIn direction="perspective-rise" immediate delayMs={180} durationMs={720} className="lg:col-span-5">
              <Tilt3DCard maxTiltDeg={5}>
                <div className="card-surface rounded-3xl p-6 sm:p-7 shadow-xl border border-slate-200 dark:border-slate-800 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <QrCode className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-black text-base">
                      {isAr ? "التحقق العام من السندات والفواتير" : "Public Document Verification"}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {isAr
                        ? "تحقق فوري من السندات والفواتير الصادرة برمز QR"
                        : "Verify authenticity of issued vouchers & invoices"}
                    </p>
                  </div>
                </div>

                <form onSubmit={handleVerify} className="flex gap-2">
                  <input id={`${formUid}-f1`} name="text_field_1" aria-label={isAr ? "أدخل رقم السند أو الفاتورة..." : "Enter voucher or invoice code..."}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    type="text"
                    placeholder={isAr ? "أدخل رقم السند أو الفاتورة..." : "Enter voucher or invoice code..."}
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/50 px-3.5 py-2.5 text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />
                  <button
                    type="submit"
                    disabled={verifying || !query.trim()}
                    className="px-4 py-2.5 rounded-xl accent-bg text-xs font-extrabold flex items-center gap-1.5 shrink-0 disabled:opacity-50 transition"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{verifying ? "..." : isAr ? "تحقق" : "Verify"}</span>
                  </button>
                </form>

                {verifyResult && (
                  <div
                    className={`p-4 rounded-2xl border text-xs space-y-2 ${verifyResult.verified
                      ? "bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800"
                      : "bg-rose-50/70 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800"
                      }`}
                  >
                    {verifyResult.verified ? (
                      <>
                        <div className="flex items-center justify-between font-extrabold text-emerald-700 dark:text-emerald-300">
                          <span className="flex items-center gap-1.5">
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            {verifyResult.documentType}
                          </span>
                          <span className="font-mono">{verifyResult.reference}</span>
                        </div>
                        <div>
                          <strong className="text-slate-700 dark:text-slate-300">
                            {isAr ? "الطرف / البيان:" : "Party:"}
                          </strong>{" "}
                          {verifyResult.party}
                        </div>
                        <div className="flex justify-between">
                          <span>
                            <strong className="text-slate-700 dark:text-slate-300">
                              {isAr ? "المبلغ:" : "Amount:"}
                            </strong>{" "}
                            {fmtNum(verifyResult.amount)} {verifyResult.currency}
                          </span>
                          <span>
                            <strong className="text-slate-700 dark:text-slate-300">
                              {isAr ? "التاريخ:" : "Date:"}
                            </strong>{" "}
                            {verifyResult.date}
                          </span>
                        </div>
                        {verifyResult.hash && (
                          <div className="font-mono text-[10px] text-slate-500 break-all pt-1 border-t border-emerald-200 dark:border-emerald-800/60">
                            Hash: {verifyResult.hash}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="font-bold text-rose-700 dark:text-rose-300">
                        {verifyResult.message}
                      </div>
                    )}
                  </div>
                )}
              </div>
              </Tilt3DCard>
            </SlideIn>
          )}
        </section>

        {/* Prominent Tenant Client Portal Card Above Feature/KPI/Portfolio Sections */}
      {isTenantBranded && (
          <section
            id="tenant-client-portal"
            data-testid="tenant-client-portal-card"
            className="max-w-7xl mx-auto px-4 sm:px-8 pb-10 space-y-5"
          >
            {(() => {
              const isHostSub =
                isHydrated &&
                typeof window !== "undefined" &&
                Boolean(extractSubdomainSlugFromHost(window.location.host));
              const slugQuery =
                !isHostSub && activeTenantSlug && activeTenantSlug !== "default"
                  ? `slug=${encodeURIComponent(activeTenantSlug)}`
                  : "";
              const buildPortalHref = (paramsStr?: string) => {
                const parts = [paramsStr, slugQuery].filter(Boolean);
                return parts.length > 0 ? `/client/portal/?${parts.join("&")}` : "/client/portal/";
              };
              const kioskHref = slugQuery ? `/portal/kiosk?${slugQuery}` : "/portal/kiosk";
              const directoryBtnClass =
                "min-h-[44px] px-4 py-2.5 rounded-2xl border border-emerald-500/40 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-200 text-xs font-extrabold inline-flex items-center justify-center gap-2 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition shadow-xs";
              return (
                <SlideIn direction="curtain-up" durationMs={680}>
                <div className="card-surface rounded-3xl p-6 sm:p-8 border border-emerald-500/35 bg-gradient-to-br from-emerald-50/70 via-white to-slate-50 dark:from-emerald-950/35 dark:via-slate-900 dark:to-slate-950 shadow-md space-y-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-2 max-w-2xl">
                      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-black">
                        <Users className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {isAr
                            ? `بوابة العملاء والخدمات الإلكترونية • ${legalName}`
                            : `Client Portal & Service Directory • ${legalName}`}
                        </span>
                      </div>
                      <h3 className="text-xl sm:text-2xl font-black tracking-tight">
                        {isAr
                          ? `بوابة عملاء ${legalName} — الأسعار والطلبات وكشف الحساب`
                          : `${legalName} Client Portal — Catalog, Orders & Statements`}
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                        {isAr
                          ? `منصة متكاملة لعملاء ${legalName} لتسجيل الدخول أو إنشاء حساب عميل جديد، واستعراض قائمة الأصناف والأسعار المنشورة، وتقديم طلبات الشراء ومتابعتها، ومراجعة الفواتير وكشف الحساب.`
                          : `Dedicated portal for ${legalName} clients to sign in, self-register, browse published pricing & grades, submit and track goods requests, and review invoices & statements.`}
                      </p>
                    </div>
                    <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/80 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-mono font-bold text-slate-600 dark:text-slate-300">
                      <Building2 className="w-3.5 h-3.5 text-emerald-600" />
                      <bdi dir="ltr">{activeTenantSlug || "default"}</bdi>
                    </div>
                  </div>

                  {/* Streamlined Quick-Shortcut Pills inside Client Portal Section */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
                    {onOpenClientPortal ? (
                      <>
                        <button
                          type="button"
                          data-testid="tenant-portal-catalog-cta"
                          onClick={() => onOpenClientPortal("login", "catalog")}
                          className={directoryBtnClass}
                        >
                          <Sparkles className="w-4 h-4 shrink-0 text-amber-600" />
                          <span>{isAr ? "الكتالوج والأسعار" : "Catalog & Pricing"}</span>
                        </button>

                        <button
                          type="button"
                          data-testid="tenant-portal-request-cta"
                          onClick={() => onOpenClientPortal("login", "new_request")}
                          className={directoryBtnClass}
                        >
                          <Plus className="w-4 h-4 shrink-0 text-emerald-600" />
                          <span>{isAr ? "تسجيل طلب" : "New Request"}</span>
                        </button>

                        <button
                          type="button"
                          data-testid="tenant-portal-tracking-cta"
                          onClick={() => onOpenClientPortal("login", "requests")}
                          className={directoryBtnClass}
                        >
                          <ClipboardList className="w-4 h-4 shrink-0 text-indigo-600" />
                          <span>{isAr ? "متابعة الطلبات" : "Track Orders"}</span>
                        </button>

                        <button
                          type="button"
                          data-testid="tenant-portal-statement-cta"
                          onClick={() => onOpenClientPortal("login", "statement")}
                          className={directoryBtnClass}
                        >
                          <CreditCard className="w-4 h-4 shrink-0 text-cyan-600" />
                          <span>{isAr ? "الفواتير وكشف الحساب" : "Invoices & Statement"}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <Link
                          href={buildPortalHref("section=catalog")}
                          data-testid="tenant-portal-catalog-cta"
                          className={directoryBtnClass}
                        >
                          <Sparkles className="w-4 h-4 shrink-0 text-amber-600" />
                          <span>{isAr ? "الكتالوج والأسعار" : "Catalog & Pricing"}</span>
                        </Link>

                        <Link
                          href={buildPortalHref("section=new_request")}
                          data-testid="tenant-portal-request-cta"
                          className={directoryBtnClass}
                        >
                          <Plus className="w-4 h-4 shrink-0 text-emerald-600" />
                          <span>{isAr ? "تسجيل طلب" : "New Request"}</span>
                        </Link>

                        <Link
                          href={buildPortalHref("section=requests")}
                          data-testid="tenant-portal-tracking-cta"
                          className={directoryBtnClass}
                        >
                          <ClipboardList className="w-4 h-4 shrink-0 text-indigo-600" />
                          <span>{isAr ? "متابعة الطلبات" : "Track Orders"}</span>
                        </Link>

                        <Link
                          href={buildPortalHref("section=statement")}
                          data-testid="tenant-portal-statement-cta"
                          className={directoryBtnClass}
                        >
                          <CreditCard className="w-4 h-4 shrink-0 text-cyan-600" />
                          <span>{isAr ? "الفواتير وكشف الحساب" : "Invoices & Statement"}</span>
                        </Link>
                      </>
                    )}
                  </div>

                  {/* Tenant In-Person Direct-Sale Gate Card (/portal/kiosk) */}
                  <div
                    data-testid="tenant-landing-kiosk-card"
                    className="p-4 sm:p-5 rounded-2xl border-2 border-indigo-400/50 bg-gradient-to-l from-indigo-50/90 via-white to-emerald-50/60 dark:from-indigo-950/40 dark:via-slate-900 dark:to-emerald-950/25 flex flex-wrap items-center justify-between gap-4 shadow-xs"
                  >
                    <div className="space-y-1 max-w-2xl">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-200 text-[10px] font-black">
                        <Sparkles className="w-3 h-3 shrink-0" />
                        <span>{isAr ? "شاشة الخدمة الذاتية والطلب المباشر" : "In-Person Self-Service Gate"}</span>
                      </div>
                      <h4 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                        {isAr
                          ? `بوابة العملاء الحضورية (طلب مباشر) — ${legalName}`
                          : `In-Person Customer Gate (Direct Order) — ${legalName}`}
                      </h4>
                      <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 font-medium">
                        {isAr
                          ? "للشاشات والأجهزة المقترنة داخل المعرض أو الكاونتر: استعرض الكتالوج الكامل وأصدر رقم دورك فوراً مع ربط مباشر بصف البيع المباشر."
                          : "For paired in-store counter screens & tablets: browse the full commercial catalog and issue an instant queue ticket linked to Direct Sales."}
                      </p>
                    </div>
                    <Link
                      href={kioskHref}
                      data-testid="tenant-landing-kiosk-cta"
                      className="min-h-[46px] px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-black inline-flex items-center justify-center gap-2 shadow-sm transition shrink-0"
                    >
                      <Sparkles className="w-4 h-4 shrink-0" />
                      <span>{isAr ? "بوابة العملاء الحضورية (طلب مباشر)" : "In-Person Gate (Direct Order)"}</span>
                    </Link>
                  </div>

                  {/* Tenant Client Cards with Direct Login Links */}
                  <div
                    data-testid="tenant-client-cards-section"
                    className="pt-4 border-t border-emerald-200/70 dark:border-emerald-900/50 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-black text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5">
                        <Users className="w-4 h-4" />
                        <span>
                          {isAr
                            ? `بطاقات دخول عملاء ${legalName}`
                            : `${legalName} Client Portal Cards`}
                        </span>
                      </div>
                      <Link
                        href={buildPortalHref()}
                        className="text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300 hover:underline"
                      >
                        {isAr ? "فتح بوابة العملاء الكاملة" : "Open Full Portal"}
                      </Link>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {tenantClientCards.length > 0
                        ? tenantClientCards.slice(0, 6).map((c) => (
                          <Link
                            key={c.id}
                            href={c.loginUrl || buildPortalHref()}
                            data-testid={`tenant-client-card-${c.id}`}
                            className="p-4 rounded-2xl border border-emerald-500/25 dark:border-emerald-400/20 bg-white/85 dark:bg-emerald-950/45 backdrop-blur-lg hover:border-emerald-400/60 transition flex items-center justify-between gap-3 group uas-light-card shadow-sm"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span
                                className="w-10 h-10 rounded-xl text-white font-black text-sm flex items-center justify-center shrink-0"
                                style={{ backgroundColor: c.avatarColor || "#059669" }}
                              >
                                {c.avatarChar}
                              </span>
                              <div className="min-w-0">
                                <div className="font-extrabold text-sm truncate">
                                  {c.displayName}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {c.clientType === "WHOLESALE"
                                    ? isAr
                                      ? "عميل جملة وتوريد"
                                      : "Wholesale Client"
                                    : isAr
                                      ? "حساب عميل مفعل"
                                      : "Active Client Account"}
                                </div>
                              </div>
                            </div>
                            <span className="px-3 py-1.5 rounded-xl accent-badge text-[11px] font-black shrink-0">
                              {isAr ? "دخول العميل" : "Client Login"}
                            </span>
                          </Link>
                        ))
                        : (
                          <>
                            {/* Card 1: B2B Wholesale & Supply */}
                            <div
                              data-testid="tenant-client-card-client-wholesale"
                              className="rounded-2xl border border-indigo-200 dark:border-indigo-800/70 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4 shadow-xs hover:border-indigo-400 hover:shadow-md transition"
                            >
                              <div className="space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="w-11 h-11 rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
                                    <Building2 className="w-5 h-5" />
                                  </div>
                                  <span className="px-2.5 py-1 rounded-full bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 text-[10px] font-black whitespace-nowrap">
                                    {isAr ? "B2B • أسعار الجملة والآجل" : "B2B • Bulk & Credit"}
                                  </span>
                                </div>
                                <div className="space-y-1">
                                  <h4 className="font-black text-sm text-slate-900 dark:text-white leading-snug">
                                    {isAr ? "بوابة عملاء الجملة والتوريد" : "B2B Wholesale & Supply Portal"}
                                  </h4>
                                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2">
                                    {isAr
                                      ? "تسعير الجملة للكرتون والشدة، متابعة الحد الائتماني المتاح، وطلبات توريد سريعة من فواتيرك."
                                      : "Bulk carton/pack pricing, live credit-limit tracking, and rapid supply reorders from past invoices."}
                                  </p>
                                </div>
                              </div>
                              <Link
                                href={
                                  slugQuery
                                    ? `/portal?tier=wholesale&${slugQuery}`
                                    : "/portal?tier=wholesale"
                                }
                                data-testid="tenant-card-wholesale-cta"
                                className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black inline-flex items-center justify-center gap-1.5 shadow-xs transition"
                              >
                                <Building2 className="w-3.5 h-3.5 shrink-0" />
                                <span>{isAr ? "دخول بوابة الجملة" : "Enter Wholesale Portal"}</span>
                              </Link>
                            </div>

                            {/* Card 2: Direct & Retail Clients */}
                            <div
                              data-testid="tenant-client-card-client-retail"
                              className="rounded-2xl border border-emerald-200 dark:border-emerald-800/70 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4 shadow-xs hover:border-emerald-400 hover:shadow-md transition"
                            >
                              <div className="space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 flex items-center justify-center shrink-0">
                                    <ShoppingBag className="w-5 h-5" />
                                  </div>
                                  <span className="px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-[10px] font-black whitespace-nowrap">
                                    {isAr ? "تجزئة • طلب مباشر" : "Retail • Direct Order"}
                                  </span>
                                </div>
                                <div className="space-y-1">
                                  <h4 className="font-black text-sm text-slate-900 dark:text-white leading-snug">
                                    {isAr ? "العملاء المباشرون وطلبات التجزئة" : "Direct & Retail Clients"}
                                  </h4>
                                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2">
                                    {isAr
                                      ? "تصفح الأصناف المتاحة والأسعار الفورية، وأرسل طلبك للاستلام المباشر أو التوصيل السريع."
                                      : "Browse published SKUs and live pricing, and submit orders for fast pickup or delivery."}
                                  </p>
                                </div>
                              </div>
                              <Link
                                href={
                                  slugQuery
                                    ? `/portal?tier=retail&${slugQuery}`
                                    : "/portal?tier=retail"
                                }
                                data-testid="tenant-card-retail-cta"
                                className="w-full min-h-[42px] px-4 py-2 rounded-xl accent-bg text-xs font-black inline-flex items-center justify-center gap-1.5 shadow-xs hover:opacity-95 transition"
                              >
                                <ShoppingBag className="w-3.5 h-3.5 shrink-0" />
                                <span>{isAr ? "دخول بوابة التجزئة" : "Enter Retail Portal"}</span>
                              </Link>
                            </div>

                            {/* Card 3: New Client Onboarding */}
                            <div
                              data-testid="tenant-client-card-client-register"
                              className="rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4 shadow-xs hover:border-amber-400 hover:shadow-md transition"
                            >
                              <div className="space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="w-11 h-11 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300 flex items-center justify-center shrink-0">
                                    <UserPlus className="w-5 h-5" />
                                  </div>
                                  <span className="px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-200 text-[10px] font-black whitespace-nowrap">
                                    {isAr ? "تسجيل فوري / اعتماد آجل" : "Instant / Credit Onboarding"}
                                  </span>
                                </div>
                                <div className="space-y-1">
                                  <h4 className="font-black text-sm text-slate-900 dark:text-white leading-snug">
                                    {isAr ? "انضم كعميل جديد للمنشأة" : "New Client Onboarding"}
                                  </h4>
                                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2">
                                    {isAr
                                      ? "أنشئ حساب جملة وتوريد أو حساب تجزئة مباشر مع إمكانية طلب سقف ائتماني معتمد."
                                      : "Open a new B2B wholesale or retail client account with optional credit-line approval."}
                                  </p>
                                </div>
                              </div>
                              <Link
                                href={
                                  slugQuery
                                    ? `/portal?tab=register&${slugQuery}`
                                    : "/portal?tab=register"
                                }
                                data-testid="tenant-card-register-cta"
                                className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black inline-flex items-center justify-center gap-1.5 shadow-xs transition"
                              >
                                <UserPlus className="w-3.5 h-3.5 shrink-0" />
                                <span>{isAr ? "إنشاء حساب عميل" : "Create Client Account"}</span>
                              </Link>
                            </div>
                          </>
                        )}
                    </div>
                  </div>

                </div>
                </SlideIn>
              );
            })()}
          </section>
        )}

        {/* Live Commercial Marketplace / Dedicated Tenant Storefront Showcase Banner */}
        <section
          id="live-marketplace-showcase"
          data-testid="landing-marketplace-banner"
          className="max-w-7xl mx-auto px-4 sm:px-8 py-6 sm:py-8"
        >
          <SlideIn direction="curtain-up" durationMs={650}>
            <div className="relative overflow-hidden rounded-3xl border border-emerald-500/30 dark:border-emerald-400/25 bg-[var(--bg-card)] shadow-xl">
              {/* Ambient panoramic backdrop layers */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-24 -start-20 w-80 h-80 rounded-full bg-emerald-500/20 blur-3xl"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-28 -end-20 w-96 h-96 rounded-full bg-amber-500/15 blur-3xl"
              />
              <div className="relative grid grid-cols-1 lg:grid-cols-12 gap-6 p-6 sm:p-9 items-center">
                <div className="lg:col-span-7 space-y-4">
                  <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full accent-badge text-xs font-black">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    <Store className="w-3.5 h-3.5" />
                    <span>
                      {isTenantStoreMode
                        ? isAr
                          ? "متجرنا الإلكتروني المباشر"
                          : "Our Live Storefront"
                        : isAr
                          ? "السوق التجاري المباشر"
                          : "Live Commercial Marketplace"}
                    </span>
                    <span className="font-mono text-[10px] opacity-80" dir="ltr">
                      {marketplaceHostLabel}
                    </span>
                  </div>

                  <h3 className="text-2xl sm:text-3xl font-black leading-tight tracking-tight text-[var(--text-primary)]">
                    {isTenantStoreMode
                      ? isAr
                        ? `تسوق مباشرة من متجر ${legalName} بواجهة بانورامية`
                        : `Shop Wholesale & Retail Directly at ${legalName}`
                      : isAr
                        ? "اكتشف عروض الجملة والمخزون المباشر من جميع التجار المعتمدين"
                        : "Discover Live Wholesale Offers & Verified Merchant Catalogs"}
                  </h3>

                  <p className="text-sm text-[var(--text-secondary)] leading-relaxed max-w-2xl">
                    {isTenantStoreMode
                      ? isAr
                        ? `تصفح كافة أصناف وعروض ${legalName} المحدّثة لحظياً مع تسعير متعدد الوحدات (حبة / شدة / كرتون)، مشاركة سريعة للإعلانات، سلة مشتريات موحدة، وطلب مباشر عبر واتساب.`
                        : `Browse live published offers from ${legalName} with Multi-UOM wholesale & retail pricing, instant ad sharing, unified cart checkout, and 1-click WhatsApp ordering.`
                      : isAr
                        ? "منصة سوق مستقلة بواجهة عرض بانورامية، تحويل فوري لوحدات البيع (حبة / شدة / كرتون)، مشاركة إعلانات الأصناف وطلب مباشر عبر واتساب، وسلة مشتريات موحدة للطلبات الفردية وطلبات الشركات B2B."
                        : "Dedicated panoramic storefront with real-time Multi-UOM pricing (piece / pack / carton), viral product ad sharing, 1-click WhatsApp inquiries, and unified multi-merchant Guest & B2B cart checkout."}
                  </p>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <a
                      href={marketplaceUrl}
                      data-testid="landing-banner-marketplace-cta"
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl accent-bg text-sm font-black shadow-lg hover:opacity-95 transition"
                    >
                      <ShoppingBag className="w-4 h-4" />
                      <span>
                        {isTenantStoreMode
                          ? isAr
                            ? "تصفح متجرنا الإلكتروني"
                            : "Browse Our Storefront"
                          : isAr
                            ? "تصفح السوق التجاري المباشر"
                            : "Open Live Marketplace"}
                      </span>
                      <ExternalLink className="w-4 h-4" />
                    </a>
                    <a
                      href={marketplaceB2bUrl}
                      data-testid="landing-banner-b2b-cta"
                      className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl border border-[var(--border-color)] bg-[var(--bg-elevated)] hover:opacity-90 text-xs sm:text-sm font-extrabold text-[var(--text-primary)] transition"
                    >
                      <Store className="w-4 h-4 text-[var(--accent)]" />
                      <span>{isAr ? "طلبات التوريد B2B" : "B2B Wholesale Mode"}</span>
                    </a>
                  </div>
                </div>

                <div className="lg:col-span-5 space-y-3">
                  {/* Live Marketplace / Tenant Storefront Stats */}
                  {isTenantStoreMode ? (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-elevated)]/80 backdrop-blur-md p-4">
                        <div className="text-[11px] font-bold text-[var(--text-secondary)] flex items-center gap-1.5">
                          <Package className="w-3.5 h-3.5 text-[var(--accent)]" />
                          {isAr ? "الأصناف المعروضة" : "Published Items"}
                        </div>
                        <div className="text-2xl font-black text-[var(--accent)] mt-1">
                          {tenantStoreStats.loaded ? fmtNum(tenantStoreStats.publishedItemCount) : "—"}
                        </div>
                      </div>
                      <div className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-elevated)]/80 backdrop-blur-md p-4">
                        <div className="text-[11px] font-bold text-[var(--text-secondary)] flex items-center gap-1.5">
                          <Store className="w-3.5 h-3.5 text-amber-500" />
                          {isAr ? "التصنيفات النشطة" : "Active Categories"}
                        </div>
                        <div className="text-2xl font-black text-amber-600 dark:text-amber-400 mt-1">
                          {tenantStoreStats.loaded ? fmtNum(tenantStoreStats.categoryCount) : "—"}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-elevated)]/80 backdrop-blur-md p-4">
                          <div className="text-[11px] font-bold text-[var(--text-secondary)] flex items-center gap-1.5">
                            <Store className="w-3.5 h-3.5 text-[var(--accent)]" />
                            {isAr ? "التجار النشطون" : "Active Merchants"}
                          </div>
                          <div className="text-2xl font-black text-[var(--accent)] mt-1">
                            {activeTenants.length || 3}
                          </div>
                        </div>
                        <div className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-elevated)]/80 backdrop-blur-md p-4">
                          <div className="text-[11px] font-bold text-[var(--text-secondary)] flex items-center gap-1.5">
                            <Package className="w-3.5 h-3.5 text-amber-500" />
                            {isAr ? "الأصناف المعروضة" : "Published SKUs"}
                          </div>
                          <div className="text-2xl font-black text-amber-600 dark:text-amber-400 mt-1">
                            {totalPublishedMarketplaceItems > 0
                              ? fmtNum(totalPublishedMarketplaceItems)
                              : "2,900+"}
                          </div>
                        </div>
                      </div>

                      {/* Active Merchant Storefront Pills */}
                      {activeTenants.length > 0 && (
                        <div className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-primary)]/70 p-3.5 space-y-2">
                          <div className="text-[11px] font-extrabold text-[var(--text-secondary)]">
                            {isAr ? "متاجر مشاركة في السوق:" : "Featured Verified Merchants:"}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {activeTenants.slice(0, 6).map((t) => (
                              <a
                                key={t.slug}
                                href={buildTenantMarketplaceUrl(t.slug, displayRootDomain, {
                                  isLocalHost: useLocalMarketplacePaths,
                                })}
                                data-testid={`landing-merchant-storefront-pill-${t.slug}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] hover:border-[var(--accent)] text-[11px] font-bold transition max-w-full"
                              >
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: t.brandColor || "#059669" }}
                                />
                                <span className="truncate max-w-[160px]">
                                  {isAr ? t.nameAr : t.nameEn || t.nameAr}
                                </span>
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </SlideIn>
        </section>

        {!isTenantBranded && !isInstalledApp && <SubscriptionSignup isAr={isAr} />}

        {/* Live Enterprise Track Record (Optional) */}
        {profile?.showPublicMetrics !== false && (
          <section className="max-w-7xl mx-auto px-4 sm:px-8 py-8">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <SlideIn direction="from-top-left" delayMs={0} className="h-full">
                <Tilt3DCard maxTiltDeg={4} className="h-full">
                  <div className="card-surface rounded-2xl p-5 space-y-1 border border-slate-200 dark:border-slate-800 h-full">
                    <div className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <Building2 className="w-4 h-4 text-emerald-600" />
                      {isAr ? "المستودعات والأصناف التجارية" : "Warehouses & Catalog SKUs"}
                    </div>
                    <div className="text-2xl font-black text-emerald-600">
                      {(publicMetrics?.warehouses ?? 0) + (publicMetrics?.catalogItems ?? 0)}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {isAr
                        ? `${publicMetrics?.warehouses ?? 0} مستودع/فرع • ${publicMetrics?.catalogItems ?? 0} صنف نشط`
                        : `${publicMetrics?.warehouses ?? 0} warehouses • ${publicMetrics?.catalogItems ?? 0} active SKUs`}
                    </div>
                  </div>
                </Tilt3DCard>
              </SlideIn>

              <SlideIn direction="zoom-in" delayMs={80} className="h-full">
                <Tilt3DCard maxTiltDeg={4} className="h-full">
                  <div className="card-surface rounded-2xl p-5 space-y-1 border border-slate-200 dark:border-slate-800 h-full">
                    <div className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <TrendingUp className="w-4 h-4 text-indigo-600" />
                      {isAr ? "إجمالي الأصول المسجلة" : "Ledger Assets"}
                    </div>
                    <div className="text-2xl font-black text-indigo-600">
                      {fmtNum(publicMetrics?.totalAssets ?? 0)} YER
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {isAr ? "مطابقة لميزانية متزنة" : "100% Balanced Ledger"}
                    </div>
                  </div>
                </Tilt3DCard>
              </SlideIn>

              <SlideIn direction="zoom-out-settle" delayMs={160} className="h-full">
                <Tilt3DCard maxTiltDeg={4} className="h-full">
                  <div className="card-surface rounded-2xl p-5 space-y-1 border border-slate-200 dark:border-slate-800 h-full">
                    <div className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-amber-600" />
                      {isAr ? "الموردون والعملاء" : "Partners & Clients"}
                    </div>
                    <div className="text-2xl font-black text-amber-600">
                      {(publicMetrics?.vendors ?? 0) + (publicMetrics?.customers ?? 0)}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {isAr ? "حسابات تفصيلية معتمدة" : "Subledger Accounts"}
                    </div>
                  </div>
                </Tilt3DCard>
              </SlideIn>

              <SlideIn direction="from-top-right" delayMs={240} className="h-full">
                <Tilt3DCard maxTiltDeg={4} className="h-full">
                  <div className="card-surface rounded-2xl p-5 space-y-1 border border-slate-200 dark:border-slate-800 h-full">
                    <div className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-600" />
                      {isAr ? "توازن دفتر الأستاذ" : "GL Balance Integrity"}
                    </div>
                    <div className="text-2xl font-black text-emerald-600">
                      {publicMetrics?.isLedgerBalanced === false ? "CHECK" : "Σ DR = Σ CR"}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {fmtNum(publicMetrics?.totalRevenue ?? totalSalesFallback)} YER {isAr ? "إيرادات" : "Revenue"}
                    </div>
                  </div>
                </Tilt3DCard>
              </SlideIn>
            </div>
          </section>
        )}

        {/* Dynamic Root CMS Sections (features, metrics, faq, etc.) ordered by sortOrder */}
        {!isTenantBranded && cmsBodySections.length > 0 && (
          <div className="max-w-7xl mx-auto px-4 sm:px-8 space-y-8 pb-6" data-testid="landing-cms-sections">
            {cmsBodySections.map((sec) => {
              const items = Array.isArray(sec.content?.items)
                ? (sec.content.items as Array<Record<string, unknown>>)
                : [];
              return (
                <section
                  key={`${sec.sectionKey}-${sec.locale}`}
                  data-testid={`landing-cms-section-${sec.sectionKey}`}
                  className="card-surface rounded-3xl p-6 sm:p-7 border border-slate-200 dark:border-slate-800 space-y-4"
                >
                  <div className="space-y-1">
                    {sec.title && <h3 className="text-lg sm:text-xl font-black">{sec.title}</h3>}
                    {sec.subtitle && (
                      <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                        {sec.subtitle}
                      </p>
                    )}
                  </div>
                  {items.length > 0 && sec.sectionKey === "metrics" && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {items.map((item, idx) => (
                        <div
                          key={idx}
                          className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 p-4 text-center"
                        >
                          <div className="text-lg font-black text-emerald-700 dark:text-emerald-400">
                            {String(item.value ?? "")}
                          </div>
                          <div className="text-xs font-bold text-slate-600 dark:text-slate-300 mt-1">
                            {String(item.label ?? "")}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {items.length > 0 && sec.sectionKey === "faq" && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {items.map((item, idx) => (
                        <div
                          key={idx}
                          className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 p-4 space-y-1.5"
                        >
                          <h4 className="text-xs sm:text-sm font-black">
                            {String(item.question ?? "")}
                          </h4>
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {String(item.answer ?? "")}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                  {items.length > 0 && sec.sectionKey !== "metrics" && sec.sectionKey !== "faq" && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {items.map((item, idx) => (
                        <div
                          key={idx}
                          className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 p-4 space-y-1.5"
                        >
                          <h4 className="text-xs sm:text-sm font-black text-emerald-700 dark:text-emerald-400">
                            {String(item.title ?? "")}
                          </h4>
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {String(item.description ?? "")}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}

        {/* Corporate Information Section */}
        <section className="max-w-7xl mx-auto px-4 sm:px-8 py-10 border-t border-slate-200/80 dark:border-slate-800">
          <SlideIn direction="perspective-rise" durationMs={680}>
            <div className="card-surface rounded-3xl p-6 sm:p-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center border border-slate-200 dark:border-slate-800">
              <SlideIn direction="from-left" delayMs={60} className="lg:col-span-7 space-y-2.5">
                <div className="text-xs font-black text-emerald-600 uppercase tracking-wider">
                  {cmsAbout?.title || (isAr ? "عن المؤسسة والمنهج المالي" : "Governance & Enterprise Standards")}
                </div>
                <h3 className="text-xl font-black">
                  {legalName}
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {cmsAbout?.subtitle ||
                    (isTenantStoreMode
                      ? (() => {
                          const tb = resolveTenantBrand(effectiveProfile, activeTenantSlug);
                          return isAr ? tb.descriptionAr : tb.descriptionEn;
                        })()
                      : isAr
                        ? effectiveProfile?.aboutMissionAr ||
                          "منظومة محاسبية وتخطيط موارد مؤسسية متقدمة تلتزم بأعلى معايير الرقابة والشفافية وتكامل العمليات المالية."
                        : effectiveProfile?.aboutMissionEn ||
                          "Enterprise Resource Planning platform dedicated to rigorous financial governance, transparency, and operational excellence.")}
                </p>
              </SlideIn>

              <SlideIn direction="from-right" delayMs={140} className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2.5 text-xs">
              {effectiveContactPhone && (
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-slate-100/70 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                  <Phone className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="font-bold font-mono" dir="ltr">
                    {effectiveContactPhone}
                  </span>
                </div>
              )}
              {effectiveContactWhatsApp && (
                <button
                  type="button"
                  onClick={() => openExternalOrWhatsApp({ phone: effectiveContactWhatsApp })}
                  className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-bold hover:bg-emerald-500/20 transition"
                >
                  <MessageCircle className="w-4 h-4 shrink-0" />
                  <span>{isAr ? "التواصل المباشر مع المؤسسة" : "Direct Contact"}</span>
                </button>
              )}
              {effectiveFooterLocation && (
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-slate-100/70 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                  <MapPin className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    {effectiveFooterLocation}
                  </span>
                </div>
              )}
              </SlideIn>
            </div>
          </SlideIn>
        </section>

        {/* Official apps: bottom of the page, just above the footer */}
        {!isTenantBranded && !isInstalledApp && <LandingInstallerCards isAr={isAr} />}
      </main>

      {/* Corporate Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 pt-6 pb-24 sm:pb-6 px-4 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2.5">
        {cmsSettings?.enableSovereigntyBadge && !isTenantBranded && (
          <div className="max-w-3xl mx-auto rounded-2xl border border-emerald-300/60 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 text-start flex items-start gap-2.5 text-[11px] text-emerald-900 dark:text-emerald-200">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-black flex flex-wrap items-center gap-2">
                <span>
                  {isAr ? cmsSettings.sovereigntyBadgeTitleAr : cmsSettings.sovereigntyBadgeTitleEn}
                </span>
                {cmsSettings.dataResidencyRegion && (
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-600/15 text-emerald-800 dark:text-emerald-300" dir="ltr">
                    {cmsSettings.dataResidencyRegion}
                  </span>
                )}
              </div>
              {(isAr ? cmsSettings.sovereigntyBadgeTextAr : cmsSettings.sovereigntyBadgeTextEn) && (
                <p className="opacity-90 leading-relaxed">
                  {isAr ? cmsSettings.sovereigntyBadgeTextAr : cmsSettings.sovereigntyBadgeTextEn}
                </p>
              )}
            </div>
          </div>
        )}
        <nav className="flex flex-wrap items-center justify-center gap-4 text-xs font-bold">
          <Link href={privacyHref} className="hover:text-emerald-600 hover:underline">
            {isAr ? "سياسة الخصوصية" : "Privacy Policy"}
          </Link>
          <Link href={termsHref} className="hover:text-emerald-600 hover:underline">
            {isAr ? "شروط الاستخدام" : "Terms of Service"}
          </Link>
          {cmsPolicies
            .filter((p) => p.slug !== "privacy" && p.slug !== "terms")
            .map((p) => {
              const href = `/policies/${encodeURIComponent(p.slug)}?lang=${activeLocale}`;
              if (!isSafeActionUrl(href)) return null;
              return (
                <Link key={p.slug} href={href} className="hover:text-emerald-600 hover:underline">
                  {isAr ? p.titleAr : p.titleEn}
                </Link>
              );
            })}
          {cmsFooterLinks
            .filter(
              (lnk) =>
                lnk.url !== "/privacy" &&
                lnk.url !== "/terms" &&
                lnk.url !== cmsSettings?.privacyPolicyUrl &&
                lnk.url !== cmsSettings?.legalTermsUrl
            )
            .map((lnk, idx) => (
              <Link key={`cms-fl-${idx}`} href={lnk.url} className="hover:text-emerald-600 hover:underline">
                {lnk.label}
              </Link>
            ))}
        </nav>
        <p>
          {footerCopyright ||
            (isWhiteLabel || isTenantBranded
              ? `© ${footerYear} ${legalName}`
              : `${legalName} — Unified Accounting System (UAS Enterprise ERP)`)}
          {effectiveFooterLocation ? ` • ${effectiveFooterLocation}` : ""}
          {customerFacingSupportEmail ? ` • ${customerFacingSupportEmail}` : ""}
        </p>
        {isTenantBranded && (
          <div
            data-testid="landing-footer-staff-gate"
            className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 pt-1 text-[11px] font-bold text-slate-400"
          >
            <span>{isAr ? "بوابة الموظفين والإدارة:" : "Staff & Admin:"}</span>
            {onOpenLogin ? (
              <button
                type="button"
                onClick={onOpenLogin}
                className="hover:text-emerald-600 dark:hover:text-emerald-400 hover:underline transition"
              >
                {isAr ? "دخول النظام المحاسبي" : "ERP Staff Login"}
              </button>
            ) : (
              <Link
                href="/admin"
                className="hover:text-emerald-600 dark:hover:text-emerald-400 hover:underline transition"
              >
                {isAr ? "دخول النظام المحاسبي" : "ERP Staff Login"}
              </Link>
            )}
            <span aria-hidden="true">•</span>
            <Link
              href={tenantKioskHref}
              className="hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline transition"
            >
              {isAr ? "بوابة الحضور" : "In-Person Gate"}
            </Link>
          </div>
        )}
        <p className="text-[11px] text-slate-400">
          {[
            profile?.commercialReg
              ? `${isAr ? "سجل تجاري رقم:" : "Commercial Registration:"} ${profile.commercialReg}`
              : null,
            profile?.taxNumber
              ? `${isAr ? "الرقم الضريبي:" : "Tax Number:"} ${profile.taxNumber}`
              : null,
          ]
            .filter(Boolean)
            .join(" • ")}
        </p>
      </footer>
    </div>
  );
}
