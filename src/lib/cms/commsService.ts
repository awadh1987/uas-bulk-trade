import dns from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";
import { defaultPrisma } from "@/lib/prisma";
import { assertSafeOutboundUrl, isForbiddenIp } from "@/lib/security/ssrfGuard";
import { sanitizePlainText } from "@/lib/security/safeUrl";
import { CmsValidationError, getOrSeedMasterSettings, updateMasterSettings } from "./cmsService";
import {
  COMMS_SECRET_MASK,
  encryptCommsSecret,
  isMaskedOrBlankSecret,
} from "./commsCrypto";
import {
  DEFAULT_EMAIL_TEMPLATES,
  EMAIL_TEMPLATE_KEYS,
  renderSafeEmailTemplate,
  sanitizeEmailHtml,
  type EmailTemplateKey,
} from "./emailTemplateEngine";
import type {
  CommsChannel,
  CommsProvider,
  CommsScope,
  CommunicationGatewaySettingDto,
  EmailBrandingDto,
  EmailTemplateDto,
  RecoveryChannelsDto,
} from "./cmsTypes";

const ALLOWED_CHANNELS = new Set<CommsChannel>(["SMTP", "SMS"]);
const ALLOWED_SCOPES = new Set<CommsScope>(["PLATFORM", "TENANT"]);
const SMTP_PROVIDERS = new Set<CommsProvider>(["smtp", "sendgrid"]);
const SMS_PROVIDERS = new Set<CommsProvider>(["twilio", "unifonic", "taqnyat", "custom_http"]);
const ALLOWED_TEMPLATE_KEYS = new Set<string>(EMAIL_TEMPLATE_KEYS);

const FORBIDDEN_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
]);

/**
 * Validates an SMTP hostname/IP against SSRF: rejects loopback, RFC1918 private,
 * link-local (169.254/16, fe80::/10), CGNAT (100.64/10), metadata hostnames,
 * and hostnames whose DNS resolves to any forbidden IP.
 */
export async function assertSafeSmtpHost(
  rawHost: string,
  resolver?: (host: string) => Promise<Array<{ address: string }>>
): Promise<string> {
  const host = String(rawHost || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host || host.length > 253 || /[\s/\\@\x00-\x1f\x7f]/.test(host)) {
    throw new CmsValidationError("Invalid SMTP hostname.", 400, "INVALID_SMTP_HOST");
  }
  if (
    FORBIDDEN_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal")
  ) {
    throw new CmsValidationError(
      `SSRF_BLOCKED: Forbidden SMTP hostname '${host}'.`,
      400,
      "SSRF_BLOCKED"
    );
  }
  if (net.isIP(host)) {
    if (isForbiddenIp(host)) {
      throw new CmsValidationError(
        `SSRF_BLOCKED: Private or loopback SMTP IP '${host}' is not allowed.`,
        400,
        "SSRF_BLOCKED"
      );
    }
    return host;
  }

  const lookup =
    resolver || (async (h: string) => dns.lookup(h, { all: true, verbatim: true }));
  let records: Array<{ address: string }>;
  try {
    records = await lookup(host);
  } catch {
    throw new CmsValidationError("SMTP host could not be resolved via DNS.", 400, "DNS_LOOKUP_FAILED");
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new CmsValidationError("SMTP host resolved to no addresses.", 400, "DNS_LOOKUP_FAILED");
  }
  for (const rec of records) {
    if (isForbiddenIp(rec.address)) {
      throw new CmsValidationError(
        "SSRF_BLOCKED: SMTP host resolves to a private, loopback, link-local, or CGNAT IP.",
        400,
        "SSRF_BLOCKED"
      );
    }
  }
  return host;
}

function buildGatewayAad(scope: string, tenantId: string | null, channel: string): string {
  return `${scope}|${tenantId || "platform"}|${channel}`;
}

function safeJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function mapGateway(row: {
  id: string;
  scope: string;
  tenantId: string | null;
  channel: string;
  provider: string;
  senderIdentity: string;
  hostOrUrl: string;
  port: number | null;
  username: string;
  useTls: boolean;
  configJson: string;
  secretEncrypted: string | null;
  isActive: boolean;
  lastTestAt: Date | null;
  lastTestStatus: string | null;
  lastTestSummary: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}): CommunicationGatewaySettingDto {
  const hasSecret = Boolean(row.secretEncrypted && row.secretEncrypted.length > 0);
  return {
    id: row.id,
    scope: row.scope === "TENANT" ? "TENANT" : "PLATFORM",
    tenantId: row.tenantId,
    channel: row.channel === "SMS" ? "SMS" : "SMTP",
    provider: row.provider as CommsProvider,
    senderIdentity: row.senderIdentity,
    hostOrUrl: row.hostOrUrl,
    port: row.port,
    username: row.username,
    useTls: row.useTls,
    config: safeJsonObject(row.configJson),
    hasSecret,
    secretMask: hasSecret ? COMMS_SECRET_MASK : null,
    isActive: row.isActive,
    lastTestAt: row.lastTestAt ? row.lastTestAt.toISOString() : null,
    lastTestStatus:
      row.lastTestStatus === "success" || row.lastTestStatus === "failed"
        ? row.lastTestStatus
        : null,
    lastTestSummary: row.lastTestSummary,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapTemplate(row: {
  id: string;
  scope: string;
  tenantId: string;
  templateKey: string;
  subjectAr: string;
  subjectEn: string;
  bodyHtmlAr: string;
  bodyHtmlEn: string;
  isActive: boolean;
  updatedBy: string | null;
  updatedAt: Date;
}): EmailTemplateDto {
  return {
    id: row.id,
    scope: row.scope === "TENANT" ? "TENANT" : "PLATFORM",
    tenantId: row.tenantId,
    templateKey: row.templateKey,
    subjectAr: row.subjectAr,
    subjectEn: row.subjectEn,
    bodyHtmlAr: row.bodyHtmlAr,
    bodyHtmlEn: row.bodyHtmlEn,
    isActive: row.isActive,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listGatewaySettings(filters: {
  scope?: string | null;
  channel?: string | null;
  tenantId?: string | null;
}): Promise<CommunicationGatewaySettingDto[]> {
  const where: Record<string, unknown> = {};
  const scope = String(filters.scope || "").trim().toUpperCase();
  if (ALLOWED_SCOPES.has(scope as CommsScope)) where.scope = scope;

  const channel = String(filters.channel || "").trim().toUpperCase();
  if (ALLOWED_CHANNELS.has(channel as CommsChannel)) where.channel = channel;

  const tenantId = String(filters.tenantId || "").trim();
  if (tenantId) where.tenantId = tenantId;

  const rows = await defaultPrisma.communicationGatewaySetting.findMany({
    where,
    orderBy: [{ scope: "asc" }, { channel: "asc" }, { createdAt: "desc" }],
  });
  return rows.map(mapGateway);
}

export async function createGatewaySetting(
  body: Record<string, unknown>,
  actorEmail: string
): Promise<CommunicationGatewaySettingDto> {
  const scope: CommsScope =
    String(body.scope || "PLATFORM").trim().toUpperCase() === "TENANT"
      ? "TENANT"
      : "PLATFORM";
  const channel: CommsChannel =
    String(body.channel || "SMTP").trim().toUpperCase() === "SMS" ? "SMS" : "SMTP";
  const tenantId =
    scope === "TENANT" ? sanitizePlainText(body.tenantId, 100) || null : null;
  if (scope === "TENANT" && !tenantId) {
    throw new CmsValidationError(
      "tenantId is required when scope is TENANT.",
      400,
      "MISSING_TENANT_ID"
    );
  }

  const rawProvider = String(body.provider || (channel === "SMTP" ? "smtp" : "custom_http"))
    .trim()
    .toLowerCase() as CommsProvider;
  if (channel === "SMTP" && !SMTP_PROVIDERS.has(rawProvider)) {
    throw new CmsValidationError("Unsupported SMTP provider.", 400, "INVALID_PROVIDER");
  }
  if (channel === "SMS" && !SMS_PROVIDERS.has(rawProvider)) {
    throw new CmsValidationError("Unsupported SMS provider.", 400, "INVALID_PROVIDER");
  }

  const senderIdentity = sanitizePlainText(body.senderIdentity, 255);
  if (!senderIdentity) {
    throw new CmsValidationError("senderIdentity is required.", 400, "MISSING_SENDER");
  }

  const hostOrUrl = String(body.hostOrUrl || "").trim().slice(0, 500);
  if (hostOrUrl) {
    if (channel === "SMTP") {
      if (/^https:\/\//i.test(hostOrUrl)) {
        try {
          await assertSafeOutboundUrl(hostOrUrl, { allowHttp: false });
        } catch (err) {
          throw new CmsValidationError(
            err instanceof Error ? err.message : "SSRF_BLOCKED",
            400,
            "SSRF_BLOCKED"
          );
        }
      } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(hostOrUrl)) {
        throw new CmsValidationError(
          "SSRF_BLOCKED: Non-HTTPS URL schemes are not allowed for SMTP gateways.",
          400,
          "SSRF_BLOCKED"
        );
      } else {
        await assertSafeSmtpHost(hostOrUrl);
      }
    } else {
      if (!/^https:\/\//i.test(hostOrUrl)) {
        throw new CmsValidationError(
          "SSRF_BLOCKED: SMS gateway endpoints must use a valid public https:// URL.",
          400,
          "SSRF_BLOCKED"
        );
      }
      try {
        await assertSafeOutboundUrl(hostOrUrl, { allowHttp: false });
      } catch (err) {
        throw new CmsValidationError(
          err instanceof Error ? err.message : "SSRF_BLOCKED",
          400,
          "SSRF_BLOCKED"
        );
      }
    }
  }

  const port =
    body.port !== undefined && body.port !== null && String(body.port).trim() !== ""
      ? Math.floor(Number(body.port))
      : channel === "SMTP"
      ? 587
      : null;
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new CmsValidationError("Port must be between 1 and 65535.", 400, "INVALID_PORT");
  }

  const rawSecret = typeof body.secret === "string" ? body.secret : "";
  const aad = buildGatewayAad(scope, tenantId, channel);
  const secretEncrypted = !isMaskedOrBlankSecret(rawSecret)
    ? encryptCommsSecret(rawSecret, aad)
    : null;

  const configObj =
    body.config && typeof body.config === "object" && !Array.isArray(body.config)
      ? body.config
      : {};

  const created = await defaultPrisma.communicationGatewaySetting.create({
    data: {
      scope,
      tenantId,
      channel,
      provider: rawProvider,
      senderIdentity,
      hostOrUrl,
      port,
      username: sanitizePlainText(body.username, 255),
      useTls: body.useTls !== undefined ? Boolean(body.useTls) : true,
      configJson: JSON.stringify(configObj),
      secretEncrypted,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
      createdBy: sanitizePlainText(actorEmail, 160),
      updatedBy: sanitizePlainText(actorEmail, 160),
    },
  });

  return mapGateway(created);
}

export async function updateGatewaySetting(
  body: Record<string, unknown>,
  actorEmail: string
): Promise<CommunicationGatewaySettingDto> {
  const id = String(body.id || "").trim();
  if (!id) throw new CmsValidationError("Gateway setting id is required.", 400, "MISSING_ID");

  const existing = await defaultPrisma.communicationGatewaySetting.findUnique({
    where: { id },
  });
  if (!existing) {
    throw new CmsValidationError("Gateway setting not found.", 404, "NOT_FOUND");
  }

  const channel: CommsChannel = existing.channel === "SMS" ? "SMS" : "SMTP";
  const scope: CommsScope = existing.scope === "TENANT" ? "TENANT" : "PLATFORM";
  const data: Record<string, unknown> = { updatedBy: sanitizePlainText(actorEmail, 160) };

  if (body.senderIdentity !== undefined) {
    const sender = sanitizePlainText(body.senderIdentity, 255);
    if (!sender) throw new CmsValidationError("senderIdentity cannot be empty.", 400, "MISSING_SENDER");
    data.senderIdentity = sender;
  }
  if (body.hostOrUrl !== undefined) {
    const hostOrUrl = String(body.hostOrUrl || "").trim().slice(0, 500);
    if (hostOrUrl) {
      if (channel === "SMTP") {
        if (/^https:\/\//i.test(hostOrUrl)) {
          try {
            await assertSafeOutboundUrl(hostOrUrl, { allowHttp: false });
          } catch (err) {
            throw new CmsValidationError(
              err instanceof Error ? err.message : "SSRF_BLOCKED",
              400,
              "SSRF_BLOCKED"
            );
          }
        } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(hostOrUrl)) {
          throw new CmsValidationError(
            "SSRF_BLOCKED: Non-HTTPS URL schemes are not allowed for SMTP gateways.",
            400,
            "SSRF_BLOCKED"
          );
        } else {
          await assertSafeSmtpHost(hostOrUrl);
        }
      } else {
        if (!/^https:\/\//i.test(hostOrUrl)) {
          throw new CmsValidationError(
            "SSRF_BLOCKED: SMS gateway endpoints must use a valid public https:// URL.",
            400,
            "SSRF_BLOCKED"
          );
        }
        try {
          await assertSafeOutboundUrl(hostOrUrl, { allowHttp: false });
        } catch (err) {
          throw new CmsValidationError(
            err instanceof Error ? err.message : "SSRF_BLOCKED",
            400,
            "SSRF_BLOCKED"
          );
        }
      }
    }
    data.hostOrUrl = hostOrUrl;
  }
  if (body.port !== undefined) {
    if (body.port === null || String(body.port).trim() === "") {
      data.port = null;
    } else {
      const port = Math.floor(Number(body.port));
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new CmsValidationError("Port must be between 1 and 65535.", 400, "INVALID_PORT");
      }
      data.port = port;
    }
  }
  if (body.username !== undefined) data.username = sanitizePlainText(body.username, 255);
  if (body.useTls !== undefined) data.useTls = Boolean(body.useTls);
  if (body.isActive !== undefined) data.isActive = Boolean(body.isActive);
  if (body.config !== undefined && typeof body.config === "object" && !Array.isArray(body.config)) {
    data.configJson = JSON.stringify(body.config);
  }

  // Strictly preserve existing encrypted secret when omitted or equal to mask!
  if (body.clearSecret === true) {
    data.secretEncrypted = null;
  } else if (typeof body.secret === "string" && !isMaskedOrBlankSecret(body.secret)) {
    const aad = buildGatewayAad(scope, existing.tenantId, channel);
    data.secretEncrypted = encryptCommsSecret(body.secret, aad);
  }

  const updated = await defaultPrisma.communicationGatewaySetting.update({
    where: { id },
    data,
  });
  return mapGateway(updated);
}

