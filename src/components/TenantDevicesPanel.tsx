"use client";

import { useId, useCallback, useEffect, useState } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import {
  AlertTriangle,
  Ban,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  Laptop,
  Lock,
  Monitor,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Trash2,
  XCircle,
} from "lucide-react";
import { safeFetchJson, sanitizeHeaderValue } from "@/lib/apiClient";
import {
  parseBoundHwids,
  type SeatDeviceRequestSummary,
  type SeatPlatform,
  type SeatUsage,
} from "@/lib/licensing";
import type { UasTenantDevice, UasUser } from "@/types/uas";

interface TenantDevicesPanelProps {
  lang: "ar" | "en";
  currentUser: UasUser;
  readOnly?: boolean;
  onToast: (msg: string) => void;
}

interface DevicesApiResponse {
  success?: boolean;
  devices?: UasTenantDevice[];
  seatRequests?: SeatDeviceRequestSummary[];
  latestCursor?: number;
  activeTenantSlug?: string;
  activeTenantName?: string;
  workspaceLicenseKey?: string | null;
  error?: string;
}

interface SeatsApiResponse {
  success?: boolean;
  seat_managed?: boolean;
  can_manage?: boolean;
  usage?: SeatUsage;
  my_requests?: SeatDeviceRequestSummary[];
  error?: string;
}

function formatPlatformBadge(platform: string, appVersion?: string, osVersion?: string): string {
  const norm = String(platform || "web").trim().toLowerCase();
  if (norm === "kiosk") {
    let isGoodsReg = String(appVersion || "").toLowerCase().includes("goods-reg");
    if (!isGoodsReg && osVersion) {
      try {
        const parsed = JSON.parse(osVersion) as { screenMode?: string };
        if (parsed?.screenMode === "GOODS_REGISTRATION_SCREEN") isGoodsReg = true;
      } catch {
        // ignore non-json osVersion
      }
    }
    return isGoodsReg ? "Goods Reg Screen" : "Kiosk Gate";
  }
  const label =
    norm === "android"
      ? "Android APK"
      : norm === "windows"
        ? "Windows EXE"
        : norm === "ios"
          ? "iOS"
          : "Web";
  return appVersion ? `${label} • v${appVersion}` : label;
}

function formatIsoShort(iso?: string | null): string {
  if (!iso) return "—";
  return iso.slice(0, 19).replace("T", " ");
}

