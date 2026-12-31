"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import { useProcessing } from "@/components/processing/ProcessingOverlayProvider";
import { consoleBtnGhost, consoleCard, consoleInput, consoleLabel, isoToLocal } from "./consoleUi";

interface CrossTenantUser {
  id: string;
  tenantSlug: string;
  tenantName: string;
  username: string;
  displayName: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  lastLoginAt: string | null;
  signInBlocked: boolean;
  sessionRevokedAt: string | null;
  boundDevices: Array<{ deviceId: string }>;
}

type UserAction = "revoke_access" | "reactivate" | "reset_password";

/** Cross-tenant user & session governance (revoke access / reactivate / password reset). */
export function UsersSessionsSection({ isAr, onToast }: { isAr: boolean; onToast: (m: string) => void }) {
  const uid = useId();
  const processing = useProcessing();
  const [users, setUsers] = useState<CrossTenantUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [tenantFilter, setTenantFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [tempPassword, setTempPassword] = useState<{ who: string; value: string } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{ user: CrossTenantUser; action: UserAction; label: string } | null>(null);
  const [confirmReason, setConfirmReason] = useState("");

  const load = useCallback(async (tenantSlugOverride?: string) => {
    const activeSlug = tenantSlugOverride ?? tenantFilter;
    const qs = activeSlug && activeSlug !== "all" ? `?tenant=${encodeURIComponent(activeSlug)}` : "";
    const res = await safeFetchJson<{ users?: CrossTenantUser[]; failedTenants?: string[] }>(`/api/control-panel/users${qs}`, {
      cache: "no-store",
      credentials: "include",
    });
    if (res.ok && res.data) {
      setUsers(res.data.users || []);
      setFailed(res.data.failedTenants || []);
    }
    setLoading(false);
  }, [tenantFilter]);

  useEffect(() => {
    let cancelled = false;
    void safeFetchJson<{ users?: CrossTenantUser[]; failedTenants?: string[] }>("/api/control-panel/users", {
      cache: "no-store",
      credentials: "include",
    }).then((res) => {
      if (cancelled) return;
      if (res.ok && res.data) {
        setUsers(res.data.users || []);
        setFailed(res.data.failedTenants || []);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  function act(u: CrossTenantUser, action: UserAction) {
    const label =
      action === "revoke_access"
        ? isAr ? "إلغاء الوصول وإنهاء الجلسات" : "revoke access and end sessions"
        : action === "reactivate"
          ? isAr ? "إعادة التفعيل" : "reactivate"
          : isAr ? "إعادة تعيين كلمة المرور" : "reset the password";
    setConfirmReason("");
    setConfirmModal({ user: u, action, label });
  }

  async function submitConfirmedAction() {
    if (!confirmModal) return;
    const reason = confirmReason.trim();
    if (reason.length < 5) {
      onToast(isAr ? "السبب مطلوب (5 أحرف على الأقل)" : "A reason of at least 5 characters is required");
      return;
    }
    const { user: u, action } = confirmModal;
    const key = `${u.tenantSlug}:${u.id}:${action}`;
    setBusyKey(key);
    const endOverlay = processing.begin({ ar: "جارٍ تنفيذ إجراء المستخدم…", en: "Applying user action…" });
    const res = await safeFetchJson<{ error?: string; temporaryPassword?: string }>(
      `/api/control-panel/tenants/${encodeURIComponent(u.tenantSlug)}/users/${encodeURIComponent(u.id)}`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason }),
      }
    );
    endOverlay();
    setBusyKey(null);
    if (!res.ok) {
      onToast(res.data?.error || (isAr ? "تعذر تنفيذ الإجراء" : "Action failed"));
      return;
    }
    setConfirmModal(null);
    setConfirmReason("");
    if (res.data?.temporaryPassword) setTempPassword({ who: u.email || u.username, value: res.data.temporaryPassword });
    onToast(isAr ? "✅ تم تنفيذ الإجراء وتسجيله في سجل التدقيق" : "✅ Action applied and audited");
    await load();
  }

  const tenants = useMemo(() => Array.from(new Set(users.map((u) => u.tenantSlug))).sort(), [users]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return users.filter((u) => {
      if (tenantFilter !== "all" && u.tenantSlug !== tenantFilter) return false;
      const blocked = !u.active || u.signInBlocked;
      if (statusFilter === "active" && blocked) return false;
      if (statusFilter === "blocked" && !blocked) return false;
      if (!needle) return true;
      return [u.email, u.username, u.displayName, u.name, u.tenantSlug].some((v) => (v || "").toLowerCase().includes(needle));
    });
  }, [users, q, tenantFilter, statusFilter]);

  return (
    <section aria-labelledby={`${uid}-t`} className="space-y-4" data-testid="console-users-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${uid}-t`} className="font-black text-base">{isAr ? "المستخدمون والجلسات عبر المنشآت" : "Cross-tenant users & sessions"}</h2>
        <button type="button" className={consoleBtnGhost} onClick={() => { setLoading(true); void load(); }} aria-label={isAr ? "تحديث القائمة" : "Refresh list"}>
          <RefreshCw className="w-4 h-4" aria-hidden="true" />
          {isAr ? "تحديث" : "Refresh"}
        </button>
      </div>

      <div className={`${consoleCard} grid grid-cols-1 sm:grid-cols-3 gap-3`}>
        <div>
          <label htmlFor={`${uid}-q`} className={consoleLabel}>{isAr ? "بحث" : "Search"}</label>
          <input id={`${uid}-q`} name="userSearch" className={consoleInput} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div>
          <label htmlFor={`${uid}-tenant`} className={consoleLabel}>{isAr ? "المنشأة" : "Workspace"}</label>
          <select id={`${uid}-tenant`} name="tenantFilter" className={consoleInput} value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}>
            <option value="all">{isAr ? "الكل" : "All"}</option>
            {tenants.map((t) => (<option key={t} value={t}>{t}</option>))}
          </select>
        </div>
        <div>
          <label htmlFor={`${uid}-status`} className={consoleLabel}>{isAr ? "الحالة" : "Status"}</label>
          <select id={`${uid}-status`} name="statusFilter" className={consoleInput} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">{isAr ? "الكل" : "All"}</option>
            <option value="active">{isAr ? "نشط" : "Active"}</option>
            <option value="blocked">{isAr ? "موقوف" : "Blocked"}</option>
          </select>
        </div>
      </div>

      {tempPassword && (
        <div role="status" className="rounded-xl border border-amber-500 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-slate-900 dark:text-slate-50">
          {isAr ? "كلمة مرور مؤقتة لـ" : "Temporary password for"} <bdi dir="ltr" className="font-mono">{tempPassword.who}</bdi>:{" "}
          <bdi dir="ltr" className="font-mono font-black">{tempPassword.value}</bdi>{" "}
          <button type="button" className="underline font-bold" onClick={() => setTempPassword(null)} aria-label={isAr ? "إخفاء كلمة المرور المؤقتة" : "Hide temporary password"}>
            {isAr ? "إخفاء" : "Hide"}
          </button>
        </div>
      )}
      {failed.length > 0 && (
        <p className="text-xs text-amber-800 dark:text-amber-300">
          {isAr ? "تعذر تحميل مستخدمي: " : "Could not load users for: "}<bdi dir="ltr">{failed.join(", ")}</bdi>
        </p>
      )}

      <div className={`${consoleCard} overflow-x-auto p-0`}>
        {loading ? (
          <div className="p-6 flex items-center gap-2 text-xs" role="status"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />{isAr ? "جارٍ التحميل…" : "Loading…"}</div>
        ) : (
          <table className="w-full text-xs">
            <thead className="bg-slate-100 dark:bg-slate-800">
              <tr>
                {[isAr ? "المستخدم" : "User", isAr ? "المنشأة" : "Workspace", isAr ? "الدور" : "Role", isAr ? "آخر دخول" : "Last sign-in", isAr ? "الحالة" : "Status", isAr ? "إجراءات" : "Actions"].map((h) => (
                  <th key={h} scope="col" className="p-2.5 text-start font-black">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((u) => {
                const blocked = !u.active || u.signInBlocked;
                return (
                  <tr key={`${u.tenantSlug}:${u.id}`} className="border-t border-slate-200 dark:border-slate-800">
                    <td className="p-2.5">
                      <div className="font-bold">{u.displayName || u.name || u.username}</div>
                      <bdi dir="ltr" className="text-slate-500 dark:text-slate-400">{u.email}</bdi>
                    </td>
                    <td className="p-2.5"><bdi dir="ltr" className="font-mono">{u.tenantSlug}</bdi></td>
                    <td className="p-2.5">{u.role}</td>
                    <td className="p-2.5"><bdi dir="ltr">{isoToLocal(u.lastLoginAt)}</bdi></td>
                    <td className="p-2.5">
                      <span className={`rounded-full px-2 py-0.5 font-bold ${blocked ? "bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200" : "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"}`}>
                        {blocked ? (isAr ? "موقوف" : "Blocked") : isAr ? "نشط" : "Active"}
                      </span>
                    </td>
                    <td className="p-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {blocked ? (
                          <button type="button" className={consoleBtnGhost} disabled={busyKey !== null} aria-label={`${isAr ? "إعادة تفعيل" : "Reactivate"} ${u.email}`} onClick={() => void act(u, "reactivate")}>
                            {isAr ? "إعادة تفعيل" : "Reactivate"}
                          </button>
                        ) : (
                          <button type="button" className={consoleBtnGhost} disabled={busyKey !== null} aria-label={`${isAr ? "إنهاء الجلسات" : "Revoke sessions"} ${u.email}`} onClick={() => void act(u, "revoke_access")}>
                            {isAr ? "إنهاء الجلسات" : "Revoke sessions"}
                          </button>
                        )}
                        <button type="button" className={consoleBtnGhost} disabled={busyKey !== null} aria-label={`${isAr ? "إعادة تعيين كلمة المرور" : "Reset password"} ${u.email}`} onClick={() => void act(u, "reset_password")}>
                          {isAr ? "إعادة تعيين كلمة المرور" : "Reset password"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={6} className="p-4 text-slate-500">{isAr ? "لا يوجد مستخدمون مطابقون" : "No matching users"}</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      {confirmModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          data-testid="users-session-confirm-modal"
        >
          <div className="max-w-md w-full rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl text-xs">
            <h3 className="font-black text-sm">
              {isAr ? `تأكيد: ${confirmModal.label}` : `Confirm: ${confirmModal.label}`}
            </h3>
            <p className="text-slate-600 dark:text-slate-300">
              <bdi dir="ltr" className="font-mono font-bold">{confirmModal.user.email || confirmModal.user.username}</bdi>
              {" — "}
              <bdi dir="ltr" className="font-mono">{confirmModal.user.tenantSlug}</bdi>
            </p>
            <div>
              <label htmlFor={`${uid}-audit-reason`} className={consoleLabel}>
                {isAr ? "سبب الإجراء (مطلوب للتدقيق — 5 أحرف على الأقل)" : "Audit justification (min 5 characters)"}
              </label>
              <textarea
                id={`${uid}-audit-reason`}
                rows={3}
                value={confirmReason}
                onChange={(e) => setConfirmReason(e.target.value)}
                placeholder={isAr ? "اكتب سبب الإجراء بوضوح..." : "Enter clear audit reason..."}
                className={consoleInput}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={consoleBtnGhost}
                disabled={busyKey !== null}
                onClick={() => setConfirmModal(null)}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={busyKey !== null || confirmReason.trim().length < 5}
                onClick={() => void submitConfirmedAction()}
                className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-black text-xs disabled:opacity-50"
              >
                {busyKey !== null ? (isAr ? "جارٍ التنفيذ..." : "Applying...") : isAr ? "تأكيد وتنفيذ" : "Confirm & Apply"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
