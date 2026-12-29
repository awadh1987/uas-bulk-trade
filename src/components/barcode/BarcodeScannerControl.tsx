"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  Bluetooth,
  Camera,
  CameraOff,
  CheckCircle2,
  Flashlight,
  Image as ImageIcon,
  Keyboard,
  Layers,
  Radio,
  RefreshCw,
  ScanBarcode,
  Usb,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  CameraBarcodeScanner,
  decodeBarcodeFromImageOrPdfFile,
  detectHardwareCapabilities,
  HidWedgeScanner,
  LanIntentRelayScanner,
  playScanFeedback,
  WebBluetoothScanner,
  WebSerialScanner,
  type BarcodeScanEvent,
  type ScannerTransportKind,
} from "@/lib/barcode/scannerTransports";
import type {
  BarcodeResolutionCandidate,
  BarcodeResolutionResult,
} from "@/lib/barcode/barcodeEngine";
import type { BarcodeScanOperationMode } from "@/lib/barcode/barcodeAccountingBridge";
import { fmtNum } from "@/lib/formulas";

export interface ScanLedgerEntry {
  id: string;
  timestamp: string;
  code: string;
  transport: ScannerTransportKind;
  mode: BarcodeScanOperationMode;
  status: "MATCHED" | "AMBIGUOUS" | "EXECUTED" | "NOT_FOUND" | "ERROR";
  itemLabel?: string;
  unitLabel?: string;
  qty?: number;
  baseQty?: number;
  referenceId?: string | null;
  lotHint?: string | null;
  journalEntryNumber?: string | null;
  message: string;
}

interface BarcodeScannerControlProps {
  defaultMode?: BarcodeScanOperationMode;
  warehouseId?: string | null;
  referenceId?: string | null;
  referenceType?: string | null;
  compact?: boolean;
  duplicateDebounceMs?: number;
  onResolved?: (candidate: BarcodeResolutionCandidate, event: BarcodeScanEvent) => void;
  onNotFound?: (code: string, event: BarcodeScanEvent) => void;
  onOperationCompleted?: (result: {
    mode: BarcodeScanOperationMode;
    candidate: BarcodeResolutionCandidate;
    baseQty: number;
    journalEntryNumber?: string | null;
  }) => void;
  onToast?: (msg: string) => void;
}

const MODE_LABELS_AR: Record<BarcodeScanOperationMode, string> = {
  LOOKUP_ONLY: "استعلام وفحص فوري",
  GRN_RECEIVE: "استلام بضاعة (GRN / وارد)",
  PICK_PACK: "التقاط وتجهيز (Pick & Pack)",
  DISPATCH_POD: "صرف شحنة وتسليم (Dispatch / POD)",
  RETURN_QC: "فحص وإرجاع مرتجع (Return QC)",
  POS_SALE_LOOKUP: "بيع سريع / نقطة بيع (POS)",
  STOCK_ADJUST_IN: "تسوية زيادة مخزنية (+)",
  STOCK_ADJUST_OUT: "تسوية عجز/تالف (-)",
};

