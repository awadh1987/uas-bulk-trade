export const COMMERCIAL_ROOT_NAME_AR = "منصة تجارة الجملة والتجزئة الموحدة (UAS)";
export const COMMERCIAL_ROOT_NAME_EN = "UAS Wholesale & Partial Goods Trading Platform";

export const COMMERCIAL_TAGLINE_AR =
  "تجارة الجملة والتجزئة • المستودعات والفروع • بوابات العملاء والمحاسبة";
export const COMMERCIAL_TAGLINE_EN =
  "Wholesale & Partial Trading • Warehouses & Branches • Client Portals & ERP";

export const COMMERCIAL_HERO_BADGE_AR =
  "منصة تجارة الجملة والتجزئة وإدارة المستودعات | UAS Trading";
export const COMMERCIAL_HERO_BADGE_EN =
  "Wholesale & Partial Goods Trading Platform | UAS ERP";

export const COMMERCIAL_HERO_TITLE_AR =
  "المنصة المتكاملة لتجارة الجملة والتجزئة وإدارة المستودعات وبوابات العملاء";
export const COMMERCIAL_HERO_TITLE_EN =
  "Unified Platform for Wholesale & Partial Goods Trading, Warehouses & Client Portals";

export const COMMERCIAL_HERO_SUBTITLE_AR =
  "كتالوج أصناف متعدد الوحدات (جملة ومجزأ)، إدارة الفروع والمستودعات ورحلات التوصيل، بوابة عملاء ذاتية لطلبات الشراء وكشوف الحساب، ومحاسبة قيد مزدوج لحظية.";
export const COMMERCIAL_HERO_SUBTITLE_EN =
  "Multi-unit bulk & partial catalog, multi-warehouse & branch fulfillment, dispatch & POD tracking, self-service client portals, and real-time double-entry accounting.";

export const COMMERCIAL_ABOUT_MISSION_AR =
  "تمكين المنشآت التجارية وتجار الجملة والتجزئة من إدارة الفروع والمستودعات وطلبات العملاء والموردين بشفافية مالية كاملة وتقارير فورية.";
export const COMMERCIAL_ABOUT_MISSION_EN =
  "Empowering wholesale and partial-goods merchants with multi-warehouse control, self-service client portals, and audit-ready financial reporting.";

const LEGACY_AGRI_TEXT_RE =
  /(المؤسسات الزراعية|المشاريع الزراعية|القطفات|Agricultural Projects|Enterprise Agricultural Accounting|Empowering agricultural enterprises|harvest-cycle control)/i;

const LEGACY_SORTING_SUBTITLE_RE =
  /المستودعات\s+والفرز\s+ورحلات\s+التوصيل/i;

export function isLegacyAgriculturalLandingText(value?: string | null): boolean {
  const trimmed = (value || "").trim();
  if (!trimmed) return false;
  return LEGACY_AGRI_TEXT_RE.test(trimmed);
}

function stripCommercialSortingWord(value: string): string {
  return value
    .replace(/\s+والفرز(?=\s|$|[،,.])/g, "")
    .replace(/والفرز\s+/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function pickCommercialField(
  current: string | null | undefined,
  fallback: string
): string {
  const trimmed = (current || "").trim();
  if (
    !trimmed ||
    isLegacyAgriculturalLandingText(trimmed) ||
    LEGACY_SORTING_SUBTITLE_RE.test(trimmed)
  ) {
    return fallback;
  }
  return stripCommercialSortingWord(trimmed);
}

export interface CommercialCopyFields {
  isConfigured?: boolean;
  legalNameAr?: string | null;
  legalNameEn?: string | null;
  taglineAr?: string | null;
  taglineEn?: string | null;
  heroBadgeAr?: string | null;
  heroBadgeEn?: string | null;
  heroTitleAr?: string | null;
  heroTitleEn?: string | null;
  heroSubtitleAr?: string | null;
  heroSubtitleEn?: string | null;
  aboutMissionAr?: string | null;
  aboutMissionEn?: string | null;
}

export function normalizeCommercialLandingCopy<T extends CommercialCopyFields>(
  profile: T | null | undefined
): T | null {
  if (!profile) return null;
  return {
    ...profile,
    ...(profile.taglineAr !== undefined
      ? {
          taglineAr: profile.taglineAr
            ? stripCommercialSortingWord(profile.taglineAr)
            : profile.taglineAr,
        }
      : {}),
    heroBadgeAr: pickCommercialField(profile.heroBadgeAr, COMMERCIAL_HERO_BADGE_AR),
    heroBadgeEn: pickCommercialField(profile.heroBadgeEn, COMMERCIAL_HERO_BADGE_EN),
    heroTitleAr: pickCommercialField(profile.heroTitleAr, COMMERCIAL_HERO_TITLE_AR),
    heroTitleEn: pickCommercialField(profile.heroTitleEn, COMMERCIAL_HERO_TITLE_EN),
    heroSubtitleAr: pickCommercialField(profile.heroSubtitleAr, COMMERCIAL_HERO_SUBTITLE_AR),
    heroSubtitleEn: pickCommercialField(profile.heroSubtitleEn, COMMERCIAL_HERO_SUBTITLE_EN),
    aboutMissionAr: pickCommercialField(profile.aboutMissionAr, COMMERCIAL_ABOUT_MISSION_AR),
    aboutMissionEn: pickCommercialField(profile.aboutMissionEn, COMMERCIAL_ABOUT_MISSION_EN),
  };
}
