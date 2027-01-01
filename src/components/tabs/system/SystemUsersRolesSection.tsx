"use client";

type UasProject = { id: string; code?: string; name: string; nameAr?: string; nameEn?: string; type?: string; parentProjectId?: string; estimatedValue?: number; plannedHarvests?: number; notes?: string; spentAmount?: number; revenueAmount?: number; harvests: string[]; harvestCycles?: Array<{ id: string; name: string; sortOrder: number; isLocked: boolean }>; subProjects?: Array<{ id: string; code?: string; nameAr: string; nameEn?: string; budget?: number; status?: string; notes?: string }> };

import React, { useId, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { SvgAvatar } from "@/components/SvgAvatar";
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldCheck,
  Sliders,
  Trash2,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import {
  getStoredTenantId,
  safeFetchJson,
  sanitizeHeaderValue,
  setStoredSessionToken,
} from "@/lib/apiClient";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import {
  ALL_USER_ROLES,
  ROLE_DEFAULT_PERMISSIONS,
  ROLE_DEFINITIONS,
  canApprove,
  canLockPeriod,
  canPostLedger,
  getAccessibleGroups,
  getRoleMeta,
  isReadOnly as checkIsReadOnly,
  normalizeRole,
  type GranularActionPermissions,
} from "@/lib/permissions";
import type { ErpGroupId, LanguageCode, UasUser } from "@/types/uas";
import {
  buildActionPermDefinitions,
  buildErpDomains,
  type SystemConfirmState,
} from "@/components/tabs/system/systemTabShared";

export interface SystemUsersRolesSectionProps {
  lang: LanguageCode;
  currentUser: UasUser;
  users: UasUser[];
  projects: UasProject[];
  canManageUsers: boolean;
  readOnly: boolean;
  onAddUser: (payload: { name: string; email: string; role: string }) => Promise<boolean>;
  onToggleUserStatus: (uid: string) => Promise<void>;
  onOpenLogin: () => void;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
  setConfirmState: React.Dispatch<React.SetStateAction<SystemConfirmState | null>>;
}

export function SystemUsersRolesSection({
  lang,
  currentUser,
  users,
  projects,
  canManageUsers,
  readOnly,
  onAddUser,
  onToggleUserStatus,
  onOpenLogin,
  onRefreshState,
  onToast,
  setConfirmState,
}: Readonly<SystemUsersRolesSectionProps>) {
  const formUid = useId();
  const isAr = lang === "ar";
  const erpDomains = buildErpDomains();
  const actionPermDefinitions = buildActionPermDefinitions();
  const [showArchivedUsers, setShowArchivedUsers] = useState(false);
  const [userLifecycleBusyId, setUserLifecycleBusyId] = useState<string | null>(null);
  const [newUserName, setNewUserName] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserRole, setNewUserRole] = useState<string>("FIELD_ACCOUNTANT");

  async function executeArchiveOrRestoreUser(user: UasUser, action: "archive" | "restore") {
    setUserLifecycleBusyId(user.id);
    try {
      const res = await safeFetchJson<{ success?: boolean; message?: string; error?: string }>(
        `/api/users/${encodeURIComponent(user.id)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "x-uas-user-id": currentUser.id,
            "x-uas-role": String(currentUser.role),
            "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
          },
          body: JSON.stringify({
            action,
            actor: {
              userId: currentUser.id,
              userRole: currentUser.role,
              userDisplay: `${currentUser.name} (${currentUser.role})`,
            },
          }),
        }
      );
      if (!res.ok || !res.data?.success) {
        onToast(res.data?.error || (isAr ? "تعذر تحديث حالة أرشفة المستخدم" : "Failed to update user archive status"));
        return;
      }
      onToast(
        res.data.message ||
        (action === "archive"
          ? "تمت أرشفة المستخدم وتحرير مقعد الترخيص بنجاح"
          : "تمت استعادة المستخدم بنجاح")
      );
      onRefreshState?.();
    } finally {
      setUserLifecycleBusyId(null);
    }
  }

  function handleArchiveOrRestoreUser(user: UasUser, action: "archive" | "restore") {
    if (user.id === currentUser.id) return;
    setConfirmState({
      title: action === "archive" ? (isAr ? "أرشفة المستخدم" : "Archive User") : isAr ? "استعادة المستخدم" : "Restore User",
      description:
        action === "archive"
          ? isAr
            ? `هل تريد أرشفة المستخدم "${user.name}" وإلغاء ربط أجهزته من الترخيص؟`
            : `Archive user "${user.name}" and release their bound license seats?`
          : isAr
            ? `هل تريد استعادة المستخدم المؤرشف "${user.name}" وتفعيل حسابه؟`
            : `Restore archived user "${user.name}"?`,
      tone: action === "archive" ? "warning" : "primary",
      confirmLabel: action === "archive" ? (isAr ? "أرشفة" : "Archive") : isAr ? "استعادة" : "Restore",
      onConfirm: () => executeArchiveOrRestoreUser(user, action),
    });
  }

  function handleDeleteUser(user: UasUser) {
    if (user.id === currentUser.id) {
      onToast(isAr ? "لا يمكنك حذف حسابك الحالي أثناء تسجيل الدخول به" : "You cannot delete your own active account");
      return;
    }
    setConfirmState({
      title: isAr ? "حذف المستخدم" : "Delete User",
      description: isAr
        ? `هل تريد حذف المستخدم "${user.name}"؟\nسيتم الحذف النهائي إذا لم توجد سجلات محاسبية أو تدقيقية مرتبطة به، أو أرشفته تلقائياً مع تحرير مقعد الترخيص إذا وُجدت سجلات مرتبطة.`
        : `Delete user "${user.name}"? Users with no linked records are permanently deleted; users with accounting/audit records are automatically archived and their license seat is released.`,
      tone: "danger",
      confirmLabel: isAr ? "حذف" : "Delete",
      onConfirm: () => executeDeleteUser(user),
    });
  }

  async function executeDeleteUser(user: UasUser) {
    const activeTenantId = getStoredTenantId() || (currentUser as { tenantId?: string })?.tenantId || "default";
    setUserLifecycleBusyId(user.id);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        deleted?: boolean;
        archived?: boolean;
        guardReason?: string;
        guidance?: string;
        message?: string;
        error?: string;
      }>(`/api/users/${encodeURIComponent(user.id)}`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          "x-uas-tenant-id": activeTenantId,
          "x-uas-user-id": currentUser.id,
          "x-uas-role": String(currentUser.role),
          "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
        },
        body: JSON.stringify({
          targetUserId: user.id,
          targetUserEmail: user.email,
          tenantId: activeTenantId,
          actor: {
            userId: currentUser.id,
            userRole: currentUser.role,
            userDisplay: `${currentUser.name} (${currentUser.role})`,
            userEmail: currentUser.email,
          },
        }),
      });

      if (!res.ok || !res.data?.success) {
        const errorDetail =
          res.data?.error ||
          res.data?.message ||
          res.error ||
          (isAr ? "تعذر حذف المستخدم" : "Failed to delete user");

        const guardReason = res.data?.guardReason;
        const guidanceMsg =
          res.data?.guidance ||
          (guardReason === "LAST_ADMIN"
            ? (isAr
              ? "لا يمكن حذف أو أرشفة المشرف العام الوحيد المتبقي في المنشأة لضمان استمرارية إدارة النظام. يرجى إنشاء أو ترقية مشرف بديل أولاً، أو استخدام خيار الإيقاف المؤقت (إيقاف)."
              : "Cannot delete the last active SUPER_ADMIN. Designate a replacement admin first, or use Suspend.")
            : guardReason === "SELF_DELETION"
              ? (isAr
                ? "لا يمكن حذف الحساب المسجل به حالياً. يمكنك استخدام خيار إيقاف الحساب (إيقاف) أو تسليم الصلاحيات لمشرف آخر أولاً."
                : "Cannot delete your own active account. Use Suspend or transfer ownership.")
              : guardReason === "LINKED_RECORDS"
                ? (isAr
                  ? "توجد قيود أو سجلات محاسبية مرتبطة بهذا المستخدم. تم الاحتفاظ بالبيانات لحماية الدفاتر المحاسبية، يمكنك استخدام خيار الإيقاف أو الأرشفة."
                  : "Accounting/audit records exist for this user. Use Suspend or Archive to maintain audit integrity.")
                : "");

        const formatted = guidanceMsg && !errorDetail.includes(guidanceMsg)
          ? `⛔ ${errorDetail}\n💡 ${guidanceMsg}`
          : `⛔ ${errorDetail}`;

        onToast(formatted);
        return;
      }

      const successMsg =
        res.data.message ||
        (res.data.archived
          ? (isAr ? `تمت أرشفة المستخدم (${user.name}) بنجاح وتحرير مقعد الترخيص` : `User archived successfully`)
          : (isAr ? `تم حذف المستخدم (${user.name}) نهائياً وتحرير مقعد الترخيص` : `User removed successfully`));

      const guidanceSuffix = res.data.guidance ? `\n💡 ${res.data.guidance}` : "";
      onToast(`✅ ${successMsg}${guidanceSuffix}`);
      onRefreshState?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(`⛔ ${isAr ? "تعذر حذف المستخدم" : "Failed to delete user"}: ${msg}`);
    } finally {
      setUserLifecycleBusyId(null);
    }
  }

  const [permDrawerUser, setPermDrawerUser] = useState<UasUser | null>(null);
  const [permUseCustom, setPermUseCustom] = useState(false);
  const [permAllowedGroups, setPermAllowedGroups] = useState<ErpGroupId[]>([]);
  const [permActions, setPermActions] = useState<GranularActionPermissions>({
    canCreate: false,
    canEdit: false,
    canEditDate: false,
    canDeleteVoid: false,
    canApprove: false,
    canPostLedger: false,
    canLockPeriod: false,
    canManageTreasury: false,
    canManageLandingCms: false,
    canManageSettings: false,
    canManageUsers: false,
    canCloseFiscalYear: false,
    canFxRevalue: false,
    canDecideApprovals: false,
    canConfigureApprovals: false,
    canManageAllDrafts: false,
    canCustomUom: false,
    canArchiveDeleteRecords: false,
    canExecuteGateway: false,
  });
  const [permAssignedProjects, setPermAssignedProjects] = useState<string[]>([]);
  const [permIsActive, setPermIsActive] = useState(true);
  const [savingPerms, setSavingPerms] = useState(false);

  // Admin Password Reset Modal State
  const [resetModalUser, setResetModalUser] = useState<UasUser | null>(null);
  const [resetNewPass, setResetNewPass] = useState("");
  const [resetMustChange, setResetMustChange] = useState(true);
  const [resetCopied, setResetCopied] = useState(false);
  const [resettingPass, setResettingPass] = useState(false);
  const [resetErrorMsg, setResetErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!resetModalUser) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setResetModalUser(null);
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [resetModalUser]);

  function openPermissionsDrawer(u: UasUser) {
    setPermDrawerUser(u);
    const useCustom = Boolean(u.useCustomPermissions);
    setPermUseCustom(useCustom);

    const normRole = normalizeRole(u.role);
    const roleDefaults = ROLE_DEFAULT_PERMISSIONS[normRole] || ROLE_DEFAULT_PERMISSIONS.FIELD_ACCOUNTANT;
    const defaultGroups = getAccessibleGroups(normRole);

    if (useCustom && u.customOverrides) {
      setPermAllowedGroups(u.customOverrides.allowedGroups || defaultGroups);
      setPermActions({
        canCreate: u.customOverrides.canCreate ?? roleDefaults.canCreate,
        canEdit: u.customOverrides.canEdit ?? roleDefaults.canEdit,
        canEditDate: u.customOverrides.canEditDate ?? roleDefaults.canEditDate,
        canDeleteVoid: u.customOverrides.canDeleteVoid ?? roleDefaults.canDeleteVoid,
        canApprove: u.customOverrides.canApprove ?? roleDefaults.canApprove,
        canPostLedger: u.customOverrides.canPostLedger ?? roleDefaults.canPostLedger,
        canLockPeriod: u.customOverrides.canLockPeriod ?? roleDefaults.canLockPeriod,
        canManageTreasury: u.customOverrides.canManageTreasury ?? roleDefaults.canManageTreasury,
        canManageLandingCms: u.customOverrides.canManageLandingCms ?? roleDefaults.canManageLandingCms,
        canManageSettings: u.customOverrides.canManageSettings ?? roleDefaults.canManageSettings,
        canManageUsers: u.customOverrides.canManageUsers ?? roleDefaults.canManageUsers,
        canCloseFiscalYear: u.customOverrides.canCloseFiscalYear ?? roleDefaults.canCloseFiscalYear,
        canFxRevalue: u.customOverrides.canFxRevalue ?? roleDefaults.canFxRevalue,
        canDecideApprovals: u.customOverrides.canDecideApprovals ?? roleDefaults.canDecideApprovals,
        canConfigureApprovals: u.customOverrides.canConfigureApprovals ?? roleDefaults.canConfigureApprovals,
        canManageAllDrafts: u.customOverrides.canManageAllDrafts ?? roleDefaults.canManageAllDrafts,
        canCustomUom: u.customOverrides.canCustomUom ?? roleDefaults.canCustomUom,
        canArchiveDeleteRecords: u.customOverrides.canArchiveDeleteRecords ?? roleDefaults.canArchiveDeleteRecords,
        canExecuteGateway: u.customOverrides.canExecuteGateway ?? roleDefaults.canExecuteGateway,
      });
    } else {
      setPermAllowedGroups([...defaultGroups]);
      setPermActions({ ...roleDefaults });
    }

    setPermAssignedProjects(u.assignedProjects ? [...u.assignedProjects] : []);
    setPermIsActive(u.active && (u.isActive ?? true));
  }

  function handleResetToRoleDefaults() {
    if (!permDrawerUser) return;
    const normRole = normalizeRole(permDrawerUser.role);
    const roleDefaults = ROLE_DEFAULT_PERMISSIONS[normRole] || ROLE_DEFAULT_PERMISSIONS.FIELD_ACCOUNTANT;
    const defaultGroups = getAccessibleGroups(normRole);

    setPermAllowedGroups([...defaultGroups]);
    setPermActions({ ...roleDefaults });
    onToast(isAr ? "تم استعادة الصلاحيات الافتراضية للدور الوظيفي" : "Restored role default permissions");
  }

  async function handleSavePermissions(e: React.FormEvent) {
    e.preventDefault();
    if (!permDrawerUser) return;
    setSavingPerms(true);
    try {
      const res = await fetch(`/api/users/${permDrawerUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          useCustomPermissions: permUseCustom,
          customAllowedGroups: permAllowedGroups,
          customPermissionsJson: JSON.stringify(permActions),
          assignedProjects: permAssignedProjects,
          isActive: permIsActive,
          actor: {
            userId: currentUser.id,
            userDisplay: currentUser.name,
            userRole: currentUser.role,
          },
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update permissions");
      }

      onToast(
        isAr
          ? `تم تحديث صلاحيات وأمان المستخدم (${permDrawerUser.name}) بنجاح`
          : `Updated permissions for ${permDrawerUser.name}`
      );
      setPermDrawerUser(null);
      if (onRefreshState) {
        await onRefreshState();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onToast(msg);
    } finally {
      setSavingPerms(false);
    }
  }

  function generateRandomPass() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let randomPart = "";
    for (let i = 0; i < 4; i++) {
      randomPart += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    const num = Math.floor(1000 + Math.random() * 9000);
    return `UAS-${num}-${randomPart}!`;
  }

  function openResetPasswordModal(u: UasUser) {
    setResetModalUser(u);
    setResetNewPass(generateRandomPass());
    setResetMustChange(true);
    setResetCopied(false);
    setResetErrorMsg(null);
  }

  async function copyPassword() {
    if (!resetNewPass) return;
    try {
      await navigator.clipboard.writeText(resetNewPass);
      setResetCopied(true);
      setTimeout(() => setResetCopied(false), 2000);
      onToast(isAr ? "تم نسخ كلمة المرور إلى الحافظة" : "Password copied to clipboard");
    } catch {
      onToast(isAr ? "تعذر النسخ التلقائي" : "Could not copy");
    }
  }

  async function handleExecutePasswordReset(e: React.FormEvent) {
    e.preventDefault();
    if (!resetModalUser || !resetNewPass) return;
    setResetErrorMsg(null);
    if (resetNewPass.trim().length < 6) {
      const shortMsg = isAr
        ? "يجب أن تتكون كلمة المرور الجديدة من 6 أحرف/أرقام على الأقل"
        : "Password must be at least 6 characters";
      setResetErrorMsg(shortMsg);
      onToast(shortMsg);
      return;
    }
    setResettingPass(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        message?: string;
        error?: string;
        sessionToken?: string;
      }>(`/api/users/${encodeURIComponent(resetModalUser.id)}/reset-password`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-uas-user-id": currentUser.id,
          "x-uas-role": String(currentUser.role),
          "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
        },
        body: JSON.stringify({
          newPassword: resetNewPass.trim(),
          mustChangePassword: resetMustChange,
          targetUserId: resetModalUser.id,
          targetUserEmail: resetModalUser.email,
          actor: {
            userId: currentUser.id,
            userDisplay: `${currentUser.name} (${currentUser.role})`,
            userRole: currentUser.role,
          },
        }),
      });

      if (!res.ok || !res.data?.success) {
        throw new Error(
          res.data?.error ||
          res.data?.message ||
          res.error ||
          (isAr ? "تعذر إعادة تعيين كلمة المرور" : "Failed to reset password")
        );
      }

      if (res.data.sessionToken) {
        setStoredSessionToken(res.data.sessionToken);
      }

      onToast(
        res.data.message ||
        (isAr
          ? `تمت إعادة تعيين كلمة المرور للمستخدم (${resetModalUser.name}) بنجاح`
          : `Password reset successfully for ${resetModalUser.name}`)
      );
      setResetModalUser(null);
      setResetNewPass("");
      setResetErrorMsg(null);
      if (onRefreshState) {
        await onRefreshState();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setResetErrorMsg(msg);
      onToast(msg);
    } finally {
      setResettingPass(false);
    }
  }

  async function handleAddUserSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newUserName.trim()) {
      onToast("يرجى إدخال اسم المستخدم");
      return;
    }
    const ok = await onAddUser({
      name: newUserName.trim(),
      email: newUserEmail.trim() || "user@uas-ye.com",
      role: newUserRole,
    });
    if (ok) {
      setNewUserName("");
      setNewUserEmail("");
    }
  }

  return (
    <>
        <div className="space-y-6">
          {/* Users Control Panel & Roles */}
          <div className="card-surface rounded-2xl p-5 space-y-4 overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div>
                <h3 className="text-sm font-extrabold">
                  {isAr ? "إدارة المستخدمين والأدوار والصلاحيات" : "Users & Roles Control Panel"}
                </h3>
                <p className="text-xs text-slate-500">
                  إدارة حسابات المستخدمين، الأدوار الوظيفية، حالة الحساب، وتسجيل الدخول/الخروج
                </p>
              </div>
              <button
                onClick={onOpenLogin}
                className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-bold"
              >
                {isAr ? "🔐 تبديل الحساب" : "🔐 Switch User"}
              </button>
            </div>

            {!readOnly && canManageUsers ? (
              <form
                onSubmit={handleAddUserSubmit}
                className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl"
              >
                <input id={`${formUid}-f41`} name="text_field_41" aria-label="اسم المستخدم الجديد"
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  type="text"
                  placeholder="اسم المستخدم الجديد"
                  className="rounded-lg border border-slate-300 bg-transparent px-2.5 py-1.5"
                />
                <input id={`${formUid}-f42`} name="email_field_42" aria-label="البريد أو المعرف"
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                  type="email"
                  placeholder="البريد أو المعرف"
                  className="rounded-lg border border-slate-300 bg-transparent px-2.5 py-1.5"
                />
                <select id={`${formUid}-f43`} name="new_user_role" aria-label={isAr ? "دور المستخدم الجديد" : "New User Role"}
                  value={newUserRole}
                  onChange={(e) => setNewUserRole(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-transparent px-2.5 py-1.5"
                >
                  {ALL_USER_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_DEFINITIONS[r].labelAr} ({ROLE_DEFINITIONS[r].shortEn})
                    </option>
                  ))}
                </select>
                <button type="submit" className="rounded-lg accent-bg font-bold py-1.5 px-3">
                  + إضافة مستخدم
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-2 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/40 text-xs text-amber-800 dark:text-amber-300 font-semibold">
                <Lock className="w-4 h-4 shrink-0" />
                <span>إدارة المستخدمين وتعديل الإعدادات مقتصرة على مدير النظام العام (SUPER_ADMIN).</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {isAr
                  ? `إجمالي المستخدمين المعروضين: ${users.filter((u) => (showArchivedUsers ? true : !u.archivedAt)).length} (المؤرشفون: ${users.filter((u) => Boolean(u.archivedAt)).length})`
                  : `Visible Users: ${users.filter((u) => (showArchivedUsers ? true : !u.archivedAt)).length} (Archived: ${users.filter((u) => Boolean(u.archivedAt)).length})`}
              </div>
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs font-bold cursor-pointer select-none">
                <input id={`${formUid}-f44`} name="checkbox_field_44"
                  type="checkbox"
                  checked={showArchivedUsers}
                  onChange={(e) => setShowArchivedUsers(e.target.checked)}
                  className="rounded border-slate-400 text-emerald-600 focus:ring-emerald-500"
                />
                <Archive className="w-3.5 h-3.5 text-slate-500" />
                <span>{isAr ? "إظهار المؤرشفين" : "Show Archived"}</span>
              </label>
            </div>

            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/60">
                  <th className="p-2.5">المستخدم</th>
                  <th className="p-2.5">الدور المؤسسي</th>
                  <th className="p-2.5">نظام الصلاحيات</th>
                  <th className="p-2.5">نطاق المشاريع</th>
                  <th className="p-2.5">الحالة</th>
                  <th className="p-2.5 text-center">إجراءات الأمان والتحكم</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {users
                  .filter((u) => (showArchivedUsers ? true : !u.archivedAt))
                  .map((u) => {
                    const roleMeta = getRoleMeta(u.role);
                    const isArchived = Boolean(u.archivedAt);
                    const isUserActive = !isArchived && u.active && (u.isActive ?? true);
                    const hasCustom = Boolean(u.useCustomPermissions);
                    const isSelf = u.id === currentUser.id;
                    const isBusy = userLifecycleBusyId === u.id;

                    return (
                      <tr key={u.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                        <td className="p-2.5">
                          <div className="flex items-center gap-2.5">
                            <SvgAvatar
                              char={u.avatarChar}
                              avatarUrl={u.avatarUrl}
                              color={u.avatarColor}
                              size={32}
                              alt={u.displayName || u.name}
                            />
                            <div>
                              <div className="font-bold flex items-center gap-1.5">
                                <span>{u.displayName ? `${u.displayName} (${u.name})` : u.name}</span>
                                {u.id === currentUser.id && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 font-extrabold">
                                    أنت
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-400 font-mono flex items-center gap-2">
                                <span>{u.email}</span>
                                {u.phone && <span>• {u.phone}</span>}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="p-2.5">
                          <div className="flex flex-col gap-1">
                            <span className={`px-2 py-0.5 rounded-lg font-bold inline-block w-fit ${roleMeta.badgeClass}`}>
                              {roleMeta.labelAr}
                            </span>
                            <span className="text-[10px] text-slate-500 font-medium">
                              {u.department || roleMeta.departmentAr}
                            </span>
                          </div>
                        </td>
                        <td className="p-2.5">
                          {hasCustom ? (
                            <span className="px-2 py-1 rounded-lg text-[10px] font-bold bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300 inline-flex items-center gap-1">
                              <Sliders className="w-3 h-3" />
                              <span>صلاحيات مخصصة</span>
                            </span>
                          ) : (
                            <span className="px-2 py-1 rounded-lg text-[10px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 inline-flex items-center gap-1">
                              <Shield className="w-3 h-3" />
                              <span>دور افتراضي</span>
                            </span>
                          )}
                        </td>
                        <td className="p-2.5">
                          <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                            {u.assignedProjects?.length
                              ? `${u.assignedProjects.length} مشاريع مسندة`
                              : "جميع المشاريع (غير مقيد)"}
                          </span>
                        </td>
                        <td className="p-2.5">
                          <div className="flex flex-col gap-1 items-start">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-bold ${isArchived
                                ? "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                                : isUserActive
                                  ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                                  : "bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"
                                }`}
                            >
                              {isArchived
                                ? "مؤرشف (Archived)"
                                : isUserActive
                                  ? "نشط (Active)"
                                  : "موقوف (Suspended)"}
                            </span>
                            {u.mustChangePassword && (
                              <span className="text-[9px] font-extrabold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50 px-1 py-0.5 rounded">
                                مطلوب تغيير المرور
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-2.5">
                          <div className="flex flex-wrap items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openPermissionsDrawer(u)}
                              disabled={readOnly || !canManageUsers}
                              title="إدارة الصلاحيات والمحددات"
                              className="px-2 py-1 rounded-lg border border-purple-300 dark:border-purple-800 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/40 text-xs font-bold inline-flex items-center gap-1 transition disabled:opacity-40"
                            >
                              <Sliders className="w-3.5 h-3.5" />
                              <span>الصلاحيات</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => openResetPasswordModal(u)}
                              disabled={readOnly || !canManageUsers}
                              title="إعادة تعيين كلمة المرور"
                              className="px-2 py-1 rounded-lg border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-xs font-bold inline-flex items-center gap-1 transition disabled:opacity-40"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              <span>كلمة المرور</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => onToggleUserStatus(u.id)}
                              disabled={readOnly || !canManageUsers || isSelf || isArchived}
                              title={isUserActive ? "إيقاف الحساب" : "تفعيل الحساب"}
                              className={`px-2 py-1 rounded-lg border text-xs font-bold inline-flex items-center gap-1 transition disabled:opacity-40 ${isUserActive
                                ? "border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                : "border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                                }`}
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>{isUserActive ? "إيقاف" : "تفعيل"}</span>
                            </button>

                            {!isSelf && (
                              <button
                                type="button"
                                onClick={() => handleArchiveOrRestoreUser(u, isArchived ? "restore" : "archive")}
                                disabled={readOnly || !canManageUsers || isBusy}
                                title={isArchived ? "استعادة الحساب المؤرشف" : "أرشفة الحساب وتحرير مقعد الترخيص"}
                                className={`px-2 py-1 rounded-lg border text-xs font-bold inline-flex items-center gap-1 transition disabled:opacity-40 ${isArchived
                                  ? "border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                                  : "border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  }`}
                              >
                                {isArchived ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                                <span>{isArchived ? "استعادة" : "أرشفة"}</span>
                              </button>
                            )}

                            {!isSelf && (
                              <button
                                type="button"
                                onClick={() => handleDeleteUser(u)}
                                disabled={readOnly || !canManageUsers || isBusy}
                                title="حذف المستخدم (أو أرشفة تلقائية في حال وجود قيود محاسبية)"
                                className="px-2 py-1 rounded-lg border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-bold inline-flex items-center gap-1 transition disabled:opacity-40"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>حذف</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          {/* 7-Role RBAC Matrix Card */}
          <div className="card-surface rounded-2xl p-5 space-y-4 overflow-x-auto">
            <div className="flex items-center justify-between gap-2 border-b pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl accent-badge flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold">
                    مصفوفة الصلاحيات المؤسسية للأدوار السبعة (7-Role RBAC Matrix)
                  </h3>
                  <p className="text-xs text-slate-500">
                    توزيع الصلاحيات التشغيلية والاعتماد والترحيل المحاسبي وحالة القراءة فقط
                  </p>
                </div>
              </div>
            </div>

            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/60">
                  <th className="p-2.5">الدور الوظيفي</th>
                  <th className="p-2.5">الإدارة / القسم</th>
                  <th className="p-2.5 text-center">الاعتماد المالي</th>
                  <th className="p-2.5 text-center">الترحيل للـ GL</th>
                  <th className="p-2.5 text-center">إقفال الفترات</th>
                  <th className="p-2.5 text-center">قراءة فقط</th>
                  <th className="p-2.5">الوحدات المصرح بها</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {ALL_USER_ROLES.map((roleKey) => {
                  const def = ROLE_DEFINITIONS[roleKey];
                  const groups = getAccessibleGroups(roleKey);
                  const approve = canApprove(roleKey);
                  const post = canPostLedger(roleKey);
                  const lock = canLockPeriod(roleKey);
                  const ro = checkIsReadOnly(roleKey);
                  const isCurrent = getRoleMeta(currentUser.role).role === roleKey;
                  return (
                    <tr key={roleKey} className={isCurrent ? "bg-emerald-50/40 dark:bg-emerald-950/20" : ""}>
                      <td className="p-2.5">
                        <span className={`px-2 py-0.5 rounded-lg font-bold inline-block ${def.badgeClass}`}>
                          {def.labelAr}
                        </span>
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">{roleKey}</div>
                      </td>
                      <td className="p-2.5 text-slate-600 dark:text-slate-300">{def.departmentAr}</td>
                      <td className="p-2.5 text-center">
                        {approve ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 inline" />
                        ) : (
                          <XCircle className="w-4 h-4 text-slate-300 inline" />
                        )}
                      </td>
                      <td className="p-2.5 text-center">
                        {post ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 inline" />
                        ) : (
                          <XCircle className="w-4 h-4 text-slate-300 inline" />
                        )}
                      </td>
                      <td className="p-2.5 text-center">
                        {lock ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 inline" />
                        ) : (
                          <XCircle className="w-4 h-4 text-slate-300 inline" />
                        )}
                      </td>
                      <td className="p-2.5 text-center">
                        {ro ? (
                          <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-bold text-[10px]">
                            Read-Only
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="p-2.5 font-mono text-[11px] text-slate-500">
                        {groups.join(" • ")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

      {/* Dynamic RBAC Permissions SlideOverDrawer */}
      <SlideOverDrawer
        open={permDrawerUser !== null}
        onClose={() => setPermDrawerUser(null)}
        title={
          permDrawerUser
            ? `إدارة صلاحيات: ${permDrawerUser.displayName || permDrawerUser.name}`
            : "إدارة الصلاحيات"
        }
        subtitle={
          permDrawerUser
            ? `${ROLE_DEFINITIONS[normalizeRole(permDrawerUser.role)].labelAr} • ${permDrawerUser.email}`
            : ""
        }
        size="xl"
      >
        {permDrawerUser && (
          <form onSubmit={handleSavePermissions} className="space-y-6 text-xs p-1">
            {/* User Banner */}
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <SvgAvatar
                  char={permDrawerUser.avatarChar}
                  avatarUrl={permDrawerUser.avatarUrl}
                  color={permDrawerUser.avatarColor}
                  size={40}
                  alt={permDrawerUser.displayName || permDrawerUser.name}
                />
                <div>
                  <div className="font-extrabold text-sm text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <span>{permDrawerUser.displayName || permDrawerUser.name}</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-lg font-bold ${ROLE_DEFINITIONS[normalizeRole(permDrawerUser.role)].badgeClass
                        }`}
                    >
                      {ROLE_DEFINITIONS[normalizeRole(permDrawerUser.role)].labelAr}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                    {permDrawerUser.email} {permDrawerUser.phone && `• ${permDrawerUser.phone}`}
                  </div>
                </div>
              </div>
              <div className="text-left font-mono text-[10px] text-slate-400">
                <div>ID: {permDrawerUser.id.substring(0, 8)}...</div>
                <div>{permDrawerUser.department || ROLE_DEFINITIONS[normalizeRole(permDrawerUser.role)].departmentAr}</div>
              </div>
            </div>

            {/* Mode Selector */}
            <div className="space-y-2">
              <div className="font-extrabold text-xs block text-slate-700 dark:text-slate-300">
                نمط احتساب الصلاحيات (Permission Calculation Mode):
              </div>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setPermUseCustom(false)}
                  className={`p-3 rounded-xl border text-right transition ${!permUseCustom
                    ? "border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200 ring-2 ring-emerald-500/20"
                    : "border-slate-200 dark:border-slate-700 hover:border-slate-300 text-slate-600 dark:text-slate-400"
                    }`}
                >
                  <div className="font-extrabold flex items-center gap-1.5 mb-1">
                    <Shield className="w-4 h-4 text-emerald-600" />
                    <span>صلاحيات الدور الافتراضية</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    يرث المستخدم جميع صلاحيات دوره ({ROLE_DEFINITIONS[normalizeRole(permDrawerUser.role)].labelAr}) تلقائياً.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setPermUseCustom(true)}
                  className={`p-3 rounded-xl border text-right transition ${permUseCustom
                    ? "border-purple-500 bg-purple-50/70 dark:bg-purple-950/40 text-purple-900 dark:text-purple-200 ring-2 ring-purple-500/20"
                    : "border-slate-200 dark:border-slate-700 hover:border-slate-300 text-slate-600 dark:text-slate-400"
                    }`}
                >
                  <div className="font-extrabold flex items-center gap-1.5 mb-1">
                    <Sliders className="w-4 h-4 text-purple-600" />
                    <span>صلاحيات مخصصة للمستخدم</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    تجاوز صلاحيات الدور ومنح/سحب وصول مخصص لأي قسم أو صلاحية مستقلة.
                  </p>
                </button>
              </div>
            </div>

            {/* Custom Mode Configuration */}
            {permUseCustom ? (
              <div className="space-y-5 pt-2 border-t border-slate-200 dark:border-slate-700">
                <div className="flex items-center justify-between">
                  <div className="font-extrabold text-xs text-purple-700 dark:text-purple-400 flex items-center gap-1.5">
                    <Sliders className="w-4 h-4" />
                    <span>تخصيص الصلاحيات والأقسام التفصيلية</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetToRoleDefaults}
                    className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-[11px] font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3 text-slate-500" />
                    <span>استعادة الافتراضي للدور</span>
                  </button>
                </div>

                {/* Domain Access */}
                <div className="space-y-2">
                  <div className="font-extrabold text-xs block text-slate-800 dark:text-slate-200">
                    ١. الأقسام والمجالات المصرح بالدخول إليها (Domain Access):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {erpDomains.map((domain, __idx0) => {
                      const isAllowed = permAllowedGroups.includes(domain.id);
                      return (
                        <label
                          key={domain.id}
                          className={`p-2.5 rounded-xl border flex items-start gap-2.5 cursor-pointer transition ${isAllowed
                            ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-950 dark:text-emerald-200"
                            : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300"
                            }`}
                        >
                          <input id={`${formUid}-f56-${__idx0}`} name={`checkbox_field_56_${__idx0}`}
                            type="checkbox"
                            checked={isAllowed}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setPermAllowedGroups((prev) => [...prev, domain.id]);
                              } else {
                                setPermAllowedGroups((prev) => prev.filter((id) => id !== domain.id));
                              }
                            }}
                            className="rounded border-slate-300 text-emerald-600 w-4 h-4 mt-0.5"
                          />
                          <div>
                            <div className="font-bold text-xs">{domain.labelAr}</div>
                            <div className="text-[10px] text-slate-400 font-medium leading-tight mt-0.5">
                              {domain.descAr}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Granular Action Rights */}
                <div className="space-y-2">
                  <div className="font-extrabold text-xs block text-slate-800 dark:text-slate-200">
                    ٢. حقوق العمليات التفصيلية (Granular Action Rights):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {actionPermDefinitions.map((perm, __idx0) => {
                      const isChecked = Boolean(permActions[perm.key]);
                      return (
                        <label
                          key={perm.key}
                          className={`p-2.5 rounded-xl border flex items-start gap-2.5 cursor-pointer transition ${isChecked
                            ? "border-purple-500 bg-purple-50/50 dark:bg-purple-950/20 text-purple-950 dark:text-purple-200"
                            : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300"
                            }`}
                        >
                          <input id={`${formUid}-f57-${__idx0}`} name={`checkbox_field_57_${__idx0}`}
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setPermActions((prev) => ({
                                ...prev,
                                [perm.key]: checked,
                              }));
                            }}
                            className="rounded border-slate-300 text-purple-600 w-4 h-4 mt-0.5"
                          />
                          <div>
                            <div className="font-bold text-xs">{perm.labelAr}</div>
                            <div className="text-[10px] text-slate-400 font-medium leading-tight mt-0.5">
                              {perm.descAr}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30 text-slate-600 dark:text-slate-400 space-y-2">
                <div className="font-bold text-xs flex items-center gap-1.5 text-slate-800 dark:text-slate-200">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>الصلاحيات الافتراضية النشطة لهذا الدور:</span>
                </div>
                <div className="text-[11px] leading-relaxed">
                  الأقسام المصرح بها: <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{getAccessibleGroups(normalizeRole(permDrawerUser.role)).join(" • ")}</span>
                </div>
                <p className="text-[11px] text-slate-400">
                  للتحكم الدقيق وتعديل أي من هذه الصلاحيات، اختر خيار &ldquo;صلاحيات مخصصة للمستخدم&rdquo; أعلاه.
                </p>
              </div>
            )}

            {/* Project Scope Assignment */}
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-700">
              <div className="flex items-center justify-between">
                <div className="font-extrabold text-xs text-slate-800 dark:text-slate-200">
                  ٣. نطاق المشاريع المسندة (Project Scope):
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setPermAssignedProjects([])}
                    className={`px-2 py-0.5 rounded font-bold transition ${permAssignedProjects.length === 0
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                      : "text-slate-500 hover:underline"
                      }`}
                  >
                    جميع المشاريع (غير مقيد)
                  </button>
                  {projects.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPermAssignedProjects(projects.map((p) => p.id))}
                      className="text-slate-500 hover:underline text-[11px]"
                    >
                      تحديد الكل
                    </button>
                  )}
                </div>
              </div>

              {projects.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30">
                  {projects.map((p, __idx0) => {
                    const checked = permAssignedProjects.includes(p.id);
                    return (
                      <label
                        key={p.id}
                        className={`p-2 rounded-lg border text-xs font-semibold flex items-center gap-2 cursor-pointer transition ${checked
                          ? "border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200"
                          : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-300"
                          }`}
                      >
                        <input id={`${formUid}-f58-${__idx0}`} name={`checkbox_field_58_${__idx0}`}
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setPermAssignedProjects((prev) => [...prev, p.id]);
                            } else {
                              setPermAssignedProjects((prev) => prev.filter((id) => id !== p.id));
                            }
                          }}
                          className="rounded border-slate-300 text-emerald-600 w-4 h-4"
                        />
                        <span className="font-bold truncate">{p.name}</span>
                        {p.code && <span className="text-[10px] font-mono text-slate-400">({p.code})</span>}
                      </label>
                    );
                  })}
                </div>
              ) : (
                <div className="text-xs text-slate-400 p-2">لا توجد مشاريع مسجلة حالياً</div>
              )}
            </div>

            {/* Account Status */}
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30 flex items-center justify-between">
              <div>
                <div className="font-bold text-xs text-slate-900 dark:text-slate-100">
                  حالة تفعيل الحساب (Account Activation)
                </div>
                <div className="text-[11px] text-slate-500">
                  تعطيل الحساب يمنع المستخدم من تسجيل الدخول فوراً
                </div>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                <input id={`${formUid}-f59`} name="checkbox_field_59"
                  type="checkbox"
                  checked={permIsActive}
                  onChange={(e) => setPermIsActive(e.target.checked)}
                  disabled={permDrawerUser.id === currentUser.id}
                  className="rounded border-slate-300 text-emerald-600 w-4 h-4"
                />
                <span className={permIsActive ? "text-emerald-700 font-extrabold" : "text-rose-600 font-extrabold"}>
                  {permIsActive ? "مفعّل (Active)" : "موقوف (Suspended)"}
                </span>
              </label>
            </div>

            {/* Footer Buttons */}
            <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setPermDrawerUser(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingPerms}
                className="px-5 py-2 rounded-xl accent-bg font-extrabold shadow-sm disabled:opacity-50 inline-flex items-center gap-2"
              >
                {savingPerms && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{savingPerms ? "جاري الحفظ..." : "حفظ التعديلات"}</span>
              </button>
            </div>
          </form>
        )}
      </SlideOverDrawer>

      {/* Admin Password Reset Modal */}
      {resetModalUser &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 no-print"
            onClick={(e) => {
              e.stopPropagation();
              setResetModalUser(null);
            }}
            role="dialog"
            aria-modal="true"
          >
            <div
              className="relative z-[80] card-surface rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-700 space-y-4 text-xs"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                      إعادة تعيين كلمة المرور
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      تعيين كلمة مرور جديدة للمستخدم من قبل الإدارة
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setResetModalUser(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Target User Info */}
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center gap-3">
                <SvgAvatar
                  char={resetModalUser.avatarChar}
                  avatarUrl={resetModalUser.avatarUrl}
                  color={resetModalUser.avatarColor}
                  size={36}
                  alt={resetModalUser.displayName || resetModalUser.name}
                />
                <div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {resetModalUser.displayName || resetModalUser.name}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono">
                    {resetModalUser.email} • {ROLE_DEFINITIONS[normalizeRole(resetModalUser.role)].labelAr}
                  </div>
                </div>
              </div>

              <form onSubmit={handleExecutePasswordReset} className="space-y-4">
                {resetErrorMsg && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-bold text-xs flex items-start gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{resetErrorMsg}</span>
                  </div>
                )}
                <div>
                  <label htmlFor={`${formUid}-f35`} className="block font-extrabold text-xs mb-1.5 text-slate-700 dark:text-slate-300">
                    كلمة المرور الجديدة (New Password):
                  </label>
                  <div className="flex items-center gap-2">
                    <input id={`${formUid}-f35`} name="text_field_35"
                      type="text"
                      value={resetNewPass}
                      onChange={(e) => {
                        setResetNewPass(e.target.value);
                        setResetErrorMsg(null);
                      }}
                      required
                      placeholder="أدخل كلمة مرور قوية..."
                      className="flex-1 rounded-xl border border-slate-300 dark:border-slate-600 bg-transparent px-3 py-2 font-mono text-xs font-bold"
                    />
                    <button
                      type="button"
                      onClick={copyPassword}
                      title="نسخ إلى الحافظة"
                      className="px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold inline-flex items-center gap-1 transition"
                    >
                      {resetCopied ? (
                        <Check className="w-4 h-4 text-emerald-600" />
                      ) : (
                        <Copy className="w-4 h-4 text-slate-500" />
                      )}
                      <span>{resetCopied ? "تم النسخ" : "نسخ"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setResetNewPass(generateRandomPass())}
                      title="توليد كلمة مرور عشوائية"
                      className="px-2.5 py-2 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 font-bold inline-flex items-center gap-1 transition"
                    >
                      <RefreshCw className="w-4 h-4" />
                      <span>توليد</span>
                    </button>
                  </div>
                </div>

                {/* Force Password Change Checkbox */}
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-200 dark:border-amber-800/40 bg-amber-50/60 dark:bg-amber-950/20 cursor-pointer">
                  <input id={`${formUid}-f60`} name="checkbox_field_60"
                    type="checkbox"
                    checked={resetMustChange}
                    onChange={(e) => setResetMustChange(e.target.checked)}
                    className="rounded border-amber-400 text-amber-600 w-4 h-4 mt-0.5"
                  />
                  <div>
                    <div className="font-extrabold text-xs text-amber-900 dark:text-amber-200">
                      إلزام المستخدم بتغيير كلمة المرور فور تسجيل الدخول القادم
                    </div>
                    <div className="text-[10px] text-amber-700 dark:text-amber-400 mt-0.5">
                      يُنصح بإبقائها مفعلة لتأكيد خصوصية الحساب عند تسليم كلمة المرور المؤقتة
                    </div>
                  </div>
                </label>

                {/* Modal Actions */}
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setResetModalUser(null)}
                    className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                  >
                    إلغاء
                  </button>
                  <button
                    type="submit"
                    disabled={resettingPass || !resetNewPass.trim()}
                    className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold shadow-sm disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    {resettingPass && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>{resettingPass ? "جاري التعيين..." : "تأكيد التعيين"}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body
        )}

    </>
  );
}