export function BarcodeScannerControl({
  defaultMode = "LOOKUP_ONLY",
  warehouseId = null,
  referenceId = "",
  referenceType = "",
  compact = false,
  duplicateDebounceMs = 450,
  onResolved,
  onNotFound,
  onOperationCompleted,
  onToast,
}: BarcodeScannerControlProps) {
  const uid = useId();
  const [modeOverride, setModeOverride] = useState<{ base: BarcodeScanOperationMode; value: BarcodeScanOperationMode } | null>(null);
  const mode = modeOverride && modeOverride.base === defaultMode ? modeOverride.value : defaultMode;
  const setMode = (next: BarcodeScanOperationMode) => setModeOverride({ base: defaultMode, value: next });
  const [manualCode, setManualCode] = useState("");
  const [enteredQty, setEnteredQty] = useState("1");
  const [refOverride, setRefOverride] = useState<{ base: string; value: string } | null>(null);
  const baseRefId = referenceId || "";
  const refInput = refOverride && refOverride.base === baseRefId ? refOverride.value : baseRefId;
  const setRefInput = (next: string) => setRefOverride({ base: baseRefId, value: next });
  const [batchInput, setBatchInput] = useState("");
  const [expiryInput, setExpiryInput] = useState("");
  const [postGl, setPostGl] = useState(true);

  const [hidEnabled, setHidEnabled] = useState(true);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [torchOn, setTorchOn] = useState(false);
  const [serialConnected, setSerialConnected] = useState(false);
  const [bleConnected, setBleConnected] = useState(false);
  const [relayUrl, setRelayUrl] = useState("");
  const [relayActive, setRelayActive] = useState(false);
  const [transportStatus, setTransportStatus] = useState("ماسح لوحة المفاتيح (USB/2.4G/BT HID) جاهز");

  const [busy, setBusy] = useState(false);
  const [lastResolution, setLastResolution] = useState<BarcodeResolutionResult | null>(null);
  const [pendingAmbiguous, setPendingAmbiguous] = useState<{
    event: BarcodeScanEvent;
    resolution: BarcodeResolutionResult;
  } | null>(null);
  const [scanLedger, setScanLedger] = useState<ScanLedgerEntry[]>([]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraRef = useRef<CameraBarcodeScanner | null>(null);
  const serialRef = useRef<WebSerialScanner | null>(null);
  const bleRef = useRef<WebBluetoothScanner | null>(null);
  const relayRef = useRef<LanIntentRelayScanner | null>(null);
  const lastScanRef = useRef<{ code: string; at: number } | null>(null);

  const caps = typeof window !== "undefined" ? detectHardwareCapabilities() : null;

  const appendLedger = useCallback((entry: Omit<ScanLedgerEntry, "id" | "timestamp">) => {
    setScanLedger((prev) => [
      {
        ...entry,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
      },
      ...prev.slice(0, 39),
    ]);
  }, []);

  const executeScan = useCallback(
    async (
      event: BarcodeScanEvent,
      selection?: { itemId: string; conversionId?: string | null; variantId?: string | null }
    ) => {
      const code = event.code.trim();
      if (!code) return;
      if (!selection && event.transport !== "MANUAL" && duplicateDebounceMs > 0) {
        const nowMs = Date.now();
        if (
          lastScanRef.current &&
          lastScanRef.current.code === code &&
          nowMs - lastScanRef.current.at < duplicateDebounceMs
        ) {
          return;
        }
        lastScanRef.current = { code, at: nowMs };
      }
      setBusy(true);
      try {
        const res = await fetch("/api/ops/inventory/barcodes", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(mode !== "LOOKUP_ONLY" && mode !== "POS_SALE_LOOKUP"
              ? { "X-Idempotency-Key": `bc-scan-${mode}-${code}-${Date.now()}` }
              : {}),
          },
          body: JSON.stringify({
            action: "SCAN_OPERATE",
            mode,
            code,
            selectedItemId: selection?.itemId || undefined,
            selectedConversionId: selection?.conversionId || undefined,
            selectedVariantId: selection?.variantId || undefined,
            warehouseId: warehouseId || undefined,
            enteredQty: Math.max(0.0001, Number(enteredQty || 1) || 1),
            referenceType: referenceType || undefined,
            referenceId: refInput.trim() || undefined,
            batchCode: batchInput.trim() || undefined,
            expiresAt: expiryInput.trim() || undefined,
            postGl,
          }),
        });
        const data = (await res.json()) as {
          success?: boolean;
          error?: string;
          resolution?: BarcodeResolutionResult;
          chosenMatch?: BarcodeResolutionCandidate | null;
          requiresDisambiguation?: boolean;
          enteredQty?: number;
          baseQty?: number;
          journalEntry?: { entryNumber: string } | null;
        };

        if (!res.ok) {
          playScanFeedback("error", { audio: audioEnabled });
          const errMsg = data.error || "تعذر تنفيذ المسح";
          onToast?.(errMsg);
          appendLedger({
            code,
            transport: event.transport,
            mode,
            status: "ERROR",
            referenceId: refInput.trim() || null,
            message: errMsg,
          });
          return;
        }

        if (data.resolution) setLastResolution(data.resolution);

        if (data.requiresDisambiguation && data.resolution) {
          playScanFeedback("ambiguous", { audio: audioEnabled });
          setPendingAmbiguous({ event, resolution: data.resolution });
          appendLedger({
            code,
            transport: event.transport,
            mode,
            status: "AMBIGUOUS",
            referenceId: refInput.trim() || null,
            message: `تطابق متعدد (${data.resolution.matches.length} خيارات) — بانتظار اختيار الوحدة/الصنف`,
          });
          return;
        }

        if (!data.chosenMatch) {
          playScanFeedback("error", { audio: audioEnabled });
          appendLedger({
            code,
            transport: event.transport,
            mode,
            status: "NOT_FOUND",
            referenceId: refInput.trim() || null,
            message: `الباركود (${code}) غير مسجل في كتالوج المنشأة`,
          });
          onNotFound?.(code, event);
          onToast?.(`⚠️ الباركود (${code}) غير مرتبط بأي صنف أو وحدة تعبئة`);
          return;
        }

        playScanFeedback("success", { audio: audioEnabled });
        setPendingAmbiguous(null);
        const m = data.chosenMatch;
        onResolved?.(m, event);

        const executed = mode !== "LOOKUP_ONLY" && mode !== "POS_SALE_LOOKUP";
        if (executed) {
          onOperationCompleted?.({
            mode,
            candidate: m,
            baseQty: data.baseQty || 0,
            journalEntryNumber: data.journalEntry?.entryNumber ?? null,
          });
          onToast?.(
            `✅ ${MODE_LABELS_AR[mode]}: ${m.nameAr} (${data.enteredQty} ${m.unitLabel} = ${data.baseQty} أساسي)${data.journalEntry ? ` • قيد ${data.journalEntry.entryNumber}` : ""}`
          );
        }

        appendLedger({
          code,
          transport: event.transport,
          mode,
          status: executed ? "EXECUTED" : "MATCHED",
          itemLabel: `${m.sku} — ${m.nameAr}`,
          unitLabel: `${m.unitLabel} (×${m.multiplierToBase})`,
          qty: data.enteredQty,
          baseQty: data.baseQty,
          referenceId: refInput.trim() || null,
          lotHint: m.fefoLotHint?.batchCode || m.fefoLotHint?.lotNumber || null,
          journalEntryNumber: data.journalEntry?.entryNumber ?? null,
          message: executed
            ? `تم التنفيذ (${data.baseQty} أساسي)${data.journalEntry ? ` • ${data.journalEntry.entryNumber}` : ""}`
            : `متاح: ${fmtNum(m.availableBaseQty)} • جملة: ${fmtNum(m.bulkUnitPrice ?? 0)} • تجزئة: ${fmtNum(m.partialUnitPrice ?? 0)}`,
        });
      } catch {
        playScanFeedback("error", { audio: audioEnabled });
        onToast?.("تعذر الاتصال بالخادم أثناء فحص الباركود");
      } finally {
        setBusy(false);
      }
    },
    [
      appendLedger,
      audioEnabled,
      batchInput,
      duplicateDebounceMs,
      enteredQty,
      expiryInput,
      mode,
      onNotFound,
      onOperationCompleted,
      onResolved,
      onToast,
      postGl,
      refInput,
      referenceType,
      warehouseId,
    ]
  );

  // HID Wedge listener lifecycle
  useEffect(() => {
    if (!hidEnabled) return;
    const hid = new HidWedgeScanner({
      onScan: (evt) => {
        void executeScan(evt);
      },
    });
    hid.start();
    return () => hid.stop();
  }, [hidEnabled, executeScan]);

  // Cleanup active hardware streams on unmount
  useEffect(() => {
    return () => {
      cameraRef.current?.stop();
      void serialRef.current?.disconnect();
      void bleRef.current?.disconnect();
      relayRef.current?.stop();
    };
  }, []);

  const toggleCamera = async (nextFacing?: "environment" | "user") => {
    if (cameraActive && !nextFacing) {
      cameraRef.current?.stop();
      setCameraActive(false);
      setTorchOn(false);
      setTransportStatus("تم إيقاف الكاميرا");
      return;
    }
    const targetFacing = nextFacing || facingMode;
    setFacingMode(targetFacing);
    setCameraActive(true);
    setTimeout(async () => {
      if (!videoRef.current) return;
      if (!cameraRef.current) cameraRef.current = new CameraBarcodeScanner();
      const ok = await cameraRef.current.start({
        videoEl: videoRef.current,
        facingMode: targetFacing,
        onScan: (evt) => void executeScan(evt),
        onStatus: setTransportStatus,
        onError: (msg) => {
          setCameraActive(false);
          onToast?.(msg);
        },
      });
      if (!ok) setCameraActive(false);
    }, 60);
  };

  const handleToggleTorch = async () => {
    if (!cameraRef.current) return;
    const res = await cameraRef.current.toggleTorch();
    if (res.ok) setTorchOn(res.torchOn);
    else onToast?.("الفلاش غير مدعوم على هذه العدسة");
  };

  const handleConnectSerial = async () => {
    if (serialConnected) {
      await serialRef.current?.disconnect();
      setSerialConnected(false);
      setTransportStatus("تم فصل منفذ Serial");
      return;
    }
    if (!serialRef.current) serialRef.current = new WebSerialScanner();
    const ok = await serialRef.current.connect({
      onScan: (evt) => void executeScan(evt),
      onStatus: setTransportStatus,
      onError: (msg) => onToast?.(msg),
    });
    setSerialConnected(ok);
  };

  const handleConnectBle = async () => {
    if (bleConnected) {
      await bleRef.current?.disconnect();
      setBleConnected(false);
      setTransportStatus("تم فصل Bluetooth BLE");
      return;
    }
    if (!bleRef.current) bleRef.current = new WebBluetoothScanner();
    const ok = await bleRef.current.connect({
      onScan: (evt) => void executeScan(evt),
      onStatus: setTransportStatus,
      onError: (msg) => onToast?.(msg),
    });
    setBleConnected(ok);
  };

  const handleToggleRelay = () => {
    if (relayActive) {
      relayRef.current?.stop();
      setRelayActive(false);
      setTransportStatus("تم إيقاف مرحّل LAN / Intent");
      return;
    }
    if (!relayRef.current) relayRef.current = new LanIntentRelayScanner();
    relayRef.current.start({
      wsUrl: relayUrl.trim() || undefined,
      onScan: (evt) => void executeScan(evt),
      onStatus: setTransportStatus,
      onError: (msg) => onToast?.(msg),
    });
    setRelayActive(true);
  };

  const handleImagePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      const decoded = await decodeBarcodeFromImageOrPdfFile(file);
      if (decoded.codes.length === 0) {
        onToast?.(decoded.error || "لم يتم العثور على باركود في الملف");
        return;
      }
      await executeScan({
        code: decoded.codes[0],
        raw: decoded.codes[0],
        transport: "IMAGE_PDF",
        timestamp: new Date().toISOString(),
        meta: { sourceLabel: `${file.name} (${decoded.method})` },
      });
    } finally {
      setBusy(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const code = manualCode.trim();
    if (!code) return;
    setManualCode("");
    void executeScan({
      code,
      raw: code,
      transport: "MANUAL",
      timestamp: new Date().toISOString(),
    });
  };

  return (
    <div
      dir="rtl"
      data-testid="barcode-scanner-control"
      className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-3 text-xs"
    >
      {/* Top Status & Transport Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ScanBarcode className="w-4 h-4 text-emerald-600" />
          <span className="font-black text-slate-900 dark:text-slate-100">
            ماسح الباركود الشامل متعدد النواقل (HID • Camera • Serial • BLE • LAN)
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setHidEnabled((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-bold ${
              hidEnabled
                ? "border-emerald-400 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                : "border-slate-300 dark:border-slate-700 text-slate-500"
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span>HID {hidEnabled ? "نشط" : "متوقف"}</span>
          </button>
          <button
            type="button"
            onClick={() => void toggleCamera()}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-bold ${
              cameraActive
                ? "border-sky-400 bg-sky-50 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            {cameraActive ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
            <span>{cameraActive ? "إغلاق الكاميرا" : "كاميرا"}</span>
          </button>
          <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
            <ImageIcon className="w-3.5 h-3.5" />
            <span>صورة / PDF</span>
            <input id="fld-barcodescannercontrol-1" name="fld_barcodescannercontrol_2"
              type="file"
              accept="image/*,.pdf"
              onChange={(e) => void handleImagePdfUpload(e)}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={() => void handleConnectSerial()}
            disabled={caps ? !caps.webSerial : false}
            title={caps && !caps.webSerial ? "يتطلب Chrome/Edge عبر HTTPS" : "اتصال USB-CDC / COM"}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-bold disabled:opacity-50 ${
              serialConnected
                ? "border-indigo-400 bg-indigo-50 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <Usb className="w-3.5 h-3.5" />
            <span>Serial</span>
          </button>
          <button
            type="button"
            onClick={() => void handleConnectBle()}
            disabled={caps ? !caps.webBluetooth : false}
            title={caps && !caps.webBluetooth ? "يتطلب Chrome/Edge مع BLE" : "اتصال Bluetooth GATT"}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-bold disabled:opacity-50 ${
              bleConnected
                ? "border-blue-400 bg-blue-50 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <Bluetooth className="w-3.5 h-3.5" />
            <span>BLE</span>
          </button>
          <button
            type="button"
            onClick={handleToggleRelay}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-bold ${
              relayActive
                ? "border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span>LAN/Intent</span>
          </button>
          <button
            type="button"
            onClick={() => setAudioEnabled((v) => !v)}
            aria-label="تبديل صوت المسح"
            className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
          >
            {audioEnabled ? <Volume2 className="w-3.5 h-3.5 text-emerald-600" /> : <VolumeX className="w-3.5 h-3.5 text-slate-400" />}
          </button>
        </div>
      </div>

      <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span>{transportStatus}</span>
          {caps && !caps.nativeBarcodeDetector && caps.zxingFallback && (
            <span
              dir="ltr"
              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono font-bold text-slate-600 dark:text-slate-300"
            >
              @zxing/browser Fallback
            </span>
          )}
        </span>
        {!compact && (
          <input id="fld-barcodescannercontrol-3" name="fld_barcodescannercontrol_4" aria-label="اختياري: ws://127.0.0.1:9100 لمرحّل القاعدة/LAN"
            type="text"
            value={relayUrl}
            onChange={(e) => setRelayUrl(e.target.value)}
            placeholder="اختياري: ws://127.0.0.1:9100 لمرحّل القاعدة/LAN"
            dir="ltr"
            className="w-64 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-[11px]"
          />
        )}
      </div>

      {/* Mode & Manual Scan Form */}
      <form onSubmit={handleManualSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-2">
        <div className="md:col-span-4">
          <label htmlFor={`${uid}-mode`} className="block text-[10px] font-bold text-slate-500 mb-0.5">
            وضع التشغيل المرتبط
          </label>
          <select name="fld_barcodescannercontrol_5"
            id={`${uid}-mode`}
            value={mode}
            onChange={(e) => setMode(e.target.value as BarcodeScanOperationMode)}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
          >
            {(Object.keys(MODE_LABELS_AR) as BarcodeScanOperationMode[]).map((k) => (
              <option key={k} value={k}>
                {MODE_LABELS_AR[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="md:col-span-4">
          <label htmlFor={`${uid}-code`} className="block text-[10px] font-bold text-slate-500 mb-0.5">
            الباركود / GS1-128 / QR / SKU
          </label>
          <input name="fld_barcodescannercontrol_6"
            id={`${uid}-code`}
            data-barcode-scanner-input="true"
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            placeholder="امسح أو أدخل الباركود ثم Enter..."
            dir="ltr"
            className="w-full rounded-xl border border-emerald-400 dark:border-emerald-700 bg-transparent px-3 py-2 font-mono font-bold"
          />
        </div>
        <div className="md:col-span-2">
          <label htmlFor={`${uid}-qty`} className="block text-[10px] font-bold text-slate-500 mb-0.5">
            الكمية
          </label>
          <input name="fld_barcodescannercontrol_7"
            id={`${uid}-qty`}
            type="number"
            min="0.0001"
            step="any"
            value={enteredQty}
            onChange={(e) => setEnteredQty(e.target.value)}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-2 font-mono font-bold"
          />
        </div>
        <div className="md:col-span-2 flex items-end">
          <button
            type="submit"
            disabled={busy || !manualCode.trim()}
            className="w-full px-3 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center justify-center gap-1 disabled:opacity-50"
          >
            {busy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <ScanBarcode className="w-3.5 h-3.5" />}
            <span>تنفيذ</span>
          </button>
        </div>

        {mode !== "LOOKUP_ONLY" && mode !== "POS_SALE_LOOKUP" && (
          <div className="md:col-span-12 grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1">
            <input id="fld-barcodescannercontrol-8" name="fld_barcodescannercontrol_9" aria-label="مرجع السند / GRN / الفاتورة..."
              value={refInput}
              onChange={(e) => setRefInput(e.target.value)}
              placeholder="مرجع السند / GRN / الفاتورة..."
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
            />
            <input id="fld-barcodescannercontrol-10" name="fld_barcodescannercontrol_11" aria-label="رقم التشغيلة (أو تلقائي من GS1)"
              value={batchInput}
              onChange={(e) => setBatchInput(e.target.value)}
              placeholder="رقم التشغيلة (أو تلقائي من GS1)"
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
            />
            <input id="fld-barcodescannercontrol-12" name="fld_barcodescannercontrol_13" aria-label="انتهاء الصلاحية YYYY-MM-DD"
              value={expiryInput}
              onChange={(e) => setExpiryInput(e.target.value)}
              placeholder="انتهاء الصلاحية YYYY-MM-DD"
              dir="ltr"
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-mono"
            />
            <label className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold">
              <input id="fld-barcodescannercontrol-14" name="fld_barcodescannercontrol_15"
                type="checkbox"
                checked={postGl}
                onChange={(e) => setPostGl(e.target.checked)}
              />
              <span>ترحيل قيد محاسبي متوازن (GL)</span>
            </label>
          </div>
        )}
      </form>

      {/* Camera Viewfinder */}
      {cameraActive && (
        <div className="relative rounded-2xl overflow-hidden border border-sky-300 bg-slate-950 max-w-md mx-auto">
          <video ref={videoRef} className="w-full h-56 object-cover" muted playsInline />
          <div className="absolute inset-x-6 top-1/2 -translate-y-1/2 h-0.5 bg-emerald-400/90 shadow-[0_0_12px_#10b981]" />
          <div className="absolute bottom-2 inset-x-2 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void toggleCamera(facingMode === "environment" ? "user" : "environment")}
              className="px-2.5 py-1 rounded-lg bg-slate-900/80 text-white font-bold text-[11px]"
            >
              تبديل العدسة ({facingMode === "environment" ? "خلفية" : "أمامية"})
            </button>
            <button
              type="button"
              onClick={() => void handleToggleTorch()}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold text-[11px] ${
                torchOn ? "bg-amber-400 text-slate-950" : "bg-slate-900/80 text-white"
              }`}
            >
              <Flashlight className="w-3.5 h-3.5" />
              <span>فلاش</span>
            </button>
          </div>
        </div>
      )}

      {/* Last Matched Candidate Card */}
      {lastResolution?.primaryMatch && !pendingAmbiguous && (
        <div className="rounded-xl p-3 border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/50 dark:bg-emerald-950/20 flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="font-black text-emerald-900 dark:text-emerald-200 flex flex-wrap items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>{lastResolution.primaryMatch.nameAr}</span>
              <bdi dir="ltr" className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border">
                {lastResolution.primaryMatch.sku}
              </bdi>
              <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200 text-[10px]">
                {lastResolution.primaryMatch.unitLabel} (×{lastResolution.primaryMatch.multiplierToBase})
              </span>
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap gap-3">
              <span>الفعلي: <b>{fmtNum(lastResolution.primaryMatch.onHandBaseQty)}</b></span>
              <span>المحجوز: <b>{fmtNum(lastResolution.primaryMatch.reservedBaseQty)}</b></span>
              <span>المتاح: <b className="text-emerald-700 dark:text-emerald-300">{fmtNum(lastResolution.primaryMatch.availableBaseQty)}</b></span>
              <span>جملة: <b>{fmtNum(lastResolution.primaryMatch.bulkUnitPrice ?? 0)}</b></span>
              <span>تجزئة: <b>{fmtNum(lastResolution.primaryMatch.partialUnitPrice ?? 0)}</b></span>
              {lastResolution.primaryMatch.locationPath && (
                <span>الموقع: <b>{lastResolution.primaryMatch.locationPath}</b></span>
              )}
              {lastResolution.primaryMatch.fefoLotHint && (
                <span>
                  FEFO: <bdi dir="ltr" className="font-mono font-bold">{lastResolution.primaryMatch.fefoLotHint.batchCode || lastResolution.primaryMatch.fefoLotHint.lotNumber}</bdi>
                  {lastResolution.primaryMatch.fefoLotHint.expiresAt ? ` (${lastResolution.primaryMatch.fefoLotHint.expiresAt})` : ""}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Unit / Variant / Alias Disambiguation Modal */}
      {pendingAmbiguous && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-amber-300 dark:border-amber-700 max-w-xl w-full p-4 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-amber-600" />
                <h4 className="font-black text-sm">
                  تحديد الصنف / وحدة التعبئة للباركود{" "}
                  <bdi dir="ltr" className="font-mono text-amber-700 dark:text-amber-300">
                    {pendingAmbiguous.resolution.normalizedCode}
                  </bdi>
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setPendingAmbiguous(null)}
                className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              طابق هذا الباركود عدة أصناف أو مستويات تعبئة (مثل كرتون مقابل حبة أو باركود بديل/نسخة) — اختر السطر المقصود لإكمال العملية:
            </p>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {pendingAmbiguous.resolution.matches.map((m, idx) => (
                <button
                  key={`${m.itemId}-${m.conversionId || "base"}-${m.variantId || idx}`}
                  type="button"
                  onClick={() =>
                    void executeScan(pendingAmbiguous.event, {
                      itemId: m.itemId,
                      conversionId: m.conversionId,
                      variantId: m.variantId,
                    })
                  }
                  className="w-full text-right p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-emerald-400 hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20 flex items-center justify-between gap-3"
                >
                  <div className="space-y-0.5">
                    <div className="font-extrabold">
                      {m.nameAr}{" "}
                      {m.variantTitleAr ? <span className="text-indigo-600">({m.variantTitleAr})</span> : null}
                    </div>
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-2">
                      <bdi dir="ltr" className="font-mono">{m.sku}</bdi>
                      <span className="font-bold text-emerald-700 dark:text-emerald-300">
                        {m.unitLabel} (×{m.multiplierToBase})
                      </span>
                      <span>المصدر: {m.matchSource}{m.aliasType ? ` / ${m.aliasType}` : ""}</span>
                      {m.fefoLotHint?.expiresAt && <span>FEFO: {m.fefoLotHint.expiresAt}</span>}
                    </div>
                  </div>
                  <div className="text-left shrink-0 text-[11px]">
                    <div className="font-bold">المتاح: {fmtNum(m.availableBaseQty)}</div>
                    <div className="text-slate-500">السعر: {fmtNum(m.bulkUnitPrice ?? m.partialUnitPrice ?? 0)}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Live Scan Ledger / Action Log */}
      {scanLedger.length > 0 && !compact && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-600 dark:text-slate-300">
              سجل عمليات المسح الفوري ({scanLedger.length})
            </span>
            <button
              type="button"
              onClick={() => setScanLedger([])}
              className="text-[10px] text-slate-400 hover:text-rose-600 font-bold"
            >
              مسح السجل المحلي
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="p-2 text-right">الباركود</th>
                  <th className="p-2 text-right">الناقل</th>
                  <th className="p-2 text-right">الصنف / الوحدة</th>
                  <th className="p-2 text-right">المرجع / التشغيلة</th>
                  <th className="p-2 text-right">النتيجة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {scanLedger.slice(0, 12).map((row) => (
                  <tr key={row.id}>
                    <td className="p-2 font-mono" dir="ltr">{row.code}</td>
                    <td className="p-2 font-mono text-[10px]">{row.transport}</td>
                    <td className="p-2">
                      <div className="font-bold">{row.itemLabel || "—"}</div>
                      {row.unitLabel && <div className="text-[10px] text-slate-500">{row.unitLabel}</div>}
                    </td>
                    <td className="p-2 font-mono text-[10px]">
                      {[row.referenceId, row.lotHint, row.journalEntryNumber].filter(Boolean).join(" • ") || "—"}
                    </td>
                    <td className="p-2">
                      <span
                        className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                          row.status === "EXECUTED" || row.status === "MATCHED"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : row.status === "AMBIGUOUS"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        {row.message}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
