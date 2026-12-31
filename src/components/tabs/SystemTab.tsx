"use client";

import React, { useId, useState } from "react";
import Link from "next/link";
import {
  FileText,
  KeyRound,
  MessageSquare,
  Palette,
  Shield,
  ShieldCheck,
  Sliders,
  Smartphone,
} from "lucide-react";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import { TenantDevicesPanel } from "@/components/TenantDevicesPanel";
import { TenantClientPortalAdminPanel } from "@/components/portal-admin/TenantClientPortalAdminPanel";
import { isPlatformAdminSurfaceEnabled } from "@/lib/buildTarget";
import { isPlatformOwnerIdentity } from "@/lib/licensing/platformOwnerAuth";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import { type TradingSectorMode } from "@/lib/sectorTerminology";
import { canEdit, canManageSettings } from "@/lib/permissions";
import type {
  LanguageCode,
  ThemeName,
  UasEnterpriseProfile,
  UasProject,
  UasSystemSettings,
  UasUser,
} from "@/types/uas";
import type { SystemConfirmState } from "@/components/tabs/system/systemTabShared";
import { SystemAccountingTaxSection } from "@/components/tabs/system/SystemAccountingTaxSection";
import { SystemBrandingSection } from "@/components/tabs/system/SystemBrandingSection";
import { SystemUsersRolesSection } from "@/components/tabs/system/SystemUsersRolesSection";
import { SystemSecuritySnapshotsSection } from "@/components/tabs/system/SystemSecuritySnapshotsSection";

type SystemSubTabId =
  | "branding"
  | "users"
  | "accounting"
  | "client-portal"
  | "devices"
  | "security";

interface SystemTabProps {
  settings: UasSystemSettings;
  enterpriseProfile?: UasEnterpriseProfile | null;
  lang: LanguageCode;
  sector?: TradingSectorMode;
  theme: ThemeName;
  currentUser: UasUser;
  users: UasUser[];
  projects?: UasProject[];
  offlineQueueCount?: number;
  readOnly?: boolean;
  canManageUsers?: boolean;
  canManageCms?: boolean;
  onSaveBranding: (
    orgName: string,
    logoText: string,
    extra?: { diskAlertThresholdPercent?: number }
  ) => Promise<void>;
  onSaveEnterpriseBranding?: (payload: Partial<UasEnterpriseProfile>) => Promise<void>;
  onChangeLang: (lang: LanguageCode) => void;
  onChangeTheme: (theme: ThemeName) => void;
  onUpdateProfile: (payload: {
    userId: string;
    name: string;
    avatarChar: string;
    newPassword?: string;
  }) => Promise<void>;
  onAddUser: (payload: { name: string; email: string; role: string }) => Promise<boolean>;
  onToggleUserStatus: (uid: string) => Promise<void>;
  onRefreshState?: () => Promise<void>;
  onOpenLogin: () => void;
  onOpenPortalHub?: () => void;
  onOpenCatalogPricing?: () => void;
  onToast: (msg: string) => void;
}

