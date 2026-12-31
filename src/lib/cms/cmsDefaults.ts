import {
  PLATFORM_TENANT_SLUG,
  type CmsLandingSectionDto,
  type CmsPolicyPageDto,
  type PlatformMasterSettingsDto,
} from "./cmsTypes";

export const DEFAULT_MASTER_SETTINGS: PlatformMasterSettingsDto = {
  id: "default",
  platformNameAr: "منصة تجارة الجملة والتجزئة الموحدة",
  platformNameEn: "UAS | Trading Online",
  taglineAr: "تجارة الجملة والتجزئة • المستودعات والفروع • بوابات العملاء والمحاسبة",
  taglineEn: "Wholesale & Partial Trading • Warehouses & Branches • Client Portals & ERP",
  logoLightUrl: null,
  logoDarkUrl: null,
  faviconUrl: null,
  loginBannerUrl: null,
  primaryColor: "#059669",
  secondaryColor: "#0f172a",
  accentColor: "#0284c7",
  defaultTheme: "emerald",
  supportEmail: "support@trading-ye.online",
  supportPhone: "",
  supportWhatsApp: "",
  footerLocationAr: "الجمهورية اليمنية - صنعاء",
  footerLocationEn: "Sana'a, Republic of Yemen",
  footerCopyrightAr: "© 2026 منصة تجارة الجملة والتجزئة الموحدة. جميع الحقوق محفوظة.",
  footerCopyrightEn: "© 2026 UAS Trading Online. All rights reserved.",
  legalTermsUrl: "/terms",
  privacyPolicyUrl: "/privacy",
  enableSovereigntyBadge: true,
  sovereigntyBadgeTitleAr: "سياسة سيادة البيانات وأمن البنية التحتية",
  sovereigntyBadgeTitleEn: "Data Sovereignty & Infrastructure Security",
  sovereigntyBadgeTextAr:
    "تُحفظ بيانات المنشآت والدفاتر المحاسبية ضمن بيئات معزولة مع تشفير النقل والتخزين وسجلات تدقيق كاملة.",
  sovereigntyBadgeTextEn:
    "Tenant accounting ledgers and operational records remain strictly isolated with encrypted storage and full audit trails.",
  emailRecoveryEnabled: true,
  smsRecoveryEnabled: true,
  emailHeaderHtml: "",
  emailFooterHtml: "",
  emailFromNameAr: "منصة تجارة الجملة والتجزئة الموحدة",
  emailFromNameEn: "UAS | Trading Online",
  dataResidencyRegion: "YE-SANAA",
  auditRetentionDays: 365,
  enforceTenantIsolation: true,
  allowTenantCustomDomains: true,
  metadata: {},
  updatedBy: null,
  updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
};