export function TenantDevicesPanel({
  lang,
  currentUser,
  readOnly = false,
  onToast,
}: TenantDevicesPanelProps) {
  const formUid = useId();
  const isAr = lang === "ar";
  const [devices, setDevices] = useState<UasTenantDevice[]>([]);
  const [seatUsage, setSeatUsage] = useState<SeatUsage | null>(null);
  const [myRequests, setMyRequests] = useState<SeatDeviceRequestSummary[]>([]);
  const [canManageSeats, setCanManageSeats] = useState(false);
  const [latestCursor, setLatestCursor] = useState(0);
  const [workspaceSlug, setWorkspaceSlug] = useState<string>("");
  const [workspaceName, setWorkspaceName] = useState<string>("");
  const [workspaceLicenseKey, setWorkspaceLicenseKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const { confirmAction, confirmDialog } = useConfirmAction(isAr ? "rtl" : "ltr");

  const applyDevicesPayload = useCallback((data?: DevicesApiResponse | null) => {
    if (!data?.devices) return;
    setDevices(data.devices);
    setLatestCursor(data.latestCursor ?? 0);
    if (data.activeTenantSlug) setWorkspaceSlug(data.activeTenantSlug);
    if (data.activeTenantName) setWorkspaceName(data.activeTenantName);
    if (data.workspaceLicenseKey !== undefined) {
      setWorkspaceLicenseKey(data.workspaceLicenseKey ?? null);
    }
  }, []);

  const applySeatsPayload = useCallback((data?: SeatsApiResponse | null) => {
    if (!data?.success) return;
    setCanManageSeats(Boolean(data.can_manage));
    if (data.usage) setSeatUsage(data.usage);
    if (Array.isArray(data.my_requests)) setMyRequests(data.my_requests);
  }, []);

  const fetchSeatsRequest = useCallback(() => {
    const emailQuery = currentUser.email
      ? `?userEmail=${encodeURIComponent(currentUser.email)}`
      : "";
    return safeFetchJson<SeatsApiResponse>(`/api/licensing/seats${emailQuery}`, {
      cache: "no-store",
      headers: {
        "x-uas-user-id": currentUser.id,
        "x-uas-role": String(currentUser.role),
      },
    });
  }, [currentUser.email, currentUser.id, currentUser.role]);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    try {
      const [devRes, seatRes] = await Promise.all([
        safeFetchJson<DevicesApiResponse>("/api/devices", { cache: "no-store" }),
        fetchSeatsRequest(),
      ]);
      if (devRes.ok && devRes.data?.devices) {
        applyDevicesPayload(devRes.data);
      }
      if (seatRes.ok && seatRes.data) {
        applySeatsPayload(seatRes.data);
      }
    } finally {
      setLoading(false);
    }
  }, [applyDevicesPayload, applySeatsPayload, fetchSeatsRequest]);

  useEffect(() => {
    let active = true;
    Promise.all([
      safeFetchJson<DevicesApiResponse>("/api/devices", { cache: "no-store" }),
      fetchSeatsRequest(),
    ])
      .then(([devRes, seatRes]) => {
        if (!active) return;
        if (devRes.ok && devRes.data?.devices) {
          applyDevicesPayload(devRes.data);
        }
        if (seatRes.ok && seatRes.data) {
          applySeatsPayload(seatRes.data);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyDevicesPayload, applySeatsPayload, fetchSeatsRequest]);

  async function handleCopyKey(value: string) {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      onToast(isAr ? `تم نسخ مفتاح التفعيل: ${value}` : `Activation key copied: ${value}`);
    } catch {
      onToast(value);
    }
  }

  async function runGovernanceAction(
    device: UasTenantDevice,
    action: "APPROVE" | "REJECT" | "SUSPEND" | "REVOKE" | "TRIGGER_SYNC" | "FORCE_RESYNC" | "SET_SYNC_POLICY",
    extra?: Record<string, unknown>
  ) {
    if (readOnly) return;
    if ((action === "REVOKE" || action === "REJECT") && typeof window !== "undefined") {
      const ok = await confirmAction({
        title:
          action === "REJECT"
            ? isAr
              ? "رفض طلب تفعيل الجهاز"
              : "Reject device request"
            : isAr
              ? "إلغاء صلاحية الجهاز"
              : "Revoke device access",
        description:
          action === "REJECT"
            ? isAr
              ? `هل تريد رفض طلب تفعيل الجهاز "${device.deviceLabel || device.deviceId}"؟`
              : `Reject device activation request for "${device.deviceLabel || device.deviceId}"?`
            : isAr
              ? `هل تريد إلغاء صلاحية الجهاز "${device.deviceLabel || device.deviceId}" نهائياً ومسح بيانات الجلسة وتحرير مقعد الترخيص؟`
              : `Revoke device "${device.deviceLabel || device.deviceId}", wipe its session credentials, and release its license seat?`,
        confirmLabel: action === "REJECT" ? (isAr ? "رفض الطلب" : "Reject") : isAr ? "إلغاء الصلاحية" : "Revoke",
        cancelLabel: isAr ? "إلغاء" : "Cancel",
        tone: "danger",
      });
      if (!ok) return;
    }

    setBusyDeviceId(device.deviceId);
    try {
      const res = await safeFetchJson<{ success?: boolean; device?: UasTenantDevice; error?: string }>(
        `/api/devices/${encodeURIComponent(device.deviceId)}`,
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
            ...extra,
            actor: {
              userId: currentUser.id,
              userDisplay: `${currentUser.name} (${currentUser.role})`,
              userRole: currentUser.role,
            },
          }),
        }
      );
      if (!res.ok || !res.data?.success) {
        onToast(res.data?.error || (isAr ? "تعذر تنفيذ إجراء الجهاز" : "Device action failed"));
        return;
      }
      onToast(
        isAr ? `✅ تم تنفيذ الإجراء (${action}) بنجاح` : `✅ Device action (${action}) applied`
      );
      await loadDevices();
    } finally {
      setBusyDeviceId(null);
    }
  }

  async function runSeatReviewAction(params: {
    action: "APPROVE" | "REJECT" | "REVOKE";
    userEmail: string;
    platform: SeatPlatform;
    deviceId: string;
    deviceName?: string;
  }) {
    if (readOnly) return;
    if (params.action === "REVOKE" && typeof window !== "undefined") {
      const ok = await confirmAction({
        title: isAr ? "إلغاء صلاحية جهاز المستخدم" : "Revoke user device",
        description: isAr
          ? `هل تريد إلغاء صلاحية الجهاز (${params.deviceId}) للمستخدم ${params.userEmail}؟`
          : `Revoke device ${params.deviceId} for ${params.userEmail}?`,
        confirmLabel: isAr ? "إلغاء الصلاحية" : "Revoke",
        cancelLabel: isAr ? "إلغاء" : "Cancel",
        tone: "danger",
      });
      if (!ok) return;
    }

    const busyKey = `seat:${params.userEmail}:${params.platform}:${params.deviceId}`;
    setBusyDeviceId(busyKey);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string; usage?: SeatUsage }>(
        "/api/licensing/seats/review",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-uas-user-id": currentUser.id,
            "x-uas-role": String(currentUser.role),
            "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
          },
          body: JSON.stringify({
            action: params.action,
            userEmail: params.userEmail,
            platform: params.platform,
            deviceId: params.deviceId,
            deviceName: params.deviceName,
            actor: {
              userId: currentUser.id,
              userDisplay: `${currentUser.name} (${currentUser.role})`,
              userRole: currentUser.role,
            },
          }),
        }
      );
      if (!res.ok || !res.data?.success) {
        onToast(res.data?.error || (isAr ? "تعذر تنفيذ مراجعة الجهاز" : "Device review action failed"));
        return;
      }
      onToast(
        params.action === "APPROVE"
          ? isAr
            ? `✅ تم اعتماد وتفعيل الجهاز (${params.deviceId})`
            : `✅ Approved & bound device (${params.deviceId})`
          : params.action === "REJECT"
            ? isAr
              ? `⛔ تم رفض طلب الجهاز (${params.deviceId})`
              : `⛔ Rejected device request (${params.deviceId})`
            : isAr
              ? `🔒 تم إلغاء ربط الجهاز (${params.deviceId})`
              : `🔒 Revoked device (${params.deviceId})`
      );
      await loadDevices();
    } finally {
      setBusyDeviceId(null);
    }
  }

  async function handleDeleteDevice(device: UasTenantDevice) {
    if (readOnly) return;
    if (typeof window !== "undefined") {
      const ok = await confirmAction({
        title: isAr ? "حذف سجل الجهاز نهائياً" : "Delete device record",
        description: isAr
          ? `هل تريد حذف سجل الجهاز "${device.deviceLabel || device.deviceId}" نهائياً وتحرير مقعد الترخيص المرتبط به؟`
          : `Delete device "${device.deviceLabel || device.deviceId}" permanently and release its bound license seat?`,
        confirmLabel: isAr ? "حذف نهائي" : "Delete",
        cancelLabel: isAr ? "إلغاء" : "Cancel",
        tone: "danger",
      });
      if (!ok) return;
    }

    setBusyDeviceId(device.deviceId);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string }>(
        `/api/devices/${encodeURIComponent(device.deviceId)}`,
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            "x-uas-user-id": currentUser.id,
            "x-uas-role": String(currentUser.role),
            "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
          },
          body: JSON.stringify({
            actor: {
              userId: currentUser.id,
              userDisplay: `${currentUser.name} (${currentUser.role})`,
              userRole: currentUser.role,
            },
          }),
        }
      );
      if (res.ok && res.data?.success) {
        onToast(isAr ? "تم إزالة سجل الجهاز وتحرير المقعد" : "Device record deleted and seat released");
        await loadDevices();
      } else {
        onToast(res.data?.error || (isAr ? "تعذر حذف الجهاز" : "Failed to delete device"));
      }
    } finally {
      setBusyDeviceId(null);
    }
  }

  function renderPlatformIcon(platform: string) {
    const p = String(platform || "").toLowerCase();
    if (p === "android") return <Smartphone className="w-4 h-4 text-emerald-600" />;
    if (p === "ios") return <Smartphone className="w-4 h-4 text-violet-600" />;
    if (p === "windows") return <Monitor className="w-4 h-4 text-indigo-600" />;
    return <Laptop className="w-4 h-4 text-sky-600" />;
  }

  const pendingSeatRequests = seatUsage?.pendingRequests ?? [];
  const allSeatRequests = seatUsage?.deviceRequests ?? [];
  const seatUsers = seatUsage?.users ?? [];
  const showAdminSeatControls = !readOnly && canManageSeats;

  return (
    <div className="space-y-4 text-xs w-full max-w-full overflow-x-hidden">
      <div className="card-surface rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="font-black text-sm flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="break-words">
              {isAr
                ? "لوحة التحكم بأجهزة المنشأة وحوكمة المزامنة (Workspace Devices & Approval Queue)"
                : "Workspace Devices Control Plane & 2nd+ Device Approval Queue"}
            </span>
          </h3>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
            <span>
              {isAr
                ? `إجمالي الأجهزة المسجلة: ${devices.length} • أحدث مؤشر للخادم: #${latestCursor}`
                : `Registered Devices: ${devices.length} • Latest Server Cursor: #${latestCursor}`}
            </span>
            {pendingSeatRequests.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 font-black">
                <Clock className="w-3 h-3 shrink-0" />
                <span>
                  {isAr
                    ? `${pendingSeatRequests.length} طلب بانتظار الاعتماد`
                    : `${pendingSeatRequests.length} Pending Approval`}
                </span>
              </span>
            )}
            {workspaceSlug && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-bold">
                <Building2 className="w-3 h-3 shrink-0" />
                <span>{workspaceName ? `${workspaceName} (${workspaceSlug})` : workspaceSlug}</span>
              </span>
            )}
            {workspaceLicenseKey && (
              <button
                type="button"
                onClick={() => void handleCopyKey(workspaceLicenseKey)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 font-mono font-bold hover:bg-amber-500/20"
                title={isAr ? "نسخ مفتاح ترخيص المنشأة" : "Copy workspace license key"}
              >
                <KeyRound className="w-3 h-3 shrink-0" />
                <span>{workspaceLicenseKey}</span>
                <Copy className="w-2.5 h-2.5 shrink-0 opacity-70" />
              </button>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadDevices()}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{isAr ? "تحديث الأجهزة" : "Refresh Devices"}</span>
        </button>
      </div>

      {/* Standard-user feedback banner for their own 2nd+ device approval requests */}
      {!showAdminSeatControls && myRequests.length > 0 && (
        <div
          data-testid="standard-user-device-requests"
          className="card-surface rounded-2xl p-4 border border-amber-300 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/25 space-y-2.5"
        >
          <div className="font-black text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <Clock className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              {isAr
                ? "حالة طلبات أجهزتك الإضافية (Device Approval Status)"
                : "Your Additional Device Approval Requests"}
            </span>
          </div>
          <div className="space-y-2">
            {myRequests.map((req) => (
              <div
                key={`${req.platform}:${req.hwid}`}
                className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/50 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="font-bold flex items-center gap-2 flex-wrap">
                    <span>{req.deviceName || req.hwid}</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-slate-100 dark:bg-slate-800">
                      {req.platform}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black ${req.status === "PENDING_APPROVAL"
                        ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                        : req.status === "APPROVED"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                        }`}
                    >
                      {req.status === "PENDING_APPROVAL"
                        ? isAr
                          ? "بانتظار موافقة مدير المنشأة (PENDING_APPROVAL)"
                          : "PENDING_APPROVAL"
                        : req.status}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 break-all">
                    HWID: {req.hwid} • Requested: {formatIsoShort(req.requestedAt)}
                    {req.reviewedBy ? ` • Reviewed by: ${req.reviewedBy}` : ""}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tenant Admin 2nd+ Device Approval Queue & Seat Management */}
      {showAdminSeatControls && (pendingSeatRequests.length > 0 || allSeatRequests.length > 0 || seatUsers.length > 0) && (
        <div
          data-testid="seat-approval-queue-panel"
          className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700/80 space-y-4"
        >
          {pendingSeatRequests.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-black text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    {isAr
                      ? `طابور اعتماد الأجهزة الإضافية (${pendingSeatRequests.length} PENDING_APPROVAL)`
                      : `2nd+ Device Approval Queue (${pendingSeatRequests.length} PENDING_APPROVAL)`}
                  </span>
                </h4>
              </div>
              <div className="grid grid-cols-1 gap-2.5">
                {pendingSeatRequests.map((req) => {
                  const busyKey = `seat:${req.userEmail}:${req.platform}:${req.hwid}`;
                  const isBusy = busyDeviceId === busyKey;
                  return (
                    <div
                      key={`${req.userEmail}:${req.platform}:${req.hwid}`}
                      data-testid={`pending-seat-request-${req.hwid}`}
                      className="p-3 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50/60 dark:bg-amber-950/20 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-black text-xs">{req.deviceName || req.hwid}</span>
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-black">
                            {req.status}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-mono text-[10px] font-bold">
                            {req.platform}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 font-mono flex flex-wrap gap-x-3 gap-y-0.5 break-all">
                          <span>User: {req.userEmail}</span>
                          <span>HWID: {req.hwid}</span>
                          <span>Client: {req.clientSummary}</span>
                          <span>Requested: {formatIsoShort(req.requestedAt)}</span>
                          <span>Last Seen: {formatIsoShort(req.lastSeenAt)}</span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          data-testid={`approve-seat-btn-${req.hwid}`}
                          onClick={() =>
                            void runSeatReviewAction({
                              action: "APPROVE",
                              userEmail: req.userEmail,
                              platform: req.platform,
                              deviceId: req.hwid,
                              deviceName: req.deviceName,
                            })
                          }
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{isAr ? "اعتماد وتفعيل" : "Approve"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          data-testid={`reject-seat-btn-${req.hwid}`}
                          onClick={() =>
                            void runSeatReviewAction({
                              action: "REJECT",
                              userEmail: req.userEmail,
                              platform: req.platform,
                              deviceId: req.hwid,
                              deviceName: req.deviceName,
                            })
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{isAr ? "رفض الطلب" : "Reject"}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {seatUsers.length > 0 && (
            <div className="space-y-2">
              <div className="font-extrabold text-xs text-slate-700 dark:text-slate-200">
                {isAr
                  ? `الأجهزة المربوطة حسب المستخدم (${seatUsage?.usedUsers ?? seatUsers.length}/${seatUsage?.maxUsers ?? 7})`
                  : `Bound License Devices by User (${seatUsage?.usedUsers ?? seatUsers.length}/${seatUsage?.maxUsers ?? 7})`}
              </div>
              <div className="grid grid-cols-1 gap-2">
                {seatUsers.map((u) => {
                  const slots: Array<{ platform: SeatPlatform; hwids: string[]; deviceName: string }> = [];
                  if (u.windows) {
                    slots.push({
                      platform: "windows",
                      hwids: parseBoundHwids(u.windows.hwid),
                      deviceName: u.windows.deviceName,
                    });
                  }
                  if (u.android) {
                    slots.push({
                      platform: "android",
                      hwids: parseBoundHwids(u.android.hwid),
                      deviceName: u.android.deviceName,
                    });
                  }
                  return (
                    <div
                      key={u.userEmail}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2"
                    >
                      <div className="font-mono font-bold text-slate-800 dark:text-slate-100">
                        {u.userEmail}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {slots.map((slot) =>
                          slot.hwids.map((hwid) => {
                            const busyKey = `seat:${u.userEmail}:${slot.platform}:${hwid}`;
                            const isBusy = busyDeviceId === busyKey;
                            return (
                              <div
                                key={`${slot.platform}:${hwid}`}
                                className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px]"
                              >
                                {renderPlatformIcon(slot.platform)}
                                <span>
                                  {slot.platform}: {hwid.slice(0, 16)}
                                </span>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  data-testid={`revoke-seat-btn-${hwid}`}
                                  onClick={() =>
                                    void runSeatReviewAction({
                                      action: "REVOKE",
                                      userEmail: u.userEmail,
                                      platform: slot.platform,
                                      deviceId: hwid,
                                      deviceName: slot.deviceName,
                                    })
                                  }
                                  className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 font-sans font-bold text-[10px]"
                                >
                                  {isAr ? "إلغاء" : "Revoke"}
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {allSeatRequests.some((r) => r.status !== "PENDING_APPROVAL") && (
            <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="font-bold text-[11px] text-slate-500">
                {isAr ? "سجل مراجعات الأجهزة الأخيرة:" : "Recent Device Review Decisions:"}
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                {allSeatRequests
                  .filter((r) => r.status !== "PENDING_APPROVAL")
                  .slice(0, 6)
                  .map((r) => (
                    <div
                      key={`hist:${r.userEmail}:${r.platform}:${r.hwid}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900/50 text-[11px] font-mono"
                    >
                      <span className="truncate">
                        {r.userEmail} • {r.platform} • {r.hwid} •{" "}
                        <strong>{r.status}</strong>
                        {r.reviewedBy ? ` (${r.reviewedBy} @ ${formatIsoShort(r.reviewedAt)})` : ""}
                      </span>
                      <div className="flex items-center gap-1.5 font-sans">
                        {r.status !== "APPROVED" && (
                          <button
                            type="button"
                            disabled={busyDeviceId === `seat:${r.userEmail}:${r.platform}:${r.hwid}`}
                            onClick={() =>
                              void runSeatReviewAction({
                                action: "APPROVE",
                                userEmail: r.userEmail,
                                platform: r.platform,
                                deviceId: r.hwid,
                                deviceName: r.deviceName,
                              })
                            }
                            className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 font-bold text-[10px]"
                          >
                            {isAr ? "إعادة اعتماد" : "Approve"}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {devices.length === 0 ? (
        <div className="card-surface rounded-2xl p-8 text-center text-slate-500">
          {loading
            ? isAr
              ? "جاري تحميل قائمة الأجهزة..."
              : "Loading devices..."
            : isAr
              ? "لا توجد أجهزة مسجلة لهذه المنشأة بعد — سيتم تسجيل الأجهزة تلقائياً عند الاتصال أو المزامنة."
              : "No devices registered for this workspace yet."}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {devices.map((dev, __idx0) => {
            const isBusy = busyDeviceId === dev.deviceId;
            const statusClass =
              dev.status === "ACTIVE"
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : dev.status === "PENDING_APPROVAL" || dev.status === "SUSPENDED"
                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  : "bg-rose-500/15 text-rose-700 dark:text-rose-300";
            const rawKey = dev.activationKey || dev.licenseKey || null;
            const displayKey = dev.maskedActivationKey || rawKey;
            const effectiveSyncPolicy =
              (dev.syncPolicy || dev.syncMode) === "MANUAL" ? "MANUAL" : "AUTO";
            const queueVal = dev.queueCount ?? dev.pendingQueueCount;
            const lagVal = dev.syncLag ?? Math.max(0, latestCursor - dev.lastCursor);

            return (
              <div
                key={dev.deviceId}
                className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700/80 space-y-3 min-w-0 overflow-hidden"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 min-w-0">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                      {renderPlatformIcon(dev.clientPlatform || dev.platform)}
                    </div>
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="font-black text-sm break-words">
                          {dev.deviceLabel || dev.deviceId}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${statusClass}`}>
                          {dev.status}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-mono text-[10px] font-bold">
                          {formatPlatformBadge(dev.clientPlatform || dev.platform, dev.appVersion, dev.osVersion)}
                        </span>
                        <span
                          data-testid={`device-tenant-badge-${dev.deviceId}`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold"
                        >
                          <Building2 className="w-3 h-3 shrink-0" />
                          <span>{dev.tenantName ? `${dev.tenantName} (${dev.tenantSlug})` : dev.tenantSlug}</span>
                        </span>
                        {rawKey && (
                          <button
                            type="button"
                            data-testid={`device-key-badge-${dev.deviceId}`}
                            onClick={() => void handleCopyKey(rawKey)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 font-mono text-[10px] font-bold"
                            title={isAr ? `نسخ المفتاح الكامل: ${rawKey}` : `Copy full key: ${rawKey}`}
                          >
                            <KeyRound className="w-3 h-3 shrink-0" />
                            <span>{displayKey}</span>
                            <Copy className="w-2.5 h-2.5 shrink-0 opacity-75" />
                          </button>
                        )}
                        {dev.seatBound && (
                          <span className="px-2 py-0.5 rounded-full bg-teal-500/15 text-teal-700 dark:text-teal-300 text-[10px] font-bold">
                            {isAr ? "مقعد نشط" : "Seat Bound"}
                          </span>
                        )}
                        {(dev.tenantMismatch || dev.keyMismatch) && (
                          <span
                            data-testid={`device-mismatch-badge-${dev.deviceId}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10px] font-black"
                          >
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>
                              {dev.tenantMismatch
                                ? isAr
                                  ? "عدم تطابق المنشأة"
                                  : "Workspace Mismatch"
                                : isAr
                                  ? "مفتاح ترخيص غير مطابق"
                                  : "License Key Mismatch"}
                            </span>
                          </span>
                        )}
                        {dev.pendingCommand && (
                          <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                            CMD: {dev.pendingCommand}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-3 gap-y-1 font-mono break-all">
                        <span>ID: {dev.deviceId}</span>
                        {(dev.userName || dev.userDisplay) && (
                          <span>User: {dev.userName || dev.userDisplay}</span>
                        )}
                        {dev.userEmail && dev.userEmail !== (dev.userName || dev.userDisplay) && (
                          <span>Email: {dev.userEmail}</span>
                        )}
                        {dev.ipAddress && <span>IP: {dev.ipAddress}</span>}
                        {dev.osVersion && <span>OS: {dev.osVersion}</span>}
                        {dev.reviewedBy && (
                          <span>
                            Reviewed: {dev.reviewedBy} ({formatIsoShort(dev.reviewedAt)})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Telemetry Summary */}
                  <div className="grid grid-cols-3 sm:flex sm:flex-wrap items-center gap-1.5 sm:gap-2 text-[11px] w-full sm:w-auto">
                    <div className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 min-w-0">
                      <span className="text-slate-400">{isAr ? "الطابور:" : "Queue:"}</span>{" "}
                      <strong className="font-mono">{queueVal}</strong>
                    </div>
                    <div className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 min-w-0">
                      <span className="text-slate-400">{isAr ? "التأخر:" : "Sync Lag:"}</span>{" "}
                      <strong className="font-mono">{lagVal}</strong>
                    </div>
                    <div className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 min-w-0">
                      <span className="text-slate-400">{isAr ? "آخر مزامنة:" : "Last Sync:"}</span>{" "}
                      <strong className="font-mono break-all">
                        {dev.lastSyncAt ? dev.lastSyncAt.slice(0, 19).replace("T", " ") : "—"}
                      </strong>
                    </div>
                  </div>
                </div>

                {dev.lastSyncError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[11px] flex items-center gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="break-words">{dev.lastSyncError}</span>
                  </div>
                )}

                {!readOnly && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-bold text-slate-500">
                        {isAr ? "سياسة المزامنة:" : "Sync Policy:"}
                      </span>
                      <select
                        id={`${formUid}-f1-${__idx0}`}
                        name={`select_field_1_${__idx0}`}
                        aria-label={isAr ? "سياسة المزامنة" : "Sync Policy"}
                        value={effectiveSyncPolicy}
                        disabled={isBusy}
                        onChange={(e) => {
                          const nextMode = e.target.value === "MANUAL" ? "MANUAL" : "AUTO";
                          if (nextMode !== effectiveSyncPolicy) {
                            void runGovernanceAction(dev, "SET_SYNC_POLICY", { syncMode: nextMode });
                          }
                        }}
                        className={`px-2.5 py-1 rounded-lg font-bold text-[11px] border cursor-pointer bg-white dark:bg-slate-900 ${effectiveSyncPolicy === "AUTO"
                          ? "border-emerald-400 text-emerald-700 dark:text-emerald-300"
                          : "border-amber-400 text-amber-700 dark:text-amber-300"
                          }`}
                      >
                        <option value="AUTO">
                          {isAr ? "🔄 تلقائي (AUTO)" : "🔄 AUTO"}
                        </option>
                        <option value="MANUAL">
                          {isAr ? "✋ يدوي (MANUAL)" : "✋ MANUAL"}
                        </option>
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runGovernanceAction(dev, "TRIGGER_SYNC")}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-bold inline-flex items-center gap-1"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>{isAr ? "مزامنة الآن" : "Sync Now"}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runGovernanceAction(dev, "FORCE_RESYNC")}
                        className="px-2.5 py-1.5 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 font-bold inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{isAr ? "إعادة مزامنة كاملة" : "Force Re-Sync"}</span>
                      </button>

                      {dev.status !== "ACTIVE" && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void runGovernanceAction(dev, "APPROVE")}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold inline-flex items-center gap-1"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>{isAr ? "اعتماد / تفعيل" : "Approve"}</span>
                        </button>
                      )}

                      {(dev.status === "PENDING_APPROVAL" || dev.status === "SUSPENDED") && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void runGovernanceAction(dev, "REJECT")}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 font-bold inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3 h-3" />
                          <span>{isAr ? "رفض" : "Reject"}</span>
                        </button>
                      )}

                      {dev.status === "ACTIVE" && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void runGovernanceAction(dev, "SUSPEND")}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-300 font-bold inline-flex items-center gap-1"
                        >
                          <Lock className="w-3 h-3" />
                          <span>{isAr ? "قفل مؤقت" : "Suspend"}</span>
                        </button>
                      )}

                      {dev.status !== "REVOKED" && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void runGovernanceAction(dev, "REVOKE")}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold inline-flex items-center gap-1"
                        >
                          <Ban className="w-3 h-3" />
                          <span>{isAr ? "إلغاء نهائي" : "Revoke"}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDeleteDevice(dev)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                        title={isAr ? "حذف" : "Delete"}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