export async function deleteGatewaySetting(id: string): Promise<boolean> {
  const cleanId = String(id || "").trim();
  if (!cleanId) throw new CmsValidationError("Gateway setting id is required.", 400, "MISSING_ID");
  const res = await defaultPrisma.communicationGatewaySetting.deleteMany({
    where: { id: cleanId },
  });
  return res.count > 0;
}

function testTcpConnect(host: string, port: number, useDirectTls: boolean, timeoutMs = 5000): Promise<number> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(Date.now() - startedAt);
    };

    const socket = useDirectTls
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true })
      : net.createConnection({ host, port });

    socket.setTimeout(timeoutMs);
    socket.on("connect", () => done());
    socket.on("secureConnect", () => done());
    socket.on("timeout", () => done(new Error("Connection timed out")));
    socket.on("error", () => done(new Error("Gateway connection failed")));
  });
}

/**
 * SSRF-protected, banner-safe connectivity probe.
 * Returns sanitized pass/fail status and latency only — never raw SMTP banners
 * or upstream HTTP response bodies.
 */
export async function testCommunicationGateway(id: string): Promise<{
  ok: boolean;
  status: "success" | "failed";
  latencyMs: number;
  summary: string;
}> {
  const cleanId = String(id || "").trim();
  if (!cleanId) throw new CmsValidationError("Gateway setting id is required.", 400, "MISSING_ID");

  const row = await defaultPrisma.communicationGatewaySetting.findUnique({
    where: { id: cleanId },
  });
  if (!row) {
    throw new CmsValidationError("Gateway setting not found.", 404, "NOT_FOUND");
  }

  let ok = false;
  let latencyMs = 0;
  let summary = "";

  try {
    if (row.channel === "SMTP") {
      if (!row.hostOrUrl) {
        throw new Error("SMTP host is not configured");
      }
      const safeHost = await assertSafeSmtpHost(row.hostOrUrl);
      const port = row.port || 587;
      latencyMs = await testTcpConnect(safeHost, port, port === 465, 5000);
      ok = true;
      summary = `SMTP endpoint reachable (${latencyMs} ms)`;
    } else {
      if (!row.hostOrUrl) {
        throw new Error("SMS endpoint URL is not configured");
      }
      const safeUrl = await assertSafeOutboundUrl(row.hostOrUrl, { allowHttp: false });
      const startedAt = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch(safeUrl.toString(), {
          method: "HEAD",
          redirect: "error",
          signal: ctrl.signal,
        });
        latencyMs = Date.now() - startedAt;
        // Never leak upstream body or headers — sanitized reachability summary only
        ok = res.status < 500;
        summary = ok
          ? `SMS gateway reachable (${latencyMs} ms)`
          : `SMS gateway returned server error (${latencyMs} ms)`;
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (err) {
    ok = false;
    summary =
      err instanceof CmsValidationError && err.code === "SSRF_BLOCKED"
        ? "Blocked by SSRF policy (private/loopback target rejected)"
        : "Gateway probe failed (sanitized)";
  }

  await defaultPrisma.communicationGatewaySetting.update({
    where: { id: cleanId },
    data: {
      lastTestAt: new Date(),
      lastTestStatus: ok ? "success" : "failed",
      lastTestSummary: summary,
    },
  });

  return {
    ok,
    status: ok ? "success" : "failed",
    latencyMs,
    summary,
  };
}

export async function listEmailTemplates(filters: {
  scope?: string | null;
  tenantId?: string | null;
}): Promise<EmailTemplateDto[]> {
  const scope: CommsScope =
    String(filters.scope || "PLATFORM").trim().toUpperCase() === "TENANT"
      ? "TENANT"
      : "PLATFORM";
  const tenantId = scope === "TENANT" ? sanitizePlainText(filters.tenantId, 100) : "";

  const rows = await defaultPrisma.emailTemplate.findMany({
    where: { scope, tenantId },
    orderBy: [{ templateKey: "asc" }],
  });

  const byKey = new Map(rows.map((r) => [r.templateKey, mapTemplate(r)]));
  if (scope === "PLATFORM") {
    for (const def of DEFAULT_EMAIL_TEMPLATES) {
      if (!byKey.has(def.templateKey)) {
        byKey.set(def.templateKey, {
          id: `default-${def.templateKey}`,
          scope: "PLATFORM",
          tenantId: "",
          templateKey: def.templateKey,
          subjectAr: def.subjectAr,
          subjectEn: def.subjectEn,
          bodyHtmlAr: def.bodyHtmlAr,
          bodyHtmlEn: def.bodyHtmlEn,
          isActive: true,
          updatedBy: null,
          updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
        });
      }
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.templateKey.localeCompare(b.templateKey));
}

export async function upsertEmailTemplate(
  body: Record<string, unknown>,
  actorEmail: string
): Promise<EmailTemplateDto> {
  const scope: CommsScope =
    String(body.scope || "PLATFORM").trim().toUpperCase() === "TENANT"
      ? "TENANT"
      : "PLATFORM";
  const tenantId = scope === "TENANT" ? sanitizePlainText(body.tenantId, 100) : "";
  if (scope === "TENANT" && !tenantId) {
    throw new CmsValidationError("tenantId is required for TENANT templates.", 400, "MISSING_TENANT_ID");
  }

  const templateKey = String(body.templateKey || "").trim().toLowerCase() as EmailTemplateKey;
  if (!ALLOWED_TEMPLATE_KEYS.has(templateKey)) {
    throw new CmsValidationError(
      `Unsupported templateKey '${templateKey}'.`,
      400,
      "INVALID_TEMPLATE_KEY"
    );
  }

  const subjectAr = sanitizePlainText(body.subjectAr, 240);
  const subjectEn = sanitizePlainText(body.subjectEn, 240);
  const bodyHtmlAr = sanitizeEmailHtml(String(body.bodyHtmlAr ?? ""));
  const bodyHtmlEn = sanitizeEmailHtml(String(body.bodyHtmlEn ?? ""));
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : true;

  const saved = await defaultPrisma.emailTemplate.upsert({
    where: {
      scope_tenantId_templateKey: { scope, tenantId, templateKey },
    },
    update: {
      subjectAr: subjectAr || subjectEn,
      subjectEn: subjectEn || subjectAr,
      bodyHtmlAr,
      bodyHtmlEn,
      isActive,
      updatedBy: sanitizePlainText(actorEmail, 160),
    },
    create: {
      scope,
      tenantId,
      templateKey,
      subjectAr: subjectAr || subjectEn,
      subjectEn: subjectEn || subjectAr,
      bodyHtmlAr,
      bodyHtmlEn,
      isActive,
      updatedBy: sanitizePlainText(actorEmail, 160),
    },
  });

  return mapTemplate(saved);
}

export async function deleteEmailTemplate(id: string): Promise<boolean> {
  const cleanId = String(id || "").trim();
  if (!cleanId) throw new CmsValidationError("Template id is required.", 400, "MISSING_ID");
  const res = await defaultPrisma.emailTemplate.deleteMany({ where: { id: cleanId } });
  return res.count > 0;
}

export async function previewEmailTemplatePayload(body: Record<string, unknown>) {
  const settings = await getOrSeedMasterSettings();
  const locale = body.locale === "en" ? "en" : "ar";
  const subjectRaw = String(
    locale === "en" ? body.subjectEn || "" : body.subjectAr || ""
  );
  const bodyRaw = String(
    locale === "en" ? body.bodyHtmlEn || "" : body.bodyHtmlAr || ""
  );
  const variables =
    body.variables && typeof body.variables === "object" && !Array.isArray(body.variables)
      ? (body.variables as Record<string, unknown>)
      : {};

  return renderSafeEmailTemplate(bodyRaw, variables, {
    dir: locale === "en" ? "ltr" : "rtl",
    subject: subjectRaw,
    headerHtml: settings.emailHeaderHtml,
    footerHtml: settings.emailFooterHtml,
  });
}

export async function getEmailBranding(): Promise<EmailBrandingDto> {
  const s = await getOrSeedMasterSettings();
  return {
    emailHeaderHtml: s.emailHeaderHtml,
    emailFooterHtml: s.emailFooterHtml,
    emailFromNameAr: s.emailFromNameAr,
    emailFromNameEn: s.emailFromNameEn,
  };
}

export async function updateEmailBranding(
  body: Record<string, unknown>,
  actorEmail: string
): Promise<EmailBrandingDto> {
  const s = await updateMasterSettings(
    {
      emailHeaderHtml: body.emailHeaderHtml ?? "",
      emailFooterHtml: body.emailFooterHtml ?? "",
      emailFromNameAr: body.emailFromNameAr,
      emailFromNameEn: body.emailFromNameEn,
    },
    actorEmail
  );
  return {
    emailHeaderHtml: s.emailHeaderHtml,
    emailFooterHtml: s.emailFooterHtml,
    emailFromNameAr: s.emailFromNameAr,
    emailFromNameEn: s.emailFromNameEn,
  };
}

export async function getRecoveryChannels(): Promise<RecoveryChannelsDto> {
  const s = await getOrSeedMasterSettings();
  return {
    emailRecoveryEnabled: s.emailRecoveryEnabled,
    smsRecoveryEnabled: s.smsRecoveryEnabled,
  };
}

export async function updateRecoveryChannels(
  body: Record<string, unknown>,
  actorEmail: string
): Promise<RecoveryChannelsDto> {
  const s = await updateMasterSettings(
    {
      ...(body.emailRecoveryEnabled !== undefined
        ? { emailRecoveryEnabled: Boolean(body.emailRecoveryEnabled) }
        : {}),
      ...(body.smsRecoveryEnabled !== undefined
        ? { smsRecoveryEnabled: Boolean(body.smsRecoveryEnabled) }
        : {}),
    },
    actorEmail
  );
  return {
    emailRecoveryEnabled: s.emailRecoveryEnabled,
    smsRecoveryEnabled: s.smsRecoveryEnabled,
  };
}
