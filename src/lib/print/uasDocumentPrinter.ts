/**
 * UAS Enterprise PDF & Print Document Engine (Mission 2 / Phase 3)
 * --------------------------------------------------------------------------
 * Pure light-mode (#FFFFFF background, #0F172A crisp ink) document renderer.
 * Supports A4 Portrait, A4 Landscape, and 80mm Thermal POS formats.
 * Never captures dark-mode UI containers or floating widgets (e.g. AI Copilot).
 *
 * Cross-platform dispatch:
 *  - Windows Desktop (UAS.exe) & Web (qat.world): isolated hidden <iframe> print
 *  - Android APK (Capacitor): dedicated light-mode print portal -> Android PrintManager
 *    (with Capacitor Filesystem/Share fallback)
 */
import { isCapacitorNative, triggerNativePrint } from "@/lib/nativeBridge";
import { resolveTenantCloudUrl } from "@/lib/serverConnection";
import {
  DEFAULT_UAS_LOGO_URL,
  isDefaultUasAssetUrl,
  resolveEffectiveBrandInfo,
  resolveEffectiveTagline,
} from "@/lib/branding";
import {
  getActiveClientExportActor,
  resolveExportSignature,
  type ExportActorMeta,
} from "@/lib/uiFormatters";
import type { UasEnterpriseProfile } from "@/types/uas";

export type PrintPaperFormat = "A4_PORTRAIT" | "A4_LANDSCAPE" | "THERMAL_80MM";
export type DocumentStatusBadge = "DRAFT" | "PENDING_APPROVAL" | "POSTED" | "VOID";

export interface CompanyLetterheadMeta {
  companyNameAr: string;
  companyNameEn?: string;
  logoUrl?: string | null;
  branchName?: string;
  crNumber?: string;
  taxNumber?: string;
  phone?: string;
  address?: string;
  slogan?: string;
  taglineAr?: string;
  taglineEn?: string;
  tenantUrl?: string;
  tenantSlug?: string | null;
  isCustomTenantBrand?: boolean;
  whiteLabelEnabled?: boolean;
  brandShortMark?: string;
  primaryColor?: string;
  accentColor?: string;
  documentFooterNoteAr?: string;
  documentFooterNoteEn?: string;
}

export interface PrintKeyValue {
  labelAr: string;
  labelEn?: string;
  value: string;
}

export interface PrintSummaryCard {
  labelAr: string;
  labelEn?: string;
  value: string;
  tone?: "neutral" | "emerald" | "rose" | "amber" | "indigo";
}

export interface PrintTableColumn {
  key: string;
  labelAr: string;
  labelEn?: string;
  align?: "right" | "left" | "center";
  numeric?: boolean;
}

export interface PrintTableSection {
  headingAr?: string;
  headingEn?: string;
  columns: PrintTableColumn[];
  rows: Array<Record<string, string | number | null | undefined>>;
  totalsRow?: Record<string, string | number | null | undefined>;
}

export interface UasPrintDocumentSpec {
  titleAr: string;
  titleEn?: string;
  documentNumber?: string;
  fiscalYear?: string;
  costCenter?: string;
  issueDate?: string;
  documentDate?: string;
  currency?: string;
  status?: DocumentStatusBadge;
  format?: PrintPaperFormat;
  letterhead?: CompanyLetterheadMeta;
  metadata?: PrintKeyValue[];
  summaryCards?: PrintSummaryCard[];
  tables?: PrintTableSection[];
  notes?: string;
  qrHash?: string;
  printedBy?: string;
  exportedBy?: ExportActorMeta;
  preparedBy?: string;
  reviewedBy?: string;
  approvedBy?: string;
}

const STATUS_META: Record<
  DocumentStatusBadge,
  { ar: string; en: string; watermark: string; color: string; bg: string; border: string }
> = {
  DRAFT: {
    ar: "مسودة",
    en: "DRAFT",
    watermark: "مسودة • DRAFT",
    color: "#92400e",
    bg: "#fef3c7",
    border: "#f59e0b",
  },
  PENDING_APPROVAL: {
    ar: "قيد الاعتماد",
    en: "PENDING APPROVAL",
    watermark: "قيد الاعتماد • PENDING APPROVAL",
    color: "#9a3412",
    bg: "#ffedd5",
    border: "#f97316",
  },
  POSTED: {
    ar: "معتمد ومرحل",
    en: "POSTED",
    watermark: "معتمد ومرحل • POSTED",
    color: "#065f46",
    bg: "#d1fae5",
    border: "#10b981",
  },
  VOID: {
    ar: "ملغي",
    en: "VOID",
    watermark: "ملغي • VOID",
    color: "#991b1b",
    bg: "#fee2e2",
    border: "#ef4444",
  },
};

export function escapeHtml(raw: string | number | null | undefined): string {
  const s = String(raw ?? "");
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Wraps mixed English / numeric / currency / code spans in `<bdi>` with
 * `unicode-bidi: isolate` so RTL parentheses and currency codes never invert.
 */
export function isolateBdi(raw: string | number | null | undefined, className = ""): string {
  const safe = escapeHtml(raw);
  const cls = className ? ` class="${className}"` : "";
  return `<bdi dir="auto"${cls}>${safe}</bdi>`;
}

/**
 * Strictly isolates LTR codes, SKUs, timestamps, phone numbers, FX rates, and
 * parenthesized codes inside `<bdi dir="ltr">`.
 */
export function isolateLtr(raw: string | number | null | undefined, className = ""): string {
  const safe = escapeHtml(raw);
  const cls = className ? ` class="${className}"` : "";
  return `<bdi dir="ltr"${cls}>${safe}</bdi>`;
}

/**
 * RTL/Bidi Fix #1: Balanced Parentheses Around LTR Codes in RTL Text.
 * Wraps the ENTIRE parenthesized LTR code—including BOTH `(` and `)`—inside
 * `<bdi dir="ltr">(CODE-101)</bdi>` so RTL mirroring never flips `)` into `(`.
 */
export function formatRtlTextWithBalancedCodes(raw: string | number | null | undefined): string {
  const text = String(raw ?? "");
  const parts: string[] = [];
  const parenCodeRe = /\(([A-Za-z0-9×x+\-._/:,\s]{1,48})\)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = parenCodeRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(escapeHtml(text.slice(lastIndex, match.index)));
    }
    const inner = match[1];
    if (/[A-Za-z0-9]/.test(inner)) {
      parts.push(`<bdi dir="ltr">${escapeHtml(match[0])}</bdi>`);
    } else {
      parts.push(escapeHtml(match[0]));
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push(escapeHtml(text.slice(lastIndex)));
  }
  return parts.join("");
}

