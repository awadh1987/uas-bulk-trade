"use client";

import { useId, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import {
  clearIntentIdempotencyKey,
  getIntentIdempotencyKey,
} from "@/lib/idempotencyClient";
import {
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  PackageCheck,
  Printer,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Truck,
} from "lucide-react";
import { BarcodeScannerControl } from "@/components/barcode/BarcodeScannerControl";
import { fmtNum } from "@/lib/formulas";
import { useActiveWarehouseScope } from "@/hooks/useActiveWarehouseScope";
import { formatIsoToDmy, formatRefreshTimestamp } from "@/lib/uiFormatters";
import { printUasDocument } from "@/lib/print/uasDocumentPrinter";
import {
  BulkRowCheckbox,
  BulkSelectMasterBar,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";

interface Core2OpsPanelProps {
  onOpenCatalogPricing?: () => void;
  onToast: (msg: string) => void;
  onRefreshState?: () => Promise<void>;
}

function nextCore2IdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `c2-${crypto.randomUUID()}`;
  }
  return `c2-${Date.now()}`;
}

interface TriageLineView {
  id: string;
  itemId: string | null;
  itemTitle: string;
  requestedQty: number;
  confirmedQty: number | null;
  unitLabel: string;
  multiplierToBase: number;
  baseQty: number;
  unitPrice: number;
  lineTotal: number;
  saleMode: string;
  availableBaseQty?: number;
}

interface TriageOrderView {
  id: string;
  requestNumber: string;
  submissionType: string;
  lifecycleStatus: string;
  lifecycleLabelAr: string;
  fulfillmentLabelAr: string;
  requestedDeliveryDateDmy: string | null;
  deliveryAddress: string | null;
  totalEstimated: number;
  totalConfirmed: number;
  currency: string;
  createdAtDisplay: string;
  clientAccount?: { fullName: string; phone: string } | null;
  lines: TriageLineView[];
}

interface InboundPoView {
  id: string;
  poNumber: string;
  vendorId: string;
  workflowStatus: string;
  grandTotal: number;
  currency: string;
  createdAtDisplay: string;
  vendor?: { nameAr: string } | null;
  goodsReceipts: Array<{
    id: string;
    grnNumber: string;
    status: string;
    receivedTotal: number;
    orderedTotalQty?: number | null;
    receivedTotalQty?: number | null;
    qtyVariance?: number | null;
    hasVariance?: boolean;
    deliveryNoteRef?: string | null;
    shipmentRef?: string | null;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
    journalEntryId: string | null;
  }>;
  bills: Array<{ id: string; billNumber: string; totalAmount: number; balanceDue: number; status: string }>;
}

interface OutboundOrderView {
  id: string;
  outboundNumber: string;
  requestId: string;
  warehouseId: string;
  status: string;
  hasUnitSplit: boolean;
  hasShortPick: boolean;
  shortPickReason: string | null;
  order?: { requestNumber: string; clientAccount?: { fullName: string } | null } | null;
  lines: Array<{
    requestLineId: string;
    itemId: string;
    itemTitle: string;
    unitLabel: string;
    multiplierToBase: number;
    reservedBaseQty: number;
    pickedBaseQty: number;
    locationPath?: string | null;
    suggestedBatchCode?: string | null;
    suggestedExpiresAt?: string | null;
  }>;
}

interface DispatchTripView {
  id: string;
  tripNumber: string;
  manifestNumber: string;
  status: string;
  driverName: string;
  vehicleInfo: string;
  plannedAtDisplay: string;
  departedAtDisplay: string | null;
  completedAtDisplay: string | null;
  outboundOrderIds: string[];
  manifest?: { stops?: Array<{ requestNumber?: string; clientName?: string; expectedTotal?: number; address?: string }> };
}

interface OpsReturnView {
  id: string;
  returnNumber: string;
  orderNumber: string | null;
  requestKind: string;
  status: string;
  qcStatus: string;
  settlementPreference: string;
  settlementStatus: string;
  reasonCode: string;
  totalRequested: number;
  approvedAmount: number;
  currency: string;
  createdAtDisplay: string;
  client?: { fullName: string; phone: string } | null;
  lines: Array<{ requestLineId: string; itemTitle: string; returnBaseQty: number }>;
}

type Core2SubTab = "triage" | "inbound" | "outbound" | "dispatch" | "returns";

const OUTBOUND_STATUS_AR: Record<string, string> = {
  pending_pick: "بانتظار الالتقاط",
  picking: "قيد التجهيز والتعبئة",
  packed_staged: "مغلف ومجهز للشحن",
  dispatched: "تم الشحن",
  delivered: "مسلّم",
  partial_return: "تسليم جزئي",
  cancelled: "ملغى",
};

const TRIP_STATUS_AR: Record<string, string> = {
  trip_planned: "رحلة مخططة",
  in_transit: "في الطريق",
  delivered: "مسلّمة بالكامل",
  partial_return: "تسليم جزئي ومرتجع",
  cancelled: "ملغاة",
};

const PO_STATUS_AR: Record<string, string> = {
  po_draft: "مسودة أمر شراء",
  po_sent: "مُرسل للمورد",
  grn_receiving: "استلام قيد الفحص",
  grn_posted: "مستلم ومقيد مخزنياً",
  cancelled: "ملغى",
};

