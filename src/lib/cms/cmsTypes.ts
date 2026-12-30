export const PLATFORM_TENANT_SLUG = "__platform__";

export type BroadcastSeverity = "info" | "warning" | "critical" | "maintenance";
export type BroadcastTargetScope = "all" | "public" | "tenants";
export type CmsLocale = "ar" | "en";

export interface PlatformMasterSettingsDto {
  id: string;
  platformNameAr: string;
  platformNameEn: string;
  taglineAr: string;
  taglineEn: string;
  logoLightUrl: string | null;
  logoDarkUrl: string | null;
  faviconUrl: string | null;
  loginBannerUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  defaultTheme: string;
  supportEmail: string;
  supportPhone: string;
  supportWhatsApp: string;
  footerLocationAr: string;
  footerLocationEn: string;
  footerCopyrightAr: string;
  footerCopyrightEn: string;
  legalTermsUrl: string;
  privacyPolicyUrl: string;
  enableSovereigntyBadge: boolean;
  sovereigntyBadgeTitleAr: string;
  sovereigntyBadgeTitleEn: string;
  sovereigntyBadgeTextAr: string;
  sovereigntyBadgeTextEn: string;
  metadata: Record<string, unknown>;
  updatedBy: string | null;
  updatedAt: string;
}

export interface CmsLandingSectionDto {
  id: string;
  tenantSlug: string;
  sectionKey: string;
  locale: CmsLocale;
  title: string;
  subtitle: string;
  content: Record<string, unknown>;
  sortOrder: number;
  isVisible: boolean;
  updatedBy: string | null;
  updatedAt: string;
}

export interface PolicySectionBlock {
  headingAr: string;
  headingEn: string;
  paragraphsAr: string[];
  paragraphsEn: string[];
  bulletsAr: string[];
  bulletsEn: string[];
}

export interface CmsPolicyPageSummaryDto {
  slug: string;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  summaryEn: string;
  version: string;
  effectiveDate: string;
  isPublished: boolean;
  updatedAt: string;
}

export interface CmsPolicyPageDto extends CmsPolicyPageSummaryDto {
  id: string;
  tenantSlug: string;
  sections: PolicySectionBlock[];
  updatedBy: string | null;
}

export interface SystemBroadcastDto {
  id: string;
  titleAr: string;
  titleEn: string;
  messageAr: string;
  messageEn: string;
  severity: BroadcastSeverity;
  isActive: boolean;
  startsAt: string;
  expiresAt: string | null;
  isDismissible: boolean;
  targetScope: BroadcastTargetScope;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