/**
 * RTL/Bidi Fix #2: Non-Splitting Bilingual Pill Badges.
 * Isolates the Arabic phrase and English phrase each inside its own `<bdi>` span
 * so multi-word English labels never split onto opposite ends of the Arabic phrase.
 */
export function renderBilingualPill(labelAr: string, labelEn: string): string {
  return `<bdi dir="rtl">${escapeHtml(labelAr)}</bdi> &nbsp;•&nbsp; <bdi dir="ltr">${escapeHtml(labelEn)}</bdi>`;
}

/**
 * RTL/Bidi Fix #3: Proper RTL Label-Before-Value Timestamp & Code Order.
 * Ensures the Arabic label appears FIRST on the right, followed by colon,
 * followed by the LTR value on the left inside an explicit `dir="rtl"` span.
 */
export function formatRtlLabelValue(
  labelAr: string,
  value: string | number | null | undefined,
  valueClass = ""
): string {
  return `<span dir="rtl">${escapeHtml(labelAr)}: ${isolateLtr(value, valueClass)}</span>`;
}

const HUMANIZED_ENUM_LABELS: Record<string, { ar: string; en: string }> = {
  POSTED: { ar: "معتمد ومرحل", en: "Posted" },
  DRAFT: { ar: "مسودة", en: "Draft" },
  PENDING_APPROVAL: { ar: "قيد الاعتماد", en: "Pending Approval" },
  PENDING: { ar: "قيد الانتظار", en: "Pending" },
  APPROVED: { ar: "معتمد", en: "Approved" },
  REJECTED: { ar: "مرفوض", en: "Rejected" },
  VOID: { ar: "ملغي", en: "Void" },
  CANCELLED: { ar: "ملغي", en: "Cancelled" },
  PARTIAL_SALE: { ar: "بيع جزئي", en: "Partial Sale" },
  BULK_SALE: { ar: "بيع جملة", en: "Bulk Sale" },
  WHOLESALE: { ar: "جملة", en: "Wholesale" },
  BULK_WHOLESALE: { ar: "جملة كبرى", en: "Bulk Wholesale" },
  PARTIAL_RETAIL: { ar: "تجزئة / مفرد", en: "Partial Retail" },
  RETAIL: { ar: "تجزئة", en: "Retail" },
  IN_TRANSIT: { ar: "قيد النقل", en: "In Transit" },
  DELIVERED: { ar: "تم التسليم", en: "Delivered" },
  RETURNED: { ar: "مرتجع", en: "Returned" },
  RECEIPT_VOUCHER: { ar: "سند قبض", en: "Receipt Voucher" },
  PAYMENT_VOUCHER: { ar: "سند صرف", en: "Payment Voucher" },
  JOURNAL_VOUCHER: { ar: "قيد يومية", en: "Journal Voucher" },
  SALES_INVOICE: { ar: "فاتورة مبيعات", en: "Sales Invoice" },
  PURCHASE_INVOICE: { ar: "فاتورة مشتريات", en: "Purchase Invoice" },
  CREDIT_NOTE: { ar: "إشعار دائن", en: "Credit Note" },
  DEBIT_NOTE: { ar: "إشعار مدين", en: "Debit Note" },
  ACTIVE: { ar: "نشط", en: "Active" },
  INACTIVE: { ar: "غير نشط", en: "Inactive" },
  SUSPENDED: { ar: "معلق", en: "Suspended" },
  CLEAR: { ar: "خالص", en: "Clear" },
  PAID: { ar: "مدفوع", en: "Paid" },
  UNPAID: { ar: "غير مدفوع", en: "Unpaid" },
  PARTIAL: { ar: "مدفوع جزئياً", en: "Partial" },
  OVERDUE: { ar: "متأخر", en: "Overdue" },
  CASH: { ar: "نقدي", en: "Cash" },
  CREDIT: { ar: "آجل", en: "Credit" },
  BANK_TRANSFER: { ar: "حوالة بنكية", en: "Bank Transfer" },
  MOBILE_WALLET: { ar: "محفظة إلكترونية", en: "Mobile Wallet" },
  CHEQUE: { ar: "شيك", en: "Cheque" },
};

export function humanizeDocumentCellHtml(raw: string | number | null | undefined, numeric?: boolean): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  const str = String(raw).trim();
  if (numeric) {
    return isolateLtr(str, "uas-num");
  }
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(str) && HUMANIZED_ENUM_LABELS[str]) {
    const lbl = HUMANIZED_ENUM_LABELS[str];
    return renderBilingualPill(lbl.ar, lbl.en);
  }
  if (/[\u0600-\u06FF]/.test(str)) {
    return formatRtlTextWithBalancedCodes(str);
  }
  return isolateBdi(str);
}

let activePrintProfile: UasEnterpriseProfile | null = null;

export function setActivePrintEnterpriseProfile(profile?: UasEnterpriseProfile | null): void {
  activePrintProfile = profile ?? null;
}

export function getActivePrintEnterpriseProfile(): UasEnterpriseProfile | null {
  return activePrintProfile;
}

function stripDefaultSuffix(raw?: string | null): string {
  return String(raw || "")
    .replace(/\s*\(Default\)\s*$/i, "")
    .trim();
}

function isGenericUasName(nameAr?: string | null, nameEn?: string | null): boolean {
  const ar = stripDefaultSuffix(nameAr).toLowerCase();
  const en = stripDefaultSuffix(nameEn).toLowerCase();
  const genericAr = new Set([
    "",
    "اسم المنشأة",
    "النظام المحاسبي الموحد",
    "منظومة uas المحاسبية",
    "منظومة uas المحاسبية والمالية الذكية",
  ]);
  const genericEn = new Set([
    "",
    "enterprise name",
    "unified accounting system",
    "uas accounting system",
    "uas smart erp & accounting system",
  ]);
  return genericAr.has(ar) && genericEn.has(en);
}

