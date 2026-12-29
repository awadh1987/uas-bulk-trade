import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { safeOutboundFetch } from "@/lib/security/ssrfGuard";
import { prisma } from "@/lib/prisma";
import { formatWhatsAppUrl, normalizeWhatsAppPhone } from "@/lib/nativeBridge";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";

export type WhatsAppEventType =
  | "CLIENT_APPROVED"
  | "REQUEST_RECEIVED"
  | "CLIENT_ORDER_EDITED"
  | "REQUEST_RETURNED_FOR_APPROVAL"
  | "REQUEST_CONFIRMED"
  | "READY_FOR_PICKUP"
  | "DISPATCH_OUT_FOR_DELIVERY"
  | "HANDOVER_INVOICE"
  | "INVOICE_OR_RECEIPT_ISSUED"
  | "PAYMENT_RECEIPT"
  | "BALANCE_SUMMARY"
  | "PASSWORD_RESET"
  | "URGENT_APPROVAL_ALERT"
  | "TEAM_CHAT_SHARE"
  | "CUSTOM";

export type WhatsAppGatewayProvider =
  | "DISABLED"
  | "WHATSAPP_WEB_LINK"
  | "CLOUD_API"
  | "META_CLOUD_API"
  | "TWILIO_WHATSAPP"
  | "CUSTOM_WEBHOOK";

export type WhatsAppDispatchPolicy = "MANUAL_REVIEW_QUEUE" | "AUTO_EVENT_RULES";

export interface TenantWhatsAppSettingsPublic {
  provider: WhatsAppGatewayProvider;
  dispatchPolicy: WhatsAppDispatchPolicy;
  gatewayUrl: string;
  senderPhone: string;
  phoneNumberId: string;
  twilioAccountSid: string;
  defaultCountryCode: string;
  hasApiToken: boolean;
  maskedApiToken: string;
  hasWebhookSecret: boolean;
  maskedWebhookSecret: string;
  hasVerifyToken: boolean;
  maskedVerifyToken: string;
  webhookPath: string;
  isActive: boolean;
  autoDraftEvents: Record<WhatsAppEventType, boolean>;
  templates: Record<WhatsAppEventType, string>;
}

export interface WhatsAppHttpTransportRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

export interface WhatsAppHttpTransportResponse {
  ok: boolean;
  status: number;
  text: string;
}

export type WhatsAppHttpTransport = (
  req: WhatsAppHttpTransportRequest
) => Promise<WhatsAppHttpTransportResponse>;

let customHttpTransportForTests: WhatsAppHttpTransport | null = null;

/**
 * Allows isolated automated tests to intercept outbound gateway HTTP calls deterministically.
 */
export function setWhatsAppHttpTransportForTests(transport: WhatsAppHttpTransport | null) {
  customHttpTransportForTests = transport;
}

async function executeGatewayHttpRequest(
  req: WhatsAppHttpTransportRequest
): Promise<WhatsAppHttpTransportResponse> {
  if (customHttpTransportForTests) {
    return customHttpTransportForTests(req);
  }
  const res = await safeOutboundFetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    allowHttp: false,
    allowLocalInTest: true,
    timeoutMs: 12_000,
    circuitKey: "whatsapp-gateway",
  });
  const text = await res.text().catch(() => "");
  return { ok: res.ok, status: res.status, text };
}

export const WHATSAPP_SETTING_ID = "whatsapp";

export const DEFAULT_AUTO_DRAFT_EVENTS: Record<WhatsAppEventType, boolean> = {
  CLIENT_APPROVED: true,
  REQUEST_RECEIVED: true,
  CLIENT_ORDER_EDITED: true,
  REQUEST_RETURNED_FOR_APPROVAL: true,
  REQUEST_CONFIRMED: true,
  READY_FOR_PICKUP: true,
  DISPATCH_OUT_FOR_DELIVERY: true,
  HANDOVER_INVOICE: true,
  INVOICE_OR_RECEIPT_ISSUED: true,
  PAYMENT_RECEIPT: true,
  BALANCE_SUMMARY: true,
  PASSWORD_RESET: true,
  URGENT_APPROVAL_ALERT: true,
  TEAM_CHAT_SHARE: true,
  CUSTOM: true,
};

