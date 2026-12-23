"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Clock,
  CopyPlus,
  Eye,
  Hand,
  Monitor,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import type {
  KioskLiveCartLine,
  KioskLiveStatus,
  KioskLiveStep,
  PublicKioskLiveTileView,
} from "@/lib/kiosk/kioskLiveSessionEngine";
import type { CatalogTypeaheadItem } from "@/lib/catalog/catalogSearchEngine";
import { resolveLineAmountPricing } from "@/lib/sales/amountPricingEngine";
import { fmtNum } from "@/lib/formulas";
import { formatMoney } from "@/lib/uiFormatters";

interface LiveKioskShadowWallProps {
  readOnly?: boolean;
  softHoldOnClone?: boolean;
  onOpenDraftInComposer: (draftId: string) => void;
  onRefreshQueue?: () => Promise<void>;
  onToast: (msg: string) => void;
}

const STATUS_META: Record<KioskLiveStatus, { labelAr: string; dotCls: string; badgeCls: string }> = {
  online: {
    labelAr: "نشط الآن",
    dotCls: "bg-emerald-500 animate-pulse",
    badgeCls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  },
  idle: {
    labelAr: "خامل",
    dotCls: "bg-slate-400",
    badgeCls: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  },
  stalled: {
    labelAr: "متوقف (يحتاج مساعدة)",
    dotCls: "bg-amber-500 animate-ping",
    badgeCls: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  },
  in_takeover: {
    labelAr: "تحت المساعدة",
    dotCls: "bg-indigo-500 animate-pulse",
    badgeCls: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200",
  },
};

const STEP_LABEL_AR: Record<KioskLiveStep, string> = {
  catalog: "تصفح الكتالوج",
  cart: "مراجعة السلة",
  checkout: "اختيار الدفع",
  receipt: "شاشة الإيصال",
};

function formatSecondsAgo(sec: number): string {
  if (sec < 5) return "الآن";
  if (sec < 60) return `منذ ${sec} ث`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `منذ ${mins} د`;
  return `منذ ${Math.floor(mins / 60)} س`;
}

let takeoverLineKeySeq = 0;
function nextTakeoverLineKey(): string {
  takeoverLineKeySeq += 1;
  return `tk-${takeoverLineKeySeq}-${Date.now().toString(36)}`;
}

