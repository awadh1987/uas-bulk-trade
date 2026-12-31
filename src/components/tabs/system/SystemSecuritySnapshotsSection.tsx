"use client";

import React, { useId, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Archive,
  Check,
  Copy,
  Database,
  Download,
  FileText,
  Globe,
  RefreshCw,
  Save,
  Smartphone,
  Trash2,
  Upload,
  Wifi,
  X,
} from "lucide-react";
import {
  getApiBaseUrl,
  getStoredServerUrls,
  getStoredTenantId,
  getStoredTenantSlug,
  isNativeAndroid,
  resetApiBaseUrl,
  safeFetchJson,
  setApiBaseUrl,
  setStoredLanUrl,
  setStoredRuntimeMode,
} from "@/lib/apiClient";
import {
  detectReachableLanEndpoint,
  evaluateConnectionOriginSwitch,
  isHttpsToHttpMixedContent,
  isPrivateLanOrigin,
  probeTenantEndpoint,
  resolveActiveWorkspaceSlug,
  resolveDefaultCloudDomain,
  resolveTenantCloudUrl,
} from "@/lib/serverConnection";
import { exportOrShareBinaryFile } from "@/lib/nativeBridge";
import { getOfflineQueueCount } from "@/lib/offlineDb";
import type {
  FactoryCoaMode,
  ResetScopeType,
  ResetSectionModule,
  ResetUnitType,
} from "@/lib/scopedResetEngine";
import type {
  LanguageCode,
  ThemeName,
  UasEnterpriseProfile,
  UasSystemSettings,
  UasUser,
} from "@/types/uas";
import type { SystemConfirmState } from "@/components/tabs/system/systemTabShared";

export interface SystemSecuritySnapshotsSectionProps {
  settings: UasSystemSettings;
  enterpriseProfile?: UasEnterpriseProfile | null;
  lang: LanguageCode;
  theme: ThemeName;
  currentUser: UasUser;
  offlineQueueCount: number;
  readOnly: boolean;
  canManageUsers: boolean;
  onSaveBranding: (
    orgName: string,
    logoText: string,
    extra?: { diskAlertThresholdPercent?: number }
  ) => Promise<void>;
  onChangeLang: (lang: LanguageCode) => void;
  onChangeTheme: (theme: ThemeName) => void;
  onUpdateProfile: (payload: {
    userId: string;
    name: string;
    avatarChar: string;
    newPassword?: string;
  }) => Promise<void>;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
  setConfirmState: React.Dispatch<React.SetStateAction<SystemConfirmState | null>>;
}