export const DEFAULT_WHATSAPP_TEMPLATES: Record<WhatsAppEventType, string> = {
  CLIENT_APPROVED:
    "مرحباً {{clientName}}،\nتم تفعيل حسابكم في بوابة عملاء {{companyName}} بنجاح.\nيمكنكم الآن تقديم طلبات الشراء ومتابعة الفواتير وكشف الحساب عبر: {{portalUrl}}",
  REQUEST_RECEIVED:
    "مرحباً {{clientName}}،\nتم استلام طلبكم رقم {{requestNumber}} بنجاح.\nموقع الاستلام: {{pickupLocation}}\nالتفاصيل:\n{{linesSummary}}\nالحالة الحالية: قيد المراجعة.",
  CLIENT_ORDER_EDITED:
    "مرحباً {{clientName}}،\nتم استلام تعديلكم على الطلب رقم {{requestNumber}} لدى {{companyName}}.\nالحالة: بانتظار اعتماد الموظف.\nموقع الاستلام: {{pickupLocation}}\nالإجمالي المحدث: {{totalAmount}} {{currency}}",
  REQUEST_RETURNED_FOR_APPROVAL:
    "مرحباً {{clientName}}،\nتمت مراجعة وتعديل طلبكم رقم {{requestNumber}} في {{companyName}} وإعادته لاعتمادكم.\nملاحظات المراجع: {{reviewerRemarks}}\nالإجمالي المحدث: {{totalAmount}} {{currency}}\nيرجى الدخول إلى بوابة العملاء لمراجعة التعديلات واعتمادها عبر: {{portalUrl}}",
  REQUEST_CONFIRMED:
    "مرحباً {{clientName}}،\nتم تأكيد طلبكم رقم {{requestNumber}} من {{companyName}}.\nموقع الاستلام: {{pickupLocation}}\nالإجمالي التقديري: {{totalAmount}} {{currency}}",
  READY_FOR_PICKUP:
    "مرحباً {{clientName}}،\nطلبكم رقم {{requestNumber}} جاهز الآن للاستلام من: {{pickupLocation}}.\nالإجمالي: {{totalAmount}} {{currency}}",
  DISPATCH_OUT_FOR_DELIVERY:
    "مرحباً {{clientName}}،\nتم شحن طلبكم رقم {{requestNumber}} ضمن رحلة التوصيل {{tripNumber}}.\nالسائق: {{driverName}} | المركبة: {{vehicleInfo}}\nنتمنى لكم استلاماً موفقاً.",
  HANDOVER_INVOICE:
    "مرحباً {{clientName}}،\nتم تسليم الطلب رقم {{requestNumber}} وإصدار الفاتورة رقم {{invoiceNumber}}.\nالإجمالي: {{totalAmount}} {{currency}}\nالمدفوع: {{paidAmount}} {{currency}}\nالمتبقي: {{balanceDue}} {{currency}}\nشكراً لتعاملكم مع {{companyName}}.",
  INVOICE_OR_RECEIPT_ISSUED:
    "مرحباً {{clientName}}،\nتم إصدار المستند رقم {{documentNumber}} لدى {{companyName}} بمبلغ {{totalAmount}} {{currency}}.\nالمدفوع: {{paidAmount}} {{currency}} | المتبقي: {{balanceDue}} {{currency}}",
  PAYMENT_RECEIPT:
    "مرحباً {{clientName}}،\nتم استلام دفعتكم بسند رقم {{receiptNumber}} بمبلغ {{paidAmount}} {{currency}}.\nالرصيد المتبقي: {{balanceDue}} {{currency}}",
  BALANCE_SUMMARY:
    "مرحباً {{clientName}}،\nملخص رصيدكم لدى {{companyName}}:\nإجمالي الفواتير: {{totalInvoiced}} {{currency}}\nالمدفوع: {{totalPaid}} {{currency}}\nالرصيد المستحق: {{balanceDue}} {{currency}}",
  PASSWORD_RESET:
    "مرحباً {{clientName}}،\nبناءً على طلب استعادة كلمة المرور في بوابة عملاء {{companyName}}:\nرمز التحقق / كلمة المرور المؤقتة: {{resetCode}}\nصلاحية الرمز: {{expiresMinutes}} دقيقة.\nيرجى تسجيل الدخول وتحديث كلمة المرور عبر: {{portalUrl}}",
  URGENT_APPROVAL_ALERT:
    "تنبيه اعتماد عاجل ({{requestNumber}}) — {{companyName}}:\n{{summaryAr}}\nمقدم الطلب: {{actorName}} | المبلغ: {{amountBase}} {{currency}}",
  TEAM_CHAT_SHARE: "{{customBody}}",
  CUSTOM: "مرحباً {{clientName}}،\n{{customBody}}",
};

function deriveTenantEncryptionKey(tenantSlug: string): Buffer {
  const configured =
    process.env.UAS_TENANT_INTEGRATION_KEY ||
    process.env.UAS_SESSION_SECRET ||
    process.env.UAS_VENDOR_ADMIN_TOKEN ||
    "";
  if (
    configured.trim().length < 16 &&
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    throw new Error(
      "SECURITY_CONFIG_ERROR: UAS_TENANT_INTEGRATION_KEY or UAS_SESSION_SECRET must be configured (>= 16 chars) in production."
    );
  }
  const baseSecret =
    configured.trim().length >= 16
      ? configured.trim()
      : "uas-enterprise-tenant-integration-secret-2026";
  return crypto
    .createHash("sha256")
    .update(`WA_CRED_V1|${tenantSlug.toLowerCase()}|${baseSecret}`)
    .digest();
}

