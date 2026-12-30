-- Phase 2B: Multi-Tenant & Compliance + Communications Gateways & HTML Email Templates
-- Purely additive and idempotent.

ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "emailRecoveryEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "smsRecoveryEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "emailHeaderHtml" TEXT NOT NULL DEFAULT '';
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "emailFooterHtml" TEXT NOT NULL DEFAULT '';
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "emailFromNameAr" TEXT NOT NULL DEFAULT 'منصة تجارة الجملة والتجزئة الموحدة';
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "emailFromNameEn" TEXT NOT NULL DEFAULT 'UAS | Trading Online';
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "dataResidencyRegion" TEXT NOT NULL DEFAULT 'YE-SANAA';
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "auditRetentionDays" INTEGER NOT NULL DEFAULT 365;
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "enforceTenantIsolation" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PlatformMasterSettings" ADD COLUMN IF NOT EXISTS "allowTenantCustomDomains" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS "CommunicationGatewaySetting" (
  "id" TEXT NOT NULL,
  "scope" TEXT NOT NULL DEFAULT 'PLATFORM',
  "tenantId" TEXT,
  "channel" TEXT NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'smtp',
  "senderIdentity" TEXT NOT NULL,
  "hostOrUrl" TEXT NOT NULL DEFAULT '',
  "port" INTEGER,
  "username" TEXT NOT NULL DEFAULT '',
  "useTls" BOOLEAN NOT NULL DEFAULT true,
  "configJson" TEXT NOT NULL DEFAULT '{}',
  "secretEncrypted" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "lastTestAt" TIMESTAMP(3),
  "lastTestStatus" TEXT,
  "lastTestSummary" TEXT,
  "createdBy" TEXT,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommunicationGatewaySetting_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CommunicationGatewaySetting_scope_channel_isActive_idx"
  ON "CommunicationGatewaySetting"("scope", "channel", "isActive");
CREATE INDEX IF NOT EXISTS "CommunicationGatewaySetting_tenantId_channel_idx"
  ON "CommunicationGatewaySetting"("tenantId", "channel");

CREATE TABLE IF NOT EXISTS "EmailTemplate" (
  "id" TEXT NOT NULL,
  "scope" TEXT NOT NULL DEFAULT 'PLATFORM',
  "tenantId" TEXT NOT NULL DEFAULT '',
  "templateKey" TEXT NOT NULL,
  "subjectAr" TEXT NOT NULL,
  "subjectEn" TEXT NOT NULL,
  "bodyHtmlAr" TEXT NOT NULL,
  "bodyHtmlEn" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EmailTemplate_scope_tenantId_templateKey_key"
  ON "EmailTemplate"("scope", "tenantId", "templateKey");
CREATE INDEX IF NOT EXISTS "EmailTemplate_scope_isActive_idx"
  ON "EmailTemplate"("scope", "isActive");

-- Seed 7 default bilingual HTML email templates (idempotent)
INSERT INTO "EmailTemplate" ("id", "scope", "tenantId", "templateKey", "subjectAr", "subjectEn", "bodyHtmlAr", "bodyHtmlEn", "isActive", "createdAt", "updatedAt")
VALUES
  ('tpl-invite-user', 'PLATFORM', '', 'invite_user', 'دعوة للانضمام إلى {{company_name}}', 'Invitation to join {{company_name}}', '<h2 style="margin:0 0 12px;">مرحباً {{user_name}}</h2><p>تمت دعوتك للانضمام إلى مساحة عمل <strong>{{company_name}}</strong> بدور <strong>{{role_name}}</strong>.</p><p><a href="{{action_url}}" style="display:inline-block;padding:10px 18px;background:#059669;color:#ffffff;text-decoration:none;border-radius:8px;">تفعيل الحساب</a></p>', '<h2 style="margin:0 0 12px;">Hello {{user_name}}</h2><p>You have been invited to join <strong>{{company_name}}</strong> as <strong>{{role_name}}</strong>.</p><p><a href="{{action_url}}" style="display:inline-block;padding:10px 18px;background:#059669;color:#ffffff;text-decoration:none;border-radius:8px;">Activate Account</a></p>', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('tpl-password-reset', 'PLATFORM', '', 'password_reset', 'إعادة تعيين كلمة المرور', 'Reset your password', '<h2 style="margin:0 0 12px;">طلب إعادة تعيين كلمة المرور</h2><p>مرحباً {{user_name}}، رمز التحقق الخاص بك هو: <strong>{{reset_code}}</strong> (صالح لمدة 15 دقيقة).</p><p>إذا لم تطلب ذلك، يمكنك تجاهل هذه الرسالة.</p>', '<h2 style="margin:0 0 12px;">Password Reset Request</h2><p>Hello {{user_name}}, your verification code is: <strong>{{reset_code}}</strong> (valid for 15 minutes).</p><p>If you did not request this, please ignore this email.</p>', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('tpl-subscription-approved', 'PLATFORM', '', 'subscription_approved', 'تم تفعيل اشتراك {{company_name}}', 'Subscription activated for {{company_name}}', '<h2 style="margin:0 0 12px;">تم اعتماد الاشتراك</h2><p>تهانينا {{user_name}}! تم تفعيل باقة <strong>{{plan_name}}</strong> لمنشأة <strong>{{company_name}}</strong>.</p>', '<h2 style="margin:0 0 12px;">Subscription Approved</h2><p>Hello {{user_name}}, the <strong>{{plan_name}}</strong> plan for <strong>{{company_name}}</strong> is now active.</p>', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('tpl-security-alert', 'PLATFORM', '', 'security_alert', 'تنبيه أمني لحسابك', 'Security Alert for your account', '<h2 style="margin:0 0 12px;">تنبيه أمني</h2><p>مرحباً {{user_name}}، تم رصد الحدث التالي: <strong>{{event_summary}}</strong> بتاريخ {{event_time}}.</p>', '<h2 style="margin:0 0 12px;">Security Alert</h2><p>Hello {{user_name}}, we detected: <strong>{{event_summary}}</strong> at {{event_time}}.</p>', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('tpl-role-updated', 'PLATFORM', '', 'role_updated', 'تحديث صلاحياتك داخل {{company_name}}', 'Your role was updated in {{company_name}}', '<h2 style="margin:0 0 12px;">تحديث الصلاحيات</h2><p>مرحباً {{user_name}}، تم تحديث دورك إلى <strong>{{role_name}}</strong>.</p>', '<h2 style="margin:0 0 12px;">Role Updated</h2><p>Hello {{user_name}}, your access role has been updated to <strong>{{role_name}}</strong>.</p>', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('tpl-system-instructions', 'PLATFORM', '', 'system_instructions', 'إرشادات تشغيلية هامة — {{company_name}}', 'System Instructions — {{company_name}}', '<h2 style="margin:0 0 12px;">إرشادات النظام</h2><p>مرحباً {{user_name}}، {{message_body}}</p>', '<h2 style="margin:0 0 12px;">System Instructions</h2><p>Hello {{user_name}}, {{message_body}}</p>', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('tpl-base-notification', 'PLATFORM', '', 'base_notification', '{{title}}', '{{title}}', '<h2 style="margin:0 0 12px;">{{title}}</h2><p>{{message_body}}</p>', '<h2 style="margin:0 0 12px;">{{title}}</h2><p>{{message_body}}</p>', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("scope", "tenantId", "templateKey") DO NOTHING;