export function SystemTab({
  settings,
  enterpriseProfile,
  lang,
  sector = "COMMERCIAL",
  theme,
  currentUser,
  users,
  projects = [],
  offlineQueueCount = 0,
  readOnly = false,
  canManageUsers = true,
  canManageCms = false,
  onSaveBranding,
  onSaveEnterpriseBranding,
  onChangeLang,
  onChangeTheme,
  onUpdateProfile,
  onAddUser,
  onToggleUserStatus,
  onRefreshState,
  onOpenLogin,
  onOpenPortalHub,
  onOpenCatalogPricing,
  onToast,
}: SystemTabProps) {
  const formUid = useId();
  const isAr = lang === "ar";
  void sector;
  const isRootPlatformHost =
    typeof window === "undefined" || !extractSubdomainSlugFromHost(window.location.host);
  const platformAdminEnabled = isPlatformAdminSurfaceEnabled();
  const isPlatformSuperadmin =
    platformAdminEnabled &&
    isRootPlatformHost &&
    isPlatformOwnerIdentity({
      role: currentUser.role,
      email: currentUser.email,
      username: currentUser.username,
    });

  const [activeSubTab, setActiveSubTab] = useState<SystemSubTabId>("branding");
  const [confirmState, setConfirmState] = useState<SystemConfirmState | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined") return;

    const normalizeSubTab = (s: string | null | undefined) =>
      s === "tenant-config" ? "branding" : s;

    const isValidSubTab = (s: string | null | undefined): s is SystemSubTabId =>
      s === "branding" ||
      s === "users" ||
      s === "accounting" ||
      s === "client-portal" ||
      s === "devices" ||
      s === "security";

    const readInitialSubTab = () => {
      const rawHash = window.location.hash.replace(/^#\/?/, "");
      const [hTab, rawHSub] = rawHash.split("/");
      const hSub = normalizeSubTab(rawHSub);
      if (hTab === "system" && isValidSubTab(hSub)) {
        setActiveSubTab(hSub);
        window.sessionStorage.setItem("uas_system_subtab", hSub);
        return;
      }
      const saved = normalizeSubTab(window.sessionStorage.getItem("uas_system_subtab"));
      if (isValidSubTab(saved)) {
        setActiveSubTab(saved);
        if (hTab === "system") {
          window.location.hash = `#/system/${saved}`;
        }
      }
    };

    readInitialSubTab();

    const handleHash = () => {
      const rawHash = window.location.hash.replace(/^#\/?/, "");
      const [hTab, rawHSub] = rawHash.split("/");
      const hSub = normalizeSubTab(rawHSub);
      if (hTab === "system" && isValidSubTab(hSub)) {
        setActiveSubTab(hSub);
        window.sessionStorage.setItem("uas_system_subtab", hSub);
      }
    };

    const handleCustomSubTab = (ev: Event) => {
      const detail = normalizeSubTab((ev as CustomEvent<string>).detail);
      if (isValidSubTab(detail)) {
        setActiveSubTab(detail);
        window.sessionStorage.setItem("uas_system_subtab", detail);
      }
    };

    window.addEventListener("hashchange", handleHash);
    window.addEventListener("uas:system-subtab", handleCustomSubTab);
    return () => {
      window.removeEventListener("hashchange", handleHash);
      window.removeEventListener("uas:system-subtab", handleCustomSubTab);
    };
  }, [isPlatformSuperadmin]);

  function handleSelectSubTab(subTab: SystemSubTabId) {
    setActiveSubTab(subTab);
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem("uas_system_subtab", subTab);
      window.location.hash = `#/system/${subTab}`;
    }
  }

  return (
    <section className="space-y-6">
      <div className="border-b border-slate-200 dark:border-slate-700/80 pb-3 no-print">
        <div className="md:hidden">
          <select
            id={`${formUid}-f36`}
            name="system-subtab-select"
            data-testid="system-subtab-select"
            aria-label={isAr ? "قسم إدارة النظام" : "System Administration Section"}
            value={activeSubTab}
            onChange={(e) => handleSelectSubTab(e.target.value as SystemSubTabId)}
            className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-extrabold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
          >
            <option value="branding">
              {isAr ? "الهوية وإعدادات المنشأة" : "Workspace & Branding"}
            </option>
            <option value="users">
              {isAr ? "المستخدمون والصلاحيات" : "Users & Permissions"}
            </option>
            <option value="accounting">
              {isAr ? "الإعدادات المحاسبية والتشغيلية" : "Accounting & Operational Settings"}
            </option>
            <option value="client-portal">
              {isAr ? "إعدادات البوابة وقنوات الدفع" : "Portal Settings & Payment Channels"}
            </option>
            <option value="devices">
              {isAr ? "أجهزة المنشأة والمزامنة" : "Devices & Sync"}
            </option>
            <option value="security">
              {isAr ? "إعدادات النظام والأمان والربط" : "System Settings & Connectivity"}
            </option>
          </select>
        </div>

        <div className="hidden md:flex flex-wrap items-center gap-2 ps-2 pe-2">
          <button
            type="button"
            onClick={() => handleSelectSubTab("branding")}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition ${activeSubTab === "branding" ? "accent-bg shadow-sm" : "card-surface hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"}`}
          >
            <Palette className="w-4 h-4" />
            <span>{isAr ? "الهوية وإعدادات المنشأة" : "Workspace & Branding"}</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectSubTab("users")}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition ${activeSubTab === "users" ? "accent-bg shadow-sm" : "card-surface hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"}`}
          >
            <Shield className="w-4 h-4" />
            <span>{isAr ? "المستخدمون والصلاحيات" : "Users & Permissions"}</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectSubTab("accounting")}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition ${activeSubTab === "accounting" ? "accent-bg shadow-sm" : "card-surface hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"}`}
          >
            <FileText className="w-4 h-4" />
            <span>{isAr ? "الإعدادات المحاسبية والتشغيلية" : "Accounting & Operational Settings"}</span>
          </button>
          <button
            type="button"
            data-testid="system-subtab-client-portal"
            onClick={() => handleSelectSubTab("client-portal")}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition ${activeSubTab === "client-portal" ? "accent-bg shadow-sm" : "card-surface hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"}`}
          >
            <MessageSquare className="w-4 h-4" />
            <span>{isAr ? "إعدادات البوابة وقنوات الدفع" : "Portal Settings & Payment Channels"}</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectSubTab("devices")}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition ${activeSubTab === "devices" ? "accent-bg shadow-sm" : "card-surface hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"}`}
          >
            <Smartphone className="w-4 h-4" />
            <span>{isAr ? "أجهزة المنشأة والمزامنة" : "Devices & Sync"}</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectSubTab("security")}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition ${activeSubTab === "security" ? "accent-bg shadow-sm" : "card-surface hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"}`}
          >
            <Sliders className="w-4 h-4" />
            <span>{isAr ? "إعدادات النظام والأمان والربط" : "System Settings & Connectivity"}</span>
          </button>
          {isPlatformSuperadmin && (
            <>
              <Link
                href="/superadmin/licenses"
                className="px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition card-surface hover:bg-slate-100 dark:hover:bg-slate-800 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
              >
                <KeyRound className="w-4 h-4" />
                <span>{isAr ? "إدارة التراخيص والمنشآت ↗" : "License & Workspace Provisioning ↗"}</span>
              </Link>
              <Link
                href="/control-panel"
                className="px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition card-surface hover:bg-slate-100 dark:hover:bg-slate-800 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>{isAr ? "لوحة حوكمة المنصة ↗" : "Platform Governance Console ↗"}</span>
              </Link>
            </>
          )}
        </div>
      </div>

      {activeSubTab === "client-portal" && (
        <TenantClientPortalAdminPanel
          mode="settings_only"
          initialSection="settings"
          canManageSettings={Boolean(
            !readOnly &&
              (canManageUsers ||
                canManageCms ||
                canManageSettings(currentUser) ||
                canEdit(currentUser, "system") ||
                currentUser.role === "SUPER_ADMIN" ||
                currentUser.role === "CHIEF_ACCOUNTANT")
          )}
          onOpenPortalHub={onOpenPortalHub}
          onOpenCatalogPricing={onOpenCatalogPricing}
          staffSignature={
            currentUser.name
              ? `${currentUser.username || currentUser.name}${currentUser.department || currentUser.role ? ` (${currentUser.department || currentUser.role})` : ""}`
              : undefined
          }
          onRefreshState={async () => {
            await onRefreshState?.();
          }}
          onToast={onToast}
        />
      )}

      {activeSubTab === "devices" && (
        <TenantDevicesPanel
          lang={lang}
          currentUser={currentUser}
          readOnly={readOnly || !canManageUsers}
          onToast={onToast}
        />
      )}

      {activeSubTab === "accounting" && (
        <SystemAccountingTaxSection
          lang={lang}
          readOnly={readOnly || !canManageUsers}
          onToast={onToast}
        />
      )}

      {activeSubTab === "security" && (
        <SystemSecuritySnapshotsSection
          settings={settings}
          enterpriseProfile={enterpriseProfile}
          lang={lang}
          theme={theme}
          currentUser={currentUser}
          offlineQueueCount={offlineQueueCount}
          readOnly={readOnly}
          canManageUsers={canManageUsers}
          onSaveBranding={onSaveBranding}
          onChangeLang={onChangeLang}
          onChangeTheme={onChangeTheme}
          onUpdateProfile={onUpdateProfile}
          onRefreshState={onRefreshState}
          onToast={onToast}
          setConfirmState={setConfirmState}
        />
      )}

      {activeSubTab === "users" && (
        <SystemUsersRolesSection
          lang={lang}
          currentUser={currentUser}
          users={users}
          projects={projects}
          canManageUsers={canManageUsers}
          readOnly={readOnly}
          onAddUser={onAddUser}
          onToggleUserStatus={onToggleUserStatus}
          onOpenLogin={onOpenLogin}
          onRefreshState={onRefreshState}
          onToast={onToast}
          setConfirmState={setConfirmState}
        />
      )}

      {activeSubTab === "branding" && (
        <SystemBrandingSection
          enterpriseProfile={enterpriseProfile}
          logoText={settings.logoText}
          lang={lang}
          currentUser={currentUser}
          readOnly={readOnly}
          canManageUsers={canManageUsers}
          canManageCms={canManageCms}
          onSaveEnterpriseBranding={onSaveEnterpriseBranding}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      )}

      <ConfirmActionModal
        open={Boolean(confirmState)}
        dir={isAr ? "rtl" : "ltr"}
        tone={confirmState?.tone || "warning"}
        title={confirmState?.title || ""}
        description={confirmState?.description}
        confirmLabel={confirmState?.confirmLabel || (isAr ? "تأكيد" : "Confirm")}
        cancelLabel={isAr ? "إلغاء" : "Cancel"}
        onCancel={() => setConfirmState(null)}
        onConfirm={async () => {
          const action = confirmState?.onConfirm;
          setConfirmState(null);
          if (action) await action();
        }}
      />
    </section>
  );
}