export function LiveKioskShadowWall({
  readOnly = false,
  softHoldOnClone = true,
  onOpenDraftInComposer,
  onRefreshQueue,
  onToast,
}: LiveKioskShadowWallProps) {
  const [tiles, setTiles] = useState<PublicKioskLiveTileView[]>([]);
  const [canTakeOver, setCanTakeOver] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [loading, setLoading] = useState(false);

  // Selected tile for camera-like Live Shadow Panel
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [activeLeaseId, setActiveLeaseId] = useState<string | null>(null);
  const [leaseExpiresAt, setLeaseExpiresAt] = useState<string | null>(null);
  const [leaseConflictMsg, setLeaseConflictMsg] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Co-pilot inline editing draft state while staff holds the takeover lease
  const [editLines, setEditLines] = useState<KioskLiveCartLine[]>([]);
  const [editCustomerName, setEditCustomerName] = useState("");
  const [editCustomerPhone, setEditCustomerPhone] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editStagingHint, setEditStagingHint] = useState<"COUNTER_PICKUP" | "WAREHOUSE_STAGING">("COUNTER_PICKUP");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogHits, setCatalogHits] = useState<CatalogTypeaheadItem[]>([]);
  const [catalogSearching, setCatalogSearching] = useState(false);

  const activeLeaseRef = useRef<{ deviceId: string | null; leaseId: string | null }>({
    deviceId: null,
    leaseId: null,
  });

  useEffect(() => {
    activeLeaseRef.current = { deviceId: selectedDeviceId, leaseId: activeLeaseId };
  }, [selectedDeviceId, activeLeaseId]);

  const fetchTilesSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/sales/kiosk-live", { cache: "no-store" }).catch(() => null);
      if (!res?.ok) return;
      const d = (await res.json().catch(() => null)) as {
        tiles?: PublicKioskLiveTileView[];
        canTakeOver?: boolean;
      } | null;
      if (Array.isArray(d?.tiles)) setTiles(d.tiles);
      if (typeof d?.canTakeOver === "boolean") setCanTakeOver(d.canTakeOver);
    } finally {
      setLoading(false);
    }
  }, []);

  // Connect to tenant-scoped SSE live stream with automatic polling fallback
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void fetchTilesSnapshot();
    });

    let es: EventSource | null = null;
    if (typeof window !== "undefined" && typeof window.EventSource !== "undefined") {
      try {
        es = new EventSource("/api/sales/kiosk-live?stream=1");
        es.onopen = () => {
          if (active) setSseConnected(true);
        };
        es.addEventListener("kiosk_live", (evt) => {
          if (!active) return;
          try {
            const parsed = JSON.parse((evt as MessageEvent).data) as {
              tiles?: PublicKioskLiveTileView[];
              canTakeOver?: boolean;
            };
            if (Array.isArray(parsed.tiles)) setTiles(parsed.tiles);
            if (typeof parsed.canTakeOver === "boolean") setCanTakeOver(parsed.canTakeOver);
          } catch {
            // ignore malformed event
          }
        });
        es.onerror = () => {
          if (active) setSseConnected(false);
        };
      } catch {
        // Fallback polling continues cleanly when EventSource is unavailable
      }
    }

    // Light safety polling fallback when SSE disconnects or for fresh secondsSinceLastTouch
    const pollId = window.setInterval(() => {
      if (active) void fetchTilesSnapshot();
    }, 5000);

    return () => {
      active = false;
      es?.close();
      window.clearInterval(pollId);
    };
  }, [fetchTilesSnapshot]);

  const selectedTile = useMemo(
    () => (selectedDeviceId ? tiles.find((t) => t.deviceId === selectedDeviceId) || null : null),
    [tiles, selectedDeviceId]
  );

  // Sync read-only mirror into local editor state when opening a tile or before takeover
  const hydrateEditorFromTile = useCallback((tile: PublicKioskLiveTileView) => {
    setEditLines(tile.cartLines);
    setEditCustomerName(tile.customerName);
    setEditCustomerPhone(tile.customerPhone);
    setEditNotes(tile.notes);
    setEditStagingHint(tile.stagingHint);
  }, []);

  // Open camera-like Shadow View (logs KIOSK_SHADOW_OPEN & starts viewer presence heartbeat)
  const handleOpenShadowTile = useCallback(
    async (tile: PublicKioskLiveTileView) => {
      setSelectedDeviceId(tile.deviceId);
      setLeaseConflictMsg(null);
      hydrateEditorFromTile(tile);
      if (tile.takeover?.isMine && tile.takeover.sessionLeaseId) {
        setActiveLeaseId(tile.takeover.sessionLeaseId);
        setLeaseExpiresAt(tile.takeover.expiresAt);
      } else {
        setActiveLeaseId(null);
        setLeaseExpiresAt(null);
      }

      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SHADOW_OPEN", deviceId: tile.deviceId }),
      }).catch(() => null);
      if (res?.ok) {
        const d = (await res.json().catch(() => null)) as { tile?: PublicKioskLiveTileView } | null;
        if (d?.tile) {
          setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
          hydrateEditorFromTile(d.tile);
        }
      }
    },
    [hydrateEditorFromTile]
  );

  const handleCloseShadowPanel = useCallback(async () => {
    const devId = selectedDeviceId;
    const leaseId = activeLeaseId;
    setSelectedDeviceId(null);
    setActiveLeaseId(null);
    setLeaseExpiresAt(null);
    setLeaseConflictMsg(null);
    setCatalogQuery("");
    setCatalogHits([]);

    if (devId && leaseId) {
      await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_RELEASE",
          deviceId: devId,
          sessionLeaseId: leaseId,
          reason: "إغلاق لوحة المراقبة المباشرة",
        }),
      }).catch(() => null);
    }
    if (devId) {
      await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SHADOW_CLOSE", deviceId: devId }),
      }).catch(() => null);
    }
    void fetchTilesSnapshot();
  }, [selectedDeviceId, activeLeaseId, fetchTilesSnapshot]);

  // Keep shadow viewer presence & active takeover lease alive with 15s heartbeats
  useEffect(() => {
    if (!selectedDeviceId) return;
    const id = window.setInterval(() => {
      void fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SHADOW_HEARTBEAT", deviceId: selectedDeviceId }),
      }).catch(() => null);

      const curLease = activeLeaseRef.current.leaseId;
      if (curLease) {
        void fetch("/api/sales/kiosk-live", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "TAKEOVER_HEARTBEAT",
            deviceId: selectedDeviceId,
            sessionLeaseId: curLease,
          }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d: { expiresAt?: string } | null) => {
            if (d?.expiresAt) setLeaseExpiresAt(d.expiresAt);
          })
          .catch(() => null);
      }
    }, 15_000);
    return () => window.clearInterval(id);
  }, [selectedDeviceId]);

  // Acquire optimistic Co-Pilot Takeover lease
  async function handleAcquireTakeover() {
    if (!selectedTile || busyAction) return;
    setBusyAction("takeover_acquire");
    setLeaseConflictMsg(null);
    try {
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: selectedTile.deviceId }),
      });
      const d = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        heldBy?: string | null;
        sessionLeaseId?: string;
        expiresAt?: string;
        tile?: PublicKioskLiveTileView;
      };
      if (res.status === 409 || d.code === "LEASE_HELD") {
        setLeaseConflictMsg(
          d.error ||
            `الشاشة قيد المساعدة حالياً من قِبل (${d.heldBy || "موظف آخر"}) — تعذر الاستحواذ المتزامن.`
        );
        return;
      }
      if (!res.ok || !d.sessionLeaseId) {
        onToast(d.error || "تعذر تفعيل التحكم في شاشة الكشك");
        return;
      }
      setActiveLeaseId(d.sessionLeaseId);
      setLeaseExpiresAt(d.expiresAt || null);
      if (d.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
        hydrateEditorFromTile(d.tile);
      }
      onToast(`✅ تم تفعيل التحكم ومساعدة العميل على ${selectedTile.deviceLabel}`);
    } finally {
      setBusyAction(null);
    }
  }

  // Push co-pilot state patch to server & live kiosk screen
  async function pushTakeoverPatch(next: {
    cartLines?: KioskLiveCartLine[];
    customerName?: string;
    customerPhone?: string;
    notes?: string;
    stagingHint?: "COUNTER_PICKUP" | "WAREHOUSE_STAGING";
  }) {
    if (!selectedTile || !activeLeaseId) return;
    const res = await fetch("/api/sales/kiosk-live", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "TAKEOVER_PATCH",
        deviceId: selectedTile.deviceId,
        sessionLeaseId: activeLeaseId,
        ...next,
      }),
    }).catch(() => null);
    if (!res) return;
    const d = (await res.json().catch(() => ({}))) as {
      code?: string;
      error?: string;
      tile?: PublicKioskLiveTileView;
    };
    if (res.status === 409 || d.code === "LEASE_HELD") {
      setActiveLeaseId(null);
      setLeaseConflictMsg(d.error || "انتهت جلسة التحكم أو استحوذ عليها موظف آخر.");
      return;
    }
    if (d.tile) {
      setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
    }
  }

  async function handleReleaseTakeover() {
    if (!selectedTile || !activeLeaseId || busyAction) return;
    setBusyAction("takeover_release");
    try {
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_RELEASE",
          deviceId: selectedTile.deviceId,
          sessionLeaseId: activeLeaseId,
          reason: "إنهاء يدوي من الموظف",
        }),
      });
      const d = (await res.json().catch(() => ({}))) as { tile?: PublicKioskLiveTileView };
      setActiveLeaseId(null);
      setLeaseExpiresAt(null);
      if (d.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
      }
      onToast("تم إنهاء التحكم وإعادة الشاشة للعميل");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSubmitTakeoverOrder() {
    if (!selectedTile || !activeLeaseId || busyAction) return;
    setBusyAction("takeover_submit");
    try {
      // Flush latest edits before submitting
      await pushTakeoverPatch({
        cartLines: editLines,
        customerName: editCustomerName,
        customerPhone: editCustomerPhone,
        notes: editNotes,
        stagingHint: editStagingHint,
      });

      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_SUBMIT",
          deviceId: selectedTile.deviceId,
          sessionLeaseId: activeLeaseId,
        }),
      });
      const d = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        ticket?: { queueToken: string; requestNumber: string };
        tile?: PublicKioskLiveTileView;
      };
      if (!res.ok) {
        if (res.status === 409 && d.code === "LEASE_HELD") {
          setActiveLeaseId(null);
          setLeaseConflictMsg(d.error || "تعارض في جلسة التحكم.");
        } else {
          onToast(d.error || "تعذر إرسال طلب العميل");
        }
        return;
      }
      setActiveLeaseId(null);
      setLeaseExpiresAt(null);
      if (d.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
      }
      onToast(`✅ تم إرسال الطلب (${d.ticket?.queueToken || ""}) نيابةً عن العميل وعرض الإيصال على شاشة الكشك`);
      await onRefreshQueue?.();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCloneToDirectSales() {
    if (!selectedTile || busyAction) return;
    setBusyAction("clone_direct");
    try {
      if (activeLeaseId) {
        await pushTakeoverPatch({
          cartLines: editLines,
          customerName: editCustomerName,
          customerPhone: editCustomerPhone,
          notes: editNotes,
          stagingHint: editStagingHint,
        });
      }
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CLONE_TO_DIRECT_SALES",
          deviceId: selectedTile.deviceId,
          softHoldEnabled: softHoldOnClone,
        }),
      });
      const d = (await res.json().catch(() => ({}))) as {
        error?: string;
        draftId?: string;
        draftNumber?: string;
      };
      if (!res.ok || !d.draftId) {
        onToast(d.error || "تعذر نسخ سلة الكشك إلى فاتورة بيع مباشر");
        return;
      }
      onToast(`✅ تم نسخ السلة إلى مسودة بيع مباشر (${d.draftNumber || ""}) مع حفظ أسعار الكتالوج`);
      await handleCloseShadowPanel();
      onOpenDraftInComposer(d.draftId);
    } finally {
      setBusyAction(null);
    }
  }

  // Typeahead search for adding catalog items while in Take Over mode
  useEffect(() => {
    const q = catalogQuery.trim();
    if (!activeLeaseId || q.length < 1) {
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      setCatalogSearching(true);
      fetch(
        `/api/inventory/items?mode=typeahead&sectorType=COMMERCIAL&q=${encodeURIComponent(q)}&limit=12`,
        { cache: "no-store" }
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { items?: CatalogTypeaheadItem[] } | null) => {
          if (!cancelled) setCatalogHits(Array.isArray(d?.items) ? d.items : []);
        })
        .catch(() => null)
        .finally(() => {
          if (!cancelled) setCatalogSearching(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [catalogQuery, activeLeaseId]);

  const visibleCatalogHits = activeLeaseId && catalogQuery.trim().length > 0 ? catalogHits : [];

  function addCatalogHitToTakeoverCart(item: CatalogTypeaheadItem) {
    const tier = item.unitTiers[0] || {
      unitId: item.baseUnitId,
      unitCode: item.baseUnit.code,
      unitLabel: item.baseUnit.nameAr,
      multiplierToBase: 1,
      unitPrice: item.retailPrice || item.wholesalePrice || 0,
    };
    const nextLine: KioskLiveCartLine = {
      key: nextTakeoverLineKey(),
      itemId: item.id,
      sku: item.sku,
      description: item.nameAr,
      unitId: tier.unitId,
      unitCode: tier.unitCode,
      unitLabel: tier.unitLabel,
      customUnitLabel: "",
      factorToBase: tier.multiplierToBase || 1,
      pricingMode: "QTY",
      requestedAmount: null,
      quantity: 1,
      unitPrice: tier.unitPrice,
      lineTotal: tier.unitPrice,
      isUnlistedCustom: false,
      notes: "",
    };
    const nextLines = [...editLines, nextLine];
    setEditLines(nextLines);
    setCatalogQuery("");
    setCatalogHits([]);
    void pushTakeoverPatch({ cartLines: nextLines });
  }

  const displayedLines = activeLeaseId ? editLines : selectedTile?.cartLines || [];
  const displayedTotal = displayedLines.reduce(
    (s, l) => s + Math.round(l.quantity * l.unitPrice * 100) / 100,
    0
  );

  if (tiles.length === 0) return null;

  const counts = {
    online: tiles.filter((t) => t.status === "online").length,
    stalled: tiles.filter((t) => t.status === "stalled").length,
    in_takeover: tiles.filter((t) => t.status === "in_takeover").length,
    idle: tiles.filter((t) => t.status === "idle").length,
  };

  return (
    <div
      data-testid="kiosk-cctv-wall-strip"
      className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800 space-y-3"
    >
      {/* Compact CCTV Wall Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-black text-xs sm:text-sm">
          <Radio
            className={`w-4 h-4 ${
              sseConnected ? "text-emerald-600 animate-pulse" : "text-slate-400"
            }`}
          />
          <span>شاشات الكشك المباشرة ({tiles.length})</span>
          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 text-[10px] font-bold">
            نشط: {counts.online}
          </span>
          {counts.stalled > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 text-[10px] font-extrabold">
              متوقف: {counts.stalled}
            </span>
          )}
          {counts.in_takeover > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200 text-[10px] font-bold">
              مساعدة: {counts.in_takeover}
            </span>
          )}
          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 text-[10px] font-bold">
            خامل: {counts.idle}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void fetchTilesSnapshot()}
          disabled={loading}
          className="px-2.5 py-1 rounded-xl border border-slate-300 dark:border-slate-700 text-[11px] font-bold inline-flex items-center gap-1"
        >
          <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
          <span>تحديث البث</span>
        </button>
      </div>

      {/* Compact CCTV-Style Kiosk Tiles Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {tiles.map((tile) => {
          const st = STATUS_META[tile.status];
          const isSelected = selectedDeviceId === tile.deviceId;
          return (
            <button
              key={tile.deviceId}
              type="button"
              data-testid={`kiosk-live-tile-${tile.deviceId}`}
              onClick={() => void handleOpenShadowTile(tile)}
              className={`text-right rounded-2xl p-3 border transition space-y-2 ${
                isSelected
                  ? "border-emerald-500 ring-2 ring-emerald-500/25 bg-emerald-50/40 dark:bg-emerald-950/25"
                  : tile.status === "stalled"
                    ? "border-amber-400 bg-amber-50/40 dark:bg-amber-950/20 hover:border-amber-500"
                    : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/70 hover:border-emerald-400"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-black text-xs truncate flex items-center gap-1.5">
                    <Monitor className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="truncate">{tile.deviceLabel}</span>
                  </div>
                  <div className="text-[10px] text-slate-500 truncate mt-0.5">
                    {tile.warehouse} · {STEP_LABEL_AR[tile.activeStep]}
                  </div>
                </div>
                <span
                  className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-extrabold ${st.badgeCls}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${st.dotCls}`} />
                  <span>{st.labelAr}</span>
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] pt-1 border-t border-slate-100 dark:border-slate-800">
                <span className="inline-flex items-center gap-1 font-bold text-slate-600 dark:text-slate-300">
                  <ShoppingCart className="w-3 h-3 text-emerald-600" />
                  <span>{tile.cartCount} صنف</span>
                </span>
                <span className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                  {formatMoney(tile.cartTotal, tile.currency)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                <span className="inline-flex items-center gap-1 font-mono">
                  <Clock className="w-3 h-3" />
                  <span>{formatSecondsAgo(tile.secondsSinceLastTouch)}</span>
                </span>
                <span className="truncate font-bold">
                  {tile.takeover?.active
                    ? `مساعدة: ${tile.takeover.staffDisplay}`
                    : tile.customerName || "زائر نقدي"}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Camera-Like Live Shadow & Co-Pilot Takeover Panel */}
      {selectedTile && (
        <div
          data-testid="kiosk-live-shadow-panel"
          className="rounded-2xl border-2 border-emerald-400/80 dark:border-emerald-700 bg-slate-50/90 dark:bg-slate-900/90 p-4 space-y-3 shadow-lg"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-600 text-white text-[10px] font-black">
                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                <span>LIVE SHADOW</span>
              </span>
              <span className="font-black text-sm">{selectedTile.deviceLabel}</span>
              <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800">
                {selectedTile.deviceId}
              </span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${STATUS_META[selectedTile.status].badgeCls}`}>
                {STATUS_META[selectedTile.status].labelAr} · {STEP_LABEL_AR[selectedTile.activeStep]}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {!readOnly && canTakeOver && !activeLeaseId && (
                <button
                  type="button"
                  data-testid="kiosk-shadow-takeover-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleAcquireTakeover()}
                  className="px-3 py-1.5 rounded-xl accent-bg font-black text-xs inline-flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                >
                  <Hand className="w-3.5 h-3.5" />
                  <span>
                    {busyAction === "takeover_acquire"
                      ? "جاري التفعيل..."
                      : "التحكم ومساعدة العميل (Take Over)"}
                  </span>
                </button>
              )}
              {activeLeaseId && (
                <button
                  type="button"
                  data-testid="kiosk-shadow-release-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleReleaseTakeover()}
                  className="px-3 py-1.5 rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 font-extrabold text-xs inline-flex items-center gap-1"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>إنهاء التحكم</span>
                </button>
              )}
              {!readOnly && canTakeOver && (
                <button
                  type="button"
                  data-testid="kiosk-shadow-clone-btn"
                  disabled={Boolean(busyAction) || displayedLines.length === 0}
                  onClick={() => void handleCloneToDirectSales()}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs inline-flex items-center gap-1.5 disabled:opacity-45"
                >
                  <CopyPlus className="w-3.5 h-3.5" />
                  <span>
                    {busyAction === "clone_direct"
                      ? "جاري النسخ..."
                      : "نسخ إلى فاتورة بيع مباشر"}
                  </span>
                </button>
              )}
              <button
                type="button"
                aria-label="إغلاق عرض المراقبة"
                onClick={() => void handleCloseShadowPanel()}
                className="p-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {leaseConflictMsg && (
            <div
              data-testid="kiosk-shadow-lease-conflict"
              className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs font-bold flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{leaseConflictMsg}</span>
            </div>
          )}

          {/* Mirrored Context Telemetry Row */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <div className="p-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">البحث / التصنيف</div>
              <div className="font-bold truncate">
                {selectedTile.searchQuery || "—"} ({selectedTile.selectedCategory})
              </div>
            </div>
            <div className="p-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">
                العميل {selectedTile.customerMasked ? "(مقنّع)" : ""}
              </div>
              <div className="font-bold truncate">
                {selectedTile.customerName || "زائر نقدي"}{" "}
                {selectedTile.customerPhone ? `· ${selectedTile.customerPhone}` : ""}
              </div>
            </div>
            <div className="p-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">وسيلة الدفع المفضلة</div>
              <div className="font-bold truncate">
                {selectedTile.paymentChoice.labelAr || "غير محددة بعد"}
              </div>
            </div>
            <div className="p-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">آخر تفاعل / المشاهدون</div>
              <div className="font-mono font-bold flex items-center justify-between">
                <span>{formatSecondsAgo(selectedTile.secondsSinceLastTouch)}</span>
                <span className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                  <Eye className="w-3 h-3" />
                  {selectedTile.shadowViewersCount}
                </span>
              </div>
            </div>
          </div>

          {/* Active Takeover Co-Edit Bar */}
          {activeLeaseId && (
            <div
              data-testid="kiosk-shadow-takeover-controls"
              className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-black text-emerald-900 dark:text-emerald-200 inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>التحكم النشط — أي تعديل هنا ينعكس فوراً على شاشة الكشك أمام العميل</span>
                </span>
                {leaseExpiresAt && (
                  <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                    جلسة التحكم سارية تلقائياً
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <input
                  type="text"
                  value={editCustomerName}
                  onChange={(e) => {
                    setEditCustomerName(e.target.value);
                    void pushTakeoverPatch({ customerName: e.target.value });
                  }}
                  placeholder="اسم العميل (اختياري)"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                />
                <input
                  type="tel"
                  dir="ltr"
                  value={editCustomerPhone}
                  onChange={(e) => {
                    setEditCustomerPhone(e.target.value);
                    void pushTakeoverPatch({ customerPhone: e.target.value });
                  }}
                  placeholder="جوال العميل (اختياري)"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-right font-bold"
                />
                <select
                  aria-label="توجيه التجهيز"
                  value={editStagingHint}
                  onChange={(e) => {
                    const next =
                      e.target.value === "WAREHOUSE_STAGING"
                        ? "WAREHOUSE_STAGING"
                        : "COUNTER_PICKUP";
                    setEditStagingHint(next);
                    void pushTakeoverPatch({ stagingHint: next });
                  }}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                >
                  <option value="COUNTER_PICKUP">استلام مباشر من الكاشير</option>
                  <option value="WAREHOUSE_STAGING">تجهيز عبر المستودع</option>
                </select>
              </div>

              {/* Quick Catalog Search to Add Items into Customer's Kiosk Cart */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  data-testid="kiosk-takeover-catalog-search"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder="أضف صنفاً من الكتالوج مباشرة لسلة العميل على الكشك..."
                  className="w-full rounded-xl border border-emerald-400 dark:border-emerald-700 bg-white dark:bg-slate-900 pr-8 pl-3 py-1.5 text-xs font-bold"
                />
                {catalogSearching && (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 absolute left-2.5 top-1/2 -translate-y-1/2" />
                )}
              </div>
              {visibleCatalogHits.length > 0 && (
                <div className="max-h-36 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {visibleCatalogHits.map((hit) => (
                    <button
                      key={hit.id}
                      type="button"
                      onClick={() => addCatalogHitToTakeoverCart(hit)}
                      className="w-full px-3 py-1.5 text-right hover:bg-emerald-50 dark:hover:bg-emerald-950/30 flex items-center justify-between gap-2"
                    >
                      <span className="font-bold truncate">
                        <Plus className="w-3 h-3 inline ml-1 text-emerald-600" />
                        {hit.nameAr}{" "}
                        <span className="font-mono text-[10px] text-slate-500">({hit.sku})</span>
                      </span>
                      <span className="font-mono font-black text-emerald-700 dark:text-emerald-300 shrink-0">
                        {fmtNum(hit.unitTiers[0]?.unitPrice || hit.retailPrice || 0)}{" "}
                        {selectedTile.currency}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Mirrored Cart Lines Table (Supports QTY & AMOUNT co-edit while keeping catalog unitPrice immutable) */}
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            {displayedLines.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">
                سلة العميل على شاشة الكشك فارغة حالياً.
              </div>
            ) : (
              <table className="w-full text-right text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500">
                    <th className="p-2">الصنف</th>
                    <th className="p-2">الوحدة</th>
                    <th className="p-2">النمط / الكمية أو المبلغ</th>
                    <th className="p-2">سعر الكتالوج</th>
                    <th className="p-2">الإجمالي</th>
                    {activeLeaseId && <th className="p-2" />}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {displayedLines.map((line) => (
                    <tr key={line.key}>
                      <td className="p-2 font-bold">
                        {line.description}
                        {line.sku && (
                          <span className="mr-1.5 font-mono text-[10px] text-slate-400">
                            {line.sku}
                          </span>
                        )}
                      </td>
                      <td className="p-2 text-slate-600 dark:text-slate-300">{line.unitLabel}</td>
                      <td className="p-2">
                        {activeLeaseId ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <div className="inline-flex rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden text-[9px] font-extrabold">
                              <button
                                type="button"
                                onClick={() => {
                                  const nextLines = editLines.map((l) =>
                                    l.key === line.key
                                      ? { ...l, pricingMode: "QTY" as const, requestedAmount: null }
                                      : l
                                  );
                                  setEditLines(nextLines);
                                  void pushTakeoverPatch({ cartLines: nextLines });
                                }}
                                className={`px-1.5 py-0.5 ${line.pricingMode !== "AMOUNT" ? "accent-bg" : ""}`}
                              >
                                كمية
                              </button>
                              <button
                                type="button"
                                disabled={!(line.unitPrice > 0)}
                                onClick={() => {
                                  const initAmt =
                                    line.requestedAmount && line.requestedAmount > 0
                                      ? line.requestedAmount
                                      : Math.round(line.quantity * line.unitPrice * 100) / 100;
                                  const calc = resolveLineAmountPricing({
                                    pricingMode: "AMOUNT",
                                    unitPrice: line.unitPrice,
                                    requestedAmount: initAmt,
                                    factorToBase: line.factorToBase,
                                  });
                                  const nextLines = editLines.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          pricingMode: "AMOUNT" as const,
                                          requestedAmount: initAmt,
                                          quantity: calc.ok ? calc.derivedQty : l.quantity,
                                          lineTotal: calc.ok ? calc.effectiveLineTotal : l.lineTotal,
                                        }
                                      : l
                                  );
                                  setEditLines(nextLines);
                                  void pushTakeoverPatch({ cartLines: nextLines });
                                }}
                                className={`px-1.5 py-0.5 disabled:opacity-40 ${line.pricingMode === "AMOUNT" ? "accent-bg" : ""}`}
                              >
                                بالمبلغ
                              </button>
                            </div>
                            {line.pricingMode === "AMOUNT" ? (
                              <input
                                type="number"
                                min="0.01"
                                step="any"
                                value={line.requestedAmount ?? ""}
                                onChange={(e) => {
                                  const rawAmt = Math.max(0, Number(e.target.value) || 0);
                                  const calc = resolveLineAmountPricing({
                                    pricingMode: "AMOUNT",
                                    unitPrice: line.unitPrice,
                                    requestedAmount: rawAmt,
                                    factorToBase: line.factorToBase,
                                  });
                                  const nextLines = editLines.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          requestedAmount: rawAmt,
                                          quantity: calc.ok ? calc.derivedQty : l.quantity,
                                          lineTotal: calc.ok ? calc.effectiveLineTotal : l.lineTotal,
                                        }
                                      : l
                                  );
                                  setEditLines(nextLines);
                                  void pushTakeoverPatch({ cartLines: nextLines });
                                }}
                                className="w-20 rounded-lg border border-emerald-400 bg-transparent px-1.5 py-0.5 font-mono text-center font-bold"
                              />
                            ) : (
                              <input
                                type="number"
                                min="0.01"
                                step="any"
                                value={line.quantity}
                                onChange={(e) => {
                                  const q = Math.max(0.01, Number(e.target.value) || 0.01);
                                  const nextLines = editLines.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          quantity: q,
                                          lineTotal: Math.round(q * l.unitPrice * 100) / 100,
                                        }
                                      : l
                                  );
                                  setEditLines(nextLines);
                                  void pushTakeoverPatch({ cartLines: nextLines });
                                }}
                                className="w-16 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-0.5 font-mono text-center font-bold"
                              />
                            )}
                            {line.pricingMode === "AMOUNT" && (
                              <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                                ≈ {fmtNum(line.quantity)}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="font-mono font-bold">
                            {fmtNum(line.quantity)}
                            {line.pricingMode === "AMOUNT" && line.requestedAmount ? (
                              <span className="mr-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 text-[10px]">
                                بالمبلغ {fmtNum(line.requestedAmount)}
                              </span>
                            ) : null}
                          </span>
                        )}
                      </td>
                      <td className="p-2 font-mono text-slate-600 dark:text-slate-300">
                        {fmtNum(line.unitPrice)}
                      </td>
                      <td className="p-2 font-mono font-black text-emerald-700 dark:text-emerald-300">
                        {fmtNum(Math.round(line.quantity * line.unitPrice * 100) / 100)}
                      </td>
                      {activeLeaseId && (
                        <td className="p-2">
                          <button
                            type="button"
                            aria-label="حذف السطر"
                            onClick={() => {
                              const nextLines = editLines.filter((l) => l.key !== line.key);
                              setEditLines(nextLines);
                              void pushTakeoverPatch({ cartLines: nextLines });
                            }}
                            className="p-1 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="text-xs font-black">
              الإجمالي المباشر:{" "}
              <span className="font-mono text-sm text-emerald-700 dark:text-emerald-300">
                {formatMoney(displayedTotal, selectedTile.currency)}
              </span>
            </div>
            {activeLeaseId && (
              <button
                type="button"
                data-testid="kiosk-shadow-submit-order-btn"
                disabled={Boolean(busyAction) || displayedLines.length === 0}
                onClick={() => void handleSubmitTakeoverOrder()}
                className="px-4 py-2 rounded-xl accent-bg font-black text-xs inline-flex items-center gap-1.5 shadow-sm disabled:opacity-45"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {busyAction === "takeover_submit"
                    ? "جاري إرسال الطلب..."
                    : "إرسال الطلب نيابةً عن العميل"}
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
