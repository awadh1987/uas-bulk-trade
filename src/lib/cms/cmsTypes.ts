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
  emailRecoveryEnabled: boolean;
  smsRecoveryEnabled: boolean;
  emailHeaderHtml: string;
  emailFooterHtml: string;
  emailFromNameAr: string;
  emailFromNameEn: string;
  dataResidencyRegion: string;
  auditRetentionDays: number;
  enforceTenantIsolation: boolean;
  allowTenantCustomDomains: boolean;
  metadata: Record<string, unknown>;
  updatedBy: string | null;
  updatedAt: string;
}

/**
 * Strict allowlist projection safe for unauthenticated public responses
 * (`/api/public/settings`, `/api/public/landing`, policy pages, login view).
 * Excludes admin/internal fields such as email HTML headers/footers, sender names,
 * audit retention, isolation/domain flags, metadata, and updatedBy.
 */
export interface PublicMasterSettingsDto {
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
  dataResidencyRegion: string;
  emailRecoveryEnabled: boolean;
  smsRecoveryEnabled: boolean;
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

export type CommsScope = "PLATFORM" | "TENANT";
export type CommsChannel = "SMTP" | "SMS";
export type CommsProvider = "smtp" | "sendgrid" | "twilio" | "unifonic" | "taqnyat" | "custom_http";

export interface CommunicationGatewaySettingDto {
  id: string;
  scope: CommsScope;
  tenantId: string | null;
  channel: CommsChannel;
  provider: CommsProvider;
  senderIdentity: string;
  hostOrUrl: string;
  port: number | null;
  username: string;
  useTls: boolean;
  config: Record<string, unknown>;
  hasSecret: boolean;
  secretMask: string | null;
  isActive: boolean;
  lastTestAt: string | null;
  lastTestStatus: "success" | "failed" | null;
  lastTestSummary: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmailTemplateDto {
  id: string;
  scope: CommsScope;
  tenantId: string;
  templateKey: string;
  subjectAr: string;
  subjectEn: string;
  bodyHtmlAr: string;
  bodyHtmlEn: string;
  isActive: boolean;
  updatedBy: string | null;
  updatedAt: string;
}

export interface EmailBrandingDto {
  emailHeaderHtml: string;
  emailFooterHtml: string;
  emailFromNameAr: string;
  emailFromNameEn: string;
}

export interface RecoveryChannelsDto {
  emailRecoveryEnabled: boolean;
  smsRecoveryEnabled: boolean;
}