export function encryptTenantWhatsAppSecret(plaintext: string, tenantSlug: string): string {
  const trimmed = plaintext.trim();
  if (!trimmed) return "";
  const iv = crypto.randomBytes(12);
  const key = deriveTenantEncryptionKey(tenantSlug);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(trimmed, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `gcm1$${iv.toString("hex")}$${tag.toString("hex")}$${enc.toString("hex")}`;
}

export function decryptTenantWhatsAppSecret(
  ciphertext: string | null | undefined,
  tenantSlug: string
): string {
  if (!ciphertext || !ciphertext.startsWith("gcm1$")) return "";
  const parts = ciphertext.split("$");
  if (parts.length !== 4) return "";
  try {
    const iv = Buffer.from(parts[1], "hex");
    const tag = Buffer.from(parts[2], "hex");
    const data = Buffer.from(parts[3], "hex");
    const key = deriveTenantEncryptionKey(tenantSlug);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

function maskToken(token: string): string {
  if (!token) return "";
  if (token.length <= 6) return "******";
  return `${token.slice(0, 3)}****${token.slice(-3)}`;
}

export function normalizeWhatsAppProvider(raw: unknown): WhatsAppGatewayProvider {
  const val = String(raw || "").trim().toUpperCase();
  if (
    val === "DISABLED" ||
    val === "WHATSAPP_WEB_LINK" ||
    val === "CLOUD_API" ||
    val === "META_CLOUD_API" ||
    val === "TWILIO_WHATSAPP" ||
    val === "CUSTOM_WEBHOOK"
  ) {
    return val;
  }
  return "WHATSAPP_WEB_LINK";
}

export function normalizeDispatchPolicy(raw: unknown): WhatsAppDispatchPolicy {
  return String(raw || "").trim().toUpperCase() === "AUTO_EVENT_RULES"
    ? "AUTO_EVENT_RULES"
    : "MANUAL_REVIEW_QUEUE";
}

export function isApiGatewayProvider(provider: string | null | undefined): boolean {
  const p = String(provider || "").toUpperCase();
  return (
    p === "CLOUD_API" ||
    p === "META_CLOUD_API" ||
    p === "TWILIO_WHATSAPP" ||
    p === "CUSTOM_WEBHOOK"
  );
}

interface WhatsAppStoredConfig {
  dispatchPolicy?: WhatsAppDispatchPolicy;
  phoneNumberId?: string;
  twilioAccountSid?: string;
  webhookSecretEnc?: string | null;
  verifyTokenEnc?: string | null;
}

function parseWhatsAppConfigJson(raw: string | null | undefined): WhatsAppStoredConfig {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as WhatsAppStoredConfig)
      : {};
  } catch {
    return {};
  }
}

function resolveGatewayEndpoint(params: {
  provider: WhatsAppGatewayProvider;
  gatewayUrl: string | null | undefined;
  phoneNumberId?: string;
  twilioAccountSid?: string;
}): string {
  const explicit = String(params.gatewayUrl || "").trim();
  if (explicit) return explicit;
  if (params.provider === "META_CLOUD_API" && params.phoneNumberId?.trim()) {
    return `https://graph.facebook.com/v20.0/${encodeURIComponent(params.phoneNumberId.trim())}/messages`;
  }
  if (params.provider === "TWILIO_WHATSAPP" && params.twilioAccountSid?.trim()) {
    return `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(params.twilioAccountSid.trim())}/Messages.json`;
  }
  return "";
}

function toTwilioWhatsAppAddress(phoneDigitsOrE164: string): string {
  const cleaned = phoneDigitsOrE164.trim();
  if (!cleaned) return "";
  if (cleaned.startsWith("whatsapp:")) return cleaned;
  const digits = cleaned.replace(/[^\d]/g, "");
  return digits ? `whatsapp:+${digits}` : `whatsapp:${cleaned}`;
}

export async function getTenantWhatsAppSettings(
  tenantSlug: string,
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<TenantWhatsAppSettingsPublic> {
  const row = await db.tenantIntegrationSetting
    .findUnique({ where: { id: WHATSAPP_SETTING_ID } })
    .catch(() => null);

  const cfg = parseWhatsAppConfigJson(row?.configJson);
  const decryptedToken = row?.credentialsEnc
    ? decryptTenantWhatsAppSecret(row.credentialsEnc, tenantSlug)
    : "";
  const decryptedWebhookSecret = cfg.webhookSecretEnc
    ? decryptTenantWhatsAppSecret(cfg.webhookSecretEnc, tenantSlug)
    : "";
  const decryptedVerifyToken = cfg.verifyTokenEnc
    ? decryptTenantWhatsAppSecret(cfg.verifyTokenEnc, tenantSlug)
    : "";

  let autoDraftEvents = { ...DEFAULT_AUTO_DRAFT_EVENTS };
  if (row?.autoDraftEventsJson) {
    try {
      autoDraftEvents = { ...autoDraftEvents, ...JSON.parse(row.autoDraftEventsJson) };
    } catch {
      // keep defaults
    }
  }

  let templates = { ...DEFAULT_WHATSAPP_TEMPLATES };
  if (row?.templatesJson) {
    try {
      templates = { ...templates, ...JSON.parse(row.templatesJson) };
    } catch {
      // keep defaults
    }
  }

  const provider = row ? normalizeWhatsAppProvider(row.provider) : "WHATSAPP_WEB_LINK";

  return {
    provider,
    dispatchPolicy: normalizeDispatchPolicy(cfg.dispatchPolicy),
    gatewayUrl: row?.gatewayUrl || "",
    senderPhone: row?.senderPhone || "",
    phoneNumberId: cfg.phoneNumberId || "",
    twilioAccountSid: cfg.twilioAccountSid || "",
    defaultCountryCode: row?.defaultCountryCode || "967",
    hasApiToken: Boolean(row?.credentialsEnc),
    maskedApiToken: decryptedToken ? maskToken(decryptedToken) : row?.credentialsEnc ? "****" : "",
    hasWebhookSecret: Boolean(cfg.webhookSecretEnc),
    maskedWebhookSecret: decryptedWebhookSecret
      ? maskToken(decryptedWebhookSecret)
      : cfg.webhookSecretEnc
        ? "****"
        : "",
    hasVerifyToken: Boolean(cfg.verifyTokenEnc),
    maskedVerifyToken: decryptedVerifyToken
      ? maskToken(decryptedVerifyToken)
      : cfg.verifyTokenEnc
        ? "****"
        : "",
    webhookPath: `/api/webhooks/whatsapp/${encodeURIComponent(tenantSlug || "default")}`,
    isActive: provider === "DISABLED" ? false : row?.isActive ?? true,
    autoDraftEvents,
    templates,
  };
}

export async function getTenantWhatsAppSecretsInternal(
  tenantSlug: string,
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<{
  provider: WhatsAppGatewayProvider;
  dispatchPolicy: WhatsAppDispatchPolicy;
  gatewayUrl: string;
  resolvedEndpointUrl: string;
  senderPhone: string;
  phoneNumberId: string;
  twilioAccountSid: string;
  defaultCountryCode: string;
  isActive: boolean;
  apiToken: string;
  webhookSecret: string;
  verifyToken: string;
}> {
  const row = await db.tenantIntegrationSetting
    .findUnique({ where: { id: WHATSAPP_SETTING_ID } })
    .catch(() => null);
  const cfg = parseWhatsAppConfigJson(row?.configJson);
  const provider = row ? normalizeWhatsAppProvider(row.provider) : "WHATSAPP_WEB_LINK";
  const phoneNumberId = cfg.phoneNumberId || "";
  const twilioAccountSid = cfg.twilioAccountSid || "";
  const gatewayUrl = row?.gatewayUrl || "";

  return {
    provider,
    dispatchPolicy: normalizeDispatchPolicy(cfg.dispatchPolicy),
    gatewayUrl,
    resolvedEndpointUrl: resolveGatewayEndpoint({
      provider,
      gatewayUrl,
      phoneNumberId,
      twilioAccountSid,
    }),
    senderPhone: row?.senderPhone || "",
    phoneNumberId,
    twilioAccountSid,
    defaultCountryCode: row?.defaultCountryCode || "967",
    isActive: provider === "DISABLED" ? false : row?.isActive ?? true,
    apiToken: row?.credentialsEnc
      ? decryptTenantWhatsAppSecret(row.credentialsEnc, tenantSlug)
      : "",
    webhookSecret: cfg.webhookSecretEnc
      ? decryptTenantWhatsAppSecret(cfg.webhookSecretEnc, tenantSlug)
      : "",
    verifyToken: cfg.verifyTokenEnc
      ? decryptTenantWhatsAppSecret(cfg.verifyTokenEnc, tenantSlug)
      : "",
  };
}

export async function saveTenantWhatsAppSettings(params: {
  tenantSlug: string;
  provider?: WhatsAppGatewayProvider;
  dispatchPolicy?: WhatsAppDispatchPolicy;
  gatewayUrl?: string;
  apiToken?: string;
  clearApiToken?: boolean;
  webhookSecret?: string;
  clearWebhookSecret?: boolean;
  verifyToken?: string;
  clearVerifyToken?: boolean;
  senderPhone?: string;
  phoneNumberId?: string;
  twilioAccountSid?: string;
  defaultCountryCode?: string;
  isActive?: boolean;
  autoDraftEvents?: Partial<Record<WhatsAppEventType, boolean>>;
  templates?: Partial<Record<WhatsAppEventType, string>>;
  updatedById?: string | null;
}): Promise<TenantWhatsAppSettingsPublic> {
  const existing = await prisma.tenantIntegrationSetting
    .findUnique({ where: { id: WHATSAPP_SETTING_ID } })
    .catch(() => null);
  const current = await getTenantWhatsAppSettings(params.tenantSlug);
  const prevCfg = parseWhatsAppConfigJson(existing?.configJson);

  let nextCred = existing?.credentialsEnc ?? null;
  if (params.clearApiToken) {
    nextCred = null;
  } else if (typeof params.apiToken === "string" && params.apiToken.trim()) {
    nextCred = encryptTenantWhatsAppSecret(params.apiToken.trim(), params.tenantSlug);
  }

  let nextWebhookSecretEnc = prevCfg.webhookSecretEnc ?? null;
  if (params.clearWebhookSecret) {
    nextWebhookSecretEnc = null;
  } else if (typeof params.webhookSecret === "string" && params.webhookSecret.trim()) {
    nextWebhookSecretEnc = encryptTenantWhatsAppSecret(
      params.webhookSecret.trim(),
      params.tenantSlug
    );
  }

  let nextVerifyTokenEnc = prevCfg.verifyTokenEnc ?? null;
  if (params.clearVerifyToken) {
    nextVerifyTokenEnc = null;
  } else if (typeof params.verifyToken === "string" && params.verifyToken.trim()) {
    nextVerifyTokenEnc = encryptTenantWhatsAppSecret(params.verifyToken.trim(), params.tenantSlug);
  }

  const nextProvider = params.provider ? normalizeWhatsAppProvider(params.provider) : current.provider;
  const nextIsActive =
    nextProvider === "DISABLED"
      ? false
      : params.isActive !== undefined
        ? params.isActive
        : existing?.provider === "DISABLED"
          ? true
          : current.isActive;

  const nextConfig: WhatsAppStoredConfig = {
    ...prevCfg,
    dispatchPolicy: params.dispatchPolicy
      ? normalizeDispatchPolicy(params.dispatchPolicy)
      : current.dispatchPolicy,
    phoneNumberId:
      params.phoneNumberId !== undefined ? params.phoneNumberId.trim() : current.phoneNumberId,
    twilioAccountSid:
      params.twilioAccountSid !== undefined
        ? params.twilioAccountSid.trim()
        : current.twilioAccountSid,
    webhookSecretEnc: nextWebhookSecretEnc,
    verifyTokenEnc: nextVerifyTokenEnc,
  };

  const nextAuto = {
    ...current.autoDraftEvents,
    ...(params.autoDraftEvents || {}),
  };
  const nextTemplates = {
    ...current.templates,
    ...(params.templates || {}),
  };

  await prisma.tenantIntegrationSetting.upsert({
    where: { id: WHATSAPP_SETTING_ID },
    update: {
      provider: nextProvider,
      gatewayUrl: params.gatewayUrl !== undefined ? params.gatewayUrl.trim() : current.gatewayUrl,
      credentialsEnc: nextCred,
      senderPhone: params.senderPhone !== undefined ? params.senderPhone.trim() : current.senderPhone,
      defaultCountryCode:
        params.defaultCountryCode !== undefined
          ? params.defaultCountryCode.replace(/\D/g, "") || "967"
          : current.defaultCountryCode,
      isActive: nextIsActive,
      autoDraftEventsJson: JSON.stringify(nextAuto),
      templatesJson: JSON.stringify(nextTemplates),
      configJson: JSON.stringify(nextConfig),
      updatedById: params.updatedById ?? null,
    },
    create: {
      id: WHATSAPP_SETTING_ID,
      provider: nextProvider,
      gatewayUrl: params.gatewayUrl?.trim() || "",
      credentialsEnc: nextCred,
      senderPhone: params.senderPhone?.trim() || "",
      defaultCountryCode: params.defaultCountryCode?.replace(/\D/g, "") || "967",
      isActive: nextIsActive,
      autoDraftEventsJson: JSON.stringify(nextAuto),
      templatesJson: JSON.stringify(nextTemplates),
      configJson: JSON.stringify(nextConfig),
      updatedById: params.updatedById ?? null,
    },
  });

  return getTenantWhatsAppSettings(params.tenantSlug);
}

export function renderWhatsAppTemplate(
  template: string,
  variables: Record<string, string | number | null | undefined>
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const val = variables[key];
    return val === undefined || val === null ? "" : String(val);
  });
}

export function buildTenantSlugVariants(rawSlug?: string | null): string[] {
  const clean = String(rawSlug || "default").trim().toLowerCase();
  const hyphen = clean.replace(/_/g, "-");
  const under = clean.replace(/-/g, "_");
  return Array.from(new Set([clean, hyphen, under, "default"].filter(Boolean)));
}

export async function createWhatsAppDraftTx(
  tx: Prisma.TransactionClient | typeof prisma,
  params: {
    tenantSlug?: string;
    idempotencyKey?: string | null;
    direction?: "OUTBOUND" | "INBOUND";
    eventType: WhatsAppEventType;
    clientAccountId?: string | null;
    customerId?: string | null;
    requestId?: string | null;
    recipientName: string;
    recipientPhone: string;
    variables?: Record<string, string | number | null | undefined>;
    explicitMessageText?: string;
    metadata?: Record<string, unknown>;
    forceCreate?: boolean;
  }
) {
  const effectiveTenantSlug = String(params.tenantSlug || getActiveTenantSlug() || "default")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  const cleanIdem = params.idempotencyKey?.trim() || null;

  if (cleanIdem) {
    const existingByIdem = await tx.whatsAppOutboxMessage.findUnique({
      where: { idempotencyKey: cleanIdem },
    });
    if (existingByIdem) {
      return existingByIdem;
    }
  }

  const settingRow = await tx.tenantIntegrationSetting
    .findUnique({ where: { id: WHATSAPP_SETTING_ID } })
    .catch(() => null);
  const provider = settingRow ? normalizeWhatsAppProvider(settingRow.provider) : "WHATSAPP_WEB_LINK";

  if (!params.forceCreate && (provider === "DISABLED" || settingRow?.isActive === false)) {
    return null;
  }

  let autoEvents = { ...DEFAULT_AUTO_DRAFT_EVENTS };
  if (settingRow?.autoDraftEventsJson) {
    try {
      autoEvents = { ...autoEvents, ...JSON.parse(settingRow.autoDraftEventsJson) };
    } catch {
      // fallback
    }
  }
  if (!params.forceCreate && autoEvents[params.eventType] === false && params.eventType !== "CUSTOM") {
    return null;
  }

  let templates = { ...DEFAULT_WHATSAPP_TEMPLATES };
  if (settingRow?.templatesJson) {
    try {
      templates = { ...templates, ...JSON.parse(settingRow.templatesJson) };
    } catch {
      // fallback
    }
  }

  const rawTemplate = templates[params.eventType] || DEFAULT_WHATSAPP_TEMPLATES[params.eventType];
  const renderedText = (
    params.explicitMessageText ||
    renderWhatsAppTemplate(rawTemplate, {
      clientName: params.recipientName,
      ...(params.variables || {}),
    })
  ).trim();

  const cfg = parseWhatsAppConfigJson(settingRow?.configJson);
  const dispatchPolicy = normalizeDispatchPolicy(cfg.dispatchPolicy);
  const endpointUrl = resolveGatewayEndpoint({
    provider,
    gatewayUrl: settingRow?.gatewayUrl,
    phoneNumberId: cfg.phoneNumberId,
    twilioAccountSid: cfg.twilioAccountSid,
  });
  const canUseGateway = Boolean(
    isApiGatewayProvider(provider) && endpointUrl && (settingRow?.isActive ?? true)
  );
  const shouldQueueAuto =
    params.direction !== "INBOUND" &&
    dispatchPolicy === "AUTO_EVENT_RULES" &&
    canUseGateway;

  const draftNumber = `WA-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto
    .randomBytes(3)
    .toString("hex")
    .toUpperCase()}`;

  return tx.whatsAppOutboxMessage.create({
    data: {
      tenantSlug: effectiveTenantSlug,
      draftNumber,
      idempotencyKey: cleanIdem,
      direction: params.direction || "OUTBOUND",
      eventType: params.eventType,
      clientAccountId: params.clientAccountId ?? null,
      customerId: params.customerId ?? null,
      requestId: params.requestId ?? null,
      recipientName: params.recipientName.trim(),
      recipientPhone:
        normalizeWhatsAppPhone(
          params.recipientPhone,
          settingRow?.defaultCountryCode || "967"
        ) || params.recipientPhone.trim(),
      templateKey: params.eventType,
      originalMessageText: renderedText,
      finalMessageText: renderedText,
      status: shouldQueueAuto ? "QUEUED" : "PENDING_APPROVAL",
      dispatchChannel: canUseGateway ? "GATEWAY_API" : "WHATSAPP_LINK",
      metadataJson: JSON.stringify(params.metadata || {}),
    },
  });
}

export async function listWhatsAppOutboxDrafts(
  input?:
    | string
    | {
      statusFilter?: string;
      directionFilter?: string;
      tenantSlug?: string;
    }
) {
  const opts = typeof input === "string" ? { statusFilter: input } : input || {};
  const statusFilter = (opts.statusFilter || "ALL").trim().toUpperCase();
  const directionFilter = (opts.directionFilter || "ALL").trim().toUpperCase();
  const where: Prisma.WhatsAppOutboxMessageWhereInput = {
    ...(opts.tenantSlug ? { tenantSlug: { in: buildTenantSlugVariants(opts.tenantSlug) } } : {}),
    ...(statusFilter && statusFilter !== "ALL" ? { status: statusFilter } : {}),
    ...(directionFilter === "INBOUND" || directionFilter === "OUTBOUND"
      ? { direction: directionFilter }
      : {}),
  };

  return prisma.whatsAppOutboxMessage.findMany({
    where,
    orderBy: [{ createdAt: "desc" }],
    take: 250,
  });
}

async function callExternalGatewayForRecord(params: {
  tenantSlug: string;
  record: {
    draftNumber: string;
    eventType: string;
    recipientName: string;
    idempotencyKey: string | null;
  };
  targetPhone: string;
  finalMessage: string;
  secrets: Awaited<ReturnType<typeof getTenantWhatsAppSecretsInternal>>;
}): Promise<{
  ok: boolean;
  externalMessageId: string | null;
  lastError: string | null;
  providerResponseJson: string;
}> {
  const endpointUrl = params.secrets.resolvedEndpointUrl;
  if (!endpointUrl) {
    const errMsg = "GATEWAY_ENDPOINT_MISSING: يرجى إدخال رابط البوابة أو معرف القناة";
    return {
      ok: false,
      externalMessageId: null,
      lastError: errMsg,
      providerResponseJson: JSON.stringify({ ok: false, error: errMsg }),
    };
  }

  try {
    let headers: Record<string, string> = { "Content-Type": "application/json" };
    let bodyStr = "";

    if (params.secrets.provider === "META_CLOUD_API" || params.secrets.provider === "CLOUD_API") {
      if (params.secrets.apiToken) {
        headers["Authorization"] = `Bearer ${params.secrets.apiToken}`;
      }
      bodyStr = JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: params.targetPhone,
        type: "text",
        text: { body: params.finalMessage },
      });
    } else if (params.secrets.provider === "TWILIO_WHATSAPP") {
      headers = { "Content-Type": "application/x-www-form-urlencoded" };
      if (params.secrets.twilioAccountSid && params.secrets.apiToken) {
        const basic = Buffer.from(
          `${params.secrets.twilioAccountSid}:${params.secrets.apiToken}`
        ).toString("base64");
        headers["Authorization"] = `Basic ${basic}`;
      } else if (params.secrets.apiToken) {
        headers["Authorization"] = `Bearer ${params.secrets.apiToken}`;
      }
      const form = new URLSearchParams({
        From: toTwilioWhatsAppAddress(params.secrets.senderPhone || params.targetPhone),
        To: toTwilioWhatsAppAddress(params.targetPhone),
        Body: params.finalMessage,
      });
      bodyStr = form.toString();
    } else {
      if (params.secrets.apiToken) {
        headers["Authorization"] = `Bearer ${params.secrets.apiToken}`;
      }
      bodyStr = JSON.stringify({
        tenantSlug: params.tenantSlug,
        draftNumber: params.record.draftNumber,
        idempotencyKey: params.record.idempotencyKey,
        eventType: params.record.eventType,
        recipientName: params.record.recipientName,
        recipientPhone: params.targetPhone,
        senderPhone: params.secrets.senderPhone || "",
        messageText: params.finalMessage,
      });
      if (params.secrets.webhookSecret) {
        const sig = crypto
          .createHmac("sha256", params.secrets.webhookSecret)
          .update(bodyStr, "utf8")
          .digest("hex");
        headers["X-WhatsApp-Signature"] = `sha256=${sig}`;
      }
    }

    const res = await executeGatewayHttpRequest({
      url: endpointUrl,
      method: "POST",
      headers,
      body: bodyStr,
    });

    let externalMessageId: string | null = null;
    try {
      const parsed = JSON.parse(res.text) as Record<string, unknown>;
      const messagesArr = Array.isArray(parsed.messages)
        ? (parsed.messages as Array<Record<string, unknown>>)
        : [];
      const firstId = messagesArr[0]?.id;
      const rawExtId =
        firstId ?? parsed.sid ?? parsed.externalMessageId ?? parsed.messageId ?? parsed.id;
      if (typeof rawExtId === "string" && rawExtId.trim()) {
        externalMessageId = rawExtId.trim();
      }
    } catch {
      // plain-text provider response
    }

    const providerResponseJson = JSON.stringify({
      ok: res.ok,
      status: res.status,
      externalMessageId,
      body: res.text.slice(0, 500),
    });

    return {
      ok: res.ok,
      externalMessageId,
      lastError: res.ok ? null : `HTTP_${res.status}: ${res.text.slice(0, 200)}`,
      providerResponseJson,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Network error";
    return {
      ok: false,
      externalMessageId: null,
      lastError: msg,
      providerResponseJson: JSON.stringify({ ok: false, error: msg }),
    };
  }
}

