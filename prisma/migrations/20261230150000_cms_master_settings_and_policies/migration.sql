-- Phase 2 CMS & Master Settings: PlatformMasterSettings, CmsLandingSection, CmsPolicyPage, SystemBroadcast
-- Purely additive and idempotent across public and any existing tenant_* schemas.

CREATE TABLE IF NOT EXISTS "PlatformMasterSettings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "platformNameAr" TEXT NOT NULL DEFAULT 'منصة تجارة الجملة والتجزئة الموحدة',
  "platformNameEn" TEXT NOT NULL DEFAULT 'UAS | Trading Online',
  "taglineAr" TEXT NOT NULL DEFAULT 'تجارة الجملة والتجزئة • المستودعات والفروع • بوابات العملاء والمحاسبة',
  "taglineEn" TEXT NOT NULL DEFAULT 'Wholesale & Partial Trading • Warehouses & Branches • Client Portals & ERP',
  "logoLightUrl" TEXT,
  "logoDarkUrl" TEXT,
  "faviconUrl" TEXT,
  "loginBannerUrl" TEXT,
  "primaryColor" TEXT NOT NULL DEFAULT '#059669',
  "secondaryColor" TEXT NOT NULL DEFAULT '#0f172a',
  "accentColor" TEXT NOT NULL DEFAULT '#0284c7',
  "defaultTheme" TEXT NOT NULL DEFAULT 'emerald',
  "supportEmail" TEXT NOT NULL DEFAULT 'support@trading-ye.online',
  "supportPhone" TEXT NOT NULL DEFAULT '',
  "supportWhatsApp" TEXT NOT NULL DEFAULT '',
  "footerLocationAr" TEXT NOT NULL DEFAULT 'الجمهورية اليمنية - صنعاء',
  "footerLocationEn" TEXT NOT NULL DEFAULT 'Sana''a, Republic of Yemen',
  "footerCopyrightAr" TEXT NOT NULL DEFAULT '© 2026 منصة تجارة الجملة والتجزئة الموحدة. جميع الحقوق محفوظة.',
  "footerCopyrightEn" TEXT NOT NULL DEFAULT '© 2026 UAS Trading Online. All rights reserved.',
  "legalTermsUrl" TEXT NOT NULL DEFAULT '/terms',
  "privacyPolicyUrl" TEXT NOT NULL DEFAULT '/privacy',
  "enableSovereigntyBadge" BOOLEAN NOT NULL DEFAULT true,
  "sovereigntyBadgeTitleAr" TEXT NOT NULL DEFAULT 'سياسة سيادة البيانات وأمن البنية التحتية',
  "sovereigntyBadgeTitleEn" TEXT NOT NULL DEFAULT 'Data Sovereignty & Infrastructure Security',
  "sovereigntyBadgeTextAr" TEXT NOT NULL DEFAULT 'تُحفظ بيانات المنشآت والدفاتر المحاسبية ضمن بيئات معزولة مع تشفير النقل والتخزين وسجلات تدقيق كاملة.',
  "sovereigntyBadgeTextEn" TEXT NOT NULL DEFAULT 'Tenant accounting ledgers and operational records remain strictly isolated with encrypted storage and full audit trails.',
  "metadataJson" TEXT NOT NULL DEFAULT '{}',
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformMasterSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CmsLandingSection" (
  "id" TEXT NOT NULL,
  "tenantSlug" TEXT NOT NULL DEFAULT '__platform__',
  "sectionKey" TEXT NOT NULL,
  "locale" TEXT NOT NULL DEFAULT 'ar',
  "title" TEXT NOT NULL DEFAULT '',
  "subtitle" TEXT NOT NULL DEFAULT '',
  "contentJson" TEXT NOT NULL DEFAULT '{}',
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isVisible" BOOLEAN NOT NULL DEFAULT true,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CmsLandingSection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CmsLandingSection_tenantSlug_sectionKey_locale_key"
  ON "CmsLandingSection"("tenantSlug", "sectionKey", "locale");