export function resolveLetterheadFromProfile(
  profile?: UasEnterpriseProfile | null
): CompanyLetterheadMeta {
  const brand = resolveEffectiveBrandInfo(profile, profile?.tenantSlug);
  const whiteLabelEnabled = brand.whiteLabelEnabled;
  const rawAr = stripDefaultSuffix(profile?.legalNameAr);
  const rawEn = stripDefaultSuffix(profile?.legalNameEn);

  const companyNameAr = whiteLabelEnabled
    ? brand.brandDisplayNameAr || (rawAr && !isGenericUasName(rawAr, undefined) ? rawAr : "بوابة الأعمال")
    : rawAr && rawAr !== "اسم المنشأة"
      ? rawAr
      : "النظام المحاسبي الموحد";
  const companyNameEn = whiteLabelEnabled
    ? brand.brandDisplayNameEn || (rawEn && !isGenericUasName(undefined, rawEn) ? rawEn : "Enterprise Portal")
    : rawEn && rawEn !== "Enterprise Name"
      ? rawEn
      : "Unified Accounting System";

  const hasSlug = Boolean(profile?.tenantSlug && profile.tenantSlug !== "default");
  const isCustomTenantBrand = Boolean(
    whiteLabelEnabled ||
    brand.hasCustomBrand ||
    hasSlug ||
    (profile?.isConfigured && !isGenericUasName(companyNameAr, companyNameEn))
  );

  const taglineAr =
    (profile?.taglineAr || "").trim() ||
    (whiteLabelEnabled ? "" : resolveEffectiveTagline(profile, "ar"));
  const taglineEn =
    (profile?.taglineEn || "").trim() ||
    (whiteLabelEnabled ? "" : resolveEffectiveTagline(profile, "en"));

  return {
    companyNameAr,
    companyNameEn,
    logoUrl: whiteLabelEnabled
      ? brand.effectiveLogoLightUrl
      : brand.effectiveLogoUrl || DEFAULT_UAS_LOGO_URL,
    crNumber: profile?.commercialReg?.trim() || undefined,
    taxNumber: profile?.taxNumber?.trim() || undefined,
    phone: profile?.contactPhone?.trim() || profile?.phone?.trim() || undefined,
    address: profile?.contactAddress?.trim() || profile?.address?.trim() || undefined,
    taglineAr: taglineAr || undefined,
    taglineEn: taglineEn || undefined,
    slogan: taglineAr || undefined,
    tenantUrl: hasSlug
      ? resolveTenantCloudUrl(
        profile!.tenantSlug,
        typeof window !== "undefined" ? window.location.origin : undefined
      )
      : undefined,
    tenantSlug: hasSlug ? profile!.tenantSlug : "default",
    isCustomTenantBrand,
    whiteLabelEnabled,
    brandShortMark: brand.brandShortMark,
    primaryColor: brand.primaryColor,
    accentColor: brand.accentColor,
    documentFooterNoteAr: profile?.documentFooterNoteAr?.trim() || undefined,
    documentFooterNoteEn: profile?.documentFooterNoteEn?.trim() || undefined,
  };
}

function buildMonogram(nameAr: string, nameEn?: string): string {
  const source = (nameEn || nameAr || "UAS").trim();
  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] ?? "U"}${words[1][0] ?? "A"}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function buildPageCss(format: PrintPaperFormat): string {
  if (format === "THERMAL_80MM") {
    return `
      @page { size: 80mm auto; margin: 3mm; }
      .uas-doc { width: 74mm; max-width: 74mm; margin: 0 auto; padding: 2mm; font-size: 10px; }
      .uas-letterhead { display: block; text-align: center; }
      .uas-lh-cell { display: block; width: 100% !important; text-align: center !important; padding: 0 0 6px 0 !important; }
      .uas-brand-table { display: block; text-align: center; }
      .uas-brand-logo-cell, .uas-brand-text-cell { display: block; padding: 0 !important; text-align: center; }
      .uas-logo-img, .uas-logo-monogram { margin: 0 auto 4px auto; }
      .uas-meta-grid { grid-template-columns: 1fr; }
      .uas-meta-item { border-left: none !important; padding-left: 0 !important; border-bottom: 1px solid #E2E8F0; padding-bottom: 4px; }
      .uas-cards { grid-template-columns: 1fr; }
      .uas-signatures { grid-template-columns: 1fr; gap: 8px; }
    `;
  }
  const size = format === "A4_LANDSCAPE" ? "A4 landscape" : "A4 portrait";
  const maxW = format === "A4_LANDSCAPE" ? "277mm" : "190mm";
  return `
    @page {
      size: ${size};
      margin: 10mm 10mm 14mm 10mm;
      @bottom-left {
        content: "صفحة " counter(page) " من " counter(pages);
        font-size: 9px;
        color: #475569;
      }
    }
    .uas-doc { width: 100%; max-width: ${maxW}; margin: 0 auto; padding: 4mm 2mm; font-size: 11px; }
  `;
}

/**
 * Generates a complete, standalone, pure light-mode HTML5 accounting document
 * with Company Letterhead, Status Watermark, RTL `<bdi>` isolation, and Dual UAS Footer.
 */