export const WHATSAPP_OUTBOX_MAX_RETRIES = 3;
export const WHATSAPP_OUTBOX_BACKOFF_SECONDS = [60, 300, 900] as const;

export interface WhatsAppRetryPolicyMeta {
  attempt: number;
  maxRetries: number;
  nextRetryAt: string | null;
  deadLetteredAt: string | null;
}

export function computeWhatsAppRetryPolicyMeta(
  attemptCount: number,
  now: Date = new Date(),
  maxRetries: number = WHATSAPP_OUTBOX_MAX_RETRIES,
  backoffSeconds: readonly number[] = WHATSAPP_OUTBOX_BACKOFF_SECONDS
): { status: "FAILED" | "DEAD_LETTER"; retryPolicy: WhatsAppRetryPolicyMeta } {
  if (attemptCount >= maxRetries) {
    return {
      status: "DEAD_LETTER",
      retryPolicy: {
        attempt: attemptCount,
        maxRetries,
        nextRetryAt: null,
        deadLetteredAt: now.toISOString(),
      },
    };
  }
  const delaySec =
    backoffSeconds[Math.min(Math.max(0, attemptCount - 1), backoffSeconds.length - 1)] ?? 60;
  return {
    status: "FAILED",
    retryPolicy: {
      attempt: attemptCount,
      maxRetries,
      nextRetryAt: new Date(now.getTime() + delaySec * 1000).toISOString(),
      deadLetteredAt: null,
    },
  };
}

