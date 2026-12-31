import type { ErpGroupId, UasEnterpriseProfile } from "@/types/uas";
import type { GranularActionPermissions } from "@/lib/permissions";

export interface SystemConfirmState {
  title: string;
  description: string;
  tone: "danger" | "warning" | "primary";
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}

export const buildErpDomains = (): { id: ErpGroupId; labelAr: string; labelEn: string; descAr: string }[] => [
  {
    id: "public",
    labelAr: "البوابة العامة والمؤشرات",
    labelEn: "Public Portal & KPIs",
    descAr: "لوحة المعلومات العامة وصفحة الترحيب",
  },
  {
    id: "projects",
    labelAr: "المشاريع والفروع والدورات",
    labelEn: "Projects, Branches & Cycles",
    descAr: "المشاريع والفروع والدورات التشغيلية والمشاريع الفرعية",
  },
  {
    id: "commercial",
    labelAr: "المشتريات والمبيعات والمخزون",
    labelEn: "Commercial & Supply Chain",
    descAr: "المشتريات، المبيعات المتعددة، العملاء، والمخازن",
  },
  {
    id: "operations",
    labelAr: "المصروفات التشغيلية والعمالة",
    labelEn: "Operations & Labor",
    descAr: "مصاريف التشغيل والمحروقات وأجور العمالة",
  },
  {
    id: "finance",
    labelAr: "الخزينة والأستاذ العام والحسابات",
    labelEn: "Finance & General Ledger",
    descAr: "الصناديق والبنوك، شجرة الحسابات الستة، والقيود",
  },
  {
    id: "intelligence",
    labelAr: "التقارير وسجل التدقيق",
    labelEn: "Intelligence & Audit",
    descAr: "القوائم المالية التحليلية وسجل التدقيق المؤسسي",
  },
  {
    id: "admin",
    labelAr: "إدارة النظام والمستخدمين",
    labelEn: "System Admin & Users",
    descAr: "إعدادات النظام، الهوية المؤسسية، والتحكم بالصلاحيات",
  },
];

