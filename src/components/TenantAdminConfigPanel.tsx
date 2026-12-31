"use client";

import React, { useId, useCallback, useEffect, useState } from "react";
import {
  Activity,
  Building2,
  Check,
  Copy,
  Database,
  Globe2,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import { safeFetchJson, sanitizeHeaderValue } from "@/lib/apiClient";
import {
  extractCloudRootDomainFromOriginOrHost,
  LEGACY_CLOUD_DOMAIN,
} from "@/lib/serverConnection";
import {
  DEFAULT_TAGLINE_AR,
  DEFAULT_TAGLINE_EN,
  resolveEffectiveBrandInfo,
} from "@/lib/branding";
import type { TenantBrandAssetKind } from "@/lib/brandingAssets";
import { PhoneContactInput } from "@/components/PhoneContactInput";
import { WorkspaceWebhooksPanel } from "@/components/WorkspaceWebhooksPanel";
import type { TenantWhatsAppSettingsPublic } from "@/lib/whatsapp/outboxService";
import type { UasTenantAdminConfig, UasUser } from "@/types/uas";

function makeIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolveDisplayedWorkspaceUrl(
  cfg: UasTenantAdminConfig,
  customDomains: TenantCustomDomainItem[]
): string {
  const activeCustom =
    customDomains.find((d) => d.status === "ACTIVE" && d.isPrimary) ||
    customDomains.find((d) => d.status === "ACTIVE");
  if (activeCustom?.domain) {
    return `https://${activeCustom.domain.trim().toLowerCase()}`;
  }

  const rawCfgUrl = String(cfg.tenantUrl || "").trim();
  if (/^https?:\/\//i.test(rawCfgUrl)) {
    try {
      const parsed = new URL(rawCfgUrl);
      const hostname = parsed.hostname.toLowerCase();
      if (
        hostname &&
        hostname !== LEGACY_CLOUD_DOMAIN &&
        !hostname.endsWith(`.${LEGACY_CLOUD_DOMAIN}`)
      ) {
        return rawCfgUrl.replace(/\/+$/, "");
      }
    } catch {
      // Fall through to domain resolution
    }
  }

  const fromWindow =
    typeof window !== "undefined"
      ? extractCloudRootDomainFromOriginOrHost(window.location.host)
      : null;
  const envRoot = String(process.env.NEXT_PUBLIC_APP_DOMAIN || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    ?.split(":")[0]
    ?.replace(/^www\./, "");

  const rootDomain =
    fromWindow && fromWindow !== LEGACY_CLOUD_DOMAIN
      ? fromWindow
      : envRoot && envRoot !== LEGACY_CLOUD_DOMAIN
      ? envRoot
      : "trading-ye.online";

  const cleanSlug = String(cfg.slug || "").trim().toLowerCase();
  if (!cleanSlug || cleanSlug === "default") {
    return `https://${rootDomain}`;
  }
  return `https://${cleanSlug}.${rootDomain}`;
}

interface TenantAdminConfigPanelProps {
  lang: "ar" | "en";
  currentUser: UasUser;
  readOnly?: boolean;
  onRefreshState?: () => Promise<void> | void;
  onToast: (msg: string) => void;
}

interface TenantCustomDomainItem {
  id: string;
  tenantSlug: string;
  domain: string;
  verificationToken: string;
  status: string;
  sslStatus: string;
  isPrimary: boolean;
  lastCheckedAt: string | null;
  verifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  dnsInstructions: {
    cnameHost: string;
    cnameTarget: string;
    aRecordHost: string;
    aRecordIp: string;
    txtHost: string;
    txtValue: string;
    serverIp: string;
  };
}

interface TenantDbConfigDto {
  tenantSlug: string;
  dbMode: "DEDICATED_DB" | "DEDICATED_HOST_PG" | "SCHEMA" | "LOCAL_SQLITE";
  localDbHost: string | null;
  host: string | null;
  port: number;
  database: string | null;
  username: string | null;
  sslMode: "disable" | "prefer" | "require" | "verify-ca" | "verify-full";
  hasCredentials: boolean;
  maskedPassword: string;
  connectionStatus: string;
  lastTestedAt: string | null;
  lastHealthAt: string | null;
  lastError: string | null;
}

interface TenantDbHealthDto {
  ok: boolean;
  healthy: boolean;
  dbMode: string;
  localDbHost: string | null;
  connectionStatus: string;
  latencyMs: number;
  unbalanced_posted: number;
  accountCount?: number;
  periodCount?: number;
  pool?: { size: number; maxClients: number };
  error?: string;
}

export function TenantAdminConfigPanel({
  lang,
  currentUser,
  readOnly = false,
  onRefreshState,
  onToast,
}: TenantAdminConfigPanelProps) {
  const formUid = useId();
  const isAr = lang === "ar";
  const [config, setConfig] = useState<UasTenantAdminConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [previewDarkMode, setPreviewDarkMode] = useState(false);
  const [domains, setDomains] = useState<TenantCustomDomainItem[]>([]);
  const [domainsLoading, setDomainsLoading] = useState(false);
  const [domainBusyId, setDomainBusyId] = useState<string | null>(null);
  const [confirmDeleteDomain, setConfirmDeleteDomain] = useState<{ id: string; domainName: string } | null>(null);
  const [newDomainInput, setNewDomainInput] = useState("");
  const [canConfigureCustomDomains, setCanConfigureCustomDomains] = useState(true);
  const [dnsDefaults, setDnsDefaults] = useState<{
    cnameTarget: string;
    serverIp: string;
    txtPrefix: string;
  }>({
    cnameTarget: "tenants.trading-ye.online",
    serverIp: "199.247.0.53",
    txtPrefix: "_uas-verify",
  });
  const [canConfigureCustomDb, setCanConfigureCustomDb] = useState(true);
  const [dbConfig, setDbConfig] = useState<TenantDbConfigDto>({
    tenantSlug: "",
    dbMode: "DEDICATED_DB",
    localDbHost: null,
    host: "",
    port: 5432,
    database: "",
    username: "",
    sslMode: "require",
    hasCredentials: false,
    maskedPassword: "",
    connectionStatus: "UNCONFIGURED",
    lastTestedAt: null,
    lastHealthAt: null,
    lastError: null,
  });
  const [dbPasswordInput, setDbPasswordInput] = useState("");
  const [dbBusy, setDbBusy] = useState(false);
  const [dbHealth, setDbHealth] = useState<TenantDbHealthDto | null>(null);
  const [waSettings, setWaSettings] = useState<TenantWhatsAppSettingsPublic | null>(null);
  const [waStatusCounts, setWaStatusCounts] = useState<Record<string, number>>({});
  const [waFailedRows, setWaFailedRows] = useState<
    Array<{ id: string; draftNumber: string; recipientName: string; recipientPhone: string; lastError?: string | null }>
  >([]);
  const [waApiTokenInput, setWaApiTokenInput] = useState("");
  const [waWebhookSecretInput, setWaWebhookSecretInput] = useState("");
  const [waVerifyTokenInput, setWaVerifyTokenInput] = useState("");
  const [waBusy, setWaBusy] = useState(false);

  const loadWhatsAppOverview = useCallback(async () => {
    const res = await safeFetchJson<{
      success?: boolean;
      settings?: TenantWhatsAppSettingsPublic;
      statusCounts?: Record<string, number>;
      drafts?: Array<{
        id: string;
        draftNumber: string;
        recipientName: string;
        recipientPhone: string;
        status: string;
        lastError?: string | null;
      }>;
    }>("/api/whatsapp-outbox?status=ALL", {
      cache: "no-store",
      headers: {
        "x-uas-user-id": currentUser.id,
        "x-uas-role": String(currentUser.role),
        "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
      },
    });
    if (res.ok && res.data?.success) {
      if (res.data.settings) setWaSettings(res.data.settings);
      if (res.data.statusCounts) setWaStatusCounts(res.data.statusCounts);
      setWaFailedRows((res.data.drafts || []).filter((d) => d.status === "FAILED").slice(0, 5));
    }
  }, [currentUser.id, currentUser.name, currentUser.role]);

  const loadDomains = useCallback(async () => {
    setDomainsLoading(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        canConfigureCustomDomains?: boolean;
        dnsDefaults?: { cnameTarget: string; serverIp: string; txtPrefix: string };
        domains?: TenantCustomDomainItem[];
      }>("/api/tenant/domains", {
        cache: "no-store",
        headers: {
          "x-uas-user-id": currentUser.id,
          "x-uas-role": String(currentUser.role),
          "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
        },
      });
      if (res.ok && res.data?.success) {
        setDomains(Array.isArray(res.data.domains) ? res.data.domains : []);
        if (typeof res.data.canConfigureCustomDomains === "boolean") {
          setCanConfigureCustomDomains(res.data.canConfigureCustomDomains);
        }
        if (res.data.dnsDefaults) {
          setDnsDefaults(res.data.dnsDefaults);
        }
      }
    } finally {
      setDomainsLoading(false);
    }
  }, [currentUser.id, currentUser.name, currentUser.role]);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; config?: UasTenantAdminConfig }>(
        "/api/tenant/config",
        { cache: "no-store" }
      );
      if (res.ok && res.data?.config) {
        setConfig(res.data.config);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    safeFetchJson<{ success?: boolean; config?: UasTenantAdminConfig }>("/api/tenant/config", {
      cache: "no-store",
    })
      .then((res) => {
        if (active && res.ok && res.data?.config) {
          setConfig(res.data.config);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    safeFetchJson<{
      success?: boolean;
      canConfigureCustomDomains?: boolean;
      dnsDefaults?: { cnameTarget: string; serverIp: string; txtPrefix: string };
      domains?: TenantCustomDomainItem[];
    }>("/api/tenant/domains", {
      cache: "no-store",
      headers: {
        "x-uas-user-id": currentUser.id,
        "x-uas-role": String(currentUser.role),
        "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
      },
    }).then((res) => {
      if (!active || !res.ok || !res.data?.success) return;
      setDomains(Array.isArray(res.data.domains) ? res.data.domains : []);
      if (typeof res.data.canConfigureCustomDomains === "boolean") {
        setCanConfigureCustomDomains(res.data.canConfigureCustomDomains);
      }
      if (res.data.dnsDefaults) {
        setDnsDefaults(res.data.dnsDefaults);
      }
    });
    safeFetchJson<{
      success?: boolean;
      canConfigureCustomDb?: boolean;
      config?: TenantDbConfigDto;
    }>("/api/tenant/database/config", {
      cache: "no-store",
      headers: {
        "x-uas-user-id": currentUser.id,
        "x-uas-role": String(currentUser.role),
        "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
      },
    }).then((res) => {
      if (!active || !res.ok || !res.data?.success) return;
      if (typeof res.data.canConfigureCustomDb === "boolean") {
        setCanConfigureCustomDb(res.data.canConfigureCustomDb);
      }
      if (res.data.config) {
        setDbConfig(res.data.config);
      }
    });
    void Promise.resolve().then(() => loadWhatsAppOverview());
    return () => {
      active = false;
    };
  }, [currentUser.id, currentUser.name, currentUser.role, loadWhatsAppOverview]);

  async function handleSaveWhatsAppGateway() {
    if (!waSettings) return;
    setWaBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        settings?: TenantWhatsAppSettingsPublic;
        message?: string;
        error?: string;
      }>("/api/whatsapp-outbox", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-uas-user-id": currentUser.id,
          "x-uas-role": String(currentUser.role),
          "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
        },
        body: JSON.stringify({
          action: "SAVE_SETTINGS",
          provider: waSettings.provider,
          dispatchPolicy: waSettings.dispatchPolicy,
          gatewayUrl: waSettings.gatewayUrl,
          phoneNumberId: waSettings.phoneNumberId,
          twilioAccountSid: waSettings.twilioAccountSid,
          senderPhone: waSettings.senderPhone,
          defaultCountryCode: waSettings.defaultCountryCode,
          apiToken: waApiTokenInput.trim() || undefined,
          webhookSecret: waWebhookSecretInput.trim() || undefined,
          verifyToken: waVerifyTokenInput.trim() || undefined,
          isActive: waSettings.provider !== "DISABLED",
        }),
      });
      if (!res.ok || !res.data?.success) {
        onToast(res.data?.error || res.error || (isAr ? "تعذر حفظ إعدادات الواتساب" : "Failed to save WhatsApp gateway"));
        return;
      }
      if (res.data.settings) setWaSettings(res.data.settings);
      setWaApiTokenInput("");
      setWaWebhookSecretInput("");
      setWaVerifyTokenInput("");
      onToast(res.data.message || (isAr ? "✅ تم حفظ إعدادات بوابة الواتساب" : "✅ WhatsApp gateway saved"));
    } finally {
      setWaBusy(false);
    }
  }

  async function handleRetryFailedWa(id: string) {
    setWaBusy(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; message?: string; error?: string }>("/api/whatsapp-outbox", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-uas-user-id": currentUser.id,
          "x-uas-role": String(currentUser.role),
          "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
        },
        body: JSON.stringify({ action: "RETRY", id }),
      });
      onToast(res.ok ? res.data?.message || "✅ Retried" : res.data?.error || res.error || "Retry failed");
      await loadWhatsAppOverview();
    } finally {
      setWaBusy(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!config || readOnly) return;
    setSaving(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        config?: UasTenantAdminConfig;
        error?: string;
      }>("/api/tenant/config", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": makeIdempotencyKey("tenant-cfg-save"),
          "x-uas-user-id": currentUser.id,
          "x-uas-role": String(currentUser.role),
          "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
        },
        body: JSON.stringify({
          ...config,
          actor: {
            userId: currentUser.id,
            userDisplay: `${currentUser.name} (${currentUser.role})`,
            userRole: currentUser.role,
          },
        }),
      });
      if (!res.ok || !res.data?.success) {
        onToast(
          res.data?.error ||
            (isAr ? "تعذر حفظ إعدادات مساحة المنشأة" : "Failed to save workspace configuration")
        );
        return;
      }
      if (res.data.config) setConfig(res.data.config);
      onToast(
        isAr
          ? "✅ تم حفظ إعدادات مساحة المنشأة والهوية المخصصة بنجاح"
          : "✅ Company workspace configuration saved successfully"
      );
      await onRefreshState?.();
    } finally {
      setSaving(false);
    }
  }

  async function handleUploadAsset(kind: TenantBrandAssetKind, file?: File) {
    if (!file || !config || readOnly) return;
    if (file.size > 1024 * 1024) {
      onToast(isAr ? "حجم الملف يجب أن لا يتجاوز 1 ميجابايت" : "File must be <= 1 MB");
      return;
    }
    const formData = new FormData();
    formData.append("kind", kind);
    formData.append("file", file);
    formData.append(
      "actor",
      JSON.stringify({
        userId: currentUser.id,
        userDisplay: `${currentUser.name} (${currentUser.role})`,
        userRole: currentUser.role,
      })
    );
    setSaving(true);
    try {
      const res = await fetch("/api/system/branding/upload", {
        method: "POST",
        headers: {
          "x-uas-user-id": currentUser.id,
          "x-uas-role": String(currentUser.role),
          "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
        },
        body: formData,
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        assetUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.success || !data.assetUrl) {
        onToast(data.error || (isAr ? "تعذر رفع الملف" : "Upload failed"));
        return;
      }
      setConfig((prev) => {
        if (!prev) return prev;
        if (kind === "logo-light") return { ...prev, logoLightUrl: data.assetUrl };
        if (kind === "logo-dark") return { ...prev, logoDarkUrl: data.assetUrl };
        if (kind === "login-banner") return { ...prev, loginBannerUrl: data.assetUrl };
        if (kind === "favicon") return { ...prev, faviconUrl: data.assetUrl };
        return { ...prev, logoUrl: data.assetUrl || "/uas-logo.png" };
      });
      const okLabels: Record<TenantBrandAssetKind, string> = {
        logo: isAr ? "✅ تم تحديث شعار المنشأة بنجاح" : "✅ Workspace logo updated",
        "logo-light": isAr ? "✅ تم تحديث الشعار النهاري بنجاح" : "✅ Light logo updated",
        "logo-dark": isAr ? "✅ تم تحديث الشعار الليلي بنجاح" : "✅ Dark logo updated",
        favicon: isAr ? "✅ تم تحديث أيقونة تبويب المتصفح بنجاح" : "✅ Workspace favicon updated",
        "login-banner": isAr ? "✅ تم تحديث بانر صفحة الدخول بنجاح" : "✅ Login banner updated",
      };
      onToast(okLabels[kind]);
      await onRefreshState?.();
    } finally {
      setSaving(false);
    }
  }

  function handleClearAsset(
    field: "logoLightUrl" | "logoDarkUrl" | "faviconUrl" | "loginBannerUrl"
  ) {
    if (readOnly) return;
    setConfig((prev) => (prev ? { ...prev, [field]: null } : prev));
  }

  async function handleResetDefaultBranding() {
    if (!config || readOnly) return;
    setSaving(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        config?: UasTenantAdminConfig;
        error?: string;
      }>("/api/tenant/config", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": makeIdempotencyKey("tenant-cfg-reset"),
          "x-uas-user-id": currentUser.id,
          "x-uas-role": String(currentUser.role),
          "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
        },
        body: JSON.stringify({
          resetToDefaultBrand: true,
          actor: {
            userId: currentUser.id,
            userDisplay: `${currentUser.name} (${currentUser.role})`,
            userRole: currentUser.role,
          },
        }),
      });
      if (res.ok && res.data?.config) {
        setConfig(res.data.config);
        onToast(
          isAr
            ? "✅ تمت استعادة الهوية الافتراضية بنجاح"
            : "✅ Restored default branding"
        );
        await onRefreshState?.();
      } else {
        onToast(res.data?.error || (isAr ? "تعذر استعادة الهوية الافتراضية" : "Reset failed"));
      }
    } finally {
      setSaving(false);
    }
  }

  function buildDomainActorHeaders(idemPrefix: string): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "X-Idempotency-Key": makeIdempotencyKey(idemPrefix),
      "x-uas-user-id": currentUser.id,
      "x-uas-role": String(currentUser.role),
      "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
    };
  }

  function buildDomainActorBody(extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
      ...extra,
      actor: {
        userId: currentUser.id,
        userDisplay: `${currentUser.name} (${currentUser.role})`,
        userRole: currentUser.role,
      },
    });
  }

  async function handleAddDomain() {
    if (readOnly || !newDomainInput.trim()) return;
    setDomainBusyId("__adding__");
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        domain?: TenantCustomDomainItem;
        error?: string;
      }>("/api/tenant/domains", {
        method: "POST",
        headers: buildDomainActorHeaders("tenant-dom-add"),
        body: buildDomainActorBody({ domain: newDomainInput.trim() }),
      });
      if (!res.ok || !res.data?.success || !res.data.domain) {
        onToast(res.data?.error || (isAr ? "تعذر إضافة النطاق" : "Failed to add custom domain"));
        return;
      }
      setNewDomainInput("");
      await loadDomains();
      onToast(
        isAr
          ? `✅ تمت إضافة ${res.data.domain.domain} — أضف سجلات DNS ثم اضغط التحقق`
          : `✅ Added ${res.data.domain.domain} — configure DNS records then click Verify`
      );
    } finally {
      setDomainBusyId(null);
    }
  }

  async function handleVerifyDomain(id: string) {
    if (readOnly) return;
    setDomainBusyId(id);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        error?: string;
        domain?: TenantCustomDomainItem;
      }>(`/api/tenant/domains/${encodeURIComponent(id)}/verify`, {
        method: "POST",
        headers: buildDomainActorHeaders("tenant-dom-verify"),
        body: buildDomainActorBody(),
      });
      await loadDomains();
      if (res.ok && res.data?.success) {
        onToast(
          isAr
            ? "✅ تم التحقق من DNS بنجاح — النطاق جاهز للتفعيل"
            : "✅ DNS verified successfully — ready to activate"
        );
      } else {
        onToast(
          res.data?.error ||
            (isAr ? "⚠️ سجلات DNS لم تكتمل بعد" : "⚠️ DNS verification did not match yet")
        );
      }
    } finally {
      setDomainBusyId(null);
    }
  }

  async function handleActivateDomain(id: string) {
    if (readOnly) return;
    setDomainBusyId(id);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        error?: string;
        certbotWarning?: string;
        domain?: TenantCustomDomainItem;
      }>(`/api/tenant/domains/${encodeURIComponent(id)}/activate`, {
        method: "POST",
        headers: buildDomainActorHeaders("tenant-dom-activate"),
        body: buildDomainActorBody(),
      });
      await loadDomains();
      if (res.ok && res.data?.success) {
        onToast(
          res.data.certbotWarning
            ? isAr
              ? `✅ تم تفعيل النطاق على Nginx (تنبيه SSL: ${res.data.certbotWarning})`
              : `✅ Activated Nginx host (SSL notice: ${res.data.certbotWarning})`
            : isAr
            ? "✅ تم تفعيل النطاق المخصص بنجاح"
            : "✅ Custom domain activated successfully"
        );
      } else {
        onToast(
          res.data?.error ||
            (isAr ? "تعذر تفعيل النطاق المخصص" : "Failed to activate custom domain")
        );
      }
    } finally {
      setDomainBusyId(null);
    }
  }

  function handleDeleteDomain(id: string, domainName: string) {
    if (readOnly) return;
    setConfirmDeleteDomain({ id, domainName });
  }

  async function executeDeleteDomain(id: string, domainName: string) {
    void domainName;
    setDomainBusyId(id);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string }>(
        `/api/tenant/domains/${encodeURIComponent(id)}`,
        {
          method: "DELETE",
          headers: buildDomainActorHeaders("tenant-dom-del"),
          body: buildDomainActorBody(),
        }
      );
      await loadDomains();
      if (res.ok && res.data?.success) {
        onToast(
          isAr ? `🗑️ تم حذف النطاق ${domainName}` : `🗑️ Removed domain ${domainName}`
        );
      } else {
        onToast(
          res.data?.error || (isAr ? "تعذر حذف النطاق" : "Failed to delete custom domain")
        );
      }
    } finally {
      setDomainBusyId(null);
    }
  }

  function handleCopyText(val: string, label: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(val);
    }
    onToast(isAr ? `تم نسخ ${label}` : `Copied ${label}`);
  }

  async function refreshDbHealth() {
    setDbBusy(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; health?: TenantDbHealthDto }>(
        "/api/tenant/database/health",
        {
          cache: "no-store",
          headers: {
            "x-uas-user-id": currentUser.id,
            "x-uas-role": String(currentUser.role),
            "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
          },
        }
      );
      if (res.data?.health) {
        setDbHealth(res.data.health);
      }
    } finally {
      setDbBusy(false);
    }
  }

  async function handleSaveDbConfig() {
    if (readOnly) return;
    setDbBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        config?: TenantDbConfigDto;
        error?: string;
      }>("/api/tenant/database/config", {
        method: "PUT",
        headers: buildDomainActorHeaders("tenant-db-save"),
        body: buildDomainActorBody({
          dbMode: dbConfig.dbMode,
          localDbHost: dbConfig.localDbHost || null,
          host: dbConfig.host,
          port: dbConfig.port,
          database: dbConfig.database,
          username: dbConfig.username,
          sslMode: dbConfig.sslMode,
          ...(dbPasswordInput.trim() ? { password: dbPasswordInput } : {}),
        }),
      });
      if (!res.ok || !res.data?.success || !res.data.config) {
        onToast(
          res.data?.error ||
            (isAr ? "تعذر حفظ إعدادات قاعدة البيانات" : "Failed to save DB settings")
        );
        return;
      }
      setDbConfig(res.data.config);
      setDbPasswordInput("");
      onToast(
        isAr
          ? "✅ تم حفظ إعدادات قاعدة البيانات والمضيف المحلي"
          : "✅ Database & Local DB Host settings saved"
      );
    } finally {
      setDbBusy(false);
    }
  }

  async function handleTestDbConnection() {
    if (readOnly) return;
    setDbBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        latencyMs?: number;
        pgVersionNum?: number;
        sslActive?: boolean;
        config?: TenantDbConfigDto;
        error?: string;
      }>("/api/tenant/database/test", {
        method: "POST",
        headers: buildDomainActorHeaders("tenant-db-test"),
        body: buildDomainActorBody({
          host: dbConfig.host,
          port: dbConfig.port,
          database: dbConfig.database,
          username: dbConfig.username,
          sslMode: dbConfig.sslMode,
          ...(dbPasswordInput.trim() ? { password: dbPasswordInput } : {}),
        }),
      });
      if (res.data?.config) setDbConfig(res.data.config);
      if (res.ok && res.data?.success) {
        onToast(
          isAr
            ? `✅ الاتصال ناجح (${res.data.latencyMs}ms • PG ${res.data.pgVersionNum})`
            : `✅ Connection verified (${res.data.latencyMs}ms • PG ${res.data.pgVersionNum})`
        );
      } else {
        onToast(res.data?.error || (isAr ? "فشل اختبار الاتصال" : "Connection test failed"));
      }
    } finally {
      setDbBusy(false);
    }
  }

  async function handleProvisionDb() {
    if (readOnly) return;
    setDbBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        accountsSeeded?: number;
        periodsSeeded?: number;
        config?: TenantDbConfigDto;
        error?: string;
      }>("/api/tenant/database/provision", {
        method: "POST",
        headers: buildDomainActorHeaders("tenant-db-prov"),
        body: buildDomainActorBody(),
      });
      if (res.data?.config) setDbConfig(res.data.config);
      if (res.ok && res.data?.success) {
        onToast(
          isAr
            ? `✅ تمت التهيئة (${res.data.accountsSeeded} حساب • ${res.data.periodsSeeded} فترة محاسبية)`
            : `✅ Provisioned schema & baseline (${res.data.accountsSeeded} accounts, ${res.data.periodsSeeded} periods)`
        );
        await refreshDbHealth();
      } else {
        onToast(res.data?.error || (isAr ? "تعذرت التهيئة" : "Provisioning failed"));
      }
    } finally {
      setDbBusy(false);
    }
  }

  if (loading && !config) {
    return (
      <div className="card-surface rounded-2xl p-6 text-xs text-slate-500">
        {isAr ? "جاري تحميل إعدادات إدارة المنشأة..." : "Loading workspace configuration..."}
      </div>
    );
  }

  if (!config) {
    return (
      <div className="card-surface rounded-2xl p-6 text-xs text-rose-600">
        {isAr ? "تعذر تحميل إعدادات المنشأة." : "Unable to load workspace configuration."}
      </div>
    );
  }

  const displayedWorkspaceUrl = resolveDisplayedWorkspaceUrl(config, domains);
  const displayedWorkspaceHost = (() => {
    try {
      return new URL(displayedWorkspaceUrl).host;
    } catch {
      return config.slug && config.slug !== "default"
        ? `${config.slug}.trading-ye.online`
        : "trading-ye.online";
    }
  })();

  return (
    <div className="space-y-6">
    <form onSubmit={handleSave} className="space-y-6 text-xs">
      {/* Subdomain Workspace Banner */}
      <div className="card-surface rounded-2xl p-5 border border-emerald-500/30 bg-emerald-50/40 dark:bg-emerald-950/20 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-black text-sm text-emerald-800 dark:text-emerald-300">
            <Building2 className="w-4 h-4" />
            <span>
              {isAr
                ? "إعدادات مساحة المنشأة والهوية المستقلة"
                : "Company Workspace & Brand Configuration"}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-300">
            {isAr
              ? "كافة الإعدادات أدناه معزولة تماماً ومقتصرة على نطاق هذه المنشأة دون أي تأثير على المنشآت الأخرى."
              : "All branding, localization, approval, and sync rules below are strictly scoped to this company workspace."}
          </p>
        </div>

        <div className="flex items-center gap-2 bg-white dark:bg-slate-900 px-3 py-2 rounded-xl border border-emerald-300 dark:border-emerald-800">
          <Globe2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <a
            href={displayedWorkspaceUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="tenant-workspace-url-pill"
            className="font-mono text-[11px] font-bold hover:underline"
            dir="ltr"
          >
            {displayedWorkspaceUrl}
          </a>
          <button
            type="button"
            onClick={() => {
              if (navigator.clipboard) {
                navigator.clipboard.writeText(displayedWorkspaceUrl).catch(() => {});
              }
              setCopiedUrl(true);
              setTimeout(() => setCopiedUrl(false), 1800);
            }}
            className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
            title={isAr ? "نسخ رابط المنشأة" : "Copy Workspace URL"}
          >
            {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Branding & Portal Landing */}
        <div className="card-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2 font-black text-sm border-b border-slate-200 dark:border-slate-700 pb-2">
            <Globe2 className="w-4 h-4 text-emerald-600" />
            <span>
              {isAr
                ? "بوابة الدخول والترحيب المخصصة للمنشأة"
                : "Branded Workspace Landing & Portal Notice"}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${formUid}-f1`} className="block font-bold mb-1">
                {isAr ? "اسم المنشأة (عربي)" : "Legal Name (Arabic)"}
              </label>
              <input id={`${formUid}-f1`} name="text_field_1"
                type="text"
                value={config.legalNameAr}
                onChange={(e) => setConfig({ ...config, legalNameAr: e.target.value })}
                disabled={readOnly}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f2`} className="block font-bold mb-1">
                {isAr ? "اسم المنشأة (إنجليزي)" : "Legal Name (English)"}
              </label>
              <input id={`${formUid}-f2`} name="text_field_2"
                type="text"
                value={config.legalNameEn}
                onChange={(e) => setConfig({ ...config, legalNameEn: e.target.value })}
                disabled={readOnly}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${formUid}-f3`} className="block font-bold mb-1">
                {isAr ? "الوصف التعريفي أسفل الاسم (عربي)" : "Brand Subtitle / Tagline (Arabic)"}
              </label>
              <input id={`${formUid}-f3`} name="text_field_3"
                type="text"
                value={config.taglineAr ?? ""}
                onChange={(e) => setConfig({ ...config, taglineAr: e.target.value })}
                disabled={readOnly}
                placeholder={DEFAULT_TAGLINE_AR}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f4`} className="block font-bold mb-1">
                {isAr ? "الوصف التعريفي أسفل الاسم (إنجليزي)" : "Brand Subtitle / Tagline (English)"}
              </label>
              <input id={`${formUid}-f4`} name="text_field_4"
                type="text"
                value={config.taglineEn ?? ""}
                onChange={(e) => setConfig({ ...config, taglineEn: e.target.value })}
                disabled={readOnly}
                placeholder={DEFAULT_TAGLINE_EN}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
          </div>

          {(() => {
            const brandPreview = resolveEffectiveBrandInfo(
              {
                ...config,
                tenantSlug: config.slug,
              },
              config.slug
            );
            return (
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-900/30 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={brandPreview.effectiveLogoUrl}
                      alt="Workspace Logo"
                      className="w-7 h-7 rounded-lg object-contain bg-white border border-slate-200 p-0.5"
                    />
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={brandPreview.effectiveFaviconUrl}
                      alt="Tenant Favicon"
                      className="w-5 h-5 rounded object-contain bg-white border border-slate-200 p-0.5"
                    />
                    <span className="text-[11px] font-mono text-slate-500" dir="ltr">
                      {brandPreview.tabTitleEn}
                    </span>
                  </div>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => void handleResetDefaultBranding()}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{isAr ? "استعادة الهوية الافتراضية" : "Reset Default Brand"}</span>
                    </button>
                  )}
                </div>
                {!readOnly && (
                  <div className="flex flex-wrap gap-2">
                    <label className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{isAr ? "رفع شعار المنشأة" : "Upload Logo"}</span>
                      <input id={`${formUid}-f16`} name="file_field_16"
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => void handleUploadAsset("logo", e.target.files?.[0])}
                      />
                    </label>
                    <label className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{isAr ? "رفع أيقونة تبويب المتصفح" : "Upload Favicon"}</span>
                      <input id={`${formUid}-f17`} name="file_field_17"
                        type="file"
                        accept="image/png,image/x-icon,.ico,image/webp"
                        className="hidden"
                        onChange={(e) => void handleUploadAsset("favicon", e.target.files?.[0])}
                      />
                    </label>
                  </div>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${formUid}-f5`} className="block font-bold mb-1">
                {isAr ? "لون الهوية" : "Brand Accent Color"}
              </label>
              <div className="flex items-center gap-2">
                <input id={`${formUid}-f5`} name="color_field_5"
                  type="color"
                  value={config.brandColor || "#059669"}
                  onChange={(e) => setConfig({ ...config, brandColor: e.target.value })}
                  disabled={readOnly}
                  className="h-9 w-12 rounded-lg border border-slate-300 cursor-pointer"
                />
                <input id={`${formUid}-f18`} name="tenant_brand_color_hex" aria-label={isAr ? "رمز اللون الأساسي (Hex)" : "Brand Color Hex"}
                  type="text"
                  value={config.brandColor}
                  onChange={(e) => setConfig({ ...config, brandColor: e.target.value })}
                  disabled={readOnly}
                  className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
                />
              </div>
            </div>
            <div>
              <label htmlFor={`${formUid}-f6`} className="block font-bold mb-1">
                {isAr ? "بريد الدعم الفني للمنشأة" : "Support Email"}
              </label>
              <input id={`${formUid}-f6`} name="email_field_6"
                type="email"
                value={config.supportEmail}
                onChange={(e) => setConfig({ ...config, supportEmail: e.target.value })}
                disabled={readOnly}
                placeholder={`support@${displayedWorkspaceHost}`}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
          </div>

          <div>
            <label htmlFor={`${formUid}-f7`} className="block font-bold mb-1">
              {isAr ? "إشعار الترحيب / الامتثال على صفحة الدخول (عربي)" : "Welcome / Compliance Notice (Arabic)"}
            </label>
            <textarea id={`${formUid}-f7`} name="textarea_field_7"
              rows={2}
              value={config.welcomeNoticeAr}
              onChange={(e) => setConfig({ ...config, welcomeNoticeAr: e.target.value })}
              disabled={readOnly}
              placeholder={isAr ? "مثال: بوابة الموظفين المعتمدة — جميع العمليات مسجلة في سجل التدقيق..." : ""}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
            />
          </div>

          <div>
            <label htmlFor={`${formUid}-f8`} className="block font-bold mb-1">
              {isAr ? "إشعار الترحيب / الامتثال (إنجليزي)" : "Welcome / Compliance Notice (English)"}
            </label>
            <textarea id={`${formUid}-f8`} name="textarea_field_8"
              rows={2}
              value={config.welcomeNoticeEn}
              onChange={(e) => setConfig({ ...config, welcomeNoticeEn: e.target.value })}
              disabled={readOnly}
              placeholder="Authorized personnel portal — all ledger entries are audit-logged."
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${formUid}-f9`} className="block font-bold mb-1">{isAr ? "هاتف التواصل" : "Contact Phone"}</label>
              <PhoneContactInput id={`${formUid}-f9`} name="phonecontactinput_field_9"
                isAr={isAr}
                value={config.contactPhone}
                onChange={(val) => setConfig({ ...config, contactPhone: val })}
                disabled={readOnly}
                placeholder="+967 770 000 000"
                inputClassName="flex-1 min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono text-right"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f10`} className="block font-bold mb-1">{isAr ? "رقم التواصل والإشعارات" : "Notification Phone"}</label>
              <PhoneContactInput id={`${formUid}-f10`} name="phonecontactinput_field_10"
                isAr={isAr}
                format="whatsapp_digits"
                value={config.contactWhatsApp}
                onChange={(val) => setConfig({ ...config, contactWhatsApp: val })}
                disabled={readOnly}
                placeholder="967770000000"
                inputClassName="flex-1 min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono text-right"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-4 pt-1">
            <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
              <input id={`${formUid}-f19`} name="checkbox_field_19"
                type="checkbox"
                checked={config.showPublicVerify}
                onChange={(e) => setConfig({ ...config, showPublicVerify: e.target.checked })}
                disabled={readOnly}
              />
              <span>{isAr ? "إظهار التحقق العام QR" : "Show Public QR Verification"}</span>
            </label>
            <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
              <input id={`${formUid}-f20`} name="checkbox_field_20"
                type="checkbox"
                checked={config.showPublicMetrics}
                onChange={(e) => setConfig({ ...config, showPublicMetrics: e.target.checked })}
                disabled={readOnly}
              />
              <span>{isAr ? "إظهار مؤشرات البوابة العامة" : "Show Public Portal Metrics"}</span>
            </label>
          </div>
        </div>

        {/* Fiscal, Approval & Sync/Device Policies */}
        <div className="card-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2 font-black text-sm border-b border-slate-200 dark:border-slate-700 pb-2">
            <Sliders className="w-4 h-4 text-indigo-600" />
            <span>
              {isAr
                ? "قواعد التشغيل والمزامنة وحوكمة الأجهزة"
                : "Fiscal, Approval, Sync & Device Policies"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${formUid}-f11`} className="block font-bold mb-1">{isAr ? "اللغة الافتراضية" : "Default Language"}</label>
              <select id={`${formUid}-f11`} name="select_field_11"
                value={config.defaultLang}
                onChange={(e) =>
                  setConfig({ ...config, defaultLang: e.target.value === "en" ? "en" : "ar" })
                }
                disabled={readOnly}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              >
                <option value="ar">العربية (RTL)</option>
                <option value="en">English (LTR)</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${formUid}-f12`} className="block font-bold mb-1">{isAr ? "العملة الأساسية" : "Base Currency"}</label>
              <select id={`${formUid}-f12`} name="select_field_12"
                value={config.defaultCurrency}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    defaultCurrency: e.target.value as UasTenantAdminConfig["defaultCurrency"],
                  })
                }
                disabled={readOnly}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              >
                <option value="YER">YER</option>
                <option value="SAR">SAR</option>
                <option value="USD">USD</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${formUid}-f13`} className="block font-bold mb-1">
                {isAr ? "تاريخ قفل الفترة المحاسبية" : "Period Lock Date"}
              </label>
              <input id={`${formUid}-f13`} name="date_field_13"
                type="date"
                value={config.periodLockDate || ""}
                onChange={(e) => setConfig({ ...config, periodLockDate: e.target.value || null })}
                disabled={readOnly}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
                <input id={`${formUid}-f21`} name="checkbox_field_21"
                  type="checkbox"
                  checked={config.requireApprovalWorkflow}
                  onChange={(e) =>
                    setConfig({ ...config, requireApprovalWorkflow: e.target.checked })
                  }
                  disabled={readOnly}
                />
                <span>
                  {isAr ? "إلزام مسار الاعتماد المسبق" : "Require Approval Workflow"}
                </span>
              </label>
            </div>
          </div>

          <div className="p-3.5 rounded-xl border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-3">
            <div className="font-extrabold text-indigo-800 dark:text-indigo-300 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              <span>
                {isAr ? "سياسات المزامنة والأجهزة الطرفية" : "Sync & Device Governance Policies"}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${formUid}-f14`} className="block font-bold mb-1">
                  {isAr ? "نمط المزامنة الافتراضي للأجهزة" : "Default Device Sync Mode"}
                </label>
                <select id={`${formUid}-f14`} name="select_field_14"
                  value={config.defaultDeviceSyncMode}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      defaultDeviceSyncMode: e.target.value === "MANUAL" ? "MANUAL" : "AUTO",
                    })
                  }
                  disabled={readOnly}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                >
                  <option value="AUTO">{isAr ? "تلقائي ويدوي" : "Automatic + Manual (AUTO)"}</option>
                  <option value="MANUAL">{isAr ? "يدوي فقط" : "Manual Only (MANUAL)"}</option>
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f15`} className="block font-bold mb-1">
                  {isAr ? "فترة المزامنة التلقائية (ثانية)" : "Auto-Sync Interval (sec)"}
                </label>
                <input id={`${formUid}-f15`} name="number_field_15"
                  type="number"
                  min={15}
                  max={3600}
                  value={config.autoSyncIntervalSec}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      autoSyncIntervalSec: Math.max(15, Number(e.target.value) || 60),
                    })
                  }
                  disabled={readOnly}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4 pt-1">
              <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
                <input id={`${formUid}-f22`} name="checkbox_field_22"
                  type="checkbox"
                  checked={config.autoSyncEnabled}
                  onChange={(e) => setConfig({ ...config, autoSyncEnabled: e.target.checked })}
                  disabled={readOnly}
                />
                <span>{isAr ? "تفعيل المزامنة التلقائية بالخلفية" : "Enable Background Auto-Sync"}</span>
              </label>

              <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
                <input id={`${formUid}-f23`} name="checkbox_field_23"
                  type="checkbox"
                  checked={config.requireDeviceApproval}
                  onChange={(e) =>
                    setConfig({ ...config, requireDeviceApproval: e.target.checked })
                  }
                  disabled={readOnly}
                />
                <span>
                  {isAr ? "اشتراط اعتماد المشرف للأجهزة الجديدة" : "Require Admin Approval for New Devices"}
                </span>
              </label>
            </div>
          </div>
        </div>
      </div>

      {/* Phase A: Total White-Label & Custom Branding Studio */}
      <div className="card-surface rounded-2xl p-5 space-y-5 border border-slate-200 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-700 pb-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 font-black text-sm">
              <Palette className="w-4 h-4 text-emerald-600" />
              <span>
                {isAr
                  ? "الهوية البصرية المستقلة والعلامة الخاصة للمنشأة"
                  : "White-Label & Custom Brand Identity"}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {isAr
                ? "تخصيص الشعارات والعناوين وأيقونة المتصفح والتذييلات في النظام وبوابة العملاء والمطبوعات وملفات التصدير بهوية منشأتك الخاصة."
                : "Replace all platform logos, titles, browser icons, footers, client portal screens, printouts, and Excel headers with your organization's brand."}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-black cursor-pointer">
              <input name="fld_tenantadminconfigpanel_1"
                id={`${formUid}-wl-enabled`}
                data-testid="whitelabel-enabled-toggle"
                type="checkbox"
                checked={Boolean(config.whiteLabelEnabled)}
                onChange={(e) =>
                  setConfig({ ...config, whiteLabelEnabled: e.target.checked })
                }
                disabled={readOnly}
                className="w-4 h-4 accent-emerald-600 rounded"
              />
              <span>
                {isAr ? "تفعيل الوضع الأبيض الكامل" : "Enable Full White-Label"}
              </span>
            </label>

            {!readOnly && (
              <button
                type="button"
                data-testid="whitelabel-reset-defaults-btn"
                onClick={() => void handleResetDefaultBranding()}
                disabled={saving}
                className="px-3 py-1.5 rounded-xl border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-bold inline-flex items-center gap-1.5 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-60"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>
                  {isAr ? "استعادة الافتراضي (نقرة واحدة)" : "Reset Defaults"}
                </span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left: Form Inputs */}
          <div className="xl:col-span-7 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor={`${formUid}-wl-name-ar`} className="block font-bold mb-1">
                  {isAr ? "اسم العلامة التجارية (عربي)" : "Brand Display Name (AR)"}
                </label>
                <input name="fld_tenantadminconfigpanel_2"
                  id={`${formUid}-wl-name-ar`}
                  type="text"
                  value={config.brandDisplayNameAr ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, brandDisplayNameAr: e.target.value })
                  }
                  disabled={readOnly}
                  placeholder={config.legalNameAr}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-name-en`} className="block font-bold mb-1">
                  {isAr ? "اسم العلامة التجارية (إنجليزي)" : "Brand Display Name (EN)"}
                </label>
                <input name="fld_tenantadminconfigpanel_3"
                  id={`${formUid}-wl-name-en`}
                  type="text"
                  value={config.brandDisplayNameEn ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, brandDisplayNameEn: e.target.value })
                  }
                  disabled={readOnly}
                  placeholder={config.legalNameEn}
                  dir="ltr"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-short`} className="block font-bold mb-1">
                  {isAr ? "الرمز المختصر للمنشأة" : "Brand Short Mark"}
                </label>
                <input name="fld_tenantadminconfigpanel_4"
                  id={`${formUid}-wl-short`}
                  type="text"
                  maxLength={6}
                  value={config.brandShortMark ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, brandShortMark: e.target.value })
                  }
                  disabled={readOnly}
                  placeholder="CO"
                  dir="ltr"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono uppercase"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor={`${formUid}-wl-primary`} className="block font-bold mb-1">
                  {isAr ? "اللون الأساسي" : "Primary Color"}
                </label>
                <div className="flex items-center gap-2">
                  <input name="fld_tenantadminconfigpanel_5"
                    id={`${formUid}-wl-primary`}
                    type="color"
                    value={
                      /^#[0-9a-fA-F]{6}$/.test(config.primaryColor || "")
                        ? (config.primaryColor as string)
                        : /^#[0-9a-fA-F]{6}$/.test(config.brandColor || "")
                        ? config.brandColor
                        : "#059669"
                    }
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        primaryColor: e.target.value,
                        brandColor: e.target.value,
                      })
                    }
                    disabled={readOnly}
                    className="h-9 w-11 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-0.5 cursor-pointer"
                  />
                  <input id="fld-tenantadminconfigpanel-6" name="fld_tenantadminconfigpanel_7" aria-label="#059669"
                    type="text"
                    value={config.primaryColor ?? ""}
                    onChange={(e) =>
                      setConfig({ ...config, primaryColor: e.target.value })
                    }
                    disabled={readOnly}
                    placeholder="#059669"
                    dir="ltr"
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
                  />
                </div>
              </div>

              <div>
                <label htmlFor={`${formUid}-wl-accent`} className="block font-bold mb-1">
                  {isAr ? "اللون المساند" : "Accent Color"}
                </label>
                <div className="flex items-center gap-2">
                  <input name="fld_tenantadminconfigpanel_8"
                    id={`${formUid}-wl-accent`}
                    type="color"
                    value={
                      /^#[0-9a-fA-F]{6}$/.test(config.accentColor || "")
                        ? (config.accentColor as string)
                        : "#0ea5e9"
                    }
                    onChange={(e) =>
                      setConfig({ ...config, accentColor: e.target.value })
                    }
                    disabled={readOnly}
                    className="h-9 w-11 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-0.5 cursor-pointer"
                  />
                  <input id="fld-tenantadminconfigpanel-9" name="fld_tenantadminconfigpanel_10" aria-label="#0ea5e9"
                    type="text"
                    value={config.accentColor ?? ""}
                    onChange={(e) =>
                      setConfig({ ...config, accentColor: e.target.value })
                    }
                    disabled={readOnly}
                    placeholder="#0ea5e9"
                    dir="ltr"
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
                  />
                </div>
              </div>

              <div>
                <label htmlFor={`${formUid}-wl-theme`} className="block font-bold mb-1">
                  {isAr ? "المظهر الافتراضي" : "Default Surface Theme"}
                </label>
                <select name="fld_tenantadminconfigpanel_11"
                  id={`${formUid}-wl-theme`}
                  value={config.surfaceThemeDefault ?? ""}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      surfaceThemeDefault: e.target.value || null,
                    })
                  }
                  disabled={readOnly}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                >
                  <option value="">{isAr ? "تلقائي (زمردي)" : "Default (Emerald)"}</option>
                  <option value="emerald">{isAr ? "أخضر زمردي" : "Emerald"}</option>
                  <option value="royal">{isAr ? "ملكي أزرق" : "Royal"}</option>
                  <option value="light">{isAr ? "نهاري فاتح" : "Light"}</option>
                  <option value="dark">{isAr ? "ليلي داكن" : "Dark"}</option>
                  <option value="system">{isAr ? "حسب إعدادات الجهاز" : "System"}</option>
                </select>
              </div>
            </div>

            {/* 4 Asset Upload/Clear Slots */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(
                [
                  {
                    kind: "logo-light" as const,
                    field: "logoLightUrl" as const,
                    labelAr: "شعار الوضع الفاتح",
                    labelEn: "Light Logo",
                    accept: "image/png,image/jpeg,image/webp",
                  },
                  {
                    kind: "logo-dark" as const,
                    field: "logoDarkUrl" as const,
                    labelAr: "شعار الوضع الداكن",
                    labelEn: "Dark Logo",
                    accept: "image/png,image/jpeg,image/webp",
                  },
                  {
                    kind: "favicon" as const,
                    field: "faviconUrl" as const,
                    labelAr: "أيقونة تبويب المتصفح",
                    labelEn: "Browser Favicon",
                    accept: "image/png,image/x-icon,.ico,image/webp",
                  },
                  {
                    kind: "login-banner" as const,
                    field: "loginBannerUrl" as const,
                    labelAr: "صورة بانر صفحة الدخول",
                    labelEn: "Login Banner",
                    accept: "image/png,image/jpeg,image/webp",
                  },
                ] as const
              ).map((slot) => {
                const val = config[slot.field];
                return (
                  <div
                    key={slot.kind}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/40 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-bold truncate">
                        {isAr ? slot.labelAr : slot.labelEn}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 truncate" dir="ltr">
                        {val || (isAr ? "غير محدد" : "Not set")}
                      </div>
                    </div>
                    {!readOnly && (
                      <div className="flex items-center gap-1 shrink-0">
                        <label className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1">
                          <Upload className="w-3 h-3" />
                          <span>{isAr ? "رفع" : "Upload"}</span>
                          <input id={String("fld-tenantadminconfigpanel-12")} name="fld_tenantadminconfigpanel_13"
                            type="file"
                            accept={slot.accept}
                            className="hidden"
                            onChange={(e) =>
                              void handleUploadAsset(slot.kind, e.target.files?.[0])
                            }
                          />
                        </label>
                        {val && (
                          <button
                            type="button"
                            onClick={() => handleClearAsset(slot.field)}
                            className="p-1 rounded-lg border border-slate-300 dark:border-slate-700 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                            title={isAr ? "إزالة" : "Clear"}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${formUid}-wl-hl-ar`} className="block font-bold mb-1">
                  {isAr ? "عنوان صفحة الدخول (عربي)" : "Login Headline (AR)"}
                </label>
                <input name="fld_tenantadminconfigpanel_14"
                  id={`${formUid}-wl-hl-ar`}
                  type="text"
                  value={config.loginHeadlineAr ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, loginHeadlineAr: e.target.value })
                  }
                  disabled={readOnly}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-hl-en`} className="block font-bold mb-1">
                  {isAr ? "عنوان صفحة الدخول (إنجليزي)" : "Login Headline (EN)"}
                </label>
                <input name="fld_tenantadminconfigpanel_15"
                  id={`${formUid}-wl-hl-en`}
                  type="text"
                  value={config.loginHeadlineEn ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, loginHeadlineEn: e.target.value })
                  }
                  disabled={readOnly}
                  dir="ltr"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-sub-ar`} className="block font-bold mb-1">
                  {isAr ? "نص صفحة الدخول الفرعي (عربي)" : "Login Subtitle (AR)"}
                </label>
                <input name="fld_tenantadminconfigpanel_16"
                  id={`${formUid}-wl-sub-ar`}
                  type="text"
                  value={config.loginSubtitleAr ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, loginSubtitleAr: e.target.value })
                  }
                  disabled={readOnly}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-sub-en`} className="block font-bold mb-1">
                  {isAr ? "نص صفحة الدخول الفرعي (إنجليزي)" : "Login Subtitle (EN)"}
                </label>
                <input name="fld_tenantadminconfigpanel_17"
                  id={`${formUid}-wl-sub-en`}
                  type="text"
                  value={config.loginSubtitleEn ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, loginSubtitleEn: e.target.value })
                  }
                  disabled={readOnly}
                  dir="ltr"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-copy-ar`} className="block font-bold mb-1">
                  {isAr ? "تذييل الحقوق (عربي)" : "Footer Copyright (AR)"}
                </label>
                <input name="fld_tenantadminconfigpanel_18"
                  id={`${formUid}-wl-copy-ar`}
                  type="text"
                  value={config.footerCopyrightAr ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, footerCopyrightAr: e.target.value })
                  }
                  disabled={readOnly}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-copy-en`} className="block font-bold mb-1">
                  {isAr ? "تذييل الحقوق (إنجليزي)" : "Footer Copyright (EN)"}
                </label>
                <input name="fld_tenantadminconfigpanel_19"
                  id={`${formUid}-wl-copy-en`}
                  type="text"
                  value={config.footerCopyrightEn ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, footerCopyrightEn: e.target.value })
                  }
                  disabled={readOnly}
                  dir="ltr"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-doc-ar`} className="block font-bold mb-1">
                  {isAr ? "ملاحظة تذييل المستندات المطبوعة (عربي)" : "Document Footer Note (AR)"}
                </label>
                <input name="fld_tenantadminconfigpanel_20"
                  id={`${formUid}-wl-doc-ar`}
                  type="text"
                  value={config.documentFooterNoteAr ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, documentFooterNoteAr: e.target.value })
                  }
                  disabled={readOnly}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-wl-doc-en`} className="block font-bold mb-1">
                  {isAr ? "ملاحظة تذييل المستندات المطبوعة (إنجليزي)" : "Document Footer Note (EN)"}
                </label>
                <input name="fld_tenantadminconfigpanel_21"
                  id={`${formUid}-wl-doc-en`}
                  type="text"
                  value={config.documentFooterNoteEn ?? ""}
                  onChange={(e) =>
                    setConfig({ ...config, documentFooterNoteEn: e.target.value })
                  }
                  disabled={readOnly}
                  dir="ltr"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
            </div>
          </div>

          {/* Right: Live Light / Dark Preview Studio */}
          <div className="xl:col-span-5">
            {(() => {
              const liveBrand = resolveEffectiveBrandInfo(
                { ...config, tenantSlug: config.slug },
                config.slug
              );
              const previewLogo = previewDarkMode
                ? liveBrand.effectiveLogoDarkUrl
                : liveBrand.effectiveLogoLightUrl;
              const headline = isAr
                ? config.loginHeadlineAr || liveBrand.brandDisplayNameAr
                : config.loginHeadlineEn || liveBrand.brandDisplayNameEn;
              const subtitle = isAr
                ? config.loginSubtitleAr || config.taglineAr || liveBrand.taglineAr
                : config.loginSubtitleEn || config.taglineEn || liveBrand.taglineEn;
              const copyright = isAr
                ? config.footerCopyrightAr ||
                  (liveBrand.whiteLabelEnabled
                    ? `© ${new Date().getFullYear()} ${liveBrand.brandDisplayNameAr}`
                    : `© ${new Date().getFullYear()} ${config.legalNameAr}`)
                : config.footerCopyrightEn ||
                  (liveBrand.whiteLabelEnabled
                    ? `© ${new Date().getFullYear()} ${liveBrand.brandDisplayNameEn}`
                    : `© ${new Date().getFullYear()} ${config.legalNameEn}`);
              return (
                <div
                  data-testid="whitelabel-live-preview"
                  className={`rounded-2xl border p-4 space-y-3 transition-colors ${
                    previewDarkMode
                      ? "bg-slate-950 text-slate-100 border-slate-800"
                      : "bg-white text-slate-900 border-slate-200"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-black">
                      <Sparkles className="w-3.5 h-3.5" style={{ color: liveBrand.primaryColor }} />
                      <span>{isAr ? "معاينة حية فورية" : "Live Brand Preview"}</span>
                    </div>
                    <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setPreviewDarkMode(false)}
                        className={`px-2 py-0.5 rounded-md inline-flex items-center gap-1 font-bold ${
                          !previewDarkMode
                            ? "bg-slate-200 text-slate-900"
                            : "text-slate-400"
                        }`}
                      >
                        <Sun className="w-3 h-3" />
                        <span>{isAr ? "فاتح" : "Light"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewDarkMode(true)}
                        className={`px-2 py-0.5 rounded-md inline-flex items-center gap-1 font-bold ${
                          previewDarkMode
                            ? "bg-slate-800 text-white"
                            : "text-slate-500"
                        }`}
                      >
                        <Moon className="w-3 h-3" />
                        <span>{isAr ? "داكن" : "Dark"}</span>
                      </button>
                    </div>
                  </div>

                  {/* Mock Browser Tab */}
                  <div
                    className={`rounded-xl px-3 py-2 border flex items-center gap-2 text-[11px] ${
                      previewDarkMode
                        ? "bg-slate-900 border-slate-800"
                        : "bg-slate-100 border-slate-200"
                    }`}
                    dir="ltr"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={liveBrand.effectiveFaviconUrl}
                      alt="Favicon preview"
                      className="w-4 h-4 rounded object-contain bg-white"
                    />
                    <span className="font-bold truncate">{liveBrand.tabTitleEn}</span>
                  </div>

                  {/* Mock Header + Login Hero */}
                  <div
                    className={`rounded-xl border overflow-hidden ${
                      previewDarkMode
                        ? "bg-slate-900 border-slate-800"
                        : "bg-slate-50 border-slate-200"
                    }`}
                  >
                    <div
                      className={`px-3 py-2.5 flex items-center justify-between border-b ${
                        previewDarkMode ? "border-slate-800" : "border-slate-200"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={previewLogo}
                          alt="Brand logo preview"
                          className="w-8 h-8 rounded-lg object-contain bg-white border border-slate-200 p-0.5 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="font-black text-xs truncate">
                            {isAr
                              ? liveBrand.brandDisplayNameAr
                              : liveBrand.brandDisplayNameEn}
                          </div>
                          <div className="text-[10px] opacity-70 truncate">
                            {liveBrand.brandShortMark}
                          </div>
                        </div>
                      </div>
                      <span
                        className="px-2.5 py-1 rounded-lg text-[10px] font-black text-white shrink-0"
                        style={{
                          background: `linear-gradient(135deg, ${liveBrand.primaryColor}, ${liveBrand.accentColor})`,
                        }}
                      >
                        {isAr ? "زر الإجراء" : "Action"}
                      </span>
                    </div>

                    {config.loginBannerUrl && (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={config.loginBannerUrl}
                          alt="Login banner preview"
                          className="w-full h-24 object-cover"
                        />
                      </>
                    )}

                    <div className="p-3 space-y-1">
                      <div className="font-black text-xs">{headline}</div>
                      {subtitle && (
                        <div className="text-[11px] opacity-75">{subtitle}</div>
                      )}
                      {(config.documentFooterNoteAr || config.documentFooterNoteEn) && (
                        <div
                          className={`mt-2 p-2 rounded-lg text-[10px] border-r-2 ${
                            previewDarkMode
                              ? "bg-slate-950/70 border-slate-700"
                              : "bg-white border-slate-200"
                          }`}
                          style={{ borderRightColor: liveBrand.accentColor }}
                        >
                          {isAr
                            ? config.documentFooterNoteAr || config.documentFooterNoteEn
                            : config.documentFooterNoteEn || config.documentFooterNoteAr}
                        </div>
                      )}
                    </div>

                    <div
                      className={`px-3 py-2 border-t text-[10px] opacity-70 text-center ${
                        previewDarkMode ? "border-slate-800" : "border-slate-200"
                      }`}
                    >
                      {copyright}
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      </div>

      <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 cursor-pointer">
        <div className="space-y-0.5">
          <span className="block text-xs font-black">
            {isAr
              ? "إظهار المنشأة في الصفحة الرئيسية للمنصة"
              : "Show Organization on Platform Homepage"}
          </span>
          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
            {isAr
              ? "يتحكم مدير المنشأة في ظهور بوابة المنشأة ضمن قائمة المنشآت المعروضة بترتيب عشوائي في الصفحة الرئيسية"
              : "Allows the tenant admin to opt in or hide this organization on the randomized homepage directory"}
          </span>
        </div>
        <input
          id={`${formUid}-show-homepage`}
          name="show_on_homepage"
          type="checkbox"
          disabled={readOnly || saving}
          checked={config.showOnHomepage !== false}
          onChange={(e) =>
            setConfig((prev) =>
              prev ? { ...prev, showOnHomepage: e.target.checked } : prev
            )
          }
          className="w-4 h-4 accent-emerald-600 rounded"
        />
      </label>

      {!readOnly && (
        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => void loadConfig()}
            className="px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{isAr ? "تحديث" : "Reload"}</span>
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-xl accent-bg font-black shadow inline-flex items-center gap-2 disabled:opacity-60"
          >
            <Save className="w-4 h-4" />
            <span>
              {saving
                ? isAr
                  ? "جاري الحفظ..."
                  : "Saving..."
                : isAr
                ? "حفظ إعدادات مساحة المنشأة"
                : "Save Tenant Config"}
            </span>
          </button>
        </div>
      )}
    </form>

    {/* Custom Domain Hosting Panel (Phase B) */}
    <div
      data-testid="custom-domain-hosting-panel"
      className="card-surface rounded-2xl p-5 space-y-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Globe2 className="w-4 h-4 text-sky-600" />
          <div>
            <h4 className="font-black text-sm">
              {isAr ? "استضافة النطاق المخصص للمنشأة" : "Custom Domain Hosting"}
            </h4>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? "ربط نطاق خاص بعلامتك التجارية (مثل erp.yourcompany.com) مع فحص DNS وتوليد إعدادات Nginx وشهادة SSL."
                : "Bind your corporate domain (e.g. erp.yourcompany.com) with automated DNS verification, isolated Nginx routing, and SSL."}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadDomains()}
          disabled={domainsLoading}
          className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${domainsLoading ? "animate-spin" : ""}`} />
          <span>{isAr ? "تحديث" : "Refresh"}</span>
        </button>
      </div>

      {!canConfigureCustomDomains ? (
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px]">
          {isAr
            ? "النطاقات المخصصة متاحة لمساحات المنشآت الفرعية المسجلة فقط (وليس لنطاق المنصة الرئيسي)."
            : "Custom domain binding is scoped to provisioned tenant workspaces rather than the default platform root."}
        </div>
      ) : (
        <>
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2">
              <input name="fld_tenantadminconfigpanel_22" aria-label="erp.your-company.com"
                id={`${formUid}-custom-domain-input`}
                type="text"
                dir="ltr"
                data-testid="custom-domain-input"
                value={newDomainInput}
                onChange={(e) => setNewDomainInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleAddDomain();
                  }
                }}
                placeholder="erp.your-company.com"
                disabled={domainBusyId !== null}
                className="flex-1 min-w-[220px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs"
              />
              <button
                type="button"
                data-testid="custom-domain-add-btn"
                onClick={() => void handleAddDomain()}
                disabled={domainBusyId !== null || !newDomainInput.trim()}
                className="px-4 py-2 rounded-xl accent-bg font-black disabled:opacity-60"
              >
                {domainBusyId === "__adding__"
                  ? isAr
                    ? "جاري الإضافة..."
                    : "Adding..."
                  : isAr
                  ? "إضافة نطاق"
                  : "Add Domain"}
              </button>
            </div>
          )}

          {domains.length === 0 ? (
            <div className="p-3 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-[11px] text-slate-500">
              {isAr
                ? `لا توجد نطاقات مخصصة مرتبطة حالياً. وجّه CNAME إلى ${dnsDefaults.cnameTarget} أو سجل A إلى ${dnsDefaults.serverIp} عند الإضافة.`
                : `No custom domains bound yet. Point a CNAME to ${dnsDefaults.cnameTarget} or an A record to ${dnsDefaults.serverIp} when onboarding a domain.`}
            </div>
          ) : (
            <div className="space-y-3">
              {domains.map((dom) => {
                const busy = domainBusyId === dom.id;
                const statusBadgeCls =
                  dom.status === "ACTIVE"
                    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : dom.status === "VERIFIED"
                    ? "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300"
                    : dom.status === "FAILED" || dom.status === "SUSPENDED"
                    ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                    : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300";

                return (
                  <div
                    key={dom.id}
                    data-testid={`custom-domain-row-${dom.domain}`}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5 bg-slate-50/60 dark:bg-slate-900/40"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-black text-sm" dir="ltr">
                          {dom.domain}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${statusBadgeCls}`}>
                          {dom.status}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          SSL: {dom.sslStatus}
                        </span>
                        {dom.isPrimary && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                            {isAr ? "رئيسي" : "Primary"}
                          </span>
                        )}
                      </div>

                      {!readOnly && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleVerifyDomain(dom.id)}
                            disabled={busy || domainBusyId !== null}
                            className="px-2.5 py-1 rounded-lg border border-sky-300 dark:border-sky-800 text-sky-700 dark:text-sky-300 font-bold disabled:opacity-50"
                          >
                            {isAr ? "تحقق من DNS" : "Verify DNS"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleActivateDomain(dom.id)}
                            disabled={
                              busy ||
                              domainBusyId !== null ||
                              (dom.status !== "VERIFIED" && dom.status !== "ACTIVE")
                            }
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold disabled:opacity-50"
                          >
                            {isAr ? "تفعيل" : "Activate"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteDomain(dom.id, dom.domain)}
                            disabled={busy || domainBusyId !== null}
                            className="px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-600 font-bold inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{isAr ? "فك الربط" : "Unlink"}</span>
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]" dir="ltr">
                      <div className="p-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[10px] font-bold text-slate-500">
                            TXT Record ({dom.dnsInstructions.txtHost})
                          </div>
                          <div className="font-mono truncate">{dom.dnsInstructions.txtValue}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyText(dom.dnsInstructions.txtValue, "TXT")
                          }
                          className="p-1 rounded border border-slate-200 dark:border-slate-700 shrink-0"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="p-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[10px] font-bold text-slate-500">
                            CNAME / A ({dom.dnsInstructions.cnameHost})
                          </div>
                          <div className="font-mono truncate">
                            CNAME → {dom.dnsInstructions.cnameTarget} | A → {dom.dnsInstructions.aRecordIp}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyText(dom.dnsInstructions.cnameTarget, "CNAME")
                          }
                          className="p-1 rounded border border-slate-200 dark:border-slate-700 shrink-0"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {dom.lastCheckedAt && (
                      <div className="text-[10px] text-slate-500">
                        {isAr ? "آخر فحص:" : "Last checked:"}{" "}
                        <span className="font-mono">{dom.lastCheckedAt}</span>
                      </div>
                    )}
                    {dom.lastError && (
                      <div className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold">
                        {dom.lastError}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>

    {/* Workspace Admin Webhooks Control Panel (HMAC-SHA256 + SSRF + Delivery Retry) */}
    <WorkspaceWebhooksPanel lang={lang} readOnly={readOnly} onToast={onToast} />

    {/* Custom Server DB & Local DB Host Panel (Phase C) */}
    <div
      data-testid="custom-database-hosting-panel"
      className="card-surface rounded-2xl p-5 space-y-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4 text-indigo-600" />
          <div>
            <h4 className="font-black text-sm">
              {isAr ? "استضافة قاعدة البيانات المخصصة والخادم المحلي" : "Custom Server DB & Local DB Host (BYO-DB)"}
            </h4>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? "اختر نمط العزل أو اربط خادم PostgreSQL مخصصاً (مع تشفير AES-256-GCM) أو حدد عنوان خادم القاعدة المحلي."
                : "Configure isolation mode, optional Local DB Host (localDbHost), or bring-your-own PostgreSQL server with AES-256-GCM credential protection."}
            </p>
          </div>
        </div>
        <button
          type="button"
          data-testid="db-health-refresh-btn"
          onClick={() => void refreshDbHealth()}
          disabled={dbBusy}
          className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
        >
          <Activity className="w-3.5 h-3.5" />
          <span>{isAr ? "فحص الصحة" : "Check Health"}</span>
        </button>
      </div>

      {!canConfigureCustomDb ? (
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px]">
          {isAr
            ? "إعدادات قاعدة البيانات المخصصة متاحة لمساحات المنشآت الفرعية فقط."
            : "Custom database hosting is restricted to provisioned tenant workspaces."}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="font-bold text-slate-600 dark:text-slate-300">
                {isAr ? "نمط عزل قاعدة البيانات" : "Database Mode"}
              </span>
              <select id="fld-tenantadminconfigpanel-23" name="fld_tenantadminconfigpanel_24"
                value={dbConfig.dbMode}
                disabled={readOnly || dbBusy}
                onChange={(e) =>
                  setDbConfig((prev) => ({
                    ...prev,
                    dbMode: e.target.value as TenantDbConfigDto["dbMode"],
                  }))
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold"
              >
                <option value="DEDICATED_DB">{isAr ? "قاعدة سحابية مخصصة" : "Managed PostgreSQL (DEDICATED_DB)"}</option>
                <option value="DEDICATED_HOST_PG">{isAr ? "خادم PostgreSQL خارجي مخصص" : "Custom Server PostgreSQL (DEDICATED_HOST_PG)"}</option>
                <option value="SCHEMA">{isAr ? "مخطط معزول" : "Isolated Schema (SCHEMA)"}</option>
                <option value="LOCAL_SQLITE">{isAr ? "قاعدة محلية مكتبية" : "Local / Desktop SQLite (LOCAL_SQLITE)"}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-bold text-slate-600 dark:text-slate-300">
                {isAr ? "عنوان خادم القاعدة المحلي" : "Local DB Host (localDbHost)"}
              </span>
              <input id="fld-tenantadminconfigpanel-25" name="fld_tenantadminconfigpanel_26"
                type="text"
                dir="ltr"
                data-testid="local-db-host-input"
                disabled={readOnly || dbBusy}
                value={dbConfig.localDbHost || ""}
                onChange={(e) =>
                  setDbConfig((prev) => ({ ...prev, localDbHost: e.target.value || null }))
                }
                placeholder="192.168.1.50:5432 or office-db.lan"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              />
            </label>
          </div>

          {dbConfig.dbMode === "DEDICATED_HOST_PG" && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3.5 rounded-xl border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/20" dir="ltr">
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">PostgreSQL Host</span>
                <input id="fld-tenantadminconfigpanel-27" name="fld_tenantadminconfigpanel_28"
                  type="text"
                  disabled={readOnly || dbBusy}
                  value={dbConfig.host || ""}
                  onChange={(e) => setDbConfig((prev) => ({ ...prev, host: e.target.value }))}
                  placeholder="db.customer-server.com"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">Port</span>
                <input id="fld-tenantadminconfigpanel-29" name="fld_tenantadminconfigpanel_30"
                  type="number"
                  disabled={readOnly || dbBusy}
                  value={dbConfig.port}
                  onChange={(e) =>
                    setDbConfig((prev) => ({
                      ...prev,
                      port: Number(e.target.value) || 5432,
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">Database Name</span>
                <input id="fld-tenantadminconfigpanel-31" name="fld_tenantadminconfigpanel_32"
                  type="text"
                  disabled={readOnly || dbBusy}
                  value={dbConfig.database || ""}
                  onChange={(e) => setDbConfig((prev) => ({ ...prev, database: e.target.value }))}
                  placeholder="tenant_erp_prod"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">Username</span>
                <input id="fld-tenantadminconfigpanel-33" name="fld_tenantadminconfigpanel_34"
                  type="text"
                  disabled={readOnly || dbBusy}
                  value={dbConfig.username || ""}
                  onChange={(e) => setDbConfig((prev) => ({ ...prev, username: e.target.value }))}
                  placeholder="erp_app_user"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">
                  Password {dbConfig.hasCredentials ? `(${dbConfig.maskedPassword || "Encrypted"})` : ""}
                </span>
                <input id="fld-tenantadminconfigpanel-35" name="fld_tenantadminconfigpanel_36"
                  type="password"
                  disabled={readOnly || dbBusy}
                  value={dbPasswordInput}
                  onChange={(e) => setDbPasswordInput(e.target.value)}
                  placeholder={dbConfig.hasCredentials ? "•••••••••••• (leave blank to keep)" : "••••••••"}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">SSL Mode</span>
                <select id="fld-tenantadminconfigpanel-37" name="fld_tenantadminconfigpanel_38"
                  disabled={readOnly || dbBusy}
                  value={dbConfig.sslMode}
                  onChange={(e) =>
                    setDbConfig((prev) => ({
                      ...prev,
                      sslMode: e.target.value as TenantDbConfigDto["sslMode"],
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                >
                  <option value="require">require</option>
                  <option value="verify-full">verify-full</option>
                  <option value="verify-ca">verify-ca</option>
                  <option value="prefer">prefer</option>
                  <option value="disable">disable</option>
                </select>
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="px-2 py-0.5 rounded-full font-bold bg-slate-200 dark:bg-slate-800">
                Status: {dbConfig.connectionStatus}
              </span>
              {dbConfig.localDbHost && (
                <span className="px-2 py-0.5 rounded-full font-mono bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                  localDbHost: {dbConfig.localDbHost}
                </span>
              )}
              {dbHealth && (
                <span
                  className={`px-2 py-0.5 rounded-full font-bold ${
                    dbHealth.healthy
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                      : "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                  }`}
                >
                  {dbHealth.latencyMs}ms • unbalanced_posted={dbHealth.unbalanced_posted}
                  {dbHealth.pool ? ` • pool=${dbHealth.pool.size}/${dbHealth.pool.maxClients}` : ""}
                </span>
              )}
            </div>

            {!readOnly && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveDbConfig()}
                  disabled={dbBusy}
                  className="px-3.5 py-2 rounded-xl accent-bg font-black disabled:opacity-60"
                >
                  {isAr ? "حفظ الإعدادات" : "Save DB Config"}
                </button>
                {dbConfig.dbMode === "DEDICATED_HOST_PG" && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleTestDbConnection()}
                      disabled={dbBusy}
                      className="px-3.5 py-2 rounded-xl border border-sky-300 dark:border-sky-800 text-sky-700 dark:text-sky-300 font-bold disabled:opacity-60"
                    >
                      {isAr ? "فحص الاتصال" : "Test Connection"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleProvisionDb()}
                      disabled={dbBusy}
                      className="px-3.5 py-2 rounded-xl bg-indigo-600 text-white font-bold disabled:opacity-60"
                    >
                      {isAr ? "تهيئة القاعدة والقيود" : "Provision Schema & Integrity"}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {dbConfig.lastError && (
            <div className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold">
              {dbConfig.lastError}
            </div>
          )}
        </div>
      )}

      {/* External WhatsApp Gateway & Outbox Monitor */}
      {waSettings && (
        <div
          id="tenant-whatsapp-gateway-section"
          className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/70 dark:bg-slate-900/50"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-black text-xs sm:text-sm">
                {isAr
                  ? "بوابة الواتساب الخارجية وطابور الإرسال"
                  : "External WhatsApp Gateway & Outbox Monitor"}
              </h4>
              <p className="text-[11px] text-slate-500">
                {isAr
                  ? "ربط Meta Cloud API / Twilio / Webhook مخصص مع تشفير المفاتيح والتحقق عبر HMAC-SHA256."
                  : "Tenant-isolated Meta Cloud API / Twilio / Custom Webhook with encrypted secrets and HMAC-SHA256."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">
                PENDING: {waStatusCounts.PENDING_APPROVAL || 0}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 font-bold">
                QUEUED: {waStatusCounts.QUEUED || 0}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">
                SENT/DELIVERED: {(waStatusCounts.SENT || 0) + (waStatusCounts.APPROVED_SENT || 0) + (waStatusCounts.DELIVERED || 0) + (waStatusCounts.READ || 0)}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold">
                FAILED: {waStatusCounts.FAILED || 0}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 font-bold">
                INBOUND: {waStatusCounts.INBOUND || 0}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
            <label className="space-y-1">
              <span className="font-bold text-slate-600 dark:text-slate-300">
                {isAr ? "مزود البوابة" : "Gateway Provider"}
              </span>
              <select
                id={`${formUid}-wa-provider`}
                name="waGatewayProvider"
                disabled={readOnly || waBusy}
                value={waSettings.provider}
                onChange={(e) =>
                  setWaSettings((prev) =>
                    prev
                      ? {
                          ...prev,
                          provider: e.target.value as TenantWhatsAppSettingsPublic["provider"],
                        }
                      : prev
                  )
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold"
              >
                <option value="DISABLED">DISABLED</option>
                <option value="WHATSAPP_WEB_LINK">WHATSAPP_WEB_LINK</option>
                <option value="META_CLOUD_API">META_CLOUD_API</option>
                <option value="TWILIO_WHATSAPP">TWILIO_WHATSAPP</option>
                <option value="CUSTOM_WEBHOOK">CUSTOM_WEBHOOK</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-600 dark:text-slate-300">
                {isAr ? "سياسة الإرسال" : "Dispatch Policy"}
              </span>
              <select
                id={`${formUid}-wa-policy`}
                name="waDispatchPolicy"
                disabled={readOnly || waBusy}
                value={waSettings.dispatchPolicy}
                onChange={(e) =>
                  setWaSettings((prev) =>
                    prev
                      ? {
                          ...prev,
                          dispatchPolicy: e.target.value as TenantWhatsAppSettingsPublic["dispatchPolicy"],
                        }
                      : prev
                  )
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold"
              >
                <option value="MANUAL_REVIEW_QUEUE">MANUAL_REVIEW_QUEUE</option>
                <option value="AUTO_EVENT_RULES">AUTO_EVENT_RULES</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-600 dark:text-slate-300">
                {isAr ? "رقم المرسل / تنبيهات الإدارة" : "Sender / Alert Phone"}
              </span>
              <input
                id={`${formUid}-wa-sender`}
                name="waSenderPhone"
                type="text"
                dir="ltr"
                disabled={readOnly || waBusy}
                value={waSettings.senderPhone}
                onChange={(e) =>
                  setWaSettings((prev) => (prev ? { ...prev, senderPhone: e.target.value } : prev))
                }
                placeholder="967770000000"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              />
            </label>
          </div>

          {waSettings.provider !== "DISABLED" && waSettings.provider !== "WHATSAPP_WEB_LINK" && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">Gateway URL</span>
                <input
                  id={`${formUid}-wa-gw-url`}
                  name="waGatewayUrl"
                  type="url"
                  dir="ltr"
                  disabled={readOnly || waBusy}
                  value={waSettings.gatewayUrl}
                  onChange={(e) =>
                    setWaSettings((prev) => (prev ? { ...prev, gatewayUrl: e.target.value } : prev))
                  }
                  placeholder="https://..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">
                  {waSettings.provider === "TWILIO_WHATSAPP" ? "Twilio Account SID" : "Meta Phone ID"}
                </span>
                <input
                  id={`${formUid}-wa-ext-id`}
                  name="waChannelId"
                  type="text"
                  dir="ltr"
                  disabled={readOnly || waBusy}
                  value={
                    waSettings.provider === "TWILIO_WHATSAPP"
                      ? waSettings.twilioAccountSid || ""
                      : waSettings.phoneNumberId || ""
                  }
                  onChange={(e) =>
                    setWaSettings((prev) =>
                      prev
                        ? prev.provider === "TWILIO_WHATSAPP"
                          ? { ...prev, twilioAccountSid: e.target.value }
                          : { ...prev, phoneNumberId: e.target.value }
                        : prev
                    )
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">
                  API Token {waSettings.hasApiToken ? `(${waSettings.maskedApiToken})` : ""}
                </span>
                <input
                  id={`${formUid}-wa-token`}
                  name="waApiToken"
                  type="password"
                  dir="ltr"
                  disabled={readOnly || waBusy}
                  value={waApiTokenInput}
                  onChange={(e) => setWaApiTokenInput(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300">
                  Webhook Secret {waSettings.hasWebhookSecret ? `(${waSettings.maskedWebhookSecret})` : ""}
                </span>
                <input
                  id={`${formUid}-wa-secret`}
                  name="waSecret"
                  type="password"
                  dir="ltr"
                  disabled={readOnly || waBusy}
                  value={waWebhookSecretInput}
                  onChange={(e) => setWaWebhookSecretInput(e.target.value)}
                  placeholder="HMAC-SHA256"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <label className="space-y-1 md:col-span-2">
                <span className="font-bold text-slate-600 dark:text-slate-300">
                  Verify Token {waSettings.hasVerifyToken ? `(${waSettings.maskedVerifyToken})` : ""}
                </span>
                <input
                  id={`${formUid}-wa-verify`}
                  name="waVerify"
                  type="password"
                  dir="ltr"
                  disabled={readOnly || waBusy}
                  value={waVerifyTokenInput}
                  onChange={(e) => setWaVerifyTokenInput(e.target.value)}
                  placeholder="hub.verify_token"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </label>
              <div className="md:col-span-2 flex items-end justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 bg-white/70 dark:bg-slate-900/70">
                <span className="text-[11px] font-mono truncate" dir="ltr">
                  Webhook: {waSettings.webhookPath}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const url =
                      typeof window !== "undefined"
                        ? `${window.location.origin}${waSettings.webhookPath}`
                        : waSettings.webhookPath;
                    void navigator.clipboard?.writeText(url);
                    onToast(isAr ? "✅ تم نسخ رابط الويب هوك" : "✅ Webhook URL copied");
                  }}
                  className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[10px] font-bold shrink-0"
                >
                  {isAr ? "نسخ" : "Copy"}
                </button>
              </div>
            </div>
          )}

          {waFailedRows.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                {isAr ? "رسائل فاشلة تتطلب إعادة محاولة:" : "Failed Dispatches:"}
              </div>
              {waFailedRows.map((fr) => (
                <div
                  key={fr.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-[11px]"
                >
                  <div>
                    <bdi dir="ltr" className="font-mono font-bold">{fr.draftNumber}</bdi> • {fr.recipientName} (
                    <bdi dir="ltr" className="font-mono">{fr.recipientPhone}</bdi>)
                    {fr.lastError ? <span className="block text-[10px] text-rose-600">{fr.lastError}</span> : null}
                  </div>
                  {!readOnly && (
                    <button
                      type="button"
                      disabled={waBusy}
                      onClick={() => void handleRetryFailedWa(fr.id)}
                      className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold text-[10px] disabled:opacity-50"
                    >
                      {isAr ? "إعادة المحاولة" : "Retry"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {!readOnly && (
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={waBusy}
                onClick={() => void handleSaveWhatsAppGateway()}
                className="px-3.5 py-2 rounded-xl accent-bg font-black text-xs disabled:opacity-60"
              >
                {isAr ? "حفظ بوابة الواتساب" : "Save WhatsApp Gateway"}
              </button>
            </div>
          )}
        </div>
      )}
      <ConfirmActionModal
        open={Boolean(confirmDeleteDomain)}
        dir={isAr ? "rtl" : "ltr"}
        tone="danger"
        busy={domainBusyId !== null}
        title={isAr ? "فك ربط النطاق المخصص" : "Unlink Custom Domain"}
        description={
          confirmDeleteDomain
            ? isAr
              ? `هل أنت متأكد من فك ربط النطاق المخصص "${confirmDeleteDomain.domainName}" والعودة إلى النطاق الفرعي الافتراضي؟`
              : `Are you sure you want to unlink custom domain "${confirmDeleteDomain.domainName}" and fall back to your default subdomain?`
            : ""
        }
        confirmLabel={isAr ? "فك الربط" : "Unlink"}
        cancelLabel={isAr ? "إلغاء" : "Cancel"}
        onCancel={() => setConfirmDeleteDomain(null)}
        onConfirm={async () => {
          const target = confirmDeleteDomain;
          setConfirmDeleteDomain(null);
          if (target) await executeDeleteDomain(target.id, target.domainName);
        }}
      />
    </div>
    </div>
  );
}