export function parseWhatsAppRetryPolicyMeta(
  providerResponseJson: string | null | undefined
): WhatsAppRetryPolicyMeta | null {
  if (!providerResponseJson) return null;
  try {
    const parsed = JSON.parse(providerResponseJson) as Record<string, unknown>;
    const rp = parsed.retryPolicy;
    if (!rp || typeof rp !== "object") return null;
    const rec = rp as Record<string, unknown>;
    return {
      attempt: Number(rec.attempt) || 0,
      maxRetries: Number(rec.maxRetries) || WHATSAPP_OUTBOX_MAX_RETRIES,
      nextRetryAt: typeof rec.nextRetryAt === "string" ? rec.nextRetryAt : null,
      deadLetteredAt: typeof rec.deadLetteredAt === "string" ? rec.deadLetteredAt : null,
    };
  } catch {
    return null;
  }
}

export async function dispatchWhatsAppOutboxRecord(params: {
  id: string;
  tenantSlug: string;
  editedMessageText?: string;
  recipientPhone?: string;
  forceWebLink?: boolean;
  forceRetryDeadLetter?: boolean;
  maxRetries?: number;
  backoffSeconds?: readonly number[];
  mode: "APPROVE_SEND" | "AUTO_DISPATCH" | "RETRY";
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}) {
  const existing = await prisma.whatsAppOutboxMessage.findUnique({ where: { id: params.id } });
  if (!existing) throw new Error("WHATSAPP_DRAFT_NOT_FOUND");
  if (existing.status === "SKIPPED") throw new Error("DRAFT_ALREADY_SKIPPED");
  if (existing.status === "DEAD_LETTER" && !params.forceRetryDeadLetter) {
    throw new Error("WHATSAPP_MESSAGE_DEAD_LETTERED");
  }

  const finalMessage =
    typeof params.editedMessageText === "string" && params.editedMessageText.trim().length > 0
      ? params.editedMessageText.trim()
      : existing.finalMessageText;

  const secrets = await getTenantWhatsAppSecretsInternal(params.tenantSlug);
  const countryCode = secrets.defaultCountryCode || "967";
  const targetPhone =
    normalizeWhatsAppPhone(params.recipientPhone || existing.recipientPhone, countryCode) ||
    existing.recipientPhone;

  const whatsappUrl = formatWhatsAppUrl({
    phone: targetPhone,
    text: finalMessage,
    defaultCountryCode: countryCode,
  });

  const canCallGateway =
    !params.forceWebLink &&
    secrets.isActive &&
    isApiGatewayProvider(secrets.provider) &&
    Boolean(secrets.resolvedEndpointUrl);

  let nextStatus: "APPROVED_SENT" | "DISPATCHED_LINK" | "SENT" | "FAILED" | "DEAD_LETTER" =
    "DISPATCHED_LINK";
  let dispatchChannel: "WHATSAPP_LINK" | "GATEWAY_API" = "WHATSAPP_LINK";
  let providerResponseJson: string | null = existing.providerResponseJson;
  let externalMessageId: string | null = existing.externalMessageId;
  let lastError: string | null = null;
  let nextRetryCount = existing.retryCount;
  const now = new Date();

  if (canCallGateway) {
    dispatchChannel = "GATEWAY_API";
    const gwRes = await callExternalGatewayForRecord({
      tenantSlug: params.tenantSlug,
      record: existing,
      targetPhone,
      finalMessage,
      secrets,
    });
    providerResponseJson = gwRes.providerResponseJson;
    externalMessageId = gwRes.externalMessageId || existing.externalMessageId;
    lastError = gwRes.lastError;
    if (gwRes.ok) {
      nextStatus = params.mode === "APPROVE_SEND" ? "APPROVED_SENT" : "SENT";
      if (params.mode === "RETRY") {
        nextRetryCount = existing.retryCount + 1;
      }
    } else {
      nextRetryCount = existing.retryCount + 1;
      const retryEval = computeWhatsAppRetryPolicyMeta(
        nextRetryCount,
        now,
        params.maxRetries ?? WHATSAPP_OUTBOX_MAX_RETRIES,
        params.backoffSeconds ?? WHATSAPP_OUTBOX_BACKOFF_SECONDS
      );
      nextStatus = retryEval.status;
      if (nextStatus === "DEAD_LETTER") {
        lastError = `[DEAD_LETTER after ${nextRetryCount} attempts] ${lastError || "Gateway failure"}`.slice(
          0,
          400
        );
      }
      try {
        const parsedResp = providerResponseJson
          ? (JSON.parse(providerResponseJson) as Record<string, unknown>)
          : {};
        providerResponseJson = JSON.stringify({
          ...parsedResp,
          retryPolicy: retryEval.retryPolicy,
        });
      } catch {
        providerResponseJson = JSON.stringify({
          ok: false,
          error: lastError,
          retryPolicy: retryEval.retryPolicy,
        });
      }
    }
  } else if (params.mode === "RETRY") {
    throw new Error("WHATSAPP_GATEWAY_NOT_ACTIVE");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const rec = await tx.whatsAppOutboxMessage.update({
      where: { id: existing.id },
      data: {
        tenantSlug: existing.tenantSlug || params.tenantSlug,
        recipientPhone: targetPhone,
        finalMessageText: finalMessage,
        status: nextStatus,
        dispatchChannel,
        externalMessageId,
        lastError,
        retryCount: nextRetryCount,
        approvedByUserId:
          params.mode === "AUTO_DISPATCH" ? existing.approvedByUserId : params.actor.userId ?? null,
        approvedByName:
          params.mode === "AUTO_DISPATCH"
            ? existing.approvedByName || "AUTO_EVENT_RULES"
            : params.actor.userDisplay,
        approvedAt: existing.approvedAt ?? now,
        sentAt: nextStatus !== "FAILED" && nextStatus !== "DEAD_LETTER" ? now : null,
        providerResponseJson,
      },
    });

    await appendAuditLogTx(tx, {
      userId: params.actor.userId,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: `WHATSAPP_${nextStatus}`,
      entityReference: existing.draftNumber,
      details: `[tenant:${params.tenantSlug}] ${params.mode} واتساب إلى ${existing.recipientName} (${targetPhone}) | القناة: ${dispatchChannel} | الحالة: ${nextStatus} | النص: ${finalMessage.slice(0, 140)}`,
    });

    return rec;
  });

  return {
    message: updated,
    whatsappUrl,
  };
}