export function CommercialCore2OpsPanel({
  onOpenCatalogPricing,
  onToast,
  onRefreshState,
}: Core2OpsPanelProps) {
  const formUid = useId();
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");
  const intentKeysRef = useRef(new Map<string, string>());
  const [opsBusy, setOpsBusy] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [tab, setTab] = useState<Core2SubTab>(() => {
    if (typeof window !== "undefined") {
      const stored = window.sessionStorage.getItem("uas_core2_subtab");
      if (
        stored === "triage" ||
        stored === "inbound" ||
        stored === "outbound" ||
        stored === "dispatch" ||
        stored === "returns"
      ) {
        return stored;
      }
    }
    return "triage";
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (
        detail === "triage" ||
        detail === "inbound" ||
        detail === "outbound" ||
        detail === "dispatch" ||
        detail === "returns"
      ) {
        setTab(detail);
      }
    };
    window.addEventListener("uas:core2-subtab", handler);
    return () => window.removeEventListener("uas:core2-subtab", handler);
  }, []);
  const [loading, setLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");

  const [triageOrders, setTriageOrders] = useState<TriageOrderView[]>([]);
  const [vendors, setVendors] = useState<Array<{ id: string; code: string; nameAr: string }>>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<InboundPoView[]>([]);
  const [warehouseScope] = useActiveWarehouseScope();
  const [outboundOrders, setOutboundOrders] = useState<OutboundOrderView[]>([]);
  const [trips, setTrips] = useState<DispatchTripView[]>([]);
  const [readyOutbounds, setReadyOutbounds] = useState<OutboundOrderView[]>([]);
  const [returnsQueue, setReturnsQueue] = useState<OpsReturnView[]>([]);

  const visibleOutboundOrders = useMemo(
    () =>
      warehouseScope === "ALL"
        ? outboundOrders
        : outboundOrders.filter((o) => !o.warehouseId || o.warehouseId === warehouseScope),
    [outboundOrders, warehouseScope]
  );

  // Quick PO creation state
  const [poVendorId, setPoVendorId] = useState("");
  const [poItemId, setPoItemId] = useState("");
  const [poDesc, setPoDesc] = useState("");
  const [poQty, setPoQty] = useState("10");
  const [poPrice, setPoPrice] = useState("1500");
  const [catalogItems, setCatalogItems] = useState<
    Array<{ id: string; sku: string; nameAr: string; purchasePrice?: number | string; wholesalePrice?: number | string }>
  >([]);

  // Collapsible GRN receiving state (manifest, location, batch, expiry)
  const [grnTargetPoId, setGrnTargetPoId] = useState<string | null>(null);
  const [grnDeliveryNote, setGrnDeliveryNote] = useState("");
  const [grnShipmentRef, setGrnShipmentRef] = useState("");
  const [grnWhZone, setGrnWhZone] = useState("");
  const [grnZoneLoc, setGrnZoneLoc] = useState("");
  const [grnZoneBin, setGrnZoneBin] = useState("");
  const [grnBatchCode, setGrnBatchCode] = useState("");
  const [grnExpiresAt, setGrnExpiresAt] = useState("");
  const [grnPalletCount, setGrnPalletCount] = useState("");
  const [grnCartonCount, setGrnCartonCount] = useState("");

  // Quick trip creation state
  const [selectedOutIds, setSelectedOutIds] = useState<string[]>([]);
  const [driverName, setDriverName] = useState("");
  const [vehicleInfo, setVehicleInfo] = useState("");
  const [bulkCore2Busy, setBulkCore2Busy] = useState(false);

  const triageBulk = useBulkSelection(useMemo(() => triageOrders.map((o) => o.id), [triageOrders]));
  const inboundBulk = useBulkSelection(useMemo(() => purchaseOrders.map((p) => p.id), [purchaseOrders]));
  const outboundBulk = useBulkSelection(useMemo(() => visibleOutboundOrders.map((o) => o.id), [visibleOutboundOrders]));
  const tripsBulk = useBulkSelection(useMemo(() => trips.map((t) => t.id), [trips]));

  const loadCore2 = useCallback(async (manual = false) => {
    setLoading(true);
    try {
      const [tRes, iRes, oRes, dRes, rRes, cRes] = await Promise.all([
        fetch("/api/ops/triage", { cache: "no-store" }),
        fetch("/api/ops/inbound", { cache: "no-store" }),
        fetch("/api/ops/outbound", { cache: "no-store" }),
        fetch("/api/ops/dispatch", { cache: "no-store" }),
        fetch("/api/ops/returns", { cache: "no-store" }),
        fetch("/api/ops/inventory/control", { cache: "no-store" }),
      ]);
      if (cRes.ok) {
        const d = (await cRes.json()) as { items?: typeof catalogItems };
        setCatalogItems(d.items || []);
      }
      if (tRes.ok) {
        const d = (await tRes.json()) as { requests?: TriageOrderView[] };
        setTriageOrders(d.requests || []);
      }
      if (iRes.ok) {
        const d = (await iRes.json()) as {
          vendors?: Array<{ id: string; code: string; nameAr: string }>;
          purchaseOrders?: InboundPoView[];
        };
        setVendors(d.vendors || []);
        setPurchaseOrders(d.purchaseOrders || []);
        if (d.vendors?.[0]) {
          const firstId = d.vendors[0].id;
          setPoVendorId((prev) => prev || firstId);
        }
      }
      if (oRes.ok) {
        const d = (await oRes.json()) as { outboundOrders?: OutboundOrderView[] };
        setOutboundOrders(d.outboundOrders || []);
      }
      if (dRes.ok) {
        const d = (await dRes.json()) as { trips?: DispatchTripView[]; readyOutboundOrders?: OutboundOrderView[] };
        setTrips(d.trips || []);
        setReadyOutbounds(d.readyOutboundOrders || []);
      }
      if (rRes.ok) {
        const d = (await rRes.json()) as { returns?: OpsReturnView[] };
        setReturnsQueue(d.returns || []);
      }
      setLastRefreshedAt(new Date().toISOString());
      if (manual) onToast("✅ تم تحديث لوحة عمليات الإمداد والتجهيز والتسليم (Core 2)");
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadCore2(false);
    });
    return () => {
      active = false;
    };
  }, [loadCore2]);

  const callOps = async (url: string, method: "POST" | "PATCH", body: Record<string, unknown>) => {
    if (opsBusy) return;
    const opFp = JSON.stringify({ url, method, body });
    const idempKey = getIntentIdempotencyKey(intentKeysRef.current, opFp, "c2");
    setOpsBusy(true);
    try {
      const res = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempKey,
        },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم التنفيذ" : data.error || "تعذر تنفيذ العملية");
      if (res.ok) {
        clearIntentIdempotencyKey(intentKeysRef.current, opFp);
        await Promise.all([loadCore2(false), onRefreshState?.()]);
      }
    } catch {
      onToast("⚠️ خطأ في الاتصال أثناء تنفيذ العملية");
    } finally {
      setOpsBusy(false);
    }
  };

  const callOpsSilent = async (url: string, method: "POST" | "PATCH", body: Record<string, unknown>) => {
    const res = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": nextCore2IdempotencyKey(),
      },
      body: JSON.stringify(body),
    });
    return res.ok;
  };

  const runBatchOps = async (
    items: Array<{ url: string; method: "POST" | "PATCH"; body: Record<string, unknown> }>,
    successLabel: string,
    clearFn: () => void
  ) => {
    if (items.length === 0) {
      onToast("لا توجد عناصر مؤهلة ضمن التحديد الحالي");
      return;
    }
    setBulkCore2Busy(true);
    try {
      let okCount = 0;
      for (const item of items) {
        if (await callOpsSilent(item.url, item.method, item.body)) okCount += 1;
      }
      onToast(`✅ ${successLabel}: ${okCount} من ${items.length}`);
      clearFn();
      await Promise.all([loadCore2(false), onRefreshState?.()]);
    } finally {
      setBulkCore2Busy(false);
    }
  };

  const printManifest = (t: DispatchTripView) => {
    const stops = t.manifest?.stops || [];
    void printUasDocument({
      titleAr: `بيان شحن وتوزيع (${t.manifestNumber})`,
      titleEn: `Dispatch Manifest ${t.manifestNumber}`,
      documentNumber: t.tripNumber,
      currency: "YER",
      status: "POSTED",
      format: "A4_PORTRAIT",
      printedBy: `${t.driverName} / ${t.vehicleInfo}`,
      tables: [
        {
          headingAr: "محطات التوصيل",
          columns: [
            { key: "req", labelAr: "رقم الطلب" },
            { key: "client", labelAr: "العميل" },
            { key: "addr", labelAr: "العنوان / الاستلام" },
            { key: "amt", labelAr: "القيمة المتوقعة", numeric: true },
          ],
          rows: stops.map((s) => ({
            req: s.requestNumber || "",
            client: s.clientName || "",
            addr: s.address || "",
            amt: fmtNum(Number(s.expectedTotal || 0)),
          })),
        },
      ],
    });
  };

  return (
    <div dir="rtl" className="space-y-4 pb-24 text-xs">
      <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-slate-900 dark:text-white">
            محرك سلسلة الإمداد والعمليات الموحدة (Core 2)
          </h3>
          <p className="text-[11px] text-slate-500">
            فرز طلبات العملاء وترقية الأصناف ← الشراء والاستلام (<bdi dir="ltr">PO / GRN</bdi>) ← السحب والتجزئة (<bdi dir="ltr">Split</bdi>) ← الرحلات وإثبات التسليم ← معالجة المرتجعات والقيود
          </p>
          {lastRefreshedAt && (
            <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold mt-1">
              {formatRefreshTimestamp(lastRefreshedAt)} ({formatIsoToDmy(lastRefreshedAt)})
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowScanner((v) => !v)}
            className={`px-3 py-2 rounded-xl border font-bold inline-flex items-center gap-1.5 ${
              showScanner
                ? "border-indigo-500 bg-indigo-50 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200"
                : "border-indigo-300 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
            }`}
          >
            <ScanBarcode className="w-3.5 h-3.5" />
            <span>ماسح الباركود (GRN / Pick / POD)</span>
          </button>
          <button
            type="button"
            data-testid="core2-open-catalog-pricing-btn"
            onClick={() => {
              if (onOpenCatalogPricing) {
                onOpenCatalogPricing();
                return;
              }
              if (typeof window !== "undefined") {
                window.sessionStorage.setItem("uas_inventory_section", "catalog");
                window.dispatchEvent(new CustomEvent("uas:inventory-section", { detail: "catalog" }));
              }
            }}
            className="px-3 py-2 rounded-xl border border-emerald-400 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
          >
            <Boxes className="w-3.5 h-3.5" />
            <span>الكتالوج والتسعير الموحد</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadCore2(true)}
            className="px-3.5 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {[
          { id: "triage" as const, label: `معالجة طلبات الشراء (${triageOrders.length})`, Icon: ClipboardCheck },
          { id: "inbound" as const, label: `المشتريات والوارد (${purchaseOrders.length})`, Icon: Boxes },
          { id: "outbound" as const, label: `التجهيز والتجزئة (${visibleOutboundOrders.length})`, Icon: PackageCheck },
          { id: "dispatch" as const, label: `الرحلات والبيانات (${trips.length})`, Icon: Truck },
          { id: "returns" as const, label: `المرتجعات والخصومات (${returnsQueue.length})`, Icon: RotateCcw },
        ].map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3 py-2 rounded-xl font-extrabold inline-flex items-center gap-1.5 ${tab === id ? "accent-bg shadow-sm" : "card-surface border border-slate-200 dark:border-slate-700"
              }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {showScanner && (
        <BarcodeScannerControl
          defaultMode={
            tab === "inbound"
              ? "GRN_RECEIVE"
              : tab === "outbound"
                ? "PICK_PACK"
                : tab === "dispatch"
                  ? "DISPATCH_POD"
                  : tab === "returns"
                    ? "RETURN_QC"
                    : "LOOKUP_ONLY"
          }
          onOperationCompleted={async () => {
            await Promise.all([loadCore2(false), onRefreshState?.()]);
          }}
          onToast={onToast}
        />
      )}

      {tab === "triage" && (
        <div className="space-y-3">
          {triageOrders.length > 0 && (
            <BulkSelectMasterBar
              visibleCount={triageOrders.length}
              selectedCount={triageBulk.selectedCount}
              allVisibleSelected={triageBulk.allVisibleSelected}
              someVisibleSelected={triageBulk.someVisibleSelected}
              onToggleAllVisible={triageBulk.toggleAllVisible}
              onClearSelection={triageBulk.clearSelection}
              itemLabelPlural="طلب"
              testIdPrefix="core2-triage"
            />
          )}
          {triageOrders.map((o) => (
            <div
              key={o.id}
              className={`card-surface rounded-2xl p-4 border space-y-2 transition ${triageBulk.isSelected(o.id)
                ? "border-emerald-500 ring-1 ring-emerald-500/30"
                : "border-slate-200 dark:border-slate-700"
                }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <BulkRowCheckbox
                    rowId={o.id}
                    label={`طلب ${o.requestNumber}`}
                    checked={triageBulk.isSelected(o.id)}
                    onToggle={triageBulk.toggleOne}
                    uidPrefix={`${formUid}-tri`}
                  />
                  <span className="font-mono font-black px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">{o.requestNumber}</span>
                  <span className="font-extrabold">{o.clientAccount?.fullName || "عميل"}</span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                    {o.lifecycleLabelAr}
                  </span>
                  <span className="text-slate-500">{o.fulfillmentLabelAr}</span>
                </div>
                <span className="font-black text-sm">{fmtNum(o.totalConfirmed || o.totalEstimated)} {o.currency}</span>
              </div>
              <div className="space-y-1">
                {o.lines.map((l) => (
                  <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-50 dark:bg-slate-900/50 rounded-xl px-3 py-1.5">
                    <span>
                      {l.itemTitle} — {l.requestedQty} {l.unitLabel} ({l.baseQty} أساسي)
                      {!l.itemId && <span className="text-amber-600 font-bold mr-2">[غير مربوط بـ SKU]</span>}
                    </span>
                    <div className="flex items-center gap-2">
                      {!l.itemId && ["submitted", "under_review"].includes(o.lifecycleStatus) && (
                        <button
                          type="button"
                          onClick={() =>
                            void callOps("/api/ops/triage", "POST", {
                              action: "MAP_OR_PROMOTE_LINE",
                              requestId: o.id,
                              lineId: l.id,
                              mode: "PROMOTE_NEW_SKU",
                              nameAr: l.itemTitle,
                              multiplierToBase: l.multiplierToBase,
                              unitPrice: l.unitPrice,
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold"
                        >
                          ترقية إلى الكتالوج
                        </button>
                      )}
                      <span>{fmtNum(l.lineTotal)}</span>
                    </div>
                  </div>
                ))}
              </div>
              {["submitted", "under_review"].includes(o.lifecycleStatus) && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void callOps("/api/ops/triage", "PATCH", { action: "CONFIRM_ORDER", requestId: o.id })}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-extrabold inline-flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>اعتماد وحجز المخزون</span>
                  </button>
                </div>
              )}
            </div>
          ))}
          <StickyBulkActionBar
            selectedCount={triageBulk.selectedCount}
            onClearSelection={triageBulk.clearSelection}
            busy={bulkCore2Busy}
            itemLabelPlural="طلب"
            actions={[
              {
                id: "tri-confirm",
                label: "اعتماد وحجز المخزون للمحدد",
                tone: "primary",
                icon: <CheckCircle2 className="w-3.5 h-3.5" />,
                onClick: () =>
                  runBatchOps(
                    triageOrders
                      .filter((o) => triageBulk.selectedSet.has(o.id) && ["submitted", "under_review"].includes(o.lifecycleStatus))
                      .map((o) => ({
                        url: "/api/ops/triage",
                        method: "PATCH",
                        body: { action: "CONFIRM_ORDER", requestId: o.id },
                      })),
                    "تم اعتماد وحجز المخزون",
                    triageBulk.clearSelection
                  ),
              },
            ]}
          />
        </div>
      )}

      {tab === "inbound" && (
        <div className="space-y-3">
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-6 gap-2 items-end">
            <div>
              <label htmlFor={`${formUid}-f1`} className="block font-bold mb-1">المورد</label>
              <select id={`${formUid}-f1`} name="select_field_1" value={poVendorId} onChange={(e) => setPoVendorId(e.target.value)} className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5">
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>{v.nameAr}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${formUid}-cat`} className="block font-bold mb-1">الكتالوج الموحد</label>
              <select name="fld_commercialcore2opspanel_1"
                id={`${formUid}-cat`}
                value={poItemId}
                onChange={(e) => {
                  const id = e.target.value;
                  setPoItemId(id);
                  const it = catalogItems.find((c) => c.id === id);
                  if (it) {
                    setPoDesc(it.nameAr);
                    const p = Number(it.purchasePrice || it.wholesalePrice || 0);
                    if (p > 0) setPoPrice(String(p));
                  }
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
              >
                <option value="">-- حر / مخصص --</option>
                {catalogItems.slice(0, 120).map((it) => (
                  <option key={it.id} value={it.id}>{it.nameAr} ({it.sku})</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${formUid}-f2`} className="block font-bold mb-1">بيان الصنف</label>
              <input id={`${formUid}-f2`} name="input_field_2" value={poDesc} onChange={(e) => setPoDesc(e.target.value)} placeholder="بضاعة شراء جديدة" className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5" />
            </div>
            <div>
              <label htmlFor={`${formUid}-f3`} className="block font-bold mb-1">الكمية</label>
              <input id={`${formUid}-f3`} name="number_field_3" type="number" value={poQty} onChange={(e) => setPoQty(e.target.value)} className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5" />
            </div>
            <div>
              <label htmlFor={`${formUid}-f4`} className="block font-bold mb-1">سعر الوحدة</label>
              <input id={`${formUid}-f4`} name="number_field_4" type="number" value={poPrice} onChange={(e) => setPoPrice(e.target.value)} className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5" />
            </div>
            <button
              type="button"
              onClick={() =>
                void callOps("/api/ops/inbound", "POST", {
                  action: "CREATE_PO",
                  vendorId: poVendorId,
                  sendImmediately: true,
                  items: [{ ...(poItemId ? { itemId: poItemId } : {}), description: poDesc || "بضاعة توريد", quantity: Number(poQty || 1), unitPrice: Number(poPrice || 0) }],
                })
              }
              className="px-3 py-2 rounded-xl accent-bg font-extrabold"
            >
              إصدار أمر شراء
            </button>
          </div>
          {purchaseOrders.length > 0 && (
            <BulkSelectMasterBar
              visibleCount={purchaseOrders.length}
              selectedCount={inboundBulk.selectedCount}
              allVisibleSelected={inboundBulk.allVisibleSelected}
              someVisibleSelected={inboundBulk.someVisibleSelected}
              onToggleAllVisible={inboundBulk.toggleAllVisible}
              onClearSelection={inboundBulk.clearSelection}
              itemLabelPlural="أمر شراء"
              testIdPrefix="core2-inbound"
            />
          )}
          {purchaseOrders.map((po) => (
            <div
              key={po.id}
              className={`card-surface rounded-2xl p-4 border space-y-2 transition ${inboundBulk.isSelected(po.id)
                ? "border-emerald-500 ring-1 ring-emerald-500/30"
                : "border-slate-200 dark:border-slate-700"
                }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BulkRowCheckbox
                    rowId={po.id}
                    label={`أمر شراء ${po.poNumber}`}
                    checked={inboundBulk.isSelected(po.id)}
                    onToggle={inboundBulk.toggleOne}
                    uidPrefix={`${formUid}-inb`}
                  />
                  <span className="font-mono font-black ml-2">{po.poNumber}</span>
                  <span className="font-bold">{po.vendor?.nameAr || ""}</span>
                  <span className="mr-2 px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-bold text-[10px]">
                    {PO_STATUS_AR[po.workflowStatus] || po.workflowStatus}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-black">{fmtNum(po.grandTotal)} {po.currency}</span>
                  {po.workflowStatus === "po_draft" && (
                    <button type="button" onClick={() => void callOps("/api/ops/inbound", "PATCH", { action: "SEND_PO", purchaseOrderId: po.id })} className="px-2.5 py-1 rounded-xl border font-bold">
                      إرسال للمورد
                    </button>
                  )}
                  {["po_sent", "grn_receiving"].includes(po.workflowStatus) && (
                    <>
                      <button
                        type="button"
                        onClick={() => setGrnTargetPoId((prev) => (prev === po.id ? null : po.id))}
                        className="px-2.5 py-1 rounded-xl border border-emerald-400 text-emerald-700 dark:text-emerald-300 font-bold"
                      >
                        {grnTargetPoId === po.id ? "إغلاق نموذج الاستلام" : "تفاصيل الشحنة والموقع"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void callOps("/api/ops/inbound", "POST", {
                            action: "POST_GRN",
                            purchaseOrderId: po.id,
                            ...(grnTargetPoId === po.id
                              ? {
                                deliveryNoteRef: grnDeliveryNote.trim() || undefined,
                                shipmentRef: grnShipmentRef.trim() || undefined,
                                whZone: grnWhZone.trim() || undefined,
                                zoneLocation: grnZoneLoc.trim() || undefined,
                                zoneBin: grnZoneBin.trim() || undefined,
                                palletCount: grnPalletCount ? Number(grnPalletCount) : undefined,
                                cartonCount: grnCartonCount ? Number(grnCartonCount) : undefined,
                                items:
                                  grnBatchCode.trim() || grnExpiresAt.trim()
                                    ? [
                                      {
                                        batchCode: grnBatchCode.trim() || undefined,
                                        expiresAt: grnExpiresAt.trim() || undefined,
                                      },
                                    ]
                                    : undefined,
                              }
                              : {}),
                          })
                        }
                        className="px-2.5 py-1 rounded-xl bg-emerald-600 text-white font-bold"
                      >
                        ترحيل الاستلام (GRN)
                      </button>
                    </>
                  )}
                </div>
              </div>
              {grnTargetPoId === po.id && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                  <input
                    id={`${formUid}-grn-dn`}
                    name="grnDeliveryNote"
                    aria-label="رقم سند التسليم"
                    value={grnDeliveryNote}
                    onChange={(e) => setGrnDeliveryNote(e.target.value)}
                    placeholder="سند التسليم (DN)"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                  />
                  <input
                    id={`${formUid}-grn-ship`}
                    name="grnShipmentRef"
                    aria-label="مرجع الشحنة"
                    value={grnShipmentRef}
                    onChange={(e) => setGrnShipmentRef(e.target.value)}
                    placeholder="مرجع الشحنة"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                  />
                  <input
                    id={`${formUid}-grn-zone`}
                    name="grnWhZone"
                    aria-label="المنطقة المخزنية"
                    value={grnWhZone}
                    onChange={(e) => setGrnWhZone(e.target.value)}
                    placeholder="المنطقة (Zone)"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                  />
                  <input
                    id={`${formUid}-grn-loc`}
                    name="grnZoneLoc"
                    aria-label="الموقع والخانة"
                    value={grnZoneLoc}
                    onChange={(e) => setGrnZoneLoc(e.target.value)}
                    placeholder="الموقع / الرف"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                  />
                  <input
                    id={`${formUid}-grn-bin`}
                    name="grnZoneBin"
                    aria-label="الخانة"
                    value={grnZoneBin}
                    onChange={(e) => setGrnZoneBin(e.target.value)}
                    placeholder="الخانة (Bin)"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                  />
                  <input
                    id={`${formUid}-grn-batch`}
                    name="grnBatchCode"
                    aria-label="أرقام التشغيلات"
                    value={grnBatchCode}
                    onChange={(e) => setGrnBatchCode(e.target.value)}
                    placeholder="التشغيلة (LOT1, LOT2)"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px] font-mono"
                  />
                  <input
                    id={`${formUid}-grn-exp`}
                    name="grnExpiresAt"
                    aria-label="تاريخ الانتهاء"
                    type="date"
                    value={grnExpiresAt}
                    onChange={(e) => setGrnExpiresAt(e.target.value)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px] font-mono"
                  />
                  <div className="flex gap-1">
                    <input
                      id={`${formUid}-grn-pal`}
                      name="grnPalletCount"
                      aria-label="عدد الطبليات"
                      type="number"
                      min="0"
                      value={grnPalletCount}
                      onChange={(e) => setGrnPalletCount(e.target.value)}
                      placeholder="طبليات"
                      className="w-1/2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-[11px]"
                    />
                    <input
                      id={`${formUid}-grn-ctn`}
                      name="grnCartonCount"
                      aria-label="عدد الكراتين"
                      type="number"
                      min="0"
                      value={grnCartonCount}
                      onChange={(e) => setGrnCartonCount(e.target.value)}
                      placeholder="كراتين"
                      className="w-1/2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-[11px]"
                    />
                  </div>
                </div>
              )}
              {po.goodsReceipts.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
                  {po.goodsReceipts.map((g) => (
                    <span
                      key={g.id}
                      className={`px-2 py-0.5 rounded-lg font-bold ${g.hasVariance
                        ? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                        : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                        }`}
                    >
                      {g.grnNumber}
                      {g.hasVariance && g.qtyVariance != null ? ` (فرق: ${g.qtyVariance > 0 ? `+${g.qtyVariance}` : g.qtyVariance})` : " (مطابق)"}
                      {g.shipmentRef ? ` • شحنة ${g.shipmentRef}` : ""}
                      {g.whZone ? ` • ${[g.whZone, g.zoneLocation, g.zoneBin].filter(Boolean).join(" → ")}` : ""}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          <StickyBulkActionBar
            selectedCount={inboundBulk.selectedCount}
            onClearSelection={inboundBulk.clearSelection}
            busy={bulkCore2Busy}
            itemLabelPlural="أمر شراء"
            actions={[
              {
                id: "inb-send",
                label: "إرسال للمورد للمحدد",
                tone: "secondary",
                onClick: () =>
                  runBatchOps(
                    purchaseOrders
                      .filter((po) => inboundBulk.selectedSet.has(po.id) && po.workflowStatus === "po_draft")
                      .map((po) => ({
                        url: "/api/ops/inbound",
                        method: "PATCH",
                        body: { action: "SEND_PO", purchaseOrderId: po.id },
                      })),
                    "تم إرسال أوامر الشراء",
                    inboundBulk.clearSelection
                  ),
              },
              {
                id: "inb-grn",
                label: "ترحيل الاستلام (GRN) للمحدد",
                tone: "primary",
                onClick: () =>
                  runBatchOps(
                    purchaseOrders
                      .filter((po) => inboundBulk.selectedSet.has(po.id) && ["po_sent", "grn_receiving"].includes(po.workflowStatus))
                      .map((po) => ({
                        url: "/api/ops/inbound",
                        method: "POST",
                        body: { action: "POST_GRN", purchaseOrderId: po.id },
                      })),
                    "تم ترحيل الاستلام (GRN)",
                    inboundBulk.clearSelection
                  ),
              },
            ]}
          />
        </div>
      )}

      {tab === "outbound" && (
        <div className="space-y-3">
          {visibleOutboundOrders.length > 0 && (
            <BulkSelectMasterBar
              visibleCount={visibleOutboundOrders.length}
              selectedCount={outboundBulk.selectedCount}
              allVisibleSelected={outboundBulk.allVisibleSelected}
              someVisibleSelected={outboundBulk.someVisibleSelected}
              onToggleAllVisible={outboundBulk.toggleAllVisible}
              onClearSelection={outboundBulk.clearSelection}
              itemLabelPlural="أمر تجهيز"
              testIdPrefix="core2-outbound"
            />
          )}
          {visibleOutboundOrders.map((out) => (
            <div
              key={out.id}
              className={`card-surface rounded-2xl p-4 border space-y-2 transition ${outboundBulk.isSelected(out.id)
                ? "border-emerald-500 ring-1 ring-emerald-500/30"
                : "border-slate-200 dark:border-slate-700"
                }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BulkRowCheckbox
                    rowId={out.id}
                    label={`أمر تجهيز ${out.outboundNumber}`}
                    checked={outboundBulk.isSelected(out.id)}
                    onToggle={outboundBulk.toggleOne}
                    uidPrefix={`${formUid}-out`}
                  />
                  <span className="font-mono font-black ml-2">{out.outboundNumber}</span>
                  <span className="font-bold">{out.order?.requestNumber} — {out.order?.clientAccount?.fullName}</span>
                  <span className="mr-2 px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-bold text-[10px]">
                    {OUTBOUND_STATUS_AR[out.status] || out.status}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {out.status === "pending_pick" && (
                    <button type="button" onClick={() => void callOps("/api/ops/outbound", "PATCH", { action: "START_PICKING", outboundId: out.id })} className="px-3 py-1.5 rounded-xl bg-blue-600 text-white font-bold">
                      بدء السحب والتجهيز
                    </button>
                  )}
                  {out.status === "picking" && (
                    <button type="button" onClick={() => void callOps("/api/ops/outbound", "PATCH", { action: "PACK_AND_STAGE", outboundId: out.id })} className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-bold">
                      تغليف وتجهيز للشحن
                    </button>
                  )}
                </div>
              </div>
              {out.lines.some((l) => l.locationPath || l.suggestedBatchCode) && (
                <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800 text-[11px]">
                  {out.lines.map((l) => (
                    <span key={l.requestLineId} className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                      {l.itemTitle}
                      {l.locationPath ? ` • موقع: ${l.locationPath}` : ""}
                      {l.suggestedBatchCode ? ` • FEFO: ${l.suggestedBatchCode}` : ""}
                      {l.suggestedExpiresAt ? ` (ينتهي ${l.suggestedExpiresAt})` : ""}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          <StickyBulkActionBar
            selectedCount={outboundBulk.selectedCount}
            onClearSelection={outboundBulk.clearSelection}
            busy={bulkCore2Busy}
            itemLabelPlural="أمر تجهيز"
            actions={[
              {
                id: "out-pick",
                label: "بدء السحب والتجهيز للمحدد",
                tone: "secondary",
                onClick: () =>
                  runBatchOps(
                    outboundOrders
                      .filter((out) => outboundBulk.selectedSet.has(out.id) && out.status === "pending_pick")
                      .map((out) => ({
                        url: "/api/ops/outbound",
                        method: "PATCH",
                        body: { action: "START_PICKING", outboundId: out.id },
                      })),
                    "تم بدء السحب والتجهيز",
                    outboundBulk.clearSelection
                  ),
              },
              {
                id: "out-pack",
                label: "تغليف وتجهيز للشحن للمحدد",
                tone: "primary",
                onClick: () =>
                  runBatchOps(
                    outboundOrders
                      .filter((out) => outboundBulk.selectedSet.has(out.id) && out.status === "picking")
                      .map((out) => ({
                        url: "/api/ops/outbound",
                        method: "PATCH",
                        body: { action: "PACK_AND_STAGE", outboundId: out.id },
                      })),
                    "تم التغليف والتجهيز للشحن",
                    outboundBulk.clearSelection
                  ),
              },
            ]}
          />
        </div>
      )}

      {tab === "dispatch" && (
        <div className="space-y-3">
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-extrabold">تخطيط رحلة توزيع من الشحنات الجاهزة ({readyOutbounds.length})</div>
              {readyOutbounds.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedOutIds((prev) =>
                      prev.length === readyOutbounds.length ? [] : readyOutbounds.map((r) => r.id)
                    )
                  }
                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {selectedOutIds.length === readyOutbounds.length ? "مسح التحديد" : "تحديد الكل"}
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {readyOutbounds.map((r, __idx0) => (
                <label key={r.id} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer">
                  <input id={`${formUid}-f5-${__idx0}`} name={`checkbox_field_5_${__idx0}`}
                    type="checkbox"
                    checked={selectedOutIds.includes(r.id)}
                    onChange={(e) =>
                      setSelectedOutIds((prev) =>
                        e.target.checked ? [...prev, r.id] : prev.filter((x) => x !== r.id)
                      )
                    }
                  />
                  <span>{r.outboundNumber}</span>
                </label>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input id={`${formUid}-f6`} name="input_field_6" aria-label="اسم السائق" value={driverName} onChange={(e) => setDriverName(e.target.value)} placeholder="اسم السائق" className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5" />
              <input id={`${formUid}-f7`} name="input_field_7" aria-label="المركبة / اللوحة" value={vehicleInfo} onChange={(e) => setVehicleInfo(e.target.value)} placeholder="المركبة / اللوحة" className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5" />
              <button
                type="button"
                onClick={() =>
                  void callOps("/api/ops/dispatch", "POST", {
                    action: "CREATE_TRIP",
                    outboundOrderIds: selectedOutIds,
                    driverName: driverName || "سائق التوصيل",
                    vehicleInfo: vehicleInfo || "شاحنة توزيع",
                  })
                }
                className="px-3 py-1.5 rounded-xl accent-bg font-extrabold"
              >
                إصدار الرحلة والبيان
              </button>
            </div>
          </div>

          {trips.length > 0 && (
            <BulkSelectMasterBar
              visibleCount={trips.length}
              selectedCount={tripsBulk.selectedCount}
              allVisibleSelected={tripsBulk.allVisibleSelected}
              someVisibleSelected={tripsBulk.someVisibleSelected}
              onToggleAllVisible={tripsBulk.toggleAllVisible}
              onClearSelection={tripsBulk.clearSelection}
              itemLabelPlural="رحلة"
              testIdPrefix="core2-trips"
            />
          )}
          {trips.map((t) => (
            <div
              key={t.id}
              className={`card-surface rounded-2xl p-4 border flex flex-wrap items-center justify-between gap-2 transition ${tripsBulk.isSelected(t.id)
                ? "border-emerald-500 ring-1 ring-emerald-500/30"
                : "border-slate-200 dark:border-slate-700"
                }`}
            >
              <div className="flex items-center gap-2">
                <BulkRowCheckbox
                  rowId={t.id}
                  label={`رحلة ${t.tripNumber}`}
                  checked={tripsBulk.isSelected(t.id)}
                  onToggle={tripsBulk.toggleOne}
                  uidPrefix={`${formUid}-trp`}
                />
                <span className="font-mono font-black ml-2">{t.tripNumber}</span>
                <span className="font-bold">{t.driverName} — {t.vehicleInfo}</span>
                <span className="mr-2 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]">
                  {TRIP_STATUS_AR[t.status] || t.status}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => printManifest(t)} className="px-2.5 py-1.5 rounded-xl border font-bold inline-flex items-center gap-1">
                  <Printer className="w-3.5 h-3.5" />
                  <span>طباعة البيان</span>
                </button>
                {t.status === "trip_planned" && (
                  <button type="button" onClick={() => void callOps("/api/ops/dispatch", "PATCH", { action: "START_TRANSIT", tripId: t.id })} className="px-3 py-1.5 rounded-xl bg-blue-600 text-white font-bold">
                    انطلاق الرحلة
                  </button>
                )}
                {t.status === "in_transit" && (
                  <button type="button" onClick={() => void callOps("/api/ops/dispatch", "PATCH", { action: "RECORD_DELIVERY", tripId: t.id })} className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-bold">
                    تأكيد التسليم والفوترة
                  </button>
                )}
              </div>
            </div>
          ))}
          <StickyBulkActionBar
            selectedCount={tripsBulk.selectedCount}
            onClearSelection={tripsBulk.clearSelection}
            busy={bulkCore2Busy}
            itemLabelPlural="رحلة"
            actions={[
              {
                id: "trp-transit",
                label: "انطلاق الرحلات المحددة",
                tone: "secondary",
                onClick: () =>
                  runBatchOps(
                    trips
                      .filter((t) => tripsBulk.selectedSet.has(t.id) && t.status === "trip_planned")
                      .map((t) => ({
                        url: "/api/ops/dispatch",
                        method: "PATCH",
                        body: { action: "START_TRANSIT", tripId: t.id },
                      })),
                    "تم انطلاق الرحلات",
                    tripsBulk.clearSelection
                  ),
              },
              {
                id: "trp-deliver",
                label: "تأكيد التسليم والفوترة للمحدد",
                tone: "primary",
                icon: <CheckCircle2 className="w-3.5 h-3.5" />,
                onClick: () =>
                  runBatchOps(
                    trips
                      .filter((t) => tripsBulk.selectedSet.has(t.id) && t.status === "in_transit")
                      .map((t) => ({
                        url: "/api/ops/dispatch",
                        method: "PATCH",
                        body: { action: "RECORD_DELIVERY", tripId: t.id },
                      })),
                    "تم تأكيد التسليم والفوترة",
                    tripsBulk.clearSelection
                  ),
              },
            ]}
          />
        </div>
      )}

      {tab === "returns" && (
        <div className="space-y-3">
          {returnsQueue.map((r) => (
            <div key={r.id} className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-mono font-black ml-2">{r.returnNumber}</span>
                <span className="font-bold">{r.client?.fullName} ({r.orderNumber})</span>
                <span className="mr-2 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold text-[10px]">
                  {r.status} / {r.qcStatus} / {r.settlementStatus}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-black">{fmtNum(r.approvedAmount || r.totalRequested)} {r.currency}</span>
                {["SUBMITTED", "UNDER_REVIEW"].includes(r.status) && (
                  <button
                    type="button"
                    disabled={opsBusy}
                    onClick={async () => {
                      const confirmed = await confirmAction({
                        title: "تأكيد اعتماد وتسوية المرتجع",
                        description: `سيتم اعتماد وتسوية طلب المرتجع بمبلغ ${fmtNum(r.approvedAmount || r.totalRequested)} ${r.currency} (${r.settlementPreference}) وترحيل الأثر المالي والمخزني.`,
                        confirmLabel: "اعتماد وتسوية",
                        cancelLabel: "إلغاء",
                        tone: "danger",
                      });
                      if (!confirmed) return;
                      void callOps("/api/ops/returns", "PATCH", { action: "APPROVE_AND_SETTLE", returnId: r.id });
                    }}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-bold disabled:opacity-50"
                  >
                    اعتماد وتسوية ({r.settlementPreference})
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