export function SystemSecuritySnapshotsSection({
  settings,
  enterpriseProfile,
  lang,
  theme,
  currentUser,
  offlineQueueCount,
  readOnly,
  canManageUsers,
  onSaveBranding,
  onChangeLang,
  onChangeTheme,
  onUpdateProfile,
  onRefreshState,
  onToast,
  setConfirmState,
}: Readonly<SystemSecuritySnapshotsSectionProps>) {
  const formUid = useId();
  const isAr = lang === "ar";
  const [orgNameDraft, setOrgNameDraft] = useState<string | null>(null);
  const [logoTextDraft, setLogoTextDraft] = useState<string | null>(null);
  const [diskThresholdDraft, setDiskThresholdDraft] = useState<number | null>(null);
  const [profileNameDraft, setProfileNameDraft] = useState<string | null>(null);
  const [profileAvatarDraft, setProfileAvatarDraft] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const orgName = orgNameDraft ?? settings.orgName;
  const logoText = logoTextDraft ?? settings.logoText;
  const profileName = profileNameDraft ?? currentUser.name;
  const profileAvatarChar = profileAvatarDraft ?? currentUser.avatarChar;


  const currentOrigin = typeof window !== "undefined" ? window.location.origin : undefined;
  const activeTenantSlug = resolveActiveWorkspaceSlug({
    currentOriginOrHost: typeof window !== "undefined" ? window.location.host : undefined,
    profileTenantSlug: enterpriseProfile?.tenantSlug,
    storedTenantId:
      typeof window !== "undefined" ? getStoredTenantSlug() || getStoredTenantId() : null,
  });
  const defaultTenantCloudUrl = resolveTenantCloudUrl(activeTenantSlug, currentOrigin);

  const [serverUrlDraft, setServerUrlDraft] = useState(() => getApiBaseUrl());
  const [lanUrlDraft, setLanUrlDraft] = useState(() => getStoredServerUrls().lanUrl);
  const [testingServer, setTestingServer] = useState(false);
  const [detectingLan, setDetectingLan] = useState(false);
  const [lanAutoDetectStatus, setLanAutoDetectStatus] = useState<string | null>(null);
  const [connectionProbeWarning, setConnectionProbeWarning] = useState<string | null>(null);
  const [driftConfirmState, setDriftConfirmState] = useState<{
    open: boolean;
    targetUrl: string;
    warningAr: string;
    warningEn: string;
    resolvedTenantSlug?: string | null;
    offlineQueueCount: number;
  } | null>(null);
  const lanInputRef = React.useRef<HTMLInputElement | null>(null);

  const runAutoLanDetection = React.useCallback(
    async (opts?: { silent?: boolean; forceFocusOnEmpty?: boolean }) => {
      setDetectingLan(true);
      try {
        let serverLanIps: string[] = [];
        try {
          const runtimeRes = await safeFetchJson<{ lanIps?: string[]; lanUrl?: string }>(
            "/api/system/runtime",
            { cache: "no-store" }
          );
          if (runtimeRes.ok && Array.isArray(runtimeRes.data?.lanIps)) {
            serverLanIps = runtimeRes.data.lanIps;
          }
        } catch {
          // Optional server runtime hint unavailable (e.g. offline/mobile)
        }

        const detected = await detectReachableLanEndpoint({
          currentOrigin,
          savedLanUrl: lanUrlDraft || getStoredServerUrls().lanUrl,
          serverLanIps,
          expectedTenantSlug: activeTenantSlug,
          timeoutMs: 1500,
        });

        if (detected.detectedUrl) {
          setLanUrlDraft(detected.detectedUrl);
          setStoredLanUrl(detected.detectedUrl);
          const tenantTag = detected.probe?.tenantSlug || "default";
          setLanAutoDetectStatus(
            isAr
              ? `تم اكتشاف خادم شبكة محلي متاح (${detected.detectedUrl}) — النطاق: ${tenantTag}`
              : `Detected reachable LAN endpoint (${detected.detectedUrl}) — workspace: ${tenantTag}`
          );
          if (!opts?.silent) {
            onToast(
              isAr
                ? `✅ تم اكتشاف عنوان الشبكة المحلية تلقائياً: ${detected.detectedUrl}`
                : `✅ Auto-detected Office LAN endpoint: ${detected.detectedUrl}`
            );
          }
        } else {
          setLanAutoDetectStatus(
            isAr
              ? "لم يتم العثور على خادم LAN محلي مستجيب تلقائياً — يمكنك كتابة عنوان الشبكة يدوياً."
              : "No reachable local LAN server auto-detected — enter your Office LAN URL manually."
          );
          if (!opts?.silent) {
            onToast(
              isAr
                ? "ℹ️ لم يُكتشف خادم شبكة محلي متاح تلقائياً؛ أدخل عنوان LAN يدوياً."
                : "ℹ️ No LAN server auto-detected; please enter the LAN address manually."
            );
          }
          if (opts?.forceFocusOnEmpty) {
            lanInputRef.current?.focus();
          }
        }
      } finally {
        setDetectingLan(false);
      }
    },
    [activeTenantSlug, currentOrigin, isAr, lanUrlDraft, onToast]
  );

  useEffect(() => {
    if (lanUrlDraft.trim()) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void runAutoLanDetection({ silent: true });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [lanUrlDraft, runAutoLanDetection]);

  function handleLanUrlChange(nextVal: string) {
    setLanUrlDraft(nextVal);
    setStoredLanUrl(nextVal);
  }

  async function handleResetDefaultOrigin() {
    const restoredOrigin = resetApiBaseUrl({
      tenantSlug: activeTenantSlug,
      currentOrigin,
    });
    if (isNativeAndroid()) {
      setStoredRuntimeMode("cloud", restoredOrigin, undefined, {
        tenantSlug: activeTenantSlug,
        currentOrigin,
      });
    }
    setServerUrlDraft(restoredOrigin);
    setConnectionProbeWarning(null);
    onToast(
      isAr
        ? `✅ تمت استعادة الأصل الافتراضي للمنشأة: ${restoredOrigin}`
        : `✅ Restored default tenant origin: ${restoredOrigin}`
    );
  }

  async function handleSaveServerUrl(
    targetUrl: string,
    opts?: { bypassDriftConfirm?: boolean; markAsLan?: boolean }
  ) {
    const cleaned = targetUrl.trim().replace(/\/+$/, "");
    if (!cleaned) {
      await handleResetDefaultOrigin();
      return;
    }

    const liveQueueCount = Math.max(offlineQueueCount, await getOfflineQueueCount());
    const initialSwitchEval = evaluateConnectionOriginSwitch({
      activeTenantSlug,
      targetUrl: cleaned,
      currentOrigin,
      offlineQueueCount: liveQueueCount,
    });

    if (initialSwitchEval.requiresConfirmation && !opts?.bypassDriftConfirm) {
      setDriftConfirmState({
        open: true,
        targetUrl: cleaned,
        warningAr: initialSwitchEval.messageAr,
        warningEn: initialSwitchEval.messageEn,
        resolvedTenantSlug: initialSwitchEval.targetTenantSlug,
        offlineQueueCount: liveQueueCount,
      });
      return;
    }

    if (isHttpsToHttpMixedContent(cleaned)) {
      if (opts?.markAsLan || isPrivateLanOrigin(cleaned)) {
        setLanUrlDraft(cleaned);
        setStoredLanUrl(cleaned);
      }
      setServerUrlDraft(cleaned);
      setApiBaseUrl(cleaned);
      setConnectionProbeWarning(null);
      onToast(
        isAr
          ? `ℹ️ تم حفظ عنوان خادم الشبكة المحلية (${cleaned}) بنجاح. سيتصل تلقائياً عند فتح تطبيق أندرويد أو تطبيق سطح المكتب (تقييد المتصفح يمنع فحص HTTP من موقع HTTPS).`
          : `ℹ️ Office LAN URL (${cleaned}) saved. Desktop and Android apps will connect directly (direct HTTP probe from HTTPS browser is restricted).`
      );
      return;
    }

    setTestingServer(true);
    try {
      const probe = await probeTenantEndpoint(cleaned, { timeoutMs: 3500 });
      const resolvedSwitchEval = evaluateConnectionOriginSwitch({
        activeTenantSlug,
        targetUrl: cleaned,
        currentOrigin,
        offlineQueueCount: liveQueueCount,
        targetResolvedTenantSlug: probe.ok ? probe.tenantSlug : undefined,
        targetIsTenantWorkspace: probe.ok ? probe.isTenantWorkspace : undefined,
      });

      if (resolvedSwitchEval.requiresConfirmation && !opts?.bypassDriftConfirm) {
        setDriftConfirmState({
          open: true,
          targetUrl: cleaned,
          warningAr: resolvedSwitchEval.messageAr,
          warningEn: resolvedSwitchEval.messageEn,
          resolvedTenantSlug: probe.tenantSlug,
          offlineQueueCount: liveQueueCount,
        });
        return;
      }

      setServerUrlDraft(cleaned);
      setApiBaseUrl(cleaned);
      if (opts?.markAsLan || isPrivateLanOrigin(cleaned)) {
        setLanUrlDraft(cleaned);
        setStoredLanUrl(cleaned);
      }

      if (probe.ok) {
        if (resolvedSwitchEval.hasWarning) {
          const warnMsg = isAr ? resolvedSwitchEval.messageAr : resolvedSwitchEval.messageEn;
          setConnectionProbeWarning(warnMsg);
          onToast(`⚠️ ${warnMsg}`);
        } else {
          setConnectionProbeWarning(null);
          const activeDomain = resolveDefaultCloudDomain(currentOrigin);
          const resolvedLabel = probe.tenantSlug
            ? `${probe.tenantSlug}.${activeDomain}`
            : activeDomain;
          onToast(
            isAr
              ? `✅ تم الاتصال والتحقق من المنشأة بنجاح: ${cleaned} (${resolvedLabel})`
              : `✅ Connected & verified workspace (${resolvedLabel}): ${cleaned}`
          );
        }
      } else {
        setConnectionProbeWarning(
          isAr
            ? `تعذر التحقق من /api/public/tenant على ${cleaned} (${probe.error || `HTTP ${probe.status}`})`
            : `Unable to verify /api/public/tenant at ${cleaned} (${probe.error || `HTTP ${probe.status}`})`
        );
        onToast(
          probe.error === "TIMEOUT"
            ? isAr
              ? `⚠️ لم يستجب الخادم خلال 3.5 ثوانٍ (${cleaned})`
              : `⚠️ Server timed out (${cleaned})`
            : isAr
              ? `⚠️ تم حفظ العنوان (${cleaned}) — تعذر الوصول إلى الخادم حالياً`
              : `⚠️ Saved (${cleaned}) — unable to reach server right now`
        );
      }
    } finally {
      setTestingServer(false);
    }
  }

  const [copiedApkLink, setCopiedApkLink] = useState(false);

  // Backup & Disaster Recovery States
  interface AutoBackupItem {
    filename: string;
    sizeFormatted: string;
    createdAt: string;
    type: "auto" | "pre-restore" | "manual";
    engine?: "postgresql" | "sqlite" | "portable";
    tenantSlug?: string;
  }
  interface BackupHealthSummary {
    tenantSlug: string;
    engine: "postgresql" | "sqlite";
    lastScheduledBackupAt: string | null;
    lastScheduledStatus: string | null;
    lastBackupFilename: string | null;
    lastBackupError: string | null;
    retentionPolicy: { daily: number; weekly: number; monthly: number; preRestore: number };
    diskUsagePercent: number;
    diskAlertThresholdPercent: number;
    diskWarningExceeded: boolean;
    diskTotalFormatted: string;
    diskUsedFormatted: string;
    diskAvailFormatted: string;
    tenantBackupsFormatted: string;
    attachmentsFormatted: string;
    attachmentsCount: number;
  }
  const [localBackups, setLocalBackups] = useState<AutoBackupItem[]>([]);
  const [backupHealth, setBackupHealth] = useState<BackupHealthSummary | null>(null);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [deletingBackupName, setDeletingBackupName] = useState<string | null>(null);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [confirmRestoreModal, setConfirmRestoreModal] = useState<{
    open: boolean;
    localSnapshotName?: string;
    file?: File | null;
  }>({ open: false });

  // Scoped Reset & Factory Format States
  const [resetScope, setResetScope] = useState<ResetScopeType>("section");
  const [resetSectionModule, setResetSectionModule] = useState<ResetSectionModule>("sales");
  const [resetUnitType, setResetUnitType] = useState<ResetUnitType>("project");
  const [resetUnitId, setResetUnitId] = useState<string>("");
  const [resetCoaMode, setResetCoaMode] = useState<FactoryCoaMode>("starter_template");
  const [resetConfirmationInput, setResetConfirmationInput] = useState<string>("");
  const [executingReset, setExecutingReset] = useState<boolean>(false);

  const expectedConfirmationPhrase =
    resetScope === "section"
      ? `RESET_SECTION_${resetSectionModule.toUpperCase()}`
      : resetScope === "unit"
        ? "RESET_UNIT"
        : "FACTORY_RESET";

  const handleExecuteScopedReset = async () => {
    if (currentUser.role !== "SUPER_ADMIN") {
      onToast(isAr ? "صلاحية المشرف العام مطلوبة" : "SUPER_ADMIN role required");
      return;
    }

    setExecutingReset(true);
    try {
      const baseUrl = getApiBaseUrl();
      const endpoint = baseUrl ? `${baseUrl}/api/system/reset` : "/api/system/reset";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-uas-role": currentUser.role,
          "x-uas-user-id": currentUser.id,
        },
        body: JSON.stringify({
          scope: resetScope,
          sectionModule: resetSectionModule,
          unitType: resetUnitType,
          unitId: resetUnitId,
          coaMode: resetCoaMode,
          confirmationPhrase: resetConfirmationInput,
          actor: {
            userId: currentUser.id,
            userDisplay: currentUser.name,
            userRole: currentUser.role,
          },
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Reset failed");
      }

      onToast(isAr ? data.result.summaryAr : data.result.summaryEn);
      setResetConfirmationInput("");
      await fetchBackups();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(msg);
    } finally {
      setExecutingReset(false);
    }
  };

  const fetchBackups = React.useCallback(async () => {
    if (currentUser.role !== "SUPER_ADMIN" && !canManageUsers) return;
    setLoadingBackups(true);
    try {
      const baseUrl = getApiBaseUrl();
      const endpoint = baseUrl ? `${baseUrl}/api/system/backups` : "/api/system/backups";
      const res = await fetch(endpoint, {
        headers: {
          "x-uas-role": currentUser.role,
          "x-uas-user-id": currentUser.id,
        },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.ok && Array.isArray(data.backups)) {
          setLocalBackups(data.backups);
        }
        if (data.health && typeof data.health === "object") {
          setBackupHealth(data.health as BackupHealthSummary);
        }
      }
    } catch (err) {
      console.warn("Failed to fetch backups:", err);
    } finally {
      setLoadingBackups(false);
    }
  }, [currentUser.role, currentUser.id, canManageUsers]);

  useEffect(() => {
    if (currentUser.role === "SUPER_ADMIN" || canManageUsers) {
      void Promise.resolve().then(() => fetchBackups());
    }
  }, [currentUser.role, canManageUsers, fetchBackups]);

  async function handleDownloadBackup() {
    setDownloadingBackup(true);
    try {
      const baseUrl = getApiBaseUrl();
      const endpoint = baseUrl ? `${baseUrl}/api/system/backup` : "/api/system/backup";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-uas-role": currentUser.role,
          "x-uas-user-id": currentUser.id,
        },
        body: JSON.stringify({
          persist: true,
          actor: {
            userId: currentUser.id,
            userRole: currentUser.role,
            userDisplay: currentUser.displayName || currentUser.name,
          },
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${res.status}`);
      }

      const contentDisp = res.headers.get("content-disposition") || "";
      const filenameMatch = contentDisp.match(/filename="?([^"]+)"?/);
      const filename = filenameMatch ? filenameMatch[1] : `UAS-Backup-${new Date().toISOString().slice(0, 10)}.uasbak`;

      const blob = await res.blob();
      const arrayBuf = await blob.arrayBuffer();

      await exportOrShareBinaryFile({
        filename,
        mimeType: "application/json",
        data: arrayBuf,
        title: isAr ? "نسخة احتياطية للنظام المحاسبي" : "Accounting System Backup",
      });

      onToast(isAr ? "✅ تم تحميل وحفظ النسخة الاحتياطية بنجاح" : "✅ Backup file exported successfully");
      await fetchBackups();
    } catch (err) {
      onToast(
        isAr
          ? `❌ فشل تحميل النسخة الاحتياطية: ${(err as Error).message}`
          : `❌ Backup download failed: ${(err as Error).message}`
      );
    } finally {
      setDownloadingBackup(false);
    }
  }

  async function handleDownloadSnapshotFile(filename: string) {
    try {
      const baseUrl = getApiBaseUrl();
      const endpoint = baseUrl
        ? `${baseUrl}/api/system/backups/${encodeURIComponent(filename)}`
        : `/api/system/backups/${encodeURIComponent(filename)}`;
      const res = await fetch(endpoint, {
        headers: {
          "x-uas-role": currentUser.role,
          "x-uas-user-id": currentUser.id,
        },
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const arrayBuf = await blob.arrayBuffer();
      await exportOrShareBinaryFile({
        filename,
        mimeType: filename.endsWith(".db") ? "application/x-sqlite3" : "application/json",
        data: arrayBuf,
        title: isAr ? `تحميل النسخة: ${filename}` : `Download ${filename}`,
      });
      onToast(isAr ? `✅ تم تحميل ${filename}` : `✅ Downloaded ${filename}`);
    } catch (err) {
      onToast(
        isAr
          ? `❌ تعذر تحميل النسخة: ${(err as Error).message}`
          : `❌ Failed to download snapshot: ${(err as Error).message}`
      );
    }
  }

  function handleDeleteSnapshot(filename: string) {
    if (readOnly) return;
    setConfirmState({
      title: isAr ? "حذف النسخة الاحتياطية" : "Delete Backup Snapshot",
      description: isAr
        ? `هل تريد حذف النسخة الاحتياطية "${filename}" نهائياً؟`
        : `Permanently delete snapshot "${filename}"?`,
      tone: "danger",
      confirmLabel: isAr ? "حذف نهائي" : "Delete",
      onConfirm: () => executeDeleteSnapshot(filename),
    });
  }

  async function executeDeleteSnapshot(filename: string) {
    setDeletingBackupName(filename);
    try {
      const res = await safeFetchJson<{ ok?: boolean; error?: string }>(
        `/api/system/backups/${encodeURIComponent(filename)}`,
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            "x-uas-role": currentUser.role,
            "x-uas-user-id": currentUser.id,
          },
          body: JSON.stringify({
            actor: {
              userId: currentUser.id,
              userRole: currentUser.role,
              userDisplay: currentUser.displayName || currentUser.name,
            },
          }),
        }
      );
      if (!res.ok || !res.data?.ok) {
        onToast(res.data?.error || (isAr ? "تعذر حذف النسخة الاحتياطية" : "Failed to delete snapshot"));
        return;
      }
      onToast(isAr ? `✅ تم حذف النسخة ${filename}` : `✅ Deleted snapshot ${filename}`);
      await fetchBackups();
    } finally {
      setDeletingBackupName(null);
    }
  }

  async function handleExecuteRestore(localSnapshotName?: string, fileToRestore?: File | null) {
    setRestoringBackup(true);
    try {
      const baseUrl = getApiBaseUrl();
      const endpoint = baseUrl ? `${baseUrl}/api/system/restore` : "/api/system/restore";

      let res: Response;
      if (fileToRestore) {
        const formData = new FormData();
        formData.append("file", fileToRestore);
        res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "x-uas-role": currentUser.role,
            "x-uas-user-id": currentUser.id,
          },
          body: formData,
        });
      } else if (localSnapshotName) {
        res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-uas-role": currentUser.role,
            "x-uas-user-id": currentUser.id,
          },
          body: JSON.stringify({
            localSnapshotName,
            actor: {
              userId: currentUser.id,
              userRole: currentUser.role,
              userDisplay: currentUser.displayName || currentUser.name,
            },
          }),
        });
      } else {
        throw new Error(isAr ? "لم يتم تحديد أي ملف للاستعادة" : "No restore file or snapshot specified");
      }

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || (isAr ? "فشلت عملية الاستعادة" : "Restore failed"));
      }

      setConfirmRestoreModal({ open: false });
      onToast(
        isAr
          ? `✅ تمت استعادة قاعدة البيانات بنجاح! تم إنشاء نسخة أمان سابقة: ${data.preRestoreSnapshot}`
          : `✅ Database restored successfully! Safety pre-restore snapshot: ${data.preRestoreSnapshot}`
      );
      await fetchBackups();
      if (onRefreshState) {
        await onRefreshState();
      }
    } catch (err) {
      onToast(
        isAr
          ? `❌ فشلت استعادة النسخة الاحتياطية: ${(err as Error).message}`
          : `❌ Restore failed: ${(err as Error).message}`
      );
    } finally {
      setRestoringBackup(false);
    }
  }

  async function handleCopyApkLink() {
    const url = `${defaultTenantCloudUrl}/downloads/UAS-Mobile-Release-trading-ye.apk`;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        setCopiedApkLink(true);
        onToast(
          isAr
            ? "✅ تم نسخ رابط تحميل تطبيق الأندرويد (APK)"
            : "✅ APK download link copied to clipboard"
        );
        setTimeout(() => setCopiedApkLink(false), 2500);
      }
    } catch {
      onToast(url);
    }
  }

  return (
    <>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="card-surface rounded-2xl p-5 space-y-4 text-xs">
            <h3 className="text-sm font-extrabold border-b pb-2">
              {isAr ? "إعدادات النظام والشعار" : "System Settings & Logo"}
            </h3>
            <div>
              <label htmlFor={`${formUid}-f1`} className="block font-semibold mb-1">اسم النظام / المؤسسة</label>
              <input id={`${formUid}-f1`} name="text_field_1"
                value={orgName}
                onChange={(e) => setOrgNameDraft(e.target.value)}
                type="text"
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f2`} className="block font-semibold mb-1">
                {isAr ? "الرمز المختصر للشعار" : "System Logo Short Mark"}
              </label>
              <input id={`${formUid}-f2`} name="text_field_2"
                value={logoText}
                onChange={(e) => setLogoTextDraft(e.target.value)}
                type="text"
                maxLength={5}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor={`${formUid}-f3`} className="block font-semibold mb-1">
                  {isAr ? "لغة النظام" : "Language"}
                </label>
                <select id={`${formUid}-f3`} name="select_field_3"
                  value={lang}
                  onChange={(e) => onChangeLang(e.target.value as LanguageCode)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                >
                  <option value="ar">العربية</option>
                  <option value="en">English (LTR)</option>
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f4`} className="block font-semibold mb-1">
                  {isAr ? "مظهر النظام" : "Themes"}
                </label>
                <select id={`${formUid}-f4`} name="select_field_4"
                  value={theme}
                  onChange={(e) => onChangeTheme(e.target.value as ThemeName)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                >
                  <option value="light">النهاري الفاتح</option>
                  <option value="emerald">الأخضر المؤسسي</option>
                  <option value="dark">الوضع الداكن</option>
                  <option value="royal">الأزرق الملكي</option>
                  <option value="system">تلقائي حسب النظام</option>
                </select>
              </div>
            </div>
            <div className="pt-1 border-t border-slate-200/70 dark:border-slate-700/60">
              <label htmlFor={`${formUid}-f5`} className="block font-semibold mb-1">
                {isAr
                  ? "حد تنبيه امتلاء القرص (%)"
                  : "Disk Alert Threshold (%)"}
              </label>
              <div className="flex items-center gap-2">
                <input id={`${formUid}-f5`} name="disk-alert-threshold-input"
                  type="number"
                  min={50}
                  max={95}
                  step={1}
                  data-testid="disk-alert-threshold-input"
                  value={
                    diskThresholdDraft ??
                    (typeof settings.diskAlertThresholdPercent === "number"
                      ? settings.diskAlertThresholdPercent
                      : 80)
                  }
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    setDiskThresholdDraft(Number.isFinite(num) ? num : 80);
                  }}
                  className="w-28 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
                />
                <span className="text-[11px] text-slate-500">
                  {isAr
                    ? "% (النطاق: 50%–95%، الافتراضي: 80%)"
                    : "% (Range: 50%–95%, default: 80%)"}
                </span>
              </div>
            </div>
            <button
              onClick={async () => {
                const rawThreshold =
                  diskThresholdDraft ??
                  (typeof settings.diskAlertThresholdPercent === "number"
                    ? settings.diskAlertThresholdPercent
                    : 80);
                const clampedThreshold = Math.min(95, Math.max(50, Math.round(rawThreshold)));
                await onSaveBranding(orgName, logoText, {
                  diskAlertThresholdPercent: clampedThreshold,
                });
                setOrgNameDraft(null);
                setLogoTextDraft(null);
                setDiskThresholdDraft(null);
                await fetchBackups();
              }}
              disabled={readOnly || !canManageUsers}
              className="w-full py-2.5 rounded-xl accent-bg font-bold disabled:opacity-50"
            >
              {isAr ? "حفظ إعدادات النظام" : "Save System Settings"}
            </button>
          </div>

          {/* Current User Profile & Password Reset */}
          <div className="card-surface rounded-2xl p-5 space-y-4 text-xs">
            <h4 className="font-extrabold text-sm border-b pb-2">
              {isAr ? "الملف الشخصي وتغيير كلمة المرور" : "User Profile & Password Reset"}
            </h4>
            <div>
              <label htmlFor={`${formUid}-f6`} className="block font-semibold mb-1">
                {isAr ? "الاسم الكامل" : "Full Name"}
              </label>
              <input id={`${formUid}-f6`} name="text_field_6"
                value={profileName}
                onChange={(e) => setProfileNameDraft(e.target.value)}
                type="text"
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f7`} className="block font-semibold mb-1">
                {isAr ? "الحرف الرمزي للصورة" : "Avatar Initial"}
              </label>
              <input id={`${formUid}-f7`} name="text_field_7"
                value={profileAvatarChar}
                onChange={(e) => setProfileAvatarDraft(e.target.value)}
                type="text"
                maxLength={2}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f8`} className="block font-semibold mb-1">
                {isAr ? "كلمة المرور الجديدة" : "New Password"}
              </label>
              <input id={`${formUid}-f8`} name="password_field_8"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                type="password"
                placeholder="أدخل كلمة المرور الجديدة..."
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
            <button
              onClick={async () => {
                await onUpdateProfile({
                  userId: currentUser.id,
                  name: profileName,
                  avatarChar: profileAvatarChar,
                  newPassword: newPassword || undefined,
                });
                setProfileNameDraft(null);
                setProfileAvatarDraft(null);
                setNewPassword("");
              }}
              disabled={readOnly}
              className="w-full py-2 rounded-xl border border-emerald-600 text-emerald-600 font-bold disabled:opacity-50"
            >
              تحديث الملف الشخصي وكلمة المرور
            </button>
          </div>

          {/* Office LAN & Cloud Server Connection (LAN & Mobile APK) — Restricted to Administrators */}
          {(canManageUsers || currentUser.role === "SUPER_ADMIN") && (
            <div className="card-surface rounded-2xl p-5 space-y-4 text-xs lg:col-span-2 border border-slate-200 dark:border-slate-800 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="p-2.5 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                    <Wifi className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-sm">
                      {isAr
                        ? "إعدادات الاتصال بالخادم والشبكة المحلية"
                        : "Office LAN & Cloud Server Connection"}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {isAr
                        ? "تكوين عنوان الخادم للشبكة المحلية (LAN & Wi-Fi) والسحابة وتطبيقات الأندرويد (Mobile APK)"
                        : "Configure server endpoint for Office LAN Wi-Fi, Cloud deployment, and Android APK synchronization"}
                    </p>
                  </div>
                </div>

                <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">
                  <span className="text-slate-500">{isAr ? "الخادم النشط:" : "Active Endpoint:"}</span>
                  <span className="font-bold text-emerald-600 dark:text-emerald-400">
                    {serverUrlDraft || defaultTenantCloudUrl}
                  </span>
                </div>
              </div>

              <p className="text-slate-600 dark:text-slate-300 leading-relaxed text-xs">
                {isAr
                  ? `عند تشغيل النظام داخل شبكة المكتب المحلية (Office Wi-Fi) أو ربط تطبيق الأندرويد أو أجهزة الكاشير والمحاسبين، أدخل عنوان الخادم المخصص أو استخدم السحابة الإنتاجية للمنشأة (${defaultTenantCloudUrl}).`
                  : `When operating inside the office local network or connecting Android APK tablets and remote workstations, enter your custom server address or connect to your workspace cloud (${defaultTenantCloudUrl}).`}
              </p>

              <div className="flex flex-wrap gap-2.5" dir="ltr">
                <input id={`${formUid}-f37`} name="url_field_37" aria-label={defaultTenantCloudUrl}
                  type="url"
                  value={serverUrlDraft}
                  onChange={(e) => setServerUrlDraft(e.target.value)}
                  placeholder={defaultTenantCloudUrl}
                  className="flex-1 min-w-[240px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3.5 py-2.5 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
                <button
                  type="button"
                  disabled={testingServer || readOnly}
                  onClick={() => void handleSaveServerUrl(serverUrlDraft)}
                  className="px-4 py-2.5 rounded-xl accent-bg font-extrabold flex items-center gap-1.5 shadow-sm disabled:opacity-50 transition"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>
                    {testingServer
                      ? isAr
                        ? "جاري التحقق والاتصال..."
                        : "Verifying connection..."
                      : isAr
                        ? "حفظ واختبار الاتصال"
                        : "Save & Test Connection"}
                  </span>
                </button>
              </div>

              {/* Editable & Auto-Detecting Office LAN Endpoint (Starts Empty) */}
              <div className="p-3.5 rounded-2xl bg-slate-50/80 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-[11px] text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Wifi className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>
                      {isAr
                        ? "عنوان خادم الشبكة المحلية (Office LAN — قابل للتعديل والاكتشاف التلقائي):"
                        : "Office LAN Server URL (Editable & Auto-Detect):"}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={detectingLan}
                    onClick={() => void runAutoLanDetection({ silent: false })}
                    className="px-2.5 py-1 rounded-lg border border-indigo-500/40 bg-indigo-50/60 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 hover:border-indigo-500 font-bold text-[11px] inline-flex items-center gap-1 transition disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${detectingLan ? "animate-spin" : ""}`} />
                    <span>{isAr ? "اكتشاف الشبكة تلقائياً" : "Auto-Detect LAN"}</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-2" dir="ltr">
                  <input id={`${formUid}-f38`} name="editable-lan-url-input" aria-label={isAr ? "عنوان خادم الشبكة المحلية (LAN URL)" : "Office LAN Server URL"}
                    ref={lanInputRef}
                    data-testid="editable-lan-url-input"
                    type="url"
                    value={lanUrlDraft}
                    onChange={(e) => handleLanUrlChange(e.target.value)}
                    placeholder={
                      isAr
                        ? "اتركه فارغاً أو أدخل عنوان LAN (مثلاً http://<lan-ip>:3000)"
                        : "Empty by default — enter Office LAN URL if applicable"
                    }
                    className="flex-1 min-w-[220px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                  />
                  <button
                    type="button"
                    disabled={testingServer || readOnly || !lanUrlDraft.trim()}
                    onClick={() => void handleSaveServerUrl(lanUrlDraft, { markAsLan: true })}
                    className="px-3.5 py-2 rounded-xl border border-indigo-500/40 bg-indigo-600 text-white font-bold text-[11px] hover:bg-indigo-700 disabled:opacity-40 transition"
                  >
                    {isAr ? "اتصال بالـ LAN" : "Connect LAN"}
                  </button>
                </div>

                {lanAutoDetectStatus && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lanAutoDetectStatus}
                  </p>
                )}
              </div>

              {connectionProbeWarning && (
                <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50/80 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-[11px] font-bold flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>{connectionProbeWarning}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-bold text-slate-500">
                  {isAr ? "الإعدادات السريعة الجاهزة:" : "Quick Presets:"}
                </span>
                <button
                  type="button"
                  data-testid="cloud-preset-button"
                  onClick={() => void handleSaveServerUrl(defaultTenantCloudUrl)}
                  className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-mono text-[11px] hover:border-emerald-500 hover:text-emerald-600 transition flex items-center gap-1.5"
                >
                  <Globe className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Cloud: {defaultTenantCloudUrl}</span>
                </button>
                <button
                  type="button"
                  data-testid="lan-preset-button"
                  onClick={() => {
                    if (lanUrlDraft.trim()) {
                      void handleSaveServerUrl(lanUrlDraft, { markAsLan: true });
                    } else {
                      void runAutoLanDetection({ silent: false, forceFocusOnEmpty: true });
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-mono text-[11px] hover:border-indigo-500 hover:text-indigo-600 transition flex items-center gap-1.5"
                >
                  <Wifi className="w-3.5 h-3.5 text-indigo-600" />
                  <span>
                    {lanUrlDraft.trim()
                      ? `LAN: ${lanUrlDraft.trim()}`
                      : isAr
                        ? "LAN: غير محدد (اكتشاف/تعديل)"
                        : "LAN: Empty (Detect / Edit)"}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="reset-default-origin-button"
                  onClick={() => void handleResetDefaultOrigin()}
                  className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-[11px] hover:border-rose-500 hover:text-rose-600 transition flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                  <span>{isAr ? "استعادة الأصل الافتراضي للمنشأة" : "Reset Default Origin"}</span>
                </button>
              </div>

              {/* Staff Mobile App Distribution Row */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/40 p-3 rounded-2xl">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <Smartphone className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-extrabold text-xs text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                      <span>{isAr ? "توزيع تطبيق الجوال للموظفين (Android APK)" : "Staff Mobile App Distribution (Android APK)"}</span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-600 text-white font-mono">v2.0</span>
                    </div>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono" dir="ltr">
                      {defaultTenantCloudUrl}/downloads/UAS-Mobile-Release-trading-ye.apk
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={`${defaultTenantCloudUrl}/downloads/UAS-Setup-Win64.exe`}
                    download="UAS-Setup-Win64.exe"
                    className="px-3 py-1.5 rounded-xl border border-indigo-500/40 bg-indigo-50/60 dark:bg-indigo-950/30 font-bold text-xs flex items-center gap-1.5 text-indigo-700 dark:text-indigo-300 hover:border-indigo-500 transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{isAr ? "ويندوز (.exe)" : "Windows (.exe)"}</span>
                  </a>

                  <a
                    href={`${defaultTenantCloudUrl}/downloads/UAS-Mobile-Release-trading-ye.apk`}
                    download="UAS-Mobile-Release-trading-ye.apk"
                    className="px-3 py-1.5 rounded-xl accent-bg font-extrabold text-xs flex items-center gap-1.5 shadow-xs hover:opacity-95 transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{isAr ? "تحميل APK" : "Download APK"}</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => void handleCopyApkLink()}
                    className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold text-xs hover:border-emerald-500 flex items-center gap-1.5 transition text-slate-700 dark:text-slate-200"
                  >
                    {copiedApkLink ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        <span className="text-emerald-600">{isAr ? "تم النسخ!" : "Copied!"}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-slate-500" />
                        <span>{isAr ? "نسخ الرابط" : "Copy Link"}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Backup & Disaster Recovery Card (Restricted to Administrators) */}
          {(canManageUsers || currentUser.role === "SUPER_ADMIN") && (
            <div className="card-surface rounded-2xl p-5 space-y-4 text-xs lg:col-span-2 border border-slate-200 dark:border-slate-800 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <Database className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-sm">
                      {isAr
                        ? "النسخ الاحتياطي واستعادة البيانات"
                        : "Database Backup & Disaster Recovery"}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {isAr
                        ? "تصدير حزم آمنة (.uasbak)، الاستعادة مع فحص السلامة وتطابق المنشأة، والنسخ التلقائي اليومي"
                        : "Encrypted export (.uasbak), verified restore with company lock, and daily rolling snapshots"}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadBackup}
                    disabled={downloadingBackup}
                    className="px-4 py-2 rounded-xl accent-bg font-extrabold flex items-center gap-1.5 shadow-sm disabled:opacity-50 transition"
                  >
                    {downloadingBackup ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {downloadingBackup
                        ? isAr
                          ? "جاري التصدير..."
                          : "Exporting..."
                        : isAr
                          ? "تحميل نسخة احتياطية الآن (.uasbak)"
                          : "Download Backup (.uasbak)"}
                    </span>
                  </button>

                  <label className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-emerald-500 font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer transition">
                    <Upload className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{isAr ? "استعادة من ملف" : "Restore from File"}</span>
                    <input id={`${formUid}-f39`} name="file_field_39"
                      type="file"
                      accept=".uasbak,.db,.dump,.json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          setConfirmRestoreModal({ open: true, file });
                        }
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              </div>

              {/* Informational Note */}
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed text-xs">
                {isAr
                  ? "يضمن النظام استمرارية الأعمال وحماية البيانات المالية عبر أخذ نسخ احتياطية ذرية مشفرة. عند استعادة أي نسخة، يتحقق النظام تلقائياً من سلامة قاعدة البيانات وتطابق اسم المنشأة المرخصة، ويحتفظ بنسخة أمان فورية قبل أي تعديل."
                  : "The platform ensures business continuity through atomic consistent snapshots. Before any restore executes, the system verifies database integrity and company lock, and automatically creates a safety pre-restore backup."}
              </p>

              {/* Storage, Retention & Alert Health Summary */}
              {backupHealth && (
                <div
                  data-testid="backup-health-summary-card"
                  className="rounded-xl p-3.5 bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-bold text-[11px]">
                        {isAr ? "المحرك:" : "Engine:"}{" "}
                        {backupHealth.engine === "postgresql" ? "PostgreSQL" : "SQLite"}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold text-[11px] ${backupHealth.lastScheduledStatus === "FAILED"
                          ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                          : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          }`}
                      >
                        {isAr ? "النسخ المجدول:" : "Scheduled:"}{" "}
                        {backupHealth.lastScheduledStatus || (isAr ? "قيد الانتظار" : "Pending")}
                        {backupHealth.lastScheduledBackupAt
                          ? ` • ${new Date(backupHealth.lastScheduledBackupAt).toLocaleString(
                            isAr ? "ar-EG" : "en-US",
                            { dateStyle: "short", timeStyle: "short" }
                          )}`
                          : ""}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold text-[11px] inline-flex items-center gap-1 ${backupHealth.diskWarningExceeded
                          ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                          : "bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                          }`}
                      >
                        {backupHealth.diskWarningExceeded && (
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                        )}
                        <span>
                          {isAr ? "القرص:" : "Disk:"} {backupHealth.diskUsagePercent}% /{" "}
                          {isAr ? "الحد:" : "Threshold:"} {backupHealth.diskAlertThresholdPercent}%
                          {backupHealth.diskWarningExceeded
                            ? isAr
                              ? " (تجاوز الحد!)"
                              : " (Threshold Exceeded!)"
                            : ""}
                        </span>
                      </span>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                      <div className="text-slate-400">
                        {isAr ? "سياسة الاحتفاظ (GFS):" : "GFS Retention Policy:"}
                      </div>
                      <div className="font-bold text-slate-700 dark:text-slate-200 mt-0.5">
                        {isAr
                          ? `${backupHealth.retentionPolicy.daily} يومي / ${backupHealth.retentionPolicy.weekly} أسبوعي / ${backupHealth.retentionPolicy.monthly} شهري (${backupHealth.retentionPolicy.preRestore} أمان)`
                          : `${backupHealth.retentionPolicy.daily} daily / ${backupHealth.retentionPolicy.weekly} weekly / ${backupHealth.retentionPolicy.monthly} monthly (${backupHealth.retentionPolicy.preRestore} safety)`}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                      <div className="text-slate-400">
                        {isAr ? "حجم نسخ المنشأة / المرفقات:" : "Tenant Backups / Attachments:"}
                      </div>
                      <div className="font-mono font-bold text-slate-700 dark:text-slate-200 mt-0.5">
                        {backupHealth.tenantBackupsFormatted} • {backupHealth.attachmentsFormatted}{" "}
                        ({backupHealth.attachmentsCount})
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                      <div className="text-slate-400">
                        {isAr ? "مساحة الخادم المتاحة:" : "Server Disk Free / Total:"}
                      </div>
                      <div className="font-mono font-bold text-slate-700 dark:text-slate-200 mt-0.5">
                        {backupHealth.diskAvailFormatted} / {backupHealth.diskTotalFormatted}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Local Rolling Backups Table */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Archive className="w-3.5 h-3.5 text-slate-400" />
                    <span className="font-extrabold text-xs text-slate-800 dark:text-slate-200">
                      {isAr ? "النسخ الاحتياطية على الخادم (Server & GFS Snapshots):" : "Server & GFS Snapshots:"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={fetchBackups}
                    disabled={loadingBackups}
                    className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
                    title={isAr ? "تحديث القائمة" : "Refresh"}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingBackups ? "animate-spin" : ""}`} />
                  </button>
                </div>

                {loadingBackups ? (
                  <div className="p-4 text-center text-slate-400 font-bold">
                    <RefreshCw className="w-4 h-4 animate-spin mx-auto mb-1 text-emerald-600" />
                    <span>{isAr ? "جاري فحص النسخ الاحتياطية..." : "Loading backups..."}</span>
                  </div>
                ) : localBackups.length === 0 ? (
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 text-center text-slate-400">
                    {isAr
                      ? "لا توجد نسخ احتياطية مسجلة حالياً على الخادم (يتم إنشاؤها تلقائياً يومياً)"
                      : "No local rolling snapshots found (created automatically once per 24 hours)"}
                  </div>
                ) : (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
                    <table className="w-full text-start text-xs font-medium min-w-[540px]">
                      <thead className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <tr>
                          <th className="py-2 px-3 text-start">{isAr ? "اسم الملف" : "Filename"}</th>
                          <th className="py-2 px-3 text-start">{isAr ? "النوع" : "Type"}</th>
                          <th className="py-2 px-3 text-start">{isAr ? "الحجم" : "Size"}</th>
                          <th className="py-2 px-3 text-start">{isAr ? "تاريخ الإنشاء" : "Created At"}</th>
                          <th className="py-2 px-3 text-end">{isAr ? "الإجراءات" : "Actions"}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {localBackups.map((b) => (
                          <tr key={b.filename} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/30 transition">
                            <td className="py-2 px-3 font-mono font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                              <FileText className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              <span className="truncate max-w-[210px]">{b.filename}</span>
                            </td>
                            <td className="py-2 px-3">
                              <div className="flex flex-wrap items-center gap-1">
                                {b.type === "auto" ? (
                                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300">
                                    {isAr ? "تلقائي يومي" : "Daily Auto"}
                                  </span>
                                ) : b.type === "pre-restore" ? (
                                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300">
                                    {isAr ? "أمان قبل الاستعادة" : "Pre-Restore"}
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                    {isAr ? "يدوي" : "Manual"}
                                  </span>
                                )}
                                {b.engine && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-500">
                                    {b.engine === "postgresql" ? "PG" : b.engine === "sqlite" ? "SQLite" : "V2"}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-500">{b.sizeFormatted}</td>
                            <td className="py-2 px-3 font-mono text-slate-500">
                              {new Date(b.createdAt).toLocaleString(isAr ? "ar-EG" : "en-US", {
                                dateStyle: "short",
                                timeStyle: "short",
                              })}
                            </td>
                            <td className="py-2 px-3 text-end">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleDownloadSnapshotFile(b.filename)}
                                  className="px-2 py-1 rounded-lg border border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-600 hover:text-white font-bold text-[11px] inline-flex items-center gap-1 transition"
                                  title={isAr ? "تحميل" : "Download"}
                                >
                                  <Download className="w-3 h-3" />
                                  <span className="hidden sm:inline">{isAr ? "تحميل" : "Download"}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmRestoreModal({
                                      open: true,
                                      localSnapshotName: b.filename,
                                    })
                                  }
                                  disabled={restoringBackup}
                                  className="px-2.5 py-1 rounded-lg border border-amber-500/40 bg-amber-50/50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 hover:bg-amber-500 hover:text-white font-bold text-[11px] transition"
                                >
                                  {isAr ? "استعادة" : "Restore"}
                                </button>
                                {!readOnly && (
                                  <button
                                    type="button"
                                    disabled={deletingBackupName === b.filename}
                                    onClick={() => void handleDeleteSnapshot(b.filename)}
                                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition disabled:opacity-40"
                                    title={isAr ? "حذف النسخة" : "Delete Snapshot"}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Scoped Reset & Factory Format Panel */}
          {currentUser.role === "SUPER_ADMIN" && (
            <div className="card-surface rounded-2xl p-5 space-y-4 border border-rose-500/30">
              <div className="flex items-center justify-between border-b pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-rose-500/10 text-rose-600 flex items-center justify-center">
                    <Trash2 className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-extrabold text-rose-700 dark:text-rose-400">
                      {isAr
                        ? "إعادة الضبط الموجه والتهيئة المصنعية"
                        : "Scoped Reset & Factory Format"}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {isAr
                        ? "تصفير منظم للعمليات بحسب القسم، المشروع، أو تهيئة مصنعية شاملة مع حفظ نسخة أمان وصيانة التراخيص"
                        : "Controlled reset by module, project unit, or full factory zeroing with automated safety backup"}
                    </p>
                  </div>
                </div>
              </div>

              {/* Scope Selector */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-bold">
                <button
                  type="button"
                  data-testid="reset-scope-section"
                  onClick={() => setResetScope("section")}
                  className={`p-3 rounded-xl border text-start transition ${resetScope === "section"
                    ? "border-rose-500 bg-rose-50/50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300"
                    : "border-slate-200 dark:border-slate-800 hover:border-slate-300"
                    }`}
                >
                  <div className="font-extrabold">{isAr ? "1. إعادة ضبط بحسب القسم / الموديول" : "1. By Section / Module"}</div>
                  <div className="text-[10px] text-slate-500 font-normal mt-0.5">
                    {isAr ? "تصفير المبيعات، المشتريات، المخزون، أو الخزينة فقط" : "Reset sales, procurement, inventory, or treasury"}
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="reset-scope-unit"
                  onClick={() => setResetScope("unit")}
                  className={`p-3 rounded-xl border text-start transition ${resetScope === "unit"
                    ? "border-rose-500 bg-rose-50/50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300"
                    : "border-slate-200 dark:border-slate-800 hover:border-slate-300"
                    }`}
                >
                  <div className="font-extrabold">{isAr ? "2. إعادة ضبط بحسب المشروع / الوحدة" : "2. By Project / Unit"}</div>
                  <div className="text-[10px] text-slate-500 font-normal mt-0.5">
                    {isAr ? "تصفير حركات مشروع أو مركز تكلفة مع بقاء الوحدات الأخرى" : "Clear single project or cost-center records"}
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="reset-scope-factory"
                  onClick={() => setResetScope("factory")}
                  className={`p-3 rounded-xl border text-start transition ${resetScope === "factory"
                    ? "border-rose-500 bg-rose-50/50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300"
                    : "border-slate-200 dark:border-slate-800 hover:border-slate-300"
                    }`}
                >
                  <div className="font-extrabold">{isAr ? "3. تهيئة مصنعية شاملة (Factory)" : "3. Full Factory Format"}</div>
                  <div className="text-[10px] text-slate-500 font-normal mt-0.5">
                    {isAr ? "تصفير كافة العمليات وبدء دورة جديدة مع صيانة التراخيص" : "Zero all transactions, preserving licenses"}
                  </div>
                </button>
              </div>

              {/* Sub-options */}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                {resetScope === "section" && (
                  <div>
                    <label htmlFor={`${formUid}-f9`} className="block text-slate-500 mb-1 font-bold">
                      {isAr ? "حدد القسم المراد تصفيره:" : "Select Target Module:"}
                    </label>
                    <select id={`${formUid}-f9`} name="select_field_9"
                      value={resetSectionModule}
                      onChange={(e) => setResetSectionModule(e.target.value as ResetSectionModule)}
                      className="w-full sm:w-80 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-bold"
                    >
                      <option value="sales">{isAr ? "قسم المبيعات والعملاء (Sales & Receivables)" : "Sales & Receivables"}</option>
                      <option value="procurement">{isAr ? "قسم المشتريات والموردين (Procurement & Payables)" : "Procurement & Payables"}</option>
                      <option value="inventory">{isAr ? "قسم المخزون والأصناف (Inventory & Stock)" : "Inventory & Stock"}</option>
                      <option value="treasury">{isAr ? "قسم الخزينة والبنوك (Treasury & Cash/Bank)" : "Treasury & Cash/Bank"}</option>
                      <option value="expenses_wages">{isAr ? "قسم المصروفات وأجور العمال (Expenses & Wages)" : "Expenses & Wages"}</option>
                    </select>
                  </div>
                )}

                {resetScope === "unit" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor={`${formUid}-f10`} className="block text-slate-500 mb-1 font-bold">
                        {isAr ? "نوع الوحدة:" : "Unit Type:"}
                      </label>
                      <select id={`${formUid}-f10`} name="select_field_10"
                        value={resetUnitType}
                        onChange={(e) => setResetUnitType(e.target.value as ResetUnitType)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-bold"
                      >
                        <option value="project">{isAr ? "مشروع استثماري / تجاري" : "Project"}</option>
                        <option value="costCenter">{isAr ? "مركز تكلفة / نشاط" : "Cost Center"}</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`${formUid}-f11`} className="block text-slate-500 mb-1 font-bold">
                        {isAr ? "معرف / اسم الوحدة:" : "Target Unit ID:"}
                      </label>
                      <input id={`${formUid}-f11`} name="text_field_11"
                        type="text"
                        value={resetUnitId}
                        onChange={(e) => setResetUnitId(e.target.value)}
                        placeholder={isAr ? "أدخل معرف المشروع أو المركز..." : "Enter Project / Cost Center ID..."}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5"
                      />
                    </div>
                  </div>
                )}

                {resetScope === "factory" && (
                  <div>
                    <label htmlFor={`${formUid}-f12`} className="block text-slate-500 mb-1 font-bold">
                      {isAr ? "تهيئة شجرة الحسابات (COA Configuration):" : "Chart of Accounts Initial State:"}
                    </label>
                    <select id={`${formUid}-f12`} name="select_field_12"
                      value={resetCoaMode}
                      onChange={(e) => setResetCoaMode(e.target.value as FactoryCoaMode)}
                      className="w-full sm:w-80 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-bold"
                    >
                      <option value="starter_template">{isAr ? "إعادة بناء دليل الحسابات القياسي من 6 مستويات (موصى به)" : "Standard 6-Gen COA Template (Recommended)"}</option>
                      <option value="blank_coa">{isAr ? "دليل حسابات فارغ لتسجيل الأرصدة الافتتاحية المخصصة (Blank COA)" : "Blank COA for Opening Balances"}</option>
                    </select>
                  </div>
                )}

                {/* Safety & Confirmation Box */}
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span>
                      {isAr
                        ? `للتأكيد، اكتب في الحقل: "${expectedConfirmationPhrase}"`
                        : `To confirm, enter: "${expectedConfirmationPhrase}"`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input id={`${formUid}-f40`} name="reset-confirmation-input" aria-label={isAr ? "اكتب عبارة التأكيد هنا..." : "Type confirmation phrase here..."}
                      type="text"
                      data-testid="reset-confirmation-input"
                      value={resetConfirmationInput}
                      onChange={(e) => setResetConfirmationInput(e.target.value)}
                      placeholder={isAr ? "اكتب عبارة التأكيد هنا..." : "Type confirmation phrase here..."}
                      className="flex-1 max-w-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-mono text-xs uppercase"
                    />
                    <button
                      type="button"
                      data-testid="execute-scoped-reset-btn"
                      onClick={handleExecuteScopedReset}
                      disabled={executingReset || !resetConfirmationInput.trim()}
                      className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs shadow disabled:opacity-50 inline-flex items-center gap-1.5 transition"
                    >
                      {executingReset && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                      <span>{executingReset ? (isAr ? "جاري التصفير..." : "Resetting...") : (isAr ? "تنفيذ إعادة الضبط مع نسخة أمان" : "Execute Scoped Reset")}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

      {/* Subdomain / Tenant Origin Drift Confirmation Modal */}
      {driftConfirmState?.open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[85] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 no-print"
            onClick={() => setDriftConfirmState(null)}
            role="dialog"
            aria-modal="true"
          >
            <div
              className="card-surface rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-amber-300 dark:border-amber-700 space-y-4 text-xs"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center">
                    <AlertTriangle className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                      {isAr
                        ? "تحذير تغيير النطاق أو الخادم (Subdomain Drift Guard)"
                        : "Subdomain Drift & Origin Switch Warning"}
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      {isAr
                        ? "تأكيد تغيير أصل الاتصال عن نطاق المنشأة النشط"
                        : "Confirm switching away from active workspace origin"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDriftConfirmState(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 space-y-2 leading-relaxed">
                <p className="font-bold">{driftConfirmState.warningAr}</p>
                <p className="text-[11px] opacity-90">{driftConfirmState.warningEn}</p>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-1 font-mono text-[11px]">
                <div>
                  <span className="text-slate-500">{isAr ? "النطاق الافتراضي للمنشأة:" : "Workspace Cloud:"} </span>
                  <span className="font-bold text-emerald-600">{defaultTenantCloudUrl}</span>
                </div>
                <div>
                  <span className="text-slate-500">{isAr ? "العنوان المطلوب:" : "Target URL:"} </span>
                  <span className="font-bold text-amber-700 dark:text-amber-300">{driftConfirmState.targetUrl}</span>
                </div>
                {driftConfirmState.offlineQueueCount > 0 && (
                  <div className="text-rose-600 font-bold">
                    {isAr
                      ? `العمليات المحلية غير المزامنة: ${driftConfirmState.offlineQueueCount}`
                      : `Pending un-synced offline queue items: ${driftConfirmState.offlineQueueCount}`}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDriftConfirmState(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                >
                  {isAr ? "إلغاء والبقاء في نطاق المنشأة" : "Cancel & Keep Workspace Origin"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = driftConfirmState.targetUrl;
                    setDriftConfirmState(null);
                    void handleSaveServerUrl(target, { bypassDriftConfirm: true });
                  }}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold shadow-sm transition"
                >
                  {isAr ? "تأكيد تغيير الاتصال" : "Confirm Origin Switch"}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Restore Confirmation Modal */}
      {confirmRestoreModal.open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 no-print"
            onClick={() => {
              if (!restoringBackup) setConfirmRestoreModal({ open: false });
            }}
            role="dialog"
            aria-modal="true"
          >
            <div
              className="card-surface rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-700 space-y-4 text-xs"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center">
                    <AlertTriangle className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                      {isAr ? "تأكيد استعادة قاعدة البيانات" : "Confirm Database Restore"}
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      {isAr ? "إجراء إداري حساس يستبدل البيانات الحالية" : "Critical action replacing active data"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmRestoreModal({ open: false })}
                  disabled={restoringBackup}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 space-y-2 leading-relaxed">
                <div className="font-extrabold text-xs flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>{isAr ? "تحذير استبدال البيانات:" : "Data Replacement Warning:"}</span>
                </div>
                <p>
                  {isAr
                    ? "سيؤدي تنفيذ هذا الإجراء إلى استبدال قاعدة البيانات الحالية بالكامل بالنسخة المحددة. سيقوم النظام تلقائياً بإنشاء نسخة أمان احتياطية قبل الاستبدال (Pre-Restore Snapshot)."
                    : "Executing this action will completely replace active database records with the selected snapshot. A safety pre-restore backup will be created automatically before proceeding."}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 font-mono text-[11px]">
                <span className="text-slate-500">{isAr ? "الملف المحدد:" : "Target Snapshot:"} </span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {confirmRestoreModal.file
                    ? confirmRestoreModal.file.name
                    : confirmRestoreModal.localSnapshotName}
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setConfirmRestoreModal({ open: false })}
                  disabled={restoringBackup}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                >
                  {isAr ? "إلغاء" : "Cancel"}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleExecuteRestore(
                      confirmRestoreModal.localSnapshotName,
                      confirmRestoreModal.file
                    )
                  }
                  disabled={restoringBackup}
                  className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold shadow-sm disabled:opacity-50 inline-flex items-center gap-2"
                >
                  {restoringBackup && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>{restoringBackup ? (isAr ? "جاري الاستعادة..." : "Restoring...") : isAr ? "تأكيد الاستعادة الآن" : "Confirm Restore"}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

    </>
  );
}