export const buildActionPermDefinitions = (): {
  key: keyof GranularActionPermissions;
  labelAr: string;
  labelEn: string;
  descAr: string;
}[] => [
    {
      key: "canCreate",
      labelAr: "إنشاء القيود والمعاملات",
      labelEn: "Create Transactions",
      descAr: "إدخال فواتير وسندات ومصروفات جديدة",
    },
    {
      key: "canEdit",
      labelAr: "تعديل المعاملات غير المقفلة",
      labelEn: "Edit Transactions",
      descAr: "تعديل القيود والفواتير المفتوحة قبل اعتمادها",
    },
    {
      key: "canEditDate",
      labelAr: "تعديل التواريخ بأثر رجعي",
      labelEn: "Edit Transaction Dates",
      descAr: "تغيير تاريخ المعاملات وسندات الصرف والقبض",
    },
    {
      key: "canDeleteVoid",
      labelAr: "حذف وإلغاء القيود",
      labelEn: "Delete / Void Vouchers",
      descAr: "إلغاء أو حذف المعاملات والسندات المفتوحة",
    },
    {
      key: "canApprove",
      labelAr: "الاعتماد المالي والتشغيلي",
      labelEn: "Financial Approval",
      descAr: "اعتماد أوامر الشراء وفواتير الموردين والرواتب",
    },
    {
      key: "canPostLedger",
      labelAr: "الترحيل للأستاذ العام (GL)",
      labelEn: "Post to General Ledger",
      descAr: "ترحيل السندات المعتمدة ودفتر اليومية",
    },
    {
      key: "canLockPeriod",
      labelAr: "إقفال الفترات والدورات",
      labelEn: "Lock Periods & Cycles",
      descAr: "تجميد الفترات المحاسبية وإقفال الدورات",
    },
    {
      key: "canManageTreasury",
      labelAr: "إدارة الخزينة والتحويلات",
      labelEn: "Manage Treasury",
      descAr: "تحويل الأموال بين الصناديق والحسابات البنكية",
    },
    {
      key: "canManageLandingCms",
      labelAr: "إدارة الهوية والصفحة العامة",
      labelEn: "Manage CMS & Branding",
      descAr: "تخصيص الشعار ومحتوى البوابة العامة",
    },
    {
      key: "canManageUsers",
      labelAr: "إدارة المستخدمين والأمان",
      labelEn: "Manage Users & Security",
      descAr: "إضافة المستخدمين، ضبط الصلاحيات، وإعادة تعيين كلمات المرور",
    },
    {
      key: "canCloseFiscalYear",
      labelAr: "إقفال السنة المالية وترحيل الأرصدة",
      labelEn: "Close Fiscal Year & Rollover",
      descAr: "صلاحية ترحيل أرباح العام وإقفال السنة المحاسبية المنتهية",
    },
    {
      key: "canFxRevalue",
      labelAr: "إعادة تقييم فروق العملات",
      labelEn: "Foreign Currency Revaluation",
      descAr: "احتساب وترحيل قيود فروق تقييم العملات الأجنبية غير المحققة",
    },
    {
      key: "canDecideApprovals",
      labelAr: "اتخاذ قرارات الاعتماد",
      labelEn: "Decide Approval Requests",
      descAr: "اعتماد أو رفض المعاملات المالية وأوامر الصرف والشراء",
    },
    {
      key: "canConfigureApprovals",
      labelAr: "تهيئة مسارات وقواعد الاعتماد",
      labelEn: "Configure Approval Rules",
      descAr: "تحديد السقوف المالية وشروط طلب الاعتماد المسبق",
    },
    {
      key: "canManageAllDrafts",
      labelAr: "إدارة كافة مسودات العمل",
      labelEn: "Manage All Workspace Drafts",
      descAr: "الاطلاع على مسودات العمل المشتركة والخاصة وحذفها وترقيتها",
    },
    {
      key: "canCustomUom",
      labelAr: "إضافة وحدات قياس مخصصة",
      labelEn: "Create Custom Units of Measure",
      descAr: "إدخال وحدات قياس ومعاملات تحويل ديناميكية مخصصة",
    },
    {
      key: "canArchiveDeleteRecords",
      labelAr: "أرشفة وحذف السجلات الأساسية",
      labelEn: "Archive / Safe-Delete Master Records",
      descAr: "أرشفة أو حذف العملاء والموردين والعمال والأصناف والمراكز",
    },
    {
      key: "canExecuteGateway",
      labelAr: "تنفيذ التحويلات البنكية والمحافظ",
      labelEn: "Execute Bank & E-Wallet Gateway Payouts",
      descAr: "صلاحية إرسال مبالغ الدفعات إلكترونياً للبنوك والمحافظ الرقمية",
    },
  ];


export const DEFAULT_PROFILE_DRAFT: Partial<UasEnterpriseProfile> = {
  legalNameAr: "اسم المنشأة",
  legalNameEn: "Enterprise Name",
  brandColor: "#059669",
  faviconUrl: "",
  taglineAr: "",
  taglineEn: "",
  showUasLogo: true,
  uasLogoStyle: "official-brand",
  uasLogoCustomUrl: "",
  showEnterpriseLogo: false,
  enterpriseLogoStyle: "agri-leaf",
  enterpriseLogoCustomUrl: "",
  heroBadgeAr: "النظام المحاسبي الموحد • معيار 5 مستويات GL",
  heroBadgeEn: "Enterprise Unified Accounting System • 5-Tier Double-Entry GL",
  heroTitleAr: "إدارة مالية ومحاسبية متكاملة للمشاريع وسلاسل الإمداد",
  heroTitleEn: "Unified Double-Entry ERP for Projects, Treasury & Supply Chains",
  heroSubtitleAr:
    "تكامل تام بين المشتريات، المبيعات، الخزينة متعددة العملات، والأستاذ العام بتدقيق لحظي.",
  heroSubtitleEn:
    "End-to-end integration across procurement, sales, multi-currency treasury, and automated double-entry GL.",
  aboutMissionAr:
    "منصة محاسبية مؤسسية مصممة لإدارة دورات الإنتاج والمشاريع الاستثمارية بشفافية مالية ورقابة مزدوجة.",
  aboutMissionEn:
    "Enterprise ERP built for production cycles and capital projects with strict auditability.",
  ctaPrimaryTextAr: "دخول لوحة التحكم ERP",
  ctaPrimaryTextEn: "Launch ERP Workspace",
  contactPhone: "",
  contactWhatsApp: "",
  contactAddress: "",
  showPublicMetrics: true,
  showPublicVerify: true,
};

