"use client";

import React, { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  History,
  Layers,
  Plus,
  Printer,
  RefreshCw,
  ScanBarcode,
  ShieldCheck,
  Tag,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import {
  BARCODE_ALIAS_TYPES,
  BARCODE_SYMBOLOGIES,
  barcodeSvgToDataUri,
  detectBarcodeSymbology,
  renderBarcodeSvg,
  type BarcodeAliasType,
  type BarcodeSymbology,
} from "@/lib/barcode/barcodeEngine";
import {
  buildEscPosLabels,
  buildPrintableLabelsHtml,
  buildTsplLabels,
  buildZplLabels,
  downloadLabelPayload,
  LABEL_PRESETS,
  printLabelsInBrowserIframe,
  sendRawLabelToLanRelay,
  sendRawLabelToWebSerial,
  type LabelExportFormat,
  type LabelItemSpec,
  type LabelPresetId,
} from "@/lib/barcode/labelPrinter";
import {
  detectHardwareCapabilities,
  HidWedgeScanner,
} from "@/lib/barcode/scannerTransports";
import { BarcodeScannerControl } from "@/components/barcode/BarcodeScannerControl";
import { fmtNum } from "@/lib/formulas";
import { formatIsoToDmyTime } from "@/lib/uiFormatters";
import type { BarcodeWorkbenchFilter } from "@/lib/barcode/barcodeAccountingBridge";

interface BarcodeOverviewItem {
  id: string;
  sku: string;
  barcode: string | null;
  symbology: BarcodeSymbology | null;
  nameAr: string;
  nameEn: string;
  categoryName: string | null;
  baseUnitCode: string;
  baseUnitLabel: string;
  defaultWarehouseId: string | null;
  defaultWarehouseName: string | null;
  locationPath: string | null;
  wholesalePrice: number;
  retailPrice: number;
  purchasePrice?: number;
  avgUnitCostBase?: number;
  onHandBaseQty: number;
  reservedBaseQty: number;
  outboundStagedBaseQty: number;
  availableBaseQty: number;
  trackBatchOrLot: boolean;
  trackExpiry: boolean;
  nearestBatchCode: string | null;
  nearestExpiresAt: string | null;
  expiryStatus: string;
  daysRemaining: number | null;
  hasMissingBarcode: boolean;
  hasCollisionOrAlias: boolean;
  conversions: Array<{
    id: string;
    unitId: string;
    unitCode: string;
    unitLabel: string;
    multiplierToBase: number;
    barcode: string | null;
    symbology: BarcodeSymbology | null;
    bulkUnitPrice: number | null;
    partialUnitPrice: number | null;
  }>;
  aliases: Array<{
    id: string;
    barcode: string;
    aliasType: string;
    symbology: string;
    conversionId: string | null;
    note: string | null;
    createdAt: string;
    createdByName: string | null;
  }>;
}

interface BarcodeAuditRow {
  id: string;
  timestamp: string;
  actionType: string;
  entityReference: string;
  userDisplay: string;
  userRole: string;
  details: string;
  sha256Hash: string;
  createdAt: string;
}

interface BarcodeControlPanelProps {
  onToast?: (msg: string) => void;
  onRefreshParent?: () => Promise<void>;
  readOnly?: boolean;
}

type PanelTab = "workbench" | "labels" | "diagnostics" | "audit";

export function BarcodeControlPanel({
  onToast,
  onRefreshParent,
  readOnly = false,
}: BarcodeControlPanelProps) {
  const uid = useId();
  const [activeTab, setActiveTab] = useState<PanelTab>("workbench");
  const [loading, setLoading] = useState(false);
  const [canViewCost, setCanViewCost] = useState(false);
  const [filter, setFilter] = useState<BarcodeWorkbenchFilter>("ALL");
  const [warehouseId, setWarehouseId] = useState("");
  const [search, setSearch] = useState("");
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; nameAr: string }>>([]);
  const [items, setItems] = useState<BarcodeOverviewItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<BarcodeAuditRow[]>([]);
  const [stats, setStats] = useState({
    totalItems: 0,
    missingBarcodeCount: 0,
    collisionOrAliasCount: 0,
    nearExpiryCount: 0,
    batchTrackedCount: 0,
    totalTierBarcodes: 0,
    totalActiveAliases: 0,
  });

  // Recode / Issue modal state
  const [recodeTarget, setRecodeTarget] = useState<{
    item: BarcodeOverviewItem;
    conversionId: string | null;
    tierLabel: string;
    currentBarcode: string | null;
  } | null>(null);
  const [recodeSymbology, setRecodeSymbology] = useState<BarcodeSymbology>("EAN13");
  const [recodeValue, setRecodeValue] = useState("");
  const [recodeReason, setRecodeReason] = useState("");
  const [preserveAlias, setPreserveAlias] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");

  // Alias add modal state
  const [aliasTargetItem, setAliasTargetItem] = useState<BarcodeOverviewItem | null>(null);
  const [aliasCode, setAliasCode] = useState("");
  const [aliasType, setAliasType] = useState<BarcodeAliasType>("SUPPLIER");
  const [aliasConversionId, setAliasConversionId] = useState("");
  const [aliasNote, setAliasNote] = useState("");

  // Label designer state
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [presetId, setPresetId] = useState<LabelPresetId>("60x40mm");
  const [labelCopies, setLabelCopies] = useState(1);
  const [showWholesale, setShowWholesale] = useState(true);
  const [showRetail, setShowRetail] = useState(true);
  const [showCost, setShowCost] = useState(false);
  const [showBatchExp, setShowBatchExp] = useState(true);
  const [showLocation, setShowLocation] = useState(true);
  const [lanPrinterRelayUrl, setLanPrinterRelayUrl] = useState("");
  const [exportPreviewCode, setExportPreviewCode] = useState("");

  // Hardware diagnostics calibration state
  const [calibrationActive, setCalibrationActive] = useState(false);
  const [calibrationSamples, setCalibrationSamples] = useState<
    Array<{ at: string; avgIntervalMs: number; charCount: number; raw: string }>
  >([]);

  const loadOverview = useCallback(
    async (manual = false) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({
          action: "overview",
          filter,
          ...(warehouseId ? { warehouseId } : {}),
          ...(search.trim() ? { search: search.trim() } : {}),
        });
        const res = await fetch(`/api/ops/inventory/barcodes?${qs.toString()}`, {
          cache: "no-store",
        });
        const data = (await res.json()) as {
          success?: boolean;
          error?: string;
          canViewCost?: boolean;
          stats?: typeof stats;
          warehouses?: typeof warehouses;
          items?: BarcodeOverviewItem[];
          auditLogs?: BarcodeAuditRow[];
        };
        if (!res.ok) {
          onToast?.(data.error || "تعذر تحميل بيانات لوحة الباركود");
          return;
        }
        setCanViewCost(Boolean(data.canViewCost));
        if (!data.canViewCost) setShowCost(false);
        if (data.stats) setStats(data.stats);
        if (data.warehouses) setWarehouses(data.warehouses);
        if (data.items) setItems(data.items);
        if (data.auditLogs) setAuditLogs(data.auditLogs);
        if (manual) onToast?.("✅ تم تحديث مركز الباركود والملصقات");
      } finally {
        setLoading(false);
      }
    },
    [filter, onToast, search, warehouseId]
  );

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadOverview(false);
    });
    return () => {
      active = false;
    };
  }, [loadOverview]);

  useEffect(() => {
    if (!calibrationActive) return;
    const hid = new HidWedgeScanner({
      maxInterKeyMs: 120,
      minLength: 3,
      allowInsideInputs: true,
      onCalibrationSample: (sample) => {
        setCalibrationSamples((prev) => [
          { at: new Date().toLocaleTimeString(), ...sample },
          ...prev.slice(0, 14),
        ]);
      },
      onScan: () => {},
    });
    hid.start();
    return () => hid.stop();
  }, [calibrationActive]);

  const handleBulkIssueMissing = async () => {
    setSubmitting(true);
    try {
      const res = await fetch("/api/ops/inventory/barcodes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `bc-bulk-issue-${Date.now()}`,
        },
        body: JSON.stringify({
          action: "BULK_ISSUE_MISSING",
          symbology: "EAN13",
          reason: "إصدار جماعي قياسي للأصناف التي تفتقد باركود رئيسي",
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast?.(res.ok ? data.message || "✅ تم الإصدار الجماعي" : data.error || "تعذر الإصدار");
      if (res.ok) {
        await Promise.all([loadOverview(false), onRefreshParent?.()]);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitRecode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recodeTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/ops/inventory/barcodes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `bc-recode-${recodeTarget.item.id}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: recodeTarget.currentBarcode ? "RECODE" : "ISSUE",
          itemId: recodeTarget.item.id,
          conversionId: recodeTarget.conversionId,
          newBarcode: recodeValue.trim() || null,
          symbology: recodeSymbology,
          generateIfMissing: !recodeValue.trim(),
          reason: recodeReason.trim() || "إصدار / إعادة ترميز باركود من لوحة التحكم",
          preserveOldAsAlias: preserveAlias,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast?.(res.ok ? data.message || "✅ تم الحفظ" : data.error || "تعذر الحفظ");
      if (res.ok) {
        setRecodeTarget(null);
        setRecodeValue("");
        setRecodeReason("");
        await Promise.all([loadOverview(false), onRefreshParent?.()]);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddAlias = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aliasTargetItem || !aliasCode.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/ops/inventory/barcodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ADD_ALIAS",
          itemId: aliasTargetItem.id,
          conversionId: aliasConversionId || null,
          barcode: aliasCode.trim(),
          aliasType,
          note: aliasNote.trim() || null,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast?.(res.ok ? data.message || "✅ تم إضافة البديل" : data.error || "تعذر الإضافة");
      if (res.ok) {
        setAliasCode("");
        setAliasNote("");
        setAliasTargetItem(null);
        await loadOverview(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeactivateAlias = async (aliasId: string) => {
    if (submitting) return;
    const confirmed = await confirmAction({
      title: "تعطيل الباركود البديل",
      description: "هل أنت متأكد من تعطيل رمز الباركود البديل هذا؟",
      confirmLabel: "تعطيل",
      cancelLabel: "إلغاء",
      tone: "warning",
    });
    if (!confirmed) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/ops/inventory/barcodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "DEACTIVATE_ALIAS", aliasId }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast?.(res.ok ? data.message || "✅ تم التعطيل" : data.error || "تعذر التعطيل");
      if (res.ok) await loadOverview(false);
    } catch {
      onToast?.("⚠️ خطأ في الاتصال أثناء تعطيل الباركود البديل");
    } finally {
      setSubmitting(false);
    }
  };

  const selectedLabelSpecs = useMemo<LabelItemSpec[]>(() => {
    const picked =
      selectedLabelIds.length > 0
        ? items.filter((i) => selectedLabelIds.includes(i.id))
        : items.filter((i) => Boolean(i.barcode)).slice(0, 4);
    return picked
      .filter((i) => Boolean(i.barcode))
      .map((i) => ({
        sku: i.sku,
        nameAr: i.nameAr,
        nameEn: i.nameEn,
        barcode: i.barcode!,
        symbology: i.symbology || detectBarcodeSymbology(i.barcode!),
        unitLabel: i.baseUnitLabel,
        multiplierToBase: 1,
        wholesalePrice: i.wholesalePrice,
        retailPrice: i.retailPrice,
        internalCost: canViewCost ? i.purchasePrice ?? null : null,
        currency: "YER",
        batchCode: i.nearestBatchCode,
        expiresAt: i.nearestExpiresAt,
        locationPath: i.locationPath,
        copies: labelCopies,
      }));
  }, [canViewCost, items, labelCopies, selectedLabelIds]);

  const labelVisibility = useMemo(
    () => ({
      showSku: true,
      showUnitTier: true,
      showWholesalePrice: showWholesale,
      showRetailPrice: showRetail,
      showInternalCost: showCost && canViewCost,
      canViewCost,
      showBatchAndExpiry: showBatchExp,
      showLocation,
    }),
    [canViewCost, showBatchExp, showCost, showLocation, showRetail, showWholesale]
  );

  const handlePrintOrExport = async (
    format: LabelExportFormat,
    transport: "BROWSER_PRINT" | "DOWNLOAD" | "WEB_SERIAL" | "LAN_RELAY"
  ) => {
    if (selectedLabelSpecs.length === 0) {
      onToast?.("يرجى اختيار صنف واحد على الأقل يحمل باركود صالحاً");
      return;
    }

    if (format === "PRINT_HTML" && transport === "BROWSER_PRINT") {
      const html = buildPrintableLabelsHtml(selectedLabelSpecs, presetId, labelVisibility);
      printLabelsInBrowserIframe(html);
      return;
    }

    let payload: string | Uint8Array;
    let fileName: string;
    let mime: string;

    if (format === "ZPL") {
      payload = buildZplLabels(selectedLabelSpecs, presetId, labelVisibility);
      fileName = `uas-labels-${presetId}.zpl`;
      mime = "text/plain;charset=utf-8";
      setExportPreviewCode(payload);
    } else if (format === "TSPL") {
      payload = buildTsplLabels(selectedLabelSpecs, presetId, labelVisibility);
      fileName = `uas-labels-${presetId}.tspl`;
      mime = "text/plain;charset=utf-8";
      setExportPreviewCode(payload);
    } else if (format === "ESCPOS") {
      payload = buildEscPosLabels(selectedLabelSpecs, labelVisibility);
      fileName = `uas-labels-${presetId}.escpos.bin`;
      mime = "application/octet-stream";
      setExportPreviewCode(`[ESC/POS Binary Payload: ${payload.byteLength} bytes]`);
    } else {
      payload = buildPrintableLabelsHtml(selectedLabelSpecs, presetId, labelVisibility);
      fileName = `uas-labels-${presetId}.html`;
      mime = "text/html;charset=utf-8";
    }

    if (transport === "DOWNLOAD") {
      downloadLabelPayload(payload, fileName, mime);
      onToast?.(`✅ تم تنزيل ملف الطباعة (${fileName})`);
    } else if (transport === "WEB_SERIAL") {
      const res = await sendRawLabelToWebSerial(payload);
      onToast?.(res.ok ? `✅ تم إرسال ${format} مباشرة إلى الطابعة عبر Web Serial` : res.error || "فشل الإرسال");
    } else if (transport === "LAN_RELAY") {
      const res = await sendRawLabelToLanRelay(lanPrinterRelayUrl, payload, format);
      onToast?.(res.ok ? `✅ تم إرسال ${format} إلى مرحّل الطباعة الشبكي` : res.error || "فشل الإرسال الشبكي");
    }
  };

  const caps = typeof window !== "undefined" ? detectHardwareCapabilities() : null;

  return (
    <section
      dir="rtl"
      data-testid="barcode-control-panel"
      className="space-y-4 text-xs"
    >
      {/* Header & KPI Strip */}
      <div className="card-surface rounded-2xl p-4 border border-emerald-200 dark:border-emerald-800/60 bg-gradient-to-l from-emerald-50/60 via-white to-indigo-50/40 dark:from-emerald-950/30 dark:via-slate-900 dark:to-slate-900 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <ScanBarcode className="w-5 h-5 text-emerald-600" />
              <span>مركز الباركود العالمي وطباعة الملصقات (Universal Barcode Hub)</span>
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-300">
              إصدار وإعادة ترميز قياسي (CODE128 • EAN13 • EAN8 • UPCA • ITF14 • GS1-128 • QR) مربوط بالمستودعات والوحدات ودفتر اليومية وسجل التدقيق غير القابل للتعديل.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!readOnly && stats.missingBarcodeCount > 0 && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleBulkIssueMissing()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl accent-bg font-extrabold disabled:opacity-50"
              >
                <Wand2 className="w-3.5 h-3.5" />
                <span>إصدار تلقائي للمفقود ({stats.missingBarcodeCount})</span>
              </button>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadOverview(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>تحديث</span>
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
          <div className="rounded-xl p-2.5 bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
            <div className="text-[10px] text-slate-500 font-bold">إجمالي الأصناف</div>
            <div className="text-base font-black tabular-nums">{stats.totalItems}</div>
          </div>
          <div className="rounded-xl p-2.5 bg-white/80 dark:bg-slate-900/80 border border-amber-200 dark:border-amber-900">
            <div className="text-[10px] text-amber-700 dark:text-amber-300 font-bold">بدون باركود</div>
            <div className="text-base font-black text-amber-600 tabular-nums">{stats.missingBarcodeCount}</div>
          </div>
          <div className="rounded-xl p-2.5 bg-white/80 dark:bg-slate-900/80 border border-indigo-200 dark:border-indigo-900">
            <div className="text-[10px] text-indigo-700 dark:text-indigo-300 font-bold">باركودات التعبئة</div>
            <div className="text-base font-black text-indigo-600 tabular-nums">{stats.totalTierBarcodes}</div>
          </div>
          <div className="rounded-xl p-2.5 bg-white/80 dark:bg-slate-900/80 border border-sky-200 dark:border-sky-900">
            <div className="text-[10px] text-sky-700 dark:text-sky-300 font-bold">بدائل/تعارضات</div>
            <div className="text-base font-black text-sky-600 tabular-nums">{stats.totalActiveAliases}</div>
          </div>
          <div className="rounded-xl p-2.5 bg-white/80 dark:bg-slate-900/80 border border-rose-200 dark:border-rose-900">
            <div className="text-[10px] text-rose-700 dark:text-rose-300 font-bold">قرب انتهاء FEFO</div>
            <div className="text-base font-black text-rose-600 tabular-nums">{stats.nearExpiryCount}</div>
          </div>
          <div className="rounded-xl p-2.5 bg-white/80 dark:bg-slate-900/80 border border-emerald-200 dark:border-emerald-900">
            <div className="text-[10px] text-emerald-700 dark:text-emerald-300 font-bold">تتبع تشغيلات</div>
            <div className="text-base font-black text-emerald-600 tabular-nums">{stats.batchTrackedCount}</div>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {[
            { id: "workbench" as const, label: "الإصدار وإعادة الترميز", icon: Tag },
            { id: "labels" as const, label: "مصمم وطباعة الملصقات (ZPL / TSPL / ESC-POS / A4)", icon: Printer },
            { id: "diagnostics" as const, label: "الماسح ومعايرة العتاد", icon: Activity },
            { id: "audit" as const, label: `سجل التدقيق غير القابل للتعديل (${auditLogs.length})`, icon: History },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-extrabold border ${
                  activeTab === t.id
                    ? "accent-bg border-transparent"
                    : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: Issuance & Recode Workbench */}
      {activeTab === "workbench" && (
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
            <input id="fld-barcodecontrolpanel-1" name="fld_barcodecontrolpanel_2" aria-label="بحث بالاسم، SKU، الباركود، البديل، أو رقم التشغيلة..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث بالاسم، SKU، الباركود، البديل، أو رقم التشغيلة..."
              className="md:col-span-5 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
            />
            <select id="fld-barcodecontrolpanel-3" name="fld_barcodecontrolpanel_4"
              aria-label="تصفية حالة الباركود"
              value={filter}
              onChange={(e) => setFilter(e.target.value as BarcodeWorkbenchFilter)}
              className="md:col-span-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
            >
              <option value="ALL">كل الأصناف ({stats.totalItems})</option>
              <option value="MISSING_BARCODE">أصناف بدون باركود ({stats.missingBarcodeCount})</option>
              <option value="COLLISION_OR_ALIAS">تعارضات وبدائل الباركود ({stats.collisionOrAliasCount})</option>
              <option value="NEAR_EXPIRY">قرب انتهاء الصلاحية / منتهي FEFO ({stats.nearExpiryCount})</option>
              <option value="BATCH_TRACKED">أصناف متتبعة بالتشغيلة ({stats.batchTrackedCount})</option>
            </select>
            <select id="fld-barcodecontrolpanel-5" name="fld_barcodecontrolpanel_6"
              aria-label="تصفية المستودع"
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="md:col-span-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
            >
              <option value="">كل المستودعات</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.nameAr}
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-500">
                <tr>
                  <th className="p-2 text-center w-8">ملصق</th>
                  <th className="p-2 text-right">الصنف / SKU / الموقع</th>
                  <th className="p-2 text-right">الباركود الرئيسي (SVG)</th>
                  <th className="p-2 text-right">وحدات التعبئة والبدائل</th>
                  <th className="p-2 text-right">المخزون / FEFO</th>
                  <th className="p-2 text-right">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((item) => {
                  const checked = selectedLabelIds.includes(item.id);
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="p-2 text-center">
                        <input id={String("fld-barcodecontrolpanel-7")} name="fld_barcodecontrolpanel_8" aria-label="تحديد / Checkbox"
                          type="checkbox"
                          checked={checked}
                          disabled={!item.barcode}
                          onChange={(e) =>
                            setSelectedLabelIds((prev) =>
                              e.target.checked ? [...prev, item.id] : prev.filter((id) => id !== item.id)
                            )
                          }
                        />
                      </td>
                      <td className="p-2 space-y-0.5">
                        <div className="font-extrabold text-slate-900 dark:text-slate-100">{item.nameAr}</div>
                        <div className="text-[10px] text-slate-500 flex flex-wrap gap-2">
                          <bdi dir="ltr" className="font-mono font-bold">{item.sku}</bdi>
                          <span>{item.baseUnitLabel}</span>
                          {item.locationPath && <span>{item.locationPath}</span>}
                        </div>
                      </td>
                      <td className="p-2">
                        {item.barcode ? (
                          <div className="space-y-1">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={barcodeSvgToDataUri(
                                renderBarcodeSvg(item.barcode, item.symbology || undefined, {
                                  height: 36,
                                  moduleWidth: 1.4,
                                  showText: true,
                                })
                              )}
                              alt={item.barcode}
                              className="h-10 max-w-[170px] bg-white rounded border border-slate-200 p-0.5"
                            />
                            <div className="text-[10px] text-slate-500 font-mono" dir="ltr">
                              {item.symbology}
                            </div>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]">
                            <AlertTriangle className="w-3 h-3" />
                            <span>غير مُصدَر</span>
                          </span>
                        )}
                      </td>
                      <td className="p-2 space-y-1">
                        {item.conversions.map((c) => (
                          <div key={c.id} className="flex items-center gap-1.5 text-[10px]">
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-200 font-bold">
                              {c.unitLabel} ×{c.multiplierToBase}
                            </span>
                            <bdi dir="ltr" className="font-mono text-slate-600 dark:text-slate-300">
                              {c.barcode || "—"}
                            </bdi>
                            {!readOnly && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRecodeTarget({
                                    item,
                                    conversionId: c.id,
                                    tierLabel: `${c.unitLabel} (×${c.multiplierToBase})`,
                                    currentBarcode: c.barcode,
                                  });
                                  setRecodeSymbology(c.multiplierToBase > 1 ? "ITF14" : "EAN13");
                                  setRecodeValue("");
                                  setRecodeReason("");
                                }}
                                className="text-emerald-700 hover:underline font-bold"
                              >
                                {c.barcode ? "تعديل" : "إصدار"}
                              </button>
                            )}
                          </div>
                        ))}
                        {item.aliases.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {item.aliases.map((al) => (
                              <span
                                key={al.id}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-200 border border-sky-200 dark:border-sky-800 text-[10px]"
                              >
                                <span className="font-bold">{al.aliasType}:</span>
                                <bdi dir="ltr" className="font-mono">{al.barcode}</bdi>
                                {!readOnly && (
                                  <button
                                    type="button"
                                    onClick={() => void handleDeactivateAlias(al.id)}
                                    title="تعطيل البديل"
                                    className="text-rose-500 hover:text-rose-700"
                                  >
                                    <Trash2 className="w-2.5 h-2.5" />
                                  </button>
                                )}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="p-2 space-y-0.5">
                        <div className="font-bold tabular-nums">
                          متاح: {fmtNum(item.availableBaseQty)} / فعلي: {fmtNum(item.onHandBaseQty)}
                        </div>
                        {item.nearestBatchCode && (
                          <div className="text-[10px] font-mono text-slate-500" dir="ltr">
                            LOT: {item.nearestBatchCode}
                          </div>
                        )}
                        {item.nearestExpiresAt && (
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              item.expiryStatus === "EXPIRED"
                                ? "bg-rose-100 text-rose-800"
                                : item.expiryStatus === "NEAR_EXPIRY"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-emerald-100 text-emerald-800"
                            }`}
                          >
                            EXP: {item.nearestExpiresAt}
                          </span>
                        )}
                      </td>
                      <td className="p-2">
                        <div className="flex flex-wrap gap-1">
                          {!readOnly && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setRecodeTarget({
                                    item,
                                    conversionId: null,
                                    tierLabel: `الوحدة الأساسية (${item.baseUnitLabel})`,
                                    currentBarcode: item.barcode,
                                  });
                                  setRecodeSymbology(item.symbology || "EAN13");
                                  setRecodeValue("");
                                  setRecodeReason("");
                                }}
                                className="px-2 py-1 rounded-lg border border-emerald-300 text-emerald-700 dark:text-emerald-300 font-bold"
                              >
                                {item.barcode ? "إعادة ترميز" : "إصدار"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setAliasTargetItem(item);
                                  setAliasCode("");
                                  setAliasConversionId("");
                                  setAliasNote("");
                                }}
                                className="px-2 py-1 rounded-lg border border-sky-300 text-sky-700 dark:text-sky-300 font-bold inline-flex items-center gap-0.5"
                              >
                                <Plus className="w-3 h-3" />
                                <span>بديل</span>
                              </button>
                            </>
                          )}
                          {item.barcode && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedLabelIds([item.id]);
                                setActiveTab("labels");
                              }}
                              className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-0.5"
                            >
                              <Printer className="w-3 h-3" />
                              <span>ملصق</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-slate-400">
                      لا توجد أصناف مطابقة لمعايير التصفية الحالية.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: Label Designer & Multi-Transport Printer */}
      {activeTab === "labels" && (
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-4">
              <label htmlFor={`${uid}-preset`} className="block text-[10px] font-bold text-slate-500 mb-1">
                قالب المقاس / الورقة
              </label>
              <select name="fld_barcodecontrolpanel_9"
                id={`${uid}-preset`}
                value={presetId}
                onChange={(e) => setPresetId(e.target.value as LabelPresetId)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold"
              >
                {(Object.keys(LABEL_PRESETS) as LabelPresetId[]).map((k) => (
                  <option key={k} value={k}>
                    {LABEL_PRESETS[k].labelAr}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <label htmlFor={`${uid}-copies`} className="block text-[10px] font-bold text-slate-500 mb-1">
                عدد النسخ لكل صنف
              </label>
              <input name="fld_barcodecontrolpanel_10"
                id={`${uid}-copies`}
                type="number"
                min={1}
                max={200}
                value={labelCopies}
                onChange={(e) => setLabelCopies(Math.max(1, Number(e.target.value) || 1))}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
              />
            </div>
            <div className="md:col-span-6">
              <label htmlFor={`${uid}-lan`} className="block text-[10px] font-bold text-slate-500 mb-1">
                مرحّل الطباعة الشبكي (LAN Print Relay URL — اختياري)
              </label>
              <input name="fld_barcodecontrolpanel_11"
                id={`${uid}-lan`}
                value={lanPrinterRelayUrl}
                onChange={(e) => setLanPrinterRelayUrl(e.target.value)}
                placeholder="http://127.0.0.1:9191/print"
                dir="ltr"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
              />
            </div>
          </div>

          {/* RBAC-Gated Field Toggles */}
          <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <label className="inline-flex items-center gap-1.5 font-bold">
              <input id="fld-barcodecontrolpanel-12" name="fld_barcodecontrolpanel_13" type="checkbox" checked={showWholesale} onChange={(e) => setShowWholesale(e.target.checked)} />
              <span>إظهار سعر الجملة</span>
            </label>
            <label className="inline-flex items-center gap-1.5 font-bold">
              <input id="fld-barcodecontrolpanel-14" name="fld_barcodecontrolpanel_15" type="checkbox" checked={showRetail} onChange={(e) => setShowRetail(e.target.checked)} />
              <span>إظهار سعر التجزئة</span>
            </label>
            {canViewCost ? (
              <label className="inline-flex items-center gap-1.5 font-bold text-amber-700 dark:text-amber-300">
                <input id="fld-barcodecontrolpanel-16" name="fld_barcodecontrolpanel_17" type="checkbox" checked={showCost} onChange={(e) => setShowCost(e.target.checked)} />
                <span>إظهار التكلفة الداخلية (RBAC مخوّل)</span>
              </label>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] text-slate-500 font-bold">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                <span>حقل التكلفة مخفي تلقائياً حسب صلاحيات الدور</span>
              </span>
            )}
            <label className="inline-flex items-center gap-1.5 font-bold">
              <input id="fld-barcodecontrolpanel-18" name="fld_barcodecontrolpanel_19" type="checkbox" checked={showBatchExp} onChange={(e) => setShowBatchExp(e.target.checked)} />
              <span>التشغيلة والصلاحية (FEFO)</span>
            </label>
            <label className="inline-flex items-center gap-1.5 font-bold">
              <input id="fld-barcodecontrolpanel-20" name="fld_barcodecontrolpanel_21" type="checkbox" checked={showLocation} onChange={(e) => setShowLocation(e.target.checked)} />
              <span>الموقع المخزني</span>
            </label>
          </div>

          {/* Live SVG Label Preview */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {selectedLabelSpecs.slice(0, 8).map((spec, idx) => (
              <div
                key={`${spec.sku}-${idx}`}
                className="rounded-xl p-3 bg-white text-slate-900 border-2 border-dashed border-slate-300 flex flex-col items-center text-center gap-1 shadow-sm"
              >
                <div className="font-black text-xs line-clamp-1">{spec.nameAr}</div>
                <div className="text-[10px] font-mono text-slate-500" dir="ltr">
                  {spec.sku} • {spec.unitLabel}
                </div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={barcodeSvgToDataUri(
                    renderBarcodeSvg(spec.barcode, spec.symbology, {
                      height: spec.symbology === "QR" ? 72 : 44,
                      width: spec.symbology === "QR" ? 72 : undefined,
                      moduleWidth: 1.6,
                      showText: spec.symbology !== "QR",
                    })
                  )}
                  alt={spec.barcode}
                  className="max-w-full h-14 object-contain"
                />
                <div className="text-[10px] font-extrabold flex flex-wrap justify-center gap-2">
                  {showWholesale && spec.wholesalePrice != null && <span>جملة: {fmtNum(spec.wholesalePrice)}</span>}
                  {showRetail && spec.retailPrice != null && <span>تجزئة: {fmtNum(spec.retailPrice)}</span>}
                  {canViewCost && showCost && spec.internalCost != null && (
                    <span className="text-amber-700">C:{fmtNum(spec.internalCost)}</span>
                  )}
                </div>
                {showBatchExp && (spec.batchCode || spec.expiresAt) && (
                  <div className="text-[9px] font-mono text-slate-500" dir="ltr">
                    {[spec.batchCode ? `LOT:${spec.batchCode}` : "", spec.expiresAt ? `EXP:${spec.expiresAt}` : ""]
                      .filter(Boolean)
                      .join(" • ")}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Multi-Transport Print / Export Actions */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handlePrintOrExport("PRINT_HTML", "BROWSER_PRINT")}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl accent-bg font-extrabold"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة / حفظ PDF ({selectedLabelSpecs.length} صنف × {labelCopies})</span>
            </button>
            <button
              type="button"
              onClick={() => void handlePrintOrExport("ZPL", "DOWNLOAD")}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>ZPL (.zpl)</span>
            </button>
            <button
              type="button"
              onClick={() => void handlePrintOrExport("TSPL", "DOWNLOAD")}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>TSPL (.tspl)</span>
            </button>
            <button
              type="button"
              onClick={() => void handlePrintOrExport("ESCPOS", "DOWNLOAD")}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>ESC/POS (.bin)</span>
            </button>
            <button
              type="button"
              onClick={() => void handlePrintOrExport("ZPL", "WEB_SERIAL")}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-indigo-300 text-indigo-700 dark:text-indigo-300 font-bold"
            >
              <span>إرسال ZPL عبر Web Serial</span>
            </button>
            <button
              type="button"
              onClick={() => void handlePrintOrExport("TSPL", "LAN_RELAY")}
              disabled={!lanPrinterRelayUrl.trim()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-amber-300 text-amber-700 dark:text-amber-300 font-bold disabled:opacity-50"
            >
              <span>إرسال TSPL عبر LAN Relay</span>
            </button>
          </div>

          {exportPreviewCode && (
            <pre
              dir="ltr"
              className="p-3 rounded-xl bg-slate-950 text-emerald-300 font-mono text-[10px] overflow-x-auto max-h-48"
            >
              {exportPreviewCode}
            </pre>
          )}
        </div>
      )}

      {/* TAB 3: Scanner & Hardware Diagnostics / Calibration Pad */}
      {activeTab === "diagnostics" && (
        <div className="space-y-4">
          <BarcodeScannerControl
            defaultMode="LOOKUP_ONLY"
            warehouseId={warehouseId || null}
            onOperationCompleted={() => void loadOverview(false)}
            onToast={onToast}
          />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Hardware Capability Matrix */}
            <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-2">
              <h4 className="font-black flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>مصفوفة جاهزية العتاد والمتصفح الحالية</span>
              </h4>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                {[
                  ["HID USB / 2.4G / BT Wedge", caps?.hidWedge],
                  ["Camera Stream (getUserMedia)", caps?.camera],
                  ["Native BarcodeDetector API", caps?.nativeBarcodeDetector],
                  ["@zxing/browser Fallback", caps?.zxingFallback],
                  ["Web Serial (USB-CDC / COM)", caps?.webSerial],
                  ["Web Bluetooth (BLE GATT)", caps?.webBluetooth],
                  ["Capacitor / Android Bridge", caps?.capacitorNative],
                  ["Web Audio & Haptic Feedback", caps?.audioFeedback || caps?.hapticFeedback],
                ].map(([label, ok]) => (
                  <div
                    key={String(label)}
                    className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                  >
                    <span dir="ltr" className="font-bold">
                      {String(label)}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                        ok
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {ok ? "مدعوم" : "غير متاح"}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* HID Timing Calibration Pad */}
            <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-black flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-indigo-600" />
                  <span>لوحة معايرة سرعة ماسح HID (Calibration Pad)</span>
                </h4>
                <button
                  type="button"
                  onClick={() => setCalibrationActive((v) => !v)}
                  className={`px-3 py-1 rounded-lg font-extrabold ${
                    calibrationActive ? "bg-rose-600 text-white" : "accent-bg"
                  }`}
                >
                  {calibrationActive ? "إيقاف المعايرة" : "بدء اختبار الماسح"}
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                فعّل الاختبار وامسح أي باركود بالماسح السلكي أو اللاسلكي لقياس متوسط الفاصل الزمني بين الأحرف (ms) والتحقق من بادئة/لاحقة الإدخال.
              </p>
              <div className="space-y-1 max-h-44 overflow-y-auto">
                {calibrationSamples.map((s, idx) => (
                  <div
                    key={`${s.at}-${idx}`}
                    className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between font-mono text-[11px]"
                    dir="ltr"
                  >
                    <span className="font-bold truncate max-w-[200px]">{s.raw}</span>
                    <span>
                      {s.charCount} chars • <b>{s.avgIntervalMs} ms/key</b> ({s.at})
                    </span>
                  </div>
                ))}
                {calibrationSamples.length === 0 && (
                  <div className="p-4 text-center text-slate-400 border border-dashed rounded-xl">
                    بانتظار قراءة اختبارية من الماسح...
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Immutable Recode Audit Log Viewer */}
      {activeTab === "audit" && (
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-black flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>سجل تدقيق الباركود غير القابل للتعديل (Immutable SHA-256 Audit Log)</span>
            </h4>
            <span className="text-[10px] text-slate-500">
              يُوثّق كل إصدار وإعادة ترميز (old → new) دون المساس بأي قيد يومية مرحّل
            </span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-500">
                <tr>
                  <th className="p-2 text-right">التوقيت</th>
                  <th className="p-2 text-right">نوع العملية</th>
                  <th className="p-2 text-right">المرجع</th>
                  <th className="p-2 text-right">المستخدم</th>
                  <th className="p-2 text-right">التفاصيل (القديم → الجديد والسبب)</th>
                  <th className="p-2 text-right">بصمة SHA-256</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {auditLogs.map((a) => (
                  <tr key={a.id}>
                    <td className="p-2 whitespace-nowrap font-mono text-[10px]">
                      {formatIsoToDmyTime(a.createdAt)}
                    </td>
                    <td className="p-2">
                      <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 font-mono text-[10px] font-bold">
                        {a.actionType}
                      </span>
                    </td>
                    <td className="p-2 font-mono text-[10px]" dir="ltr">{a.entityReference}</td>
                    <td className="p-2 font-bold">{a.userDisplay}</td>
                    <td className="p-2 text-slate-700 dark:text-slate-300">{a.details}</td>
                    <td className="p-2 font-mono text-[10px] text-slate-400" dir="ltr">
                      {a.sha256Hash.slice(0, 14)}…
                    </td>
                  </tr>
                ))}
                {auditLogs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-slate-400">
                      لا توجد عمليات مسجلة بعد في سجل تدقيق الباركود لهذه المنشأة.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Recode / Issue Modal */}
      {recodeTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSubmitRecode(e)}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 max-w-md w-full p-4 space-y-3 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h4 className="font-black text-sm">
                {recodeTarget.currentBarcode ? "إعادة ترميز الباركود" : "إصدار باركود جديد"}
              </h4>
              <button type="button" onClick={() => setRecodeTarget(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-[11px] space-y-0.5">
              <div className="font-extrabold">{recodeTarget.item.nameAr}</div>
              <div className="text-slate-500">
                <bdi dir="ltr" className="font-mono">{recodeTarget.item.sku}</bdi> • {recodeTarget.tierLabel}
              </div>
              {recodeTarget.currentBarcode && (
                <div className="text-amber-700 dark:text-amber-300 font-mono" dir="ltr">
                  Current: {recodeTarget.currentBarcode}
                </div>
              )}
            </div>
            <div>
              <label htmlFor="fld-barcodecontrolpanel-22" className="block text-[10px] font-bold text-slate-500 mb-1">نظام الترميز (Symbology)</label>
              <select id="fld-barcodecontrolpanel-22" name="fld_barcodecontrolpanel_23" aria-label="اختيار / Select"
                value={recodeSymbology}
                onChange={(e) => setRecodeSymbology(e.target.value as BarcodeSymbology)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold"
              >
                {BARCODE_SYMBOLOGIES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="fld-barcodecontrolpanel-24" className="block text-[10px] font-bold text-slate-500 mb-1">
                الباركود الجديد (اتركه فارغاً للتوليد التلقائي مع رقم تحقق صحيح)
              </label>
              <input id="fld-barcodecontrolpanel-24" name="fld_barcodecontrolpanel_25" aria-label="توليد تلقائي فريد..."
                value={recodeValue}
                onChange={(e) => setRecodeValue(e.target.value)}
                placeholder="توليد تلقائي فريد..."
                dir="ltr"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
              />
            </div>
            <div>
              <label htmlFor="fld-barcodecontrolpanel-26" className="block text-[10px] font-bold text-slate-500 mb-1">
                سبب الإصدار / إعادة الترميز (إلزامي للتدقيق)
              </label>
              <input id="fld-barcodecontrolpanel-26" name="fld_barcodecontrolpanel_27" aria-label="مثال: تعارض باركود مورد / تحديث عبوة كرتون جديدة"
                required
                value={recodeReason}
                onChange={(e) => setRecodeReason(e.target.value)}
                placeholder="مثال: تعارض باركود مورد / تحديث عبوة كرتون جديدة"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            {recodeTarget.currentBarcode && (
              <label className="inline-flex items-center gap-2 font-bold text-[11px]">
                <input id="fld-barcodecontrolpanel-28" name="fld_barcodecontrolpanel_29"
                  type="checkbox"
                  checked={preserveAlias}
                  onChange={(e) => setPreserveAlias(e.target.checked)}
                />
                <span>الاحتفاظ بالباركود القديم كبديل (RECODED Alias) لضمان قراءة الملصقات السابقة</span>
              </label>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setRecodeTarget(null)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 rounded-xl accent-bg font-extrabold disabled:opacity-50"
              >
                {submitting ? "جاري الحفظ..." : "اعتماد وتوثيق"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Alias Modal */}
      {aliasTargetItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleAddAlias(e)}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 max-w-md w-full p-4 space-y-3 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h4 className="font-black text-sm flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-sky-600" />
                <span>إضافة باركود بديل (Barcode Alias)</span>
              </h4>
              <button type="button" onClick={() => setAliasTargetItem(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
              {aliasTargetItem.nameAr} (<bdi dir="ltr" className="font-mono">{aliasTargetItem.sku}</bdi>)
            </div>
            <div>
              <label htmlFor="fld-barcodecontrolpanel-30" className="block text-[10px] font-bold text-slate-500 mb-1">قيمة الباركود البديل</label>
              <input id="fld-barcodecontrolpanel-30" name="fld_barcodecontrolpanel_31" aria-label="6291001001011"
                required
                value={aliasCode}
                onChange={(e) => setAliasCode(e.target.value)}
                dir="ltr"
                placeholder="6291001001011"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="fld-barcodecontrolpanel-32" className="block text-[10px] font-bold text-slate-500 mb-1">نوع البديل</label>
                <select id="fld-barcodecontrolpanel-32" name="fld_barcodecontrolpanel_33" aria-label="اختيار / Select"
                  value={aliasType}
                  onChange={(e) => setAliasType(e.target.value as BarcodeAliasType)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {BARCODE_ALIAS_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="fld-barcodecontrolpanel-34" className="block text-[10px] font-bold text-slate-500 mb-1">ربط بوحدة تعبئة</label>
                <select id="fld-barcodecontrolpanel-34" name="fld_barcodecontrolpanel_35" aria-label="اختيار / Select"
                  value={aliasConversionId}
                  onChange={(e) => setAliasConversionId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="">الوحدة الأساسية ({aliasTargetItem.baseUnitLabel})</option>
                  {aliasTargetItem.conversions.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.unitLabel} (×{c.multiplierToBase})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="fld-barcodecontrolpanel-36" className="block text-[10px] font-bold text-slate-500 mb-1">ملاحظة</label>
              <input id="fld-barcodecontrolpanel-36" name="fld_barcodecontrolpanel_37" aria-label="مثال: باركود المورد الرئيسي / كرتون دفعة 2026"
                value={aliasNote}
                onChange={(e) => setAliasNote(e.target.value)}
                placeholder="مثال: باركود المورد الرئيسي / كرتون دفعة 2026"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAliasTargetItem(null)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 rounded-xl accent-bg font-extrabold disabled:opacity-50"
              >
                حفظ البديل
              </button>
            </div>
          </form>
        </div>
      )}
      {confirmDialog}
    </section>
  );
}
