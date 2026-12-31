"use client";

import React, { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import {
  Ban,
  Banknote,
  Battery,
  BatteryCharging,
  CheckCircle2,
  Clock,
  Copy,
  DoorOpen,
  ExternalLink,
  Eye,
  FilePlus2,
  Globe,
  Hand,
  Layers,
  Lock,
  Monitor,
  Package,
  Printer,
  Receipt,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  Unlock,
  UserCheck,
  UserPlus,
  Warehouse,
  Wifi,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import { formatIsoToDmy, formatMoney } from "@/lib/uiFormatters";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import {
  printUasDocument,
  resolveLetterheadFromProfile,
  type PrintPaperFormat,
} from "@/lib/print/uasDocumentPrinter";
import type {
  KioskScreenMode,
  KioskScreenSummary,
  PublicKioskDeviceView,
} from "@/lib/kiosk/kioskDeviceService";
import type { WalkInGateState, WalkInGateTicketView } from "@/lib/kiosk/walkInGateEngine";
import type { KioskPortalAccountRequestView } from "@/lib/sales/walkInCustomerPolicy";
import { StaffAfterSaleControlPanel } from "@/components/sales/StaffAfterSaleControlPanel";
import { LiveKioskShadowWall } from "@/components/sales/LiveKioskShadowWall";
import type {
  UasEnterpriseProfile,
  UasTreasuryAccount,
  UasUser,
} from "@/types/uas";

interface WalkInGateQueuePanelProps {
  treasuryAccounts: UasTreasuryAccount[];
  currentUser?: UasUser;
  enterpriseProfile?: UasEnterpriseProfile | null;
  readOnly?: boolean;
  onOpenDraftInComposer: (draftId: string) => void;
  onOpenDraftsInComposer?: (draftIds: string[]) => void;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

type QueueFilterKey =
  | "ALL"
  | "WAITING_ENTRY"
  | "REGISTERING"
  | "WAITING_APPROVAL"
  | "READY_PAY"
  | "DONE";

const FILTER_BUCKETS: Array<{ key: QueueFilterKey; label: string; states: WalkInGateState[] }> = [
  { key: "ALL", label: "الكل", states: [] },
  { key: "WAITING_ENTRY", label: "بانتظار الدخول", states: ["PENDING_ENTRY_APPROVAL"] },
  { key: "REGISTERING", label: "جاري التسجيل", states: ["GATE_APPROVED"] },
  {
    key: "WAITING_APPROVAL",
    label: "بانتظار الاعتماد",
    states: ["SELF_REGISTERED", "STAFF_CONFIRMED", "PREPARING"],
  },
  { key: "READY_PAY", label: "جاهز للدفع", states: ["READY_FOR_PAYMENT"] },
  { key: "DONE", label: "تم الاستلام والخروج", states: ["PAID_COLLECTED", "EXITED"] },
];

const STATE_BADGE: Record<WalkInGateState, { label: string; cls: string }> = {
  PENDING_ENTRY_APPROVAL: {
    label: "بانتظار الدخول",
    cls: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  },
  GATE_APPROVED: {
    label: "جاري التسجيل",
    cls: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  },
  SELF_REGISTERED: {
    label: "بانتظار الاعتماد",
    cls: "bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200",
  },
  STAFF_CONFIRMED: {
    label: "مسودة بيع جاهزة",
    cls: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
  },
  PREPARING: {
    label: "جاري التجهيز",
    cls: "bg-cyan-100 text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200",
  },
  READY_FOR_PAYMENT: {
    label: "جاهز للدفع",
    cls: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  },
  PAID_COLLECTED: {
    label: "مدفوع — بانتظار الخروج",
    cls: "bg-emerald-600 text-white",
  },
  EXITED: {
    label: "تم الاستلام والخروج",
    cls: "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  },
  CANCELLED: {
    label: "ملغى",
    cls: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200",
  },
};

export function WalkInGateQueuePanel({
  treasuryAccounts,
  currentUser,
  enterpriseProfile,
  readOnly = false,
  onOpenDraftInComposer,
  onOpenDraftsInComposer,
  onRefreshState,
  onToast,
}: WalkInGateQueuePanelProps) {
  const uid = useId();
  const [tickets, setTickets] = useState<WalkInGateTicketView[]>([]);
  const [kioskDevices, setKioskDevices] = useState<PublicKioskDeviceView[]>([]);
  const [screenSummary, setScreenSummary] = useState<KioskScreenSummary>({
    totalScreens: 0,
    activeScreens: 0,
    onlineScreens: 0,
    idleScreens: 0,
    maintenanceCount: 0,
    kioskGateCount: 0,
    goodsRegistrationCount: 0,
    suspendedCount: 0,
    revokedCount: 0,
  });
  const [warehouses, setWarehouses] = useState<
    Array<{ id: string; code: string; nameAr: string; isDefault: boolean }>
  >([]);
  const [canManageDevices, setCanManageDevices] = useState(false);
  const [canControlScreens, setCanControlScreens] = useState(false);
  const [canApprovePortalClients, setCanApprovePortalClients] = useState(false);
  const [pairWarehouseId, setPairWarehouseId] = useState<string>("");
  const [afterSalePendingCount, setAfterSalePendingCount] = useState(0);
  const [portalAccountRequests, setPortalAccountRequests] = useState<KioskPortalAccountRequestView[]>([]);
  const [portalAccountPendingCount, setPortalAccountPendingCount] = useState(0);
  const [approvedPortalInvite, setApprovedPortalInvite] = useState<{
    customerName: string;
    accountCode: string | null;
    activationToken: string;
    activationUrl: string;
  } | null>(null);
  const [panelTab, setPanelTab] = useState<"queue" | "after_sale" | "portal_requests">("queue");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");
  const [filterKey, setFilterKey] = useState<QueueFilterKey>("ALL");
  const [softHoldOnImport, setSoftHoldOnImport] = useState(true);

  // Kiosk Pairing Strip (multi-screen: KIOSK_GATE & GOODS_REGISTRATION_SCREEN)
  const [showPairingBox, setShowPairingBox] = useState(false);
  const [pairLabel, setPairLabel] = useState("شاشة تسجيل طلبات بضاعة #1");
  const [pairScreenMode, setPairScreenMode] = useState<KioskScreenMode>(
    "GOODS_REGISTRATION_SCREEN"
  );
  const [pairMode, setPairMode] = useState<"PAIRED_KIOSK" | "LOCKED_COUNTER_TAB">("PAIRED_KIOSK");
  const [pairIdleSec, setPairIdleSec] = useState("90");
  const [pairExitPin, setPairExitPin] = useState("1234");
  const [pairedOutputs, setPairedOutputs] = useState<
    Array<{
      deviceId: string;
      pairingToken: string;
      label: string;
      screenMode: KioskScreenMode;
      kioskUrl: string;
      qrSvg: string | null;
    }>
  >([]);

  // Cash Collection Modal
  const [payingTicket, setPayingTicket] = useState<WalkInGateTicketView | null>(null);
  const [payAmountInput, setPayAmountInput] = useState("");
  const [tenderedInput, setTenderedInput] = useState("");
  const [payTreasuryId, setPayTreasuryId] = useState(treasuryAccounts[0]?.id || "t1");
  const [payFulfillmentMode, setPayFulfillmentMode] = useState<
    "DIRECT_COUNTER_DISPATCH" | "QUEUE_OUTBOUND_PICK"
  >("DIRECT_COUNTER_DISPATCH");
  const [settledReceipt, setSettledReceipt] = useState<WalkInGateTicketView | null>(null);

  const loadGateQueue = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/sales/gate-queue", { cache: "no-store" }).catch(() => null);
      if (!res?.ok) return;
      const d = (await res.json()) as {
        tickets?: WalkInGateTicketView[];
        kioskDevices?: PublicKioskDeviceView[];
        warehouses?: Array<{ id: string; code: string; nameAr: string; isDefault: boolean }>;
        screenSummary?: KioskScreenSummary;
        afterSalePendingCount?: number;
        portalAccountRequests?: KioskPortalAccountRequestView[];
        portalAccountPendingCount?: number;
        canManageDevices?: boolean;
        canControlScreens?: boolean;
        canApprovePortalClients?: boolean;
      };
      if (Array.isArray(d.tickets)) setTickets(d.tickets);
      if (Array.isArray(d.kioskDevices)) setKioskDevices(d.kioskDevices);
      if (Array.isArray(d.warehouses)) setWarehouses(d.warehouses);
      if (d.screenSummary) setScreenSummary(d.screenSummary);
      if (typeof d.afterSalePendingCount === "number") {
        setAfterSalePendingCount(d.afterSalePendingCount);
      }
      if (Array.isArray(d.portalAccountRequests)) {
        setPortalAccountRequests(d.portalAccountRequests);
      }
      if (typeof d.portalAccountPendingCount === "number") {
        setPortalAccountPendingCount(d.portalAccountPendingCount);
      }
      setCanManageDevices(Boolean(d.canManageDevices));
      setCanControlScreens(Boolean(d.canControlScreens || d.canManageDevices));
      setCanApprovePortalClients(Boolean(d.canApprovePortalClients));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadGateQueue();
    });
    const timer = window.setInterval(() => {
      if (active) void loadGateQueue();
    }, 6000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [loadGateQueue]);

  const visibleTickets = useMemo(() => {
    const bucket = FILTER_BUCKETS.find((b) => b.key === filterKey);
    if (!bucket || bucket.states.length === 0) return tickets;
    return tickets.filter((t) => bucket.states.includes(t.gateState));
  }, [tickets, filterKey]);

  // Group chained tickets sharing the same visitSessionId (2+ requests) so cashiers can open as separate tabs or merge cleanly
  const chainedSessions = useMemo(() => {
    const map = new Map<string, WalkInGateTicketView[]>();
    for (const t of visibleTickets) {
      if (!t.visitSessionId) continue;
      const arr = map.get(t.visitSessionId);
      if (arr) arr.push(t);
      else map.set(t.visitSessionId, [t]);
    }
    const groups: Array<{
      visitSessionId: string;
      sessionIndex: number;
      tickets: WalkInGateTicketView[];
      openCount: number;
      combinedTotal: number;
      currency: string;
    }> = [];
    let idx = 1;
    for (const [sid, list] of map.entries()) {
      if (list.length < 2) continue;
      const sorted = [...list].sort((a, b) => a.sessionSequence - b.sessionSequence);
      const openCount = sorted.filter(
        (x) => !["PAID_COLLECTED", "EXITED", "CANCELLED"].includes(x.gateState) && x.lines.length > 0
      ).length;
      const combinedTotal = sorted.reduce(
        (s, x) => s + (x.totalConfirmed || x.totalEstimated),
        0
      );
      groups.push({
        visitSessionId: sid,
        sessionIndex: idx++,
        tickets: sorted,
        openCount,
        combinedTotal,
        currency: sorted[0]?.currency || "YER",
      });
    }
    return groups;
  }, [visibleTickets]);

  const sessionNumberById = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of chainedSessions) m.set(g.visitSessionId, g.sessionIndex);
    return m;
  }, [chainedSessions]);

  async function handleConfirmSessionToDrafts(
    visitSessionId: string,
    mergeMode: "SEPARATE" | "MERGED"
  ) {
    setBusyId(`session-${visitSessionId}`);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `gate-sess-${mergeMode}-${visitSessionId}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: "CONFIRM_SESSION_TO_DRAFTS",
          visitSessionId,
          mergeMode,
          softHoldEnabled: softHoldOnImport,
          softHoldTtlMinutes: 30,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        draftIds?: string[];
        draftNumbers?: string[];
      };
      if (!res.ok || !Array.isArray(data.draftIds) || data.draftIds.length === 0) {
        onToast(data.error || "تعذر تحويل طلبات الجلسة إلى البيع المباشر");
        return;
      }
      if (mergeMode === "MERGED") {
        onToast(
          `✅ تم دمج طلبات الجلسة في مسودة واحدة (${data.draftNumbers?.[0] || ""}) في البيع المباشر`
        );
        onOpenDraftInComposer(data.draftIds[0]);
      } else {
        onToast(`✅ تم فتح ${data.draftIds.length} طلبات متسلسلة في تبويبات مستقلة بالبيع المباشر`);
        if (onOpenDraftsInComposer) onOpenDraftsInComposer(data.draftIds);
        else onOpenDraftInComposer(data.draftIds[0]);
      }
      await loadGateQueue();
    } finally {
      setBusyId(null);
    }
  }

  async function handleReviewPortalAccountRequest(
    requestId: string,
    decision: "APPROVE" | "REJECT"
  ) {
    if (busyId) return;
    setBusyId(`preq-${requestId}`);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `gate-preq-${decision}-${requestId}-${Date.now()}`,
        },
        body: JSON.stringify({
          action:
            decision === "APPROVE"
              ? "APPROVE_PORTAL_ACCOUNT_REQUEST"
              : "REJECT_PORTAL_ACCOUNT_REQUEST",
          requestId,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        activationToken?: string;
        activationUrl?: string;
        customer?: { nameAr: string; accountCode: string | null };
      };
      if (!res.ok) {
        onToast(data.error || "تعذر تنفيذ القرار على طلب تفعيل حساب البوابة");
        return;
      }
      if (decision === "APPROVE" && data.activationToken && data.activationUrl) {
        setApprovedPortalInvite({
          customerName: data.customer?.nameAr || "العميل",
          accountCode: data.customer?.accountCode || null,
          activationToken: data.activationToken,
          activationUrl: data.activationUrl,
        });
        onToast("✅ تم اعتماد الطلب وتفعيل حساب البوابة وإصدار رمز الدعوة لمرة واحدة");
      } else {
        onToast("تم رفض طلب تفعيل حساب البوابة وتسجيل ذلك في سجل التدقيق");
      }
      await loadGateQueue();
    } finally {
      setBusyId(null);
    }
  }

  async function handlePromoteGateWalkInCustomer(ticket: WalkInGateTicketView) {
    if (busyId) return;
    setBusyId(`promote-${ticket.id}`);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `gate-promote-${ticket.id}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: "PROMOTE_WALKIN_CUSTOMER",
          ticketId: ticket.id,
          customerName: ticket.customerName,
          customerPhone: ticket.customerPhone,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        alreadyExisted?: boolean;
        customer?: { nameAr: string; accountCode: string | null };
      };
      if (!res.ok || !data.customer) {
        onToast(data.error || "تعذر إضافة العميل كعميل دائم");
        return;
      }
      onToast(
        data.alreadyExisted
          ? `✅ العميل الدائم موجود مسبقاً (${data.customer.nameAr} · COA ${data.customer.accountCode || "112190xxx"})`
          : `✅ تمت إضافة العميل الدائم ${data.customer.nameAr} (COA ${data.customer.accountCode || "112190xxx"})`
      );
      await loadGateQueue();
    } finally {
      setBusyId(null);
    }
  }

  async function provisionKioskScreens(count: number, overrideScreenMode?: KioskScreenMode) {
    if (busyId) return;
    const effectiveScreenMode = overrideScreenMode ?? pairScreenMode;
    setBusyId(`pair-${count}`);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `pair-kiosk-${count}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: count > 1 ? "PAIR_KIOSK_BATCH" : "PAIR_KIOSK",
          count,
          label:
            count > 1
              ? effectiveScreenMode === "GOODS_REGISTRATION_SCREEN"
                ? "شاشة تسجيل طلبات بضاعة"
                : "شاشة بوابة العملاء"
              : pairLabel.trim() ||
              (effectiveScreenMode === "GOODS_REGISTRATION_SCREEN"
                ? "شاشة تسجيل طلبات بضاعة"
                : "شاشة عملاء حضورية"),
          mode: pairMode,
          screenMode: effectiveScreenMode,
          idleTimeoutSec: Number(pairIdleSec) || 90,
          exitPin: pairMode === "LOCKED_COUNTER_TAB" ? pairExitPin.trim() : pairExitPin.trim() || null,
          warehouseId: pairWarehouseId || null,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        device?: PublicKioskDeviceView;
        pairingToken?: string;
        kioskPath?: string;
        qrSvg?: string;
        pairedScreens?: Array<{
          device: PublicKioskDeviceView;
          pairingToken: string;
          kioskPath: string;
          qrSvg?: string;
        }>;
      };
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const list = Array.isArray(data.pairedScreens) && data.pairedScreens.length > 0
        ? data.pairedScreens
        : data.device && data.kioskPath
          ? [
            {
              device: data.device,
              pairingToken: data.pairingToken || "",
              kioskPath: data.kioskPath,
              qrSvg: data.qrSvg,
            },
          ]
          : [];
      if (!res.ok || list.length === 0) {
        onToast(data.error || "تعذر إقران شاشات الكشك");
        return;
      }
      setPairedOutputs(
        list.map((item) => ({
          deviceId: item.device.deviceId,
          pairingToken: item.pairingToken || "",
          label: item.device.label,
          screenMode: item.device.screenMode,
          kioskUrl: `${origin}${item.kioskPath}`,
          qrSvg: item.qrSvg || null,
        }))
      );
      setShowPairingBox(true);
      onToast(
        list.length > 1
          ? `✅ تم إصدار ${list.length} شاشات تسجيل بضاعة جديدة بنجاح`
          : `✅ تم إقران شاشة الكشك (${list[0].device.label}) بنجاح`
      );
      await loadGateQueue();
    } finally {
      setBusyId(null);
    }
  }

  async function handlePairKiosk(e: React.FormEvent) {
    e.preventDefault();
    await provisionKioskScreens(1);
  }

  async function handleKioskDeviceAction(
    deviceId: string,
    action: "ACTIVATE_KIOSK" | "SUSPEND_KIOSK" | "REVOKE_KIOSK"
  ) {
    if (action === "REVOKE_KIOSK") {
      const confirmed = await confirmAction({
        title: "إلغاء صلاحية جهاز الكشك نهائياً",
        description: "سيتم إيقاف هذا الجهاز فوراً وسحب صلاحية الوصول (403 DEVICE_REVOKED). هل تريد المتابعة؟",
        confirmLabel: "إلغاء الصلاحية",
        cancelLabel: "تراجع",
        tone: "danger",
      });
      if (!confirmed) return;
    }
    setBusyId(deviceId);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, deviceId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر تحديث حالة جهاز الكشك");
        return;
      }
      onToast(
        action === "REVOKE_KIOSK"
          ? "⛔ تم إلغاء صلاحية جهاز الكشك فوراً (403 DEVICE_REVOKED)"
          : action === "SUSPEND_KIOSK"
            ? "⏸️ تم إيقاف جهاز الكشك مؤقتاً"
            : "✅ تم تفعيل جهاز الكشك"
      );
      await loadGateQueue();
    } catch {
      onToast("⚠️ خطأ في الاتصال أثناء تحديث حالة جهاز الكشك");
    } finally {
      setBusyId(null);
    }
  }

  async function handleKioskControlMutation(
    deviceId: string,
    action:
      | "KIOSK_DEVICE_RELOAD"
      | "KIOSK_DEVICE_LOCK"
      | "KIOSK_DEVICE_UNLOCK"
      | "KIOSK_DEVICE_POLICY_UPDATE"
      | "KIOSK_DEVICE_WAREHOUSE_CHANGE",
    extra?: Record<string, unknown>,
    successMsg?: string
  ) {
    setBusyId(deviceId);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `screen-ctrl-${action}-${deviceId}-${Date.now()}`,
        },
        body: JSON.stringify({ action, deviceId, ...extra }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر تنفيذ أمر التحكم في الشاشة");
        return;
      }
      if (successMsg) onToast(successMsg);
      await loadGateQueue();
    } finally {
      setBusyId(null);
    }
  }

  async function handleGateAction(
    ticket: WalkInGateTicketView,
    action: "APPROVE_ENTRY" | "CONFIRM_TO_DRAFT" | "UPDATE_STATUS",
    nextState?: "PREPARING" | "READY_FOR_PAYMENT" | "EXITED" | "CANCELLED"
  ) {
    if (nextState === "CANCELLED") {
      const confirmed = await confirmAction({
        title: "إلغاء تذكرة الطابور الحضوري",
        description: `هل أنت متأكد من إلغاء التذكرة (${ticket.queueToken}) للعميل "${ticket.customerName}"؟`,
        confirmLabel: "إلغاء التذكرة",
        cancelLabel: "تراجع",
        tone: "danger",
      });
      if (!confirmed) return;
    }
    setBusyId(ticket.id);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `gate-${action}-${ticket.id}-${nextState || ""}-${Date.now()}`,
        },
        body: JSON.stringify({
          action,
          ticketId: ticket.id,
          ...(nextState ? { nextState } : {}),
          ...(action === "CONFIRM_TO_DRAFT"
            ? { softHoldEnabled: softHoldOnImport, softHoldTtlMinutes: 30 }
            : {}),
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        draftId?: string;
        draftNumber?: string;
      };
      if (!res.ok) {
        onToast(data.error || "تعذر تنفيذ الإجراء على التذكرة");
        return;
      }
      if (action === "APPROVE_ENTRY") {
        onToast(`✅ تمت الموافقة على دخول ${ticket.customerName} (${ticket.queueToken})`);
      } else if (action === "CONFIRM_TO_DRAFT" && data.draftId) {
        onToast(`✅ تم استيراد ${ticket.queueToken} كمسودة (${data.draftNumber}) في البيع المباشر`);
        onOpenDraftInComposer(data.draftId);
      } else if (nextState === "EXITED") {
        onToast(`🚪 تم تأكيد خروج العميل ${ticket.customerName} (${ticket.queueToken})`);
      } else if (nextState === "CANCELLED") {
        onToast(`تم إلغاء تذكرة البوابة ${ticket.queueToken}`);
      } else {
        onToast(`✅ تم تحديث حالة ${ticket.queueToken}`);
      }
      await loadGateQueue();
    } finally {
      setBusyId(null);
    }
  }

  async function handleCollectAndPaySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!payingTicket || busyId) return;
    setBusyId(payingTicket.id);
    try {
      const total = payingTicket.totalConfirmed || payingTicket.totalEstimated;
      const creditPaid =
        payAmountInput.trim() === "" ? total : Math.max(0, Number(payAmountInput) || 0);
      const tenderedCash =
        tenderedInput.trim() === "" ? creditPaid : Math.max(0, Number(tenderedInput) || 0);

      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `gate-pay-${payingTicket.id}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: "COLLECT_AND_PAY",
          ticketId: payingTicket.id,
          treasuryAccountId: payTreasuryId,
          fulfillmentMode: payFulfillmentMode,
          creditPaid,
          tenderedCash,
          currency: payingTicket.currency,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        ticket?: WalkInGateTicketView;
      };
      if (!res.ok || !data.ticket) {
        onToast(data.error || "تعذر تحصيل الفاتورة وإصدار الإيصال");
        return;
      }
      setSettledReceipt(data.ticket);
      setPayingTicket(null);
      onToast(
        `✅ تم تحصيل ${data.ticket.queueToken} وإصدار الفاتورة ${data.ticket.invoiceNumber || ""}`
      );
      await Promise.all([loadGateQueue(), onRefreshState?.()]);
    } finally {
      setBusyId(null);
    }
  }

  function printGateReceipt(ticket: WalkInGateTicketView, format: PrintPaperFormat) {
    void printUasDocument({
      titleAr:
        format === "THERMAL_80MM"
          ? `إيصال تحصيل بوابة العملاء — ${ticket.queueToken}`
          : `فاتورة مبيعات بوابة العملاء — ${ticket.queueToken}`,
      titleEn: `Walk-In Gate Sales Receipt (${ticket.queueToken})`,
      documentNumber: ticket.invoiceNumber || ticket.requestNumber,
      documentDate: formatIsoToDmy(ticket.queueDate),
      currency: ticket.currency,
      status: "POSTED",
      format,
      letterhead: resolveLetterheadFromProfile(enterpriseProfile),
      printedBy: currentUser?.name || "مسؤول المبيعات",
      qrHash: ticket.qrVerificationHash || undefined,
      metadata: [
        { labelAr: "رقم الدور", value: ticket.queueToken },
        { labelAr: "العميل", value: ticket.customerName },
        ...(ticket.customerAccountCode
          ? [{ labelAr: "حساب الأستاذ", value: `COA ${ticket.customerAccountCode}` }]
          : []),
        ...(ticket.receiptVoucherNumber
          ? [{ labelAr: "سند القبض", value: ticket.receiptVoucherNumber }]
          : []),
        ...(ticket.tenderedCash !== null
          ? [
            { labelAr: "المستلم نقداً", value: formatMoney(ticket.tenderedCash, ticket.currency) },
            { labelAr: "الباقي للعميل", value: formatMoney(ticket.changeDue, ticket.currency) },
          ]
          : []),
      ],
      summaryCards: [
        {
          labelAr: "الإجمالي",
          value: formatMoney(ticket.totalConfirmed || ticket.totalEstimated, ticket.currency),
        },
        {
          labelAr: "المدفوع",
          value: formatMoney(ticket.paidAmount, ticket.currency),
          tone: "emerald",
        },
        {
          labelAr: "المتبقي",
          value: formatMoney(ticket.balanceDue, ticket.currency),
          tone: ticket.balanceDue > 0 ? "rose" : "neutral",
        },
      ],
      tables: [
        {
          headingAr: "بنود الفاتورة",
          columns: [
            { key: "desc", labelAr: "الصنف" },
            { key: "unit", labelAr: "الوحدة" },
            { key: "qty", labelAr: "الكمية", numeric: true },
            { key: "price", labelAr: "السعر", numeric: true },
            { key: "total", labelAr: "الإجمالي", numeric: true },
          ],
          rows: ticket.lines.map((l) => ({
            desc: l.description,
            unit: l.unitLabel,
            qty: fmtNum(l.quantity),
            price: fmtNum(l.unitPrice),
            total: fmtNum(l.lineTotal),
          })),
        },
      ],
    });
  }

  function shareReceiptWhatsApp(ticket: WalkInGateTicketView) {
    const companyName = enterpriseProfile?.legalNameAr || "المنشأة";
    const msg = [
      `*إيصال مبيعات — ${companyName}*`,
      `رقم الدور: ${ticket.queueToken}`,
      ticket.invoiceNumber ? `رقم الفاتورة: ${ticket.invoiceNumber}` : "",
      ticket.receiptVoucherNumber ? `سند القبض: ${ticket.receiptVoucherNumber}` : "",
      `العميل: ${ticket.customerName}`,
      `الإجمالي: ${formatMoney(ticket.totalConfirmed || ticket.totalEstimated, ticket.currency)}`,
      `المدفوع: ${formatMoney(ticket.paidAmount, ticket.currency)}`,
      ticket.changeDue > 0 ? `الباقي: ${formatMoney(ticket.changeDue, ticket.currency)}` : "",
      ticket.qrVerificationHash ? `رمز التحقق: ${ticket.qrVerificationHash}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const digits = (ticket.customerPhone || "").replace(/[^0-9]/g, "");
    const intl = digits.length === 9 && digits.startsWith("7") ? `967${digits}` : digits;
    openExternalOrWhatsApp(
      intl
        ? `https://wa.me/${intl}?text=${encodeURIComponent(msg)}`
        : `https://wa.me/?text=${encodeURIComponent(msg)}`
    );
  }

  return (
    <div className="space-y-4 text-xs" data-testid="walkin-gate-queue-panel">
      {/* Top Sub-View Switcher: Live Gate Queue vs After-Sale Control Plane */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="gate-subtab-queue"
          onClick={() => setPanelTab("queue")}
          className={`px-3.5 py-2 rounded-xl font-black text-xs border inline-flex items-center gap-1.5 ${panelTab === "queue"
            ? "accent-bg border-transparent shadow-xs"
            : "border-slate-300 dark:border-slate-700"
            }`}
        >
          <DoorOpen className="w-3.5 h-3.5" />
          <span>صف بوابة العملاء الحضورية ({tickets.length})</span>
        </button>
        <button
          type="button"
          data-testid="gate-subtab-after-sale"
          onClick={() => setPanelTab("after_sale")}
          className={`px-3.5 py-2 rounded-xl font-black text-xs border inline-flex items-center gap-1.5 ${panelTab === "after_sale"
            ? "bg-indigo-600 text-white border-transparent shadow-xs"
            : "border-indigo-300 dark:border-indigo-700 text-indigo-800 dark:text-indigo-200"
            }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>لوحة ما بعد البيع (المرتجعات والإلغاء والتعديل)</span>
          {afterSalePendingCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 font-mono text-[10px]">
              {afterSalePendingCount}
            </span>
          )}
        </button>
        <button
          type="button"
          data-testid="gate-subtab-portal-requests"
          onClick={() => setPanelTab("portal_requests")}
          className={`px-3.5 py-2 rounded-xl font-black text-xs border inline-flex items-center gap-1.5 ${panelTab === "portal_requests"
            ? "bg-emerald-600 text-white border-transparent shadow-xs"
            : "border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200"
            }`}
        >
          <Globe className="w-3.5 h-3.5" />
          <span>طلبات تفعيل بوابة العملاء</span>
          {portalAccountPendingCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 font-mono text-[10px]">
              {portalAccountPendingCount}
            </span>
          )}
        </button>
      </div>

      {panelTab === "after_sale" ? (
        <StaffAfterSaleControlPanel
          treasuryAccounts={treasuryAccounts}
          readOnly={readOnly}
          onOpenDraftInComposer={onOpenDraftInComposer}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      ) : panelTab === "portal_requests" ? (
        <div
          data-testid="gate-portal-requests-panel"
          className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-black text-sm flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-600" />
              <span>طلبات تفعيل حساب بوابة العملاء الواردة من شاشات الكشك</span>
            </div>
            <button
              type="button"
              onClick={() => void loadGateQueue()}
              className="px-2.5 py-1 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>تحديث</span>
            </button>
          </div>

          {approvedPortalInvite && (
            <div
              data-testid="gate-approved-portal-invite-box"
              className="p-3 rounded-xl border-2 border-emerald-400 bg-emerald-50/80 dark:bg-emerald-950/35 space-y-1.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2 font-black text-emerald-900 dark:text-emerald-100">
                <span>
                  ✅ تم اعتماد وتفعيل حساب البوابة للعميل {approvedPortalInvite.customerName}
                  {approvedPortalInvite.accountCode ? ` (COA ${approvedPortalInvite.accountCode})` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setApprovedPortalInvite(null)}
                  className="p-1 rounded-lg hover:bg-black/10"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 font-bold">
                  رمز الدعوة لمرة واحدة: {approvedPortalInvite.activationToken}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(approvedPortalInvite.activationUrl);
                    onToast("✅ تم نسخ رابط التفعيل");
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-sans font-extrabold inline-flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  <span>نسخ رابط التفعيل</span>
                </button>
              </div>
            </div>
          )}

          {portalAccountRequests.length === 0 ? (
            <div className="p-6 text-center text-slate-500 font-bold">
              لا توجد طلبات تفعيل حساب بوابة عملاء بانتظار المراجعة حالياً.
            </div>
          ) : (
            <div className="space-y-2">
              {portalAccountRequests.map((req) => (
                <div
                  key={req.id}
                  data-testid={`gate-portal-req-${req.id}`}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-0.5 text-xs">
                    <div className="font-black flex flex-wrap items-center gap-2">
                      <span>{req.customerName}</span>
                      <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                        {req.customerPhone}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {req.requestNumber}
                      </span>
                      {req.sourceQueueToken && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 font-mono text-[10px]">
                          تذكرة {req.sourceQueueToken}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      الشاشة: {req.deviceLabel}
                      {req.customerEmail ? ` • ${req.customerEmail}` : ""}
                    </div>
                  </div>
                  {req.requestStatus === "PENDING_STAFF_APPROVAL" && canApprovePortalClients && !readOnly ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={Boolean(busyId)}
                        onClick={() => void handleReviewPortalAccountRequest(req.id, "APPROVE")}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>اعتماد وتفعيل الحساب</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyId)}
                        onClick={() => void handleReviewPortalAccountRequest(req.id, "REJECT")}
                        className="px-2.5 py-1.5 rounded-xl border border-rose-300 text-rose-700 dark:text-rose-300 font-bold disabled:opacity-50"
                      >
                        رفض
                      </button>
                    </div>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-slate-100 dark:bg-slate-800">
                      {req.requestStatus === "APPROVED"
                        ? `معتمد (COA ${req.provisionedAccountCode || "112190xxx"})`
                        : req.requestStatus === "REJECTED"
                          ? "مرفوض"
                          : "بانتظار مراجعة المدير"}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Live CCTV-Style Kiosk Wall & Remote Shadow / Co-Pilot Takeover */}
          <LiveKioskShadowWall
            readOnly={readOnly}
            softHoldOnClone={softHoldOnImport}
            onOpenDraftInComposer={onOpenDraftInComposer}
            onRefreshQueue={loadGateQueue}
            onToast={onToast}
          />

          {/* Header & Kiosk Device Pairing Strip */}
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-black text-sm flex items-center gap-2">
                <DoorOpen className="w-4 h-4 text-emerald-600" />
                <span>بوابة العملاء الحضورية (Gate Queue) — الخدمة الذاتية</span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 font-mono text-[11px]">
                  {tickets.length} تذكرة
                </span>
                {screenSummary.totalScreens > 0 && (
                  <span
                    data-testid="gate-screen-summary-badge"
                    className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200 text-[10px] font-extrabold"
                  >
                    الشاشات النشطة: {screenSummary.activeScreens}/{screenSummary.totalScreens} (متصل:{" "}
                    {screenSummary.onlineScreens} • خامل: {screenSummary.idleScreens} • بوابة:{" "}
                    {screenSummary.kioskGateCount} • تسجيل بضاعة: {screenSummary.goodsRegistrationCount})
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 font-bold text-[11px] cursor-pointer">
                  <input id="fld-walkingatequeuepanel-1" name="fld_walkingatequeuepanel_2"
                    type="checkbox"
                    checked={softHoldOnImport}
                    onChange={(e) => setSoftHoldOnImport(e.target.checked)}
                  />
                  <span>حجز مبدئي عند الفتح في البيع المباشر</span>
                </label>
                <button
                  type="button"
                  onClick={() => void loadGateQueue()}
                  disabled={loading}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                  <span>تحديث</span>
                </button>
                {canManageDevices && !readOnly && (
                  <button
                    type="button"
                    data-testid="gate-add-multi-screens-btn"
                    disabled={Boolean(busyId)}
                    onClick={() => setShowPairingBox(true)}
                    className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white font-extrabold inline-flex items-center gap-1"
                  >
                    <span>+ إضافة شاشات متعددة</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="gate-toggle-pairing-btn"
                  onClick={() => setShowPairingBox((v) => !v)}
                  className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5"
                >
                  <Monitor className="w-3.5 h-3.5" />
                  <span>إدارة الشاشات ({kioskDevices.filter((d) => d.status === "ACTIVE").length})</span>
                </button>
              </div>
            </div>

            {/* Kiosk Pairing & Multi-Screen Governance Control Panel */}
            {showPairingBox && (
              <div
                data-testid="kiosk-screens-control-panel"
                className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3"
              >
                {canManageDevices && !readOnly && (
                  <>
                {/* One-Click Multi-Screen Quick Provisioning Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-indigo-50/90 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800">
                  <div className="font-black text-indigo-900 dark:text-indigo-200 text-xs">
                    + إضافة شاشات تسجيل بضاعة متعددة بضغطة واحدة (روابط ورموز QR مستقلة لكل شاشة):
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[1, 2, 3].map((cnt) => (
                      <button
                        key={cnt}
                        type="button"
                        data-testid={`gate-quick-batch-${cnt}`}
                        disabled={Boolean(busyId)}
                        onClick={() => void provisionKioskScreens(cnt, "GOODS_REGISTRATION_SCREEN")}
                        className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-[11px] disabled:opacity-50"
                      >
                        {busyId === `pair-${cnt}`
                          ? "جاري الإصدار..."
                          : cnt === 1
                            ? "+1 شاشة تسجيل"
                            : cnt === 2
                              ? "+2 شاشتين"
                              : "+3 شاشات معاً"}
                      </button>
                    ))}
                  </div>
                </div>

                <form onSubmit={handlePairKiosk} className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                  <div className="md:col-span-3">
                    <label htmlFor={`${uid}-plabel`} className="block font-bold mb-1">
                      اسم الشاشة / التبويب
                    </label>
                    <input name="fld_walkingatequeuepanel_3"
                      id={`${uid}-plabel`}
                      type="text"
                      value={pairLabel}
                      onChange={(e) => setPairLabel(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor={`${uid}-pscreen`} className="block font-bold mb-1">
                      وظيفة الشاشة
                    </label>
                    <select name="fld_walkingatequeuepanel_4"
                      id={`${uid}-pscreen`}
                      data-testid="gate-pair-screen-mode-select"
                      value={pairScreenMode}
                      onChange={(e) => {
                        const next = e.target.value as KioskScreenMode;
                        setPairScreenMode(next);
                        if (next === "GOODS_REGISTRATION_SCREEN" && pairLabel.includes("العملاء")) {
                          setPairLabel("شاشة تسجيل طلبات بضاعة #1");
                        } else if (next === "KIOSK_GATE" && pairLabel.includes("تسجيل")) {
                          setPairLabel("شاشة بوابة العملاء — الكاونتر الرئيسي");
                        }
                      }}
                      className="w-full rounded-xl border border-indigo-400 dark:border-indigo-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                    >
                      <option value="GOODS_REGISTRATION_SCREEN">
                        تسجيل طلب بضاعة مباشر
                      </option>
                      <option value="KIOSK_GATE">بوابة دخول + تسجيل</option>
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor={`${uid}-pwh`} className="block font-bold mb-1">
                      المستودع المرتبط
                    </label>
                    <select name="fld_walkingatequeuepanel_5"
                      id={`${uid}-pwh`}
                      data-testid="gate-pair-warehouse-select"
                      value={pairWarehouseId}
                      onChange={(e) => setPairWarehouseId(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-2 font-bold"
                    >
                      <option value="">المستودع الافتراضي</option>
                      {warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.nameAr}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-1">
                    <label htmlFor={`${uid}-pmode`} className="block font-bold mb-1">
                      الوضع
                    </label>
                    <select name="fld_walkingatequeuepanel_6"
                      id={`${uid}-pmode`}
                      value={pairMode}
                      onChange={(e) =>
                        setPairMode(e.target.value as "PAIRED_KIOSK" | "LOCKED_COUNTER_TAB")
                      }
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-2 font-bold"
                    >
                      <option value="PAIRED_KIOSK">مستقل</option>
                      <option value="LOCKED_COUNTER_TAB">مقفل</option>
                    </select>
                  </div>
                  <div className="md:col-span-1">
                    <label htmlFor={`${uid}-pidle`} className="block font-bold mb-1">
                      خمول (ث)
                    </label>
                    <select name="fld_walkingatequeuepanel_7"
                      id={`${uid}-pidle`}
                      value={pairIdleSec}
                      onChange={(e) => setPairIdleSec(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-2 font-mono font-bold"
                    >
                      <option value="60">60</option>
                      <option value="90">90</option>
                      <option value="120">120</option>
                    </select>
                  </div>
                  <div className="md:col-span-1">
                    <label htmlFor={`${uid}-ppin`} className="block font-bold mb-1">
                      PIN
                    </label>
                    <input name="fld_walkingatequeuepanel_8"
                      id={`${uid}-ppin`}
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={pairExitPin}
                      onChange={(e) => setPairExitPin(e.target.value)}
                      placeholder="1234"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-2 font-mono text-center font-bold"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <button
                      type="submit"
                      disabled={Boolean(busyId)}
                      className="w-full py-2 rounded-xl accent-bg font-black"
                    >
                      {busyId === "pair-1" ? "..." : "إصدار رابط وQR"}
                    </button>
                  </div>
                </form>

                {pairedOutputs.length > 0 && (
                  <div
                    data-testid="gate-paired-outputs-grid"
                    className="p-3 rounded-xl border border-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 space-y-3"
                  >
                    <div className="font-black text-emerald-900 dark:text-emerald-200 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        ✅ بيانات الإقران (تظهر مرة واحدة فقط — {pairedOutputs.length} شاشة):
                      </span>
                      <div className="flex items-center gap-2">
                        {pairedOutputs.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              const allLinks = pairedOutputs
                                .map((p) => `${p.label}: ${p.kioskUrl}`)
                                .join("\n");
                              void navigator.clipboard?.writeText(allLinks);
                              onToast(`تم نسخ روابط جميع الشاشات (${pairedOutputs.length})`);
                            }}
                            className="px-2.5 py-1 rounded-lg border border-emerald-500 bg-white dark:bg-slate-900 text-[11px] font-bold inline-flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" />
                            <span>نسخ جميع الروابط</span>
                          </button>
                        )}
                        <button type="button" onClick={() => setPairedOutputs([])}>
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                      {pairedOutputs.map((out) => {
                        const chromeKioskCmd = `chrome.exe --kiosk "${out.kioskUrl}" --disable-pinch --overscroll-history-navigation=0`;
                        return (
                          <div
                            key={out.deviceId}
                            className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-300 space-y-2.5"
                          >
                            <div className="flex flex-wrap items-center gap-3">
                              {out.qrSvg && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(out.qrSvg)}`}
                                  alt={`رمز QR — ${out.label}`}
                                  className="w-20 h-20 rounded-xl bg-white p-1 border border-emerald-300 shrink-0"
                                />
                              )}
                              <div className="flex-1 min-w-[200px] space-y-1.5">
                                <div className="font-black text-xs text-emerald-900 dark:text-emerald-200">
                                  {out.label} (
                                  {out.screenMode === "GOODS_REGISTRATION_SCREEN"
                                    ? "شاشة تسجيل بضاعة"
                                    : "بوابة دخول"}
                                  )
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <code
                                    dir="ltr"
                                    className="flex-1 truncate px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border font-mono text-[10px]"
                                  >
                                    {out.kioskUrl}
                                  </code>
                                  <button
                                    type="button"
                                    data-testid={`kiosk-copy-url-${out.deviceId}`}
                                    onClick={() => {
                                      void navigator.clipboard?.writeText(out.kioskUrl);
                                      onToast(`تم نسخ رابط وضع الكشك: ${out.label}`);
                                    }}
                                    className="px-2 py-1 rounded-lg border border-emerald-400 bg-white dark:bg-slate-900 font-bold text-[10px] inline-flex items-center gap-1"
                                  >
                                    <Copy className="w-3 h-3" />
                                    <span>نسخ رابط وضع الكشك</span>
                                  </button>
                                  <a
                                    href={out.kioskUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="px-2 py-1 rounded-lg accent-bg font-extrabold text-[10px] inline-flex items-center gap-1"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>فتح</span>
                                  </a>
                                </div>
                                <div className="text-[10px] font-mono text-slate-600 dark:text-slate-300 flex flex-wrap gap-2">
                                  <span>ID: <strong>{out.deviceId}</strong></span>
                                  {out.pairingToken && (
                                    <span className="truncate max-w-[180px]">
                                      Token: <strong>{out.pairingToken}</strong>
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            {/* Hardware Quick-Setup Helper (إعداد الشاشة السريع) */}
                            <div
                              data-testid="kiosk-hardware-quick-setup"
                              className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-1.5 text-[10px]"
                            >
                              <div className="font-black text-slate-800 dark:text-slate-100 flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1">
                                  <Terminal className="w-3.5 h-3.5 text-emerald-600" />
                                  <span>إعداد الشاشة السريع (Windows / Android / كاونتر ثابت)</span>
                                </span>
                                <button
                                  type="button"
                                  data-testid={`kiosk-copy-chrome-cmd-${out.deviceId}`}
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(chromeKioskCmd);
                                    onToast("تم نسخ أمر تشغيل Chrome بوضع الكشك");
                                  }}
                                  className="px-2 py-0.5 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 font-bold inline-flex items-center gap-1"
                                >
                                  <Copy className="w-3 h-3" />
                                  <span>نسخ أمر Windows Chrome</span>
                                </button>
                              </div>
                              <code
                                dir="ltr"
                                className="block w-full overflow-x-auto whitespace-nowrap px-2 py-1 rounded-lg bg-slate-900 text-emerald-300 font-mono text-[10px]"
                              >
                                {chromeKioskCmd}
                              </code>
                              <ul className="space-y-0.5 text-slate-600 dark:text-slate-300 leading-relaxed list-disc pr-4">
                                <li>
                                  <strong>تابلت أندرويد:</strong> افتح الرابط عبر Chrome واختر «إضافة إلى الشاشة الرئيسية» (Add to Home Screen)، أو استخدم <strong>Fully Kiosk Browser</strong> لقفل الشاشة بملء الشاشة.
                                </li>
                                <li>
                                  <strong>كاونترات المبيعات الثابتة:</strong> يُوصى بشاشة لمس <strong>15.6&quot;–24&quot;</strong> مع اتصال سلكي <strong>CAT6 Ethernet</strong> ودعم مباشر لقارئ الباركود <strong>USB</strong>.
                                </li>
                              </ul>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                  </>
                )}

                {kioskDevices.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-[11px]">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                          <th className="p-1.5">الجهاز والشاشة</th>
                          <th className="p-1.5">الحالة والصحة</th>
                          <th className="p-1.5">المستودع المرتبط</th>
                          <th className="p-1.5">السياسات (بث / تحكم)</th>
                          <th className="p-1.5">آخر اتصال</th>
                          <th className="p-1.5">التحكم عن بُعد والحوكمة</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/70 dark:divide-slate-700">
                        {kioskDevices.map((d) => {
                          const canMutateThis = canControlScreens && !readOnly && d.status !== "REVOKED";
                          const h = d.health;
                          const connLabel =
                            h?.connectionType === "ethernet"
                              ? "Ethernet"
                              : h?.connectionType === "wifi"
                                ? "Wi-Fi"
                                : h?.connectionType === "cellular"
                                  ? "Cellular"
                                  : null;
                          return (
                            <tr key={d.deviceId} data-testid={`kiosk-device-row-${d.deviceId}`}>
                              <td className="p-1.5 align-top">
                                <div className="font-bold">
                                  {d.label}{" "}
                                  <span className="font-mono text-[10px] text-slate-500">
                                    ({d.deviceId})
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1 mt-1">
                                  <span
                                    className={`px-1.5 py-0.5 rounded-full font-extrabold text-[9px] ${
                                      d.screenMode === "GOODS_REGISTRATION_SCREEN"
                                        ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200"
                                        : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
                                    }`}
                                  >
                                    {d.screenMode === "GOODS_REGISTRATION_SCREEN"
                                      ? "تسجيل بضاعة"
                                      : "بوابة دخول"}
                                  </span>
                                  <span className="text-[9px] text-slate-500">
                                    {d.mode === "LOCKED_COUNTER_TAB" ? "تبويب مقفل" : "كشك مستقل"} · {d.idleTimeoutSec}ث
                                  </span>
                                </div>
                              </td>
                              <td className="p-1.5 align-top space-y-1">
                                <div>
                                  <span
                                    data-testid={`kiosk-device-status-${d.deviceId}`}
                                    className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${
                                      d.activityState === "MAINTENANCE"
                                        ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                                        : d.activityState === "ONLINE"
                                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
                                          : d.activityState === "IDLE"
                                            ? "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200"
                                            : d.status === "SUSPENDED"
                                              ? "bg-orange-100 text-orange-800"
                                              : "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200"
                                    }`}
                                  >
                                    {d.activityState === "MAINTENANCE"
                                      ? "صيانة"
                                      : d.activityState === "ONLINE"
                                        ? "متصل"
                                        : d.activityState === "IDLE"
                                          ? "خامل"
                                          : d.status === "SUSPENDED"
                                            ? "موقوف"
                                            : "محظور (403)"}
                                  </span>
                                </div>
                                {h && (
                                  <div className="flex flex-wrap items-center gap-1 text-[9px] font-mono text-slate-600 dark:text-slate-300">
                                    {connLabel && (
                                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700">
                                        <Wifi className="w-2.5 h-2.5 text-emerald-600" />
                                        {connLabel}
                                      </span>
                                    )}
                                    {h.batteryPct !== null && (
                                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700">
                                        {h.batteryCharging ? (
                                          <BatteryCharging className="w-2.5 h-2.5 text-emerald-600" />
                                        ) : (
                                          <Battery className="w-2.5 h-2.5 text-amber-600" />
                                        )}
                                        {h.batteryPct}%
                                      </span>
                                    )}
                                    {h.viewportWidth && h.viewportHeight && (
                                      <span className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700">
                                        {h.viewportWidth}×{h.viewportHeight}
                                      </span>
                                    )}
                                    {h.browserLabel && (
                                      <span className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700">
                                        {h.browserLabel}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="p-1.5 align-top">
                                {canMutateThis && warehouses.length > 0 ? (
                                  <div className="inline-flex items-center gap-1">
                                    <Warehouse className="w-3 h-3 text-emerald-600 shrink-0" />
                                    <select id={String("fld-walkingatequeuepanel-9")} name="fld_walkingatequeuepanel_10"
                                      aria-label={`مستودع الشاشة ${d.label}`}
                                      data-testid={`kiosk-device-wh-select-${d.deviceId}`}
                                      disabled={busyId === d.deviceId}
                                      value={d.warehouseId || ""}
                                      onChange={(e) =>
                                        void handleKioskControlMutation(
                                          d.deviceId,
                                          "KIOSK_DEVICE_WAREHOUSE_CHANGE",
                                          { warehouseId: e.target.value || null },
                                          `✅ تم تحديث المستودع المرتبط لشاشة ${d.label}`
                                        )
                                      }
                                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-[10px] font-bold"
                                    >
                                      <option value="">الافتراضي</option>
                                      {warehouses.map((w) => (
                                        <option key={w.id} value={w.id}>
                                          {w.nameAr}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold">
                                    <Warehouse className="w-3 h-3 text-emerald-600" />
                                    {d.warehouseName || "المستودع الافتراضي"}
                                  </span>
                                )}
                              </td>
                              <td className="p-1.5 align-top">
                                <div className="flex flex-wrap gap-1">
                                  <button
                                    type="button"
                                    data-testid={`kiosk-policy-visual-${d.deviceId}`}
                                    disabled={!canMutateThis || busyId === d.deviceId}
                                    onClick={() =>
                                      void handleKioskControlMutation(
                                        d.deviceId,
                                        "KIOSK_DEVICE_POLICY_UPDATE",
                                        { allowVisualMirror: !d.allowVisualMirror },
                                        d.allowVisualMirror
                                          ? `تم تعطيل البث المرئي على ${d.label}`
                                          : `تم السماح بالبث المرئي على ${d.label}`
                                      )
                                    }
                                    className={`px-1.5 py-0.5 rounded-lg text-[9px] font-extrabold inline-flex items-center gap-0.5 border disabled:opacity-50 ${
                                      d.allowVisualMirror
                                        ? "border-sky-400 bg-sky-50 text-sky-800 dark:bg-sky-950/50 dark:text-sky-200"
                                        : "border-slate-300 text-slate-500 line-through"
                                    }`}
                                  >
                                    <Eye className="w-2.5 h-2.5" />
                                    <span>بث مرئي</span>
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`kiosk-policy-takeover-${d.deviceId}`}
                                    disabled={!canMutateThis || busyId === d.deviceId}
                                    onClick={() =>
                                      void handleKioskControlMutation(
                                        d.deviceId,
                                        "KIOSK_DEVICE_POLICY_UPDATE",
                                        { allowStaffTakeover: !d.allowStaffTakeover },
                                        d.allowStaffTakeover
                                          ? `تم تعطيل التحكم عن بُعد على ${d.label}`
                                          : `تم السماح بالتحكم عن بُعد على ${d.label}`
                                      )
                                    }
                                    className={`px-1.5 py-0.5 rounded-lg text-[9px] font-extrabold inline-flex items-center gap-0.5 border disabled:opacity-50 ${
                                      d.allowStaffTakeover
                                        ? "border-indigo-400 bg-indigo-50 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200"
                                        : "border-slate-300 text-slate-500 line-through"
                                    }`}
                                  >
                                    <Hand className="w-2.5 h-2.5" />
                                    <span>تحكم</span>
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`kiosk-policy-ai-${d.deviceId}`}
                                    disabled={!canMutateThis || busyId === d.deviceId}
                                    onClick={() =>
                                      void handleKioskControlMutation(
                                        d.deviceId,
                                        "KIOSK_DEVICE_POLICY_UPDATE",
                                        { allowKioskAi: !d.allowKioskAi },
                                        d.allowKioskAi
                                          ? `تم تعطيل مساعد الكشك الذكي على ${d.label}`
                                          : `تم تفعيل مساعد الكشك الذكي على ${d.label}`
                                      )
                                    }
                                    className={`px-1.5 py-0.5 rounded-lg text-[9px] font-extrabold inline-flex items-center gap-0.5 border disabled:opacity-50 ${
                                      d.allowKioskAi
                                        ? "border-emerald-400 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                                        : "border-slate-300 text-slate-500 line-through"
                                    }`}
                                  >
                                    <Sparkles className="w-2.5 h-2.5" />
                                    <span>مساعد AI</span>
                                  </button>
                                </div>
                              </td>
                              <td className="p-1.5 align-top font-mono text-[10px]">
                                {(h?.lastPingAt || d.lastSeenAt).slice(0, 19).replace("T", " ")}
                              </td>
                              <td className="p-1.5 align-top">
                                <div className="flex flex-wrap gap-1">
                                  {canMutateThis && d.status === "ACTIVE" && (
                                    <>
                                      <button
                                        type="button"
                                        data-testid={`kiosk-reload-btn-${d.deviceId}`}
                                        disabled={busyId === d.deviceId}
                                        onClick={() =>
                                          void handleKioskControlMutation(
                                            d.deviceId,
                                            "KIOSK_DEVICE_RELOAD",
                                            { reloadType: "CATALOG" },
                                            `🔄 تم إرسال أمر تحديث الكتالوج والأسعار إلى ${d.label}`
                                          )
                                        }
                                        title="تحديث الكتالوج والأسعار عن بُعد"
                                        className="px-2 py-0.5 rounded border border-emerald-400 text-emerald-800 dark:text-emerald-200 font-bold inline-flex items-center gap-0.5"
                                      >
                                        <RefreshCw className="w-3 h-3" />
                                        <span>تحديث</span>
                                      </button>
                                      <button
                                        type="button"
                                        data-testid={`kiosk-maintenance-btn-${d.deviceId}`}
                                        disabled={busyId === d.deviceId}
                                        onClick={() =>
                                          void handleKioskControlMutation(
                                            d.deviceId,
                                            d.maintenanceMode
                                              ? "KIOSK_DEVICE_UNLOCK"
                                              : "KIOSK_DEVICE_LOCK",
                                            {},
                                            d.maintenanceMode
                                              ? `🔓 تم فك وضع الصيانة عن ${d.label}`
                                              : `🔒 تم تفعيل وضع الصيانة على ${d.label}`
                                          )
                                        }
                                        className={`px-2 py-0.5 rounded font-bold inline-flex items-center gap-0.5 ${
                                          d.maintenanceMode
                                            ? "bg-emerald-600 text-white"
                                            : "border border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200"
                                        }`}
                                      >
                                        {d.maintenanceMode ? (
                                          <>
                                            <Unlock className="w-3 h-3" />
                                            <span>فك الصيانة</span>
                                          </>
                                        ) : (
                                          <>
                                            <Wrench className="w-3 h-3" />
                                            <span>صيانة</span>
                                          </>
                                        )}
                                      </button>
                                    </>
                                  )}
                                  {canManageDevices && !readOnly && d.status !== "ACTIVE" && d.status !== "REVOKED" && (
                                    <button
                                      type="button"
                                      disabled={busyId === d.deviceId}
                                      onClick={() => void handleKioskDeviceAction(d.deviceId, "ACTIVATE_KIOSK")}
                                      className="px-2 py-0.5 rounded bg-emerald-600 text-white font-bold inline-flex items-center gap-0.5"
                                    >
                                      <Lock className="w-3 h-3" />
                                      <span>تفعيل</span>
                                    </button>
                                  )}
                                  {canManageDevices && !readOnly && d.status === "ACTIVE" && (
                                    <button
                                      type="button"
                                      disabled={busyId === d.deviceId}
                                      onClick={() => void handleKioskDeviceAction(d.deviceId, "SUSPEND_KIOSK")}
                                      className="px-2 py-0.5 rounded border border-amber-400 text-amber-800 font-bold"
                                    >
                                      إيقاف
                                    </button>
                                  )}
                                  {canManageDevices && !readOnly && d.status !== "REVOKED" && (
                                    <button
                                      type="button"
                                      disabled={busyId === d.deviceId}
                                      onClick={() => void handleKioskDeviceAction(d.deviceId, "REVOKE_KIOSK")}
                                      className="px-2 py-0.5 rounded bg-rose-600 text-white font-bold inline-flex items-center gap-0.5"
                                    >
                                      <Ban className="w-3 h-3" />
                                      <span>إلغاء</span>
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
                )}
              </div>
            )}

            {/* Filter Tabs */}
            <div className="flex flex-wrap gap-1.5">
              {FILTER_BUCKETS.map((b) => {
                const count =
                  b.states.length === 0
                    ? tickets.length
                    : tickets.filter((t) => b.states.includes(t.gateState)).length;
                return (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => setFilterKey(b.key)}
                    className={`px-3 py-1.5 rounded-xl font-extrabold border text-[11px] inline-flex items-center gap-1.5 ${filterKey === b.key
                      ? "accent-bg border-transparent shadow-xs"
                      : "border-slate-300 dark:border-slate-700"
                      }`}
                  >
                    <span>{b.label}</span>
                    <span className="font-mono px-1.5 py-0.2 rounded-full bg-black/10 text-[10px]">
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Settled Receipt Banner */}
          {settledReceipt && (
            <div className="p-4 rounded-2xl border-2 border-emerald-400 bg-emerald-50/80 dark:bg-emerald-950/35 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-black text-sm text-emerald-900 dark:text-emerald-100 flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                  <span>
                    تم تحصيل تذكرة {settledReceipt.queueToken} — فاتورة {settledReceipt.invoiceNumber}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSettledReceipt(null)}
                  className="px-2.5 py-1 rounded-lg border border-emerald-300 font-bold text-[11px]"
                >
                  إغلاق
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => printGateReceipt(settledReceipt, "THERMAL_80MM")}
                  className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5"
                >
                  <Receipt className="w-3.5 h-3.5" />
                  <span>طباعة إيصال 80mm</span>
                </button>
                <button
                  type="button"
                  onClick={() => printGateReceipt(settledReceipt, "A4_PORTRAIT")}
                  className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white dark:bg-slate-900 font-extrabold inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>طباعة A4 PDF (مع QR)</span>
                </button>
                <button
                  type="button"
                  onClick={() => shareReceiptWhatsApp(settledReceipt)}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-extrabold inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>مشاركة واتساب</span>
                </button>
              </div>
            </div>
          )}

          {/* Cash Tender & Collect Modal */}
          {payingTicket && (
            <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
              <form
                onSubmit={handleCollectAndPaySubmit}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-emerald-400 max-w-md w-full p-5 space-y-3 shadow-2xl"
              >
                <div className="flex items-center justify-between">
                  <div className="font-black text-sm flex items-center gap-2">
                    <Banknote className="w-4 h-4 text-emerald-600" />
                    <span>
                      تحصيل تذكرة {payingTicket.queueToken} — {payingTicket.customerName}
                    </span>
                  </div>
                  <button type="button" onClick={() => setPayingTicket(null)}>
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold flex justify-between">
                  <span>إجمالي الفاتورة:</span>
                  <span className="font-mono font-black text-sm">
                    {formatMoney(
                      payingTicket.totalConfirmed || payingTicket.totalEstimated,
                      payingTicket.currency
                    )}
                  </span>
                </div>

                {payingTicket.preferredPaymentMethodLabelAr && (
                  <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-[11px] font-bold text-emerald-900 dark:text-emerald-200 flex flex-wrap items-center justify-between gap-2">
                    <span>وسيلة الدفع المفضلة من العميل: {payingTicket.preferredPaymentMethodLabelAr}</span>
                    {payingTicket.paymentReference && (
                      <span className="font-mono">
                        المرجع: <bdi dir="ltr">{payingTicket.paymentReference}</bdi>
                      </span>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="fld-walkingatequeuepanel-11" className="block font-bold mb-1">المبلغ المدفوع الآن</label>
                    <input id="fld-walkingatequeuepanel-11" name="fld_walkingatequeuepanel_12" aria-label="قيمة رقمية / Number"
                      type="number"
                      min="0"
                      step="any"
                      value={payAmountInput}
                      onChange={(e) => setPayAmountInput(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label htmlFor="fld-walkingatequeuepanel-13" className="block font-bold mb-1">المستلم من العميل (للباقي)</label>
                    <input id="fld-walkingatequeuepanel-13" name="fld_walkingatequeuepanel_14" aria-label="قيمة رقمية / Number"
                      type="number"
                      min="0"
                      step="any"
                      value={tenderedInput}
                      onChange={(e) => setTenderedInput(e.target.value)}
                      className="w-full rounded-xl border border-emerald-400 bg-transparent px-3 py-2 font-mono font-bold"
                    />
                  </div>
                </div>

                {Number(tenderedInput) > Number(payAmountInput) && (
                  <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-black flex justify-between">
                    <span>الباقي للعميل:</span>
                    <span className="font-mono">
                      {formatMoney(
                        Math.max(0, Number(tenderedInput) - Number(payAmountInput)),
                        payingTicket.currency
                      )}
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="fld-walkingatequeuepanel-15" className="block font-bold mb-1">الخزينة / البنك</label>
                    <select id="fld-walkingatequeuepanel-15" name="fld_walkingatequeuepanel_16" aria-label="اختيار / Select"
                      value={payTreasuryId}
                      onChange={(e) => setPayTreasuryId(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                    >
                      {treasuryAccounts.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.nameAr || t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="fld-walkingatequeuepanel-17" className="block font-bold mb-1">الصرف المخزني</label>
                    <select id="fld-walkingatequeuepanel-17" name="fld_walkingatequeuepanel_18" aria-label="اختيار / Select"
                      value={payFulfillmentMode}
                      onChange={(e) =>
                        setPayFulfillmentMode(
                          e.target.value as "DIRECT_COUNTER_DISPATCH" | "QUEUE_OUTBOUND_PICK"
                        )
                      }
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                    >
                      <option value="DIRECT_COUNTER_DISPATCH">صرف فوري مباشر</option>
                      <option value="QUEUE_OUTBOUND_PICK">أمر تجهيز عبر المستودع</option>
                    </select>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setPayingTicket(null)}
                    className="px-3 py-2 rounded-xl border border-slate-300 font-bold"
                  >
                    إلغاء
                  </button>
                  <button
                    type="submit"
                    disabled={busyId === payingTicket.id}
                    className="px-4 py-2 rounded-xl accent-bg font-black"
                  >
                    {busyId === payingTicket.id ? "جاري الترحيل..." : "تحصيل وإصدار الفاتورة وسند القبض"}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Chained Visit Session Groups Strip (2+ requests sharing the same visitSessionId) */}
          {chainedSessions.length > 0 && (
            <div className="space-y-2" data-testid="gate-chained-sessions-strip">
              {chainedSessions.map((grp) => {
                const isSessionBusy = busyId === `session-${grp.visitSessionId}`;
                return (
                  <div
                    key={grp.visitSessionId}
                    data-testid={`gate-session-group-${grp.visitSessionId}`}
                    className="p-3.5 rounded-2xl border-2 border-indigo-300 dark:border-indigo-700 bg-indigo-50/70 dark:bg-indigo-950/30 flex flex-wrap items-center justify-between gap-2.5"
                  >
                    <div className="space-y-0.5">
                      <div className="font-black text-xs text-indigo-900 dark:text-indigo-100 flex flex-wrap items-center gap-2">
                        <Layers className="w-4 h-4 text-indigo-600" />
                        <span>
                          جلسة #{grp.sessionIndex} • {grp.tickets.length} طلبات متسلسلة (
                          {grp.tickets.map((x) => x.queueToken).join(" + ")})
                        </span>
                        <span className="font-mono text-emerald-700 dark:text-emerald-300">
                          {formatMoney(grp.combinedTotal, grp.currency)}
                        </span>
                      </div>
                      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        العميل: {grp.tickets[0]?.customerName}
                        {grp.tickets[0]?.customerPhone ? ` (${grp.tickets[0].customerPhone})` : ""}
                      </div>
                    </div>
                    {!readOnly && grp.openCount > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isSessionBusy}
                          data-testid={`gate-session-open-separate-${grp.visitSessionId}`}
                          onClick={() =>
                            void handleConfirmSessionToDrafts(grp.visitSessionId, "SEPARATE")
                          }
                          className="px-3 py-1.5 rounded-xl border border-indigo-400 bg-white dark:bg-slate-900 text-indigo-800 dark:text-indigo-200 font-extrabold inline-flex items-center gap-1"
                        >
                          <FilePlus2 className="w-3.5 h-3.5" />
                          <span>فتح في {grp.openCount} تبويبات مستقلة</span>
                        </button>
                        <button
                          type="button"
                          disabled={isSessionBusy}
                          data-testid={`gate-session-merge-draft-${grp.visitSessionId}`}
                          onClick={() =>
                            void handleConfirmSessionToDrafts(grp.visitSessionId, "MERGED")
                          }
                          className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold inline-flex items-center gap-1"
                        >
                          <Layers className="w-3.5 h-3.5" />
                          <span>دمج الجلسة في فاتورة واحدة</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Live Walk-In Gate Tickets List */}
          {visibleTickets.length === 0 ? (
            <div className="card-surface rounded-2xl p-8 border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500">
              لا توجد تذاكر حالياً في هذا التصنيف. عند دخول عميل من شاشة الكشك `/portal/kiosk` ستظهر تذكرته هنا فوراً.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {visibleTickets.map((t) => {
                const badge = STATE_BADGE[t.gateState];
                const isBusy = busyId === t.id;
                return (
                  <div
                    key={t.id}
                    data-testid={`gate-ticket-card-${t.queueToken}`}
                    className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-black text-base text-emerald-700 dark:text-emerald-300">
                            {t.queueToken}
                          </span>
                          <span className="font-black text-sm">{t.customerName}</span>
                          {t.assistedMode && (
                            <span
                              data-testid={`gate-ticket-assisted-badge-${t.queueToken}`}
                              className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 text-[10px] font-extrabold"
                            >
                              مساعدة موظف{t.assistedByName ? `: ${t.assistedByName}` : ""}
                            </span>
                          )}
                          {(t.sessionTotalCount > 1 || t.sessionSequence > 1) && (
                            <span
                              data-testid={`gate-ticket-session-badge-${t.queueToken}`}
                              className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200 text-[10px] font-extrabold"
                            >
                              جلسة #{sessionNumberById.get(t.visitSessionId) || 1} • طلب{" "}
                              {t.sessionSequence}/{Math.max(t.sessionTotalCount, t.sessionSequence)}
                            </span>
                          )}
                          {t.stagingHint === "WAREHOUSE_STAGING" && (
                            <span className="px-1.5 py-0.5 rounded bg-cyan-100 text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200 text-[10px] font-bold">
                              تجهيز مستودع
                            </span>
                          )}
                          {t.isReturningCustomer && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                              عميل مسجل
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2 font-mono">
                          {t.customerPhone && <span>{t.customerPhone}</span>}
                          {t.customerAccountCode && <span>COA {t.customerAccountCode}</span>}
                          <span
                            className={`font-sans px-1.5 py-0.5 rounded text-[10px] font-bold ${t.screenMode === "GOODS_REGISTRATION_SCREEN"
                              ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200"
                              : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              }`}
                          >
                            {t.screenMode === "GOODS_REGISTRATION_SCREEN"
                              ? `شاشة تسجيل بضاعة · ${t.deviceLabel}`
                              : `بوابة دخول · ${t.deviceLabel}`}
                          </span>
                        </div>
                      </div>
                      <span className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold shrink-0 ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>

                    {t.preferredPaymentMethodLabelAr && (
                      <div
                        data-testid={`gate-ticket-payment-pref-${t.queueToken}`}
                        className="px-2.5 py-1.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-bold text-emerald-900 dark:text-emerald-200 flex flex-wrap items-center justify-between gap-2"
                      >
                        <span>تفضيل الدفع: {t.preferredPaymentMethodLabelAr}</span>
                        {t.paymentReference && (
                          <span className="font-mono">
                            مرجع: <bdi dir="ltr">{t.paymentReference}</bdi>
                          </span>
                        )}
                      </div>
                    )}

                    {t.lines.length > 0 && (
                      <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5 space-y-1 text-[11px]">
                        {t.lines.slice(0, 4).map((l, idx) => (
                          <div key={idx} className="flex justify-between gap-2">
                            <span className="truncate font-bold">
                              {l.description}{" "}
                              <span className="text-slate-500">
                                ({fmtNum(l.quantity)} {l.unitLabel}
                                {l.pricingMode === "AMOUNT" && l.requestedAmount
                                  ? ` · بمبلغ ${fmtNum(l.requestedAmount)}`
                                  : ""}
                                )
                              </span>
                            </span>
                            <span className="font-mono shrink-0">
                              {l.lineTotal > 0 ? fmtNum(l.lineTotal) : "خاص"}
                            </span>
                          </div>
                        ))}
                        {t.lines.length > 4 && (
                          <div className="text-[10px] text-slate-500">
                            + {t.lines.length - 4} أصناف أخرى
                          </div>
                        )}
                        <div className="pt-1 border-t border-slate-200 dark:border-slate-700 flex justify-between font-black">
                          <span>الإجمالي:</span>
                          <span className="font-mono text-emerald-700 dark:text-emerald-300">
                            {formatMoney(t.totalConfirmed || t.totalEstimated, t.currency)}
                          </span>
                        </div>
                      </div>
                    )}

                    {!readOnly && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {t.isWalkInGuest && (t.customerPhone || t.customerName) && (
                          <button
                            type="button"
                            disabled={Boolean(busyId)}
                            onClick={() => void handlePromoteGateWalkInCustomer(t)}
                            className="px-2.5 py-1.5 rounded-xl border border-emerald-400 text-emerald-800 dark:text-emerald-200 font-bold inline-flex items-center gap-1"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>إضافة كعميل دائم</span>
                          </button>
                        )}

                        {t.gateState === "PENDING_ENTRY_APPROVAL" && (
                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`gate-approve-entry-${t.queueToken}`}
                            onClick={() => void handleGateAction(t, "APPROVE_ENTRY")}
                            className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            <span>موافقة دخول</span>
                          </button>
                        )}

                        {["SELF_REGISTERED", "STAFF_CONFIRMED", "PREPARING", "READY_FOR_PAYMENT"].includes(
                          t.gateState
                        ) && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                data-testid={`gate-open-composer-${t.queueToken}`}
                                onClick={() =>
                                  t.linkedDraftId
                                    ? onOpenDraftInComposer(t.linkedDraftId)
                                    : void handleGateAction(t, "CONFIRM_TO_DRAFT")
                                }
                                className="px-3 py-1.5 rounded-xl border border-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 font-extrabold inline-flex items-center gap-1"
                              >
                                <FilePlus2 className="w-3.5 h-3.5" />
                                <span>فتح في البيع المباشر</span>
                              </button>
                              {t.gateState !== "PREPARING" && t.gateState !== "READY_FOR_PAYMENT" && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleGateAction(t, "UPDATE_STATUS", "PREPARING")
                                  }
                                  className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
                                >
                                  <Package className="w-3.5 h-3.5" />
                                  <span>جاري التجهيز</span>
                                </button>
                              )}
                              {t.gateState !== "READY_FOR_PAYMENT" && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleGateAction(t, "UPDATE_STATUS", "READY_FOR_PAYMENT")
                                  }
                                  className="px-2.5 py-1.5 rounded-xl border border-emerald-400 text-emerald-800 dark:text-emerald-300 font-bold inline-flex items-center gap-1"
                                >
                                  <Clock className="w-3.5 h-3.5" />
                                  <span>جاهز للدفع</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                data-testid={`gate-collect-pay-${t.queueToken}`}
                                onClick={() => {
                                  const amt = t.totalConfirmed || t.totalEstimated;
                                  setPayingTicket(t);
                                  setPayAmountInput(String(amt));
                                  setTenderedInput(String(amt));
                                }}
                                className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
                              >
                                <Banknote className="w-3.5 h-3.5" />
                                <span>تحصيل وطباعة الإيصال</span>
                              </button>
                            </>
                          )}

                        {t.gateState === "PAID_COLLECTED" && (
                          <>
                            <button
                              type="button"
                              onClick={() => printGateReceipt(t, "THERMAL_80MM")}
                              className="px-2.5 py-1.5 rounded-xl border border-slate-300 font-bold inline-flex items-center gap-1"
                            >
                              <Receipt className="w-3.5 h-3.5" />
                              <span>80mm</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => printGateReceipt(t, "A4_PORTRAIT")}
                              className="px-2.5 py-1.5 rounded-xl border border-slate-300 font-bold inline-flex items-center gap-1"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>A4 PDF</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => shareReceiptWhatsApp(t)}
                              className="px-2.5 py-1.5 rounded-xl bg-emerald-600 text-white font-bold inline-flex items-center gap-1"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>واتساب</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              data-testid={`gate-mark-exited-${t.queueToken}`}
                              onClick={() => void handleGateAction(t, "UPDATE_STATUS", "EXITED")}
                              className="px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-extrabold inline-flex items-center gap-1"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>تأكيد الخروج</span>
                            </button>
                          </>
                        )}

                        {!["PAID_COLLECTED", "EXITED", "CANCELLED"].includes(t.gateState) && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleGateAction(t, "UPDATE_STATUS", "CANCELLED")}
                            className="px-2 py-1.5 rounded-xl text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-bold inline-flex items-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>إلغاء</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      {confirmDialog}
    </div>
  );
}