CREATE INDEX IF NOT EXISTS "CmsLandingSection_tenantSlug_isVisible_sortOrder_idx"
  ON "CmsLandingSection"("tenantSlug", "isVisible", "sortOrder");

CREATE TABLE IF NOT EXISTS "CmsPolicyPage" (
  "id" TEXT NOT NULL,
  "tenantSlug" TEXT NOT NULL DEFAULT '__platform__',
  "slug" TEXT NOT NULL,
  "titleAr" TEXT NOT NULL,
  "titleEn" TEXT NOT NULL,
  "summaryAr" TEXT NOT NULL DEFAULT '',
  "summaryEn" TEXT NOT NULL DEFAULT '',
  "sectionsJson" TEXT NOT NULL DEFAULT '[]',
  "version" TEXT NOT NULL DEFAULT '1.0',
  "effectiveDate" TEXT NOT NULL DEFAULT '2026-01-01',
  "isPublished" BOOLEAN NOT NULL DEFAULT true,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CmsPolicyPage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CmsPolicyPage_tenantSlug_slug_key"
  ON "CmsPolicyPage"("tenantSlug", "slug");
CREATE INDEX IF NOT EXISTS "CmsPolicyPage_tenantSlug_isPublished_idx"
  ON "CmsPolicyPage"("tenantSlug", "isPublished");

CREATE TABLE IF NOT EXISTS "SystemBroadcast" (
  "id" TEXT NOT NULL,
  "titleAr" TEXT NOT NULL,
  "titleEn" TEXT NOT NULL,
  "messageAr" TEXT NOT NULL,
  "messageEn" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'info',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3),
  "isDismissible" BOOLEAN NOT NULL DEFAULT true,
  "targetScope" TEXT NOT NULL DEFAULT 'all',
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SystemBroadcast_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SystemBroadcast_isActive_startsAt_idx"
  ON "SystemBroadcast"("isActive", "startsAt");

-- Seed default PlatformMasterSettings singleton
INSERT INTO "PlatformMasterSettings" ("id", "updatedAt")
VALUES ('default', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- Seed default bilingual Privacy Policy
INSERT INTO "CmsPolicyPage" (
  "id", "tenantSlug", "slug", "titleAr", "titleEn", "summaryAr", "summaryEn",
  "sectionsJson", "version", "effectiveDate", "isPublished", "createdAt", "updatedAt"
) VALUES (
  'pol-privacy-default',
  '__platform__',
  'privacy',
  'سياسة الخصوصية وحماية البيانات',
  'Privacy Policy & Data Protection',
  'توضح هذه السياسة كيفية جمع واستخدام وحماية بيانات المنشآت والمستخدمين والعملاء داخل منصة تجارة الجملة والتجزئة الموحدة.',
  'This policy explains how tenant, user, and customer data is collected, processed, protected, and retained inside UAS Trading Online.',
  '[{"headingAr":"نطاق السياسة والبيانات المجموعة","headingEn":"Scope & Information Collected","paragraphsAr":["نجمع فقط البيانات التشغيلية والمحاسبية الضرورية لإنشاء حساب المنشأة وإدارة الفروع والمستودعات وبوابات العملاء والامتثال لسجلات التدقيق."],"paragraphsEn":["We collect only the operational, identity, and accounting data necessary to provision workspaces, manage warehouses and client portals, and maintain audit trails."],"bulletsAr":["بيانات الحساب والمنشأة: الاسم التجاري، البريد الإلكتروني، رقم التواصل، والرقم الضريبي أو السجل التجاري عند الحاجة.","البيانات التشغيلية: الأصناف، الفواتير، القيود المحاسبية، سندات القبض والصرف، والمرفقات المعتمدة.","سجلات الأمان والتدقيق: عنوان IP، توقيت الدخول، وأحداث التعديل على الإعدادات والعمليات الحساسة."],"bulletsEn":["Account & enterprise details: legal name, contact email/phone, and optional tax or commercial registration identifiers.","Operational records: catalog items, invoices, journal entries, payment vouchers, and verified attachments.","Security & audit logs: IP address, authentication events, and immutable modification logs for sensitive settings."]},{"headingAr":"عزل البيانات وحمايتها","headingEn":"Tenant Isolation & Security Controls","paragraphsAr":["تُعزل بيانات كل منشأة منطقياً وتنظيمياً لمنع أي وصول غير مصرح به عبر المنشآت، وتُطبَّق ضوابط صلاحيات صارمة (RBAC) وتشفير للاتصال."],"paragraphsEn":["Each tenant workspace is strictly isolated to prevent cross-tenant access. Role-Based Access Control (RBAC), encrypted transport, and strict upload validation protect all stored assets."],"bulletsAr":["يُمنع رفع ملفات SVG القابلة للتنفيذ؛ ويقتصر رفع الصور على صيغ PNG وJPEG وWebP وICO بعد التحقق الثنائي من نوع الملف.","تُسجَّل تعديلات الهوية والإعدادات الرئيسية وسياسات المنصة في سجل تدقيق إداري."],"bulletsEn":["Executable SVG uploads are blocked; uploaded brand assets are strictly validated by binary magic bytes (PNG, JPEG, WebP, ICO).","All master settings, branding, and policy updates are recorded in administrative audit logs."]},{"headingAr":"حقوق المستخدمين والاحتفاظ بالبيانات","headingEn":"Data Rights & Retention","paragraphsAr":["يمكن لإدارة كل منشأة تصدير بياناتها أو طلب تحديثها أو تصحيحها، وتُحتفظ بالسجلات المالية وفق المتطلبات المحاسبية والقانونية المعمول بها."],"paragraphsEn":["Authorized tenant administrators may export, correct, or request deletion of eligible account records, while financial ledgers are retained according to applicable accounting and statutory rules."],"bulletsAr":[],"bulletsEn":[]}]',
  '1.0',
  '2026-01-01',
  true,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
) ON CONFLICT ("tenantSlug", "slug") DO NOTHING;

-- Seed default bilingual Terms of Service
INSERT INTO "CmsPolicyPage" (
  "id", "tenantSlug", "slug", "titleAr", "titleEn", "summaryAr", "summaryEn",
  "sectionsJson", "version", "effectiveDate", "isPublished", "createdAt", "updatedAt"
) VALUES (
  'pol-terms-default',
  '__platform__',
  'terms',
  'شروط الاستخدام والخدمة',
  'Terms of Service',
  'تحكم هذه الشروط استخدام منصة تجارة الجملة والتجزئة الموحدة وخدمات الفروع والمستودعات وبوابات العملاء.',
  'These terms govern access to and use of the UAS Trading Online ERP platform, warehouses, and client portal services.',
  '[{"headingAr":"القبول ونطاق الترخيص","headingEn":"Acceptance & License Scope","paragraphsAr":["باستخدامك للمنصة أو إنشاء مساحة عمل لمنشأتك، فإنك توافق على الالتزام بهذه الشروط وباقة الاشتراك وحدود المقاعد المفعّلة."],"paragraphsEn":["By accessing the platform or provisioning a tenant workspace, you agree to these terms, your active subscription tier, and configured seat quotas."],"bulletsAr":["يقتصر استخدام الحساب على الموظفين والعملاء المصرح لهم داخل المنشأة.","تحتفظ كل منشأة بملكية كاملة لبياناتها التجارية والمحاسبية."],"bulletsEn":["Access is limited to authorized personnel and verified customers within your organization.","Each organization retains full ownership of its commercial and accounting records."]},{"headingAr":"الاستخدام المقبول وأمن الحسابات","headingEn":"Acceptable Use & Account Security","paragraphsAr":["يلتزم المستخدمون بحماية بيانات الدخول وعدم محاولة تجاوز ضوابط الصلاحيات أو رفع محتوى ضار أو استغلال نقاط النهاية البرمجية."],"paragraphsEn":["Users must safeguard credentials and must not attempt to bypass authorization controls, upload malicious payloads, or abuse public API endpoints."],"bulletsAr":["تُطبَّق حدود معدل الطلبات (Rate Limiting) لحماية استقرار الخدمة.","تخضع الملفات المرفوعة للتحقق الصارم من الصيغة والحجم."],"bulletsEn":["Rate limiting is enforced to protect service stability and availability.","All uploaded media files are subject to strict format and size validation."]},{"headingAr":"توافر الخدمة والتحديثات","headingEn":"Availability & Updates","paragraphsAr":["نسعى لتوفير الخدمة على مدار الساعة مع إشعارات مسبقة لأعمال الصيانة المجدولة عبر تنبيهات النظام. قد تُحدَّث هذه الشروط عند الحاجة مع تحديث رقم الإصدار وتاريخ السريان."],"paragraphsEn":["We strive for continuous availability and communicate scheduled maintenance via system broadcast banners. These terms may be updated periodically with revised version numbers and effective dates."],"bulletsAr":[],"bulletsEn":[]}]',
  '1.0',
  '2026-01-01',
  true,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
) ON CONFLICT ("tenantSlug", "slug") DO NOTHING;

-- Sync additive tables into any existing schema-isolated tenant_* schemas
DO $$
DECLARE
  sch TEXT;
BEGIN
  FOR sch IN
    SELECT table_schema
    FROM information_schema.tables
    WHERE table_name = 'EnterpriseProfile'
      AND table_schema LIKE 'tenant_%'
  LOOP
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I."CmsLandingSection" (
        "id" TEXT NOT NULL,
        "tenantSlug" TEXT NOT NULL DEFAULT ''__platform__'',
        "sectionKey" TEXT NOT NULL,
        "locale" TEXT NOT NULL DEFAULT ''ar'',
        "title" TEXT NOT NULL DEFAULT '''',
        "subtitle" TEXT NOT NULL DEFAULT '''',
        "contentJson" TEXT NOT NULL DEFAULT ''{}'',
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "isVisible" BOOLEAN NOT NULL DEFAULT true,
        "updatedBy" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "CmsLandingSection_pkey" PRIMARY KEY ("id")
      )', sch
    );
    EXECUTE format(
      'CREATE UNIQUE INDEX IF NOT EXISTS "CmsLandingSection_tenantSlug_sectionKey_locale_key" ON %I."CmsLandingSection"("tenantSlug", "sectionKey", "locale")', sch
    );
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I."CmsPolicyPage" (
        "id" TEXT NOT NULL,
        "tenantSlug" TEXT NOT NULL DEFAULT ''__platform__'',
        "slug" TEXT NOT NULL,
        "titleAr" TEXT NOT NULL,
        "titleEn" TEXT NOT NULL,
        "summaryAr" TEXT NOT NULL DEFAULT '''',
        "summaryEn" TEXT NOT NULL DEFAULT '''',
        "sectionsJson" TEXT NOT NULL DEFAULT ''[]'',
        "version" TEXT NOT NULL DEFAULT ''1.0'',
        "effectiveDate" TEXT NOT NULL DEFAULT ''2026-01-01'',
        "isPublished" BOOLEAN NOT NULL DEFAULT true,
        "updatedBy" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "CmsPolicyPage_pkey" PRIMARY KEY ("id")
      )', sch
    );
    EXECUTE format(
      'CREATE UNIQUE INDEX IF NOT EXISTS "CmsPolicyPage_tenantSlug_slug_key" ON %I."CmsPolicyPage"("tenantSlug", "slug")', sch
    );
  END LOOP;
END $$;
