"use client";

import React, { useId, useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  FileCheck,
  Globe2,
  HardDrive,
  KeyRound,
  Laptop,
  MessageCircle,
  Network,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { generateQrMatrix } from "@/lib/formulas";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import {
  DEFAULT_CLOUD_API_URL,
  getStoredRuntimeMode,
  getStoredServerUrls,
  getStoredTenantSlug,
  isNativeAndroid,
  resolveApiBaseUrl,
  safeFetchJson,
  setStoredRuntimeMode,
  setStoredSessionToken,
  setStoredTenantId,
} from "@/lib/apiClient";
import {
  detectReachableLanEndpoint,
  LEGACY_CLOUD_DOMAIN,
  resolveActiveWorkspaceSlug,
  resolveDefaultCloudDomain,
  resolveDefaultLocalPort,
  resolveTenantCloudUrl,
} from "@/lib/serverConnection";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import {
  activateOfflineClientLicense,
  activateOnlineKeyOnClient,
  detectClientPlatform,
  extractUasKeyToken,
  getClientDeviceHwid,
  getOfflineClientSeatUsage,
  releaseOfflineClientSeat,
  syncOfflineSeatInBackground,
  type SeatDeviceRequestSummary,
  type SeatPlatform,
  type SeatUsage,
  type SeatUserUsage,
} from "@/lib/licensing";
import type { UasEnterpriseProfile, UasUser } from "@/types/uas";

export interface LicenseStatusData {
  request_code: string;
  hwid: string;
  active_mode: "local" | "lan" | "cloud";
  license_status:
  | "ACTIVE"
  | "UNLICENSED"
  | "EXPIRED"
  | "HWID_MISMATCH"
  | "CLOCK_TAMPER"
  | "SEAT_LIMIT_REACHED"
  | "MODE_NOT_ALLOWED"
  | "COMPANY_MISMATCH";
  is_valid: boolean;
  error?: string | null;
  customer_name?: string | null;
  company_name?: string | null;
  company_locked?: boolean;
  company_matches?: boolean | null;
  seat_managed?: boolean;
  max_users?: number | null;
  per_user_devices?: { windows: number; android: number } | null;
  seats?: {
    used_users: number;
    max_users: number;
    windows_bound: number;
    android_bound: number;
  } | null;
  license_id?: string | null;
  allowed_modes: ("local" | "lan" | "cloud")[];
  max_branches: number;
  max_lan_seats: number;
  active_seats: number;
  expires_at?: string | null;
  issued_at?: string | null;
  remaining_days: number;
  server_lan_ips: string[];
  server_port?: number;
  lan_url: string;
  cloud_url?: string;
  tenant_slug?: string | null;
  tenant_url?: string | null;
}

interface LicenseActivationModalProps {
  open: boolean;
  statusData: LicenseStatusData | null;
  lang: "ar" | "en";
  currentUser?: UasUser | null;
  enterpriseProfile?: UasEnterpriseProfile | null;
  onClose?: () => void;
  onRefreshStatus: () => void;
  onAutoLogin?: (user: UasUser, sessionToken?: string | null) => void;
  onToast: (msg: string) => void;
}

interface SeatDetailsResponse {
  success: boolean;
  seat_managed: boolean;
  company_name?: string;
  license_id?: string;
  can_manage?: boolean;
  usage?: SeatUsage;
  my_requests?: SeatDeviceRequestSummary[];
}

export function LicenseActivationModal({
  open,
  statusData,
  lang,
  currentUser,
  enterpriseProfile,
  onClose,
  onRefreshStatus,
  onAutoLogin,
  onToast,
}: LicenseActivationModalProps) {
  const formUid = useId();
  const isAr = lang === "ar";
  const [activeTab, setActiveTab] = useState<"activate" | "seats" | "request" | "mode">("activate");
  const [copiedCode, setCopiedCode] = useState(false);
  const [serialKey, setSerialKey] = useState("");
  const [companyNameDraft, setCompanyNameInput] = useState<string | null>(null);
  const [userEmailDraft, setUserEmailInput] = useState<string | null>(null);
  const [activating, setActivating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Derived default values (avoids synchronous setState inside useEffect)
  const PLACEHOLDER_COMPANY_NAMES = new Set([
    "اسم المنشأة",
    "Enterprise Name",
    "النظام المحاسبي الموحد",
    "النظام المحاسبي الموحد (Default)",
    "النظام المحاسبي الموحد (UAS Enterprise)",
    "شركة الجبري الزراعية للتنمية والاستثمار | UAS",
    "Unified Accounting System",
    "UAS Enterprise",
    "UAS | Trading Online",
    "منصة تجارة الجملة والتجزئة الموحدة (UAS)",
  ]);
  const defaultCompanyCandidate =
    statusData?.company_name ||
    (enterpriseProfile?.isConfigured ? enterpriseProfile.legalNameAr : "") ||
    "";
  const defaultCompanyName =
    defaultCompanyCandidate && !PLACEHOLDER_COMPANY_NAMES.has(defaultCompanyCandidate.trim())
      ? defaultCompanyCandidate
      : "";
  const companyNameInput = companyNameDraft ?? defaultCompanyName;
  const userEmailInput = userEmailDraft ?? (currentUser?.email || "");

  // Seat usage & SUPER_ADMIN seat release state
  const [seatDetails, setSeatDetails] = useState<SeatDetailsResponse | null>(null);
  const [loadingSeats, setLoadingSeats] = useState(false);
  const [releasingKey, setReleasingKey] = useState<string | null>(null);
  const [manualReleaseEmail, setManualReleaseEmail] = useState("");
  const [manualReleasePlatform, setManualReleasePlatform] = useState<SeatPlatform | "all">("all");

  // Runtime Mode Switcher State (persisted client-side even while UNLICENSED)
  const [modeOverride, setSelectedMode] = useState<"local" | "lan" | "cloud" | null>(null);
  const selectedMode: "local" | "lan" | "cloud" =
    modeOverride ??
    (typeof window !== "undefined" && isNativeAndroid()
      ? getStoredRuntimeMode()
      : statusData?.active_mode || (typeof window !== "undefined" ? getStoredRuntimeMode() : "local"));

  const activeWorkspaceSlug = resolveActiveWorkspaceSlug({
    currentOriginOrHost: typeof window !== "undefined" ? window.location.host : undefined,
    profileTenantSlug: enterpriseProfile?.tenantSlug,
    licenseTenantSlug: statusData?.tenant_slug,
    storedTenantId: typeof window !== "undefined" ? getStoredTenantSlug() : null,
  });
  const defaultTenantCloudUrl = resolveTenantCloudUrl(
    activeWorkspaceSlug,
    typeof window !== "undefined" ? window.location.origin : undefined
  );

  const effectiveServerPort = (() => {
    if (
      typeof statusData?.server_port === "number" &&
      Number.isInteger(statusData.server_port) &&
      statusData.server_port >= 1 &&
      statusData.server_port <= 65535
    ) {
      return statusData.server_port;
    }
    if (statusData?.lan_url) {
      try {
        const parsedPort = Number.parseInt(new URL(statusData.lan_url).port, 10);
        if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
          return parsedPort;
        }
      } catch {
        // Ignore malformed lan_url
      }
    }
    return resolveDefaultLocalPort();
  })();

  const isLegacyQatUrl = (val?: string | null): boolean => {
    const clean = String(val || "").trim();
    if (!clean) return false;
    try {
      const host = new URL(clean).hostname.toLowerCase();
      return host === LEGACY_CLOUD_DOMAIN || host.endsWith(`.${LEGACY_CLOUD_DOMAIN}`);
    } catch {
      return false;
    }
  };

  const defaultUsesNonLegacyDomain = !isLegacyQatUrl(defaultTenantCloudUrl);
  const statusCloudCandidate = (statusData?.cloud_url || "").trim().replace(/\/+$/, "");
  const effectiveDefaultCloudUrl =
    statusCloudCandidate && !(defaultUsesNonLegacyDomain && isLegacyQatUrl(statusCloudCandidate))
      ? statusCloudCandidate
      : defaultTenantCloudUrl || DEFAULT_CLOUD_API_URL;

  const [lanUrlInput, setLanUrlInput] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return getStoredServerUrls().lanUrl;
    }
    return "";
  });
  const [cloudUrlDraft, setCloudUrlDraft] = useState<string | null>(null);
  const storedCloudCandidate =
    typeof window !== "undefined"
      ? getStoredServerUrls(undefined, { tenantSlug: activeWorkspaceSlug }).cloudUrl
      : "";
  const cloudUrlInput =
    cloudUrlDraft ??
    (storedCloudCandidate && !(defaultUsesNonLegacyDomain && isLegacyQatUrl(storedCloudCandidate))
      ? storedCloudCandidate
      : effectiveDefaultCloudUrl);
  const [detectingLan, setDetectingLan] = useState(false);
  const [switchingMode, setSwitchingMode] = useState(false);

  const currentUserId = currentUser?.id;
  const currentUserRole = currentUser?.role ? String(currentUser.role) : "";
  const currentUserEmail = currentUser?.email ? String(currentUser.email) : "";

  const normalizedRole = currentUserRole.trim().toUpperCase();
  const isSuperAdmin =
    normalizedRole === "SUPER_ADMIN" ||
    normalizedRole === "ADMIN" ||
    normalizedRole === "TENANT_ADMIN" ||
    Boolean(seatDetails?.can_manage);

  const loadSeatDetailsAsync = useCallback(async (): Promise<SeatDetailsResponse | null> => {
    try {
      const onAndroid = isNativeAndroid();
      const base = resolveApiBaseUrl();
      // On Android in Local mode (no remote server configured), read offline seat store directly
      if (!onAndroid || base) {
        const headers: Record<string, string> = {};
        if (currentUserId) headers["x-uas-user-id"] = currentUserId;
        if (currentUserRole) headers["x-uas-role"] = currentUserRole;
        const emailQuery = currentUserEmail ? `?userEmail=${encodeURIComponent(currentUserEmail)}` : "";
        const res = await safeFetchJson<SeatDetailsResponse>(`${base}/api/licensing/seats${emailQuery}`, { headers });
        if (res.ok && !res.isHtmlFallback && res.data) {
          return res.data;
        }
      }
    } catch {
      // Fall back to offline Capacitor seat store
    }
    try {
      const offline = await getOfflineClientSeatUsage({
        actorRole: currentUserRole || "SUPER_ADMIN",
      });
      return offline as SeatDetailsResponse;
    } catch {
      return null;
    }
  }, [currentUserEmail, currentUserId, currentUserRole]);

  const fetchSeatDetails = useCallback(async () => {
    setLoadingSeats(true);
    try {
      const data = await loadSeatDetailsAsync();
      if (data) setSeatDetails(data);
    } finally {
      setLoadingSeats(false);
    }
  }, [loadSeatDetailsAsync]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadSeatDetailsAsync().then((data) => {
      if (!cancelled && data) {
        setSeatDetails(data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, loadSeatDetailsAsync]);

  if (!open) return null;

  const requestCode = statusData?.request_code || "REQ-0000-0000-0000-0000";
  const { cells, codeHash } = generateQrMatrix(requestCode, 11);

  const maxUsers =
    seatDetails?.usage?.maxUsers ??
    statusData?.seats?.max_users ??
    statusData?.max_users ??
    7;
  const usedUsers =
    seatDetails?.usage?.usedUsers ??
    statusData?.seats?.used_users ??
    0;
  const windowsBound =
    seatDetails?.usage?.windowsBound ??
    statusData?.seats?.windows_bound ??
    0;
  const androidBound =
    seatDetails?.usage?.androidBound ??
    statusData?.seats?.android_bound ??
    0;
  const perUserWin =
    seatDetails?.usage?.perUserDevices?.windows ??
    statusData?.per_user_devices?.windows ??
    1;
  const perUserAndroid =
    seatDetails?.usage?.perUserDevices?.android ??
    statusData?.per_user_devices?.android ??
    1;
  const boundUsers: SeatUserUsage[] = Array.isArray(seatDetails?.usage?.users)
    ? (seatDetails?.usage?.users as SeatUserUsage[])
    : [];

  function handleCopyRequestCode() {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(requestCode);
      setCopiedCode(true);
      onToast(isAr ? "تم نسخ رمز طلب الترخيص" : "Request Code copied to clipboard");
      setTimeout(() => setCopiedCode(false), 2500);
    }
  }

  async function runActivationRequest(payload: {
    licenseFileContent?: string;
    activationKey?: string;
  }) {
    setErrorMsg(null);
    setSuccessMsg(null);
    setActivating(true);

    const platform = detectClientPlatform();
    const clientHwid = getClientDeviceHwid();
    const effectiveEmail = (userEmailInput || currentUser?.email || "").trim();
    const effectiveCompany = companyNameInput.trim();
    const onAndroid = isNativeAndroid();

    try {
      let resolvedTenantUrl: string | null = null;
      let resolvedTenantSlug: string | null = null;
      let autoLoginUser: UasUser | null = null;
      let autoSessionToken: string | null = null;

      const normalizedPayload = payload.activationKey
        ? {
          ...payload,
          activationKey: extractUasKeyToken(payload.activationKey) ?? payload.activationKey.trim(),
        }
        : payload;

      // 1. Android APK online UASKEY-... flow: verify against Cloud/LAN server (defaults to https://trading-ye.online)
      //    and persist verified license + seat binding into localStorage immediately.
      if (onAndroid && normalizedPayload.activationKey) {
        const targetServer = resolveApiBaseUrl({ preferCloudFallback: true });
        const onlineRes = await activateOnlineKeyOnClient({
          activationKey: normalizedPayload.activationKey,
          confirmCompanyName: effectiveCompany || undefined,
          userEmail: effectiveEmail || undefined,
          platform,
          hwid: clientHwid,
          serverBaseUrl: targetServer,
        });
        if (!onlineRes.success) {
          throw new Error(onlineRes.error);
        }
        resolvedTenantSlug = onlineRes.tenantSlug || onlineRes.license.tenant_slug || null;
        resolvedTenantUrl = onlineRes.tenantUrl || onlineRes.license.tenant_url || null;
        if (onlineRes.auto_login && onlineRes.user) {
          autoLoginUser = onlineRes.user as UasUser;
        }
        // In Cloud/LAN mode on Android, exchange embedded admin_credentials for a real server session token (non-fatal if password changed)
        const cred = onlineRes.license.admin_credentials;
        if (cred && getStoredRuntimeMode() !== "local") {
          const authBase = (resolvedTenantUrl || targetServer || "").replace(/\/+$/, "");
          if (authBase) {
            const loginRes = await safeFetchJson<{ user?: UasUser; sessionToken?: string }>(
              `${authBase}/api/auth/login`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ identifier: cred.email, password: cred.password }),
              }
            );
            if (loginRes.ok && loginRes.data?.user) {
              autoLoginUser = loginRes.data.user;
              autoSessionToken = loginRes.data.sessionToken || null;
            } else if (loginRes.status === 401 || loginRes.status === 403) {
              // Admin password was already changed on the server; fall back gracefully to manual login
              autoLoginUser = null;
            }
          }
        }
      } else if (onAndroid && normalizedPayload.licenseFileContent) {
        // 2. Android APK `.uas` file flow: verify Ed25519 signature, expiry & company_name client-side
        //    and persist directly to localStorage; optionally sync seat registration in the background.
        const offlineRes = await activateOfflineClientLicense({
          licenseFileContent: normalizedPayload.licenseFileContent,
          confirmCompanyName: effectiveCompany || undefined,
          userEmail: effectiveEmail || undefined,
          platform,
          hwid: clientHwid,
        });
        if (!offlineRes.success) {
          throw new Error(offlineRes.error);
        }
        resolvedTenantSlug = offlineRes.tenantSlug || offlineRes.license.tenant_slug || null;
        resolvedTenantUrl = offlineRes.tenantUrl || offlineRes.license.tenant_url || null;
        if (offlineRes.auto_login && offlineRes.user) {
          autoLoginUser = offlineRes.user as UasUser;
        }
        const syncBase = resolvedTenantUrl || resolveApiBaseUrl({ preferCloudFallback: true });
        void syncOfflineSeatInBackground(offlineRes.license, {
          companyName: effectiveCompany || offlineRes.license.company_name,
          userEmail: effectiveEmail || undefined,
          platform,
          hwid: clientHwid,
          serverBaseUrl: syncBase,
        });
      } else {
        // 3. Desktop / Web / LAN server flow (with safe JSON parsing + static HTML fallback)
        const base = resolveApiBaseUrl();
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (currentUser?.id) headers["x-uas-user-id"] = currentUser.id;
        if (currentUser?.role) headers["x-uas-role"] = String(currentUser.role);

        const res = await safeFetchJson<{
          success?: boolean;
          error?: string;
          tenant_slug?: string | null;
          tenantSlug?: string | null;
          tenant_url?: string | null;
          tenantUrl?: string | null;
          auto_login?: boolean;
          user?: UasUser;
          session_token?: string;
          sessionToken?: string;
          license?: { tenant_slug?: string; tenant_url?: string };
        }>(
          `${base}/api/licensing/activate`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              ...normalizedPayload,
              companyName: effectiveCompany || undefined,
              userEmail: effectiveEmail || undefined,
              platform,
              hwid: clientHwid,
            }),
          }
        );

        if (res.isHtmlFallback || res.status === 0) {
          // Static export or unreachable local API -> run client-side WebCrypto verification
          const fallbackRes = normalizedPayload.activationKey
            ? await activateOnlineKeyOnClient({
              activationKey: normalizedPayload.activationKey,
              confirmCompanyName: effectiveCompany || undefined,
              userEmail: effectiveEmail || undefined,
              platform,
              hwid: clientHwid,
              serverBaseUrl: resolveApiBaseUrl({ preferCloudFallback: true }),
            })
            : await activateOfflineClientLicense({
              ...normalizedPayload,
              confirmCompanyName: effectiveCompany || undefined,
              userEmail: effectiveEmail || undefined,
              platform,
              hwid: clientHwid,
            });
          if (!fallbackRes.success) {
            throw new Error(fallbackRes.error);
          }
          resolvedTenantSlug = fallbackRes.tenantSlug || fallbackRes.license.tenant_slug || null;
          resolvedTenantUrl = fallbackRes.tenantUrl || fallbackRes.license.tenant_url || null;
          if (fallbackRes.auto_login && fallbackRes.user) {
            autoLoginUser = fallbackRes.user as UasUser;
          }
        } else if (!res.ok || !res.data?.success) {
          throw new Error(
            res.data?.error || (isAr ? "فشل تفعيل الترخيص" : "Failed to activate license")
          );
        } else {
          resolvedTenantSlug =
            res.data.tenantSlug || res.data.tenant_slug || res.data.license?.tenant_slug || null;
          resolvedTenantUrl =
            res.data.tenantUrl || res.data.tenant_url || res.data.license?.tenant_url || null;
          if (res.data.auto_login && res.data.user) {
            autoLoginUser = res.data.user;
            autoSessionToken = res.data.session_token || res.data.sessionToken || null;
          }
        }
      }

      const isApexTradingYe =
        typeof window !== "undefined" &&
        window.location.hostname.toLowerCase() === "trading-ye.online" &&
        !extractSubdomainSlugFromHost(window.location.host);
      if (resolvedTenantSlug && resolvedTenantSlug !== "default") {
        setStoredTenantId(resolvedTenantSlug);
      }
      if (resolvedTenantUrl) {
        let normalizedResolvedUrl = resolvedTenantUrl;
        if (defaultUsesNonLegacyDomain && isLegacyQatUrl(resolvedTenantUrl)) {
          const activeRootDomain = resolveDefaultCloudDomain(
            typeof window !== "undefined" ? window.location.origin : undefined
          );
          normalizedResolvedUrl = isApexTradingYe
            ? effectiveDefaultCloudUrl
            : resolvedTenantUrl.replace(/\.qat\.world/gi, `.${activeRootDomain}`);
        }
        setCloudUrlDraft(normalizedResolvedUrl);
        if (typeof window !== "undefined") {
          window.localStorage.setItem("uas_cloud_server_url", normalizedResolvedUrl);
        }
      }
      if (autoSessionToken) {
        setStoredSessionToken(autoSessionToken);
      }

      setSuccessMsg(
        isAr
          ? autoLoginUser
            ? "تم تفعيل الترخيص وتسجيل الدخول تلقائياً إلى مساحة المنشأة!"
            : "تم تفعيل الترخيص بنجاح وتوثيقه مشفراً مع قفل اسم المنشأة ومقعد المستخدم!"
          : autoLoginUser
            ? "License activated and signed in automatically!"
            : "License activated, company lock verified, and device seat bound!"
      );
      onToast(
        isAr
          ? autoLoginUser
            ? "تم تفعيل المنظومة وتسجيل الدخول تلقائياً"
            : "تم تفعيل المنظومة بنجاح"
          : autoLoginUser
            ? "System activated and signed in automatically"
            : "System activated successfully"
      );
      if (payload.activationKey) setSerialKey("");
      onRefreshStatus();
      await fetchSeatDetails();

      if (autoLoginUser && onAutoLogin) {
        onAutoLogin(autoLoginUser, autoSessionToken);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "";
      setErrorMsg(message || (isAr ? "فشل التفعيل" : "Activation failed"));
    } finally {
      setActivating(false);
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await runActivationRequest({ licenseFileContent: text });
    } finally {
      e.target.value = "";
    }
  }

  async function handleSerialActivate(e: React.FormEvent) {
    e.preventDefault();
    if (!serialKey.trim()) return;
    await runActivationRequest({ activationKey: serialKey.trim() });
  }

  async function handleReleaseSeat(targetEmail: string, targetPlatform: SeatPlatform | "all") {
    const cleanEmail = targetEmail.trim().toLowerCase();
    if (!cleanEmail) return;

    const actionKey = `${cleanEmail}:${targetPlatform}`;
    setReleasingKey(actionKey);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const onAndroid = isNativeAndroid();
      const base = resolveApiBaseUrl();
      let handledByServer = false;

      if (!onAndroid || base) {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (currentUser?.id) headers["x-uas-user-id"] = currentUser.id;
        if (currentUser?.role) headers["x-uas-role"] = String(currentUser.role);

        const res = await safeFetchJson<{ success?: boolean; error?: string }>(
          `${base}/api/licensing/seats/release`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              userEmail: cleanEmail,
              platform: targetPlatform,
              actor: {
                userId: currentUser?.id || "u1",
                userRole: currentUser?.role || "SUPER_ADMIN",
              },
            }),
          }
        );

        if (!res.isHtmlFallback && res.status !== 0) {
          handledByServer = true;
          if (!res.ok || !res.data?.success) {
            throw new Error(
              res.data?.error || (isAr ? "فشل إلغاء ربط الجهاز" : "Failed to release device seat")
            );
          }
        }
      }

      if (!handledByServer) {
        const offlineRes = await releaseOfflineClientSeat({
          userEmail: cleanEmail,
          platform: targetPlatform,
          actorRole: currentUser?.role ? String(currentUser.role) : "SUPER_ADMIN",
        });
        if (!offlineRes.success) {
          throw new Error(offlineRes.error);
        }
      }

      const msg = isAr
        ? `تم إلغاء ربط الجهاز للمستخدم (${cleanEmail}) وتحرير المقعد بنجاح.`
        : `Released device seat for ${cleanEmail} (${targetPlatform}).`;
      setSuccessMsg(msg);
      onToast(msg);
      setManualReleaseEmail("");
      await fetchSeatDetails();
      onRefreshStatus();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "";
      setErrorMsg(message || (isAr ? "تعذر إلغاء ربط الجهاز" : "Could not release seat"));
    } finally {
      setReleasingKey(null);
    }
  }

  async function handleReviewSeatDevice(params: {
    action: "APPROVE" | "REJECT" | "REVOKE";
    userEmail: string;
    platform: SeatPlatform;
    deviceId: string;
    deviceName?: string;
  }) {
    const actionKey = `review:${params.userEmail}:${params.platform}:${params.deviceId}`;
    setReleasingKey(actionKey);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const base = resolveApiBaseUrl();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (currentUser?.id) headers["x-uas-user-id"] = currentUser.id;
      if (currentUser?.role) headers["x-uas-role"] = String(currentUser.role);
      const res = await safeFetchJson<{ success?: boolean; error?: string }>(
        `${base}/api/licensing/seats/review`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            action: params.action,
            userEmail: params.userEmail,
            platform: params.platform,
            deviceId: params.deviceId,
            deviceName: params.deviceName,
            actor: {
              userId: currentUser?.id || "u1",
              userRole: currentUser?.role || "SUPER_ADMIN",
            },
          }),
        }
      );
      if (!res.ok || !res.data?.success) {
        throw new Error(res.data?.error || (isAr ? "فشل تنفيذ المراجعة" : "Device review failed"));
      }
      const msg =
        params.action === "APPROVE"
          ? isAr
            ? `تم اعتماد الجهاز (${params.deviceId}) بنجاح.`
            : `Approved device (${params.deviceId}).`
          : params.action === "REJECT"
            ? isAr
              ? `تم رفض طلب الجهاز (${params.deviceId}).`
              : `Rejected device (${params.deviceId}).`
            : isAr
              ? `تم إلغاء صلاحية الجهاز (${params.deviceId}).`
              : `Revoked device (${params.deviceId}).`;
      setSuccessMsg(msg);
      onToast(msg);
      await fetchSeatDetails();
      onRefreshStatus();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "";
      setErrorMsg(message || (isAr ? "تعذر مراجعة الجهاز" : "Could not review device"));
    } finally {
      setReleasingKey(null);
    }
  }

  async function handleAutoDetectLanInModal() {
    setDetectingLan(true);
    try {
      const detected = await detectReachableLanEndpoint({
        currentOrigin: typeof window !== "undefined" ? window.location.origin : undefined,
        savedLanUrl: lanUrlInput,
        serverLanIps: statusData?.server_lan_ips,
        expectedTenantSlug: activeWorkspaceSlug,
        defaultPort: effectiveServerPort,
        timeoutMs: 1500,
      });
      if (detected.detectedUrl) {
        setLanUrlInput(detected.detectedUrl);
        onToast(
          isAr
            ? `✅ تم اكتشاف عنوان الشبكة المحلية: ${detected.detectedUrl}`
            : `✅ Detected LAN URL: ${detected.detectedUrl}`
        );
      } else {
        onToast(
          isAr
            ? "ℹ️ لم يُكتشف خادم شبكة محلي تلقائياً؛ أدخل العنوان يدوياً."
            : "ℹ️ No LAN endpoint auto-detected; please enter manually."
        );
      }
    } finally {
      setDetectingLan(false);
    }
  }

  async function handleSwitchMode(targetMode: "local" | "lan" | "cloud", customUrl?: string) {
    setSwitchingMode(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const chosenUrl =
        targetMode === "cloud"
          ? (customUrl ?? cloudUrlInput).trim() || effectiveDefaultCloudUrl
          : targetMode === "lan"
            ? (customUrl ?? lanUrlInput).trim()
            : "";

      // 1. Always persist mode & server URL immediately to localStorage (works even when UNLICENSED)
      const persisted = setStoredRuntimeMode(targetMode, chosenUrl, undefined, {
        tenantSlug: activeWorkspaceSlug,
      });
      setSelectedMode(persisted.mode);
      if (targetMode === "cloud") setCloudUrlDraft(persisted.serverUrl);
      if (targetMode === "lan") setLanUrlInput(persisted.serverUrl);

      // 2. Best-effort sync to backend /api/system/runtime on Desktop/Server (never fail or snap back on Android or while UNLICENSED)
      const onAndroid = isNativeAndroid();
      if (!onAndroid) {
        const res = await safeFetchJson<{ success?: boolean; error?: string }>("/api/system/runtime", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: targetMode,
            ...(targetMode === "cloud" ? { cloudUrl: persisted.serverUrl } : {}),
          }),
        });
        if (
          !res.isHtmlFallback &&
          res.status !== 0 &&
          res.status !== 401 &&
          res.status !== 402 &&
          (!res.ok || res.data?.error)
        ) {
          throw new Error(res.data?.error || "Failed to switch mode");
        }
      }

      const label =
        targetMode === "cloud"
          ? isAr
            ? `تم تفعيل الوضع السحابي (${persisted.serverUrl})`
            : `Switched to Cloud mode (${persisted.serverUrl})`
          : targetMode === "lan"
            ? isAr
              ? `تم تفعيل وضع الشبكة المحلية (${persisted.serverUrl})`
              : `Switched to LAN mode (${persisted.serverUrl})`
            : isAr
              ? "تم تفعيل الوضع المحلي (Local)"
              : "Switched to Local mode";

      setSuccessMsg(label);
      onToast(label);
      onRefreshStatus();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "";
      setErrorMsg(message || "Failed to switch runtime mode");
    } finally {
      setSwitchingMode(false);
    }
  }

  const status = statusData?.license_status || "UNLICENSED";
  const isValid = Boolean(statusData?.is_valid);
  // Allow switching between Local, LAN, and Cloud BEFORE activation (when UNLICENSED)
  const allowedModes: ("local" | "lan" | "cloud")[] = isValid
    ? statusData?.allowed_modes || ["local", "lan", "cloud"]
    : ["local", "lan", "cloud"];
  const lockedCompanyName =
    statusData?.company_name ||
    seatDetails?.company_name ||
    statusData?.customer_name ||
    null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/80 backdrop-blur-md overflow-y-auto">
      <div className="relative w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl p-6 sm:p-8 space-y-5 my-auto text-slate-900 dark:text-slate-100">
        {/* Header & Status Indicator */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-5">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-black bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>UAS Ed25519 Company-Locked Multi-Seat Licensing</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-black">
              {isAr ? "إدارة الترخيص ومقاعد الأجهزة وبيئة التشغيل" : "License, Device Seats & Runtime"}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isAr
                ? `ترخيص مؤسسي مقيد باسم المنشأة (${maxUsers} مستخدمين × [${perUserWin} ويندوز + ${perUserAndroid} أندرويد] لكل مستخدم)`
                : `Company-locked license (${maxUsers} Users × [${perUserWin} Windows + ${perUserAndroid} Android] per user)`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onRefreshStatus();
                fetchSeatDetails();
              }}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 transition"
              title={isAr ? "تحديث الحالة" : "Refresh Status"}
            >
              <RefreshCw className={`w-4 h-4 ${loadingSeats ? "animate-spin" : ""}`} />
            </button>
            {isValid && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 transition"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Status Alert Banner */}
        <div
          className={`p-4 rounded-2xl border text-xs font-bold flex items-center justify-between gap-3 ${isValid
            ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200"
            : status === "CLOCK_TAMPER" || status === "COMPANY_MISMATCH"
              ? "bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200"
              : status === "EXPIRED"
                ? "bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-200"
                : "bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200"
            }`}
        >
          <div className="flex items-center gap-2.5">
            {isValid ? (
              <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0" />
            )}
            <div>
              <div className="font-black text-sm">
                {isValid
                  ? isAr
                    ? `مرخص للمنشأة: ${lockedCompanyName || "مؤسسة معتمدة"}`
                    : `Licensed to: ${lockedCompanyName || "Authorized Enterprise"}`
                  : status === "COMPANY_MISMATCH"
                    ? isAr
                      ? "اسم المنشأة لا يطابق الترخيص المعتمد"
                      : "Company Name Mismatch Against License"
                    : status === "CLOCK_TAMPER"
                      ? isAr
                        ? "تنبيه أمان: تم اكتشاف تلاعب بساعة وتاريخ الجهاز"
                        : "Security Alert: Monotonic Clock Rollback Detected"
                      : status === "EXPIRED"
                        ? isAr
                          ? "انتهت صلاحية الترخيص الحالي"
                          : "License Has Expired"
                        : status === "HWID_MISMATCH"
                          ? isAr
                            ? "الترخيص مرتبط بجهاز كمبيوتر آخر"
                            : "Hardware Fingerprint Mismatch"
                          : isAr
                            ? "المنظومة غير مفعلة (تحتاج إلى ترخيص)"
                            : "System Unlicensed"}
              </div>
              <div className="text-[11px] opacity-80 mt-0.5">
                {statusData?.error ||
                  (isValid
                    ? isAr
                      ? `رقم الترخيص: ${statusData?.license_id} • متبقي ${statusData?.remaining_days} يوماً • المستخدمون: ${usedUsers} / ${maxUsers}`
                      : `ID: ${statusData?.license_id} • ${statusData?.remaining_days} days remaining • Seats: ${usedUsers} / ${maxUsers} Users`
                    : isAr
                      ? "يرجى إدخال اسم المنشأة المطابق للترخيص ورفع ملف .uas أو المفتاح التسلسلي"
                      : "Confirm company name below and upload your .uas file or enter your activation key")}
              </div>
            </div>
          </div>

          <div className="text-end shrink-0">
            <span className="font-mono text-xs px-2.5 py-1 rounded-lg bg-white/70 dark:bg-black/30 border border-current">
              {status}
            </span>
          </div>
        </div>

        {/* Live Seat Usage Indicator Bar (X / 7 Users, Windows & Android slots) */}
        <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <div className="font-black flex items-center gap-2">
                <span>
                  {isAr
                    ? `استهلاك المقاعد: ${usedUsers} / ${maxUsers} مستخدمين`
                    : `Active Seat Usage: ${usedUsers} / ${maxUsers} Users`}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                  {usedUsers} / {maxUsers} Users
                </span>
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {isAr
                  ? `الحصة لكل مستخدم: ${perUserWin} ويندوز + ${perUserAndroid} أندرويد • الأجهزة المربوطة: ${windowsBound} ويندوز / ${androidBound} أندرويد`
                  : `Quota per user: ${perUserWin} Windows + ${perUserAndroid} Android • Bound: ${windowsBound} Win / ${androidBound} Android`}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[11px]">
              <Laptop className="w-3.5 h-3.5 text-sky-600" />
              <span>Win {windowsBound}/{maxUsers * perUserWin}</span>
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[11px]">
              <Smartphone className="w-3.5 h-3.5 text-emerald-600" />
              <span>Android {androidBound}/{maxUsers * perUserAndroid}</span>
            </span>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap border-b border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setActiveTab("activate")}
            className={`pb-2.5 px-3.5 text-xs font-black border-b-2 transition flex items-center gap-1.5 ${activeTab === "activate"
              ? "border-emerald-600 text-emerald-600 dark:text-emerald-400"
              : "border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white"
              }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{isAr ? "تفعيل الترخيص" : "Activate License"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("seats");
              fetchSeatDetails();
            }}
            className={`pb-2.5 px-3.5 text-xs font-black border-b-2 transition flex items-center gap-1.5 ${activeTab === "seats"
              ? "border-emerald-600 text-emerald-600 dark:text-emerald-400"
              : "border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white"
              }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>
              {isAr
                ? `مقاعد الأجهزة (${usedUsers}/${maxUsers})`
                : `Device Seats (${usedUsers}/${maxUsers})`}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("request")}
            className={`pb-2.5 px-3.5 text-xs font-black border-b-2 transition flex items-center gap-1.5 ${activeTab === "request"
              ? "border-emerald-600 text-emerald-600 dark:text-emerald-400"
              : "border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white"
              }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>{isAr ? "رمز طلب الترخيص" : "Request Code"}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("mode")}
            className={`pb-2.5 px-3.5 text-xs font-black border-b-2 transition flex items-center gap-1.5 ${activeTab === "mode"
              ? "border-emerald-600 text-emerald-600 dark:text-emerald-400"
              : "border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white"
              }`}
          >
            <Network className="w-3.5 h-3.5" />
            <span>{isAr ? "وضع التشغيل (LAN / Cloud)" : "Runtime Mode"}</span>
          </button>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Tab 1: Activate License */}
        {activeTab === "activate" && (
          <div className="space-y-4">
            {/* Company Name Confirmation & User Seat Email */}
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-emerald-600" />
                  <h4 className="font-extrabold text-xs">
                    {isAr
                      ? "تأكيد اسم المنشأة وحساب المستخدم (Company Lock & User Seat)"
                      : "Company Name Lock & User Seat Confirmation"}
                  </h4>
                </div>
                {lockedCompanyName && (
                  <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                    {isAr ? `مقفل على: ${lockedCompanyName}` : `Locked: ${lockedCompanyName}`}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${formUid}-f1`} className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    {isAr
                      ? "اسم المنشأة المطابق للترخيص (Company Name)"
                      : "Confirmed Company Name"}
                  </label>
                  <input id={`${formUid}-f1`} name="license-company-name-input"
                    type="text"
                    data-testid="license-company-name-input"
                    value={companyNameInput}
                    onChange={(e) => setCompanyNameInput(e.target.value)}
                    placeholder={
                      isAr
                        ? "مثال: شركة الجابري للتجارة"
                        : "e.g. Al-Jabri Trading Co."
                    }
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>

                <div>
                  <label htmlFor={`${formUid}-f2`} className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    {isAr
                      ? "البريد الإلكتروني للمستخدم (User Seat Email)"
                      : "User Email for Device Seat"}
                  </label>
                  <input id={`${formUid}-f2`} name="license-user-email-input"
                    type="email"
                    data-testid="license-user-email-input"
                    value={userEmailInput}
                    onChange={(e) => setUserEmailInput(e.target.value)}
                    placeholder="user@company.com"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isAr
                  ? "عند التفعيل لأول مرة يتم اعتماد اسم المنشأة تلقائياً، ويرفض النظام أي ترخيص لمنشأة أخرى أو تجاوز حد 7 مستخدمين × (1 ويندوز + 1 أندرويد)."
                  : "On first install the company profile is initialized to the licensed company name; mismatched company licenses or > 7 users × (1 Win + 1 Android) are blocked."}
              </p>
            </div>

            {/* Offline .uas File Uploader (USB flash drive buyers) */}
            <div className="p-5 rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-emerald-500 dark:hover:border-emerald-500 transition text-center space-y-3 bg-slate-50/50 dark:bg-slate-950/30">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 mx-auto flex items-center justify-center">
                <FileCheck className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-extrabold text-sm">
                  {isAr ? "رفع ملف الترخيص (.uas) — تفعيل فوري دون إنترنت" : "Upload .uas License File (100% Offline)"}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {isAr
                    ? "خاص بمشتري الفلاش ميموري USB أو التراخيص المرسلة عبر البريد/الإشعارات"
                    : "For USB flash drive buyers or licenses received via Notice/Email"}
                </p>
              </div>

              <label className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl accent-bg text-xs font-bold cursor-pointer shadow-sm hover:opacity-95 transition">
                <Upload className="w-3.5 h-3.5" />
                <span>{activating ? (isAr ? "جاري التحقق..." : "Validating...") : isAr ? "اختيار ملف license.uas" : "Choose license.uas"}</span>
                <input id={`${formUid}-f3`} name="file_field_3"
                  type="file"
                  accept=".uas,.json,application/json,text/plain,*/*"
                  onChange={handleFileUpload}
                  disabled={activating}
                  className="hidden"
                />
              </label>
            </div>

            {/* Online Serial Key Input */}
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-600" />
                <h4 className="font-bold text-xs">
                  {isAr ? "التفعيل عبر المفتاح التسلسلي الرقمي (Online Serial Key)" : "Online Serial Activation Key"}
                </h4>
              </div>

              <form onSubmit={handleSerialActivate} className="flex gap-2">
                <input id={`${formUid}-f4`} name="text_field_4" aria-label="UASKEY-"
                  type="text"
                  value={serialKey}
                  onChange={(e) => setSerialKey(e.target.value)}
                  placeholder="UASKEY-..."
                  className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/50 px-3.5 py-2 text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
                <button
                  type="submit"
                  disabled={activating || !serialKey.trim()}
                  className="px-4 py-2 rounded-xl accent-bg text-xs font-black shadow-sm disabled:opacity-50 transition"
                >
                  {activating ? (isAr ? "جاري التفعيل..." : "Activating...") : isAr ? "تفعيل" : "Activate"}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Tab 2: Seat Management, 2nd+ Device Approval Queue & Device Release */}
        {activeTab === "seats" && (
          <div className="space-y-4">
            {!isSuperAdmin && Array.isArray(seatDetails?.my_requests) && seatDetails.my_requests.length > 0 && (
              <div className="p-3.5 rounded-2xl border border-amber-300 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/25 space-y-2 text-xs">
                <div className="font-extrabold text-amber-900 dark:text-amber-200">
                  {isAr ? "حالة طلبات أجهزتك الإضافية" : "Your Additional Device Requests"}
                </div>
                {seatDetails.my_requests.map((req) => (
                  <div key={`${req.platform}:${req.hwid}`} className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900 p-2.5 rounded-xl border border-amber-200 dark:border-amber-800/50">
                    <span className="font-mono font-bold">{req.deviceName || req.hwid} ({req.platform})</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500/15 text-amber-800 dark:text-amber-300">
                      {req.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {isSuperAdmin && Array.isArray(seatDetails?.usage?.pendingRequests) && seatDetails.usage.pendingRequests.length > 0 && (
              <div className="p-4 rounded-2xl border border-amber-300 dark:border-amber-700/60 bg-amber-50/60 dark:bg-amber-950/20 space-y-2.5">
                <div className="text-xs font-extrabold text-amber-900 dark:text-amber-200">
                  {isAr
                    ? `طلبات اعتماد الأجهزة الإضافية (${seatDetails.usage.pendingRequests.length} PENDING_APPROVAL)`
                    : `Pending 2nd+ Device Requests (${seatDetails.usage.pendingRequests.length})`}
                </div>
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {seatDetails.usage.pendingRequests.map((req) => {
                    const busyKey = `review:${req.userEmail}:${req.platform}:${req.hwid}`;
                    return (
                      <div
                        key={`${req.userEmail}:${req.platform}:${req.hwid}`}
                        className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/60 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-mono font-bold">{req.userEmail} • {req.platform} • {req.hwid}</div>
                          <div className="text-[11px] text-slate-500">{req.deviceName} • {req.clientSummary}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={releasingKey === busyKey}
                            onClick={() =>
                              void handleReviewSeatDevice({
                                action: "APPROVE",
                                userEmail: req.userEmail,
                                platform: req.platform,
                                deviceId: req.hwid,
                                deviceName: req.deviceName,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-50"
                          >
                            {isAr ? "اعتماد" : "Approve"}
                          </button>
                          <button
                            type="button"
                            disabled={releasingKey === busyKey}
                            onClick={() =>
                              void handleReviewSeatDevice({
                                action: "REJECT",
                                userEmail: req.userEmail,
                                platform: req.platform,
                                deviceId: req.hwid,
                                deviceName: req.deviceName,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold disabled:opacity-50"
                          >
                            {isAr ? "رفض" : "Reject"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-extrabold">
                  {isAr
                    ? `جدول مقاعد المستخدمين (${usedUsers} / ${maxUsers}Users)`
                    : `Licensed User Seats (${usedUsers} / ${maxUsers} Users)`}
                </div>
                <span className="text-[11px] font-mono text-slate-500">
                  {perUserWin} Windows + {perUserAndroid} Android / User
                </span>
              </div>

              {boundUsers.length === 0 ? (
                <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-500 text-center">
                  {isAr
                    ? "لا توجد أجهزة مربوطة حالياً بهذا الترخيص."
                    : "No active device seats bound to this license yet."}
                </div>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {boundUsers.map((u) => (
                    <div
                      key={u.userEmail}
                      className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="font-mono font-bold text-slate-800 dark:text-slate-100">
                          {u.userEmail}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border ${u.windows
                              ? "bg-sky-500/10 border-sky-500/30 text-sky-700 dark:text-sky-300"
                              : "bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-400"
                              }`}
                          >
                            <Laptop className="w-3 h-3" />
                            <span>
                              Windows: {u.windows ? `${u.windows.hwid.split(",").filter(Boolean).length}/${perUserWin} (${u.windows.hwid.slice(0, 8)})` : `0/${perUserWin}`}
                            </span>
                          </span>

                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border ${u.android
                              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                              : "bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-400"
                              }`}
                          >
                            <Smartphone className="w-3 h-3" />
                            <span>
                              Android: {u.android ? `${u.android.hwid.split(",").filter(Boolean).length}/${perUserAndroid} (${u.android.hwid.slice(0, 8)})` : `0/${perUserAndroid}`}
                            </span>
                          </span>
                        </div>
                      </div>

                      {isSuperAdmin && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {u.windows && (
                            <button
                              type="button"
                              onClick={() => handleReleaseSeat(u.userEmail, "windows")}
                              disabled={releasingKey === `${u.userEmail}:windows`}
                              className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/30 text-[11px] font-bold inline-flex items-center gap-1 transition disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>{isAr ? "إلغاء ربط ويندوز" : "Release Win"}</span>
                            </button>
                          )}
                          {u.android && (
                            <button
                              type="button"
                              onClick={() => handleReleaseSeat(u.userEmail, "android")}
                              disabled={releasingKey === `${u.userEmail}:android`}
                              className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/30 text-[11px] font-bold inline-flex items-center gap-1 transition disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>{isAr ? "إلغاء ربط أندرويد" : "Release Android"}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleReleaseSeat(u.userEmail, "all")}
                            disabled={releasingKey === `${u.userEmail}:all`}
                            className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold inline-flex items-center gap-1 transition disabled:opacity-50"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{isAr ? "إلغاء ربط الجهاز / Release Device Seat" : "Release Device Seat"}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Direct SUPER_ADMIN Release Device Seat panel */}
            {isSuperAdmin && (
              <div className="p-4 rounded-2xl border border-rose-200 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/20 space-y-3">
                <div className="text-xs font-extrabold text-rose-800 dark:text-rose-200 flex items-center gap-2">
                  <Trash2 className="w-4 h-4" />
                  <span>
                    {isAr
                      ? "إلغاء ربط الجهاز / Release Device Seat (مدير النظام العام SUPER_ADMIN)"
                      : "إلغاء ربط الجهاز / Release Device Seat (SUPER_ADMIN)"}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  {isAr
                    ? "تحرير مقعد جهاز كمبيوتر أو هاتف مفقود/مستبدل لإتاحة التفعيل على جهاز جديد."
                    : "Free a lost or replaced laptop/phone seat so the user can activate on a replacement device."}
                </p>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input id={`${formUid}-f5`} name="email_field_5" aria-label={isAr ? "البريد الإلكتروني للمستخدم (user@company.com)" : "User email (user@company.com)"}
                    type="email"
                    value={manualReleaseEmail}
                    onChange={(e) => setManualReleaseEmail(e.target.value)}
                    placeholder={isAr ? "البريد الإلكتروني للمستخدم (user@company.com)" : "User email (user@company.com)"}
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono font-bold"
                  />
                  <select id={`${formUid}-f6`} name="select_field_6" aria-label="اختيار قيمة"
                    value={manualReleasePlatform}
                    onChange={(e) => setManualReleasePlatform(e.target.value as SeatPlatform | "all")}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold"
                  >
                    <option value="all">{isAr ? "جميع الأجهزة (Win + Android)" : "All Devices (Win + Android)"}</option>
                    <option value="windows">{isAr ? "جهاز ويندوز فقط (Windows)" : "Windows Only"}</option>
                    <option value="android">{isAr ? "جهاز أندرويد فقط (Android)" : "Android Only"}</option>
                  </select>
                  <button
                    type="button"
                    data-testid="release-device-seat-btn"
                    onClick={() => handleReleaseSeat(manualReleaseEmail, manualReleasePlatform)}
                    disabled={!manualReleaseEmail.trim() || Boolean(releasingKey)}
                    className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black inline-flex items-center justify-center gap-1.5 disabled:opacity-50 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>إلغاء ربط الجهاز / Release Device Seat</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Machine Request Code */}
        {activeTab === "request" && (
          <div className="space-y-4">
            <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="text-xs font-bold text-slate-500 dark:text-slate-400">
                {isAr ? "رمز تعريف الجهاز الفريد (Machine Request Code):" : "Machine Request Code:"}
              </div>

              <div className="flex items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-300 dark:border-slate-700">
                <span className="font-mono text-base font-black text-emerald-600 dark:text-emerald-400 tracking-wider select-all">
                  {requestCode}
                </span>

                <button
                  type="button"
                  onClick={handleCopyRequestCode}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold flex items-center gap-1.5 transition"
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCode ? (isAr ? "تم النسخ" : "Copied") : isAr ? "نسخ" : "Copy"}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    openExternalOrWhatsApp({
                      text: `طلب ترخيص منظومة UAS ERP:\nاسم المؤسسة: ${companyNameInput || ""}\nرمز الجهاز: ${requestCode}`,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-xs font-bold hover:bg-emerald-500/20 transition"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>{isAr ? "إرسال إشعار التفعيل" : "Send Activation Notice"}</span>
                </button>
              </div>
            </div>

            {/* QR Code Presentation */}
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex items-center gap-5">
              <svg
                width="74"
                height="74"
                viewBox="0 0 74 74"
                className="bg-white p-1 rounded-xl border border-slate-200 shrink-0"
              >
                {cells.map((cell, idx) => (
                  <rect
                    key={idx}
                    x={cell.c * 6 + 4}
                    y={cell.r * 6 + 4}
                    width="5"
                    height="5"
                    fill="#065f46"
                    rx="1"
                  />
                ))}
              </svg>

              <div className="text-xs space-y-1 text-slate-500 dark:text-slate-400">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {isAr ? "مسح الرمز عبر الهاتف الذكي" : "Scan Request Code with Phone"}
                </div>
                <div className="text-[11px] font-mono text-emerald-600 font-bold">
                  ID: {codeHash}
                </div>
                <p>
                  {isAr
                    ? "يمكن للبائع أو مهندس الدعم الفني مسح هذا الرمز مباشرة لإصدار ملف ترخيص (.uas) فوري لجهازك."
                    : "Support engineers can scan this QR code to generate and issue your license immediately."}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Tab 4: Runtime Mode Switcher */}
        {activeTab === "mode" && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Local Mode */}
              <button
                type="button"
                onClick={() => handleSwitchMode("local")}
                disabled={switchingMode || !allowedModes.includes("local")}
                className={`p-4 rounded-2xl border text-start space-y-2 transition relative ${selectedMode === "local"
                  ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30 ring-2 ring-emerald-500/30"
                  : "border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
                  } ${!allowedModes.includes("local") ? "opacity-50 cursor-not-allowed" : ""}`}
              >
                <div className="w-8 h-8 rounded-xl bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-300">
                  <HardDrive className="w-4 h-4" />
                </div>
                <div className="font-extrabold text-xs">
                  {isAr ? "محلي (Standalone)" : "Local Single PC"}
                </div>
                <div className="text-[11px] text-slate-400 font-mono" dir="ltr">localhost:{effectiveServerPort}</div>
              </button>

              {/* LAN Server Mode */}
              <button
                type="button"
                onClick={() => handleSwitchMode("lan")}
                disabled={switchingMode || !allowedModes.includes("lan")}
                className={`p-4 rounded-2xl border text-start space-y-2 transition relative ${selectedMode === "lan"
                  ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30 ring-2 ring-emerald-500/30"
                  : "border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
                  } ${!allowedModes.includes("lan") ? "opacity-50 cursor-not-allowed" : ""}`}
              >
                <div className="w-8 h-8 rounded-xl bg-indigo-500/10 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                  <Network className="w-4 h-4" />
                </div>
                <div className="font-extrabold text-xs">
                  {isAr ? "خادم شبكة (Office LAN)" : "Office LAN Server"}
                </div>
                <div className="text-[11px] text-slate-400 font-mono" dir="ltr">0.0.0.0:{effectiveServerPort}</div>
              </button>

              {/* Cloud Mode */}
              <button
                type="button"
                onClick={() => handleSwitchMode("cloud")}
                disabled={switchingMode || !allowedModes.includes("cloud")}
                className={`p-4 rounded-2xl border text-start space-y-2 transition relative ${selectedMode === "cloud"
                  ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30 ring-2 ring-emerald-500/30"
                  : "border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
                  } ${!allowedModes.includes("cloud") ? "opacity-50 cursor-not-allowed" : ""}`}
              >
                <div className="w-8 h-8 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
                  <Globe2 className="w-4 h-4" />
                </div>
                <div className="font-extrabold text-xs">
                  {isAr ? "سحابي (Cloud Hosted)" : "Cloud Server"}
                </div>
                <div className="text-[11px] text-slate-400 font-mono truncate" dir="ltr">
                  {effectiveDefaultCloudUrl}
                </div>
              </button>
            </div>

            {/* Mode Details & Server URL Configuration Box */}
            {selectedMode === "lan" && (
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                <div className="font-bold flex flex-wrap items-center justify-between gap-2">
                  <span>{isAr ? "رابط خادم الشبكة المحلية (Office LAN URL):" : "Office LAN Server URL:"}</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-emerald-600 font-black">
                      {lanUrlInput || (isAr ? "غير محدد" : "Not set")}
                    </span>
                    <button
                      type="button"
                      disabled={detectingLan}
                      onClick={() => void handleAutoDetectLanInModal()}
                      className="px-2 py-1 rounded-lg border border-indigo-400/50 text-indigo-600 dark:text-indigo-300 text-[10px] font-bold hover:bg-indigo-50 dark:hover:bg-indigo-950/30 transition inline-flex items-center gap-1"
                    >
                      <RefreshCw className={`w-3 h-3 ${detectingLan ? "animate-spin" : ""}`} />
                      <span>{isAr ? "اكتشاف LAN" : "Auto-Detect"}</span>
                    </button>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input id={`${formUid}-f7`} name="url_field_7" aria-label={isAr ? "أدخل عنوان خادم الشبكة المحلية..." : "Enter Office LAN Server URL..."}
                    type="url"
                    dir="ltr"
                    value={lanUrlInput}
                    onChange={(e) => setLanUrlInput(e.target.value)}
                    placeholder={isAr ? "أدخل عنوان خادم الشبكة المحلية..." : "Enter Office LAN Server URL..."}
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono font-bold"
                  />
                  <button
                    type="button"
                    disabled={switchingMode || !lanUrlInput.trim()}
                    onClick={() => handleSwitchMode("lan", lanUrlInput)}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black disabled:opacity-50 transition"
                  >
                    {isAr ? "حفظ والاتصال بالشبكة" : "Save & Connect LAN"}
                  </button>
                </div>
                <div className="text-slate-500 dark:text-slate-400 text-[11px]">
                  {isAr
                    ? `الأجهزة المتصلة حالياً: ${statusData?.active_seats || 1} من أصل ${statusData?.max_lan_seats || 10} مقاعد مسموحة.`
                    : `Active Workstations: ${statusData?.active_seats || 1} of ${statusData?.max_lan_seats || 10} allowed LAN seats.`}
                </div>
              </div>
            )}

            {selectedMode === "cloud" && (
              <div className="p-4 rounded-2xl bg-amber-50/40 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 space-y-3 text-xs">
                <div className="font-bold flex items-center justify-between gap-2">
                  <span>{isAr ? "رابط الخادم السحابي (Cloud Server URL):" : "Cloud Server URL:"}</span>
                  <span className="font-mono text-amber-700 dark:text-amber-300 font-black" dir="ltr">
                    {cloudUrlInput || effectiveDefaultCloudUrl}
                  </span>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input id={`${formUid}-f8`} name="url_field_8" aria-label={effectiveDefaultCloudUrl}
                    type="url"
                    dir="ltr"
                    value={cloudUrlInput}
                    onChange={(e) => setCloudUrlDraft(e.target.value)}
                    placeholder={effectiveDefaultCloudUrl}
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono font-bold"
                  />
                  <button
                    type="button"
                    disabled={switchingMode || !cloudUrlInput.trim()}
                    onClick={() => handleSwitchMode("cloud", cloudUrlInput)}
                    className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black disabled:opacity-50 transition"
                  >
                    {isAr ? "حفظ والاتصال بالسحابة" : "Save & Connect Cloud"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Footer info */}
        <div className="flex items-center justify-between text-[11px] text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
          <span>UAS Accounting System • Company-Locked Multi-Seat Ed25519 Engine</span>
          {isValid && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-xl accent-bg font-bold text-xs"
            >
              {isAr ? "متابعة إلى النظام" : "Continue to System"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