export async function approveAndSendWhatsAppDraft(params: {
  id: string;
  editedMessageText?: string;
  recipientPhone?: string;
  forceWebLink?: boolean;
  tenantSlug: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}) {
  return dispatchWhatsAppOutboxRecord({
    ...params,
    mode: "APPROVE_SEND",
  });
}

export async function retryWhatsAppOutboxMessage(params: {
  id: string;
  tenantSlug: string;
  editedMessageText?: string;
  forceRetryDeadLetter?: boolean;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}) {
  return dispatchWhatsAppOutboxRecord({
    id: params.id,
    tenantSlug: params.tenantSlug,
    editedMessageText: params.editedMessageText,
    forceRetryDeadLetter: params.forceRetryDeadLetter,
    mode: "RETRY",
    actor: params.actor,
  });
}

/**
 * Processes due `FAILED` WhatsApp outbox messages whose backoff window (`nextRetryAt`) has elapsed,
 * advancing exhausted messages to `DEAD_LETTER`.
 */
export async function processRetryableWhatsAppOutbox(params: {
  tenantSlug: string;
  maxBatch?: number;
  now?: Date;
  maxRetries?: number;
  backoffSeconds?: readonly number[];
  actor?: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<{
  processed: number;
  sent: number;
  failed: number;
  deadLettered: number;
  deferred: number;
}> {
  const now = params.now ?? new Date();
  const maxBatch = Math.max(1, Math.min(100, params.maxBatch ?? 20));
  const maxRetries = params.maxRetries ?? WHATSAPP_OUTBOX_MAX_RETRIES;
  const actor = params.actor ?? {
    userDisplay: "نظام إعادة إرسال الواتساب",
    userRole: "SYSTEM",
  };

  const candidates = await prisma.whatsAppOutboxMessage.findMany({
    where: {
      tenantSlug: { in: buildTenantSlugVariants(params.tenantSlug) },
      status: "FAILED",
      dispatchChannel: "GATEWAY_API",
      retryCount: { lt: maxRetries },
    },
    orderBy: { updatedAt: "asc" },
    take: maxBatch,
  });

  let processed = 0;
  let sent = 0;
  let failed = 0;
  let deadLettered = 0;
  let deferred = 0;

  for (const row of candidates) {
    const meta = parseWhatsAppRetryPolicyMeta(row.providerResponseJson);
    if (meta?.nextRetryAt) {
      const dueAt = new Date(meta.nextRetryAt);
      if (Number.isFinite(dueAt.getTime()) && dueAt.getTime() > now.getTime()) {
        deferred += 1;
        continue;
      }
    }
    try {
      const res = await dispatchWhatsAppOutboxRecord({
        id: row.id,
        tenantSlug: params.tenantSlug,
        maxRetries,
        backoffSeconds: params.backoffSeconds,
        mode: "RETRY",
        actor,
      });
      processed += 1;
      if (res.message.status === "SENT" || res.message.status === "APPROVED_SENT") {
        sent += 1;
      } else if (res.message.status === "DEAD_LETTER") {
        deadLettered += 1;
      } else {
        failed += 1;
      }
    } catch {
      deferred += 1;
    }
  }

  return { processed, sent, failed, deadLettered, deferred };
}

/**
 * After a parent business transaction commits, dispatches queued messages automatically
 * when `dispatchPolicy === "AUTO_EVENT_RULES"`. Never throws back into business callers.
 */
export async function triggerAutoWhatsAppAfterCommit(
  tenantSlug: string,
  target: string | { id: string; status?: string | null } | null | undefined
) {
  try {
    const id = typeof target === "string" ? target : target?.id;
    if (!id) return null;
    const status = typeof target === "string" ? null : target?.status;
    if (status && status !== "QUEUED") return null;

    const fresh = await prisma.whatsAppOutboxMessage.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
    if (!fresh || fresh.status !== "QUEUED") return null;

    return await dispatchWhatsAppOutboxRecord({
      id: fresh.id,
      tenantSlug,
      mode: "AUTO_DISPATCH",
      actor: {
        userDisplay: "نظام الإشعارات التلقائي",
        userRole: "SYSTEM",
      },
    });
  } catch {
    return null;
  }
}

export async function sendQuickWhatsAppMessage(params: {
  tenantSlug: string;
  eventType?: WhatsAppEventType;
  recipientName: string;
  recipientPhone: string;
  messageText: string;
  clientAccountId?: string | null;
  customerId?: string | null;
  requestId?: string | null;
  forceWebLink?: boolean;
  metadata?: Record<string, unknown>;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}) {
  const draft = await createWhatsAppDraftTx(prisma, {
    tenantSlug: params.tenantSlug,
    eventType: params.eventType || "CUSTOM",
    clientAccountId: params.clientAccountId ?? null,
    customerId: params.customerId ?? null,
    requestId: params.requestId ?? null,
    recipientName: params.recipientName,
    recipientPhone: params.recipientPhone,
    explicitMessageText: params.messageText,
    metadata: params.metadata,
    forceCreate: true,
  });
  if (!draft) {
    throw new Error("WHATSAPP_DRAFT_CREATION_FAILED");
  }
  return dispatchWhatsAppOutboxRecord({
    id: draft.id,
    tenantSlug: params.tenantSlug,
    editedMessageText: params.messageText,
    recipientPhone: params.recipientPhone,
    forceWebLink: params.forceWebLink,
    mode: "APPROVE_SEND",
    actor: params.actor,
  });
}

export async function skipWhatsAppDraft(params: {
  id: string;
  reason?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}) {
  const existing = await prisma.whatsAppOutboxMessage.findUnique({ where: { id: params.id } });
  if (!existing) throw new Error("WHATSAPP_DRAFT_NOT_FOUND");

  return prisma.$transaction(async (tx) => {
    const updated = await tx.whatsAppOutboxMessage.update({
      where: { id: existing.id },
      data: {
        status: "SKIPPED",
        skippedReason: params.reason?.trim() || "تم التجاهل بواسطة الموظف",
        approvedByUserId: params.actor.userId ?? null,
        approvedByName: params.actor.userDisplay,
        approvedAt: new Date(),
      },
    });

    await appendAuditLogTx(tx, {
      userId: params.actor.userId,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: "WHATSAPP_SKIPPED",
      entityReference: existing.draftNumber,
      details: `تجاهل مسودة واتساب (${existing.recipientName}): ${updated.skippedReason}`,
    });

    return updated;
  });
}

export function verifyWhatsAppWebhookHmacSha256(params: {
  rawBody: string;
  signatureHeader: string | null | undefined;
  secret: string;
}): boolean {
  const secret = params.secret.trim();
  const rawSig = (params.signatureHeader || "").trim();
  if (!secret || !rawSig) return false;
  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(params.rawBody, "utf8")
    .digest("hex");
  const normalized = rawSig.toLowerCase().startsWith("sha256=")
    ? rawSig.slice(7).trim().toLowerCase()
    : rawSig.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(normalized, "hex"));
  } catch {
    return false;
  }
}

export function verifyWhatsAppVerifyToken(expected: string, provided: string | null | undefined): boolean {
  const exp = expected.trim();
  const got = (provided || "").trim();
  if (!exp || !got) return false;
  const a = Buffer.from(exp, "utf8");
  const b = Buffer.from(got, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
