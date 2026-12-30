export const EMAIL_TEMPLATE_KEYS = [
  "invite_user",
  "password_reset",
  "subscription_approved",
  "security_alert",
  "role_updated",
  "system_instructions",
  "base_notification",
] as const;

export type EmailTemplateKey = (typeof EMAIL_TEMPLATE_KEYS)[number];

export interface DefaultEmailTemplateDef {
  templateKey: EmailTemplateKey;
  labelAr: string;
  labelEn: string;
  subjectAr: string;
  subjectEn: string;
  bodyHtmlAr: string;
  bodyHtmlEn: string;
  placeholders: string[];
}

export const DEFAULT_EMAIL_TEMPLATES: DefaultEmailTemplateDef[] = [
  {
    templateKey: "invite_user",
    labelAr: "دعوة مستخدم جديد",
    labelEn: "Invite User",
    subjectAr: "دعوة للانضمام إلى {{company_name}}",
    subjectEn: "Invitation to join {{company_name}}",
    bodyHtmlAr:
      '<h2 style="margin:0 0 12px;">مرحباً {{user_name}}</h2><p>تمت دعوتك للانضمام إلى مساحة عمل <strong>{{company_name}}</strong> بدور <strong>{{role_name}}</strong>.</p><p><a href="{{action_url}}" style="display:inline-block;padding:10px 18px;background:#059669;color:#ffffff;text-decoration:none;border-radius:8px;">تفعيل الحساب</a></p>',
    bodyHtmlEn:
      '<h2 style="margin:0 0 12px;">Hello {{user_name}}</h2><p>You have been invited to join <strong>{{company_name}}</strong> as <strong>{{role_name}}</strong>.</p><p><a href="{{action_url}}" style="display:inline-block;padding:10px 18px;background:#059669;color:#ffffff;text-decoration:none;border-radius:8px;">Activate Account</a></p>',
    placeholders: ["user_name", "company_name", "role_name", "action_url"],
  },
  {
    templateKey: "password_reset",
    labelAr: "إعادة تعيين كلمة المرور",
    labelEn: "Password Reset",
    subjectAr: "إعادة تعيين كلمة المرور",
    subjectEn: "Reset your password",
    bodyHtmlAr:
      '<h2 style="margin:0 0 12px;">طلب إعادة تعيين كلمة المرور</h2><p>مرحباً {{user_name}}، رمز التحقق الخاص بك هو: <strong>{{reset_code}}</strong> (صالح لمدة 15 دقيقة).</p><p>إذا لم تطلب ذلك، يمكنك تجاهل هذه الرسالة.</p>',
    bodyHtmlEn:
      '<h2 style="margin:0 0 12px;">Password Reset Request</h2><p>Hello {{user_name}}, your verification code is: <strong>{{reset_code}}</strong> (valid for 15 minutes).</p><p>If you did not request this, please ignore this email.</p>',
    placeholders: ["user_name", "reset_code", "action_url"],
  },
  {
    templateKey: "subscription_approved",
    labelAr: "اعتماد الاشتراك",
    labelEn: "Subscription Approved",
    subjectAr: "تم تفعيل اشتراك {{company_name}}",
    subjectEn: "Subscription activated for {{company_name}}",
    bodyHtmlAr:
      '<h2 style="margin:0 0 12px;">تم اعتماد الاشتراك</h2><p>تهانينا {{user_name}}! تم تفعيل باقة <strong>{{plan_name}}</strong> لمنشأة <strong>{{company_name}}</strong>.</p>',
    bodyHtmlEn:
      '<h2 style="margin:0 0 12px;">Subscription Approved</h2><p>Hello {{user_name}}, the <strong>{{plan_name}}</strong> plan for <strong>{{company_name}}</strong> is now active.</p>',
    placeholders: ["user_name", "company_name", "plan_name"],
  },
  {
    templateKey: "security_alert",
    labelAr: "تنبيه أمني",
    labelEn: "Security Alert",
    subjectAr: "تنبيه أمني لحسابك",
    subjectEn: "Security Alert for your account",
    bodyHtmlAr:
      '<h2 style="margin:0 0 12px;">تنبيه أمني</h2><p>مرحباً {{user_name}}، تم رصد الحدث التالي: <strong>{{event_summary}}</strong> بتاريخ {{event_time}}.</p>',
    bodyHtmlEn:
      '<h2 style="margin:0 0 12px;">Security Alert</h2><p>Hello {{user_name}}, we detected: <strong>{{event_summary}}</strong> at {{event_time}}.</p>',
    placeholders: ["user_name", "event_summary", "event_time"],
  },
  {
    templateKey: "role_updated",
    labelAr: "تحديث الصلاحيات",
    labelEn: "Role Updated",
    subjectAr: "تحديث صلاحياتك داخل {{company_name}}",
    subjectEn: "Your role was updated in {{company_name}}",
    bodyHtmlAr:
      '<h2 style="margin:0 0 12px;">تحديث الصلاحيات</h2><p>مرحباً {{user_name}}، تم تحديث دورك إلى <strong>{{role_name}}</strong>.</p>',
    bodyHtmlEn:
      '<h2 style="margin:0 0 12px;">Role Updated</h2><p>Hello {{user_name}}, your access role has been updated to <strong>{{role_name}}</strong>.</p>',
    placeholders: ["user_name", "company_name", "role_name"],
  },
  {
    templateKey: "system_instructions",
    labelAr: "إرشادات تشغيلية",
    labelEn: "System Instructions",
    subjectAr: "إرشادات تشغيلية هامة — {{company_name}}",
    subjectEn: "System Instructions — {{company_name}}",
    bodyHtmlAr:
      '<h2 style="margin:0 0 12px;">إرشادات النظام</h2><p>مرحباً {{user_name}}، {{message_body}}</p>',
    bodyHtmlEn:
      '<h2 style="margin:0 0 12px;">System Instructions</h2><p>Hello {{user_name}}, {{message_body}}</p>',
    placeholders: ["user_name", "company_name", "message_body"],
  },
  {
    templateKey: "base_notification",
    labelAr: "إشعار عام",
    labelEn: "Base Notification",
    subjectAr: "{{title}}",
    subjectEn: "{{title}}",
    bodyHtmlAr: '<h2 style="margin:0 0 12px;">{{title}}</h2><p>{{message_body}}</p>',
    bodyHtmlEn: '<h2 style="margin:0 0 12px;">{{title}}</h2><p>{{message_body}}</p>',
    placeholders: ["title", "message_body"],
  },
];

