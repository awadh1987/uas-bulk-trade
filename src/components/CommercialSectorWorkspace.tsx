"use client";

import React, { useId, useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  EyeOff,
  Layers,
  Package,
  Plus,
  RefreshCw,
  Send,
  ShoppingBag,
  Trash2,
  Truck,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import { formatIsoToDmy, formatIsoToDmyTime, formatMoney, formatRefreshTimestamp } from "@/lib/uiFormatters";
import type { ClientCatalogBoardItemView } from "@/lib/clientPortal/portalTypes";
import { MultiUnitInventoryPanel } from "@/components/MultiUnitInventoryPanel";
import { CommercialCatalogControlPanel } from "@/components/CommercialCatalogControlPanel";
import { CommercialCore2OpsPanel } from "@/components/CommercialCore2OpsPanel";
import { CatalogBulkDeleteModal } from "@/components/CatalogBulkDeleteModal";
import { ItemMediaControl } from "@/components/ItemMediaControl";
import type { ItemMediaEntry } from "@/lib/itemMediaTypes";
import {
  BulkRowCheckbox,
  BulkSelectMasterBar,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";

interface CommercialStockBucket {
  id: string;
  itemId: string;
  sku: string;
  itemNameAr: string;
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[];
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  categoryNameAr?: string | null;
  sectorType?: string;
  producerCompany?: string | null;
  countryOfOrigin?: string | null;
  productionDate?: string | null;
  expiryDate?: string | null;
  taxRate?: number;
  purchasePrice?: number;
  dispatchCost?: number;
  wholesalePrice?: number;
  retailPrice?: number;
  baseUnitLabel: string;
  warehouseId: string;
  warehouseNameAr: string;
  onHandBaseQty: number;
  reservedBaseQty: number;
  outboundStagedBaseQty: number;
  availableBaseQty: number;
  avgUnitCostBase: number;
  updatedAtDisplay: string;
}

interface CommercialMovementRow {
  id: string;
  itemId?: string;
  sku?: string;
  itemNameAr?: string;
  imageUrl?: string | null;
  warehouseNameAr?: string;
  movementType: string;
  direction?: "INBOUND" | "OUTBOUND";
  directionLabelAr?: string;
  enteredQty: number;
  baseQtyDelta: number;
  unitCostBase: number;
  createdAt: string;
  createdAtDisplay?: string;
  notes?: string | null;
  item?: { id?: string; sku: string; nameAr: string; imageUrl?: string | null; baseUnit?: { nameAr: string } };
  warehouse?: { nameAr: string };
  enteredUnit?: { nameAr: string };
}

interface CommercialDispatchView {
  id: string;
  dispatchNumber: string;
  requestId: string | null;
  driverName: string | null;
  vehicleInfo: string | null;
  tripStatus: string;
  podNotes: string | null;
  createdAt: string;
  createdAtDisplay: string;
  pickedAtDisplay: string | null;
  packedAtDisplay: string | null;
  dispatchedAtDisplay: string | null;
  deliveredAtDisplay: string | null;
}

interface CommercialRequestView {
  id: string;
  requestNumber: string;
  submissionType?: string;
  status: string;
  statusLabelAr: string;
  pickupLocation: string;
  totalEstimated: number;
  totalConfirmed: number;
  currency: string;
  linkedSalesRecordId?: string | null;
  linkedInvoiceId?: string | null;
  createdAtDisplay?: string;
  createdAt: string;
  clientAccount?: { fullName: string; phone: string } | null;
  lines: Array<{
    id: string;
    itemTitle: string;
    requestedQty: number;
    confirmedQty: number | null;
    displayUnitLabel: string;
    unitPrice: number;
    lineTotal: number;
    saleMode?: string;
  }>;
}

interface CommercialSectorWorkspaceProps {
  readOnly?: boolean;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

const CATEGORY_LABELS_AR: Record<string, string> = {
  FOOD: "مواد غذائية",
  NON_FOOD: "بضائع غير غذائية",
  FUEL: "محروقات ووقود",
  GENERAL_COMMERCIAL: "تجارة عامة (جملة وتجزئة)",
};

const TRIP_STATUS_LABELS: Record<string, string> = {
  PENDING_PICK: "بانتظار السحب",
  PICKING: "قيد التجهيز والتعبئة",
  PACKED_STAGED: "مغلف وجاهز للشحن",
  IN_TRANSIT: "في الطريق للتسليم",
  DELIVERED: "تم التسليم (POD)",
  PARTIAL_RETURN: "تسليم جزئي / مرتجع",
};

export function CommercialSectorWorkspace({
  readOnly = false,
  onRefreshState,
  onToast,
}: CommercialSectorWorkspaceProps) {
  const formUid = useId();
  const [subTab, setSubTab] = useState<"orders" | "catalog" | "warehouse" | "dispatch" | "core2">(() => {
    if (typeof window !== "undefined") {
      const stored = window.sessionStorage.getItem("uas_commercial_subtab");
      if (
        stored === "orders" ||
        stored === "catalog" ||
        stored === "warehouse" ||
        stored === "dispatch" ||
        stored === "core2"
      ) {
        return stored;
      }
    }
    return "orders";
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (
        detail === "orders" ||
        detail === "catalog" ||
        detail === "warehouse" ||
        detail === "dispatch" ||
        detail === "core2"
      ) {
        setSubTab(detail);
      }
    };
    window.addEventListener("uas:commercial-subtab", handler);
    return () => window.removeEventListener("uas:commercial-subtab", handler);
  }, []);
  const [loading, setLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [commercialCatalog, setCommercialCatalog] = useState<ClientCatalogBoardItemView[]>([]);
  const [requests, setRequests] = useState<CommercialRequestView[]>([]);
  const [stockBuckets, setStockBuckets] = useState<CommercialStockBucket[]>([]);
  const [movements, setMovements] = useState<CommercialMovementRow[]>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; nameAr: string }>>([]);
  const [vendors, setVendors] = useState<Array<{ id: string; code: string; nameAr: string }>>([]);
  const [dispatches, setDispatches] = useState<CommercialDispatchView[]>([]);
  const [inventorySuggestions, setInventorySuggestions] = useState<
    Array<{ id: string; sku: string; nameAr: string; sellPrice: number; baseUnitLabel: string }>
  >([]);

  // Quick Catalog Item Form
  const [catTitle, setCatTitle] = useState("");
  const [catGroup, setCatGroup] = useState<"FOOD" | "NON_FOOD" | "FUEL" | "GENERAL_COMMERCIAL">("FOOD");
  const [catBulkLabel, setCatBulkLabel] = useState("كرتون جملة");
  const [catBulkPrice, setCatBulkPrice] = useState("");
  const [catPartialLabel, setCatPartialLabel] = useState("حبة / تجزئة");
  const [catPartialPrice, setCatPartialPrice] = useState("");
  const [catQty, setCatQty] = useState("50");
  const [catPickup, setCatPickup] = useState("المستودع الرئيسي");
  const [catProducer, setCatProducer] = useState("");
  const [catOrigin, setCatOrigin] = useState("");
  const [catProdDate, setCatProdDate] = useState("");
  const [catExpDate, setCatExpDate] = useState("");
  const [catTaxRate, setCatTaxRate] = useState("");
  const [catPurchasePrice, setCatPurchasePrice] = useState("");
  const [catDispatchCost, setCatDispatchCost] = useState("");
  const [catImageUrl, setCatImageUrl] = useState("");

  // Quick GRN Form
  const [grnItemId, setGrnItemId] = useState("");
  const [grnWarehouseId, setGrnWarehouseId] = useState("");
  const [grnVendorId, setGrnVendorId] = useState("");
  const [grnQty, setGrnQty] = useState("10");
  const [grnCost, setGrnCost] = useState("");

  // Quick Dispatch Form
  const [dispReqId, setDispReqId] = useState("");
  const [dispDriver, setDispDriver] = useState("");
  const [dispVehicle, setDispVehicle] = useState("");
  const [podEdits, setPodEdits] = useState<Record<string, string>>({});
  const [bulkBusy, setBulkBusy] = useState(false);

  const reqBulk = useBulkSelection(useMemo(() => requests.map((r) => r.id), [requests]));
  const catBulk = useBulkSelection(useMemo(() => commercialCatalog.map((c) => c.id), [commercialCatalog]));
  const dispBulk = useBulkSelection(useMemo(() => dispatches.map((d) => d.id), [dispatches]));

  const loadCommercial = useCallback(async (manual = false) => {
    setLoading(true);
    try {
      const res = await fetch("/api/commercial/ops", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        commercialCatalog?: ClientCatalogBoardItemView[];
        requests?: CommercialRequestView[];
        stockBuckets?: CommercialStockBucket[];
        movements?: CommercialMovementRow[];
        warehouses?: Array<{ id: string; code: string; nameAr: string }>;
        vendors?: Array<{ id: string; code: string; nameAr: string }>;
        dispatches?: CommercialDispatchView[];
        allInventorySuggestions?: Array<{
          id: string;
          sku: string;
          nameAr: string;
          sellPrice: number;
          baseUnitLabel: string;
        }>;
      };
      setCommercialCatalog(data.commercialCatalog || []);
      setRequests(data.requests || []);
      setStockBuckets(data.stockBuckets || []);
      setMovements(data.movements || []);
      setWarehouses(data.warehouses || []);
      setVendors(data.vendors || []);
      setDispatches(data.dispatches || []);
      setInventorySuggestions(data.allInventorySuggestions || []);
      if (!grnWarehouseId && data.warehouses?.[0]) setGrnWarehouseId(data.warehouses[0].id);
      if (!grnItemId && data.allInventorySuggestions?.[0]) setGrnItemId(data.allInventorySuggestions[0].id);
      setLastRefreshedAt(new Date().toISOString());
      if (manual) onToast("✅ تم تحديث عمليات القطاع التجاري والجملة والتجزئة");
    } finally {
      setLoading(false);
    }
  }, [grnWarehouseId, grnItemId, onToast]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadCommercial(false);
    });
    return () => {
      active = false;
    };
  }, [loadCommercial]);

  async function handleAddCommercialItem(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/commercial/ops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "UPSERT_ITEM",
        titleAr: catTitle,
        categoryGroup: catGroup,
        categoryLabel: CATEGORY_LABELS_AR[catGroup] || "تجارة عامة",
        gradeLabel: "جملة وتجزئة",
        saleMode: "BOTH",
        unitCode: "OTHER",
        unitLabel: catBulkLabel,
        customUnitLabel: catBulkLabel,
        unitPrice: Number(catBulkPrice || 0),
        bulkUnitLabel: catBulkLabel,
        partialUnitLabel: catPartialLabel,
        partialUnitPrice: Number(catPartialPrice || 0),
        publishedQty: Number(catQty || 0),
        remainingQty: Number(catQty || 0),
        pickupLocation: catPickup,
        producerCompany: catProducer.trim() || null,
        countryOfOrigin: catOrigin.trim() || null,
        productionDate: catProdDate.trim() || null,
        expiryDate: catExpDate.trim() || null,
        taxRate: catTaxRate !== "" ? Number(catTaxRate) : 0,
        purchasePrice: catPurchasePrice !== "" ? Number(catPurchasePrice) : 0,
        dispatchCost: catDispatchCost !== "" ? Number(catDispatchCost) : 0,
        imageUrl: catImageUrl.trim() || undefined,
        isPublished: true,
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    onToast(res.ok ? data.message || "✅ تم نشر الصنف التجاري" : data.error || "تعذر الحفظ");
    if (res.ok) {
      setCatTitle("");
      setCatBulkPrice("");
      setCatPartialPrice("");
      setCatProducer("");
      setCatOrigin("");
      setCatProdDate("");
      setCatExpDate("");
      setCatTaxRate("");
      setCatPurchasePrice("");
      setCatDispatchCost("");
      setCatImageUrl("");
      await loadCommercial(false);
    }
  }

  async function handleHandoffRequest(requestId: string, action: "CONFIRM" | "HANDOVER") {
    const res = await fetch("/api/portal-admin/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, action }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    onToast(res.ok ? data.message || "✅ تم الترحيل بنجاح" : data.error || "تعذر المعالجة");
    if (res.ok) {
      await Promise.all([loadCommercial(false), onRefreshState?.()]);
    }
  }

  async function handleCreateGrn(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/commercial/ops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "CREATE_INBOUND_GRN",
        itemId: grnItemId,
        warehouseId: grnWarehouseId,
        vendorId: grnVendorId || undefined,
        enteredQty: Number(grnQty || 0),
        unitCost: Number(grnCost || 0),
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    onToast(res.ok ? data.message || "✅ تم تسجيل الاستلام المخزني" : data.error || "تعذر القيد");
    if (res.ok) await loadCommercial(false);
  }

  async function handleCreateDispatch(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/commercial/ops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "CREATE_DISPATCH_TRIP",
        requestId: dispReqId || null,
        warehouseId: warehouses[0]?.id || null,
        driverName: dispDriver || "سائق التوزيع",
        vehicleInfo: dispVehicle || "شاحنة توزيع",
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    onToast(res.ok ? data.message || "✅ تم إنشاء أمر التجهيز والتوصيل" : data.error || "تعذر الإنشاء");
    if (res.ok) {
      setDispDriver("");
      setDispVehicle("");
      await loadCommercial(false);
    }
  }

  async function handleUpdateTripStatus(dispatchId: string, tripStatus: string) {
    const res = await fetch("/api/commercial/ops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "UPDATE_TRIP_STATUS",
        dispatchId,
        tripStatus,
        podNotes: podEdits[dispatchId],
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    onToast(res.ok ? data.message || "✅ تم تحديث حالة الرحلة" : data.error || "تعذر التحديث");
    if (res.ok) await loadCommercial(false);
  }

  async function handleBulkOrdersWorkflow(workflowAction: "CONFIRM" | "HANDOVER" | "ARCHIVE") {
    if (reqBulk.selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/portal-admin/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BULK_WORKFLOW",
          workflowAction,
          requestIds: reqBulk.selectedIds,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم التنفيذ الجماعي" : data.error || "تعذر التنفيذ");
      if (res.ok) {
        reqBulk.clearSelection();
        await Promise.all([loadCommercial(false), onRefreshState?.()]);
      }
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkCatalogPublish(publish: boolean) {
    if (catBulk.selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/portal-admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: publish ? "PUBLISH" : "UNPUBLISH",
          ids: catBulk.selectedIds,
          requireIds: true,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم تحديث حالة النشر" : data.error || "تعذر التحديث");
      if (res.ok) {
        catBulk.clearSelection();
        await loadCommercial(false);
      }
    } finally {
      setBulkBusy(false);
    }
  }

  const [catBulkDeleteOpen, setCatBulkDeleteOpen] = useState(false);

  async function handleConfirmBulkCatalogDelete(referencedPolicy: "ARCHIVE" | "SKIP") {
    if (catBulk.selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/portal-admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BULK_DELETE",
          ids: catBulk.selectedIds,
          referencedPolicy,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم حذف المحدد بنجاح" : data.error || "تعذر الحذف");
      if (res.ok) {
        setCatBulkDeleteOpen(false);
        catBulk.clearSelection();
        await Promise.all([loadCommercial(false), onRefreshState?.()]);
      }
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkDispatchStatus(tripStatus: string) {
    if (dispBulk.selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      let okCount = 0;
      for (const dispatchId of dispBulk.selectedIds) {
        const res = await fetch("/api/commercial/ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "UPDATE_TRIP_STATUS",
            dispatchId,
            tripStatus,
            podNotes: podEdits[dispatchId],
          }),
        });
        if (res.ok) okCount += 1;
      }
      onToast(`✅ تم تحديث حالة ${okCount} رحلة إلى ${TRIP_STATUS_LABELS[tripStatus] || tripStatus}`);
      dispBulk.clearSelection();
      await loadCommercial(false);
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <section data-testid="commercial-sector-workspace" className="space-y-5 text-xs">
      {/* Header Banner */}
      <div className="card-surface rounded-2xl p-4 border border-amber-300/70 dark:border-amber-800/60 bg-gradient-to-l from-amber-50/70 via-white to-emerald-50/40 dark:from-amber-950/30 dark:via-slate-900 dark:to-slate-900 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShoppingBag className="w-5 h-5 text-amber-600" />
            <h2 className="text-base font-black text-slate-900 dark:text-white">
              القطاع التجاري
            </h2>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-300">
            إدارة موحدة للبضائع الكاملة والجزئية (<bdi dir="ltr">P × Q</bdi>)، معالجة طلبات الشراء والربط المرجعي مع المبيعات (<bdi dir="ltr">linkedSalesRecordId</bdi>)، أرصدة المستودعات متعددة الوحدات، والتجهيز وإثبات التسليم (<bdi dir="ltr">POD</bdi>).
          </p>
          {lastRefreshedAt && (
            <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
              {formatRefreshTimestamp(lastRefreshedAt)}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadCommercial(true)}
            className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-slate-500 font-bold">أصناف القطاع التجاري</div>
          <div className="text-lg font-black mt-1 tabular-nums">{commercialCatalog.length}</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-slate-500 font-bold">طلبات العملاء التجارية</div>
          <div className="text-lg font-black mt-1 text-emerald-600 tabular-nums">{requests.length}</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-slate-500 font-bold">مواقع/أرصدة المستودعات</div>
          <div className="text-lg font-black mt-1 text-indigo-600 tabular-nums">{stockBuckets.length}</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-slate-500 font-bold">رحلات التجهيز والتوصيل</div>
          <div className="text-lg font-black mt-1 text-amber-600 tabular-nums">{dispatches.length}</div>
        </div>
      </div>

      {/* Section 2 Workflow Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {[
          { id: "orders" as const, label: `طلبات القطاع التجاري (${requests.length})`, Icon: ClipboardCheck },
          { id: "catalog" as const, label: `الكتالوج متعدد الفئات (${commercialCatalog.length})`, Icon: Layers },
          { id: "warehouse" as const, label: `المستودعات والوارد (GRN / Buckets)`, Icon: Boxes },
          { id: "dispatch" as const, label: `التجهيز والرحلات وإثبات التسليم (${dispatches.length})`, Icon: Truck },
          { id: "core2" as const, label: "محرك الإمداد والتجهيز والمرتجعات (Core 2)", Icon: Boxes },
        ].map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`px-3.5 py-2 rounded-xl font-extrabold inline-flex items-center gap-1.5 transition ${subTab === id
              ? "accent-bg shadow-sm"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* 1. Core 1 Commercial Requests Triage & Sales Handoff */}
      {subTab === "orders" && (
        <div className="space-y-3">
          {requests.length > 0 && (
            <BulkSelectMasterBar
              visibleCount={requests.length}
              selectedCount={reqBulk.selectedCount}
              allVisibleSelected={reqBulk.allVisibleSelected}
              someVisibleSelected={reqBulk.someVisibleSelected}
              onToggleAllVisible={reqBulk.toggleAllVisible}
              onClearSelection={reqBulk.clearSelection}
              itemLabelPlural="طلب"
              testIdPrefix="commercial-orders"
            />
          )}
          {requests.length === 0 ? (
            <div className="card-surface rounded-2xl p-6 text-center text-slate-500">
              لا توجد طلبات تجارية واردة من بوابة العملاء حتى الآن. عند إرسال عميل لطلب عبر تبويب القطاع التجاري في البوابة، سيظهر هنا فوراً.
            </div>
          ) : (
            requests.map((r) => (
              <div
                key={r.id}
                className={`card-surface rounded-2xl p-4 border space-y-2.5 transition ${reqBulk.isSelected(r.id)
                  ? "border-emerald-500 ring-1 ring-emerald-500/30"
                  : "border-slate-200 dark:border-slate-700"
                  }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <BulkRowCheckbox
                      rowId={r.id}
                      label={`الطلب ${r.requestNumber}`}
                      checked={reqBulk.isSelected(r.id)}
                      onToggle={reqBulk.toggleOne}
                      uidPrefix={`${formUid}-ord`}
                    />
                    <span className="font-mono font-black px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                      <bdi dir="ltr">{r.requestNumber}</bdi>
                    </span>
                    <span className="font-extrabold">{r.clientAccount?.fullName || "عميل"}</span>
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]">
                      {r.submissionType === "client_goods_registration"
                        ? "تسجيل بضاعة / طلب حر"
                        : "طلب من الكتالوج"}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                      {r.statusLabelAr}
                    </span>
                    <span className="text-slate-500">استلام من: <strong>{r.pickupLocation}</strong></span>
                    <span className="font-mono text-slate-400 inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      <bdi dir="ltr">{r.createdAtDisplay || formatIsoToDmyTime(r.createdAt)}</bdi>
                    </span>
                  </div>
                  <div className="font-black text-emerald-700 dark:text-emerald-300">
                    {formatMoney(r.totalConfirmed > 0 ? r.totalConfirmed : r.totalEstimated, r.currency)}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {r.lines.map((l) => (
                    <span
                      key={l.id}
                      className="px-2.5 py-1 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700"
                    >
                      {l.itemTitle}: <strong>{fmtNum(l.confirmedQty ?? l.requestedQty)}</strong> {l.displayUnitLabel} × {fmtNum(l.unitPrice)} ={" "}
                      <strong className="text-emerald-700 dark:text-emerald-300">{fmtNum(l.lineTotal)}</strong>
                    </span>
                  ))}
                </div>

                {!readOnly && r.status !== "COMPLETED" && r.status !== "CANCELLED" && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleHandoffRequest(r.id, "CONFIRM")}
                      className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white font-bold"
                    >
                      {r.linkedSalesRecordId ? "تم فتح أمر البيع (مرتبط)" : "اعتماد وفتح أمر بيع"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleHandoffRequest(r.id, "HANDOVER")}
                      className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>إتمام التسليم والترحيل للمحاسبة + الإشعارات</span>
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
          <StickyBulkActionBar
            selectedCount={reqBulk.selectedCount}
            onClearSelection={reqBulk.clearSelection}
            busy={bulkBusy}
            itemLabelPlural="طلب"
            actions={[
              {
                id: "ord-confirm",
                label: "اعتماد المحدد",
                tone: "secondary",
                icon: <ClipboardCheck className="w-3.5 h-3.5" />,
                onClick: () => handleBulkOrdersWorkflow("CONFIRM"),
              },
              {
                id: "ord-handover",
                label: "إتمام التسليم والفوترة للمحدد",
                tone: "primary",
                icon: <CheckCircle2 className="w-3.5 h-3.5" />,
                onClick: () => handleBulkOrdersWorkflow("HANDOVER"),
              },
              {
                id: "ord-archive",
                label: "أرشفة المحدد",
                tone: "warning",
                icon: <Archive className="w-3.5 h-3.5" />,
                onClick: () => handleBulkOrdersWorkflow("ARCHIVE"),
              },
            ]}
          />
        </div>
      )}

      {/* 2. Commercial Catalog Setup (Bulk & Partial, Multi-Sector Categories) */}
      {subTab === "catalog" && (
        <div className="space-y-4">
          {!readOnly && (
            <form
              onSubmit={handleAddCommercialItem}
              className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
            >
              <div className="sm:col-span-3">
                <label htmlFor={`${formUid}-f1`} className="block font-bold mb-1">اسم الصنف التجاري *</label>
                <input id={`${formUid}-f1`} name="input_field_1"
                  required
                  value={catTitle}
                  onChange={(e) => setCatTitle(e.target.value)}
                  placeholder="مثال: أرز بسمتي / ديزل / زيوت..."
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${formUid}-f2`} className="block font-bold mb-1">الفئة التجارية</label>
                <select id={`${formUid}-f2`} name="select_field_2"
                  value={catGroup}
                  onChange={(e) =>
                    setCatGroup(e.target.value as "FOOD" | "NON_FOOD" | "FUEL" | "GENERAL_COMMERCIAL")
                  }
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-bold"
                >
                  <option value="FOOD">مواد غذائية</option>
                  <option value="NON_FOOD">بضائع استهلاكية</option>
                  <option value="FUEL">محروقات ووقود</option>
                  <option value="GENERAL_COMMERCIAL">تجارة عامة</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${formUid}-f3`} className="block font-bold mb-1">وحدة وسعر الجملة (Bulk)</label>
                <div className="flex gap-1">
                  <input id={`${formUid}-f3`} name="input_field_3"
                    value={catBulkLabel}
                    onChange={(e) => setCatBulkLabel(e.target.value)}
                    className="w-1/2 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                  />
                  <input id={`${formUid}-f14`} name="number_field_14" aria-label="السعر"
                    type="number"
                    min="0"
                    required
                    value={catBulkPrice}
                    onChange={(e) => setCatBulkPrice(e.target.value)}
                    placeholder="السعر"
                    className="w-1/2 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${formUid}-f4`} className="block font-bold mb-1">تجزئة / جزئي (Partial)</label>
                <div className="flex gap-1">
                  <input id={`${formUid}-f4`} name="input_field_4"
                    value={catPartialLabel}
                    onChange={(e) => setCatPartialLabel(e.target.value)}
                    className="w-1/2 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                  />
                  <input id={`${formUid}-f15`} name="number_field_15" aria-label="السعر"
                    type="number"
                    min="0"
                    value={catPartialPrice}
                    onChange={(e) => setCatPartialPrice(e.target.value)}
                    placeholder="السعر"
                    className="w-1/2 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div className="sm:col-span-1">
                <label htmlFor={`${formUid}-f5`} className="block font-bold mb-1">الرصيد</label>
                <input id={`${formUid}-f5`} name="number_field_5"
                  type="number"
                  min="0"
                  value={catQty}
                  onChange={(e) => setCatQty(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                />
              </div>
              <div className="sm:col-span-2 flex gap-1.5">
                <input id={`${formUid}-f16`} name="input_field_16" aria-label="استلام من:"
                  value={catPickup}
                  onChange={(e) => setCatPickup(e.target.value)}
                  placeholder="استلام من:"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>نشر</span>
                </button>
              </div>
              <div className="sm:col-span-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 items-center">
                <input id={`${formUid}-f17`} name="input_field_17" aria-label="الشركة المنتجة"
                  value={catProducer}
                  onChange={(e) => setCatProducer(e.target.value)}
                  placeholder="الشركة المنتجة"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                />
                <input id={`${formUid}-f18`} name="input_field_18" aria-label="بلد المنشأ"
                  value={catOrigin}
                  onChange={(e) => setCatOrigin(e.target.value)}
                  placeholder="بلد المنشأ"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5"
                />
                <input id={`${formUid}-f19`} name="date_field_19" aria-label="تاريخ الإنتاج"
                  type="date"
                  title="تاريخ الإنتاج"
                  value={catProdDate}
                  onChange={(e) => setCatProdDate(e.target.value)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                />
                <input id={`${formUid}-f20`} name="date_field_20" aria-label="تاريخ الانتهاء"
                  type="date"
                  title="تاريخ الانتهاء"
                  value={catExpDate}
                  onChange={(e) => setCatExpDate(e.target.value)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                />
                <input id={`${formUid}-f21`} name="number_field_21" aria-label="سعر الشراء"
                  type="number"
                  step="any"
                  min="0"
                  value={catPurchasePrice}
                  onChange={(e) => setCatPurchasePrice(e.target.value)}
                  placeholder="سعر الشراء"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                />
                <input id={`${formUid}-f22`} name="number_field_22" aria-label="تكلفة التوصيل"
                  type="number"
                  step="any"
                  min="0"
                  value={catDispatchCost}
                  onChange={(e) => setCatDispatchCost(e.target.value)}
                  placeholder="تكلفة التوصيل"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                />
                <input id={`${formUid}-f23`} name="number_field_23" aria-label="الضريبة %"
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  value={catTaxRate}
                  onChange={(e) => setCatTaxRate(e.target.value)}
                  placeholder="الضريبة %"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                />
                <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-4 xl:col-span-7 pt-1">
                  <ItemMediaControl
                    size="sm"
                    scopeKey="commercial_cat"
                    imageUrl={catImageUrl || null}
                    itemName={catTitle || "صنف تجاري جديد"}
                    unitLabel={catBulkLabel}
                    canUpload={!readOnly}
                    onImageUpdated={(url) => setCatImageUrl(url)}
                    onToast={onToast}
                  />
                  <span className="text-[11px] font-bold text-slate-500">
                    صورة الصنف (انقر أو اسحب وأفلت صورة للرفع والمعاينة)
                  </span>
                </div>
              </div>
            </form>
          )}

          <BulkSelectMasterBar
            visibleCount={commercialCatalog.length}
            selectedCount={catBulk.selectedCount}
            allVisibleSelected={catBulk.allVisibleSelected}
            someVisibleSelected={catBulk.someVisibleSelected}
            onToggleAllVisible={catBulk.toggleAllVisible}
            onClearSelection={catBulk.clearSelection}
            itemLabelPlural="صنف"
            testIdPrefix="commercial-catalog"
          />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {commercialCatalog.map((item) => (
              <div
                key={item.id}
                className={`card-surface rounded-2xl p-3.5 border flex items-center justify-between gap-2 transition ${catBulk.isSelected(item.id)
                  ? "border-emerald-500 ring-1 ring-emerald-500/30"
                  : "border-slate-200 dark:border-slate-700"
                  }`}
              >
                <div className="flex items-start gap-2.5">
                  <div className="pt-1">
                    <BulkRowCheckbox
                      rowId={item.id}
                      label={item.titleAr}
                      checked={catBulk.isSelected(item.id)}
                      onToggle={catBulk.toggleOne}
                      uidPrefix={`${formUid}-cat`}
                    />
                  </div>
                  <ItemMediaControl
                    size="md"
                    boardItemId={item.id}
                    itemId={item.inventoryItemId}
                    imageUrl={item.imageUrl}
                    mediaGallery={item.mediaGallery}
                    shortVideoUrl={item.shortVideoUrl}
                    videoPosterUrl={item.videoPosterUrl}
                    videoDurationSec={item.videoDurationSec}
                    itemName={item.titleAr}
                    sku={item.sku}
                    categoryLabel={CATEGORY_LABELS_AR[item.categoryGroup || "GENERAL_COMMERCIAL"] || item.categoryLabel}
                    unitLabel={item.displayUnitLabel}
                    stockLabel={`المتبقي: ${item.remainingQty ?? "مفتوح"}`}
                    priceLabel={`${formatMoney(item.unitPrice, item.currency)} / ${item.displayUnitLabel}`}
                    canUpload={!readOnly}
                    onImageUpdated={(url) => {
                      setCommercialCatalog((prev) =>
                        prev.map((c) => (c.id === item.id ? { ...c, imageUrl: url } : c))
                      );
                      if (item.inventoryItemId) {
                        setStockBuckets((prev) =>
                          prev.map((sb) =>
                            sb.itemId === item.inventoryItemId ? { ...sb, imageUrl: url } : sb
                          )
                        );
                      }
                    }}
                    onToast={onToast}
                  />
                  <div className="space-y-1">
                    <div className="font-black text-sm">{item.titleAr}</div>
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">
                        {CATEGORY_LABELS_AR[item.categoryGroup || "GENERAL_COMMERCIAL"] || item.categoryLabel}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 font-mono font-bold">
                        المتبقي: {item.remainingQty ?? "مفتوح"}
                      </span>
                      {item.producerCompany && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">
                          {item.producerCompany}
                        </span>
                      )}
                      {item.countryOfOrigin && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {item.countryOfOrigin}
                        </span>
                      )}
                      {item.expiryDate && (
                        <span className="px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300 font-mono">
                          انتهاء: <bdi dir="ltr">{formatIsoToDmy(item.expiryDate)}</bdi>
                        </span>
                      )}
                      {Number(item.taxRate || 0) > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-mono">
                          ضريبة {item.taxRate}%
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="text-left">
                  <div className="font-black text-emerald-700 dark:text-emerald-300">
                    {formatMoney(item.unitPrice, item.currency)} / {item.displayUnitLabel}
                  </div>
                  {Number(item.partialUnitPrice || 0) > 0 && (
                    <div className="text-[10px] text-indigo-600 dark:text-indigo-300 font-bold">
                      تجزئة: {formatMoney(Number(item.partialUnitPrice), item.currency)} / {item.partialUnitLabel || "قطعة"}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>

          <StickyBulkActionBar
            selectedCount={catBulk.selectedCount}
            onClearSelection={catBulk.clearSelection}
            busy={bulkBusy}
            itemLabelPlural="صنف"
            actions={[
              {
                id: "cat-pub",
                label: "نشر المحدد للعملاء",
                tone: "primary",
                icon: <Send className="w-3.5 h-3.5" />,
                onClick: () => handleBulkCatalogPublish(true),
              },
              {
                id: "cat-unpub",
                label: "إيقاف النشر للمحدد",
                tone: "warning",
                icon: <EyeOff className="w-3.5 h-3.5" />,
                onClick: () => handleBulkCatalogPublish(false),
              },
              {
                id: "cat-delete",
                label: "حذف المحدد",
                tone: "danger",
                icon: <Trash2 className="w-3.5 h-3.5" />,
                testId: "commercial-catalog-bulk-delete-btn",
                onClick: () => setCatBulkDeleteOpen(true),
              },
            ]}
          />

          <CatalogBulkDeleteModal
            open={catBulkDeleteOpen}
            onClose={() => setCatBulkDeleteOpen(false)}
            items={commercialCatalog
              .filter((i) => catBulk.selectedSet.has(i.id))
              .map((i) => ({ id: i.id, sku: i.sku, nameAr: i.titleAr }))}
            loading={bulkBusy}
            onConfirm={handleConfirmBulkCatalogDelete}
          />
        </div>
      )}

      {/* 3. Warehouse Multi-Unit Stock Buckets & Inbound GRN */}
      {subTab === "warehouse" && (
        <div className="space-y-4">
          {!readOnly && (
            <form
              onSubmit={handleCreateGrn}
              className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end"
            >
              <div>
                <label htmlFor={`${formUid}-f6`} className="block font-bold mb-1">الصنف المخزني</label>
                <select id={`${formUid}-f6`} name="select_field_6"
                  value={grnItemId}
                  onChange={(e) => setGrnItemId(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {inventorySuggestions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.nameAr}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f7`} className="block font-bold mb-1">المستودع</label>
                <select id={`${formUid}-f7`} name="select_field_7"
                  value={grnWarehouseId}
                  onChange={(e) => setGrnWarehouseId(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.nameAr}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f8`} className="block font-bold mb-1">المورد (اختياري)</label>
                <select id={`${formUid}-f8`} name="select_field_8"
                  value={grnVendorId}
                  onChange={(e) => setGrnVendorId(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="">استلام مباشر</option>
                  {vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.nameAr}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f9`} className="block font-bold mb-1">كمية الاستلام (GRN)</label>
                <input id={`${formUid}-f9`} name="number_field_9"
                  type="number"
                  min="0.01"
                  step="any"
                  value={grnQty}
                  onChange={(e) => setGrnQty(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f10`} className="block font-bold mb-1">التكلفة للوحدة</label>
                <input id={`${formUid}-f10`} name="number_field_10"
                  type="number"
                  min="0"
                  step="any"
                  value={grnCost}
                  onChange={(e) => setGrnCost(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-mono"
                />
              </div>
              <button type="submit" className="px-3.5 py-2 rounded-xl accent-bg font-extrabold">
                + قيد استلام وارد (GRN)
              </button>
            </form>
          )}

          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b bg-slate-100 dark:bg-slate-800">
                  <th className="p-2">الصنف / SKU</th>
                  <th className="p-2">المنتج والمنشأ</th>
                  <th className="p-2">الإنتاج والانتهاء</th>
                  <th className="p-2">التكلفة / الضريبة / البيع</th>
                  <th className="p-2">المستودع</th>
                  <th className="p-2">الرصيد الفعلي (onHand)</th>
                  <th className="p-2">المحجوز (Reserved)</th>
                  <th className="p-2">قيد التجهيز (Staged)</th>
                  <th className="p-2">المتاح للبيع (Available)</th>
                  <th className="p-2">آخر تحديث</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {stockBuckets.map((b) => (
                  <tr key={b.id}>
                    <td className="p-2 font-bold">
                      <div className="flex items-center gap-2.5">
                        <ItemMediaControl
                          size="sm"
                          itemId={b.itemId}
                          imageUrl={b.imageUrl}
                          mediaGallery={b.mediaGallery}
                          shortVideoUrl={b.shortVideoUrl}
                          videoPosterUrl={b.videoPosterUrl}
                          videoDurationSec={b.videoDurationSec}
                          itemName={b.itemNameAr}
                          sku={b.sku}
                          categoryLabel={b.categoryNameAr || undefined}
                          unitLabel={b.baseUnitLabel}
                          stockLabel={`متاح: ${fmtNum(b.availableBaseQty)} ${b.baseUnitLabel} (فعلي: ${fmtNum(b.onHandBaseQty)})`}
                          priceLabel={
                            Number(b.wholesalePrice || 0) > 0
                              ? `جملة: ${fmtNum(Number(b.wholesalePrice))}`
                              : undefined
                          }
                          canUpload={!readOnly}
                          onImageUpdated={(url) => {
                            setStockBuckets((prev) =>
                              prev.map((row) =>
                                row.itemId === b.itemId ? { ...row, imageUrl: url } : row
                              )
                            );
                            setCommercialCatalog((prev) =>
                              prev.map((c) =>
                                c.inventoryItemId === b.itemId ? { ...c, imageUrl: url } : c
                              )
                            );
                            setMovements((prev) =>
                              prev.map((mv) =>
                                (mv.itemId || mv.item?.id) === b.itemId
                                  ? {
                                      ...mv,
                                      imageUrl: url,
                                      item: mv.item ? { ...mv.item, imageUrl: url } : mv.item,
                                    }
                                  : mv
                              )
                            );
                          }}
                          onToast={onToast}
                        />
                        <div>
                          <div>{b.itemNameAr}</div>
                          <div className="text-[10px] text-slate-400 font-mono">{b.sku}</div>
                        </div>
                      </div>
                    </td>
                    <td className="p-2 text-[11px] text-slate-600 dark:text-slate-300">
                      <div>{b.producerCompany || "—"}</div>
                      <div className="text-slate-400">{b.countryOfOrigin || "—"}</div>
                    </td>
                    <td className="p-2 font-mono text-[10px]">
                      <div>إنتاج: <bdi dir="ltr">{b.productionDate ? formatIsoToDmy(b.productionDate) : "—"}</bdi></div>
                      <div className="text-rose-600 dark:text-rose-400">
                        انتهاء: <bdi dir="ltr">{b.expiryDate ? formatIsoToDmy(b.expiryDate) : "—"}</bdi>
                      </div>
                    </td>
                    <td className="p-2 font-mono text-[10px]">
                      <div>شراء: {fmtNum(Number(b.purchasePrice || 0))} | توصيل: {fmtNum(Number(b.dispatchCost || 0))}</div>
                      <div className="text-emerald-700 dark:text-emerald-300 font-bold">
                        جملة: {fmtNum(Number(b.wholesalePrice || 0))} | ضريبة: {fmtNum(Number(b.taxRate || 0))}%
                      </div>
                    </td>
                    <td className="p-2">{b.warehouseNameAr}</td>
                    <td className="p-2 font-mono">{fmtNum(b.onHandBaseQty)} {b.baseUnitLabel}</td>
                    <td className="p-2 font-mono text-amber-600">{fmtNum(b.reservedBaseQty)}</td>
                    <td className="p-2 font-mono text-indigo-600">{fmtNum(b.outboundStagedBaseQty)}</td>
                    <td className="p-2 font-mono font-black text-emerald-700 dark:text-emerald-300">
                      {fmtNum(b.availableBaseQty)} {b.baseUnitLabel}
                    </td>
                    <td className="p-2 font-mono text-slate-400"><bdi dir="ltr">{b.updatedAtDisplay}</bdi></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Commercial Inbound & Outbound Movements Ledger (الوارد والصادر) */}
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-black text-slate-800 dark:text-slate-100">
                سجل حركات الوارد والصادر للقطاع التجاري ({movements.length})
              </div>
              <span className="text-[11px] text-slate-500">توثيق زمني: يوم / شهر / سنة — س:د</span>
            </div>
            {movements.length === 0 ? (
              <div className="text-center py-4 text-slate-500">لا توجد حركات وارد أو صادر في القطاع التجاري حتى الآن.</div>
            ) : (
              <div className="overflow-x-auto max-h-64">
                <table className="w-full text-right border-collapse text-[11px]">
                  <thead>
                    <tr className="bg-slate-100 dark:bg-slate-800">
                      <th className="p-2">التاريخ والوقت</th>
                      <th className="p-2">نوع الحركة</th>
                      <th className="p-2">الصنف</th>
                      <th className="p-2">المستودع</th>
                      <th className="p-2">الكمية</th>
                      <th className="p-2">ملاحظات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                    {movements.map((m) => {
                      const isIn = m.direction === "INBOUND" || Number(m.baseQtyDelta) >= 0;
                      const ts = m.createdAtDisplay || formatIsoToDmyTime(m.createdAt);
                      return (
                        <tr key={m.id}>
                          <td className="p-2 font-mono whitespace-nowrap"><bdi dir="ltr">{ts}</bdi></td>
                          <td className="p-2 whitespace-nowrap">
                            <span
                              className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${isIn
                                ? "bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300"
                                : "bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300"
                                }`}
                            >
                              {m.directionLabelAr || (isIn ? "وارد (+)" : "صادر (-)")} • {m.movementType}
                            </span>
                          </td>
                          <td className="p-2 font-bold">
                            <div className="flex items-center gap-2">
                              <ItemMediaControl
                                size="xs"
                                itemId={m.itemId || m.item?.id}
                                imageUrl={m.imageUrl ?? m.item?.imageUrl ?? null}
                                itemName={m.item?.nameAr || m.itemNameAr || "صنف"}
                                sku={m.item?.sku || m.sku}
                                unitLabel={m.item?.baseUnit?.nameAr}
                                canUpload={!readOnly && Boolean(m.itemId || m.item?.id)}
                                showQuickActions={false}
                                onImageUpdated={(url) => {
                                  const targetItemId = m.itemId || m.item?.id;
                                  if (!targetItemId) return;
                                  setStockBuckets((prev) =>
                                    prev.map((sb) =>
                                      sb.itemId === targetItemId ? { ...sb, imageUrl: url } : sb
                                    )
                                  );
                                  setMovements((prev) =>
                                    prev.map((mv) =>
                                      (mv.itemId || mv.item?.id) === targetItemId
                                        ? {
                                            ...mv,
                                            imageUrl: url,
                                            item: mv.item ? { ...mv.item, imageUrl: url } : mv.item,
                                          }
                                        : mv
                                    )
                                  );
                                }}
                                onToast={onToast}
                              />
                              <span>{m.item?.nameAr || m.itemNameAr || "—"}</span>
                            </div>
                          </td>
                          <td className="p-2 text-slate-500">{m.warehouse?.nameAr || m.warehouseNameAr || "—"}</td>
                          <td className="p-2 font-mono font-bold whitespace-nowrap">
                            <bdi dir="ltr">
                              {isIn ? "+" : "-"}
                              {fmtNum(Math.abs(Number(m.baseQtyDelta || m.enteredQty)))} {m.item?.baseUnit?.nameAr || ""}
                            </bdi>
                          </td>
                          <td className="p-2 text-slate-500">{m.notes || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <MultiUnitInventoryPanel
            sectorFilter="COMMERCIAL"
            readOnly={readOnly}
            onRefreshState={() => loadCommercial(false)}
            onToast={onToast}
          />

          <CommercialCatalogControlPanel
            onRefreshParent={() => loadCommercial(false)}
            onToast={onToast}
          />
        </div>
      )}

      {/* 4. Outbound Picking, Packing & Dispatch POD */}
      {subTab === "dispatch" && (
        <div className="space-y-4">
          {!readOnly && (
            <form
              onSubmit={handleCreateDispatch}
              className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end"
            >
              <div>
                <label htmlFor={`${formUid}-f11`} className="block font-bold mb-1">ربط بطلب عميل تجاري</label>
                <select id={`${formUid}-f11`} name="select_field_11"
                  value={dispReqId}
                  onChange={(e) => setDispReqId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-bold"
                >
                  <option value="">شحنة / رحلة عامة</option>
                  {requests.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.requestNumber} — {r.clientAccount?.fullName || "عميل"}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f12`} className="block font-bold mb-1">السائق / الموزع</label>
                <input id={`${formUid}-f12`} name="input_field_12"
                  value={dispDriver}
                  onChange={(e) => setDispDriver(e.target.value)}
                  placeholder="اسم السائق أو المسؤول"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f13`} className="block font-bold mb-1">المركبة / رقم اللوحة</label>
                <input id={`${formUid}-f13`} name="input_field_13"
                  value={dispVehicle}
                  onChange={(e) => setDispVehicle(e.target.value)}
                  placeholder="مثال: دينا 4521"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
                />
              </div>
              <button type="submit" className="px-3.5 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center justify-center gap-1">
                <Package className="w-3.5 h-3.5" />
                <span>إنشاء أمر تجهيز وتوصيل</span>
              </button>
            </form>
          )}

          <div className="space-y-3">
            {dispatches.length > 0 && (
              <BulkSelectMasterBar
                visibleCount={dispatches.length}
                selectedCount={dispBulk.selectedCount}
                allVisibleSelected={dispBulk.allVisibleSelected}
                someVisibleSelected={dispBulk.someVisibleSelected}
                onToggleAllVisible={dispBulk.toggleAllVisible}
                onClearSelection={dispBulk.clearSelection}
                itemLabelPlural="رحلة"
                testIdPrefix="commercial-dispatch"
              />
            )}
            {dispatches.map((d, __idx0) => (
              <div
                key={d.id}
                className={`card-surface rounded-2xl p-4 border space-y-2.5 transition ${dispBulk.isSelected(d.id)
                  ? "border-emerald-500 ring-1 ring-emerald-500/30"
                  : "border-slate-200 dark:border-slate-700"
                  }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <BulkRowCheckbox
                      rowId={d.id}
                      label={`رحلة ${d.dispatchNumber}`}
                      checked={dispBulk.isSelected(d.id)}
                      onToggle={dispBulk.toggleOne}
                      uidPrefix={`${formUid}-disp`}
                    />
                    <span className="font-mono font-black px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                      <bdi dir="ltr">{d.dispatchNumber}</bdi>
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-extrabold text-[10px]">
                      {TRIP_STATUS_LABELS[d.tripStatus] || d.tripStatus}
                    </span>
                    <span className="font-bold">{d.driverName} — {d.vehicleInfo}</span>
                  </div>
                  <span className="font-mono text-slate-400">
                    <bdi dir="ltr">{d.createdAtDisplay}</bdi>
                  </span>
                </div>

                {!readOnly && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input id={`${formUid}-f24-${__idx0}`} name={`text_field_24_${__idx0}`} aria-label="ملاحظات إثبات التسليم (POD) أو المرتجع"
                      type="text"
                      value={podEdits[d.id] ?? d.podNotes ?? ""}
                      onChange={(e) => setPodEdits((prev) => ({ ...prev, [d.id]: e.target.value }))}
                      placeholder="ملاحظات إثبات التسليم (POD) أو المرتجع..."
                      className="flex-1 min-w-[200px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
                    />
                    {["PICKING", "PACKED_STAGED", "IN_TRANSIT", "DELIVERED"].map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => void handleUpdateTripStatus(d.id, st)}
                        className={`px-2.5 py-1.5 rounded-xl font-bold ${d.tripStatus === st
                          ? "accent-bg"
                          : "border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                          }`}
                      >
                        {TRIP_STATUS_LABELS[st]}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          {!readOnly && (
            <StickyBulkActionBar
              selectedCount={dispBulk.selectedCount}
              onClearSelection={dispBulk.clearSelection}
              busy={bulkBusy}
              itemLabelPlural="رحلة"
              actions={[
                {
                  id: "disp-pick",
                  label: "قيد التجهيز للمحدد",
                  tone: "secondary",
                  onClick: () => handleBulkDispatchStatus("PICKING"),
                },
                {
                  id: "disp-pack",
                  label: "تم التغليف للمحدد",
                  tone: "secondary",
                  onClick: () => handleBulkDispatchStatus("PACKED_STAGED"),
                },
                {
                  id: "disp-transit",
                  label: "في الطريق للمحدد",
                  tone: "secondary",
                  onClick: () => handleBulkDispatchStatus("IN_TRANSIT"),
                },
                {
                  id: "disp-delivered",
                  label: "تم التسليم للمحدد",
                  tone: "primary",
                  icon: <CheckCircle2 className="w-3.5 h-3.5" />,
                  onClick: () => handleBulkDispatchStatus("DELIVERED"),
                },
              ]}
            />
          )}
        </div>
      )}

      {subTab === "core2" && (
        <CommercialCore2OpsPanel onToast={onToast} onRefreshState={onRefreshState} />
      )}
    </section>
  );
}