export const DEFAULT_LANDING_SECTIONS: CmsLandingSectionDto[] = [
  {
    id: "sec-hero-ar",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "hero",
    locale: "ar",
    title: "المنصة المتكاملة لتجارة الجملة والتجزئة وإدارة المستودعات وبوابات العملاء",
    subtitle:
      "كتالوج أصناف متعدد الوحدات (جملة ومجزأ)، إدارة الفروع والمستودعات ورحلات التوصيل، بوابة عملاء ذاتية لطلبات الشراء وكشوف الحساب، ومحاسبة قيد مزدوج لحظية.",
    content: {
      badge: "منصة تجارة الجملة والتجزئة وإدارة المستودعات | UAS Trading",
      ctaPrimaryLabel: "تصفح السوق التجاري",
      ctaPrimaryUrl: "https://market.trading-ye.online",
      ctaSecondaryLabel: "بوابة العملاء",
      ctaSecondaryUrl: "/client/portal",
    },
    sortOrder: 1,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-hero-en",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "hero",
    locale: "en",
    title: "Unified Platform for Wholesale & Partial Goods Trading, Warehouses & Client Portals",
    subtitle:
      "Multi-unit bulk & partial catalog, multi-warehouse & branch fulfillment, dispatch & POD tracking, self-service client portals, and real-time double-entry accounting.",
    content: {
      badge: "Wholesale & Partial Goods Trading Platform | UAS ERP",
      ctaPrimaryLabel: "Browse Marketplace",
      ctaPrimaryUrl: "https://market.trading-ye.online",
      ctaSecondaryLabel: "Client Portal",
      ctaSecondaryUrl: "/client/portal",
    },
    sortOrder: 1,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-features-ar",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "features",
    locale: "ar",
    title: "مزايا مصممة لتجارة الجملة والتجزئة",
    subtitle: "تحكم كامل بالمستودعات والمحاسبة وبوابات العملاء ضمن بيئة معزولة وآمنة.",
    content: {
      items: [
        {
          title: "محاسبة قيد مزدوج لحظية",
          description: "شجرة حسابات هرمية، مراكز تكلفة، قيود تلقائية وتقارير مالية جاهزة للتدقيق.",
        },
        {
          title: "كتالوج متعدد الوحدات",
          description: "إدارة أسعار الجملة والمجزأ والمخزون عبر الفروع والمستودعات بدقة.",
        },
        {
          title: "بوابة عملاء ذاتية",
          description: "متابعة الطلبات، كشوف الحساب، وسندات السداد مع التحقق الإلكتروني.",
        },
      ],
    },
    sortOrder: 2,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-features-en",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "features",
    locale: "en",
    title: "Built for Wholesale & Retail Operations",
    subtitle: "Unified inventory, double-entry accounting, and client portals in an isolated workspace.",
    content: {
      items: [
        {
          title: "Real-Time Double-Entry GL",
          description: "Hierarchical chart of accounts, cost centers, automated postings, and audit-ready reports.",
        },
        {
          title: "Multi-Unit Catalog",
          description: "Manage bulk and partial pricing and stock balances across branches and warehouses.",
        },
        {
          title: "Self-Service Client Portal",
          description: "Order tracking, account statements, and digital payment confirmations.",
        },
      ],
    },
    sortOrder: 2,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-metrics-ar",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "metrics",
    locale: "ar",
    title: "مؤشرات الثقة والموثوقية",
    subtitle: "معايير هندسية لضمان دقة الحسابات وعزل بيانات كل منشأة.",
    content: {
      items: [
        { label: "عزل المنشآت", value: "Schema / DB" },
        { label: "توازن القيد المزدوج", value: "Σ DR = Σ CR" },
        { label: "التكامل", value: "Web • Android • Desktop" },
      ],
    },
    sortOrder: 3,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-metrics-en",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "metrics",
    locale: "en",
    title: "Reliability & Governance Metrics",
    subtitle: "Engineered for ledger integrity and strict tenant isolation.",
    content: {
      items: [
        { label: "Tenant Isolation", value: "Schema / DB" },
        { label: "Ledger Integrity", value: "Σ DR = Σ CR" },
        { label: "Availability", value: "Web • Android • Desktop" },
      ],
    },
    sortOrder: 3,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-faq-ar",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "faq",
    locale: "ar",
    title: "الأسئلة الشائعة",
    subtitle: "أبرز الإجابات حول التشغيل، العزل، والأمان.",
    content: {
      items: [
        {
          question: "هل بيانات كل منشأة معزولة عن المنشآت الأخرى؟",
          answer: "نعم، تُفصل بيانات كل منشأة ضمن نطاق/مخطط مستقل مع تحقق صارم من الصلاحيات.",
        },
        {
          question: "هل يدعم النظام تعدد العملات والفروع؟",
          answer: "نعم، يدعم تعدد العملات وأسعار الصرف ومراكز التكلفة والفروع والمستودعات.",
        },
      ],
    },
    sortOrder: 4,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-faq-en",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "faq",
    locale: "en",
    title: "Frequently Asked Questions",
    subtitle: "Key answers on operations, isolation, and security.",
    content: {
      items: [
        {
          question: "Is each tenant workspace strictly isolated?",
          answer: "Yes. Every tenant operates in an isolated schema or database scope with strict RBAC checks.",
        },
        {
          question: "Does the platform support multi-currency and branches?",
          answer: "Yes. Multi-currency ledgers, exchange rates, cost centers, branches, and warehouses are built in.",
        },
      ],
    },
    sortOrder: 4,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-footer-ar",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "footer",
    locale: "ar",
    title: "منصة تجارة الجملة والتجزئة الموحدة",
    subtitle: "الشفافية المحاسبية والأمان التشغيلي في منصة واحدة.",
    content: {
      links: [
        { label: "سياسة الخصوصية", url: "/privacy" },
        { label: "شروط الاستخدام", url: "/terms" },
      ],
    },
    sortOrder: 5,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "sec-footer-en",
    tenantSlug: PLATFORM_TENANT_SLUG,
    sectionKey: "footer",
    locale: "en",
    title: "UAS | Trading Online",
    subtitle: "Audit-ready accounting and operational security in one unified platform.",
    content: {
      links: [
        { label: "Privacy Policy", url: "/privacy" },
        { label: "Terms of Service", url: "/terms" },
      ],
    },
    sortOrder: 5,
    isVisible: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
];

export const DEFAULT_POLICY_PAGES: CmsPolicyPageDto[] = [
  {
    id: "pol-privacy-default",
    tenantSlug: PLATFORM_TENANT_SLUG,
    slug: "privacy",
    titleAr: "سياسة الخصوصية وحماية البيانات",
    titleEn: "Privacy Policy & Data Protection",
    summaryAr:
      "توضح هذه السياسة كيفية جمع واستخدام وحماية بيانات المنشآت والمستخدمين والعملاء داخل منصة تجارة الجملة والتجزئة الموحدة.",
    summaryEn:
      "This policy explains how tenant, user, and customer data is collected, processed, protected, and retained inside UAS Trading Online.",
    sections: [
      {
        headingAr: "نطاق السياسة والبيانات المجموعة",
        headingEn: "Scope & Information Collected",
        paragraphsAr: [
          "نجمع فقط البيانات التشغيلية والمحاسبية الضرورية لإنشاء حساب المنشأة وإدارة الفروع والمستودعات وبوابات العملاء والامتثال لسجلات التدقيق.",
        ],
        paragraphsEn: [
          "We collect only the operational, identity, and accounting data necessary to provision workspaces, manage warehouses and client portals, and maintain audit trails.",
        ],
        bulletsAr: [
          "بيانات الحساب والمنشأة: الاسم التجاري، البريد الإلكتروني، رقم التواصل، والرقم الضريبي أو السجل التجاري عند الحاجة.",
          "البيانات التشغيلية: الأصناف، الفواتير، القيود المحاسبية، سندات القبض والصرف، والمرفقات المعتمدة.",
          "سجلات الأمان والتدقيق: عنوان IP، توقيت الدخول، وأحداث التعديل على الإعدادات والعمليات الحساسة.",
        ],
        bulletsEn: [
          "Account & enterprise details: legal name, contact email/phone, and optional tax or commercial registration identifiers.",
          "Operational records: catalog items, invoices, journal entries, payment vouchers, and verified attachments.",
          "Security & audit logs: IP address, authentication events, and immutable modification logs for sensitive settings.",
        ],
      },
      {
        headingAr: "عزل البيانات وحمايتها",
        headingEn: "Tenant Isolation & Security Controls",
        paragraphsAr: [
          "تُعزل بيانات كل منشأة منطقياً وتنظيمياً لمنع أي وصول غير مصرح به عبر المنشآت، وتُطبَّق ضوابط صلاحيات صارمة (RBAC) وتشفير للاتصال.",
        ],
        paragraphsEn: [
          "Each tenant workspace is strictly isolated to prevent cross-tenant access. Role-Based Access Control (RBAC), encrypted transport, and strict upload validation protect all stored assets.",
        ],
        bulletsAr: [
          "يُمنع رفع ملفات SVG القابلة للتنفيذ؛ ويقتصر رفع الصور على صيغ PNG وJPEG وWebP وICO بعد التحقق الثنائي من نوع الملف.",
          "تُسجَّل تعديلات الهوية والإعدادات الرئيسية وسياسات المنصة في سجل تدقيق إداري.",
        ],
        bulletsEn: [
          "Executable SVG uploads are blocked; uploaded brand assets are strictly validated by binary magic bytes (PNG, JPEG, WebP, ICO).",
          "All master settings, branding, and policy updates are recorded in administrative audit logs.",
        ],
      },
      {
        headingAr: "حقوق المستخدمين والاحتفاظ بالبيانات",
        headingEn: "Data Rights & Retention",
        paragraphsAr: [
          "يمكن لإدارة كل منشأة تصدير بياناتها أو طلب تحديثها أو تصحيحها، وتُحتفظ بالسجلات المالية وفق المتطلبات المحاسبية والقانونية المعمول بها.",
        ],
        paragraphsEn: [
          "Authorized tenant administrators may export, correct, or request deletion of eligible account records, while financial ledgers are retained according to applicable accounting and statutory rules.",
        ],
        bulletsAr: [],
        bulletsEn: [],
      },
    ],
    version: "1.0",
    effectiveDate: "2026-01-01",
    isPublished: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
  {
    id: "pol-terms-default",
    tenantSlug: PLATFORM_TENANT_SLUG,
    slug: "terms",
    titleAr: "شروط الاستخدام والخدمة",
    titleEn: "Terms of Service",
    summaryAr:
      "تحكم هذه الشروط استخدام منصة تجارة الجملة والتجزئة الموحدة وخدمات الفروع والمستودعات وبوابات العملاء.",
    summaryEn:
      "These terms govern access to and use of the UAS Trading Online ERP platform, warehouses, and client portal services.",
    sections: [
      {
        headingAr: "القبول ونطاق الترخيص",
        headingEn: "Acceptance & License Scope",
        paragraphsAr: [
          "باستخدامك للمنصة أو إنشاء مساحة عمل لمنشأتك، فإنك توافق على الالتزام بهذه الشروط وباقة الاشتراك وحدود المقاعد المفعّلة.",
        ],
        paragraphsEn: [
          "By accessing the platform or provisioning a tenant workspace, you agree to these terms, your active subscription tier, and configured seat quotas.",
        ],
        bulletsAr: [
          "يقتصر استخدام الحساب على الموظفين والعملاء المصرح لهم داخل المنشأة.",
          "تحتفظ كل منشأة بملكية كاملة لبياناتها التجارية والمحاسبية.",
        ],
        bulletsEn: [
          "Access is limited to authorized personnel and verified customers within your organization.",
          "Each organization retains full ownership of its commercial and accounting records.",
        ],
      },
      {
        headingAr: "الاستخدام المقبول وأمن الحسابات",
        headingEn: "Acceptable Use & Account Security",
        paragraphsAr: [
          "يلتزم المستخدمون بحماية بيانات الدخول وعدم محاولة تجاوز ضوابط الصلاحيات أو رفع محتوى ضار أو استغلال نقاط النهاية البرمجية.",
        ],
        paragraphsEn: [
          "Users must safeguard credentials and must not attempt to bypass authorization controls, upload malicious payloads, or abuse public API endpoints.",
        ],
        bulletsAr: [
          "تُطبَّق حدود معدل الطلبات (Rate Limiting) لحماية استقرار الخدمة.",
          "تخضع الملفات المرفوعة للتحقق الصارم من الصيغة والحجم.",
        ],
        bulletsEn: [
          "Rate limiting is enforced to protect service stability and availability.",
          "All uploaded media files are subject to strict format and size validation.",
        ],
      },
      {
        headingAr: "توافر الخدمة والتحديثات",
        headingEn: "Availability & Updates",
        paragraphsAr: [
          "نسعى لتوفير الخدمة على مدار الساعة مع إشعارات مسبقة لأعمال الصيانة المجدولة عبر تنبيهات النظام. قد تُحدَّث هذه الشروط عند الحاجة مع تحديث رقم الإصدار وتاريخ السريان.",
        ],
        paragraphsEn: [
          "We strive for continuous availability and communicate scheduled maintenance via system broadcast banners. These terms may be updated periodically with revised version numbers and effective dates.",
        ],
        bulletsAr: [],
        bulletsEn: [],
      },
    ],
    version: "1.0",
    effectiveDate: "2026-01-01",
    isPublished: true,
    updatedBy: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
  },
];