export const SAMPLE_PREVIEW_VARIABLES: Record<string, string> = {
  user_name: "أحمد علي / Ahmed Ali",
  company_name: "شركة النور للتجارة / Al-Noor Trading",
  role_name: "Accountant / محاسب",
  plan_name: "Enterprise",
  reset_code: "482910",
  action_url: "https://trading-ye.online/login",
  event_summary: "New sign-in from Sana'a",
  event_time: "2026-12-30 14:30 UTC",
  title: "Platform Notice",
  message_body: "All services are operating normally with scheduled backup verification completed.",
};

export function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Strips executable/dangerous HTML constructs (`<script>`, `<iframe>`, `<object>`,
 * `<embed>`, `<form>`, `<meta>`, `<base>`, `<svg>`, inline `on*=` handlers, and
 * `javascript:` / `vbscript:` / `data:text/html` URIs) while preserving safe email layout tags.
 */
export function sanitizeEmailHtml(rawHtml: string | null | undefined, maxLength = 20_000): string {
  if (!rawHtml || typeof rawHtml !== "string") return "";
  let out = rawHtml.slice(0, maxLength);
  out = out.replace(/<!--[\s\S]*?-->/g, "");
  out = out.replace(
    /<\s*(script|iframe|object|embed|applet|form|svg|math|noscript|template)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    ""
  );
  out = out.replace(
    /<\s*\/?\s*(script|iframe|object|embed|applet|form|input|button|textarea|select|meta|base|link|svg|math)\b[^>]*>/gi,
    ""
  );
  // Strip inline event handlers like onclick=..., onerror=...
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Strip dangerous URI schemes in href/src/background/action
  out = out.replace(
    /\b(href|src|action|background)\s*=\s*(["']?)\s*(?:javascript|vbscript|data\s*:\s*text\/html|data\s*:\s*image\/svg)[^"'>\s]*\2/gi,
    '$1="#"'
  );
  // Strip css expression() or url(javascript:...)
  out = out.replace(/expression\s*\([^)]*\)/gi, "");
  out = out.replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi, "none");
  return out.trim();
}

/**
 * Strict `{{variable}}` placeholder substitution with HTML-escaped values ONLY.
 * Zero eval, zero new Function, zero unsandboxed template engines.
 */
export function renderSafeEmailTemplate(
  templateHtml: string,
  variables: Record<string, unknown>,
  options?: {
    dir?: "rtl" | "ltr";
    subject?: string;
    headerHtml?: string;
    footerHtml?: string;
  }
): { subject: string; bodyHtml: string; previewDoc: string } {
  const safeTemplate = sanitizeEmailHtml(templateHtml);
  const substitute = (input: string) =>
    input.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
      const val = variables[key];
      if (val === undefined || val === null) return "";
      return escapeHtml(String(val));
    });

  const bodyHtml = substitute(safeTemplate);
  const headerHtml = options?.headerHtml ? substitute(sanitizeEmailHtml(options.headerHtml)) : "";
  const footerHtml = options?.footerHtml ? substitute(sanitizeEmailHtml(options.footerHtml)) : "";
  const subject = options?.subject ? substitute(escapeHtml(options.subject)) : "";
  const dir = options?.dir === "ltr" ? "ltr" : "rtl";

  const previewDoc = `<!DOCTYPE html>
<html dir="${dir}" lang="${dir === "rtl" ? "ar" : "en"}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline';" />
<title>${subject}</title>
</head>
<body style="margin:0;padding:24px;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.6;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
    ${headerHtml ? `<div style="padding:16px 24px;background:#0f172a;color:#f8fafc;">${headerHtml}</div>` : ""}
    <div style="padding:24px;">${bodyHtml}</div>
    ${footerHtml ? `<div style="padding:14px 24px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;">${footerHtml}</div>` : ""}
  </div>
</body>
</html>`;

  return { subject, bodyHtml, previewDoc };
}