export function buildUasPrintHtml(spec: UasPrintDocumentSpec): string {
  const format: PrintPaperFormat = spec.format ?? "A4_PORTRAIT";
  const status: DocumentStatusBadge = spec.status ?? "POSTED";
  const st = STATUS_META[status];
  const defaultResolved = resolveLetterheadFromProfile(activePrintProfile);
  const hasExplicitLetterhead = Boolean(spec.letterhead);
  const isSameTenantAsActive =
    !spec.letterhead ||
    (spec.letterhead.tenantSlug &&
      activePrintProfile?.tenantSlug &&
      spec.letterhead.tenantSlug === activePrintProfile.tenantSlug) ||
    (!spec.letterhead.companyNameAr && !spec.letterhead.companyNameEn) ||
    (Boolean(activePrintProfile) &&
      stripDefaultSuffix(spec.letterhead.companyNameAr) === defaultResolved.companyNameAr);
  const effectiveDefault = isSameTenantAsActive ? defaultResolved : null;
  const whiteLabelEnabled = Boolean(
    spec.letterhead?.whiteLabelEnabled ??
    effectiveDefault?.whiteLabelEnabled ??
    activePrintProfile?.whiteLabelEnabled
  );
  const brandShortMark =
    spec.letterhead?.brandShortMark ?? effectiveDefault?.brandShortMark;
  const rawCompanyAr = stripDefaultSuffix(
    spec.letterhead?.companyNameAr ||
    effectiveDefault?.companyNameAr ||
    (whiteLabelEnabled ? brandShortMark || "بوابة الأعمال" : "النظام المحاسبي الموحد")
  );
  const rawCompanyEn = stripDefaultSuffix(
    spec.letterhead?.companyNameEn ??
    (hasExplicitLetterhead ? undefined : effectiveDefault?.companyNameEn) ??
    (whiteLabelEnabled ? brandShortMark || "Enterprise Portal" : "Unified Accounting System")
  );
  const resolvedPrimaryColor = /^#[0-9a-fA-F]{6}$/.test(
    String(spec.letterhead?.primaryColor ?? effectiveDefault?.primaryColor ?? "").trim()
  )
    ? String(spec.letterhead?.primaryColor ?? effectiveDefault?.primaryColor).trim()
    : "#0F172A";
  const resolvedAccentColor = /^#[0-9a-fA-F]{6}$/.test(
    String(spec.letterhead?.accentColor ?? effectiveDefault?.accentColor ?? "").trim()
  )
    ? String(spec.letterhead?.accentColor ?? effectiveDefault?.accentColor).trim()
    : whiteLabelEnabled
      ? resolvedPrimaryColor
      : "#059669";

  const activeCustomTenantLogo =
    activePrintProfile && !isDefaultUasAssetUrl(defaultResolved?.logoUrl)
      ? defaultResolved.logoUrl
      : null;
  const candidateLogoUrl =
    spec.letterhead !== undefined
      ? spec.letterhead.logoUrl ?? (isSameTenantAsActive ? activeCustomTenantLogo : null)
      : defaultResolved?.logoUrl || (whiteLabelEnabled ? null : DEFAULT_UAS_LOGO_URL);
  const safeLogoUrl =
    whiteLabelEnabled && isDefaultUasAssetUrl(candidateLogoUrl)
      ? null
      : candidateLogoUrl;

  const lh: CompanyLetterheadMeta = {
    companyNameAr:
      rawCompanyAr || (whiteLabelEnabled ? brandShortMark || "بوابة الأعمال" : "النظام المحاسبي الموحد"),
    companyNameEn: rawCompanyEn || undefined,
    logoUrl: safeLogoUrl,
    branchName: spec.letterhead?.branchName ?? defaultResolved?.branchName,
    crNumber: spec.letterhead?.crNumber ?? defaultResolved?.crNumber,
    taxNumber: spec.letterhead?.taxNumber ?? defaultResolved?.taxNumber,
    phone: spec.letterhead?.phone ?? defaultResolved?.phone,
    address: spec.letterhead?.address ?? defaultResolved?.address,
    taglineAr: spec.letterhead?.taglineAr ?? spec.letterhead?.slogan ?? defaultResolved?.taglineAr,
    taglineEn: spec.letterhead?.taglineEn ?? defaultResolved?.taglineEn,
    slogan: spec.letterhead?.slogan ?? defaultResolved?.slogan,
    tenantUrl: spec.letterhead?.tenantUrl ?? defaultResolved?.tenantUrl,
    tenantSlug: spec.letterhead?.tenantSlug ?? defaultResolved?.tenantSlug ?? activePrintProfile?.tenantSlug,
    isCustomTenantBrand:
      spec.letterhead?.isCustomTenantBrand ??
      defaultResolved?.isCustomTenantBrand ??
      whiteLabelEnabled,
    whiteLabelEnabled,
    brandShortMark,
    primaryColor: resolvedPrimaryColor,
    accentColor: resolvedAccentColor,
    documentFooterNoteAr:
      spec.letterhead?.documentFooterNoteAr ?? defaultResolved?.documentFooterNoteAr,
    documentFooterNoteEn:
      spec.letterhead?.documentFooterNoteEn ?? defaultResolved?.documentFooterNoteEn,
  };

  const issueDate = spec.issueDate || new Date().toISOString().slice(0, 16).replace("T", " ");
  const docNumber = spec.documentNumber || `RPT-${new Date().getFullYear()}-${Date.now().toString().slice(-4)}`;
  const currency = (spec.currency || "YER").toUpperCase();
  const fiscalYear = spec.fiscalYear || `FY-${new Date().getFullYear()}`;
  const sig = resolveExportSignature({
    actor: spec.exportedBy ?? getActiveClientExportActor(),
    fallbackPrintedBy: spec.printedBy,
    tenantSlug: lh.tenantSlug,
    tenantName: lh.companyNameAr,
    whiteLabelEnabled: lh.whiteLabelEnabled,
    brandShortMark: lh.brandShortMark,
    documentFooterNoteAr: lh.documentFooterNoteAr,
    documentFooterNoteEn: lh.documentFooterNoteEn,
  });
  const printedAt = sig.exportedAtDisplay;
  const printedBy = spec.printedBy || `${sig.displayName} (${sig.username})`;

  const logoHtml = lh.logoUrl
    ? `<img src="${escapeHtml(lh.logoUrl)}" alt="${escapeHtml(lh.companyNameAr)}" class="uas-logo-img" />`
    : !lh.whiteLabelEnabled && isGenericUasName(lh.companyNameAr, lh.companyNameEn)
      ? `<img src="${DEFAULT_UAS_LOGO_URL}" alt="UAS" class="uas-logo-img" />`
      : `<div class="uas-logo-monogram">${escapeHtml(
        (lh.brandShortMark || "").trim() || buildMonogram(lh.companyNameAr, lh.companyNameEn)
      )}</div>`;

  const taglineDisplay = (lh.taglineAr || lh.slogan || "").trim();
  const companyDetailsParts: string[] = [];
  if (lh.branchName) companyDetailsParts.push(`الفرع: ${formatRtlTextWithBalancedCodes(lh.branchName)}`);
  if (lh.crNumber) companyDetailsParts.push(formatRtlLabelValue("س.ت / CR", lh.crNumber));
  if (lh.taxNumber) companyDetailsParts.push(formatRtlLabelValue("الرقم الضريبي", lh.taxNumber));
  if (lh.phone) companyDetailsParts.push(formatRtlLabelValue("هاتف", lh.phone));
  if (lh.address) companyDetailsParts.push(`العنوان: ${formatRtlTextWithBalancedCodes(lh.address)}`);
  if (lh.tenantUrl) companyDetailsParts.push(`${isolateLtr(lh.tenantUrl)}`);

  const docMetaItems: Array<PrintKeyValue & { isAutoCode?: boolean; isTimestamp?: boolean }> = [
    { labelAr: "رقم المستند", labelEn: "Doc No", value: docNumber, isAutoCode: true },
    { labelAr: "السنة المالية", labelEn: "Fiscal Year", value: fiscalYear },
    { labelAr: "تاريخ الإصدار", labelEn: "Issue Date", value: issueDate, isTimestamp: true },
    { labelAr: "العملة", labelEn: "Currency", value: currency, isAutoCode: true },
    ...(spec.costCenter ? [{ labelAr: "مركز التكلفة", labelEn: "Cost Center", value: spec.costCenter }] : []),
    ...(spec.metadata || []),
  ];

  const metaHtml = docMetaItems
    .map(
      (m) => `
      <div class="uas-meta-item" dir="rtl">
        <span class="uas-meta-label">${escapeHtml(m.labelAr)}${m.labelEn ? ` <bdi dir="ltr" class="uas-en">(${escapeHtml(m.labelEn)})</bdi>` : ""}</span>
        <span class="uas-meta-value">${m.isAutoCode
          ? isolateBdi(m.value)
          : m.isTimestamp
            ? isolateLtr(m.value)
            : humanizeDocumentCellHtml(m.value)
        }</span>
      </div>`
    )
    .join("");

  const cardsHtml =
    spec.summaryCards && spec.summaryCards.length > 0
      ? `<div class="uas-cards">${spec.summaryCards
        .map(
          (c) => `
          <div class="uas-card uas-tone-${c.tone || "neutral"}" dir="rtl">
            <div class="uas-card-label">${escapeHtml(c.labelAr)}${c.labelEn ? ` <bdi dir="ltr" class="uas-en">(${escapeHtml(c.labelEn)})</bdi>` : ""}</div>
            <div class="uas-card-value">${isolateLtr(c.value)}</div>
          </div>`
        )
        .join("")}</div>`
      : "";

  const tablesHtml = (spec.tables || [])
    .map((tbl) => {
      const heading = tbl.headingAr
        ? `<div class="uas-section-title">${formatRtlTextWithBalancedCodes(tbl.headingAr)}${tbl.headingEn ? ` <span class="uas-en">— ${isolateBdi(tbl.headingEn)}</span>` : ""}</div>`
        : "";
      const thead = `<thead><tr>${tbl.columns
        .map(
          (col) =>
            `<th style="text-align:${col.align || "right"}">${escapeHtml(col.labelAr)}${col.labelEn ? `<div class="uas-th-en">${isolateBdi(col.labelEn)}</div>` : ""}</th>`
        )
        .join("")}</tr></thead>`;

      const tbody =
        tbl.rows.length > 0
          ? `<tbody>${tbl.rows
            .map(
              (row) =>
                `<tr>${tbl.columns
                  .map((col) => {
                    const val = row[col.key];
                    const rendered = humanizeDocumentCellHtml(val, col.numeric);
                    return `<td style="text-align:${col.align || "right"}">${rendered}</td>`;
                  })
                  .join("")}</tr>`
            )
            .join("")}</tbody>`
          : `<tbody><tr><td colspan="${tbl.columns.length}" class="uas-empty">لا توجد بيانات مطابقة / ${isolateBdi("No matching records")}</td></tr></tbody>`;

      const tfoot = tbl.totalsRow
        ? `<tfoot><tr>${tbl.columns
          .map((col) => {
            const val = tbl.totalsRow?.[col.key];
            return `<td style="text-align:${col.align || "right"}">${val !== undefined && val !== null ? humanizeDocumentCellHtml(val, col.numeric) : ""}</td>`;
          })
          .join("")}</tr></tfoot>`
        : "";

      return `<section class="uas-table-section">${heading}<table class="uas-table">${thead}${tbody}${tfoot}</table></section>`;
    })
    .join("");

  const notesHtml = spec.notes
    ? `<div class="uas-notes" dir="rtl"><strong>ملاحظات / ${isolateLtr("Notes")}:</strong> ${formatRtlTextWithBalancedCodes(spec.notes)}</div>`
    : "";

  const qrHtml = spec.qrHash
    ? `<div class="uas-qr-strip" dir="rtl"><span>رمز التحقق المحاسبي <bdi dir="ltr">(Verification Hash)</bdi>:</span> <code>${isolateLtr(spec.qrHash)}</code></div>`
    : "";

  const titleEnHtml = spec.titleEn
    ? `<div class="uas-doc-title-en">${isolateBdi(spec.titleEn)}</div>`
    : "";

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(spec.titleAr)}${spec.documentNumber ? ` - ${escapeHtml(spec.documentNumber)}` : ""}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #FFFFFF !important;
      color: #0F172A !important;
      font-family: "Cairo", "Tajawal", "Noto Sans Arabic", "Amiri", "Segoe UI", Tahoma, Arial, sans-serif;
      font-feature-settings: "liga" 1, "calt" 1;
      text-rendering: optimizeLegibility;
      letter-spacing: 0;
      direction: rtl;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    bdi { unicode-bidi: isolate; }
    ${buildPageCss(format)}

    .uas-doc {
      position: relative;
      background: #FFFFFF;
      color: #0F172A;
    }

    /* Status Watermark */
    .uas-watermark {
      position: fixed;
      top: 44%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-28deg);
      font-size: 46px;
      font-weight: 900;
      letter-spacing: 0;
      text-rendering: optimizeLegibility;
      color: ${st.color};
      opacity: ${status === "POSTED" ? "0.055" : "0.11"};
      pointer-events: none;
      white-space: nowrap;
      z-index: 0;
      border: 4px solid ${st.color};
      padding: 8px 26px;
      border-radius: 14px;
    }

    .uas-content { position: relative; z-index: 1; }

    /* Official Company Letterhead Band — Deterministic RTL Table Layout (min 16pt separation) */
    .uas-letterhead {
      display: table;
      width: 100%;
      table-layout: auto;
      border-collapse: separate;
      border-bottom: 2.5px solid ${resolvedPrimaryColor};
      padding-bottom: 10px;
      margin-bottom: 12px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .uas-lh-cell {
      display: table-cell;
      vertical-align: middle;
    }
    .uas-lh-brand {
      width: 68%;
      padding-left: 16pt;
    }
    .uas-lh-doc {
      width: 32%;
      text-align: left;
      padding-right: 16pt;
    }
    .uas-brand-table {
      display: table;
      border-collapse: separate;
    }
    .uas-brand-logo-cell {
      display: table-cell;
      vertical-align: middle;
      padding-left: 14pt;
    }
    .uas-brand-text-cell {
      display: table-cell;
      vertical-align: middle;
    }
    .uas-logo-img {
      display: block;
      max-width: 72px;
      max-height: 56px;
      width: auto;
      height: auto;
      object-fit: contain;
      background: transparent;
      border: none;
      padding: 0;
    }
    .uas-logo-monogram {
      width: 54px; height: 54px; border-radius: 10px;
      background: linear-gradient(135deg, ${resolvedPrimaryColor}, ${resolvedAccentColor});
      color: #FFFFFF;
      display: flex; align-items: center; justify-content: center;
      font-size: 20px; font-weight: 900; letter-spacing: 1px;
    }
    .uas-company-ar { font-size: 16px; font-weight: 900; color: #0F172A; line-height: 1.3; }
    .uas-company-en { font-size: 11px; font-weight: 700; color: #475569; margin-top: 2px; }
    .uas-company-tagline { font-size: 10px; font-weight: 600; color: #334155; margin-top: 2px; }
    .uas-company-details { font-size: 9.5px; color: #334155; margin-top: 5px; display: flex; flex-wrap: wrap; gap: 4px 12px; }

    .uas-doc-header-right { text-align: left; }
    .uas-doc-title-ar { font-size: 15px; font-weight: 900; color: #0F172A; }
    .uas-doc-title-en { font-size: 10.5px; font-weight: 700; color: #475569; margin-top: 2px; }
    .uas-status-pill {
      display: inline-block;
      margin-top: 6px;
      padding: 3px 11px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 800;
      white-space: nowrap;
      color: ${st.color};
      background: ${st.bg};
      border: 1px solid ${st.border};
    }

    /* Metadata Grid with Clean Dividers */
    .uas-meta-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px 10px;
      margin-bottom: 12px;
      background: #F8FAFC;
      border: 1px solid #CBD5E1;
      border-radius: 8px;
      padding: 8px 10px;
    }
    .uas-meta-item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding-left: 10px;
      border-left: 1px solid #E2E8F0;
    }
    .uas-meta-item:nth-child(4n),
    .uas-meta-item:last-child {
      border-left: none;
      padding-left: 0;
    }
    .uas-meta-label { font-size: 9px; font-weight: 700; color: #475569; }
    .uas-meta-value { font-size: 10.5px; font-weight: 800; color: #0F172A; }
    .uas-en { font-size: 9px; color: #64748B; font-weight: 600; }

    /* KPI Summary Cards */
    .uas-cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
      gap: 8px;
      margin-bottom: 12px;
    }
    .uas-card {
      border: 1px solid #CBD5E1;
      border-radius: 8px;
      padding: 8px 10px;
      background: #FFFFFF;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .uas-header { break-inside: avoid; page-break-inside: avoid; }
    .uas-table thead { display: table-header-group; }
    .uas-table tbody tr, .uas-qr-strip, .uas-notes { break-inside: avoid; page-break-inside: avoid; }
    .uas-tone-emerald { border-right: 4px solid #059669; }
    .uas-tone-rose { border-right: 4px solid #e11d48; }
    .uas-tone-amber { border-right: 4px solid #d97706; }
    .uas-tone-indigo { border-right: 4px solid #4f46e5; }
    .uas-tone-neutral { border-right: 4px solid #0F172A; }
    .uas-card-label { font-size: 9.5px; font-weight: 700; color: #475569; }
    .uas-card-value { font-size: 13px; font-weight: 900; color: #0F172A; margin-top: 3px; font-variant-numeric: tabular-nums; }

    /* Tables */
    .uas-table-section { margin-bottom: 14px; page-break-inside: auto; }
    .uas-section-title {
      font-size: 12px; font-weight: 900; color: #0F172A;
      margin-bottom: 5px; padding-bottom: 3px; border-bottom: 1px solid #E2E8F0;
    }
    .uas-table {
      width: 100%;
      border-collapse: collapse;
      border: 1px solid #94A3B8;
      font-size: 10px;
    }
    .uas-table th {
      background: #F1F5F9;
      color: #0F172A;
      font-weight: 800;
      padding: 6px 7px;
      border: 1px solid #94A3B8;
      white-space: nowrap;
    }
    .uas-th-en { font-size: 8.5px; font-weight: 600; color: #475569; }
    .uas-table td {
      padding: 5px 7px;
      border: 1px solid #CBD5E1;
      color: #0F172A;
      vertical-align: top;
    }
    .uas-table tbody tr:nth-child(even) { background: #F8FAFC; }
    .uas-table tfoot td {
      background: #E2E8F0;
      font-weight: 900;
      border-top: 2px solid #0F172A;
    }
    .uas-num { font-family: "Consolas", "Courier New", monospace; font-variant-numeric: tabular-nums; }
    .uas-empty { text-align: center; padding: 14px !important; color: #64748B; font-style: italic; }

    .uas-notes {
      border: 1px solid #CBD5E1;
      background: #F8FAFC;
      border-radius: 6px;
      padding: 8px 10px;
      font-size: 10px;
      margin-bottom: 10px;
    }
    .uas-qr-strip {
      font-size: 9.5px;
      color: #334155;
      border: 1px dashed #94A3B8;
      border-radius: 6px;
      padding: 5px 10px;
      margin-bottom: 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .uas-qr-strip code { font-family: monospace; font-weight: 700; color: #0F172A; }

    /* Dual UAS Signature Footer & Audit Strip */
    .uas-footer {
      margin-top: 18px;
      padding-top: 10px;
      border-top: 1.5px solid ${resolvedPrimaryColor};
      page-break-inside: avoid;
    }
    .uas-doc-footer-note {
      font-size: 9.5px;
      color: #334155;
      background: #F8FAFC;
      border: 1px solid #E2E8F0;
      border-right: 3px solid ${resolvedAccentColor};
      border-radius: 6px;
      padding: 6px 10px;
      margin-bottom: 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .uas-signatures {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 16px;
      margin-bottom: 14px;
    }
    .uas-sig-box {
      border: 1px solid #CBD5E1;
      border-radius: 6px;
      padding: 8px 10px;
      min-height: 54px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .uas-sig-title { font-size: 9.5px; font-weight: 800; color: #0F172A; }
    .uas-sig-name { font-size: 9px; color: #475569; margin-top: 16px; border-top: 1px dotted #94A3B8; padding-top: 3px; }

    .uas-audit-strip {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-size: 9px;
      color: #475569;
      background: #F8FAFC;
      border: 1px solid #E2E8F0;
      border-radius: 6px;
      padding: 6px 10px;
    }
    .uas-export-issuer {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px 16px;
      font-size: 9.5px;
      color: #0F172A;
      background: #F1F5F9;
      border: 1px solid #CBD5E1;
      border-radius: 6px;
      padding: 6px 10px;
      margin-bottom: 8px;
      break-inside: avoid;
    }
    .uas-export-issuer strong { color: #0F172A; }
    .uas-powered-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 900;
      color: #0F172A;
      background: #FFFFFF;
      border: 1px solid #0F172A;
      border-radius: 999px;
      padding: 2px 10px;
      font-size: 9.5px;
    }
    .uas-powered-dot {
      width: 7px; height: 7px; border-radius: 999px; background: ${resolvedAccentColor}; display: inline-block;
    }
  </style>
</head>
<body>
  <div class="uas-doc" data-format="${format}" data-status="${status}">
    <div class="uas-watermark" aria-hidden="true">${isolateBdi(st.watermark)}</div>
    <div class="uas-content">
      <header class="uas-letterhead">
        <div class="uas-lh-cell uas-lh-brand">
          <div class="uas-brand-table">
            <div class="uas-brand-logo-cell">${logoHtml}</div>
            <div class="uas-brand-text-cell">
              <div class="uas-company-ar">${formatRtlTextWithBalancedCodes(lh.companyNameAr)}</div>
              ${lh.companyNameEn ? `<div class="uas-company-en">${isolateBdi(lh.companyNameEn)}</div>` : ""}
              ${taglineDisplay ? `<div class="uas-company-tagline">${formatRtlTextWithBalancedCodes(taglineDisplay)}</div>` : ""}
              ${companyDetailsParts.length > 0 ? `<div class="uas-company-details">${companyDetailsParts.map((p) => `<span>${p}</span>`).join("")}</div>` : ""}
            </div>
          </div>
        </div>
        <div class="uas-lh-cell uas-lh-doc uas-doc-header-right">
          <div class="uas-doc-title-ar">${formatRtlTextWithBalancedCodes(spec.titleAr)}</div>
          ${titleEnHtml}
          <div class="uas-status-pill">${renderBilingualPill(st.ar, st.en)}</div>
        </div>
      </header>

      <div class="uas-meta-grid">${metaHtml}</div>
      ${cardsHtml}
      ${tablesHtml}
      ${notesHtml}
      ${qrHtml}

      <footer class="uas-footer">
        <div class="uas-signatures">
          <div class="uas-sig-box">
            <div class="uas-sig-title">أعده / ${isolateBdi("Prepared By")}</div>
            <div class="uas-sig-name">${escapeHtml(spec.preparedBy || `${sig.displayName} (${sig.titleAr})`)}</div>
          </div>
          <div class="uas-sig-box">
            <div class="uas-sig-title">راجعه / ${isolateBdi("Reviewed By")}</div>
            <div class="uas-sig-name">${escapeHtml(spec.reviewedBy || "التوقيع / Signature")}</div>
          </div>
          <div class="uas-sig-box">
            <div class="uas-sig-title">اعتمده / ${isolateBdi("Approved By")}</div>
            <div class="uas-sig-name">${escapeHtml(spec.approvedBy || "المدير المالي / Finance Manager")}</div>
          </div>
        </div>

        <div class="uas-export-issuer" dir="rtl" data-testid="uas-export-signature-block">
          <span dir="rtl">مُصدِر المستند / ${isolateLtr("Exported By")}: <strong>${escapeHtml(sig.displayName)}</strong> <bdi dir="ltr">(${escapeHtml(sig.username)})</bdi></span>
          <span dir="rtl">الصفة / ${isolateLtr("Title")}: <strong>${escapeHtml(sig.titleAr)}</strong> — ${isolateLtr(sig.titleEn)}</span>
          <span dir="rtl">مساحة العمل / ${isolateLtr("Workspace")}: <strong>${escapeHtml(sig.tenantName)}</strong> <bdi dir="ltr">(${escapeHtml(sig.tenantSlug)})</bdi></span>
          ${formatRtlLabelValue("تاريخ التصدير", sig.exportedAtDisplay)}
        </div>

        ${lh.documentFooterNoteAr || lh.documentFooterNoteEn
      ? `<div class="uas-doc-footer-note" data-testid="document-footer-note">
                ${lh.documentFooterNoteAr ? `<div>${formatRtlTextWithBalancedCodes(lh.documentFooterNoteAr)}</div>` : ""}
                ${lh.documentFooterNoteEn ? `<div dir="ltr">${escapeHtml(lh.documentFooterNoteEn)}</div>` : ""}
              </div>`
      : ""
    }

        <div class="uas-audit-strip" dir="rtl">
          <span dir="rtl">طُبع بواسطة: <strong>${formatRtlTextWithBalancedCodes(printedBy)}</strong> • ${escapeHtml(sig.titleAr)} • ${formatRtlLabelValue("تاريخ الطباعة", printedAt)}</span>
          <span class="uas-page-num">صفحة ${isolateBdi("1")} من ${isolateBdi("1")}</span>
          <span class="uas-powered-badge">
            <span class="uas-powered-dot"></span>
            ${lh.whiteLabelEnabled || lh.isCustomTenantBrand
      ? `<span>${escapeHtml(lh.companyNameAr)}${lh.tenantUrl
        ? ` • ${isolateBdi(lh.tenantUrl)}`
        : lh.companyNameEn
          ? ` • ${isolateBdi(lh.companyNameEn)}`
          : ""
      }</span>`
      : `<span>${isolateBdi("Powered by UAS")} • النظام المحاسبي الموحد</span>`
    }
          </span>
        </div>
      </footer>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Builds a clean, filesystem-safe, tenant- and date-stamped PDF / print job filename.
 */
export function buildUasPrintJobTitle(spec: UasPrintDocumentSpec): string {
  const wl = Boolean(spec.letterhead?.whiteLabelEnabled ?? activePrintProfile?.whiteLabelEnabled);
  const rawSlug = String(spec.letterhead?.tenantSlug || "").trim();
  const shortMark = String(
    spec.letterhead?.brandShortMark || activePrintProfile?.brandShortMark || ""
  ).trim();
  const fallbackSlug = wl ? shortMark || "doc" : "uas";
  const chosenPrefix =
    wl && (!rawSlug || rawSlug === "default")
      ? shortMark || rawSlug || "doc"
      : rawSlug || fallbackSlug;
  const slugPart =
    chosenPrefix
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallbackSlug;
  const datePart = /^\d{4}-\d{2}-\d{2}/.test(spec.documentDate || "")
    ? String(spec.documentDate).slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const titlePart = String(spec.titleEn || spec.titleAr || "Document")
    .replace(/[^\w\u0600-\u06FF-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const docPart = String(spec.documentNumber || "DOC")
    .replace(/[^\w-]+/g, "-")
    .slice(0, 24);
  return `${slugPart}-${titlePart}-${docPart}-${datePart}`.slice(0, 96);
}

const clientLogoDataUriCache = new Map<string, string>();

/**
 * Inlines a tenant logo URL as a `data:image/...;base64,...` URI before rendering
 * into an isolated print iframe or downloadable HTML snapshot so the logo is
 * guaranteed to render instantaneously without network/auth race conditions.
 */
async function resolveClientInlineLogoUrl(logoUrl?: string | null): Promise<string | null> {
  const clean = String(logoUrl || "").trim();
  if (!clean) return null;
  if (clean.startsWith("data:image/")) return clean;
  if (typeof window === "undefined" || typeof fetch === "undefined") return clean;
  const cached = clientLogoDataUriCache.get(clean);
  if (cached) return cached;
  try {
    const res = await fetch(clean, { credentials: "same-origin", cache: "no-cache" });
    if (!res.ok) return clean;
    const blob = await res.blob();
    if (!blob.type.startsWith("image/") || blob.size === 0) return clean;
    const dataUri = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ""));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    if (dataUri.startsWith("data:image/")) {
      clientLogoDataUriCache.set(clean, dataUri);
      return dataUri;
    }
    return clean;
  } catch {
    return clean;
  }
}

async function prepareSpecWithEmbeddedLogo(spec: UasPrintDocumentSpec): Promise<UasPrintDocumentSpec> {
  const fallbackLh = resolveLetterheadFromProfile(activePrintProfile);
  const rawLogo = spec.letterhead?.logoUrl ?? fallbackLh.logoUrl ?? null;
  if (!rawLogo || rawLogo.startsWith("data:image/")) return spec;
  const embedded = await resolveClientInlineLogoUrl(rawLogo);
  if (!embedded || embedded === rawLogo) return spec;
  return {
    ...spec,
    letterhead: {
      ...(spec.letterhead || fallbackLh),
      logoUrl: embedded,
    },
  };
}

/**
 * Downloads a standalone Arabic RTL light-mode printable HTML snapshot (for archive or Save-as-PDF
 * in browsers/devices where popups or native spoolers need a fallback).
 */
export async function downloadUasDocumentHtml(
  spec: UasPrintDocumentSpec
): Promise<{ ok: boolean; filename: string }> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { ok: false, filename: "" };
  }
  const enrichedSpec = await prepareSpecWithEmbeddedLogo(spec);
  const html = buildUasPrintHtml(enrichedSpec);
  const filename = `${buildUasPrintJobTitle(enrichedSpec)}.html`;
  try {
    const blob = new Blob(["\ufeff", html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1000);
    return { ok: true, filename };
  } catch {
    return { ok: false, filename };
  }
}

/**
 * Dispatches the clean light-mode document to the native print / Save-as-PDF spooler
 * across Windows Desktop (UAS.exe), Web (qat.world), and Android APK (Capacitor).
 */
export async function printUasDocument(spec: UasPrintDocumentSpec): Promise<{ ok: boolean; method: string; jobTitle?: string }> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { ok: false, method: "ssr_noop" };
  }

  const enrichedSpec = await prepareSpecWithEmbeddedLogo(spec);
  const html = buildUasPrintHtml(enrichedSpec);
  const jobTitle = buildUasPrintJobTitle(enrichedSpec);

  // Android Capacitor APK: inject an isolated light-mode print portal so Android PrintManager
  // captures ONLY the pure light-mode accounting document (never dark UI or AI Copilot).
  if (isCapacitorNative()) {
    const portalId = "uas-clean-print-portal";
    const styleId = "uas-clean-print-portal-style";
    document.getElementById(portalId)?.remove();
    document.getElementById(styleId)?.remove();

    const styleEl = document.createElement("style");
    styleEl.id = styleId;
    styleEl.textContent = `
      @media screen { #${portalId} { display: none !important; } }
      @media print {
        body > *:not(#${portalId}) { display: none !important; }
        html, body { background: #FFFFFF !important; color: #0F172A !important; }
        #${portalId} { display: block !important; background: #FFFFFF !important; }
      }
    `;
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const headStyleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    const portal = document.createElement("div");
    portal.id = portalId;
    portal.innerHTML = `${headStyleMatch ? `<style>${headStyleMatch[1]}</style>` : ""}${bodyMatch ? bodyMatch[1] : html}`;
    document.head.appendChild(styleEl);
    document.body.appendChild(portal);

    const res = await triggerNativePrint({ title: jobTitle });
    // Avoid brittle 2.5s Android race: clean up on afterprint/visibilitychange or 15s fallback
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener("afterprint", cleanup);
      document.removeEventListener("visibilitychange", onVis);
      document.getElementById(portalId)?.remove();
      document.getElementById(styleId)?.remove();
    };
    const onVis = () => {
      if (document.visibilityState === "visible") {
        setTimeout(cleanup, 1000);
      }
    };
    window.addEventListener("afterprint", cleanup, { once: true });
    document.addEventListener("visibilitychange", onVis);
    setTimeout(cleanup, 15_000);
    return { ok: res.ok, method: res.method };
  }

  // Windows Desktop (UAS.exe) & Web (trading-ye.online): isolated hidden iframe print
  return new Promise((resolve) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.position = "fixed";
    iframe.style.right = "-9999px";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);

    const win = iframe.contentWindow;
    const doc = iframe.contentDocument || win?.document;
    if (!win || !doc) {
      iframe.remove();
      resolve({ ok: false, method: "iframe_unavailable" });
      return;
    }

    doc.open();
    doc.write(html);
    doc.close();

    const prevTitle = document.title;
    document.title = jobTitle;

    const cleanup = () => {
      document.title = prevTitle;
      setTimeout(() => iframe.remove(), 600);
    };

    setTimeout(() => {
      try {
        win.focus();
        win.print();
        cleanup();
        resolve({ ok: true, method: "isolated_iframe_print" });
      } catch {
        cleanup();
        resolve({ ok: false, method: "isolated_iframe_error" });
      }
    }, 180);
  });
}

export const printDocument = printUasDocument;
